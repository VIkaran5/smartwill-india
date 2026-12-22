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

const defaultUserId = 'usr-test-101';
const defaultWillId = 'will-101';
const defaultOrderId = 'SW_ORDER_101';
const defaultEvalId = 'eval-test-101';

const defaultWill = {
  userId: defaultUserId,
  willId: defaultWillId,
  personal: { fullName: 'Rajesh Sharma', city: 'Mumbai', state: 'Maharashtra' },
  familyStructure: { maritalStatus: 'MARRIED' },
  beneficiaries: [{ id: 'ben-101', name: 'Aarav Sharma', relation: 'Son', share: 100 }],
  assets: [{ id: 'asset-101', type: 'BANK', accountNo: '12345', allocations: [{ beneficiaryId: 'ben-101', percentage: 100 }] }]
};

const defaultSnapshot = canonicalizeWillSnapshot(defaultWill);
const defaultSnapshotHash = crypto.createHash('sha256').update(defaultSnapshot, 'utf8').digest('hex');

function createMockFirestore(initialData = {}, options = {}) {
  const defaultEvaluations = {
    [defaultEvalId]: {
      evaluationId: defaultEvalId,
      userId: defaultUserId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      isProvisional: false,
      canGenerateWill: true,
      orderId: defaultOrderId
    }
  };

  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    evaluations: new Map(Object.entries(initialData.evaluations || defaultEvaluations)),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    auditLogs: [],
    _auditLogsMap: new Map()
  };

  const getDoc = (col, id) => {
    const data = col === 'auditLogs' ? store._auditLogsMap.get(id) : store[col]?.get(id);
    return {
      exists: Boolean(data),
      id,
      data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined)
    };
  };

  const db = {
    _store: store,
    collection: (colName) => ({
      doc: (docId) => {
        const id = docId || ('auto_' + Math.random().toString(36).slice(2));
        return {
          id,
          colName,
          get: async () => getDoc(colName, id),
          set: async (val) => {
            const copy = JSON.parse(JSON.stringify(val));
            if (colName === 'auditLogs') {
              store.auditLogs.push(copy);
              store._auditLogsMap.set(id, copy);
            } else {
              if (!store[colName]) store[colName] = new Map();
              store[colName].set(id, copy);
            }
          },
          update: async (val) => {
            const curr = colName === 'auditLogs' ? (store._auditLogsMap.get(id) || {}) : (store[colName]?.get(id) || {});
            const merged = { ...curr, ...JSON.parse(JSON.stringify(val)) };
            if (colName === 'auditLogs') {
              store.auditLogs.push(merged);
              store._auditLogsMap.set(id, merged);
            } else {
              store[colName].set(id, merged);
            }
          },
          collection: (subCol) => ({
            doc: (subId) => {
              const sid = subId || ('auto_' + Math.random().toString(36).slice(2));
              return {
                id: sid,
                colName: subCol,
                parentDocId: id,
                get: async () => getDoc(subCol, `${id}_${sid}`) || getDoc(subCol, sid),
                set: async (val) => {
                  if (!store[subCol]) store[subCol] = new Map();
                  store[subCol].set(`${id}_${sid}`, JSON.parse(JSON.stringify(val)));
                  store[subCol].set(sid, JSON.parse(JSON.stringify(val)));
                },
                update: async (val) => {
                  const curr = store[subCol]?.get(`${id}_${sid}`) || store[subCol]?.get(sid) || {};
                  const merged = { ...curr, ...JSON.parse(JSON.stringify(val)) };
                  store[subCol].set(`${id}_${sid}`, merged);
                  store[subCol].set(sid, merged);
                }
              };
            }
          })
        };
      },
      add: async (val) => {
        store.auditLogs.push(val);
        const id = 'audit_' + Date.now();
        store._auditLogsMap.set(id, val);
        return { id };
      }
    }),
    runTransaction: async (updateFunction) => {
      const pendingWrites = [];
      const tx = {
        get: async (ref) => {
          if (ref.colName && ref.id) {
            const composite = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : null;
            if (composite && store[ref.colName]?.has(composite)) {
              return getDoc(ref.colName, composite);
            }
            return getDoc(ref.colName, ref.id);
          }
          return { exists: false, data: () => undefined };
        },
        create: (ref, val) => {
          if (options.failOnAuditCreate && ref.colName === 'auditLogs') {
            throw new Error('INJECTED_AUDIT_WRITE_FAILURE');
          }
          if (options.failOnIssuanceCreate && ref.colName === 'issuances') {
            throw new Error('INJECTED_ISSUANCE_WRITE_FAILURE');
          }
          const key = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : ref.id;
          const map = ref.colName === 'auditLogs' ? store._auditLogsMap : store[ref.colName];
          if (map?.has(key)) {
            const err = new Error(`6 ALREADY_EXISTS: Document already exists: ${ref.colName}/${key}`);
            err.code = 6;
            throw err;
          }
          pendingWrites.push({ type: 'create', ref, val });
        },
        set: (ref, val) => {
          pendingWrites.push({ type: 'set', ref, val });
        },
        update: (ref, val) => {
          pendingWrites.push({ type: 'update', ref, val });
        }
      };

      const result = await updateFunction(tx);

      if (options.failOnCommit) {
        throw new Error('INJECTED_TRANSACTION_COMMIT_FAILURE');
      }

      // Commit phase: apply buffered writes atomically
      for (const write of pendingWrites) {
        const { type, ref, val } = write;
        const key = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : ref.id;
        const copy = JSON.parse(JSON.stringify(val));
        if (ref.colName === 'auditLogs') {
          store.auditLogs.push(copy);
          store._auditLogsMap.set(key, copy);
        } else {
          if (!store[ref.colName]) store[ref.colName] = new Map();
          if (type === 'create' || type === 'set') {
            store[ref.colName].set(key, copy);
            if (ref.parentDocId) store[ref.colName].set(ref.id, copy);
          } else if (type === 'update') {
            const curr = store[ref.colName].get(key) || {};
            const merged = { ...curr, ...copy };
            store[ref.colName].set(key, merged);
            if (ref.parentDocId) store[ref.colName].set(ref.id, merged);
          }
        }
      }

      return result;
    }
  };

  return db;
}

