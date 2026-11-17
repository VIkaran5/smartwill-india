/**
 * SmartWill India — Stage 4 WP4.2-C Backend PDF Generation Unit Tests
 * tests/unit/stage4WP42CBackendPdfGeneration.test.js
 *
 * Implements 20 rigorous adversarial test scenarios validating POST /api/generate-pdf.
 * Governed by SmartWill India Permanent Engineering Governance Protocol (§§1–8)
 * and ChatGPT WP4.2-C Implementation Review Approval Directives.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import generatePdfHandler from '../../api/generate-pdf.js';
import middleware from '../../api/_lib/middleware.js';
import { issuePdfIssuanceToken } from '../../functions/evidenceVerificationEngine.cjs';
import { canonicalizeWillSnapshot } from '../../functions/willSnapshotSerializer.cjs';

const resetRateLimits = middleware._resetRateLimitStore || middleware.default?._resetRateLimitStore;

if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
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
    pdfBuffer: null,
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
      this.ended = true;
      return this;
    },
    send(data) {
      if (Buffer.isBuffer(data)) {
        this.pdfBuffer = data;
      } else {
        this.body = data;
      }
      this.ended = true;
      return this;
    },
    end(data) {
      if (data && Buffer.isBuffer(data)) {
        this.pdfBuffer = data;
      }
      this.ended = true;
      return this;
    }
  };
  return { req, res };
}

const defaultUserId = 'usr_dr_joseph_001';
const defaultWillId = 'will_dr_joseph_001';
const defaultOrderId = 'SW_ORDER_GOA_001';
const defaultEvalId = 'eval_dr_joseph_001';

const defaultWill = {
  userId: defaultUserId,
  willId: defaultWillId,
  personal: {
    fullName: "Dr. Joseph Patrick D'Souza-Fernandes",
    fatherName: "Antonio Fernandes",
    motherName: "Maria D'Souza",
    occupation: "Medical Doctor (Retired)",
    maritalStatus: "Married",
    gender: "Male",
    age: 62,
    dob: "1964-05-15",
    pob: "Margao, Goa",
    fatherPob: "Margao, Goa",
    motherPob: "Margao, Goa",
    parentsPortugueseRegime: true,
    addressLine1: "House No. 45/A, Borda",
    addressCity: "Margao",
    addressState: "Goa",
    pincode: "403601"
  },
  assets: [
    {
      id: 1,
      type: "Residential Flat",
      desc: "Flat 402, Borda Heights",
      value: 6000000,
      titleDocType: "REGISTERED_SALE_DEED",
      isDocumentVerified: true,
      details: { titleDocType: "REGISTERED_SALE_DEED" },
      allocations: [{ beneficiaryId: "b1", percentage: 100 }]
    }
  ],
  beneficiaries: [
    { id: "b1", name: "Kevin Fernandes", relation: "Son" }
  ],
  familyStructure: {
    children: [{ name: "Kevin Fernandes", age: 30 }]
  },
  executor: { name: "Advocate Francis Xavier Pereira", relation: "Family Advocate" },
  witnesses: [
    { name: "Witness 1", address: "Margao, Goa", idProof: "Aadhaar" },
    { name: "Witness 2", address: "Margao, Goa", idProof: "Passport" }
  ]
};

const defaultSnapshot = canonicalizeWillSnapshot(defaultWill);
const defaultSnapshotHash = crypto.createHash('sha256').update(defaultSnapshot, 'utf8').digest('hex');

function createMockValidPdfDoc() {
  const fakePdfContent = Buffer.from('%PDF-1.3\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
  return {
    output: (type) => {
      if (type === 'arraybuffer') {
        return fakePdfContent.buffer.slice(fakePdfContent.byteOffset, fakePdfContent.byteOffset + fakePdfContent.byteLength);
      }
      return fakePdfContent;
    },
    getNumberOfPages: () => 4
  };
}

function createMockFirestore(initialData = {}, options = {}) {
  const defaultOrders = {
    [defaultOrderId]: {
      uid: defaultUserId,
      willId: defaultWillId,
      status: 'PAID',
      currency: 'INR',
      expectedAmount: 999,
      amount: 999,
      amount_paid: 999,
      cashfreeOrderId: defaultOrderId,
      cashfreeCustomerId: defaultUserId,
      paidAt: '2026-11-10T06:00:00.000Z',
      verifiedAt: '2026-11-10T06:00:01.000Z'
    }
  };

  const defaultWills = {
    [defaultWillId]: JSON.parse(JSON.stringify(defaultWill))
  };

  const defaultEvaluations = {
    [defaultEvalId]: {
      evaluationId: defaultEvalId,
      userId: defaultUserId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      isProvisional: false,
      canGenerateWill: true,
      orderId: defaultOrderId,
      inheritanceCalculation: {
        legitimeDescription: "one half to descendants",
        statutoryLegitimeValue: 3000000,
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000
      }
    }
  };

  const store = {
    orders: new Map(Object.entries(initialData.orders !== undefined ? initialData.orders : defaultOrders)),
    wills: new Map(Object.entries(initialData.wills !== undefined ? initialData.wills : defaultWills)),
    evaluations: new Map(Object.entries(initialData.evaluations !== undefined ? initialData.evaluations : defaultEvaluations)),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    audit: new Map(Object.entries(initialData.audit || {})),
    auditLogs: [],
    _auditLogsMap: new Map()
  };

  const getDoc = (col, id) => {
    let data;
    if (col === 'auditLogs') {
      data = store._auditLogsMap.get(id);
    } else {
      data = store[col]?.get(id);
    }
    return {
      exists: Boolean(data),
      id,
      data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined)
    };
  };

  let txQueue = Promise.resolve();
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
          collection: (subCol) => ({
            doc: (subId) => {
              const sid = subId || ('auto_' + Math.random().toString(36).slice(2));
              return {
                id: sid,
                colName: subCol,
                parentDocId: id,
                get: async () => {
                  const comp = getDoc(subCol, `${id}_${sid}`);
                  if (comp && comp.exists) return comp;
                  return getDoc(subCol, sid);
                },
                set: async (val) => {
                  if (!store[subCol]) store[subCol] = new Map();
                  store[subCol].set(`${id}_${sid}`, JSON.parse(JSON.stringify(val)));
                  store[subCol].set(sid, JSON.parse(JSON.stringify(val)));
                  if (subCol === 'audit') {
                    store.auditLogs.push(JSON.parse(JSON.stringify(val)));
                  }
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
      // Simulate Firestore transaction locking & serialization
      const currentRun = async () => {
        const pendingWrites = [];
        const tx = {
          get: async (ref) => {
            if (ref.colName && ref.id) {
              const composite = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : null;
              if (composite) {
                const compDoc = getDoc(ref.colName, composite);
                if (compDoc && compDoc.exists) return compDoc;
              }
              const doc = getDoc(ref.colName, ref.id);
              if (doc && doc.exists && ref.colName === 'orders' && typeof options.mutateOrderInTx === 'function') {
                const mutatedData = options.mutateOrderInTx(doc.data());
                return {
                  exists: true,
                  id: ref.id,
                  data: () => JSON.parse(JSON.stringify(mutatedData))
                };
              }
              return doc;
            }
            return { exists: false, data: () => undefined };
          },
          create: (ref, val) => {
            if (options.failOnAuditCreate && (ref.colName === 'audit' || ref.colName === 'auditLogs')) {
              throw new Error('INJECTED_AUDIT_WRITE_FAILURE');
            }
            if (options.failOnIssuanceCreate && ref.colName === 'issuances') {
              throw new Error('INJECTED_ISSUANCE_WRITE_FAILURE');
            }
            const key = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : ref.id;
            const map = ref.colName === 'auditLogs' ? store._auditLogsMap : (store[ref.colName] || new Map());
            if (map?.has(key)) {
              const err = new Error(`6 ALREADY_EXISTS: Document already exists: ${ref.colName}/${key}`);
              err.code = 6;
              throw err;
            }
            pendingWrites.push({ ref, val, key });
          }
        };

        await updateFunction(tx);

        // Commit pending writes atomically
        for (const { ref, val, key } of pendingWrites) {
          const copy = JSON.parse(JSON.stringify(val));
          if (ref.colName === 'auditLogs') {
            store.auditLogs.push(copy);
            store._auditLogsMap.set(key, copy);
          } else {
            if (!store[ref.colName]) store[ref.colName] = new Map();
            store[ref.colName].set(key, copy);
            if (ref.colName === 'audit') {
              store.auditLogs.push(copy);
            }
          }
        }
      };

      const result = txQueue.then(currentRun);
      txQueue = result.catch(() => {});
      return await result;
    }
  };

  return db;
}

async function issueTestToken(db, overrides = {}) {
  const effectiveDb = db || createMockFirestore();
  const willId = overrides.willId || defaultWillId;
  const userId = overrides.userId || defaultUserId;
  const orderId = overrides.orderId || defaultOrderId;
  const snapshotHash = overrides.snapshotHash || defaultSnapshotHash;
  const canGenerateWill = overrides.canGenerateWill !== undefined ? overrides.canGenerateWill : true;
  const evaluationId = overrides.evaluationId || defaultEvalId;

  if (willId !== defaultWillId && !effectiveDb._store.wills.has(willId)) {
    effectiveDb._store.wills.set(willId, { ...defaultWill, willId, userId });
  }

  return await issuePdfIssuanceToken({
    auth: { uid: userId },
    willId,
    orderId,
    db: effectiveDb,
    snapshotHash,
    canGenerateWill,
    evaluationId
  });
}

describe('Stage 4 WP4.2-C: Backend PDF Generation Endpoint (Unit Tests)', () => {
  beforeEach(() => {
    if (typeof resetRateLimits === 'function') {
      resetRateLimits();
    }
  });

  // ── TEST 1: POSITIVE VALID GENERATION ──────────────────────────────────────────
  it('1. Valid authenticated PDF generation returns HTTP 200, %PDF- buffer, and audit headers', async () => {
    const db = createMockFirestore();
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => createMockValidPdfDoc()
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('application/pdf');
    expect(res.headers['Content-Disposition']).toContain('Goa_Section333_Open_Will.pdf');
    expect(res.headers['X-Snapshot-Hash']).toBe(defaultSnapshotHash);
    expect(res.headers['X-Evaluation-Id']).toBe(defaultEvalId);
    expect(res.headers['X-Issuance-JTI']).toBe(token.claims.jti);
    expect(res.pdfBuffer).toBeInstanceOf(Buffer);
    expect(res.pdfBuffer.subarray(0, 5).toString()).toBe('%PDF-');

    expect(db._store.auditLogs.length).toBe(1);
    expect(db._store.auditLogs[0].event).toBe('Backend PDF Authorized and Issued');
    expect(db._store.auditLogs[0].action).toBe('PDF_AUTHORIZED_AND_ISSUED');
    expect(db._store.auditLogs[0].deliveryStatus).toBe('PENDING_STREAM');
  });

  it('blocks an incomplete allocation before invoking the raw PDF renderer', async () => {
    const invalidWill = {
      ...defaultWill,
      assets: defaultWill.assets.map(asset => ({
        ...asset,
        allocations: [{ beneficiaryId: 'b1', percentage: 50 }]
      }))
    };
    const invalidHash = crypto.createHash('sha256')
      .update(canonicalizeWillSnapshot(invalidWill), 'utf8')
      .digest('hex');
    const db = createMockFirestore({
      wills: { [defaultWillId]: invalidWill },
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: invalidHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId: defaultOrderId,
          inheritanceCalculation: {}
        }
      }
    });
    const token = await issueTestToken(db, { snapshotHash: invalidHash });
    let rendererCalls = 0;
    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => { rendererCalls += 1; return createMockValidPdfDoc(); }
    });
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: invalidHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_INVALID_ASSET_ALLOCATIONS');
    expect(rendererCalls).toBe(0);
  });

  // ── TEST 2: MISSING / MALFORMED REQUEST BODY ─────────────────────────────────
  it('2. Rejects missing or malformed request parameters with HTTP 400 ERR_INVALID_PDF_REQUEST', async () => {
    const db = createMockFirestore();
    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    // Missing orderId
    const { req: req1, res: res1 } = createMockReqRes('POST', {}, {
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: 'token'
    }, { uid: defaultUserId });
    await handler(req1, res1);
    expect(res1.statusCode).toBe(400);
    expect(res1.body.code).toBe('ERR_INVALID_PDF_REQUEST');

    // Malformed snapshotHash (not 64 hex chars)
    const { req: req2, res: res2 } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: 'invalid_short_hash',
      pdfIssuanceToken: 'token'
    }, { uid: defaultUserId });
    await handler(req2, res2);
    expect(res2.statusCode).toBe(400);
    expect(res2.body.code).toBe('ERR_INVALID_PDF_REQUEST');
  });

  // ── TEST 3: INVALID CRYPTOGRAPHIC SIGNATURE / EXPIRED TOKEN ──────────────────
  it('3. Rejects invalid token signature or tampered token with HTTP 403 ERR_INVALID_PDF_ISSUANCE_TOKEN', async () => {
    const db = createMockFirestore();
    const token = await issueTestToken(db);
    const tamperedToken = { ...token, signature: '0'.repeat(64) };

    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: tamperedToken
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_INVALID_PDF_ISSUANCE_TOKEN');
  });

  // ── TEST 4: USER / WILL / ORDER CLAIM MISMATCHES ─────────────────────────────
  it('4. Rejects token issued for another user, Will, or order with HTTP 403 ERR_ISSUANCE_CLAIM_MISMATCH', async () => {
    const db = createMockFirestore();
    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    // Token issued for different user
    db._store.wills.set('will_999', { ...defaultWill, willId: 'will_999', userId: 'other_user_999' });
    const crossUserToken = await issueTestToken(db, { userId: 'other_user_999', willId: 'will_999' });

    const { req: req1, res: res1 } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: crossUserToken
    }, { uid: defaultUserId });
    await handler(req1, res1);
    expect(res1.statusCode).toBe(403);
    expect(res1.body.code).toBe('ERR_ISSUANCE_CLAIM_MISMATCH');

    // Token issued for different willId
    db._store.wills.set('other_will_999', { ...defaultWill, willId: 'other_will_999', userId: defaultUserId });
    const crossWillToken = await issueTestToken(db, { willId: 'other_will_999' });
    const { req: req2, res: res2 } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: crossWillToken
    }, { uid: defaultUserId });
    await handler(req2, res2);
    expect(res2.statusCode).toBe(403);
    expect(res2.body.code).toBe('ERR_ISSUANCE_CLAIM_MISMATCH');
  });

  // ── TEST 5: MISSING ORDER RECORD ─────────────────────────────────────────────
  it('5. Rejects missing order with HTTP 403 ERR_ORDER_NOT_FOUND', async () => {
    const db = createMockFirestore({ orders: {} }); // Empty orders collection
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_ORDER_NOT_FOUND');
  });

  // ── TEST 6: UNPAID / REFUNDED ORDER ──────────────────────────────────────────
  it('6. Rejects unpaid, pending or incomplete order with HTTP 403 ERR_PAYMENT_NOT_VERIFIED', async () => {
    const unpaidOrders = {
      [defaultOrderId]: {
        uid: defaultUserId,
        willId: defaultWillId,
        status: 'PENDING',
        amount: 999,
        amount_paid: 0
      }
    };
    const db = createMockFirestore({ orders: unpaidOrders });
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_PAYMENT_NOT_VERIFIED');
  });

  // ── TEST 7: ORDER-WILL MISMATCH ──────────────────────────────────────────────
  it('7. Rejects order bound to a different Will with HTTP 403 ERR_ORDER_WILL_MISMATCH', async () => {
    const mismatchedOrders = {
      [defaultOrderId]: {
        uid: defaultUserId,
        willId: 'different_will_888',
        status: 'PAID',
        currency: 'INR',
        expectedAmount: 999,
        amount: 999,
        amount_paid: 999,
        cashfreeOrderId: defaultOrderId,
        cashfreeCustomerId: defaultUserId,
        paidAt: '2026-11-10T06:00:00.000Z',
        verifiedAt: '2026-11-10T06:00:01.000Z'
      }
    };
    const db = createMockFirestore({ orders: mismatchedOrders });
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_ORDER_WILL_MISMATCH');
  });

  // ── TEST 8: MISSING EVALUATION RECORD ────────────────────────────────────────
  it('8. Rejects missing evaluation document with HTTP 404 ERR_EVALUATION_NOT_FOUND', async () => {
    const db = createMockFirestore({ evaluations: {} }); // No evaluation doc
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(404);
    expect(res.body.code).toBe('ERR_EVALUATION_NOT_FOUND');
  });

  // ── TEST 9: EVALUATION OWNERSHIP MISMATCH ─────────────────────────────────────
  it('9. Rejects evaluation record belonging to another user with HTTP 403 ERR_EVALUATION_OWNER_MISMATCH', async () => {
    const wrongUserEvals = {
      [defaultEvalId]: {
        evaluationId: defaultEvalId,
        userId: 'intruder_user_403', // Mismatch!
        willId: defaultWillId,
        snapshotHash: defaultSnapshotHash,
        isProvisional: false,
        canGenerateWill: true,
        orderId: defaultOrderId
      }
    };
    const db = createMockFirestore({ evaluations: wrongUserEvals });
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_EVALUATION_OWNER_MISMATCH');
  });

  // ── TEST 10: EVALUATION SNAPSHOT HASH MISMATCH ───────────────────────────────
  it('10. Rejects evaluation snapshot hash mismatch with HTTP 409 ERR_EVALUATION_SNAPSHOT_MISMATCH', async () => {
    const wrongHashEvals = {
      [defaultEvalId]: {
        evaluationId: defaultEvalId,
        userId: defaultUserId,
        willId: defaultWillId,
        snapshotHash: 'f'.repeat(64), // Mismatch!
        isProvisional: false,
        canGenerateWill: true,
        orderId: defaultOrderId
      }
    };
    const db = createMockFirestore({ evaluations: wrongHashEvals });
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ERR_EVALUATION_SNAPSHOT_MISMATCH');
  });

  // ── TEST 11: STATUTORY GENERATION BLOCKER ────────────────────────────────────
  it('11. Rejects evaluation with canGenerateWill === false with HTTP 403 ERR_EVALUATION_CANNOT_GENERATE', async () => {
    const blockedEvals = {
      [defaultEvalId]: {
        evaluationId: defaultEvalId,
        userId: defaultUserId,
        willId: defaultWillId,
        snapshotHash: defaultSnapshotHash,
        isProvisional: false,
        canGenerateWill: false, // Blocked!
        orderId: defaultOrderId
      }
    };
    const db = createMockFirestore({ evaluations: blockedEvals });
    const token = await issueTestToken(db, { canGenerateWill: true });
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_EVALUATION_CANNOT_GENERATE');
  });

  // ── TEST 12: PROVISIONAL EVALUATION ──────────────────────────────────────────
  it('12. Rejects provisional evaluation with HTTP 403 ERR_EVALUATION_PROVISIONAL', async () => {
    const provEvals = {
      [defaultEvalId]: {
        evaluationId: defaultEvalId,
        userId: defaultUserId,
        willId: defaultWillId,
        snapshotHash: defaultSnapshotHash,
        isProvisional: true, // Provisional preview!
        canGenerateWill: true,
        orderId: defaultOrderId
      }
    };
    const db = createMockFirestore({ evaluations: provEvals });
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_EVALUATION_PROVISIONAL');
  });

  // ── TEST 13: STALE FIRESTORE WILL SNAPSHOT ───────────────────────────────────
  it('13. Rejects live Will snapshot drift with HTTP 409 ERR_STALE_EVALUATION_SNAPSHOT', async () => {
    const modifiedWill = JSON.parse(JSON.stringify(defaultWill));
    modifiedWill.assets[0].value = 99999999; // Tampered value!
    const db = createMockFirestore({
      wills: { [defaultWillId]: modifiedWill }
    });

    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ERR_STALE_EVALUATION_SNAPSHOT');
  });

  // ── TEST 14: PDF BUFFER VALIDATION ───────────────────────────────────────────
  it('14. Validates that generated PDF buffer has %PDF- header, %%EOF trailer, and length > 0', async () => {
    const db = createMockFirestore();
    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const corruptDoc = {
      output: () => Buffer.from('Corrupt HTML Content'),
      getNumberOfPages: () => 1
    };

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => corruptDoc
    });

    await handler(req, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBe('ERR_INVALID_PDF_BUFFER');
  });

  // ── TEST 15: PDF GENERATION FAILURE DOES NOT CONSUME JTI ────────────────────
  it('15. Critical Safe Token Sequence: PDF generation failure returns HTTP 500 without consuming JTI', async () => {
    const db = createMockFirestore();
    const token = await issueTestToken(db);
    const jti = token.claims.jti;

    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => {
        throw new Error('SIMULATED_ENGINE_RENDER_FAILURE');
      }
    });

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBe('ERR_PDF_GENERATION_FAILED');

    // VERIFY CRITICAL CONDITION: JTI was NOT consumed in database!
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
    expect(db._store.auditLogs.length).toBe(0);
  });

  // ── TEST 16: SEQUENTIAL REPLAY REJECTION ─────────────────────────────────────
  it('16. Sequential token replay returns HTTP 409 ERR_TOKEN_ALREADY_CONSUMED on second request', async () => {
    const db = createMockFirestore();
    const token = await issueTestToken(db);

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => createMockValidPdfDoc()
    });

    // Request 1: Succeeds
    const { req: req1, res: res1 } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });
    await handler(req1, res1);
    expect(res1.statusCode).toBe(200);

    // Request 2: Replays same token
    const { req: req2, res: res2 } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });
    await handler(req2, res2);
    expect(res2.statusCode).toBe(409);
    expect(res2.body.code).toBe('ERR_TOKEN_ALREADY_CONSUMED');
  });

  // ── TEST 17: CONCURRENT REPLAY REJECTION ─────────────────────────────────────
  it('17. Concurrent replay with same token: exactly one succeeds (HTTP 200) and one fails (HTTP 409)', async () => {
    const db = createMockFirestore();
    const token = await issueTestToken(db);

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => createMockValidPdfDoc()
    });

    const { req: req1, res: res1 } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const { req: req2, res: res2 } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    // Execute concurrently
    await Promise.all([
      handler(req1, res1),
      handler(req2, res2)
    ]);

    const statuses = [res1.statusCode, res2.statusCode].sort();
    expect(statuses).toEqual([200, 409]);

    const codes = [res1.body?.code, res2.body?.code].filter(Boolean);
    expect(codes).toContain('ERR_TOKEN_ALREADY_CONSUMED');
  });

  // ── TEST 18: ATOMIC ISSUANCE / AUDIT ROLLBACK ────────────────────────────────
  it('18. Injected audit write failure rolls back transaction completely (0 issuances, 0 audit logs)', async () => {
    const db = createMockFirestore({}, { failOnAuditCreate: true });
    const token = await issueTestToken(db);

    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => createMockValidPdfDoc()
    });

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBe('ERR_PDF_ISSUANCE_FAILED');

    // Confirm total atomic rollback: neither record was committed to the store!
    expect(db._store.issuances.size).toBe(0);
    expect(db._store.auditLogs.length).toBe(0);
  });

  // ── TEST 19: AUTHORITATIVE PERSISTED DATA USED EXCLUSIVELY ───────────────────
  it('19. PDF generator receives authoritative persisted data and server context, ignoring client inputs', async () => {
    const db = createMockFirestore();
    const token = await issueTestToken(db);

    let capturedGeneratorInput = null;

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async (data) => {
        capturedGeneratorInput = data;
        return createMockValidPdfDoc();
      }
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token,
      maliciousClientOverride: 'TEST_INJECTION'
    }, { uid: defaultUserId });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(capturedGeneratorInput).not.toBeNull();
    expect(capturedGeneratorInput.personal.fullName).toBe("Dr. Joseph Patrick D'Souza-Fernandes");
    expect(capturedGeneratorInput.maliciousClientOverride).toBeUndefined();
    expect(capturedGeneratorInput.authenticatedServerContext).toBeDefined();
    expect(capturedGeneratorInput.authenticatedServerContext.claims.purpose).toBe('LEGAL_EVALUATION');
  });

  // ── TEST 20: NO PDF BYTES ARE SENT ON ANY FAILURE ────────────────────────────
  it('20. Strict Fail-Closed: Zero binary PDF bytes are streamed on failure (returns pure JSON)', async () => {
    const db = createMockFirestore();
    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    const failureBodies = [
      {}, // 400
      { orderId: 'bad', willId: 'bad', snapshotHash: 'bad', pdfIssuanceToken: 'bad' }, // 400
      { orderId: defaultOrderId, willId: defaultWillId, snapshotHash: defaultSnapshotHash, pdfIssuanceToken: 'bad_token' } // 403
    ];

    for (const body of failureBodies) {
      const { req, res } = createMockReqRes('POST', {}, body, { uid: defaultUserId });
      await handler(req, res);

      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(res.pdfBuffer).toBeNull();
      expect(res.body).toHaveProperty('code');
      expect(res.headers['Content-Type']).toBeUndefined();
    }
  });

  // ── TEST 21: PAYMENT INVARIANT MUTATIONS BETWEEN PREFLIGHT AND TRANSACTION ──
  it('21. Mandatory Finding 2: Rejects payment mutations between preflight and transaction, preventing issuance and audit creation', async () => {
    const paymentMutations = [
      { name: 'status mutated to REFUNDED', mutate: (o) => ({ ...o, status: 'REFUNDED' }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'currency mutated to USD', mutate: (o) => ({ ...o, currency: 'USD' }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'expectedAmount altered', mutate: (o) => ({ ...o, expectedAmount: 2999 }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'recorded amount altered', mutate: (o) => ({ ...o, amount: 500 }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'amount_paid altered', mutate: (o) => ({ ...o, amount_paid: 500 }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'cashfreeOrderId mutated', mutate: (o) => ({ ...o, cashfreeOrderId: 'CF_ORDER_TAMPERED' }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'cashfreeCustomerId mutated', mutate: (o) => ({ ...o, cashfreeCustomerId: 'CF_OTHER_USER' }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'paidAt timestamp stripped', mutate: (o) => ({ ...o, paidAt: null }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'verifiedAt timestamp stripped', mutate: (o) => ({ ...o, verifiedAt: null }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'paidAt mutated to invalid string', mutate: (o) => ({ ...o, paidAt: 'invalid-date-string' }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'verifiedAt mutated to empty object', mutate: (o) => ({ ...o, verifiedAt: {} }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'paidAt mutated to raw number', mutate: (o) => ({ ...o, paidAt: 123456789 }), expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
      { name: 'owner uid mutated in transaction', mutate: (o) => ({ ...o, uid: 'other_user_hijack' }), expectedCode: 'ERR_ORDER_OWNER_MISMATCH' },
      { name: 'willId binding mutated in transaction', mutate: (o) => ({ ...o, willId: 'other_will_switch' }), expectedCode: 'ERR_ORDER_WILL_MISMATCH' }
    ];

    for (const { name, mutate, expectedCode } of paymentMutations) {
      const db = createMockFirestore({}, { mutateOrderInTx: mutate });
      const token = await issueTestToken(db);
      const jti = token.claims.jti;

      const { req, res } = createMockReqRes('POST', {}, {
        orderId: defaultOrderId,
        willId: defaultWillId,
        snapshotHash: defaultSnapshotHash,
        pdfIssuanceToken: token
      }, { uid: defaultUserId });

      const handler = generatePdfHandler.createGeneratePdfHandler({
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: defaultUserId }),
        generatePdf: async () => createMockValidPdfDoc()
      });

      await handler(req, res);

      expect(res.statusCode, `Scenario "${name}" must return HTTP 403`).toBe(403);
      expect(res.body.code, `Scenario "${name}" must return ${expectedCode}`).toBe(expectedCode);
      expect(res.pdfBuffer, `Scenario "${name}" must not return PDF bytes`).toBeNull();

      // Assert zero issuances and zero audit logs created
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey), `Scenario "${name}" must not record issuance`).toBe(false);
      expect(db._store.issuances.has(jti), `Scenario "${name}" must not record issuance`).toBe(false);
      expect(db._store.audit.size, `Scenario "${name}" must not record audit entry`).toBe(0);
      expect(db._store.auditLogs.length, `Scenario "${name}" must not record audit entry`).toBe(0);
    }
  });

  // ── TEST 22: AUDIT CONTRACT & STATUS SEMANTICS (FINDINGS 3 & 4) ──────────────
  it('22. Mandatory Findings 3 & 4: Writes audit doc to wills/{willId}/audit/{auditId} with accurate non-delivery status', async () => {
    const db = createMockFirestore();
    const token = await issueTestToken(db);
    const jti = token.claims.jti;

    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => createMockValidPdfDoc()
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);

    // Verify issuance record semantics (Finding 4)
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    const issuanceRecord = db._store.issuances.get(compositeJtiKey) || db._store.issuances.get(jti);
    expect(issuanceRecord).toBeDefined();
    expect(issuanceRecord.status).toBe('PDF_AUTHORIZED_AND_ISSUED');
    expect(issuanceRecord.status).not.toBe('PDF_GENERATED_AND_DELIVERED');

    // Verify audit record location (Finding 3) and semantics (Finding 4)
    expect(db._store.auditLogs.length).toBe(1);
    const auditRecord = db._store.auditLogs[0];
    expect(auditRecord.event).toBe('Backend PDF Authorized and Issued');
    expect(auditRecord.action).toBe('PDF_AUTHORIZED_AND_ISSUED');
    expect(auditRecord.deliveryStatus).toBe('PENDING_STREAM');
    expect(auditRecord.event).not.toBe('Backend PDF Generated and Delivered');
    expect(auditRecord.willId).toBe(defaultWillId);
    expect(auditRecord.orderId).toBe(defaultOrderId);
    expect(auditRecord.jti).toBe(jti);
    expect(auditRecord.uid).toBe(defaultUserId);
  });

  // ── TEST 23: FIRESTORE PAYMENT TIMESTAMP VALIDATION (REVIEW 37 FINDING 1) ──
  it('23. Review 37: Enforces strict Firestore timestamp validation (Timestamps, Dates, ISO strings) and rejects malformed values', async () => {
    const admin = require('firebase-admin');
    const { isValidPaymentTimestamp, validateOrderPaymentRecord } = generatePdfHandler;

    // 1. Direct validator assertion on genuine Firestore Timestamps
    const firestoreNow = admin.firestore.Timestamp.now();
    expect(isValidPaymentTimestamp(firestoreNow)).toBe(true);

    const manualTimestamp = new admin.firestore.Timestamp(1700000000, 0);
    expect(isValidPaymentTimestamp(manualTimestamp)).toBe(true);

    // 2. Duck-typed mock Firestore Timestamps
    expect(isValidPaymentTimestamp({ toDate: () => new Date() })).toBe(true);
    expect(isValidPaymentTimestamp({ toMillis: () => 1794301223916 })).toBe(true);
    expect(isValidPaymentTimestamp({ seconds: 1794301223, nanoseconds: 0 })).toBe(true);

    // 3. JavaScript Date instance
    expect(isValidPaymentTimestamp(new Date())).toBe(true);

    // 4. Valid ISO 8601 string
    expect(isValidPaymentTimestamp(new Date().toISOString())).toBe(true);
    expect(isValidPaymentTimestamp('2026-11-10T12:00:00.000Z')).toBe(true);

    // 5. Strict rejection of malformed / synthetic / non-timestamp values (Review 38 constraints)
    expect(isValidPaymentTimestamp(null)).toBe(false);
    expect(isValidPaymentTimestamp(undefined)).toBe(false);
    expect(isValidPaymentTimestamp('')).toBe(false);
    expect(isValidPaymentTimestamp('   ')).toBe(false);
    expect(isValidPaymentTimestamp('invalid-date')).toBe(false);
    expect(isValidPaymentTimestamp('2026-99-99T99:99:99Z')).toBe(false);
    expect(isValidPaymentTimestamp({})).toBe(false);
    expect(isValidPaymentTimestamp({ seconds: 'invalid' })).toBe(false);
    expect(isValidPaymentTimestamp({ seconds: -5, nanoseconds: 0 })).toBe(false);
    expect(isValidPaymentTimestamp({ seconds: 0, nanoseconds: 0 })).toBe(false);
    expect(isValidPaymentTimestamp({ seconds: 100 })).toBe(false);
    expect(isValidPaymentTimestamp({ nanoseconds: 0 })).toBe(false);
    expect(isValidPaymentTimestamp(1794301223916)).toBe(false);
    expect(isValidPaymentTimestamp(true)).toBe(false);
    expect(isValidPaymentTimestamp([new Date()])).toBe(false);
    expect(isValidPaymentTimestamp({ toDate: () => { throw new Error('fail'); } })).toBe(false);
    expect(isValidPaymentTimestamp({ toDate: () => new Date('invalid') })).toBe(false);
    expect(isValidPaymentTimestamp({ toMillis: () => NaN })).toBe(false);

    // Review 38 mandatory component constraint cases:
    expect(isValidPaymentTimestamp({ seconds: 100, nanoseconds: 1000000000 })).toBe(false);
    expect(isValidPaymentTimestamp({ seconds: 100, nanoseconds: 1.5 })).toBe(false);
    expect(isValidPaymentTimestamp({ seconds: 100.5, nanoseconds: 0 })).toBe(false);
    expect(isValidPaymentTimestamp({ _seconds: 100, _nanoseconds: 1000000000 })).toBe(false);
    expect(isValidPaymentTimestamp({ _seconds: 100.5, _nanoseconds: 0 })).toBe(false);
    expect(isValidPaymentTimestamp({ _seconds: 100, _nanoseconds: 1.5 })).toBe(false);
    expect(isValidPaymentTimestamp({ seconds: 100, nanoseconds: -1 })).toBe(false);

    // 6. Symmetrical validateOrderPaymentRecord verification with Firestore Timestamp
    const validOrderWithTimestamps = {
      orderId: defaultOrderId,
      uid: defaultUserId,
      willId: defaultWillId,
      status: 'PAID',
      currency: 'INR',
      expectedAmount: 999,
      amount: 999,
      amount_paid: 999,
      cashfreeOrderId: defaultOrderId,
      cashfreeCustomerId: defaultUserId,
      paidAt: firestoreNow,
      verifiedAt: firestoreNow
    };

    const validCheck = validateOrderPaymentRecord(validOrderWithTimestamps, {
      expectedUid: defaultUserId,
      expectedWillId: defaultWillId,
      expectedOrderId: defaultOrderId
    });
    expect(validCheck.valid).toBe(true);

    // 7. validateOrderPaymentRecord rejects missing paidAt or verifiedAt
    const missingPaidAt = validateOrderPaymentRecord({ ...validOrderWithTimestamps, paidAt: null }, {
      expectedUid: defaultUserId,
      expectedWillId: defaultWillId,
      expectedOrderId: defaultOrderId
    });
    expect(missingPaidAt.valid).toBe(false);
    expect(missingPaidAt.code).toBe('ERR_PAYMENT_NOT_VERIFIED');

    const missingVerifiedAt = validateOrderPaymentRecord({ ...validOrderWithTimestamps, verifiedAt: undefined }, {
      expectedUid: defaultUserId,
      expectedWillId: defaultWillId,
      expectedOrderId: defaultOrderId
    });
    expect(missingVerifiedAt.valid).toBe(false);
    expect(missingVerifiedAt.code).toBe('ERR_PAYMENT_NOT_VERIFIED');

    // 8. End-to-end endpoint verification with genuine Firestore Timestamp objects seeded in mock DB
    const db = createMockFirestore({
      orders: {
        [defaultOrderId]: {
          ...validOrderWithTimestamps
        }
      }
    });

    const token = await issueTestToken(db);
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async () => createMockValidPdfDoc()
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.pdfBuffer).toBeInstanceOf(Buffer);
    expect(res.pdfBuffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(db._store.auditLogs[0].deliveryStatus).toBe('PENDING_STREAM');
  });
});
