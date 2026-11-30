#!/usr/bin/env node
/**
 * build-dist.cjs
 * SmartWill India — Cross-platform dist/ assembler (works on Windows + Linux/Vercel)
 */

const fs   = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

// Helper: recursive copy
function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const child of fs.readdirSync(src)) {
      copyRecursive(path.join(src, child), path.join(dest, child));
    }
  } else {
    fs.copyFileSync(src, dest);
  }
}

// 3d. Safe JS cleanup and minification helper (HEAD verbatim restoration)
function optimizeJs(dir, distRoot = dist) {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    const full = path.join(dir, f);
    if (fs.statSync(full).isDirectory()) {
      optimizeJs(full, distRoot);
    } else if (f.endsWith('.js') && !f.endsWith('.min.js')) {
      const raw = fs.readFileSync(full, 'utf8');
      const opt = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^[ \t]*\/\/.*$/gm, '')
        .replace(/^[ \t]+/gm, '')
        .replace(/\n\s*\n/g, '\n')
        .trim();
      fs.writeFileSync(full, opt, 'utf8');
      console.log('    Optimized JS:', path.relative(distRoot, full), `(-${raw.length - opt.length} bytes)`);
    }
  }
}

// 4. Safety check helper — never copy server/config files into dist (HEAD verbatim restoration)
function cleanForbiddenItems(distDir = dist) {
  const forbidden = [
    'node_modules',
    '.git',
    'android',
    'ios',
    'api',
    'scripts',
    '.vercel',
    'capacitor.config.json',
    'package.json',
    'package-lock.json',
    'vercel.json',
    'firestore.rules'
  ];
  const removed = [];
  for (const item of forbidden) {
    const p = path.join(distDir, item);
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
      removed.push(item);
      console.log('    Removed forbidden item:', item);
    }
  }
  return removed;
}

/**
 * Remove server-only certified Will PDF renderer modules from dist/js/services/
 * so browser clients cannot import or execute unpaid final-PDF rendering locally.
 */
function cleanServerOnlyRenderers(distDir = dist) {
  const serverRenderers = [
    path.join('js', 'services', 'pdfEnglish.js'),
    path.join('js', 'services', 'pdfGoaSection333.js'),
    path.join('js', 'services', 'pdfLayoutEngine.js')
  ];
  const removed = [];
  for (const relPath of serverRenderers) {
    const fullPath = path.join(distDir, relPath);
    if (fs.existsSync(fullPath)) {
      fs.rmSync(fullPath, { recursive: true, force: true });
      removed.push(relPath);
      console.log('    Removed server-only PDF renderer from dist:', relPath);
    }
    if (fs.existsSync(fullPath)) {
      throw new Error(`ERR_CLIENT_RENDERER_LEAK: Failed to exclude server renderer '${relPath}' from dist.`);
    }
  }
  return removed;
}

