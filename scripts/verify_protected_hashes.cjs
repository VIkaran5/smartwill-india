const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const zipPath = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-india-wp21c-stage3-final-verified.zip';
const workDir = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-india';

const protectedFiles = [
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

const zip = new AdmZip(zipPath);

console.log('| Protected File | Certified Stage 3 Baseline SHA-256 | Current Working Tree SHA-256 | Match Status |');
console.log('| :--- | :--- | :--- | :--- |');

let allMatch = true;

for (const rel of protectedFiles) {
  let entry = zip.getEntry(rel) || zip.getEntry('smartwill-india/' + rel);
  if (!entry) {
    entry = zip.getEntry(rel.replace(/\//g, '\\')) || zip.getEntry(('smartwill-india/' + rel).replace(/\//g, '\\'));
  }
  
  const zipBuf = entry ? entry.getData() : null;
  const zipSha = zipBuf ? crypto.createHash('sha256').update(zipBuf).digest('hex').toUpperCase() : 'NOT_FOUND_IN_ZIP';
  
  const workPath = path.join(workDir, rel);
  const workBuf = fs.existsSync(workPath) ? fs.readFileSync(workPath) : null;
  const workSha = workBuf ? crypto.createHash('sha256').update(workBuf).digest('hex').toUpperCase() : 'NOT_FOUND_IN_WORK';
  
  const isMatch = (zipSha === workSha && zipSha !== 'NOT_FOUND_IN_ZIP');
  if (!isMatch) allMatch = false;
  const match = isMatch ? 'PASS (100% MATCH)' : 'MISMATCH';
  console.log(`| \`${rel}\` | \`${zipSha}\` | \`${workSha}\` | **${match}** |`);
}

console.log('\nAll Protected Files + Calculator Match Baseline:', allMatch);
