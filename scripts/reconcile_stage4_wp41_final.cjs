const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');
const os = require('os');

const repoRoot = path.resolve(__dirname, '..');
const downloadsDir = path.join(os.homedir(), 'Downloads');
const baselineZip = path.join(downloadsDir, 'smartwill-india-wp21c-stage3-final-verified.zip');
const expectedBaselineSha = '7B0B8426E7050D3F6E41B4343CCD012775C4E858CBDAB11182C2357AA68FFFC3';

console.log('==> Starting SmartWill Stage 4 WP 4.1 Reconciled Delivery Pipeline...');

// 1. Verify Baseline Zip
if (!fs.existsSync(baselineZip)) {
  console.error('ERROR: Baseline zip not found:', baselineZip);
  process.exit(1);
}
const baselineBuf = fs.readFileSync(baselineZip);
const baselineSha = crypto.createHash('sha256').update(baselineBuf).digest('hex').toUpperCase();
if (baselineSha !== expectedBaselineSha) {
  console.error('ERROR: Baseline SHA mismatch:', baselineSha, 'expected:', expectedBaselineSha);
  process.exit(1);
}
console.log('✓ Baseline Zip verified SHA-256:', baselineSha);

// 2. The 17 files in scope
const scopeFiles = [
  'api/evaluate-legal.js',
  'functions/evidenceVerificationEngine.cjs',
  'server/evidenceVerificationEngine.js',
  'js/app.js',
  'js/events/bindings.js',
  'js/legal/evidenceValidator.js',
  'js/render/beneficiaries.js',
  'js/services/cloudSync.js',
  'js/services/draftSerializer.js',
  'js/services/pdf.js',
  'js/state/store.js',
  'js/wizard/stateAdapter.js',
  'js/services/legalCompliance.js',
  'js/stage4/goaPersonalMetadata.js',
  'js/stage4/goaInheritanceDeclarations.js',
  'tests/unit/stage4DraftContract.test.js',
  'tests/unit/stage4GoaDataEntry.test.js'
];

// Helper to normalize file to LF and trim trailing whitespace
function normalizeFileLF(filePath) {
  let content = fs.readFileSync(filePath, 'utf8');
  // Remove \r
  content = content.replace(/\r\n/g, '\n');
  // Remove trailing whitespace from each line
  content = content.split('\n').map(l => l.replace(/[ \t]+$/, '')).join('\n');
  // Ensure trailing newline
  if (!content.endsWith('\n')) content += '\n';
  fs.writeFileSync(filePath, content, { encoding: 'utf8', flag: 'w' });
}

// 3. Normalize the 17 files in smartwill-india
console.log('==> Normalizing line endings (LF) and stripping trailing whitespace in smartwill-india repo...');
for (const rel of scopeFiles) {
  const full = path.join(repoRoot, rel);
  if (fs.existsSync(full)) {
    normalizeFileLF(full);
  } else {
    console.error('ERROR: File does not exist in repo:', rel);
    process.exit(1);
  }
}
console.log('✓ All 17 scope files normalized to LF with zero trailing whitespace.');

// 4. Create fresh patch workspace
const patchWorkspace = path.join(downloadsDir, 'stage4_wp41_patch_workspace');
if (fs.existsSync(patchWorkspace)) {
  fs.rmSync(patchWorkspace, { recursive: true, force: true });
}
fs.mkdirSync(patchWorkspace, { recursive: true });

console.log('==> Extracting baseline archive to patch workspace...');
execSync(`tar -xf "${baselineZip}" -C "${patchWorkspace}"`, { stdio: 'inherit' });

// Initialize git in patch workspace
console.log('==> Initializing git in patch workspace...');
execSync('git init', { cwd: patchWorkspace, stdio: 'inherit' });
execSync('git config user.name "SmartWill Governance"', { cwd: patchWorkspace });
execSync('git config user.email "dev@smartwillindia.in"', { cwd: patchWorkspace });
execSync('git config core.autocrlf false', { cwd: patchWorkspace });
execSync('git config core.eol lf', { cwd: patchWorkspace });
execSync('git add -A', { cwd: patchWorkspace, stdio: 'inherit' });
execSync('git commit -m "Certified Stage 3 Baseline"', { cwd: patchWorkspace, stdio: 'inherit' });

