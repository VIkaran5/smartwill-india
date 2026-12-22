#!/usr/bin/env node
'use strict';

/**
 * SmartWill India — Stage 4 WP4.2-B Live Firestore Emulator Concurrency & Atomic Rollback Test
 *
 * Verifies against the REAL Google Cloud Firestore Emulator:
 * 1. Concurrent issuance authorizations with identical token/JTI: exactly one succeeds (HTTP 200),
 *    exactly one fails closed with HTTP 409 ERR_TOKEN_ALREADY_CONSUMED due to real transaction contention.
 * 2. Exactly one issuance document is written to wills/{willId}/issuances/{jti}.
 * 3. Exactly one audit log is recorded for the issuance event.
 * 4. Sequential replay against the real Firestore Emulator returns HTTP 409 ERR_TOKEN_ALREADY_CONSUMED.
 * 5. Atomic Rollback in real Firestore Emulator: when the audit write fails due to collision/rejection,
 *    the entire Firestore transaction is aborted by the Emulator, ensuring ZERO issuance documents
 *    and ZERO audit log entries are committed.
 *
 * Run via:
 *   npm run test:emu:wp42b
 *   (or node scripts/firebase-safe.cjs --target=dev -- emulators:exec --only firestore,storage "node tests/integration/stage4WP42BConcurrencyEmulator.cjs")
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const admin = require('firebase-admin');
const { initIsolatedEmulatorAdmin } = require('./_emulatorGuard.cjs');

process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;

const { db } = initIsolatedEmulatorAdmin(admin, process.env, { requiredServices: ['firestore', 'storage'] });

if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
}

const verifyDownloadHandler = require('../../api/verify-download.js');
const evaluateLegalHandler = require('../../api/evaluate-legal.js');
const { issuePdfIssuanceToken } = require('../../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    end() { return this; },
    setHeader(k, v) { headers[k] = v; }
  };
}

function makeReq(body = {}, authUser = null) {
  return {
    method: 'POST',
    headers: {},
    body,
    auth: authUser,
    socket: { remoteAddress: '127.0.0.1' }
  };
}

async function runTest() {
  console.log('=== Stage 4 WP4.2-B Live Firestore Emulator Concurrency & Atomic Rollback Test ===\n');

  const testUid = 'usr-emu-wp42b-test';
  const willId = 'will-emu-wp42b-test';
  const orderId = 'SW_ORD_EMU_42B_TEST';
  const evaluationId = 'eval-emu-wp42b-test';

  const testWill = {
    userId: testUid,
    willId,
    personal: { fullName: 'Dr. Joseph Fernandes', city: 'Panaji', state: 'Goa' },
    familyStructure: { maritalStatus: 'MARRIED' },
    beneficiaries: [{ id: 'b1', name: 'Maria Fernandes', relation: 'Spouse', share: 100 }],
    assets: [{
      id: 'asset-bank-1',
      type: 'Bank Account / FD',
      desc: 'Panaji Savings Account',
      value: 500000,
      ownershipPercentage: 100,
      allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
    }]
  };

  const canonicalSnapshot = canonicalizeWillSnapshot({ ...testWill, willId, userId: testUid });
  const snapshotHash = crypto.createHash('sha256').update(canonicalSnapshot, 'utf8').digest('hex');

  const paidOrder = {
    orderId,
    uid: testUid,
    willId,
    status: 'PAID',
    currency: 'INR',
    expectedAmount: 299,
    amount: 299,
    amount_paid: 299,
    cashfreeOrderId: orderId,
    cashfreeCustomerId: testUid,
    paidAt: new Date().toISOString(),
    verifiedAt: new Date().toISOString()
  };

  const authoritativeEval = {
    evaluationId,
    userId: testUid,
    willId,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    orderId,
    evaluatedAt: new Date().toISOString()
  };

  console.log('1. Seeding genuine Firestore documents in Emulator:');
  console.log(`   - orders/${orderId}`);
  await db.collection('orders').doc(orderId).set(paidOrder);
  console.log(`   - wills/${willId}`);
  await db.collection('wills').doc(willId).set(testWill);
  console.log(`   - wills/${willId}/evaluations/${evaluationId}`);
  await db.collection('wills').doc(willId).collection('evaluations').doc(evaluationId).set(authoritativeEval);

  console.log('\n2. Issuing signed Version 2 PDF issuance token...');
  const token = await issuePdfIssuanceToken({
    auth: { uid: testUid },
    willId,
    orderId,
    db,
    snapshotHash,
    canGenerateWill: true,
    evaluationId
  });
  assert(token && token.claims, 'Token must be issued with claims');
  assert.equal(token.claims.evaluationId, evaluationId);
  const jti = token.claims.jti;
  console.log(`   - Token JTI: ${jti}`);
  console.log(`   - Evaluation ID bound: ${token.claims.evaluationId}`);

  console.log('\n3. Executing CONCURRENT download authorization requests against real Emulator...');
  const reqA = makeReq({ orderId, willId, snapshotHash, pdfIssuanceToken: token }, { uid: testUid });
  const resA = makeRes();

  const reqB = makeReq({ orderId, willId, snapshotHash, pdfIssuanceToken: token }, { uid: testUid });
  const resB = makeRes();

  await Promise.all([
    verifyDownloadHandler(reqA, resA, { db, verifyAuth: async () => ({ uid: testUid }), skipRateLimit: true }),
    verifyDownloadHandler(reqB, resB, { db, verifyAuth: async () => ({ uid: testUid }), skipRateLimit: true })
  ]);

  console.log(`   - Request A Response: HTTP ${resA.statusCode} (${JSON.stringify(resA.body)})`);
  console.log(`   - Request B Response: HTTP ${resB.statusCode} (${JSON.stringify(resB.body)})`);

  const statusCodes = [resA.statusCode, resB.statusCode].sort();
  assert.deepEqual(statusCodes, [200, 409], 'Exactly one request must succeed (HTTP 200) and one must be rejected (HTTP 409)');

  const successRes = resA.statusCode === 200 ? resA : resB;
  const conflictRes = resA.statusCode === 409 ? resA : resB;

  assert.equal(successRes.body.authorized, true, 'Winning request must be authorized: true');
  assert.equal(successRes.body.evaluationId, evaluationId, 'Winning request must return evaluationId');
  assert.equal(successRes.body.jti, jti, 'Winning request must return JTI');

  assert.equal(conflictRes.body.authorized, false, 'Contending request must be authorized: false');
  assert.equal(conflictRes.body.code, 'ERR_TOKEN_ALREADY_CONSUMED', 'Contending request must fail with ERR_TOKEN_ALREADY_CONSUMED');

  console.log('\n4. Verifying issuance document and audit log in real Firestore:');
  const issuanceDoc = await db.collection('wills').doc(willId).collection('issuances').doc(jti).get();
  assert(issuanceDoc.exists, 'Issuance document must exist in real Firestore');
  const issuanceData = issuanceDoc.data();
  assert.equal(issuanceData.jti, jti);
  assert.equal(issuanceData.evaluationId, evaluationId);
  assert.equal(issuanceData.userId, testUid);
  assert.equal(issuanceData.orderId, orderId);
  assert.equal(issuanceData.status, 'AUTHORIZED_FOR_CLIENT_RENDER');
  console.log(`   - Issuance doc verified at wills/${willId}/issuances/${jti}`);

  const auditSnap = await db.collection('auditLogs')
    .where('event', '==', 'Will PDF Issuance Authorized')
    .where('jti', '==', jti)
    .get();
  assert.equal(auditSnap.size, 1, 'Exactly one audit log entry must be created');
  console.log(`   - Exactly 1 audit log event verified in auditLogs`);

  console.log('\n5. Executing SEQUENTIAL replay request with consumed token...');
  const reqSeq = makeReq({ orderId, willId, snapshotHash, pdfIssuanceToken: token }, { uid: testUid });
  const resSeq = makeRes();

  await verifyDownloadHandler(reqSeq, resSeq, { db, verifyAuth: async () => ({ uid: testUid }), skipRateLimit: true });
  console.log(`   - Sequential Replay Response: HTTP ${resSeq.statusCode} (${JSON.stringify(resSeq.body)})`);
  assert.equal(resSeq.statusCode, 409, 'Sequential replay must return HTTP 409');
  assert.equal(resSeq.body.authorized, false);
  assert.equal(resSeq.body.code, 'ERR_TOKEN_ALREADY_CONSUMED');

  const issuanceDocAfter = await db.collection('wills').doc(willId).collection('issuances').doc(jti).get();
  assert.deepEqual(issuanceDocAfter.data(), issuanceData, 'Issuance document must remain completely unchanged');

  const auditSnapAfter = await db.collection('auditLogs')
    .where('event', '==', 'Will PDF Issuance Authorized')
    .where('jti', '==', jti)
    .get();
  assert.equal(auditSnapAfter.size, 1, 'Audit log count must remain 1 (no duplicate audit entries)');

  console.log('\n6. Testing REAL Firestore Emulator atomic rollback on audit write failure...');
  // Issue a fresh, valid token for rollback testing
  const rollbackToken = await issuePdfIssuanceToken({
    auth: { uid: testUid },
    willId,
    orderId,
    db,
    snapshotHash,
    canGenerateWill: true,
    evaluationId
  });
  const rollbackJti = rollbackToken.claims.jti;
  console.log(`   - Fresh Token JTI for rollback test: ${rollbackJti}`);

  // Pre-seed an existing audit document in the real Firestore Emulator
  const collisionDocId = 'audit-collision-' + Date.now();
  const collisionAuditRef = db.collection('auditLogs').doc(collisionDocId);
  await collisionAuditRef.set({ preExisting: true, createdAt: Date.now() });
  console.log(`   - Pre-seeded collision doc in real Emulator: auditLogs/${collisionDocId}`);

  // Create db wrapper that forces auditRef to point to the pre-existing collision document
  // This triggers a real Firestore ALREADY_EXISTS error on transaction.create(auditRef, auditRecord)
  const dbWithAuditCollision = Object.create(db);
  dbWithAuditCollision.collection = function(colName) {
    const col = db.collection(colName);
    if (colName === 'auditLogs') {
      return {
        doc(id) {
          // Force auto-ID doc() call in verify-download.js to return the pre-existing collision doc
          return id ? col.doc(id) : collisionAuditRef;
        },
        where: col.where.bind(col)
      };
    }
    return col;
  };

  const reqRollback = makeReq({ orderId, willId, snapshotHash, pdfIssuanceToken: rollbackToken }, { uid: testUid });
  const resRollback = makeRes();

  let capturedServerError = '';
  const origConsoleError = console.error;
  console.error = function(...args) {
    capturedServerError += args.join(' ') + '\n';
    origConsoleError.apply(console, args);
  };

  await verifyDownloadHandler(reqRollback, resRollback, {
    db: dbWithAuditCollision,
    verifyAuth: async () => ({ uid: testUid }),
    skipRateLimit: true
  });
  console.error = origConsoleError;

  console.log(`   - Rollback Request Response: HTTP ${resRollback.statusCode} (${JSON.stringify(resRollback.body)})`);
  console.log(`   - Unfiltered Server Error Output:\n     ${capturedServerError.trim()}`);
  assert.equal(resRollback.statusCode, 500, 'Controlled audit write failure must fail closed with HTTP 500');
  assert.equal(resRollback.body.authorized, false);
  assert.equal(resRollback.body.code, 'ERR_ISSUANCE_AUTHORIZATION_FAILED');
  assert(/ALREADY_EXISTS/i.test(capturedServerError), 'Unfiltered server error must contain ALREADY_EXISTS');

  // Verify against the real Firestore Emulator that the entire transaction rolled back:
  const issuanceRollbackDoc = await db.collection('wills').doc(willId).collection('issuances').doc(rollbackJti).get();
  console.log(`   - Did issuance doc get committed in real Emulator? ${issuanceRollbackDoc.exists}`);
  assert.equal(issuanceRollbackDoc.exists, false, 'Issuance document must NOT exist in real Emulator (rolled back!)');

  const auditRollbackSnap = await db.collection('auditLogs')
    .where('event', '==', 'Will PDF Issuance Authorized')
    .where('jti', '==', rollbackJti)
    .get();
  console.log(`   - Audit logs for rollback JTI in real Emulator: ${auditRollbackSnap.size}`);
  assert.equal(auditRollbackSnap.size, 0, 'Zero audit logs must be recorded for failed transaction');

  const collisionDocCheck = await collisionAuditRef.get();
  assert.equal(collisionDocCheck.data().preExisting, true, 'Pre-existing collision doc must remain unmodified');
  console.log('   - Confirmed: Real Firestore Emulator rolled back transaction completely (0 issuances, 0 audit logs).');

  console.log('\n7. Testing REAL Firestore Emulator create-only immutable evaluation persistence...');
  const immutableEvalId = 'eval-emu-immutable-test-' + Date.now();
  const immutableEvalRef = db.collection('wills').doc(willId).collection('evaluations').doc(immutableEvalId);
  await immutableEvalRef.set({
    evaluationId: immutableEvalId,
    originalProtectedData: 'CANNOT_BE_OVERWRITTEN_IN_REAL_EMULATOR',
    createdAt: '2026-01-01T00:00:00Z'
  });

  const reqEvalCollision = makeReq({
    willId,
    orderId,
    _testEvaluationId: immutableEvalId
  }, { uid: testUid });
  const resEvalCollision = makeRes();

  let capturedEvalError = '';
  const origErr2 = console.error;
  console.error = function(...args) {
    capturedEvalError += args.join(' ') + '\n';
    origErr2.apply(console, args);
  };

  await evaluateLegalHandler(reqEvalCollision, resEvalCollision, {
    verifyAuth: async () => ({ uid: testUid })
  });
  console.error = origErr2;

  console.log(`   - Evaluation Collision Response: HTTP ${resEvalCollision.statusCode} (${JSON.stringify(resEvalCollision.body)})`);
  console.log(`   - Unfiltered Evaluation Collision Server Error:\n     ${capturedEvalError.trim()}`);
  assert.equal(resEvalCollision.statusCode, 500, 'Evaluation persistence collision must fail closed with HTTP 500');
  assert.equal(resEvalCollision.body.error, 'ERR_EVALUATION_PERSISTENCE_FAILED');
  assert.equal(resEvalCollision.body.pdfIssuanceToken, undefined, 'No token must be issued on evaluation collision');
  assert(/ALREADY_EXISTS/i.test(capturedEvalError), 'Unfiltered error must show ALREADY_EXISTS');

  const docCheck = await immutableEvalRef.get();
  assert.equal(docCheck.data().originalProtectedData, 'CANNOT_BE_OVERWRITTEN_IN_REAL_EMULATOR', 'Existing evaluation doc must not be overwritten');
  console.log('   - Confirmed: Real Firestore Emulator rejected overwrite via create-only persistence (0 tokens issued, original doc preserved).');

  await immutableEvalRef.delete();

  console.log('\n8. Cleaning up test data in Emulator...');
  await db.collection('orders').doc(orderId).delete();
  await db.collection('wills').doc(willId).collection('evaluations').doc(evaluationId).delete();
  await db.collection('wills').doc(willId).collection('issuances').doc(jti).delete();
  await db.collection('wills').doc(willId).delete();
  await collisionAuditRef.delete();
  for (const doc of auditSnap.docs) {
    await doc.ref.delete();
  }

  console.log('\n=== LIVE FIRESTORE EMULATOR CONCURRENCY & ATOMIC ROLLBACK TEST: PASS (100%) ===\n');
}

runTest().catch((err) => {
  console.error('\n*** TEST FAILED ***\n', err);
  process.exit(1);
});
