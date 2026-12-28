/**
 * SmartWill India — Stage 4 WP4.2-B Authoritative Legal Evaluation & Issuance Binding Tests
 *
 * Verifies:
 * 1. api/evaluate-legal generates an immutable evaluationId and persists the authoritative
 *    calculation record to Firestore subcollection wills/{willId}/evaluations/{evaluationId}.
 * 2. Sequential evaluations produce distinct immutable records without overwriting.
 * 3. Authoritative calculation binds into pdfIssuanceToken (claims.evaluationId).
 * 4. Inofficious breach or statutory blockers prevent token issuance (pdfIssuanceToken === null).
 * 5. Tampered evaluationId or snapshotHash fails cryptographic token verification.
 * 6. Contract symmetry: api/verify-download verifies evaluation document in transaction and
 *    persists evaluationId to wills/{willId}/issuances/{jti}.
 * 7. Replay with matching evaluationId succeeds, mismatched evaluationId is rejected.
 * 8. Blocker 1: Persistence failure in evaluate-legal halts processing, returns HTTP 500
 *    ERR_EVALUATION_PERSISTENCE_FAILED, and produces NO token.
 * 9. Blocker 3: PDF issuance authorization path strictly rejects legacy tokens without evaluationId (HTTP 403).
 * 10. Blocker 2: Missing evaluation document in Firestore is rejected with HTTP 404 ERR_EVALUATION_NOT_FOUND.
 * 11. Blocker 2: Evaluation document with mismatched user/will is rejected with HTTP 403 ERR_EVALUATION_OWNER_MISMATCH.
 * 12. Blocker 2: Evaluation document with mismatched snapshotHash is rejected with HTTP 409 ERR_EVALUATION_SNAPSHOT_MISMATCH.
 * 13. Blocker 2: Evaluation document with canGenerateWill === false is rejected with HTTP 403 ERR_EVALUATION_CANNOT_GENERATE.
 * 14. Blocker 2: Evaluation document with isProvisional === true is rejected with HTTP 403 ERR_EVALUATION_PROVISIONAL.
 * 15. Blocker 2: Evaluation document bound to a different order is rejected with HTTP 403 ERR_EVALUATION_ORDER_MISMATCH.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import { createEvaluateLegalHandler } from '../../api/evaluate-legal.js';
import verifyDownloadHandler from '../../api/verify-download.js';
import middleware from '../../api/_lib/middleware.js';
import {
  verifyCryptographicContextToken,
  issuePdfIssuanceToken
} from '../../functions/evidenceVerificationEngine.cjs';
import { canonicalizeWillSnapshot } from '../../functions/willSnapshotSerializer.cjs';
import releaseApprovalValidator from '../../api/_lib/validation/releaseApprovalValidator.js';
import {
  createTrustedServerEvidenceFixture,
  createAuthenticatedServerContext
} from '../fixtures/testEvidenceFixtures.js';

const {
  buildApprovalClaims,
  deterministicCanonicalJson,
  computeRendererSha256
} = releaseApprovalValidator;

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

function createMockFirestore(initialData = {}, options = {}) {
  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    evaluations: new Map(Object.entries(initialData.evaluations || {})),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    releaseApprovals: new Map(Object.entries(initialData.releaseApprovals || {})),
    releaseRevocations: new Map(Object.entries(initialData.releaseRevocations || {})),
    auditLogs: [],
    _auditLogsMap: new Map()
  };

  const docVersions = new Map();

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
    _docVersions: docVersions,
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
              const vKey = `${colName}:${id}`;
              docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
            }
          },
          set: async (val, opts) => {
            const copy = JSON.parse(JSON.stringify(val));
            if (colName === 'auditLogs') {
              store.auditLogs.push(copy);
              store._auditLogsMap.set(id, copy);
            } else {
              if (!store[colName]) store[colName] = new Map();
              const curr = (opts && opts.merge) ? (store[colName].get(id) || {}) : {};
              store[colName].set(id, { ...curr, ...copy });
              const vKey = `${colName}:${id}`;
              docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
            }
          },
          update: async (val) => {
            const copy = JSON.parse(JSON.stringify(val));
            if (colName === 'auditLogs') {
              store.auditLogs.push(copy);
              store._auditLogsMap.set(id, copy);
            } else {
              const curr = store[colName]?.get(id) || {};
              store[colName].set(id, { ...curr, ...copy });
              const vKey = `${colName}:${id}`;
              docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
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
                create: async (val) => {
                  const existing = store[subCol]?.get(`${id}_${sid}`) || store[subCol]?.get(sid);
                  if (existing) {
                    const err = new Error(`6 ALREADY_EXISTS: entity already exists: EntityRef[path=/wills/${id}/${subCol}/${sid}]`);
                    err.code = 6;
                    throw err;
                  }
                  if (!store[subCol]) store[subCol] = new Map();
                  const record = JSON.parse(JSON.stringify(val));
                  store[subCol].set(`${id}_${sid}`, record);
                  store[subCol].set(sid, record);
                  const vKey = `${subCol}:${id}_${sid}`;
                  docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
                },
                set: async (val, opts) => {
                  if (!store[subCol]) store[subCol] = new Map();
                  const curr = (opts && opts.merge) ? (store[subCol].get(`${id}_${sid}`) || {}) : {};
                  const record = JSON.parse(JSON.stringify({ ...curr, ...val }));
                  store[subCol].set(`${id}_${sid}`, record);
                  store[subCol].set(sid, record);
                  const vKey = `${subCol}:${id}_${sid}`;
                  docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
                },
                update: async (val) => {
                  const curr = store[subCol]?.get(`${id}_${sid}`) || store[subCol]?.get(sid) || {};
                  const record = { ...curr, ...JSON.parse(JSON.stringify(val)) };
                  store[subCol].set(`${id}_${sid}`, record);
                  store[subCol].set(sid, record);
                  const vKey = `${subCol}:${id}_${sid}`;
                  docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
                }
              };
            }
          })
        };
      },
      add: async (val) => {
        const id = 'audit_' + Date.now();
        const copy = JSON.parse(JSON.stringify(val));
        store.auditLogs.push(copy);
        store._auditLogsMap.set(id, copy);
        return { id };
      }
    }),
    runTransaction: async (updateFunction) => {
      const maxRetries = 5;
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        const readVersions = new Map();
        const pendingWrites = [];

        const tx = {
          get: async (ref) => {
            if (ref.colName && ref.id) {
              const composite = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : null;
              const storeKey = composite || ref.id;
              const versionKey = `${ref.colName}:${storeKey}`;

              readVersions.set(versionKey, docVersions.get(versionKey) || 0);

              if (composite && store[ref.colName]?.has(composite)) {
                return getDoc(ref.colName, composite);
              }
              return getDoc(ref.colName, ref.id);
            }
            return { exists: false, data: () => undefined };
          },
          create: (ref, val) => {
            if (options.failOnAuditCreate && ref.colName === 'auditLogs') {
              throw new Error('INJECTED_AUDIT_CREATE_FAILURE');
            }
            if (options.failOnIssuanceCreate && ref.colName === 'issuances') {
              throw new Error('INJECTED_ISSUANCE_CREATE_FAILURE');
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

        let result;
        try {
          result = await updateFunction(tx);
        } catch (err) {
          throw err;
        }

        // Commit phase: check for conflict against readVersions
        let hasConflict = false;
        for (const [vKey, vVal] of readVersions.entries()) {
          if ((docVersions.get(vKey) || 0) !== vVal) {
            hasConflict = true;
            break;
          }
        }

        if (hasConflict) {
          // Contention! Retry transaction from beginning with backoff
          await new Promise(r => setTimeout(r, 5));
          continue;
        }

        if (options.failOnCommit) {
          throw new Error('INJECTED_TRANSACTION_COMMIT_FAILURE');
        }

        // Apply buffered writes atomically to store
        for (const write of pendingWrites) {
          const { type, ref, val } = write;
          const key = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : ref.id;
          const copy = JSON.parse(JSON.stringify(val));

          if (ref.colName === 'auditLogs') {
            store.auditLogs.push(copy);
            store._auditLogsMap.set(key, copy);
          } else {
            if (!store[ref.colName]) store[ref.colName] = new Map();

            if (type === 'create') {
              if (store[ref.colName].has(key)) {
                const err = new Error(`6 ALREADY_EXISTS: Document already exists: ${ref.colName}/${key}`);
                err.code = 6;
                throw err;
              }
              store[ref.colName].set(key, copy);
              if (ref.parentDocId) store[ref.colName].set(ref.id, copy);
            } else if (type === 'set') {
              store[ref.colName].set(key, copy);
              if (ref.parentDocId) store[ref.colName].set(ref.id, copy);
            } else if (type === 'update') {
              const curr = store[ref.colName].get(key) || {};
              const record = { ...curr, ...copy };
              store[ref.colName].set(key, record);
              if (ref.parentDocId) store[ref.colName].set(ref.id, record);
            }

            const vKey = `${ref.colName}:${key}`;
            docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
          }
        }

        return result;
      }
      throw new Error('10 ABORTED: Transaction contention retry limit reached');
    }
  };

  return db;
}

function buildSignedNonGoaApproval({
  approvalId = 'rel_wp42b_non_goa_001',
  keyId = 'gov_key_wp42b_1',
  permittedRegimes = ['HINDU'],
  status = 'ACTIVE'
} = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
  const rendererSha256 = computeRendererSha256();
  const baseDoc = {
    approvalId,
    approvedByLegal: true,
    approvedByProduct: true,
    keyAlgorithm: 'Ed25519',
    keyId,
    legalSignOff: {
      approved: true,
      approverUid: 'legal_counsel_01',
      approverName: 'Adv. Meera Rao',
      barEnrollmentNumber: 'MH/1234/2012',
      writtenOpinionRef: 'OP-WP42B-2026-01',
      writtenOpinionSha256: 'a'.repeat(64),
      approvedAt: '2026-01-01T00:00:00.000Z'
    },
    permittedRegimes,
    productSignOff: {
      approved: true,
      approverUid: 'product_owner_01',
      approverName: 'Rohan Sharma',
      approverRole: 'PRODUCT_OWNER',
      releaseChecklistRef: 'CHK-WP42B-2026-01',
      releaseChecklistSha256: 'b'.repeat(64),
      approvedAt: '2026-01-01T00:00:00.000Z'
    },
    rendererModule: 'js/services/pdfEnglish.js',
    rendererSha256,
    scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
    status,
    validFrom: '2025-01-01T00:00:00.000Z',
    validUntil: '2028-12-31T23:59:59.000Z'
  };
  const canonicalJson = deterministicCanonicalJson(buildApprovalClaims(baseDoc));
  const signature = crypto.sign(null, Buffer.from(canonicalJson, 'utf8'), privateKey).toString('hex');
  const approvalDoc = { ...baseDoc, signature };
  const releaseEnv = {
    SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
    SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
    SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
    SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKeyPem,
    SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_counsel_01',
    SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
    SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_owner_01',
    SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
  };
  return { approvalId, approvalDoc, releaseEnv };
}

describe('Stage 4 WP4.2-B: Authoritative Backend Legal Evaluation & Issuance Token Binding', () => {
  const userId = 'usr-test-eval-101';
  const willId = 'will-eval-101';
  const orderId = 'SW_ORDER_EVAL_101';

  let mockDb;
  let evaluateLegalHandler;
  let nonGoaMockDb;
  let evaluateLegalNonGoaHandler;
  let evidence;
  let legalEvaluationContext;
  let validCompliantWillData;
  let validNonGoaWillData;

  const paidOrder = {
    uid: userId,
    willId,
    status: 'PAID',
    currency: 'INR',
    expectedAmount: 299,
    amount: 299,
    amount_paid: 299,
    cashfreeOrderId: orderId,
    cashfreeCustomerId: userId,
    paidAt: new Date().toISOString(),
    verifiedAt: new Date().toISOString()
  };

  beforeEach(() => {
    if (typeof _resetRateLimitStore === 'function') {
      _resetRateLimitStore();
    }

    evidence = createTrustedServerEvidenceFixture({
      userId,
      willId,
      documentType: 'HISTORICAL_PORTUGUESE_CIVIL_RECORD',
      verifiedParties: 'António Fernandes',
      issueDate: '1955-04-12',
      registrationDate: '1955-04-12'
    });

    legalEvaluationContext = createAuthenticatedServerContext({
      userId,
      willId,
      purpose: 'LEGAL_EVALUATION'
    });

    validCompliantWillData = {
      userId,
      willId,
      personal: {
        fullName: 'António Fernandes',
        gender: 'MALE',
        dateOfBirth: '1955-04-12',
        religion: 'CHRISTIAN',
        state: 'Goa',
        city: 'Panaji',
        domicile: 'Goa',
        origin: 'Goa',
        placeOfBirth: 'Panaji, Goa',
        isBornGoa: true,
        pre1961PortugueseRegime: true,
        motherName: 'Maria Fernandes',
        fatherName: 'Manuel Fernandes',
        occupation: 'Architect',
        maritalStatus: 'SINGLE',
        pre1961Evidence: evidence
      },
      matrimonial: {
        regimeType: 'UNKNOWN',
        isMarried: false,
        isCustomAntenuptial: false
      },
      familyStructure: {
        maritalStatus: 'SINGLE',
        children: []
      },
      assetInventoryDeclaration: {
        hasAncestralProperty: false,
        hasSelfAcquiredProperty: true
      },
      assets: [
        {
          id: 'ast-1',
          type: 'Bank Account / FD',
          ownershipPercentage: 100,
          details: { bankName: 'State Bank of India', last4: '4455' },
          bankName: 'State Bank of India',
          accountNumber: '1122334455',
          accountType: 'SAVINGS',
          ownershipType: 'SOLE_OWNERSHIP',
          propertyNature: 'MOIETY',
          value: 1000000,
          allocations: [
            { beneficiaryId: 'ben-1', percentage: 100 }
          ]
        }
      ],
      debts: [],
      hasNoEnforceableDebtsDeclared: true,
      lifetimeGifts: [],
      hasNoLifetimeGiftsDeclared: true,
      collations: [],
      hasNoCollationsDeclared: true,
      beneficiaries: [
        { id: 'ben-1', name: 'Maria Fernandes', relationship: 'OTHER', share: 100 }
      ],
      residuary: {
        beneficiaries: [{ id: 'ben-1', name: 'Maria Fernandes', share: 100 }],
        allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
      },
      executor: { fullName: 'Advocate Silva', name: 'Advocate Silva', address: 'Panaji, Goa' },
      witnesses: [
        { fullName: 'Witness One', address: 'Panaji, Goa' },
        { fullName: 'Witness Two', address: 'Margao, Goa' }
      ]
    };

    mockDb = createMockFirestore({
      orders: { [orderId]: paidOrder },
      wills: { [willId]: { ...validCompliantWillData } }
    });

    evaluateLegalHandler = createEvaluateLegalHandler({
      db: mockDb,
      verifyAuth: async () => ({ uid: userId, email: 'antonio@example.com' })
    });

    const parentsRoiEvidence = createTrustedServerEvidenceFixture({
      userId,
      willId,
      documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
      documentRef: 'ROI-DOM-MH-2026',
      issuingAuthority: 'Tahsildar Pune',
      issueDate: '2020-01-10',
      verifiedParties: 'Parents Narasimha Rao & Lakshmi Rao',
      claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-ROI-MH-01',
        evidenceId: 'ev_roi_mh_01',
        statutoryFact: 'REST_OF_INDIA_DOMICILE'
      }
    });

    validNonGoaWillData = {
      userId,
      willId,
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
        addressState: 'Maharashtra',
        addressCity: 'Pune',
        addressPincode: '411001',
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
        { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse', phone: '9848011122' }
      ],
      residuary: {
        beneficiaries: [{ id: 'ben-1', name: 'Anita Rao', share: 100 }],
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

    const { approvalId, approvalDoc, releaseEnv } = buildSignedNonGoaApproval();
    nonGoaMockDb = createMockFirestore({
      orders: { [orderId]: paidOrder },
      wills: { [willId]: { ...validNonGoaWillData } },
      releaseApprovals: { [approvalId]: approvalDoc }
    });

    evaluateLegalNonGoaHandler = createEvaluateLegalHandler({
      db: nonGoaMockDb,
      verifyAuth: async () => ({ uid: userId, email: 'venkatesh@example.com' }),
      releaseGovernanceConfig: { env: releaseEnv }
    });
  });

  it('1. Authoritative legal evaluation generates unique evaluationId, persists record, and binds into token (approved Non-Goa Gate B path)', async () => {
    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validNonGoaWillData,
      legalEvaluationContext
    }, { uid: userId });

    await evaluateLegalNonGoaHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.canGenerateWill).toBe(true);
    expect(res.body.nonGoaReleaseApproved).toBe(true);
    expect(res.body.evaluationId).toMatch(/^eval_[A-Za-z0-9_-]{1,128}$/);
    expect(res.body.pdfIssuanceToken).toBeTruthy();

    const evalRecordKey = `${willId}_${res.body.evaluationId}`;
    const persistedEval = nonGoaMockDb._store.evaluations.get(evalRecordKey);
    expect(persistedEval).toBeDefined();
    expect(persistedEval.evaluationId).toBe(res.body.evaluationId);
    expect(persistedEval.userId).toBe(userId);
    expect(persistedEval.willId).toBe(willId);
    expect(persistedEval.orderId).toBe(orderId);
    expect(persistedEval.canGenerateWill).toBe(true);
    expect(persistedEval.releaseGate?.nonGoaEnglishReleaseApproved).toBe(true);
    expect(persistedEval.snapshotHash).toBe(res.body.snapshotHash);
    expect(persistedEval.jurisdiction.status).toBe('GOA_NOT_APPLICABLE');
    expect(persistedEval.personalLaw.regime).toBe('HINDU');

    // Prove the declared ownership percentage survives the actual evaluation handler persistence path
    const persistedWill = nonGoaMockDb._store.wills.get(willId);
    expect(persistedWill.assets[0].ownershipPercentage).toBe(100);

    // Verify token claims contain evaluationId
    const claims = verifyCryptographicContextToken(res.body.pdfIssuanceToken, 'PDF_ISSUANCE');
    expect(claims.userId).toBe(userId);
    expect(claims.willId).toBe(willId);
    expect(claims.orderId).toBe(orderId);
    expect(claims.canGenerateWill).toBe(true);
    expect(claims.evaluationId).toBe(res.body.evaluationId);
    expect(claims.snapshotHash).toBe(res.body.snapshotHash);
  });

  it('2. Sequential evaluations produce distinct non-colliding immutable documents without overwriting', async () => {
    const { req: req1, res: res1 } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validNonGoaWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalNonGoaHandler(req1, res1);

    const { req: req2, res: res2 } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validNonGoaWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalNonGoaHandler(req2, res2);

    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);
    expect(res1.body.evaluationId).toMatch(/^eval_/);
    expect(res2.body.evaluationId).toMatch(/^eval_/);
    expect(res1.body.evaluationId).not.toBe(res2.body.evaluationId);

    // Both immutable evaluations exist in Firestore
    const eval1 = nonGoaMockDb._store.evaluations.get(`${willId}_${res1.body.evaluationId}`);
    const eval2 = nonGoaMockDb._store.evaluations.get(`${willId}_${res2.body.evaluationId}`);
    expect(eval1).toBeDefined();
    expect(eval2).toBeDefined();
    expect(eval1.evaluationId).toBe(res1.body.evaluationId);
    expect(eval2.evaluationId).toBe(res2.body.evaluationId);

    // Each token binds to its own evaluationId
    const claims1 = verifyCryptographicContextToken(res1.body.pdfIssuanceToken, 'PDF_ISSUANCE');
    const claims2 = verifyCryptographicContextToken(res2.body.pdfIssuanceToken, 'PDF_ISSUANCE');
    expect(claims1.evaluationId).toBe(res1.body.evaluationId);
    expect(claims2.evaluationId).toBe(res2.body.evaluationId);
  });

  it('3. Inofficious breach or statutory blocker blocks token issuance (pdfIssuanceToken === null)', async () => {
    // Modify will data to give 100% to a stranger when children exist under Goa regime
    // (breaches legal reserved quota / legitime)
    const inofficiousWillData = {
      ...validCompliantWillData,
      // Keep this negative case explicitly within Section 83's descendants
      // regime; the compliant baseline fixture intentionally has no forced heir.
      familyStructure: {
        maritalStatus: 'SINGLE',
        children: [
          { id: 'child-1', name: 'Maria Fernandes', relationship: 'DAUGHTER' }
        ]
      },
      assets: [
        {
          id: 'ast-1',
          type: 'Bank Account / FD',
          ownershipPercentage: 100,
          details: { bankName: 'State Bank of India', last4: '4455' },
          bankName: 'State Bank of India',
          accountNumber: '1122334455',
          accountType: 'SAVINGS',
          ownershipType: 'SOLE_OWNERSHIP',
          propertyNature: 'MOIETY',
          value: 1000000,
          allocations: [
            { beneficiaryId: 'ben-stranger', percentage: 100 }
          ]
        }
      ],
      beneficiaries: [
        { id: 'ben-stranger', name: 'Third Party Stranger', relationship: 'STRANGER', share: 100 }
      ]
    };

    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: inofficiousWillData,
      legalEvaluationContext
    }, { uid: userId });

    await evaluateLegalHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.canGenerateWill).toBe(false);
    expect(res.body.pdfIssuanceToken).toBeNull();
    expect(res.body.evaluationId).toBeDefined();

    // Persisted evaluation records the failure
    const evalRecord = mockDb._store.evaluations.get(`${willId}_${res.body.evaluationId}`);
    expect(evalRecord).toBeDefined();
    expect(evalRecord.canGenerateWill).toBe(false);
  });

  it('3b. WP4.3 fail-closed Goa hold: Goa draft without server matrimonialDetermination preserves Goa inheritance calculation while returning canGenerateWill === false, pdfIssuanceToken === null, and ERR_MATRIMONIAL_DETERMINATION_MISSING', async () => {
    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validCompliantWillData,
      legalEvaluationContext
    }, { uid: userId });

    await evaluateLegalHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.jurisdiction.status).toBe('GOA_APPLICABLE');
    expect(res.body.canGenerateWill).toBe(false);
    expect(res.body.pdfIssuanceToken).toBeNull();
    expect(res.body.blockerCode).toBe('ERR_MATRIMONIAL_DETERMINATION_MISSING');
    expect(res.body.evaluationId).toMatch(/^eval_[A-Za-z0-9_-]{1,128}$/);
    expect(res.body.audit.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'ERR_MATRIMONIAL_DETERMINATION_MISSING', preventsGeneration: true })
    ]));

    const evalRecordKey = `${willId}_${res.body.evaluationId}`;
    const persistedEval = mockDb._store.evaluations.get(evalRecordKey);
    expect(persistedEval).toBeDefined();
    expect(persistedEval.canGenerateWill).toBe(false);
    expect(persistedEval.inheritanceCalculation).toBeDefined();
    expect(persistedEval.jurisdiction.applicableAct).toBe('Goa Act 23 of 2016');

    const persistedWill = mockDb._store.wills.get(willId);
    expect(persistedWill.assets[0].ownershipPercentage).toBe(100);
    expect(persistedEval.inheritanceCalculation.itemizedAssets[0].id).toBe('ast-1');
    expect(persistedEval.inheritanceCalculation.itemizedAssets[0].testatorPercentage).toBe(100);
  });

  it('4. Cryptographic tampering with evaluationId invalidates token', async () => {
    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validNonGoaWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalNonGoaHandler(req, res);

    expect(res.statusCode).toBe(200);
    const token = res.body.pdfIssuanceToken;
    expect(token).toBeDefined();
    expect(token.claims).toBeDefined();
    expect(token.claims.evaluationId).toBe(res.body.evaluationId);

    // Tamper with evaluationId inside claims
    const tamperedToken = {
      ...token,
      claims: {
        ...token.claims,
        evaluationId: 'eval_forged_uuid_attacker'
      }
    };

    expect(() => {
      verifyCryptographicContextToken(tamperedToken, 'PDF_ISSUANCE');
    }).toThrow(/ERR_INVALID_SERVER_CONTEXT_SIGNATURE/);
  });

  it('blocks PDF issuance token creation when any asset allocation is incomplete', async () => {
    const incompleteWill = {
      ...validCompliantWillData,
      assets: validCompliantWillData.assets.map(asset => ({
        ...asset,
        allocations: [{ beneficiaryId: 'ben-1', percentage: 99 }]
      }))
    };
    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: incompleteWill,
      legalEvaluationContext
    }, { uid: userId });

    await evaluateLegalHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.canGenerateWill).toBe(false);
    expect(res.body.pdfIssuanceToken).toBeNull();
    expect(res.body.audit.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'ERR_ASSET_ALLOCATION_INCOMPLETE', preventsGeneration: true })
    ]));
  });

  it('5. End-to-end integration: api/verify-download verifies token & evaluation doc, records issuance, and returns it', async () => {
    // Step 1: Run evaluate-legal to get authoritative evaluationId and token
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validNonGoaWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalNonGoaHandler(evalReq, evalRes);

    expect(evalRes.statusCode).toBe(200);
    const { evaluationId, pdfIssuanceToken, snapshotHash } = evalRes.body;
    expect(evaluationId).toBeTruthy();
    expect(pdfIssuanceToken).toBeTruthy();

    // Step 2: Request verify-download
    const { req: dlReq, res: dlRes } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await verifyDownloadHandler(dlReq, dlRes, {
      db: nonGoaMockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.body.authorized).toBe(true);
    expect(dlRes.body.orderId).toBe(orderId);
    expect(dlRes.body.willId).toBe(willId);
    expect(dlRes.body.evaluationId).toBe(evaluationId);
    expect(dlRes.body.snapshotHash).toBe(snapshotHash);

    // Verify issuance document in Firestore (stored under claims.jti)
    const issuanceDoc = nonGoaMockDb._store.issuances.get(dlRes.body.jti);
    expect(issuanceDoc).toBeDefined();
    expect(issuanceDoc.evaluationId).toBe(evaluationId);
    expect(issuanceDoc.userId).toBe(userId);
    expect(issuanceDoc.orderId).toBe(orderId);
    expect(issuanceDoc.snapshotHash).toBe(snapshotHash);
  });

  it('6. Sequential replay with identical token/JTI is rejected with HTTP 409 ERR_TOKEN_ALREADY_CONSUMED', async () => {
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validNonGoaWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalNonGoaHandler(evalReq, evalRes);

    expect(evalRes.statusCode).toBe(200);
    const { evaluationId, pdfIssuanceToken, snapshotHash } = evalRes.body;

    const initialAuditCount = nonGoaMockDb._store.auditLogs.length;

    // First call to verify-download (genuine initial issuance authorization)
    const { req: dlReq1, res: dlRes1 } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await verifyDownloadHandler(dlReq1, dlRes1, {
      db: nonGoaMockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });
    expect(dlRes1.statusCode).toBe(200);
    expect(dlRes1.body.authorized).toBe(true);
    expect(dlRes1.body.jti).toBeDefined();
    expect(dlRes1.body.evaluationId).toBe(evaluationId);

    // Capture issuance document state in Firestore
    const issuanceAfterFirst = JSON.parse(JSON.stringify(nonGoaMockDb._store.issuances.get(dlRes1.body.jti)));
    expect(issuanceAfterFirst).toBeDefined();
    expect(issuanceAfterFirst.status).toBe('AUTHORIZED_FOR_CLIENT_RENDER');
    expect(issuanceAfterFirst.jti).toBe(dlRes1.body.jti);
    expect(nonGoaMockDb._store.auditLogs.length).toBe(initialAuditCount + 1);

    // Second call to verify-download with identical token/JTI (replay attempt)
    const { req: dlReq2, res: dlRes2 } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await verifyDownloadHandler(dlReq2, dlRes2, {
      db: nonGoaMockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    // Replay attempt must be rejected with HTTP 409 Conflict
    expect(dlRes2.statusCode).toBe(409);
    expect(dlRes2.body.authorized).toBe(false);
    expect(dlRes2.body.code).toBe('ERR_TOKEN_ALREADY_CONSUMED');

    // Issuance record must remain completely unchanged
    const issuanceAfterSecond = nonGoaMockDb._store.issuances.get(dlRes1.body.jti);
    expect(issuanceAfterSecond).toEqual(issuanceAfterFirst);

    // No second audit success event is recorded
    const auditLogsForJti = nonGoaMockDb._store.auditLogs.filter(
      l => l.event === 'Will PDF Issuance Authorized' && l.jti === dlRes1.body.jti
    );
    expect(auditLogsForJti.length).toBe(1);
  });

  it('15. Concurrent replay with identical token/JTI: exactly one succeeds (HTTP 200), one rejected (HTTP 409)', async () => {
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validNonGoaWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalNonGoaHandler(evalReq, evalRes);

    expect(evalRes.statusCode).toBe(200);
    const { evaluationId, pdfIssuanceToken, snapshotHash } = evalRes.body;

    // Submit two requests concurrently with the same valid token/JTI
    const reqA = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    const reqB = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await Promise.all([
      verifyDownloadHandler(reqA.req, reqA.res, {
        db: nonGoaMockDb,
        verifyAuth: async () => ({ uid: userId }),
        skipRateLimit: true
      }),
      verifyDownloadHandler(reqB.req, reqB.res, {
        db: nonGoaMockDb,
        verifyAuth: async () => ({ uid: userId }),
        skipRateLimit: true
      })
    ]);

    const statusCodes = [reqA.res.statusCode, reqB.res.statusCode].sort();
    expect(statusCodes).toEqual([200, 409]);

    const successRes = reqA.res.statusCode === 200 ? reqA.res : reqB.res;
    const conflictRes = reqA.res.statusCode === 409 ? reqA.res : reqB.res;

    expect(successRes.body.authorized).toBe(true);
    expect(successRes.body.evaluationId).toBe(evaluationId);

    expect(conflictRes.body.authorized).toBe(false);
    expect(conflictRes.body.code).toBe('ERR_TOKEN_ALREADY_CONSUMED');

    // Exactly one issuance record exists
    const jti = successRes.body.jti;
    expect(nonGoaMockDb._store.issuances.has(jti)).toBe(true);

    // Exactly one audit success event is recorded
    const auditLogsForJti = nonGoaMockDb._store.auditLogs.filter(
      l => l.event === 'Will PDF Issuance Authorized' && l.jti === jti
    );
    expect(auditLogsForJti.length).toBe(1);
  });

  it('7. Blocker 1: Persistence failure in evaluate-legal halts processing, returns HTTP 500, and produces NO token', async () => {
    // Create broken DB where writing to evaluations subcollection throws an error
    const brokenDb = {
      ...mockDb,
      collection: (colName) => {
        if (colName === 'wills') {
          return {
            doc: (docId) => ({
              id: docId,
              colName,
              get: async () => mockDb.collection(colName).doc(docId).get(),
              set: async (val, opts) => mockDb.collection(colName).doc(docId).set(val, opts),
              update: async (val) => mockDb.collection(colName).doc(docId).update(val),
              collection: (subCol) => {
                if (subCol === 'evaluations') {
                  return {
                    doc: () => ({
                      set: async () => {
                        throw new Error('Disk full / Firestore quota exceeded');
                      }
                    })
                  };
                }
                return mockDb.collection(colName).doc(docId).collection(subCol);
              }
            })
          };
        }
        return mockDb.collection(colName);
      }
    };

    const brokenHandler = createEvaluateLegalHandler({
      db: brokenDb,
      verifyAuth: async () => ({ uid: userId, email: 'antonio@example.com' })
    });

    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validCompliantWillData,
      legalEvaluationContext
    }, { uid: userId });

    await brokenHandler(req, res);

    // Must fail closed with HTTP 500 ERR_EVALUATION_PERSISTENCE_FAILED
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('ERR_EVALUATION_PERSISTENCE_FAILED');
    // Crucial: No pdfIssuanceToken was ever created or returned!
    expect(res.body.pdfIssuanceToken).toBeUndefined();
  });

  it('8. Blocker 3: The PDF issuance authorization path strictly rejects legacy tokens without evaluationId', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');

    // Issue legacy token with evaluationId deliberately omitted
    const legacyToken = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
      // evaluationId omitted
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: legacyToken
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    // Must be rejected with HTTP 403 ERR_MISSING_EVALUATION_ID
    expect(res.statusCode).toBe(403);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_MISSING_EVALUATION_ID');
  });

  it('9. Blocker 2: Missing evaluation document in Firestore is rejected with HTTP 404 ERR_EVALUATION_NOT_FOUND', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const phantomEvalId = 'eval_phantom_nonexistent_123';

    // Token has an evaluationId that was NEVER saved in Firestore
    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: phantomEvalId
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(404);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_EVALUATION_NOT_FOUND');
  });

  it('10. Blocker 2: Evaluation document with mismatched userId or willId is rejected with HTTP 403 ERR_EVALUATION_OWNER_MISMATCH', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const mismatchedEvalId = 'eval_mismatched_owner_123';

    // Evaluation stored with a DIFFERENT userId
    mockDb._store.evaluations.set(`${willId}_${mismatchedEvalId}`, {
      evaluationId: mismatchedEvalId,
      userId: 'different_attacker_user',
      willId,
      snapshotHash,
      isProvisional: false,
      canGenerateWill: true,
      orderId
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: mismatchedEvalId
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_EVALUATION_OWNER_MISMATCH');
  });

  it('11. Blocker 2: Evaluation document with mismatched snapshotHash is rejected with HTTP 409 ERR_EVALUATION_SNAPSHOT_MISMATCH', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const staleEvalId = 'eval_stale_hash_123';

    // Evaluation stored with a corrupted/altered snapshotHash
    mockDb._store.evaluations.set(`${willId}_${staleEvalId}`, {
      evaluationId: staleEvalId,
      userId,
      willId,
      snapshotHash: 'e'.repeat(64), // Mismatched hash
      isProvisional: false,
      canGenerateWill: true,
      orderId
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: staleEvalId
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(409);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_EVALUATION_SNAPSHOT_MISMATCH');
  });

  it('12. Blocker 2: Evaluation document with canGenerateWill === false is rejected with HTTP 403 ERR_EVALUATION_CANNOT_GENERATE', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const blockedEvalId = 'eval_blocked_generation_123';

    // Evaluation stored with canGenerateWill === false
    mockDb._store.evaluations.set(`${willId}_${blockedEvalId}`, {
      evaluationId: blockedEvalId,
      userId,
      willId,
      snapshotHash,
      isProvisional: false,
      canGenerateWill: false, // Statutory blocker
      orderId
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: blockedEvalId
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_EVALUATION_CANNOT_GENERATE');
  });

  it('13. Blocker 2: Evaluation document with isProvisional === true is rejected with HTTP 403 ERR_EVALUATION_PROVISIONAL', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const provEvalId = 'eval_provisional_draft_123';

    // Evaluation stored with isProvisional === true
    mockDb._store.evaluations.set(`${willId}_${provEvalId}`, {
      evaluationId: provEvalId,
      userId,
      willId,
      snapshotHash,
      isProvisional: true, // Provisional preview only
      canGenerateWill: true,
      orderId
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: provEvalId
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_EVALUATION_PROVISIONAL');
  });

  it('14. Blocker 2: Evaluation document bound to a different order is rejected with HTTP 403 ERR_EVALUATION_ORDER_MISMATCH', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const otherOrderEvalId = 'eval_other_order_123';

    // Evaluation stored with a DIFFERENT orderId
    mockDb._store.evaluations.set(`${willId}_${otherOrderEvalId}`, {
      evaluationId: otherOrderEvalId,
      userId,
      willId,
      snapshotHash,
      isProvisional: false,
      canGenerateWill: true,
      orderId: 'SW_DIFFERENT_ORDER_999'
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: otherOrderEvalId
    });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_EVALUATION_ORDER_MISMATCH');
  });
  it('16. Atomic rollback on audit-write failure: commits neither issuance nor audit record, returns HTTP 500', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const atomicEvalId = 'eval_atomic_audit_fail_123';

    mockDb._store.evaluations.set(`${willId}_${atomicEvalId}`, {
      evaluationId: atomicEvalId,
      userId,
      willId,
      snapshotHash,
      isProvisional: false,
      canGenerateWill: true,
      orderId
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: atomicEvalId
    });
    const jti = token.claims.jti;

    // Create a mockDb with failure injected specifically on audit creation in transaction
    const atomicFailDb = createMockFirestore({
      orders: { [orderId]: paidOrder },
      wills: { [willId]: { ...validCompliantWillData, willId, userId } },
      evaluations: {
        [`${willId}_${atomicEvalId}`]: {
          evaluationId: atomicEvalId,
          userId,
          willId,
          snapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId
        }
      }
    }, { failOnAuditCreate: true });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: atomicFailDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    // Request must fail with 500 (transaction aborted)
    expect(res.statusCode).toBe(500);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_ISSUANCE_AUTHORIZATION_FAILED');

    // ATOMIC ROLLBACK ASSERTIONS:
    // 1. Issuance record was queued but transaction aborted: 0 issuance records committed!
    expect(atomicFailDb._store.issuances.has(jti)).toBe(false);
    expect(atomicFailDb._store.issuances.has(`${willId}_${jti}`)).toBe(false);
    expect(atomicFailDb._store.issuances.size).toBe(0);

    // 2. Audit record was never committed: 0 audit logs!
    expect(atomicFailDb._store.auditLogs.length).toBe(0);
  });

  it('17. Atomic rollback on issuance-write failure: commits neither record, returns HTTP 500', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const atomicEvalId = 'eval_atomic_issuance_fail_123';

    const atomicFailDb = createMockFirestore({
      orders: { [orderId]: paidOrder },
      wills: { [willId]: { ...validCompliantWillData, willId, userId } },
      evaluations: {
        [`${willId}_${atomicEvalId}`]: {
          evaluationId: atomicEvalId,
          userId,
          willId,
          snapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId
        }
      }
    }, { failOnIssuanceCreate: true });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: atomicEvalId
    });
    const jti = token.claims.jti;

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: atomicFailDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_ISSUANCE_AUTHORIZATION_FAILED');

    // Both stores must remain completely empty
    expect(atomicFailDb._store.issuances.has(jti)).toBe(false);
    expect(atomicFailDb._store.issuances.size).toBe(0);
    expect(atomicFailDb._store.auditLogs.length).toBe(0);
  });

  it('18. Atomic rollback on transaction commit failure: buffers writes and commits neither on crash', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const atomicEvalId = 'eval_atomic_commit_fail_123';

    const atomicFailDb = createMockFirestore({
      orders: { [orderId]: paidOrder },
      wills: { [willId]: { ...validCompliantWillData, willId, userId } },
      evaluations: {
        [`${willId}_${atomicEvalId}`]: {
          evaluationId: atomicEvalId,
          userId,
          willId,
          snapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId
        }
      }
    }, { failOnCommit: true });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: atomicEvalId
    });
    const jti = token.claims.jti;

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: atomicFailDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_ISSUANCE_AUTHORIZATION_FAILED');

    // Even though the callback ran, commit crashed -> 0 records committed
    expect(atomicFailDb._store.issuances.has(jti)).toBe(false);
    expect(atomicFailDb._store.issuances.size).toBe(0);
    expect(atomicFailDb._store.auditLogs.length).toBe(0);
  });

  it('19. Review 33: Immutable evaluation persistence: Pre-seeded evaluation document cannot be overwritten via create-only persistence (HTTP 500 ERR_EVALUATION_PERSISTENCE_FAILED), does not overwrite existing record, and issues NO token', async () => {
    const collisionEvalId = 'eval_collision_immutable_protected_999';

    // Pre-seed an existing evaluation document with specific data
    mockDb._store.evaluations.set(`${willId}_${collisionEvalId}`, {
      evaluationId: collisionEvalId,
      userId,
      willId,
      originalProtectedData: 'ORIGINAL_IMMUTABLE_RECORD_NEVER_OVERWRITE',
      canGenerateWill: true,
      snapshotHash: 'original_snapshot_hash_immutable',
      createdAt: '2026-01-01T00:00:00Z'
    });

    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validCompliantWillData,
      legalEvaluationContext,
      _testEvaluationId: collisionEvalId
    }, { uid: userId });

    await evaluateLegalHandler(req, res);

    // Must fail closed with HTTP 500 ERR_EVALUATION_PERSISTENCE_FAILED
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('ERR_EVALUATION_PERSISTENCE_FAILED');
    expect(res.body.pdfIssuanceToken).toBeUndefined();

    // Verify existing document was NOT overwritten in Firestore
    const storedEval = mockDb._store.evaluations.get(`${willId}_${collisionEvalId}`);
    expect(storedEval).toBeDefined();
    expect(storedEval.originalProtectedData).toBe('ORIGINAL_IMMUTABLE_RECORD_NEVER_OVERWRITE');
    expect(storedEval.createdAt).toBe('2026-01-01T00:00:00Z');
  });

  it('20. Review 34: Fail-closed persistence: Firestore adapter lacking atomic .create() method fails closed with HTTP 500 ERR_EVALUATION_PERSISTENCE_FAILED and issues NO token', async () => {
    // Create db wrapper where evaluation doc reference deliberately lacks .create() method
    const dbWithoutCreate = {
      collection(colName) {
        const col = mockDb.collection(colName);
        if (colName === 'wills') {
          return {
            doc(wId) {
              const docRef = col.doc(wId);
              return {
                ...docRef,
                get: docRef.get.bind(docRef),
                set: docRef.set.bind(docRef),
                collection(subColName) {
                  const subCol = docRef.collection(subColName);
                  if (subColName === 'evaluations') {
                    return {
                      doc(eId) {
                        const evalDoc = subCol.doc(eId);
                        // Deliberately omit .create method (only get/set available)
                        return {
                          get: evalDoc.get.bind(evalDoc),
                          set: evalDoc.set.bind(evalDoc)
                          // create is undefined
                        };
                      }
                    };
                  }
                  return subCol;
                }
              };
            }
          };
        }
        return col;
      }
    };

    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validCompliantWillData,
      legalEvaluationContext
    }, { uid: userId });

    await evaluateLegalHandler(req, res, { db: dbWithoutCreate });

    // Must fail closed with HTTP 500 ERR_EVALUATION_PERSISTENCE_FAILED
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('ERR_EVALUATION_PERSISTENCE_FAILED');
    expect(res.body.pdfIssuanceToken).toBeUndefined();
  });
});
