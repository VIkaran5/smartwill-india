'use strict';

function fail(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  throw err;
}

function parseFirebaseProjectIdStrict(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  let parsed;
  if (typeof raw === 'object') {
    parsed = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    try {
      parsed = JSON.parse(trimmed);
    } catch (e) {
      fail('ERR_MALFORMED_FIREBASE_CONFIG', 'Malformed FIREBASE_CONFIG: invalid JSON string.');
    }
  } else {
    fail('ERR_MALFORMED_FIREBASE_CONFIG', 'Malformed FIREBASE_CONFIG: expected JSON string or object.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('ERR_MALFORMED_FIREBASE_CONFIG', 'Malformed FIREBASE_CONFIG: expected JSON object.');
  }

  const projectId = parsed.projectId ? String(parsed.projectId).trim() : '';
  if (!projectId) {
    fail('ERR_MALFORMED_FIREBASE_CONFIG', 'Malformed FIREBASE_CONFIG: missing or empty projectId property.');
  }
  return projectId;
}

function getValidatedReconcileCashfreeConfig(env = process.env, overrides = {}) {
  const vercelEnv = String(overrides.VERCEL_ENV !== undefined ? overrides.VERCEL_ENV : (env.VERCEL_ENV || '')).trim().toLowerCase();
  const nodeEnv = String(overrides.NODE_ENV !== undefined ? overrides.NODE_ENV : (env.NODE_ENV || '')).trim().toLowerCase();
  const gcloudProject = String(overrides.GCLOUD_PROJECT !== undefined ? overrides.GCLOUD_PROJECT : (env.GCLOUD_PROJECT || '')).trim();
  const rawFirebaseConfig = overrides.FIREBASE_CONFIG !== undefined ? overrides.FIREBASE_CONFIG : env.FIREBASE_CONFIG;
  const firebaseProjectId = parseFirebaseProjectIdStrict(rawFirebaseConfig);

  // 1. Cross-signal validation between GCLOUD_PROJECT and FIREBASE_CONFIG
  if (gcloudProject && firebaseProjectId && gcloudProject !== firebaseProjectId) {
    fail('ERR_ENV_CONFLICT', `Conflicting project identifiers: GCLOUD_PROJECT is '${gcloudProject}' but FIREBASE_CONFIG projectId is '${firebaseProjectId}'.`);
  }

  // 2. Conflict Detection between VERCEL_ENV and GCLOUD_PROJECT / FIREBASE_CONFIG
  if (vercelEnv === 'production') {
    if (gcloudProject && gcloudProject !== 'smartwill-india') {
      fail('ERR_ENV_CONFLICT', `Conflicting environment signals: VERCEL_ENV is 'production' but GCLOUD_PROJECT is '${gcloudProject}' (expected 'smartwill-india').`);
    }
    if (firebaseProjectId && firebaseProjectId !== 'smartwill-india') {
      fail('ERR_ENV_CONFLICT', `Conflicting environment signals: VERCEL_ENV is 'production' but FIREBASE_CONFIG projectId is '${firebaseProjectId}' (expected 'smartwill-india').`);
    }
  }

  if (vercelEnv === 'preview') {
    const gitBranch = String(env.VERCEL_GIT_COMMIT_REF || '').trim();
    if (gitBranch !== 'feature/wp44-preview-download-integration') {
      fail('ERR_UNAUTHORIZED_PREVIEW_BRANCH', 'This Preview branch is not authorized to access staging services.');
    }
    if (gcloudProject && gcloudProject !== 'smartwill-india-staging-65a7f') {
      fail('ERR_ENV_CONFLICT', `Conflicting environment signals: VERCEL_ENV is 'preview' but GCLOUD_PROJECT is '${gcloudProject}' (expected 'smartwill-india-staging-65a7f').`);
    }
    if (firebaseProjectId && firebaseProjectId !== 'smartwill-india-staging-65a7f') {
      fail('ERR_ENV_CONFLICT', `Conflicting environment signals: VERCEL_ENV is 'preview' but FIREBASE_CONFIG projectId is '${firebaseProjectId}' (expected 'smartwill-india-staging-65a7f').`);
    }
  }

  const effectiveProject = gcloudProject || firebaseProjectId;
  if (effectiveProject === 'smartwill-india' && vercelEnv && vercelEnv !== 'production') {
    fail('ERR_ENV_CONFLICT', `Conflicting environment signals: Firebase project is 'smartwill-india' (production) but VERCEL_ENV is '${vercelEnv}'.`);
  }
  if (effectiveProject === 'smartwill-india-staging-65a7f' && vercelEnv && vercelEnv !== 'preview' && vercelEnv !== 'development') {
    fail('ERR_ENV_CONFLICT', `Conflicting environment signals: Firebase project is 'smartwill-india-staging-65a7f' but VERCEL_ENV is '${vercelEnv}'.`);
  }

  const rawConfiguredUrl = overrides.baseUrl !== undefined ? overrides.baseUrl : env.CASHFREE_BASE_URL;
  const configuredUrl = String(rawConfiguredUrl || '').trim().replace(/\/+$/, '');

  const appId = String(overrides.appId !== undefined ? overrides.appId : (env.CASHFREE_CLIENT_ID || env.CASHFREE_APP_ID || '')).trim();
  const secretKey = String(overrides.secretKey !== undefined ? overrides.secretKey : (env.CASHFREE_SECRET_KEY || '')).trim();

  let environment;
  let baseUrl;

  // 3. Classify Environment
  if (vercelEnv === 'production' || (effectiveProject === 'smartwill-india' && nodeEnv === 'production')) {
    environment = 'production';
    baseUrl = 'https://api.cashfree.com';
    if (configuredUrl && configuredUrl !== baseUrl) {
      if (configuredUrl === 'https://sandbox.cashfree.com') {
        fail('ERR_SANDBOX_GATEWAY_IN_PRODUCTION', 'Sandbox Cashfree gateway is strictly forbidden in Production reconciliation.');
      }
      fail('ERR_PRODUCTION_GATEWAY_VIOLATION', `Production reconciliation requires CASHFREE_BASE_URL=${baseUrl}.`);
    }
  } else if (vercelEnv === 'preview' || effectiveProject === 'smartwill-india-staging-65a7f') {
    environment = 'sandbox';
    baseUrl = 'https://sandbox.cashfree.com';
    if (configuredUrl && configuredUrl !== baseUrl) {
      if (configuredUrl === 'https://api.cashfree.com') {
        fail('ERR_PRODUCTION_GATEWAY_IN_SANDBOX', 'Production Cashfree gateway is strictly forbidden in Staging/Preview reconciliation.');
      }
      fail('ERR_PREVIEW_GATEWAY_VIOLATION', `Preview reconciliation requires CASHFREE_BASE_URL=${baseUrl}.`);
    }
  } else if (nodeEnv === 'test' || nodeEnv === 'development' || vercelEnv === 'development') {
    environment = 'sandbox';
    baseUrl = 'https://sandbox.cashfree.com';
    if (configuredUrl && configuredUrl !== baseUrl) {
      if (configuredUrl === 'https://api.cashfree.com') {
        fail('ERR_PRODUCTION_GATEWAY_IN_SANDBOX', 'Production Cashfree gateway is strictly blocked in local/test reconciliation.');
      }
      fail('ERR_LOCAL_PRODUCTION_GATEWAY_BLOCKED', 'Local/test execution is restricted to Cashfree Sandbox.');
    }
  } else {
    fail('ERR_UNKNOWN_ENVIRONMENT', 'Payment reconciliation environment is ambiguous or unclassified.');
  }

  // 4. Credentials Validation
  if (!appId || !secretKey) {
    fail('ERR_GATEWAY_CREDENTIALS_MISSING', 'Cashfree credentials (CASHFREE_CLIENT_ID / CASHFREE_SECRET_KEY) are missing.');
  }
  const isTestAppId = appId.toUpperCase().startsWith('TEST');
  if (environment === 'sandbox' && !isTestAppId) {
    fail('ERR_SANDBOX_CREDENTIALS_REQUIRED', 'Sandbox reconciliation requires a Cashfree TEST application ID.');
  }
  if (environment === 'production' && isTestAppId) {
    fail('ERR_TEST_CREDENTIALS_IN_PRODUCTION', 'Cashfree TEST credentials are forbidden in Production reconciliation.');
  }

  return { baseUrl, appId, secretKey, environment };
}

module.exports = { getValidatedReconcileCashfreeConfig };
