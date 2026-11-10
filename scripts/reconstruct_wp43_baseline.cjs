const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '../..');
const repoRoot = path.join(rootDir, 'smartwill-india');
const baselineDir = path.join(rootDir, 'smartwill-wp43-baseline');
const stage3Dir = path.join(rootDir, 'stage3-baseline-verify');

console.log('=== Step 1: Reconstructing Clean Stage 4 WP4.3 Certified Baseline ===');

if (fs.existsSync(baselineDir)) {
  fs.rmSync(baselineDir, { recursive: true, force: true });
}
fs.mkdirSync(baselineDir, { recursive: true });

// Copy all tracked project directories and files from smartwill-india to baselineDir
const filesToCopy = [
  '.gitignore', 'api', 'functions', 'js', 'server', 'tests', 'scripts',
  'package.json', 'package-lock.json', 'vitest.config.js',
  'firebase.json', 'firestore.rules', 'storage.rules',
  '.firebaserc', 'capacitor.config.json', 'index.html', 'app.html', 'pay.html'
];

for (const item of filesToCopy) {
  const src = path.join(repoRoot, item);
  const dst = path.join(baselineDir, item);
  if (fs.existsSync(src)) {
    fs.cpSync(src, dst, { recursive: true });
  }
}

// Symlink node_modules
const nodeModulesSrc = path.join(repoRoot, 'node_modules');
const nodeModulesDst = path.join(baselineDir, 'node_modules');
if (!fs.existsSync(nodeModulesDst) && fs.existsSync(nodeModulesSrc)) {
  try {
    fs.symlinkSync(nodeModulesSrc, nodeModulesDst, 'junction');
    console.log('Linked node_modules via junction.');
  } catch (e) {}
}

// 1. Restore api/verify-download.js to Stage 3 / WP4.3 state
fs.copyFileSync(path.join(stage3Dir, 'api/verify-download.js'), path.join(baselineDir, 'api/verify-download.js'));

// 2. Restore tests/unit/verifyDownload.test.js to Stage 3 / WP4.3 state
fs.copyFileSync(path.join(stage3Dir, 'tests/unit/verifyDownload.test.js'), path.join(baselineDir, 'tests/unit/verifyDownload.test.js'));

