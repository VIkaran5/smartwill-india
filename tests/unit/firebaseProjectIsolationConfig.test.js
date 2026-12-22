import { describe, it, expect, vi } from 'vitest';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  TARGET_PROJECTS,
  AUTHORIZED_STAGING_PREVIEW_BRANCH,
  AUTHORIZED_EMULATORS_EXEC_COMMANDS,
  ALLOWED_COMMANDS_BY_TARGET,
  EMULATOR_HOST_ENV_VARS,
  validateFirebasercFile,
  validateFirebaseCommandPolicy,
  runFirebaseSafe
} = require('../../scripts/firebase-safe.cjs');

const {
  FORBIDDEN_PRODUCTION_PROJECT_ID,
  DEFAULT_EMULATOR_PROJECT_ID,
  validateAndResolveEmulatorEnv,
  initIsolatedEmulatorAdmin
} = require('../../tests/integration/_emulatorGuard.cjs');

const repoRoot = path.resolve(__dirname, '../..');

describe('Step 3 — Firebase Project Isolation Configuration & Fail-Closed CLI Wrapper', () => {
  describe('1. .firebaserc and Package Script Configuration', () => {
    it('removes production default alias and defines explicit development & staging aliases only', () => {
      const rc = JSON.parse(fs.readFileSync(path.join(repoRoot, '.firebaserc'), 'utf8'));
      expect(rc.projects).toBeDefined();
      expect(Object.prototype.hasOwnProperty.call(rc.projects, 'default')).toBe(false);
      expect(rc.projects.development).toBe('smartwill-india-dev');
      expect(rc.projects.staging).toBe('smartwill-india-staging-65a7f');
      for (const projectId of Object.values(rc.projects)) {
        expect(projectId).not.toBe('smartwill-india');
      }
      expect(validateFirebasercFile({ repoRoot })).toEqual({
        development: 'smartwill-india-dev',
        staging: 'smartwill-india-staging-65a7f'
      });
    });

    it('contains zero bare firebase CLI scripts in root package.json and preserves core build/test scripts', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
      expect(pkg.scripts.build).toBe('node scripts/build-dist.cjs');
      expect(pkg.scripts.test).toBe('vitest run');
      expect(pkg.scripts['test:e2e']).toBe('playwright test');

      for (const [name, cmd] of Object.entries(pkg.scripts)) {
        expect(cmd).not.toContain('functions:shell');
        expect(/\bfirebase\s+(deploy|emulators|use|functions|hosting|firestore|storage)/i.test(cmd)).toBe(false);
        if (name.startsWith('test:emu:') || name === 'emulators:dev') {
          expect(cmd).toContain('scripts/firebase-safe.cjs --target=dev');
        }
        if (name.endsWith(':staging')) {
          expect(cmd).toContain('scripts/firebase-safe.cjs --target=staging');
        }
        if (name.endsWith(':production')) {
          expect(cmd).toContain('scripts/firebase-safe.cjs --target=production');
        }
      }
    });

    it('blocks bare deploy/logs and functions:shell in functions/package.json and routes dev/logs scripts safely', () => {
      const fnPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'functions/package.json'), 'utf8'));
      for (const cmd of Object.values(fnPkg.scripts)) {
        expect(cmd).not.toContain('functions:shell');
        expect(/\bfirebase\s+(deploy|emulators|use|functions|hosting|firestore|storage)/i.test(cmd)).toBe(false);
      }
      expect(fnPkg.scripts.serve).toContain('firebase-safe.cjs --target=dev');
      expect(fnPkg.scripts.serve).toContain('emulators:start --only functions');
      expect(fnPkg.scripts.shell).toContain('ERR_FORBIDDEN_FIREBASE_COMMAND');
      expect(fnPkg.scripts.start).toBe('npm run shell');
      expect(fnPkg.scripts['logs:staging']).toContain('firebase-safe.cjs --target=staging');
      expect(fnPkg.scripts['logs:production']).toContain('firebase-safe.cjs --target=production');

      // Execute the fail-closed inline guards configured for bare deploy, logs, and blocked shell
      expect(() => execFileSync(process.execPath, ['-e', fnPkg.scripts.deploy.replace(/^node -e "(.*)"$/, '$1')], {
        stdio: 'pipe'
      })).toThrow();
      expect(() => execFileSync(process.execPath, ['-e', fnPkg.scripts.logs.replace(/^node -e "(.*)"$/, '$1')], {
        stdio: 'pipe'
      })).toThrow();
      expect(() => execFileSync(process.execPath, ['-e', fnPkg.scripts.shell.replace(/^node -e "(.*)"$/, '$1')], {
        stdio: 'pipe'
      })).toThrow(/ERR_FORBIDDEN_FIREBASE_COMMAND/);
    });
  });

  describe('2. Fail-Closed Wrapper Validation (Denied Commands NEVER Spawn Firebase)', () => {
    it('rejects missing, empty, unknown, or repeated targets before spawning', () => {
      for (const argv of [
        ['--', 'emulators:start'],
        ['--target=', '--', 'emulators:start'],
        ['--target=prod', '--', 'deploy', '--only', 'functions'],
        ['--target=local', '--', 'emulators:start'],
        ['--target=dev', '--target=staging', '--', 'emulators:start'],
        ['--target']
      ]) {
        const execMock = vi.fn();
        expect(() => runFirebaseSafe({ argv, repoRoot, env: {}, execFileSyncImpl: execMock })).toThrow();
        expect(execMock).not.toHaveBeenCalled();
      }
    });

    it('rejects missing commands or flag-first / raw-firebase invocations without spawning', () => {
      for (const argv of [
        ['--target=dev'],
        ['--target=dev', '--'],
        ['--target=dev', '--', '--project', 'smartwill-india-dev'],
        ['--target=dev', '--', 'firebase', 'emulators:start']
      ]) {
        const execMock = vi.fn();
        expect(() => runFirebaseSafe({ argv, repoRoot, env: {}, execFileSyncImpl: execMock })).toThrow();
        expect(execMock).not.toHaveBeenCalled();
      }
    });

    it('rejects unexpected project IDs, clustered -P, config overrides, and conflicting --project/-P flags', () => {
      const badCases = [
        ['--target=dev', '--', 'emulators:start', '--project', 'smartwill-india'],
        ['--target=dev', '--', 'emulators:start', '-P', 'smartwill-india-staging-65a7f'],
        ['--target=dev', '--', 'emulators:start', '-Psmartwill-india'],
        ['--target=dev', '--', 'emulators:start', '-Psmartwill-india-dev'],
        ['--target=dev', '--', 'emulators:start', '--config', 'firebase.prod.json'],
        ['--target=dev', '--', 'emulators:start', '--config=firebase.prod.json'],
        ['--target=dev', '--', 'emulators:start', '-c', 'firebase.prod.json'],
        ['--target=dev', '--', 'emulators:start', '-c=firebase.prod.json'],
        ['--target=dev', '--', 'emulators:start', '-calt.json'],
        ['--target=dev', '--', 'emulators:start', '--project=development'],
        ['--target=dev', '--', 'emulators:start', '-P=default'],
        ['--target=staging', '--', 'functions:log', '--project', 'smartwill-india'],
        ['--target=staging', '--', 'functions:log', '--project=smartwill-india-dev'],
        ['--target=dev', '--', 'emulators:start', '--project', 'smartwill-india-dev', '--project', 'smartwill-india'],
        ['--target=dev', '--', 'emulators:start', '--project', 'smartwill-india-dev', '-P', 'smartwill-india-dev'],
        ['--target=dev', '--', 'emulators:start', '--project'],
        ['--target=dev', '--', 'emulators:start', '--project=']
      ];
      for (const argv of badCases) {
        const execMock = vi.fn();
        expect(() => runFirebaseSafe({ argv, repoRoot, env: {}, execFileSyncImpl: execMock })).toThrow();
        expect(execMock).not.toHaveBeenCalled();
      }
    });

    it('detects and rejects any .firebaserc containing a default or production alias', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-firebaserc-'));
      try {
        for (const badRc of [
          { projects: { default: 'smartwill-india', development: 'smartwill-india-dev', staging: 'smartwill-india-staging-65a7f' } },
          { projects: { default: 'smartwill-india-dev', development: 'smartwill-india-dev', staging: 'smartwill-india-staging-65a7f' } },
          { projects: { development: 'smartwill-india-dev', staging: 'smartwill-india-staging-65a7f', production: 'smartwill-india' } }
        ]) {
          fs.writeFileSync(path.join(tmpDir, '.firebaserc'), JSON.stringify(badRc), 'utf8');
          const execMock = vi.fn();
          expect(() => runFirebaseSafe({
            argv: ['--target=dev', '--', 'emulators:start', '--only', 'firestore'],
            repoRoot: tmpDir,
            env: {},
            execFileSyncImpl: execMock
          })).toThrow(/ERR_FIREBASERC_/);
          expect(execMock).not.toHaveBeenCalled();
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('enforces strict command/target policy matrix, emulator-only dev allowlist, and deploy scope rules', () => {
      expect(Array.from(ALLOWED_COMMANDS_BY_TARGET.dev).sort()).toEqual(['emulators:exec', 'emulators:start']);
      expect(ALLOWED_COMMANDS_BY_TARGET.dev.has('functions:shell')).toBe(false);
      expect(ALLOWED_COMMANDS_BY_TARGET.staging.has('functions:shell')).toBe(false);
      expect(ALLOWED_COMMANDS_BY_TARGET.production.has('functions:shell')).toBe(false);

      const forbiddenCases = [
        { argv: ['--target=dev', '--', 'functions:shell'], env: {}, errRe: /ERR_FORBIDDEN_FIREBASE_COMMAND/ },
        { argv: ['--target=dev', '--dry-run', '--', 'functions:shell'], env: {}, errRe: /ERR_FORBIDDEN_FIREBASE_COMMAND/ },
        { argv: ['--target=dev', '--', 'functions:shell', '--project', 'smartwill-india-dev'], env: {}, errRe: /ERR_FORBIDDEN_FIREBASE_COMMAND/ },
        { argv: ['--target=staging', '--', 'functions:shell'], env: {}, errRe: /ERR_FORBIDDEN_FIREBASE_COMMAND/ },
        { argv: ['--target=production', '--', 'functions:shell'], env: {}, errRe: /ERR_FORBIDDEN_FIREBASE_COMMAND/ },
        { argv: ['--target=dev', '--', 'deploy', '--only', 'functions'], env: {} },
        { argv: ['--target=dev', '--', 'functions:log'], env: {} },
        { argv: ['--target=dev', '--', 'use', 'staging'], env: {} },
        { argv: ['--target=dev', '--', 'firestore:delete', '--all-collections'], env: {} },
        { argv: ['--target=staging', '--', 'emulators:start', '--only', 'firestore'], env: {} },
        { argv: ['--target=staging', '--', 'emulators:exec', '--only', 'firestore', 'node x.js'], env: {} },
        { argv: ['--target=staging', '--', 'deploy'], env: { CONFIRM_STAGING_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f' } },
        { argv: ['--target=staging', '--', 'deploy', '--only', 'hosting'], env: { CONFIRM_STAGING_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f' } },
        { argv: ['--target=staging', '--', 'deploy', '--only', 'functions'], env: {} },
        { argv: ['--target=production', '--', 'emulators:start', '--only', 'firestore'], env: { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india' } },
        { argv: ['--target=production', '--', 'deploy'], env: { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india' } },
        { argv: ['--target=production', '--', 'deploy', '--only', 'hosting'], env: { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india' } }
      ];
      for (const { argv, env, errRe } of forbiddenCases) {
        const execMock = vi.fn();
        if (errRe) {
          expect(() => runFirebaseSafe({ argv, repoRoot, env, execFileSyncImpl: execMock })).toThrow(errRe);
        } else {
          expect(() => runFirebaseSafe({ argv, repoRoot, env, execFileSyncImpl: execMock })).toThrow();
        }
        expect(execMock).not.toHaveBeenCalled();
      }
    });

    it('requires explicit confirmation for production deploy/logs and blocks all emulator env variables in production & staging', () => {
      // Missing or wrong production deploy confirmation
      for (const env of [{}, { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'yes' }, { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f' }]) {
        const execMock = vi.fn();
        expect(() => runFirebaseSafe({
          argv: ['--target=production', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env,
          execFileSyncImpl: execMock
        })).toThrow(/ERR_PRODUCTION_DEPLOY_CONFIRMATION_REQUIRED/);
        expect(execMock).not.toHaveBeenCalled();
      }

      // Missing staging or production logs confirmation
      const execStagingLogsMock = vi.fn();
      expect(() => runFirebaseSafe({
        argv: ['--target=staging', '--', 'functions:log'],
        repoRoot,
        env: {},
        execFileSyncImpl: execStagingLogsMock
      })).toThrow(/ERR_STAGING_LOGS_CONFIRMATION_REQUIRED/);
      expect(execStagingLogsMock).not.toHaveBeenCalled();

      const execLogsMock = vi.fn();
      expect(() => runFirebaseSafe({
        argv: ['--target=production', '--', 'functions:log'],
        repoRoot,
        env: {},
        execFileSyncImpl: execLogsMock
      })).toThrow(/ERR_PRODUCTION_LOGS_CONFIRMATION_REQUIRED/);
      expect(execLogsMock).not.toHaveBeenCalled();

      // VERCEL_ENV cross-environment enforcement across dev, staging, and production
      for (const { argv, env, errRe } of [
        { argv: ['--target=dev', '--', 'emulators:start'], env: { VERCEL_ENV: 'production' }, errRe: /ERR_DEV_VERCEL_ENV_CONFLICT/ },
        { argv: ['--target=dev', '--', 'emulators:start'], env: { VERCEL_ENV: 'preview' }, errRe: /ERR_DEV_VERCEL_ENV_CONFLICT/ },
        {
          argv: ['--target=staging', '--', 'deploy', '--only', 'functions'],
          env: { CONFIRM_STAGING_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f', VERCEL_ENV: 'production' },
          errRe: /ERR_STAGING_VERCEL_ENV_CONFLICT/
        },
        {
          argv: ['--target=staging', '--', 'deploy', '--only', 'functions'],
          env: { CONFIRM_STAGING_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f', VERCEL_ENV: 'development' },
          errRe: /ERR_STAGING_VERCEL_ENV_CONFLICT/
        },
        {
          argv: ['--target=staging', '--', 'deploy', '--only', 'functions'],
          env: {
            CONFIRM_STAGING_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f',
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: 'main'
          },
          errRe: /ERR_STAGING_VERCEL_ENV_CONFLICT/
        },
        {
          argv: ['--target=production', '--', 'deploy', '--only', 'functions'],
          env: { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india', VERCEL_ENV: 'development' },
          errRe: /ERR_PRODUCTION_VERCEL_ENV_CONFLICT/
        }
      ]) {
        const execVercelMock = vi.fn();
        expect(() => runFirebaseSafe({ argv, repoRoot, env, execFileSyncImpl: execVercelMock })).toThrow(errRe);
        expect(execVercelMock).not.toHaveBeenCalled();
      }

      // Every emulator host variable (including FIREBASE_DATABASE_EMULATOR_HOST) blocks both production and staging even with confirmation
      expect(EMULATOR_HOST_ENV_VARS).toContain('FIREBASE_DATABASE_EMULATOR_HOST');
      for (const emuVar of EMULATOR_HOST_ENV_VARS) {
        const execProdEmuMock = vi.fn();
        expect(() => runFirebaseSafe({
          argv: ['--target=production', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india', [emuVar]: '127.0.0.1:8080' },
          execFileSyncImpl: execProdEmuMock
        })).toThrow(/ERR_PRODUCTION_EMULATOR_CONFLICT/);
        expect(execProdEmuMock).not.toHaveBeenCalled();

        const execStagingEmuMock = vi.fn();
        expect(() => runFirebaseSafe({
          argv: ['--target=staging', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: { CONFIRM_STAGING_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f', [emuVar]: '127.0.0.1:9000' },
          execFileSyncImpl: execStagingEmuMock
        })).toThrow(/ERR_STAGING_EMULATOR_CONFLICT/);
        expect(execStagingEmuMock).not.toHaveBeenCalled();
      }

      // Conflicting ambient GCLOUD_PROJECT / FIREBASE_CONFIG / VERCEL_ENV blocks execution
      for (const badEnv of [
        { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india', GCLOUD_PROJECT: 'smartwill-india-staging-65a7f' },
        { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india', GOOGLE_CLOUD_PROJECT: 'smartwill-india-dev' },
        { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india', FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india-dev' }) },
        { CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india', VERCEL_ENV: 'preview' }
      ]) {
        const execEnvMock = vi.fn();
        expect(() => runFirebaseSafe({
          argv: ['--target=production', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: badEnv,
          execFileSyncImpl: execEnvMock
        })).toThrow();
        expect(execEnvMock).not.toHaveBeenCalled();
      }
    });

    it('dry-run still enforces full validation and never invokes Firebase', () => {
      const execMock = vi.fn();
      const okDry = runFirebaseSafe({
        argv: ['--target=dev', '--dry-run', '--', 'emulators:exec', '--only', 'firestore,storage', 'node tests/integration/track1EmulatorTest.cjs'],
        repoRoot,
        env: {},
        execFileSyncImpl: execMock
      });
      expect(okDry).toEqual({
        executed: false,
        dryRun: true,
        target: 'dev',
        projectId: 'smartwill-india-dev',
        command: 'emulators:exec',
        finalArgs: ['emulators:exec', '--only', 'firestore,storage', 'node tests/integration/track1EmulatorTest.cjs', '--project', 'smartwill-india-dev']
      });
      expect(execMock).not.toHaveBeenCalled();

      expect(() => runFirebaseSafe({
        argv: ['--target=production', '--dry-run', '--', 'deploy', '--only', 'functions'],
        repoRoot,
        env: {},
        execFileSyncImpl: execMock
      })).toThrow(/ERR_PRODUCTION_DEPLOY_CONFIRMATION_REQUIRED/);
      expect(execMock).not.toHaveBeenCalled();
    });
  });

  describe('3. Valid Policy Matrix Execution (Mocked Argument-Array Invocation)', () => {
    it('permits valid dev, staging, and deliberate production commands with shell: false and exact --project flag', () => {
      const execLinux = vi.fn();
      const devRes = runFirebaseSafe({
        argv: ['--target=dev', '--', 'emulators:exec', '--only', 'firestore,storage', 'node tests/integration/track1EmulatorTest.cjs'],
        repoRoot,
        env: {},
        platform: 'linux',
        execFileSyncImpl: execLinux
      });
      expect(devRes.executed).toBe(true);
      expect(execLinux).toHaveBeenCalledWith(
        'firebase',
        ['emulators:exec', '--only', 'firestore,storage', 'node tests/integration/track1EmulatorTest.cjs', '--project', 'smartwill-india-dev'],
        expect.objectContaining({
          cwd: repoRoot,
          shell: false,
          env: expect.objectContaining({
            GCLOUD_PROJECT: 'smartwill-india-dev',
            GOOGLE_CLOUD_PROJECT: 'smartwill-india-dev'
          })
        })
      );

      const execWin = vi.fn();
      const fakeAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-appdata-'));
      try {
        const fakeCliJs = path.join(fakeAppData, 'npm', 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js');
        fs.mkdirSync(path.dirname(fakeCliJs), { recursive: true });
        fs.writeFileSync(fakeCliJs, '// stub', 'utf8');

        runFirebaseSafe({
          argv: ['--target=staging', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: {
            APPDATA: fakeAppData,
            VERCEL_ENV: 'preview',
            VERCEL_GIT_COMMIT_REF: AUTHORIZED_STAGING_PREVIEW_BRANCH,
            CONFIRM_STAGING_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f'
          },
          platform: 'win32',
          nodeExecPath: '/mock/node',
          execFileSyncImpl: execWin
        });
        expect(execWin).toHaveBeenCalledWith(
          '/mock/node',
          [fakeCliJs, 'deploy', '--only', 'functions', '--project', 'smartwill-india-staging-65a7f'],
          expect.objectContaining({
            cwd: repoRoot,
            shell: false,
            env: expect.objectContaining({
              GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
              GOOGLE_CLOUD_PROJECT: 'smartwill-india-staging-65a7f'
            })
          })
        );

        runFirebaseSafe({
          argv: ['--target=staging', '--', 'functions:log', '--project', 'smartwill-india-staging-65a7f'],
          repoRoot,
          env: {
            APPDATA: fakeAppData,
            CONFIRM_STAGING_FIREBASE_LOGS: 'smartwill-india-staging-65a7f'
          },
          platform: 'win32',
          nodeExecPath: '/mock/node',
          execFileSyncImpl: execWin
        });
        expect(execWin).toHaveBeenLastCalledWith(
          '/mock/node',
          [fakeCliJs, 'functions:log', '--project', 'smartwill-india-staging-65a7f'],
          expect.objectContaining({
            shell: false,
            env: expect.objectContaining({
              GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
              GOOGLE_CLOUD_PROJECT: 'smartwill-india-staging-65a7f'
            })
          })
        );

        runFirebaseSafe({
          argv: ['--target=production', '--', 'deploy', '--only', 'functions:reconcileOrders'],
          repoRoot,
          env: { APPDATA: fakeAppData, CONFIRM_PRODUCTION_FIREBASE_DEPLOY: 'smartwill-india' },
          platform: 'win32',
          nodeExecPath: '/mock/node',
          execFileSyncImpl: execWin
        });
        expect(execWin).toHaveBeenLastCalledWith(
          '/mock/node',
          [fakeCliJs, 'deploy', '--only', 'functions:reconcileOrders', '--project', 'smartwill-india'],
          expect.objectContaining({
            shell: false,
            env: expect.objectContaining({
              GCLOUD_PROJECT: 'smartwill-india',
              GOOGLE_CLOUD_PROJECT: 'smartwill-india'
            })
          })
        );
      } finally {
        fs.rmSync(fakeAppData, { recursive: true, force: true });
      }
    });

    it('rejects missing target, wrong project ID, or disallowed dev commands cleanly via validateFirebaseCommandPolicy', () => {
      expect(() => validateFirebaseCommandPolicy({
        target: 'dev',
        firebaseArgs: ['functions:shell'],
        env: {},
        repoRoot
      })).toThrow(/ERR_FORBIDDEN_FIREBASE_COMMAND/);

      expect(() => validateFirebaseCommandPolicy({
        target: 'staging',
        firebaseArgs: ['deploy', '--only', 'functions', '--project', 'smartwill-india'],
        env: { CONFIRM_STAGING_FIREBASE_DEPLOY: 'smartwill-india-staging-65a7f' },
        repoRoot
      })).toThrow(/ERR_FIREBASE_PROJECT_MISMATCH/);

      expect(() => validateFirebaseCommandPolicy({
        target: 'dev',
        firebaseArgs: ['emulators:exec', '--only', 'firestore', 'node tests/integration/stage4WP42CEmulatorTest.cjs'],
        env: { GCLOUD_PROJECT: 'smartwill-india' },
        repoRoot
      })).toThrow(/ERR_FIREBASE_ENV_PROJECT_MISMATCH/);
    });

    it('restricts emulators:exec to approved test entrypoints and blocks nested production deploys or arbitrary commands before spawning', () => {
      // Positive: all approved entrypoints pass with their required --only scopes
      for (const [execCmd, reqScopes] of Object.entries(AUTHORIZED_EMULATORS_EXEC_COMMANDS)) {
        const execDryMock = vi.fn();
        const res = runFirebaseSafe({
          argv: ['--target=dev', '--dry-run', '--', 'emulators:exec', '--only', reqScopes.join(','), execCmd],
          repoRoot,
          env: {},
          execFileSyncImpl: execDryMock
        });
        expect(res.projectId).toBe('smartwill-india-dev');
        expect(res.finalArgs).toEqual(['emulators:exec', '--only', reqScopes.join(','), execCmd, '--project', 'smartwill-india-dev']);
        expect(execDryMock).not.toHaveBeenCalled();
      }

      // Negative: nested Firebase CLI commands, production deploys, shell injection, unapproved scripts, and missing/invalid flags
      const blockedExecCases = [
        { args: ['emulators:exec', '--only', 'firestore', 'firebase deploy --only functions --project smartwill-india'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', 'npx firebase deploy --only functions --project smartwill-india'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', 'firebase functions:shell --project smartwill-india-dev'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', 'npx firebase functions:shell'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore,storage', 'node tests/integration/track1EmulatorTest.cjs && firebase deploy --project smartwill-india'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore,storage', 'node tests/integration/track1EmulatorTest.cjs; npx firebase deploy --project smartwill-india'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', 'powershell -Command "firebase deploy --only functions --project smartwill-india"'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', 'sh -c "firebase use smartwill-india && firebase deploy"'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', "node -e \"require('child_process').execSync('firebase deploy')\""], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', 'node tests/integration/unapprovedScript.cjs'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', 'node', 'tests/integration/reconciliationEmulator.cjs'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore'], errRe: /ERR_MISSING_EMULATORS_EXEC_COMMAND/ },
        { args: ['emulators:exec', '--only', 'firestore', '--import=./evil', 'node tests/integration/reconciliationEmulator.cjs'], errRe: /ERR_FORBIDDEN_EMULATORS_EXEC_FLAG/ },
        { args: ['emulators:exec', '--only', 'firestore', 'node tests/integration/stage4WP42BConcurrencyEmulator.cjs'], errRe: /ERR_EMULATORS_EXEC_SCOPE_MISMATCH/ }
      ];
      for (const { args, errRe } of blockedExecCases) {
        const execBlockedMock = vi.fn();
        expect(() => runFirebaseSafe({
          argv: ['--target=dev', '--', ...args],
          repoRoot,
          env: {},
          execFileSyncImpl: execBlockedMock
        })).toThrow(errRe);
        expect(execBlockedMock).not.toHaveBeenCalled();
      }
    });
  });

  describe('4. Credentials, Config Precedence & Remediated Legacy Callers', () => {
    it('distinguishes external GCP IAM host credentials from conflicting SmartWill environment credentials and blocks SA credentials on dev', () => {
      const credDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cred-'));
      try {
        const stagingCred = path.join(credDir, 'staging-sa.json');
        const prodCred = path.join(credDir, 'prod-sa.json');
        const devCred = path.join(credDir, 'dev-sa.json');
        const externalCiCred = path.join(credDir, 'external-ci-sa.json');
        const badJsonCred = path.join(credDir, 'bad-sa.json');
        fs.writeFileSync(stagingCred, JSON.stringify({ project_id: TARGET_PROJECTS.staging }), 'utf8');
        fs.writeFileSync(prodCred, JSON.stringify({ project_id: TARGET_PROJECTS.production }), 'utf8');
        fs.writeFileSync(devCred, JSON.stringify({ project_id: TARGET_PROJECTS.dev }), 'utf8');
        fs.writeFileSync(externalCiCred, JSON.stringify({ project_id: 'smartwill-ci-deployer-ops' }), 'utf8');
        fs.writeFileSync(badJsonCred, '{not-json', 'utf8');

        const execMock = vi.fn();
        expect(() => runFirebaseSafe({
          argv: ['--target=dev', '--', 'emulators:start', '--only', 'firestore'],
          repoRoot,
          env: { GOOGLE_APPLICATION_CREDENTIALS: stagingCred },
          execFileSyncImpl: execMock
        })).toThrow(/ERR_DEV_CREDENTIALS_FORBIDDEN/);
        expect(execMock).not.toHaveBeenCalled();

        // Reject cross-environment SmartWill credentials (production / dev SA on staging; staging SA on production)
        for (const { target, cred, confirmKey, confirmVal } of [
          { target: 'staging', cred: prodCred, confirmKey: 'CONFIRM_STAGING_FIREBASE_DEPLOY', confirmVal: TARGET_PROJECTS.staging },
          { target: 'staging', cred: devCred, confirmKey: 'CONFIRM_STAGING_FIREBASE_DEPLOY', confirmVal: TARGET_PROJECTS.staging },
          { target: 'production', cred: stagingCred, confirmKey: 'CONFIRM_PRODUCTION_FIREBASE_DEPLOY', confirmVal: TARGET_PROJECTS.production }
        ]) {
          expect(() => runFirebaseSafe({
            argv: [`--target=${target}`, '--', 'deploy', '--only', 'functions'],
            repoRoot,
            env: {
              [confirmKey]: confirmVal,
              GOOGLE_APPLICATION_CREDENTIALS: cred
            },
            execFileSyncImpl: execMock
          })).toThrow(/ERR_FIREBASE_CREDENTIALS_PROJECT_MISMATCH/);
          expect(execMock).not.toHaveBeenCalled();
        }

        expect(() => runFirebaseSafe({
          argv: ['--target=staging', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: {
            CONFIRM_STAGING_FIREBASE_DEPLOY: TARGET_PROJECTS.staging,
            GOOGLE_APPLICATION_CREDENTIALS: badJsonCred
          },
          execFileSyncImpl: execMock
        })).toThrow(/ERR_CREDENTIALS_INVALID/);

        expect(() => runFirebaseSafe({
          argv: ['--target=staging', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: {
            CONFIRM_STAGING_FIREBASE_DEPLOY: TARGET_PROJECTS.staging,
            GOOGLE_APPLICATION_CREDENTIALS: path.join(credDir, 'missing.json')
          },
          execFileSyncImpl: execMock
        })).toThrow(/ERR_CREDENTIALS_FILE_MISSING/);

        // Target-matched SA credentials remain allowed
        const okStaging = runFirebaseSafe({
          argv: ['--target=staging', '--dry-run', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: {
            CONFIRM_STAGING_FIREBASE_DEPLOY: TARGET_PROJECTS.staging,
            GOOGLE_APPLICATION_CREDENTIALS: stagingCred
          },
          execFileSyncImpl: execMock
        });
        expect(okStaging.projectId).toBe(TARGET_PROJECTS.staging);

        // External dedicated GCP IAM host SA credentials ARE allowed for staging & production,
        // while still enforcing authoritative --project, GCLOUD_PROJECT, and confirmation gates
        const execCiWin = vi.fn();
        const resExternalStaging = runFirebaseSafe({
          argv: ['--target=staging', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: {
            CONFIRM_STAGING_FIREBASE_DEPLOY: TARGET_PROJECTS.staging,
            GOOGLE_APPLICATION_CREDENTIALS: externalCiCred
          },
          platform: 'linux',
          execFileSyncImpl: execCiWin
        });
        expect(resExternalStaging.projectId).toBe(TARGET_PROJECTS.staging);
        expect(execCiWin).toHaveBeenLastCalledWith(
          'firebase',
          ['deploy', '--only', 'functions', '--project', TARGET_PROJECTS.staging],
          expect.objectContaining({
            shell: false,
            env: expect.objectContaining({
              GCLOUD_PROJECT: TARGET_PROJECTS.staging,
              GOOGLE_CLOUD_PROJECT: TARGET_PROJECTS.staging
            })
          })
        );

        const resExternalProd = runFirebaseSafe({
          argv: ['--target=production', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: {
            CONFIRM_PRODUCTION_FIREBASE_DEPLOY: TARGET_PROJECTS.production,
            GOOGLE_APPLICATION_CREDENTIALS: externalCiCred
          },
          platform: 'linux',
          execFileSyncImpl: execCiWin
        });
        expect(resExternalProd.projectId).toBe(TARGET_PROJECTS.production);
        expect(execCiWin).toHaveBeenLastCalledWith(
          'firebase',
          ['deploy', '--only', 'functions', '--project', TARGET_PROJECTS.production],
          expect.objectContaining({
            shell: false,
            env: expect.objectContaining({
              GCLOUD_PROJECT: TARGET_PROJECTS.production,
              GOOGLE_CLOUD_PROJECT: TARGET_PROJECTS.production
            })
          })
        );

        // Confirmation gate still enforced even when external CI SA is supplied
        expect(() => runFirebaseSafe({
          argv: ['--target=production', '--', 'deploy', '--only', 'functions'],
          repoRoot,
          env: { GOOGLE_APPLICATION_CREDENTIALS: externalCiCred },
          execFileSyncImpl: execMock
        })).toThrow(/ERR_PRODUCTION_DEPLOY_CONFIRMATION_REQUIRED/);
        expect(execMock).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(credDir, { recursive: true, force: true });
      }
    });

    it('rejects missing/non-loopback emulator endpoints before admin.initializeApp, guards un-emulated services, and blocks smartwill-india', () => {
      expect(DEFAULT_EMULATOR_PROJECT_ID).toBe('smartwill-india-dev');
      expect(FORBIDDEN_PRODUCTION_PROJECT_ID).toBe('smartwill-india');

      expect(() => validateAndResolveEmulatorEnv({})).toThrow(/ERR_EMULATOR_HOST_REQUIRED/);
      expect(() => validateAndResolveEmulatorEnv({ FIRESTORE_EMULATOR_HOST: 'example.com:8080' })).toThrow(/ERR_EMULATOR_NON_LOOPBACK_HOST/);
      expect(() => validateAndResolveEmulatorEnv({
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_STORAGE_EMULATOR_HOST: 'storage.googleapis.com:443'
      })).toThrow(/ERR_EMULATOR_NON_LOOPBACK_HOST/);
      expect(() => validateAndResolveEmulatorEnv({
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: 'identitytoolkit.googleapis.com:443'
      })).toThrow(/ERR_EMULATOR_NON_LOOPBACK_HOST/);
      expect(() => validateAndResolveEmulatorEnv({
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_DATABASE_EMULATOR_HOST: 'smartwill-india.firebaseio.com:443'
      })).toThrow(/ERR_EMULATOR_NON_LOOPBACK_HOST/);
      expect(() => validateAndResolveEmulatorEnv(
        { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
        { requiredServices: ['firestore', 'storage'] }
      )).toThrow(/FIREBASE_STORAGE_EMULATOR_HOST is required/);
      expect(() => validateAndResolveEmulatorEnv({
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        VERCEL_ENV: 'production'
      })).toThrow(/ERR_EMULATOR_VERCEL_ENV_CONFLICT/);
      expect(() => validateAndResolveEmulatorEnv({
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        GOOGLE_APPLICATION_CREDENTIALS: '/tmp/sa.json'
      })).toThrow(/ERR_EMULATOR_CREDENTIALS_FORBIDDEN/);
      expect(() => validateAndResolveEmulatorEnv({
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        GCLOUD_PROJECT: 'smartwill-india'
      })).toThrow(/ERR_PRODUCTION_PROJECT_FORBIDDEN/);
      expect(() => validateAndResolveEmulatorEnv({
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        GOOGLE_CLOUD_PROJECT: 'smartwill-india'
      })).toThrow(/ERR_PRODUCTION_PROJECT_FORBIDDEN/);
      expect(() => validateAndResolveEmulatorEnv({
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india' })
      })).toThrow(/ERR_PRODUCTION_PROJECT_FORBIDDEN/);

      expect(validateAndResolveEmulatorEnv({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' })).toEqual({
        projectId: 'smartwill-india-dev',
        firestoreHost: '127.0.0.1:8080',
        configuredServices: { firestore: '127.0.0.1:8080' }
      });

      // Missing/non-loopback endpoints MUST fail closed BEFORE admin.initializeApp is invoked
      for (const badInitCase of [
        { env: {}, options: {} },
        { env: { FIRESTORE_EMULATOR_HOST: 'firestore.googleapis.com:443' }, options: {} },
        { env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }, options: { requiredServices: ['firestore', 'storage'] } },
        { env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_STORAGE_EMULATOR_HOST: 'storage.googleapis.com:443' }, options: { requiredServices: ['firestore', 'storage'] } },
        { env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'smartwill-india' }, options: {} }
      ]) {
        const adminStub = { apps: [], initializeApp: vi.fn(), firestore: vi.fn() };
        expect(() => initIsolatedEmulatorAdmin(adminStub, { ...badInitCase.env }, badInitCase.options)).toThrow();
        expect(adminStub.initializeApp).not.toHaveBeenCalled();
      }

      // Un-emulated services (auth, storage when not configured, database, messaging, appCheck) fail closed at runtime
      const storageStubFn = vi.fn(() => 'storage-emu-handle');
      const adminFirestoreOnly = {
        apps: [],
        initializeApp: vi.fn(() => { adminFirestoreOnly.apps.push({}); }),
        firestore: vi.fn(() => ({ collection: vi.fn() })),
        auth: vi.fn(),
        storage: vi.fn(),
        database: vi.fn(),
        messaging: vi.fn(),
        appCheck: vi.fn()
      };
      initIsolatedEmulatorAdmin(adminFirestoreOnly, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });
      expect(adminFirestoreOnly.initializeApp).toHaveBeenCalledWith({ projectId: 'smartwill-india-dev' });
      expect(() => adminFirestoreOnly.auth()).toThrow(/ERR_EMULATOR_SERVICE_NOT_CONFIGURED/);
      expect(() => adminFirestoreOnly.storage()).toThrow(/ERR_EMULATOR_SERVICE_NOT_CONFIGURED/);
      expect(() => adminFirestoreOnly.database()).toThrow(/ERR_EMULATOR_SERVICE_NOT_CONFIGURED/);
      expect(() => adminFirestoreOnly.messaging()).toThrow(/ERR_EMULATOR_SERVICE_NOT_CONFIGURED/);
      expect(() => adminFirestoreOnly.appCheck()).toThrow(/ERR_EMULATOR_SERVICE_NOT_CONFIGURED/);

      // Configured loopback storage emulator remains callable when FIREBASE_STORAGE_EMULATOR_HOST is loopback
      const adminWithStorage = {
        apps: [],
        initializeApp: vi.fn(() => { adminWithStorage.apps.push({}); }),
        firestore: vi.fn(() => ({ collection: vi.fn() })),
        auth: vi.fn(),
        storage: storageStubFn,
        database: vi.fn(),
        messaging: vi.fn(),
        appCheck: vi.fn()
      };
      initIsolatedEmulatorAdmin(
        adminWithStorage,
        { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199' },
        { requiredServices: ['firestore', 'storage'] }
      );
      expect(adminWithStorage.storage()).toBe('storage-emu-handle');
      expect(() => adminWithStorage.auth()).toThrow(/ERR_EMULATOR_SERVICE_NOT_CONFIGURED/);

      const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
      expect(pkg.scripts['test:emu:wp42b']).toContain('--only firestore,storage');

      for (const relScript of [
        'tests/integration/reconciliationEmulator.cjs',
        'tests/integration/referralConcurrencyEmulator.cjs',
        'tests/integration/stage4WP42BConcurrencyEmulator.cjs',
        'tests/integration/stage4WP42CEmulatorTest.cjs'
      ]) {
        const src = fs.readFileSync(path.join(repoRoot, relScript), 'utf8');
        expect(src).not.toContain("|| 'smartwill-india'");
        expect(src).not.toContain('GCLOUD_PROJECT="smartwill-india"');
        expect(src).toContain("_emulatorGuard.cjs");
      }

      // Process-level fail-closed check against integration scripts for production project, missing storage emulator, and non-loopback host
      for (const procFailCase of [
        {
          script: 'tests/integration/reconciliationEmulator.cjs',
          env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'smartwill-india' },
          errRe: /ERR_PRODUCTION_PROJECT_FORBIDDEN/
        },
        {
          script: 'tests/integration/stage4WP42BConcurrencyEmulator.cjs',
          env: {
            FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
            FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:9199',
            GCLOUD_PROJECT: 'smartwill-india'
          },
          errRe: /ERR_PRODUCTION_PROJECT_FORBIDDEN/
        },
        {
          script: 'tests/integration/stage4WP42BConcurrencyEmulator.cjs',
          env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
          errRe: /ERR_EMULATOR_HOST_REQUIRED.*FIREBASE_STORAGE_EMULATOR_HOST/
        },
        {
          script: 'tests/integration/stage4WP42BConcurrencyEmulator.cjs',
          env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_STORAGE_EMULATOR_HOST: 'storage.googleapis.com:443' },
          errRe: /ERR_EMULATOR_NON_LOOPBACK_HOST/
        },
        {
          script: 'tests/integration/reconciliationEmulator.cjs',
          env: { FIRESTORE_EMULATOR_HOST: 'firestore.googleapis.com:443' },
          errRe: /ERR_EMULATOR_NON_LOOPBACK_HOST/
        }
      ]) {
        let threw = false;
        try {
          execFileSync(process.execPath, [path.join(repoRoot, procFailCase.script)], {
            cwd: repoRoot,
            env: {
              ...process.env,
              FIREBASE_STORAGE_EMULATOR_HOST: '',
              FIREBASE_AUTH_EMULATOR_HOST: '',
              FIREBASE_DATABASE_EMULATOR_HOST: '',
              ...procFailCase.env
            },
            stdio: 'pipe',
            encoding: 'utf8'
          });
        } catch (err) {
          threw = true;
          expect(String(err.stderr || err.message)).toMatch(procFailCase.errRe);
        }
        expect(threw).toBe(true);
      }
    }, 20_000);

    it('removes bare firebase CLI calls from all historical WP42B scripts and fails closed on external callers', () => {
      const wp42bScripts = [
        'scripts/package_wp42b_corrected_submission.cjs',
        'scripts/package_wp42b_review29_submission.cjs',
        'scripts/reconcile_and_verify_wp42b_review31.cjs',
        'scripts/reconcile_and_verify_wp42b_review34.cjs',
        'scripts/reconcile_and_verify_wp42b_review35.cjs',
        'scripts/verify_integrated_wp42b_and_package.cjs',
        'scripts/test_emu.cjs'
      ];
      for (const relScript of wp42bScripts) {
        const src = fs.readFileSync(path.join(repoRoot, relScript), 'utf8');
        expect(/\bfirebase\s+emulators:exec\b/.test(src)).toBe(false);
        expect(src).toContain('firebase-safe.cjs');
      }

      for (const legacyFailClosed of [
        'scripts/test_emu.cjs',
        'scripts/reconcile_and_verify_wp42b_review31.cjs',
        'scripts/reconcile_and_verify_wp42b_review34.cjs',
        'scripts/reconcile_and_verify_wp42b_review35.cjs',
        'scripts/verify_integrated_wp42b_and_package.cjs'
      ]) {
        let threw = false;
        try {
          execFileSync(process.execPath, [path.join(repoRoot, legacyFailClosed)], {
            cwd: repoRoot,
            stdio: 'pipe',
            encoding: 'utf8'
          });
        } catch (err) {
          threw = true;
          expect(String(err.stderr || err.message)).toContain('ERR_UNSAFE_LEGACY_EMULATOR_CALLER');
        }
        expect(threw).toBe(true);
      }
    }, 20_000);
  });
});
