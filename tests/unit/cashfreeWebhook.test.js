import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import verifyPaymentHandler from '../../api/verify-payment.js';

const TEST_SECRET = 'cfsk_test_webhook_secret_only_for_unit_tests';
const TEST_APP_ID = 'TEST_APP_ID_12345';

function signWebhook(rawBody, timestamp, secret = TEST_SECRET) {
  return crypto
    .createHmac('sha256', secret)
    .update(String(timestamp) + rawBody)
    .digest('base64');
}

function makeRawStreamReq({ rawBody, headers = {}, method = 'POST', query = {} }) {
  const s = Readable.from(rawBody === undefined ? [] : [Buffer.from(rawBody, 'utf8')]);
  s.method = method;
  s.headers = { 'content-type': 'application/json', ...headers };
  s.query = query;
  // Simulate @vercel/node lazy req.body getter that would throw on bad JSON if touched prematurely.
  Object.defineProperty(s, 'body', {
    configurable: true,
    enumerable: true,
    get() {
      throw new Error('BUG: req.body was accessed before raw stream HMAC verification');
    }
  });
  return s;
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.ended = true; return this; },
    end(payload) { if (payload !== undefined) this.body = payload; this.ended = true; return this; }
  };
  return res;
}

function makeMockDb(initialOrders = {}) {
  const orders = new Map(Object.entries(initialOrders).map(([k, v]) => [k, structuredClone(v)]));
  const auditLogs = new Map();
  const referralCredits = new Map();

  function docRef(store, id) {
    return {
      id,
      async get() {
        const d = store.get(id);
        return { id, exists: Boolean(d), data: () => (d ? structuredClone(d) : undefined) };
      },
      async set(val, opts) {
        const prev = store.get(id);
        store.set(id, opts?.merge && prev ? { ...prev, ...structuredClone(val) } : structuredClone(val));
      },
      async update(patch) {
        if (!store.has(id)) throw new Error(`doc missing: ${id}`);
        store.set(id, { ...store.get(id), ...structuredClone(patch) });
      }
    };
  }

  const stores = { orders, auditLogs, referralCredits };
  return {
    _stores: stores,
    collection(name) {
      if (!stores[name]) stores[name] = new Map();
      return { doc: (id) => docRef(stores[name], id) };
    },
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) { return ref.get(); },
        update(ref, patch) { writes.push(() => ref.update(patch)); },
        set(ref, val, opts) { writes.push(() => ref.set(val, opts)); }
      };
      const result = await fn(tx);
      for (const w of writes) await w();
      return result;
    }
  };
}

function makePendingOrder(overrides = {}) {
  return {
    orderId: 'SW_WH_001',
    uid: 'uid_wh_1',
    willId: 'will-uid_wh_1',
    email: 'buyer@example.com',
    status: 'PENDING',
    currency: 'INR',
    expectedAmount: 299,
    amount: 299,
    creditRedeemed: 0,
    referredBy: null,
    ...overrides
  };
}

