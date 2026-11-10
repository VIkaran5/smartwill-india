const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '..');
const patchPath = path.join(repoRoot, 'stage4_wp42b_only.patch');

// Ensure intent-to-add for untracked test and integration files
try {
  execSync('git add -N tests/unit/stage4WP42BAuthoritativeEvaluation.test.js tests/integration/stage4WP42BConcurrencyEmulator.cjs', { cwd: repoRoot, stdio: 'ignore' });
} catch (e) {}

// Generate diff for only the files changed for WP4.2-B
const diffOutput = execSync(
  'git diff functions/evidenceVerificationEngine.cjs api/evaluate-legal.js api/verify-download.js tests/unit/stage4WP42BAuthoritativeEvaluation.test.js tests/unit/verifyDownload.test.js tests/integration/stage4WP42BConcurrencyEmulator.cjs',
  { cwd: repoRoot, encoding: 'utf8', maxBuffer: 15 * 1024 * 1024 }
);

// Normalize to LF and write standard UTF-8 patch
const cleanPatch = diffOutput.replace(/\r?\n/g, '\n');
fs.writeFileSync(patchPath, cleanPatch, 'utf8');

const patchBuf = fs.readFileSync(patchPath);
const patchSha = crypto.createHash('sha256').update(patchBuf).digest('hex').toUpperCase();

console.log(`Generated standard UTF-8 patch at ${patchPath}:`);
console.log(`Size: ${patchBuf.length} bytes`);
console.log(`SHA-256: ${patchSha}`);
