const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const reproducerPath = path.resolve(__dirname, '../../wp42b_review34_submission_staging/verify_36_file_provenance.cjs');
const content = fs.readFileSync(reproducerPath, 'utf8');
const hashesMatch = content.match(/const hashes = ({[\s\S]*?});/);
const expectedHashes = JSON.parse(hashesMatch[1]);

const repo = path.resolve(__dirname, '../../smartwill-wp43-baseline');

console.log('Comparing expectedHashes against git blob contents at 8a551795f734148c2bd3effd80953f150f4b187c:');
let failCount = 0;
for (const [file, expSha] of Object.entries(expectedHashes)) {
  try {
    const blobBuf = execSync(`git cat-file -p 8a551795f734148c2bd3effd80953f150f4b187c:"${file}"`, { cwd: repo, maxBuffer: 10*1024*1024 });
    const blobSha = crypto.createHash('sha256').update(blobBuf).digest('hex').toUpperCase();
    if (blobSha !== expSha) {
      failCount++;
      console.log('FAIL:', file);
      console.log('  expected:', expSha);
      console.log('  blobSha: ', blobSha);
    } else {
      console.log('PASS:', file);
    }
  } catch (err) {
    failCount++;
    console.log('ERROR on', file, err.message);
  }
}
console.log('Total blob failures:', failCount);
