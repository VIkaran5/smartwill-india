const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const baseDir = path.resolve(__dirname, '../../stage3_fresh_apply_test');
const workDir = path.resolve(__dirname, '..');

const filesToPatch = [
  'js/legal/goaJurisdiction.js',
  'js/render/draftPreview.js',
  'js/services/pdf.js'
];

let fullPatch = '';

for (const rel of filesToPatch) {
  const pA = path.join(baseDir, rel);
  const pB = path.join(workDir, rel);
  
  try {
    const rawDiff = execSync(`git diff --no-index "${pA}" "${pB}"`, { encoding: 'utf8' });
    fullPatch += formatDiff(rawDiff, rel);
  } catch (err) {
    if (err.stdout) {
      fullPatch += formatDiff(err.stdout, rel);
    } else {
      throw err;
    }
  }
}

// Add tests/unit/stage4StatutoryIsolation.test.js as a new file
const testRel = 'tests/unit/stage4StatutoryIsolation.test.js';
const testWorkPath = path.join(workDir, testRel);
if (fs.existsSync(testWorkPath)) {
  const testContent = fs.readFileSync(testWorkPath, 'utf8');
  const testLines = testContent.replace(/\r\n/g, '\n').split('\n');
  
  fullPatch += `diff --git a/${testRel} b/${testRel}\n`;
  fullPatch += `new file mode 100644\n`;
  fullPatch += `--- /dev/null\n`;
  fullPatch += `+++ b/${testRel}\n`;
  fullPatch += `@@ -0,0 +1,${testLines.length} @@\n`;
  for (const line of testLines) {
    fullPatch += `+${line}\n`;
  }
}

function formatDiff(raw, rel) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let idx = 0;
  while (idx < lines.length && !lines[idx].startsWith('@@')) {
    idx++;
  }
  const hunkLines = lines.slice(idx);
  let out = `diff --git a/${rel} b/${rel}\n`;
  out += `--- a/${rel}\n`;
  out += `+++ b/${rel}\n`;
  out += hunkLines.join('\n') + '\n';
  return out;
}

const outPatchPath = path.join(workDir, 'stage4_wp43_only.patch');
fs.writeFileSync(outPatchPath, fullPatch, 'utf8');

const patchBuf = fs.readFileSync(outPatchPath);
const sha = crypto.createHash('sha256').update(patchBuf).digest('hex').toUpperCase();
console.log(`Generated stage4_wp43_only.patch:`);
console.log(`File size: ${patchBuf.length} bytes`);
console.log(`SHA-256: ${sha}`);

// Verify clean git apply --check against baseDir
try {
  execSync(`git apply --check --whitespace=nowarn "${outPatchPath}"`, { cwd: baseDir });
  console.log('git apply --check against Stage 4 WP4.1 baseline: PASS (Clean, 0 errors)');
} catch (e) {
  console.log('Attempting git apply with --ignore-whitespace:');
  try {
    execSync(`git apply --check --ignore-whitespace "${outPatchPath}"`, { cwd: baseDir });
    console.log('git apply --check with --ignore-whitespace: PASS');
  } catch (e2) {
    console.error('git apply --check FAILED:');
    console.error(e2.stderr ? e2.stderr.toString() : e2.message);
    process.exit(1);
  }
}
