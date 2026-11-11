/**
 * tests/unit/actualCashfreeReconciliation.test.js
 *
 * Mandatory Production-Module Verification for Review 50:
 * Directly imports and exercises:
 * - functions/reconcileOrders.js: runReconciliation(), getReconciliationDb, reconcileOrders
 * - functions/cashfreeEnvironment.cjs: getValidatedReconcileCashfreeConfig()
 */

import { describe, it, expect, vi } from 'vitest';
const admin = require('firebase-admin');
const { runReconciliation, getReconciliationDb } = require('../../functions/reconcileOrders.js');
const { getValidatedReconcileCashfreeConfig } = require('../../functions/cashfreeEnvironment.cjs');

describe('Review 50 — Actual Cashfree Payment Reconciliation & Cloud Function Admin Isolation', () => {
  describe('1. Reconciliation Config: getValidatedReconcileCashfreeConfig()', () => {
    it('routes Sandbox / Preview reconciliation exclusively to https://sandbox.cashfree.com', () => {
      const config = getValidatedReconcileCashfreeConfig({
        VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_APP_RECONCILE',
        CASHFREE_SECRET_KEY: 'test_sec_reconcile'
      });

      expect(config.environment).toBe('sandbox');
      expect(config.baseUrl).toBe('https://sandbox.cashfree.com');
      expect(config.appId).toBe('TEST_APP_RECONCILE');
    });

    it('routes Production reconciliation exclusively to https://api.cashfree.com', () => {
      const config = getValidatedReconcileCashfreeConfig({
        VERCEL_ENV: 'production',
        CASHFREE_BASE_URL: 'https://api.cashfree.com',
        CASHFREE_CLIENT_ID: 'PROD_APP_RECONCILE',
        CASHFREE_SECRET_KEY: 'prod_sec_reconcile'
      });

      expect(config.environment).toBe('production');
      expect(config.baseUrl).toBe('https://api.cashfree.com');
      expect(config.appId).toBe('PROD_APP_RECONCILE');
    });

    it('Firebase Functions GCP Staging: succeeds without VERCEL_GIT_COMMIT_REF when VERCEL_ENV is unset', () => {
      // In native GCP Firebase Cloud Functions, VERCEL_ENV is undefined.
      // Runtime signals come from GCLOUD_PROJECT and NODE_ENV.
      const config = getValidatedReconcileCashfreeConfig({
        GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
        NODE_ENV: 'production',
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_GCP_RECONCILE',
        CASHFREE_SECRET_KEY: 'test_sec_gcp'
      });

      expect(config.environment).toBe('sandbox');
      expect(config.baseUrl).toBe('https://sandbox.cashfree.com');
      expect(config.appId).toBe('TEST_GCP_RECONCILE');
    });

    it('Firebase Functions GCP Production: succeeds without VERCEL_GIT_COMMIT_REF when VERCEL_ENV is unset', () => {
      // In native GCP Firebase Cloud Functions, VERCEL_ENV is undefined.
      // Runtime signals come from GCLOUD_PROJECT and NODE_ENV.
      const config = getValidatedReconcileCashfreeConfig({
        GCLOUD_PROJECT: 'smartwill-india',
        NODE_ENV: 'production',
        CASHFREE_BASE_URL: 'https://api.cashfree.com',
        CASHFREE_CLIENT_ID: 'PROD_GCP_RECONCILE',
        CASHFREE_SECRET_KEY: 'prod_sec_gcp'
      });

      expect(config.environment).toBe('production');
      expect(config.baseUrl).toBe('https://api.cashfree.com');
      expect(config.appId).toBe('PROD_GCP_RECONCILE');
    });

    it('REJECTS attempt to inject Production endpoint into Sandbox reconciliation', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://api.cashfree.com', // Injected!
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_PRODUCTION_GATEWAY_IN_SANDBOX|ERR_PREVIEW_GATEWAY_VIOLATION/);
    });

    it('REJECTS attempt to inject Sandbox endpoint into Production reconciliation', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'production',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com', // Injected!
          CASHFREE_CLIENT_ID: 'PROD_APP_999',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_SANDBOX_GATEWAY_IN_PRODUCTION|ERR_PRODUCTION_GATEWAY_VIOLATION/);
    });

    it('REJECTS conflicting signals: VERCEL_ENV=production + GCLOUD_PROJECT=smartwill-india-staging-65a7f', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'production',
          GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_999',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_ENV_CONFLICT/);
    });

    it('REJECTS conflicting signals: VERCEL_ENV=preview + GCLOUD_PROJECT=smartwill-india', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          GCLOUD_PROJECT: 'smartwill-india',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_ENV_CONFLICT/);
    });

    it('REJECTS conflicting signals: VERCEL_ENV=production + FIREBASE_CONFIG with staging projectId', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'production',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india-staging-65a7f' }),
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_999',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_ENV_CONFLICT/);
    });

    it('REJECTS conflicting signals: VERCEL_ENV=preview + FIREBASE_CONFIG with production projectId', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india' }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_ENV_CONFLICT/);
    });

    it('REJECTS conflicting signals: disagreeing GCLOUD_PROJECT and FIREBASE_CONFIG (staging vs prod)', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india' }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_ENV_CONFLICT/);
    });

    it('REJECTS conflicting signals: disagreeing GCLOUD_PROJECT and FIREBASE_CONFIG (prod vs staging)', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'production',
          GCLOUD_PROJECT: 'smartwill-india',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india-staging-65a7f' }),
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_999',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_ENV_CONFLICT/);
    });

    it('REJECTS malformed FIREBASE_CONFIG JSON fail-closed', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_CONFIG: '{not-json',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_MALFORMED_FIREBASE_CONFIG/);
    });

    it('REJECTS FIREBASE_CONFIG with missing or empty projectId fail-closed', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_CONFIG: JSON.stringify({ someOtherProp: true }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'secret'
        });
      }).toThrow(/ERR_MALFORMED_FIREBASE_CONFIG/);
    });

    it('REJECTS missing credentials in reconciliation', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com'
        });
      }).toThrow(/ERR_GATEWAY_CREDENTIALS_MISSING/);
    });

    it('REJECTS ambiguous environment in reconciliation', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          // No VERCEL_ENV, no NODE_ENV, no GCLOUD_PROJECT
          CASHFREE_CLIENT_ID: 'TEST_123',
          CASHFREE_SECRET_KEY: 'sec'
        });
      }).toThrow(/ERR_UNKNOWN_ENVIRONMENT/);
    });
  });

  describe('2. Actual Reconciliation Handler: runReconciliation() Outbound URL & Flow Verification', () => {
    it('dispatches exclusively to https://sandbox.cashfree.com/pg/orders/${orderId} in Sandbox', async () => {
      let interceptedUrl = null;
      let interceptedHeaders = null;
      const mockFetch = vi.fn(async (url, options) => {
        interceptedUrl = url;
        interceptedHeaders = options.headers;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            order_id: 'order_reconcile_sandbox_1',
            order_status: 'PAID',
            order_amount: 299,
            order_currency: 'INR',
            customer_details: { customer_id: 'user_rec_1' }
          })
        };
      });

      const mockOrderDoc = {
        id: 'order_reconcile_sandbox_1',
        data: () => ({
          uid: 'user_rec_1',
          status: 'PENDING',
          amount: 299,
          currency: 'INR',
          createdAt: admin.firestore.Timestamp.fromMillis(Date.now() - 3600000)
        })
      };

      const mockDb = {
        collection: vi.fn(() => ({
          where: vi.fn(function whereFn() {
            return {
              where: vi.fn(whereFn),
              limit: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({
                  empty: false,
                  size: 1,
                  docs: [mockOrderDoc]
                })
              }))
            };
          }),
          doc: vi.fn(() => ({
            set: vi.fn().mockResolvedValue({})
          }))
        })),
        runTransaction: vi.fn(async (fn) => {
          const mockTx = {
            get: vi.fn().mockResolvedValue({
              exists: true,
              data: () => mockOrderDoc.data()
            }),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };

      const result = await runReconciliation({}, {
        db: mockDb,
        fetch: mockFetch,
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        }
      });

      expect(interceptedUrl).toBe('https://sandbox.cashfree.com/pg/orders/order_reconcile_sandbox_1');
      expect(interceptedHeaders['x-client-id']).toBe('TEST_APP_123');
      expect(result.results.reconciled).toBe(1);
      expect(result.results.failed).toBe(0);
    });

    it('dispatches exclusively to https://api.cashfree.com/pg/orders/${orderId} in Production', async () => {
      let interceptedUrl = null;
      let interceptedHeaders = null;
      const mockFetch = vi.fn(async (url, options) => {
        interceptedUrl = url;
        interceptedHeaders = options.headers;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            order_id: 'order_reconcile_prod_1',
            order_status: 'PAID',
            order_amount: 299,
            order_currency: 'INR',
            customer_details: { customer_id: 'user_prod_rec_1' }
          })
        };
      });

      const mockOrderDoc = {
        id: 'order_reconcile_prod_1',
        data: () => ({
          uid: 'user_prod_rec_1',
          status: 'PENDING',
          amount: 299,
          currency: 'INR',
          createdAt: admin.firestore.Timestamp.fromMillis(Date.now() - 3600000)
        })
      };

      const mockDb = {
        collection: vi.fn(() => ({
          where: vi.fn(function whereFn() {
            return {
              where: vi.fn(whereFn),
              limit: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({
                  empty: false,
                  size: 1,
                  docs: [mockOrderDoc]
                })
              }))
            };
          }),
          doc: vi.fn(() => ({
            set: vi.fn().mockResolvedValue({})
          }))
        })),
        runTransaction: vi.fn(async (fn) => {
          const mockTx = {
            get: vi.fn().mockResolvedValue({
              exists: true,
              data: () => mockOrderDoc.data()
            }),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };

      const result = await runReconciliation({}, {
        db: mockDb,
        fetch: mockFetch,
        env: {
          VERCEL_ENV: 'production',
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_REC_999',
          CASHFREE_SECRET_KEY: 'prod_sec_999'
        }
      });

      expect(interceptedUrl).toBe('https://api.cashfree.com/pg/orders/order_reconcile_prod_1');
      expect(interceptedHeaders['x-client-id']).toBe('PROD_APP_REC_999');
      expect(result.results.reconciled).toBe(1);
    });

    it('fails closed and makes ZERO fetch calls when environment is ambiguous or invalid', async () => {
      const mockFetch = vi.fn();
      const mockDb = { collection: vi.fn() };

      const result = await runReconciliation({}, {
        db: mockDb,
        fetch: mockFetch,
        env: {
          // No VERCEL_ENV, no valid environment classification
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'sec'
        }
      });

      expect(result.code).toBe('ERR_UNKNOWN_ENVIRONMENT');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockDb.collection).not.toHaveBeenCalled();
    });

    it('fails closed and makes ZERO fetch calls or DB queries when environment signals conflict', async () => {
      const mockFetch = vi.fn();
      const mockDb = { collection: vi.fn() };

      const result = await runReconciliation({}, {
        db: mockDb,
        fetch: mockFetch,
        env: {
          VERCEL_ENV: 'production',
          GCLOUD_PROJECT: 'smartwill-india-staging-65a7f', // Contradictory signal!
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_999',
          CASHFREE_SECRET_KEY: 'sec'
        }
      });

      expect(result.code).toBe('ERR_ENV_CONFLICT');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockDb.collection).not.toHaveBeenCalled();
    });

    it('fails closed and makes ZERO fetch calls or DB queries when FIREBASE_CONFIG conflicts with GCLOUD_PROJECT', async () => {
      const mockFetch = vi.fn();
      const mockDb = { collection: vi.fn() };

      const result = await runReconciliation({}, {
        db: mockDb,
        fetch: mockFetch,
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
          FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india' }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'sec'
        }
      });

      expect(result.code).toBe('ERR_ENV_CONFLICT');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockDb.collection).not.toHaveBeenCalled();
    });

    it('fails closed and makes ZERO fetch calls or DB queries when FIREBASE_CONFIG is malformed JSON', async () => {
      const mockFetch = vi.fn();
      const mockDb = { collection: vi.fn() };

      const result = await runReconciliation({}, {
        db: mockDb,
        fetch: mockFetch,
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_CONFIG: '{invalid json',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'sec'
        }
      });

      expect(result.code).toBe('ERR_MALFORMED_FIREBASE_CONFIG');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockDb.collection).not.toHaveBeenCalled();
    });
  });

  describe('3. Firebase Admin Isolation & Universal Emulator Host Validation (Review 53)', () => {
    it('getReconciliationDb throws ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE when NODE_ENV=test and no emulator/double present', () => {
      expect(() => {
        getReconciliationDb({
          env: { NODE_ENV: 'test', FIRESTORE_EMULATOR_HOST: '' },
          NODE_ENV: 'test',
          FIRESTORE_EMULATOR_HOST: ''
        });
      }).toThrow(/ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE/);
    });

    it('getReconciliationDb rejects remote emulator host when NODE_ENV=production fail-closed without initializing Admin', () => {
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      expect(() => {
        getReconciliationDb({
          adminSdk: mockSdk,
          env: { NODE_ENV: 'production', FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080' },
          NODE_ENV: 'production',
          FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
        });
      }).toThrow(/ERR_UNSAFE_EMULATOR_HOST/);

      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('getReconciliationDb rejects remote emulator host when NODE_ENV is unset fail-closed without initializing Admin', () => {
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      expect(() => {
        getReconciliationDb({
          adminSdk: mockSdk,
          env: { FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080' },
          NODE_ENV: '',
          FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
        });
      }).toThrow(/ERR_UNSAFE_EMULATOR_HOST/);

      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('getReconciliationDb rejects loopback emulator host when NODE_ENV=production fail-closed with ERR_EMULATOR_FORBIDDEN_IN_PRODUCTION', () => {
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      expect(() => {
        getReconciliationDb({
          adminSdk: mockSdk,
          env: { NODE_ENV: 'production', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
          NODE_ENV: 'production',
          FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080'
        });
      }).toThrow(/ERR_EMULATOR_FORBIDDEN_IN_PRODUCTION/);

      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('getReconciliationDb rejects loopback emulator host when VERCEL_ENV=production fail-closed with ERR_EMULATOR_FORBIDDEN_IN_PRODUCTION', () => {
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      expect(() => {
        getReconciliationDb({
          adminSdk: mockSdk,
          env: { VERCEL_ENV: 'production', FIRESTORE_EMULATOR_HOST: 'localhost:8080' },
          VERCEL_ENV: 'production',
          FIRESTORE_EMULATOR_HOST: 'localhost:8080'
        });
      }).toThrow(/ERR_EMULATOR_FORBIDDEN_IN_PRODUCTION/);

      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('getReconciliationDb throws ERR_UNSAFE_EMULATOR_HOST when FIRESTORE_EMULATOR_HOST is a remote hostname in test mode', () => {
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      expect(() => {
        getReconciliationDb({
          adminSdk: mockSdk,
          env: { NODE_ENV: 'test', FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080' },
          NODE_ENV: 'test',
          FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
        });
      }).toThrow(/ERR_UNSAFE_EMULATOR_HOST/);

      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('getReconciliationDb throws ERR_UNSAFE_EMULATOR_HOST when FIRESTORE_EMULATOR_HOST is a remote IP address in test mode', () => {
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      expect(() => {
        getReconciliationDb({
          adminSdk: mockSdk,
          env: { NODE_ENV: 'test', FIRESTORE_EMULATOR_HOST: '192.168.1.100:8080' },
          NODE_ENV: 'test',
          FIRESTORE_EMULATOR_HOST: '192.168.1.100:8080'
        });
      }).toThrow(/ERR_UNSAFE_EMULATOR_HOST/);

      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('getReconciliationDb accepts valid loopback host (127.0.0.1:8080 or localhost:8080) in test mode and initializes with staging project', () => {
      const mockFirestoreInstance = { collection: vi.fn() };
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(function() {
          this.apps.push({});
        }),
        firestore: vi.fn(() => mockFirestoreInstance)
      };

      const resolved = getReconciliationDb({
        adminSdk: mockSdk,
        env: { NODE_ENV: 'test', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
        NODE_ENV: 'test',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080'
      });

      expect(mockSdk.initializeApp).toHaveBeenCalledWith({ projectId: 'smartwill-india-staging-65a7f' });
      expect(mockSdk.firestore).toHaveBeenCalled();
      expect(resolved).toBe(mockFirestoreInstance);
    });

    it('getReconciliationDb accepts an explicitly injected test double in test mode', () => {
      const mockDouble = { collection: vi.fn() };
      const resolved = getReconciliationDb({ db: mockDouble, env: { NODE_ENV: 'test' } });
      expect(resolved).toBe(mockDouble);
    });

    it('runReconciliation fails closed with ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE when attempted without emulator or double', async () => {
      const result = await runReconciliation({}, {
        env: {
          NODE_ENV: 'test',
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'sec',
          FIRESTORE_EMULATOR_HOST: ''
        },
        NODE_ENV: 'test',
        FIRESTORE_EMULATOR_HOST: ''
      });

      expect(result.code).toBe('ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE');
      expect(result.results.reconciled).toBe(0);
    });

    it('runReconciliation fails closed with ERR_UNSAFE_EMULATOR_HOST and makes ZERO fetch or DB queries when NODE_ENV=production with remote emulator host', async () => {
      const mockFetch = vi.fn();
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      const result = await runReconciliation({}, {
        adminSdk: mockSdk,
        fetch: mockFetch,
        env: {
          NODE_ENV: 'production',
          VERCEL_ENV: 'production',
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_999',
          CASHFREE_SECRET_KEY: 'sec',
          FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
        },
        NODE_ENV: 'production',
        FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
      });

      expect(result.code).toBe('ERR_UNSAFE_EMULATOR_HOST');
      expect(result.results.reconciled).toBe(0);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('runReconciliation fails closed with ERR_EMULATOR_FORBIDDEN_IN_PRODUCTION and makes ZERO fetch or DB queries when NODE_ENV=production with loopback emulator host', async () => {
      const mockFetch = vi.fn();
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      const result = await runReconciliation({}, {
        adminSdk: mockSdk,
        fetch: mockFetch,
        env: {
          NODE_ENV: 'production',
          VERCEL_ENV: 'production',
          CASHFREE_BASE_URL: 'https://api.cashfree.com',
          CASHFREE_CLIENT_ID: 'PROD_APP_999',
          CASHFREE_SECRET_KEY: 'sec',
          FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080'
        },
        NODE_ENV: 'production',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080'
      });

      expect(result.code).toBe('ERR_EMULATOR_FORBIDDEN_IN_PRODUCTION');
      expect(result.results.reconciled).toBe(0);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('runReconciliation fails closed with ERR_UNSAFE_EMULATOR_HOST and makes ZERO fetch or DB queries when unset NODE_ENV with remote emulator host', async () => {
      const mockFetch = vi.fn();
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      const result = await runReconciliation({}, {
        adminSdk: mockSdk,
        fetch: mockFetch,
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'sec',
          FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
        },
        NODE_ENV: '',
        FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
      });

      expect(result.code).toBe('ERR_UNSAFE_EMULATOR_HOST');
      expect(result.results.reconciled).toBe(0);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });

    it('runReconciliation fails closed with ERR_UNSAFE_EMULATOR_HOST and makes ZERO fetch or DB queries when test mode has remote emulator host', async () => {
      const mockFetch = vi.fn();
      const mockSdk = {
        apps: [],
        initializeApp: vi.fn(),
        firestore: vi.fn()
      };

      const result = await runReconciliation({}, {
        adminSdk: mockSdk,
        fetch: mockFetch,
        env: {
          NODE_ENV: 'test',
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'sec',
          FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
        },
        NODE_ENV: 'test',
        FIRESTORE_EMULATOR_HOST: 'remote-host.example:8080'
      });

      expect(result.code).toBe('ERR_UNSAFE_EMULATOR_HOST');
      expect(result.results.reconciled).toBe(0);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
      expect(mockSdk.firestore).not.toHaveBeenCalled();
    });
  });
});
