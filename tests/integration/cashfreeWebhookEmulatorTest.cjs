'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const admin = require('firebase-admin');
const { initIsolatedEmulatorAdmin } = require('./_emulatorGuard.cjs');
const verifyPaymentHandler = require('../../api/verify-payment.js');

const SECRET = 'cfsk_test_emu_webhook_secret';
const APP_ID = 'TEST_APP_EMU_001';

function sign(rawBody, ts, secret = SECRET) {
  return crypto.createHmac('sha256', secret).update(String(ts) + rawBody).digest('base64');
}

function makeRawReq(rawBody, headers) {
  const s = Readable.from([Buffer.from(rawBody, 'utf8')]);
  s.method = 'POST';
  s.headers = { 'content-type': 'application/json', ...headers };
  s.query = {};
  Object.defineProperty(s, 'body', {
    configurable: true,
    enumerable: true,
    get() { throw new Error('req.body touched before raw HMAC check'); }
  });
  return s;
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end(b) { if (b !== undefined) this.body = b; return this; }
  };
}

(async () => {
  const { db } = initIsolatedEmulatorAdmin(admin, process.env, { requiredServices: ['firestore'] });
  const tag = Date.now();
  const orderId = `SW_WH_EMU_${tag}`;
  const uid = `uid_wh_emu_${tag}`;
  const willId = `will-${uid}`;
  const orderRef = db.collection('orders').doc(orderId);
  const auditRef = db.collection('auditLogs').doc(orderId);

  try {
    await orderRef.set({
      orderId, uid, willId, email: 'wh-emu@example.com',
      status: 'PENDING', currency: 'INR', expectedAmount: 299, amount: 299,
      creditRedeemed: 0, referredBy: null
    });

    const cashfree = { appId: APP_ID, secretKey: SECRET, baseUrl: 'https://sandbox.cashfree.com' };
    const rawBody = `{"type":"PAYMENT_SUCCESS_WEBHOOK","data":{"order":{"order_id":"${orderId}","order_amount":299.00,"order_currency":"INR"},"payment":{"cf_payment_id":"cf_${tag}"}}}`;
    const oldTs = String(Date.now() - 35 * 60 * 1000); // 35 min ago (simulates delayed retry)
    const sig = sign(rawBody, oldTs);

    // 1. Bad signature -> 401, stays PENDING
    const rBad = makeRes();
    await verifyPaymentHandler(
      makeRawReq(rawBody, { 'x-webhook-signature': sign(rawBody, oldTs, 'bad'), 'x-webhook-timestamp': oldTs }),
      rBad,
      { db, fetch: async () => { throw new Error('must not call fetch'); }, cashfree }
    );
    assert.equal(rBad.statusCode, 401);
    assert.equal((await orderRef.get()).data().status, 'PENDING');

    // 2. Valid signed webhook with delayed retry ts -> 200 PAID + versionAllowance + auditLog
    const fetchPaid = async (url) => {
      assert.equal(String(url), `https://sandbox.cashfree.com/pg/orders/${orderId}`);
      return {
        ok: true, status: 200,
        json: async () => ({
          order_id: orderId, order_status: 'PAID', order_amount: 299, order_currency: 'INR',
          customer_details: { customer_id: uid }
        })
      };
    };
    const rOk = makeRes();
    await verifyPaymentHandler(
      makeRawReq(rawBody, { 'x-webhook-signature': sig, 'x-webhook-timestamp': oldTs, 'x-webhook-attempt': '3', 'x-webhook-version': '2023-08-01' }),
      rOk,
      { db, fetch: fetchPaid, cashfree, sendTransactionEmail: async () => ({ ok: true }) }
    );
    assert.equal(rOk.statusCode, 200);
    assert.equal(rOk.body.is_paid, true);

    const after1 = (await orderRef.get()).data();
    assert.equal(after1.status, 'PAID');
    assert.equal(after1.cashfreeOrderId, orderId);
    assert.equal(after1.cashfreeCustomerId, uid);
    assert.equal(after1.versionAllowance.baseVersions, 3);
    assert.equal((await auditRef.get()).data().verificationSource, 'cashfree_webhook');

    // 3. Duplicate webhook replay -> 200 idempotent, preserves exact paidAt
    const rDup = makeRes();
    await verifyPaymentHandler(
      makeRawReq(rawBody, { 'x-webhook-signature': sig, 'x-webhook-timestamp': oldTs, 'x-webhook-attempt': '4' }),
      rDup,
      { db, fetch: fetchPaid, cashfree, sendTransactionEmail: async () => ({ ok: true }) }
    );
    assert.equal(rDup.statusCode, 200);
    assert.equal(rDup.body.is_paid, true);
    const after2 = (await orderRef.get()).data();
    assert.equal(after2.paidAt.toMillis(), after1.paidAt.toMillis());

    console.log('CASHFREE_WEBHOOK_EMULATOR_TEST: PASS (3/3 scenarios verified)');
  } finally {
    await orderRef.delete().catch(() => {});
    await auditRef.delete().catch(() => {});
  }
})().catch((err) => {
  console.error('CASHFREE_WEBHOOK_EMULATOR_TEST: FAIL', err);
  process.exit(1);
});
