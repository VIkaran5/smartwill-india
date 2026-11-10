const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '..');
const stagingDir = path.resolve(__dirname, '../../wp42b_submission_staging');
const zipOut = 'C:/Users/dasar/Downloads/WP42B_FINAL_RAW_LOGS.zip';

if (fs.existsSync(stagingDir)) {
  fs.rmSync(stagingDir, { recursive: true, force: true });
}
fs.mkdirSync(stagingDir, { recursive: true });

console.log('1. Ensuring UTF-8 patch is generated...');
execSync('node scripts/create_wp42b_patch.cjs', { cwd: repoRoot, stdio: 'inherit' });

console.log('2. Staging files for WP42B_FINAL_RAW_LOGS.zip...');

const deliverables = [
  { src: path.join(repoRoot, 'STAGE4_WP42B_VERIFICATION_REPORT.md'), dest: 'STAGE4_WP42B_VERIFICATION_REPORT.md' },
  { src: path.join(repoRoot, 'stage4_wp42b_only.patch'), dest: 'stage4_wp42b_only.patch' },
  { src: path.join(repoRoot, 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js'), dest: 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js' },
  { src: path.join(repoRoot, 'stage4_wp42b_isolated_raw.txt'), dest: 'stage4_wp42b_isolated_raw.txt' },
  { src: path.join(repoRoot, 'verify_download_tests_raw.txt'), dest: 'verify_download_tests_raw.txt' },
  { src: path.join(repoRoot, 'full_test_suite_raw.txt'), dest: 'full_test_suite_raw.txt' },
  { src: path.join(repoRoot, 'production_build_raw.txt'), dest: 'production_build_raw.txt' },
  { src: path.join(repoRoot, 'protected_files_hashes.txt'), dest: 'protected_files_hashes.txt' },
  { src: path.join(repoRoot, 'git_status.txt'), dest: 'git_status.txt' }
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
