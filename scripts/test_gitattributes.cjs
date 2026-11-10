const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '../..');
const testDir = path.join(rootDir, 'test_gitattributes_repo');
if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
fs.mkdirSync(testDir);

execSync('git init -b main', { cwd: testDir });
execSync('git config core.autocrlf false', { cwd: testDir });
fs.writeFileSync(path.join(testDir, '.gitattributes'), '* -text\n');

// Copy willDataSchema.js from stage3
const f = 'api/_lib/validation/willDataSchema.js';
const src = path.join(rootDir, 'stage3-baseline-verify', f);
const dst = path.join(testDir, f);
fs.mkdirSync(path.dirname(dst), { recursive: true });
fs.copyFileSync(src, dst);

execSync('git add -A', { cwd: testDir });
execSync('git commit -m "test"', { cwd: testDir });

const blobBuf = execSync(`git cat-file -p HEAD:"${f}"`, { cwd: testDir });
const blobSha = crypto.createHash('sha256').update(blobBuf).digest('hex').toUpperCase();
const fileSha = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex').toUpperCase();

console.log('src fileSha:', fileSha);
console.log('git blobSha:', blobSha);
console.log('MATCH:', fileSha === blobSha);

// Now clone from this test repo to another dir and check checked-out file hash
const cloneDir = path.join(rootDir, 'test_gitattributes_clone');
if (fs.existsSync(cloneDir)) fs.rmSync(cloneDir, { recursive: true, force: true });
execSync(`git clone "${testDir}" "${cloneDir}"`);
const clonedSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(cloneDir, f))).digest('hex').toUpperCase();
console.log('cloned fileSha:', clonedSha);
console.log('CLONED MATCH:', fileSha === clonedSha);
