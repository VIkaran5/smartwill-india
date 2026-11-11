/**
 * tests/unit/actualCashfreeRoutingAndHandlers.test.js
 *
 * Mandatory Production-Module Verification for Review 50:
 * Directly imports and exercises:
 * - api/_lib/middleware.js: getValidatedCashfreeConfig()
 * - api/create-order.js: handler()
 * - api/verify-payment.js: handler()
 */

import { describe, it, expect, vi } from 'vitest';
const { getValidatedCashfreeConfig } = require('../../api/_lib/middleware.js');
const createOrderHandler = require('../../api/create-order.js');
const verifyPaymentHandler = require('../../api/verify-payment.js');

describe('Review 50 — Actual Cashfree Environment Routing & Handlers', () => {
  function makeMockRes() {
    return {
      statusCode: 200,
      headers: {},
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(val) { this.body = val; return this; },
      end() { return this; },
      setHeader(k, v) { this.headers[k] = v; }
    };
  }

  describe('1. Middleware: getValidatedCashfreeConfig()', () => {
    it('routes Vercel Preview exclusively to Cashfree Sandbox with TEST credentials', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123456',
          CASHFREE_SECRET_KEY: 'test_secret_key_123'
        }
      });

      expect(config).not.toBeNull();
      expect(config.environment).toBe('sandbox');
      expect(config.baseUrl).toBe('https://sandbox.cashfree.com');
      expect(config.appId).toBe('TEST_APP_123456');
    });

    it('routes Vercel Production exclusively to Cashfree Production with live credentials', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'production',
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_99999',
          CASHFREE_SECRET_KEY: 'prod_secret_key_999'
        }
      });

      expect(config).not.toBeNull();
      expect(config.environment).toBe('production');
      expect(config.baseUrl).toBe('https://api.cashfree.com');
      expect(config.appId).toBe('PROD_APP_99999');
    });

    it('REJECTS attempt to inject Production endpoint into Vercel Preview (Sandbox)', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://api.cashfree.com', // Injection attempt!
          CASHFREE_CLIENT_ID: 'TEST_APP_123456',
          CASHFREE_SECRET_KEY: 'test_secret_key_123'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toMatch(/ERR_PRODUCTION_GATEWAY_IN_SANDBOX|ERR_PREVIEW_GATEWAY_VIOLATION/);
    });

    it('REJECTS attempt to inject Sandbox endpoint into Vercel Production', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'production',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com', // Injection attempt!
          CASHFREE_CLIENT_ID: 'PROD_APP_99999',
          CASHFREE_SECRET_KEY: 'prod_secret_key_999'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toMatch(/ERR_SANDBOX_GATEWAY_IN_PRODUCTION|ERR_PRODUCTION_GATEWAY_VIOLATION/);
    });

    it('REJECTS conflicting signals: VERCEL_ENV=production + GCLOUD_PROJECT=smartwill-india-staging-65a7f', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'production',
          GCLOUD_PROJECT: 'smartwill-india-staging-65a7f', // Conflicting signal!
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_99999',
          CASHFREE_SECRET_KEY: 'prod_secret_key_999'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_CONFLICT');
    });

    it('REJECTS conflicting signals: VERCEL_ENV=preview + GCLOUD_PROJECT=smartwill-india', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          GCLOUD_PROJECT: 'smartwill-india', // Conflicting signal!
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123456',
          CASHFREE_SECRET_KEY: 'test_secret_key_123'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_CONFLICT');
    });

    it('REJECTS conflicting signals: VERCEL_ENV=production + FIREBASE_CONFIG with staging projectId', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'production',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india-staging-65a7f' }),
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_99999',
          CASHFREE_SECRET_KEY: 'prod_secret_key_999'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_CONFLICT');
    });

    it('REJECTS conflicting signals: VERCEL_ENV=preview + FIREBASE_CONFIG with production projectId', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india' }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123456',
          CASHFREE_SECRET_KEY: 'test_secret_key_123'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_CONFLICT');
    });

    it('REJECTS conflicting signals: disagreeing GCLOUD_PROJECT and FIREBASE_CONFIG (staging vs prod)', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india' }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123456',
          CASHFREE_SECRET_KEY: 'test_secret_key_123'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_CONFLICT');
    });

    it('REJECTS conflicting signals: disagreeing GCLOUD_PROJECT and FIREBASE_CONFIG (prod vs staging)', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'production',
          GCLOUD_PROJECT: 'smartwill-india',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india-staging-65a7f' }),
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_99999',
          CASHFREE_SECRET_KEY: 'prod_secret_key_999'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_CONFLICT');
    });

    it('REJECTS malformed FIREBASE_CONFIG JSON fail-closed', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_CONFIG: '{malformed json string}',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123456',
          CASHFREE_SECRET_KEY: 'test_secret_key_123'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_MALFORMED_FIREBASE_CONFIG');
    });

    it('REJECTS FIREBASE_CONFIG with missing or empty projectId fail-closed', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_CONFIG: JSON.stringify({ otherField: 'someValue' }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123456',
          CASHFREE_SECRET_KEY: 'test_secret_key_123'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_MALFORMED_FIREBASE_CONFIG');
    });

    it('REJECTS TEST credentials in Production', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'production',
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_IN_PROD', // Invalid!
          CASHFREE_SECRET_KEY: 'secret'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_TEST_CREDENTIALS_IN_PRODUCTION');
    });

    it('REJECTS live credentials in Sandbox', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_LIVE_IN_SANDBOX', // Invalid!
          CASHFREE_SECRET_KEY: 'secret'
        }
      });

      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_SANDBOX_CREDENTIALS_REQUIRED');
    });
  });

  describe('2. HTTP Test-Injection Rejection in Actual Handlers', () => {
    it('create-order handler rejects HTTP header test injection fail-closed', async () => {
      const req = {
        method: 'POST',
        headers: { 'x-test-deps': 'malicious' },
        body: { willId: 'will-123' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });

    it('create-order handler rejects body testDeps injection fail-closed', async () => {
      const req = {
        method: 'POST',
        headers: {},
        body: { willId: 'will-123', testDeps: { skipValidation: true } }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });

    it('verify-payment handler rejects HTTP header test injection fail-closed', async () => {
      const req = {
        method: 'POST',
        headers: { 'test-deps': 'true' },
        body: { orderId: 'ord-123' }
      };
      const res = makeMockRes();

      await verifyPaymentHandler(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });

    it('verify-payment handler rejects body testDeps injection fail-closed', async () => {
      const req = {
        method: 'POST',
        headers: {},
        body: { orderId: 'ord-123', testDeps: { forcePaid: true } }
      };
      const res = makeMockRes();

      await verifyPaymentHandler(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });
  });

  describe('3. Outbound Request URL Verification in Actual Handlers', () => {
    function makeChainableQuery() {
      const q = {
        where: vi.fn(() => q),
        limit: vi.fn(() => q),
        get: vi.fn().mockResolvedValue({ empty: true, docs: [] })
      };
      return q;
    }

    it('create-order handler dispatches exclusively to https://sandbox.cashfree.com in Preview/test', async () => {
      let interceptedUrl = null;
      let interceptedHeaders = {};
      const mockFetch = vi.fn(async (url, opts) => {
        interceptedUrl = url;
        interceptedHeaders = opts.headers;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cf_order_id: 'cf_test_123',
            order_id: 'SW_A5726DB2580C446E',
            payment_session_id: 'session_test_abc',
            order_status: 'ACTIVE'
          })
        };
      });

      const mockDocRef = {
        set: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({})
      };

      const mockDb = {
        collection: vi.fn((col) => {
          if (col === 'orders') {
            return {
              doc: vi.fn(() => mockDocRef),
              where: vi.fn(() => makeChainableQuery())
            };
          }
          if (col === 'wills') {
            return {
              doc: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({
                  exists: true,
                  data: () => ({ uid: 'user_joseph_123', fullName: "Dr. Joseph Patrick D'Souza-Fernandes" })
                })
              }))
            };
          }
          return {
            doc: vi.fn(() => ({
              get: vi.fn().mockResolvedValue({ exists: false })
            }))
          };
        }),
        runTransaction: vi.fn(async (fn) => {
          const mockTx = {
            get: vi.fn().mockResolvedValue({
              exists: false,
              data: () => ({})
            }),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };

      const req = {
        method: 'POST',
        headers: { origin: 'https://smartwill-preview.vercel.app' },
        body: { willId: 'valid-will-id', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_joseph_123', email: 'joseph@example.com' }),
        cashfree: {
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'TEST_APP_123456',
          secretKey: 'test_secret_key'
        },
        skipRateLimit: true
      });

      expect(interceptedUrl).toBe('https://sandbox.cashfree.com/pg/orders');
      expect(interceptedHeaders['x-client-id']).toBe('TEST_APP_123456');
      expect(res.statusCode).toBe(200);
      expect(res.body.payment_session_id).toBe('session_test_abc');
    });

    it('create-order handler dispatches exclusively to https://api.cashfree.com in an explicitly Production-classified test environment', async () => {
      let interceptedUrl = null;
      let interceptedHeaders = {};
      const mockFetch = vi.fn(async (url, opts) => {
        interceptedUrl = url;
        interceptedHeaders = opts.headers;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cf_order_id: 'cf_prod_order_123',
            order_id: 'SW_PROD_ORDER_123',
            payment_session_id: 'session_prod_live_abc',
            order_status: 'ACTIVE'
          })
        };
      });

      const mockDocRef = {
        set: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({})
      };

      const mockDb = {
        collection: vi.fn((col) => {
          if (col === 'orders') {
            return {
              doc: vi.fn(() => mockDocRef),
              where: vi.fn(() => makeChainableQuery())
            };
          }
          if (col === 'wills') {
            return {
              doc: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({
                  exists: true,
                  data: () => ({ uid: 'user_joseph_prod', fullName: 'Dr. Joseph Fernandes' })
                })
              }))
            };
          }
          return {
            doc: vi.fn(() => ({
              get: vi.fn().mockResolvedValue({ exists: false })
            }))
          };
        }),
        runTransaction: vi.fn(async (fn) => {
          const mockTx = {
            get: vi.fn().mockResolvedValue({
              exists: false,
              data: () => ({})
            }),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };

      const req = {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId: 'valid-will-id', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_joseph_prod', email: 'joseph@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'production',
            CASHFREE_BASE_URL: 'https://api.cashfree.com',
            CASHFREE_CLIENT_ID: 'PROD_APP_99999',
            CASHFREE_SECRET_KEY: 'prod_secret_key_999'
          },
          baseUrl: 'https://api.cashfree.com',
          appId: 'PROD_APP_99999',
          secretKey: 'prod_secret_key_999'
        },
        skipRateLimit: true
      });

      expect(interceptedUrl).toBe('https://api.cashfree.com/pg/orders');
      expect(interceptedHeaders['x-client-id']).toBe('PROD_APP_99999');
      expect(res.statusCode).toBe(200);
      expect(res.body.payment_session_id).toBe('session_prod_live_abc');
    });

    it('create-order handler rejects injected Production URL when environment is Sandbox/test', async () => {
      const mockFetch = vi.fn();
      const req = {
        method: 'POST',
        headers: {},
        body: { willId: 'valid-will-id', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        cashfree: {
          baseUrl: 'https://api.cashfree.com', // Attempting to inject Production into Sandbox/test!
          appId: 'TEST_APP_123',
          secretKey: 'secret'
        }
      });

      expect(res.statusCode).toBe(500);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('create-order handler rejects injected Sandbox URL in an explicitly Production-classified test environment', async () => {
      const mockFetch = vi.fn();
      const req = {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId: 'valid-will-id', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        cashfree: {
          env: {
            VERCEL_ENV: 'production',
            CASHFREE_BASE_URL: 'https://sandbox.cashfree.com', // Injected Sandbox in Production!
            CASHFREE_CLIENT_ID: 'PROD_APP_99999',
            CASHFREE_SECRET_KEY: 'prod_secret_key_999'
          },
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'PROD_APP_99999',
          secretKey: 'prod_secret_key_999'
        }
      });

      expect(res.statusCode).toBe(500);
      expect(res.body.code).toMatch(/ERR_SANDBOX_GATEWAY_IN_PRODUCTION|ERR_PRODUCTION_GATEWAY_VIOLATION/);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('verify-payment handler dispatches exclusively to https://sandbox.cashfree.com/pg/orders/${orderId}', async () => {
      let interceptedUrl = null;
      const mockFetch = vi.fn(async (url) => {
        interceptedUrl = url;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            order_id: 'order_test_456',
            order_status: 'PAID',
            order_amount: 299,
            order_currency: 'INR',
            customer_details: { customer_id: 'user_456' }
          })
        };
      });

      const mockOrderDoc = {
        exists: true,
        data: () => ({
          uid: 'user_456',
          status: 'PENDING',
          amount: 299,
          expectedAmount: 299,
          currency: 'INR'
        })
      };

      const mockDb = {
        collection: vi.fn(() => ({
          doc: vi.fn(() => ({
            get: vi.fn().mockResolvedValue(mockOrderDoc)
          }))
        })),
        runTransaction: vi.fn(async (fn) => {
          const mockTx = {
            get: vi.fn().mockResolvedValue(mockOrderDoc),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };

      const req = {
        method: 'POST',
        headers: { origin: 'https://smartwill-preview.vercel.app' },
        body: { orderId: 'order_test_456' }
      };
      const res = makeMockRes();

      await verifyPaymentHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_456', email: 'user@example.com' }),
        cashfree: {
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'TEST_APP_123456',
          secretKey: 'test_secret_key'
        },
        skipRateLimit: true
      });

      expect(interceptedUrl).toBe('https://sandbox.cashfree.com/pg/orders/order_test_456');
      expect(res.statusCode).toBe(200);
      expect(res.body.is_paid).toBe(true);
      expect(res.body.status).toBe('PAID');
    });

    it('verify-payment handler dispatches exclusively to https://api.cashfree.com/pg/orders/${orderId} in an explicitly Production-classified test environment', async () => {
      let interceptedUrl = null;
      let interceptedHeaders = {};
      const mockFetch = vi.fn(async (url, opts) => {
        interceptedUrl = url;
        interceptedHeaders = opts.headers;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            order_id: 'order_prod_789',
            order_status: 'PAID',
            order_amount: 299,
            order_currency: 'INR',
            customer_details: { customer_id: 'user_prod_789' }
          })
        };
      });

      const mockOrderDoc = {
        exists: true,
        data: () => ({
          uid: 'user_prod_789',
          status: 'PENDING',
          amount: 299,
          expectedAmount: 299,
          currency: 'INR'
        })
      };

      const mockDb = {
        collection: vi.fn(() => ({
          doc: vi.fn(() => ({
            get: vi.fn().mockResolvedValue(mockOrderDoc)
          }))
        })),
        runTransaction: vi.fn(async (fn) => {
          const mockTx = {
            get: vi.fn().mockResolvedValue(mockOrderDoc),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };

      const req = {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { orderId: 'order_prod_789' }
      };
      const res = makeMockRes();

      await verifyPaymentHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_prod_789', email: 'user@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'production',
            CASHFREE_BASE_URL: 'https://api.cashfree.com',
            CASHFREE_CLIENT_ID: 'PROD_APP_99999',
            CASHFREE_SECRET_KEY: 'prod_secret_key_999'
          },
          baseUrl: 'https://api.cashfree.com',
          appId: 'PROD_APP_99999',
          secretKey: 'prod_secret_key_999'
        },
        skipRateLimit: true
      });

      expect(interceptedUrl).toBe('https://api.cashfree.com/pg/orders/order_prod_789');
      expect(interceptedHeaders['x-client-id']).toBe('PROD_APP_99999');
      expect(res.statusCode).toBe(200);
      expect(res.body.is_paid).toBe(true);
      expect(res.body.status).toBe('PAID');
    });
  });
});
