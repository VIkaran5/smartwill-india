const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const srcRoot = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-india';
const isolatedRoot = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-wp42b-isolated';

const filesToCopy = [
  'api/verify-download.js',
  'api/evaluate-legal.js',
  'functions/evidenceVerificationEngine.cjs',
  'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js',
  'tests/unit/verifyDownload.test.js',
  'tests/integration/stage4WP42BConcurrencyEmulator.cjs'
];

for (const rel of filesToCopy) {
  const src = path.join(srcRoot, rel);
  const dest = path.join(isolatedRoot, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  console.log('Copied to isolated worktree:', rel);
}

// Check git status in isolated worktree
const status = execSync('git status', { cwd: isolatedRoot, encoding: 'utf8' });
console.log('\nGit Status in isolated worktree:\n' + status);
fs.writeFileSync(path.join(srcRoot, 'git_status_isolated_worktree.txt'), status, 'utf8');
