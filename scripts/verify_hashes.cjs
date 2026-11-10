const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const baseDir = 'c:/Users/dasar/OneDrive/Documents/New folder/stage3-baseline-verify';
const workDir = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-india';

const files = [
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

function sha256(filePath) {
  if (!fs.existsSync(filePath)) return 'FILE_NOT_FOUND';
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
}

console.log('| Protected File | Certified Stage 3 Baseline SHA-256 | Current Working Tree SHA-256 | Match Status |');
console.log('| :--- | :--- | :--- | :--- |');

let allMatch = true;

for (const rel of files) {
  const pBase = path.join(baseDir, rel);
  const pWork = path.join(workDir, rel);
  
  const hBase = sha256(pBase);
  const hWork = sha256(pWork);
  
  const isMatch = (hBase === hWork && hBase !== 'FILE_NOT_FOUND');
  if (!isMatch) allMatch = false;
  
  const status = isMatch ? 'PASS (100% MATCH)' : 'MISMATCH';
  console.log(`| \`${rel}\` | \`${hBase}\` | \`${hWork}\` | **${status}** |`);
}

console.log(`\nAll Protected Files + Calculator Match Baseline: ${allMatch}`);
