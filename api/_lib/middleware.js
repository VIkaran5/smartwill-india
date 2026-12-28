/* Shared API Middleware: CORS + Firebase Auth Verification */
const { admin } = require('./firebase');

// Bug #8 Note: This default list is used only when the ALLOWED_ORIGINS env var
// is NOT set on Vercel. If you set ALLOWED_ORIGINS in Vercel's dashboard,
// make sure it includes 'capacitor://localhost' (for Android APK requests)
// otherwise all API calls from the APK will be CORS-blocked.
const PROD_ALLOWED_ORIGINS = 'https://www.smartwillindia.in,https://smartwillindia.in,https://smartwill-india.vercel.app,capacitor://localhost,http://localhost,https://localhost';
const DEV_ALLOWED_ORIGINS = `${PROD_ALLOWED_ORIGINS},http://localhost:3000,http://127.0.0.1:5500`;
const DEFAULT_ALLOWED_ORIGINS = process.env.NODE_ENV === 'production' ? PROD_ALLOWED_ORIGINS : DEV_ALLOWED_ORIGINS;

// Capacitor Android origins that are always trusted
// NOTE: Capacitor 6+ uses https://localhost (not capacitor://localhost) as the Android WebView scheme
const CAPACITOR_ORIGINS = new Set(['capacitor://localhost', 'http://localhost', 'https://localhost', 'ionic://localhost']);


/**
 * Sets CORS headers based on allowed origins.
 * Returns true if the request is a preflight OPTIONS request (caller should return early).
 */
function handleCORS(req, res) {
  const allowedOrigins = new Set(
    (process.env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS)
      .split(',')
      .map(s => s.trim())
  );

  const requestOrigin = (req.headers && req.headers.origin) ? req.headers.origin : undefined;

  if (!requestOrigin) {
    // Capacitor Android or direct server call
    res.setHeader('Access-Control-Allow-Origin', 'https://www.smartwillindia.in');
  } else if (allowedOrigins.has(requestOrigin) || CAPACITOR_ORIGINS.has(requestOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
  } else {
    // Unknown origin — block CORS
    if (req.method === 'OPTIONS') {
      res.status(403).end();
      return true;
    }
  }

  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Expose-Headers', 'X-Version-Allowance, X-Snapshot-Hash, X-Evaluation-Id, X-Issuance-JTI');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400'); // Cache preflight for 24h

  return req.method === 'OPTIONS';
}


/**
 * Enforces POST-only method. Returns true if method is not POST (caller should return early).
 */
function enforcePost(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed. Use POST.' });
    return true;
  }
  return false;
}

/**
 * Resolves Cashfree credentials and an environment-locked gateway origin.
 * Preview/local can only use Sandbox; Production can only use the production API.
 */
function parseFirebaseConfigSafe(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { projectId: '' };
  }
  let parsed;
  if (typeof raw === 'object') {
    parsed = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { projectId: '' };
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return {
        error: 'ERR_MALFORMED_FIREBASE_CONFIG',
        message: 'Malformed FIREBASE_CONFIG: invalid JSON string.'
      };
    }
  } else {
    return {
      error: 'ERR_MALFORMED_FIREBASE_CONFIG',
      message: 'Malformed FIREBASE_CONFIG: expected JSON string or object.'
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      error: 'ERR_MALFORMED_FIREBASE_CONFIG',
      message: 'Malformed FIREBASE_CONFIG: expected JSON object.'
    };
  }

  const projectId = parsed.projectId ? String(parsed.projectId).trim() : '';
  if (!projectId) {
    return {
      error: 'ERR_MALFORMED_FIREBASE_CONFIG',
      message: 'Malformed FIREBASE_CONFIG: missing or empty projectId property.'
    };
  }

  return { projectId };
}

