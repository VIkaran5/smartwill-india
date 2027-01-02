import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import verifyPaymentHandler from '../../api/verify-payment.js';

function makeReq(body, uid = 'uid_cp_1') {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer test_${uid}` },
    query: {},
    body
  };
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
    end(p) { if (p !== undefined) this.body = p; return this; }
  };
}

function makeDb({ orders = {}, referralCredits = {} } = {}) {
  const stores = {
    orders: new Map(Object.entries(orders).map(([k, v]) => [k, structuredClone(v)])),
    referralCredits: new Map(Object.entries(referralCredits).map(([k, v]) => [k, structuredClone(v)])),
    auditLogs: new Map()
  };
  let orderWrites = 0;
  let creditWrites = 0;

  function docRef(storeName, id) {
    return {
      _store: storeName,
      id,
      async get() {
        const d = stores[storeName].get(id);
        return { id, exists: Boolean(d), data: () => (d ? structuredClone(d) : undefined) };
      },
      async set(val, opts) {
        if (storeName === 'orders') orderWrites += 1;
        if (storeName === 'referralCredits') creditWrites += 1;
        const prev = stores[storeName].get(id);
        stores[storeName].set(id, opts?.merge && prev ? { ...prev, ...structuredClone(val) } : structuredClone(val));
      },
      async update(patch) {
        if (storeName === 'orders') orderWrites += 1;
        if (storeName === 'referralCredits') creditWrites += 1;
        if (!stores[storeName].has(id)) throw new Error(`missing ${storeName}/${id}`);
        stores[storeName].set(id, { ...stores[storeName].get(id), ...structuredClone(patch) });
      }
    };
  }

  return {
    _stores: stores,
    getCounts: () => ({ orderWrites, creditWrites }),
    collection(name) {
      if (!stores[name]) stores[name] = new Map();
      return { doc: (id) => docRef(name, id) };
    },
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) { return ref.get(); },
        update(ref, patch) { writes.push(() => ref.update(patch)); },
        set(ref, val, opts) { writes.push(() => ref.set(val, opts)); }
      };
      const out = await fn(tx);
      for (const w of writes) await w();
      return out;
    }
  };
}

describe('client-pull verify-payment must keep unpaid ACTIVE orders PENDING', () => {
  const prevVercelEnv = process.env.VERCEL_ENV;

  beforeEach(() => {
    delete process.env.VERCEL_ENV;
  });

  afterEach(() => {
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
  });

  const cashfree = { appId: 'TEST_APP_CP', secretKey: 'cfsk_test_cp', baseUrl: 'https://sandbox.cashfree.com' };
  const verifyAuth = async () => ({ uid: 'uid_cp_1', email: 'cp@example.com' });

  it('1. Cashfree ACTIVE on PENDING order leaves order PENDING, preserves creditPendingOrderId, performs zero order/credit writes', async () => {
    const db = makeDb({
      orders: {
        SW_CP_001: {
          orderId: 'SW_CP_001',
          uid: 'uid_cp_1',
          willId: 'will-uid_cp_1',
          status: 'PENDING',
          currency: 'INR',
          expectedAmount: 249,
          amount: 249,
          creditRedeemed: 50,
          referredBy: null
        }
      },
      referralCredits: {
        uid_cp_1: { balance: 50, creditPendingOrderId: 'SW_CP_001' }
      }
    });
    const res = makeRes();
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: 'SW_CP_001',
        order_status: 'ACTIVE',
        order_amount: 249,
        order_currency: 'INR',
        customer_details: { customer_id: 'uid_cp_1' }
      })
    }));

    await verifyPaymentHandler(makeReq({ order_id: 'SW_CP_001' }), res, {
      db, fetch: fetchFn, verifyAuth, cashfree, skipRateLimit: true
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.is_paid).toBe(false);
    expect(res.body.status).toBe('PENDING');
    expect(db._stores.orders.get('SW_CP_001').status).toBe('PENDING');
    expect(db._stores.referralCredits.get('uid_cp_1').creditPendingOrderId).toBe('SW_CP_001');
    expect(db.getCounts()).toEqual({ orderWrites: 0, creditWrites: 0 });
  });

  it('2. Cashfree EXPIRED on PENDING order closes it to EXPIRED and releases creditPendingOrderId', async () => {
    const db = makeDb({
      orders: {
        SW_CP_002: {
          orderId: 'SW_CP_002',
          uid: 'uid_cp_1',
          willId: 'will-uid_cp_1',
          status: 'PENDING',
          currency: 'INR',
          expectedAmount: 249,
          amount: 249,
          creditRedeemed: 50,
          referredBy: null
        }
      },
      referralCredits: {
        uid_cp_1: { balance: 50, creditPendingOrderId: 'SW_CP_002' }
      }
    });
    const res = makeRes();
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: 'SW_CP_002',
        order_status: 'EXPIRED',
        order_amount: 249,
        order_currency: 'INR',
        customer_details: { customer_id: 'uid_cp_1' }
      })
    }));

    await verifyPaymentHandler(makeReq({ order_id: 'SW_CP_002' }), res, {
      db, fetch: fetchFn, verifyAuth, cashfree, skipRateLimit: true
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.is_paid).toBe(false);
    expect(db._stores.orders.get('SW_CP_002').status).toBe('EXPIRED');
    expect(db._stores.referralCredits.get('uid_cp_1').creditPendingOrderId).toBeNull();
  });

  it('3. Cashfree ACTIVE on already-PAID order preserves settled PAID status', async () => {
    const db = makeDb({
      orders: {
        SW_CP_003: {
          orderId: 'SW_CP_003',
          uid: 'uid_cp_1',
          willId: 'will-uid_cp_1',
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          paidAt: '2026-12-01T00:00:00.000Z',
          verifiedAt: '2026-12-01T00:00:00.000Z'
        }
      }
    });
    const res = makeRes();
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        order_id: 'SW_CP_003',
        order_status: 'ACTIVE',
        order_amount: 299,
        order_currency: 'INR',
        customer_details: { customer_id: 'uid_cp_1' }
      })
    }));

    await verifyPaymentHandler(makeReq({ order_id: 'SW_CP_003' }), res, {
      db, fetch: fetchFn, verifyAuth, cashfree, skipRateLimit: true
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.is_paid).toBe(true);
    expect(res.body.status).toBe('PAID');
    expect(db._stores.orders.get('SW_CP_003').status).toBe('PAID');
  });
});
