import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import { issuePdfIssuanceToken, verifyCryptographicContextToken } from '../../server/evidenceVerificationEngine.js';
import { isCashfreeOrderPaymentValid, resolveCashfreeOrderStatus } from '../../functions/cashfreePayment.cjs';
import verifyPaymentHandler from '../../api/verify-payment.js';
import createOrderHandler from '../../api/create-order.js';
import middleware from '../../api/_lib/middleware.js';

const { _resetRateLimitStore } = middleware;

if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
}

function createMockReqRes(method = 'POST', headers = {}, body = {}, authUser = null) {
  const req = {
    method,
    headers: { ...headers },
    body,
    auth: authUser,
    socket: { remoteAddress: '127.0.0.1' }
  };
  const resHeaders = {};
  const res = {
    statusCode: 200,
    headers: resHeaders,
    body: null,
    ended: false,
    setHeader(k, v) {
      resHeaders[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    }
  };
  return { req, res };
}

function createQueryChain() {
  const chain = {
    where: () => chain,
    limit: () => chain,
    get: async () => ({ empty: true, docs: [] })
  };
  return chain;
}

function createMockFirestore(initialData = {}) {
  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    referralCredits: new Map(Object.entries(initialData.referralCredits || {})),
    orderReservations: new Map(Object.entries(initialData.orderReservations || {})),
    users: new Map(Object.entries(initialData.users || {})),
    auditLogs: new Map()
  };

  const getDoc = (col, id) => {
    const data = store[col]?.get(id);
    return {
      exists: Boolean(data),
      id,
      data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined)
    };
  };

  const db = {
    _store: store,
    collection: (colName) => ({
      doc: (docId) => ({
        id: docId,
        colName,
        get: async () => getDoc(colName, docId),
        set: async (val, opts = {}) => {
          if (!store[colName]) store[colName] = new Map();
          if (opts.merge) {
            const curr = store[colName].get(docId) || {};
            store[colName].set(docId, { ...curr, ...JSON.parse(JSON.stringify(val)) });
          } else {
            store[colName].set(docId, JSON.parse(JSON.stringify(val)));
          }
        },
        update: async (val) => {
          const curr = store[colName]?.get(docId) || {};
          store[colName].set(docId, { ...curr, ...JSON.parse(JSON.stringify(val)) });
        }
      }),
      where: () => createQueryChain()
    }),
    runTransaction: async (updateFunction) => {
      const writes = [];
      const tx = {
        get: async (ref) => {
          if (ref.colName && ref.id) return getDoc(ref.colName, ref.id);
          return { exists: false, data: () => undefined };
        },
        set: (ref, val, opts = {}) => writes.push({ type: 'set', ref, val, opts }),
        update: (ref, val) => writes.push({ type: 'update', ref, val }),
        delete: (ref) => writes.push({ type: 'delete', ref })
      };
      const result = await updateFunction(tx);
      // Apply writes only after the callback succeeds, matching Firestore's
      // all-or-nothing transaction behavior when a security guard throws.
      for (const write of writes) {
        const { ref } = write;
        if (!store[ref.colName]) store[ref.colName] = new Map();
        const current = store[ref.colName].get(ref.id) || {};
        if (write.type === 'delete') {
          store[ref.colName].delete(ref.id);
          continue;
        }
        const value = JSON.parse(JSON.stringify(write.val));
        if (write.type === 'update' || write.opts?.merge) {
          store[ref.colName].set(ref.id, { ...current, ...value });
        } else {
          store[ref.colName].set(ref.id, value);
        }
      }
      return result;
    }
  };

  return db;
}

