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
const { generatePublicFirebaseConfig, optimizeJs, cleanForbiddenItems } = require('../../scripts/build-dist.cjs');
const { getValidatedCashfreeConfig } = require('../../api/_lib/middleware.js');
const { getValidatedReconcileCashfreeConfig } = require('../../functions/cashfreeEnvironment.cjs');
import { resolveClientFirebaseConfig } from '../../js/config/firebaseClientConfig.js';
import { initAuthService, _resetAuthServiceForTesting } from '../../js/services/auth.js';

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

  describe('2. Public Firebase Config Generator (scripts/build-dist.cjs Step 4c)', () => {
    const originalEnv = process.env;
    const testDistDir = path.resolve(__dirname, '../../dist-unit-test-temp');

    beforeEach(() => {
      process.env = { ...originalEnv };
      if (fs.existsSync(testDistDir)) {
        fs.rmSync(testDistDir, { recursive: true, force: true });
      }
      fs.mkdirSync(testDistDir, { recursive: true });
    });

    afterEach(() => {
      process.env = originalEnv;
      if (fs.existsSync(testDistDir)) {
        fs.rmSync(testDistDir, { recursive: true, force: true });
      }
    });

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

      const res = generatePublicFirebaseConfig({ env: process.env, distDir: testDistDir });
      expect(res.success).toBe(true);

      const targetPath = path.join(testDistDir, '_staging_config', 'public-firebase-config');
      expect(fs.existsSync(targetPath)).toBe(true);

      const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
      expect(parsed.projectId).toBe(actualStagingProjectId);
      expect(parsed.authDomain).toBe(actualStagingAuthDomain);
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

      expect(() => {
        generatePublicFirebaseConfig({ env: process.env, distDir: testDistDir });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);

      const targetPath = path.join(testDistDir, '_staging_config', 'public-firebase-config');
      expect(fs.existsSync(targetPath)).toBe(false);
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

      expect(() => {
        generatePublicFirebaseConfig({ env: process.env, distDir: testDistDir });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);

      const targetPath = path.join(testDistDir, '_staging_config', 'public-firebase-config');
      expect(fs.existsSync(targetPath)).toBe(false);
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

      expect(() => {
        generatePublicFirebaseConfig({ env: process.env, distDir: testDistDir });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);

      const targetPath = path.join(testDistDir, '_staging_config', 'public-firebase-config');
      expect(fs.existsSync(targetPath)).toBe(false);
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

    // 2. Public Firebase Config Generator branch guard
    it('public-firebase-config: ACCEPTS approved branch in Preview', () => {
      const testDistDir = path.resolve(__dirname, '../../dist-unit-test-branch-approved');
      try {
        if (fs.existsSync(testDistDir)) fs.rmSync(testDistDir, { recursive: true, force: true });
        fs.mkdirSync(testDistDir, { recursive: true });

        const res = generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: approvedBranch,
            FIREBASE_WEB_CONFIG: JSON.stringify({
              apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
              authDomain: actualStagingAuthDomain,
              projectId: actualStagingProjectId,
              storageBucket: `${actualStagingProjectId}.firebasestorage.app`,
              messagingSenderId: '811256835595',
              appId: '1:811256835595:web:f4272957f3d797b09da10e'
            })
          },
          distDir: testDistDir
        });
        expect(res.success).toBe(true);
        expect(fs.existsSync(path.join(testDistDir, '_staging_config', 'public-firebase-config'))).toBe(true);
      } finally {
        if (fs.existsSync(testDistDir)) fs.rmSync(testDistDir, { recursive: true, force: true });
      }
    });

    it('public-firebase-config: Conditionally skips unauthorized branch in Preview', () => {
      const testDistDir = path.resolve(__dirname, '../../dist-unit-test-branch-unauth');
      try {
        if (fs.existsSync(testDistDir)) fs.rmSync(testDistDir, { recursive: true, force: true });
        fs.mkdirSync(testDistDir, { recursive: true });

        const res = generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/unauthorized-branch',
            FIREBASE_WEB_CONFIG: JSON.stringify({
              apiKey: 'AIzaSy123',
              authDomain: actualStagingAuthDomain,
              projectId: actualStagingProjectId
            })
          },
          distDir: testDistDir
        });
        expect(res.skipped).toBe(true);
        expect(res.reason).toBe('unauthorized_branch');
        expect(fs.existsSync(path.join(testDistDir, '_staging_config', 'public-firebase-config'))).toBe(false);
      } finally {
        if (fs.existsSync(testDistDir)) fs.rmSync(testDistDir, { recursive: true, force: true });
      }
    });

    it('public-firebase-config: Conditionally skips missing branch variable', () => {
      const testDistDir = path.resolve(__dirname, '../../dist-unit-test-branch-missing');
      try {
        if (fs.existsSync(testDistDir)) fs.rmSync(testDistDir, { recursive: true, force: true });
        fs.mkdirSync(testDistDir, { recursive: true });

        const res = generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'preview',
            // Missing VERCEL_GIT_COMMIT_REF
            FIREBASE_WEB_CONFIG: JSON.stringify({
              apiKey: 'AIzaSy123',
              authDomain: actualStagingAuthDomain,
              projectId: actualStagingProjectId
            })
          },
          distDir: testDistDir
        });
        expect(res.skipped).toBe(true);
        expect(res.reason).toBe('unauthorized_branch');
        expect(fs.existsSync(path.join(testDistDir, '_staging_config', 'public-firebase-config'))).toBe(false);
      } finally {
        if (fs.existsSync(testDistDir)) fs.rmSync(testDistDir, { recursive: true, force: true });
      }
    });

    it('public-firebase-config: Conditionally skips empty branch variable', () => {
      const testDistDir = path.resolve(__dirname, '../../dist-unit-test-branch-empty');
      try {
        if (fs.existsSync(testDistDir)) fs.rmSync(testDistDir, { recursive: true, force: true });
        fs.mkdirSync(testDistDir, { recursive: true });

        const res = generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: '  ',
            FIREBASE_WEB_CONFIG: JSON.stringify({
              apiKey: 'AIzaSy123',
              authDomain: actualStagingAuthDomain,
              projectId: actualStagingProjectId
            })
          },
          distDir: testDistDir
        });
        expect(res.skipped).toBe(true);
        expect(res.reason).toBe('unauthorized_branch');
        expect(fs.existsSync(path.join(testDistDir, '_staging_config', 'public-firebase-config'))).toBe(false);
      } finally {
        if (fs.existsSync(testDistDir)) fs.rmSync(testDistDir, { recursive: true, force: true });
      }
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

  describe('7. Option A Decoupled Routing, Atomicity & Local Development (Extension Tests 36-43)', () => {
    const testDistDir = path.resolve(__dirname, '../../dist-unit-test-temp-ext');
    beforeEach(() => {
      if (fs.existsSync(testDistDir)) {
        fs.rmSync(testDistDir, { recursive: true, force: true });
      }
      fs.mkdirSync(testDistDir, { recursive: true });
    });
    afterEach(() => {
      if (fs.existsSync(testDistDir)) {
        fs.rmSync(testDistDir, { recursive: true, force: true });
      }
    });

    it('Test 36: Generator Atomicity: verifies atomic write and cleanup on write/rename failure', () => {
      // 1. Happy path: Writes to temp file first, renames to target, leaves no temp files
      const validConfig = JSON.stringify({
        apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId,
        appId: '1:811256835595:web:f4272957f3d797b09da10e',
        messagingSenderId: '811256835595'
      });

      const resHappy = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_WEB_CONFIG: validConfig
        },
        distDir: testDistDir
      });
      expect(resHappy.success).toBe(true);
      const stagingDir = path.join(testDistDir, '_staging_config');
      const filesHappy = fs.readdirSync(stagingDir);
      expect(filesHappy).toEqual(['public-firebase-config']);

      // 2. Failure simulation during writeFileSync:
      // When writeFileSync throws, temp and target files must be cleaned up / absent
      fs.rmSync(testDistDir, { recursive: true, force: true });
      fs.mkdirSync(testDistDir, { recursive: true });

      const mockFsWriteFail = {
        ...fs,
        writeFileSync: vi.fn(() => {
          throw new Error('EACCES: permission denied, write');
        })
      };

      expect(() => {
        generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            FIREBASE_WEB_CONFIG: validConfig
          },
          distDir: testDistDir,
          fsModule: mockFsWriteFail
        });
      }).toThrow(/EACCES: permission denied/);

      if (fs.existsSync(stagingDir)) {
        const remaining = fs.readdirSync(stagingDir);
        expect(remaining.filter(f => f.includes('.tmp'))).toHaveLength(0);
        expect(remaining.filter(f => f === 'public-firebase-config')).toHaveLength(0);
      }

      // 3. Failure simulation during renameSync:
      // When renameSync throws after temp file is written, error handler must unlink temp file
      fs.rmSync(testDistDir, { recursive: true, force: true });
      fs.mkdirSync(testDistDir, { recursive: true });

      let writtenTempFile = null;
      const mockFsRenameFail = {
        ...fs,
        writeFileSync: (filePath, data, encoding) => {
          writtenTempFile = filePath;
          fs.writeFileSync(filePath, data, encoding);
        },
        renameSync: vi.fn(() => {
          throw new Error('EBUSY: resource busy or locked, rename');
        })
      };

      expect(() => {
        generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            FIREBASE_WEB_CONFIG: validConfig
          },
          distDir: testDistDir,
          fsModule: mockFsRenameFail
        });
      }).toThrow(/EBUSY: resource busy or locked/);

      // Verify temp file was cleaned up by catch block
      if (writtenTempFile) {
        expect(fs.existsSync(writtenTempFile)).toBe(false);
      }
      if (fs.existsSync(stagingDir)) {
        const filesAfterRenameFail = fs.readdirSync(stagingDir);
        expect(filesAfterRenameFail.filter(f => f.includes('.tmp'))).toHaveLength(0);
        expect(filesAfterRenameFail.filter(f => f === 'public-firebase-config')).toHaveLength(0);
      }
    });

    it('Test 37: Production Build Leak Check: throws ERR_PROD_LEAK if internal staging folder or public config exists in prod', () => {
      // 1. Internal staging folder leak check
      const stagingDir = path.join(testDistDir, '_staging_config');
      fs.mkdirSync(stagingDir, { recursive: true });
      fs.writeFileSync(path.join(stagingDir, 'public-firebase-config'), 'dummy', 'utf8');

      expect(() => {
        generatePublicFirebaseConfig({
          env: { VERCEL_ENV: 'production' },
          distDir: testDistDir
        });
      }).toThrow(/ERR_PROD_LEAK.*Staging config directory/);

      // Clean up internal staging dir
      fs.rmSync(stagingDir, { recursive: true, force: true });

      // 2. Public path dist/api/public-firebase-config leak check
      const apiDir = path.join(testDistDir, 'api');
      fs.mkdirSync(apiDir, { recursive: true });
      fs.writeFileSync(path.join(apiDir, 'public-firebase-config'), 'dummy', 'utf8');

      expect(() => {
        generatePublicFirebaseConfig({
          env: { VERCEL_ENV: 'production' },
          distDir: testDistDir
        });
      }).toThrow(/ERR_PROD_LEAK.*Staging public config/);

      // 3. Public path dist/api/public-firebase-config.json leak check
      fs.unlinkSync(path.join(apiDir, 'public-firebase-config'));
      fs.writeFileSync(path.join(apiDir, 'public-firebase-config.json'), 'dummy', 'utf8');

      expect(() => {
        generatePublicFirebaseConfig({
          env: { VERCEL_ENV: 'production' },
          distDir: testDistDir
        });
      }).toThrow(/ERR_PROD_LEAK.*Staging public config/);
    });

    it('Test 38: Unauthorized Preview Branch: client fails closed with ERR_PREVIEW_CONFIG_MISSING when config was skipped', () => {
      const genResult = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/unauthorized-branch',
          FIREBASE_WEB_CONFIG: JSON.stringify({
            apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
            authDomain: actualStagingAuthDomain,
            projectId: actualStagingProjectId,
            appId: '1:811256835595:web:f4272957f3d797b09da10e',
            messagingSenderId: '811256835595'
          })
        },
        distDir: testDistDir
      });
      expect(genResult.skipped).toBe(true);

      // Client resolver fails closed without config
      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'smartwill-unauthorized.vercel.app',
          config: null
        });
      }).toThrow(/ERR_PREVIEW_CONFIG_MISSING/);
    });

    it('Test 39: Public Path Safety: verifies neither /api/public-firebase-config nor .json file is ever created on disk', () => {
      const res = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_WEB_CONFIG: JSON.stringify({
            apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
            authDomain: actualStagingAuthDomain,
            projectId: actualStagingProjectId,
            appId: '1:811256835595:web:f4272957f3d797b09da10e',
            messagingSenderId: '811256835595'
          })
        },
        distDir: testDistDir
      });
      expect(res.success).toBe(true);

      // Emitted in internal path
      expect(fs.existsSync(path.join(testDistDir, '_staging_config', 'public-firebase-config'))).toBe(true);

      // NEVER emitted in public API path
      expect(fs.existsSync(path.join(testDistDir, 'api', 'public-firebase-config'))).toBe(false);
      expect(fs.existsSync(path.join(testDistDir, 'api', 'public-firebase-config.json'))).toBe(false);
    });

    it('Test 40: Local Development Build: generates public config from FIREBASE_DEV_WEB_CONFIG and enables localhost auth', () => {
      const devConfig = {
        apiKey: 'AIzaSyDevKey123',
        authDomain: 'smartwill-india-dev.firebaseapp.com',
        projectId: 'smartwill-india-dev',
        appId: '1:dev:web:123',
        messagingSenderId: '987654321',
        storageBucket: 'smartwill-india-dev.firebasestorage.app'
      };

      const res = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'development',
          NODE_ENV: 'development',
          FIREBASE_DEV_WEB_CONFIG: JSON.stringify(devConfig)
        },
        distDir: testDistDir
      });

      expect(res.success).toBe(true);
      expect(res.env).toBe('development');
      const emittedPath = path.join(testDistDir, '_staging_config', 'public-firebase-config');
      expect(fs.existsSync(emittedPath)).toBe(true);

      const parsedEmitted = JSON.parse(fs.readFileSync(emittedPath, 'utf8'));
      expect(parsedEmitted.projectId).toBe('smartwill-india-dev');
      expect(parsedEmitted.authDomain).toBe('smartwill-india-dev.firebaseapp.com');

      // Verify resolveClientFirebaseConfig accepts the emitted config on localhost
      const clientResolution = resolveClientFirebaseConfig({
        hostname: 'localhost',
        config: parsedEmitted
      });
      expect(clientResolution.env).toBe('development');
      expect(clientResolution.config.projectId).toBe('smartwill-india-dev');
    });

    it('Test 41: Local Development Isolation Guard: rejects production project/authDomain and skips safely when config unset', () => {
      // 1. Rejects production project in FIREBASE_DEV_WEB_CONFIG
      expect(() => {
        generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'development',
            FIREBASE_DEV_WEB_CONFIG: JSON.stringify({
              apiKey: 'AIzaSyKey',
              authDomain: 'smartwill-india-dev.firebaseapp.com',
              projectId: 'smartwill-india', // FORBIDDEN IN DEV
              appId: '1:dev:web',
              messagingSenderId: '123'
            })
          },
          distDir: testDistDir
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION.*Production Firebase project is strictly forbidden/);

      // 2. Rejects production authDomain in FIREBASE_DEV_WEB_CONFIG
      expect(() => {
        generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'development',
            FIREBASE_DEV_WEB_CONFIG: JSON.stringify({
              apiKey: 'AIzaSyKey',
              authDomain: 'smartwill-india.firebaseapp.com', // FORBIDDEN IN DEV
              projectId: 'smartwill-india-dev',
              appId: '1:dev:web',
              messagingSenderId: '123'
            })
          },
          distDir: testDistDir
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION.*Production authDomain is strictly forbidden/);

      // 3. Skips safely when FIREBASE_DEV_WEB_CONFIG is unset in local dev
      const resUnset = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'development',
          NODE_ENV: 'development'
        },
        distDir: testDistDir
      });
      expect(resUnset.skipped).toBe(true);
      expect(resUnset.reason).toBe('dev_config_missing');
    });

    it('Test 42: Build Script Import Safety: importing build-dist.cjs in fresh process does NOT wipe dist/ or run build', () => {
      const cp = require('child_process');
      const repoDistDir = path.resolve(__dirname, '../../dist');
      if (!fs.existsSync(repoDistDir)) {
        fs.mkdirSync(repoDistDir, { recursive: true });
      }

      const sentinelPath = path.join(repoDistDir, `.import-safety-sentinel-${Date.now()}.txt`);
      const sentinelContent = `sentinel_${Date.now()}_${Math.random()}`;
      fs.writeFileSync(sentinelPath, sentinelContent, 'utf8');

      try {
        const buildScriptPath = path.resolve(__dirname, '../../scripts/build-dist.cjs');
        const nodeScript = [
          `const mod = require(${JSON.stringify(buildScriptPath)});`,
          `if (typeof mod.generatePublicFirebaseConfig !== 'function') process.exit(2);`,
          `if (typeof mod.runBuild !== 'function') process.exit(3);`,
          `if (typeof mod.countFiles !== 'function') process.exit(4);`,
          `if (typeof mod.optimizeJs !== 'function') process.exit(5);`,
          `if (typeof mod.cleanForbiddenItems !== 'function') process.exit(6);`,
          `process.exit(0);`
        ].join('\n');

        const result = cp.spawnSync(process.execPath, ['-e', nodeScript], {
          cwd: path.resolve(__dirname, '../..'),
          encoding: 'utf8',
          timeout: 10000
        });

        // 1. Subprocess exited successfully (code 0)
        expect(result.status).toBe(0);
        expect(result.error).toBeUndefined();

        // 2. Build routine did not execute (no build log output)
        expect(result.stdout).not.toContain('==> SmartWill India dist build starting...');
        expect(result.stdout).not.toContain('==> Removing old dist/...');

        // 3. Sentinel file in actual dist/ directory remained intact and unmodified
        expect(fs.existsSync(sentinelPath)).toBe(true);
        expect(fs.readFileSync(sentinelPath, 'utf8')).toBe(sentinelContent);
      } finally {
        // 4. Safe cleanup of sentinel file
        if (fs.existsSync(sentinelPath)) {
          try {
            fs.unlinkSync(sentinelPath);
          } catch (_) {}
        }
      }
    });

    it('Test 43: Vercel Configuration Schema Validation: verifies vercel.json structure, host anchors, and cleanUrls compatibility', () => {
      const { z } = require('zod');
      const vercelJsonPath = path.resolve(__dirname, '../../vercel.json');
      const raw = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf8'));

      const HasConditionSchema = z.object({
        type: z.enum(['host', 'header', 'cookie', 'query']),
        value: z.string().min(1),
        key: z.string().optional()
      });

      const RedirectRuleSchema = z.object({
        source: z.string().min(1),
        destination: z.string().min(1),
        permanent: z.boolean(),
        has: z.array(HasConditionSchema).optional()
      });

      const RewriteRuleSchema = z.object({
        source: z.string().min(1),
        destination: z.string().min(1),
        has: z.array(HasConditionSchema).optional()
      });

      const HeaderRuleSchema = z.object({
        source: z.string().min(1),
        headers: z.array(z.object({
          key: z.string().min(1),
          value: z.string().min(1)
        }))
      });

      const VercelConfigSchema = z.object({
        buildCommand: z.string().min(1),
        outputDirectory: z.string().min(1),
        cleanUrls: z.boolean(),
        trailingSlash: z.boolean(),
        redirects: z.array(RedirectRuleSchema),
        rewrites: z.array(RewriteRuleSchema),
        headers: z.array(HeaderRuleSchema)
      });

      // Validates against complete Vercel schema
      const parseResult = VercelConfigSchema.safeParse(raw);
      expect(parseResult.success).toBe(true);

      // Verify specific security controls:
      // 1. Anchored production host regex
      const prodHostRegex = '^(smartwillindia\\.in|www\\.smartwillindia\\.in)$';
      const prodRedirects = raw.redirects.filter(r =>
        r.has && r.has.some(h => h.type === 'host' && h.value === prodHostRegex)
      );
      expect(prodRedirects).toHaveLength(3);
      expect(prodRedirects.every(r => r.destination === '/404')).toBe(true);

      // 2. Preview / Localhost rewrite rule
      const publicConfigRewrite = raw.rewrites.find(r => r.source === '/api/public-firebase-config');
      expect(publicConfigRewrite).toBeDefined();
      expect(publicConfigRewrite.destination).toBe('/_staging_config/public-firebase-config');
      const hostCond = publicConfigRewrite.has.find(h => h.type === 'host');
      expect(hostCond).toBeDefined();
      const hostRegex = new RegExp(hostCond.value);
      expect(hostRegex.test('preview-branch-1.vercel.app')).toBe(true);
      expect(hostRegex.test('localhost')).toBe(true);
      expect(hostRegex.test('localhost:3000')).toBe(true);
      expect(hostRegex.test('127.0.0.1')).toBe(true);
      expect(hostRegex.test('smartwillindia.in')).toBe(false);

      // 3. Content-Type and Cache-Control headers
      const stagingHeaderRule = raw.headers.find(h => h.source === '/_staging_config/public-firebase-config');
      expect(stagingHeaderRule).toBeDefined();
      expect(stagingHeaderRule.headers.find(h => h.key === 'Content-Type')?.value).toBe('application/json; charset=utf-8');
      expect(stagingHeaderRule.headers.find(h => h.key === 'Cache-Control')?.value).toBe('no-store, max-age=0, must-revalidate');
    });

    it('Test 44: Environment Classification Precedence Matrix: verifies VERCEL_ENV strictly takes precedence over NODE_ENV', () => {
      const validStagingConfig = JSON.stringify({
        apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId,
        appId: '1:811256835595:web:f4272957f3d797b09da10e',
        messagingSenderId: '811256835595'
      });

      const validDevConfig = JSON.stringify({
        apiKey: 'AIzaSyDevKey123',
        authDomain: 'smartwill-india-dev.firebaseapp.com',
        projectId: 'smartwill-india-dev',
        appId: '1:dev:web:123',
        messagingSenderId: '987654321'
      });

      const approvedBranch = 'feature/wp44-preview-download-integration';

      // 1. Combination 1: VERCEL_ENV=preview, NODE_ENV=production -> Generates staging config
      // Proves NODE_ENV=production does NOT override an explicit Preview environment
      fs.rmSync(testDistDir, { recursive: true, force: true });
      fs.mkdirSync(testDistDir, { recursive: true });

      const resComb1 = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'preview',
          NODE_ENV: 'production',
          VERCEL_GIT_COMMIT_REF: approvedBranch,
          FIREBASE_WEB_CONFIG: validStagingConfig
        },
        distDir: testDistDir
      });

      expect(resComb1.success).toBe(true);
      const emittedComb1 = path.join(testDistDir, '_staging_config', 'public-firebase-config');
      expect(fs.existsSync(emittedComb1)).toBe(true);
      const parsedComb1 = JSON.parse(fs.readFileSync(emittedComb1, 'utf8'));
      expect(parsedComb1.projectId).toBe(actualStagingProjectId);

      // 2. Combination 2: VERCEL_ENV=production, NODE_ENV=production -> Do not generate staging config
      fs.rmSync(testDistDir, { recursive: true, force: true });
      fs.mkdirSync(testDistDir, { recursive: true });

      const resComb2 = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'production',
          NODE_ENV: 'production',
          VERCEL_GIT_COMMIT_REF: approvedBranch,
          FIREBASE_WEB_CONFIG: validStagingConfig
        },
        distDir: testDistDir
      });

      expect(resComb2.skipped).toBe(true);
      expect(resComb2.reason).toBe('production');
      expect(fs.existsSync(path.join(testDistDir, '_staging_config'))).toBe(false);

      // 3. Combination 3: VERCEL_ENV absent, NODE_ENV=development -> Follows local development rules
      // 3a. With FIREBASE_DEV_WEB_CONFIG -> generates dev config
      fs.rmSync(testDistDir, { recursive: true, force: true });
      fs.mkdirSync(testDistDir, { recursive: true });

      const resComb3a = generatePublicFirebaseConfig({
        env: {
          NODE_ENV: 'development',
          FIREBASE_DEV_WEB_CONFIG: validDevConfig
        },
        distDir: testDistDir
      });

      expect(resComb3a.success).toBe(true);
      expect(resComb3a.env).toBe('development');
      const emittedComb3a = path.join(testDistDir, '_staging_config', 'public-firebase-config');
      expect(fs.existsSync(emittedComb3a)).toBe(true);
      const parsedComb3a = JSON.parse(fs.readFileSync(emittedComb3a, 'utf8'));
      expect(parsedComb3a.projectId).toBe('smartwill-india-dev');

      // 3b. Without FIREBASE_DEV_WEB_CONFIG -> skips safely with dev_config_missing
      fs.rmSync(testDistDir, { recursive: true, force: true });
      fs.mkdirSync(testDistDir, { recursive: true });

      const resComb3b = generatePublicFirebaseConfig({
        env: {
          NODE_ENV: 'development'
        },
        distDir: testDistDir
      });

      expect(resComb3b.skipped).toBe(true);
      expect(resComb3b.reason).toBe('dev_config_missing');
      expect(fs.existsSync(path.join(testDistDir, '_staging_config'))).toBe(false);

      // 4. Combination 4: VERCEL_ENV=preview, NODE_ENV=development -> Generates staging config
      fs.rmSync(testDistDir, { recursive: true, force: true });
      fs.mkdirSync(testDistDir, { recursive: true });

      const resComb4 = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'preview',
          NODE_ENV: 'development',
          VERCEL_GIT_COMMIT_REF: approvedBranch,
          FIREBASE_WEB_CONFIG: validStagingConfig
        },
        distDir: testDistDir
      });

      expect(resComb4.success).toBe(true);
      const emittedComb4 = path.join(testDistDir, '_staging_config', 'public-firebase-config');
      expect(fs.existsSync(emittedComb4)).toBe(true);
      const parsedComb4 = JSON.parse(fs.readFileSync(emittedComb4, 'utf8'));
      expect(parsedComb4.projectId).toBe(actualStagingProjectId);

      // 5. Extra Boundary: VERCEL_ENV absent, NODE_ENV=production -> Fail-closed to production isolation
      fs.rmSync(testDistDir, { recursive: true, force: true });
      fs.mkdirSync(testDistDir, { recursive: true });

      const resComb5 = generatePublicFirebaseConfig({
        env: {
          NODE_ENV: 'production',
          FIREBASE_WEB_CONFIG: validStagingConfig
        },
        distDir: testDistDir
      });

      expect(resComb5.skipped).toBe(true);
      expect(resComb5.reason).toBe('production');
      expect(fs.existsSync(path.join(testDistDir, '_staging_config'))).toBe(false);
    });

    it('Test 45: Restored Minifier Safety Verification: verifies original comment stripping preserves URLs and strings with slashes on disk', () => {
      const testJsDir = path.join(testDistDir, 'js');
      fs.mkdirSync(testJsDir, { recursive: true });
      const sampleJsFile = path.join(testJsDir, 'sample-script.js');

      const sampleJsContent = [
        '// Full line comment to remove',
        '   // Indented comment to remove',
        '/* Block comment',
        '   to remove */',
        'const apiUrl = "https://sandbox.cashfree.com/pg/orders";',
        'const ratio = 10 / 2;',
        'const greeting = "Hello // world";'
      ].join('\n');

      fs.writeFileSync(sampleJsFile, sampleJsContent, 'utf8');

      // Call production optimizeJs exported from build-dist.cjs
      optimizeJs(testJsDir, testDistDir);

      const minified = fs.readFileSync(sampleJsFile, 'utf8');

      expect(minified).not.toContain('Full line comment to remove');
      expect(minified).not.toContain('Indented comment to remove');
      expect(minified).not.toContain('Block comment');
      expect(minified).toContain('const apiUrl = "https://sandbox.cashfree.com/pg/orders";');
      expect(minified).toContain('const ratio = 10 / 2;');
      expect(minified).toContain('const greeting = "Hello // world";');
    });

    it('Test 46: Client Auth Lifecycle & Classification: verifies test-only pre-injection capability, fail-closed un-injected 404, and classifies vercel dev routing as unsupported', async () => {
      const devConfig = {
        apiKey: 'AIzaSyDevKey123',
        authDomain: 'smartwill-india-dev.firebaseapp.com',
        projectId: 'smartwill-india-dev',
        appId: '1:dev:web:123',
        messagingSenderId: '987654321'
      };

      const mockApp = {
        options: { ...devConfig },
        name: '[DEFAULT]'
      };
      const mockAuth = {
        onAuthStateChanged: vi.fn(),
        getRedirectResult: vi.fn().mockResolvedValue(null)
      };

      const originalLocation = window.location;
      const originalFetch = global.fetch;

      try {
        // Setup mock window.location for localhost
        delete window.location;
        window.location = { hostname: 'localhost' };

        // 1. Classification & Verification: Pre-Injection is a Test-Only Capability
        // Repository audit confirms NO standalone developer startup harness or script exists in the codebase.
        // Pre-injection via window.SMARTWILL_FIREBASE_CONFIG is strictly a TEST-ONLY CAPABILITY (used by Vitest/JSDOM suites).
        // When pre-injected in tests, initAuthService() completely bypasses fetch (0 network calls)
        // and initializes Firebase without passing any manual argument to resolveClientFirebaseConfig().
        _resetAuthServiceForTesting();
        window.SMARTWILL_FIREBASE_CONFIG = { ...devConfig };
        window.firebase = {
          apps: [],
          initializeApp: vi.fn(() => mockApp),
          app: vi.fn(() => mockApp),
          auth: vi.fn(() => mockAuth)
        };
        const fetchSpy = vi.fn();
        global.fetch = fetchSpy;

        await initAuthService();

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(window.firebase.initializeApp).toHaveBeenCalledWith(
          expect.objectContaining({
            projectId: 'smartwill-india-dev',
            authDomain: 'smartwill-india-dev.firebaseapp.com'
          })
        );

        // 2. Unsupported Ordinary vercel dev Route: Un-injected Localhost Fails Closed on 404
        // Because no developer harness exists and vercel dev does NOT evaluate host-conditioned rewrites ("has"),
        // ordinary local development under vercel dev is EXPLICITLY UNSUPPORTED.
        // An un-injected request to /api/public-firebase-config receives HTTP 404.
        // initAuthService() MUST throw ERR_CLIENT_CONFIG_FETCH_FAILED and FAIL CLOSED (zero fallback to production).
        _resetAuthServiceForTesting();
        delete window.SMARTWILL_FIREBASE_CONFIG;
        window.firebase = {
          apps: [],
          initializeApp: vi.fn(() => mockApp),
          app: vi.fn(() => mockApp),
          auth: vi.fn(() => mockAuth)
        };
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 404,
          statusText: 'Not Found'
        });

        await expect(initAuthService()).rejects.toThrow(/ERR_CLIENT_CONFIG_FETCH_FAILED.*404/);
        expect(window.firebase.initializeApp).not.toHaveBeenCalled();

        // 3. Optional Local Dev Proxy / Mock Route (HTTP 200 OK):
        // If an external dev proxy serves /api/public-firebase-config, initAuthService()
        // fetches the endpoint, populates window.SMARTWILL_FIREBASE_CONFIG, and initializes Firebase.
        _resetAuthServiceForTesting();
        delete window.SMARTWILL_FIREBASE_CONFIG;
        window.firebase = {
          apps: [],
          initializeApp: vi.fn(() => mockApp),
          app: vi.fn(() => mockApp),
          auth: vi.fn(() => mockAuth)
        };
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({ ...devConfig })
        });

        await initAuthService();

        expect(global.fetch).toHaveBeenCalledWith(
          '/api/public-firebase-config',
          expect.objectContaining({ cache: 'no-store' })
        );
        expect(window.SMARTWILL_FIREBASE_CONFIG).toEqual(devConfig);
        expect(window.firebase.initializeApp).toHaveBeenCalledWith(
          expect.objectContaining({
            projectId: 'smartwill-india-dev',
            authDomain: 'smartwill-india-dev.firebaseapp.com'
          })
        );

        // 4. Vercel Configuration & Explicit Classification of vercel dev CLI Limitation:
        // vercel.json preserves the host-conditioned rewrite for deployed preview environments (*.vercel.app).
        // Deployed Vercel Edge natively evaluates "has" host conditions.
        // Documented Vercel CLI Limitation: vercel dev does NOT evaluate "has" host conditions locally,
        // so ordinary un-injected local endpoint routing is explicitly classified as UNSUPPORTED.
        const vercelJsonPath = path.resolve(__dirname, '../../vercel.json');
        const vercelConfig = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf8'));
        const rewrite = vercelConfig.rewrites.find(r => r.source === '/api/public-firebase-config');
        expect(rewrite).toBeDefined();
        expect(rewrite.has).toBeDefined();
        expect(rewrite.has[0].type).toBe('host');
        expect(rewrite.destination).toBe('/_staging_config/public-firebase-config');
      } finally {
        _resetAuthServiceForTesting();
        delete window.SMARTWILL_FIREBASE_CONFIG;
        delete window.firebase;
        window.location = originalLocation;
        global.fetch = originalFetch;
      }
    });

    it('Test 47: Production Build Safety: verifies restoration of forbidden-item removal and production staging-config absence', () => {
      const approvedBranch = 'feature/wp44-preview-download-integration';
      const validStagingConfig = JSON.stringify({
        apiKey: 'AIzaSyAij0dF6S-l2Ycug0BatnGTrBmUtWsEXxQ',
        authDomain: actualStagingAuthDomain,
        projectId: actualStagingProjectId,
        appId: '1:811256835595:web:f4272957f3d797b09da10e',
        messagingSenderId: '811256835595'
      });

      // 1. Verify cleanForbiddenItems on dummy directory containing all forbidden files & folders
      const testSafetyDir = path.join(testDistDir, 'safety-test');
      fs.mkdirSync(testSafetyDir, { recursive: true });

      const forbiddenFiles = [
        'capacitor.config.json',
        'package.json',
        'package-lock.json',
        'vercel.json',
        'firestore.rules'
      ];
      const forbiddenDirs = [
        'node_modules',
        '.git',
        'android',
        'ios',
        'api',
        'scripts',
        '.vercel'
      ];

      for (const f of forbiddenFiles) {
        fs.writeFileSync(path.join(testSafetyDir, f), 'forbidden_content', 'utf8');
      }
      for (const d of forbiddenDirs) {
        const sub = path.join(testSafetyDir, d);
        fs.mkdirSync(sub, { recursive: true });
        fs.writeFileSync(path.join(sub, 'dummy.txt'), 'dummy', 'utf8');
      }

      // Allowed file must survive
      fs.writeFileSync(path.join(testSafetyDir, 'index.html'), '<html>allowed</html>', 'utf8');

      const removed = cleanForbiddenItems(testSafetyDir);

      expect(removed).toHaveLength(forbiddenFiles.length + forbiddenDirs.length);
      for (const f of forbiddenFiles) {
        expect(fs.existsSync(path.join(testSafetyDir, f))).toBe(false);
      }
      for (const d of forbiddenDirs) {
        expect(fs.existsSync(path.join(testSafetyDir, d))).toBe(false);
      }
      expect(fs.existsSync(path.join(testSafetyDir, 'index.html'))).toBe(true);

      // 2. Verify Production Build strictly never contains _staging_config
      const prodDistDir = path.join(testDistDir, 'prod-dist');
      fs.mkdirSync(prodDistDir, { recursive: true });

      const prodResult = generatePublicFirebaseConfig({
        env: {
          VERCEL_ENV: 'production',
          NODE_ENV: 'production',
          VERCEL_GIT_COMMIT_REF: approvedBranch,
          FIREBASE_WEB_CONFIG: validStagingConfig
        },
        distDir: prodDistDir
      });

      expect(prodResult.skipped).toBe(true);
      expect(prodResult.reason).toBe('production');
      expect(fs.existsSync(path.join(prodDistDir, '_staging_config'))).toBe(false);
      expect(fs.existsSync(path.join(prodDistDir, 'api', 'public-firebase-config'))).toBe(false);

      // 3. Verify that if _staging_config somehow existed in production dist, generator throws ERR_PROD_LEAK fail-closed
      const plantedStagingDir = path.join(prodDistDir, '_staging_config');
      fs.mkdirSync(plantedStagingDir, { recursive: true });
      expect(() => {
        generatePublicFirebaseConfig({
          env: {
            VERCEL_ENV: 'production',
            NODE_ENV: 'production'
          },
          distDir: prodDistDir
        });
      }).toThrow(/ERR_PROD_LEAK/);
    });
  });
});
