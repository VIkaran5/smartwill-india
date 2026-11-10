const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '../..');
const repoRoot = path.join(rootDir, 'smartwill-india');
const baselineDir = path.join(rootDir, 'smartwill-wp43-baseline');
const stage3Dir = path.join(rootDir, 'stage3-baseline-verify');

console.log('=== Setting up Clean Stage 4 WP4.3 Certified Baseline ===');

// 1. Recreate clean baseline directory
if (fs.existsSync(baselineDir)) {
  fs.rmSync(baselineDir, { recursive: true, force: true });
}
fs.mkdirSync(baselineDir, { recursive: true });

// Copy all tracked project files from smartwill-india to baselineDir, excluding node_modules and .git
console.log('Copying project files to baseline directory...');
const filesToCopy = [
  'api', 'functions', 'js', 'server', 'tests', 'scripts',
  'package.json', 'package-lock.json', 'vitest.config.js',
  'firebase.json', 'firestore.rules', 'storage.rules',
  '.firebaserc', 'capacitor.config.json', 'index.html', 'app.html', 'pay.html'
];

for (const item of filesToCopy) {
  const src = path.join(repoRoot, item);
  const dst = path.join(baselineDir, item);
  if (fs.existsSync(src)) {
    fs.cpSync(src, dst, { recursive: true });
  }
}

// 2. Symlink or copy node_modules to avoid reinstallation
const nodeModulesSrc = path.join(repoRoot, 'node_modules');
const nodeModulesDst = path.join(baselineDir, 'node_modules');
if (!fs.existsSync(nodeModulesDst) && fs.existsSync(nodeModulesSrc)) {
  try {
    fs.symlinkSync(nodeModulesSrc, nodeModulesDst, 'junction');
    console.log('Linked node_modules via junction.');
  } catch (e) {
    console.log('Could not symlink node_modules, copying package binaries...');
  }
}

// 3. Set the 4 modified files to their exact WP4.3-certified state in baselineDir:
// A. api/verify-download.js -> from stage3-baseline-verify
fs.copyFileSync(path.join(stage3Dir, 'api/verify-download.js'), path.join(baselineDir, 'api/verify-download.js'));

// B. tests/unit/verifyDownload.test.js -> from stage3-baseline-verify
fs.copyFileSync(path.join(stage3Dir, 'tests/unit/verifyDownload.test.js'), path.join(baselineDir, 'tests/unit/verifyDownload.test.js'));

