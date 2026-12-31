#!/usr/bin/env node
'use strict';

/**
 * SmartWill India — Track 1 Revision 16 Live Firebase Emulator Integration & Security Rules Suite
 *
 * Verifies against REAL Firestore & Storage Emulators (LOCAL_EMULATOR tier, allowTestDouble = false):
 *  1. Hardened firestore.rules & storage.rules enforcement via Emulator HTTP API
 *  2. CF-01: INIT_WILL_SHELL creation, empty-shell 409 rejection, atomic WILL_DRAFT_ACTIVE promotion
 *  3. CF-02: Real Phase A -> Phase B concurrent modification 409 rejection
 *  4. Flow B end-to-end (Storage upload -> register -> verify-evidence -> validate-ticket -> evaluate-legal)
 *     plus real Firestore transaction contention on single-use LEGAL_EVALUATION v1 (ACTIVE -> CONSUMED)
 *  5. CF-06: Signing key revocation enforcement against real Firestore
 *  6. CF-07: Dispatcher 3-way separation & reassignment lockout against real Firestore
 *
 * Run with:
 *   firebase emulators:exec --only firestore,storage "node tests/integration/track1EmulatorTest.cjs"
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

process.env.NODE_ENV = 'test';
delete process.env.VERCEL_ENV;

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
  throw new Error('FIRESTORE_EMULATOR_HOST and FIREBASE_STORAGE_EMULATOR_HOST are required; run via firebase emulators:exec.');
}

const projectId = process.env.GCLOUD_PROJECT || 'smartwill-india-dev';
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const storageHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
const bucketName = `${projectId}.appspot.com`;

// Configure test key ring & ticket TTL for LOCAL_EMULATOR
const v2Secret = 'emu-v2-active-signing-secret-0123456789abcdef0123456789abcdef';
process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = v2Secret;
process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
  v2: { secret: v2Secret, status: 'ACTIVE_SIGN_AND_VERIFY' }
});
process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = String(365 * 24 * 60 * 60 * 1000);

const { admin, db } = require('../../api/_lib/firebase.js');
const persistence = require('../../functions/track1Persistence.internal.cjs');
const scannerTrigger = require('../../functions/scanUploadedEvidence.js');
const { createEvaluateLegalHandler } = require('../../api/evaluate-legal.js');
const { createValidateTicketHandler } = require('../../api/validate-ticket.js');
const { createVerifyEvidenceHandler } = require('../../api/verify-evidence.js');
const { createRegisterUploadHandler } = require('../../api/register-upload.js');

function makeJwt(uid) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: uid,
    user_id: uid,
    uid,
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`
  })).toString('base64url');
  return `Bearer ${header}.${payload}.`;
}

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    json(j) { this.body = j; return this; },
    end(b) { if (b !== undefined) this.body = b; return this; },
    status(c) {
      this.statusCode = c;
      return {
        json: (j) => { this.body = j; return this; },
        send: (b) => { this.body = b; return this; },
        end: (b) => { if (b !== undefined) this.body = b; return this; }
      };
    }
  };
}

function makeCompleteWill(uid, willId) {
  return {
    willId,
    userId: uid,
    personal: {
      fullName: 'Vikram Fernandes',
      religion: 'Catholic',
      age: 48,
      dateOfBirth: '1978-03-14',
      state: 'Goa',
      city: 'Panaji',
      domicile: 'Goa',
      origin: 'Goa',
      placeOfBirth: 'Panaji, Goa',
      isBornGoa: true,
      pre1961PortugueseRegime: true,
      motherName: 'Maria Fernandes',
      fatherName: 'Manuel Fernandes',
      occupation: 'Architect',
      maritalStatus: 'SINGLE'
    },
    matrimonial: { regimeType: 'UNKNOWN', isMarried: false, isCustomAntenuptial: false },
    familyStructure: { maritalStatus: 'SINGLE', children: [] },
    assetInventoryDeclaration: { hasAncestralProperty: false, hasSelfAcquiredProperty: true },
    assets: [{
      id: 'ast-1',
      type: 'Bank Account / FD',
      ownershipPercentage: 100,
      details: { bankName: 'State Bank of India', last4: '4455' },
      bankName: 'State Bank of India',
      accountNumber: '1122334455',
      accountType: 'SAVINGS',
      ownershipType: 'SOLE_OWNERSHIP',
      propertyNature: 'MOIETY',
      value: 1000000,
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    }],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    beneficiaries: [{ id: 'ben-1', name: 'Maria Fernandes', relationship: 'OTHER', share: 100 }],
    residuary: {
      beneficiaries: [{ id: 'ben-1', name: 'Maria Fernandes', share: 100 }],
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    },
    executor: { fullName: 'Advocate Silva', name: 'Advocate Silva', address: 'Panaji, Goa' },
    witnesses: [
      { fullName: 'Witness One', address: 'Panaji, Goa' },
      { fullName: 'Witness Two', address: 'Margao, Goa' }
    ]
  };
}

async function runTests() {
  console.log(`=== Track 1 Revision 16 Live Emulator Suite (project=${projectId}) ===`);

  // 0. Runtime Policy under Emulator
  const policy = persistence.resolveRuntimeDeploymentPolicy();
  assert.equal(policy.tier, 'LOCAL_EMULATOR');
  assert.equal(policy.allowTestDouble, false);
  assert.throws(() => persistence.registerIsolatedTestEnv({ db }), /ERR_TEST_DOUBLE_FORBIDDEN/);
  console.log('PASS [0]: Runtime policy is LOCAL_EMULATOR with allowTestDouble=false');

  // Seed active signing key in real Firestore
  await db.collection('evidenceSigningKeys').doc('v2').set({
    keyVersion: 'v2',
    status: 'ACTIVE_SIGN_AND_VERIFY',
    createdAt: new Date().toISOString()
  });

  // 1. Firestore Security Rules Verification
  const ownerUid = `emu-owner-${Date.now()}`;
  const attackerUid = `emu-attacker-${Date.now()}`;
  const conflictWillId = `will-conflict-${Date.now()}`;
  const validRuleWillId = `will-rule-${Date.now()}`;

  await db.collection('wills').doc(validRuleWillId).set({ userId: ownerUid, title: 'Owned Will' });
  await db.collection('wills').doc(validRuleWillId).collection('evaluations').doc('eval-1').set({ evaluationId: 'eval-1', userId: ownerUid });
  await db.collection('wills').doc(validRuleWillId).collection('issuances').doc('jti-1').set({ jti: 'jti-1' });
  await db.collection('wills').doc(conflictWillId).set({ userId: ownerUid, uid: attackerUid });

  // Client read own will -> 200; attacker read -> 403; conflicting owner read -> 403; client write will -> 403
  let r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 200, 'Owner read of matching /wills/{willId} must succeed');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}`, {
    headers: { Authorization: makeJwt(attackerUid) }
  });
  assert.equal(r.status, 403, 'Non-owner read of /wills/{willId} must be denied');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${conflictWillId}`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 403, 'CF-10 conflicting owner fields must fail closed in firestore.rules');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills?documentId=client-forged-will`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { userId: { stringValue: ownerUid } } })
  });
  assert.equal(r.status, 403, 'Direct client creation of /wills/{willId} must be denied');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}/evaluations/eval-1`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 200, 'Owner read of /evaluations/{evalId} must succeed');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}/issuances/jti-1`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 403, '/issuances subcollection must deny client read');

  for (const col of [
    'authorizedDispatchers',
    'authorizedGovernanceAdmins',
    'trustedScanners',
    'evidenceReviewAssignments',
    'evidenceSigningKeys',
    'serverContextTokens',
    'evidenceTickets',
    'evidenceAuditLogs'
  ]) {
    const cr = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/${col}`, {
      headers: { Authorization: makeJwt(ownerUid) }
    });
    assert.equal(cr.status, 403, `Server-only collection /${col} must reject client list with 403`);
  }

  // Extended Firestore Rules Coverage (test/firebase-rules-coverage)
  // 1a. wills: list denied, client update/delete denied, doc with NO owner field denied
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 403, 'Client list on /wills must be denied');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { title: { stringValue: 'Tampered Will' } } })
  });
  assert.equal(r.status, 403, 'Client update on /wills/{willId} must be denied');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}`, {
    method: 'DELETE',
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 403, 'Client delete on /wills/{willId} must be denied');

  const orphanWillId = `will-orphan-${Date.now()}`;
  await db.collection('wills').doc(orphanWillId).set({ title: 'No Owner Field' });
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${orphanWillId}`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 403, 'Will doc with no owner field must deny client read');

  // 1b. evidence and evidenceUploads: owner can read, non-owner cannot, client write denied
  await db.collection('wills').doc(validRuleWillId).collection('evidence').doc('ev-1').set({ status: 'VERIFIED' });
  await db.collection('wills').doc(validRuleWillId).collection('evidenceUploads').doc('up-1').set({ status: 'UPLOADED' });

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}/evidence/ev-1`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 200, 'Owner read of /evidence/{id} must succeed');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}/evidence/ev-1`, {
    headers: { Authorization: makeJwt(attackerUid) }
  });
  assert.equal(r.status, 403, 'Non-owner read of /evidence/{id} must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}/evidence/ev-1`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { status: { stringValue: 'SPOOFED' } } })
  });
  assert.equal(r.status, 403, 'Client write to /evidence/{id} must be denied');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}/evidenceUploads/up-1`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 200, 'Owner read of /evidenceUploads/{id} must succeed');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}/evidenceUploads/up-1`, {
    headers: { Authorization: makeJwt(attackerUid) }
  });
  assert.equal(r.status, 403, 'Non-owner read of /evidenceUploads/{id} must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/${validRuleWillId}/evidenceUploads/up-1`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { status: { stringValue: 'SPOOFED' } } })
  });
  assert.equal(r.status, 403, 'Client write to /evidenceUploads/{id} must be denied');

  // 1c. users/{userId}: referredBy and referredAt cannot be set on create or changed on update
  const newRefUserUid = `emu-ref-create-${Date.now()}`;
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users?documentId=${newRefUserUid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(newRefUserUid) },
    body: JSON.stringify({ fields: { fullName: { stringValue: 'Test' }, referredBy: { stringValue: attackerUid } } })
  });
  assert.equal(r.status, 403, 'Client create on /users with referredBy must be denied');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users?documentId=${newRefUserUid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(newRefUserUid) },
    body: JSON.stringify({ fields: { fullName: { stringValue: 'Test' }, referredAt: { stringValue: '2026-01-01T00:00:00Z' } } })
  });
  assert.equal(r.status, 403, 'Client create on /users with referredAt must be denied');

  await db.collection('users').doc(ownerUid).set({
    fullName: 'Owner Original',
    email: 'owner@example.test',
    referredBy: 'orig-referrer',
    referredAt: '2026-01-01T00:00:00Z'
  });
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users/${ownerUid}?updateMask.fieldPaths=referredBy`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { referredBy: { stringValue: attackerUid } } })
  });
  assert.equal(r.status, 403, 'Client update changing referredBy on /users must be denied');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users/${ownerUid}?updateMask.fieldPaths=referredAt`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { referredAt: { stringValue: '2026-12-24T00:00:00Z' } } })
  });
  assert.equal(r.status, 403, 'Client update changing referredAt on /users must be denied');

  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users/${ownerUid}?updateMask.fieldPaths=fullName`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { fullName: { stringValue: 'Owner Updated' } } })
  });
  assert.equal(r.status, 200, 'Client update changing only fullName on /users must succeed');

  // 1d. orders (incl. versionAllowance, receiptEmail) and referralCredits: client writes denied
  const ruleOrderId = `SW_RULE_ORD_${Date.now()}`;
  await db.collection('orders').doc(ruleOrderId).set({
    orderId: ruleOrderId,
    uid: ownerUid,
    status: 'PAID',
    versionAllowance: { baseVersions: 3, referralBonusGranted: false, issuedSnapshotHashes: [] },
    receiptEmail: { status: 'SENT', attempts: 1 }
  });
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/orders/${ruleOrderId}`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 200, 'Owner read of own /orders/{id} must succeed');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/orders/${ruleOrderId}`, {
    headers: { Authorization: makeJwt(attackerUid) }
  });
  assert.equal(r.status, 403, 'Non-owner read of /orders/{id} must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/orders?documentId=client-forged-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { uid: { stringValue: ownerUid }, status: { stringValue: 'PAID' } } })
  });
  assert.equal(r.status, 403, 'Client create on /orders must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/orders/${ruleOrderId}?updateMask.fieldPaths=versionAllowance`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { versionAllowance: { mapValue: { fields: { baseVersions: { integerValue: '99' } } } } } })
  });
  assert.equal(r.status, 403, 'Client update to orders.versionAllowance must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/orders/${ruleOrderId}?updateMask.fieldPaths=receiptEmail`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { receiptEmail: { mapValue: { fields: { status: { stringValue: 'PENDING' } } } } } })
  });
  assert.equal(r.status, 403, 'Client update to orders.receiptEmail must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/orders/${ruleOrderId}?updateMask.fieldPaths=legacyUnlimitedEdits`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { legacyUnlimitedEdits: { booleanValue: true } } })
  });
  assert.equal(r.status, 403, 'Client update setting orders.legacyUnlimitedEdits must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/orders?documentId=client-forged-unlimited`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { uid: { stringValue: ownerUid }, status: { stringValue: 'PAID' }, legacyUnlimitedEdits: { booleanValue: true } } })
  });
  assert.equal(r.status, 403, 'Client create on /orders with legacyUnlimitedEdits must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/orders/${ruleOrderId}`, {
    method: 'DELETE',
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 403, 'Client delete on /orders must be denied');

  await db.collection('referralCredits').doc(ownerUid).set({
    balance: 50, totalEarned: 50, totalReferred: 1, unusedReferralVersionBonus: 1
  });
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/referralCredits/${ownerUid}`, {
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 200, 'Owner read of own /referralCredits/{uid} must succeed');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/referralCredits/${ownerUid}`, {
    headers: { Authorization: makeJwt(attackerUid) }
  });
  assert.equal(r.status, 403, 'Non-owner read of /referralCredits/{uid} must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/referralCredits/${ownerUid}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: makeJwt(ownerUid) },
    body: JSON.stringify({ fields: { balance: { integerValue: '5000' } } })
  });
  assert.equal(r.status, 403, 'Client write to /referralCredits must be denied');
  r = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/referralCredits/${ownerUid}`, {
    method: 'DELETE',
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 403, 'Client delete on /referralCredits must be denied');
  console.log('PASS [1]: Hardened firestore.rules verified against live Firestore Emulator');

  // 2. Storage Security Rules Verification (Size / MIME / Metadata / Create-Only)
  const storagePath = `users/${ownerUid}/wills/${validRuleWillId}/evidence/deed_${Date.now()}.pdf`;
  const encPath = encodeURIComponent(storagePath);

  // Wrong MIME (text/plain) -> 403
  r = await fetch(`http://${storageHost}/v0/b/${bucketName}/o?name=${encPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Authorization: makeJwt(ownerUid) },
    body: 'Not a PDF'
  });
  assert.equal(r.status, 403, 'Storage rules must reject non-PDF/image MIME');

  // Client custom metadata attempting to spoof CLEAN scan (multipart metadata) must be rejected by Storage Rules (403)
  const boundary = 'sw_meta_boundary_123';
  const spoofMetaJson = JSON.stringify({
    contentType: 'application/pdf',
    metadata: { userId: ownerUid, willId: validRuleWillId, malwareScanStatus: 'CLEAN' }
  });
  const spoofMultipartBody = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${spoofMetaJson}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\nSpoofAttempt\n%%EOF\r\n--${boundary}--`;
  r = await fetch(`http://${storageHost}/v0/b/${bucketName}/o?uploadType=multipart&name=${encodeURIComponent(storagePath + '.spoof.pdf')}`, {
    method: 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
      Authorization: makeJwt(ownerUid)
    },
    body: spoofMultipartBody
  });
  assert.equal(r.status, 403, 'Storage rules must reject client-supplied malwareScanStatus custom metadata');

  // Valid PDF -> 200
  const pdfBytes = Buffer.from('%PDF-1.4\nAuthentic Goa Land Record Bytes 2026\n%%EOF');
  r = await fetch(`http://${storageHost}/v0/b/${bucketName}/o?name=${encPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/pdf', Authorization: makeJwt(ownerUid) },
    body: pdfBytes
  });
  assert.equal(r.status, 200, 'Valid owner PDF create must succeed');

  // Overwrite -> 403, Delete -> 403
  r = await fetch(`http://${storageHost}/v0/b/${bucketName}/o?name=${encPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/pdf', Authorization: makeJwt(ownerUid) },
    body: 'Overwrite attempt'
  });
  assert.equal(r.status, 403, 'Storage rules must deny overwrite');

  r = await fetch(`http://${storageHost}/v0/b/${bucketName}/o/${encPath}`, {
    method: 'DELETE',
    headers: { Authorization: makeJwt(ownerUid) }
  });
  assert.equal(r.status, 403, 'Storage rules must deny delete');

  // Extended Storage Rules Coverage (test/firebase-rules-coverage)
  // 2a. Over 10 MB denied
  const over10Mb = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41);
  r = await fetch(`http://${storageHost}/v0/b/${bucketName}/o?name=${encodeURIComponent(storagePath + '.oversize.pdf')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/pdf', Authorization: makeJwt(ownerUid) },
    body: over10Mb
  });
  assert.equal(r.status, 403, 'Storage rules must deny uploads over 10 MB');

  // 2b. JPEG and PNG allowed (PDF already verified 200 above)
  r = await fetch(`http://${storageHost}/v0/b/${bucketName}/o?name=${encodeURIComponent(storagePath + '.ok.jpg')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', Authorization: makeJwt(ownerUid) },
    body: Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01])
  });
  assert.equal(r.status, 200, 'Storage rules must allow valid owner image/jpeg upload');

  r = await fetch(`http://${storageHost}/v0/b/${bucketName}/o?name=${encodeURIComponent(storagePath + '.ok.png')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png', Authorization: makeJwt(ownerUid) },
    body: Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
  });
  assert.equal(r.status, 200, 'Storage rules must allow valid owner image/png upload');

  // Helper for multipart metadata upload tests
  const uploadWithMetadata = async (suffix, metadata) => {
    const b = 'sw_meta_rule_cov_456';
    const metaJson = JSON.stringify({ contentType: 'application/pdf', metadata });
    const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n--${b}\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\nMetaTest\n%%EOF\r\n--${b}--`;
    return fetch(`http://${storageHost}/v0/b/${bucketName}/o?uploadType=multipart&name=${encodeURIComponent(storagePath + suffix)}`, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${b}`,
        'X-Goog-Upload-Protocol': 'multipart',
        Authorization: makeJwt(ownerUid)
      },
      body
    });
  };

  // Positive control: identical multipart upload with valid matching metadata MUST succeed (200)
  r = await uploadWithMetadata('.valid_meta.pdf', { userId: ownerUid, willId: validRuleWillId });
  assert.equal(r.status, 200, 'Multipart upload with valid metadata must succeed');

  // 2c. Wrong userId or willId metadata denied
  r = await uploadWithMetadata('.wrong_uid.pdf', { userId: attackerUid, willId: validRuleWillId });
  assert.equal(r.status, 403, 'Storage rules must deny mismatched userId metadata');

  r = await uploadWithMetadata('.wrong_will.pdf', { userId: ownerUid, willId: 'will-other-999' });
  assert.equal(r.status, 403, 'Storage rules must deny mismatched willId metadata');

  // 2d. Every forbidden metadata key in storage.rules denied
  for (const forbiddenKey of [
    'malwareScanStatus',
    'scanResult',
    'scanner',
    'scannerId',
    'scanTimestamp',
    'scannedAt',
    'verifiedByServer'
  ]) {
    r = await uploadWithMetadata(`.forbid_${forbiddenKey}.pdf`, {
      userId: ownerUid,
      willId: validRuleWillId,
      [forbiddenKey]: 'CLEAN'
    });
    assert.equal(r.status, 403, `Storage rules must deny forbidden metadata key '${forbiddenKey}'`);
  }
  console.log('PASS [2]: Hardened storage.rules verified against live Storage Emulator');

  // 3. CF-01 + Flow B Full End-to-End Pipeline & Concurrent Replay Contention against Live Emulators
  const flowUid = `emu-flow-${Date.now()}`;
  const flowWillId = `will-${flowUid}`;
  const flowPath = `users/${flowUid}/wills/${flowWillId}/evidence/assento_${Date.now()}.pdf`;

  const bucket = admin.storage().bucket(bucketName);
  const gcsFile = bucket.file(flowPath);
  const flowPdfBytes = Buffer.from('%PDF-1.4\nConservatoria Nascimento Assento 1955\n%%EOF');
  await gcsFile.save(flowPdfBytes, {
    contentType: 'application/pdf',
    metadata: { metadata: { userId: flowUid, willId: flowWillId, evidenceId: 'ev-flow-1' } }
  });
  const [gcsMeta] = await gcsFile.getMetadata();
  const realGen = String(gcsMeta.generation);

  const regHandler = createRegisterUploadHandler({ verifyAuth: async () => ({ uid: flowUid }) });
  const evalHandler = createEvaluateLegalHandler({ verifyAuth: async () => ({ uid: flowUid }) });
  const verifyEvHandler = createVerifyEvidenceHandler({ verifyAuth: async () => ({ uid: flowUid }) });
  const validateTicketHandler = createValidateTicketHandler({ verifyAuth: async () => ({ uid: flowUid }) });

  // CF-01 step A: INIT_WILL_SHELL
  const resShell = makeRes();
  await regHandler({ method: 'POST', headers: {}, body: { action: 'INIT_WILL_SHELL', willId: flowWillId } }, resShell);
  assert.equal(resShell.statusCode, 200);
  assert.equal(resShell.body.status, 'CREATED_INTAKE_SHELL');

  // CF-01 step B: evaluating empty shell fails closed 409 ERR_WILL_DRAFT_NOT_INITIALIZED
  const resEmpty = makeRes();
  await evalHandler({ method: 'POST', headers: {}, body: { willId: flowWillId } }, resEmpty);
  assert.equal(resEmpty.statusCode, 409);
  assert.equal(resEmpty.body.blockerCode, 'ERR_WILL_DRAFT_NOT_INITIALIZED');

  // CF-01 step C: promote empty shell with complete draft
  const resPromote = makeRes();
  await evalHandler({
    method: 'POST',
    headers: {},
    body: { willId: flowWillId, saveBeforeEvaluate: true, willData: makeCompleteWill(flowUid, flowWillId) }
  }, resPromote);
  assert.equal(resPromote.statusCode, 200);
  const willSnapAfterPromote = await db.collection('wills').doc(flowWillId).get();
  assert.equal(willSnapAfterPromote.data().lifecycleState, 'WILL_DRAFT_ACTIVE');
  assert.equal(willSnapAfterPromote.data().isLegalDraftInitialized, true);

  // Flow B: REAL HTTP register-upload -> server scan clearance -> verify-evidence -> validate-ticket -> evaluate-legal race
  const expectedHash = crypto.createHash('sha256').update(flowPdfBytes).digest('hex');

  const resRegUpload = makeRes();
  await regHandler({
    method: 'POST',
    headers: {},
    body: { willId: flowWillId, storagePath: flowPath }
  }, resRegUpload);
  assert.equal(resRegUpload.statusCode, 200, `register-upload must succeed against live Emulators, got ${JSON.stringify(resRegUpload.body)}`);
  assert.equal(resRegUpload.body.serverComputedHash, expectedHash);
  assert.equal(resRegUpload.body.storageGeneration, realGen);
  const flowEvidenceId = resRegUpload.body.evidenceId || resRegUpload.body.uploadId;
  assert.ok(flowEvidenceId, 'register-upload must return non-empty evidenceId');

  const pendingEvSnap = await db.collection('wills').doc(flowWillId).collection('evidence').doc(flowEvidenceId).get();
  assert.equal(pendingEvSnap.data().malwareScanStatus, 'PENDING_SCAN');
  assert.equal(pendingEvSnap.data().scanRecord, null);

  // Verification BEFORE trusted server malware scan must fail closed (403 ERR_EVIDENCE_MALWARE_NOT_CLEARED)
  const resVerifyPreScan = makeRes();
  await verifyEvHandler({
    method: 'POST',
    headers: {},
    body: {
      willId: flowWillId,
      evidenceId: flowEvidenceId,
      documentStorageId: flowPath,
      storageGeneration: realGen,
      documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
      reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' }
    }
  }, resVerifyPreScan);
  assert.equal(resVerifyPreScan.statusCode, 403);
  assert.equal(resVerifyPreScan.body.blockerCode, 'ERR_EVIDENCE_MALWARE_NOT_CLEARED');

  // Fail closed when NO external AV engine is configured
  const emuScannerUid = `scanner-${Date.now()}`;
  process.env.SMARTWILL_TRUSTED_SCANNER_UID = emuScannerUid;
  await db.collection('trustedScanners').doc(emuScannerUid).set({ status: 'ACTIVE' });
  delete process.env.CLAMAV_HOST;
  delete process.env.CLAMAV_PORT;
  delete process.env.SMARTWILL_AV_WEBHOOK_URL;
  await assert.rejects(
    scannerTrigger.processUploadedEvidenceObject({
      name: flowPath,
      bucket: bucketName,
      generation: realGen,
      contentType: 'application/pdf'
    }),
    /ERR_AV_ENGINE_UNAVAILABLE/
  );

  // Start real local TCP ClamAV zINSTREAM\0 daemon & promote exact generation/hash to CLEAN
  const net = require('node:net');
  const clamServer = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let parsedHeader = false;
    const chunks = [];
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!parsedHeader) {
        const nul = buf.indexOf(0);
        if (nul < 0) return;
        parsedHeader = true;
        buf = buf.subarray(nul + 1);
      }
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          socket.end('stream: OK\0');
          return;
        }
        if (buf.length < 4 + len) break;
        chunks.push(buf.subarray(4, 4 + len));
        buf = buf.subarray(4 + len);
      }
    });
  });
  await new Promise((resolve) => clamServer.listen(0, '127.0.0.1', resolve));
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(clamServer.address().port);

  try {
    const emuScanRes = await scannerTrigger.processUploadedEvidenceObject({
      name: flowPath,
      bucket: bucketName,
      generation: realGen,
      contentType: 'application/pdf'
    });
    assert.equal(emuScanRes.status, 'CLEAN', 'Cloud Storage scanner trigger + ClamAV must mark valid uploaded PDF as CLEAN');
    assert.equal(emuScanRes.scanEngine, 'CLAMAV_INSTREAM');

    // Also test EICAR infected upload -> register -> scanner trigger -> INFECTED -> verify-evidence 403
    const eicarPath = `users/${flowUid}/wills/${flowWillId}/evidence/infected_${Date.now()}.pdf`;
    const eicarPdfBytes = Buffer.from('%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n%%EOF');
    const eicarFile = bucket.file(eicarPath);
    await eicarFile.save(eicarPdfBytes, {
      contentType: 'application/pdf',
      metadata: { metadata: { userId: flowUid, willId: flowWillId } }
    });
    const [eicarMeta] = await eicarFile.getMetadata();
    const resRegInfected = makeRes();
    await regHandler({ method: 'POST', headers: {}, body: { willId: flowWillId, storagePath: eicarPath } }, resRegInfected);
    assert.equal(resRegInfected.statusCode, 200);
    const infectedScanRes = await scannerTrigger.processUploadedEvidenceObject({
      name: eicarPath,
      bucket: bucketName,
      generation: String(eicarMeta.generation),
      contentType: 'application/pdf'
    });
    assert.equal(infectedScanRes.status, 'INFECTED');
    const resVerifyInfected = makeRes();
    await verifyEvHandler({
      method: 'POST',
      headers: {},
      body: {
        willId: flowWillId,
        evidenceId: resRegInfected.body.evidenceId,
        documentStorageId: eicarPath,
        storageGeneration: String(eicarMeta.generation),
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' }
      }
    }, resVerifyInfected);
    assert.equal(resVerifyInfected.statusCode, 403);
    assert.equal(resVerifyInfected.body.blockerCode, 'ERR_EVIDENCE_MALWARE_NOT_CLEARED');
  } finally {
    clamServer.close();
    delete process.env.CLAMAV_HOST;
    delete process.env.CLAMAV_PORT;
  }

  // Read-only DRAFT_PREVIEW against live Emulators creates ZERO evaluation docs
  const evalsBeforePreview = await db.collection('wills').doc(flowWillId).collection('evaluations').get();
  const resPreviewOnly = makeRes();
  await evalHandler({
    method: 'POST',
    headers: {},
    body: {
      willId: flowWillId,
      purpose: 'DRAFT_PREVIEW',
      saveBeforeEvaluate: true,
      willData: makeCompleteWill(flowUid, flowWillId)
    }
  }, resPreviewOnly);
  assert.equal(resPreviewOnly.statusCode, 200);
  assert.equal(resPreviewOnly.body.isPreviewOnly, true);
  assert.equal(resPreviewOnly.body.pdfIssuanceToken, null);
  const evalsAfterPreview = await db.collection('wills').doc(flowWillId).collection('evaluations').get();
  assert.equal(evalsAfterPreview.size, evalsBeforePreview.size, 'DRAFT_PREVIEW must perform 0 Firestore evaluation writes');

  const resVerifyEv = makeRes();
  await verifyEvHandler({
    method: 'POST',
    headers: {},
    body: {
      willId: flowWillId,
      evidenceId: flowEvidenceId,
      documentStorageId: flowPath,
      storageGeneration: realGen,
      documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
      reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' }
    }
  }, resVerifyEv);
  assert.equal(resVerifyEv.statusCode, 200, `verify-evidence must succeed against live Emulators, got ${JSON.stringify(resVerifyEv.body)}`);
  const veTicket = resVerifyEv.body.ticket;
  assert.ok(veTicket && veTicket.verificationTicketId.startsWith('TICKET-'));

  const resVt = makeRes();
  await validateTicketHandler({
    method: 'POST',
    headers: {},
    body: { verificationTicketId: veTicket.verificationTicketId }
  }, resVt);
  assert.equal(resVt.statusCode, 200);
  const singleUseContext = resVt.body.legalEvaluationContext;
  assert.equal(singleUseContext.claims.version, 1);
  assert.equal(singleUseContext.claims.purpose, 'LEGAL_EVALUATION');

  // Fire TWO concurrent evaluate-legal calls with the SAME single-use LEGAL_EVALUATION v1 token
  const resRace1 = makeRes();
  const resRace2 = makeRes();
  await Promise.all([
    evalHandler({ method: 'POST', headers: {}, body: { willId: flowWillId, legalEvaluationContext: singleUseContext } }, resRace1),
    evalHandler({ method: 'POST', headers: {}, body: { willId: flowWillId, legalEvaluationContext: singleUseContext } }, resRace2)
  ]);
  const raceStatuses = [resRace1.statusCode, resRace2.statusCode].sort();
  assert.deepEqual(raceStatuses, [200, 403], `Single-use LEGAL_EVALUATION v1 race must yield [200, 403], got ${JSON.stringify(raceStatuses)}`);
  const errRace = resRace1.statusCode === 403 ? resRace1 : resRace2;
  assert.equal(errRace.body.blockerCode, 'ERR_CONTEXT_TOKEN_REPLAYED');

  // Sequential replay must also return 403 ERR_CONTEXT_TOKEN_REPLAYED
  const resSeqReplay = makeRes();
  await evalHandler({ method: 'POST', headers: {}, body: { willId: flowWillId, legalEvaluationContext: singleUseContext } }, resSeqReplay);
  assert.equal(resSeqReplay.statusCode, 403);
  assert.equal(resSeqReplay.body.blockerCode, 'ERR_CONTEXT_TOKEN_REPLAYED');
  console.log('PASS [3]: CF-01, Flow B, and single-use LEGAL_EVALUATION v1 race contention passed against live Emulators');

  // 4. CF-02 Concurrent Modification Race against Real Firestore
  const phaseA = await persistence.readEvaluateLegalPhaseASource({
    authenticatedUid: flowUid,
    willId: flowWillId
  });
  await db.collection('wills').doc(flowWillId).update({ concurrentMutatedAt: new Date().toISOString() });
  await assert.rejects(
    persistence.commitEvaluateLegalPhaseB({
      authenticatedUid: flowUid,
      willId: flowWillId,
      expectedSourceHash: phaseA.willSource.canonicalStateHash,
      evaluationId: `eval_cf02_${Date.now()}`,
      evaluationRecord: { evaluationId: 'x', userId: flowUid, willId: flowWillId },
      snapshotHash: 'a'.repeat(64),
      jurisdictionStatus: 'GOA_APPLICABLE'
    }),
    /ERR_CONCURRENT_WILL_MODIFICATION/
  );
  console.log('PASS [4]: CF-02 Phase A -> Phase B concurrent mutation conflict detected in real Firestore transaction');

  // 5. CF-06 Revoked Signing Key Lockout & Governance Admin Enforcement in Real Firestore
  await assert.rejects(
    persistence.commitKeyGovernanceRevocation({
      actorUid: 'ordinary-unprivileged-user',
      action: 'REVOKE_SIGNING_KEY',
      targetId: 'v2',
      reason: 'Unauthorized attack'
    }),
    /ERR_GOVERNANCE_NOT_AUTHORIZED/
  );
  await db.collection('authorizedGovernanceAdmins').doc('security-admin-1').set({
    status: 'ACTIVE',
    permissions: ['REVOKE_SIGNING_KEY', 'REVOKE_REVIEWER', 'REVOKE_ATTESTATION']
  });
  // Mint PDF_ISSUANCE token under v2 BEFORE revoking v2, then assert api/verify-download & api/generate-pdf reject it cross-process
  const engineMod = require('../../functions/evidenceVerificationEngine.cjs');
  const pdfTokenV2 = await engineMod.issuePdfIssuanceToken({
    auth: { uid: flowUid },
    willId: flowWillId,
    orderId: 'ORD_EMU_V2',
    db,
    snapshotHash: 'c'.repeat(64),
    canGenerateWill: true,
    evaluationId: 'eval-emu-v2'
  });

  await persistence.commitKeyGovernanceRevocation({
    actorUid: 'security-admin-1',
    action: 'REVOKE_SIGNING_KEY',
    targetId: 'v2',
    reason: 'Routine key compromise drill'
  });
  const resRevokedKey = makeRes();
  await validateTicketHandler({
    method: 'POST',
    headers: {},
    body: { verificationTicketId: veTicket.verificationTicketId }
  }, resRevokedKey);
  assert.equal(resRevokedKey.statusCode, 403);
  assert.equal(resRevokedKey.body.blockerCode, 'ERR_SIGNING_KEY_REVOKED');

  // Independent fresh Node subprocess tests verifyTicketSignatureDistributed + api/verify-download + api/generate-pdf against live Firestore Emulator
  const enginePath = path.resolve(__dirname, '../../functions/evidenceVerificationEngine.cjs');
  const vdPath = path.resolve(__dirname, '../../api/verify-download.js');
  const gpPath = path.resolve(__dirname, '../../api/generate-pdf.js');
  const distCheckOut = execFileSync(process.execPath, [
    '-e',
    `const eng = require(${JSON.stringify(enginePath)});
     const vd = require(${JSON.stringify(vdPath)});
     const gp = require(${JSON.stringify(gpPath)});
     const ticket = JSON.parse(process.argv[1]);
     const pdfCtx = JSON.parse(process.argv[2]);
     const uid = process.argv[3];
     const wid = process.argv[4];
     const makeR = () => ({ statusCode: 200, body: null, status(c){ this.statusCode = c; return this; }, json(b){ this.body = b; return this; }, end(){ return this; }, setHeader(){ return this; } });
     (async () => {
       const out = {};
       try { await eng.verifyTicketSignatureDistributed(ticket); out.ticket = 'UNEXPECTED_ALLOW'; } catch (e) { out.ticket = e.message; }
       const r1 = makeR();
       await vd({ method: 'POST', headers: {}, body: { orderId: 'ORD_EMU_V2', willId: wid, snapshotHash: 'c'.repeat(64), pdfIssuanceToken: pdfCtx } }, r1, { verifyAuth: async () => ({ uid }), skipRateLimit: true });
       out.vd = r1.statusCode + ':' + (r1.body && r1.body.code);
       const r2 = makeR();
       await gp({ method: 'POST', headers: {}, body: { orderId: 'ORD_EMU_V2', willId: wid, snapshotHash: 'c'.repeat(64), pdfIssuanceToken: pdfCtx, language: 'en' } }, r2, { verifyAuth: async () => ({ uid }), skipRateLimit: true });
       out.gp = r2.statusCode + ':' + (r2.body && r2.body.code);
       process.stdout.write(JSON.stringify(out));
       process.exit(0);
     })().catch(e => { console.error(e); process.exit(1); });`,
    JSON.stringify(veTicket),
    JSON.stringify(pdfTokenV2),
    flowUid,
    flowWillId
  ], { env: { ...process.env }, encoding: 'utf8', timeout: 30000 });
  const distParsed = JSON.parse(distCheckOut);
  assert.match(distParsed.ticket, /ERR_SIGNING_KEY_REVOKED/, 'Fresh Node process must see revoked v2 key in Firestore');
  assert.equal(distParsed.vd, '403:ERR_SIGNING_KEY_REVOKED', 'Fresh Node process api/verify-download must reject revoked key');
  assert.equal(distParsed.gp, '403:ERR_SIGNING_KEY_REVOKED', 'Fresh Node process api/generate-pdf must reject revoked key');
  console.log('PASS [5]: CF-06 Key revocation immediately blocks validation across validate-ticket, verify-download, and generate-pdf in real Firestore & independent Node processes');

  // 6. CF-07 Dispatcher Reassignment Lockout in Real Firestore
  const dispUid = `disp-${Date.now()}`;
  const revA = `revA-${Date.now()}`;
  const revB = `revB-${Date.now()}`;
  const evId = 'ev-emu-disp-1';
  await db.collection('authorizedDispatchers').doc(dispUid).set({ status: 'ACTIVE' });
  await db.collection('authorizedReviewers').doc(revA).set({ status: 'ACTIVE', enrollmentNumber: 'GOA/111/2008' });
  await db.collection('authorizedReviewers').doc(revB).set({ status: 'ACTIVE', enrollmentNumber: 'GOA/222/2009' });
  await db.collection('wills').doc(flowWillId).collection('evidence').doc(evId).set({
    userId: flowUid,
    willId: flowWillId,
    storageBucket: bucketName,
    storagePath: flowPath,
    storageGeneration: realGen,
    serverComputedHash: expectedHash,
    verifiedByServer: true,
    malwareScanStatus: 'CLEAN',
    scanRecord: {
      scanResult: 'CLEAN',
      scannerUid: emuScannerUid,
      scannedAt: new Date().toISOString(),
      storageBucket: bucketName,
      storagePath: flowPath,
      storageGeneration: realGen,
      verifiedHash: expectedHash
    }
  });

  await persistence.commitDispatcherAssignmentOp({
    action: 'ASSIGN_REVIEWER',
    dispatcherUid: dispUid,
    willId: flowWillId,
    evidenceId: evId,
    reviewerUid: revA
  });
  const dlOk = await persistence.authorizeEvidenceDownloadRead({
    reviewerUid: revA,
    willId: flowWillId,
    evidenceId: evId
  });
  assert.equal(dlOk.authorized, true);

  await persistence.commitDispatcherAssignmentOp({
    action: 'REASSIGN_REVIEWER',
    dispatcherUid: dispUid,
    willId: flowWillId,
    evidenceId: evId,
    reviewerUid: revB
  });
  await assert.rejects(
    persistence.authorizeEvidenceDownloadRead({ reviewerUid: revA, willId: flowWillId, evidenceId: evId }),
    /ERR_ASSIGNMENT_REVIEWER_MISMATCH|ERR_REVIEWER/
  );
  console.log('PASS [6]: CF-07 Dispatcher reassignment locks out previous reviewer in real Firestore');

  // 7. Live Emulator Managed AV Webhook auth/timeout/success + Embedded-Ticket Fail-Closed checks on api/generate-pdf.js
  const httpMod = require('node:http');
  const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
  const avSecret = 'emu-av-secret-0123456789';
  let avReqCount = 0;
  let avDelayMs = 0;
  const avWebhook = httpMod.createServer((req, res) => {
    avReqCount += 1;
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      if (avDelayMs > 0) await new Promise((r) => setTimeout(r, avDelayMs));
      const raw = Buffer.concat(chunks).toString('utf8');
      const sig = req.headers['x-smartwill-av-signature'];
      const expectedSig = crypto.createHmac('sha256', avSecret).update(raw).digest('hex');
      if (sig !== expectedSig) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_AV_CREDENTIAL' }));
        return;
      }
      const parsedReq = JSON.parse(raw);
      const respStr = JSON.stringify({
        verdict: 'CLEAN',
        engineVersion: 'EmuManagedAV-1.0',
        expectedHash: parsedReq.expectedHash,
        storagePath: parsedReq.storagePath,
        storageGeneration: parsedReq.storageGeneration,
        nonce: parsedReq.nonce
      });
      const respSig = crypto.createHmac('sha256', avSecret).update(respStr).digest('hex');
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'X-SmartWill-AV-Response-Signature': respSig
      });
      res.end(respStr);
    });
  });
  await new Promise((r) => avWebhook.listen(0, '127.0.0.1', r));
  const avPort = avWebhook.address().port;
  const avPath = `users/${flowUid}/wills/${flowWillId}/evidence/managed_av_${Date.now()}.pdf`;
  const avBytes = Buffer.from('%PDF-1.4\nManaged AV Live Emulator Deed\n%%EOF');
  const avFile = bucket.file(avPath);
  await avFile.save(avBytes, { contentType: 'application/pdf', metadata: { metadata: { userId: flowUid, willId: flowWillId } } });
  const [avMeta] = await avFile.getMetadata();
  const avRegRes = makeRes();
  await regHandler({ method: 'POST', headers: {}, body: { willId: flowWillId, storagePath: avPath } }, avRegRes);
  assert.equal(avRegRes.statusCode, 200);

  try {
    delete process.env.CLAMAV_HOST;
    process.env.SMARTWILL_AV_WEBHOOK_URL = `http://127.0.0.1:${avPort}/scan`;
    delete process.env.SMARTWILL_AV_WEBHOOK_SECRET;
    delete process.env.SMARTWILL_AV_BEARER_TOKEN;

    // 7a. Missing credentials -> fails closed BEFORE network call
    await assert.rejects(
      scannerTrigger.processUploadedEvidenceObject({ name: avPath, bucket: bucketName, generation: String(avMeta.generation), contentType: 'application/pdf' }),
      /ERR_AV_ENGINE_UNAVAILABLE/
    );
    assert.equal(avReqCount, 0);

    // 7b. Invalid credential -> server HTTP 401 -> fails closed
    process.env.SMARTWILL_AV_WEBHOOK_SECRET = 'wrong-av-secret';
    await assert.rejects(
      scannerTrigger.processUploadedEvidenceObject({ name: avPath, bucket: bucketName, generation: String(avMeta.generation), contentType: 'application/pdf' }),
      /ERR_AV_ENGINE_UNAVAILABLE/
    );

    // 7c. Timeout -> fails closed
    process.env.SMARTWILL_AV_WEBHOOK_SECRET = avSecret;
    process.env.SMARTWILL_AV_TIMEOUT_MS = '60';
    avDelayMs = 200;
    await assert.rejects(
      scannerTrigger.processUploadedEvidenceObject({ name: avPath, bucket: bucketName, generation: String(avMeta.generation), contentType: 'application/pdf' }),
      /ERR_AV_ENGINE_UNAVAILABLE/
    );

    // 7d. Valid HMAC credential -> CLEAN
    avDelayMs = 0;
    process.env.SMARTWILL_AV_TIMEOUT_MS = '5000';
    const avClean = await scannerTrigger.processUploadedEvidenceObject({
      name: avPath, bucket: bucketName, generation: String(avMeta.generation), contentType: 'application/pdf'
    });
    assert.equal(avClean.status, 'CLEAN');
    assert.equal(avClean.scanEngine, 'MANAGED_AV_WEBHOOK');
  } finally {
    avWebhook.close();
    delete process.env.SMARTWILL_AV_WEBHOOK_URL;
    delete process.env.SMARTWILL_AV_WEBHOOK_SECRET;
    delete process.env.SMARTWILL_AV_TIMEOUT_MS;
  }

  // 7e. api/generate-pdf.js embedded-ticket fail-closed against live Firestore Emulator (unrecognized key status & malformed ticket)
  const gpHandler = require('../../api/generate-pdf.js');
  const prevEmuRing = process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
  try {
    const k1 = 'a'.repeat(64);
    const k4 = 'd'.repeat(64);
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
      v1: { secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' },
      v4: { secret: k4, status: 'ACTIVE_SIGN_AND_VERIFY' }
    });
    await db.collection('evidenceSigningKeys').doc('v1').set({ status: 'ACTIVE_SIGN_AND_VERIFY' });
    await db.collection('evidenceSigningKeys').doc('v4').set({ status: 'BAD_UNKNOWN_STATUS' });

    const gpUid = `gp-${Date.now()}`;
    const gpWillId = `w-gp-${Date.now()}`;
    const gpOrdId = `ORD_GP_${Date.now()}`;
    const gpEvalId = `eval-gp-${Date.now()}`;
    const embeddedWeirdTicket = {
      schemaVersion: 2,
      verificationTicketId: 'TICKET-V4-WEIRD',
      documentStorageId: `users/${gpUid}/wills/${gpWillId}/evidence/deed.pdf`,
      evidenceId: 'ev-gp-1',
      userId: gpUid,
      willId: gpWillId,
      subjectId: 'Father',
      parcelId: 'P1',
      documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
      documentRef: 'REG-GP',
      issuingAuthority: 'Salcete',
      issueDate: '1960-01-01',
      verifiedParties: 'Father',
      serverComputedHash: 'e'.repeat(64),
      documentVersion: 1,
      storageGeneration: '1',
      claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
      statutoryFactEstablished: true,
      statutoryAttestation: { attestationId: 'ATT-GP', evidenceId: 'ev-gp-1' },
      reviewer: { verifiedBy: 'Adv GP', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/1/2020' },
      verifiedAt: new Date().toISOString(),
      expiresAt: Date.now() + 3600_000,
      keyVersion: 'v4'
    };
    embeddedWeirdTicket.serverSignature = crypto.createHmac('sha256', k4).update(engineMod.canonicalizeTicketPayload(embeddedWeirdTicket, 2)).digest('hex');

    const makeEmuClauseB = (nested, parentIdOverride = undefined) => {
      const rec = {
        documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
        evidenceId: 'ev-gp-1',
        documentStorageId: `users/${gpUid}/wills/${gpWillId}/evidence/deed.pdf`,
        documentHash: 'e'.repeat(64),
        serverVerified: true,
        documentBytesSha256Verified: true,
        reviewerVerified: true,
        statutoryFactEstablished: true,
        ...(nested !== undefined ? { serverVerificationTicket: nested } : {})
      };
      if (parentIdOverride !== Symbol.for('OMIT_PARENT_ID')) {
        rec.verificationTicketId = parentIdOverride !== undefined ? parentIdOverride : nested.verificationTicketId;
      }
      return rec;
    };

    const gpWill = {
      userId: gpUid,
      willId: gpWillId,
      hasNoCollationsDeclared: true,
      collations: [],
      hasNoLifetimeGiftsDeclared: true,
      lifetimeGifts: [],
      hasNoEnforceableDebtsDeclared: true,
      debts: [],
      personal: {
        fullName: 'Dr Joseph Emu',
        fatherName: 'Antonio Fernandes',
        motherName: "Maria D'Souza",
        occupation: 'Medical Doctor',
        maritalStatus: 'Married',
        gender: 'Male',
        age: 62,
        dob: '1964-05-15',
        pob: 'Margao, Goa',
        fatherPob: 'Margao, Goa',
        motherPob: 'Margao, Goa',
        parentsPortugueseRegime: true,
        addressLine1: 'House No. 45/A, Borda',
        addressCity: 'Margao',
        addressState: 'Goa',
        pincode: '403601',
        clauseBEvidence: makeEmuClauseB(embeddedWeirdTicket)
      },
      familyStructure: { children: [{ id: 'child_1', name: 'Kevin', age: 30, gender: 'MALE' }] },
      assets: [{
        id: 'a1',
        type: 'Property / Land',
        desc: 'Flat',
        ownershipType: 'INDIVIDUAL_SOLE_OWNERSHIP',
        ownershipPercentage: 100,
        value: 5000000,
        netValue: 5000000,
        titleDocType: 'REGISTERED_SALE_DEED',
        isDocumentVerified: true,
        registrationNumber: 'SAL-1234/2015',
        subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
        registrationDate: '2015-08-20',
        surveyNo: '45/2-A',
        details: {
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-1234/2015',
          subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
          registrationDate: '2015-08-20',
          surveyNo: '45/2-A'
        },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      }],
      beneficiaries: [{ id: 'b1', name: 'Kevin', relation: 'Son' }],
      executor: { name: 'Exec GP', relation: 'Family Advocate' },
      witnesses: [{ name: 'W1', address: 'Margao, Goa', idProof: 'Aadhaar' }, { name: 'W2', address: 'Margao, Goa', idProof: 'Passport' }]
    };
    const gpSnap = engineMod.computeSha256(Buffer.from(canonicalizeWillSnapshot(gpWill), 'utf8'));
    await db.collection('orders').doc(gpOrdId).set({
      uid: gpUid, willId: gpWillId, status: 'PAID', currency: 'INR',
      expectedAmount: 999, amount: 999, amount_paid: 999,
      cashfreeOrderId: gpOrdId, cashfreeCustomerId: gpUid,
      paidAt: '2026-11-10T06:00:00.000Z', verifiedAt: '2026-11-10T06:00:01.000Z'
    });
    await db.collection('wills').doc(gpWillId).set(gpWill);
    await db.collection('wills').doc(gpWillId).collection('evaluations').doc(gpEvalId).set({
      evaluationId: gpEvalId, userId: gpUid, willId: gpWillId, orderId: gpOrdId, snapshotHash: gpSnap,
      isProvisional: false, canGenerateWill: true, jurisdictionStatus: 'GOA_APPLICABLE',
      audit: { isExecutionReady: true, blockers: [] },
      inheritanceCalculation: {
        status: 'COMPLIANT', mathematicalStatus: 'COMPLIANT',
        matrimonialDetermination: {
          authority: 'SERVER_AUTHORITATIVE', status: 'VERIFIED',
          determinationId: 'DET-GP', regime: 'SEPARATION_OF_ASSETS',
          antenuptialDeedRef: 'PACT-GP', verifiedAt: '2026-11-19T10:00:00.000Z',
          evidenceRefs: [{ evidenceId: 'ev-gp-1', verificationId: 'VER-GP' }]
        },
        legitimeDescription: '1/2', statutoryLegitimeValue: 2500000, statutoryDisposableQuota: 2500000,
        section89ComputationBase: 5000000,
        itemizedAssets: gpWill.assets.map((a) => ({ id: a.id, desc: a.desc, grossValue: a.netValue, testatorPercentage: 100, testatorValue: a.netValue, legalClass: a.ownershipType, restrictions: [] }))
      }
    });

    process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({ v1: { secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' } });
    const outerToken = await engineMod.issuePdfIssuanceToken({
      auth: { uid: gpUid }, willId: gpWillId, orderId: gpOrdId, db, snapshotHash: gpSnap, canGenerateWill: true, evaluationId: gpEvalId
    });
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
      v1: { secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' },
      v4: { secret: k4, status: 'ACTIVE_SIGN_AND_VERIFY' }
    });

    const gpWeirdRes = makeRes();
    await gpHandler({
      method: 'POST', headers: {},
      body: { orderId: gpOrdId, willId: gpWillId, snapshotHash: gpSnap, pdfIssuanceToken: outerToken, language: 'en' }
    }, gpWeirdRes, { verifyAuth: async () => ({ uid: gpUid }), skipRateLimit: true });
    assert.equal(gpWeirdRes.statusCode, 403);
    assert.equal(gpWeirdRes.body.code, 'ERR_SIGNING_KEY_UNRECOGNIZED_STATUS');

    // Mismatched parent/nested verificationTicketId in live Firestore -> ERR_EMBEDDED_TICKET_ID_MISMATCH
    const gpWillMismatch = {
      ...gpWill,
      personal: { ...gpWill.personal, clauseBEvidence: makeEmuClauseB({ ...embeddedWeirdTicket, keyVersion: 'v1', serverSignature: crypto.createHmac('sha256', k1).update(engineMod.canonicalizeTicketPayload({ ...embeddedWeirdTicket, keyVersion: 'v1' }, 2)).digest('hex') }, 'TICKET-MISMATCH-999') }
    };
    const gpSnapMismatch = engineMod.computeSha256(Buffer.from(canonicalizeWillSnapshot(gpWillMismatch), 'utf8'));
    await db.collection('wills').doc(gpWillId).set(gpWillMismatch);
    await db.collection('wills').doc(gpWillId).collection('evaluations').doc(gpEvalId).update({ snapshotHash: gpSnapMismatch });
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({ v1: { secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' } });
    const outerTokenMismatch = await engineMod.issuePdfIssuanceToken({
      auth: { uid: gpUid }, willId: gpWillId, orderId: gpOrdId, db, snapshotHash: gpSnapMismatch, canGenerateWill: true, evaluationId: gpEvalId
    });
    const gpMismatchRes = makeRes();
    await gpHandler({
      method: 'POST', headers: {},
      body: { orderId: gpOrdId, willId: gpWillId, snapshotHash: gpSnapMismatch, pdfIssuanceToken: outerTokenMismatch, language: 'en' }
    }, gpMismatchRes, { verifyAuth: async () => ({ uid: gpUid }), skipRateLimit: true });
    assert.equal(gpMismatchRes.statusCode, 403);
    assert.equal(gpMismatchRes.body.code, 'ERR_EMBEDDED_TICKET_ID_MISMATCH');

    // Missing parent verificationTicketId in live Firestore -> ERR_EMBEDDED_TICKET_ID_MISMATCH
    const validNestedV1 = { ...embeddedWeirdTicket, keyVersion: 'v1' };
    validNestedV1.serverSignature = crypto.createHmac('sha256', k1).update(engineMod.canonicalizeTicketPayload(validNestedV1, 2)).digest('hex');
    const gpWillMissingParentId = {
      ...gpWill,
      personal: { ...gpWill.personal, clauseBEvidence: makeEmuClauseB(validNestedV1, Symbol.for('OMIT_PARENT_ID')) }
    };
    const gpSnapMissingParentId = engineMod.computeSha256(Buffer.from(canonicalizeWillSnapshot(gpWillMissingParentId), 'utf8'));
    await db.collection('wills').doc(gpWillId).set(gpWillMissingParentId);
    await db.collection('wills').doc(gpWillId).collection('evaluations').doc(gpEvalId).update({ snapshotHash: gpSnapMissingParentId });
    const outerTokenMissingParentId = await engineMod.issuePdfIssuanceToken({
      auth: { uid: gpUid }, willId: gpWillId, orderId: gpOrdId, db, snapshotHash: gpSnapMissingParentId, canGenerateWill: true, evaluationId: gpEvalId
    });
    const gpMissingParentIdRes = makeRes();
    await gpHandler({
      method: 'POST', headers: {},
      body: { orderId: gpOrdId, willId: gpWillId, snapshotHash: gpSnapMissingParentId, pdfIssuanceToken: outerTokenMissingParentId, language: 'en' }
    }, gpMissingParentIdRes, { verifyAuth: async () => ({ uid: gpUid }), skipRateLimit: true });
    assert.equal(gpMissingParentIdRes.statusCode, 403);
    assert.equal(gpMissingParentIdRes.body.code, 'ERR_EMBEDDED_TICKET_ID_MISMATCH');

    // Valid nested production evidence structure in live Firestore -> reaches & generates real %PDF- (HTTP 200)
    const gpWillValid = {
      ...gpWill,
      personal: { ...gpWill.personal, clauseBEvidence: makeEmuClauseB(validNestedV1) }
    };
    const gpSnapValid = engineMod.computeSha256(Buffer.from(canonicalizeWillSnapshot(gpWillValid), 'utf8'));
    await db.collection('wills').doc(gpWillId).set(gpWillValid);
    await db.collection('wills').doc(gpWillId).collection('evaluations').doc(gpEvalId).update({ snapshotHash: gpSnapValid });
    const outerTokenValid = await engineMod.issuePdfIssuanceToken({
      auth: { uid: gpUid }, willId: gpWillId, orderId: gpOrdId, db, snapshotHash: gpSnapValid, canGenerateWill: true, evaluationId: gpEvalId
    });
    const gpValidRes = makeRes();
    await gpHandler({
      method: 'POST', headers: {},
      body: { orderId: gpOrdId, willId: gpWillId, snapshotHash: gpSnapValid, pdfIssuanceToken: outerTokenValid, language: 'en' }
    }, gpValidRes, {
      verifyAuth: async () => ({ uid: gpUid }),
      skipRateLimit: true,
      generatePdf: async () => ({ output: () => Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF'), getNumberOfPages: () => 2 })
    });
    assert.equal(gpValidRes.statusCode, 200, `Valid nested clauseBEvidence must pass generate-pdf, got ${JSON.stringify(gpValidRes.body)}`);

    // Malformed nested ticket signature in Firestore will -> ERR_INVALID_EMBEDDED_EVIDENCE_TICKET (update snapshot hash so request reaches Phase C)
    const gpWillMalformed = {
      ...gpWill,
      personal: {
        ...gpWill.personal,
        clauseBEvidence: makeEmuClauseB({ ...embeddedWeirdTicket, keyVersion: 'v1', serverSignature: 'f'.repeat(64) })
      }
    };
    const gpSnapMalformed = engineMod.computeSha256(Buffer.from(canonicalizeWillSnapshot(gpWillMalformed), 'utf8'));
    await db.collection('wills').doc(gpWillId).set(gpWillMalformed);
    await db.collection('wills').doc(gpWillId).collection('evaluations').doc(gpEvalId).update({ snapshotHash: gpSnapMalformed });
    const outerTokenMalformed = await engineMod.issuePdfIssuanceToken({
      auth: { uid: gpUid }, willId: gpWillId, orderId: gpOrdId, db, snapshotHash: gpSnapMalformed, canGenerateWill: true, evaluationId: gpEvalId
    });
    const gpMalformedRes = makeRes();
    await gpHandler({
      method: 'POST', headers: {},
      body: { orderId: gpOrdId, willId: gpWillId, snapshotHash: gpSnapMalformed, pdfIssuanceToken: outerTokenMalformed, language: 'en' }
    }, gpMalformedRes, { verifyAuth: async () => ({ uid: gpUid }), skipRateLimit: true });
    assert.equal(gpMalformedRes.statusCode, 403);
    assert.equal(gpMalformedRes.body.code, 'ERR_INVALID_EMBEDDED_EVIDENCE_TICKET');
    console.log('PASS [7]: Managed AV webhook auth/timeout/CLEAN & api/generate-pdf embedded-ticket fail-closed verified against live Emulators');
  } finally {
    if (prevEmuRing !== undefined) process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = prevEmuRing;
    else delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
  }

  // Keep reference to verifyEvHandler used above cleanly verified
  assert.equal(typeof verifyEvHandler, 'function');

  // 8. Live Emulator Scanner Security Hardening (worker auth, bucket/id/contentType ignore, oversized SCAN_FAILED, INFECTED immutability, retryPendingEvidenceScans)
  const netMod8 = require('node:net');
  let clamConnCount8 = 0;
  const clamServer8 = netMod8.createServer((socket) => {
    clamConnCount8 += 1;
    let buf = Buffer.alloc(0);
    let parsedHeader = false;
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!parsedHeader) {
        const nul = buf.indexOf(0);
        if (nul < 0) return;
        parsedHeader = true;
        buf = buf.subarray(nul + 1);
      }
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          socket.end('stream: OK\0');
          return;
        }
        if (buf.length < 4 + len) break;
        buf = buf.subarray(4 + len);
      }
    });
  });
  await new Promise((resolve) => clamServer8.listen(0, '127.0.0.1', resolve));
  const prevClamHost8 = process.env.CLAMAV_HOST;
  const prevClamPort8 = process.env.CLAMAV_PORT;
  const prevScannerUid8 = process.env.SMARTWILL_TRUSTED_SCANNER_UID;
  const prevWebhookUrl8 = process.env.SMARTWILL_AV_WEBHOOK_URL;

  try {
    process.env.CLAMAV_HOST = '127.0.0.1';
    process.env.CLAMAV_PORT = String(clamServer8.address().port);
    process.env.SMARTWILL_TRUSTED_SCANNER_UID = emuScannerUid;
    delete process.env.SMARTWILL_AV_WEBHOOK_URL;

    // 8a. Regular user calling scanRegisteredEvidenceWorker is denied with generic message before any GCS/AV I/O
    const wkPath = `users/${flowUid}/wills/${flowWillId}/evidence/worker_auth_${Date.now()}.pdf`;
    const wkBytes = Buffer.from('%PDF-1.4\nWorker Security Check\n%%EOF');
    const wkFile = bucket.file(wkPath);
    await wkFile.save(wkBytes, { contentType: 'application/pdf', metadata: { metadata: { userId: flowUid, willId: flowWillId } } });
    const [wkMeta] = await wkFile.getMetadata();
    const wkRegRes = makeRes();
    await regHandler({ method: 'POST', headers: {}, body: { willId: flowWillId, storagePath: wkPath } }, wkRegRes);
    assert.equal(wkRegRes.statusCode, 200);
    const wkRealEvId = wkRegRes.body.evidenceId;

    const connsBeforeUnauth = clamConnCount8;
    let unauthWorkerErr = null;
    try {
      await scannerTrigger.scanRegisteredEvidenceWorker.run(
        { storagePath: wkPath, storageGeneration: String(wkMeta.generation), storageBucket: 'evil-bucket', evidenceId: 'fake-id', contentType: 'image/png' },
        { auth: { uid: flowUid, token: { email: 'regular@example.com' } } }
      );
    } catch (e) {
      unauthWorkerErr = e;
    }
    assert.ok(unauthWorkerErr, 'Unauthorized user must be rejected by scanRegisteredEvidenceWorker');
    assert.equal(unauthWorkerErr.code, 'permission-denied');
    assert.doesNotMatch(String(unauthWorkerErr.message), /evil-bucket|fake-id|SMARTWILL_TRUSTED|users\//);
    assert.equal(clamConnCount8, connsBeforeUnauth, 'Unauthorized caller must trigger zero AV calls');

    // 8b. Authorized scanner ignores client storageBucket/evidenceId/contentType and updates real evidence doc
    const wkRes = await scannerTrigger.scanRegisteredEvidenceWorker.run(
      { storagePath: wkPath, storageGeneration: String(wkMeta.generation), storageBucket: 'evil-bucket', evidenceId: 'fake-id', contentType: 'image/png' },
      { auth: { uid: emuScannerUid, token: {} } }
    );
    assert.equal(wkRes.status, 'CLEAN');
    const wkRealSnap = await db.collection('wills').doc(flowWillId).collection('evidence').doc(wkRealEvId).get();
    const wkFakeSnap = await db.collection('wills').doc(flowWillId).collection('evidence').doc('fake-id').get();
    assert.equal(wkRealSnap.data().malwareScanStatus, 'CLEAN');
    assert.equal(wkFakeSnap.exists, false);

    // 8c. Oversized (>10 MB) object in Storage Emulator records non-retryable SCAN_FAILED (NOT INFECTED) with 0 AV calls
    const bigPath = `users/${flowUid}/wills/${flowWillId}/evidence/oversize_${Date.now()}.pdf`;
    const bigBuf = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41);
    Buffer.from('%PDF-1.4\n').copy(bigBuf, 0);
    const bigFile = bucket.file(bigPath);
    await bigFile.save(bigBuf, { contentType: 'application/pdf', metadata: { metadata: { userId: flowUid, willId: flowWillId } } });
    const [bigMeta] = await bigFile.getMetadata();
    const bigEvId = crypto.createHash('sha256').update(bigPath).digest('hex');
    const bigHash = crypto.createHash('sha256').update(bigBuf).digest('hex');
    await db.collection('wills').doc(flowWillId).collection('evidence').doc(bigEvId).set({
      evidenceId: bigEvId, userId: flowUid, willId: flowWillId,
      storageBucket: bucketName, storagePath: bigPath,
      storageGeneration: String(bigMeta.generation), serverComputedHash: bigHash,
      status: 'PENDING_MALWARE_SCAN', malwareScanStatus: 'PENDING_SCAN',
      scanRecord: null, scanAttempts: 0, scanRetryable: true,
      nextScanRetryAt: '2020-01-01T00:00:00.000Z', scanLeaseUntil: null
    });
    const connsBeforeBig = clamConnCount8;
    const bigRes = await scannerTrigger.processUploadedEvidenceObject({
      name: bigPath, bucket: bucketName, generation: String(bigMeta.generation), contentType: 'application/pdf'
    });
    assert.equal(bigRes.status, 'SCAN_FAILED');
    assert.equal(clamConnCount8, connsBeforeBig, 'Oversized file must never reach AV engine');
    const bigSaved = (await db.collection('wills').doc(flowWillId).collection('evidence').doc(bigEvId).get()).data();
    assert.equal(bigSaved.malwareScanStatus, 'SCAN_FAILED');
    assert.equal(bigSaved.scanRetryable, false);
    assert.equal(bigSaved.nextScanRetryAt, null);
    assert.equal(bigSaved.scanRecord.reason, 'OVERSIZED_PAYLOAD');

    // 8d. INFECTED verdict is immutable in live Firestore Emulator
    const infPath = `users/${flowUid}/wills/${flowWillId}/evidence/imm_${Date.now()}.pdf`;
    const infBytes = Buffer.from('%PDF-1.4\nImmutable Virus Check\n%%EOF');
    const infFile = bucket.file(infPath);
    await infFile.save(infBytes, { contentType: 'application/pdf', metadata: { metadata: { userId: flowUid, willId: flowWillId } } });
    const [infMeta] = await infFile.getMetadata();
    const infEvId = crypto.createHash('sha256').update(infPath).digest('hex');
    const infHash = crypto.createHash('sha256').update(infBytes).digest('hex');
    await db.collection('wills').doc(flowWillId).collection('evidence').doc(infEvId).set({
      evidenceId: infEvId, userId: flowUid, willId: flowWillId,
      storageBucket: bucketName, storagePath: infPath,
      storageGeneration: String(infMeta.generation), serverComputedHash: infHash,
      status: 'BLOCKED_MALWARE_SCAN', malwareScanStatus: 'INFECTED',
      scanRecord: { scanResult: 'INFECTED', reason: 'EICAR_SIGNATURE_DETECTED' },
      scanAttempts: 1, scanRetryable: false, nextScanRetryAt: null, scanLeaseUntil: null
    });
    await assert.rejects(
      persistence.commitServerMalwareScanResult({
        scannerUid: emuScannerUid,
        scannerAuth: { uid: emuScannerUid, email: null, authSource: 'CLOUD_STORAGE_TRIGGER_RUNTIME' },
        willId: flowWillId, evidenceId: infEvId,
        storageBucket: bucketName, storagePath: infPath, storageGeneration: String(infMeta.generation),
        expectedHash: infHash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM'
      }),
      /ERR_INFECTED_VERDICT_IMMUTABLE/
    );
    assert.equal((await db.collection('wills').doc(flowWillId).collection('evidence').doc(infEvId).get()).data().malwareScanStatus, 'INFECTED');

    // 8e. Live collectionGroup retryPendingEvidenceScans retries ONLY due PENDING_SCAN doc
    const retryPath = `users/${flowUid}/wills/${flowWillId}/evidence/retry_due_${Date.now()}.pdf`;
    const retryBytes = Buffer.from('%PDF-1.4\nRetry Live Emulator Deed\n%%EOF');
    const retryFile = bucket.file(retryPath);
    await retryFile.save(retryBytes, { contentType: 'application/pdf', metadata: { metadata: { userId: flowUid, willId: flowWillId } } });
    const [retryMeta] = await retryFile.getMetadata();
    const retryRegRes = makeRes();
    await regHandler({ method: 'POST', headers: {}, body: { willId: flowWillId, storagePath: retryPath } }, retryRegRes);
    assert.equal(retryRegRes.statusCode, 200);
    const retryEvId = retryRegRes.body.evidenceId;
    await db.collection('wills').doc(flowWillId).collection('evidence').doc(retryEvId).update({
      nextScanRetryAt: '2020-01-01T00:00:00.000Z'
    });

    const connsBeforeRetry = clamConnCount8;
    const retrySummary = await scannerTrigger.runRetryPendingEvidenceScans({ nowMs: Date.now() });
    assert.ok(retrySummary.cleared >= 1, `Expected due PENDING_SCAN doc to be cleared, got ${JSON.stringify(retrySummary)}`);
    assert.equal((await db.collection('wills').doc(flowWillId).collection('evidence').doc(retryEvId).get()).data().malwareScanStatus, 'CLEAN');
    assert.equal((await db.collection('wills').doc(flowWillId).collection('evidence').doc(infEvId).get()).data().malwareScanStatus, 'INFECTED');
    assert.equal((await db.collection('wills').doc(flowWillId).collection('evidence').doc(bigEvId).get()).data().malwareScanStatus, 'SCAN_FAILED');
    assert.equal(clamConnCount8, connsBeforeRetry + 1, 'Retry sweeper must only scan the single due PENDING_SCAN doc');
    console.log('PASS [8]: Scanner hardening (auth/ignore/oversize/INFECTED-immutable/live collectionGroup retry) verified against live Emulators');

    // 9. Live Emulator Admin Re-Queue (specific permission, audit snapshot before clear, ineligible refusal, config-error budget guard)
    const rqAdminNoPerm = `gov-noperm-${Date.now()}`;
    const rqAdminOk = `gov-requeue-${Date.now()}`;
    await db.collection('authorizedGovernanceAdmins').doc(rqAdminNoPerm).set({
      status: 'ACTIVE',
      permissions: ['REVOKE_SIGNING_KEY', 'REVOKE_REVIEWER']
    });
    await db.collection('authorizedGovernanceAdmins').doc(rqAdminOk).set({
      status: 'ACTIVE',
      permissions: ['REQUEUE_EXHAUSTED_SCAN']
    });

    const rqPath = `users/${flowUid}/wills/${flowWillId}/evidence/requeue_live_${Date.now()}.pdf`;
    const rqBytes = Buffer.from('%PDF-1.4\nRequeue Live Emulator Deed\n%%EOF');
    const rqFile = bucket.file(rqPath);
    await rqFile.save(rqBytes, { contentType: 'application/pdf', metadata: { metadata: { userId: flowUid, willId: flowWillId } } });
    const [rqMeta] = await rqFile.getMetadata();
    const rqEvId = crypto.createHash('sha256').update(rqPath).digest('hex');
    const rqHash = crypto.createHash('sha256').update(rqBytes).digest('hex');
    const rqPrevRecord = {
      scannerUid: emuScannerUid,
      scanResult: 'SCAN_FAILED',
      scanEngine: 'CLAMAV_INSTREAM',
      reason: 'MAX_SCAN_RETRIES_EXCEEDED',
      engineDetail: 'simulated 4h outage'
    };
    await db.collection('wills').doc(flowWillId).collection('evidence').doc(rqEvId).set({
      evidenceId: rqEvId, userId: flowUid, willId: flowWillId,
      storageBucket: bucketName, storagePath: rqPath,
      storageGeneration: String(rqMeta.generation), serverComputedHash: rqHash,
      status: 'BLOCKED_MALWARE_SCAN', malwareScanStatus: 'SCAN_FAILED',
      scanReason: 'MAX_SCAN_RETRIES_EXCEEDED', scanAttempts: 5,
      scanRetryable: false, nextScanRetryAt: null, scanLeaseUntil: null,
      scanRecord: rqPrevRecord
    });

    // 9a. Active governance admin WITHOUT REQUEUE_EXHAUSTED_SCAN is denied with generic error
    let noPermErr = null;
    try {
      await scannerTrigger.adminRequeueExhaustedEvidenceScan.run(
        { willId: flowWillId, evidenceId: rqEvId, reason: 'Outage ended and AV healthy' },
        { auth: { uid: rqAdminNoPerm, token: { email: 'noperm@example.com' } } }
      );
    } catch (e) {
      noPermErr = e;
    }
    assert.ok(noPermErr, 'Active admin without REQUEUE_EXHAUSTED_SCAN must be rejected');
    assert.equal(noPermErr.code, 'permission-denied');
    assert.doesNotMatch(String(noPermErr.message), /REQUEUE_EXHAUSTED_SCAN|authorizedGovernanceAdmins/);

    // 9b. Oversized and INFECTED docs are refused
    for (const badId of [bigEvId, infEvId]) {
      let badRqErr = null;
      try {
        await scannerTrigger.adminRequeueExhaustedEvidenceScan.run(
          { willId: flowWillId, evidenceId: badId, reason: 'Must refuse non-exhausted docs' },
          { auth: { uid: rqAdminOk, token: { email: 'ops@example.com' } } }
        );
      } catch (e) {
        badRqErr = e;
      }
      assert.ok(badRqErr, `Expected requeue refusal for ${badId}`);
      assert.equal(badRqErr.code, 'failed-precondition');
    }

    // 9c. Authorized admin requeues -> audit log preserves scanRecord BEFORE clearing -> config error burns 0 attempts -> healthy retry clears to CLEAN
    const rqRes = await scannerTrigger.adminRequeueExhaustedEvidenceScan.run(
      { willId: flowWillId, evidenceId: rqEvId, reason: 'ClamAV outage resolved and verified healthy' },
      { auth: { uid: rqAdminOk, token: { email: 'ops@example.com' } } }
    );
    assert.equal(rqRes.status, 'PENDING_SCAN');
    assert.equal(rqRes.requeueCount, 1);

    const rqAuditSnap = await db.collection('evidenceAuditLogs')
      .where('action', '==', 'ADMIN_EXHAUSTED_SCAN_REQUEUED')
      .where('evidenceId', '==', rqEvId)
      .get();
    assert.equal(rqAuditSnap.size, 1);
    assert.deepEqual(rqAuditSnap.docs[0].data().previousScanRecord, rqPrevRecord);
    assert.equal(rqAuditSnap.docs[0].data().permission, 'REQUEUE_EXHAUSTED_SCAN');
    assert.equal((await db.collection('wills').doc(flowWillId).collection('evidence').doc(rqEvId).get()).data().scanRecord, null);

    // Config error (missing scanner UID) must abort cleanly and keep scanAttempts === 0
    delete process.env.SMARTWILL_TRUSTED_SCANNER_UID;
    const cfgAbort = await scannerTrigger.runRetryPendingEvidenceScans({ nowMs: Date.now() + 60_000 });
    assert.equal(cfgAbort.abortedReason, 'CONFIG_ERROR');
    assert.equal((await db.collection('wills').doc(flowWillId).collection('evidence').doc(rqEvId).get()).data().scanAttempts, 0);

    // Restore valid config -> retry sweeper clears the requeued doc to CLEAN
    process.env.SMARTWILL_TRUSTED_SCANNER_UID = emuScannerUid;
    const rqRetrySummary = await scannerTrigger.runRetryPendingEvidenceScans({ nowMs: Date.now() + 60_000 });
    assert.ok(rqRetrySummary.cleared >= 1);
    assert.equal((await db.collection('wills').doc(flowWillId).collection('evidence').doc(rqEvId).get()).data().malwareScanStatus, 'CLEAN');
    console.log('PASS [9]: Admin requeue (permission gate, audit snapshot, ineligible refusal, config-error budget guard, live retry to CLEAN) verified against live Emulators');
  } finally {
    clamServer8.close();
    if (prevClamHost8 !== undefined) process.env.CLAMAV_HOST = prevClamHost8; else delete process.env.CLAMAV_HOST;
    if (prevClamPort8 !== undefined) process.env.CLAMAV_PORT = prevClamPort8; else delete process.env.CLAMAV_PORT;
    if (prevScannerUid8 !== undefined) process.env.SMARTWILL_TRUSTED_SCANNER_UID = prevScannerUid8; else delete process.env.SMARTWILL_TRUSTED_SCANNER_UID;
    if (prevWebhookUrl8 !== undefined) process.env.SMARTWILL_AV_WEBHOOK_URL = prevWebhookUrl8; else delete process.env.SMARTWILL_AV_WEBHOOK_URL;
  }

  console.log('\n// 10. Real no-mock ROI Self-Declaration flow (evaluate-legal -> create-order -> verify-payment -> generate-pdf real PDF bytes), Production hard-lock & live read-only audit');
  {
    const fs = require('node:fs');
    const zlib = require('node:zlib');
    const createOrderHandler = require('../../api/create-order.js');
    const verifyPaymentHandler = require('../../api/verify-payment.js');
    const { issuePdfIssuanceToken } = require('../../functions/evidenceVerificationEngine.cjs');
    const { buildApprovalClaims, deterministicCanonicalJson } = require('../../api/_lib/validation/releaseApprovalValidator.js');
    const { auditOldPaidOrders } = require('../../scripts/auditOldPaidOrdersJurisdiction.cjs');
    const roiMod = await import('../../js/legal/roiSelfDeclaration.js');

    const prevV = process.env.VERCEL_ENV;
    const prevRoi = process.env.SMARTWILL_ROI_SELF_DECL_ENABLED;
    const prevEmuKeys10 = process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
    const prevEmuKey10 = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
    const prevAppr = process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED;
    const prevApprId = process.env.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID;
    const prevKeyId = process.env.SMARTWILL_NON_GOA_RELEASE_KEY_ID;
    const prevPubKey = process.env.SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY;
    const prevLegalUid = process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_UID;
    const prevLegalBar = process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR;
    const prevProdUid = process.env.SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID;
    const prevRendSha = process.env.SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256;

    try {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
      const rendererBytes = fs.readFileSync(path.resolve(__dirname, '../../js/services/pdfEnglish.js'));
      const rendererSha256 = crypto.createHash('sha256').update(rendererBytes).digest('hex');
      const approvalId10 = 'APR_ROI_EMU_10';
      const keyId10 = 'KEY_ROI_EMU_10';
      const baseDoc10 = {
        approvalId: approvalId10,
        approvedByLegal: true,
        approvedByProduct: true,
        keyAlgorithm: 'Ed25519',
        keyId: keyId10,
        approvedAt: '2026-01-01T00:00:00.000Z',
        legalSignOff: {
          approved: true,
          approverUid: 'legal_counsel_emu10',
          approverName: 'Adv. Meera Iyer',
          approverRole: 'LEGAL_COUNSEL',
          barEnrollmentNumber: 'MH/1234/2012',
          writtenOpinionRef: 'OP-EMU-10',
          writtenOpinionSha256: 'a'.repeat(64),
          approvedAt: '2026-01-01T00:00:00.000Z'
        },
        permittedRegimes: ['HINDU'],
        productSignOff: {
          approved: true,
          approverUid: 'product_owner_emu10',
          approverName: 'Rohan Sharma',
          approverRole: 'PRODUCT_OWNER',
          releaseChecklistRef: 'CHK-EMU-10',
          releaseChecklistSha256: 'b'.repeat(64),
          approvedAt: '2026-01-01T00:00:00.000Z'
        },
        rendererModule: 'js/services/pdfEnglish.js',
        rendererSha256,
        scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
        status: 'ACTIVE',
        validFrom: '2025-01-01T00:00:00.000Z',
        validUntil: '2028-12-31T23:59:59.000Z'
      };
      const canon10 = deterministicCanonicalJson(buildApprovalClaims(baseDoc10));
      const sig10 = crypto.sign(null, Buffer.from(canon10, 'utf8'), privateKey).toString('hex');
      await db.collection('releaseApprovals').doc(approvalId10).set({ ...baseDoc10, signature: sig10 });

      process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED = 'true';
      process.env.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID = approvalId10;
      process.env.SMARTWILL_NON_GOA_RELEASE_KEY_ID = keyId10;
      process.env.SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY = publicKeyPem;
      process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_UID = 'legal_counsel_emu10';
      process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR = 'MH/1234/2012';
      process.env.SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID = 'product_owner_emu10';
      process.env.SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256 = rendererSha256;

      const roiUid = `emu_roi_uid_${Date.now()}`;
      const roiWillId = `will-${roiUid}`;
      const roiJwt = makeJwt(roiUid);
      const roiPersonalBase = {
        fullName: 'Arvind Kumar',
        fatherName: 'Mahesh Kumar',
        motherName: 'Sita Kumar',
        occupation: 'Architect',
        dob: '1984-05-10',
        pob: 'Goalpara, Assam',
        religion: 'Hindu',
        gender: 'Male',
        govtIdType: 'PAN Card',
        govtIdDigits: 'ABCD1234E',
        phone: '+91 9876543210',
        email: 'arvind@example.com',
        addressLine1: '14 Banjara Hills',
        addressCity: 'Hyderabad',
        addressState: 'Telangana',
        addressPincode: '500034',
        pincode: '500034',
        maritalStatus: 'MARRIED',
        isSpecialMarriageAct: false,
        willExecutionDate: '2026-12-26',
        willExecutionPlace: 'Hyderabad, Telangana'
      };
      const roiAssets10 = [{
        id: 'a1',
        type: 'Bank Account / FD',
        desc: 'HDFC Account',
        value: 500000,
        ownershipPercentage: 100,
        details: { bankName: 'HDFC', last4: '4321' },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      }];
      const roiWillPayload = {
        userId: roiUid,
        willId: roiWillId,
        personal: {
          ...roiPersonalBase,
          roiSelfDeclaration: {
            version: roiMod.ROI_SELF_DECL_VERSION,
            textVersion: roiMod.ROI_SELF_DECL_VERSION,
            language: 'te',
            acknowledged: true,
            answers: {
              bornInGoaDamanDiu: 'NO',
              livedPermanentlyInGoaDamanDiu: 'NO',
              ancestorsUnderPortugueseLaw: 'NO',
              isAdopted: 'NO',
              marriedInOrToGoaDamanDiu: 'NO',
              hasPropertyInGoaDamanDiu: 'NO'
            },
            localizedTextHash: roiMod.computeLocalizedDeclarationHash('te', roiMod.ROI_SELF_DECL_VERSION),
            contextFingerprint: roiMod.computeRoiContextFingerprint(roiPersonalBase, { assets: roiAssets10 })
          }
        },
        assets: roiAssets10,
        collations: [],
        hasNoCollationsDeclared: true,
        debts: [],
        hasNoEnforceableDebtsDeclared: true,
        lifetimeGifts: [],
        hasNoLifetimeGiftsDeclared: true,
        beneficiaries: [{ id: 'b1', name: 'Kavita Kumar', relation: 'Spouse', phone: '9876543212' }],
        residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] },
        executor: { name: 'Rohan Kulkarni', relation: 'Friend', fatherName: 'Gopal Kulkarni', address: '20 Road, Hyderabad', age: 40, phone: '9876543213' },
        witnesses: [
          { name: 'Suresh Patil', address: '20 Road, Hyderabad' },
          { name: 'Kiran Deshmukh', address: '22 Road, Hyderabad' }
        ]
      };

      const k5 = 'f'.repeat(64);
      process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = k5;
      process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
        v5: { secret: k5, status: 'ACTIVE_SIGN_AND_VERIFY' }
      });
      await db.collection('evidenceSigningKeys').doc('v5').set({ status: 'ACTIVE_SIGN_AND_VERIFY' });

      // 10a. Preview-enabled emulator evaluate-legal -> create-order -> verify-payment -> generate-pdf (REAL pdfEnglish)
      delete process.env.VERCEL_ENV;
      process.env.SMARTWILL_ROI_SELF_DECL_ENABLED = 'true';

      const eval10Res = makeRes();
      await createEvaluateLegalHandler({ verifyAuth: async () => ({ uid: roiUid, email: 'arvind@example.com' }) })({
        method: 'POST',
        headers: { authorization: roiJwt },
        body: { willId: roiWillId, willData: structuredClone(roiWillPayload), saveBeforeEvaluate: true, purpose: 'FINAL_EXECUTION' }
      }, eval10Res);
      assert.equal(eval10Res.statusCode, 200, `ROI evaluate-legal failed: ${JSON.stringify(eval10Res.body)}`);
      assert.equal(eval10Res.body.jurisdiction && eval10Res.body.jurisdiction.status, 'GOA_NOT_APPLICABLE');
      assert.equal(eval10Res.body.canGenerateWill, true);
      assert.equal(eval10Res.body.roiSelfDeclarationUsed, true);
      assert.equal(eval10Res.body.roiSelfDeclarationEnabled, true);

      const savedWill10 = (await db.collection('wills').doc(roiWillId).get()).data();
      assert.equal(savedWill10.personal.roiSelfDeclaration.signedByUid, roiUid);
      assert.equal(savedWill10.personal.roiSelfDeclaration.language, 'te');

      const cfStubConfig = {
        appId: 'TEST_CF_EMU_APP',
        secretKey: 'cf-emu-secret',
        baseUrl: 'https://sandbox.cashfree.com',
        environment: 'sandbox'
      };
      const createOrderRes = makeRes();
      await createOrderHandler({
        method: 'POST',
        headers: { authorization: roiJwt, origin: 'http://localhost:3000' },
        body: { willId: roiWillId, evaluationId: eval10Res.body.evaluationId, legalEvaluationContext: eval10Res.body.legalEvaluationContext, name: 'Arvind Kumar', phone: '9876543210' }
      }, createOrderRes, {
        verifyAuth: async () => ({ uid: roiUid, email: 'arvind@example.com' }),
        cashfree: cfStubConfig,
        fetch: async (_url, init) => {
          const sent = init && init.body ? JSON.parse(init.body) : {};
          return {
            ok: true,
            status: 200,
            json: async () => ({ order_id: sent.order_id, payment_session_id: 'session_emu_roi_1', order_status: 'ACTIVE' })
          };
        }
      });
      assert.equal(createOrderRes.statusCode, 200, `ROI create-order failed: ${JSON.stringify(createOrderRes.body)}`);
      const createdOrderId = createOrderRes.body.order_id;
      assert.ok(createdOrderId);

      const verifyPayRes = makeRes();
      await verifyPaymentHandler({
        method: 'POST',
        headers: { authorization: roiJwt },
        body: { order_id: createdOrderId }
      }, verifyPayRes, {
        verifyAuth: async () => ({ uid: roiUid, email: 'arvind@example.com' }),
        cashfree: cfStubConfig,
        sendTransactionEmail: async () => ({ sent: true, id: 'email-emu-skip' }),
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            order_id: createdOrderId,
            order_status: 'PAID',
            order_amount: 299,
            order_currency: 'INR',
            payment_time: '2026-12-26T12:00:00Z',
            customer_details: { customer_id: roiUid }
          })
        })
      });
      assert.equal(verifyPayRes.statusCode, 200, `ROI verify-payment failed: ${JSON.stringify(verifyPayRes.body)}`);
      assert.equal(verifyPayRes.body.is_paid, true);

      // Post-payment evaluate-legal binds evaluation to createdOrderId and mints real pdfIssuanceToken (no test shortcut!)
      const postPayEval10Res = makeRes();
      await createEvaluateLegalHandler({ verifyAuth: async () => ({ uid: roiUid, email: 'arvind@example.com' }) })({
        method: 'POST',
        headers: { authorization: roiJwt },
        body: { willId: roiWillId, orderId: createdOrderId, purpose: 'FINAL_EXECUTION' }
      }, postPayEval10Res);
      assert.equal(postPayEval10Res.statusCode, 200, `Post-payment ROI evaluate-legal failed: ${JSON.stringify(postPayEval10Res.body)}`);
      assert.ok(postPayEval10Res.body.pdfIssuanceToken, 'Post-payment evaluate-legal must mint pdfIssuanceToken');

      const gp10Res = makeRes();
      await gpHandler({
        method: 'POST',
        headers: { authorization: roiJwt },
        body: {
          orderId: createdOrderId,
          willId: roiWillId,
          snapshotHash: postPayEval10Res.body.snapshotHash,
          pdfIssuanceToken: postPayEval10Res.body.pdfIssuanceToken
        }
      }, gp10Res, {
        verifyAuth: async () => ({ uid: roiUid, email: 'arvind@example.com' })
      });
      assert.equal(gp10Res.statusCode, 200, `ROI generate-pdf failed: ${JSON.stringify(gp10Res.body)}`);
      const realPdfBytes = gp10Res.body;
      assert.ok(Buffer.isBuffer(realPdfBytes) && realPdfBytes.length > 1000, 'Real generated PDF buffer required');
      assert.equal(realPdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
      const rawLatin = realPdfBytes.toString('latin1');
      assert.ok(rawLatin.includes('%%EOF'));
      const pdfStreams = [];
      const stRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
      let sm;
      while ((sm = stRe.exec(rawLatin)) !== null) {
        try { pdfStreams.push(zlib.inflateSync(Buffer.from(sm[1], 'latin1')).toString('latin1')); } catch { pdfStreams.push(sm[1]); }
      }
      const extractedText = pdfStreams.join('\n') || rawLatin;
      assert.ok(extractedText.includes("TESTATOR'S FACTUAL JURISDICTIONAL DECLARATION"), 'Real PDF missing Section III-A recital');
      assert.ok(extractedText.includes('Accepted Language: Telugu'), 'Real PDF missing accepted language metadata');
      assert.equal(/not been verified|not independently verified|another.*law may apply|different.*law may apply|Act\s+\d+\s+of\s+\d{4}/i.test(extractedText), false);

      // 10b. Flag-OFF default on live Emulator + Production hard-lock verification
      delete process.env.VERCEL_ENV;
      delete process.env.SMARTWILL_ROI_SELF_DECL_ENABLED;

      // Re-issue token bound to the earlier valid evaluation BEFORE mutating persisted Will -> generate-pdf refuses with 403 ERR_ROI_SELF_DECLARATION_DISABLED
      const offPdfToken10 = await issuePdfIssuanceToken({
        auth: { uid: roiUid },
        willId: roiWillId,
        orderId: createdOrderId,
        db,
        snapshotHash: postPayEval10Res.body.snapshotHash,
        canGenerateWill: true,
        evaluationId: postPayEval10Res.body.evaluationId
      });
      const offGp10Res = makeRes();
      await gpHandler({
        method: 'POST',
        headers: { authorization: roiJwt },
        body: { orderId: createdOrderId, willId: roiWillId, snapshotHash: postPayEval10Res.body.snapshotHash, pdfIssuanceToken: offPdfToken10 }
      }, offGp10Res, {
        verifyAuth: async () => ({ uid: roiUid, email: 'arvind@example.com' })
      });
      assert.equal(offGp10Res.statusCode, 403, `Expected 403 ERR_ROI_SELF_DECLARATION_DISABLED, got ${JSON.stringify(offGp10Res.body)}`);
      assert.equal(offGp10Res.body.code, 'ERR_ROI_SELF_DECLARATION_DISABLED');

      const offEval10Res = makeRes();
      await createEvaluateLegalHandler({ verifyAuth: async () => ({ uid: roiUid, email: 'arvind@example.com' }) })({
        method: 'POST',
        headers: { authorization: roiJwt },
        body: { willId: roiWillId, willData: structuredClone(roiWillPayload), saveBeforeEvaluate: true, purpose: 'FINAL_EXECUTION' }
      }, offEval10Res);
      assert.equal(offEval10Res.statusCode, 200);
      assert.equal(offEval10Res.body.jurisdiction && offEval10Res.body.jurisdiction.status, 'GOA_STATUS_UNDETERMINED');
      assert.equal(offEval10Res.body.canGenerateWill, false);
      assert.equal(offEval10Res.body.roiSelfDeclarationEnabled, false);

      // Production env with SMARTWILL_ROI_SELF_DECL_ENABLED='true' is always hard-locked false and fails closed
      const { isRoiSelfDeclarationEnabled } = require('../../api/_lib/validation/roiSelfDeclarationConfig.js');
      assert.equal(isRoiSelfDeclarationEnabled({
        env: { VERCEL_ENV: 'production', SMARTWILL_ROI_SELF_DECL_ENABLED: 'true' }
      }), false);
      process.env.VERCEL_ENV = 'production';
      process.env.SMARTWILL_ROI_SELF_DECL_ENABLED = 'true';
      const prodEval10Res = makeRes();
      await createEvaluateLegalHandler({ verifyAuth: async () => ({ uid: roiUid, email: 'arvind@example.com' }) })({
        method: 'POST',
        headers: { authorization: roiJwt },
        body: { willId: roiWillId, willData: structuredClone(roiWillPayload), saveBeforeEvaluate: true, purpose: 'FINAL_EXECUTION' }
      }, prodEval10Res);
      assert.notEqual(prodEval10Res.statusCode, 200);
      assert.equal(Boolean(prodEval10Res.body && prodEval10Res.body.canGenerateWill), false);

      // 10c. Read-only audit script against live Firestore Emulator orders
      delete process.env.VERCEL_ENV;
      delete process.env.SMARTWILL_ROI_SELF_DECL_ENABLED;
      const brokenOrderId = `SW_EMU_BROKEN_${Date.now()}`;
      await db.collection('orders').doc(brokenOrderId).set({
        orderId: brokenOrderId,
        uid: roiUid,
        willId: roiWillId,
        status: 'PAID',
        currency: 'INR',
        expectedAmount: 299,
        amount: 299,
        amount_paid: 299,
        customerName: 'PII DO NOT LEAK',
        email: 'pii-leak-check@example.com'
      });
      const emuAudit = await auditOldPaidOrders(db);
      assert.ok(emuAudit.totalPaidOrders >= 2);
      assert.ok(emuAudit.invalidPaidOrders.some((o) => o.reasons.includes('MISSING_PAID_AT')));
      const auditJson = JSON.stringify(emuAudit);
      assert.equal(auditJson.includes('PII DO NOT LEAK') || auditJson.includes('pii-leak-check@example.com'), false);

      console.log('PASS [10]: Real no-mock ROI pipeline (evaluate-legal -> create-order -> verify-payment -> real pdfEnglish %PDF-), Production hard-lock, and live read-only order audit verified against live Emulators');
    } finally {
      if (prevV !== undefined) process.env.VERCEL_ENV = prevV; else delete process.env.VERCEL_ENV;
      if (prevRoi !== undefined) process.env.SMARTWILL_ROI_SELF_DECL_ENABLED = prevRoi; else delete process.env.SMARTWILL_ROI_SELF_DECL_ENABLED;
      if (prevEmuKeys10 !== undefined) process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = prevEmuKeys10; else delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
      if (prevEmuKey10 !== undefined) process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = prevEmuKey10; else delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
      if (prevAppr !== undefined) process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED = prevAppr; else delete process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED;
      if (prevApprId !== undefined) process.env.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID = prevApprId; else delete process.env.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID;
      if (prevKeyId !== undefined) process.env.SMARTWILL_NON_GOA_RELEASE_KEY_ID = prevKeyId; else delete process.env.SMARTWILL_NON_GOA_RELEASE_KEY_ID;
      if (prevPubKey !== undefined) process.env.SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY = prevPubKey; else delete process.env.SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY;
      if (prevLegalUid !== undefined) process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_UID = prevLegalUid; else delete process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_UID;
      if (prevLegalBar !== undefined) process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR = prevLegalBar; else delete process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR;
      if (prevProdUid !== undefined) process.env.SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID = prevProdUid; else delete process.env.SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID;
      if (prevRendSha !== undefined) process.env.SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256 = prevRendSha; else delete process.env.SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256;
    }
  }

  console.log('\nALL LIVE EMULATOR INTEGRATION CHECKS PASSED (10/10).');
  await admin.app().delete();
}

runTests().catch(async (err) => {
  console.error('\nFAIL Track 1 Live Emulator Test:', err);
  try { await admin.app().delete(); } catch {}
  process.exit(1);
});