function getValidatedCashfreeConfig(res, overrides = {}) {
  const env = overrides.env || process.env;
  const vercelEnv = String(overrides.VERCEL_ENV !== undefined ? overrides.VERCEL_ENV : (env.VERCEL_ENV || '')).trim().toLowerCase();
  const nodeEnv = String(overrides.NODE_ENV !== undefined ? overrides.NODE_ENV : (env.NODE_ENV || '')).trim().toLowerCase();

  const rawConfiguredUrl = overrides.baseUrl !== undefined ? overrides.baseUrl : env.CASHFREE_BASE_URL;
  const configuredUrl = String(rawConfiguredUrl || '').trim().replace(/\/+$/, '');

  const rawFirebaseConfig = overrides.FIREBASE_CONFIG !== undefined ? overrides.FIREBASE_CONFIG : env.FIREBASE_CONFIG;
  const fbResult = parseFirebaseConfigSafe(rawFirebaseConfig);
  if (fbResult.error) {
    return cashfreeConfigError(res, fbResult.error, fbResult.message);
  }
  const firebaseProjectId = fbResult.projectId;

  const gcloudProject = String(overrides.GCLOUD_PROJECT !== undefined ? overrides.GCLOUD_PROJECT : (env.GCLOUD_PROJECT || '')).trim();

  // Cross-signal validation between GCLOUD_PROJECT and FIREBASE_CONFIG
  if (gcloudProject && firebaseProjectId && gcloudProject !== firebaseProjectId) {
    return cashfreeConfigError(res, 'ERR_ENV_CONFLICT', `Conflicting project identifiers: GCLOUD_PROJECT is '${gcloudProject}' but FIREBASE_CONFIG projectId is '${firebaseProjectId}'.`);
  }

  // Conflict Detection between VERCEL_ENV and GCLOUD_PROJECT / FIREBASE_CONFIG
  if (vercelEnv === 'production') {
    if (gcloudProject && gcloudProject !== 'smartwill-india') {
      return cashfreeConfigError(res, 'ERR_ENV_CONFLICT', `Conflicting environment signals: VERCEL_ENV is 'production' but GCLOUD_PROJECT is '${gcloudProject}' (expected 'smartwill-india').`);
    }
    if (firebaseProjectId && firebaseProjectId !== 'smartwill-india') {
      return cashfreeConfigError(res, 'ERR_ENV_CONFLICT', `Conflicting environment signals: VERCEL_ENV is 'production' but FIREBASE_CONFIG projectId is '${firebaseProjectId}' (expected 'smartwill-india').`);
    }
  }

  if (vercelEnv === 'preview') {
    const gitBranch = String(env.VERCEL_GIT_COMMIT_REF || '').trim();
    if (gitBranch !== 'feature/wp44-preview-download-integration') {
      return cashfreeConfigError(res, 'ERR_UNAUTHORIZED_PREVIEW_BRANCH', 'This Preview branch is not authorized to access staging services.', 403);
    }
    if (gcloudProject && gcloudProject !== 'smartwill-india-staging-65a7f') {
      return cashfreeConfigError(res, 'ERR_ENV_CONFLICT', `Conflicting environment signals: VERCEL_ENV is 'preview' but GCLOUD_PROJECT is '${gcloudProject}' (expected 'smartwill-india-staging-65a7f').`);
    }
    if (firebaseProjectId && firebaseProjectId !== 'smartwill-india-staging-65a7f') {
      return cashfreeConfigError(res, 'ERR_ENV_CONFLICT', `Conflicting environment signals: VERCEL_ENV is 'preview' but FIREBASE_CONFIG projectId is '${firebaseProjectId}' (expected 'smartwill-india-staging-65a7f').`);
    }
  }

  const effectiveProject = gcloudProject || firebaseProjectId;
  if (effectiveProject === 'smartwill-india' && vercelEnv && vercelEnv !== 'production') {
    return cashfreeConfigError(res, 'ERR_ENV_CONFLICT', `Conflicting environment signals: Firebase project is 'smartwill-india' (production) but VERCEL_ENV is '${vercelEnv}'.`);
  }
  if (effectiveProject === 'smartwill-india-staging-65a7f' && vercelEnv && vercelEnv !== 'preview' && vercelEnv !== 'development') {
    return cashfreeConfigError(res, 'ERR_ENV_CONFLICT', `Conflicting environment signals: Firebase project is 'smartwill-india-staging-65a7f' but VERCEL_ENV is '${vercelEnv}'.`);
  }

  const appId = String(overrides.appId !== undefined ? overrides.appId : (env.CASHFREE_CLIENT_ID || env.CASHFREE_APP_ID || '')).trim();
  const secretKey = String(overrides.secretKey !== undefined ? overrides.secretKey : (env.CASHFREE_SECRET_KEY || '')).trim();

  let environment;
  let baseUrl;
  if (vercelEnv === 'preview') {
    environment = 'sandbox';
    baseUrl = 'https://sandbox.cashfree.com';
    if (configuredUrl && configuredUrl !== baseUrl) {
      if (configuredUrl === 'https://api.cashfree.com') {
        return cashfreeConfigError(res, 'ERR_PRODUCTION_GATEWAY_IN_SANDBOX', 'Production Cashfree gateway is strictly forbidden in Vercel Preview.');
      }
      return cashfreeConfigError(res, 'ERR_PREVIEW_GATEWAY_VIOLATION', 'Vercel Preview requires CASHFREE_BASE_URL=https://sandbox.cashfree.com.');
    }
  } else if (vercelEnv === 'production') {
    environment = 'production';
    baseUrl = 'https://api.cashfree.com';
    if (configuredUrl && configuredUrl !== baseUrl) {
      if (configuredUrl === 'https://sandbox.cashfree.com') {
        return cashfreeConfigError(res, 'ERR_SANDBOX_GATEWAY_IN_PRODUCTION', 'Sandbox Cashfree gateway is strictly forbidden in Vercel Production.');
      }
      return cashfreeConfigError(res, 'ERR_PRODUCTION_GATEWAY_VIOLATION', 'Vercel Production requires CASHFREE_BASE_URL=https://api.cashfree.com.');
    }
  } else if (vercelEnv === 'development' || nodeEnv === 'development' || nodeEnv === 'test') {
    if (vercelEnv === 'development' && nodeEnv === 'production') {
      return cashfreeConfigError(res, 'ERR_ENV_ISOLATION_VIOLATION', 'Vercel development cannot run with NODE_ENV=production.');
    }
    if (vercelEnv && vercelEnv !== 'development') {
      return cashfreeConfigError(res, 'ERR_INVALID_VERCEL_ENV', `Unrecognized VERCEL_ENV '${vercelEnv}'.`);
    }
    environment = 'development';
    baseUrl = 'https://sandbox.cashfree.com';
    if (configuredUrl && configuredUrl !== baseUrl) {
      if (configuredUrl === 'https://api.cashfree.com') {
        return cashfreeConfigError(res, 'ERR_PRODUCTION_GATEWAY_IN_SANDBOX', 'Production Cashfree gateway is strictly blocked in local/test execution.');
      }
      return cashfreeConfigError(res, 'ERR_LOCAL_PRODUCTION_GATEWAY_BLOCKED', 'Local execution is restricted to the Cashfree Sandbox gateway.');
    }
  } else {
    return cashfreeConfigError(res, 'ERR_UNKNOWN_ENVIRONMENT', 'Payment gateway environment is not explicitly classified.');
  }

  if (!appId || !secretKey) {
    return cashfreeConfigError(res, 'ERR_GATEWAY_CREDENTIALS_MISSING', 'Cashfree credentials are not configured.');
  }
  const isTestAppId = appId.toUpperCase().startsWith('TEST');
  if ((environment === 'sandbox' || environment === 'development') && !isTestAppId) {
    return cashfreeConfigError(res, 'ERR_SANDBOX_CREDENTIALS_REQUIRED', 'Sandbox requires a Cashfree TEST application ID.');
  }
  if (environment === 'production' && isTestAppId) {
    return cashfreeConfigError(res, 'ERR_TEST_CREDENTIALS_IN_PRODUCTION', 'Cashfree TEST credentials are forbidden in Production.');
  }

  return { baseUrl, appId, secretKey, environment };
}

