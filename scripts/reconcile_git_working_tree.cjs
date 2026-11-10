const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

const stage3Dir = path.resolve(__dirname, '../../stage3-baseline-verify');
const workDir = path.resolve(__dirname, '..');

function sha256(p) {
  if (!fs.existsSync(p)) return null;
  const stat = fs.statSync(p);
  if (!stat.isFile()) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
}

const statusOutput = execSync('git status -s', { cwd: workDir, encoding: 'utf8' });
const lines = statusOutput.trim().split('\n').filter(Boolean);

console.log(`Total entries in git status: ${lines.length}`);

const wp43Files = [
  'js/legal/goaJurisdiction.js',
  'js/render/draftPreview.js',
  'js/services/pdf.js',
  'tests/unit/stage4StatutoryIsolation.test.js'
];

const wp41Files = [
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
  'js/stage4/goaInheritanceDeclarations.js',
  'js/stage4/goaPersonalMetadata.js',
  'js/state/store.js',
  'js/wizard/controller.js',
  'js/wizard/stateAdapter.js',
  'tests/unit/stage4DraftContract.test.js',
  'tests/unit/stage4GoaDataEntry.test.js'
];

const categories = {
  stage3_baseline_match: [],
  stage3_baseline_changed: [],
  wp41_certified: [],
  wp43_current: [],
  artifacts_and_scripts: []
};

for (const line of lines) {
  const code = line.substring(0, 2);
  let file = line.substring(3).trim();
  if (file.includes('->')) {
    file = file.split('->')[1].trim();
  }
  file = file.replace(/\\/g, '/');

  if (wp43Files.includes(file)) {
    categories.wp43_current.push({ file, code });
  } else if (wp41Files.includes(file)) {
    categories.wp41_certified.push({ file, code });
  } else if (
    file.startsWith('scripts/') || file.startsWith('work/') || 
    file.endsWith('.txt') || file.endsWith('.patch') || 
    file.endsWith('.md') || file.endsWith('.zip') || 
    file.startsWith('.backups/') || file.startsWith('raw-assets/') || 
    file.startsWith('scratch/') || file.startsWith('android/') || 
    file.startsWith('test-results/') || file.startsWith('playwright-report/') ||
    file.startsWith('.vscode/') || file.startsWith('.vercel/') ||
    file.startsWith('.github/') || file.endsWith('.pdf') ||
    file.endsWith('/')
  ) {
    categories.artifacts_and_scripts.push({ file, code });
  } else {
    const s3Path = path.join(stage3Dir, file);
    const wkPath = path.join(workDir, file);
    const s3Sha = sha256(s3Path);
    const wkSha = sha256(wkPath);
    if (s3Sha && s3Sha === wkSha) {
      categories.stage3_baseline_match.push({ file, code, sha: wkSha });
    } else {
      categories.stage3_baseline_changed.push({ file, code, s3Sha, wkSha });
    }
  }
}

console.log('\n--- GROUP SUMMARY ---');
console.log(`Stage 3 Baseline 100% Match: ${categories.stage3_baseline_match.length}`);
console.log(`Stage 3 Baseline Changed (Non-WP4.1/4.3): ${categories.stage3_baseline_changed.length}`);
console.log(`Stage 4 WP4.1 Certified Files: ${categories.wp41_certified.length}`);
console.log(`Stage 4 WP4.3 Files: ${categories.wp43_current.length}`);
console.log(`Artifacts, Scripts & Logs: ${categories.artifacts_and_scripts.length}`);

if (categories.stage3_baseline_changed.length > 0) {
  console.log('\nFiles differing from Stage 3 baseline that are not in WP4.1/WP4.3:');
  console.log(categories.stage3_baseline_changed);
}
