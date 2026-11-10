#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const admin = require('firebase-admin');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('FIRESTORE_EMULATOR_HOST is required');
}
if (!admin.apps.length) {
  admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'smartwill-india' });
}
const db = admin.firestore();

const createOrderHandler = require('../api/create-order.js');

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

let cashfreeCallCount = 0;
const cashfreeCalls = [];

async function createOrder(uid, willId) {
  const req = makeReq({
    name: 'Zero Credit Concurrency Test',
    phone: '9876543210',
    willId
  });
  const res = makeRes();
  await createOrderHandler(req, res, {
    db,
    skipRateLimit: true,
    verifyAuth: async () => ({ uid, email: `${uid}@example.test` }),
    cashfree: { appId: 'emulator-app', secretKey: 'emulator-secret' },
    fetch: async (_url, options) => {
      const payload = JSON.parse(options.body);
      cashfreeCallCount++;
      cashfreeCalls.push({
        order_id: payload.order_id,
        order_amount: payload.order_amount
      });
      return {
        ok: true,
        json: async () => ({
          order_id: payload.order_id,
          payment_session_id: `session-${payload.order_id}`
        })
      };
    }
  });
  return { res, body: res.body };
}

async function runTest(balance, label) {
  let duplicateOccurred = false;
  let finalOrdersCount = 0;
  let attemptNumber = 0;

  for (let attempt = 1; attempt <= 5; attempt++) {
    attemptNumber = attempt;
    const uid = `repro-user-${balance}-att${attempt}`;
    const willId = `will-repro-${balance}`;
    await reset(uid);
    await db.collection('users').doc(uid).set({ name: 'Test User' });
    await db.collection('referralCredits').doc(uid).set({
      balance,
      totalEarned: balance,
      totalReferred: balance > 0 ? 1 : 0
    });

    cashfreeCallCount = 0;
    cashfreeCalls.length = 0;

    const [reqA, reqB] = await Promise.all([
      createOrder(uid, willId),
      createOrder(uid, willId)
    ]);

    const ordersSnap = await db.collection('orders').where('uid', '==', uid).get();
    finalOrdersCount = ordersSnap.size;

    if (ordersSnap.size > 1) {
      duplicateOccurred = true;
      console.log(`\n======================================================`);
      console.log(`[Reproduction Run] ${label} (balance = ?${balance}) - Contention Hit on Attempt ${attempt}`);
      console.log(`Request A: status=${reqA.res.statusCode}, body=`, reqA.body);
      console.log(`Request B: status=${reqB.res.statusCode}, body=`, reqB.body);
      console.log(`Firestore Orders count in collection 'orders': ${ordersSnap.size}`);
      ordersSnap.forEach(d => {
        const data = d.data();
        console.log(`  - OrderDoc ID: ${d.id}, amount: ${data.amount}, creditRedeemed: ${data.creditRedeemed}, status: ${data.status}`);
      });
      console.log(`Cashfree initialization calls: ${cashfreeCallCount}`);
      cashfreeCalls.forEach((call, i) => {
        console.log(`  - Call ${i + 1}: order_id=${call.order_id}, amount=${call.order_amount}`);
      });
      console.log(`=> Outcome: DEFECT CONFIRMED: DUPLICATE ORDERS CREATED`);
      break;
    }
  }

  return {
    balance,
    ordersCount: finalOrdersCount,
    cashfreeCallCount,
    duplicateOccurred,
    attempts: attemptNumber
  };
}

async function main() {
  console.log('Starting Finding 1 Reproduction against Firestore Emulator...');
  const result0 = await runTest(0, 'Scenario 1: User with ?0 balance');
  const result49 = await runTest(49, 'Scenario 2: User with ?49 balance');

  console.log('\n================== SUMMARY ==================');
  console.log(`?0 Balance: Orders created: ${result0.ordersCount}, Cashfree calls: ${result0.cashfreeCallCount}, Defect confirmed: ${result0.duplicateOccurred} (attempts: ${result0.attempts})`);
  console.log(`?49 Balance: Orders created: ${result49.ordersCount}, Cashfree calls: ${result49.cashfreeCallCount}, Defect confirmed: ${result49.duplicateOccurred} (attempts: ${result49.attempts})`);
  process.exit(0);
}

main().catch(err => {
  console.error('Test execution error:', err);
  process.exit(1);
});
