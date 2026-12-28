/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
const {
  verifyCryptographicContextToken
} = require('../../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
const {
  buildApprovalClaims,
  deterministicCanonicalJson,
  computeRendererSha256
} = require('../../api/_lib/validation/releaseApprovalValidator.js');
const { createEvaluateLegalHandler } = require('../../api/evaluate-legal.js');
const createOrderHandler = require('../../api/create-order.js');
const middleware = require('../../api/_lib/middleware.js');
import {
  createTrustedServerEvidenceFixture,
  createAuthenticatedServerContext
} from '../fixtures/testEvidenceFixtures.js';
import { resetState, updateState, getState, recordConsent, bindDraftToAuthenticatedUser, initStore } from '../../js/state/store.js';
import { invalidateLegalEvaluation } from '../../js/services/legalCompliance.js';
import { assessCheckoutEligibility, derivePaidOrderStatus } from '../../js/services/checkoutEligibility.js';
import { initPaymentService, unlockPostPaymentUI, syncStep6EligibilityUI } from '../../js/services/payment.js';
import { initAuthService, openDashboardModal, _resetAuthServiceForTesting } from '../../js/services/auth.js';

function buildAppCompatFirebaseMock(user, firestoreInstance = null) {
  const apps = [];
  const authInstance = {
    currentUser: user,
    getRedirectResult: vi.fn().mockResolvedValue(null),
    onAuthStateChanged: vi.fn((cb) => {
      Promise.resolve().then(() => cb(user));
      return vi.fn();
    })
  };
  return {
    apps,
    initializeApp: vi.fn((cfg) => {
      const app = { name: '[DEFAULT]', options: { ...cfg } };
      apps.push(app);
      return app;
    }),
    app: vi.fn(() => apps[0]),
    auth: vi.fn(() => authInstance),
    ...(firestoreInstance ? { firestore: vi.fn(() => firestoreInstance) } : {})
  };
}

const { _resetRateLimitStore } = middleware;

if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
}
if (!process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS) {
  process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = '300000';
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
    setHeader(k, v) { resHeaders[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    end() { this.ended = true; return this; }
  };
  return { req, res };
}

function createMockFirestore(initialData = {}, options = {}) {
  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    evaluations: new Map(Object.entries(initialData.evaluations || {})),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    users: new Map(Object.entries(initialData.users || {})),
    referralCredits: new Map(Object.entries(initialData.referralCredits || {})),
    orderReservations: new Map(Object.entries(initialData.orderReservations || {})),
    releaseApprovals: new Map(Object.entries(initialData.releaseApprovals || {})),
    releaseRevocations: new Map(Object.entries(initialData.releaseRevocations || {})),
    auditLogs: new Map(Object.entries(initialData.auditLogs || {}))
  };
  let txQueue = Promise.resolve();

  function getMap(colName) {
    if (!store[colName]) store[colName] = new Map();
    return store[colName];
  }

  function resolveKey(colName, docId, parentDocId) {
    return parentDocId ? `${parentDocId}_${docId}` : docId;
  }

  function makeDocRef(colName, docId, parentDocId = null) {
    const id = docId || `auto_${Math.random().toString(36).slice(2)}`;
    const key = resolveKey(colName, id, parentDocId);
    return {
      id,
      colName,
      parentDocId,
      get: async () => {
        if (options.throwOnReadCollection === colName) {
          throw new Error(`Simulated Firestore read error on ${colName}`);
        }
        const data = getMap(colName).get(key);
        return {
          exists: Boolean(data),
          id,
          data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined)
        };
      },
      set: async (val, opts = {}) => {
        const copy = JSON.parse(JSON.stringify(val));
        const map = getMap(colName);
        if (opts && opts.merge) {
          const prev = map.get(key) || {};
          map.set(key, { ...prev, ...copy });
        } else {
          map.set(key, copy);
        }
      },
      create: async (val) => {
        const map = getMap(colName);
        if (map.has(key)) {
          const err = new Error(`6 ALREADY_EXISTS: ${colName}/${key}`);
          err.code = 6;
          throw err;
        }
        map.set(key, JSON.parse(JSON.stringify(val)));
      },
      update: async (val) => {
        const map = getMap(colName);
        const prev = map.get(key) || {};
        map.set(key, { ...prev, ...JSON.parse(JSON.stringify(val)) });
      },
      delete: async () => {
        getMap(colName).delete(key);
      },
      collection: (subColName) => ({
        doc: (subDocId) => makeDocRef(subColName, subDocId, id)
      })
    };
  }

  function makeQuery(colName, filters = []) {
    return {
      where: (field, op, val) => makeQuery(colName, [...filters, { field, op, val }]),
      limit: () => makeQuery(colName, filters),
      get: async () => {
        const docs = [];
        for (const [key, val] of getMap(colName).entries()) {
          const matched = filters.every(f => f.op === '==' ? val?.[f.field] === f.val : true);
          if (matched) {
            docs.push({
              id: val?.orderId || key,
              data: () => JSON.parse(JSON.stringify(val))
            });
          }
        }
        return { empty: docs.length === 0, docs };
      }
    };
  }

  return {
    _store: store,
    _txQueue: Promise.resolve(),
    collection: (colName) => ({
      doc: (docId) => makeDocRef(colName, docId),
      where: (field, op, val) => makeQuery(colName, [{ field, op, val }])
    }),
    runTransaction: async (updateFn) => {
      const dbApi = store;
      void dbApi;
      const run = async () => {
        const writes = [];
        const tx = {
          get: async (ref) => ref.get(),
          set: (ref, val, opts) => writes.push({ type: 'set', ref, val, opts }),
          create: (ref, val) => writes.push({ type: 'create', ref, val }),
          update: (ref, val) => writes.push({ type: 'update', ref, val }),
          delete: (ref) => writes.push({ type: 'delete', ref })
        };
        const out = await updateFn(tx);
        for (const w of writes) {
          if (w.type === 'set') await w.ref.set(w.val, w.opts);
          else if (w.type === 'create') await w.ref.create(w.val);
          else if (w.type === 'update') await w.ref.update(w.val);
          else if (w.type === 'delete') await w.ref.delete();
        }
        return out;
      };
      const next = txQueue.then(run, run);
      txQueue = next.catch(() => {});
      return next;
    }
  };
}

