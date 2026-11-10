const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '../..');
const stage3Dir = path.join(rootDir, 'stage3-baseline-verify');
const repoRoot = path.join(rootDir, 'smartwill-india');
const testDir = path.join(rootDir, 'test_gitattributes_repo');

if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
fs.mkdirSync(testDir);

execSync('git init -b main', { cwd: testDir });
execSync('git config core.autocrlf false', { cwd: testDir });
fs.writeFileSync(path.join(testDir, '.gitattributes'), '* -text\n');

const stage3ProtectedFiles = [
  'api/_lib/validation/willDataSchema.js',
  'functions/willSnapshotSerializer.cjs',
  'app.html',
  'js/services/pdfGoaSection333.js',
  'js/legal/matrimonialRegime.js',
  'js/legal/titleVerification.js',
  'js/legal/readinessIndex.js',
  'js/wizard/fsm.js',
  'js/wizard/stepper.js',
  'js/wizard/guards.js',
  'js/legal/inheritanceCalculator.js'
];

const stage3SharedFiles = [
  'api/_lib/firebase.js',
  'api/_lib/middleware.js',
  'api/_lib/referral-helpers.js',
  'api/_lib/validation/createOrderSchema.js',
  'api/_lib/validation/verifyPaymentSchema.js',
  'api/attach-referral.js',
  'api/attest-evidence.js',
  'api/create-order.js',
  'api/register-upload.js',
  'api/submit-review.js',
  'api/validate-ticket.js',
  'api/verify-evidence.js',
  'api/verify-payment.js',
  'firebase.json',
  'firestore.rules',
  'storage.rules',
  'functions/cashfreePayment.cjs',
  'functions/reconcileOrders.js',
  'functions/referral-helpers.js',
  'functions/verifyEvidence.js',
  'js/services/payment.js'
];

const wp43Files = [
  'js/legal/goaJurisdiction.js',
  'js/render/draftPreview.js',
  'js/services/pdf.js',
  'tests/unit/stage4StatutoryIsolation.test.js'
];

for (const rel of stage3ProtectedFiles.concat(stage3SharedFiles)) {
  const src = path.join(stage3Dir, rel);
  const dst = path.join(testDir, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

for (const rel of wp43Files) {
  const src = path.join(repoRoot, rel);
  const dst = path.join(testDir, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

execSync('git add -A', { cwd: testDir });
execSync('git commit -m "baseline test"', { cwd: testDir });

// Now clone to test_gitattributes_clone
const cloneDir = path.join(rootDir, 'test_gitattributes_clone');
if (fs.existsSync(cloneDir)) fs.rmSync(cloneDir, { recursive: true, force: true });
execSync(`git clone "${testDir}" "${cloneDir}"`);

function sha256(p) {
  if (!fs.existsSync(p)) return 'FILE_NOT_FOUND';
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
}

const reproducerPath = path.join(rootDir, 'wp42b_review34_submission_staging/verify_36_file_provenance.cjs');
const content = fs.readFileSync(reproducerPath, 'utf8');
const hashesMatch = content.match(/const hashes = ({[\s\S]*?});/);
const expectedHashes = JSON.parse(hashesMatch[1]);

let allPass = true;
for (const [file, expSha] of Object.entries(expectedHashes)) {
  const actualSha = sha256(path.join(cloneDir, file));
  const pass = (actualSha === expSha);
  if (!pass) allPass = false;
  console.log(pass ? '[PASS]' : '[FAIL]', file, actualSha, pass ? '' : `(expected ${expSha})`);
}
console.log('\nALL 36 FILES MATCH IN CLONE:', allPass);
