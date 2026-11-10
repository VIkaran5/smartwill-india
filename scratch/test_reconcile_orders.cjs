#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const admin = require('firebase-admin');

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'smartwill-india';
process.env.CASHFREE_APP_ID = 'test-app-id';
process.env.CASHFREE_SECRET_KEY = 'test-secret-key';

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('FIRESTORE_EMULATOR_HOST is required');
}
if (!admin.apps.length) {
  admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });
}
const db = admin.firestore();

const { reconcileOrders } = require('../functions/reconcileOrders.js');
const verifyPaymentHandler = require('../api/verify-payment.js');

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

async function reset(uid) {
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
  await batch.commit();
}

async function runReconciliationTests() {
  console.log('--- Starting reconcileOrders Integration Verification ---');
  const origFetch = global.fetch;

  try {
    // SCENARIO 1: Cashfree 404 -> order becomes FAILED, only its own reservation is released
    console.log('\n[Reconciliation Test 1] Cashfree 404');
    const uid1 = 'reconcile-user-404';
    const orderId1 = 'SW_RECONCILE_404';
    await reset(uid1);
    await db.collection('users').doc(uid1).set({ name: 'User 404' });
    await db.collection('referralCredits').doc(uid1).set({
      balance: 50,
      totalEarned: 50,
      creditPendingOrderId: orderId1
    });
    // Create stale pending order (>30 min old)
    const thirtyFiveMinAgo = admin.firestore.Timestamp.fromMillis(Date.now() - 35 * 60 * 1000);
    await db.collection('orders').doc(orderId1).set({
      orderId: orderId1,
      uid: uid1,
      willId: 'will-404',
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      status: 'PENDING',
      currency: 'INR',
      createdAt: thirtyFiveMinAgo
    });

    global.fetch = async () => ({
      ok: false,
      status: 404,
      json: async () => ({ message: 'Order does not exist' })
    });

    await reconcileOrders.run({});

    const order1Post = (await db.collection('orders').doc(orderId1).get()).data();
    const credit1Post = (await db.collection('referralCredits').doc(uid1).get()).data();
    assert.equal(order1Post.status, 'FAILED', 'Order status must be FAILED on 404');
    assert.equal(credit1Post.creditPendingOrderId, null, 'Own reservation must be cleared on 404');
    assert.equal(credit1Post.balance, 50, 'Credit balance must remain 50');
    console.log('PASS: Cashfree 404 marked order FAILED and released reservation');

    // SCENARIO 2: Cashfree 5xx/network failure -> order remains PENDING, reservation retained
    console.log('\n[Reconciliation Test 2] Cashfree 5xx / gateway failure');
    const uid2 = 'reconcile-user-502';
    const orderId2 = 'SW_RECONCILE_502';
    await reset(uid2);
    await db.collection('users').doc(uid2).set({ name: 'User 502' });
    await db.collection('referralCredits').doc(uid2).set({
      balance: 50,
      totalEarned: 50,
      creditPendingOrderId: orderId2
    });
    await db.collection('orders').doc(orderId2).set({
      orderId: orderId2,
      uid: uid2,
      willId: 'will-502',
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      status: 'PENDING',
      currency: 'INR',
      createdAt: thirtyFiveMinAgo
    });

    global.fetch = async () => ({
      ok: false,
      status: 502,
      json: async () => ({ message: 'Bad Gateway' })
    });

    await reconcileOrders.run({});

    const order2Post = (await db.collection('orders').doc(orderId2).get()).data();
    const credit2Post = (await db.collection('referralCredits').doc(uid2).get()).data();
    assert.equal(order2Post.status, 'PENDING', 'Order must remain PENDING on gateway 5xx');
    assert.equal(credit2Post.creditPendingOrderId, orderId2, 'Reservation must be retained on 5xx');
    console.log('PASS: Cashfree 5xx retained PENDING status and kept reservation intact');

    // SCENARIO 3: Paid Cashfree response with mismatched reservation -> settlement fails closed
    console.log('\n[Reconciliation Test 3] Paid Cashfree response with reservation mismatch');
    const uid3 = 'reconcile-user-mismatch';
    const orderId3 = 'SW_RECONCILE_MISMATCH';
    await reset(uid3);
    await db.collection('users').doc(uid3).set({ name: 'User Mismatch' });
    // User holds reservation for a DIFFERENT order
    await db.collection('referralCredits').doc(uid3).set({
      balance: 50,
      totalEarned: 50,
      creditPendingOrderId: 'ANOTHER_ACTIVE_ORDER'
    });
    await db.collection('orders').doc(orderId3).set({
      orderId: orderId3,
      uid: uid3,
      willId: 'will-mismatch',
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      status: 'PENDING',
      currency: 'INR',
      createdAt: thirtyFiveMinAgo
    });

    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: orderId3,
        order_status: 'PAID',
        order_amount: 249,
        order_currency: 'INR',
        customer_details: { customer_id: uid3 }
      })
    });

    await reconcileOrders.run({});

    const order3Post = (await db.collection('orders').doc(orderId3).get()).data();
    const credit3Post = (await db.collection('referralCredits').doc(uid3).get()).data();
    assert.equal(order3Post.status, 'PENDING', 'Order must fail closed and remain PENDING on reservation mismatch');
    assert.equal(credit3Post.creditPendingOrderId, 'ANOTHER_ACTIVE_ORDER', 'Existing reservation must not be overwritten');
    assert.equal(credit3Post.balance, 50, 'Credit must not be deducted');
    const auditDoc = await db.collection('auditLogs').doc(`credit_reservation_${orderId3}`).get();
    assert.equal(auditDoc.exists, true, 'Audit log for reservation mismatch must exist');
    assert.equal(auditDoc.data().code, 'ERR_CREDIT_RESERVATION_MISMATCH');
    console.log('PASS: Paid order with reservation mismatch failed closed (status PENDING, balance unchanged, audit logged)');

    // SCENARIO 4: Concurrent API verification and scheduled reconciliation -> no duplicate deduction/reward
    console.log('\n[Reconciliation Test 4] Concurrent API verification and reconciliation');
    const uid4 = 'reconcile-user-concurrent';
    const referrerUid4 = 'reconcile-referrer-user';
    const orderId4 = 'SW_RECONCILE_CONCURRENT';
    await reset(uid4);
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
    await db.collection('orders').doc(orderId4).set({
      orderId: orderId4,
      uid: uid4,
      referredBy: referrerUid4,
      willId: 'will-concurrent',
      amount: 249,
      expectedAmount: 249,
      creditRedeemed: 50,
      status: 'PENDING',
      currency: 'INR',
      createdAt: thirtyFiveMinAgo
    });

    const mockFetchSuccess = async () => ({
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

    global.fetch = mockFetchSuccess;

    const reqApi = makeReq({ order_id: orderId4 });
    const resApi = makeRes();

    // Trigger both simultaneously
    const [apiResult, reconResult] = await Promise.all([
      verifyPaymentHandler(reqApi, resApi, {
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: uid4 }),
        cashfree: { appId: 'emulator-app', secretKey: 'emulator-secret' },
        fetch: mockFetchSuccess
      }),
      reconcileOrders.run({})
    ]);

    const order4Post = (await db.collection('orders').doc(orderId4).get()).data();
    const payerCredit4 = (await db.collection('referralCredits').doc(uid4).get()).data();
    const referrerCredit4 = (await db.collection('referralCredits').doc(referrerUid4).get()).data();

    assert.equal(order4Post.status, 'PAID', 'Order must be PAID');
    assert.equal(payerCredit4.balance, 0, 'Payer credit balance must be exactly 0 (deducted once)');
    assert.equal(payerCredit4.creditPendingOrderId, null, 'Reservation must be cleared');
    assert.equal(referrerCredit4.balance, 50, 'Referrer must receive exactly ?50 reward (once)');
    assert.equal(referrerCredit4.totalEarned, 50, 'Referrer totalEarned must be ?50 (once)');
    console.log('PASS: Concurrent API verify and reconciliation did not duplicate deduction or reward');

    console.log('\n======================================================');
    console.log('ALL 4 RECONCILIATION SCENARIOS VERIFIED SUCCESSFULLY!');
  } finally {
    global.fetch = origFetch;
  }
}

runReconciliationTests().catch(err => {
  console.error('Reconciliation test failed:', err);
  process.exit(1);
});