describe('PDF issuance V2 authorization', () => {
  const dbFor = uid => ({
    collection: name => ({
      doc: id => ({ get: async () => ({ exists: name === 'wills', data: () => ({ userId: uid, willId: id }) }) })
    })
  });

  it('issues and verifies a V2 token bound to exact Will snapshot, orderId and true readiness', async () => {
    const token = await issuePdfIssuanceToken({
      auth: { uid: 'user-1' }, willId: 'will-1', orderId: 'SW_123', db: dbFor('user-1'),
      snapshotHash: 'a'.repeat(64), canGenerateWill: true
    });
    const claims = verifyCryptographicContextToken(token, 'PDF_ISSUANCE');
    expect(claims.version).toBe(2);
    expect(claims.canGenerateWill).toBe(true);
    expect(claims.snapshotHash).toBe('a'.repeat(64));
    expect(claims.willId).toBe('will-1');
    expect(claims.orderId).toBe('SW_123');
    expect(claims.expiresAt - claims.issuedAt).toBe(900000);
  });

  it('refuses to issue when readiness is not literal true', async () => {
    await expect(issuePdfIssuanceToken({
      auth: { uid: 'user-1' }, willId: 'will-1', orderId: 'SW_123', db: dbFor('user-1'),
      snapshotHash: 'a'.repeat(64), canGenerateWill: 'false'
    })).rejects.toThrow('ERR_INVALID_PDF_ISSUANCE_REQUEST');
  });

  it('refuses to issue a V2 token without a non-empty orderId', async () => {
    await expect(issuePdfIssuanceToken({
      auth: { uid: 'user-1' }, willId: 'will-1', db: dbFor('user-1'),
      snapshotHash: 'a'.repeat(64), canGenerateWill: true
    })).rejects.toThrow('ERR_INVALID_PDF_ISSUANCE_REQUEST');
  });

  it('rejects V2 token tampering and wrong purpose', async () => {
    const token = await issuePdfIssuanceToken({
      auth: { uid: 'user-1' }, willId: 'will-1', orderId: 'SW_123', db: dbFor('user-1'),
      snapshotHash: 'b'.repeat(64), canGenerateWill: true
    });
    expect(() => verifyCryptographicContextToken({
      ...token, claims: { ...token.claims, canGenerateWill: false }
    }, 'PDF_ISSUANCE')).toThrow();
    expect(() => verifyCryptographicContextToken({
      ...token, claims: { ...token.claims, orderId: undefined }
    }, 'PDF_ISSUANCE')).toThrow();
    expect(() => verifyCryptographicContextToken({
      ...token, claims: { ...token.claims, orderId: 'SW_OTHER_ORDER' }
    }, 'PDF_ISSUANCE')).toThrow();
    expect(() => verifyCryptographicContextToken(token, 'LEGAL_EVALUATION')).toThrow();
  });
});

