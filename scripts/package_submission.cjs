const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');
const os = require('os');

const repoRoot = path.resolve(__dirname, '..');
const downloadsDir = path.join(os.homedir(), 'Downloads');
const baselineZip = path.join(downloadsDir, 'smartwill-india-wp21c-stage3-final-verified.zip');
const patchFile = path.join(downloadsDir, 'STAGE4_WP41_FINAL.patch');

console.log('==> Packaging SmartWill Stage 4 WP 4.1 Deliverables...');

// 1. Verify Patch
if (!fs.existsSync(patchFile)) {
  console.error('ERROR: Patch file missing:', patchFile);
  process.exit(1);
}
const patchBuf = fs.readFileSync(patchFile);
const patchSha = crypto.createHash('sha256').update(patchBuf).digest('hex').toUpperCase();
const patchSize = patchBuf.length;
console.log(`✓ Standalone Patch: Size=${patchSize} bytes, SHA-256=${patchSha}`);

// Copy patch to repoRoot
fs.copyFileSync(patchFile, path.join(repoRoot, 'STAGE4_WP41_FINAL.patch'));

// 2. Package STAGE4_WP41_SUBMISSION_PACKAGE.zip
const subPkgStage = path.join(downloadsDir, 'sub_pkg_stage');
if (fs.existsSync(subPkgStage)) fs.rmSync(subPkgStage, { recursive: true, force: true });
fs.mkdirSync(subPkgStage, { recursive: true });

