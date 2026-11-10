const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const os = require('os');

const repoRoot = path.resolve(__dirname, '..');
const desktopPath = path.join(os.homedir(), 'OneDrive', 'Desktop');
const outputZip = path.join(desktopPath, 'smartwill-india.zip');
const tempStage = path.join(os.tmpdir(), 'smartwill-india-clean');

console.log('==> Creating clean SmartWill India archive for ChatGPT...');
console.log('    Repo Root   :', repoRoot);
console.log('    Target ZIP  :', outputZip);
console.log('    Temp Stage  :', tempStage);

// Clean up previous temp stage if exists
if (fs.existsSync(tempStage)) {
  fs.rmSync(tempStage, { recursive: true, force: true });
}
fs.mkdirSync(tempStage, { recursive: true });

// Copy function with exclusions
function copyDirRecursive(src, dest, ignoreNames = []) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (ignoreNames.includes(entry.name)) {
      continue;
    }

    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath, ignoreNames);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// 1. Copy Directories
const includeDirs = [
  { name: 'api', ignore: ['node_modules'] },
  { name: 'functions', ignore: ['node_modules'] },
  { name: 'js', ignore: ['node_modules'] },
  { name: 'tests', ignore: ['node_modules'] },
  { name: 'scripts', ignore: ['node_modules'] },
  { name: 'android', ignore: ['.gradle', 'build', '.idea', 'captures'] },
  { name: 'css', ignore: [] },
  { name: 'assets', ignore: [] },
  { name: 'blog', ignore: [] },
  { name: 'marketing', ignore: [] },
  { name: 'server', ignore: [] },
  { name: 'te', ignore: [] }
];

for (const dir of includeDirs) {
  const src = path.join(repoRoot, dir.name);
  const dest = path.join(tempStage, dir.name);
  if (fs.existsSync(src)) {
    console.log(`    Copying directory: ${dir.name}/ (ignoring ${dir.ignore.join(', ') || 'none'})`);
    copyDirRecursive(src, dest, dir.ignore);
  }
}

// 2. Copy Root Files
const rootEntries = fs.readdirSync(repoRoot, { withFileTypes: true });
const includeExplicitFiles = new Set([
  'firestore.rules',
  'firestore.indexes.json',
  'storage.rules',
  'firebase.json',
  '.firebaserc',
  '.gitignore',
  '.vercelignore',
  'package.json',
  'package-lock.json',
  'vercel.json',
  'vitest.config.js',
  'playwright.config.js',
  'capacitor.config.json',
  'robots.txt',
  'sitemap.xml',
  'llms.txt',
  'favicon.ico',
  'favicon.png',
  'og-image.jpg',
  '.env.example',
  'AGENTS.md',
  'GEMINI.md',
  'ALL_PAGES.md',
  'AUDIT_HANDOFF.md',
  'BREACH_RUNBOOK.md',
  'DPDP_PROGRESS.md',
  'SECURITY_AUDIT_REPORT.md',
  'legal_engine_2_1_plan.md',
  'stage1-revision14_1-final8-verification.txt',
  'stage1-revision14_1-final8.patch',
  'stage1-revision14_1-final9.patch',
  'stage1-revision14_1-final9-verification-report.md',
  'stage1-revision14_1-final12.patch',
  'stage1-revision14_1-final12-verification-report.md',
  'stage1-revision14_1-final13.patch',
  'stage1-revision14_1-final13-verification-report.md',
  'stage1-revision14_1-final14.patch',
  'stage1-revision14_1-final14-verification-report.md'
]);

for (const entry of rootEntries) {
  if (entry.isFile()) {
    const isHtml = entry.name.endsWith('.html');
    const isExplicit = includeExplicitFiles.has(entry.name);
    // Strict block on secrets, logs, and old artifacts
    if (entry.name === '.env' || entry.name.endsWith('.log') || entry.name.endsWith('.zip')) {
      continue;
    }

    if (isHtml || isExplicit) {
      console.log(`    Copying root file: ${entry.name}`);
      fs.copyFileSync(path.join(repoRoot, entry.name), path.join(tempStage, entry.name));
    }
  }
}

// 3. Compress using tar.exe
console.log('==> Compressing staged files into zip...');
if (fs.existsSync(outputZip)) {
  fs.unlinkSync(outputZip);
}

// tar -a -c -f outputZip * from tempStage
execSync(`tar -a -c -f "${outputZip}" *`, {
  cwd: tempStage,
  stdio: 'inherit'
});

// Also create a copy in project root if desired
const projectZip = path.join(repoRoot, 'smartwill-india-clean.zip');
if (fs.existsSync(projectZip)) {
  fs.unlinkSync(projectZip);
}
fs.copyFileSync(outputZip, projectZip);

// Copy to Downloads folder
const downloadsPath = path.join(os.homedir(), 'Downloads');
const downloadsZip = path.join(downloadsPath, 'smartwill-india.zip');
try {
  fs.copyFileSync(outputZip, downloadsZip);
  console.log(`    Copied to Downloads: ${downloadsZip}`);
} catch (e) {
  console.warn(`    Could not copy to Downloads: ${e.message}`);
}

// Clean up temp stage
fs.rmSync(tempStage, { recursive: true, force: true });

const stat = fs.statSync(outputZip);
console.log(`==> SUCCESS: Archive created!`);
console.log(`    Location: ${outputZip}`);
console.log(`    Size    : ${(stat.size / (1024 * 1024)).toFixed(2)} MB (${stat.size.toLocaleString()} bytes)`);
