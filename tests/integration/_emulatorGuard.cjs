#!/usr/bin/env node
'use strict';

const FORBIDDEN_PRODUCTION_PROJECT_ID = 'smartwill-india';
const DEFAULT_EMULATOR_PROJECT_ID = 'smartwill-india-dev';
const LOOPBACK_HOST_PORT_RE = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/i;

const SERVICE_EMULATOR_ENV_VARS = Object.freeze({
  firestore: 'FIRESTORE_EMULATOR_HOST',
  storage: 'FIREBASE_STORAGE_EMULATOR_HOST',
  auth: 'FIREBASE_AUTH_EMULATOR_HOST',
  database: 'FIREBASE_DATABASE_EMULATOR_HOST'
});

const UNEMULATED_ONLY_SERVICES = Object.freeze(['messaging', 'appCheck']);

function assertLoopbackHost(varName, value) {
  const trimmed = String(value || '').trim();
  if (!LOOPBACK_HOST_PORT_RE.test(trimmed)) {
    throw new Error(
      `ERR_EMULATOR_NON_LOOPBACK_HOST: ${varName}='${trimmed}' must point to a loopback host:port (127.0.0.1:<port> or localhost:<port>).`
    );
  }
  return trimmed;
}

function validateAndResolveEmulatorEnv(env = process.env, { requiredServices = ['firestore'] } = {}) {
  const servicesToRequire = Array.isArray(requiredServices) && requiredServices.length > 0
    ? [...new Set(requiredServices)]
    : ['firestore'];

  const configuredServices = {};
  for (const service of servicesToRequire) {
    const envVar = SERVICE_EMULATOR_ENV_VARS[service];
    if (!envVar) {
      throw new Error(`ERR_UNKNOWN_EMULATOR_SERVICE: Unsupported Firebase emulator service '${service}'.`);
    }
    const rawHost = String(env[envVar] || '').trim();
    if (!rawHost) {
      throw new Error(
        `ERR_EMULATOR_HOST_REQUIRED: ${envVar} is required for '${service}'; refusing to run against cloud Firebase.`
      );
    }
    configuredServices[service] = assertLoopbackHost(envVar, rawHost);
  }

  for (const [service, envVar] of Object.entries(SERVICE_EMULATOR_ENV_VARS)) {
    const val = String(env[envVar] || '').trim();
    if (val) {
      configuredServices[service] = assertLoopbackHost(envVar, val);
    }
  }

  for (const extraEmuVar of ['FUNCTIONS_EMULATOR_HOST', 'FIREBASE_EMULATOR_HUB']) {
    const val = String(env[extraEmuVar] || '').trim();
    if (val) {
      assertLoopbackHost(extraEmuVar, val);
    }
  }

  const rawVercelEnv = String(env.VERCEL_ENV || '').trim().toLowerCase();
  if (rawVercelEnv && rawVercelEnv !== 'test' && rawVercelEnv !== 'development') {
    throw new Error(`ERR_EMULATOR_VERCEL_ENV_CONFLICT: Integration emulator script cannot run when VERCEL_ENV='${rawVercelEnv}'.`);
  }

  if (String(env.GOOGLE_APPLICATION_CREDENTIALS || '').trim()) {
    throw new Error('ERR_EMULATOR_CREDENTIALS_FORBIDDEN: GOOGLE_APPLICATION_CREDENTIALS must not be set for local emulator integration tests.');
  }

  let firebaseConfigProjectId = '';
  const rawFirebaseConfig = String(env.FIREBASE_CONFIG || '').trim();
  if (rawFirebaseConfig) {
    let parsed;
    try {
      parsed = JSON.parse(rawFirebaseConfig);
    } catch (err) {
      throw new Error(`ERR_EMULATOR_MALFORMED_FIREBASE_CONFIG: FIREBASE_CONFIG is invalid JSON (${err.message}).`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('ERR_EMULATOR_MALFORMED_FIREBASE_CONFIG: FIREBASE_CONFIG must be a JSON object.');
    }
    firebaseConfigProjectId = typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '';
  }

  const candidates = [
    ['GCLOUD_PROJECT', String(env.GCLOUD_PROJECT || '').trim()],
    ['GOOGLE_CLOUD_PROJECT', String(env.GOOGLE_CLOUD_PROJECT || '').trim()],
    ['FIREBASE_CONFIG.projectId', firebaseConfigProjectId]
  ].filter(([, val]) => Boolean(val));

  for (const [name, val] of candidates) {
    if (val === FORBIDDEN_PRODUCTION_PROJECT_ID) {
      throw new Error(
        `ERR_PRODUCTION_PROJECT_FORBIDDEN: ${name}='${val}' is forbidden in emulator integration scripts; use '${DEFAULT_EMULATOR_PROJECT_ID}'.`
      );
    }
  }

  const uniqueProjects = [...new Set(candidates.map(([, val]) => val))];
  if (uniqueProjects.length > 1) {
    throw new Error(`ERR_EMULATOR_PROJECT_MISMATCH: Conflicting project IDs (${uniqueProjects.join(', ')}).`);
  }

  const projectId = uniqueProjects[0] || DEFAULT_EMULATOR_PROJECT_ID;
  if (projectId === FORBIDDEN_PRODUCTION_PROJECT_ID) {
    throw new Error(`ERR_PRODUCTION_PROJECT_FORBIDDEN: Refusing to initialize integration test with production projectId '${projectId}'.`);
  }

  return {
    projectId,
    firestoreHost: configuredServices.firestore || null,
    configuredServices
  };
}

function installUnemulatedServiceGuards(adminModule, configuredServices) {
  for (const [service, envVar] of Object.entries(SERVICE_EMULATOR_ENV_VARS)) {
    if (service === 'firestore' || configuredServices[service]) {
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(adminModule, service)
      || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(adminModule) || {}, service);
    if (!desc || desc.configurable) {
      Object.defineProperty(adminModule, service, {
        configurable: true,
        enumerable: false,
        get() {
          return () => {
            throw new Error(
              `ERR_EMULATOR_SERVICE_NOT_CONFIGURED: Firebase admin.${service}() accessed without loopback ${envVar} in isolated emulator test.`
            );
          };
        }
      });
    }
  }

  for (const service of UNEMULATED_ONLY_SERVICES) {
    const desc = Object.getOwnPropertyDescriptor(adminModule, service)
      || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(adminModule) || {}, service);
    if (!desc || desc.configurable) {
      Object.defineProperty(adminModule, service, {
        configurable: true,
        enumerable: false,
        get() {
          return () => {
            throw new Error(
              `ERR_EMULATOR_SERVICE_NOT_CONFIGURED: Firebase admin.${service}() has no local emulator and is forbidden in isolated integration tests.`
            );
          };
        }
      });
    }
  }
}

function initIsolatedEmulatorAdmin(adminModule, env = process.env, options = {}) {
  const resolved = validateAndResolveEmulatorEnv(env, options);
  env.NODE_ENV = 'test';
  delete env.VERCEL_ENV;
  env.GCLOUD_PROJECT = resolved.projectId;
  env.GOOGLE_CLOUD_PROJECT = resolved.projectId;
  if (!adminModule.apps.length) {
    adminModule.initializeApp({ projectId: resolved.projectId });
  }
  installUnemulatedServiceGuards(adminModule, resolved.configuredServices);
  return {
    projectId: resolved.projectId,
    firestoreHost: resolved.firestoreHost,
    configuredServices: resolved.configuredServices,
    db: adminModule.firestore()
  };
}

module.exports = Object.freeze({
  FORBIDDEN_PRODUCTION_PROJECT_ID,
  DEFAULT_EMULATOR_PROJECT_ID,
  SERVICE_EMULATOR_ENV_VARS,
  UNEMULATED_ONLY_SERVICES,
  assertLoopbackHost,
  validateAndResolveEmulatorEnv,
  installUnemulatedServiceGuards,
  initIsolatedEmulatorAdmin
});