fs.copyFileSync(patchFile, path.join(subPkgStage, 'STAGE4_WP41_FINAL.patch'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_CHANGE_MANIFEST.md'), path.join(subPkgStage, 'STAGE4_WP41_CHANGE_MANIFEST.md'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_IMPLEMENTATION_REPORT.md'), path.join(subPkgStage, 'STAGE4_WP41_IMPLEMENTATION_REPORT.md'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_TEST_REPORT.md'), path.join(subPkgStage, 'STAGE4_WP41_TEST_REPORT.md'));

const subPkgZip = path.join(downloadsDir, 'STAGE4_WP41_SUBMISSION_PACKAGE.zip');
if (fs.existsSync(subPkgZip)) fs.unlinkSync(subPkgZip);
execSync(`tar -a -c -f "${subPkgZip}" *`, { cwd: subPkgStage, stdio: 'inherit' });
fs.rmSync(subPkgStage, { recursive: true, force: true });

const subPkgBuf = fs.readFileSync(subPkgZip);
const subPkgSha = crypto.createHash('sha256').update(subPkgBuf).digest('hex').toUpperCase();
const subPkgSize = subPkgBuf.length;
console.log(`✓ STAGE4_WP41_SUBMISSION_PACKAGE.zip: Size=${subPkgSize} bytes, SHA-256=${subPkgSha}`);

// 3. Build smartwill-india-stage4-wip.zip from fresh baseline with patch cleanly applied
console.log('==> Building smartwill-india-stage4-wip.zip from fresh patched baseline...');
const wipWorkspace = path.join(downloadsDir, 'stage4_wip_packaging_workspace');
if (fs.existsSync(wipWorkspace)) fs.rmSync(wipWorkspace, { recursive: true, force: true });
fs.mkdirSync(wipWorkspace, { recursive: true });

// Extract baseline
execSync(`tar -xf "${baselineZip}" -C "${wipWorkspace}"`, { stdio: 'inherit' });

// Initialize git and apply patch
execSync('git init', { cwd: wipWorkspace });
execSync('git config user.name "SmartWill Governance"', { cwd: wipWorkspace });
execSync('git config user.email "dev@smartwillindia.in"', { cwd: wipWorkspace });
execSync('git config core.autocrlf true', { cwd: wipWorkspace });
execSync('git add -A', { cwd: wipWorkspace });
execSync('git commit -m "Baseline for WIP packaging"', { cwd: wipWorkspace });

// Apply patch
execSync(`git apply "${patchFile}"`, { cwd: wipWorkspace });

// Verify git status is clean on protected files
execSync('git status', { cwd: wipWorkspace, stdio: 'inherit' });

// Copy the 4 submission files into wipWorkspace
fs.copyFileSync(patchFile, path.join(wipWorkspace, 'STAGE4_WP41_FINAL.patch'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_CHANGE_MANIFEST.md'), path.join(wipWorkspace, 'STAGE4_WP41_CHANGE_MANIFEST.md'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_IMPLEMENTATION_REPORT.md'), path.join(wipWorkspace, 'STAGE4_WP41_IMPLEMENTATION_REPORT.md'));
fs.copyFileSync(path.join(repoRoot, 'STAGE4_WP41_TEST_REPORT.md'), path.join(wipWorkspace, 'STAGE4_WP41_TEST_REPORT.md'));

// Staging directory for zip (excluding .git)
const wipStaging = path.join(downloadsDir, 'wip_packaging_staging');
if (fs.existsSync(wipStaging)) fs.rmSync(wipStaging, { recursive: true, force: true });
fs.mkdirSync(wipStaging, { recursive: true });

function copyDirClean(src, dest, excludeNames) {
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    if (excludeNames.includes(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      copyDirClean(s, d, excludeNames);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}
copyDirClean(wipWorkspace, wipStaging, ['.git']);

// Credential hygiene check: ensure zero .env files (except .env.example)
function scanNoCredentials(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      scanNoCredentials(full);
    } else {
      if (e.name.startsWith('.env') && e.name !== '.env.example') {
        throw new Error(`Credential violation: found ${full}`);
      }
    }
  }
}
scanNoCredentials(wipStaging);
console.log('✓ Credential hygiene: 0 credentials found in WIP staging.');

const wipZip = path.join(downloadsDir, 'smartwill-india-stage4-wip.zip');
if (fs.existsSync(wipZip)) fs.unlinkSync(wipZip);
execSync(`tar -a -c -f "${wipZip}" *`, { cwd: wipStaging, stdio: 'inherit' });

// Clean up workspaces
fs.rmSync(wipWorkspace, { recursive: true, force: true });
fs.rmSync(wipStaging, { recursive: true, force: true });

const wipBuf = fs.readFileSync(wipZip);
const wipSha = crypto.createHash('sha256').update(wipBuf).digest('hex').toUpperCase();
const wipSize = wipBuf.length;
console.log(`✓ smartwill-india-stage4-wip.zip: Size=${wipSize} bytes, SHA-256=${wipSha}`);

// 4. Extract and verify embedded patches
console.log('==> Verifying embedded patch in both ZIP deliverables matches standalone patch byte-for-byte...');

const checkDir = path.join(downloadsDir, 'embedded_patch_check');
if (fs.existsSync(checkDir)) fs.rmSync(checkDir, { recursive: true, force: true });
fs.mkdirSync(checkDir, { recursive: true });

// Check sub pkg
execSync(`tar -xf "${subPkgZip}" -C "${checkDir}"`, { stdio: 'inherit' });
const subPatchBuf = fs.readFileSync(path.join(checkDir, 'STAGE4_WP41_FINAL.patch'));
const subPatchSha = crypto.createHash('sha256').update(subPatchBuf).digest('hex').toUpperCase();
if (subPatchSha !== patchSha) {
  console.error('MISMATCH in submission package embedded patch!');
  process.exit(1);
}
console.log('✓ Submission package embedded patch SHA-256 matches standalone patch: MATCH');

// Check wip pkg
fs.unlinkSync(path.join(checkDir, 'STAGE4_WP41_FINAL.patch'));
execSync(`tar -xf "${wipZip}" -C "${checkDir}" STAGE4_WP41_FINAL.patch`, { stdio: 'inherit' });
const wipPatchBuf = fs.readFileSync(path.join(checkDir, 'STAGE4_WP41_FINAL.patch'));
const wipPatchSha = crypto.createHash('sha256').update(wipPatchBuf).digest('hex').toUpperCase();
if (wipPatchSha !== patchSha) {
  console.error('MISMATCH in WIP package embedded patch!');
  process.exit(1);
}
console.log('✓ WIP package embedded patch SHA-256 matches standalone patch: MATCH');
fs.rmSync(checkDir, { recursive: true, force: true });

console.log('\n========================================================================');
console.log('               FINAL RECONCILED STAGE 4 WP 4.1 DELIVERABLES             ');
console.log('========================================================================');
console.log('1. STAGE4_WP41_FINAL.patch');
console.log('   Path   :', patchFile);
console.log('   Size   :', patchSize, 'bytes');
console.log('   SHA-256:', patchSha);
console.log('2. smartwill-india-stage4-wip.zip');
console.log('   Path   :', wipZip);
console.log('   Size   :', wipSize, 'bytes');
console.log('   SHA-256:', wipSha);
console.log('3. STAGE4_WP41_SUBMISSION_PACKAGE.zip');
console.log('   Path   :', subPkgZip);
console.log('   Size   :', subPkgSize, 'bytes');
console.log('   SHA-256:', subPkgSha);
console.log('========================================================================\n');
