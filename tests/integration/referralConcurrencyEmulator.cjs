#!/usr/bin/env node
'use strict';

// Run via:
//   npm run test:emu:referral
//   (or node scripts/firebase-safe.cjs --target=dev -- emulators:exec --only firestore "node tests/integration/referralConcurrencyEmulator.cjs")

const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
const fs = require('node:fs');
const path = require('node:path');
const admin = require('firebase-admin');
const crypto = require('node:crypto');
const { initIsolatedEmulatorAdmin } = require('./_emulatorGuard.cjs');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');

const { db } = initIsolatedEmulatorAdmin(admin);

// Load handlers only after the emulator environment and Admin app are configured.
const createOrderHandler = require('../../api/create-order.js');
const verifyPaymentHandler = require('../../api/verify-payment.js');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    end() { return this; },
    setHeader() {}
  };
}

function makeReq(body = {}) {
  return { method: 'POST', headers: {}, body, socket: { remoteAddress: '127.0.0.1' } };
}

function createTransactionBarrier(baseDb, expectedTransactions = 2) {
  let arrived = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  return {
    collection: baseDb.collection.bind(baseDb),
    runTransaction: async (callback, options) => {
      arrived++;
      if (arrived === expectedTransactions) release();
      await gate;
      return baseDb.runTransaction(callback, options);
    }
  };
}

let emulatorEvalCounter = 0;