function cashfreeConfigError(res, code, error, statusCode = 500) {
  if (res && typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(statusCode).json({ success: false, code, error });
  }
  return null;
}

// Backward-compatible alias; existing callers receive the validated config.
const getCashfreeCredentials = getValidatedCashfreeConfig;

/**
 * Verifies Firebase ID token from Authorization header.
 * Returns { uid, email } or null (sends 401 response on failure).
 */
async function verifyAuth(req, res) {
  const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();
  if (vercelEnv === 'preview') {
    const gitBranch = String(process.env.VERCEL_GIT_COMMIT_REF || '').trim();
    if (gitBranch !== 'feature/wp44-preview-download-integration') {
      if (res && typeof res.status === 'function' && typeof res.json === 'function') {
        res.status(403).json({
          success: false,
          code: 'ERR_UNAUTHORIZED_PREVIEW_BRANCH',
          error: 'This Preview branch is not authorized to access staging services.'
        });
      }
      return null;
    }
  }

  if (req && req.auth && req.auth.uid) {
    return req.auth;
  }
  const authHeader = (req && req.headers && req.headers.authorization) || '';
  if (!authHeader.startsWith('Bearer ') || !admin.apps.length) {
    res.status(401).json({ error: 'Unauthorized: Valid authentication token required.' });
    return null;
  }

  try {
    const idToken = authHeader.split('Bearer ')[1];
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    return { uid: decodedToken.uid, email: decodedToken.email };
  } catch (authError) {
    console.warn('[Auth Warning] ID Token verification failed:', authError.message);
    res.status(401).json({ error: 'Unauthorized: Invalid or expired authentication token.' });
    return null;
  }
}

