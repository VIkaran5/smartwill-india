/**
 * SmartWill India — In-Package Firebase Admin Acquisition Boundary
 *
 * Strictly self-contained inside `functions/` (zero sibling `../api/**` imports)
 * so both Cloud Functions deployments (`firebase.json` -> source: "functions")
 * and Vercel serverless functions share one consistent, isolated SDK initializer.
 */

'use strict';

const admin = require('firebase-admin');

function fail(code, message) {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  throw error;
}

function parseServiceAccount(raw) {
  if (!raw) return null;
  let account;
  try {
    account = JSON.parse(raw);
  } catch (error) {
    fail('ERR_MALFORMED_SERVICE_ACCOUNT', `FIREBASE_SERVICE_ACCOUNT is not valid JSON (${error.message}).`);
  }
  if (!account || typeof account !== 'object' || typeof account.project_id !== 'string' || !account.project_id.trim()) {
    fail('ERR_INVALID_SERVICE_ACCOUNT', 'Service account must contain a non-empty project_id.');
  }
  return account;
}

function resolveRuntimeDeploymentPolicy(env = process.env) {
  const vercelEnv = String(env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  const emulatorHost = String(env.FIRESTORE_EMULATOR_HOST || '').trim();
  const gcloudProject = String(env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || '').trim();
  const isCloudFunctions = Boolean(env.FUNCTION_TARGET || env.FUNCTION_NAME || env.K_SERVICE);

  if (vercelEnv === 'production' || (!vercelEnv && !emulatorHost && nodeEnv === 'production') || (!emulatorHost && gcloudProject === 'smartwill-india')) {
    const legacyProtectedTest = nodeEnv === 'test' && gcloudProject === 'smartwill-india' && !env.FIREBASE_SERVICE_ACCOUNT && !vercelEnv && !isCloudFunctions;
    if (!legacyProtectedTest) {
      return Object.freeze({ tier: 'PRODUCTION', allowTestDouble: false, requireKeyRing: true, projectId: 'smartwill-india' });
    }
  }
  if (vercelEnv === 'preview') {
    return Object.freeze({ tier: 'PREVIEW', allowTestDouble: false, requireKeyRing: true, projectId: 'smartwill-india-staging-65a7f' });
  }
  if (emulatorHost) {
    return Object.freeze({ tier: 'LOCAL_EMULATOR', allowTestDouble: false, requireKeyRing: false, projectId: gcloudProject || 'smartwill-india-dev' });
  }
  if (nodeEnv === 'test' && !vercelEnv && !isCloudFunctions) {
    return Object.freeze({ tier: 'ISOLATED_UNIT_TEST', allowTestDouble: true, requireKeyRing: false, projectId: gcloudProject || 'isolated-unit-test' });
  }
  if (isCloudFunctions) {
    const projectId = gcloudProject || 'smartwill-india';
    const tier = projectId === 'smartwill-india-staging-65a7f' ? 'PREVIEW' : 'PRODUCTION';
    return Object.freeze({ tier, allowTestDouble: false, requireKeyRing: true, projectId });
  }
  return Object.freeze({ tier: 'LOCAL_EMULATOR', allowTestDouble: false, requireKeyRing: false, projectId: gcloudProject || 'smartwill-india-dev' });
}

function initializeFirebaseAdmin(options = {}) {
  const sdk = options.adminSdk || admin;
  const env = options.env || process.env;
  const vercelEnv = String(env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  const emulatorHost = String(env.FIRESTORE_EMULATOR_HOST || '').trim();
  const gcloudProject = String(env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || '').trim();
  const isCloudFunctions = Boolean(env.FUNCTION_TARGET || env.FUNCTION_NAME || env.K_SERVICE);

  if (options.testDouble || options.db) {
    const injectedDb = options.testDouble || options.db;
    return { admin: sdk, db: injectedDb, mode: 'TEST_DOUBLE_INJECTED', projectId: 'test-double' };
  }

  if (vercelEnv && !['preview', 'production', 'development'].includes(vercelEnv)) {
    fail('ERR_INVALID_VERCEL_ENV', `Unrecognized VERCEL_ENV '${vercelEnv}'.`);
  }

  let mode;
  let expectedProjectId;

  if (vercelEnv === 'preview') {
    const gitBranch = String(env.VERCEL_GIT_COMMIT_REF || '').trim();
    if (gitBranch !== 'feature/wp44-preview-download-integration') {
      fail('ERR_UNAUTHORIZED_PREVIEW_BRANCH', 'This Preview branch is not authorized to access staging services.');
    }
    mode = 'PREVIEW';
    expectedProjectId = 'smartwill-india-staging-65a7f';
  } else if (vercelEnv === 'production') {
    mode = 'PRODUCTION';
    expectedProjectId = 'smartwill-india';
  } else if (vercelEnv === 'development') {
    if (nodeEnv === 'production') {
      fail('ERR_ENV_ISOLATION_VIOLATION', 'VERCEL_ENV=development cannot run with NODE_ENV=production.');
    }
    if (!emulatorHost) {
      fail('ERR_LOCAL_EMULATOR_REQUIRED', 'Vercel development requires FIRESTORE_EMULATOR_HOST.');
    }
    if (!/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(emulatorHost)) {
      fail('ERR_UNSAFE_EMULATOR_HOST', 'Local Firestore Emulator must use a loopback host.');
    }
    const legacyProtectedTest = nodeEnv === 'test' && gcloudProject === 'smartwill-india' && !env.FIREBASE_SERVICE_ACCOUNT;
    if (gcloudProject === 'smartwill-india' && !legacyProtectedTest) {
      fail('ERR_ENV_ISOLATION_VIOLATION', 'The production Firebase project is forbidden outside Vercel Production.');
    }
    mode = 'LOCAL_EMULATOR';
    expectedProjectId = gcloudProject || 'smartwill-india-dev';
  } else if (isCloudFunctions && !emulatorHost) {
    expectedProjectId = gcloudProject || 'smartwill-india';
    mode = expectedProjectId === 'smartwill-india-staging-65a7f' ? 'PREVIEW' : 'PRODUCTION';
  } else {
    if (nodeEnv === 'production') {
      fail('ERR_ENV_ISOLATION_VIOLATION', 'NODE_ENV=production requires an explicit Vercel environment.');
    }
    if (!emulatorHost) {
      fail(
        nodeEnv === 'test' ? 'ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE' : 'ERR_LOCAL_EMULATOR_REQUIRED',
        'Local execution requires FIRESTORE_EMULATOR_HOST or an injected test double.'
      );
    }
    if (!/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(emulatorHost)) {
      fail('ERR_UNSAFE_EMULATOR_HOST', 'Local Firestore Emulator must use a loopback host.');
    }
    const legacyProtectedTest = nodeEnv === 'test' && gcloudProject === 'smartwill-india' && !env.FIREBASE_SERVICE_ACCOUNT;
    if (gcloudProject === 'smartwill-india' && !legacyProtectedTest) {
      fail('ERR_ENV_ISOLATION_VIOLATION', 'The production Firebase project is forbidden outside Vercel Production.');
    }
    mode = 'LOCAL_EMULATOR';
    expectedProjectId = gcloudProject || 'smartwill-india-dev';
  }

  const rawServiceAccount = env.FIREBASE_SERVICE_ACCOUNT;
  let serviceAccount = null;
  if ((mode === 'PREVIEW' || mode === 'PRODUCTION') && !isCloudFunctions) {
    if (!rawServiceAccount) {
      fail('ERR_SERVICE_ACCOUNT_REQUIRED', `FIREBASE_SERVICE_ACCOUNT is mandatory in ${mode}.`);
    }
    serviceAccount = parseServiceAccount(rawServiceAccount);
    if (serviceAccount.project_id !== expectedProjectId) {
      fail('ERR_ENV_ISOLATION_VIOLATION', `${mode} requires Firebase project '${expectedProjectId}', received '${serviceAccount.project_id}'.`);
    }
  } else if (rawServiceAccount && (mode === 'PREVIEW' || mode === 'PRODUCTION')) {
    serviceAccount = parseServiceAccount(rawServiceAccount);
    if (serviceAccount.project_id !== expectedProjectId) {
      fail('ERR_ENV_ISOLATION_VIOLATION', `${mode} requires Firebase project '${expectedProjectId}', received '${serviceAccount.project_id}'.`);
    }
  }

  if (sdk.apps.length > 0) {
    const existingApp = sdk.apps[0] || sdk.app();
    const existingProjectId = existingApp.options && existingApp.options.projectId;
    if (existingProjectId && existingProjectId !== expectedProjectId) {
      fail('ERR_EXISTING_APP_PROJECT_MISMATCH', `Existing Admin app targets '${existingProjectId}'; ${mode} requires '${expectedProjectId}'.`);
    }
    if (mode === 'LOCAL_EMULATOR' && !emulatorHost) {
      fail('ERR_LOCAL_EMULATOR_REQUIRED', 'Existing Admin app cannot bypass emulator requirement.');
    }
    return { admin: sdk, db: sdk.firestore(existingApp), mode, projectId: existingProjectId || expectedProjectId };
  }

  const configuredBucket = String(env.FIREBASE_STORAGE_BUCKET || '').trim() || `${expectedProjectId}.appspot.com`;
  const appOptions = mode === 'LOCAL_EMULATOR'
    ? { projectId: expectedProjectId, storageBucket: configuredBucket }
    : (serviceAccount
        ? { credential: sdk.credential.cert(serviceAccount), projectId: expectedProjectId, storageBucket: configuredBucket }
        : { projectId: expectedProjectId, storageBucket: configuredBucket });

  const app = sdk.initializeApp(appOptions);
  const activeProjectId = app.options && app.options.projectId;
  if (activeProjectId !== expectedProjectId) {
    fail('ERR_INITIALIZATION_PROJECT_MISMATCH', `Initialized Admin app targets '${activeProjectId || 'UNKNOWN'}', expected '${expectedProjectId}'.`);
  }

  return { admin: sdk, db: sdk.firestore(app), mode, projectId: expectedProjectId };
}

function resolveBucketFromInit(firebaseInit, explicitName = null) {
  const sdk = firebaseInit && firebaseInit.admin;
  if (!sdk || typeof sdk.storage !== 'function') return null;
  const appOpts = (sdk.apps && sdk.apps.length > 0 && (sdk.apps[0] || sdk.app())) ? ((sdk.apps[0] || sdk.app()).options || {}) : {};
  const bucketName = explicitName
    || appOpts.storageBucket
    || process.env.FIREBASE_STORAGE_BUCKET
    || ((firebaseInit.projectId || appOpts.projectId) ? `${firebaseInit.projectId || appOpts.projectId}.appspot.com` : undefined);
  return bucketName ? sdk.storage().bucket(bucketName) : sdk.storage().bucket();
}

module.exports = Object.freeze({
  admin,
  initializeFirebaseAdmin,
  resolveRuntimeDeploymentPolicy,
  resolveBucketFromInit
});