async function ensureEligibleWillAndEval(uid, willId, evaluationId = null) {
  const resolvedEvalId = evaluationId || `eval_${willId}_${++emulatorEvalCounter}`;
  const willData = {
    userId: uid,
    willId,
    personal: {
      fullName: 'Referral Test User',
      gender: 'MALE',
      dob: '1955-04-12',
      religion: 'CHRISTIAN',
      pob: 'Panaji, Goa',
      maritalStatus: 'SINGLE'
    },
    familyStructure: { maritalStatus: 'SINGLE', children: [] },
    assets: [{
      id: 'ast-1',
      type: 'Bank Account / FD',
      desc: 'SBI Panaji Savings Account',
      ownershipPercentage: 100,
      ownershipType: 'SOLE_OWNERSHIP',
      value: 1000000,
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    }],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    beneficiaries: [{ id: 'ben-1', name: 'Maria Fernandes', relation: 'Sister' }],
    executor: { name: 'Advocate Silva' },
    witnesses: [{ name: 'Witness One' }, { name: 'Witness Two' }]
  };
  const canonical = canonicalizeWillSnapshot(willData);
  const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const evalData = {
    evaluationId: resolvedEvalId,
    userId: uid,
    willId,
    orderId: null,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    jurisdictionStatus: 'GOA_APPLICABLE',
    jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
    personalLaw: { regime: 'GOA_CIVIL_CODE', requiresLegalReview: false, blockers: [] },
    audit: { isExecutionReady: true, blockers: [] },
    inheritanceCalculation: {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      requiresCounselVerification: false,
      matrimonialDetermination: {
        authority: 'SERVER_AUTHORITATIVE',
        status: 'VERIFIED',
        determinationId: `det_${willId}`,
        verifiedAt: '2026-12-02T12:00:00.000Z',
        evidenceRefs: [{ evidenceId: `ev_${willId}`, verificationId: `ver_${willId}` }]
      },
      itemizedAssets: [
        { id: 'ast-1', legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP', testatorPercentage: 100, testatorValue: 1000000 }
      ]
    },
    releaseGate: { nonGoaEnglishReleaseApproved: true, scope: 'GOA_SECTION_333_NOT_GATED' }
  };
  await db.collection('wills').doc(willId).set(willData);
  await db.collection('wills').doc(willId).collection('evaluations').doc(resolvedEvalId).set(evalData);
  return resolvedEvalId;
}

async function reset(uid) {
  // Delete only this suite's uniquely named test user's records. Never wipe
  // unrelated data from a developer's shared local Firestore Emulator.
  const ordersSnap = await db.collection('orders').where('uid', '==', uid).get();
  const reservationsSnap = await db.collection('orderReservations').where('uid', '==', uid).get();
  const willsSnap = await db.collection('wills').where('userId', '==', uid).get();
  const batch = db.batch();
  for (const orderDoc of ordersSnap.docs) {
    batch.delete(orderDoc.ref);
    batch.delete(db.collection('auditLogs').doc(orderDoc.id));
    batch.delete(db.collection('auditLogs').doc(`reconcile_${orderDoc.id}`));
    batch.delete(db.collection('auditLogs').doc(`credit_reservation_${orderDoc.id}`));
  }
  for (const reservationDoc of reservationsSnap.docs) batch.delete(reservationDoc.ref);
  for (const willDoc of willsSnap.docs) {
    const evalsSnap = await willDoc.ref.collection('evaluations').get();
    for (const evalDoc of evalsSnap.docs) batch.delete(evalDoc.ref);
    batch.delete(willDoc.ref);
  }
  batch.delete(db.collection('users').doc(uid));
  batch.delete(db.collection('referralCredits').doc(uid));
  await batch.commit();
}

async function createOrder(uid, willId, cashfreeBehavior = 'success', tracker = null, dbOverride = db) {
  const evaluationId = await ensureEligibleWillAndEval(uid, willId);
  const req = makeReq({
    name: 'Referral Test User',
    phone: '9876543210',
    willId,
    evaluationId
  });
  const res = makeRes();
  await createOrderHandler(req, res, {
    db: dbOverride,
    skipRateLimit: true,
    verifyAuth: async () => ({ uid, email: `${uid}@example.test` }),
    cashfree: { appId: 'TEST_emulator-app', secretKey: 'emulator-secret' },
    fetch: async (_url, options) => {
      if (tracker) tracker.calls = (tracker.calls || 0) + 1;
      const payload = JSON.parse(options.body);
      if (cashfreeBehavior === 'failure') {
        return { ok: false, status: 400, json: async () => ({ message: 'controlled gateway rejection' }) };
      }
      return {
        ok: true,
        json: async () => ({
          order_id: payload.order_id,
          payment_session_id: `session-${payload.order_id}`
        })
      };
    }
  });
  return { res, orderId: res.body?.order_id, evaluationId };
}

async function settleOrder(uid, orderId) {
  const orderSnap = await db.collection('orders').doc(orderId).get();
  assert.equal(orderSnap.exists, true, `order ${orderId} must exist`);
  const order = orderSnap.data();
  const req = makeReq({ order_id: orderId });
  const res = makeRes();
  await verifyPaymentHandler(req, res, {
    db,
    skipRateLimit: true,
    verifyAuth: async () => ({ uid }),
    cashfree: { appId: 'TEST_emulator-app', secretKey: 'emulator-secret' },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        order_id: orderId,
        order_status: 'PAID',
        order_amount: order.expectedAmount,
        order_currency: 'INR',
        customer_details: { customer_id: uid }
      })
    })
  });
  return res;
}

