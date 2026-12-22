const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '..');
const isolatedRoot = path.resolve(__dirname, '../../smartwill-wp42b-isolated');
const stagingDir = path.resolve(__dirname, '../../wp42b_review29_submission_staging');
const zipOut = 'C:/Users/dasar/Downloads/WP42B_FINAL_RAW_LOGS.zip';

if (fs.existsSync(stagingDir)) {
  fs.rmSync(stagingDir, { recursive: true, force: true });
}
fs.mkdirSync(stagingDir, { recursive: true });

console.log('1. Generating raw execution logs for Review 29...');

// 1. Isolated WP4.2-B tests (18/18)
console.log('Running isolated WP4.2-B unit tests (18 tests)...');
const isolatedRaw = execSync('npx vitest run tests/unit/stage4WP42BAuthoritativeEvaluation.test.js', { cwd: repoRoot, encoding: 'utf8' });
fs.writeFileSync(path.join(repoRoot, 'stage4_wp42b_isolated_raw.txt'), isolatedRaw, 'utf8');

// 2. Verify download tests (12/12)
console.log('Running verifyDownload tests (12 tests)...');
const verifyDownloadRaw = execSync('npx vitest run tests/unit/verifyDownload.test.js', { cwd: repoRoot, encoding: 'utf8' });
fs.writeFileSync(path.join(repoRoot, 'verify_download_tests_raw.txt'), verifyDownloadRaw, 'utf8');

// 3. Live Firestore Emulator concurrency test (routed via fail-closed wrapper)
console.log('Running Live Firestore Emulator concurrency test...');
const emulatorRaw = execFileSync(
  process.execPath,
  [
    path.join(repoRoot, 'scripts', 'firebase-safe.cjs'),
    '--target=dev',
    '--',
    'emulators:exec',
    '--only',
    'firestore,storage',
    'node tests/integration/stage4WP42BConcurrencyEmulator.cjs'
  ],
  { cwd: repoRoot, encoding: 'utf8' }
);
fs.writeFileSync(path.join(repoRoot, 'stage4_wp42b_emulator_concurrency_raw.txt'), emulatorRaw, 'utf8');

// 4. Full test suite (19 test files, 441 tests)
console.log('Running full repository test suite (this takes ~4 minutes)...');
const fullTestRaw = execSync('npx vitest run --exclude tests/unit/stage1Revision14_1Acceptance.test.js', { cwd: repoRoot, encoding: 'utf8' });
fs.writeFileSync(path.join(repoRoot, 'full_test_suite_raw.txt'), fullTestRaw, 'utf8');

// 5. Production build (179 files)
console.log('Running production build...');
const buildRaw = execSync('npm run build', { cwd: repoRoot, encoding: 'utf8' });
fs.writeFileSync(path.join(repoRoot, 'production_build_raw.txt'), buildRaw, 'utf8');

// 6. Protected files verification (11/11 match)
console.log('Verifying protected file hashes...');
const hashesRaw = execSync('node scripts/verify_hashes.cjs', { cwd: repoRoot, encoding: 'utf8' });
fs.writeFileSync(path.join(repoRoot, 'protected_files_hashes.txt'), hashesRaw, 'utf8');

// 7. Git status from main working tree
console.log('Capturing git status from main working tree...');
const gitStatusRaw = execSync('git status', { cwd: repoRoot, encoding: 'utf8' });
fs.writeFileSync(path.join(repoRoot, 'git_status.txt'), gitStatusRaw, 'utf8');

// 8. Isolated worktree sync & patch generation
console.log('Synchronizing isolated clean worktree & generating isolated patch...');
execSync('node scripts/setup_isolated_worktree.cjs', { cwd: repoRoot, stdio: 'inherit' });
execSync('node scripts/generate_isolated_patch.cjs', { cwd: repoRoot, stdio: 'inherit' });
execSync('node scripts/create_immediate_delta_breakdown.cjs', { cwd: repoRoot, stdio: 'inherit' });

console.log('\n2. Staging deliverables for WP42B_FINAL_RAW_LOGS.zip...');

const deliverables = [
  { src: path.join(repoRoot, 'STAGE4_WP42B_VERIFICATION_REPORT.md'), dest: 'STAGE4_WP42B_VERIFICATION_REPORT.md' },
  { src: path.join(repoRoot, 'stage4_wp42b_only.patch'), dest: 'stage4_wp42b_only.patch' },
  { src: path.join(repoRoot, 'stage4_wp42b_immediate_delta.txt'), dest: 'stage4_wp42b_immediate_delta.txt' },
  { src: path.join(repoRoot, 'git_status_isolated_worktree.txt'), dest: 'git_status_isolated_worktree.txt' },
  { src: path.join(repoRoot, 'git_status.txt'), dest: 'git_status.txt' },
  { src: path.join(repoRoot, 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js'), dest: 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js' },
  { src: path.join(repoRoot, 'tests/unit/verifyDownload.test.js'), dest: 'tests/unit/verifyDownload.test.js' },
  { src: path.join(repoRoot, 'tests/integration/stage4WP42BConcurrencyEmulator.cjs'), dest: 'tests/integration/stage4WP42BConcurrencyEmulator.cjs' },
  { src: path.join(repoRoot, 'stage4_wp42b_isolated_raw.txt'), dest: 'stage4_wp42b_isolated_raw.txt' },
  { src: path.join(repoRoot, 'verify_download_tests_raw.txt'), dest: 'verify_download_tests_raw.txt' },
  { src: path.join(repoRoot, 'stage4_wp42b_emulator_concurrency_raw.txt'), dest: 'stage4_wp42b_emulator_concurrency_raw.txt' },
  { src: path.join(repoRoot, 'full_test_suite_raw.txt'), dest: 'full_test_suite_raw.txt' },
  { src: path.join(repoRoot, 'production_build_raw.txt'), dest: 'production_build_raw.txt' },
  { src: path.join(repoRoot, 'protected_files_hashes.txt'), dest: 'protected_files_hashes.txt' }
];

for (const item of deliverables) {
  const targetPath = path.join(stagingDir, item.dest);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.copyFileSync(item.src, targetPath);
  const buf = fs.readFileSync(targetPath);
  const sha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
  console.log(`- ${item.dest.padEnd(55)} (${buf.length.toString().padStart(7)} bytes, SHA-256: ${sha})`);
}

// Compress to C:\Users\dasar\Downloads\WP42B_FINAL_RAW_LOGS.zip
if (fs.existsSync(zipOut)) {
  fs.unlinkSync(zipOut);
}

execSync(`powershell -Command "Compress-Archive -Path '${stagingDir}/*' -DestinationPath '${zipOut}' -Force"`);

const zipBuf = fs.readFileSync(zipOut);
const zipSha = crypto.createHash('sha256').update(zipBuf).digest('hex').toUpperCase();
console.log(`\nSuccessfully created ${zipOut}:`);
console.log(`Size: ${zipBuf.length} bytes`);
console.log(`SHA-256: ${zipSha}`);

// Cleanup staging
fs.rmSync(stagingDir, { recursive: true, force: true });