describe('Cashfree Order Provenance & Handler-Level Security Tests', () => {
  beforeEach(() => {
    _resetRateLimitStore();
  });

  const validCfData = {
    order_id: 'SW_ORD_555',
    order_status: 'PAID',
    order_amount: 299,
    order_currency: 'INR',
    customer_details: { customer_id: 'user-555' }
  };

  it('accepts exact server order, customer, amount and currency', () => {
    expect(isCashfreeOrderPaymentValid(validCfData, { expectedAmount: 299, userId: 'user-555', orderId: 'SW_ORD_555' })).toBe(true);
  });

  it('10. Cashfree says PAID but amount is incorrect -> must not mark Firestore order PAID', async () => {
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORD_555': {
          orderId: 'SW_ORD_555',
          uid: 'user-555',
          status: 'PENDING',
          expectedAmount: 299,
          amount: 299,
          currency: 'INR'
        }
      }
    });

    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        ...validCfData,
        order_amount: 10 // Attacker paid ₹10 instead of ₹299
      })
    });

    const { req, res } = createMockReqRes('POST', {}, { order_id: 'SW_ORD_555' }, { uid: 'user-555' });
    await verifyPaymentHandler(req, res, {
      db: mockDb,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.is_paid).toBe(false);
    expect(res.body.status).toBe('PAYMENT_MISMATCH');

    const updated = await mockDb.collection('orders').doc('SW_ORD_555').get();
    expect(updated.data().status).toBe('PAYMENT_MISMATCH');
    expect(updated.data().paidAt).toBeNull();
  });

  it('11. Cashfree currency mismatch -> must not mark PAID', async () => {
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORD_555': {
          orderId: 'SW_ORD_555',
          uid: 'user-555',
          status: 'PENDING',
          expectedAmount: 299,
          amount: 299,
          currency: 'INR'
        }
      }
    });

    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        ...validCfData,
        order_currency: 'USD'
      })
    });

    const { req, res } = createMockReqRes('POST', {}, { order_id: 'SW_ORD_555' }, { uid: 'user-555' });
    await verifyPaymentHandler(req, res, {
      db: mockDb,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.is_paid).toBe(false);
    expect(res.body.status).toBe('PAYMENT_MISMATCH');

    const updated = await mockDb.collection('orders').doc('SW_ORD_555').get();
    expect(updated.data().status).toBe('PAYMENT_MISMATCH');
    expect(updated.data().paidAt).toBeNull();
  });

  it('12. Cashfree customer ID mismatch -> must not mark PAID', async () => {
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORD_555': {
          orderId: 'SW_ORD_555',
          uid: 'user-555',
          status: 'PENDING',
          expectedAmount: 299,
          amount: 299,
          currency: 'INR'
        }
      }
    });

    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        ...validCfData,
        customer_details: { customer_id: 'attacker-different-uid' }
      })
    });

    const { req, res } = createMockReqRes('POST', {}, { order_id: 'SW_ORD_555' }, { uid: 'user-555' });
    await verifyPaymentHandler(req, res, {
      db: mockDb,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.is_paid).toBe(false);
    expect(res.body.status).toBe('PAYMENT_MISMATCH');

    const updated = await mockDb.collection('orders').doc('SW_ORD_555').get();
    expect(updated.data().status).toBe('PAYMENT_MISMATCH');
    expect(updated.data().paidAt).toBeNull();
  });

  it('13. Missing Firestore order -> 404 ERR_ORDER_NOT_FOUND, never reconstructed', async () => {
    const mockDb = createMockFirestore({ orders: {} });

    const { req, res } = createMockReqRes('POST', {}, { order_id: 'SW_NONEXISTENT' }, { uid: 'user-555' });
    await verifyPaymentHandler(req, res, {
      db: mockDb,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(404);
    expect(res.body.code).toBe('ERR_ORDER_NOT_FOUND');
    // Ensure no order was reconstructed
    const check = await mockDb.collection('orders').doc('SW_NONEXISTENT').get();
    expect(check.exists).toBe(false);
  });

  it('14. Database unavailable -> payment verification fails closed with 503', async () => {
    const { req, res } = createMockReqRes('POST', {}, { order_id: 'SW_ORD_555' }, { uid: 'user-555' });
    await verifyPaymentHandler(req, res, {
      db: null,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ERR_DB_UNAVAILABLE');
  });

  it('15. Existing legitimate referral-discount payment succeeds at discounted expectedAmount', async () => {
    const discountedAmount = 249; // ₹299 base - ₹50 credit
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORD_DISCOUNTED': {
          orderId: 'SW_ORD_DISCOUNTED',
          uid: 'user-555',
          status: 'PENDING',
          expectedAmount: discountedAmount,
          amount: discountedAmount,
          creditRedeemed: 50,
          currency: 'INR'
        }
      },
      referralCredits: {
        'user-555': { balance: 50, creditPendingOrderId: 'SW_ORD_DISCOUNTED' }
      }
    });

    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        order_id: 'SW_ORD_DISCOUNTED',
        order_status: 'PAID',
        order_amount: discountedAmount,
        order_currency: 'INR',
        customer_details: { customer_id: 'user-555' }
      })
    });

    const { req, res } = createMockReqRes('POST', {}, { order_id: 'SW_ORD_DISCOUNTED' }, { uid: 'user-555' });
    await verifyPaymentHandler(req, res, {
      db: mockDb,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.is_paid).toBe(true);
    expect(res.body.status).toBe('PAID');

    const updated = await mockDb.collection('orders').doc('SW_ORD_DISCOUNTED').get();
    expect(updated.data().status).toBe('PAID');
    expect(updated.data().amount_paid).toBe(discountedAmount);
  });

  it('15b. Refuses discounted settlement when another order owns the credit reservation', async () => {
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORDER_A': {
          orderId: 'SW_ORDER_A', uid: 'user-555', status: 'PENDING',
          expectedAmount: 249, amount: 249, creditRedeemed: 50, currency: 'INR'
        }
      },
      referralCredits: {
        'user-555': { balance: 50, creditPendingOrderId: 'SW_ORDER_B' }
      }
    });
    const { req, res } = createMockReqRes('POST', {}, { order_id: 'SW_ORDER_A' }, { uid: 'user-555' });
    await verifyPaymentHandler(req, res, {
      db: mockDb,
      fetch: async () => ({
        ok: true,
        json: async () => ({
          order_id: 'SW_ORDER_A', order_status: 'PAID', order_amount: 249,
          order_currency: 'INR', customer_details: { customer_id: 'user-555' }
        })
      }),
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ERR_CREDIT_RESERVATION_MISMATCH');
    const order = await mockDb.collection('orders').doc('SW_ORDER_A').get();
    const credits = await mockDb.collection('referralCredits').doc('user-555').get();
    expect(order.data().status).toBe('PENDING');
    expect(credits.data().balance).toBe(50);
    expect(credits.data().creditPendingOrderId).toBe('SW_ORDER_B');
  });

  it('16. Previously settled PAID order is NOT overwritten or downgraded by subsequent failed check', async () => {
    const paidTimestamp = 1700000000000;
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORD_SETTLED': {
          orderId: 'SW_ORD_SETTLED',
          uid: 'user-555',
          status: 'PAID',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          currency: 'INR',
          cashfreeOrderId: 'SW_ORD_SETTLED',
          cashfreeCustomerId: 'user-555',
          paidAt: paidTimestamp,
          verifiedAt: paidTimestamp
        }
      }
    });

    // Gateway temporarily returns FAILED on re-query
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        order_id: 'SW_ORD_SETTLED',
        order_status: 'FAILED',
        order_amount: 299,
        order_currency: 'INR',
        customer_details: { customer_id: 'user-555' }
      })
    });

    const { req, res } = createMockReqRes('POST', {}, { order_id: 'SW_ORD_SETTLED' }, { uid: 'user-555' });
    await verifyPaymentHandler(req, res, {
      db: mockDb,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    const settledDoc = await mockDb.collection('orders').doc('SW_ORD_SETTLED').get();
    // Status must remain PAID; paidAt must NOT be wiped!
    expect(settledDoc.data().status).toBe('PAID');
    expect(settledDoc.data().paidAt).toBe(paidTimestamp);
  });

  it('17. Order creation rejects a missing Will ID before contacting Cashfree', async () => {
    let cashfreeCalled = false;
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Rohan Verma',
      phone: '9876543210'
    }, { uid: 'user-555' });

    await createOrderHandler(req, res, {
      db: createMockFirestore(),
      fetch: async () => {
        cashfreeCalled = true;
        return { ok: true, json: async () => ({ payment_session_id: 'unexpected' }) };
      },
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(400);
    expect(res.body.details.willId).toBeDefined();
    expect(cashfreeCalled).toBe(false);
  });

  it('18. Order creation fails closed if Firestore cannot persist (Cashfree never called)', async () => {
    let cashfreeCalled = false;
    const mockFetch = async () => {
      cashfreeCalled = true;
      return { ok: true, json: async () => ({ payment_session_id: 'sess_123', order_id: 'SW_123' }) };
    };

    const failingDb = {
      collection: () => ({
        doc: () => ({
          set: async () => { throw new Error('Firestore connection timeout'); },
          get: async () => ({ exists: false })
        }),
        where: () => createQueryChain()
      })
    };

    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Rohan Verma',
      phone: '9876543210',
      willId: 'will-999'
    }, { uid: 'user-555' });

    await createOrderHandler(req, res, {
      db: failingDb,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ERR_ORDER_PERSISTENCE_FAILED');
    expect(cashfreeCalled).toBe(false); // Verified: Zero orphaned payable orders!
  });

  it('19. Order creation binds willId and persists pending order', async () => {
    const mockDb = createMockFirestore({ orders: {} });
    let createdPayload = null;

    const mockFetch = async (url, opts) => {
      createdPayload = JSON.parse(opts.body);
      return {
        ok: true,
        json: async () => ({
          payment_session_id: 'sess_live_999',
          order_id: createdPayload.order_id
        })
      };
    };

    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer',
      phone: '9876543210',
      willId: 'will-target-888'
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.payment_session_id).toBe('sess_live_999');

    const createdOrder = await mockDb.collection('orders').doc(res.body.order_id).get();
    expect(createdOrder.exists).toBe(true);
    expect(createdOrder.data().willId).toBe('will-target-888');
    expect(createdOrder.data().amount).toBe(299);
    expect(createdOrder.data().status).toBe('PENDING');
  });

  it('19a. Web checkout writes a deterministic user-Will reservation even without referral credit', async () => {
    const mockDb = createMockFirestore({ referralCredits: { 'user-555': { balance: 0 } } });
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer', phone: '9876543210', willId: 'will-idempotency-zero-credit'
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      fetch: async (_url, opts) => ({
        ok: true,
        json: async () => ({ order_id: JSON.parse(opts.body).order_id, payment_session_id: 'sess_zero_credit' })
      }),
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    const reservationId = crypto.createHash('sha256')
      .update('user-555\0will-idempotency-zero-credit').digest('hex');
    const reservation = await mockDb.collection('orderReservations').doc(reservationId).get();
    expect(reservation.exists).toBe(true);
    expect(reservation.data().uid).toBe('user-555');
    expect(reservation.data().willId).toBe('will-idempotency-zero-credit');
    expect(reservation.data().pendingOrderId).toBe(res.body.order_id);
  });

  it('19b. Cashfree initialization failure releases the exact referral reservation', async () => {
    const mockDb = createMockFirestore({
      referralCredits: {
        'user-555': { balance: 50, totalEarned: 50, totalReferred: 1 }
      }
    });
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer',
      phone: '9876543210',
      willId: 'will-cashfree-failure'
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      fetch: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ message: 'controlled gateway rejection' })
      }),
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(400);
    const order = [...mockDb._store.orders.values()][0];
    expect(order.status).toBe('FAILED');
    expect(order.creditRedeemed).toBe(50);
    const credit = await mockDb.collection('referralCredits').doc('user-555').get();
    expect(credit.data().balance).toBe(50);
    expect(credit.data().creditPendingOrderId).toBeNull();
    const reservationId = crypto.createHash('sha256')
      .update('user-555\0will-cashfree-failure').digest('hex');
    expect((await mockDb.collection('orderReservations').doc(reservationId).get()).exists).toBe(false);
  });

  it('19c. Ambiguous Cashfree 5xx response retains the pending reservation', async () => {
    const mockDb = createMockFirestore({
      referralCredits: {
        'user-555': { balance: 50, totalEarned: 50, totalReferred: 1 }
      }
    });
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer',
      phone: '9876543210',
      willId: 'will-cashfree-ambiguous'
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      fetch: async () => ({
        ok: false,
        status: 502,
        json: async () => ({ message: 'gateway outcome unknown' })
      }),
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(502);
    const order = [...mockDb._store.orders.values()][0];
    expect(order.status).toBe('PENDING');
    expect(order.creditRedeemed).toBe(50);
    const credit = await mockDb.collection('referralCredits').doc('user-555').get();
    expect(credit.data().balance).toBe(50);
    expect(credit.data().creditPendingOrderId).toBe(order.orderId);
    const reservationId = crypto.createHash('sha256')
      .update('user-555\0will-cashfree-ambiguous').digest('hex');
    expect((await mockDb.collection('orderReservations').doc(reservationId).get()).data().pendingOrderId).toBe(order.orderId);
  });

  it('20. Reuses an active pending order for the same Will regardless of payable amount', async () => {
    const capturedFilters = [];
    const existingOrder = {
      uid: 'user-555',
      willId: 'will-target-888',
      status: 'PENDING',
      amount: 249,
      expectedAmount: 249,
      currency: 'INR',
      createdAt: Date.now() - 1000,
      cashfreeSessionId: 'sess_existing_249'
    };
    const query = {
      where(field, operator, value) {
        capturedFilters.push({ field, operator, value });
        return this;
      },
      limit() { return this; },
      get: async () => ({
        empty: false,
        docs: [{ id: 'SW_PENDING_249', data: () => existingOrder }]
      })
    };
    const mockDb = {
      collection(name) {
        if (name === 'orders') return {
          where(field, operator, value) {
            capturedFilters.push({ field, operator, value });
            return query;
          }
        };
        if (name === 'users') return { doc: () => ({ get: async () => ({ exists: false }) }) };
        if (name === 'referralCredits') return {
          doc: () => ({ get: async () => ({ exists: true, data: () => ({ balance: 50 }) }) })
        };
        throw new Error(`Unexpected collection ${name}`);
      }
    };
    let cashfreeCalled = false;
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer',
      phone: '9876543210',
      willId: 'will-target-888'
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      fetch: async () => {
        cashfreeCalled = true;
        throw new Error('Cashfree must not be called when an order is reused');
      },
      skipRateLimit: true,
      cashfree: { appId: 'cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.reused).toBe(true);
    expect(res.body.order_id).toBe('SW_PENDING_249');
    expect(cashfreeCalled).toBe(false);
    expect(capturedFilters).toContainEqual({ field: 'willId', operator: '==', value: 'will-target-888' });
  });
});