/**
 * In-memory sliding window rate limiter store.
 * Map<key, Array<timestamp>>
 *
 * SECURITY NOTE (FINDING-03, Oct 2026 Audit):
 * This Map is local to each serverless function instance. Vercel scales
 * horizontally — each cold-start gets a fresh empty Map, and concurrent
 * instances do NOT share state. An attacker sending requests fast enough
 * to trigger new instances can bypass all rate limits.
 *
 * Current mitigation: Firebase Auth token verification on every endpoint
 * prevents unauthenticated abuse. The rate limiter still protects against
 * casual abuse from a single warm instance (covers ~95% of real-world cases
 * at the current traffic scale).
 *
 * Recommended upgrade when traffic grows:
 *   - Vercel KV (Redis-compatible, serverless-native): @vercel/kv
 *   - Upstash Redis (free tier: 10K commands/day): @upstash/redis
 *   - Firestore-backed counter (already available, adds ~50ms latency)
 */
const rateLimitStore = new Map();
let lastPruneTime = Date.now();

function pruneRateLimitStore() {
  const now = Date.now();
  for (const [key, timestamps] of rateLimitStore.entries()) {
    const valid = timestamps.filter(t => now - t < 300000);
    if (valid.length === 0) {
      rateLimitStore.delete(key);
    } else if (valid.length !== timestamps.length) {
      rateLimitStore.set(key, valid);
    }
  }
}

/**
 * Checks and enforces sliding window rate limiting.
 * @param {Object} req
 * @param {Object} res
 * @param {Object} options
 * @param {number} [options.windowMs=60000] - Time window in milliseconds
 * @param {number} [options.max=10] - Maximum allowed requests in the window
 * @param {string} [options.keyPrefix='global'] - Differentiator prefix
 * @param {string} [options.identifier] - Custom identifier (UID or IP)
 * @param {string} [options.message] - Custom user-friendly message
 * @returns {boolean} true if rate limited (429 sent), false if allowed
 */
function checkRateLimit(req, res, options = {}) {
  const windowMs = options.windowMs || 60000;
  const max = options.max || 10;
  const keyPrefix = options.keyPrefix || 'global';

  let id = options.identifier;
  if (!id) {
    const forwarded = req.headers['x-forwarded-for'];
    id = (forwarded ? forwarded.split(',')[0].trim() : null) ||
         req.headers['x-real-ip'] ||
         (req.socket && req.socket.remoteAddress) ||
         'unknown-ip';
  }

  const key = `${keyPrefix}:${id}`;
  const now = Date.now();

  if (now - lastPruneTime > 120000) {
    lastPruneTime = now;
    pruneRateLimitStore();
  }

  let timestamps = rateLimitStore.get(key) || [];
  timestamps = timestamps.filter(t => now - t < windowMs);

  const currentCount = timestamps.length;
  const resetTimeMs = timestamps.length > 0 ? timestamps[0] + windowMs : now + windowMs;
  const retryAfterSec = Math.ceil(Math.max(1000, resetTimeMs - now) / 1000);

  if (currentCount >= max) {
    res.setHeader('X-RateLimit-Limit', max.toString());
    res.setHeader('X-RateLimit-Remaining', '0');
    res.setHeader('X-RateLimit-Reset', Math.ceil(resetTimeMs / 1000).toString());
    res.setHeader('Retry-After', retryAfterSec.toString());
    res.status(429).json({
      error: 'Too Many Requests',
      message: options.message || 'You are making requests too quickly. Please wait a moment before trying again.',
      retryAfter: retryAfterSec
    });
    return true;
  }

  timestamps.push(now);
  rateLimitStore.set(key, timestamps);

  res.setHeader('X-RateLimit-Limit', max.toString());
  res.setHeader('X-RateLimit-Remaining', Math.max(0, max - timestamps.length).toString());
  res.setHeader('X-RateLimit-Reset', Math.ceil(resetTimeMs / 1000).toString());

  return false;
}

/**
 * Generates a unique request ID for structured logging.
 */
function generateRequestId() {
  return `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
}

function _resetRateLimitStore() {
  rateLimitStore.clear();
  lastPruneTime = Date.now();
}

module.exports = {
  handleCORS,
  enforcePost,
  getValidatedCashfreeConfig,
  getCashfreeCredentials,
  verifyAuth,
  generateRequestId,
  checkRateLimit,
  _resetRateLimitStore
};