function buildSignedNonGoaApproval({
  approvalId = 'rel_wpa_approval_001',
  keyId = 'gov_key_wpa_1',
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
      writtenOpinionRef: 'OP-WPA-2026-01',
      writtenOpinionSha256: 'a'.repeat(64),
      approvedAt: '2026-01-01T00:00:00.000Z'
    },
    permittedRegimes,
    productSignOff: {
      approved: true,
      approverUid: 'product_owner_01',
      approverName: 'Rohan Sharma',
      approverRole: 'PRODUCT_OWNER',
      releaseChecklistRef: 'CHK-WPA-2026-01',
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
  const releaseApprovalHash = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex').toLowerCase();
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
  return { approvalId, approvalDoc, releaseApprovalHash, releaseEnv };
}

function makeBaseNonGoaWill(uid, willId, { withParentsEvidence = true } = {}) {
  const parentsRoiEvidence = withParentsEvidence
    ? createTrustedServerEvidenceFixture({
        userId: uid,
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
      })
    : undefined;

  return {
    userId: uid,
    willId,
    personal: {
      fullName: 'Venkatesh Rao',
      dob: '1980-05-14',
      willExecutionDate: '2026-12-01',
      willExecutionPlace: 'Pune, Maharashtra',
      soundMind: true,
      gender: 'Male',
      religion: 'Hindu',
      isSpecialMarriageAct: false,
      pob: 'Pune, Maharashtra',
      addressState: 'Maharashtra',
      addressCity: 'Pune',
      addressPincode: '411001',
      motherName: 'Lakshmi Rao',
      fatherName: 'Narasimha Rao',
      occupation: 'Engineer',
      maritalStatus: 'MARRIED',
      ...(withParentsEvidence ? {
        parentsPortugueseRegime: false,
        parentsRestOfIndiaGoverned: true,
        parentsRestOfIndiaEvidence: parentsRoiEvidence
      } : {})
    },
    assets: [{
      id: 'ast-1',
      type: 'Bank Account / FD',
      desc: 'HDFC Bank Savings Account',
      ownershipPercentage: 100,
      value: 1500000,
      details: { bankName: 'HDFC Bank', last4: '4321' },
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    }],
    beneficiaries: [{
      id: 'ben-1',
      name: 'Anita Rao',
      relation: 'Spouse',
      phone: '9848011122'
    }],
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
}

function makeEligibleGoaState(uid, willId, evaluationId = 'eval_goa_valid_01') {
  const willData = {
    userId: uid,
    willId,
    personal: {
      fullName: 'António Fernandes',
      gender: 'MALE',
      dob: '1955-04-12',
      religion: 'CHRISTIAN',
      pob: 'Panaji, Goa',
      maritalStatus: 'SINGLE'
    },
    familyStructure: { maritalStatus: 'SINGLE', children: [] },
    assets: [{
      id: 'ast-1',
      type: 'Bank Account / FD',
      desc: 'SBI Panaji Account',
      ownershipPercentage: 100,
      ownershipType: 'SOLE_OWNERSHIP',
      value: 1000000,
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    }],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    beneficiaries: [{ id: 'ben-1', name: 'Maria Fernandes', relation: 'Sister' }],
    executor: { name: 'Advocate Silva' },
    witnesses: [{ name: 'Witness One' }, { name: 'Witness Two' }]
  };
  const canonical = canonicalizeWillSnapshot(willData);
  const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const evaluation = {
    evaluationId,
    userId: uid,
    willId,
    orderId: null,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    jurisdictionStatus: 'GOA_APPLICABLE',
    jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
    personalLaw: { regime: 'GOA_CIVIL_CODE', requiresLegalReview: false, blockers: [] },
    audit: { isExecutionReady: true, blockers: [] },
    inheritanceCalculation: {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      requiresCounselVerification: false,
      matrimonialDetermination: {
        authority: 'SERVER_AUTHORITATIVE',
        status: 'VERIFIED',
        determinationId: 'det_wpa_goa_01',
        verifiedAt: '2026-12-02T12:00:00.000Z',
        evidenceRefs: [{ evidenceId: 'ev_wpa_goa_01', verificationId: 'ver_wpa_goa_01' }]
      },
      itemizedAssets: [
        { id: 'ast-1', legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP', testatorPercentage: 100, testatorValue: 1000000 }
      ]
    },
    releaseGate: { nonGoaEnglishReleaseApproved: true, scope: 'GOA_SECTION_333_NOT_GATED' }
  };
  return { willData, evaluation, snapshotHash };
}

describe('Work Package A — Pre-Payment Eligibility Gate & Truthful Post-Payment Status', () => {
  const originalFetch = global.fetch;
  const originalCashfree = global.window ? global.window.Cashfree : undefined;

  beforeEach(() => {
    _resetRateLimitStore();
    _resetAuthServiceForTesting();
    resetState();
    invalidateLegalEvaluation();
    localStorage.clear();
    sessionStorage.clear();
    delete window.currentUser;
    delete window.firebase;
    delete window.isPaymentUnlocked;
    delete window.Cashfree;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalCashfree === undefined) delete window.Cashfree;
    else window.Cashfree = originalCashfree;
    vi.restoreAllMocks();
  });

  // ── 1. SERVER-SIDE CHUNK: E2E evaluate-legal -> create-order ─────────────────
  it('1. Blocks checkout (HTTP 403 ERR_JURISDICTION_NOT_RESOLVED) for Pune POB without parentsRestOfIndiaEvidence BEFORE calling Cashfree', async () => {
    const uid = 'usr_pune_no_evidence';
    const willId = 'will-pune-no-evidence';
    const mockDb = createMockFirestore();
    const legalEvaluationContext = createAuthenticatedServerContext({ userId: uid, willId, purpose: 'LEGAL_EVALUATION' });
    const willData = makeBaseNonGoaWill(uid, willId, { withParentsEvidence: false });

    const evalHandler = createEvaluateLegalHandler({ db: mockDb, verifyAuth: async () => ({ uid, email: 'user@example.com' }) });
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      saveBeforeEvaluate: true,
      willData,
      legalEvaluationContext
    }, { uid });

    await evalHandler(evalReq, evalRes);
    expect(evalRes.statusCode).toBe(200);
    expect(evalRes.body.canGenerateWill).toBe(false);
    expect(evalRes.body.blockerCode).toBe('ERR_JURISDICTION_NOT_RESOLVED');
    expect(evalRes.body.evaluationId).toBeTruthy();

    let cashfreeCalled = false;
    const { req: orderReq, res: orderRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalRes.body.evaluationId,
      name: 'Venkatesh Rao',
      phone: '9848011122'
    }, { uid, email: 'user@example.com' });

    await createOrderHandler(orderReq, orderRes, {
      db: mockDb,
      fetch: async () => { cashfreeCalled = true; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid, email: 'user@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec_wp_a' },
      skipRateLimit: true
    });

    expect(orderRes.statusCode).toBe(403);
    expect(orderRes.body.code).toBe('ERR_JURISDICTION_NOT_RESOLVED');
    expect(orderRes.body.blockerCode).toBe('ERR_JURISDICTION_NOT_RESOLVED');
    expect(orderRes.body.canGenerateWill).toBe(false);
    expect(orderRes.body.eligibleForCheckout).toBe(false);
    expect(cashfreeCalled).toBe(false);
    expect(mockDb._store.orders.size).toBe(0);
    expect(mockDb._store.orderReservations.size).toBe(0);
  });

  it('2. Separately blocks Rest-of-India (GOA_NOT_APPLICABLE) when legal checks pass (canGenerateWill=true) but Gate B release approval is NOT active', async () => {
    const uid = 'usr_roi_unapproved';
    const willId = 'will-roi-unapproved';
    const mockDb = createMockFirestore();
    const legalEvaluationContext = createAuthenticatedServerContext({ userId: uid, willId, purpose: 'LEGAL_EVALUATION' });
    const willData = makeBaseNonGoaWill(uid, willId, { withParentsEvidence: true });

    const evalHandler = createEvaluateLegalHandler({ db: mockDb, verifyAuth: async () => ({ uid, email: 'roi@example.com' }) });
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      saveBeforeEvaluate: true,
      willData,
      legalEvaluationContext
    }, { uid });

    await evalHandler(evalReq, evalRes);
    expect(evalRes.statusCode).toBe(200);
    expect(evalRes.body.jurisdiction.status).toBe('GOA_NOT_APPLICABLE');
    expect(evalRes.body.canGenerateWill).toBe(true);
    expect(evalRes.body.nonGoaReleaseApproved).toBe(false);

    let cashfreeCalled = false;
    const { req: orderReq, res: orderRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalRes.body.evaluationId,
      name: 'Venkatesh Rao',
      phone: '9848011122'
    }, { uid, email: 'roi@example.com' });

    await createOrderHandler(orderReq, orderRes, {
      db: mockDb,
      fetch: async () => { cashfreeCalled = true; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid, email: 'roi@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec_wp_a' },
      skipRateLimit: true
    });

    expect(orderRes.statusCode).toBe(403);
    expect(orderRes.body.code).toBe('ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
    expect(orderRes.body.blockerCode).toBe('ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
    expect(orderRes.body.canGenerateWill).toBe(true);
    expect(orderRes.body.nonGoaReleaseApproved).toBe(false);
    expect(orderRes.body.eligibleForCheckout).toBe(false);
    expect(cashfreeCalled).toBe(false);
    expect(mockDb._store.orders.size).toBe(0);
  });

  it('3. Allows Rest-of-India checkout when both legal eligibility AND live signed Ed25519 Gate B approval pass, then fails closed if approval is revoked before checkout', async () => {
    const uid = 'usr_roi_approved';
    const willId = 'will-roi-approved';
    const { approvalId, approvalDoc, releaseEnv } = buildSignedNonGoaApproval();
    const mockDb = createMockFirestore({
      releaseApprovals: { [approvalId]: approvalDoc }
    });
    const legalEvaluationContext = createAuthenticatedServerContext({ userId: uid, willId, purpose: 'LEGAL_EVALUATION' });
    const willData = makeBaseNonGoaWill(uid, willId, { withParentsEvidence: true });

    const releaseGovernanceConfig = { env: releaseEnv };
    const evalHandler = createEvaluateLegalHandler({
      db: mockDb,
      verifyAuth: async () => ({ uid, email: 'roi-ok@example.com' }),
      releaseGovernanceConfig
    });
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      saveBeforeEvaluate: true,
      willData,
      legalEvaluationContext
    }, { uid });

    await evalHandler(evalReq, evalRes);
    expect(evalRes.statusCode).toBe(200);
    expect(evalRes.body.canGenerateWill).toBe(true);
    expect(evalRes.body.nonGoaReleaseApproved).toBe(true);
    expect(evalRes.body.jurisdiction.status).toBe('GOA_NOT_APPLICABLE');

    // Create a second unbound evaluation before revocation to test live revocation at checkout time
    const { req: evalReq2, res: evalRes2 } = createMockReqRes('POST', {}, {
      willId,
      saveBeforeEvaluate: true,
      willData,
      legalEvaluationContext
    }, { uid });
    await evalHandler(evalReq2, evalRes2);
    expect(evalRes2.statusCode).toBe(200);

    // Positive checkout with active approval succeeds and binds evaluationId + jurisdictionStatus onto order
    let cashfreeCalls = 0;
    const { req: okReq, res: okRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalRes.body.evaluationId,
      name: 'Venkatesh Rao',
      phone: '9848011122'
    }, { uid, email: 'roi-ok@example.com' });

    await createOrderHandler(okReq, okRes, {
      db: mockDb,
      releaseGovernanceConfig,
      fetch: async (_url, opts) => {
        cashfreeCalls += 1;
        const body = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ order_id: body.order_id, payment_session_id: 'sess_roi_ok_1' }) };
      },
      verifyAuth: async () => ({ uid, email: 'roi-ok@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec_wp_a' },
      skipRateLimit: true
    });

    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.eligibleForCheckout).toBe(true);
    expect(okRes.body.evaluationId).toBe(evalRes.body.evaluationId);
    expect(cashfreeCalls).toBe(1);
    const savedOrder = mockDb._store.orders.get(okRes.body.order_id);
    expect(savedOrder.evaluationId).toBe(evalRes.body.evaluationId);
    expect(savedOrder.jurisdictionStatus).toBe('GOA_NOT_APPLICABLE');

    // Now revoke Gate B via releaseRevocations tombstone -> fresh evalRes2 create-order MUST fail closed live!
    mockDb._store.releaseRevocations.set(approvalId, { approvalId, revokedAt: '2026-12-02T00:00:00.000Z' });
    const { req: revokedReq, res: revokedRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalRes2.body.evaluationId,
      name: 'Venkatesh Rao',
      phone: '9848011122'
    }, { uid, email: 'roi-ok@example.com' });

    await createOrderHandler(revokedReq, revokedRes, {
      db: mockDb,
      releaseGovernanceConfig,
      fetch: async () => { cashfreeCalls += 1; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid, email: 'roi-ok@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec_wp_a' },
      skipRateLimit: true
    });

    expect(revokedRes.statusCode).toBe(403);
    expect(revokedRes.body.code).toBe('ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
    expect(revokedRes.body.reasonCode).toBe('ERR_RELEASE_APPROVAL_REVOKED');
    expect(revokedRes.body.nonGoaReleaseApproved).toBe(false);
    expect(cashfreeCalls).toBe(1);
  });

  // ── 2. RED-TEAM SERVER ATTACKS ──────────────────────────────────────────────
  it('4. Adversarial Red Team: rejects client-spoofed eligibility flags, missing/malformed evaluationId, stale snapshot edits, provisional evals, cross-user access, and bound-order replay', async () => {
    const uid = 'usr_redteam_victim';
    const willId = 'will-redteam-1';
    const evalId = 'eval_redteam_1';
    const { willData, evaluation } = makeEligibleGoaState(uid, willId, evalId);

    // Attack A: Spoofed client flags when persisted evaluation has canGenerateWill=false
    const blockedDb = createMockFirestore({
      wills: { [willId]: willData },
      evaluations: {
        [`${willId}_${evalId}`]: {
          ...evaluation,
          canGenerateWill: false,
          jurisdictionStatus: 'GOA_STATUS_UNDETERMINED',
          jurisdiction: { status: 'GOA_STATUS_UNDETERMINED', blockers: ['Undetermined Goa domicile'] }
        }
      }
    });
    let cfCalls = 0;
    const { req: spoofReq, res: spoofRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalId,
      canGenerateWill: true,
      nonGoaReleaseApproved: true,
      eligibleForCheckout: true,
      name: 'Attacker',
      phone: '9848012345'
    }, { uid });

    await createOrderHandler(spoofReq, spoofRes, {
      db: blockedDb,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid, email: 'victim@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(spoofRes.statusCode).toBe(403);
    expect(spoofRes.body.code).toBe('ERR_JURISDICTION_NOT_RESOLVED');
    expect(cfCalls).toBe(0);

    // Attack B: Missing or malformed evaluationId -> HTTP 400 ERR_MISSING_LEGAL_EVALUATION
    for (const badEvalId of [undefined, '', '../other']) {
      const { req, res } = createMockReqRes('POST', {}, {
        willId,
        ...(badEvalId !== undefined ? { evaluationId: badEvalId } : {}),
        name: 'Attacker',
        phone: '9848012345'
      }, { uid });
      await createOrderHandler(req, res, {
        db: blockedDb,
        fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
        verifyAuth: async () => ({ uid, email: 'victim@example.com' }),
        cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' },
        skipRateLimit: true
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_MISSING_LEGAL_EVALUATION');
      expect(cfCalls).toBe(0);
    }

    // Attack C: Active PENDING order in Firestore CANNOT be reused if Will was modified after evaluation
    const modifiedWill = {
      ...willData,
      personal: { ...willData.personal, fullName: 'Edited Unverified Name' }
    };
    const staleDb = createMockFirestore({
      wills: { [willId]: modifiedWill },
      evaluations: { [`${willId}_${evalId}`]: evaluation },
      orders: {
        SW_STALE_PENDING: {
          orderId: 'SW_STALE_PENDING',
          uid,
          willId,
          status: 'PENDING',
          amount: 299,
          expectedAmount: 299,
          currency: 'INR',
          cashfreeSessionId: 'sess_should_not_reuse'
        }
      }
    });
    const { req: staleReq, res: staleRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalId,
      name: 'Edited User',
      phone: '9848012345'
    }, { uid });
    await createOrderHandler(staleReq, staleRes, {
      db: staleDb,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid, email: 'victim@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(staleRes.statusCode).toBe(409);
    expect(staleRes.body.code).toBe('ERR_STALE_EVALUATION_SNAPSHOT');
    expect(staleRes.body.reused).toBeUndefined();
    expect(cfCalls).toBe(0);

    // Attack D: Provisional evaluation -> 403 ERR_EVALUATION_PROVISIONAL
    const provDb = createMockFirestore({
      wills: { [willId]: willData },
      evaluations: { [`${willId}_${evalId}`]: { ...evaluation, isProvisional: true } }
    });
    const { req: provReq, res: provRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalId,
      name: 'User',
      phone: '9848012345'
    }, { uid });
    await createOrderHandler(provReq, provRes, {
      db: provDb,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid, email: 'victim@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(provRes.statusCode).toBe(403);
    expect(provRes.body.code).toBe('ERR_EVALUATION_PROVISIONAL');

    // Attack E: Cross-user Will / evaluation access -> 403 ERR_FORBIDDEN_WILL_ACCESS
    const eligibleDb = createMockFirestore({
      wills: { [willId]: willData },
      evaluations: { [`${willId}_${evalId}`]: evaluation }
    });
    const { req: xUserReq, res: xUserRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalId,
      name: 'Other User',
      phone: '9848012345'
    }, { uid: 'attacker_uid' });
    await createOrderHandler(xUserReq, xUserRes, {
      db: eligibleDb,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid: 'attacker_uid', email: 'attacker@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(xUserRes.statusCode).toBe(403);
    expect(xUserRes.body.code).toBe('ERR_FORBIDDEN_WILL_ACCESS');

    // Attack F: Evaluation already bound to another order -> 409 ERR_EVALUATION_ALREADY_BOUND_TO_ORDER
    const boundDb = createMockFirestore({
      wills: { [willId]: willData },
      evaluations: { [`${willId}_${evalId}`]: { ...evaluation, orderId: 'SW_OTHER_ORDER_1' } }
    });
    const { req: boundReq, res: boundRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalId,
      name: 'User',
      phone: '9848012345'
    }, { uid });
    await createOrderHandler(boundReq, boundRes, {
      db: boundDb,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid, email: 'victim@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(boundRes.statusCode).toBe(409);
    expect(boundRes.body.code).toBe('ERR_EVALUATION_ALREADY_BOUND_TO_ORDER');

    // Attack G: Firestore outage during eligibility read -> 503 ERR_ELIGIBILITY_CHECK_FAILED (never fails open)
    const outageDb = createMockFirestore({}, { throwOnReadCollection: 'wills' });
    const { req: outageReq, res: outageRes } = createMockReqRes('POST', {}, {
      willId,
      evaluationId: evalId,
      name: 'User',
      phone: '9848012345'
    }, { uid });
    await createOrderHandler(outageReq, outageRes, {
      db: outageDb,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid, email: 'victim@example.com' }),
      cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(outageRes.statusCode).toBe(503);
    expect(outageRes.body.code).toBe('ERR_ELIGIBILITY_CHECK_FAILED');
    expect(cfCalls).toBe(0);
  });

  // ── 3. PURE ELIGIBILITY HELPERS + CLIENT STEP 6 + DASHBOARD UI ───────────────
  it('5. assessCheckoutEligibility and derivePaidOrderStatus distinguish eligible, Goa review, Non-Goa Gate B pending, and unverified states accurately', () => {
    const goaOk = assessCheckoutEligibility({
      success: true,
      evaluationId: 'eval_1',
      isProvisional: false,
      canGenerateWill: true,
      jurisdictionStatus: 'GOA_APPLICABLE',
      jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
      personalLaw: { requiresLegalReview: false, blockers: [] },
      audit: { isExecutionReady: true, blockers: [] }
    });
    expect(goaOk.eligibleForCheckout).toBe(true);

    const roiGateBlocked = assessCheckoutEligibility({
      success: true,
      evaluationId: 'eval_2',
      isProvisional: false,
      canGenerateWill: true,
      nonGoaReleaseApproved: false,
      releaseGate: { nonGoaEnglishReleaseApproved: false },
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
      personalLaw: { requiresLegalReview: false, blockers: [] },
      audit: { isExecutionReady: true, blockers: [] }
    });
    expect(roiGateBlocked.eligibleForCheckout).toBe(false);
    expect(roiGateBlocked.canGenerateWill).toBe(true);
    expect(roiGateBlocked.nonGoaReleaseApproved).toBe(false);
    expect(roiGateBlocked.blockerCode).toBe('ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');

    // Legacy blocked exception: allowed ONLY when paidOrder.willId is present and matches evaluation.willId
    const blockedEvalForWill1 = {
      success: true,
      willId: 'will-1',
      evaluationId: 'eval_blocked_4616',
      canGenerateWill: false,
      blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
      jurisdiction: { status: 'GOA_STATUS_UNDETERMINED', blockers: ['Undetermined Goa status'] }
    };
    const blockedPaid = derivePaidOrderStatus(
      { willId: 'will-1', legalEvaluation: blockedEvalForWill1 },
      { orderId: 'SW_C4BD4411', willId: 'will-1' },
      false
    );
    expect(blockedPaid.status).toBe('BLOCKED');
    expect(blockedPaid.isValidated).toBe(false);
    expect(blockedPaid.evaluationId).toBe('eval_blocked_4616');
    expect(blockedPaid.badgeLabel).not.toContain('Legally Validated');

    // Legacy order with NO willId MUST return PENDING_VERIFICATION even if local evaluation is blocked
    const legacyNoWillBlockedLocal = derivePaidOrderStatus(
      { willId: 'will-1', legalEvaluation: blockedEvalForWill1 },
      { orderId: 'SW_LEGACY_NO_WILL' },
      false
    );
    expect(legacyNoWillBlockedLocal.status).toBe('PENDING_VERIFICATION');
    expect(legacyNoWillBlockedLocal.isValidated).toBe(false);
    expect(legacyNoWillBlockedLocal.isBlocked).toBe(false);
    expect(legacyNoWillBlockedLocal.badgeLabel).not.toContain('Legally Validated');

    // Legacy order WITH willId paired against blocked evaluation from a DIFFERENT will MUST return PENDING_VERIFICATION
    const legacyMismatchedWillBlocked = derivePaidOrderStatus(
      { willId: 'will-other', legalEvaluation: { ...blockedEvalForWill1, willId: 'will-other' } },
      { orderId: 'SW_C4BD4411', willId: 'will-1' },
      false
    );
    expect(legacyMismatchedWillBlocked.status).toBe('PENDING_VERIFICATION');
    expect(legacyMismatchedWillBlocked.isValidated).toBe(false);
    expect(legacyMismatchedWillBlocked.isBlocked).toBe(false);

    const pendingPaid = derivePaidOrderStatus({ willId: 'will-1', legalEvaluation: null }, { orderId: 'SW_C4BD4411' }, false);
    expect(pendingPaid.status).toBe('PENDING_VERIFICATION');
    expect(pendingPaid.isValidated).toBe(false);
    expect(pendingPaid.badgeLabel).not.toContain('Legally Validated');

    const eligibleLocalEval = {
      success: true,
      willId: 'will-1',
      evaluationId: 'eval_ok_1',
      isProvisional: false,
      canGenerateWill: true,
      nonGoaReleaseApproved: true,
      jurisdictionStatus: 'GOA_APPLICABLE',
      jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
      personalLaw: { requiresLegalReview: false, blockers: [] },
      audit: { isExecutionReady: true, blockers: [] }
    };

    const validatedPaid = derivePaidOrderStatus(
      { willId: 'will-1', legalEvaluation: eligibleLocalEval },
      { orderId: 'SW_OK_1', willId: 'will-1', evaluationId: 'eval_ok_1' },
      true
    );
    expect(validatedPaid.status).toBe('VALIDATED');
    expect(validatedPaid.isValidated).toBe(true);
    expect(validatedPaid.badgeLabel).toContain('Legally Validated');

    // Mismatched evaluationId -> NEVER VALIDATED
    const mismatchEval = derivePaidOrderStatus(
      { willId: 'will-1', legalEvaluation: { ...eligibleLocalEval, evaluationId: 'eval_other_99' } },
      { orderId: 'SW_OK_1', willId: 'will-1', evaluationId: 'eval_ok_1' },
      true
    );
    expect(mismatchEval.status).toBe('PENDING_VERIFICATION');
    expect(mismatchEval.isValidated).toBe(false);
    expect(mismatchEval.badgeLabel).not.toContain('Legally Validated');

    // Mismatched willId -> NEVER VALIDATED
    const mismatchWill = derivePaidOrderStatus(
      { willId: 'will-2', legalEvaluation: { ...eligibleLocalEval, willId: 'will-2' } },
      { orderId: 'SW_OK_1', willId: 'will-1', evaluationId: 'eval_ok_1' },
      true
    );
    expect(mismatchWill.status).toBe('PENDING_VERIFICATION');
    expect(mismatchWill.isValidated).toBe(false);

    // Order missing evaluationId -> NEVER VALIDATED
    const missingOrderEval = derivePaidOrderStatus(
      { willId: 'will-1', legalEvaluation: eligibleLocalEval },
      { orderId: 'SW_LEGACY_1', willId: 'will-1' },
      true
    );
    expect(missingOrderEval.status).toBe('PENDING_VERIFICATION');
    expect(missingOrderEval.isValidated).toBe(false);

    // Evaluation bound to a different orderId -> NEVER VALIDATED
    const conflictOrderEval = derivePaidOrderStatus(
      { willId: 'will-1', legalEvaluation: { ...eligibleLocalEval, orderId: 'SW_DIFFERENT_9' } },
      { orderId: 'SW_OK_1', willId: 'will-1', evaluationId: 'eval_ok_1' },
      true
    );
    expect(conflictOrderEval.status).toBe('PENDING_VERIFICATION');
    expect(conflictOrderEval.isValidated).toBe(false);
  });

  it('6. Step 6 #payNowBtn aborts BEFORE /api/create-order or Cashfree SDK when /api/evaluate-legal returns ERR_JURISDICTION_NOT_RESOLVED or unapproved Non-Goa', async () => {
    const uid = 'usr_step6_gate';
    recordConsent();
    await initStore();
    window.currentUser = { uid, email: 'test@example.com', emailVerified: true, getIdToken: async () => 'tok_step6' };
    updateState({
      willId: `will-${uid}`,
      currentStep: 6,
      personal: { fullName: 'Venkatesh Rao', email: 'test@example.com', phone: '9848012345', religion: 'Hindu', pob: 'Pune, Maharashtra', isSpecialMarriageAct: false },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI', value: 500000, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Anita Rao', relation: 'Spouse' }],
      executor: { name: 'Ramesh Rao' }
    });
    expect(bindDraftToAuthenticatedUser(uid)).toBe(true);

    document.body.innerHTML = `
      <div id="toastNotification" class="toast-notification hidden"><div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p></div>
      <div id="step6" class="wizard-step active">
        <div id="prePaymentState">
          <div id="prePaymentEligibilityBanner" class="hidden"></div>
          <button id="payNowBtn" type="button">Pay Now</button>
        </div>
        <div id="postPaymentState" class="hidden">
          <h3 id="postPaymentTitle">Payment Successful!</h3>
          <span id="txnId"></span>
          <div id="postPaymentEligibilityBanner" class="hidden"></div>
        </div>
      </div>
    `;

    let cashfreeInvoked = false;
    window.Cashfree = () => ({ checkout: async () => { cashfreeInvoked = true; return {}; } });

    const snapHash = 'c'.repeat(64);
    const mockContext = (jurStatus) => ({
      claims: {
        version: 3,
        purpose: 'LEGAL_EVALUATION',
        userId: uid,
        willId: `will-${uid}`,
        snapshotHash: snapHash,
        jurisdictionStatus: jurStatus,
        expiresAt: Date.now() + 60000
      },
      signature: 'd'.repeat(64)
    });

    const fetchedUrls = [];
    global.fetch = vi.fn(async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId: `will-${uid}`,
            evaluationId: 'eval_pune_client_block',
            snapshotHash: snapHash,
            isProvisional: false,
            canGenerateWill: false,
            blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
            nonGoaReleaseApproved: false,
            jurisdictionStatus: 'GOA_STATUS_UNDETERMINED',
            jurisdiction: { status: 'GOA_STATUS_UNDETERMINED', blockers: ['Parental domicile evidence required'] },
            personalLaw: { requiresLegalReview: false, blockers: [] },
            audit: { isExecutionReady: false, blockers: [{ code: 'ERR_JURISDICTION_NOT_RESOLVED', message: 'Parental domicile evidence required' }] },
            legalEvaluationContext: mockContext('GOA_STATUS_UNDETERMINED')
          })
        };
      }
      return { ok: false, status: 500, json: async () => ({ error: 'Unexpected call' }) };
    });

    initPaymentService();
    document.getElementById('payNowBtn').click();

    await vi.waitFor(() => {
      const banner = document.getElementById('prePaymentEligibilityBanner');
      expect(banner.classList.contains('hidden')).toBe(false);
    }, { timeout: 3000 });

    expect(fetchedUrls.some(u => u.includes('/api/evaluate-legal'))).toBe(true);
    expect(fetchedUrls.some(u => u.includes('/api/create-order'))).toBe(false);
    expect(cashfreeInvoked).toBe(false);
    const bannerText = document.getElementById('prePaymentEligibilityBanner').textContent;
    expect(bannerText).toContain('eval_pune_client_block');
    expect(bannerText).toContain('ERR_JURISDICTION_NOT_RESOLVED');
    expect(document.getElementById('payNowBtn').disabled).toBe(true);

    // Also verify Non-Goa unapproved Gate B aborts before /api/create-order
    invalidateLegalEvaluation();
    global.fetch = vi.fn(async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId: `will-${uid}`,
            evaluationId: 'eval_roi_client_block',
            snapshotHash: snapHash,
            isProvisional: false,
            canGenerateWill: true,
            blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
            nonGoaReleaseApproved: false,
            releaseGate: { nonGoaEnglishReleaseApproved: false },
            jurisdictionStatus: 'GOA_NOT_APPLICABLE',
            jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
            personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
            audit: { isExecutionReady: true, blockers: [] },
            legalEvaluationContext: mockContext('GOA_NOT_APPLICABLE')
          })
        };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    });

    await syncStep6EligibilityUI({ runServerCheck: true, force: true });
    expect(fetchedUrls.some(u => u.includes('/api/create-order'))).toBe(false);
    expect(document.getElementById('prePaymentEligibilityBanner').textContent).toContain('ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
    expect(document.getElementById('payNowBtn').disabled).toBe(true);
  });

  it('7. Preserves Order & Evaluation IDs without falsely displaying "Paid & Legally Validated" on Step 6 or Member Dashboard for already-charged blocked orders', async () => {
    const uid = 'usr_charged_blocked';
    const orderId = 'SW_C4BD4411';
    const evalId = 'eval_461671f9-57d7-45a4-ac90-32ec172e6d12';
    const authUser = { uid, email: 'dg@example.com', displayName: 'Venkata DG', emailVerified: true, getIdToken: async () => 'tok_dash' };

    window.firebase = buildAppCompatFirebaseMock(authUser);
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/public-firebase-config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            apiKey: 'test-staging-firebase-web-key-placeholder',
            authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
            projectId: 'smartwill-india-staging-65a7f',
            appId: '1:123456789012:web:staging123',
            messagingSenderId: '123456789012'
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    await initStore();
    await initAuthService();
    window.currentUser = authUser;
    updateState({
      willId: `will-${uid}`,
      userId: uid,
      personal: { fullName: 'Venkatesh Rao', addressCity: 'Pune' },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI', value: 500000 }],
      beneficiaries: [{ id: 1, name: 'Anita Rao', relation: 'Spouse' }],
      executor: { name: 'Ramesh Rao' },
      legalEvaluation: {
        success: true,
        willId: `will-${uid}`,
        evaluationId: evalId,
        isProvisional: false,
        canGenerateWill: false,
        blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
        nonGoaReleaseApproved: false,
        jurisdictionStatus: 'GOA_STATUS_UNDETERMINED',
        jurisdiction: { status: 'GOA_STATUS_UNDETERMINED', blockers: ['Goa jurisdiction undetermined'] },
        audit: { isExecutionReady: false, blockers: [{ code: 'ERR_JURISDICTION_NOT_RESOLVED', message: 'Goa jurisdiction undetermined' }] }
      }
    });

    document.body.innerHTML = `
      <div id="toastNotification" class="toast-notification hidden"><div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p></div>
      <div id="step6" class="wizard-step active">
        <div id="prePaymentState"><button id="payNowBtn" type="button">Pay Now</button></div>
        <div id="postPaymentState" class="hidden">
          <h3 id="postPaymentTitle">Payment Successful!</h3>
          <span id="txnId"></span>
          <div id="postPaymentEligibilityBanner" class="hidden"></div>
        </div>
      </div>
      <div id="dashboardModal" class="hidden"><div id="dashboardWillList"></div></div>
    `;

    // Step 6 post-payment UI reflects blocked state cleanly when paidOrder carries its bound willId
    unlockPostPaymentUI(orderId, false, { willId: `will-${uid}` });
    expect(document.getElementById('postPaymentTitle').textContent).toContain('Download Blocked Pending Legal Review');
    const postBanner = document.getElementById('postPaymentEligibilityBanner');
    expect(postBanner.classList.contains('hidden')).toBe(false);
    expect(postBanner.textContent).toContain(orderId);
    expect(postBanner.textContent).toContain(evalId);
    expect(postBanner.textContent).toContain('do not pay again');

    // Member Dashboard modal renders review badge (NOT "Paid & Legally Validated") + preserved IDs
    localStorage.setItem('sw_paid_order_' + uid, JSON.stringify({ orderId, willId: `will-${uid}`, amount: 299, status: 'PAID' }));
    await openDashboardModal();

    const dashboardHtml = document.getElementById('dashboardWillList').innerHTML;
    expect(dashboardHtml).not.toContain('Legally Validated');
    expect(dashboardHtml).toContain('Paid — Legal Review Required');
    expect(dashboardHtml).toContain('SW-C4BD4411');
    expect(dashboardHtml).toContain(evalId);
    expect(dashboardHtml).toContain('support@smartwillindia.in');
    expect(dashboardHtml).toContain('do not pay again');

    // Contrast 0: legacy paid order missing willId never attributes a local blocker on Dashboard
    localStorage.setItem('sw_paid_order_' + uid, JSON.stringify({ orderId, amount: 299, status: 'PAID' }));
    await openDashboardModal();
    const noWillDashHtml = document.getElementById('dashboardWillList').innerHTML;
    expect(noWillDashHtml).not.toContain('Legally Validated');
    expect(noWillDashHtml).not.toContain('Paid — Legal Review Required');
    expect(noWillDashHtml).toContain('Verification Needed');
    localStorage.setItem('sw_paid_order_' + uid, JSON.stringify({ orderId, willId: `will-${uid}`, amount: 299, status: 'PAID' }));

    // Contrast 1: un-evaluated local state for a paid order still does NOT lie with "Legally Validated"
    updateState({ legalEvaluation: null });
    await openDashboardModal();
    const unverifiedHtml = document.getElementById('dashboardWillList').innerHTML;
    expect(unverifiedHtml).not.toContain('Legally Validated');
    expect(unverifiedHtml).toContain('Verification Needed');

    // Contrast 2: verified, non-stale, release-approved evaluation legitimately shows "✓ Paid & Legally Validated"
    const validSnap = 'e'.repeat(64);
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId: `will-${uid}`,
            evaluationId: 'eval_verified_ok_99',
            snapshotHash: validSnap,
            isProvisional: false,
            canGenerateWill: true,
            nonGoaReleaseApproved: true,
            jurisdictionStatus: 'GOA_APPLICABLE',
            jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
            personalLaw: { requiresLegalReview: false, blockers: [] },
            audit: { isExecutionReady: true, blockers: [] },
            legalEvaluationContext: {
              claims: {
                version: 3,
                purpose: 'LEGAL_EVALUATION',
                userId: uid,
                willId: `will-${uid}`,
                snapshotHash: validSnap,
                jurisdictionStatus: 'GOA_APPLICABLE',
                expiresAt: Date.now() + 60000
              },
              signature: 'f'.repeat(64)
            }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
    const lc = await import('../../js/services/legalCompliance.js');
    localStorage.setItem('sw_paid_order_' + uid, JSON.stringify({
      orderId,
      willId: `will-${uid}`,
      evaluationId: 'eval_verified_ok_99',
      amount: 299,
      status: 'PAID'
    }));
    await lc.evaluateWillLegalCompliance({ willData: getState(), force: true });
    await openDashboardModal();
    const validatedHtml = document.getElementById('dashboardWillList').innerHTML;
    expect(validatedHtml).toContain('Paid &amp; Legally Validated');
  });

  it('8. Positive Step 6 checkout forwards server evaluationId to /api/create-order, and handles server HTTP 403 block without launching Cashfree', async () => {
    const uid = 'usr_step6_forward';
    recordConsent();
    await initStore();
    window.currentUser = { uid, email: 'ok@example.com', emailVerified: true, getIdToken: async () => 'tok_ok' };
    updateState({
      willId: `will-${uid}`,
      currentStep: 6,
      personal: { fullName: 'António Fernandes', email: 'ok@example.com', phone: '9848012345', religion: 'Christian', pob: 'Panaji, Goa', isSpecialMarriageAct: false },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI', value: 500000, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Maria Fernandes', relation: 'Sister' }],
      executor: { name: 'Advocate Silva' }
    });
    expect(bindDraftToAuthenticatedUser(uid)).toBe(true);

    document.body.innerHTML = `
      <div id="toastNotification" class="toast-notification hidden"><div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p></div>
      <div id="step6" class="wizard-step active">
        <div id="prePaymentState">
          <div id="prePaymentEligibilityBanner" class="hidden"></div>
          <button id="payNowBtn" type="button">Pay Now</button>
        </div>
        <div id="postPaymentState" class="hidden"><span id="txnId"></span></div>
      </div>
    `;

    let cashfreeCheckoutCalls = 0;
    window.Cashfree = () => ({ checkout: async () => { cashfreeCheckoutCalls++; return { error: { message: 'cancelled' } }; } });

    let createOrderPayload = null;
    let simulateServerReject = false;
    global.fetch = vi.fn(async (url, opts = {}) => {
      if (String(url).includes('/api/evaluate-legal')) {
        const evalId = simulateServerReject ? 'eval_step6_goa_edited' : 'eval_step6_goa_ok';
        const snapHash = simulateServerReject ? '3'.repeat(64) : '1'.repeat(64);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId: `will-${uid}`,
            evaluationId: evalId,
            snapshotHash: snapHash,
            isProvisional: false,
            canGenerateWill: true,
            nonGoaReleaseApproved: true,
            jurisdictionStatus: 'GOA_APPLICABLE',
            jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
            personalLaw: { requiresLegalReview: false, blockers: [] },
            audit: { isExecutionReady: true, blockers: [] },
            legalEvaluationContext: {
              claims: {
                version: 3,
                purpose: 'LEGAL_EVALUATION',
                userId: uid,
                willId: `will-${uid}`,
                snapshotHash: snapHash,
                jurisdictionStatus: 'GOA_APPLICABLE',
                expiresAt: Date.now() + 60000
              },
              signature: '2'.repeat(64)
            }
          })
        };
      }
      if (String(url).includes('/api/create-order')) {
        createOrderPayload = JSON.parse(opts.body);
        if (simulateServerReject) {
          return {
            ok: false,
            status: 403,
            text: async () => JSON.stringify({
              error: 'Live Gate B revoked on server',
              code: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
              blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
              eligibleForCheckout: false
            })
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            order_id: 'SW_OK_ORD_1',
            payment_session_id: 'sess_ok_1',
            cfMode: 'sandbox',
            eligibleForCheckout: true,
            evaluationId: 'eval_step6_goa_ok'
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    initPaymentService();
    document.getElementById('payNowBtn').click();

    await vi.waitFor(() => {
      expect(cashfreeCheckoutCalls).toBe(1);
    }, { timeout: 3000 });
    expect(createOrderPayload.evaluationId).toBe('eval_step6_goa_ok');

    // Now test server HTTP 403 rejection after draft edit (stale session invalidation + fail-closed UI banner)
    updateState({ personal: { fullName: 'Edited Name' } });
    simulateServerReject = true;
    document.getElementById('payNowBtn').click();
    await vi.waitFor(() => {
      expect(document.getElementById('prePaymentEligibilityBanner').textContent).toContain('Live Gate B revoked on server');
    }, { timeout: 3000 });
    expect(cashfreeCheckoutCalls).toBe(1);
    expect(document.getElementById('payNowBtn').disabled).toBe(true);
  });

  it('9. Dashboard fetches exact paidOrder.willId/evaluationId when local evaluation is unrelated or stale, never showing Validated from another Will or evaluation', async () => {
    const uid = 'usr_dash_mismatch';
    const paidOrderId = 'SW_BOUND_BLOCKED_77';
    const paidWillId = 'will-bound-blocked';
    const paidEvalId = 'eval_bound_blocked_77';
    const unrelatedWillId = 'will-unrelated-valid';
    const unrelatedEvalId = 'eval_unrelated_valid_88';

    const authUser = { uid, email: 'dash@example.com', displayName: 'Test User', emailVerified: true, getIdToken: async () => 'tok_dash2' };
    const remoteDb = createMockFirestore({
      orders: {
        [paidOrderId]: {
          orderId: paidOrderId,
          uid,
          willId: paidWillId,
          evaluationId: paidEvalId,
          status: 'PAID',
          amount: 299
        }
      },
      evaluations: {
        [`${paidWillId}_${paidEvalId}`]: {
          evaluationId: paidEvalId,
          userId: uid,
          willId: paidWillId,
          isProvisional: false,
          canGenerateWill: false,
          blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
          jurisdictionStatus: 'GOA_STATUS_UNDETERMINED',
          jurisdiction: { status: 'GOA_STATUS_UNDETERMINED', blockers: ['Parental domicile evidence required'] },
          personalLaw: { requiresLegalReview: false, blockers: [] },
          audit: { isExecutionReady: false, blockers: [{ code: 'ERR_JURISDICTION_NOT_RESOLVED', message: 'Parental domicile evidence required' }] }
        }
      }
    });

    window.firebase = buildAppCompatFirebaseMock(authUser, remoteDb);
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/public-firebase-config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            apiKey: 'test-staging-firebase-web-key-placeholder',
            authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
            projectId: 'smartwill-india-staging-65a7f',
            appId: '1:123456789012:web:staging123',
            messagingSenderId: '123456789012'
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    await initStore();
    await initAuthService();
    window.currentUser = authUser;

    // Seed local state with a CURRENT, VALID evaluation belonging to a DIFFERENT Will and evaluationId
    const validSnap = 'a'.repeat(64);
    updateState({
      willId: unrelatedWillId,
      userId: uid,
      personal: { fullName: 'Test User', addressCity: 'Mumbai', dob: '1980-01-01', pob: 'Panaji, Goa', religion: 'Christian', maritalStatus: 'SINGLE' },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI', value: 500000 }],
      beneficiaries: [{ id: 1, name: 'Maria', relation: 'Sister' }],
      executor: { name: 'Advocate Silva' },
      legalEvaluationLifecycle: { status: 'completed', willId: unrelatedWillId },
      legalEvaluation: {
        success: true,
        willId: unrelatedWillId,
        evaluationId: unrelatedEvalId,
        snapshotHash: validSnap,
        isProvisional: false,
        canGenerateWill: true,
        nonGoaReleaseApproved: true,
        jurisdictionStatus: 'GOA_APPLICABLE',
        jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
        personalLaw: { requiresLegalReview: false, blockers: [] },
        audit: { isExecutionReady: true, blockers: [] },
        legalEvaluationContext: {
          claims: {
            version: 3,
            purpose: 'LEGAL_EVALUATION',
            userId: uid,
            willId: unrelatedWillId,
            snapshotHash: validSnap,
            jurisdictionStatus: 'GOA_APPLICABLE',
            expiresAt: Date.now() + 60000
          },
          signature: 'b'.repeat(64)
        }
      }
    });

    document.body.innerHTML = `
      <div id="toastNotification" class="toast-notification hidden"><div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p></div>
      <div id="step6" class="wizard-step active">
        <div id="prePaymentState"><button id="payNowBtn" type="button">Pay Now</button></div>
        <div id="postPaymentState" class="hidden">
          <h3 id="postPaymentTitle">Payment Successful!</h3>
          <span id="txnId"></span>
          <div id="postPaymentEligibilityBanner" class="hidden"></div>
        </div>
      </div>
      <div id="dashboardModal" class="hidden"><div id="dashboardWillList"></div></div>
    `;

    // Step 6 banner must NOT validate using unrelated local evaluation
    localStorage.setItem('sw_paid_order_' + uid, JSON.stringify({
      orderId: paidOrderId,
      willId: paidWillId,
      evaluationId: paidEvalId,
      status: 'PAID'
    }));
    unlockPostPaymentUI(paidOrderId, true, { willId: paidWillId, evaluationId: paidEvalId });
    expect(document.getElementById('postPaymentTitle').textContent).not.toContain('Payment Successful');
    expect(document.getElementById('postPaymentEligibilityBanner').classList.contains('hidden')).toBe(false);

    // Dashboard MUST ignore unrelated local evaluation, fetch paidEvalId from Firestore, and render BLOCKED
    await openDashboardModal();
    const html = document.getElementById('dashboardWillList').innerHTML;
    expect(html).not.toContain('Legally Validated');
    expect(html).toContain('Paid — Legal Review Required');
    expect(html).toContain(paidEvalId);
    expect(html).toContain('ERR_JURISDICTION_NOT_RESOLVED');

    // Now test stale/missing remote evaluation when local holds unrelated valid eval: must render Verification Needed, NEVER Validated
    remoteDb._store.evaluations.delete(`${paidWillId}_${paidEvalId}`);
    await openDashboardModal();
    const missingRemoteHtml = document.getElementById('dashboardWillList').innerHTML;
    expect(missingRemoteHtml).not.toContain('Legally Validated');
    expect(missingRemoteHtml).toContain('Verification Needed');
  });

  it('10. Real create-order atomically binds evaluation.orderId, blocks replay (409), permits PENDING reuse via fresh eval, releases on 4xx, and retains on 5xx', async () => {
    const uid = 'usr_bind_lifecycle';
    const willId = `will-${uid}`;
    const eval1 = 'eval_bind_one';
    const eval2 = 'eval_bind_two_fresh';
    const eval4xx = 'eval_bind_4xx_retry';
    const eval5xx = 'eval_bind_5xx_hold';
    const { willData, evaluation: baseEval } = makeEligibleGoaState(uid, willId, eval1);

    const makeEvalDoc = (id) => ({ ...JSON.parse(JSON.stringify(baseEval)), evaluationId: id, orderId: null });
    const db = createMockFirestore({
      wills: { [willId]: willData },
      evaluations: {
        [`${willId}_${eval1}`]: makeEvalDoc(eval1),
        [`${willId}_${eval2}`]: makeEvalDoc(eval2),
        [`${willId}_${eval4xx}`]: makeEvalDoc(eval4xx),
        [`${willId}_${eval5xx}`]: makeEvalDoc(eval5xx)
      }
    });

    let cfModeBehavior = 'ok';
    let cfCalls = 0;
    const mockFetch = vi.fn(async (_url, opts = {}) => {
      cfCalls++;
      const payload = JSON.parse(opts.body || '{}');
      if (cfModeBehavior === '400') {
        return { ok: false, status: 400, json: async () => ({ message: 'Invalid gateway request' }) };
      }
      if (cfModeBehavior === '502') {
        return { ok: false, status: 502, json: async () => ({ message: 'Gateway timeout' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ order_id: payload.order_id, payment_session_id: `sess_${payload.order_id}` })
      };
    });

    const invokeCreateOrder = async (evaluationId) => {
      const { req, res } = createMockReqRes('POST', {}, {
        willId,
        evaluationId,
        name: 'António Fernandes',
        phone: '9848012345'
      }, { uid });
      await createOrderHandler(req, res, {
        db,
        fetch: mockFetch,
        verifyAuth: async () => ({ uid, email: 'bind@example.com' }),
        cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' },
        skipRateLimit: true
      });
      return res;
    };

    // 1. First order creation succeeds and binds eval1.orderId atomically
    const res1 = await invokeCreateOrder(eval1);
    expect(res1.statusCode).toBe(200);
    const order1 = res1.body.order_id;
    expect(cfCalls).toBe(1);
    expect(db._store.evaluations.get(`${willId}_${eval1}`).orderId).toBe(order1);
    expect(db._store.orders.get(order1).evaluationId).toBe(eval1);

    // 2. Replaying eval1 is rejected fail-closed with 409 ERR_EVALUATION_ALREADY_BOUND_TO_ORDER
    const replayRes = await invokeCreateOrder(eval1);
    expect(replayRes.statusCode).toBe(409);
    expect(replayRes.body.code).toBe('ERR_EVALUATION_ALREADY_BOUND_TO_ORDER');
    expect(cfCalls).toBe(1);

    // 3. UI retry passes fresh unbound eval2 -> reuses active PENDING order1 without binding eval2
    const reuseRes = await invokeCreateOrder(eval2);
    expect(reuseRes.statusCode).toBe(200);
    expect(reuseRes.body.reused).toBe(true);
    expect(reuseRes.body.order_id).toBe(order1);
    expect(reuseRes.body.evaluationId).toBe(eval1);
    expect(cfCalls).toBe(1);
    expect(db._store.evaluations.get(`${willId}_${eval2}`).orderId).toBe(null);

    // Clear order1 reservation to isolate Cashfree 4xx and 5xx behavior
    db._store.orders.delete(order1);
    db._store.orderReservations.clear();

    // 4. Definitive Cashfree 4xx releases failed order AND clears eval4xx.orderId so caller can retry
    cfModeBehavior = '400';
    const fail4xxRes = await invokeCreateOrder(eval4xx);
    expect(fail4xxRes.statusCode).toBe(400);
    const failedOrders = Array.from(db._store.orders.values()).filter(o => o.evaluationId === eval4xx);
    expect(failedOrders.length).toBe(1);
    expect(failedOrders[0].status).toBe('FAILED');
    expect(db._store.evaluations.get(`${willId}_${eval4xx}`).orderId).toBe(null);
    expect(db._store.evaluations.get(`${willId}_${eval4xx}`).lastFailedOrderId).toBe(failedOrders[0].orderId);

    cfModeBehavior = 'ok';
    const retryAfter4xxRes = await invokeCreateOrder(eval4xx);
    expect(retryAfter4xxRes.statusCode).toBe(200);
    expect(db._store.evaluations.get(`${willId}_${eval4xx}`).orderId).toBe(retryAfter4xxRes.body.order_id);

    // Reset orders/reservations for 5xx test
    db._store.orders.clear();
    db._store.orderReservations.clear();

    // 5. Ambiguous Cashfree 5xx retains PENDING order AND retains eval5xx.orderId lock for reconciliation
    cfModeBehavior = '502';
    const fail5xxRes = await invokeCreateOrder(eval5xx);
    expect(fail5xxRes.statusCode).toBe(502);
    const ambiguousOrders = Array.from(db._store.orders.values()).filter(o => o.evaluationId === eval5xx);
    expect(ambiguousOrders.length).toBe(1);
    expect(ambiguousOrders[0].status).toBe('PENDING');
    expect(db._store.evaluations.get(`${willId}_${eval5xx}`).orderId).toBe(ambiguousOrders[0].orderId);

    const blockedAfter5xxRes = await invokeCreateOrder(eval5xx);
    expect(blockedAfter5xxRes.statusCode).toBe(409);
    expect(blockedAfter5xxRes.body.code).toBe('ERR_EVALUATION_ALREADY_BOUND_TO_ORDER');

    // 6. Concurrent TOCTOU race with the same unbound evaluationId -> exactly one 200 & one 409 ERR_EVALUATION_ALREADY_BOUND_TO_ORDER
    cfModeBehavior = 'ok';
    db._store.orders.clear();
    db._store.orderReservations.clear();
    const evalRace = 'eval_bind_race_same';
    db._store.evaluations.set(`${willId}_${evalRace}`, makeEvalDoc(evalRace));
    cfCalls = 0;

    let releaseTxBarrier;
    let txCount = 0;
    const txBarrierPromise = new Promise((r) => { releaseTxBarrier = r; });
    const barrierDb = {
      ...db,
      runTransaction: async (fn) => {
        txCount++;
        if (txCount === 2) releaseTxBarrier();
        await txBarrierPromise;
        return db.runTransaction(fn);
      }
    };

    const [raceResA, raceResB] = await Promise.all([
      (async () => {
        const { req, res } = createMockReqRes('POST', {}, { willId, evaluationId: evalRace, name: 'António Fernandes', phone: '9848012345' }, { uid });
        await createOrderHandler(req, res, { db: barrierDb, fetch: mockFetch, verifyAuth: async () => ({ uid, email: 'bind@example.com' }), cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' }, skipRateLimit: true });
        return res;
      })(),
      (async () => {
        const { req, res } = createMockReqRes('POST', {}, { willId, evaluationId: evalRace, name: 'António Fernandes', phone: '9848012345' }, { uid });
        await createOrderHandler(req, res, { db: barrierDb, fetch: mockFetch, verifyAuth: async () => ({ uid, email: 'bind@example.com' }), cashfree: { appId: 'TEST_WP_A', secretKey: 'sec' }, skipRateLimit: true });
        return res;
      })()
    ]);
    const raceStatuses = [raceResA.statusCode, raceResB.statusCode].sort((a, b) => a - b);
    expect(raceStatuses).toEqual([200, 409]);
    const loser = raceResA.statusCode === 409 ? raceResA : raceResB;
    expect(loser.body.code).toBe('ERR_EVALUATION_ALREADY_BOUND_TO_ORDER');
    expect(cfCalls).toBe(1);
  });
});
