/**
 * SmartWill India — Stage 4 WP4.4 Proposal Verification Harness (Review 47)
 * tests/unit/stage4FirebaseClientConfig.test.js
 *
 * NOTE: This is a Proposal Verification Test Artifact (packaged under TEST_HARNESS/
 * until formal authorization to modify production repository sources).
 * It verifies the exact architectural specifications defined in:
 * - FIREBASE_STAGING_ISOLATION_PROPOSAL.md (Review 47 Edition)
 *
 * Implements targeted verification requested in ChatGPT Review 45 & 46:
 * 1. Client-Side Firebase Configuration Resolver:
 *    - Rejection of production fallback on localhost (Review 44/45/46 Finding 1)
 *    - Strict requirement of explicit dev/staging configuration
 *    - Rejection of production configuration ('smartwill-india') in Preview
 *    - Strict enforcement of 'smartwill-india-staging' in Preview
 *    - Fail-closed handling of missing configurations and untrusted hostnames
 * 2. Browser Client Caller Integration (js/services/auth.js Finding FB-01):
 *    - Verifies initAuthService() caller lifecycle
 *    - Checks existing app project ID before reuse
 *    - Strictly rejects existing apps targeting the wrong project ID
 * 3. Real Firebase Admin SDK Token Audience Mismatch (Finding FB-03):
 *    - In-process execution of real Firebase Admin SDK verifyIdToken()
 *    - Proves mathematical rejection of tokens with aud: 'smartwill-india' when app is 'smartwill-india-staging'
 *    - Accurately states synthetic JWT boundary and distinguishes from live-signed token test
 * 4. Server-Side Environment Classification & Local Test Isolation (Finding FB-02):
 *    - Strictly forbids GCLOUD_PROJECT === 'smartwill-india' in local execution (prevents ADC leak)
 *    - Requires FIRESTORE_EMULATOR_HOST for local database access
 *    - Pre-existing app project ID mismatch rejection across all modes
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import admin from 'firebase-admin';

// ── 1. EXACT CLIENT CONFIG RESOLVER SPECIFICATION (MATCHES PROPOSAL 3.1) ────
const PROD_FIREBASE_CONFIG = Object.freeze({
  apiKey: "AIzaSyAFUIL7CyBs85Wq52-3Ax87qdzi2prGbV4",
  authDomain: "smartwill-india.firebaseapp.com",
  projectId: "smartwill-india",
  storageBucket: "smartwill-india.firebasestorage.app",
  messagingSenderId: "809704555018",
  appId: "1:809704555018:web:dfc747e0bdd796a5ad15f3",
  measurementId: "G-HGQ9XHMEWH"
});

export function resolveClientFirebaseConfig(optionsOrOverride = {}) {
  let hostname = '';
  let stagingConfig = null;
  let devConfig = null;

  if (optionsOrOverride && typeof optionsOrOverride === 'object') {
    if ('hostname' in optionsOrOverride || 'stagingConfig' in optionsOrOverride || 'devConfig' in optionsOrOverride) {
      hostname = optionsOrOverride.hostname;
      stagingConfig = optionsOrOverride.stagingConfig || null;
      devConfig = optionsOrOverride.devConfig || null;
    } else {
      stagingConfig = optionsOrOverride;
    }
  }
  if (!hostname && typeof window !== 'undefined' && window.location && window.location.hostname) {
    hostname = window.location.hostname;
  }
  hostname = (hostname || '').trim().toLowerCase();

  // 1. Production Domains -> Strict Production Configuration
  if (hostname === 'smartwillindia.in' || hostname === 'www.smartwillindia.in') {
    return { config: PROD_FIREBASE_CONFIG, env: 'production' };
  }

  // 2. Vercel Preview Domains (*.vercel.app)
  if (hostname.endsWith('.vercel.app')) {
    if (!stagingConfig) {
      throw new Error(
        'ERR_PREVIEW_STAGING_CONFIG_MISSING: Staging Firebase configuration for smartwill-india-staging ' +
        'must be explicitly provided for Vercel Preview. Refusing default fallback.'
      );
    }
    if (!stagingConfig.projectId || typeof stagingConfig.projectId !== 'string') {
      throw new Error('ERR_INVALID_STAGING_CONFIG: projectId is missing from staging configuration.');
    }
    if (stagingConfig.projectId === 'smartwill-india') {
      throw new Error(
        'ERR_ENV_ISOLATION_VIOLATION: Production Firebase configuration (smartwill-india) cannot be used in Vercel Preview!'
      );
    }
    if (stagingConfig.projectId !== 'smartwill-india-staging') {
      throw new Error(
        `ERR_PREVIEW_PROJECT_MISMATCH: Vercel Preview strictly requires project 'smartwill-india-staging', ` +
        `got '${stagingConfig.projectId}'.`
      );
    }
    return { config: Object.freeze({ ...stagingConfig }), env: 'staging' };
  }

  // 3. Local Development (localhost / 127.0.0.1) — Review 44/45/46 Finding 1 Resolution
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    if (!devConfig && !stagingConfig) {
      throw new Error(
        'ERR_DEV_CONFIG_MISSING: Local development strictly requires an explicit development or staging ' +
        'Firebase configuration. Zero silent fallback to production credentials.'
      );
    }
    const resolvedConfig = devConfig || stagingConfig;
    if (resolvedConfig.projectId === 'smartwill-india') {
      throw new Error(
        'ERR_ENV_ISOLATION_VIOLATION: Production Firebase project (smartwill-india) cannot be used in local development!'
      );
    }
    return { config: Object.freeze({ ...resolvedConfig }), env: 'development' };
  }

  // 4. Untrusted Origin -> Strict Fail-Closed
  throw new Error(`ERR_UNTRUSTED_CLIENT_ORIGIN: Hostname '${hostname}' is not authorized. Refusing to load Firebase client SDK.`);
}

// ── 2. EXACT CLIENT CALLER INTEGRATION SPECIFICATION (MATCHES PROPOSAL 3.2) ──
function testInitAuthService(mockWindow, options = {}) {
  if (typeof mockWindow.firebase !== 'undefined') {
    // 1. Resolve configuration
    const { config, env } = resolveClientFirebaseConfig(options);

    // 2. Pre-existing app project ID validation (Finding FB-01)
    if (mockWindow.firebase.apps && mockWindow.firebase.apps.length > 0) {
      const existingApp = mockWindow.firebase.app();
      const existingProjectId = existingApp.options && existingApp.options.projectId;

      if (existingProjectId !== config.projectId) {
        throw new Error(
          `ERR_EXISTING_CLIENT_APP_PROJECT_MISMATCH: Existing Firebase Web App is bound to ` +
          `project "${existingProjectId || 'UNKNOWN'}", but current environment (${env}) ` +
          `strictly requires "${config.projectId}". Aborting client authentication initialization.`
        );
      }
      return { app: existingApp, reused: true, env, projectId: existingProjectId };
    }

    // 3. Initialize fresh app
    const app = mockWindow.firebase.initializeApp(config);
    return { app, reused: false, env, projectId: config.projectId };
  }
  return null;
}

// ── 3. EXACT SERVER ADMIN RESOLVER SPECIFICATION (MATCHES PROPOSAL 2.1) ─────
function testInitializeFirebaseAdmin(envVars = {}, existingAdminApps = []) {
  const vercelEnv = (envVars.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = (envVars.NODE_ENV || '').trim().toLowerCase();
  const hasEmulator = Boolean(envVars.FIRESTORE_EMULATOR_HOST);
  const gcloudProject = (envVars.GCLOUD_PROJECT || '').trim();

  let environmentMode = null;
  let expectedProjectId = null;

  if (vercelEnv === 'preview') {
    environmentMode = 'PREVIEW';
    expectedProjectId = 'smartwill-india-staging';
  } else if (vercelEnv === 'production') {
    environmentMode = 'PRODUCTION';
    expectedProjectId = 'smartwill-india';
  } else if (!vercelEnv) {
    if (nodeEnv === 'production') {
      throw new Error(
        'ERR_ENV_ISOLATION_VIOLATION: NODE_ENV is "production" but VERCEL_ENV is missing. ' +
        'Refusing to initialize Firebase Admin without verified cloud environment binding.'
      );
    }

    // Review 46 Finding FB-02 Resolution: Fail-Closed Local Isolation
    // Strictly forbid GCLOUD_PROJECT === 'smartwill-india' in local execution
    if (gcloudProject === 'smartwill-india') {
      throw new Error(
        'ERR_ENV_ISOLATION_VIOLATION: Production Firebase project (smartwill-india) is strictly ' +
        'forbidden in local execution. Refusing to initialize with production credentials.'
      );
    }

    if (hasEmulator) {
      environmentMode = 'LOCAL_EMULATOR';
      expectedProjectId = gcloudProject || 'smartwill-india-dev';
    } else if (nodeEnv === 'test') {
      environmentMode = 'LOCAL_TEST_MOCK';
      expectedProjectId = gcloudProject || 'smartwill-india-dev';
    } else {
      throw new Error(
        'ERR_LOCAL_EMULATOR_REQUIRED: Deployment environment is unrecognized or missing (VERCEL_ENV unset). ' +
        'Local execution strictly requires FIRESTORE_EMULATOR_HOST to prevent ambient production access.'
      );
    }
  } else {
    throw new Error(
      `ERR_INVALID_VERCEL_ENV: Unrecognized VERCEL_ENV value "${vercelEnv}". ` +
      `Only "preview" and "production" are permitted.`
    );
  }

  if (existingAdminApps.length > 0) {
    const existingApp = existingAdminApps[0];
    const existingProjectId = existingApp.options && existingApp.options.projectId;

    if (!existingProjectId || existingProjectId !== expectedProjectId) {
      throw new Error(
        `ERR_EXISTING_APP_PROJECT_MISMATCH: Existing Firebase Admin app is bound to project "${existingProjectId || 'UNKNOWN'}", ` +
        `but current environment mode (${environmentMode}) strictly requires "${expectedProjectId}". Aborting immediately.`
      );
    }

    if (environmentMode === 'LOCAL_EMULATOR' && !hasEmulator) {
      throw new Error(
        'ERR_LOCAL_EMULATOR_REQUIRED: Pre-existing app cannot bypass local emulator requirement.'
      );
    }

    return { mode: environmentMode, projectId: existingProjectId, isExisting: true };
  }

  const rawServiceAccount = envVars.FIREBASE_SERVICE_ACCOUNT;
  if (environmentMode === 'PREVIEW') {
    if (!rawServiceAccount) {
      throw new Error('ERR_ENV_ISOLATION_VIOLATION: FIREBASE_SERVICE_ACCOUNT is mandatory in Vercel Preview.');
    }
    let serviceAccount;
    try {
      serviceAccount = JSON.parse(rawServiceAccount);
    } catch (parseErr) {
      throw new Error(`ERR_MALFORMED_SERVICE_ACCOUNT: Failed to parse FIREBASE_SERVICE_ACCOUNT JSON: ${parseErr.message}`);
    }
    if (serviceAccount.project_id === 'smartwill-india') {
      throw new Error('ERR_ENV_ISOLATION_VIOLATION: Production service account (smartwill-india) detected in Vercel Preview!');
    }
    if (serviceAccount.project_id !== 'smartwill-india-staging') {
      throw new Error(`ERR_UNAUTHORIZED_STAGING_PROJECT: Preview must strictly target 'smartwill-india-staging', got '${serviceAccount.project_id}'.`);
    }
    return { mode: environmentMode, projectId: 'smartwill-india-staging', isExisting: false };
  }

  if (environmentMode === 'PRODUCTION') {
    if (!rawServiceAccount) {
      throw new Error('ERR_ENV_ISOLATION_VIOLATION: FIREBASE_SERVICE_ACCOUNT is mandatory in Vercel Production.');
    }
    const serviceAccount = JSON.parse(rawServiceAccount);
    if (serviceAccount.project_id !== 'smartwill-india') {
      throw new Error(`ERR_ENV_MISMATCH: Production environment requires 'smartwill-india' credentials, got '${serviceAccount.project_id}'.`);
    }
    return { mode: environmentMode, projectId: 'smartwill-india', isExisting: false };
  }

  if (environmentMode === 'LOCAL_EMULATOR' || environmentMode === 'LOCAL_TEST_MOCK') {
    return { mode: environmentMode, projectId: expectedProjectId, isExisting: false };
  }
}

describe('Stage 4 WP4.4: Staging Isolation & Client Configuration Verification (Review 47)', () => {

  // ── SUITE 1: CLIENT CONFIGURATION RESOLVER ─────────────────────────────────
  describe('1. Client Configuration Resolver (js/config/firebaseClientConfig.js)', () => {
    it('1.1 Production domain loads PROD_FIREBASE_CONFIG strictly', () => {
      const res1 = resolveClientFirebaseConfig({ hostname: 'smartwillindia.in' });
      expect(res1.env).toBe('production');
      expect(res1.config.projectId).toBe('smartwill-india');

      const res2 = resolveClientFirebaseConfig({ hostname: 'www.smartwillindia.in' });
      expect(res2.env).toBe('production');
      expect(res2.config.projectId).toBe('smartwill-india');
    });

    it('1.2 Localhost strictly rejects missing dev/staging config (ZERO SILENT FALLBACK TO PRODUCTION)', () => {
      expect(() => resolveClientFirebaseConfig({ hostname: 'localhost' }))
        .toThrow(/ERR_DEV_CONFIG_MISSING/);

      expect(() => resolveClientFirebaseConfig({ hostname: '127.0.0.1' }))
        .toThrow(/ERR_DEV_CONFIG_MISSING/);
    });

    it('1.3 Localhost rejects production project config even if passed as devConfig', () => {
      expect(() => resolveClientFirebaseConfig({
        hostname: 'localhost',
        devConfig: { projectId: 'smartwill-india' }
      })).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('1.4 Localhost accepts explicit development or staging configuration', () => {
      const devConfig = { projectId: 'smartwill-india-dev', apiKey: 'dev-key' };
      const res = resolveClientFirebaseConfig({ hostname: 'localhost', devConfig });
      expect(res.env).toBe('development');
      expect(res.config.projectId).toBe('smartwill-india-dev');
    });

    it('1.5 Vercel Preview (*.vercel.app) strictly rejects missing staging configuration', () => {
      expect(() => resolveClientFirebaseConfig({ hostname: 'smartwill-preview-test.vercel.app' }))
        .toThrow(/ERR_PREVIEW_STAGING_CONFIG_MISSING/);
    });

    it('1.6 Vercel Preview rejects production project configuration (smartwill-india)', () => {
      expect(() => resolveClientFirebaseConfig({
        hostname: 'smartwill-preview-test.vercel.app',
        stagingConfig: { projectId: 'smartwill-india' }
      })).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('1.7 Vercel Preview rejects any project other than smartwill-india-staging', () => {
      expect(() => resolveClientFirebaseConfig({
        hostname: 'smartwill-preview-test.vercel.app',
        stagingConfig: { projectId: 'smartwill-india-dev' }
      })).toThrow(/ERR_PREVIEW_PROJECT_MISMATCH/);
    });

    it('1.8 Vercel Preview succeeds when valid smartwill-india-staging config is provided', () => {
      const validStagingConfig = {
        projectId: 'smartwill-india-staging',
        apiKey: 'staging-key-123',
        authDomain: 'smartwill-india-staging.firebaseapp.com'
      };
      const res = resolveClientFirebaseConfig({
        hostname: 'smartwill-preview-test.vercel.app',
        stagingConfig: validStagingConfig
      });
      expect(res.env).toBe('staging');
      expect(res.config.projectId).toBe('smartwill-india-staging');
      expect(res.config.authDomain).toBe('smartwill-india-staging.firebaseapp.com');
    });

    it('1.9 Untrusted hostnames strictly fail closed', () => {
      expect(() => resolveClientFirebaseConfig({ hostname: 'phishing-smartwill.com' }))
        .toThrow(/ERR_UNTRUSTED_CLIENT_ORIGIN/);
    });
  });

  // ── SUITE 2: CLIENT CALLER INTEGRATION (js/services/auth.js Finding FB-01) ──
  describe('2. Browser Auth Service Caller Integration (Finding FB-01)', () => {
    it('2.1 Fresh initialization initializes app bound to validated config', () => {
      const mockWindow = {
        firebase: {
          apps: [],
          initializeApp: vi.fn((cfg) => ({ options: cfg }))
        }
      };
      const stagingConfig = { projectId: 'smartwill-india-staging', apiKey: 'k' };
      const result = testInitAuthService(mockWindow, { hostname: 'preview.vercel.app', stagingConfig });
      expect(result.reused).toBe(false);
      expect(result.projectId).toBe('smartwill-india-staging');
      expect(mockWindow.firebase.initializeApp).toHaveBeenCalledWith(stagingConfig);
    });

    it('2.2 Existing app with matching projectId is safely reused', () => {
      const existingApp = { options: { projectId: 'smartwill-india-staging' } };
      const mockWindow = {
        firebase: {
          apps: [existingApp],
          app: vi.fn(() => existingApp)
        }
      };
      const stagingConfig = { projectId: 'smartwill-india-staging', apiKey: 'k' };
      const result = testInitAuthService(mockWindow, { hostname: 'preview.vercel.app', stagingConfig });
      expect(result.reused).toBe(true);
      expect(result.projectId).toBe('smartwill-india-staging');
    });

    it('2.3 Existing app with mismatched projectId is REJECTED (fails closed)', () => {
      // Memory has production app, but environment is Preview
      const existingApp = { options: { projectId: 'smartwill-india' } };
      const mockWindow = {
        firebase: {
          apps: [existingApp],
          app: vi.fn(() => existingApp)
        }
      };
      const stagingConfig = { projectId: 'smartwill-india-staging', apiKey: 'k' };
      expect(() => testInitAuthService(mockWindow, { hostname: 'preview.vercel.app', stagingConfig }))
        .toThrow(/ERR_EXISTING_CLIENT_APP_PROJECT_MISMATCH/);
    });
  });

  // ── SUITE 3: REAL FIREBASE ADMIN TOKEN AUDIENCE REJECTION (Finding FB-03) ───
  describe('3. Real Firebase Admin SDK Token Audience Mismatch (Finding FB-03)', () => {
    /**
     * AUDIENCE REJECTION TEST SCOPE & BOUNDARIES (REVIEW 45/46/47 AUDIT):
     * - This test exercises the real Firebase Admin SDK's in-process verifyIdToken() claim validation logic.
     * - It demonstrates that the SDK enforces aud === app.options.projectId before verifying signatures.
     * - LIMITATION: The JWT used in this unit test is synthetically formatted with a placeholder signature.
     *   It proves the SDK's internal audience mismatch rejection path (throwing auth/argument-error),
     *   but DOES NOT demonstrate rejection of an actual live-signed production Google Identity token
     *   against a live Google Identity Platform staging backend, because the staging project
     *   'smartwill-india-staging' has not yet been provisioned in Google Cloud Console.
     */
    it('3.1 Firebase Admin initialized with smartwill-india-staging mathematically rejects aud: smartwill-india', async () => {
      const appName = 'staging-audience-audit-app';
      const stagingAdminApp = admin.initializeApp({ projectId: 'smartwill-india-staging' }, appName);

      const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fake-cert-kid' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({
        iss: 'https://securetoken.google.com/smartwill-india',
        aud: 'smartwill-india', // <--- PRODUCTION AUDIENCE!
        sub: 'usr_adversarial_token_replay',
        auth_time: Math.floor(Date.now() / 1000) - 60,
        exp: Math.floor(Date.now() / 1000) + 3600
      })).toString('base64url');
      const crossProjectToken = `${header}.${payload}.signature_bytes`;

      let thrownError = null;
      try {
        await admin.auth(stagingAdminApp).verifyIdToken(crossProjectToken);
      } catch (err) {
        thrownError = err;
      }

      await stagingAdminApp.delete();

      expect(thrownError).not.toBeNull();
      expect(thrownError.code).toBe('auth/argument-error');
      expect(thrownError.message).toContain('Firebase ID token has incorrect "aud" (audience) claim.');
      expect(thrownError.message).toContain('Expected "smartwill-india-staging" but got "smartwill-india"');
    });
  });

  // ── SUITE 4: SERVER ADMIN LOCAL TEST ISOLATION & ADC LOCKOUT (FB-02) ────────
  describe('4. Server Admin Environment Classification & Local Test Isolation (Finding FB-02)', () => {
    it('4.1 Rejects unrecognized VERCEL_ENV value immediately', () => {
      expect(() => testInitializeFirebaseAdmin({ VERCEL_ENV: 'unexpected' }))
        .toThrow(/ERR_INVALID_VERCEL_ENV/);
    });

    it('4.2 Rejects missing VERCEL_ENV when NODE_ENV is production', () => {
      expect(() => testInitializeFirebaseAdmin({ VERCEL_ENV: '', NODE_ENV: 'production' }))
        .toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('4.3 Strictly rejects GCLOUD_PROJECT="smartwill-india" in local execution (ADC leak protection)', () => {
      expect(() => testInitializeFirebaseAdmin({
        VERCEL_ENV: '',
        NODE_ENV: 'test',
        GCLOUD_PROJECT: 'smartwill-india' // Attemping to target prod locally
      })).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('4.4 Strictly requires FIRESTORE_EMULATOR_HOST when running locally outside test mock', () => {
      expect(() => testInitializeFirebaseAdmin({
        VERCEL_ENV: '',
        NODE_ENV: 'development',
        FIRESTORE_EMULATOR_HOST: '' // Missing emulator!
      })).toThrow(/ERR_LOCAL_EMULATOR_REQUIRED/);
    });

    it('4.5 Allows local execution when FIRESTORE_EMULATOR_HOST is set with safe dev project', () => {
      const res = testInitializeFirebaseAdmin({
        VERCEL_ENV: '',
        NODE_ENV: 'development',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        GCLOUD_PROJECT: 'smartwill-india-dev'
      });
      expect(res.mode).toBe('LOCAL_EMULATOR');
      expect(res.projectId).toBe('smartwill-india-dev');
    });

    it('4.6 Rejects pre-existing Admin app bound to wrong project in Preview', () => {
      const mockExistingApp = { options: { projectId: 'smartwill-india' } };
      expect(() => testInitializeFirebaseAdmin(
        { VERCEL_ENV: 'preview', FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'smartwill-india-staging' }) },
        [mockExistingApp]
      )).toThrow(/ERR_EXISTING_APP_PROJECT_MISMATCH/);
    });

    it('4.7 Rejects pre-existing Admin app bound to wrong project in Production', () => {
      const mockExistingApp = { options: { projectId: 'smartwill-india-staging' } };
      expect(() => testInitializeFirebaseAdmin(
        { VERCEL_ENV: 'production', FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'smartwill-india' }) },
        [mockExistingApp]
      )).toThrow(/ERR_EXISTING_APP_PROJECT_MISMATCH/);
    });

    it('4.8 Rejects missing service account in Preview and Production', () => {
      expect(() => testInitializeFirebaseAdmin({ VERCEL_ENV: 'preview' }))
        .toThrow(/ERR_ENV_ISOLATION_VIOLATION/);

      expect(() => testInitializeFirebaseAdmin({ VERCEL_ENV: 'production' }))
        .toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });
  });
});
