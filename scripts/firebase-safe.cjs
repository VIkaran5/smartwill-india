#!/usr/bin/env node
'use strict';

/**
 * Fail-closed Firebase CLI wrapper enforcing strict environment & project isolation.
 *
 * Project selection precedence & invariants:
 * - Always appends an explicit `--project <authoritativeProjectId>` flag and forces
 *   child `GCLOUD_PROJECT` / `GOOGLE_CLOUD_PROJECT`, overriding any ambient
 *   firebase-tools configstore `activeProjects` entry.
 * - Rejects conflicting `--project` / `-P` / clustered `-P<val>` flags, `--config` / `-c`
 *   overrides, mismatched `GCLOUD_PROJECT` / `GOOGLE_CLOUD_PROJECT` / `FIREBASE_CONFIG`,
 *   mismatched or forbidden `GOOGLE_APPLICATION_CREDENTIALS`, and incompatible `VERCEL_ENV`.
 *
 * Usage:
 *   node scripts/firebase-safe.cjs --target=<dev|staging|production> [--dry-run] -- <firebase-args...>
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const TARGET_PROJECTS = Object.freeze({
  dev: 'smartwill-india-dev',
  staging: 'smartwill-india-staging-65a7f',
  production: 'smartwill-india'
});

const KNOWN_SMARTWILL_PROJECTS = new Set([
  TARGET_PROJECTS.dev,
  TARGET_PROJECTS.staging,
  TARGET_PROJECTS.production,
  'smartwill-india-staging'
]);

const AUTHORIZED_STAGING_PREVIEW_BRANCH = 'feature/wp44-preview-download-integration';

const AUTHORIZED_DEPLOY_SCOPES = new Set(['functions', 'firestore', 'firestore:rules', 'firestore:indexes', 'storage']);

const AUTHORIZED_EMULATOR_SCOPES = new Set(['firestore', 'storage', 'auth', 'functions', 'database']);

const AUTHORIZED_EMULATORS_EXEC_COMMANDS = Object.freeze({
  'node tests/integration/track1EmulatorTest.cjs': Object.freeze(['firestore', 'storage']),
  'node tests/integration/stage4WP42BConcurrencyEmulator.cjs': Object.freeze(['firestore', 'storage']),
  'node tests/integration/stage4WP42CEmulatorTest.cjs': Object.freeze(['firestore']),
  'node tests/integration/reconciliationEmulator.cjs': Object.freeze(['firestore']),
  'node tests/integration/referralConcurrencyEmulator.cjs': Object.freeze(['firestore']),
  'npx vitest run tests/unit/stage1Revision14_1Acceptance.test.js': Object.freeze(['firestore', 'storage']),
  'npx vitest run tests/unit/stage4DraftContract.test.js': Object.freeze(['firestore'])
});

const ALLOWED_COMMANDS_BY_TARGET = Object.freeze({
  dev: new Set(['emulators:start', 'emulators:exec']),
  staging: new Set(['deploy', 'functions:log']),
  production: new Set(['deploy', 'functions:log'])
});

const EMULATOR_HOST_ENV_VARS = Object.freeze([
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_STORAGE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_DATABASE_EMULATOR_HOST',
  'FUNCTIONS_EMULATOR_HOST',
  'FIREBASE_EMULATOR_HUB',
  'FUNCTIONS_EMULATOR'
]);

const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');

function fail(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  throw err;
}

function parseFirebaseConfigProjectId(rawConfig) {
  if (rawConfig === undefined || rawConfig === null || String(rawConfig).trim() === '') {
    return null;
  }
  let parsed;
  try {
    parsed = typeof rawConfig === 'object' ? rawConfig : JSON.parse(String(rawConfig).trim());
  } catch (err) {
    fail('ERR_MALFORMED_FIREBASE_CONFIG', `FIREBASE_CONFIG is invalid JSON (${err.message}).`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('ERR_MALFORMED_FIREBASE_CONFIG', 'FIREBASE_CONFIG must be a JSON object.');
  }
  const projectId = typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '';
  if (!projectId) {
    fail('ERR_MALFORMED_FIREBASE_CONFIG', 'FIREBASE_CONFIG must contain a non-empty projectId.');
  }
  return projectId;
}

function validateFirebasercFile({
  repoRoot = DEFAULT_REPO_ROOT,
  fsModule = fs,
  pathModule = path
} = {}) {
  const rcPath = pathModule.join(repoRoot, '.firebaserc');
  if (!fsModule.existsSync(rcPath)) {
    fail('ERR_FIREBASERC_MISSING', `.firebaserc not found at '${rcPath}'.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fsModule.readFileSync(rcPath, 'utf8'));
  } catch (err) {
    fail('ERR_FIREBASERC_INVALID', `.firebaserc is invalid JSON (${err.message}).`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.projects || typeof parsed.projects !== 'object' || Array.isArray(parsed.projects)) {
    fail('ERR_FIREBASERC_INVALID', '.firebaserc must define a top-level "projects" object.');
  }
  const { projects } = parsed;
  if (Object.prototype.hasOwnProperty.call(projects, 'default')) {
    fail('ERR_FIREBASERC_DEFAULT_FORBIDDEN', '.firebaserc must NOT define a "default" alias (fail-closed project selection required).');
  }
  for (const [alias, projectId] of Object.entries(projects)) {
    if (String(projectId || '').trim() === TARGET_PROJECTS.production) {
      fail('ERR_FIREBASERC_PRODUCTION_ALIAS_FORBIDDEN', `.firebaserc alias '${alias}' must not map to production project '${TARGET_PROJECTS.production}'.`);
    }
  }
  if (projects.development !== TARGET_PROJECTS.dev) {
    fail('ERR_FIREBASERC_INVALID_ALIAS', `.firebaserc projects.development must equal '${TARGET_PROJECTS.dev}'.`);
  }
  if (projects.staging !== TARGET_PROJECTS.staging) {
    fail('ERR_FIREBASERC_INVALID_ALIAS', `.firebaserc projects.staging must equal '${TARGET_PROJECTS.staging}'.`);
  }
  return Object.freeze({ ...projects });
}

function parseWrapperCliArgs(argv) {
  let target = null;
  let dryRun = false;
  let sawSeparator = false;
  const firebaseArgs = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (sawSeparator) {
      firebaseArgs.push(arg);
      continue;
    }
    if (arg === '--') {
      sawSeparator = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg.startsWith('--target=')) {
      if (target !== null) fail('ERR_CONFLICTING_TARGET_FLAGS', 'Repeated --target flags are forbidden.');
      target = arg.slice('--target='.length).trim();
      continue;
    }
    if (arg === '--target') {
      if (target !== null) fail('ERR_CONFLICTING_TARGET_FLAGS', 'Repeated --target flags are forbidden.');
      if (i + 1 >= argv.length) fail('ERR_INVALID_TARGET', 'Missing value for --target.');
      target = String(argv[++i]).trim();
      continue;
    }
    firebaseArgs.push(arg);
  }

  return { target, dryRun, firebaseArgs };
}

function inspectAndStripProjectFlags(firebaseArgs, expectedProjectId) {
  const cleanedArgs = [];
  const seenProjects = [];

  for (let i = 0; i < firebaseArgs.length; i += 1) {
    const tok = String(firebaseArgs[i]);
    if (tok === '--config' || tok === '-c' || tok.startsWith('--config=') || tok.startsWith('-c=') || (/^-c.+/.test(tok))) {
      fail('ERR_UNSUPPORTED_FIREBASE_CONFIG_FLAG', `Custom Firebase config override '${tok}' is forbidden.`);
    }
    if (tok === '--project' || tok === '-P') {
      if (i + 1 >= firebaseArgs.length) {
        fail('ERR_INVALID_PROJECT_FLAG', `Missing project ID after '${tok}'.`);
      }
      const val = String(firebaseArgs[++i]).trim();
      if (!val || val.startsWith('-')) {
        fail('ERR_INVALID_PROJECT_FLAG', `Invalid empty or flag-like project ID after '${tok}'.`);
      }
      seenProjects.push(val);
      continue;
    }
    if (tok.startsWith('--project=') || tok.startsWith('-P=')) {
      const val = tok.slice(tok.indexOf('=') + 1).trim();
      if (!val) {
        fail('ERR_INVALID_PROJECT_FLAG', `Empty project ID in '${tok}'.`);
      }
      seenProjects.push(val);
      continue;
    }
    if (/^-P.+/.test(tok)) {
      fail('ERR_UNSUPPORTED_PROJECT_FLAG_FORM', `Clustered project flag '${tok}' is forbidden; use '--project ${expectedProjectId}'.`);
    }
    cleanedArgs.push(tok);
  }

  if (seenProjects.length > 1) {
    fail('ERR_CONFLICTING_PROJECT_FLAGS', `Repeated or conflicting --project/-P arguments are forbidden (${seenProjects.join(', ')}).`);
  }
  if (seenProjects.length === 1 && seenProjects[0] !== expectedProjectId) {
    fail('ERR_FIREBASE_PROJECT_MISMATCH', `Requested project '${seenProjects[0]}' does not match target authoritative project '${expectedProjectId}'.`);
  }

  return cleanedArgs;
}

function validateApplicationCredentials({ target, expectedProjectId, env = process.env, fsModule = fs }) {
  const rawCredPath = String(env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (!rawCredPath) {
    return null;
  }
  if (target === 'dev') {
    fail('ERR_DEV_CREDENTIALS_FORBIDDEN', 'GOOGLE_APPLICATION_CREDENTIALS must not be set for local emulator target dev.');
  }
  if (!fsModule.existsSync(rawCredPath)) {
    fail('ERR_CREDENTIALS_FILE_MISSING', `GOOGLE_APPLICATION_CREDENTIALS file not found at '${rawCredPath}'.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fsModule.readFileSync(rawCredPath, 'utf8'));
  } catch (err) {
    fail('ERR_CREDENTIALS_INVALID', `GOOGLE_APPLICATION_CREDENTIALS JSON is invalid (${err.message}).`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('ERR_CREDENTIALS_INVALID', 'GOOGLE_APPLICATION_CREDENTIALS must contain a JSON object.');
  }
  const credProjectId = typeof parsed.project_id === 'string' ? parsed.project_id.trim() : '';
  if (!credProjectId) {
    fail('ERR_CREDENTIALS_INVALID', 'GOOGLE_APPLICATION_CREDENTIALS must define a non-empty project_id.');
  }
  // Distinguish credential IAM host project from the explicit Firebase deployment target:
  // allow dedicated external/CI IAM host projects as well as target-matched credentials,
  // while blocking known cross-environment SmartWill credentials (dev/staging/production collisions).
  if (KNOWN_SMARTWILL_PROJECTS.has(credProjectId) && credProjectId !== expectedProjectId) {
    fail(
      'ERR_FIREBASE_CREDENTIALS_PROJECT_MISMATCH',
      `GOOGLE_APPLICATION_CREDENTIALS belongs to SmartWill project '${credProjectId}', which conflicts with target '${target}' (${expectedProjectId}).`
    );
  }
  return {
    projectId: credProjectId,
    classification: credProjectId === expectedProjectId ? 'target-matched' : 'external-iam-host'
  };
}

function extractOnlyTargets(args) {
  let onlyRaw = null;
  let count = 0;
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '--only') {
      if (i + 1 >= args.length) fail('ERR_INVALID_DEPLOY_SCOPE', 'Missing value for --only.');
      onlyRaw = String(args[++i]).trim();
      count += 1;
    } else if (tok.startsWith('--only=')) {
      onlyRaw = tok.slice('--only='.length).trim();
      count += 1;
    }
  }
  if (count === 0 || !onlyRaw) {
    fail('ERR_UNSCOPED_DEPLOY_FORBIDDEN', 'Deploy commands must specify an explicit non-empty --only target.');
  }
  if (count > 1) {
    fail('ERR_CONFLICTING_DEPLOY_SCOPE', 'Repeated --only flags are forbidden.');
  }
  const scopes = onlyRaw.split(',').map((s) => s.trim()).filter(Boolean);
  if (scopes.length === 0) {
    fail('ERR_UNSCOPED_DEPLOY_FORBIDDEN', 'Deploy --only list cannot be empty.');
  }
  for (const scope of scopes) {
    const isAllowed = AUTHORIZED_DEPLOY_SCOPES.has(scope) || /^functions:[A-Za-z0-9_-]+$/.test(scope);
    if (!isAllowed) {
      fail('ERR_FORBIDDEN_DEPLOY_SCOPE', `Deploy target '${scope}' is outside the authorized Firebase scopes (functions, firestore, storage).`);
    }
  }
  return scopes;
}

function validateEmulatorsExecArgs(args) {
  let onlyRaw = null;
  let onlyCount = 0;
  const positionals = [];

  for (let i = 0; i < args.length; i += 1) {
    const tok = String(args[i]);
    if (tok === '--only') {
      if (i + 1 >= args.length) {
        fail('ERR_EMULATORS_EXEC_SCOPE_INVALID', 'Missing value for --only in emulators:exec.');
      }
      onlyRaw = String(args[++i]).trim();
      onlyCount += 1;
      continue;
    }
    if (tok.startsWith('--only=')) {
      onlyRaw = tok.slice('--only='.length).trim();
      onlyCount += 1;
      continue;
    }
    if (tok === '--non-interactive') {
      continue;
    }
    if (tok.startsWith('-')) {
      fail('ERR_FORBIDDEN_EMULATORS_EXEC_FLAG', `Unsupported option '${tok}' in emulators:exec.`);
    }
    positionals.push(tok);
  }

  if (positionals.length === 0) {
    fail('ERR_MISSING_EMULATORS_EXEC_COMMAND', 'emulators:exec requires an approved command string.');
  }
  if (positionals.length > 1) {
    fail('ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND', 'emulators:exec accepts exactly one quoted command string.');
  }

  const execCommand = positionals[0].trim();
  if (!execCommand || /[;&|`$><\r\n]/.test(execCommand) || /(?:^|\s|["'\\\/])firebase(?:\.cmd|\.exe|\.js)?(?:\s|$|["'])/i.test(execCommand)) {
    fail(
      'ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND',
      `Nested Firebase CLI or shell control syntax is forbidden in emulators:exec ('${execCommand}').`
    );
  }
  if (!Object.prototype.hasOwnProperty.call(AUTHORIZED_EMULATORS_EXEC_COMMANDS, execCommand)) {
    fail(
      'ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND',
      `Command '${execCommand}' is not in the approved emulators:exec entrypoint allowlist.`
    );
  }

  if (onlyCount !== 1 || !onlyRaw) {
    fail('ERR_EMULATORS_EXEC_SCOPE_INVALID', 'emulators:exec requires a single non-empty --only emulator list.');
  }
  const scopes = onlyRaw.split(',').map((s) => s.trim()).filter(Boolean);
  if (scopes.length === 0) {
    fail('ERR_EMULATORS_EXEC_SCOPE_INVALID', 'emulators:exec --only list cannot be empty.');
  }
  for (const scope of scopes) {
    if (!AUTHORIZED_EMULATOR_SCOPES.has(scope)) {
      fail('ERR_EMULATORS_EXEC_SCOPE_INVALID', `Unsupported emulator scope '${scope}' in emulators:exec.`);
    }
  }
  const requiredScopes = AUTHORIZED_EMULATORS_EXEC_COMMANDS[execCommand];
  for (const reqScope of requiredScopes) {
    if (!scopes.includes(reqScope)) {
      fail(
        'ERR_EMULATORS_EXEC_SCOPE_MISMATCH',
        `Approved emulators:exec entrypoint '${execCommand}' requires emulator '${reqScope}'.`
      );
    }
  }

  return { execCommand, scopes };
}

function validateFirebaseCommandPolicy({
  target,
  firebaseArgs,
  env = process.env,
  repoRoot = DEFAULT_REPO_ROOT,
  fsModule = fs,
  pathModule = path
} = {}) {
  if (!target || !Object.prototype.hasOwnProperty.call(TARGET_PROJECTS, target)) {
    fail('ERR_INVALID_FIREBASE_TARGET', `Target '${String(target)}' is invalid. Expected one of: dev, staging, production.`);
  }
  const expectedProjectId = TARGET_PROJECTS[target];

  validateFirebasercFile({ repoRoot, fsModule, pathModule });

  if (!Array.isArray(firebaseArgs) || firebaseArgs.length === 0) {
    fail('ERR_MISSING_FIREBASE_COMMAND', 'No Firebase subcommand was supplied.');
  }

  const rawCommand = String(firebaseArgs[0]).trim();
  if (!rawCommand || rawCommand.startsWith('-') || rawCommand === 'firebase') {
    fail('ERR_INVALID_FIREBASE_COMMAND', `Expected a Firebase CLI subcommand first, received '${rawCommand}'.`);
  }

  const cleanedArgs = inspectAndStripProjectFlags(firebaseArgs, expectedProjectId);
  const allowedCommands = ALLOWED_COMMANDS_BY_TARGET[target];
  if (!allowedCommands.has(rawCommand)) {
    fail('ERR_FORBIDDEN_FIREBASE_COMMAND', `Command '${rawCommand}' is forbidden for target '${target}' (${expectedProjectId}).`);
  }

  // Check active emulator environment variables
  const activeEmulatorVars = EMULATOR_HOST_ENV_VARS.filter((name) => Boolean(String(env[name] || '').trim()));
  if ((target === 'staging' || target === 'production') && activeEmulatorVars.length > 0) {
    fail(
      target === 'production' ? 'ERR_PRODUCTION_EMULATOR_CONFLICT' : 'ERR_STAGING_EMULATOR_CONFLICT',
      `Target '${target}' cannot run while emulator env vars are set: ${activeEmulatorVars.join(', ')}.`
    );
  }

  // Check ambient project env variables for cross-environment contamination
  const gcloudProject = String(env.GCLOUD_PROJECT || '').trim();
  const googleCloudProject = String(env.GOOGLE_CLOUD_PROJECT || '').trim();
  const firebaseConfigProject = parseFirebaseConfigProjectId(env.FIREBASE_CONFIG);
  for (const [envName, val] of [
    ['GCLOUD_PROJECT', gcloudProject],
    ['GOOGLE_CLOUD_PROJECT', googleCloudProject],
    ['FIREBASE_CONFIG.projectId', firebaseConfigProject]
  ]) {
    if (val && val !== expectedProjectId) {
      fail('ERR_FIREBASE_ENV_PROJECT_MISMATCH', `${envName}='${val}' conflicts with target '${target}' (${expectedProjectId}).`);
    }
  }

  validateApplicationCredentials({ target, expectedProjectId, env, fsModule });

  const vercelEnv = String(env.VERCEL_ENV || '').trim().toLowerCase();
  const vercelBranch = String(env.VERCEL_GIT_COMMIT_REF || '').trim();
  if (target === 'dev') {
    if (vercelEnv && vercelEnv !== 'development') {
      fail('ERR_DEV_VERCEL_ENV_CONFLICT', `Local dev Firebase operations cannot run when VERCEL_ENV='${vercelEnv}'.`);
    }
  } else if (target === 'staging') {
    if (vercelEnv && vercelEnv !== 'preview') {
      fail('ERR_STAGING_VERCEL_ENV_CONFLICT', `Staging Firebase operations cannot run when VERCEL_ENV='${vercelEnv}'.`);
    }
    if (vercelEnv === 'preview' && vercelBranch && vercelBranch !== AUTHORIZED_STAGING_PREVIEW_BRANCH) {
      fail(
        'ERR_STAGING_VERCEL_ENV_CONFLICT',
        `Staging Firebase operations cannot run for preview branch '${vercelBranch}' (expected '${AUTHORIZED_STAGING_PREVIEW_BRANCH}').`
      );
    }
  } else if (target === 'production') {
    if (vercelEnv && vercelEnv !== 'production') {
      fail('ERR_PRODUCTION_VERCEL_ENV_CONFLICT', `Production Firebase operations cannot run when VERCEL_ENV='${vercelEnv}'.`);
    }
  }

  if (rawCommand === 'emulators:exec') {
    validateEmulatorsExecArgs(cleanedArgs.slice(1));
  }

  if (rawCommand === 'deploy') {
    extractOnlyTargets(cleanedArgs.slice(1));
    if (target === 'staging' && String(env.CONFIRM_STAGING_FIREBASE_DEPLOY || '').trim() !== TARGET_PROJECTS.staging) {
      fail('ERR_STAGING_DEPLOY_CONFIRMATION_REQUIRED', `Staging deploy requires CONFIRM_STAGING_FIREBASE_DEPLOY=${TARGET_PROJECTS.staging}.`);
    }
    if (target === 'production' && String(env.CONFIRM_PRODUCTION_FIREBASE_DEPLOY || '').trim() !== TARGET_PROJECTS.production) {
      fail('ERR_PRODUCTION_DEPLOY_CONFIRMATION_REQUIRED', `Production deploy requires explicit CONFIRM_PRODUCTION_FIREBASE_DEPLOY=${TARGET_PROJECTS.production}.`);
    }
  }

  if (rawCommand === 'functions:log') {
    if (target === 'staging') {
      const confirmLogs = String(env.CONFIRM_STAGING_FIREBASE_LOGS || '').trim();
      const confirmDeploy = String(env.CONFIRM_STAGING_FIREBASE_DEPLOY || '').trim();
      if (confirmLogs !== TARGET_PROJECTS.staging && confirmDeploy !== TARGET_PROJECTS.staging) {
        fail('ERR_STAGING_LOGS_CONFIRMATION_REQUIRED', `Staging log access requires CONFIRM_STAGING_FIREBASE_LOGS=${TARGET_PROJECTS.staging}.`);
      }
    } else if (target === 'production') {
      const confirmLogs = String(env.CONFIRM_PRODUCTION_FIREBASE_LOGS || '').trim();
      const confirmDeploy = String(env.CONFIRM_PRODUCTION_FIREBASE_DEPLOY || '').trim();
      if (confirmLogs !== TARGET_PROJECTS.production && confirmDeploy !== TARGET_PROJECTS.production) {
        fail('ERR_PRODUCTION_LOGS_CONFIRMATION_REQUIRED', `Production log access requires CONFIRM_PRODUCTION_FIREBASE_LOGS=${TARGET_PROJECTS.production}.`);
      }
    }
  }

  const finalArgs = [...cleanedArgs, '--project', expectedProjectId];
  return Object.freeze({
    target,
    projectId: expectedProjectId,
    command: rawCommand,
    finalArgs: Object.freeze(finalArgs)
  });
}

function resolveWindowsFirebaseEntrypoint({ env = process.env, fsModule = fs, pathModule = path } = {}) {
  const candidates = [];
  if (env.APPDATA) {
    candidates.push(pathModule.join(env.APPDATA, 'npm', 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'));
  }
  if (env.npm_config_prefix) {
    candidates.push(pathModule.join(env.npm_config_prefix, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'));
  }
  for (const candidate of candidates) {
    if (fsModule.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function runFirebaseSafe({
  argv = process.argv.slice(2),
  env = process.env,
  repoRoot = DEFAULT_REPO_ROOT,
  execFileSyncImpl = execFileSync,
  fsModule = fs,
  pathModule = path,
  platform = process.platform,
  nodeExecPath = process.execPath
} = {}) {
  const { target, dryRun, firebaseArgs } = parseWrapperCliArgs(argv);
  const policy = validateFirebaseCommandPolicy({
    target,
    firebaseArgs,
    env,
    repoRoot,
    fsModule,
    pathModule
  });

  if (dryRun) {
    return {
      executed: false,
      dryRun: true,
      target: policy.target,
      projectId: policy.projectId,
      command: policy.command,
      finalArgs: policy.finalArgs
    };
  }

  const childEnv = {
    ...env,
    GCLOUD_PROJECT: policy.projectId,
    GOOGLE_CLOUD_PROJECT: policy.projectId
  };

  if (platform === 'win32') {
    const firebaseBinJs = resolveWindowsFirebaseEntrypoint({ env, fsModule, pathModule });
    if (!firebaseBinJs) {
      fail('ERR_FIREBASE_CLI_NOT_FOUND', 'Unable to locate firebase-tools JS entrypoint for shell-free execution on Windows.');
    }
    execFileSyncImpl(nodeExecPath, [firebaseBinJs, ...policy.finalArgs], {
      cwd: repoRoot,
      env: childEnv,
      stdio: 'inherit',
      shell: false
    });
  } else {
    execFileSyncImpl('firebase', policy.finalArgs, {
      cwd: repoRoot,
      env: childEnv,
      stdio: 'inherit',
      shell: false
    });
  }

  return {
    executed: true,
    dryRun: false,
    target: policy.target,
    projectId: policy.projectId,
    command: policy.command,
    finalArgs: policy.finalArgs
  };
}

if (require.main === module) {
  try {
    const result = runFirebaseSafe();
    if (result.dryRun) {
      console.log(`[firebase-safe DRY-RUN] target=${result.target} project=${result.projectId} args=${JSON.stringify(result.finalArgs)}`);
    }
  } catch (err) {
    console.error(`[firebase-safe BLOCKED] ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = Object.freeze({
  TARGET_PROJECTS,
  AUTHORIZED_STAGING_PREVIEW_BRANCH,
  AUTHORIZED_DEPLOY_SCOPES,
  AUTHORIZED_EMULATOR_SCOPES,
  AUTHORIZED_EMULATORS_EXEC_COMMANDS,
  ALLOWED_COMMANDS_BY_TARGET,
  EMULATOR_HOST_ENV_VARS,
  parseFirebaseConfigProjectId,
  validateFirebasercFile,
  parseWrapperCliArgs,
  inspectAndStripProjectFlags,
  validateApplicationCredentials,
  extractOnlyTargets,
  validateEmulatorsExecArgs,
  validateFirebaseCommandPolicy,
  resolveWindowsFirebaseEntrypoint,
  runFirebaseSafe
});
