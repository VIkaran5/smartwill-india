const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const rootDir = path.resolve(__dirname, '../..');
const testCloneDir = path.join(rootDir, 'test_clone_bundle');
if (fs.existsSync(testCloneDir)) fs.rmSync(testCloneDir, { recursive: true, force: true });

const bundlePath = path.join(rootDir, 'wp42b_review34_submission_staging/wp43_baseline_and_wp42b.bundle');
console.log('Cloning from bundle:', bundlePath);
execSync(`git clone "${bundlePath}" "${testCloneDir}"`);
execSync('git checkout 8a551795f734148c2bd3effd80953f150f4b187c', { cwd: testCloneDir });

const reproducerPath = path.join(rootDir, 'wp42b_review34_submission_staging/verify_36_file_provenance.cjs');
console.log('Running reproducer:', reproducerPath);
try {
  const out = execSync(`node "${reproducerPath}" "${testCloneDir}"`, { encoding: 'utf8' });
  console.log(out);
} catch (e) {
  console.log('FAILURES ENCOUNTERED:');
  console.log(e.stdout);
  console.log(e.stderr);
}