async function main() {
  const apiHelper = fs.readFileSync(path.join(__dirname, '../../api/_lib/referral-helpers.js'));
  const functionHelper = fs.readFileSync(path.join(__dirname, '../../functions/referral-helpers.js'));
  assert.deepEqual(apiHelper, functionHelper, 'API and Functions referral helpers must remain byte-identical');

  // TEST 1: Different Wills, same ₹50 balance, simultaneous order creation.
  const uid = 'emulator-referral-race';
  await reset(uid);
  await db.collection('users').doc(uid).set({});
  await db.collection('referralCredits').doc(uid).set({ balance: 50, totalEarned: 50, totalReferred: 1 });
  const [a, b] = await Promise.all([
    createOrder(uid, 'will-race-A'),
    createOrder(uid, 'will-race-B')
  ]);
  assert.equal(a.res.statusCode, 200);
  assert.equal(b.res.statusCode, 200);
  const orderA = (await db.collection('orders').doc(a.orderId).get()).data();
  const orderB = (await db.collection('orders').doc(b.orderId).get()).data();
  const boundEvalA = (await db.collection('wills').doc('will-race-A').collection('evaluations').doc(a.evaluationId).get()).data();
  const boundEvalB = (await db.collection('wills').doc('will-race-B').collection('evaluations').doc(b.evaluationId).get()).data();
  assert.equal(boundEvalA.orderId, a.orderId, 'order A must bind evaluation A.orderId in Firestore');
  assert.equal(boundEvalB.orderId, b.orderId, 'order B must bind evaluation B.orderId in Firestore');

  // Replaying already-bound evaluation A must fail closed with 409 ERR_EVALUATION_ALREADY_BOUND_TO_ORDER (0 Cashfree calls)
  let replayCfCalls = 0;
  const replayReq = makeReq({ name: 'Referral Test User', phone: '9876543210', willId: 'will-race-A', evaluationId: a.evaluationId });
  const replayRes = makeRes();
  await createOrderHandler(replayReq, replayRes, {
    db,
    skipRateLimit: true,
    verifyAuth: async () => ({ uid, email: `${uid}@example.test` }),
    cashfree: { appId: 'TEST_emulator-app', secretKey: 'emulator-secret' },
    fetch: async () => { replayCfCalls++; return { ok: true, json: async () => ({}) }; }
  });
  assert.equal(replayRes.statusCode, 409, 'replaying bound evaluationId must return HTTP 409');
  assert.equal(replayRes.body?.code, 'ERR_EVALUATION_ALREADY_BOUND_TO_ORDER');
  assert.equal(replayCfCalls, 0, 'bound evaluation replay must not call Cashfree');
  assert.equal(orderA.creditRedeemed + orderB.creditRedeemed, 50, 'only one order may reserve ₹50');
  assert.equal([orderA.expectedAmount, orderB.expectedAmount].sort((x, y) => x - y).join(','), '249,299');
  const creditAfterCreate = (await db.collection('referralCredits').doc(uid).get()).data();
  const discountedOrder = orderA.creditRedeemed === 50 ? orderA : orderB;
  assert.equal(creditAfterCreate.creditPendingOrderId, discountedOrder.orderId);

  // Both gateway payments may succeed, but only the reservation owner deducts credit.
  const [settledA, settledB] = await Promise.all([
    settleOrder(uid, a.orderId),
    settleOrder(uid, b.orderId)
  ]);
  assert.equal(settledA.statusCode, 200);
  assert.equal(settledB.statusCode, 200);
  const [paidA, paidB, finalCredit] = await Promise.all([
    db.collection('orders').doc(a.orderId).get(),
    db.collection('orders').doc(b.orderId).get(),
    db.collection('referralCredits').doc(uid).get()
  ]);
  assert.equal(paidA.data().status, 'PAID');
  assert.equal(paidB.data().status, 'PAID');
  assert.equal(finalCredit.data().balance, 0);
  assert.equal(finalCredit.data().creditPendingOrderId, null);
  console.log('PASS TEST 1: concurrent different-Will orders redeem at most ₹50 total');

  // TEST 2: Same-Will concurrency is serialized independently of referral balance.
  for (const balance of [0, 49, 50, 100]) {
    const sameUid = `emulator-same-will-${balance}`;
    await reset(sameUid);
    await db.collection('users').doc(sameUid).set({});
    await db.collection('referralCredits').doc(sameUid).set({
      balance, totalEarned: balance, totalReferred: balance > 0 ? 1 : 0
    });
    const tracker = { calls: 0 };
    // Hold both requests immediately before their Firestore transactions so
    // both pre-transaction legacy lookups finish before either order commits.
    const concurrentDb = createTransactionBarrier(db, 2);
    const sameResults = await Promise.all([
      createOrder(sameUid, 'will-same', 'success', tracker, concurrentDb),
      createOrder(sameUid, 'will-same', 'success', tracker, concurrentDb)
    ]);
    assert(sameResults.every(x => x.res.statusCode === 200 || x.res.statusCode === 409));
    const sameOrders = await db.collection('orders').where('uid', '==', sameUid).get();
    assert.equal(sameOrders.size, 1, `balance ₹${balance}: same-Will concurrency must create exactly one order`);
    assert.equal(tracker.calls, 1, `balance ₹${balance}: Cashfree must be initialized exactly once`);
    const reservationDocs = await db.collection('orderReservations').where('uid', '==', sameUid).get();
    assert.equal(reservationDocs.size, 1, `balance ₹${balance}: exactly one user-Will reservation must exist`);
    assert.equal(reservationDocs.docs[0].data().pendingOrderId, sameOrders.docs[0].id);
    const expectedCredit = balance >= 50 ? 50 : 0;
    assert.equal(sameOrders.docs[0].data().creditRedeemed, expectedCredit);
  }
  console.log('PASS TEST 2: same-Will concurrent checkout is atomic at ₹0, ₹49, ₹50 and ₹100 balances');

  // TEST 3: Gateway initialization failure marks order FAILED and releases its reservation.
  const failUid = 'emulator-referral-gateway-fail';
  await reset(failUid);
  await db.collection('users').doc(failUid).set({});
  await db.collection('referralCredits').doc(failUid).set({ balance: 50, totalEarned: 50, totalReferred: 1 });
  const failed = await createOrder(failUid, 'will-gateway-fail', 'failure');
  assert.equal(failed.res.statusCode, 400);
  const failedOrders = await db.collection('orders').where('uid', '==', failUid).get();
  assert.equal(failedOrders.size, 1);
  assert.equal(failedOrders.docs[0].data().status, 'FAILED');
  const released = (await db.collection('referralCredits').doc(failUid).get()).data();
  assert.equal(released.balance, 50);
  assert.equal(released.creditPendingOrderId, null);
  const failedReservationDocs = await db.collection('orderReservations').where('uid', '==', failUid).get();
  assert.equal(failedReservationDocs.size, 0, 'definitive Cashfree rejection must release the user-Will reservation');
  const releasedEval = (await db.collection('wills').doc('will-gateway-fail').collection('evaluations').doc(failed.evaluationId).get()).data();
  assert.equal(releasedEval.orderId, null, 'definitive Cashfree 4xx rejection must release evaluation.orderId for retry');
  console.log('PASS TEST 3: Cashfree initialization failure releases only its own reservations');

  // TEST 4: Settlement refuses a credit reservation owned by another order.
  const mismatchUid = 'emulator-referral-mismatch';
  await reset(mismatchUid);
  await db.collection('users').doc(mismatchUid).set({});
  await db.collection('referralCredits').doc(mismatchUid).set({
    balance: 50, creditPendingOrderId: 'order-owner-B'
  });
  await db.collection('orders').doc('order-owner-A').set({
    orderId: 'order-owner-A', uid: mismatchUid, willId: 'will-A',
    status: 'PENDING', amount: 249, expectedAmount: 249, creditRedeemed: 50, currency: 'INR'
  });
  const mismatchRes = await settleOrder(mismatchUid, 'order-owner-A');
  assert.equal(mismatchRes.statusCode, 409);
  assert.equal(mismatchRes.body.code, 'ERR_CREDIT_RESERVATION_MISMATCH');
  const mismatchOrder = (await db.collection('orders').doc('order-owner-A').get()).data();
  assert.equal(mismatchOrder.status, 'PENDING', 'failed transaction must not mark order PAID');
  assert.equal((await db.collection('referralCredits').doc(mismatchUid).get()).data().balance, 50);
  console.log('PASS TEST 4: mismatched reservation fails closed and transaction rolls back');

  // TEST 5 (Live Firestore Emulator): Item 1, Item 4, Item 5 — Referral version bonus lifecycle
  const { checkAndRecordVersionIssuanceInTx } = require('../../functions/willVersionLimit.internal.cjs');
  const { findPaidOrdersForWill } = require('../../api/_lib/payments/paidOrderLookup');

  const refUid = 'emulator-vl-referrer';
  const friend1Uid = 'emulator-vl-friend-1';
  const legacyFriendUid = 'emulator-vl-friend-legacy';
  await reset(refUid);
  await reset(friend1Uid);
  await reset(legacyFriendUid);
  // Also delete any prior referrer order documents created in this block
  await db.collection('orders').doc('SW_VL_REF_ORD_1').delete().catch(() => {});
  await db.collection('orders').doc('SW_VL_FRIEND_ORD_1').delete().catch(() => {});
  await db.collection('orders').doc('SW_VL_LEGACY_ORD_1').delete().catch(() => {});
  await db.collection('orders').doc('SW_VL_LEGACY_ORD_2').delete().catch(() => {});

  // 5a: Referrer already has a valid PAID order lacking a bonus -> friend's first PAID order applies bonus directly
  const nowIso = new Date().toISOString();
  await db.collection('orders').doc('SW_VL_REF_ORD_1').set({
    orderId: 'SW_VL_REF_ORD_1', uid: refUid, willId: `will-${refUid}`,
    status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
    cashfreeOrderId: 'SW_VL_REF_ORD_1', cashfreeCustomerId: refUid,
    paidAt: nowIso, verifiedAt: nowIso,
    versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusOrderId: null, referralBonusRevoked: false, issuedSnapshotHashes: ['1'.repeat(64)] }
  });
  await db.collection('orders').doc('SW_VL_FRIEND_ORD_1').set({
    orderId: 'SW_VL_FRIEND_ORD_1', uid: friend1Uid, willId: `will-${friend1Uid}`,
    status: 'PENDING', currency: 'INR', expectedAmount: 299, amount: 299,
    referredBy: refUid, creditRedeemed: 0
  });
  const f1Settle = await settleOrder(friend1Uid, 'SW_VL_FRIEND_ORD_1');
  assert.equal(f1Settle.statusCode, 200, 'friend 1 order must settle cleanly');

  const refOrderAfter = (await db.collection('orders').doc('SW_VL_REF_ORD_1').get()).data();
  const refCreditsAfter = (await db.collection('referralCredits').doc(refUid).get()).data();
  assert.equal(refOrderAfter.versionAllowance.referralBonusGranted, true, 'bonus must apply directly to referrer existing PAID order');
  assert.equal(refOrderAfter.versionAllowance.referralBonusOrderId, 'SW_VL_FRIEND_ORD_1', 'friend orderId must be saved on applied bonus');
  assert.equal(refOrderAfter.versionAllowance.referralBonusRevoked, false);
  assert.equal(refCreditsAfter.unusedReferralVersionBonus || 0, 0, 'bonus must NOT be banked when referrer has eligible PAID order');
  assert.equal(refCreditsAfter.balance || 0, 0, 'Option A: referrer must NOT receive new ₹50 reward');
  assert.equal(refCreditsAfter.totalReferred, 1, 'referrer totalReferred must increment once');
  console.log('PASS TEST 5a: referral bonus applied directly to referrer existing PAID order in same tx with friend orderId');

  // 5b: Legacy friend who already had a PAID order (before creditedFriendUids existed) gets NO second bonus
  await db.collection('referralCredits').doc(refUid).set({
    creditedOrderIds: ['SW_VL_LEGACY_ORD_1'],
    creditedFriendUids: []
  }, { merge: true });
  await db.collection('orders').doc('SW_VL_LEGACY_ORD_1').set({
    orderId: 'SW_VL_LEGACY_ORD_1', uid: legacyFriendUid, willId: `will-${legacyFriendUid}`,
    status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
    cashfreeOrderId: 'SW_VL_LEGACY_ORD_1', cashfreeCustomerId: legacyFriendUid,
    referredBy: refUid, paidAt: nowIso, verifiedAt: nowIso
  });
  await db.collection('orders').doc('SW_VL_LEGACY_ORD_2').set({
    orderId: 'SW_VL_LEGACY_ORD_2', uid: legacyFriendUid, willId: `will-${legacyFriendUid}`,
    status: 'PENDING', currency: 'INR', expectedAmount: 299, amount: 299,
    referredBy: refUid, creditRedeemed: 0
  });
  const legacySettle = await settleOrder(legacyFriendUid, 'SW_VL_LEGACY_ORD_2');
  assert.equal(legacySettle.statusCode, 200);
  const refCreditsAfterLegacy = (await db.collection('referralCredits').doc(refUid).get()).data();
  assert.equal(refCreditsAfterLegacy.unusedReferralVersionBonus || 0, 0, 'legacy already-credited friend must NOT grant bonus');
  assert.equal(Boolean(refCreditsAfterLegacy.unusedReferralVersionBonusOrderId), false, 'no banked orderId for legacy friend');
  console.log('PASS TEST 5b: legacy friend prior PAID order blocks repeat version bonus');

  // TEST 6 (Live Firestore Emulator): Item 2 — Issuance counts on latest valid PAID order with free slot
  const vlUid = 'emulator-vl-issuance';
  const vlWillId = `will-${vlUid}`;
  await reset(vlUid);
  await db.collection('orders').doc('SW_VL_EXHAUSTED').set({
    orderId: 'SW_VL_EXHAUSTED', uid: vlUid, willId: vlWillId,
    status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
    cashfreeOrderId: 'SW_VL_EXHAUSTED', cashfreeCustomerId: vlUid,
    paidAt: '2026-11-01T10:00:00.000Z', verifiedAt: '2026-11-01T10:00:05.000Z',
    versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusOrderId: null, referralBonusRevoked: false, issuedSnapshotHashes: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)] }
  });
  await db.collection('orders').doc('SW_VL_FRESH').set({
    orderId: 'SW_VL_FRESH', uid: vlUid, willId: vlWillId,
    status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
    cashfreeOrderId: 'SW_VL_FRESH', cashfreeCustomerId: vlUid,
    paidAt: '2026-12-20T10:00:00.000Z', verifiedAt: '2026-12-20T10:00:05.000Z',
    versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusOrderId: null, referralBonusRevoked: false, issuedSnapshotHashes: [] }
  });

  // Token names SW_VL_EXHAUSTED, but SW_VL_FRESH has free slots -> MUST count on SW_VL_FRESH
  const issueRes = await db.runTransaction(async (tx) => {
    const oldRef = db.collection('orders').doc('SW_VL_EXHAUSTED');
    const oldDoc = await tx.get(oldRef);
    const found = await findPaidOrdersForWill(db, { uid: vlUid, willId: vlWillId, tx });
    return checkAndRecordVersionIssuanceInTx({
      tx,
      orderRef: oldRef,
      orderData: oldDoc.data(),
      allValidOrdersForWill: found.validOrders.map((v) => v.order),
      allValidOrderEntries: found.validOrders.map((v) => ({ orderId: v.orderId, ref: v.ref, data: v.order, paidAtMs: v.paidAtMs })),
      snapshotHash: 'd'.repeat(64)
    });
  });
  assert.equal(issueRes.allowed, true);
  assert.equal(issueRes.isRedownload, false);
  assert.equal(issueRes.countedOrderId, 'SW_VL_FRESH');
  assert.equal((await db.collection('orders').doc('SW_VL_EXHAUSTED').get()).data().versionAllowance.issuedSnapshotHashes.length, 3);
  assert.deepEqual((await db.collection('orders').doc('SW_VL_FRESH').get()).data().versionAllowance.issuedSnapshotHashes, ['d'.repeat(64)]);
  console.log('PASS TEST 6: issuance counts on latest valid PAID order with free slot even when token names older order');

  // TEST 7 (Live Firestore Emulator): Aggregate allowance across ALL valid PAID orders
  // Newest order exhausted (4/4), older order has 1 bonus slot (3/4):
  // create-order MUST refuse payment (409 ERR_WILL_ALREADY_PAID, 0 Cashfree calls),
  // screen aggregate shows 1 remaining, download succeeds on older order,
  // and only once total remaining === 0 is repayment allowed.
  const { computeTotalVersionAllowance } = require('../../functions/willVersionLimit.internal.cjs');
  const { evaluateRepaymentEligibility } = require('../../api/_lib/payments/paidOrderLookup');

  const aggUid = 'emulator-vl-aggregate';
  const aggWillId = `will-${aggUid}`;
  await reset(aggUid);
  await db.collection('users').doc(aggUid).set({});
  await db.collection('orders').doc('SW_AGG_OLDER').set({
    orderId: 'SW_AGG_OLDER', uid: aggUid, willId: aggWillId,
    status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
    cashfreeOrderId: 'SW_AGG_OLDER', cashfreeCustomerId: aggUid,
    paidAt: '2026-11-01T10:00:00.000Z', verifiedAt: '2026-11-01T10:00:05.000Z',
    versionAllowance: {
      baseVersions: 3, referralBonusGranted: true, referralBonusOrderId: 'SW_AGG_F1',
      referralBonusRevoked: false, issuedSnapshotHashes: ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)]
    }
  });
  await db.collection('orders').doc('SW_AGG_NEWEST').set({
    orderId: 'SW_AGG_NEWEST', uid: aggUid, willId: aggWillId,
    status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
    cashfreeOrderId: 'SW_AGG_NEWEST', cashfreeCustomerId: aggUid,
    paidAt: '2026-12-20T10:00:00.000Z', verifiedAt: '2026-12-20T10:00:05.000Z',
    versionAllowance: {
      baseVersions: 3, referralBonusGranted: true, referralBonusOrderId: 'SW_AGG_F2',
      referralBonusRevoked: false, issuedSnapshotHashes: ['4'.repeat(64), '5'.repeat(64), '6'.repeat(64), '7'.repeat(64)]
    }
  });

  // create-order MUST refuse with 409 ERR_WILL_ALREADY_PAID and 0 Cashfree calls
  const aggCfTracker = { calls: 0 };
  const aggCreate = await createOrder(aggUid, aggWillId, 'success', aggCfTracker);
  assert.equal(aggCreate.res.statusCode, 409, 'create-order must refuse payment while older order has 1 bonus slot');
  assert.equal(aggCreate.res.body?.code, 'ERR_WILL_ALREADY_PAID');
  assert.equal(aggCfTracker.calls, 0, 'Cashfree must not be called when a bonus slot remains on an older order');

  // Aggregate allowance shows 1 remaining (7/8 used)
  const aggFoundBefore = await findPaidOrdersForWill(db, { uid: aggUid, willId: aggWillId });
  const aggAllowanceBefore = computeTotalVersionAllowance(aggFoundBefore.validOrders.map((v) => v.order));
  assert.equal(aggAllowanceBefore.totalAllowed, 8);
  assert.equal(aggAllowanceBefore.used, 7);
  assert.equal(aggAllowanceBefore.remaining, 1);

  // Download consumes the 1 bonus slot on SW_AGG_OLDER
  const aggIssueRes = await db.runTransaction(async (tx) => {
    const newestRef = db.collection('orders').doc('SW_AGG_NEWEST');
    const newestDoc = await tx.get(newestRef);
    const found = await findPaidOrdersForWill(db, { uid: aggUid, willId: aggWillId, tx });
    return checkAndRecordVersionIssuanceInTx({
      tx,
      orderRef: newestRef,
      orderData: newestDoc.data(),
      allValidOrdersForWill: found.validOrders.map((v) => v.order),
      allValidOrderEntries: found.validOrders.map((v) => ({ orderId: v.orderId, ref: v.ref, data: v.order, paidAtMs: v.paidAtMs })),
      snapshotHash: '8'.repeat(64)
    });
  });
  assert.equal(aggIssueRes.allowed, true);
  assert.equal(aggIssueRes.countedOrderId, 'SW_AGG_OLDER');
  assert.equal(aggIssueRes.allowance.remaining, 0);
  assert.equal(aggIssueRes.allowance.used, 8);

  // Now total remaining === 0 across ALL valid PAID orders -> repayment IS allowed
  const aggRepayAfter = await evaluateRepaymentEligibility(db, { uid: aggUid, willId: aggWillId });
  assert.equal(aggRepayAfter.allowed, true);
  assert.equal(aggRepayAfter.versionAllowance.remaining, 0);
  console.log('PASS TEST 7: aggregate allowance blocks create-order while older order has bonus slot, downloads on older order, allows repayment at 0');

  console.log('ALL REFERRAL CREDIT EMULATOR TESTS PASSED');
}

main()
  .then(async () => {
    await admin.app().delete();
    process.exitCode = 0;
  })
  .catch(async (error) => {
    console.error('REFERRAL CREDIT EMULATOR TEST FAILED:', error);
    await admin.app().delete().catch(() => {});
    process.exitCode = 1;
  });
