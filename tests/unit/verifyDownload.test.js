import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import verifyDownloadHandler from '../../api/verify-download.js';
import middleware from '../../api/_lib/middleware.js';
import { issuePdfIssuanceToken } from '../../server/evidenceVerificationEngine.js';
import { canonicalizeWillSnapshot } from '../../functions/willSnapshotSerializer.cjs';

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

function createMockFirestore(initialData = {}) {
  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    auditLogs: []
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
        set: async (val) => {
          if (!store[colName]) store[colName] = new Map();
          store[colName].set(docId, JSON.parse(JSON.stringify(val)));
        },
        update: async (val) => {
          const curr = store[colName]?.get(docId) || {};
          store[colName].set(docId, { ...curr, ...JSON.parse(JSON.stringify(val)) });
        },
        collection: (subCol) => ({
          doc: (subId) => ({
            id: subId,
            colName: subCol,
            get: async () => getDoc(subCol, `${docId}_${subId}`),
            set: async (val) => {
              if (!store[subCol]) store[subCol] = new Map();
              store[subCol].set(`${docId}_${subId}`, JSON.parse(JSON.stringify(val)));
            },
            update: async (val) => {
              const curr = store[subCol]?.get(`${docId}_${subId}`) || {};
              store[subCol].set(`${docId}_${subId}`, { ...curr, ...JSON.parse(JSON.stringify(val)) });
            }
          })
        })
      }),
      add: async (val) => {
        store.auditLogs.push(val);
        return { id: 'audit_' + Date.now() };
      }
    }),
    runTransaction: async (updateFunction) => {
      const tx = {
        get: async (ref) => {
          if (ref.colName && ref.id) {
            return getDoc(ref.colName, ref.id);
          }
          return { exists: false, data: () => undefined };
        },
        set: (ref, val) => {
          if (!store[ref.colName]) store[ref.colName] = new Map();
          store[ref.colName].set(ref.id, JSON.parse(JSON.stringify(val)));
        },
        update: (ref, val) => {
          const curr = store[ref.colName]?.get(ref.id) || {};
          store[ref.colName].set(ref.id, { ...curr, ...JSON.parse(JSON.stringify(val)) });
        }
      };
      return updateFunction(tx);
    }
  };

  return db;
}