// 4c. Preview & Local Dev Build-Time Public Firebase Config Generation (Option A - Decoupled Path)
function generatePublicFirebaseConfig({
  env = process.env,
  distDir = dist,
  fsModule = fs,
  pathModule = path
} = {}) {
  // Strict environment precedence: explicit VERCEL_ENV takes precedence over NODE_ENV
  let isPreview = false;
  let isProd = false;
  let isDev = false;

  if (env.VERCEL_ENV) {
    if (env.VERCEL_ENV === 'production') {
      isProd = true;
    } else if (env.VERCEL_ENV === 'preview') {
      isPreview = true;
    } else if (env.VERCEL_ENV === 'development') {
      isDev = true;
    } else {
      // Any unknown VERCEL_ENV fails closed to production isolation
      isProd = true;
    }
  } else {
    // When VERCEL_ENV is absent, fallback to NODE_ENV
    if (env.NODE_ENV === 'production') {
      isProd = true;
    } else {
      // Defaults to local development for development, test, or unset
      isDev = true;
    }
  }
  const branch = (env.VERCEL_GIT_COMMIT_REF || '').trim();
  const approvedBranch = 'feature/wp44-preview-download-integration';
  const stagingDir = pathModule.join(distDir, '_staging_config');
  const targetFile = pathModule.join(stagingDir, 'public-firebase-config');
  const tempFile = pathModule.join(stagingDir, `.public-firebase-config.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);

  // 1. Production isolation check
  if (isProd) {
    if (fsModule.existsSync(stagingDir)) {
      throw new Error('ERR_PROD_LEAK: Staging config directory must never exist in production dist!');
    }
    const publicLeak = pathModule.join(distDir, 'api', 'public-firebase-config');
    if (fsModule.existsSync(publicLeak) || fsModule.existsSync(publicLeak + '.json')) {
      throw new Error('ERR_PROD_LEAK: Staging public config must never exist in production dist!');
    }
    console.log('    [ISOLATION] Verified staging config is absent in production build.');
    return { skipped: true, reason: 'production' };
  }

  // 2. Local Development support
  if (isDev && !isPreview) {
    if (!env.FIREBASE_DEV_WEB_CONFIG) {
      console.log('    [INFO] Local development build: FIREBASE_DEV_WEB_CONFIG not provided; skipping build-time static config.');
      return { skipped: true, reason: 'dev_config_missing' };
    }

    let devParsed;
    try {
      devParsed = typeof env.FIREBASE_DEV_WEB_CONFIG === 'string'
        ? JSON.parse(env.FIREBASE_DEV_WEB_CONFIG)
        : env.FIREBASE_DEV_WEB_CONFIG;
    } catch (e) {
      throw new Error(`ERR_MALFORMED_JSON: FIREBASE_DEV_WEB_CONFIG is not valid JSON: ${e.message}`);
    }

    if (!devParsed || typeof devParsed !== 'object' || Array.isArray(devParsed)) {
      throw new Error('ERR_CONFIG_VALIDATION: FIREBASE_DEV_WEB_CONFIG must be a valid JSON object.');
    }

    const requiredKeys = ['apiKey', 'authDomain', 'projectId', 'appId', 'messagingSenderId'];
    for (const key of requiredKeys) {
      if (typeof devParsed[key] !== 'string' || !devParsed[key].trim()) {
        throw new Error(`ERR_CONFIG_VALIDATION: Missing or empty required field '${key}' in FIREBASE_DEV_WEB_CONFIG.`);
      }
    }

    if (devParsed.projectId === 'smartwill-india') {
      throw new Error('ERR_ENV_ISOLATION_VIOLATION: Production Firebase project is strictly forbidden in local development.');
    }
    if (devParsed.authDomain === 'smartwill-india.firebaseapp.com') {
      throw new Error('ERR_ENV_ISOLATION_VIOLATION: Production authDomain is strictly forbidden in local development.');
    }

    const devPayload = {
      apiKey: devParsed.apiKey.trim(),
      authDomain: devParsed.authDomain.trim(),
      projectId: devParsed.projectId.trim(),
      appId: devParsed.appId.trim(),
      messagingSenderId: devParsed.messagingSenderId.trim()
    };
    if (devParsed.storageBucket && typeof devParsed.storageBucket === 'string' && devParsed.storageBucket.trim()) {
      devPayload.storageBucket = devParsed.storageBucket.trim();
    }
    if (devParsed.measurementId && typeof devParsed.measurementId === 'string' && devParsed.measurementId.trim()) {
      devPayload.measurementId = devParsed.measurementId.trim();
    }

    if (!fsModule.existsSync(stagingDir)) {
      fsModule.mkdirSync(stagingDir, { recursive: true });
    }

    try {
      fsModule.writeFileSync(tempFile, JSON.stringify(devPayload, null, 2), 'utf8');
      fsModule.renameSync(tempFile, targetFile);
      console.log('    [EMITTED] dist/_staging_config/public-firebase-config generated successfully for local development.');
      return { success: true, targetFile, env: 'development' };
    } catch (err) {
      if (fsModule.existsSync(tempFile)) {
        try { fsModule.unlinkSync(tempFile); } catch (_) {}
      }
      if (fsModule.existsSync(targetFile)) {
        try { fsModule.unlinkSync(targetFile); } catch (_) {}
      }
      throw err;
    }
  }

  // 3. Branch authorization check (Conditional skip for innocent branches)
  if (!isPreview || branch !== approvedBranch) {
    console.log('    [INFO] Branch is not authorized for staging public config. Skipping emission.');
    return { skipped: true, reason: 'unauthorized_branch' };
  }

  // 4. Authorized Preview Branch: Must have valid FIREBASE_WEB_CONFIG
  try {
    if (!env.FIREBASE_WEB_CONFIG) {
      throw new Error('ERR_STAGING_CONFIG_MISSING: FIREBASE_WEB_CONFIG is missing in authorized Preview environment.');
    }

    let parsed;
    try {
      parsed = typeof env.FIREBASE_WEB_CONFIG === 'string'
        ? JSON.parse(env.FIREBASE_WEB_CONFIG)
        : env.FIREBASE_WEB_CONFIG;
    } catch (e) {
      throw new Error(`ERR_MALFORMED_JSON: FIREBASE_WEB_CONFIG is not valid JSON: ${e.message}`);
    }

    // Strict validation of mandatory fields
    const requiredKeys = ['apiKey', 'authDomain', 'projectId', 'appId', 'messagingSenderId'];
    for (const key of requiredKeys) {
      if (!parsed || typeof parsed[key] !== 'string' || !parsed[key].trim()) {
        throw new Error(`ERR_CONFIG_VALIDATION: Missing or empty required field '${key}'.`);
      }
    }

    const expectedProjectId = 'smartwill-india-staging-65a7f';
    const expectedAuthDomain = 'smartwill-india-staging-65a7f.firebaseapp.com';

    if (parsed.projectId !== expectedProjectId || parsed.authDomain !== expectedAuthDomain) {
      throw new Error('ERR_ENV_ISOLATION_VIOLATION: FIREBASE_WEB_CONFIG does not target the approved staging project.');
    }

    // Allowlisted copy (Strict zero-secret guarantee)
    const publicPayload = {
      apiKey: parsed.apiKey.trim(),
      authDomain: parsed.authDomain.trim(),
      projectId: parsed.projectId.trim(),
      appId: parsed.appId.trim(),
      messagingSenderId: parsed.messagingSenderId.trim()
    };
    if (parsed.storageBucket && typeof parsed.storageBucket === 'string' && parsed.storageBucket.trim()) {
      publicPayload.storageBucket = parsed.storageBucket.trim();
    }
    if (parsed.measurementId && typeof parsed.measurementId === 'string' && parsed.measurementId.trim()) {
      publicPayload.measurementId = parsed.measurementId.trim();
    }

    // Ensure internal staging directory exists
    if (!fsModule.existsSync(stagingDir)) {
      fsModule.mkdirSync(stagingDir, { recursive: true });
    }

    // ATOMIC WRITE: Write to temp file first
    fsModule.writeFileSync(tempFile, JSON.stringify(publicPayload, null, 2), 'utf8');

    // Atomic rename to final target
    fsModule.renameSync(tempFile, targetFile);
    console.log('    [EMITTED] dist/_staging_config/public-firebase-config generated successfully.');
    return { success: true, targetFile, env: 'staging' };
  } catch (err) {
    // CLEANUP ON ERROR: Ensure no partial/tmp file remains
    if (fsModule.existsSync(tempFile)) {
      try { fsModule.unlinkSync(tempFile); } catch (_) {}
    }
    if (fsModule.existsSync(targetFile)) {
      try { fsModule.unlinkSync(targetFile); } catch (_) {}
    }
    throw err;
  }
}

// 5. File count helper
function countFiles(dir) {
  let count = 0;
  for (const f of fs.readdirSync(dir)) {
    const full = path.join(dir, f);
    count += fs.statSync(full).isDirectory() ? countFiles(full) : 1;
  }
  return count;
}

// 6. Main build execution function
function runBuild() {
  console.log('==> SmartWill India dist build starting...');
  console.log('    Root :', root);
  console.log('    Dist :', dist);

  // 1. Clean and recreate dist/
  if (fs.existsSync(dist)) {
    console.log('==> Removing old dist/...');
    fs.rmSync(dist, { recursive: true, force: true });
  }
  fs.mkdirSync(dist, { recursive: true });

  // 2. Copy HTML pages
  const htmlFiles = fs.readdirSync(root).filter(f => f.endsWith('.html'));
  for (const f of htmlFiles) {
    const src = path.join(root, f);
    fs.copyFileSync(src, path.join(dist, f));
    console.log('    Copied', f);
  }

  // 3. Copy asset folders
  const folders = ['css', 'js', 'assets', 'blog', 'te'];
  for (const folder of folders) {
    const src = path.join(root, folder);
    if (fs.existsSync(src)) {
      copyRecursive(src, path.join(dist, folder));
      console.log('    Copied', folder + '/');
    }
  }

  // 3b. Copy root static files (SEO, OG image, AI LLM standard, Favicons)
  const staticFiles = ['sitemap.xml', 'robots.txt', 'og-image.jpg', 'llms.txt', 'favicon.ico', 'favicon.png'];
  for (const f of staticFiles) {
    const src = path.join(root, f);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dist, f));
      console.log('    Copied', f);
    }
  }

  // 3c. Safe CSS minification in dist/ (strips comments, spaces, and delimiters)
  const distCssDir = path.join(dist, 'css');
  if (fs.existsSync(distCssDir)) {
    for (const f of fs.readdirSync(distCssDir)) {
      if (f.endsWith('.css')) {
        const filePath = path.join(distCssDir, f);
        const raw = fs.readFileSync(filePath, 'utf8');
        const optimized = raw
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\s+/g, ' ')
          .replace(/\s*([\{\}\:\;\,])\s*/g, '$1')
          .replace(/\;(?=\})/g, '')
          .trim();
        fs.writeFileSync(filePath, optimized, 'utf8');
        console.log('    Optimized CSS:', f, `(-${raw.length - optimized.length} bytes)`);
      }
    }
  }

  // 3d. Safe JS cleanup and minification in dist/
  const distJsDir = path.join(dist, 'js');
  optimizeJs(distJsDir, dist);

  // 4. Safety check — never copy server/config files into dist (HEAD verbatim restoration)
  cleanForbiddenItems(dist);
  cleanServerOnlyRenderers(dist);

  // 4b. Clean up legacy unused images
  const legacyJpgs = [
    'hero-will-mockup.jpg',
    'logo.jpg',
    'logo-dark.jpg',
    'logo-light.jpg',
    'linkedin-banner.jpg'
  ];
  for (const f of legacyJpgs) {
    const p = path.join(dist, 'assets', f);
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      console.log('    Removed unused legacy image:', f);
    }
  }

  // 4c. Preview / Dev Build-Time Public Firebase Config Generation
  generatePublicFirebaseConfig({ env: process.env, distDir: dist, fsModule: fs, pathModule: path });

  // 5. Report
  const fileCount = countFiles(dist);
  console.log('');
  console.log(`==> dist/ build complete! (${fileCount} files)`);
  console.log('    Path:', dist);
  return fileCount;
}

// 7. Entrypoint guard: Only run build when executed directly
const isDirectExecution = Boolean(
  require.main === module ||
  (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename))
);

if (isDirectExecution) {
  try {
    runBuild();
  } catch (err) {
    console.error('[ERROR] Build failed:', err.message);
    process.exit(1);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    generatePublicFirebaseConfig,
    runBuild,
    countFiles,
    optimizeJs,
    cleanForbiddenItems,
    cleanServerOnlyRenderers
  };
}
