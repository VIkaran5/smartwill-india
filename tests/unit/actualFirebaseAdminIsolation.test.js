/**
 * tests/unit/actualFirebaseAdminIsolation.test.js
 *
 * Mandatory Production-Module Verification for Review 49 Correction B:
 * Directly imports and exercises:
 * - api/_lib/firebase.js: initializeFirebaseAdmin()
 */

import { describe, it, expect, vi } from 'vitest';
const { initializeFirebaseAdmin } = require('../../api/_lib/firebase.js');

describe('Review 49 Correction B — Actual Firebase Admin Isolation', () => {
  const stagingServiceAccount = JSON.stringify({
    project_id: 'smartwill-india-staging-65a7f',
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END PRIVATE KEY-----\n',
    client_email: 'staging-backend@smartwill-india-staging-65a7f.iam.gserviceaccount.com'
  });

  const productionServiceAccount = JSON.stringify({
    project_id: 'smartwill-india',
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END PRIVATE KEY-----\n',
    client_email: 'firebase-adminsdk@smartwill-india.iam.gserviceaccount.com'
  });

  function makeMockSdk({ existingApp = null, initializeAppOptions = null } = {}) {
    return {
      apps: existingApp ? [existingApp] : [],
      app: vi.fn(() => existingApp),
      initializeApp: vi.fn((opts) => {
        return {
          options: opts,
          name: '[DEFAULT]'
        };
      }),
      firestore: vi.fn(() => ({ type: 'firestore-client' })),
      credential: {
        cert: vi.fn((cert) => cert)
      }
    };
  }

  describe('1. Test Mode & Local Emulator Isolation', () => {
    it('REJECTS test mode execution without emulator or injected test double', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            NODE_ENV: 'test'
            // FIRESTORE_EMULATOR_HOST intentionally omitted
          }
        });
      }).toThrow(/ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE/);
    });

    it('ACCEPTS test mode execution when test double is explicitly injected', () => {
      const mockSdk = makeMockSdk();
      const mockTestDouble = { collection: vi.fn() };

      const result = initializeFirebaseAdmin({
        adminSdk: mockSdk,
        testDouble: mockTestDouble,
        env: {
          NODE_ENV: 'test'
        }
      });

      expect(result.mode).toBe('TEST_DOUBLE_INJECTED');
      expect(result.db).toBe(mockTestDouble);
    });

    it('ACCEPTS local emulator mode when FIRESTORE_EMULATOR_HOST is configured on loopback', () => {
      const mockSdk = makeMockSdk();
      const result = initializeFirebaseAdmin({
        adminSdk: mockSdk,
        env: {
          NODE_ENV: 'test',
          FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
          GCLOUD_PROJECT: 'smartwill-india-staging-65a7f'
        }
      });

      expect(result.mode).toBe('LOCAL_EMULATOR');
      expect(result.projectId).toBe('smartwill-india-staging-65a7f');
      expect(mockSdk.initializeApp).toHaveBeenCalledWith({
        projectId: 'smartwill-india-staging-65a7f'
      });
    });

    it('REJECTS non-loopback FIRESTORE_EMULATOR_HOST', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            NODE_ENV: 'test',
            FIRESTORE_EMULATOR_HOST: '192.168.1.100:8080'
          }
        });
      }).toThrow(/ERR_UNSAFE_EMULATOR_HOST/);
    });
  });

  describe('2. Vercel Preview & Production Environment Project Enforcement', () => {
    it('REJECTS Preview environment supplied with Production service account credentials', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            FIREBASE_SERVICE_ACCOUNT: productionServiceAccount // Production credentials!
          }
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('ACCEPTS Preview environment supplied with staging service account credentials', () => {
      const mockSdk = makeMockSdk();
      const result = initializeFirebaseAdmin({
        adminSdk: mockSdk,
        env: {
          VERCEL_ENV: 'preview',
          VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
          FIREBASE_SERVICE_ACCOUNT: stagingServiceAccount
        }
      });

      expect(result.mode).toBe('PREVIEW');
      expect(result.projectId).toBe('smartwill-india-staging-65a7f');
      expect(mockSdk.initializeApp).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'smartwill-india-staging-65a7f'
        })
      );
    });

    it('REJECTS Preview environment supplied with unsuffixed (legacy) staging credentials', () => {
      const mockSdk = makeMockSdk();
      const legacyServiceAccount = JSON.stringify({
        project_id: 'smartwill-india-staging',
        private_key: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END PRIVATE KEY-----\n',
        client_email: 'staging-backend@smartwill-india-staging.iam.gserviceaccount.com'
      });
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            FIREBASE_SERVICE_ACCOUNT: legacyServiceAccount
          }
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('REJECTS Production environment supplied with staging service account credentials', () => {
      const mockSdk = makeMockSdk();
      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'production',
            FIREBASE_SERVICE_ACCOUNT: stagingServiceAccount // Staging in Production!
          }
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('ACCEPTS Production environment supplied with valid Production credentials', () => {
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
      expect(mockSdk.initializeApp).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'smartwill-india'
        })
      );
    });

    it('REJECTS existing Firebase Admin app targeting wrong project ID', () => {
      const wrongExistingApp = {
        options: { projectId: 'wrong-unrelated-project' },
        name: '[DEFAULT]'
      };
      const mockSdk = makeMockSdk({ existingApp: wrongExistingApp });

      expect(() => {
        initializeFirebaseAdmin({
          adminSdk: mockSdk,
          env: {
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
            FIREBASE_SERVICE_ACCOUNT: stagingServiceAccount
          }
        });
      }).toThrow(/ERR_EXISTING_APP_PROJECT_MISMATCH/);
    });
  });
});
