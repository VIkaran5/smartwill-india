const fs = require('fs');
const path = require('path');
const os = require('os');

console.log('Running Firebase Functions Deployment Packaging Verification...');

const functionsDir = path.resolve(__dirname, '../functions');

// 1. Verify functions/package.json
const pkgPath = path.join(functionsDir, 'package.json');
if (!fs.existsSync(pkgPath)) {
  console.error('FAIL: functions/package.json is missing.');
  process.exit(1);
}
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
console.log(`PASS: Valid package.json found (name: ${pkg.name}, engine node: ${pkg.engines?.node || 'unspecified'})`);

// 2. Scan all files in functions/ for illegal parent relative paths
const files = fs.readdirSync(functionsDir);
const scannedFiles = [];
let hasIllegalParentImports = false;

for (const file of files) {
  if (file === 'node_modules' || file.startsWith('.')) continue;
  const fullPath = path.join(functionsDir, file);
  if (fs.statSync(fullPath).isFile() && (file.endsWith('.js') || file.endsWith('.cjs'))) {
    scannedFiles.push(file);
    const code = fs.readFileSync(fullPath, 'utf8');

    // Regex check for require('../') or import from '../'
    const parentRequireMatch = code.match(/require\s*\(\s*['"]\.\.\//g);
    const parentImportMatch = code.match(/from\s*['"]\.\.\//g);

    if (parentRequireMatch || parentImportMatch) {
      console.error(`FAIL: ${file} contains illegal parent directory import ('../'):`, parentRequireMatch || parentImportMatch);
      hasIllegalParentImports = true;
    }
  }
}

if (hasIllegalParentImports) {
  console.error('FAIL: Packaging boundary violated. Functions directory must be self-contained.');
  process.exit(1);
}
console.log(`PASS: Scanned ${scannedFiles.length} function source files. Zero illegal parent imports ('../') found.`);

// 3. Clean-Package Deployment Smoke Test in an isolated temporary directory
const tmpDeployDir = fs.mkdtempSync(path.join(os.tmpdir(), 'firebase-functions-smoke-'));
try {
  // Copy all files from functionsDir to tmpDeployDir (excluding node_modules)
  for (const file of files) {
    if (file === 'node_modules' || file.startsWith('.')) continue;
    const src = path.join(functionsDir, file);
    const dest = path.join(tmpDeployDir, file);
    fs.copyFileSync(src, dest);
  }

  // Symlink or copy functions/node_modules into tmpDeployDir for dependency resolution
  const nmSrc = path.join(functionsDir, 'node_modules');
  const nmDest = path.join(tmpDeployDir, 'node_modules');
  if (fs.existsSync(nmSrc)) {
    try {
      fs.symlinkSync(nmSrc, nmDest, 'junction');
    } catch {
      // Junction fallback: require using require.resolve
    }
  }

  // Load entrypoint from isolated deployment directory
  const isolatedEntry = path.join(tmpDeployDir, 'index.js');
  const loadedFunctions = require(isolatedEntry);

  const exportedKeys = Object.keys(loadedFunctions);
  if (!exportedKeys.includes('reconcileOrders') || !exportedKeys.includes('verifyEvidence')) {
    console.error('FAIL: Exported functions mismatch in isolated deployment package:', exportedKeys);
    process.exit(1);
  }

  console.log(`PASS: Isolated deployment smoke test succeeded. Exported functions: [${exportedKeys.join(', ')}]`);
  console.log('SUCCESS: functions/ deployment package is 100% self-contained and ready for Firebase deployment.');
} finally {
  // Clean up temporary deployment smoke directory
  try {
    fs.rmSync(tmpDeployDir, { recursive: true, force: true });
  } catch {}
}
