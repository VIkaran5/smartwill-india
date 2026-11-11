#!/usr/bin/env node
'use strict';

/**
 * SmartWill India - Permanent Integration Test Suite: Payment Reconciliation
 *
 * Verifies functions/reconcileOrders.js in live Firestore emulator:
 *   1. Cashfree 404: marks order FAILED and releases only its own reservation.
 *   2. Cashfree 5xx: retains PENDING status and keeps reservation intact.
 *   3. Paid Cashfree response with mismatched reservation: fails closed,
 *      order remains PENDING, balance unchanged, audit logged.
 *   4. Concurrent API verification and scheduled reconciliation: idempotent,
 *      single status transition to PAID, zero duplicate credit deductions/rewards.
 *
 * Strict Isolation & Invariant Guarantees:
 *   - Order-aware mock routing: Cashfree mocks respond specifically to each orderId,
 *     preventing cross-scenario response contamination.
 *   - Full-suite invariant assertion: Scenario 2's order remains PENDING with both
 *     referral credit and user-Will reservation (pendingOrderId) intact after the entire suite.
 *   - Verifies user-Will reservation behavior against actual production schema (pendingOrderId).
 *
 * Execution command:
 *   $env:FIRESTORE_EMULATOR_HOST="127.0.0.1:8080"
 *   $env:GCLOUD_PROJECT="smartwill-india"
 *   firebase emulators:exec --only firestore "node tests/integration/reconciliationEmulator.cjs"
 */

const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
const crypto = require('crypto');
const admin = require('firebase-admin');

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'smartwill-india';
process.env.CASHFREE_APP_ID = process.env.CASHFREE_APP_ID || 'test-app-id';
process.env.CASHFREE_SECRET_KEY = process.env.CASHFREE_SECRET_KEY || 'test-secret-key';

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('FIRESTORE_EMULATOR_HOST is required; refusing to run against production.');
}
if (!admin.apps.length) {
  admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });
}
const db = admin.firestore();

const { reconcileOrders } = require('../../functions/reconcileOrders.js');
const verifyPaymentHandler = require('../../api/verify-payment.js');

function getOrderReservationId(uid, willId) {
  return crypto.createHash('sha256')
    .update(`${uid}\0${willId}`)
    .digest('hex');
}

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

async function reset(uid, willId) {
  const ordersSnap = await db.collection('orders').where('uid', '==', uid).get();
  const batch = db.batch();
  for (const orderDoc of ordersSnap.docs) {
    batch.delete(orderDoc.ref);
    batch.delete(db.collection('auditLogs').doc(orderDoc.id));
    batch.delete(db.collection('auditLogs').doc(`reconcile_${orderDoc.id}`));
    batch.delete(db.collection('auditLogs').doc(`credit_reservation_${orderDoc.id}`));
  }
  batch.delete(db.collection('users').doc(uid));
  batch.delete(db.collection('referralCredits').doc(uid));
  if (willId) {
    const resId = getOrderReservationId(uid, willId);
    batch.delete(db.collection('orderReservations').doc(resId));
  }
  await batch.commit();
}

