const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const srcRoot = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-india';
const isolatedRoot = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-wp42b-isolated';

// 1. In isolated worktree, mark intent to add for untracked files
execSync('git add -N api/evaluate-legal.js tests/integration/stage4WP42BConcurrencyEmulator.cjs tests/unit/stage4WP42BAuthoritativeEvaluation.test.js', { cwd: isolatedRoot });

// 2. Generate git status from isolated worktree
const isolatedStatus = execSync('git status', { cwd: isolatedRoot, encoding: 'utf8' });
fs.writeFileSync(path.join(srcRoot, 'git_status_isolated_worktree.txt'), isolatedStatus, 'utf8');

// 3. Generate clean patch from isolated worktree
const isolatedDiff = execSync('git diff', { cwd: isolatedRoot, encoding: 'utf8' });
const cleanPatch = isolatedDiff.replace(/\r?\n/g, '\n');
const patchPath = path.join(srcRoot, 'stage4_wp42b_only.patch');
fs.writeFileSync(patchPath, cleanPatch, 'utf8');

const patchBuf = fs.readFileSync(patchPath);
const patchSha = crypto.createHash('sha256').update(patchBuf).digest('hex').toUpperCase();

console.log('Isolated worktree git status:');
console.log(isolatedStatus);
console.log(`Generated isolated patch at ${patchPath} (${patchBuf.length} bytes, SHA-256: ${patchSha})`);
