import { describe, it, expect } from 'vitest';
import path from 'node:path';

const { runFirebaseSafe, AUTHORIZED_EMULATORS_EXEC_COMMANDS } = require('../../scripts/firebase-safe.cjs');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function createExecSpy() {
  const calls = [];
  const fn = (...args) => {
    calls.push(args);
  };
  fn.calls = calls;
  return fn;
}

describe('WP2-Only Wrapper Allowlist (scripts/firebase-safe.cjs)', () => {
  it('allowlists exact WP2 draft contract Vitest command under firestore only', () => {
    expect(AUTHORIZED_EMULATORS_EXEC_COMMANDS['npx vitest run tests/unit/stage4DraftContract.test.js']).toEqual(['firestore']);
  });

  it('keeps WP4.4 visual verification script excluded from emulators:exec allowlist', () => {
    const spy = createExecSpy();
    expect(() => runFirebaseSafe({
      argv: ['--target=dev', '--', 'emulators:exec', '--only', 'firestore', 'node tests/integration/stage4WP44BackendPdfVisualTest.cjs'],
      repoRoot: REPO_ROOT,
      env: {},
      execFileSyncImpl: spy
    })).toThrow(/ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/);
    expect(spy.calls).toHaveLength(0);
  });

  it('supports --dry-run for exact WP2 command with dev project smartwill-india-dev', () => {
    const spy = createExecSpy();
    const res = runFirebaseSafe({
      argv: ['--target=dev', '--dry-run', '--', 'emulators:exec', '--only', 'firestore', 'npx vitest run tests/unit/stage4DraftContract.test.js'],
      repoRoot: REPO_ROOT,
      env: {},
      execFileSyncImpl: spy
    });
    expect(res.executed).toBe(false);
    expect(res.dryRun).toBe(true);
    expect(res.projectId).toBe('smartwill-india-dev');
    expect(res.finalArgs).toEqual([
      'emulators:exec', '--only', 'firestore', 'npx vitest run tests/unit/stage4DraftContract.test.js', '--project', 'smartwill-india-dev'
    ]);
    expect(spy.calls).toHaveLength(0);
  });

  it('dispatches exact WP2 command with shell:false and GCLOUD_PROJECT=smartwill-india-dev', () => {
    const spy = createExecSpy();
    const res = runFirebaseSafe({
      argv: ['--target=dev', '--', 'emulators:exec', '--only', 'firestore', 'npx vitest run tests/unit/stage4DraftContract.test.js'],
      repoRoot: REPO_ROOT,
      env: {},
      platform: 'linux',
      execFileSyncImpl: spy
    });
    expect(res.executed).toBe(true);
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0][2].shell).toBe(false);
    expect(spy.calls[0][2].env.GCLOUD_PROJECT).toBe('smartwill-india-dev');
  });

  it('rejects extra Vitest CLI flags, unlisted suites, wrong emulator scopes, non-dev targets, and shell chaining', () => {
    const badInputs = [
      [['--target=dev', '--', 'emulators:exec', '--only', 'firestore', 'npx vitest run tests/unit/stage4DraftContract.test.js --reporter=verbose'], /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/],
      [['--target=dev', '--', 'emulators:exec', '--only', 'firestore', 'npx vitest run tests/unit/draftPreview.test.js'], /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/],
      [['--target=dev', '--', 'emulators:exec', '--only', 'storage', 'npx vitest run tests/unit/stage4DraftContract.test.js'], /ERR_EMULATORS_EXEC_SCOPE_MISMATCH/],
      [['--target=staging', '--', 'emulators:exec', '--only', 'firestore', 'npx vitest run tests/unit/stage4DraftContract.test.js'], /ERR_FORBIDDEN_FIREBASE_COMMAND/],
      [['--target=dev', '--', 'emulators:exec', '--only', 'firestore', 'npx vitest run tests/unit/stage4DraftContract.test.js && whoami'], /ERR_FORBIDDEN_EMULATORS_EXEC_COMMAND/]
    ];
    for (const [argv, errRe] of badInputs) {
      const spy = createExecSpy();
      expect(() => runFirebaseSafe({ argv, repoRoot: REPO_ROOT, env: {}, execFileSyncImpl: spy })).toThrow(errRe);
      expect(spy.calls).toHaveLength(0);
    }
  });
});
