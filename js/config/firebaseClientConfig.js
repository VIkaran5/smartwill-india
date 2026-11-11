/**
 * Fail-closed browser Firebase configuration selection.
 * Preview/local configuration must be injected explicitly by the deployment
 * environment as window.SMARTWILL_FIREBASE_CONFIG. Never fall back to prod.
 */
const PROD_FIREBASE_CONFIG = Object.freeze({
  apiKey: 'AIzaSyAFUIL7CyBs85Wq52-3Ax87qdzi2prGbV4',
  authDomain: 'smartwill-india.firebaseapp.com',
  projectId: 'smartwill-india',
  storageBucket: 'smartwill-india.firebasestorage.app',
  messagingSenderId: '809704555018',
  appId: '1:809704555018:web:dfc747e0bdd796a5ad15f3',
  measurementId: 'G-HGQ9XHMEWH'
});

const REQUIRED_CONFIG_KEYS = ['apiKey', 'authDomain', 'projectId', 'appId', 'messagingSenderId'];

function assertUsableConfig(config, expectedProjectId, errorCode, expectedAuthDomain = null) {
  if (!config || typeof config !== 'object') {
    throw new Error(`${errorCode}: Firebase configuration must be an object.`);
  }
  for (const key of REQUIRED_CONFIG_KEYS) {
    if (typeof config[key] !== 'string' || !config[key].trim()) {
      throw new Error(`${errorCode}: Firebase configuration field '${key}' is missing or empty.`);
    }
  }
  if (expectedProjectId && config.projectId !== expectedProjectId) {
    throw new Error(`${errorCode}: Expected Firebase project '${expectedProjectId}', received '${config.projectId}'.`);
  }
  // Independent authDomain validation
  if (expectedAuthDomain && config.authDomain !== expectedAuthDomain) {
    throw new Error(`${errorCode}: Expected authDomain '${expectedAuthDomain}', received '${config.authDomain}'.`);
  }
  // Security guard: Non-production environments must NEVER use production authDomain
  if (expectedProjectId !== 'smartwill-india' && config.authDomain === 'smartwill-india.firebaseapp.com') {
    throw new Error(`ERR_ENV_ISOLATION_VIOLATION: Production authDomain 'smartwill-india.firebaseapp.com' is forbidden in non-production environments.`);
  }
  return Object.freeze({ ...config });
}

export function resolveClientFirebaseConfig(options = {}) {
  const browserWindow = typeof window !== 'undefined' ? window : null;
  const hostname = String(options.hostname || browserWindow?.location?.hostname || '')
    .trim().toLowerCase();
  const suppliedConfig = options.config || options.stagingConfig || options.devConfig ||
    browserWindow?.SMARTWILL_FIREBASE_CONFIG || null;

  if (hostname === 'smartwillindia.in' || hostname === 'www.smartwillindia.in') {
    return { config: PROD_FIREBASE_CONFIG, env: 'production' };
  }

  if (hostname.endsWith('.vercel.app')) {
    if (!suppliedConfig) {
      throw new Error('ERR_PREVIEW_CONFIG_MISSING: Preview deployment requires explicit Firebase staging configuration.');
    }
    return {
      config: assertUsableConfig(
        suppliedConfig,
        'smartwill-india-staging-65a7f',
        'ERR_PREVIEW_PROJECT_MISMATCH',
        'smartwill-india-staging-65a7f.firebaseapp.com'
      ),
      env: 'staging'
    };
  }

  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    if (!suppliedConfig) {
      throw new Error('ERR_DEV_CONFIG_MISSING: Set window.SMARTWILL_FIREBASE_CONFIG to an explicit non-production Firebase project.');
    }
    if (suppliedConfig.projectId === 'smartwill-india') {
      throw new Error('ERR_ENV_ISOLATION_VIOLATION: Production Firebase project is forbidden in local development.');
    }
    if (suppliedConfig.authDomain === 'smartwill-india.firebaseapp.com') {
      throw new Error('ERR_ENV_ISOLATION_VIOLATION: Production authDomain is forbidden in local development.');
    }
    const expectedAuthDomain = `${suppliedConfig.projectId}.firebaseapp.com`;
    return {
      config: assertUsableConfig(
        suppliedConfig,
        suppliedConfig.projectId,
        'ERR_INVALID_DEV_CONFIG',
        expectedAuthDomain
      ),
      env: 'development'
    };
  }

  throw new Error(`ERR_UNTRUSTED_CLIENT_ORIGIN: Hostname '${hostname}' is not authorized to initialize Firebase.`);
}
