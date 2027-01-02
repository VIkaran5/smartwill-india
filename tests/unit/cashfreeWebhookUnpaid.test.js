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

  it.each([
    ['PAYMENT_FAILED_WEBHOOK', 200],
    ['PAYMENT_USER_DROPPED_WEBHOOK', 200],
    ['PAYMENT_SUCCESS_WEBHOOK', 503]
  ])('%s for an unpaid order leaves it PENDING', async (type, expectedStatus) => {
    const db = makeMockDb({ SW_WH_001: makePendingOrder() });
    const rawBody = JSON.stringify({ type, data: { order: { order_id: 'SW_WH_001' } } });
    const ts = '1746426425612';
    const req = makeRawStreamReq({ rawBody, headers: { 'x-webhook-signature': signWebhook(rawBody, ts), 'x-webhook-timestamp': ts } });
    const res = makeRes();
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({
      order_id: 'SW_WH_001', order_status: 'ACTIVE', order_amount: 299, order_currency: 'INR',
      customer_details: { customer_id: 'uid_wh_1' }
    }) }));
    await verifyPaymentHandler(req, res, {
      db, fetch: fetchFn,
      cashfree: { appId: TEST_APP_ID, secretKey: TEST_SECRET, baseUrl: 'https://sandbox.cashfree.com' }
    });
    expect(res.statusCode).toBe(expectedStatus);
    expect(db._stores.orders.get('SW_WH_001').status).toBe('PENDING');
  });
});
