const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '..');
const stagingDir = path.resolve(__dirname, '../../wp43_reconciliation_staging');
const zipOut = 'C:/Users/dasar/Downloads/WP43_FINAL_RAW_LOGS.zip';

if (fs.existsSync(stagingDir)) {
  fs.rmSync(stagingDir, { recursive: true, force: true });
}
fs.mkdirSync(stagingDir, { recursive: true });

// Copy deliverables
const deliverables = [
  { src: path.join(repoRoot, 'STAGE4_WP43_PAGE_BY_PAGE_COMPARISON_REPORT.md'), dest: 'STAGE4_WP43_PAGE_BY_PAGE_COMPARISON_REPORT.md' },
  { src: path.join(repoRoot, 'STAGE4_WP43_REVIEW24_CLARIFICATION_REPORT.md'), dest: 'STAGE4_WP43_REVIEW24_CLARIFICATION_REPORT.md' },
  { src: path.join(repoRoot, 'STAGE4_WP43_RECONCILIATION_REPORT.md'), dest: 'STAGE4_WP43_RECONCILIATION_REPORT.md' },
  { src: path.join(repoRoot, 'stage4_wp43_only.patch'), dest: 'stage4_wp43_only.patch' },
  { src: path.join(repoRoot, 'git_status_reconciled.txt'), dest: 'git_status_reconciled.txt' },
  { src: path.join(repoRoot, 'production_build_raw.txt'), dest: 'production_build_raw.txt' },
  { src: path.join(repoRoot, 'stage4_wp43_full_test_raw.txt'), dest: 'full_test_suite_raw.txt' },
  { src: path.join(repoRoot, 'stage4_wp43_isolated_raw.txt'), dest: 'stage4_wp43_isolated_raw.txt' },
  { src: path.join(repoRoot, 'tests/unit/stage4StatutoryIsolation.test.js'), dest: 'tests/unit/stage4StatutoryIsolation.test.js' }
];

// Add generated PDFs
const pdfDir = path.join(repoRoot, 'generated_pdfs');
if (fs.existsSync(pdfDir)) {
  const pdfs = fs.readdirSync(pdfDir);
  for (const pdf of pdfs) {
    deliverables.push({
      src: path.join(pdfDir, pdf),
      dest: `generated_pdfs/${pdf}`
    });
  }
}

// Add rendered page PNG images
const pngDir = path.join(repoRoot, 'rendered_pages');
if (fs.existsSync(pngDir)) {
  const pngs = fs.readdirSync(pngDir);
  for (const png of pngs) {
    deliverables.push({
      src: path.join(pngDir, png),
      dest: `rendered_pages/${png}`
    });
  }
}

console.log('Staging files for WP43_FINAL_RAW_LOGS.zip:');
for (const item of deliverables) {
  const targetPath = path.join(stagingDir, item.dest);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.copyFileSync(item.src, targetPath);
  const buf = fs.readFileSync(targetPath);
  const sha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
  console.log(`- ${item.dest.padEnd(55)} (${buf.length.toString().padStart(7)} bytes, SHA-256: ${sha})`);
}

// Compress to C:\Users\dasar\Downloads\WP43_FINAL_RAW_LOGS.zip
if (fs.existsSync(zipOut)) {
  fs.unlinkSync(zipOut);
}

execSync(`powershell -Command "Compress-Archive -Path '${stagingDir}/*' -DestinationPath '${zipOut}' -Force"`);

const zipBuf = fs.readFileSync(zipOut);
const zipSha = crypto.createHash('sha256').update(zipBuf).digest('hex').toUpperCase();
console.log(`\nSuccessfully created ${zipOut}:`);
console.log(`Size: ${zipBuf.length} bytes`);
console.log(`SHA-256: ${zipSha}`);

// Cleanup staging
fs.rmSync(stagingDir, { recursive: true, force: true });