describe('api/verify-download — Real Handler-Level Integration Tests', () => {
  const userId = 'usr-test-101';
  const willId = 'will-101';
  const orderId = 'SW_ORDER_101';
  const evaluationId = 'eval-test-101';

  const sampleWill = {
    userId,
    willId,
    personal: { fullName: 'Rajesh Sharma', city: 'Mumbai', state: 'Maharashtra' },
    familyStructure: { maritalStatus: 'MARRIED' },
    beneficiaries: [{ id: 'ben-101', name: 'Aarav Sharma', relation: 'Son', share: 100 }],
    assets: [{ id: 'asset-101', type: 'BANK', accountNo: '12345', allocations: [{ beneficiaryId: 'ben-101', percentage: 100 }] }]
  };

  const canonicalSnapshot = canonicalizeWillSnapshot(sampleWill);
  const snapshotHash = crypto.createHash('sha256').update(canonicalSnapshot, 'utf8').digest('hex');

  const sampleEvaluation = {
    evaluationId,
    userId,
    willId,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    orderId
  };

  const sampleOrder = {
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
  };

  beforeEach(() => {
    _resetRateLimitStore();
  });

  it('1. Missing order ID -> rejected with HTTP 400', async () => {
    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      snapshotHash,
      pdfIssuanceToken: 'dummy'
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: createMockFirestore(), skipRateLimit: true });
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('ERR_INVALID_ISSUANCE_REQUEST');
  });

  it('2. Unknown order ID (not in Firestore) -> rejected with HTTP 403', async () => {
    const mockDb = createMockFirestore({ wills: { [willId]: sampleWill }, evaluations: { [evaluationId]: sampleEvaluation } });
    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId: 'SW_UNKNOWN_999', db: mockDb, snapshotHash, canGenerateWill: true, evaluationId });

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

    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId, db: mockDb, snapshotHash, canGenerateWill: true, evaluationId });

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

    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId, db: mockDb, snapshotHash, canGenerateWill: true, evaluationId });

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

    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId: 'SW_REQUESTED_MISSING', db: mockDb, snapshotHash, canGenerateWill: true, evaluationId });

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

    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId, db: mockDb, snapshotHash, canGenerateWill: true, evaluationId });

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
      wills: { [willId]: sampleWill },
      evaluations: {
        [evaluationId]: {
          evaluationId,
          userId,
          willId,
          snapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId: 'SW_LEGACY_PAID'
        }
      }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId: 'SW_LEGACY_PAID',
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId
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

    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId, db: mockDb, snapshotHash, canGenerateWill: true, evaluationId });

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
      },
      evaluations: {
        'eval-concurrent-a': { evaluationId: 'eval-concurrent-a', userId, willId: willAId, snapshotHash: hashA, isProvisional: false, canGenerateWill: true, orderId },
        'eval-concurrent-b': { evaluationId: 'eval-concurrent-b', userId, willId: willBId, snapshotHash: hashB, isProvisional: false, canGenerateWill: true, orderId }
      }
    });

    const [tokenA, tokenB] = await Promise.all([
      issuePdfIssuanceToken({
        auth: { uid: userId }, willId: willAId, orderId,
        db: mockDb, snapshotHash: hashA, canGenerateWill: true, evaluationId: 'eval-concurrent-a'
      }),
      issuePdfIssuanceToken({
        auth: { uid: userId }, willId: willBId, orderId,
        db: mockDb, snapshotHash: hashB, canGenerateWill: true, evaluationId: 'eval-concurrent-b'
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

  it('rejects incomplete allocations at the final client-render authorization endpoint', async () => {
    const invalidWill = {
      ...sampleWill,
      assets: sampleWill.assets.map(asset => ({
        ...asset,
        allocations: [{ beneficiaryId: 'ben-101', percentage: 50 }]
      }))
    };
    const invalidHash = crypto.createHash('sha256')
      .update(canonicalizeWillSnapshot(invalidWill), 'utf8')
      .digest('hex');
    const invalidEvaluation = { ...sampleEvaluation, snapshotHash: invalidHash };
    const mockDb = createMockFirestore({
      orders: { [orderId]: sampleOrder },
      wills: { [willId]: invalidWill },
      evaluations: { [evaluationId]: invalidEvaluation }
    });
    const token = await issuePdfIssuanceToken({
      auth: { uid: userId }, willId, orderId, db: mockDb,
      snapshotHash: invalidHash, canGenerateWill: true, evaluationId
    });
    const { req, res } = createMockReqRes('POST', {}, {
      orderId, willId, snapshotHash: invalidHash, pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, { db: mockDb, skipRateLimit: true });

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_INVALID_ASSET_ALLOCATIONS');
    expect(res.body.authorized).toBe(false);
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
      wills: { [willId]: mutatedWill },
      evaluations: { [evaluationId]: sampleEvaluation }
    });

    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId, db: createMockFirestore({ wills: { [willId]: sampleWill }, evaluations: { [evaluationId]: sampleEvaluation } }), snapshotHash, canGenerateWill: true, evaluationId });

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
    const mockDb = createMockFirestore({ wills: { [willId]: sampleWill }, evaluations: { [evaluationId]: sampleEvaluation } });
    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId, db: mockDb, snapshotHash, canGenerateWill: true, evaluationId });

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

    const token = await issuePdfIssuanceToken({ auth: { uid: userId }, willId, orderId, db: mockDb, snapshotHash, canGenerateWill: true, evaluationId });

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

    // Verify replay rejection with ERR_TOKEN_ALREADY_CONSUMED -> HTTP 409
    const retryRes = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId }).res;

    await verifyDownloadHandler(req, retryRes, { db: mockDb, skipRateLimit: true });
    expect(retryRes.statusCode).toBe(409);
    expect(retryRes.body.authorized).toBe(false);
    expect(retryRes.body.code).toBe('ERR_TOKEN_ALREADY_CONSUMED');
  });
});
