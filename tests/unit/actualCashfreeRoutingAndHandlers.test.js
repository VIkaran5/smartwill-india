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
const crypto = require('node:crypto');
const { getValidatedCashfreeConfig } = require('../../api/_lib/middleware.js');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
const createOrderHandler = require('../../api/create-order.js');
const resolveCashfreeCheckoutMode = createOrderHandler.resolveCashfreeCheckoutMode;
const verifyPaymentHandler = require('../../api/verify-payment.js');

function buildEligibleCheckoutFixture(uid, willId, evaluationId = 'eval_valid_routing_001') {
  const willData = {
    userId: uid,
    willId,
    personal: {
      fullName: 'António Fernandes',
      gender: 'MALE',
      dob: '1955-04-12',
      religion: 'CHRISTIAN',
      pob: 'Panaji, Goa',
      maritalStatus: 'SINGLE'
    },
    familyStructure: { maritalStatus: 'SINGLE', children: [] },
    assets: [{
      id: 'ast-1',
      type: 'Bank Account / FD',
      desc: 'SBI Panaji Savings Account',
      ownershipPercentage: 100,
      ownershipType: 'SOLE_OWNERSHIP',
      value: 1000000,
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    }],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    beneficiaries: [{ id: 'ben-1', name: 'Maria Fernandes', relation: 'Sister' }],
    executor: { name: 'Advocate Silva' },
    witnesses: [{ name: 'Witness One' }, { name: 'Witness Two' }]
  };
  const canonical = canonicalizeWillSnapshot(willData);
  const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const evalData = {
    evaluationId,
    userId: uid,
    willId,
    orderId: null,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    jurisdictionStatus: 'GOA_APPLICABLE',
    jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
    personalLaw: { regime: 'GOA_CIVIL_CODE', requiresLegalReview: false, blockers: [] },
    audit: { isExecutionReady: true, blockers: [] },
    inheritanceCalculation: {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      requiresCounselVerification: false,
      matrimonialDetermination: {
        authority: 'SERVER_AUTHORITATIVE',
        status: 'VERIFIED',
        determinationId: 'det_routing_test_001',
        verifiedAt: '2026-12-02T12:00:00.000Z',
        evidenceRefs: [{ evidenceId: 'ev_routing_001', verificationId: 'ver_routing_001' }]
      },
      itemizedAssets: [
        { id: 'ast-1', legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP', testatorPercentage: 100, testatorValue: 1000000 }
      ]
    },
    releaseGate: { nonGoaEnglishReleaseApproved: true, scope: 'GOA_SECTION_333_NOT_GATED' }
  };
  return { willData, evalData, evaluationId };
}

describe('G4-09 — Fail-Closed Cashfree SDK Mode Resolution', () => {
  it('maps validated Production configuration to Production SDK mode', () => {
    expect(resolveCashfreeCheckoutMode({
      environment: 'production',
      baseUrl: 'https://api.cashfree.com'
    })).toBe('production');
  });

  it('maps validated Sandbox configuration to Sandbox SDK mode', () => {
    expect(resolveCashfreeCheckoutMode({
      environment: 'sandbox',
      baseUrl: 'https://sandbox.cashfree.com'
    })).toBe('sandbox');
  });

  it('maps local/test development configuration to Sandbox SDK mode', () => {
    expect(resolveCashfreeCheckoutMode({
      environment: 'development',
      baseUrl: 'https://sandbox.cashfree.com'
    })).toBe('sandbox');
  });

  it.each([null, undefined, {}, { environment: null, baseUrl: 'https://sandbox.cashfree.com' }])(
    'rejects missing or null gateway configuration (%j)',
    (config) => {
      expect(resolveCashfreeCheckoutMode(config)).toBeNull();
    }
  );

  it.each([
    { environment: 'staging', baseUrl: 'https://sandbox.cashfree.com' },
    { environment: 'unknown', baseUrl: 'https://api.cashfree.com' },
    { environment: 'production', baseUrl: 'https://sandbox.cashfree.com' },
    { environment: 'sandbox', baseUrl: 'https://api.cashfree.com' },
    { environment: 'development', baseUrl: 'https://api.cashfree.com' }
  ])('rejects invalid environment or mismatched API base URL (%j)', (config) => {
    expect(resolveCashfreeCheckoutMode(config)).toBeNull();
  });
});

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
      let interceptedPayload = null;
      const mockFetch = vi.fn(async (url, opts) => {
        interceptedUrl = url;
        interceptedHeaders = opts.headers;
        interceptedPayload = JSON.parse(opts.body);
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

      const { willData, evalData, evaluationId } = buildEligibleCheckoutFixture('user_joseph_123', 'valid-will-id');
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
                  data: () => JSON.parse(JSON.stringify(willData))
                }),
                collection: vi.fn(() => ({
                  doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({
                      exists: true,
                      data: () => JSON.parse(JSON.stringify(evalData))
                    })
                  }))
                }))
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
            get: vi.fn(async (ref) => (ref && typeof ref.get === 'function'
              ? ref.get()
              : { exists: false, data: () => ({}) })),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };

      const req = {
        method: 'POST',
        headers: { origin: 'https://smartwill-preview.vercel.app' },
        body: { willId: 'valid-will-id', evaluationId, name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_joseph_123', email: 'joseph@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            VERCEL_URL: 'smartwill-india-9nwdhqnqm-smartwillindia.vercel.app',
            CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
            CASHFREE_CLIENT_ID: 'TEST_APP_123456',
            CASHFREE_SECRET_KEY: 'test_secret_key'
          },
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
      expect(res.body.cfMode).toBe('sandbox');
      expect(interceptedPayload.order_meta.return_url).toBe(
        'https://smartwill-india-9nwdhqnqm-smartwillindia.vercel.app/app.html?order_id={order_id}'
      );
    });

    it('Preview without a valid VERCEL_URL fails before Firestore access or Cashfree dispatch', async () => {
      const dbCollection = vi.fn();
      const mockFetch = vi.fn();
      const req = {
        method: 'POST',
        headers: { origin: 'https://preview.attacker.example' },
        body: { willId: 'valid-will-id', evaluationId: 'eval_valid_routing_001', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: { collection: dbCollection },
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_preview_invalid', email: 'joseph@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            VERCEL_URL: 'https://attacker.example/path',
            CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
            CASHFREE_CLIENT_ID: 'TEST_APP_123456',
            CASHFREE_SECRET_KEY: 'test_secret_key'
          },
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'TEST_APP_123456',
          secretKey: 'test_secret_key'
        },
        skipRateLimit: true
      });

      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('ERR_PREVIEW_RETURN_URL_INVALID');
      expect(dbCollection).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('Preview routes return_url back to VERCEL_BRANCH_URL when caller origin matches trusted branch alias', async () => {
      let interceptedPayload = null;
      const mockFetch = vi.fn(async (url, opts) => {
        interceptedPayload = JSON.parse(opts.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cf_order_id: 'cf_test_branch',
            order_id: 'SW_BRANCH_123',
            payment_session_id: 'session_branch_abc',
            order_status: 'ACTIVE'
          })
        };
      });
      const mockDocRef = { set: vi.fn().mockResolvedValue({}), update: vi.fn().mockResolvedValue({}) };
      const { willData, evalData, evaluationId } = buildEligibleCheckoutFixture('user_branch_123', 'valid-will-id');
      const mockDb = {
        collection: vi.fn((col) => {
          if (col === 'orders') {
            return { doc: vi.fn(() => mockDocRef), where: vi.fn(() => makeChainableQuery()) };
          }
          if (col === 'wills') {
            return {
              doc: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({ exists: true, data: () => JSON.parse(JSON.stringify(willData)) }),
                collection: vi.fn(() => ({
                  doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({ exists: true, data: () => JSON.parse(JSON.stringify(evalData)) })
                  }))
                }))
              }))
            };
          }
          return { doc: vi.fn(() => ({ get: vi.fn().mockResolvedValue({ exists: false }) })) };
        }),
        runTransaction: vi.fn(async (fn) => fn({
          get: vi.fn(async (ref) => (ref && typeof ref.get === 'function' ? ref.get() : { exists: false, data: () => ({}) })),
          update: vi.fn(),
          set: vi.fn()
        }))
      };

      const req = {
        method: 'POST',
        headers: { origin: 'https://smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app' },
        body: { willId: 'valid-will-id', evaluationId, name: 'Kiran Reddy', phone: '9848012345' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_branch_123', email: 'kiran@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            VERCEL_URL: 'smartwill-india-9nwdhqnqm-smartwillindia.vercel.app',
            VERCEL_BRANCH_URL: 'smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app',
            CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
            CASHFREE_CLIENT_ID: 'TEST_APP_123456',
            CASHFREE_SECRET_KEY: 'test_secret_key'
          },
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'TEST_APP_123456',
          secretKey: 'test_secret_key'
        },
        skipRateLimit: true
      });

      expect(res.statusCode).toBe(200);
      expect(interceptedPayload.order_meta.return_url).toBe(
        'https://smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app/app.html?order_id={order_id}'
      );
    });

    it('Preview ignores spoofed non-Vercel Origin header and falls back to server-verified VERCEL_URL', async () => {
      let interceptedPayload = null;
      const mockFetch = vi.fn(async (url, opts) => {
        interceptedPayload = JSON.parse(opts.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cf_order_id: 'cf_test_spoof',
            order_id: 'SW_SPOOF_123',
            payment_session_id: 'session_spoof_abc',
            order_status: 'ACTIVE'
          })
        };
      });
      const mockDocRef = { set: vi.fn().mockResolvedValue({}), update: vi.fn().mockResolvedValue({}) };
      const { willData, evalData, evaluationId } = buildEligibleCheckoutFixture('user_branch_456', 'valid-will-id');
      const mockDb = {
        collection: vi.fn((col) => {
          if (col === 'orders') {
            return { doc: vi.fn(() => mockDocRef), where: vi.fn(() => makeChainableQuery()) };
          }
          if (col === 'wills') {
            return {
              doc: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({ exists: true, data: () => JSON.parse(JSON.stringify(willData)) }),
                collection: vi.fn(() => ({
                  doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({ exists: true, data: () => JSON.parse(JSON.stringify(evalData)) })
                  }))
                }))
              }))
            };
          }
          return { doc: vi.fn(() => ({ get: vi.fn().mockResolvedValue({ exists: false }) })) };
        }),
        runTransaction: vi.fn(async (fn) => fn({
          get: vi.fn(async (ref) => (ref && typeof ref.get === 'function' ? ref.get() : { exists: false, data: () => ({}) })),
          update: vi.fn(),
          set: vi.fn()
        }))
      };

      const req = {
        method: 'POST',
        headers: { origin: 'https://attacker.example' },
        body: { willId: 'valid-will-id', evaluationId, name: 'Kiran Reddy', phone: '9848012345' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_branch_456', email: 'kiran@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            VERCEL_URL: 'smartwill-india-9nwdhqnqm-smartwillindia.vercel.app',
            VERCEL_BRANCH_URL: 'smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app',
            CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
            CASHFREE_CLIENT_ID: 'TEST_APP_123456',
            CASHFREE_SECRET_KEY: 'test_secret_key'
          },
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'TEST_APP_123456',
          secretKey: 'test_secret_key'
        },
        skipRateLimit: true
      });

      expect(res.statusCode).toBe(200);
      expect(interceptedPayload.order_meta.return_url).toBe(
        'https://smartwill-india-9nwdhqnqm-smartwillindia.vercel.app/app.html?order_id={order_id}'
      );
    });

    it('Preview with poisoned VERCEL_BRANCH_URL fails closed before Firestore access or Cashfree dispatch', async () => {
      const dbCollection = vi.fn();
      const mockFetch = vi.fn();
      const req = {
        method: 'POST',
        headers: { origin: 'https://smartwill-india-9nwdhqnqm-smartwillindia.vercel.app' },
        body: { willId: 'valid-will-id', evaluationId: 'eval_valid_routing_001', name: 'Kiran Reddy', phone: '9848012345' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: { collection: dbCollection },
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_branch_invalid', email: 'kiran@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            VERCEL_URL: 'smartwill-india-9nwdhqnqm-smartwillindia.vercel.app',
            VERCEL_BRANCH_URL: 'https://attacker.example/phish',
            CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
            CASHFREE_CLIENT_ID: 'TEST_APP_123456',
            CASHFREE_SECRET_KEY: 'test_secret_key'
          },
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'TEST_APP_123456',
          secretKey: 'test_secret_key'
        },
        skipRateLimit: true
      });

      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('ERR_PREVIEW_RETURN_URL_INVALID');
      expect(dbCollection).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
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

      const { willData, evalData, evaluationId } = buildEligibleCheckoutFixture('user_joseph_prod', 'valid-will-id');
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
                  data: () => JSON.parse(JSON.stringify(willData))
                }),
                collection: vi.fn(() => ({
                  doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({
                      exists: true,
                      data: () => JSON.parse(JSON.stringify(evalData))
                    })
                  }))
                }))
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
            get: vi.fn(async (ref) => (ref && typeof ref.get === 'function'
              ? ref.get()
              : { exists: false, data: () => ({}) })),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };

      const req = {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId: 'valid-will-id', evaluationId, name: 'Dr. Joseph Fernandes', phone: '9876543210' }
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
      expect(res.body.cfMode).toBe('production');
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

  describe('4. Pending-Order Reuse and cfMode Contract Verification', () => {
    function makeReuseMockDb({ preDocs = [], runTxHandler = null }) {
      const mockDocRef = {
        set: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({})
      };
      const { willData, evalData } = buildEligibleCheckoutFixture('user_reuse_test', 'valid-will-id');
      return {
        collection: vi.fn((col) => {
          if (col === 'orders') {
            return {
              doc: vi.fn(() => mockDocRef),
              where: vi.fn(() => ({
                where: vi.fn().mockReturnThis(),
                limit: vi.fn().mockReturnThis(),
                get: vi.fn().mockResolvedValue({
                  empty: preDocs.length === 0,
                  docs: preDocs
                })
              }))
            };
          }
          if (col === 'wills') {
            return {
              doc: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({
                  exists: true,
                  data: () => JSON.parse(JSON.stringify(willData))
                }),
                collection: vi.fn(() => ({
                  doc: vi.fn(() => ({
                    get: vi.fn().mockResolvedValue({
                      exists: true,
                      data: () => JSON.parse(JSON.stringify(evalData))
                    })
                  }))
                }))
              }))
            };
          }
          if (col === 'referralCredits') {
            return {
              doc: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({ exists: false, data: () => ({}) })
              }))
            };
          }
          if (col === 'orderReservations') {
            return {
              doc: vi.fn(() => ({
                get: vi.fn().mockResolvedValue({ exists: false })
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
          if (runTxHandler) {
            return runTxHandler(fn);
          }
          const mockTx = {
            get: vi.fn().mockResolvedValue({ exists: false, data: () => ({}) }),
            update: vi.fn(),
            set: vi.fn()
          };
          return fn(mockTx);
        })
      };
    }

    it('pre-transaction pending-order reuse returns cfMode: "sandbox" in Preview', async () => {
      const mockFetch = vi.fn();
      const mockPreDoc = {
        id: 'SW_REUSED_PRE_SBX',
        data: () => ({
          cashfreeSessionId: 'sess_reused_pre_sbx',
          status: 'PENDING',
          willId: 'valid-will-id'
        })
      };
      const mockDb = makeReuseMockDb({ preDocs: [mockPreDoc] });
      const req = {
        method: 'POST',
        headers: { origin: 'https://smartwill-preview.vercel.app' },
        body: { willId: 'valid-will-id', evaluationId: 'eval_valid_routing_001', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_reuse_test', email: 'joseph@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            VERCEL_URL: 'smartwill-india-9nwdhqnqm-smartwillindia.vercel.app',
            CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
            CASHFREE_CLIENT_ID: 'TEST_APP_123456',
            CASHFREE_SECRET_KEY: 'test_secret_key'
          },
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'TEST_APP_123456',
          secretKey: 'test_secret_key'
        },
        skipRateLimit: true
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.reused).toBe(true);
      expect(res.body.order_id).toBe('SW_REUSED_PRE_SBX');
      expect(res.body.payment_session_id).toBe('sess_reused_pre_sbx');
      expect(res.body.cfMode).toBe('sandbox');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockDb.runTransaction).not.toHaveBeenCalled();
    });

    it('pre-transaction pending-order reuse returns cfMode: "production" in Production', async () => {
      const mockFetch = vi.fn();
      const mockPreDoc = {
        id: 'SW_REUSED_PRE_PROD',
        data: () => ({
          cashfreeSessionId: 'sess_reused_pre_prod',
          status: 'PENDING',
          willId: 'valid-will-id'
        })
      };
      const mockDb = makeReuseMockDb({ preDocs: [mockPreDoc] });
      const req = {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId: 'valid-will-id', evaluationId: 'eval_valid_routing_001', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_reuse_test', email: 'joseph@example.com' }),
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

      expect(res.statusCode).toBe(200);
      expect(res.body.reused).toBe(true);
      expect(res.body.order_id).toBe('SW_REUSED_PRE_PROD');
      expect(res.body.payment_session_id).toBe('sess_reused_pre_prod');
      expect(res.body.cfMode).toBe('production');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockDb.runTransaction).not.toHaveBeenCalled();
    });

    it('in-transaction pending-order reuse returns cfMode: "sandbox" in Preview', async () => {
      const mockFetch = vi.fn();
      const mockDb = makeReuseMockDb({
        preDocs: [],
        runTxHandler: async () => ({
          kind: 'reused',
          orderId: 'SW_REUSED_TX_SBX',
          paymentSessionId: 'sess_reused_tx_sbx'
        })
      });
      const req = {
        method: 'POST',
        headers: { origin: 'https://smartwill-preview.vercel.app' },
        body: { willId: 'valid-will-id', evaluationId: 'eval_valid_routing_001', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_reuse_test', email: 'joseph@example.com' }),
        cashfree: {
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            VERCEL_URL: 'smartwill-india-9nwdhqnqm-smartwillindia.vercel.app',
            CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
            CASHFREE_CLIENT_ID: 'TEST_APP_123456',
            CASHFREE_SECRET_KEY: 'test_secret_key'
          },
          baseUrl: 'https://sandbox.cashfree.com',
          appId: 'TEST_APP_123456',
          secretKey: 'test_secret_key'
        },
        skipRateLimit: true
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.reused).toBe(true);
      expect(res.body.order_id).toBe('SW_REUSED_TX_SBX');
      expect(res.body.payment_session_id).toBe('sess_reused_tx_sbx');
      expect(res.body.cfMode).toBe('sandbox');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('in-transaction pending-order reuse returns cfMode: "production" in Production', async () => {
      const mockFetch = vi.fn();
      const mockDb = makeReuseMockDb({
        preDocs: [],
        runTxHandler: async () => ({
          kind: 'reused',
          orderId: 'SW_REUSED_TX_PROD',
          paymentSessionId: 'sess_reused_tx_prod'
        })
      });
      const req = {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId: 'valid-will-id', evaluationId: 'eval_valid_routing_001', name: 'Dr. Joseph Fernandes', phone: '9876543210' }
      };
      const res = makeMockRes();

      await createOrderHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid: 'user_reuse_test', email: 'joseph@example.com' }),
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

      expect(res.statusCode).toBe(200);
      expect(res.body.reused).toBe(true);
      expect(res.body.order_id).toBe('SW_REUSED_TX_PROD');
      expect(res.body.payment_session_id).toBe('sess_reused_tx_prod');
      expect(res.body.cfMode).toBe('production');
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });
});
