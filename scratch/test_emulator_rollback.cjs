#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'smartwill-india' });
}
const db = admin.firestore();

async function testRollback() {
  console.log('Testing real Firestore Emulator atomic rollback...');
  const testId = 'rollback-test-' + Date.now();
  const willRef = db.collection('wills').doc(testId);
  const issuanceRef = willRef.collection('issuances').doc('test-jti');
  const auditRef = db.collection('auditLogs').doc('collision-audit-doc');

  // Pre-seed collision document in real Emulator
  await auditRef.set({ initial: 'exists', created: Date.now() });
  console.log('1. Pre-seeded collision audit doc at auditLogs/collision-audit-doc');

  let txError = null;
  try {
    await db.runTransaction(async (transaction) => {
      const issDoc = await transaction.get(issuanceRef);
      assert.equal(issDoc.exists, false);

      // Stage issuance create
      transaction.create(issuanceRef, { jti: 'test-jti', status: 'AUTHORIZED' });

      // Stage audit create on pre-existing document (WILL FAIL WITH ALREADY_EXISTS)
      transaction.create(auditRef, { event: 'Audit Log', status: 'NEW' });
    });
  } catch (err) {
    txError = err;
    console.log('2. Transaction aborted with expected error:', err.message);
  }

  assert(txError, 'Transaction must throw an error');
  assert(/ALREADY_EXISTS|already exists/i.test(txError.message), 'Error must be ALREADY_EXISTS');

  // Verify real Firestore Emulator state: issuance must NOT exist!
  const issuanceCheck = await issuanceRef.get();
  console.log('3. Issuance doc exists in Emulator?', issuanceCheck.exists);
  assert.equal(issuanceCheck.exists, false, 'Issuance doc must have rolled back and NOT exist in Emulator');

  // Verify audit doc retained original state
  const auditCheck = await auditRef.get();
  console.log('4. Audit doc retained initial data?', auditCheck.data().initial === 'exists');
  assert.equal(auditCheck.data().initial, 'exists');

  // Clean up
  await auditRef.delete();
  console.log('5. PASS! Real Firestore Emulator atomic rollback verified successfully.\n');
}

testRollback().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