// 3. Remove WP4.2-B added test files from baseline
const test1 = path.join(baselineDir, 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js');
const test2 = path.join(baselineDir, 'tests/integration/stage4WP42BConcurrencyEmulator.cjs');
if (fs.existsSync(test1)) fs.rmSync(test1);
if (fs.existsSync(test2)) fs.rmSync(test2);

// 4. Restore functions/evidenceVerificationEngine.cjs to WP4.3 state
const evePath = path.join(baselineDir, 'functions/evidenceVerificationEngine.cjs');
let eve = fs.readFileSync(evePath, 'utf8').replace(/\r\n/g, '\n');

const eveTarget1 = `    fields.push(claims.snapshotHash, claims.jti, 'true', claims.orderId.trim());
    if (claims.evaluationId !== undefined && claims.evaluationId !== null) {
      if (typeof claims.evaluationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(claims.evaluationId.trim())) {
        throw new Error('ERR_INVALID_EVALUATION_ID');
      }
      fields.push(claims.evaluationId.trim());
    }
  }`;

const eveRepl1 = `    fields.push(claims.snapshotHash, claims.jti, 'true', claims.orderId.trim());
  }`;

if (!eve.includes(eveTarget1)) throw new Error('Target 1 not found in evidenceVerificationEngine.cjs');
eve = eve.replace(eveTarget1, eveRepl1);

const eveTarget2 = `async function issuePdfIssuanceToken({ auth, willId, orderId, db, snapshotHash, canGenerateWill, evaluationId } = {}) {
  const uid = typeof auth?.uid === 'string' ? auth.uid.trim() : '';
  const cleanWillId = String(willId || '').trim();
  const cleanOrderId = typeof orderId === 'string' && orderId.trim() ? orderId.trim() : '';
  if (!uid || !cleanWillId || !/^[A-Za-z0-9_-]{1,128}$/.test(cleanOrderId) ||
      canGenerateWill !== true ||
      typeof snapshotHash !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotHash) ||
      (evaluationId !== undefined && evaluationId !== null && (typeof evaluationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(evaluationId.trim())))) {
    throw new Error('ERR_INVALID_PDF_ISSUANCE_REQUEST');
  }
  if (!db || typeof db.collection !== 'function') throw new Error('ERR_DB_REQUIRED');
  const willDoc = await db.collection('wills').doc(cleanWillId).get();
  if (!willDoc || !willDoc.exists) throw new Error('ERR_WILL_NOT_FOUND');
  const willData = willDoc.data() || {};
  if (willData.userId !== uid) throw new Error('ERR_FORBIDDEN_WILL_ACCESS');

  const now = Date.now();
  const claims = {
    version: 2,
    userId: uid,
    willId: cleanWillId,
    purpose: 'PDF_ISSUANCE',
    issuedAt: now,
    expiresAt: now + 15 * 60 * 1000,
    snapshotHash,
    jti: crypto.randomUUID(),
    canGenerateWill: true,
    orderId: cleanOrderId,
    ...(evaluationId ? { evaluationId: evaluationId.trim() } : {})
  };`;

const eveRepl2 = `async function issuePdfIssuanceToken({ auth, willId, orderId, db, snapshotHash, canGenerateWill } = {}) {
  const uid = typeof auth?.uid === 'string' ? auth.uid.trim() : '';
  const cleanWillId = String(willId || '').trim();
  const cleanOrderId = typeof orderId === 'string' && orderId.trim() ? orderId.trim() : '';
  if (!uid || !cleanWillId || !/^[A-Za-z0-9_-]{1,128}$/.test(cleanOrderId) ||
      canGenerateWill !== true ||
      typeof snapshotHash !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotHash)) {
    throw new Error('ERR_INVALID_PDF_ISSUANCE_REQUEST');
  }
  if (!db || typeof db.collection !== 'function') throw new Error('ERR_DB_REQUIRED');
  const willDoc = await db.collection('wills').doc(cleanWillId).get();
  if (!willDoc || !willDoc.exists) throw new Error('ERR_WILL_NOT_FOUND');
  const willData = willDoc.data() || {};
  if (willData.userId !== uid) throw new Error('ERR_FORBIDDEN_WILL_ACCESS');

  const now = Date.now();
  const claims = {
    version: 2,
    userId: uid,
    willId: cleanWillId,
    purpose: 'PDF_ISSUANCE',
    issuedAt: now,
    expiresAt: now + 15 * 60 * 1000,
    snapshotHash,
    jti: crypto.randomUUID(),
    canGenerateWill: true,
    orderId: cleanOrderId
  };`;

if (!eve.includes(eveTarget2)) throw new Error('Target 2 not found in evidenceVerificationEngine.cjs');
eve = eve.replace(eveTarget2, eveRepl2);

const eveOrigCheck = `    (isPdfIssuance && (claims.canGenerateWill !== true ||
      typeof claims.snapshotHash !== 'string' || !/^[a-f0-9]{64}$/.test(claims.snapshotHash) ||
      typeof claims.jti !== 'string' || !/^[a-f0-9-]{36}$/i.test(claims.jti) ||
      (claims.evaluationId !== undefined && claims.evaluationId !== null && (typeof claims.evaluationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(claims.evaluationId))))) ||`;

const eveOrigCheckRepl = `    (isPdfIssuance && (claims.canGenerateWill !== true ||
      typeof claims.snapshotHash !== 'string' || !/^[a-f0-9]{64}$/.test(claims.snapshotHash) ||
      typeof claims.jti !== 'string' || !/^[a-f0-9-]{36}$/i.test(claims.jti))) ||`;

if (!eve.includes(eveOrigCheck)) throw new Error('Target 3 not found in evidenceVerificationEngine.cjs');
eve = eve.replace(eveOrigCheck, eveOrigCheckRepl);

fs.writeFileSync(evePath, eve, 'utf8');
console.log('Restored functions/evidenceVerificationEngine.cjs to WP4.3 state.');

// 5. Restore api/evaluate-legal.js to WP4.3 state
const evalPath = path.join(baselineDir, 'api/evaluate-legal.js');
let evalContent = fs.readFileSync(evalPath, 'utf8').replace(/\r\n/g, '\n');

const evalBlockTarget = `      // 14. Immutable Authoritative Evaluation Persistence (WP4.2-B)
      const evaluationId = 'eval_' + crypto.randomUUID();
      const evaluationRecord = {
        evaluationId,
        userId: auth.uid,
        willId: cleanWillId,
        snapshotHash,
        isProvisional,
        canGenerateWill,
        orderId: cleanOrderId || null,
        jurisdiction: {
          status: jurisdiction.status,
          statutoryClause: jurisdiction.statutoryClause,
          applicableAct: jurisdiction.applicableAct,
          canGenerateWill: jurisdiction.canGenerateWill
        },
        personalLaw: {
          regime: personalLaw.regime,
          governingAct: personalLaw.governingAct,
          requiresLegalReview: Boolean(personalLaw.requiresLegalReview)
        },
        inheritanceCalculation: inheritanceCalculation || null,
        audit: {
          isExecutionReady: audit.isExecutionReady === true &&
            !collationDeclarationIncomplete && !inheritanceRequiresCounsel && effectiveAuditBlockers.length === 0,
          blockers: effectiveAuditBlockers,
          warnings: effectiveAuditWarnings,
          draftReadinessIndex: audit.draftReadinessIndex
        },
        createdAt: new Date().toISOString()
      };

      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
        console.error('[Evaluation Persistence Blocked] Database unavailable to persist evaluation record');
        return res.status(500).json({
          success: false,
          error: 'ERR_EVALUATION_PERSISTENCE_FAILED',
          message: 'Database unavailable to persist authoritative evaluation record.'
        });
      }

      try {
        const willDocRef = effectiveDb.collection('wills').doc(cleanWillId);
        if (typeof willDocRef.collection !== 'function') {
          throw new Error('Firestore subcollection method unavailable on will reference');
        }
        await willDocRef.collection('evaluations').doc(evaluationId).set(evaluationRecord);
      } catch (evalPersistError) {
        console.error('[Evaluation Persistence Failed]', evalPersistError.message);
        return res.status(500).json({
          success: false,
          error: 'ERR_EVALUATION_PERSISTENCE_FAILED',
          message: 'Failed to persist authoritative evaluation record: ' + evalPersistError.message
        });
      }

      const pdfIssuanceToken = canGenerateWill === true && isVerifiedPaidOrderForWill
        ? await issuePdfIssuanceToken({
            auth,
            willId: cleanWillId,
            orderId: cleanOrderId,
            db: effectiveDb,
            snapshotHash,
            canGenerateWill,
            evaluationId
          })
        : null;

      // 15. Return Authoritative Response Bound to Exact Evaluated Snapshot
      return res.status(200).json({
        success: true,
        willId: cleanWillId,
        evaluationId,
        isProvisional,
        provisionalNotice: isProvisional ? provisionalNotice : null,
        canGenerateWill,
        ...(collationDeclarationIncomplete ? { blockerCode: 'ERR_INCOMPLETE_COLLATION_DECLARATION' } : {}),
        snapshotHash,
        pdfIssuanceToken,
        inheritanceCalculation,
        evaluatedWillData: {
          ...effectiveWillData,
          personal: effectivePersonalData,
          snapshotHash,
          evaluationId,
          authoritativeCalculation: inheritanceCalculation,
          authenticatedServerContext: legalEvaluationContext
        },`;

const evalBlockRepl = `      const pdfIssuanceToken = canGenerateWill === true && isVerifiedPaidOrderForWill
        ? await issuePdfIssuanceToken({
            auth,
            willId: cleanWillId,
            orderId: cleanOrderId,
            db: effectiveDb,
            snapshotHash,
            canGenerateWill
          })
        : null;

      // 15. Return Authoritative Response Bound to Exact Evaluated Snapshot
      return res.status(200).json({
        success: true,
        willId: cleanWillId,
        isProvisional,
        provisionalNotice: isProvisional ? provisionalNotice : null,
        canGenerateWill,
        ...(collationDeclarationIncomplete ? { blockerCode: 'ERR_INCOMPLETE_COLLATION_DECLARATION' } : {}),
        snapshotHash,
        pdfIssuanceToken,
        inheritanceCalculation,
        evaluatedWillData: {
          ...effectiveWillData,
          personal: effectivePersonalData,
          snapshotHash,
          authoritativeCalculation: inheritanceCalculation,
          authenticatedServerContext: legalEvaluationContext
        },`;

if (!evalContent.includes(evalBlockTarget)) throw new Error('Target not found in evaluate-legal.js');
evalContent = evalContent.replace(evalBlockTarget, evalBlockRepl);
fs.writeFileSync(evalPath, evalContent, 'utf8');
console.log('Restored api/evaluate-legal.js to WP4.3 state.');

// 6. Initialize Git in baselineDir and create commit
console.log('Initializing git repository at ' + baselineDir);
execSync('git init -b main', { cwd: baselineDir, stdio: 'ignore' });
execSync('git config user.name "SmartWill Engineer"', { cwd: baselineDir, stdio: 'ignore' });
execSync('git config user.email "engineer@smartwill.in"', { cwd: baselineDir, stdio: 'ignore' });
execSync('git add -A', { cwd: baselineDir, stdio: 'ignore' });
execSync('git commit -m "chore: certified Stage 4 WP4.3 integration baseline"', { cwd: baselineDir, stdio: 'ignore' });

const baselineSha = execSync('git rev-parse HEAD', { cwd: baselineDir, encoding: 'utf8' }).trim();
console.log(`\n======================================================`);
console.log(`WP4.3 Certified Baseline Commit SHA: ${baselineSha}`);
console.log(`======================================================\n`);

// 7. Verify WP4.3 tests in baseline:
console.log('Verifying WP4.3 tests pass in this baseline...');
const wp43Test = execSync('npx vitest run tests/unit/stage4StatutoryIsolation.test.js', { cwd: baselineDir, encoding: 'utf8' });
console.log('WP4.3 isolated test result in baseline:\n' + wp43Test.split('\n').filter(l => l.includes('Test Files') || l.includes('Tests')).join('\n'));

// 8. Create feature branch and apply WP4.2-B changes
console.log('\nCreating branch feature/wp42b-authoritative-evaluation...');
execSync('git checkout -b feature/wp42b-authoritative-evaluation', { cwd: baselineDir, stdio: 'ignore' });

console.log('Applying WP4.2-B changes to feature branch...');
fs.copyFileSync(path.join(repoRoot, 'api/evaluate-legal.js'), path.join(baselineDir, 'api/evaluate-legal.js'));
fs.copyFileSync(path.join(repoRoot, 'functions/evidenceVerificationEngine.cjs'), path.join(baselineDir, 'functions/evidenceVerificationEngine.cjs'));
fs.copyFileSync(path.join(repoRoot, 'api/verify-download.js'), path.join(baselineDir, 'api/verify-download.js'));
fs.copyFileSync(path.join(repoRoot, 'tests/unit/verifyDownload.test.js'), path.join(baselineDir, 'tests/unit/verifyDownload.test.js'));
fs.copyFileSync(path.join(repoRoot, 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js'), path.join(baselineDir, 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js'));
fs.copyFileSync(path.join(repoRoot, 'tests/integration/stage4WP42BConcurrencyEmulator.cjs'), path.join(baselineDir, 'tests/integration/stage4WP42BConcurrencyEmulator.cjs'));

// Intent-to-add for untracked files
execSync('git add -N tests/unit/stage4WP42BAuthoritativeEvaluation.test.js tests/integration/stage4WP42BConcurrencyEmulator.cjs', { cwd: baselineDir, stdio: 'ignore' });

const gitStatus = execSync('git status --short', { cwd: baselineDir, encoding: 'utf8' });
console.log('\nGit status on feature/wp42b-authoritative-evaluation (relative to WP4.3 baseline):');
console.log(gitStatus);

// Generate diff against WP4.3 baseline
const diffOutput = execSync('git diff main', { cwd: baselineDir, encoding: 'utf8', maxBuffer: 15 * 1024 * 1024 });
const cleanPatch = diffOutput.replace(/\r?\n/g, '\n');
const patchPath = path.join(repoRoot, 'stage4_wp42b_against_wp43_baseline.patch');
fs.writeFileSync(patchPath, cleanPatch, 'utf8');

const patchStat = execSync(`git apply --stat "${patchPath}"`, { cwd: repoRoot, encoding: 'utf8' });
console.log('\nDiff statistics of WP4.2-B directly against WP4.3 certified baseline:');
console.log(patchStat);

const patchSha = crypto.createHash('sha256').update(fs.readFileSync(patchPath)).digest('hex').toUpperCase();
console.log(`Patch SHA-256: ${patchSha}`);
console.log(`Patch Size: ${fs.readFileSync(patchPath).length} bytes`);