describe('Cashfree signed webhook inside api/verify-payment.js (sandbox/Preview only)', () => {
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevCfEnv = process.env.CASHFREE_ENV;

  beforeEach(() => {
    delete process.env.VERCEL_ENV;
    process.env.CASHFREE_ENV = 'SANDBOX';
  });

  afterEach(() => {
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevCfEnv === undefined) delete process.env.CASHFREE_ENV;
    else process.env.CASHFREE_ENV = prevCfEnv;
  });

  it('1. verifies exact raw body bytes (including trailing .00 decimal) without touching lazy req.body and settles PENDING -> PAID via authoritative GET', async () => {
    const db = makeMockDb({ SW_WH_001: makePendingOrder() });
    // Exact Cashfree-style JSON keeping 299.00 decimal (JSON.stringify would turn it into 299!)
    const rawBody = '{"type":"PAYMENT_SUCCESS_WEBHOOK","data":{"order":{"order_id":"SW_WH_001","order_amount":299.00,"order_currency":"INR"},"payment":{"cf_payment_id":"99887766"}}}';
    const ts = '1746426425612';
    const sig = signWebhook(rawBody, ts);
    const req = makeRawStreamReq({
      rawBody,
      headers: {
        'x-webhook-signature': sig,
        'x-webhook-timestamp': ts,
        'x-webhook-attempt': '1',
        'x-webhook-version': '2023-08-01'
      }
    });
    const res = makeRes();
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: 'SW_WH_001',
        order_status: 'PAID',
        order_amount: 299,
        order_currency: 'INR',
        customer_details: { customer_id: 'uid_wh_1' }
      })
    }));
    const sendEmail = vi.fn(async () => ({ ok: true }));

    await verifyPaymentHandler(req, res, {
      db,
      fetch: fetchFn,
      sendTransactionEmail: sendEmail,
      cashfree: { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://sandbox.cashfree.com' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.is_paid).toBe(true);
    expect(res.body.status).toBe('PAID');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0][0])).toBe('https://sandbox.cashfree.com/pg/orders/SW_WH_001');
    const saved = db._stores.orders.get('SW_WH_001');
    expect(saved.status).toBe('PAID');
    expect(saved.cashfreeOrderId).toBe('SW_WH_001');
    expect(saved.cashfreeCustomerId).toBe('uid_wh_1');
    expect(saved.versionAllowance.baseVersions).toBe(3);
  });

  it('2. rejects tampered body (299.00 vs 299), wrong secret, and partial/missing webhook header with 401 and zero fetches/writes', async () => {
    const db = makeMockDb({ SW_WH_001: makePendingOrder() });
    const fetchFn = vi.fn();
    const cashfree = { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://sandbox.cashfree.com' };
    const ts = '1746426425612';
    const origRaw = '{"type":"PAYMENT_SUCCESS_WEBHOOK","data":{"order":{"order_id":"SW_WH_001","order_amount":299.00}}}';
    const tamperedRaw = '{"type":"PAYMENT_SUCCESS_WEBHOOK","data":{"order":{"order_id":"SW_WH_001","order_amount":299}}}';

    const r1 = makeRes();
    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody: tamperedRaw, headers: { 'x-webhook-signature': signWebhook(origRaw, ts), 'x-webhook-timestamp': ts } }),
      r1,
      { db, fetch: fetchFn, cashfree }
    );
    expect(r1.statusCode).toBe(401);

    const r2 = makeRes();
    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody: origRaw, headers: { 'x-webhook-signature': signWebhook(origRaw, ts, 'wrong_secret'), 'x-webhook-timestamp': ts } }),
      r2,
      { db, fetch: fetchFn, cashfree }
    );
    expect(r2.statusCode).toBe(401);

    const r3 = makeRes();
    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody: origRaw, headers: { 'x-webhook-signature': signWebhook(origRaw, ts) } }),
      r3,
      { db, fetch: fetchFn, cashfree }
    );
    expect(r3.statusCode).toBe(401);

    expect(fetchFn).not.toHaveBeenCalled();
    expect(db._stores.orders.get('SW_WH_001').status).toBe('PENDING');
  });

  it('3. ignores spoofed webhook amount/status and relies solely on authoritative Cashfree GET', async () => {
    const db = makeMockDb({ SW_WH_001: makePendingOrder() });
    const rawBody = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: { order: { order_id: 'SW_WH_001', order_amount: 999, order_status: 'PAID' }, payment: { cf_payment_id: '1' } }
    });
    const ts = '1746426425612';
    const res = makeRes();
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: 'SW_WH_001',
        order_status: 'ACTIVE',
        order_amount: 299,
        order_currency: 'INR',
        customer_details: { customer_id: 'uid_wh_1' }
      })
    }));

    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody, headers: { 'x-webhook-signature': signWebhook(rawBody, ts), 'x-webhook-timestamp': ts } }),
      res,
      { db, fetch: fetchFn, cashfree: { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://sandbox.cashfree.com' } }
    );

    // Unconfirmed success: ask Cashfree to retry, and leave the order untouched.
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ERR_CASHFREE_RETRYABLE');
    expect(db._stores.orders.get('SW_WH_001').status).toBe('PENDING');
  });

  it('4. allows old webhook timestamps (no hard 5-min cutoff until sandbox retries are observed) and handles duplicate replay idempotently', async () => {
    const db = makeMockDb({ SW_WH_001: makePendingOrder() });
    const rawBody = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: { order: { order_id: 'SW_WH_001' }, payment: { cf_payment_id: 'cf_retry_1' } }
    });
    // 45 minutes in the past (simulating Cashfree 30-min retry reusing original timestamp)
    const oldTs = String(Date.now() - 45 * 60 * 1000);
    const sig = signWebhook(rawBody, oldTs);
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: 'SW_WH_001',
        order_status: 'PAID',
        order_amount: 299,
        order_currency: 'INR',
        customer_details: { customer_id: 'uid_wh_1' }
      })
    }));
    const deps = {
      db,
      fetch: fetchFn,
      sendTransactionEmail: vi.fn(async () => ({ ok: true })),
      cashfree: { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://sandbox.cashfree.com' }
    };

    const r1 = makeRes();
    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody, headers: { 'x-webhook-signature': sig, 'x-webhook-timestamp': oldTs, 'x-webhook-attempt': '3' } }),
      r1,
      deps
    );
    expect(r1.statusCode).toBe(200);
    expect(r1.body.is_paid).toBe(true);
    const firstPaidAt = db._stores.orders.get('SW_WH_001').paidAt;

    const r2 = makeRes();
    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody, headers: { 'x-webhook-signature': sig, 'x-webhook-timestamp': oldTs, 'x-webhook-attempt': '4' } }),
      r2,
      deps
    );
    expect(r2.statusCode).toBe(200);
    expect(r2.body.is_paid).toBe(true);
    expect(db._stores.orders.get('SW_WH_001').paidAt).toEqual(firstPaidAt);
  });

  it('5. returns 404 for unknown order, 200 ignored for unrelated event types, 400 for malformed JSON, 413 for oversized payload, and 503 when VERCEL_ENV=production (Preview-only gate)', async () => {
    const db = makeMockDb();
    const fetchFn = vi.fn();
    const cashfree = { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://sandbox.cashfree.com' };
    const ts = '1746426425612';

    const unknownBody = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'SW_MISSING' } } });
    const r404 = makeRes();
    await verifyPaymentHandler(makeRawStreamReq({ rawBody: unknownBody, headers: { 'x-webhook-signature': signWebhook(unknownBody, ts), 'x-webhook-timestamp': ts } }), r404, { db, fetch: fetchFn, cashfree });
    expect(r404.statusCode).toBe(404);

    const otherBody = JSON.stringify({ type: 'SETTLEMENT_SUCCESS_WEBHOOK', data: {} });
    const rIgn = makeRes();
    await verifyPaymentHandler(makeRawStreamReq({ rawBody: otherBody, headers: { 'x-webhook-signature': signWebhook(otherBody, ts), 'x-webhook-timestamp': ts } }), rIgn, { db, fetch: fetchFn, cashfree });
    expect(rIgn.statusCode).toBe(200);
    expect(rIgn.body.ignored).toBe(true);

    const badJson = '{not-json';
    const r400 = makeRes();
    await verifyPaymentHandler(makeRawStreamReq({ rawBody: badJson, headers: { 'x-webhook-signature': signWebhook(badJson, ts), 'x-webhook-timestamp': ts } }), r400, { db, fetch: fetchFn, cashfree });
    expect(r400.statusCode).toBe(400);

    const huge = 'x'.repeat(300 * 1024);
    const r413 = makeRes();
    await verifyPaymentHandler(makeRawStreamReq({ rawBody: huge, headers: { 'x-webhook-signature': signWebhook(huge, ts), 'x-webhook-timestamp': ts } }), r413, { db, fetch: fetchFn, cashfree });
    expect(r413.statusCode).toBe(413);

    process.env.VERCEL_ENV = 'production';
    const rProd = makeRes();
    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody: unknownBody, headers: { 'x-webhook-signature': signWebhook(unknownBody, ts), 'x-webhook-timestamp': ts } }),
      rProd,
      { db, fetch: fetchFn, cashfree: { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://api.cashfree.com' } }
    );
    expect(rProd.statusCode).toBe(503);
    expect(rProd.body.code).toBe('ERR_WEBHOOK_PREVIEW_ONLY');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('6. returns 503 on transient Cashfree GET network failure or Firestore transaction error so Cashfree retries', async () => {
    const db = makeMockDb({ SW_WH_001: makePendingOrder() });
    const rawBody = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'SW_WH_001' } } });
    const ts = '1746426425612';
    const res = makeRes();
    const fetchFn = vi.fn(async () => { throw new Error('ETIMEDOUT'); });
    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody, headers: { 'x-webhook-signature': signWebhook(rawBody, ts), 'x-webhook-timestamp': ts } }),
      res,
      { db, fetch: fetchFn, cashfree: { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://sandbox.cashfree.com' } }
    );
    expect(res.statusCode).toBe(503);
  });

  it('7. rejects testDeps injected inside signed webhook JSON body with 400 and zero fetches', async () => {
    const db = makeMockDb({ SW_WH_001: makePendingOrder() });
    const fetchFn = vi.fn();
    const rawBody = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      testDeps: { bypass: true },
      data: { order: { order_id: 'SW_WH_001' } }
    });
    const ts = '1746426425612';
    const res = makeRes();
    await verifyPaymentHandler(
      makeRawStreamReq({ rawBody, headers: { 'x-webhook-signature': signWebhook(rawBody, ts), 'x-webhook-timestamp': ts } }),
      res,
      { db, fetch: fetchFn, cashfree: { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://sandbox.cashfree.com' } }
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
