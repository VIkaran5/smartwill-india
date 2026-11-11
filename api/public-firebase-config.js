'use strict';

const PUBLIC_CONFIG_KEYS = [
  'apiKey',
  'authDomain',
  'projectId',
  'storageBucket',
  'messagingSenderId',
  'appId',
  'measurementId'
];

function sendError(res, status, code, message) {
  return res.status(status).json({ success: false, code, error: message });
}

module.exports = function publicFirebaseConfigHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Vary', 'Host');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'ERR_METHOD_NOT_ALLOWED', 'Use GET.');
  }

  const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  let rawConfig;
  let expectedProjectId;

  if (vercelEnv === 'preview') {
    const gitBranch = String(process.env.VERCEL_GIT_COMMIT_REF || '').trim();
    if (gitBranch !== 'feature/wp44-preview-download-integration') {
      return sendError(res, 403, 'ERR_UNAUTHORIZED_PREVIEW_BRANCH', 'This Preview branch is not authorized to access staging services.');
    }
    rawConfig = process.env.FIREBASE_WEB_CONFIG;
    expectedProjectId = 'smartwill-india-staging-65a7f';
  } else if (vercelEnv === 'production') {
    // Production client config remains embedded in the trusted production resolver.
    return sendError(res, 404, 'ERR_CONFIG_ENDPOINT_NOT_AVAILABLE', 'Production client configuration is not served by this endpoint.');
  } else if ((vercelEnv === 'development' || !vercelEnv) && (nodeEnv === 'development' || nodeEnv === 'test')) {
    rawConfig = process.env.FIREBASE_DEV_WEB_CONFIG;
    expectedProjectId = null;
  } else {
    return sendError(res, 403, 'ERR_ENV_ISOLATION_VIOLATION', 'Client Firebase configuration is unavailable in this environment.');
  }

  if (!rawConfig) {
    return sendError(res, 503, 'ERR_CLIENT_CONFIG_MISSING', 'The environment-specific public Firebase web configuration is not configured.');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawConfig);
  } catch (_) {
    return sendError(res, 500, 'ERR_CLIENT_CONFIG_INVALID', 'The public Firebase web configuration is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return sendError(res, 500, 'ERR_CLIENT_CONFIG_INVALID', 'The public Firebase web configuration must be a JSON object.');
  }
  if (expectedProjectId && parsed.projectId !== expectedProjectId) {
    return sendError(res, 500, 'ERR_ENV_ISOLATION_VIOLATION', `Preview client configuration must target '${expectedProjectId}'.`);
  }
  if (expectedProjectId && parsed.authDomain !== `${expectedProjectId}.firebaseapp.com`) {
    return sendError(res, 500, 'ERR_ENV_ISOLATION_VIOLATION', `Preview authDomain must target '${expectedProjectId}.firebaseapp.com'.`);
  }
  if (!expectedProjectId && (!parsed.projectId || parsed.projectId === 'smartwill-india')) {
    return sendError(res, 500, 'ERR_ENV_ISOLATION_VIOLATION', 'Local client configuration must target an explicit non-production Firebase project.');
  }

  const publicConfig = {};
  for (const key of PUBLIC_CONFIG_KEYS) {
    if (typeof parsed[key] === 'string' && parsed[key].trim()) publicConfig[key] = parsed[key].trim();
  }
  for (const required of ['apiKey', 'authDomain', 'projectId', 'appId', 'messagingSenderId']) {
    if (!publicConfig[required]) {
      return sendError(res, 500, 'ERR_CLIENT_CONFIG_INVALID', `Required public Firebase field '${required}' is missing.`);
    }
  }
  return res.status(200).json(publicConfig);
};
