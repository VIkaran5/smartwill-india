/**
 * tests/unit/stage5StagingProjectIdAlignment.test.js
 *
 * Dedicated Targeted Verification for Stage 5 Gate 2 Staging Project ID Alignment:
 * - Actual staging Project ID: 'smartwill-india-staging-65a7f'
 * - Verifies exact-match acceptance, production rejection, unsuffixed rejection, and CSP compatibility.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const fs = require('fs');
const path = require('path');
const { initializeFirebaseAdmin } = require('../../api/_lib/firebase.js');
const publicFirebaseConfigHandler = require('../../api/public-firebase-config.js');
const { getValidatedCashfreeConfig } = require('../../api/_lib/middleware.js');
const { getValidatedReconcileCashfreeConfig } = require('../../functions/cashfreeEnvironment.cjs');
import { resolveClientFirebaseConfig } from '../../js/config/firebaseClientConfig.js';

describe('Stage 5 Gate 2 — Staging Project ID Alignment & Production Isolation', () => {
  const actualStagingProjectId = 'smartwill-india-staging-65a7f';
  const actualStagingAuthDomain = 'smartwill-india-staging-65a7f.firebaseapp.com';

  const validStagingServiceAccount = JSON.stringify({
    project_id: actualStagingProjectId,
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END PRIVATE KEY-----\n',
    client_email: `staging-backend@${actualStagingProjectId}.iam.gserviceaccount.com`
  });

  const productionServiceAccount = JSON.stringify({
    project_id: 'smartwill-india',
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END PRIVATE KEY-----\n',
    client_email: 'firebase-adminsdk@smartwill-india.iam.gserviceaccount.com'
  });

  const legacyUnsuffixedServiceAccount = JSON.stringify({
    project_id: 'smartwill-india-staging',
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END PRIVATE KEY-----\n',
    client_email: 'staging-backend@smartwill-india-staging.iam.gserviceaccount.com'
  });

  function makeMockSdk({ existingApp = null } = {}) {
    return {
      apps: existingApp ? [existingApp] : [],
      app: vi.fn(() => existingApp),
      initializeApp: vi.fn((opts) => ({ options: opts, name: '[DEFAULT]' })),
      firestore: vi.fn(() => ({ type: 'firestore-client' })),
      credential: { cert: vi.fn((cert) => cert) }
    };
  }

  function makeMockRes() {
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader: vi.fn((k, v) => { res.headers[k] = v; return res; }),
      status: vi.fn((code) => { res.statusCode = code; return res; }),
      json: vi.fn((data) => { res.body = data; return res; })
    };
    return res;
  }

  describe('1. Firebase Admin Backend Isolation (api/_lib/firebase.js)', () => {
    it('ACCEPTS Preview environment initialized with actual staging Project ID (smartwill-india-staging-65a7f)', () => {
      const mockSdk = makeMockSdk();
      const result = initializeFirebaseAdmin({
        adminSdk: mockSdk,
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_SERVICE_ACCOUNT: validStagingServiceAccount
        }
      });

      expect(result.mode).toBe('PREVIEW');
      expect(result.projectId).toBe(actualStagingProjectId);
      expect(mockSdk.initializeApp).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: actualStagingProjectId })
      );
    });

    it('REJECTS Preview environment initialized with Production service account (smartwill-india)', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            FIREBASE_SERVICE_ACCOUNT: productionServiceAccount
          }
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('STRICTLY REJECTS Preview environment initialized with unsuffixed project ID (smartwill-india-staging)', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            FIREBASE_SERVICE_ACCOUNT: legacyUnsuffixedServiceAccount
          }
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('STRICTLY REJECTS Preview environment initialized with wrong arbitrary project ID', () => {
      const mockSdk = makeMockSdk();
      const arbitraryAccount = JSON.stringify({
        project_id: 'random-unrelated-project',
        client_email: 'test@random.iam.gserviceaccount.com'
      });
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            FIREBASE_SERVICE_ACCOUNT: arbitraryAccount
          }
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('PRESERVES Production environment requirement for smartwill-india', () => {
      const mockSdk = makeMockSdk();
      const result = initializeFirebaseAdmin({
        adminSdk: mockSdk,
        env: {
          VERCEL_ENV: 'production',
          FIREBASE_SERVICE_ACCOUNT: productionServiceAccount
        }
      });
      expect(result.mode).toBe('PRODUCTION');
      expect(result.projectId).toBe('smartwill-india');
    });

    it('REJECTS Production environment supplied with Staging service account (smartwill-india-staging-65a7f)', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'production',
            FIREBASE_SERVICE_ACCOUNT: validStagingServiceAccount
          }
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });
  });

  describe('2. Public Firebase Config Endpoint (api/public-firebase-config.js)', () => {
    const originalEnv = process.env;
    beforeEach(() => { process.env = { ...originalEnv }; });
    afterEach(() => { process.env = originalEnv; });

    it('ACCEPTS Preview public config matching actual staging project ID & authDomain', () => {
      process.env.VERCEL_ENV = 'preview';
      process.env.VERCEL_GIT_COMMIT_REF = 'feature/wp44-preview-download-integration';
      process.env.FIREBASE_WEB_CONFIG = JSON.stringify({
        apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId,
        storageBucket: `${actualStagingProjectId}.firebasestorage.app`,
        messagingSenderId: '811256835595',
        appId: '1:811256835595:web:f4272957f3d797b09da10e'
      });

      const res = makeMockRes();
      publicFirebaseConfigHandler({ method: 'GET' }, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.projectId).toBe(actualStagingProjectId);
      expect(res.body.authDomain).toBe(actualStagingAuthDomain);
    });

    it('REJECTS Preview public config targeting Production project ID (smartwill-india)', () => {
      process.env.VERCEL_ENV = 'preview';
      process.env.VERCEL_GIT_COMMIT_REF = 'feature/wp44-preview-download-integration';
      process.env.FIREBASE_WEB_CONFIG = JSON.stringify({
        apiKey: 'AIzaSyProd123',
        authDomain: 'smartwill-india.firebaseapp.com',
        projectId: 'smartwill-india',
        storageBucket: 'smartwill-india.firebasestorage.app',
        messagingSenderId: '809704555018',
        appId: '1:809704555018:web:prod'
      });

      const res = makeMockRes();
      publicFirebaseConfigHandler({ method: 'GET' }, res);

      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_ISOLATION_VIOLATION');
    });

    it('STRICTLY REJECTS Preview public config targeting unsuffixed project ID (smartwill-india-staging)', () => {
      process.env.VERCEL_ENV = 'preview';
      process.env.VERCEL_GIT_COMMIT_REF = 'feature/wp44-preview-download-integration';
      process.env.FIREBASE_WEB_CONFIG = JSON.stringify({
        apiKey: 'AIzaSyStaging123',
        authDomain: 'smartwill-india-staging.firebaseapp.com',
        projectId: 'smartwill-india-staging',
        storageBucket: 'smartwill-india-staging.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:staging'
      });

      const res = makeMockRes();
      publicFirebaseConfigHandler({ method: 'GET' }, res);

      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_ISOLATION_VIOLATION');
    });

    it('REJECTS Preview public config targeting actual project ID but poisoned with Production authDomain', () => {
      process.env.VERCEL_ENV = 'preview';
      process.env.VERCEL_GIT_COMMIT_REF = 'feature/wp44-preview-download-integration';
      process.env.FIREBASE_WEB_CONFIG = JSON.stringify({
        apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
        authDomain: 'smartwill-india.firebaseapp.com', // Poisoned!
        projectId: actualStagingProjectId,
        storageBucket: `${actualStagingProjectId}.firebasestorage.app`,
        messagingSenderId: '811256835595',
        appId: '1:811256835595:web:f4272957f3d797b09da10e'
      });

      const res = makeMockRes();
      publicFirebaseConfigHandler({ method: 'GET' }, res);

      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_ISOLATION_VIOLATION');
    });
  });

  describe('3. Client Configuration Resolver (js/config/firebaseClientConfig.js)', () => {
    it('ACCEPTS actual staging config on Vercel Preview hostname (*.vercel.app)', () => {
      const clientConfig = {
        apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId,
        storageBucket: `${actualStagingProjectId}.firebasestorage.app`,
        messagingSenderId: '811256835595',
        appId: '1:811256835595:web:f4272957f3d797b09da10e'
      };

      const result = resolveClientFirebaseConfig({
        hostname: 'smartwill-preview-test.vercel.app',
        config: clientConfig
      });

      expect(result.env).toBe('staging');
      expect(result.config.projectId).toBe(actualStagingProjectId);
      expect(result.config.authDomain).toBe(actualStagingAuthDomain);
    });

    it('STRICTLY REJECTS unsuffixed staging config (smartwill-india-staging) on Vercel Preview', () => {
      const legacyConfig = {
        apiKey: 'AIzaSy123',
        authDomain: 'smartwill-india-staging.firebaseapp.com',
        projectId: 'smartwill-india-staging',
        storageBucket: 'smartwill-india-staging.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:legacy'
      };

      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'smartwill-preview-test.vercel.app',
          config: legacyConfig
        });
      }).toThrow(/ERR_PREVIEW_PROJECT_MISMATCH/);
    });

    it('REJECTS Production config (smartwill-india) on Vercel Preview hostname', () => {
      const prodConfig = {
        apiKey: 'AIzaSyProdKey',
        authDomain: 'smartwill-india.firebaseapp.com',
        projectId: 'smartwill-india',
        storageBucket: 'smartwill-india.firebasestorage.app',
        messagingSenderId: '809704555018',
        appId: '1:809704555018:web:prod'
      };

      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'smartwill-preview-test.vercel.app',
          config: prodConfig
        });
      }).toThrow(/ERR_PREVIEW_PROJECT_MISMATCH/);
    });
  });

  describe('4. Middleware & Cashfree Environment Routing (api/_lib/middleware.js & functions/cashfreeEnvironment.cjs)', () => {
    it('middleware ACCEPTS actual staging project in Preview', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          GCLOUD_PROJECT: actualStagingProjectId,
          FIREBASE_CONFIG: JSON.stringify({ projectId: actualStagingProjectId }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        }
      });
      expect(config).not.toBeNull();
      expect(config.environment).toBe('sandbox');
      expect(config.baseUrl).toBe('https://sandbox.cashfree.com');
    });

    it('middleware REJECTS unsuffixed smartwill-india-staging when VERCEL_ENV is preview (signal conflict)', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          GCLOUD_PROJECT: 'smartwill-india-staging', // Outdated/unsuffixed signal
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        }
      });
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_CONFLICT');
    });

    it('functions cashfreeEnvironment ACCEPTS actual staging project in Preview', () => {
      const config = getValidatedReconcileCashfreeConfig({
        VERCEL_ENV: 'preview',
        VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
        GCLOUD_PROJECT: actualStagingProjectId,
        FIREBASE_CONFIG: JSON.stringify({ projectId: actualStagingProjectId }),
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_APP_123',
        CASHFREE_SECRET_KEY: 'test_sec'
      });
      expect(config.environment).toBe('sandbox');
      expect(config.baseUrl).toBe('https://sandbox.cashfree.com');
    });

    it('functions cashfreeEnvironment REJECTS unsuffixed smartwill-india-staging in Preview', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          GCLOUD_PROJECT: 'smartwill-india-staging',
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        });
      }).toThrow(/ERR_ENV_CONFLICT/);
    });
  });

  describe('5. Content Security Policy Compatibility (vercel.json)', () => {
    it('vercel.json frame-src explicitly permits actual staging authDomain (smartwill-india-staging-65a7f.firebaseapp.com)', () => {
      const vercelJsonPath = path.resolve(__dirname, '../../vercel.json');
      const vercelJsonContent = fs.readFileSync(vercelJsonPath, 'utf8');
      const vercelJson = JSON.parse(vercelJsonContent);

      const rootHeaderRule = vercelJson.headers.find(h => h.source === '/(.*)');
      expect(rootHeaderRule).toBeDefined();

      const cspHeader = rootHeaderRule.headers.find(h => h.key === 'Content-Security-Policy');
      expect(cspHeader).toBeDefined();

      expect(cspHeader.value).toContain(`https://${actualStagingAuthDomain}`);
      expect(cspHeader.value).toContain('https://smartwill-india.firebaseapp.com');
    });
  });

  describe('6. Fail-Closed Preview Git Branch Isolation (VERCEL_GIT_COMMIT_REF)', () => {
    const originalEnv = process.env;
    beforeEach(() => { process.env = { ...originalEnv }; });
    afterEach(() => { process.env = originalEnv; });

    const approvedBranch = 'feature/wp44-preview-download-integration';

    // 1. Firebase Admin initialization branch guard
    it('Firebase Admin: ACCEPTS approved branch in Preview', () => {
      const mockSdk = makeMockSdk();
      const result = initializeFirebaseAdmin({
        adminSdk: mockSdk,
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: approvedBranch,
          FIREBASE_SERVICE_ACCOUNT: validStagingServiceAccount
        }
      });
      expect(result.mode).toBe('PREVIEW');
      expect(result.projectId).toBe(actualStagingProjectId);
    });

    it('Firebase Admin: REJECTS unauthorized Preview branch with ERR_UNAUTHORIZED_PREVIEW_BRANCH', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/unauthorized-branch',
            FIREBASE_SERVICE_ACCOUNT: validStagingServiceAccount
          }
        });
      }).toThrow(/ERR_UNAUTHORIZED_PREVIEW_BRANCH/);
      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
    });

    it('Firebase Admin: REJECTS Preview when VERCEL_GIT_COMMIT_REF is missing (undefined)', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            // VERCEL_GIT_COMMIT_REF is missing
            FIREBASE_SERVICE_ACCOUNT: validStagingServiceAccount
          }
        });
      }).toThrow(/ERR_UNAUTHORIZED_PREVIEW_BRANCH/);
      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
    });

    it('Firebase Admin: REJECTS Preview when VERCEL_GIT_COMMIT_REF is empty string', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: '   ',
            FIREBASE_SERVICE_ACCOUNT: validStagingServiceAccount
          }
        });
      }).toThrow(/ERR_UNAUTHORIZED_PREVIEW_BRANCH/);
      expect(mockSdk.initializeApp).not.toHaveBeenCalled();
    });

    it('Firebase Admin: PRESERVES Production without requiring branch variable', () => {
      const mockSdk = makeMockSdk();
      const result = initializeFirebaseAdmin({
        adminSdk: mockSdk,
        env: {
          VERCEL_ENV: 'production',
          FIREBASE_SERVICE_ACCOUNT: productionServiceAccount
        }
      });
      expect(result.mode).toBe('PRODUCTION');
      expect(result.projectId).toBe('smartwill-india');
    });

    // 2. Public Firebase Config Endpoint branch guard
    it('public-firebase-config: ACCEPTS approved branch in Preview', () => {
      process.env.VERCEL_ENV = 'preview';
      process.env.VERCEL_GIT_COMMIT_REF = approvedBranch;
      process.env.FIREBASE_WEB_CONFIG = JSON.stringify({
        apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId,
        storageBucket: `${actualStagingProjectId}.firebasestorage.app`,
        messagingSenderId: '811256835595',
        appId: '1:811256835595:web:f4272957f3d797b09da10e'
      });
      const res = makeMockRes();
      publicFirebaseConfigHandler({ method: 'GET' }, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.projectId).toBe(actualStagingProjectId);
    });

    it('public-firebase-config: REJECTS unauthorized branch with HTTP 403', () => {
      process.env.VERCEL_ENV = 'preview';
      process.env.VERCEL_GIT_COMMIT_REF = 'feature/unauthorized-branch';
      process.env.FIREBASE_WEB_CONFIG = JSON.stringify({
        apiKey: 'AIzaSy123',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId
      });
      const res = makeMockRes();
      publicFirebaseConfigHandler({ method: 'GET' }, res);
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_UNAUTHORIZED_PREVIEW_BRANCH');
    });

    it('public-firebase-config: REJECTS missing branch variable with HTTP 403', () => {
      process.env.VERCEL_ENV = 'preview';
      delete process.env.VERCEL_GIT_COMMIT_REF;
      process.env.FIREBASE_WEB_CONFIG = JSON.stringify({
        apiKey: 'AIzaSy123',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId
      });
      const res = makeMockRes();
      publicFirebaseConfigHandler({ method: 'GET' }, res);
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_UNAUTHORIZED_PREVIEW_BRANCH');
    });

    it('public-firebase-config: REJECTS empty branch variable with HTTP 403', () => {
      process.env.VERCEL_ENV = 'preview';
      process.env.VERCEL_GIT_COMMIT_REF = '  ';
      process.env.FIREBASE_WEB_CONFIG = JSON.stringify({
        apiKey: 'AIzaSy123',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId
      });
      const res = makeMockRes();
      publicFirebaseConfigHandler({ method: 'GET' }, res);
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_UNAUTHORIZED_PREVIEW_BRANCH');
    });

    // 3. Cashfree Middleware branch guard
    it('middleware: ACCEPTS approved branch in Preview', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: approvedBranch,
          GCLOUD_PROJECT: actualStagingProjectId,
          FIREBASE_CONFIG: JSON.stringify({ projectId: actualStagingProjectId }),
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        }
      });
      expect(config).not.toBeNull();
      expect(config.environment).toBe('sandbox');
    });

    it('middleware: REJECTS unauthorized branch with HTTP 403', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/unauthorized-branch',
          GCLOUD_PROJECT: actualStagingProjectId,
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        }
      });
      expect(config).toBeNull();
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_UNAUTHORIZED_PREVIEW_BRANCH');
    });

    it('middleware: REJECTS missing branch variable with HTTP 403', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          // VERCEL_GIT_COMMIT_REF is missing
          GCLOUD_PROJECT: actualStagingProjectId,
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        }
      });
      expect(config).toBeNull();
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_UNAUTHORIZED_PREVIEW_BRANCH');
    });

    it('middleware: REJECTS empty branch variable with HTTP 403', () => {
      const res = makeMockRes();
      const config = getValidatedCashfreeConfig(res, {
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: '',
          GCLOUD_PROJECT: actualStagingProjectId,
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        }
      });
      expect(config).toBeNull();
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_UNAUTHORIZED_PREVIEW_BRANCH');
    });

    // 4. Cloud Functions Cashfree Environment branch guard
    it('functions cashfreeEnvironment: ACCEPTS approved branch in Preview', () => {
      const config = getValidatedReconcileCashfreeConfig({
        VERCEL_ENV: 'preview',
        VERCEL_GIT_COMMIT_REF: approvedBranch,
        GCLOUD_PROJECT: actualStagingProjectId,
        FIREBASE_CONFIG: JSON.stringify({ projectId: actualStagingProjectId }),
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_APP_123',
        CASHFREE_SECRET_KEY: 'test_sec'
      });
      expect(config.environment).toBe('sandbox');
    });

    it('functions cashfreeEnvironment: REJECTS unauthorized branch with ERR_UNAUTHORIZED_PREVIEW_BRANCH', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/unauthorized-branch',
          GCLOUD_PROJECT: actualStagingProjectId,
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        });
      }).toThrow(/ERR_UNAUTHORIZED_PREVIEW_BRANCH/);
    });

    it('functions cashfreeEnvironment: REJECTS missing branch variable with ERR_UNAUTHORIZED_PREVIEW_BRANCH', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          // missing
          GCLOUD_PROJECT: actualStagingProjectId,
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        });
      }).toThrow(/ERR_UNAUTHORIZED_PREVIEW_BRANCH/);
    });

    it('functions cashfreeEnvironment: REJECTS empty branch variable with ERR_UNAUTHORIZED_PREVIEW_BRANCH', () => {
      expect(() => {
        getValidatedReconcileCashfreeConfig({
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: '   ',
          GCLOUD_PROJECT: actualStagingProjectId,
          CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
          CASHFREE_CLIENT_ID: 'TEST_APP_123',
          CASHFREE_SECRET_KEY: 'test_sec'
        });
      }).toThrow(/ERR_UNAUTHORIZED_PREVIEW_BRANCH/);
    });
  });
});