// Copy the 17 files over
console.log('==> Copying 17 Stage 4 WP 4.1 files into patch workspace...');
for (const rel of scopeFiles) {
  const src = path.join(repoRoot, rel);
  const dest = path.join(patchWorkspace, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  normalizeFileLF(dest);
}

// Generate the patch
console.log('==> Generating STAGE4_WP41_FINAL.patch...');
execSync('git add -A', { cwd: patchWorkspace, stdio: 'inherit' });
const patchBuffer = execSync('git diff --cached --binary', { cwd: patchWorkspace, maxBuffer: 10 * 1024 * 1024 });

// Normalize patch to LF
let patchText = patchBuffer.toString('utf8').replace(/\r\n/g, '\n');
const finalPatchPathInDownloads = path.join(downloadsDir, 'STAGE4_WP41_FINAL.patch');
const finalPatchPathInRepo = path.join(repoRoot, 'STAGE4_WP41_FINAL.patch');

fs.writeFileSync(finalPatchPathInDownloads, patchText, { encoding: 'utf8', flag: 'w' });
fs.writeFileSync(finalPatchPathInRepo, patchText, { encoding: 'utf8', flag: 'w' });

const patchSha = crypto.createHash('sha256').update(fs.readFileSync(finalPatchPathInDownloads)).digest('hex').toUpperCase();
const patchStat = fs.statSync(finalPatchPathInDownloads);
console.log(`✓ Patch generated successfully! Size: ${patchStat.size} bytes, SHA-256: ${patchSha}`);

// 5. Adversarial Patch Verification against a fresh baseline extraction
console.log('==> Testing patch application on FRESH extraction of Stage 3 baseline...');
const verifyWorkspace = path.join(downloadsDir, 'stage4_wp41_fresh_verify');
if (fs.existsSync(verifyWorkspace)) {
  fs.rmSync(verifyWorkspace, { recursive: true, force: true });
}
fs.mkdirSync(verifyWorkspace, { recursive: true });
execSync(`tar -xf "${baselineZip}" -C "${verifyWorkspace}"`, { stdio: 'inherit' });

execSync('git init', { cwd: verifyWorkspace });
execSync('git config user.name "SmartWill Governance"', { cwd: verifyWorkspace });
execSync('git config user.email "dev@smartwillindia.in"', { cwd: verifyWorkspace });
execSync('git config core.autocrlf false', { cwd: verifyWorkspace });
execSync('git config core.eol lf', { cwd: verifyWorkspace });
execSync('git add -A', { cwd: verifyWorkspace });
execSync('git commit -m "Baseline for Verification"', { cwd: verifyWorkspace });

// Test git apply --check
console.log('    Running plain git apply --check STAGE4_WP41_FINAL.patch...');
execSync(`git apply --check "${finalPatchPathInDownloads}"`, { cwd: verifyWorkspace, stdio: 'inherit' });
console.log('    ✓ git apply --check PASSED with exit code 0!');

// Test actual git apply
console.log('    Running actual git apply STAGE4_WP41_FINAL.patch...');
const applyOutput = execSync(`git apply "${finalPatchPathInDownloads}"`, { cwd: verifyWorkspace, encoding: 'utf8' });
if (applyOutput && applyOutput.trim().length > 0) {
  console.warn('    WARNING: git apply output:', applyOutput);
} else {
  console.log('    ✓ actual git apply PASSED with ZERO warnings!');
}

// 6. Verify Protected Files
const protectedFiles = [
  { path: 'api/_lib/validation/willDataSchema.js', expected: '64427CD4596C71D469E44B3A8384030AFADB112FD418BEEE024D415135453651' },
  { path: 'functions/willSnapshotSerializer.cjs', expected: '43770679BED926ED826CFB6FCA727C04FAC0C4CA13ECB111F306AC8D45ACD762' },
  { path: 'app.html', expected: '12DEE2BE9C04F6CAAB42E3DBE763FA972E3D37D5735DA295BAFCFDE8E64AD3E2' },
  { path: 'js/services/pdfGoaSection333.js', expected: 'D140C6916AD216B6AC6D4D160EA3D29BBF9B3A63753E678FCD38A6B72829AF22' },
  { path: 'js/legal/matrimonialRegime.js', expected: 'A5AFCFE36B0590B8A3548D22AFCEC2522B677ADE746D3A488C5235A341F36DB4' },
  { path: 'js/legal/titleVerification.js', expected: 'D6BAD7C7B7A2ECC86381C1784988D987A03EAE4D8D4D8131CE8519B86AB4641C' },
  { path: 'js/legal/readinessIndex.js', expected: 'D9D216883C89799A67C598DBF305BB9C91F077F1FAE3F27DAFA0F73F9D9F4264' },
  { path: 'js/wizard/fsm.js', expected: '48D45D1835ED3E6F5C27B57F6F7A47B6E86464A259618FBA03CA6A9AF9587B55' },
  { path: 'js/wizard/stepper.js', expected: '15A2E1E29E8FFF27156A866DBDD951D255E6B9480005FD108A0676C77C84354D' },
  { path: 'js/wizard/guards.js', expected: 'FCCBF6A0604DAF6B39DC1EDCF73582949658EC1E57BD380D6DF28D1AFE4C4A8D' }
];

console.log('==> Verifying 10 protected files in patched workspace...');
for (const p of protectedFiles) {
  const fpath = path.join(verifyWorkspace, p.path);
  const buf = fs.readFileSync(fpath);
  const sha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
  if (sha !== p.expected) {
    console.error(`ERROR: Protected file mismatch for ${p.path}: got ${sha}, expected ${p.expected}`);
    process.exit(1);
  }
}
console.log('✓ All 10 protected files verified byte-for-byte identical (0-diff)!');

// 7. Package STAGE4_WP41_SUBMISSION_PACKAGE.zip
console.log('==> Building STAGE4_WP41_SUBMISSION_PACKAGE.zip...');
const subPkgStage = path.join(downloadsDir, 'sub_pkg_stage');
if (fs.existsSync(subPkgStage)) fs.rmSync(subPkgStage, { recursive: true, force: true });
fs.mkdirSync(subPkgStage, { recursive: true });

fs.copyFileSync(finalPatchPathInDownloads, path.join(subPkgStage, 'STAGE4_WP41_FINAL.patch'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_CHANGE_MANIFEST.md'), path.join(subPkgStage, 'STAGE4_WP41_CHANGE_MANIFEST.md'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_IMPLEMENTATION_REPORT.md'), path.join(subPkgStage, 'STAGE4_WP41_IMPLEMENTATION_REPORT.md'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_TEST_REPORT.md'), path.join(subPkgStage, 'STAGE4_WP41_TEST_REPORT.md'));

const subPkgZip = path.join(downloadsDir, 'STAGE4_WP41_SUBMISSION_PACKAGE.zip');
if (fs.existsSync(subPkgZip)) fs.unlinkSync(subPkgZip);
execSync(`tar -a -c -f "${subPkgZip}" *`, { cwd: subPkgStage, stdio: 'inherit' });
fs.rmSync(subPkgStage, { recursive: true, force: true });

const subPkgStat = fs.statSync(subPkgZip);
const subPkgSha = crypto.createHash('sha256').update(fs.readFileSync(subPkgZip)).digest('hex').toUpperCase();
console.log(`✓ STAGE4_WP41_SUBMISSION_PACKAGE.zip built! Size: ${subPkgStat.size} bytes, SHA-256: ${subPkgSha}`);

// 8. Package smartwill-india-stage4-wip.zip
console.log('==> Building smartwill-india-stage4-wip.zip from patched workspace...');
// Copy docs and patch into patched workspace
fs.copyFileSync(finalPatchPathInDownloads, path.join(verifyWorkspace, 'STAGE4_WP41_FINAL.patch'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_CHANGE_MANIFEST.md'), path.join(verifyWorkspace, 'STAGE4_WP41_CHANGE_MANIFEST.md'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_IMPLEMENTATION_REPORT.md'), path.join(verifyWorkspace, 'STAGE4_WP41_IMPLEMENTATION_REPORT.md'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_TEST_REPORT.md'), path.join(verifyWorkspace, 'STAGE4_WP41_TEST_REPORT.md'));

// Ensure .git is NOT included in zip
const wipZip = path.join(downloadsDir, 'smartwill-india-stage4-wip.zip');
if (fs.existsSync(wipZip)) fs.unlinkSync(wipZip);

// Copy verifyWorkspace to a clean staging directory excluding .git
const wipStaging = path.join(downloadsDir, 'wip_staging');
if (fs.existsSync(wipStaging)) fs.rmSync(wipStaging, { recursive: true, force: true });
fs.mkdirSync(wipStaging, { recursive: true });

function copyExcluding(src, dest, excludeNames) {
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    if (excludeNames.includes(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      copyExcluding(s, d, excludeNames);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}
copyExcluding(verifyWorkspace, wipStaging, ['.git']);

// Check credential hygiene: strictly NO .env files (except .env.example)
function scanNoEnv(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      scanNoEnv(full);
    } else {
      if (e.name.startsWith('.env') && e.name !== '.env.example') {
        throw new Error(`Credential leak: found ${full}`);
      }
    }
  }
}
scanNoEnv(wipStaging);
console.log('✓ Credential hygiene: 0 .env files in WIP staging (only .env.example present).');

execSync(`tar -a -c -f "${wipZip}" *`, { cwd: wipStaging, stdio: 'inherit' });
fs.rmSync(wipStaging, { recursive: true, force: true });

const wipStat = fs.statSync(wipZip);
const wipSha = crypto.createHash('sha256').update(fs.readFileSync(wipZip)).digest('hex').toUpperCase();
console.log(`✓ smartwill-india-stage4-wip.zip built! Size: ${wipStat.size} bytes, SHA-256: ${wipSha}`);

// Clean up temporary workspaces
fs.rmSync(patchWorkspace, { recursive: true, force: true });
fs.rmSync(verifyWorkspace, { recursive: true, force: true });

console.log('\n================ FINAL RECONCILED DELIVERABLE EVIDENCE ================');
console.log('1. STAGE4_WP41_FINAL.patch');
console.log('   SHA-256:', patchSha);
console.log('   Size   :', patchStat.size, 'bytes');
console.log('2. smartwill-india-stage4-wip.zip');
console.log('   SHA-256:', wipSha);
console.log('   Size   :', wipStat.size, 'bytes');
console.log('3. STAGE4_WP41_SUBMISSION_PACKAGE.zip');
console.log('   SHA-256:', subPkgSha);
console.log('   Size   :', subPkgStat.size, 'bytes');
console.log('========================================================================\n');