describe('api/verify-download — Real Handler-Level Integration Tests', () => {
  const userId = 'usr-test-101';
  const willId = 'will-101';
  const orderId = 'SW_ORDER_101';

  const sampleWill = {
    userId,
    willId,
    personal: { fullName: 'Rajesh Sharma', city: 'Mumbai', state: 'Maharashtra' },
    familyStructure: { maritalStatus: 'MARRIED' },
    beneficiaries: [{ name: 'Aarav Sharma', share: 100 }],
    assets: [{ type: 'BANK', accountNo: '12345' }]
  };

  const canonicalSnapshot = canonicalizeWillSnapshot(sampleWill);
  const snapshotHash = crypto.createHash('sha256').update(canonicalSnapshot, 'utf8').digest('hex');

  beforeEach(() => {
    _resetRateLimitStore();
  });

  it('1. Missing order ID -> rejected with HTTP 400', async () => {
    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      snapshotHash,
      pdfIssuanceToken: 'dummy'
    }, { uid: userId });

    await verifyDownloadHandler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('ERR_INVALID_ISSUANCE_REQUEST');
  });

  it('2. Unknown order ID (not in Firestore) -> rejected with HTTP 403', async () => {
    const mockDb = createMockFirestore({
      wills: { [willId]: sampleWill }
    });
    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId: 'SW_UNKNOWN_999',
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId: 'SW_UNKNOWN_999',
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_ORDER_NOT_FOUND');
  });

  it('3. Another user\'s order -> rejected with HTTP 403', async () => {
    const mockDb = createMockFirestore({
      orders: {
        [orderId]: {
          orderId,
          uid: 'different-attacker-uid',
          willId,
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: orderId,
          cashfreeCustomerId: 'different-attacker-uid',
          paidAt: Date.now(),
          verifiedAt: Date.now()
        }
      },
      wills: { [willId]: sampleWill }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_ORDER_OWNER_MISMATCH');
  });

  it('4. Requested order is PENDING -> rejected with HTTP 403', async () => {
    const mockDb = createMockFirestore({
      orders: {
        [orderId]: {
          orderId,
          uid: userId,
          willId,
          status: 'PENDING',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 0,
          cashfreeOrderId: orderId,
          cashfreeCustomerId: userId
        }
      },
      wills: { [willId]: sampleWill }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_PAYMENT_NOT_VERIFIED');
  });

  it('5. User has another PAID order, but requested order is missing -> rejected with HTTP 403', async () => {
    const mockDb = createMockFirestore({
      orders: {
        'SW_OTHER_PAID': {
          orderId: 'SW_OTHER_PAID',
          uid: userId,
          willId: 'will-other',
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'SW_OTHER_PAID',
          cashfreeCustomerId: userId,
          paidAt: Date.now(),
          verifiedAt: Date.now()
        }
      },
      wills: { [willId]: sampleWill }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId: 'SW_REQUESTED_MISSING',
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId: 'SW_REQUESTED_MISSING',
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    // Endpoint must NOT substitute the other paid order!
    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_ORDER_NOT_FOUND');
  });

  it('6. User has another PAID order, but requested order is unpaid -> rejected with HTTP 403', async () => {
    const mockDb = createMockFirestore({
      orders: {
        'SW_PREVIOUS_PAID': {
          orderId: 'SW_PREVIOUS_PAID',
          uid: userId,
          willId: 'will-old',
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'SW_PREVIOUS_PAID',
          cashfreeCustomerId: userId,
          paidAt: Date.now(),
          verifiedAt: Date.now()
        },
        [orderId]: {
          orderId,
          uid: userId,
          willId,
          status: 'PENDING',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 0,
          cashfreeOrderId: orderId,
          cashfreeCustomerId: userId
        }
      },
      wills: { [willId]: sampleWill }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_PAYMENT_NOT_VERIFIED');
  });

  it('7. Legacy unbound paid order (no willId) -> rejected under explicit safe policy with HTTP 403', async () => {
    // Historical order that has status PAID but no willId
    const mockDb = createMockFirestore({
      orders: {
        'SW_LEGACY_PAID': {
          orderId: 'SW_LEGACY_PAID',
          uid: userId,
          // willId is deliberately undefined
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'SW_LEGACY_PAID',
          cashfreeCustomerId: userId,
          paidAt: Date.now() - 100000,
          verifiedAt: Date.now() - 100000
        }
      },
      wills: { [willId]: sampleWill }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId: 'SW_LEGACY_PAID',
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId: 'SW_LEGACY_PAID',
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_UNBOUND_LEGACY_ORDER');
    // Ensure the order was NOT silently mutated to bind willId!
    const legacyDoc = await mockDb.collection('orders').doc('SW_LEGACY_PAID').get();
    expect(legacyDoc.data().willId).toBeUndefined();
  });

  it('8. One order cannot be bound to two different Wills -> rejected with HTTP 403', async () => {
    const mockDb = createMockFirestore({
      orders: {
        [orderId]: {
          orderId,
          uid: userId,
          willId: 'will-first-assigned', // Already bound to another Will
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: orderId,
          cashfreeCustomerId: userId,
          paidAt: Date.now(),
          verifiedAt: Date.now()
        }
      },
      wills: { [willId]: sampleWill }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId, // Attempting to use for willId !== 'will-first-assigned'
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_ORDER_WILL_MISMATCH');
  });

  it('9. Concurrent issuance attempts cannot authorize one paid order for two different Wills', async () => {
    const willAId = willId;
    const willBId = 'will-attacker-competing';
    const willA = { ...sampleWill, willId: willAId };
    const willB = { ...sampleWill, willId: willBId };
    const hashA = crypto.createHash('sha256')
      .update(canonicalizeWillSnapshot(willA), 'utf8')
      .digest('hex');
    const hashB = crypto.createHash('sha256')
      .update(canonicalizeWillSnapshot(willB), 'utf8')
      .digest('hex');

    const mockDb = createMockFirestore({
      orders: {
        [orderId]: {
          orderId,
          uid: userId,
          willId: willAId, // Bound at order creation; it is immutable for authorization.
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: orderId,
          cashfreeCustomerId: userId,
          paidAt: Date.now(),
          verifiedAt: Date.now()
        }
      },
      wills: {
        [willAId]: willA,
        [willBId]: willB
      }
    });

    const [tokenA, tokenB] = await Promise.all([
      issuePdfIssuanceToken({
        auth: { uid: userId }, willId: willAId, orderId,
        db: mockDb, snapshotHash: hashA, canGenerateWill: true
      }),
      issuePdfIssuanceToken({
        auth: { uid: userId }, willId: willBId, orderId,
        db: mockDb, snapshotHash: hashB, canGenerateWill: true
      })
    ]);

    const requestA = createMockReqRes('POST', {}, {
      orderId, willId: willAId, snapshotHash: hashA, pdfIssuanceToken: tokenA
    }, { uid: userId });
    const requestB = createMockReqRes('POST', {}, {
      orderId, willId: willBId, snapshotHash: hashB, pdfIssuanceToken: tokenB
    }, { uid: userId });

    const outcomes = await Promise.all([
      verifyDownloadHandler(requestA.req, requestA.res, { db: mockDb, skipRateLimit: true }),
      verifyDownloadHandler(requestB.req, requestB.res, { db: mockDb, skipRateLimit: true })
    ]);

    expect(outcomes).toHaveLength(2);
    expect(requestA.res.statusCode).toBe(200);
    expect(requestA.res.body.authorized).toBe(true);
    expect(requestB.res.statusCode).toBe(403);
    expect(requestB.res.body.code).toBe('ERR_ORDER_WILL_MISMATCH');
  });

  it('10. Snapshot mutation after evaluation -> rejected with HTTP 409 ERR_STALE_EVALUATION_SNAPSHOT', async () => {
    const mutatedWill = {
      ...sampleWill,
      beneficiaries: [{ name: 'Mutated Attacker', share: 100 }]
    };

    const mockDb = createMockFirestore({
      orders: {
        [orderId]: {
          orderId,
          uid: userId,
          willId,
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: orderId,
          cashfreeCustomerId: userId,
          paidAt: Date.now(),
          verifiedAt: Date.now()
        }
      },
      wills: { [willId]: mutatedWill } // Mutated in DB after token was issued!
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: createMockFirestore({ wills: { [willId]: sampleWill } }),
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash, // Old evaluated snapshot hash
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ERR_STALE_EVALUATION_SNAPSHOT');
  });

  it('11. Database unavailable -> fails closed with HTTP 503 ERR_DB_UNAVAILABLE', async () => {
    const mockDb = createMockFirestore({ wills: { [willId]: sampleWill } });
    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: null, skipRateLimit: true });
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ERR_DB_UNAVAILABLE');
  });

  it('12. Legitimate, valid payment and matching snapshot -> HTTP 200 OK authorized: true with exact orderId', async () => {
    const mockDb = createMockFirestore({
      orders: {
        [orderId]: {
          orderId,
          uid: userId,
          willId,
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: orderId,
          cashfreeCustomerId: userId,
          paidAt: Date.now(),
          verifiedAt: Date.now()
        }
      },
      wills: { [willId]: sampleWill }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });
    expect(res.statusCode).toBe(200);
    expect(res.body.authorized).toBe(true);
    expect(res.body.orderId).toBe(orderId);
    expect(res.body.willId).toBe(willId);
    expect(res.body.snapshotHash).toBe(snapshotHash);
    expect(res.body.authorizationStatus).toBe('AUTHORIZED_FOR_CLIENT_RENDER');
    expect(res.body.isRetry).toBe(false);

    // Verify retry idempotency
    const retryRes = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId }).res;

    await verifyDownloadHandler(req, retryRes, { db: mockDb, skipRateLimit: true });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.body.authorized).toBe(true);
    expect(retryRes.body.isRetry).toBe(true);
  });
});
