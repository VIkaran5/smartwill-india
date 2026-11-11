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

function initializeFirebaseAdmin(options = {}) {
  const sdk = options.adminSdk || admin;
  const env = options.env || process.env;
  const vercelEnv = String(env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  const emulatorHost = String(env.FIRESTORE_EMULATOR_HOST || '').trim();
  const gcloudProject = String(env.GCLOUD_PROJECT || '').trim();

  // Test mode with explicitly injected test double is accepted immediately
  if (options.testDouble || options.db) {
    const injectedDb = options.testDouble || options.db;
    return { admin: sdk, db: injectedDb, mode: 'TEST_DOUBLE_INJECTED', projectId: 'test-double' };
  }

  // Reject unclassified / invalid environments first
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
    const isLoopbackEmulator = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(emulatorHost);
    if (!isLoopbackEmulator) {
      fail('ERR_UNSAFE_EMULATOR_HOST', 'Local Firestore Emulator must use a loopback host.');
    }
    const legacyProtectedTest = nodeEnv === 'test' && gcloudProject === 'smartwill-india' && !env.FIREBASE_SERVICE_ACCOUNT;
    if (gcloudProject === 'smartwill-india' && !legacyProtectedTest) {
      fail('ERR_ENV_ISOLATION_VIOLATION', 'The production Firebase project is forbidden outside Vercel Production.');
    }
    mode = 'LOCAL_EMULATOR';
    expectedProjectId = gcloudProject || 'smartwill-india-dev';
  } else {
    // No VERCEL_ENV
    if (nodeEnv === 'production') {
      fail('ERR_ENV_ISOLATION_VIOLATION', 'NODE_ENV=production requires an explicit Vercel environment.');
    }
    if (nodeEnv === 'test') {
      // In test mode: strictly require FIRESTORE_EMULATOR_HOST or injected test double!
      if (!emulatorHost) {
        fail('ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE', 'Test mode requires an explicitly configured Firestore Emulator (FIRESTORE_EMULATOR_HOST) or an injected test double.');
      }
    } else {
      if (!emulatorHost) {
        fail('ERR_LOCAL_EMULATOR_REQUIRED', 'Local execution requires FIRESTORE_EMULATOR_HOST.');
      }
    }
    const isLoopbackEmulator = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(emulatorHost);
    if (!isLoopbackEmulator) {
      fail('ERR_UNSAFE_EMULATOR_HOST', 'Local Firestore Emulator must use a loopback host.');
    }
    const legacyProtectedTest = nodeEnv === 'test' && gcloudProject === 'smartwill-india' && !env.FIREBASE_SERVICE_ACCOUNT;
    if (gcloudProject === 'smartwill-india' && !legacyProtectedTest) {
      fail('ERR_ENV_ISOLATION_VIOLATION', 'The production Firebase project is forbidden outside Vercel Production.');
    }
    mode = 'LOCAL_EMULATOR';
    expectedProjectId = gcloudProject || 'smartwill-india-dev';
  }

  // Validate Service Account for Preview / Production
  const rawServiceAccount = env.FIREBASE_SERVICE_ACCOUNT;
  let serviceAccount = null;
  if (mode === 'PREVIEW' || mode === 'PRODUCTION') {
    if (!rawServiceAccount) {
      fail('ERR_SERVICE_ACCOUNT_REQUIRED', `FIREBASE_SERVICE_ACCOUNT is mandatory in ${mode}.`);
    }
    serviceAccount = parseServiceAccount(rawServiceAccount);
    if (serviceAccount.project_id !== expectedProjectId) {
      fail('ERR_ENV_ISOLATION_VIOLATION', `${mode} requires Firebase project '${expectedProjectId}', received '${serviceAccount.project_id}'.`);
    }
  }

  // Pre-existing app check
  if (sdk.apps.length > 0) {
    const existingApp = sdk.app();
    const existingProjectId = existingApp.options && existingApp.options.projectId;
    if (existingProjectId !== expectedProjectId) {
      fail('ERR_EXISTING_APP_PROJECT_MISMATCH', `Existing Admin app targets '${existingProjectId || 'UNKNOWN'}'; ${mode} requires '${expectedProjectId}'.`);
    }
    if (mode === 'LOCAL_EMULATOR' && !emulatorHost) {
      fail('ERR_LOCAL_EMULATOR_REQUIRED', 'Existing Admin app cannot bypass emulator requirement.');
    }
    return { admin: sdk, db: sdk.firestore(), mode, projectId: expectedProjectId };
  }

  const appOptions = mode === 'LOCAL_EMULATOR'
    ? { projectId: expectedProjectId }
    : { credential: sdk.credential.cert(serviceAccount), projectId: expectedProjectId };
  const app = sdk.initializeApp(appOptions);
  const activeProjectId = app.options && app.options.projectId;
  if (activeProjectId !== expectedProjectId) {
    fail('ERR_INITIALIZATION_PROJECT_MISMATCH', `Initialized Admin app targets '${activeProjectId || 'UNKNOWN'}', expected '${expectedProjectId}'.`);
  }

  return { admin: sdk, db: sdk.firestore(), mode, projectId: expectedProjectId };
}

let defaultInstance = null;
function getFirebase() {
  if (!defaultInstance) {
    try {
      defaultInstance = initializeFirebaseAdmin();
    } catch (err) {
      if (process.env.NODE_ENV === 'test' && !process.env.FIRESTORE_EMULATOR_HOST) {
        return { admin, db: null, mode: 'TEST_NO_EMULATOR', error: err };
      }
      throw err;
    }
  }
  return defaultInstance;
}

module.exports = {
  admin,
  get db() { return getFirebase().db; },
  initializeFirebaseAdmin
};