// C. functions/evidenceVerificationEngine.cjs -> remove WP4.2-B evaluationId lines
let eveContent = fs.readFileSync(path.join(baselineDir, 'functions/evidenceVerificationEngine.cjs'), 'utf8');
eveContent = eveContent.replace(/    if \(claims\.evaluationId !== undefined && claims\.evaluationId !== null\) \{\r?\n      if \(typeof claims\.evaluationId !== 'string' \|\| !\/^[A-Za-z0-9_-\]\{1,128\}\$\/\.test\(claims\.evaluationId\.trim\(\)\)\) \{\r?\n        throw new Error\('ERR_CRYPTOGRAPHIC_CONTEXT_TAMPERED'\);\r?\n      \}\r?\n      fields\.push\(claims\.evaluationId\.trim\(\)\);\r?\n    \}\r?\n/g, '');
eveContent = eveContent.replace(/async function issuePdfIssuanceToken\(\{ auth, willId, orderId, db, snapshotHash, canGenerateWill, evaluationId \} = \{\}\) \{/, 'async function issuePdfIssuanceToken({ auth, willId, orderId, db, snapshotHash, canGenerateWill } = {}) {');
eveContent = eveContent.replace(/      \(evaluationId !== undefined && evaluationId !== null && \(typeof evaluationId !== 'string' \|\| !\/^[A-Za-z0-9_-\]\{1,128\}\$\/\.test\(evaluationId\.trim\(\)\)\)\)/, '');
eveContent = eveContent.replace(/    \.\.\.\(evaluationId \? \{ evaluationId: evaluationId\.trim\(\) \} : \{\}\)\r?\n/g, '');
eveContent = eveContent.replace(/      \(claims\.evaluationId !== undefined && claims\.evaluationId !== null && \(typeof claims\.evaluationId !== 'string' \|\| !\/^[A-Za-z0-9_-\]\{1,128\}\$\/\.test\(claims\.evaluationId\)\)\) \|\|\r?\n/g, '');
fs.writeFileSync(path.join(baselineDir, 'functions/evidenceVerificationEngine.cjs'), eveContent, 'utf8');

// D. api/evaluate-legal.js -> revert to WP4.1/WP4.3 state
let evalContent = fs.readFileSync(path.join(baselineDir, 'api/evaluate-legal.js'), 'utf8');
const wp42bEvalBlockRegex = /      \/\/ 14\. Immutable Authoritative Evaluation Persistence \(WP4\.2-B\)[\s\S]*?      const pdfIssuanceToken = canGenerateWill === true && isVerifiedPaidOrderForWill/;
const replacementEvalBlock = `      const pdfIssuanceToken = canGenerateWill === true && isVerifiedPaidOrderForWill`;
evalContent = evalContent.replace(wp42bEvalBlockRegex, replacementEvalBlock);
evalContent = evalContent.replace(/evaluationId\r?\n/g, '');
evalContent = evalContent.replace(/evaluationId,\r?\n/g, '');
evalContent = evalContent.replace(/        evaluationId,\r?\n/g, '');
evalContent = evalContent.replace(/          evaluationId,\r?\n/g, '');
fs.writeFileSync(path.join(baselineDir, 'api/evaluate-legal.js'), evalContent, 'utf8');

// E. Remove WP4.2-B test files from baselineDir
const test1 = path.join(baselineDir, 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js');
const test2 = path.join(baselineDir, 'tests/integration/stage4WP42BConcurrencyEmulator.cjs');
if (fs.existsSync(test1)) fs.rmSync(test1);
if (fs.existsSync(test2)) fs.rmSync(test2);

// 4. Initialize Git in baselineDir and commit as the certified WP4.3 integration baseline
console.log('Initializing git in baseline repository...');
execSync('git init -b main', { cwd: baselineDir, stdio: 'ignore' });
execSync('git config user.name "SmartWill Engineer"', { cwd: baselineDir, stdio: 'ignore' });
execSync('git config user.email "engineer@smartwill.in"', { cwd: baselineDir, stdio: 'ignore' });
execSync('git add -A', { cwd: baselineDir, stdio: 'ignore' });
execSync('git commit -m "chore: certified Stage 4 WP4.3 integration baseline"', { cwd: baselineDir, stdio: 'ignore' });

const baselineSha = execSync('git rev-parse HEAD', { cwd: baselineDir, encoding: 'utf8' }).trim();
console.log(`WP4.3 Certified Baseline Commit SHA: ${baselineSha}`);

// 5. Create feature branch for WP4.2-B
console.log('Creating branch feature/wp42b-authoritative-evaluation...');
execSync('git checkout -b feature/wp42b-authoritative-evaluation', { cwd: baselineDir, stdio: 'ignore' });

// 6. Apply WP4.2-B files to the feature branch
console.log('Applying WP4.2-B production and test files...');
fs.copyFileSync(path.join(repoRoot, 'api/evaluate-legal.js'), path.join(baselineDir, 'api/evaluate-legal.js'));
fs.copyFileSync(path.join(repoRoot, 'functions/evidenceVerificationEngine.cjs'), path.join(baselineDir, 'functions/evidenceVerificationEngine.cjs'));
fs.copyFileSync(path.join(repoRoot, 'api/verify-download.js'), path.join(baselineDir, 'api/verify-download.js'));
fs.copyFileSync(path.join(repoRoot, 'tests/unit/verifyDownload.test.js'), path.join(baselineDir, 'tests/unit/verifyDownload.test.js'));
fs.copyFileSync(path.join(repoRoot, 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js'), path.join(baselineDir, 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js'));
fs.copyFileSync(path.join(repoRoot, 'tests/integration/stage4WP42BConcurrencyEmulator.cjs'), path.join(baselineDir, 'tests/integration/stage4WP42BConcurrencyEmulator.cjs'));

// Copy scripts needed for verification
if (!fs.existsSync(path.join(baselineDir, 'scripts'))) fs.mkdirSync(path.join(baselineDir, 'scripts'));
fs.copyFileSync(path.join(repoRoot, 'scripts/verify_hashes.cjs'), path.join(baselineDir, 'scripts/verify_hashes.cjs'));

// 7. Inspect git status in baselineDir
execSync('git add -N tests/unit/stage4WP42BAuthoritativeEvaluation.test.js tests/integration/stage4WP42BConcurrencyEmulator.cjs', { cwd: baselineDir, stdio: 'ignore' });
const statusOutput = execSync('git status --short', { cwd: baselineDir, encoding: 'utf8' });
console.log('\nGit Status on feature/wp42b-authoritative-evaluation relative to WP4.3 baseline:');
console.log(statusOutput);

// 8. Generate clean WP4.2-B patch against WP4.3 baseline!
const diffOutput = execSync('git diff main', { cwd: baselineDir, encoding: 'utf8', maxBuffer: 15 * 1024 * 1024 });
const cleanPatch = diffOutput.replace(/\r?\n/g, '\n');
const patchPath = path.join(repoRoot, 'stage4_wp42b_against_wp43_baseline.patch');
fs.writeFileSync(patchPath, cleanPatch, 'utf8');

const patchStat = execSync('git apply --stat stage4_wp42b_against_wp43_baseline.patch', { cwd: repoRoot, encoding: 'utf8' });
console.log('\nDiff statistics against WP4.3 certified baseline:');
console.log(patchStat);

const patchSha = crypto.createHash('sha256').update(fs.readFileSync(patchPath)).digest('hex').toUpperCase();
console.log(`Patch SHA-256: ${patchSha}`);
console.log(`Patch size: ${fs.readFileSync(patchPath).length} bytes`);
