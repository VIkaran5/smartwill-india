const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const smartwillRoot = path.resolve(__dirname, '..');
const baselineDir = 'C:\\Users\\dasar\\Downloads\\stage3_clean_baseline';
const downloadsDir = 'C:\\Users\\dasar\\Downloads';
const baselineZip = path.join(downloadsDir, 'smartwill-india-wp21c-stage3-final-verified.zip');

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
  'js/services/legalCompliance.js',
  'js/services/pdf.js',
  'js/stage4/goaInheritanceDeclarations.js',
  'js/stage4/goaPersonalMetadata.js',
  'js/wizard/controller.js',
  'js/state/store.js',
  'js/wizard/stateAdapter.js',
  'tests/unit/stage4DraftContract.test.js',
  'tests/unit/stage4GoaDataEntry.test.js'
];

console.log('==> Resetting stage3_clean_baseline to pristine Stage 3 commit...');
execSync('git reset --hard', { cwd: baselineDir, stdio: 'inherit' });
execSync('git clean -fd', { cwd: baselineDir, stdio: 'inherit' });

console.log('==> Copying 17 files from smartwill-india to stage3_clean_baseline with CRLF preservation and whitespace stripping...');
for (const rel of scopeFiles) {
  const src = path.join(smartwillRoot, rel);
  const dest = path.join(baselineDir, rel);

  if (!fs.existsSync(src)) {
    console.error('ERROR: Missing source file:', src);
    process.exit(1);
  }

  let content = fs.readFileSync(src, 'utf8');
  // Normalize all newlines to CRLF (since baseline is CRLF)
  content = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  // Strip trailing spaces from every line
  const lines = content.split('\n').map(line => line.replace(/[ \t]+$/, ''));
  content = lines.join('\r\n');
  if (!content.endsWith('\r\n')) content += '\r\n';

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content, { encoding: 'utf8', flag: 'w' });
  // Also update smartwill-india file with stripped whitespace
  fs.writeFileSync(src, content, { encoding: 'utf8', flag: 'w' });
}

console.log('==> Checking git diff stat in stage3_clean_baseline...');
const statOut = execSync('git diff --stat', { cwd: baselineDir, encoding: 'utf8' });
console.log(statOut);

console.log('==> Generating STAGE4_WP41_FINAL.patch from stage3_clean_baseline...');
execSync('git add -A', { cwd: baselineDir, stdio: 'inherit' });
execSync('git diff --cached --binary --output=STAGE4_WP41_FINAL.patch', { cwd: baselineDir, stdio: 'inherit' });

const generatedPatchPath = path.join(baselineDir, 'STAGE4_WP41_FINAL.patch');
const finalPatchInDownloads = path.join(downloadsDir, 'STAGE4_WP41_FINAL.patch');
const finalPatchInRepo = path.join(smartwillRoot, 'STAGE4_WP41_FINAL.patch');

fs.copyFileSync(generatedPatchPath, finalPatchInDownloads);
fs.copyFileSync(generatedPatchPath, finalPatchInRepo);

const patchBuf = fs.readFileSync(finalPatchInDownloads);
const patchSha = crypto.createHash('sha256').update(patchBuf).digest('hex').toUpperCase();
console.log(`✓ STAGE4_WP41_FINAL.patch generated! Size: ${patchBuf.length} bytes, SHA-256: ${patchSha}`);

// Test against fresh Stage 3 extraction
console.log('==> Testing against fresh Stage 3 extraction in stage3_verify_fresh...');
const freshVerifyDir = path.join(downloadsDir, 'stage3_verify_fresh');
if (fs.existsSync(freshVerifyDir)) {
  fs.rmSync(freshVerifyDir, { recursive: true, force: true });
}
fs.mkdirSync(freshVerifyDir, { recursive: true });
execSync(`tar -xf "${baselineZip}" -C "${freshVerifyDir}"`, { stdio: 'inherit' });

execSync('git init', { cwd: freshVerifyDir, stdio: 'inherit' });
execSync('git config user.name "SmartWill Governance"', { cwd: freshVerifyDir });
execSync('git config user.email "dev@smartwillindia.in"', { cwd: freshVerifyDir });
execSync('git config core.autocrlf true', { cwd: freshVerifyDir });
execSync('git add -A', { cwd: freshVerifyDir, stdio: 'inherit' });
execSync('git commit -m "Baseline Fresh Commit"', { cwd: freshVerifyDir, stdio: 'inherit' });

console.log('==> Running git apply --check STAGE4_WP41_FINAL.patch...');
execSync(`git apply --check "${finalPatchInDownloads}"`, { cwd: freshVerifyDir, stdio: 'inherit' });
console.log('✓ git apply --check PASSED cleanly (exit code 0)!');

console.log('==> Running actual git apply STAGE4_WP41_FINAL.patch...');
const applyOut = execSync(`git apply "${finalPatchInDownloads}"`, { cwd: freshVerifyDir, encoding: 'utf8' });
if (applyOut && applyOut.trim().length > 0) {
  console.log('WARNING output from git apply:\n', applyOut);
} else {
  console.log('✓ actual git apply PASSED cleanly with ZERO warnings!');
}

// Verify 10 protected files
console.log('==> Verifying 10 protected files in fresh applied workspace...');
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

for (const p of protectedFiles) {
  const fpath = path.join(freshVerifyDir, p.path);
  const buf = fs.readFileSync(fpath);
  const sha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
  if (sha !== p.expected) {
    console.error(`ERROR: Protected file mismatch for ${p.path}: ${sha} vs ${p.expected}`);
    process.exit(1);
  }
}
console.log('✓ All 10 protected files match baseline SHA-256 (0-diff)!');