async function runReconciliationTests() {
  console.log('--- Starting reconcileOrders Integration Verification ---');
  const origFetch = global.fetch;

  // Order-aware mock registry: routes Cashfree calls by orderId extracted from URL
  const mockOrderRegistry = new Map();

  global.fetch = async (url, options = {}) => {
    const urlStr = String(url);
    const match = urlStr.match(/\/pg\/orders\/([^/?#]+)/);
    const orderId = match ? decodeURIComponent(match[1]) : null;

    if (orderId && mockOrderRegistry.has(orderId)) {
      return mockOrderRegistry.get(orderId)(urlStr, options);
    }
    // Unknown IDs are not proof of non-existence on Cashfree. Simulate a
    // transient gateway failure so unrelated stale orders are never failed
    // merely because this test did not register an explicit mock response.
    return {
      ok: false,
      status: 503,
      json: async () => ({ message: `No deterministic mock registered for ${orderId || 'unknown'}; simulated gateway unavailable` })
    };
  };

  try {
    const thirtyFiveMinAgo = admin.firestore.Timestamp.fromMillis(Date.now() - 35 * 60 * 1000);

    // Sentinel: an unrelated stale order with no registered mock must remain
    // PENDING and retain both reservations through every reconciliation run.
    const sentinelUid = 'reconcile-user-unregistered-sentinel';
    const sentinelWillId = 'will-unregistered-sentinel';
    const sentinelOrderId = 'SW_RECONCILE_UNREGISTERED_SENTINEL';
    const sentinelResId = getOrderReservationId(sentinelUid, sentinelWillId);

    await db.collection('referralCredits').doc(sentinelUid).set({
      balance: 50,
      totalEarned: 50,
      totalReferred: 1,
      creditPendingOrderId: sentinelOrderId
    });
    await db.collection('orderReservations').doc(sentinelResId).set({
      uid: sentinelUid,
      willId: sentinelWillId,
      pendingOrderId: sentinelOrderId,
      updatedAt: thirtyFiveMinAgo
    });
    await db.collection('orders').doc(sentinelOrderId).set({
      orderId: sentinelOrderId,
      uid: sentinelUid,
      willId: sentinelWillId,
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      currency: 'INR',
      status: 'PENDING',
      createdAt: thirtyFiveMinAgo
    });

    const assertUnregisteredSentinelIntact = async (stage) => {
      const order = (await db.collection('orders').doc(sentinelOrderId).get()).data();
      const credit = (await db.collection('referralCredits').doc(sentinelUid).get()).data();
      const reservation = (await db.collection('orderReservations').doc(sentinelResId).get()).data();
      assert.equal(order.status, 'PENDING', `${stage}: unregistered order must remain PENDING`);
      assert.equal(credit.balance, 50, `${stage}: unregistered order credit balance must remain unchanged`);
      assert.equal(credit.creditPendingOrderId, sentinelOrderId, `${stage}: credit reservation must remain intact`);
      assert.equal(reservation.pendingOrderId, sentinelOrderId, `${stage}: user-Will reservation must remain intact`);
    };

    // =========================================================================
    // SCENARIO 1: Cashfree 404 -> order becomes FAILED, only its own reservation is released
    // =========================================================================
    console.log('\n[Reconciliation Test 1] Cashfree 404');
    const uid1 = 'reconcile-user-404';
    const willId1 = 'will-404';
    const orderId1 = 'SW_RECONCILE_404';
    await reset(uid1, willId1);
    await db.collection('users').doc(uid1).set({ name: 'User 404' });
    await db.collection('referralCredits').doc(uid1).set({
      balance: 50,
      totalEarned: 50,
      creditPendingOrderId: orderId1
    });
    // Production schema: pendingOrderId
    const resId1 = getOrderReservationId(uid1, willId1);
    await db.collection('orderReservations').doc(resId1).set({
      uid: uid1,
      willId: willId1,
      pendingOrderId: orderId1,
      updatedAt: thirtyFiveMinAgo
    });
    await db.collection('orders').doc(orderId1).set({
      orderId: orderId1,
      uid: uid1,
      willId: willId1,
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      status: 'PENDING',
      currency: 'INR',
      createdAt: thirtyFiveMinAgo
    });

    mockOrderRegistry.set(orderId1, async () => ({
      ok: false,
      status: 404,
      json: async () => ({ message: 'Order does not exist' })
    }));

    await reconcileOrders.run({});
    await assertUnregisteredSentinelIntact('After scenario 1');

    const order1Post = (await db.collection('orders').doc(orderId1).get()).data();
    const credit1Post = (await db.collection('referralCredits').doc(uid1).get()).data();
    assert.equal(order1Post.status, 'FAILED', 'Order status must be FAILED on 404');
    assert.equal(credit1Post.creditPendingOrderId, null, 'Own reservation must be cleared on 404');
    assert.equal(credit1Post.balance, 50, 'Credit balance must remain 50');
    console.log('PASS: Cashfree 404 marked order FAILED and released reservation');

    // =========================================================================
    // SCENARIO 2: Cashfree 5xx/gateway failure -> order remains PENDING, reservation retained
    // =========================================================================
    console.log('\n[Reconciliation Test 2] Cashfree 5xx / gateway failure');
    const uid2 = 'reconcile-user-502';
    const willId2 = 'will-502';
    const orderId2 = 'SW_RECONCILE_502';
    await reset(uid2, willId2);
    await db.collection('users').doc(uid2).set({ name: 'User 502' });
    await db.collection('referralCredits').doc(uid2).set({
      balance: 50,
      totalEarned: 50,
      creditPendingOrderId: orderId2
    });
    // Production schema: pendingOrderId
    const resId2 = getOrderReservationId(uid2, willId2);
    await db.collection('orderReservations').doc(resId2).set({
      uid: uid2,
      willId: willId2,
      pendingOrderId: orderId2,
      updatedAt: thirtyFiveMinAgo
    });
    await db.collection('orders').doc(orderId2).set({
      orderId: orderId2,
      uid: uid2,
      willId: willId2,
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      status: 'PENDING',
      currency: 'INR',
      createdAt: thirtyFiveMinAgo
    });

    mockOrderRegistry.set(orderId2, async () => ({
      ok: false,
      status: 502,
      json: async () => ({ message: 'Bad Gateway' })
    }));

    await reconcileOrders.run({});
    await assertUnregisteredSentinelIntact('After scenario 2');

    const order2Post = (await db.collection('orders').doc(orderId2).get()).data();
    const credit2Post = (await db.collection('referralCredits').doc(uid2).get()).data();
    const res2Post = (await db.collection('orderReservations').doc(resId2).get()).data();
    assert.equal(order2Post.status, 'PENDING', 'Order must remain PENDING on gateway 5xx');
    assert.equal(credit2Post.creditPendingOrderId, orderId2, 'Referral reservation must be retained on 5xx');
    assert.equal(res2Post.pendingOrderId, orderId2, 'User-Will reservation (pendingOrderId) must be retained on 5xx');
    console.log('PASS: Cashfree 5xx retained PENDING status and kept both reservations intact');

    // =========================================================================
    // SCENARIO 3: Paid Cashfree response with mismatched reservation -> settlement fails closed
    // =========================================================================
    console.log('\n[Reconciliation Test 3] Paid Cashfree response with reservation mismatch');
    const uid3 = 'reconcile-user-mismatch';
    const willId3 = 'will-mismatch';
    const orderId3 = 'SW_RECONCILE_MISMATCH';
    await reset(uid3, willId3);
    await db.collection('users').doc(uid3).set({ name: 'User Mismatch' });
    // User holds referral reservation for a DIFFERENT order
    await db.collection('referralCredits').doc(uid3).set({
      balance: 50,
      totalEarned: 50,
      creditPendingOrderId: 'ANOTHER_ACTIVE_ORDER'
    });
    const resId3 = getOrderReservationId(uid3, willId3);
    await db.collection('orderReservations').doc(resId3).set({
      uid: uid3,
      willId: willId3,
      pendingOrderId: 'ANOTHER_ACTIVE_ORDER',
      updatedAt: thirtyFiveMinAgo
    });
    await db.collection('orders').doc(orderId3).set({
      orderId: orderId3,
      uid: uid3,
      willId: willId3,
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      status: 'PENDING',
      currency: 'INR',
      createdAt: thirtyFiveMinAgo
    });

    mockOrderRegistry.set(orderId3, async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: orderId3,
        order_status: 'PAID',
        order_amount: 249,
        order_currency: 'INR',
        customer_details: { customer_id: uid3 }
      })
    }));

    await reconcileOrders.run({});
    await assertUnregisteredSentinelIntact('After scenario 3');

    const order3Post = (await db.collection('orders').doc(orderId3).get()).data();
    const credit3Post = (await db.collection('referralCredits').doc(uid3).get()).data();
    assert.equal(order3Post.status, 'PENDING', 'Order must fail closed and remain PENDING on reservation mismatch');
    assert.equal(credit3Post.creditPendingOrderId, 'ANOTHER_ACTIVE_ORDER', 'Existing reservation must not be overwritten');
    assert.equal(credit3Post.balance, 50, 'Credit must not be deducted');
    const auditDoc = await db.collection('auditLogs').doc(`credit_reservation_${orderId3}`).get();
    assert.equal(auditDoc.exists, true, 'Audit log for reservation mismatch must exist');
    assert.equal(auditDoc.data().code, 'ERR_CREDIT_RESERVATION_MISMATCH');

    // Cross-Scenario Isolation Check: SW_RECONCILE_502 must NOT have been contaminated
    const order2Check = (await db.collection('orders').doc(orderId2).get()).data();
    assert.equal(order2Check.status, 'PENDING', 'Scenario 2 order must NOT be contaminated by Scenario 3 run');
    console.log('PASS: Paid order with reservation mismatch failed closed (Scenario 2 order untouched)');

    // =========================================================================
    // SCENARIO 4: Concurrent API verification and scheduled reconciliation -> no duplicate deduction/reward
    // =========================================================================
    console.log('\n[Reconciliation Test 4] Concurrent API verification and reconciliation');
    const uid4 = 'reconcile-user-concurrent';
    const referrerUid4 = 'reconcile-referrer-user';
    const willId4 = 'will-concurrent';
    const orderId4 = 'SW_RECONCILE_CONCURRENT';
    await reset(uid4, willId4);
    await reset(referrerUid4);
    await db.collection('users').doc(uid4).set({ name: 'Payer User', referredBy: referrerUid4 });
    await db.collection('users').doc(referrerUid4).set({ name: 'Referrer User' });
    await db.collection('referralCredits').doc(uid4).set({
      balance: 50,
      totalEarned: 50,
      creditPendingOrderId: orderId4
    });
    await db.collection('referralCredits').doc(referrerUid4).set({
      balance: 0,
      totalEarned: 0
    });
    const resId4 = getOrderReservationId(uid4, willId4);
    await db.collection('orderReservations').doc(resId4).set({
      uid: uid4,
      willId: willId4,
      pendingOrderId: orderId4,
      updatedAt: thirtyFiveMinAgo
    });
    await db.collection('orders').doc(orderId4).set({
      orderId: orderId4,
      uid: uid4,
      referredBy: referrerUid4,
      willId: willId4,
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      status: 'PENDING',
      currency: 'INR',
      createdAt: thirtyFiveMinAgo
    });

    const mockFetch4 = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: orderId4,
        order_status: 'PAID',
        order_amount: 249,
        order_currency: 'INR',
        customer_details: { customer_id: uid4 }
      })
    });
    mockOrderRegistry.set(orderId4, mockFetch4);

    const reqApi = makeReq({ order_id: orderId4 });
    const resApi = makeRes();

    // Trigger both simultaneously
    await Promise.all([
      verifyPaymentHandler(reqApi, resApi, {
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: uid4 }),
        cashfree: { appId: 'emulator-app', secretKey: 'emulator-secret' },
        fetch: mockFetch4
      }),
      reconcileOrders.run({})
    ]);
    await assertUnregisteredSentinelIntact('After scenario 4');

    const order4Post = (await db.collection('orders').doc(orderId4).get()).data();
    const payerCredit4 = (await db.collection('referralCredits').doc(uid4).get()).data();
    const referrerCredit4 = (await db.collection('referralCredits').doc(referrerUid4).get()).data();

    assert.equal(order4Post.status, 'PAID', 'Order must be PAID');
    assert.equal(payerCredit4.balance, 0, 'Payer credit balance must be exactly 0 (deducted once)');
    assert.equal(payerCredit4.creditPendingOrderId, null, 'Reservation must be cleared');
    assert.equal(referrerCredit4.balance, 50, 'Referrer must receive exactly ₹50 reward (once)');
    assert.equal(referrerCredit4.totalEarned, 50, 'Referrer totalEarned must be ₹50 (once)');
    console.log('PASS: Concurrent API verify and reconciliation did not duplicate deduction or reward');

    // =========================================================================
    // FULL-SUITE INVARIANT AUDIT: Assert all scenarios remained isolated
    // =========================================================================
    console.log('\n--- Full-Suite Post-Execution Invariant Audit ---');
    const finalOrder1 = (await db.collection('orders').doc(orderId1).get()).data();
    const finalOrder2 = (await db.collection('orders').doc(orderId2).get()).data();
    const finalCredit2 = (await db.collection('referralCredits').doc(uid2).get()).data();
    const finalRes2 = (await db.collection('orderReservations').doc(resId2).get()).data();
    const finalOrder3 = (await db.collection('orders').doc(orderId3).get()).data();
    const finalOrder4 = (await db.collection('orders').doc(orderId4).get()).data();

    assert.equal(finalOrder1.status, 'FAILED', 'Scenario 1 order must remain FAILED');
    assert.equal(finalOrder2.status, 'PENDING', 'Scenario 2 order must remain PENDING across entire suite');
    assert.equal(finalCredit2.creditPendingOrderId, orderId2, 'Scenario 2 referral reservation must remain intact across entire suite');
    assert.equal(finalRes2.pendingOrderId, orderId2, 'Scenario 2 user-Will reservation (pendingOrderId) must remain intact across entire suite');
    assert.equal(finalOrder3.status, 'PENDING', 'Scenario 3 order must remain PENDING (fail closed)');
    assert.equal(finalOrder4.status, 'PAID', 'Scenario 4 order must remain PAID');
    await assertUnregisteredSentinelIntact('Full-suite final audit');

    console.log('PASS: Unregistered stale order remained PENDING with both reservations intact after every scenario');
    console.log('PASS: Scenario 2 order remained PENDING with referral and user-Will reservations intact throughout entire suite');
    console.log('PASS: Zero cross-scenario contamination detected across all 4 scenarios');

    console.log('\n======================================================');
    console.log('ALL 4 RECONCILIATION SCENARIOS VERIFIED SUCCESSFULLY WITH FULL ISOLATION!');
  } finally {
    global.fetch = origFetch;
    await reset('reconcile-user-unregistered-sentinel', 'will-unregistered-sentinel');
  }
}

runReconciliationTests().catch(err => {
  console.error('Reconciliation test failed:', err);
  process.exit(1);
});
