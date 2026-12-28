/**
 * SmartWill India — Stage 4 WP4.2-C Backend PDF Generation Unit Tests
 * tests/unit/stage4WP42CBackendPdfGeneration.test.js
 *
 * Implements 20 rigorous adversarial test scenarios validating POST /api/generate-pdf.
 * Governed by SmartWill India Permanent Engineering Governance Protocol (§§1–8)
 * and ChatGPT WP4.2-C Implementation Review Approval Directives.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { jsPDF } from 'jspdf';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

function extractPdfStreamText(pdfBuffer) {
  const raw = pdfBuffer.toString('latin1');
  const parts = [raw];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRe.exec(raw)) !== null) {
    try {
      parts.push(zlib.inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
    } catch (_) {}
  }
  return parts.join('\n').replace(/\\([()\\])/g, '$1');
}
import generatePdfHandler from '../../api/generate-pdf.js';
import evaluateLegalModule from '../../api/evaluate-legal.js';
const createEvaluateLegalHandler = evaluateLegalModule.createEvaluateLegalHandler || evaluateLegalModule.default?.createEvaluateLegalHandler;
import middleware from '../../api/_lib/middleware.js';
import { issuePdfIssuanceToken } from '../../functions/evidenceVerificationEngine.cjs';
import { canonicalizeWillSnapshot } from '../../functions/willSnapshotSerializer.cjs';
import releaseApprovalValidator from '../../api/_lib/validation/releaseApprovalValidator.js';
import { generateGoaSection333PDF } from '../../js/services/pdfGoaSection333.js';
import * as inheritanceCalculatorModule from '../../js/legal/inheritanceCalculator.js';
import * as goaJurisdictionModule from '../../js/legal/goaJurisdiction.js';
import { createTrustedServerEvidenceFixture, createTestAuthContext } from '../fixtures/testEvidenceFixtures.js';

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
  hasNoCollationsDeclared: true,
  collations: [],
  hasNoLifetimeGiftsDeclared: true,
  lifetimeGifts: [],
  hasNoEnforceableDebtsDeclared: true,
  debts: [],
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
      id: "asset_flat_01",
      type: "Property / Land",
      ownershipPercentage: 100,
      desc: "Flat 402, Borda Heights",
      value: 6000000,
      titleDocType: "REGISTERED_SALE_DEED",
      isDocumentVerified: true,
      registrationNumber: "SAL-1234/2015",
      subRegistrarOffice: "Sub-Registrar of Salcete at Margao",
      registrationDate: "2015-08-20",
      surveyNo: "45/2-A",
      details: {
        titleDocType: "REGISTERED_SALE_DEED",
        registrationNumber: "SAL-1234/2015",
        subRegistrarOffice: "Sub-Registrar of Salcete at Margao",
        registrationDate: "2015-08-20",
        surveyNo: "45/2-A"
      },
      allocations: [{ beneficiaryId: "b1", percentage: 100 }]
    }
  ],
  beneficiaries: [
    { id: "b1", name: "Kevin Fernandes", relation: "Son" }
  ],
  familyStructure: {
    children: [{ id: "child_1", name: "Kevin Fernandes", age: 30, gender: "MALE" }]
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

// ============================================================================
// TEST DOUBLE: Isolated synthetic fixture for backend contract tests.
// Explicitly classified as a test double — NOT genuine evidence or real notarial determination.
// Used solely to verify that downstream validators correctly consume compliant schema objects.
// ============================================================================
const TEST_DOUBLE_MATRIMONIAL_DETERMINATION = {
  authority: 'SERVER_AUTHORITATIVE',
  status: 'VERIFIED',
  determinationId: 'TEST-DOUBLE-DET-AUTH-2026-GOA-01',
  regime: 'SEPARATION_OF_ASSETS',
  antenuptialDeedRef: 'TEST-DOUBLE-PACT-SAL-2010/89',
  verifiedAt: '2026-11-19T10:00:00.000Z',
  evidenceRefs: [
    {
      evidenceId: 'TEST-DOUBLE-EV-01',
      verificationId: 'TEST-DOUBLE-VER-01'
    }
  ]
};

function createVerifiedGoaWillFixture(overrides = {}) {
  const authContext = createTestAuthContext({
    userId: defaultUserId,
    willId: defaultWillId,
    purpose: 'LEGAL_EVALUATION'
  });
  if (authContext && authContext.claims) {
    authContext.claims.snapshotHash = defaultSnapshotHash;
  }

  const clauseBEvidence = createTrustedServerEvidenceFixture({
    userId: defaultUserId,
    willId: defaultWillId,
    documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
    documentRef: 'ASSENTO-SAL-1964/12',
    issuingAuthority: 'Civil Registrar Office of Salcete',
    issueDate: '1964-05-15',
    verifiedParties: "Parents Antonio Fernandes & Maria D'Souza",
    claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-GOA-001',
      evidenceId: 'ev-goa-001',
      statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
    }
  });

  return {
    ...defaultWill,
    snapshotHash: defaultSnapshotHash,
    authenticatedServerContext: authContext,
    personal: {
      ...defaultWill.personal,
      clauseBEvidence,
      authenticatedServerContext: authContext
    },
    authoritativeCalculation: {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      legitimeDescription: "one half of the estate to descendants pursuant to substituted Section 83(1) of Goa Act 23 of 2016",
      statutoryLegitimeValue: 3000000,
      statutoryDisposableQuota: 3000000,
      section89ComputationBase: 6000000,
      matrimonialDetermination: TEST_DOUBLE_MATRIMONIAL_DETERMINATION,
      itemizedAssets: [
        {
          id: "asset_flat_01",
          desc: "Flat 402, Borda Heights",
          grossValue: 6000000,
          testatorPercentage: 100,
          testatorValue: 6000000,
          legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
          restrictions: []
        }
      ]
    },
    audit: {
      isExecutionReady: true,
      blockers: []
    },
    ...overrides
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
      jurisdictionStatus: 'GOA_APPLICABLE',
      orderId: defaultOrderId,
      audit: {
        isExecutionReady: true,
        blockers: []
      },
      inheritanceCalculation: {
        status: 'COMPLIANT',
        mathematicalStatus: 'COMPLIANT',
        matrimonialDetermination: {
          authority: 'SERVER_AUTHORITATIVE',
          status: 'VERIFIED',
          determinationId: 'DET-AUTH-WP42C-DEFAULT-01',
          regime: 'SEPARATION_OF_ASSETS',
          antenuptialDeedRef: 'PACT-SAL-2010/89',
          verifiedAt: '2026-11-19T10:00:00.000Z',
          evidenceRefs: [{ evidenceId: 'EV-WP42C-01', verificationId: 'VER-WP42C-01' }]
        },
        legitimeDescription: "one half to descendants",
        statutoryLegitimeValue: 3000000,
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000,
        itemizedAssets: [
          {
            id: "asset_flat_01",
            desc: "Flat 402, Borda Heights",
            grossValue: 6000000,
            testatorPercentage: 100,
            testatorValue: 6000000,
            legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
            restrictions: []
          }
        ]
      }
    }
  };

  const store = {
    orders: new Map(Object.entries(initialData.orders !== undefined ? initialData.orders : defaultOrders)),
    wills: new Map(Object.entries(initialData.wills !== undefined ? initialData.wills : defaultWills)),
    evaluations: new Map(Object.entries(initialData.evaluations !== undefined ? initialData.evaluations : defaultEvaluations)),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    releaseApprovals: new Map(Object.entries(initialData.releaseApprovals || {})),
    releaseRevocations: new Map(Object.entries(initialData.releaseRevocations || {})),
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
          create: async (val) => {
            const existing = colName === 'auditLogs' ? store._auditLogsMap.get(id) : store[colName]?.get(id);
            if (existing) {
              const err = new Error(`6 ALREADY_EXISTS: entity already exists: EntityRef[path=/${colName}/${id}]`);
              err.code = 6;
              throw err;
            }
            const copy = JSON.parse(JSON.stringify(val));
            if (colName === 'auditLogs') {
              store.auditLogs.push(copy);
              store._auditLogsMap.set(id, copy);
            } else {
              if (!store[colName]) store[colName] = new Map();
              store[colName].set(id, copy);
            }
          },
          set: async (val, setOpts) => {
            const existing = colName === 'auditLogs' ? store._auditLogsMap.get(id) : store[colName]?.get(id);
            const isPlain = (x) => Boolean(x && typeof x === 'object' && !Array.isArray(x) &&
              (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null));
            const isDeleteTransform = (x) => Boolean(x && typeof x === 'object' && x.constructor && x.constructor.name === 'DeleteTransform');
            const deepMergeDoc = (base, incoming) => {
              const out = isPlain(base) ? JSON.parse(JSON.stringify(base)) : {};
              for (const [k, v] of Object.entries(incoming || {})) {
                if (isDeleteTransform(v)) {
                  delete out[k];
                } else if (isPlain(v) && isPlain(out[k])) {
                  out[k] = deepMergeDoc(out[k], v);
                } else if (isPlain(v)) {
                  out[k] = deepMergeDoc({}, v);
                } else {
                  out[k] = v === undefined ? null : JSON.parse(JSON.stringify(v));
                }
              }
              return out;
            };
            const copy = (setOpts && setOpts.merge) ? deepMergeDoc(existing, val) : deepMergeDoc(null, val);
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
                create: async (val) => {
                  const key = `${id}_${sid}`;
                  const existing = store[subCol]?.get(key) || store[subCol]?.get(sid);
                  if (existing) {
                    const err = new Error(`6 ALREADY_EXISTS: Document already exists: ${subCol}/${key}`);
                    err.code = 6;
                    throw err;
                  }
                  const record = JSON.parse(JSON.stringify(val));
                  if (!store[subCol]) store[subCol] = new Map();
                  store[subCol].set(key, record);
                  store[subCol].set(sid, record);
                  if (subCol === 'audit') {
                    store.auditLogs.push(JSON.parse(JSON.stringify(val)));
                  }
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
          },
          update: (ref, patch) => {
            const key = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : ref.id;
            const map = ref.colName === 'auditLogs' ? store._auditLogsMap : (store[ref.colName] || new Map());
            const existing = map?.get(key) || {};
            pendingWrites.push({ ref, val: { ...existing, ...JSON.parse(JSON.stringify(patch)) }, key });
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
    if (typeof window !== 'undefined') {
      window.jspdf = { jsPDF };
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
          jurisdictionStatus: 'GOA_APPLICABLE',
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

  // ── TEST 24: REJECTS MISSING INHERITANCE CALCULATION IN EVALUATION ──────────
  it('24. Rejects evaluation record missing inheritanceCalculation with HTTP 403 ERR_MISSING_AUTHORITATIVE_CALCULATION without consuming token', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: null // Missing calculation
        }
      }
    });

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

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_MISSING_AUTHORITATIVE_CALCULATION');

    // Token remains unconsumed
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 25: REJECTS PROVISIONAL CALCULATION REQUIRING COUNSEL ──────────────
  it('25. Rejects evaluation where calculation requires counsel review with HTTP 403 ERR_CALCULATION_REQUIRES_COUNSEL without consuming token', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'PROVISIONAL_ADVISORY_PENDING_COUNSEL',
            mathematicalStatus: 'COMPLIANT',
            requiresCounselVerification: true,
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000
          }
        }
      }
    });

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

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_CALCULATION_REQUIRES_COUNSEL');
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 26: REJECTS INOFFICIOUS BREACH CALCULATION ─────────────────────────
  it('26. Rejects evaluation identifying inofficious breach with HTTP 403 ERR_CALCULATION_INOFFICIOUS_BREACH without consuming token', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'INOFFICIOUS_BREACH',
            mathematicalStatus: 'INOFFICIOUS_BREACH',
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000
          }
        }
      }
    });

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

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_CALCULATION_INOFFICIOUS_BREACH');
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 27: REJECTS INSOLVENT ESTATE CALCULATION ──────────────────────────
  it('27. Rejects evaluation with insolvent estate with HTTP 403 ERR_CALCULATION_ESTATE_INSOLVENT without consuming token', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'ESTATE_INSOLVENT',
            mathematicalStatus: 'ESTATE_INSOLVENT',
            legitimeDescription: "estate insolvent",
            statutoryLegitimeValue: 0,
            statutoryDisposableQuota: 0,
            section89ComputationBase: 0
          }
        }
      }
    });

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

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_CALCULATION_ESTATE_INSOLVENT');
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 28: DIRECT GENERATOR: REAL jsPDF GENERATES WITH AUTHORITATIVE CALCULATION ──
  it('28. Direct Generator: generateGoaSection333PDF succeeds with verified authoritativeCalculation and correct Section 333 formatting', async () => {
    const willWithAuthoritative = createVerifiedGoaWillFixture();

    const doc = await generateGoaSection333PDF(willWithAuthoritative);
    expect(doc).toBeDefined();
    expect(Math.round(doc.internal.pageSize.getWidth())).toBe(210);
    expect(Math.round(doc.internal.pageSize.getHeight())).toBe(297);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);

    const pdfBuffer = Buffer.from(doc.output('arraybuffer'));
    expect(pdfBuffer.subarray(0, 5).toString()).toBe('%PDF-');
  }, 15000);

  // ── TEST 29: DIRECT GENERATOR PROOF: NEVER CALLS calculateGoaInheritance ──
  it('29. Direct Generator Proof: generateGoaSection333PDF never calls calculateGoaInheritance independently', async () => {
    const calcSpy = vi.spyOn(inheritanceCalculatorModule, 'calculateGoaInheritance');

    const willWithAuthoritative = createVerifiedGoaWillFixture();

    try {
      const doc = await generateGoaSection333PDF(willWithAuthoritative);
      expect(doc).toBeDefined();
      // Rigorous assertion: calculator was NEVER invoked during PDF generation!
      expect(calcSpy).not.toHaveBeenCalled();
    } finally {
      calcSpy.mockRestore();
    }
  }, 15000);

  // ── TEST 30: DIRECT GENERATOR FAILS CLOSED WITHOUT AUTHORITATIVE CALCULATION ──
  it('30. Direct Generator Fail-Closed: throws ERR_MISSING_AUTHORITATIVE_CALCULATION if authoritativeCalculation is absent', async () => {
    const willWithoutCalc = createVerifiedGoaWillFixture();
    delete willWithoutCalc.authoritativeCalculation;

    await expect(generateGoaSection333PDF(willWithoutCalc)).rejects.toThrow(
      /ERR_MISSING_AUTHORITATIVE_CALCULATION/
    );
  }, 15000);

  // ── TEST 31: DIRECT GENERATOR REJECTS PROVISIONAL / COUNSEL-REQUIRED CALCULATION ──
  it('31. Direct Generator Fail-Closed: throws ERR_CALCULATION_REQUIRES_COUNSEL for provisional calculations', async () => {
    const willProvisional = createVerifiedGoaWillFixture({
      authoritativeCalculation: {
        status: 'PROVISIONAL_ADVISORY_PENDING_COUNSEL',
        mathematicalStatus: 'COMPLIANT',
        requiresCounselVerification: true,
        legitimeDescription: "provisional",
        statutoryLegitimeValue: 3000000,
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000
      }
    });

    await expect(generateGoaSection333PDF(willProvisional)).rejects.toThrow(
      /ERR_CALCULATION_REQUIRES_COUNSEL/
    );
  }, 15000);

  // ── TEST 32: DIRECT GENERATOR REJECTS INOFFICIOUS BREACH ─────────────────────
  it('32. Direct Generator Fail-Closed: throws ERR_CALCULATION_INOFFICIOUS_BREACH for inofficious breach', async () => {
    const willBreach = createVerifiedGoaWillFixture({
      authoritativeCalculation: {
        status: 'INOFFICIOUS_BREACH',
        mathematicalStatus: 'INOFFICIOUS_BREACH',
        legitimeDescription: "breached",
        statutoryLegitimeValue: 3000000,
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000
      }
    });

    await expect(generateGoaSection333PDF(willBreach)).rejects.toThrow(
      /ERR_CALCULATION_INOFFICIOUS_BREACH/
    );
  });

  // ── TEST 33: DIRECT GENERATOR REJECTS MALFORMED NUMBERS / MISSING FIELDS ────
  it('33. Direct Generator Fail-Closed: throws ERR_MALFORMED_AUTHORITATIVE_CALCULATION for non-numeric or missing required metrics', async () => {
    const willMalformed = createVerifiedGoaWillFixture({
      authoritativeCalculation: {
        status: 'COMPLIANT',
        mathematicalStatus: 'COMPLIANT',
        legitimeDescription: "one half",
        statutoryLegitimeValue: -500, // Negative invalid value
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000,
        matrimonialDetermination: TEST_DOUBLE_MATRIMONIAL_DETERMINATION,
        itemizedAssets: [
          {
            id: "asset_flat_01",
            desc: "Flat 402, Borda Heights",
            grossValue: 6000000,
            testatorPercentage: 100,
            testatorValue: 6000000,
            legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
            restrictions: []
          }
        ]
      }
    });

    await expect(generateGoaSection333PDF(willMalformed)).rejects.toThrow(
      /ERR_MALFORMED_AUTHORITATIVE_CALCULATION/
    );
  });

  // ── TEST 34: DIRECT GENERATOR REJECTS SNAPSHOT HASH MISMATCH ────────────────
  it('34. Direct Generator Fail-Closed: throws ERR_SNAPSHOT_HASH_MISMATCH when context hash disagrees with will snapshotHash', async () => {
    const willHashMismatch = createVerifiedGoaWillFixture({
      snapshotHash: '1111111111111111111111111111111111111111111111111111111111111111',
      authenticatedServerContext: {
        claims: {
          snapshotHash: '2222222222222222222222222222222222222222222222222222222222222222',
          purpose: 'LEGAL_EVALUATION'
        }
      }
    });

    await expect(generateGoaSection333PDF(willHashMismatch)).rejects.toThrow(
      /ERR_SNAPSHOT_HASH_MISMATCH/
    );
  });

  // ── TEST 35: DIRECT GENERATOR REJECTS MISSING SNAPSHOT HASH ─────────────────
  it('35. Direct Generator Fail-Closed: throws ERR_MISSING_SNAPSHOT_HASH when snapshotHash is absent', async () => {
    const willNoHash = createVerifiedGoaWillFixture();
    delete willNoHash.snapshotHash;

    await expect(generateGoaSection333PDF(willNoHash)).rejects.toThrow(
      /ERR_MISSING_SNAPSHOT_HASH/
    );
  });

  // ── TEST 36: DIRECT GENERATOR REJECTS MISSING SERVER CONTEXT ────────────────
  it('36. Direct Generator Fail-Closed: throws ERR_MISSING_SERVER_CONTEXT when authenticatedServerContext is absent', async () => {
    const willNoContext = createVerifiedGoaWillFixture();
    delete willNoContext.authenticatedServerContext;

    await expect(generateGoaSection333PDF(willNoContext)).rejects.toThrow(
      /ERR_MISSING_SERVER_CONTEXT/
    );
  });

  // ── TEST 37: DIRECT GENERATOR REJECTS MISSING CONTEXT CLAIMS ────────────────
  it('37. Direct Generator Fail-Closed: throws ERR_MISSING_CONTEXT_CLAIMS when context claims object is absent', async () => {
    const willNoClaims = createVerifiedGoaWillFixture({
      authenticatedServerContext: { signature: 'dummy-sig' }
    });

    await expect(generateGoaSection333PDF(willNoClaims)).rejects.toThrow(
      /ERR_MISSING_CONTEXT_CLAIMS/
    );
  });

  // ── TEST 38: DIRECT GENERATOR REJECTS MISSING CLAIMS SNAPSHOT HASH ──────────
  it('38. Direct Generator Fail-Closed: throws ERR_MISSING_CLAIMS_SNAPSHOT_HASH when claims lack snapshotHash', async () => {
    const willNoClaimHash = createVerifiedGoaWillFixture({
      authenticatedServerContext: {
        claims: { purpose: 'LEGAL_EVALUATION' }
      }
    });

    await expect(generateGoaSection333PDF(willNoClaimHash)).rejects.toThrow(
      /ERR_MISSING_CLAIMS_SNAPSHOT_HASH/
    );
  });

  // ── TEST 39: DIRECT GENERATOR REJECTS MISSING SERVER AUDIT ──────────────────
  it('39. Direct Generator Fail-Closed: throws ERR_MISSING_SERVER_AUDIT when audit is absent (no local fallback)', async () => {
    const willNoAudit = createVerifiedGoaWillFixture();
    delete willNoAudit.audit;

    await expect(generateGoaSection333PDF(willNoAudit)).rejects.toThrow(
      /ERR_MISSING_SERVER_AUDIT/
    );
  });

  // ── TEST 40: DIRECT GENERATOR REJECTS MALFORMED AUDIT BLOCKERS ──────────────
  it('40. Direct Generator Fail-Closed: throws ERR_MISSING_SERVER_AUDIT when audit.blockers is not an array', async () => {
    const willMalformedAudit = createVerifiedGoaWillFixture({
      audit: { isExecutionReady: true, blockers: 'invalid_non_array' }
    });

    await expect(generateGoaSection333PDF(willMalformedAudit)).rejects.toThrow(
      /ERR_MISSING_SERVER_AUDIT/
    );
  });

  // ── TEST 41: DIRECT GENERATOR REJECTS MISSING CALCULATION STATUS ────────────
  it('41. Direct Generator Fail-Closed: throws ERR_CALCULATION_STATUS_MISSING when status is absent', async () => {
    const willNoStatus = createVerifiedGoaWillFixture({
      authoritativeCalculation: {
        mathematicalStatus: 'COMPLIANT',
        statutoryLegitimeValue: 3000000,
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000,
        legitimeDescription: 'desc'
      }
    });

    await expect(generateGoaSection333PDF(willNoStatus)).rejects.toThrow(
      /ERR_CALCULATION_STATUS_MISSING/
    );
  });

  // ── TEST 42: DIRECT GENERATOR REJECTS UNKNOWN CALCULATION STATUS ────────────
  it('42. Direct Generator Fail-Closed: throws ERR_CALCULATION_NOT_COMPLIANT when status is unknown', async () => {
    const willUnknownStatus = createVerifiedGoaWillFixture({
      authoritativeCalculation: {
        status: 'UNRECOGNIZED_LEGITIME_STATE',
        mathematicalStatus: 'COMPLIANT',
        statutoryLegitimeValue: 3000000,
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000,
        legitimeDescription: 'desc'
      }
    });

    await expect(generateGoaSection333PDF(willUnknownStatus)).rejects.toThrow(
      /ERR_CALCULATION_NOT_COMPLIANT/
    );
  });

  // ── TEST 43: DIRECT GENERATOR REJECTS NON-GOA JURISDICTION STATUS ───────────
  it('43. Direct Generator Fail-Closed: throws CANNOT_GENERATE_GOA_SECTION_333_PDF when jurisdiction is not Goa Act', async () => {
    const dummyHash = 'd'.repeat(64);
    const willNonGoa = createVerifiedGoaWillFixture({
      snapshotHash: dummyHash,
      authenticatedServerContext: {
        claims: { snapshotHash: dummyHash, purpose: 'LEGAL_EVALUATION' }
      },
      personal: {
        fullName: 'Ramesh Sharma',
        fatherName: 'Kailash Sharma',
        motherName: 'Sita Sharma',
        occupation: 'Engineer',
        maritalStatus: 'Married',
        gender: 'Male',
        age: 45,
        dob: '1981-01-01',
        pob: 'Delhi',
        addressLine1: 'Connaught Place',
        addressCity: 'New Delhi',
        addressState: 'Delhi',
        pincode: '110001',
        religion: 'Hindu'
      }
    });

    await expect(generateGoaSection333PDF(willNonGoa)).rejects.toThrow(
      /CANNOT_GENERATE_GOA_SECTION_333_PDF/
    );
  });

  // ── TEST 44: BACKEND ENDPOINT REJECTS MISSING CALCULATION STATUS ─────────────
  it('44. Backend Endpoint: rejects missing calculation status with HTTP 403 ERR_CALCULATION_STATUS_MISSING', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            // Missing status
            mathematicalStatus: 'COMPLIANT',
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000
          }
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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_CALCULATION_STATUS_MISSING');
  });

  // ── TEST 45: BACKEND ENDPOINT REJECTS UNKNOWN CALCULATION STATUS ─────────────
  it('45. Backend Endpoint: rejects unknown calculation status with HTTP 403 ERR_CALCULATION_NOT_COMPLIANT', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'UNKNOWN_ILLEGAL_STATUS',
            mathematicalStatus: 'COMPLIANT',
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000
          }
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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_CALCULATION_NOT_COMPLIANT');
  });

  // ── TEST 46: BACKEND ENDPOINT SANITIZES ERROR RESPONSES (NO DETAILS EXPOSED) ──
  it('46. Backend Endpoint: returns sanitized error response without leaking internal details or stack message on failure', async () => {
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
      generatePdf: async () => {
        throw new Error('INTERNAL_CRITICAL_DATABASE_OR_SECRET_LEAK: sensitive path /etc/passwd or internal db id');
      }
    });

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBe('ERR_PDF_GENERATION_FAILED');
    expect(res.body.error).toBe('Failed to generate PDF document in memory.');
    // STRICT ASSERTION: details field must NOT be present in client JSON response!
    expect(res.body.details).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('INTERNAL_CRITICAL_DATABASE_OR_SECRET_LEAK');
  });

  // ── TEST 47: BACKEND ENDPOINT REJECTS MISSING SERVER AUDIT (NO JTI CONSUMED) ──
  it('47. Backend Endpoint Fail-Closed: rejects missing evaluation.audit with HTTP 403 ERR_MISSING_SERVER_AUDIT without consuming JTI', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          // Missing audit property entirely (evaluation.audit is undefined)
          inheritanceCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'COMPLIANT',
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000,
            itemizedAssets: [
              {
                id: "asset_flat_01",
                desc: "Flat 402, Borda Heights",
                grossValue: 6000000,
                testatorPercentage: 100,
                testatorValue: 6000000,
                legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
                restrictions: []
              }
            ]
          }
        }
      }
    });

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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_MISSING_SERVER_AUDIT');
    expect(res.pdfBuffer).toBeNull();

    // Critical invariant: JTI must NOT be consumed and zero issuances created
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
    expect(db._store.audit.size).toBe(0);
    expect(db._store.auditLogs.length).toBe(0);
  });

  // ── TEST 48: BACKEND ENDPOINT REJECTS MALFORMED SERVER AUDIT (NO JTI CONSUMED) ──
  it('48. Backend Endpoint Fail-Closed: rejects malformed evaluation.audit (non-array blockers) with HTTP 403 ERR_MISSING_SERVER_AUDIT without consuming JTI', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: 'INVALID_NON_ARRAY_BLOCKERS'
          },
          inheritanceCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'COMPLIANT',
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000,
            itemizedAssets: [
              {
                id: "asset_flat_01",
                desc: "Flat 402, Borda Heights",
                grossValue: 6000000,
                testatorPercentage: 100,
                testatorValue: 6000000,
                legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
                restrictions: []
              }
            ]
          }
        }
      }
    });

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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_MISSING_SERVER_AUDIT');
    expect(res.pdfBuffer).toBeNull();

    // Critical invariant: JTI must NOT be consumed
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 49: BACKEND ENDPOINT REJECTS AUDIT WITH ACTIVE BLOCKERS (NO JTI CONSUMED) ──
  it('49. Backend Endpoint Fail-Closed: rejects evaluation.audit with active blockers or isExecutionReady=false with HTTP 403 ERR_EVALUATION_CANNOT_GENERATE without consuming JTI', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: false,
            blockers: [{ code: 'STATUTORY_BLOCKER_01', message: 'Legitime breach unverified' }]
          },
          inheritanceCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'COMPLIANT',
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000,
            itemizedAssets: [
              {
                id: "asset_flat_01",
                desc: "Flat 402, Borda Heights",
                grossValue: 6000000,
                testatorPercentage: 100,
                testatorValue: 6000000,
                legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
                restrictions: []
              }
            ]
          }
        }
      }
    });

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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_EVALUATION_CANNOT_GENERATE');
    expect(res.pdfBuffer).toBeNull();

    // Critical invariant: JTI must NOT be consumed
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 50: BACKEND ENDPOINT REJECTS MISSING MATHEMATICAL STATUS (NO JTI CONSUMED) ──
  it('50. Backend Endpoint Fail-Closed: rejects missing mathematicalStatus with HTTP 403 ERR_CALCULATION_MATHEMATICAL_STATUS_MISSING without consuming JTI', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'COMPLIANT',
            // Missing mathematicalStatus entirely
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000
          }
        }
      }
    });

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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_CALCULATION_MATHEMATICAL_STATUS_MISSING');
    expect(res.pdfBuffer).toBeNull();

    // Critical invariant: JTI must NOT be consumed
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 51: BACKEND ENDPOINT REJECTS NON-COMPLIANT MATHEMATICAL STATUS (NO JTI CONSUMED) ──
  it('51. Backend Endpoint Fail-Closed: rejects non-compliant mathematicalStatus with HTTP 403 ERR_CALCULATION_NOT_COMPLIANT without consuming JTI', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'DISPOSITION_EXCEEDS_DISPOSABLE_QUOTA',
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000
          }
        }
      }
    });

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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_CALCULATION_NOT_COMPLIANT');
    expect(res.pdfBuffer).toBeNull();

    // Critical invariant: JTI must NOT be consumed
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 52: DIRECT GENERATOR REJECTS MISSING MATHEMATICAL STATUS ───────────
  it('52. Direct Generator Fail-Closed: throws ERR_CALCULATION_MATHEMATICAL_STATUS_MISSING when mathematicalStatus is absent', async () => {
    const willNoMathStatus = createVerifiedGoaWillFixture({
      authoritativeCalculation: {
        status: 'COMPLIANT',
        // Missing mathematicalStatus
        statutoryLegitimeValue: 3000000,
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000,
        legitimeDescription: 'desc'
      }
    });

    await expect(generateGoaSection333PDF(willNoMathStatus)).rejects.toThrow(
      /ERR_CALCULATION_MATHEMATICAL_STATUS_MISSING/
    );
  });

  // ── TEST 53: BACKEND ENDPOINT REJECTS MISSING JURISDICTION STATUS (NO JTI CONSUMED) ──
  it('53. Backend Endpoint Fail-Closed: rejects missing evaluation.jurisdictionStatus with HTTP 403 ERR_MISSING_JURISDICTION_STATUS without consuming JTI', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          // jurisdictionStatus is completely absent (no synthetic fallback allowed!)
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'COMPLIANT',
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000,
            itemizedAssets: [
              {
                id: "asset_flat_01",
                desc: "Flat 402, Borda Heights",
                grossValue: 6000000,
                testatorPercentage: 100,
                testatorValue: 6000000,
                legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
                restrictions: []
              }
            ]
          }
        }
      }
    });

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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_MISSING_JURISDICTION_STATUS');
    expect(res.pdfBuffer).toBeNull();

    // Critical invariant: JTI must NOT be consumed
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 54: BACKEND ENDPOINT REJECTS UNDETERMINED JURISDICTION (NO JTI CONSUMED) ──
  it('54. Backend Endpoint Fail-Closed: rejects GOA_STATUS_UNDETERMINED & LEGAL_REVIEW_REQUIRED with HTTP 403 ERR_JURISDICTION_UNDETERMINED without consuming JTI', async () => {
    const undeterminedStatuses = ['GOA_STATUS_UNDETERMINED', 'LEGAL_REVIEW_REQUIRED'];

    for (const status of undeterminedStatuses) {
      const db = createMockFirestore({
        evaluations: {
          [defaultEvalId]: {
            evaluationId: defaultEvalId,
            userId: defaultUserId,
            willId: defaultWillId,
            snapshotHash: defaultSnapshotHash,
            isProvisional: false,
            canGenerateWill: true,
            jurisdictionStatus: status,
            orderId: defaultOrderId,
            audit: {
              isExecutionReady: true,
              blockers: []
            },
            inheritanceCalculation: {
              status: 'COMPLIANT',
              mathematicalStatus: 'COMPLIANT',
              legitimeDescription: "one half to descendants",
              statutoryLegitimeValue: 3000000,
              statutoryDisposableQuota: 3000000,
              section89ComputationBase: 6000000
            }
          }
        }
      });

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

      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_JURISDICTION_UNDETERMINED');
      expect(res.pdfBuffer).toBeNull();

      // Critical invariant: JTI must NOT be consumed
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
      expect(db._store.issuances.has(jti)).toBe(false);
    }
  });

  // ── TEST 55: BACKEND ENDPOINT RECONCILED TO STAGE 4.2C PHASE 2 GATE B SPEC (NO JTI CONSUMED) ──
  it('55. Backend Endpoint Fail-Closed (Gate B Reconciled): rejects unapproved GOA_NOT_APPLICABLE with HTTP 403 ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED and literal INDIAN_SUCCESSION_ACT_APPLICABLE with HTTP 403 ERR_INVALID_JURISDICTION_STATUS without consuming JTI', async () => {
    // Stage 4.2C Phase 2 Proposal v2.1 §§1, 2, 6.1, 6.3:
    // - GOA_NOT_APPLICABLE routes to Non-Goa English server pipeline gated by Gate B (ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED when unapproved).
    // - Literal 'INDIAN_SUCCESSION_ACT_APPLICABLE' is a legacy JS alias never emitted/persisted at runtime (symmetric with Test 57 GOA_ACT_APPLICABLE -> ERR_INVALID_JURISDICTION_STATUS).
    const nonGoaCases = [
      { status: 'GOA_NOT_APPLICABLE', expectedCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED' },
      { status: 'INDIAN_SUCCESSION_ACT_APPLICABLE', expectedCode: 'ERR_INVALID_JURISDICTION_STATUS' }
    ];

    for (const { status, expectedCode } of nonGoaCases) {
      const db = createMockFirestore({
        evaluations: {
          [defaultEvalId]: {
            evaluationId: defaultEvalId,
            userId: defaultUserId,
            willId: defaultWillId,
            snapshotHash: defaultSnapshotHash,
            isProvisional: false,
            canGenerateWill: true,
            jurisdictionStatus: status,
            orderId: defaultOrderId,
            audit: {
              isExecutionReady: true,
              blockers: []
            },
            inheritanceCalculation: {
              status: 'COMPLIANT',
              mathematicalStatus: 'COMPLIANT',
              legitimeDescription: "one half to descendants",
              statutoryLegitimeValue: 3000000,
              statutoryDisposableQuota: 3000000,
              section89ComputationBase: 6000000
            }
          }
        }
      });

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

      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe(expectedCode);
      expect(res.pdfBuffer).toBeNull();

      // Critical invariant: JTI must NOT be consumed
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
      expect(db._store.issuances.has(jti)).toBe(false);
    }
  });

  // ── TEST 56: BACKEND ENDPOINT REJECTS UNKNOWN / INVALID JURISDICTION (NO JTI CONSUMED) ──
  it('56. Backend Endpoint Fail-Closed: rejects unknown/invalid jurisdiction status with HTTP 403 ERR_INVALID_JURISDICTION_STATUS without consuming JTI', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'FOREIGN_JURISDICTION_UNKNOWN',
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'COMPLIANT',
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000,
            itemizedAssets: [
              {
                id: "asset_flat_01",
                desc: "Flat 402, Borda Heights",
                grossValue: 6000000,
                testatorPercentage: 100,
                testatorValue: 6000000,
                legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
                restrictions: []
              }
            ]
          }
        }
      }
    });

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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_INVALID_JURISDICTION_STATUS');
    expect(res.pdfBuffer).toBeNull();

    // Critical invariant: JTI must NOT be consumed
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 57: BACKEND ENDPOINT REJECTS ENUM PROPERTY NAME LITERAL GOA_ACT_APPLICABLE ──
  it('57. Backend Endpoint Fail-Closed: rejects enum property name literal "GOA_ACT_APPLICABLE" with HTTP 403 ERR_INVALID_JURISDICTION_STATUS (requires canonical stored value "GOA_APPLICABLE") without consuming JTI', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_ACT_APPLICABLE', // Literal enum property name is NOT the canonical stored value!
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'COMPLIANT',
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000,
            itemizedAssets: [
              {
                id: "asset_flat_01",
                desc: "Flat 402, Borda Heights",
                grossValue: 6000000,
                testatorPercentage: 100,
                testatorValue: 6000000,
                legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
                restrictions: []
              }
            ]
          }
        }
      }
    });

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
      verifyAuth: async () => ({ uid: defaultUserId })
    });

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ERR_INVALID_JURISDICTION_STATUS');
    expect(res.pdfBuffer).toBeNull();

    // Critical invariant: JTI must NOT be consumed
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey)).toBe(false);
    expect(db._store.issuances.has(jti)).toBe(false);
  });

  // ── TEST 58: BACKEND ENDPOINT ACCEPTS CANONICAL STORED VALUE GOA_APPLICABLE ──
  it('58. Backend Endpoint: accepts canonical stored value "GOA_APPLICABLE" and binds it to server context (HTTP 200)', async () => {
    const db = createMockFirestore({
      evaluations: {
        [defaultEvalId]: {
          evaluationId: defaultEvalId,
          userId: defaultUserId,
          willId: defaultWillId,
          snapshotHash: defaultSnapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_APPLICABLE', // Canonical stored value
          orderId: defaultOrderId,
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          inheritanceCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'COMPLIANT',
            matrimonialDetermination: TEST_DOUBLE_MATRIMONIAL_DETERMINATION,
            legitimeDescription: "one half to descendants",
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000,
            itemizedAssets: [
              {
                id: "asset_flat_01",
                desc: "Flat 402, Borda Heights",
                grossValue: 6000000,
                testatorPercentage: 100,
                testatorValue: 6000000,
                legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
                restrictions: []
              }
            ]
          }
        }
      }
    });

    const token = await issueTestToken(db);
    const jti = token.claims.jti;
    const { req, res } = createMockReqRes('POST', {}, {
      orderId: defaultOrderId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      pdfIssuanceToken: token
    }, { uid: defaultUserId });

    let capturedServerContext = null;

    const handler = generatePdfHandler.createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: defaultUserId }),
      generatePdf: async (data) => {
        capturedServerContext = data.authenticatedServerContext;
        return createMockValidPdfDoc();
      }
    });

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('application/pdf');
    expect(capturedServerContext).toBeDefined();
    expect(capturedServerContext.claims.jurisdictionStatus).toBe('GOA_APPLICABLE');

    // Token successfully consumed on HTTP 200
    const compositeJtiKey = `${defaultWillId}_${jti}`;
    expect(db._store.issuances.has(compositeJtiKey) || db._store.issuances.has(jti)).toBe(true);
  });

  // ── TEST 60: PRECEDENCE IMMUNITY — MALFORMED NESTED CONTEXT DOES NOT OVERRIDE TOP-LEVEL CONTEXT ──
  it('60. Precedence Immunity: malformed nested personal.authenticatedServerContext does not override top-level context or cause PDF generation failure', async () => {
    const willWithMalformedNested = createVerifiedGoaWillFixture();
    // Inject deliberately malformed/unauthenticated nested context into user-controlled personal object
    willWithMalformedNested.personal.authenticatedServerContext = {
      malformed: true,
      signature: 'invalid-non-hex-sig',
      claims: 'not-an-object'
    };

    // Spy on classifyGoaJurisdiction to verify that it receives the trusted top-level context, not the malformed nested context
    const jurSpy = vi.spyOn(goaJurisdictionModule, 'classifyGoaJurisdiction');

    try {
      const doc = await generateGoaSection333PDF(willWithMalformedNested);

      expect(doc).toBeDefined();
      expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);

      // Verify authorization behavior: jurisdiction classification strictly received top-level context
      expect(jurSpy).toHaveBeenCalled();
      const lastCall = jurSpy.mock.calls[jurSpy.mock.calls.length - 1];
      const receivedContext = lastCall[1];
      expect(receivedContext).toBe(willWithMalformedNested.authenticatedServerContext);
      expect(receivedContext).not.toBe(willWithMalformedNested.personal.authenticatedServerContext);
      expect(receivedContext.claims.userId).toBe(defaultUserId);
      expect(receivedContext.claims.snapshotHash).toBe(defaultSnapshotHash);
    } finally {
      jurSpy.mockRestore();
    }
  });

  // ── TEST 61: IDENTITY ISOLATION — FOREIGN NESTED CONTEXT IS IGNORED AND EVIDENCE CHECKS USE TOP-LEVEL CONTEXT ──
  it('61. Identity Isolation: foreign nested context is ignored; evidence verification strictly uses top-level context userId and willId', async () => {
    const topLevelAuthContext = createTestAuthContext({
      userId: defaultUserId,
      willId: defaultWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    topLevelAuthContext.claims.snapshotHash = defaultSnapshotHash;

    const foreignAttackerUserId = 'usr_foreign_attacker_999';
    const foreignAttackerWillId = 'will_foreign_attacker_999';
    const foreignAuthContext = createTestAuthContext({
      userId: foreignAttackerUserId,
      willId: foreignAttackerWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    foreignAuthContext.claims.snapshotHash = defaultSnapshotHash;

    const willWithForeignNested = createVerifiedGoaWillFixture({
      authenticatedServerContext: topLevelAuthContext
    });
    // Inject foreign attacker context into user-controlled personal data
    willWithForeignNested.personal.authenticatedServerContext = foreignAuthContext;

    // Spy on classifyGoaJurisdiction
    const jurSpy = vi.spyOn(goaJurisdictionModule, 'classifyGoaJurisdiction');

    const doc = await generateGoaSection333PDF(willWithForeignNested);

    expect(doc).toBeDefined();
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);

    // Verify authorization behavior: generator passed top-level context, NOT foreign context
    expect(jurSpy).toHaveBeenCalled();
    const lastCall = jurSpy.mock.calls[jurSpy.mock.calls.length - 1];
    const receivedContext = lastCall[1];
    expect(receivedContext).toBe(topLevelAuthContext);
    expect(receivedContext.claims.userId).toBe(defaultUserId);
    expect(receivedContext.claims.willId).toBe(defaultWillId);
    expect(receivedContext.claims.userId).not.toBe(foreignAttackerUserId);
    expect(receivedContext.claims.willId).not.toBe(foreignAttackerWillId);

    // Explicit contrast proof: If foreign nested context had been used by the generator,
    // evidence verification would fail with ERR_CROSS_USER_EVIDENCE_REUSE and return GOA_STATUS_UNDETERMINED.
    const foreignEvaluation = goaJurisdictionModule.classifyGoaJurisdiction(
      willWithForeignNested.personal,
      foreignAuthContext
    );
    expect(foreignEvaluation.status).toBe('GOA_STATUS_UNDETERMINED');
    expect(foreignEvaluation.blockers.some(b => b.includes('ERR_CROSS_USER_EVIDENCE_REUSE'))).toBe(true);

    jurSpy.mockRestore();
  });

  // ── STAGE 4 WP4.3: REMEDIATION INTEGRATION TESTS (IT-EVAL-01..07 & IT-PDF-01..06) ──
  describe('Stage 4 WP4.3: Remediation Integration Tests', () => {
    // ── LAYER 2: LEGAL EVALUATION INTEGRATION TESTS (IT-EVAL-01..07) ──
    function createCleanEligibleWill() {
      return {
        ...createVerifiedGoaWillFixture(),
        personal: {
          ...defaultWill.personal,
          maritalStatus: 'SINGLE',
          clauseBEvidence: createTrustedServerEvidenceFixture({
            userId: defaultUserId,
            willId: defaultWillId,
            documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
            documentRef: 'ASSENTO-SAL-1964/12',
            issuingAuthority: 'Civil Registrar Office of Salcete',
            issueDate: '1964-05-15',
            registrationDate: '1964-05-15',
            verifiedParties: "Parents Antonio Fernandes & Maria D'Souza",
            claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
            statutoryFactEstablished: true
          })
        },
        familyStructure: {
          maritalStatus: 'SINGLE',
          children: []
        },
        beneficiaries: [
          { id: 'b1', name: 'Kevin Fernandes', relation: 'Friend' }
        ]
      };
    }

    it('IT-EVAL-01: Clean eligible MVP draft payload evaluates successfully with verified calculation double (HTTP 200, canGenerateWill: true, isExecutionReady: true)', async () => {
      const cleanWill = createCleanEligibleWill();
      const evalDb = createMockFirestore({
        wills: { [defaultWillId]: cleanWill },
        orders: {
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
        }
      });
      const evalHandler = createEvaluateLegalHandler({
        db: evalDb,
        verifyAuth: async () => ({ uid: defaultUserId })
      });
      const { req, res } = createMockReqRes('POST', {}, {
        willId: defaultWillId,
        orderId: defaultOrderId,
        saveBeforeEvaluate: true,
        willData: cleanWill
      }, { uid: defaultUserId });

      const calcModule = await import('../../js/legal/inheritanceCalculator.js');
      const realCalc = calcModule.calculateGoaInheritance;
      const calcSpy = vi.spyOn(calcModule, 'calculateGoaInheritance').mockImplementation((willData) => {
        const result = realCalc(willData);
        return {
          ...result,
          matrimonialDetermination: TEST_DOUBLE_MATRIMONIAL_DETERMINATION
        };
      });

      try {
        await evalHandler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.canGenerateWill).toBe(true);
        expect(res.body.audit.isExecutionReady).toBe(true);
        expect(res.body.audit.blockers).toEqual([]);
      } finally {
        calcSpy.mockRestore();
      }
    });

    it('IT-EVAL-01-FAIL-CLOSED: Unmocked production evaluate-legal endpoint fails closed when server matrimonial determination is absent', async () => {
      const cleanWill = createCleanEligibleWill();
      const evalDb = createMockFirestore({
        wills: { [defaultWillId]: cleanWill }
      });
      const evalHandler = createEvaluateLegalHandler({
        db: evalDb,
        verifyAuth: async () => ({ uid: defaultUserId })
      });
      const { req, res } = createMockReqRes('POST', {}, {
        willId: defaultWillId,
        saveBeforeEvaluate: true,
        willData: cleanWill
      }, { uid: defaultUserId });

      // Live unmocked endpoint call: real calculateGoaInheritance produces no matrimonialDetermination
      await evalHandler(req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.canGenerateWill).toBe(false);
      expect(res.body.audit.isExecutionReady).toBe(false);
      expect(res.body.audit.blockers.some(b => (b.code || b) === 'ERR_MATRIMONIAL_DETERMINATION_MISSING')).toBe(true);
    });

    it('IT-EVAL-02: Immovable asset missing SRO is rejected fail-closed (HTTP 200, canGenerateWill: false, isExecutionReady: false, ERR_INCOMPLETE_TITLE_PARTICULARS)', async () => {
      const invalidWill = createCleanEligibleWill();
      invalidWill.assets = [
        {
          id: 'asset_flat_01',
          type: 'Property / Land',
          ownershipPercentage: 100,
          desc: 'Flat 402, Borda Heights',
          value: 6000000,
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-1234/2015',
          registrationDate: '2015-08-20',
          surveyNo: '45/2-A',
          details: {
            titleDocType: 'REGISTERED_SALE_DEED',
            registrationNumber: 'SAL-1234/2015',
            // Missing subRegistrarOffice
            registrationDate: '2015-08-20',
            surveyNo: '45/2-A'
          },
          allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
        }
      ];
      const evalDb = createMockFirestore({ wills: { [defaultWillId]: invalidWill } });
      const evalHandler = createEvaluateLegalHandler({
        db: evalDb,
        verifyAuth: async () => ({ uid: defaultUserId })
      });
      const { req, res } = createMockReqRes('POST', {}, {
        willId: defaultWillId,
        saveBeforeEvaluate: true,
        willData: invalidWill
      }, { uid: defaultUserId });

      const calcModule = await import('../../js/legal/inheritanceCalculator.js');
      const realCalc = calcModule.calculateGoaInheritance;
      const calcSpy = vi.spyOn(calcModule, 'calculateGoaInheritance').mockImplementation((willData) => {
        const result = realCalc(willData);
        return {
          ...result,
          matrimonialDetermination: TEST_DOUBLE_MATRIMONIAL_DETERMINATION
        };
      });

      try {
        await evalHandler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.canGenerateWill).toBe(false);
        expect(res.body.audit.isExecutionReady).toBe(false);
        expect(res.body.audit.blockers.some(b => (b.code || b) === 'ERR_INCOMPLETE_TITLE_PARTICULARS')).toBe(true);
      } finally {
        calcSpy.mockRestore();
      }
    });

    it('IT-EVAL-03: Positive Section 97 collations declared is rejected for MVP (HTTP 200, canGenerateWill: false, isExecutionReady: false, ERR_POSITIVE_COLLATIONS_BLOCKED)', async () => {
      const willWithCollations = {
        ...createVerifiedGoaWillFixture(),
        personal: {
          ...defaultWill.personal,
          maritalStatus: 'SINGLE'
        },
        familyStructure: {
          maritalStatus: 'SINGLE',
          children: []
        },
        beneficiaries: [
          { id: 'b1', name: 'Kevin Fernandes', relation: 'Friend' }
        ],
        hasNoCollationsDeclared: false,
        collations: [
          {
            collationId: 'col_1',
            beneficiaryId: 'b1',
            entryType: 'EXPENSE_ADVANCEMENT',
            expenseCategory: 'SETTLEMENT_IN_LIFE',
            amount: 50000,
            currency: 'INR',
            incurredDate: '2020-01-01',
            description: 'Advancement of land'
          }
        ]
      };

      const evalDb = createMockFirestore({ wills: { [defaultWillId]: willWithCollations } });
      const evalHandler = createEvaluateLegalHandler({
        db: evalDb,
        verifyAuth: async () => ({ uid: defaultUserId })
      });
      const { req, res } = createMockReqRes('POST', {}, {
        willId: defaultWillId,
        saveBeforeEvaluate: true,
        willData: willWithCollations
      }, { uid: defaultUserId });

      await evalHandler(req, res);
      console.log('IT-EVAL-01 AUDIT:', JSON.stringify(res.body.audit));
      console.log('IT-EVAL-01 CALC:', JSON.stringify(res.body.inheritanceCalculation ? { status: res.body.inheritanceCalculation.status, blockers: res.body.inheritanceCalculation.blockers } : null));
      expect(res.statusCode).toBe(200);
      expect(res.body.canGenerateWill).toBe(false);
      expect(res.body.audit.isExecutionReady).toBe(false);
      expect(res.body.audit.blockers.some(b => (b.code || b) === 'ERR_POSITIVE_COLLATIONS_BLOCKED')).toBe(true);
    });

    it('IT-EVAL-04: Positive Section 89 lifetime gifts declared is rejected for MVP (HTTP 200, canGenerateWill: false, isExecutionReady: false, ERR_LIFETIME_GIFTS_BLOCKED)', async () => {
      const willWithGifts = createVerifiedGoaWillFixture();
      willWithGifts.hasNoLifetimeGiftsDeclared = false;
      willWithGifts.lifetimeGifts = [{ id: 'gift_1', desc: 'Charitable lifetime gift', amount: 200000 }];

      const evalDb = createMockFirestore({ wills: { [defaultWillId]: willWithGifts } });
      const evalHandler = createEvaluateLegalHandler({
        db: evalDb,
        verifyAuth: async () => ({ uid: defaultUserId })
      });
      const { req, res } = createMockReqRes('POST', {}, {
        willId: defaultWillId,
        saveBeforeEvaluate: true,
        willData: willWithGifts
      }, { uid: defaultUserId });

      await evalHandler(req, res);
      console.log('IT-EVAL-01 RES BODY:', JSON.stringify(res.body));
      expect(res.statusCode).toBe(200);
      expect(res.body.canGenerateWill).toBe(false);
      expect(res.body.audit.isExecutionReady).toBe(false);
      expect(res.body.audit.blockers.some(b => (b.code || b) === 'ERR_LIFETIME_GIFTS_BLOCKED')).toBe(true);
    });

    it('IT-EVAL-05: Client injection of fake itemizedAssets in req.body is ignored in favor of server calculation', async () => {
      const cleanWill = createVerifiedGoaWillFixture();
      const evalDb = createMockFirestore({ wills: { [defaultWillId]: cleanWill } });
      const evalHandler = createEvaluateLegalHandler({
        db: evalDb,
        verifyAuth: async () => ({ uid: defaultUserId })
      });
      const spoofedBody = {
        willId: defaultWillId,
        saveBeforeEvaluate: true,
        willData: {
          ...cleanWill,
          itemizedAssets: [
            {
              id: 'spoofed_asset_99',
              desc: 'Spoofed Fake Asset',
              grossValue: 999999999,
              testatorPercentage: 100
            }
          ]
        }
      };
      const { req, res } = createMockReqRes('POST', {}, spoofedBody, { uid: defaultUserId });

      await evalHandler(req, res);
      console.log('IT-EVAL-01 RES BODY:', JSON.stringify(res.body));
      expect(res.statusCode).toBe(200);
      // Authoritative calculation produced by server does NOT contain spoofed asset
      const serverCalc = res.body.inheritanceCalculation;
      expect(serverCalc).toBeDefined();
      if (serverCalc && serverCalc.itemizedAssets) {
        expect(serverCalc.itemizedAssets.some(a => a.id === 'spoofed_asset_99')).toBe(false);
      }
    });

    it('IT-EVAL-06: Draft preview requested (purpose: DRAFT_PREVIEW) sets isProvisional: true, canGenerateWill: false, ERR_DRAFT_PREVIEW_CANNOT_BE_ISSUED', async () => {
      const cleanWill = createVerifiedGoaWillFixture();
      const evalDb = createMockFirestore({ wills: { [defaultWillId]: cleanWill } });
      const evalHandler = createEvaluateLegalHandler({
        db: evalDb,
        verifyAuth: async () => ({ uid: defaultUserId })
      });
      const { req, res } = createMockReqRes('POST', {}, {
        willId: defaultWillId,
        purpose: 'DRAFT_PREVIEW',
        willData: cleanWill
      }, { uid: defaultUserId });

      await evalHandler(req, res);
      console.log('IT-EVAL-01 RES BODY:', JSON.stringify(res.body));
      expect(res.statusCode).toBe(200);
      expect(res.body.canGenerateWill).toBe(false);
      expect(res.body.isProvisional).toBe(true);
      expect(res.body.audit.isExecutionReady).toBe(false);
      expect(res.body.audit.blockers.some(b => (b.code || b) === 'ERR_DRAFT_PREVIEW_CANNOT_BE_ISSUED')).toBe(true);
    });

    it('IT-EVAL-07: Malformed request body (collations: bad-string) is rejected with schema validation error', async () => {
      const cleanWill = createVerifiedGoaWillFixture();
      const evalDb = createMockFirestore({ wills: { [defaultWillId]: cleanWill } });
      const evalHandler = createEvaluateLegalHandler({
        db: evalDb,
        verifyAuth: async () => ({ uid: defaultUserId })
      });
      const { req, res } = createMockReqRes('POST', {}, {
        willId: defaultWillId,
        willData: {
          ...cleanWill,
          collations: 'bad-string-not-array'
        }
      }, { uid: defaultUserId });

      await evalHandler(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.blockerCode).toBe('ERR_INVALID_WILL_DATA');
    });

    // ── LAYER 3: PDF GENERATION END-TO-END TESTS (IT-PDF-01..06) ──
    it('IT-PDF-01: Clean evaluation record in DB issues %PDF- buffer and atomically consumes JTI token', async () => {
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
      expect(res.headers['Content-Type']).toBe('application/pdf');
      expect(res.pdfBuffer).toBeInstanceOf(Buffer);
      expect(res.pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // JTI token consumed
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey) || db._store.issuances.has(jti)).toBe(true);
    });

    it('IT-PDF-02: Evaluation in DB with incomplete immovable title fails execution readiness without consuming JTI', async () => {
      const invalidWill = JSON.parse(JSON.stringify(defaultWill));
      invalidWill.assets[0].details.subRegistrarOffice = '';
      invalidWill.assets[0].subRegistrarOffice = '';
      const invalidSnapshot = canonicalizeWillSnapshot(invalidWill);
      const invalidHash = crypto.createHash('sha256').update(invalidSnapshot, 'utf8').digest('hex');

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
            jurisdictionStatus: 'GOA_APPLICABLE',
            orderId: defaultOrderId,
            audit: { isExecutionReady: true, blockers: [] },
            inheritanceCalculation: {
              status: 'COMPLIANT',
              mathematicalStatus: 'COMPLIANT',
              matrimonialDetermination: TEST_DOUBLE_MATRIMONIAL_DETERMINATION,
              legitimeDescription: 'descendants',
              statutoryLegitimeValue: 3000000,
              statutoryDisposableQuota: 3000000,
              section89ComputationBase: 6000000,
              itemizedAssets: [
                {
                  id: 'asset_flat_01',
                  desc: 'Flat 402, Borda Heights',
                  grossValue: 6000000,
                  testatorPercentage: 100,
                  testatorValue: 6000000,
                  legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
                  restrictions: []
                }
              ]
            }
          }
        }
      });

      const token = await issueTestToken(db, { snapshotHash: invalidHash });
      const jti = token.claims.jti;
      const { req, res } = createMockReqRes('POST', {}, {
        orderId: defaultOrderId,
        willId: defaultWillId,
        snapshotHash: invalidHash,
        pdfIssuanceToken: token
      }, { uid: defaultUserId });

      const handler = generatePdfHandler.createGeneratePdfHandler({
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: defaultUserId }),
        generatePdf: async () => createMockValidPdfDoc()
      });

      await handler(req, res);

      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_EXECUTION_READINESS_FAILED');
      expect(res.body.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');

      // JTI NOT consumed
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey) || db._store.issuances.has(jti)).toBe(false);
    });

    it('IT-PDF-03: Evaluation in DB with positive collations fails execution readiness without consuming JTI', async () => {
      const willWithCol = JSON.parse(JSON.stringify(defaultWill));
      willWithCol.hasNoCollationsDeclared = false;
      willWithCol.collations = [{ id: 'col1', desc: 'Gift of land', amount: 100000 }];
      const snap = canonicalizeWillSnapshot(willWithCol);
      const hash = crypto.createHash('sha256').update(snap, 'utf8').digest('hex');

      const db = createMockFirestore({
        wills: { [defaultWillId]: willWithCol },
        evaluations: {
          [defaultEvalId]: {
            evaluationId: defaultEvalId,
            userId: defaultUserId,
            willId: defaultWillId,
            snapshotHash: hash,
            isProvisional: false,
            canGenerateWill: true,
            jurisdictionStatus: 'GOA_APPLICABLE',
            orderId: defaultOrderId,
            audit: { isExecutionReady: true, blockers: [] },
            inheritanceCalculation: {
              status: 'COMPLIANT',
              mathematicalStatus: 'COMPLIANT',
              legitimeDescription: 'descendants',
              statutoryLegitimeValue: 3000000,
              statutoryDisposableQuota: 3000000,
              section89ComputationBase: 6000000,
              itemizedAssets: [
                {
                  id: 'asset_flat_01',
                  desc: 'Flat 402, Borda Heights',
                  grossValue: 6000000,
                  testatorPercentage: 100,
                  testatorValue: 6000000,
                  legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
                  restrictions: []
                }
              ]
            }
          }
        }
      });

      const token = await issueTestToken(db, { snapshotHash: hash });
      const jti = token.claims.jti;
      const { req, res } = createMockReqRes('POST', {}, {
        orderId: defaultOrderId,
        willId: defaultWillId,
        snapshotHash: hash,
        pdfIssuanceToken: token
      }, { uid: defaultUserId });

      const handler = generatePdfHandler.createGeneratePdfHandler({
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: defaultUserId }),
        generatePdf: async () => createMockValidPdfDoc()
      });

      await handler(req, res);

      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_EXECUTION_READINESS_FAILED');
      expect(res.body.subCode).toBe('ERR_POSITIVE_COLLATIONS_BLOCKED');

      // JTI NOT consumed
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey) || db._store.issuances.has(jti)).toBe(false);
    });

    it('IT-PDF-04: Evaluation in DB with positive lifetime gifts fails execution readiness without consuming JTI', async () => {
      const willWithGift = JSON.parse(JSON.stringify(defaultWill));
      willWithGift.hasNoLifetimeGiftsDeclared = false;
      willWithGift.lifetimeGifts = [{ id: 'gift1', desc: 'Charity', amount: 50000 }];
      const snap = canonicalizeWillSnapshot(willWithGift);
      const hash = crypto.createHash('sha256').update(snap, 'utf8').digest('hex');

      const db = createMockFirestore({
        wills: { [defaultWillId]: willWithGift },
        evaluations: {
          [defaultEvalId]: {
            evaluationId: defaultEvalId,
            userId: defaultUserId,
            willId: defaultWillId,
            snapshotHash: hash,
            isProvisional: false,
            canGenerateWill: true,
            jurisdictionStatus: 'GOA_APPLICABLE',
            orderId: defaultOrderId,
            audit: { isExecutionReady: true, blockers: [] },
            inheritanceCalculation: {
              status: 'COMPLIANT',
              mathematicalStatus: 'COMPLIANT',
              legitimeDescription: 'descendants',
              statutoryLegitimeValue: 3000000,
              statutoryDisposableQuota: 3000000,
              section89ComputationBase: 6000000,
              itemizedAssets: [
                {
                  id: 'asset_flat_01',
                  desc: 'Flat 402, Borda Heights',
                  grossValue: 6000000,
                  testatorPercentage: 100,
                  testatorValue: 6000000,
                  legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
                  restrictions: []
                }
              ]
            }
          }
        }
      });

      const token = await issueTestToken(db, { snapshotHash: hash });
      const jti = token.claims.jti;
      const { req, res } = createMockReqRes('POST', {}, {
        orderId: defaultOrderId,
        willId: defaultWillId,
        snapshotHash: hash,
        pdfIssuanceToken: token
      }, { uid: defaultUserId });

      const handler = generatePdfHandler.createGeneratePdfHandler({
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: defaultUserId }),
        generatePdf: async () => createMockValidPdfDoc()
      });

      await handler(req, res);

      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_EXECUTION_READINESS_FAILED');
      expect(res.body.subCode).toBe('ERR_LIFETIME_GIFTS_BLOCKED');

      // JTI NOT consumed
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey) || db._store.issuances.has(jti)).toBe(false);
    });

    it('IT-PDF-05: Client body spoof audit.isExecutionReady = true against failed DB record is rejected without consuming JTI', async () => {
      const db = createMockFirestore({
        evaluations: {
          [defaultEvalId]: {
            evaluationId: defaultEvalId,
            userId: defaultUserId,
            willId: defaultWillId,
            snapshotHash: defaultSnapshotHash,
            isProvisional: false,
            canGenerateWill: false, // Blocked in DB!
            jurisdictionStatus: 'GOA_APPLICABLE',
            orderId: defaultOrderId,
            audit: { isExecutionReady: false, blockers: [{ code: 'ERR_BLOCKED' }] },
            inheritanceCalculation: {
              status: 'COMPLIANT',
              mathematicalStatus: 'COMPLIANT',
              legitimeDescription: 'descendants',
              statutoryLegitimeValue: 3000000,
              statutoryDisposableQuota: 3000000,
              section89ComputationBase: 6000000,
              itemizedAssets: [
                {
                  id: 'asset_flat_01',
                  desc: 'Flat 402, Borda Heights',
                  grossValue: 6000000,
                  testatorPercentage: 100,
                  testatorValue: 6000000,
                  legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
                  restrictions: []
                }
              ]
            }
          }
        }
      });

      const token = await issueTestToken(db, { canGenerateWill: true });
      const jti = token.claims.jti;
      const { req, res } = createMockReqRes('POST', {}, {
        orderId: defaultOrderId,
        willId: defaultWillId,
        snapshotHash: defaultSnapshotHash,
        pdfIssuanceToken: token,
        audit: { isExecutionReady: true, blockers: [] } // Client attempt to spoof!
      }, { uid: defaultUserId });

      const handler = generatePdfHandler.createGeneratePdfHandler({
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: defaultUserId }),
        generatePdf: async () => createMockValidPdfDoc()
      });

      await handler(req, res);

      expect(res.statusCode).toBe(403);
      // Server reads DB record; ignores client spoof
      expect(['ERR_EVALUATION_CANNOT_GENERATE', 'ERR_EXECUTION_READINESS_FAILED']).toContain(res.body.code);

      // JTI NOT consumed
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey) || db._store.issuances.has(jti)).toBe(false);
    });

    it('IT-PDF-06: Evaluation in DB created under purpose DRAFT_PREVIEW is rejected without consuming JTI', async () => {
      const db = createMockFirestore({
        evaluations: {
          [defaultEvalId]: {
            evaluationId: defaultEvalId,
            userId: defaultUserId,
            willId: defaultWillId,
            snapshotHash: defaultSnapshotHash,
            isProvisional: true, // Created under DRAFT_PREVIEW!
            purpose: 'DRAFT_PREVIEW',
            canGenerateWill: false,
            jurisdictionStatus: 'GOA_APPLICABLE',
            orderId: defaultOrderId,
            audit: { isExecutionReady: false, blockers: [] },
            inheritanceCalculation: {
              status: 'COMPLIANT',
              mathematicalStatus: 'COMPLIANT',
              legitimeDescription: 'descendants',
              statutoryLegitimeValue: 3000000,
              statutoryDisposableQuota: 3000000,
              section89ComputationBase: 6000000,
              itemizedAssets: [
                {
                  id: 'asset_flat_01',
                  desc: 'Flat 402, Borda Heights',
                  grossValue: 6000000,
                  testatorPercentage: 100,
                  testatorValue: 6000000,
                  legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
                  restrictions: []
                }
              ]
            }
          }
        }
      });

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

      expect(res.statusCode).toBe(403);
      expect(['ERR_EXECUTION_READINESS_FAILED', 'ERR_EVALUATION_PROVISIONAL', 'ERR_EVALUATION_CANNOT_GENERATE']).toContain(res.body.code);

      // JTI NOT consumed
      const compositeJtiKey = `${defaultWillId}_${jti}`;
      expect(db._store.issuances.has(compositeJtiKey) || db._store.issuances.has(jti)).toBe(false);
    });

    it('IT-PDF-07: Genuine Non-Goa signed Ed25519 Gate B end-to-end flow: evaluates, generates real English binary PDF, consumes JTI atomically, blocks replay, and fails closed on revocation', async () => {
      const {
        buildApprovalClaims,
        deterministicCanonicalJson,
        computeRendererSha256
      } = releaseApprovalValidator;

      const roiUid = 'usr_roi_gateb_e2e';
      const roiWillId = 'will_roi_gateb_e2e';
      const roiOrderId = 'SW_ORDER_ROI_GATEB_01';
      const approvalId = 'rel_wp4_optA_e2e_001';
      const keyId = 'gov_key_wp4_optA_1';

      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
      const rendererSha256 = computeRendererSha256();
      const baseApprovalDoc = {
        approvalId,
        approvedByLegal: true,
        approvedByProduct: true,
        keyAlgorithm: 'Ed25519',
        keyId,
        legalSignOff: {
          approved: true,
          approverUid: 'legal_counsel_wp4',
          approverName: 'Adv. Meera Rao',
          barEnrollmentNumber: 'MH/1234/2012',
          writtenOpinionRef: 'OP-WP4-2026-01',
          writtenOpinionSha256: 'a'.repeat(64),
          approvedAt: '2026-01-01T00:00:00.000Z'
        },
        permittedRegimes: ['HINDU'],
        productSignOff: {
          approved: true,
          approverUid: 'product_owner_wp4',
          approverName: 'Rohan Sharma',
          approverRole: 'PRODUCT_OWNER',
          releaseChecklistRef: 'CHK-WP4-2026-01',
          releaseChecklistSha256: 'b'.repeat(64),
          approvedAt: '2026-01-01T00:00:00.000Z'
        },
        rendererModule: 'js/services/pdfEnglish.js',
        rendererSha256,
        scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
        status: 'ACTIVE',
        validFrom: '2025-01-01T00:00:00.000Z',
        validUntil: '2028-12-31T23:59:59.000Z'
      };
      const approvalCanonical = deterministicCanonicalJson(buildApprovalClaims(baseApprovalDoc));
      const signature = crypto.sign(null, Buffer.from(approvalCanonical, 'utf8'), privateKey).toString('hex');
      const approvalDoc = { ...baseApprovalDoc, signature };
      const releaseEnv = {
        SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
        SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
        SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
        SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKeyPem,
        SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_counsel_wp4',
        SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
        SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_owner_wp4',
        SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
      };

      const parentsRoiEvidence = createTrustedServerEvidenceFixture({
        userId: roiUid,
        willId: roiWillId,
        documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
        documentRef: 'ROI-DOM-MH-2026',
        issuingAuthority: 'Tahsildar Pune',
        issueDate: '2020-01-10',
        verifiedParties: 'Parents Narasimha Rao & Lakshmi Rao',
        claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
        statutoryFactEstablished: true,
        statutoryAttestation: {
          attestationId: 'ATT-ROI-MH-02',
          evidenceId: 'ev_roi_mh_02',
          statutoryFact: 'REST_OF_INDIA_DOMICILE'
        }
      });

      const nonGoaWill = {
        userId: roiUid,
        willId: roiWillId,
        personal: {
          fullName: 'Venkatesh Rao',
          dob: '1980-05-14',
          dateOfBirth: '1980-05-14',
          willExecutionDate: '2026-01-15',
          willExecutionPlace: 'Pune, Maharashtra',
          soundMind: true,
          gender: 'Male',
          religion: 'Hindu',
          isSpecialMarriageAct: false,
          pob: 'Pune, Maharashtra',
          placeOfBirth: 'Pune, Maharashtra',
          addressLine1: 'Flat 401, Prabhat Road',
          addressCity: 'Pune',
          addressState: 'Maharashtra',
          addressPincode: '411004',
          motherName: 'Lakshmi Rao',
          fatherName: 'Narasimha Rao',
          occupation: 'Engineer',
          maritalStatus: 'MARRIED',
          parentsPortugueseRegime: false,
          parentsRestOfIndiaGoverned: true,
          parentsRestOfIndiaEvidence: parentsRoiEvidence
        },
        assets: [
          {
            id: 'ast-1',
            type: 'Bank Account / FD',
            desc: 'HDFC Bank Savings Account',
            ownershipPercentage: 100,
            value: 1500000,
            details: { bankName: 'HDFC Bank', last4: '4321' },
            allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
          }
        ],
        beneficiaries: [
          { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse', phone: '9848011122' },
          { id: 'ben-2', name: 'Kiran Rao', relation: 'Son', age: 24 }
        ],
        residuary: {
          allocations: [
            { beneficiaryId: 'ben-1', percentage: 70 },
            { beneficiaryId: 'ben-2', percentage: 30 }
          ]
        },
        debts: [],
        hasNoEnforceableDebtsDeclared: true,
        lifetimeGifts: [],
        hasNoLifetimeGiftsDeclared: true,
        collations: [],
        hasNoCollationsDeclared: true,
        executor: { name: 'Suresh Rao', fullName: 'Suresh Rao', relation: 'Brother', address: 'Pune, Maharashtra' },
        witnesses: [
          { name: 'Witness Alpha', fullName: 'Witness Alpha', address: 'Pune, Maharashtra' },
          { name: 'Witness Beta', fullName: 'Witness Beta', address: 'Mumbai, Maharashtra' }
        ]
      };

      const db = createMockFirestore({
        orders: {
          [roiOrderId]: {
            uid: roiUid,
            willId: roiWillId,
            status: 'PAID',
            currency: 'INR',
            expectedAmount: 299,
            amount: 299,
            amount_paid: 299,
            cashfreeOrderId: roiOrderId,
            cashfreeCustomerId: roiUid,
            paidAt: '2026-11-10T06:00:00.000Z',
            verifiedAt: '2026-11-10T06:00:01.000Z'
          }
        },
        wills: { [roiWillId]: JSON.parse(JSON.stringify(nonGoaWill)) },
        evaluations: {},
        releaseApprovals: { [approvalId]: approvalDoc }
      });

      const releaseGovernanceConfig = { env: releaseEnv };
      const legalEvaluationContext = createTestAuthContext({
        userId: roiUid,
        willId: roiWillId,
        purpose: 'LEGAL_EVALUATION'
      });

      // Step 1: Real server evaluation
      const evalHandler = createEvaluateLegalHandler({
        db,
        verifyAuth: async () => ({ uid: roiUid, email: 'venkatesh@example.com' }),
        releaseGovernanceConfig
      });
      const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
        willId: roiWillId,
        orderId: roiOrderId,
        saveBeforeEvaluate: true,
        willData: nonGoaWill,
        legalEvaluationContext
      }, { uid: roiUid });
      await evalHandler(evalReq, evalRes);

      expect(evalRes.statusCode).toBe(200);
      expect(evalRes.body.canGenerateWill).toBe(true);
      expect(evalRes.body.nonGoaReleaseApproved).toBe(true);
      expect(evalRes.body.jurisdiction.status).toBe('GOA_NOT_APPLICABLE');
      expect(evalRes.body.pdfIssuanceToken).toBeTruthy();

      const { evaluationId, pdfIssuanceToken, snapshotHash } = evalRes.body;
      const jti = pdfIssuanceToken.claims.jti;

      // Step 2: Real /api/generate-pdf with real js/services/pdfEnglish.js (NO renderer mock)
      const pdfHandler = generatePdfHandler.createGeneratePdfHandler({
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: roiUid }),
        releaseGovernanceConfig
      });
      const { req: pdfReq, res: pdfRes } = createMockReqRes('POST', {}, {
        orderId: roiOrderId,
        willId: roiWillId,
        snapshotHash,
        pdfIssuanceToken,
        language: 'en'
      }, { uid: roiUid });
      await pdfHandler(pdfReq, pdfRes);

      expect(pdfRes.statusCode).toBe(200);
      expect(pdfRes.headers['Content-Type']).toBe('application/pdf');
      expect(pdfRes.headers['X-Evaluation-Id']).toBe(evaluationId);
      expect(pdfRes.headers['X-Issuance-JTI']).toBe(jti);
      expect(Buffer.isBuffer(pdfRes.pdfBuffer)).toBe(true);
      expect(pdfRes.pdfBuffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
      expect(pdfRes.pdfBuffer.toString('utf8')).toContain('%%EOF');

      // Single-use JTI and Gate B metadata persisted atomically
      const storedIssuance = db._store.issuances.get(`${roiWillId}_${jti}`) || db._store.issuances.get(jti);
      expect(storedIssuance).toBeDefined();
      expect(storedIssuance.status).toBe('PDF_AUTHORIZED_AND_ISSUED');
      expect(storedIssuance.releaseApprovalId).toBe(approvalId);

      // Step 3: Replay with identical token/JTI fails closed
      const { req: replayReq, res: replayRes } = createMockReqRes('POST', {}, {
        orderId: roiOrderId,
        willId: roiWillId,
        snapshotHash,
        pdfIssuanceToken,
        language: 'en'
      }, { uid: roiUid });
      await pdfHandler(replayReq, replayRes);
      expect(replayRes.statusCode).toBe(409);
      expect(replayRes.body.code).toBe('ERR_TOKEN_ALREADY_CONSUMED');

      // Step 4: Fresh token fails closed if Gate B approval is revoked in Firestore before issuance
      const { req: evalReq2, res: evalRes2 } = createMockReqRes('POST', {}, {
        willId: roiWillId,
        orderId: roiOrderId,
        saveBeforeEvaluate: true,
        willData: nonGoaWill,
        legalEvaluationContext
      }, { uid: roiUid });
      await evalHandler(evalReq2, evalRes2);
      expect(evalRes2.statusCode).toBe(200);
      expect(evalRes2.body.pdfIssuanceToken).toBeTruthy();

      const freshToken = evalRes2.body.pdfIssuanceToken;
      const freshJti = freshToken.claims.jti;
      db._store.releaseRevocations.set(approvalId, { approvalId, revoked: true, reason: 'Post-release hold' });

      const { req: revokedReq, res: revokedRes } = createMockReqRes('POST', {}, {
        orderId: roiOrderId,
        willId: roiWillId,
        snapshotHash: evalRes2.body.snapshotHash,
        pdfIssuanceToken: freshToken,
        language: 'en'
      }, { uid: roiUid });
      await pdfHandler(revokedReq, revokedRes);

      expect(revokedRes.statusCode).toBe(403);
      expect(revokedRes.body.code).toBe('ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
      expect(revokedRes.pdfBuffer).toBeNull();
      expect(db._store.issuances.has(`${roiWillId}_${freshJti}`) || db._store.issuances.has(freshJti)).toBe(false);
    });

    it('IT-PDF-08: Non-Goa minor-bequest trustee flow: blocks missing/placeholder/invalid trustee, persists and generates PDF with express trustee, and deletes wills/{id}.trustees on clear', async () => {
      const {
        buildApprovalClaims,
        deterministicCanonicalJson,
        computeRendererSha256
      } = releaseApprovalValidator;

      const minorUid = 'usr_roi_minor_blocked';
      const minorWillId = 'will_roi_minor_blocked';
      const minorOrderId = 'SW_ORDER_ROI_MINOR_01';
      const approvalId = 'rel_wp4_rev2_minor_001';
      const keyId = 'gov_key_wp4_rev2_1';

      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
      const rendererSha256 = computeRendererSha256();
      const baseApprovalDoc = {
        approvalId,
        approvedByLegal: true,
        approvedByProduct: true,
        keyAlgorithm: 'Ed25519',
        keyId,
        legalSignOff: {
          approved: true,
          approverUid: 'legal_counsel_wp4',
          approverName: 'Adv. Meera Rao',
          barEnrollmentNumber: 'MH/1234/2012',
          writtenOpinionRef: 'OP-WP4-2026-01',
          writtenOpinionSha256: 'a'.repeat(64),
          approvedAt: '2026-01-01T00:00:00.000Z'
        },
        permittedRegimes: ['HINDU'],
        productSignOff: {
          approved: true,
          approverUid: 'product_owner_wp4',
          approverName: 'Rohan Sharma',
          approverRole: 'PRODUCT_OWNER',
          releaseChecklistRef: 'CHK-WP4-2026-01',
          releaseChecklistSha256: 'b'.repeat(64),
          approvedAt: '2026-01-01T00:00:00.000Z'
        },
        rendererModule: 'js/services/pdfEnglish.js',
        rendererSha256,
        scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
        status: 'ACTIVE',
        validFrom: '2025-01-01T00:00:00.000Z',
        validUntil: '2028-12-31T23:59:59.000Z'
      };
      const approvalCanonical = deterministicCanonicalJson(buildApprovalClaims(baseApprovalDoc));
      const signature = crypto.sign(null, Buffer.from(approvalCanonical, 'utf8'), privateKey).toString('hex');
      const releaseEnv = {
        SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
        SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
        SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
        SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKeyPem,
        SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_counsel_wp4',
        SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
        SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_owner_wp4',
        SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
      };

      const parentsRoiEvidence = createTrustedServerEvidenceFixture({
        userId: minorUid,
        willId: minorWillId,
        documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
        documentRef: 'ROI-DOM-MH-2026',
        issuingAuthority: 'Tahsildar Pune',
        issueDate: '2020-01-10',
        verifiedParties: 'Parents Narasimha Rao & Lakshmi Rao',
        claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
        statutoryFactEstablished: true,
        statutoryAttestation: {
          attestationId: 'ATT-ROI-MINOR-01',
          evidenceId: 'ev_roi_minor_01',
          statutoryFact: 'REST_OF_INDIA_DOMICILE'
        }
      });

      const baseMinorWill = {
        userId: minorUid,
        willId: minorWillId,
        personal: {
          fullName: 'Venkatesh Rao',
          dob: '1980-05-14',
          dateOfBirth: '1980-05-14',
          willExecutionDate: '2026-01-15',
          willExecutionPlace: 'Pune, Maharashtra',
          soundMind: true,
          gender: 'Male',
          religion: 'Hindu',
          isSpecialMarriageAct: false,
          pob: 'Pune, Maharashtra',
          placeOfBirth: 'Pune, Maharashtra',
          addressLine1: 'Flat 401, Prabhat Road',
          addressCity: 'Pune',
          addressState: 'Maharashtra',
          addressPincode: '411004',
          motherName: 'Lakshmi Rao',
          fatherName: 'Narasimha Rao',
          occupation: 'Engineer',
          maritalStatus: 'MARRIED',
          parentsPortugueseRegime: false,
          parentsRestOfIndiaGoverned: true,
          parentsRestOfIndiaEvidence: parentsRoiEvidence
        },
        assets: [
          {
            id: 'ast-1',
            type: 'Bank Account / FD',
            desc: 'HDFC Bank Savings Account',
            ownershipPercentage: 100,
            value: 1500000,
            details: { bankName: 'HDFC Bank', last4: '4321' },
            allocations: [
              { beneficiaryId: 'ben-1', percentage: 60 },
              { beneficiaryId: 'ben-2', percentage: 40 }
            ]
          }
        ],
        beneficiaries: [
          { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse', phone: '9848011122' },
          { id: 'ben-2', name: 'Kiran Rao', relation: 'Minor Son (Under 18)', guardian: 'Anita Rao' }
        ],
        residuary: {
          allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
        },
        debts: [],
        hasNoEnforceableDebtsDeclared: true,
        lifetimeGifts: [],
        hasNoLifetimeGiftsDeclared: true,
        collations: [],
        hasNoCollationsDeclared: true,
        executor: { name: 'Suresh Rao', fullName: 'Suresh Rao', relation: 'Brother', address: 'Pune, Maharashtra' },
        witnesses: [
          { name: 'Witness Alpha', fullName: 'Witness Alpha', address: 'Pune, Maharashtra' },
          { name: 'Witness Beta', fullName: 'Witness Beta', address: 'Mumbai, Maharashtra' }
        ]
      };

      const db = createMockFirestore({
        orders: {
          [minorOrderId]: {
            uid: minorUid,
            willId: minorWillId,
            status: 'PAID',
            currency: 'INR',
            expectedAmount: 299,
            amount: 299,
            amount_paid: 299,
            cashfreeOrderId: minorOrderId,
            cashfreeCustomerId: minorUid,
            paidAt: '2026-11-10T06:00:00.000Z',
            verifiedAt: '2026-11-10T06:00:01.000Z'
          }
        },
        wills: { [minorWillId]: JSON.parse(JSON.stringify(baseMinorWill)) },
        evaluations: {},
        releaseApprovals: { [approvalId]: { ...baseApprovalDoc, signature } }
      });

      const releaseGovernanceConfig = { env: releaseEnv };
      const evalHandler = createEvaluateLegalHandler({
        db,
        verifyAuth: async () => ({ uid: minorUid, email: 'venkatesh@example.com' }),
        releaseGovernanceConfig
      });
      const pdfHandler = generatePdfHandler.createGeneratePdfHandler({
        db,
        skipRateLimit: true,
        verifyAuth: async () => ({ uid: minorUid }),
        releaseGovernanceConfig
      });

      // Step 1 (Negative): Minor bequest WITHOUT trustees fails closed even when guardian is set
      const { req: evalReqNoTrustee, res: evalResNoTrustee } = createMockReqRes('POST', {}, {
        willId: minorWillId,
        orderId: minorOrderId,
        saveBeforeEvaluate: true,
        willData: baseMinorWill,
        legalEvaluationContext: createTestAuthContext({ userId: minorUid, willId: minorWillId, purpose: 'LEGAL_EVALUATION' })
      }, { uid: minorUid });
      await evalHandler(evalReqNoTrustee, evalResNoTrustee);

      expect(evalResNoTrustee.statusCode).toBe(200);
      expect(evalResNoTrustee.body.canGenerateWill).toBe(false);
      expect(evalResNoTrustee.body.blockerCode).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
      expect(evalResNoTrustee.body.pdfIssuanceToken).toBeNull();
      expect(evalResNoTrustee.body.audit.isExecutionReady).toBe(false);

      // Step 2 (Bypass guard): Forged evaluation against no-trustee persisted will fails in /api/generate-pdf without consuming JTI
      const savedNoTrusteeWill = db._store.wills.get(minorWillId);
      expect(savedNoTrusteeWill.trustees).toBeUndefined();
      const noTrusteeHash = crypto.createHash('sha256').update(canonicalizeWillSnapshot(savedNoTrusteeWill), 'utf8').digest('hex');
      const forgedEvalId = 'eval_forged_minor_bypass_01';
      const forgedToken = await issuePdfIssuanceToken({
        auth: { uid: minorUid },
        willId: minorWillId,
        orderId: minorOrderId,
        db,
        snapshotHash: noTrusteeHash,
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        canGenerateWill: true,
        evaluationId: forgedEvalId
      });
      db._store.evaluations.set(forgedEvalId, {
        evaluationId: forgedEvalId,
        userId: minorUid,
        willId: minorWillId,
        orderId: minorOrderId,
        snapshotHash: noTrusteeHash,
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        personalLaw: evalResNoTrustee.body.personalLaw,
        canGenerateWill: true,
        isProvisional: false,
        audit: { isExecutionReady: true, blockers: [] }
      });

      const { req: pdfReqFail, res: pdfResFail } = createMockReqRes('POST', {}, {
        orderId: minorOrderId,
        willId: minorWillId,
        snapshotHash: noTrusteeHash,
        pdfIssuanceToken: forgedToken,
        language: 'en'
      }, { uid: minorUid });
      await pdfHandler(pdfReqFail, pdfResFail);

      expect(pdfResFail.statusCode).toBe(403);
      expect(pdfResFail.body.code).toBe('ERR_EXECUTION_READINESS_FAILED');
      expect(pdfResFail.body.subCode).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
      expect(pdfResFail.pdfBuffer).toBeNull();
      const jti = forgedToken.claims.jti;
      expect(db._store.issuances.has(`${minorWillId}_${jti}`) || db._store.issuances.has(jti)).toBe(false);

      // Step 3 (Positive E2E): Express Primary + Alternate Testamentary Trustee persists, passes evaluation, and emits PDF
      const willWithTrustees = {
        ...baseMinorWill,
        trustees: { primaryName: 'Adv. Priya Rao', alternateName: 'Karthik Rao' }
      };
      const { req: evalReqOk, res: evalResOk } = createMockReqRes('POST', {}, {
        willId: minorWillId,
        orderId: minorOrderId,
        saveBeforeEvaluate: true,
        willData: willWithTrustees,
        legalEvaluationContext: createTestAuthContext({ userId: minorUid, willId: minorWillId, purpose: 'LEGAL_EVALUATION' })
      }, { uid: minorUid });
      await evalHandler(evalReqOk, evalResOk);

      expect(evalResOk.statusCode).toBe(200);
      expect(evalResOk.body.canGenerateWill).toBe(true);
      expect(evalResOk.body.pdfIssuanceToken).toBeTruthy();
      expect(db._store.wills.get(minorWillId).trustees).toEqual({
        primaryName: 'Adv. Priya Rao',
        alternateName: 'Karthik Rao'
      });

      const { req: pdfReqOk, res: pdfResOk } = createMockReqRes('POST', {}, {
        orderId: minorOrderId,
        willId: minorWillId,
        snapshotHash: evalResOk.body.snapshotHash,
        pdfIssuanceToken: evalResOk.body.pdfIssuanceToken,
        language: 'en'
      }, { uid: minorUid });
      await pdfHandler(pdfReqOk, pdfResOk);

      expect(pdfResOk.statusCode).toBe(200);
      expect(pdfResOk.pdfBuffer).toBeTruthy();
      expect(pdfResOk.pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(pdfResOk.pdfBuffer.toString('ascii')).toContain('%%EOF');
      const emittedPdfText = extractPdfStreamText(pdfResOk.pdfBuffer);
      expect(emittedPdfText).toContain('Adv. Priya Rao');
      expect(emittedPdfText).toContain('Karthik Rao');

      // Step 3b (Partial clear via deep-merge): clearing ONLY alternateName removes trustees.alternateName
      const { req: evalReqOnlyPrimary, res: evalResOnlyPrimary } = createMockReqRes('POST', {}, {
        willId: minorWillId,
        orderId: minorOrderId,
        saveBeforeEvaluate: true,
        willData: { ...baseMinorWill, trustees: { primaryName: 'Adv. Priya Rao', alternateName: '' } },
        legalEvaluationContext: createTestAuthContext({ userId: minorUid, willId: minorWillId, purpose: 'LEGAL_EVALUATION' })
      }, { uid: minorUid });
      await evalHandler(evalReqOnlyPrimary, evalResOnlyPrimary);
      expect(evalResOnlyPrimary.statusCode).toBe(200);
      expect(evalResOnlyPrimary.body.canGenerateWill).toBe(true);
      expect(db._store.wills.get(minorWillId).trustees).toEqual({ primaryName: 'Adv. Priya Rao' });
      expect(Object.prototype.hasOwnProperty.call(db._store.wills.get(minorWillId).trustees, 'alternateName')).toBe(false);

      // Step 3c (Absent trustees key): old open tab omitting trustees preserves stored primaryName
      const { req: evalReqAbsent, res: evalResAbsent } = createMockReqRes('POST', {}, {
        willId: minorWillId,
        orderId: minorOrderId,
        saveBeforeEvaluate: true,
        willData: baseMinorWill,
        legalEvaluationContext: createTestAuthContext({ userId: minorUid, willId: minorWillId, purpose: 'LEGAL_EVALUATION' })
      }, { uid: minorUid });
      await evalHandler(evalReqAbsent, evalResAbsent);
      expect(evalResAbsent.statusCode).toBe(200);
      expect(evalResAbsent.body.canGenerateWill).toBe(true);
      expect(db._store.wills.get(minorWillId).trustees).toEqual({ primaryName: 'Adv. Priya Rao' });

      // Step 4 (Explicit clear -> delete): sending empty trustees deletes wills/{id}.trustees under merge:true and re-blocks minor bequest
      const { req: evalReqClear, res: evalResClear } = createMockReqRes('POST', {}, {
        willId: minorWillId,
        orderId: minorOrderId,
        saveBeforeEvaluate: true,
        willData: { ...baseMinorWill, trustees: { primaryName: '', alternateName: '' } },
        legalEvaluationContext: createTestAuthContext({ userId: minorUid, willId: minorWillId, purpose: 'LEGAL_EVALUATION' })
      }, { uid: minorUid });
      await evalHandler(evalReqClear, evalResClear);

      expect(evalResClear.statusCode).toBe(200);
      expect(evalResClear.body.canGenerateWill).toBe(false);
      expect(evalResClear.body.blockerCode).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
      expect(Object.prototype.hasOwnProperty.call(db._store.wills.get(minorWillId), 'trustees')).toBe(false);
      expect(evalResClear.body.snapshotHash).toBe(noTrusteeHash);

      // Step 5 (Missing residuary fail-closed at /api/generate-pdf): forged eval without residuary consumes 0 JTI
      const noResiduaryWill = JSON.parse(JSON.stringify(willWithTrustees));
      delete noResiduaryWill.residuary;
      db._store.wills.set(minorWillId, noResiduaryWill);
      const noResHash = crypto.createHash('sha256').update(canonicalizeWillSnapshot(noResiduaryWill), 'utf8').digest('hex');
      const noResEvalId = 'eval_forged_no_residuary_01';
      const noResToken = await issuePdfIssuanceToken({
        auth: { uid: minorUid },
        willId: minorWillId,
        orderId: minorOrderId,
        db,
        snapshotHash: noResHash,
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        canGenerateWill: true,
        evaluationId: noResEvalId
      });
      db._store.evaluations.set(noResEvalId, {
        evaluationId: noResEvalId,
        userId: minorUid,
        willId: minorWillId,
        orderId: minorOrderId,
        snapshotHash: noResHash,
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        personalLaw: evalResOk.body.personalLaw,
        canGenerateWill: true,
        isProvisional: false,
        audit: { isExecutionReady: true, blockers: [] }
      });
      const { req: pdfReqNoRes, res: pdfResNoRes } = createMockReqRes('POST', {}, {
        orderId: minorOrderId,
        willId: minorWillId,
        snapshotHash: noResHash,
        pdfIssuanceToken: noResToken,
        language: 'en'
      }, { uid: minorUid });
      await pdfHandler(pdfReqNoRes, pdfResNoRes);
      expect(pdfResNoRes.statusCode).toBe(403);
      expect(pdfResNoRes.body.code).toBe('ERR_EXECUTION_READINESS_FAILED');
      expect(pdfResNoRes.body.subCode).toBe('ERR_RESIDUARY_ALLOCATION_REQUIRED');
      expect(pdfResNoRes.pdfBuffer).toBeNull();
      const noResJti = noResToken.claims.jti;
      expect(db._store.issuances.has(`${minorWillId}_${noResJti}`) || db._store.issuances.has(noResJti)).toBe(false);
    });
  });
});
