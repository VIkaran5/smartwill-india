import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { issuePdfIssuanceToken, verifyCryptographicContextToken } from '../../server/evidenceVerificationEngine.js';
import { isCashfreeOrderPaymentValid, resolveCashfreeOrderStatus } from '../../functions/cashfreePayment.cjs';
import verifyPaymentHandler from '../../api/verify-payment.js';
import createOrderHandler from '../../api/create-order.js';
import middleware from '../../api/_lib/middleware.js';
import { createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';

const require = createRequire(import.meta.url);
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
const {
  buildApprovalClaims,
  deterministicCanonicalJson,
  computeRendererSha256
} = require('../../api/_lib/validation/releaseApprovalValidator.js');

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

function makeQuery(store, colName, filters = []) {
  return {
    where: (field, op, val) => makeQuery(store, colName, [...filters, { field, op, val }]),
    limit: () => makeQuery(store, colName, filters),
    get: async () => {
      const docs = [];
      const map = store[colName] || new Map();
      for (const [key, val] of map.entries()) {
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

function createMockFirestore(initialData = {}) {
  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    evaluations: new Map(Object.entries(initialData.evaluations || {})),
    referralCredits: new Map(Object.entries(initialData.referralCredits || {})),
    orderReservations: new Map(Object.entries(initialData.orderReservations || {})),
    users: new Map(Object.entries(initialData.users || {})),
    releaseApprovals: new Map(Object.entries(initialData.releaseApprovals || {})),
    releaseRevocations: new Map(Object.entries(initialData.releaseRevocations || {})),
    auditLogs: new Map()
  };

  const getDoc = (col, key) => {
    const data = store[col]?.get(key);
    return {
      exists: Boolean(data),
      id: key,
      data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined)
    };
  };

  const makeDocRef = (colName, docId, parentDocId = null) => {
    const id = docId || `auto_${Math.random().toString(36).slice(2)}`;
    const key = parentDocId ? `${parentDocId}_${id}` : id;
    return {
      id,
      colName,
      parentDocId,
      get: async () => getDoc(colName, key),
      set: async (val, opts = {}) => {
        if (!store[colName]) store[colName] = new Map();
        if (opts.merge) {
          const curr = store[colName].get(key) || {};
          store[colName].set(key, { ...curr, ...JSON.parse(JSON.stringify(val)) });
        } else {
          store[colName].set(key, JSON.parse(JSON.stringify(val)));
        }
      },
      update: async (val) => {
        if (!store[colName]) store[colName] = new Map();
        const curr = store[colName].get(key) || {};
        store[colName].set(key, { ...curr, ...JSON.parse(JSON.stringify(val)) });
      },
      collection: (subColName) => ({
        doc: (subDocId) => makeDocRef(subColName, subDocId, id)
      })
    };
  };

  const db = {
    _store: store,
    collection: (colName) => ({
      doc: (docId) => makeDocRef(colName, docId),
      where: (field, op, val) => makeQuery(store, colName, [{ field, op, val }])
    }),
    runTransaction: async (updateFunction) => {
      const writes = [];
      const tx = {
        get: async (ref) => {
          if (ref.colName && ref.id) {
            const key = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : ref.id;
            return getDoc(ref.colName, key);
          }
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
        const key = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : ref.id;
        const current = store[ref.colName].get(key) || {};
        if (write.type === 'delete') {
          store[ref.colName].delete(key);
          continue;
        }
        const rawEntries = Object.entries(write.val || {});
        const value = JSON.parse(JSON.stringify(write.val));
        for (const [k, rawField] of rawEntries) {
          if (rawField && rawField.constructor && rawField.constructor.name === 'ArrayUnionTransform' && Array.isArray(rawField.elements)) {
            const prevArr = Array.isArray(current[k]) ? current[k] : [];
            const nextArr = [...prevArr];
            for (const el of rawField.elements) {
              if (!nextArr.includes(el)) nextArr.push(el);
            }
            value[k] = nextArr;
          }
        }
        if (write.type === 'update' || write.opts?.merge) {
          store[ref.colName].set(key, { ...current, ...value });
        } else {
          store[ref.colName].set(key, value);
        }
      }
      return result;
    }
  };

  return db;
}

function buildSignedNonGoaApproval({
  approvalId = 'rel_cf_sec_approval_001',
  keyId = 'gov_key_cf_sec_1'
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
      writtenOpinionRef: 'OP-WP5-2026-01',
      writtenOpinionSha256: 'a'.repeat(64),
      approvedAt: '2026-01-01T00:00:00.000Z'
    },
    permittedRegimes: ['HINDU'],
    productSignOff: {
      approved: true,
      approverUid: 'product_owner_01',
      approverName: 'Rohan Sharma',
      approverRole: 'PRODUCT_OWNER',
      releaseChecklistRef: 'CHK-WP5-2026-01',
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

function buildEligibleNonGoaCheckoutContext({
  uid = 'user-555',
  willId,
  evaluationId = 'eval_cf_sec_valid_01',
  initialData = {}
} = {}) {
  const { approvalId, approvalDoc, releaseApprovalHash, releaseEnv } = buildSignedNonGoaApproval();
  const parentsRoiEvidence = createTrustedServerEvidenceFixture({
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
  });

  const willData = {
    userId: uid,
    willId,
    personal: {
      fullName: 'Kavita Iyer',
      dob: '1982-04-10',
      willExecutionDate: '2026-12-01',
      willExecutionPlace: 'Pune, Maharashtra',
      soundMind: true,
      gender: 'Female',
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
      parentsPortugueseRegime: false,
      parentsRestOfIndiaGoverned: true,
      parentsRestOfIndiaEvidence: parentsRoiEvidence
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
      name: 'Ramesh Iyer',
      relation: 'Spouse',
      age: 45,
      phone: '9848011122'
    }],
    residuary: {
      beneficiaries: [{ id: 'ben-1', name: 'Ramesh Iyer', share: 100 }],
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    },
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    executor: { name: 'Suresh Iyer', fullName: 'Suresh Iyer', relation: 'Brother', address: 'Pune, Maharashtra' },
    witnesses: [
      { name: 'Witness Alpha', fullName: 'Witness Alpha', address: 'Pune, Maharashtra' },
      { name: 'Witness Beta', fullName: 'Witness Beta', address: 'Mumbai, Maharashtra' }
    ]
  };

  const canonical = canonicalizeWillSnapshot(willData);
  const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const evaluationDoc = {
    evaluationId,
    userId: uid,
    willId,
    orderId: null,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    jurisdictionStatus: 'GOA_NOT_APPLICABLE',
    jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
    personalLaw: {
      regime: 'HINDU',
      governingAct: 'Hindu Succession Act, 1956 (with Indian Succession Act, 1925 Part VI)',
      section57Clause: 'SECTION_57_B',
      scheduleIIIApplicable: true,
      requiresLegalReview: false,
      blockers: []
    },
    audit: { isExecutionReady: true, blockers: [] },
    releaseGate: {
      nonGoaEnglishReleaseApproved: true,
      approvalId,
      releaseApprovalHash
    }
  };

  const mockDb = createMockFirestore({
    ...initialData,
    wills: { [willId]: willData, ...(initialData.wills || {}) },
    evaluations: { [`${willId}_${evaluationId}`]: evaluationDoc, ...(initialData.evaluations || {}) },
    releaseApprovals: { [approvalId]: approvalDoc, ...(initialData.releaseApprovals || {}) }
  });

  return {
    mockDb,
    evaluationId,
    releaseGovernanceConfig: { env: releaseEnv }
  };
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
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const paidTimestamp = 1700000000000;
    const initialOrder = {
      orderId: 'SW_ORD_SETTLED',
      uid: 'user-555',
      status: 'PAID',
      expectedAmount: 299,
      amount: 299,
      amount_paid: 299,
      currency: 'INR',
      cashfreeOrderId: 'SW_ORD_SETTLED',
      cashfreeCustomerId: 'user-555',
      willId: 'will-settled-16',
      evaluationId: 'eval-settled-16',
      paidAt: paidTimestamp,
      verifiedAt: paidTimestamp
    };
    const initialPayerCredits = { balance: 100, creditPendingOrderId: null, completedFirstPurchase: true };
    const initialReferrerCredits = { balance: 150, earnedCredits: 150 };
    const mockDb = createMockFirestore({
      orders: { 'SW_ORD_SETTLED': structuredClone(initialOrder) },
      referralCredits: {
        'user-555': structuredClone(initialPayerCredits),
        'ref-user-settled': structuredClone(initialReferrerCredits)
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

    try {
      const { req, res } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_SETTLED' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req, res, {
        db: mockDb,
        fetch: mockFetch,
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        order_id: 'SW_ORD_SETTLED',
        status: 'PAID',
        is_paid: true,
        amount: 299,
        willId: 'will-settled-16',
        evaluationId: 'eval-settled-16'
      });
      expect(sendEmailSpy).not.toHaveBeenCalled();

      expect((await mockDb.collection('orders').doc('SW_ORD_SETTLED').get()).data()).toEqual(initialOrder);
      expect((await mockDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(initialPayerCredits);
      expect((await mockDb.collection('referralCredits').doc('ref-user-settled').get()).data()).toEqual(initialReferrerCredits);
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('16b. Existing PAID order with missing paidAt fails closed on Cashfree PAID, preserves entire order and credit docs, and logs inconsistency audit event', async () => {
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const initialOrder = {
      orderId: 'SW_ORD_NO_PAIDAT',
      uid: 'user-555',
      status: 'PAID',
      expectedAmount: 249,
      amount: 249,
      amount_paid: 249,
      creditRedeemed: 50,
      referredBy: 'ref-user-1',
      currency: 'INR',
      paidAt: null
    };
    const initialPayerCredits = { balance: 50, creditPendingOrderId: 'SW_ORD_NO_PAIDAT', completedFirstPurchase: false };
    const initialReferrerCredits = { balance: 50, earnedCredits: 50 };
    const mockDb = createMockFirestore({
      orders: { 'SW_ORD_NO_PAIDAT': structuredClone(initialOrder) },
      referralCredits: {
        'user-555': structuredClone(initialPayerCredits),
        'ref-user-1': structuredClone(initialReferrerCredits)
      }
    });

    try {
      const { req, res } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_NO_PAIDAT' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req, res, {
        db: mockDb,
        fetch: async () => ({
          ok: true,
          json: async () => ({
            order_id: 'SW_ORD_NO_PAIDAT', order_status: 'PAID', order_amount: 249,
            order_currency: 'INR', customer_details: { customer_id: 'user-555' }
          })
        }),
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });

      expect(res.statusCode).toBe(409);
      expect(res.body.code).toBe('ERR_ORDER_SETTLEMENT_INCONSISTENT');
      expect(res.body.is_paid).toBe(false);
      expect(sendEmailSpy).not.toHaveBeenCalled();

      expect((await mockDb.collection('orders').doc('SW_ORD_NO_PAIDAT').get()).data()).toEqual(initialOrder);
      expect((await mockDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(initialPayerCredits);
      expect((await mockDb.collection('referralCredits').doc('ref-user-1').get()).data()).toEqual(initialReferrerCredits);

      const auditDoc = await mockDb.collection('auditLogs').doc('settlement_inconsistent_SW_ORD_NO_PAIDAT').get();
      expect(auditDoc.exists).toBe(true);
      expect(auditDoc.data()).toMatchObject({
        event: 'Inconsistent existing PAID settlement evidence rejected fail-closed',
        orderId: 'SW_ORD_NO_PAIDAT',
        uid: 'user-555',
        code: 'ERR_ORDER_SETTLEMENT_INCONSISTENT'
      });
      expect(auditDoc.data().timestamp).toBeTruthy();
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('16c. Existing PAID order with mismatched amount_paid fails closed on Cashfree PAID with full doc preservation and audit event', async () => {
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const initialOrder = {
      orderId: 'SW_ORD_BAD_AMT',
      uid: 'user-555',
      status: 'PAID',
      expectedAmount: 299,
      amount: 299,
      amount_paid: 199,
      creditRedeemed: 50,
      referredBy: 'ref-user-2',
      currency: 'INR',
      paidAt: 1700000000000
    };
    const initialPayerCredits = { balance: 50, creditPendingOrderId: 'SW_ORD_BAD_AMT', completedFirstPurchase: false };
    const initialReferrerCredits = { balance: 100, earnedCredits: 100 };
    const mockDb = createMockFirestore({
      orders: { 'SW_ORD_BAD_AMT': structuredClone(initialOrder) },
      referralCredits: {
        'user-555': structuredClone(initialPayerCredits),
        'ref-user-2': structuredClone(initialReferrerCredits)
      }
    });

    try {
      const { req, res } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_BAD_AMT' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req, res, {
        db: mockDb,
        fetch: async () => ({
          ok: true,
          json: async () => ({
            order_id: 'SW_ORD_BAD_AMT', order_status: 'PAID', order_amount: 299,
            order_currency: 'INR', customer_details: { customer_id: 'user-555' }
          })
        }),
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });

      expect(res.statusCode).toBe(409);
      expect(res.body.code).toBe('ERR_ORDER_SETTLEMENT_INCONSISTENT');
      expect(res.body.is_paid).toBe(false);
      expect(sendEmailSpy).not.toHaveBeenCalled();

      expect((await mockDb.collection('orders').doc('SW_ORD_BAD_AMT').get()).data()).toEqual(initialOrder);
      expect((await mockDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(initialPayerCredits);
      expect((await mockDb.collection('referralCredits').doc('ref-user-2').get()).data()).toEqual(initialReferrerCredits);

      const auditDoc = await mockDb.collection('auditLogs').doc('settlement_inconsistent_SW_ORD_BAD_AMT').get();
      expect(auditDoc.exists).toBe(true);
      expect(auditDoc.data()).toMatchObject({
        event: 'Inconsistent existing PAID settlement evidence rejected fail-closed',
        orderId: 'SW_ORD_BAD_AMT',
        uid: 'user-555',
        code: 'ERR_ORDER_SETTLEMENT_INCONSISTENT'
      });
      expect(auditDoc.data().timestamp).toBeTruthy();
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('16d. Existing PAID order with invalid currency fails with ERR_ORDER_SETTLEMENT_INCONSISTENT and audit event while non-PAID retains ERR_ORDER_TERMS_INVALID', async () => {
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const initialPaidBadCurrency = {
      orderId: 'SW_ORD_PAID_USD',
      uid: 'user-555',
      status: 'PAID',
      expectedAmount: 299,
      amount: 299,
      amount_paid: 299,
      creditRedeemed: 50,
      referredBy: 'ref-user-3',
      currency: 'USD',
      paidAt: 1700000000000
    };
    const initialPendingBadCurrency = {
      orderId: 'SW_ORD_PEND_USD',
      uid: 'user-555',
      status: 'PENDING',
      expectedAmount: 299,
      amount: 299,
      currency: 'USD'
    };
    const initialPayerCredits = { balance: 50, creditPendingOrderId: 'SW_ORD_PAID_USD' };
    const initialReferrerCredits = { balance: 0, earnedCredits: 0 };
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORD_PAID_USD': structuredClone(initialPaidBadCurrency),
        'SW_ORD_PEND_USD': structuredClone(initialPendingBadCurrency)
      },
      referralCredits: {
        'user-555': structuredClone(initialPayerCredits),
        'ref-user-3': structuredClone(initialReferrerCredits)
      }
    });

    try {
      const { req: reqPaid, res: resPaid } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_PAID_USD' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(reqPaid, resPaid, {
        db: mockDb,
        fetch: async () => ({
          ok: true,
          json: async () => ({
            order_id: 'SW_ORD_PAID_USD', order_status: 'PAID', order_amount: 299,
            order_currency: 'INR', customer_details: { customer_id: 'user-555' }
          })
        }),
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(resPaid.statusCode).toBe(409);
      expect(resPaid.body.code).toBe('ERR_ORDER_SETTLEMENT_INCONSISTENT');
      expect(resPaid.body.is_paid).toBe(false);
      expect(sendEmailSpy).not.toHaveBeenCalled();
      expect((await mockDb.collection('orders').doc('SW_ORD_PAID_USD').get()).data()).toEqual(initialPaidBadCurrency);
      expect((await mockDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(initialPayerCredits);
      expect((await mockDb.collection('referralCredits').doc('ref-user-3').get()).data()).toEqual(initialReferrerCredits);
      const auditDoc = await mockDb.collection('auditLogs').doc('settlement_inconsistent_SW_ORD_PAID_USD').get();
      expect(auditDoc.exists).toBe(true);
      expect(auditDoc.data()).toMatchObject({
        event: 'Inconsistent existing PAID settlement evidence rejected fail-closed',
        orderId: 'SW_ORD_PAID_USD',
        uid: 'user-555',
        code: 'ERR_ORDER_SETTLEMENT_INCONSISTENT'
      });
      expect(auditDoc.data().timestamp).toBeTruthy();

      const { req: reqPend, res: resPend } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_PEND_USD' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(reqPend, resPend, {
        db: mockDb,
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(resPend.statusCode).toBe(409);
      expect(resPend.body.code).toBe('ERR_ORDER_TERMS_INVALID');
      expect((await mockDb.collection('orders').doc('SW_ORD_PEND_USD').get()).data()).toEqual(initialPendingBadCurrency);
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('16e. Existing inconsistent PAID receiving Cashfree FAILED fails closed without downgrade, preserves all docs, and logs audit event', async () => {
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const initialOrder = {
      orderId: 'SW_ORD_INCONSISTENT_FAIL',
      uid: 'user-555',
      status: 'PAID',
      expectedAmount: 299,
      amount: 299,
      amount_paid: 299,
      creditRedeemed: 50,
      referredBy: 'ref-user-4',
      currency: 'INR',
      paidAt: null
    };
    const initialPayerCredits = { balance: 50, creditPendingOrderId: 'SW_ORD_INCONSISTENT_FAIL' };
    const initialReferrerCredits = { balance: 0, earnedCredits: 0 };
    const mockDb = createMockFirestore({
      orders: { 'SW_ORD_INCONSISTENT_FAIL': structuredClone(initialOrder) },
      referralCredits: {
        'user-555': structuredClone(initialPayerCredits),
        'ref-user-4': structuredClone(initialReferrerCredits)
      }
    });

    try {
      const { req, res } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_INCONSISTENT_FAIL' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req, res, {
        db: mockDb,
        fetch: async () => ({
          ok: true,
          json: async () => ({
            order_id: 'SW_ORD_INCONSISTENT_FAIL', order_status: 'FAILED', order_amount: 299,
            order_currency: 'INR', customer_details: { customer_id: 'user-555' }
          })
        }),
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });

      expect(res.statusCode).toBe(409);
      expect(res.body.code).toBe('ERR_ORDER_SETTLEMENT_INCONSISTENT');
      expect(res.body.is_paid).toBe(false);
      expect(sendEmailSpy).not.toHaveBeenCalled();

      expect((await mockDb.collection('orders').doc('SW_ORD_INCONSISTENT_FAIL').get()).data()).toEqual(initialOrder);
      expect((await mockDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(initialPayerCredits);
      expect((await mockDb.collection('referralCredits').doc('ref-user-4').get()).data()).toEqual(initialReferrerCredits);
      const auditDoc = await mockDb.collection('auditLogs').doc('settlement_inconsistent_SW_ORD_INCONSISTENT_FAIL').get();
      expect(auditDoc.exists).toBe(true);
      expect(auditDoc.data()).toMatchObject({
        event: 'Inconsistent existing PAID settlement evidence rejected fail-closed',
        orderId: 'SW_ORD_INCONSISTENT_FAIL',
        uid: 'user-555',
        code: 'ERR_ORDER_SETTLEMENT_INCONSISTENT'
      });
      expect(auditDoc.data().timestamp).toBeTruthy();
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('16f. Audit-write failure during inconsistent PAID rejection still fails closed (409 ERR_ORDER_SETTLEMENT_INCONSISTENT) with zero mutations', async () => {
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const initialOrder = {
      orderId: 'SW_ORD_AUDIT_FAIL',
      uid: 'user-555',
      status: 'PAID',
      expectedAmount: 299,
      amount: 299,
      amount_paid: 299,
      creditRedeemed: 50,
      referredBy: 'ref-user-5',
      currency: 'INR',
      paidAt: null
    };
    const initialPayerCredits = { balance: 50, creditPendingOrderId: 'SW_ORD_AUDIT_FAIL' };
    const initialReferrerCredits = { balance: 50, earnedCredits: 50 };
    const baseDb = createMockFirestore({
      orders: { 'SW_ORD_AUDIT_FAIL': structuredClone(initialOrder) },
      referralCredits: {
        'user-555': structuredClone(initialPayerCredits),
        'ref-user-5': structuredClone(initialReferrerCredits)
      }
    });
    const mockDb = {
      ...baseDb,
      runTransaction: (fn) => baseDb.runTransaction(fn),
      collection: (name) => {
        const col = baseDb.collection(name);
        if (name !== 'auditLogs') return col;
        return {
          ...col,
          doc: (id) => ({
            ...col.doc(id),
            set: async () => { throw new Error('Simulated audit log write failure'); }
          })
        };
      }
    };

    try {
      const { req, res } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_AUDIT_FAIL' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req, res, {
        db: mockDb,
        fetch: async () => ({
          ok: true,
          json: async () => ({
            order_id: 'SW_ORD_AUDIT_FAIL', order_status: 'PAID', order_amount: 299,
            order_currency: 'INR', customer_details: { customer_id: 'user-555' }
          })
        }),
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });

      expect(res.statusCode).toBe(409);
      expect(res.body.code).toBe('ERR_ORDER_SETTLEMENT_INCONSISTENT');
      expect(res.body.is_paid).toBe(false);
      expect(sendEmailSpy).not.toHaveBeenCalled();

      expect((await baseDb.collection('orders').doc('SW_ORD_AUDIT_FAIL').get()).data()).toEqual(initialOrder);
      expect((await baseDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(initialPayerCredits);
      expect((await baseDb.collection('referralCredits').doc('ref-user-5').get()).data()).toEqual(initialReferrerCredits);
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('16g. Rejects mismatched Cashfree order_id (409) and mismatched stored order identity (409) with complete doc preservation', async () => {
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const initialOrder = {
      orderId: 'SW_ORD_IDENTITY_BAD',
      uid: 'user-555',
      status: 'PAID',
      expectedAmount: 299,
      amount: 299,
      amount_paid: 299,
      creditRedeemed: 50,
      referredBy: 'ref-user-6',
      currency: 'INR',
      cashfreeOrderId: 'SW_ORD_SOMEONE_ELSE',
      paidAt: 1700000000000
    };
    const initialPayerCredits = { balance: 50, creditPendingOrderId: 'SW_ORD_IDENTITY_BAD' };
    const initialReferrerCredits = { balance: 100, earnedCredits: 100 };
    const mockDb = createMockFirestore({
      orders: { 'SW_ORD_IDENTITY_BAD': structuredClone(initialOrder) },
      referralCredits: {
        'user-555': structuredClone(initialPayerCredits),
        'ref-user-6': structuredClone(initialReferrerCredits)
      }
    });

    try {
      const { req: gwReq, res: gwRes } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_IDENTITY_BAD' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(gwReq, gwRes, {
        db: mockDb,
        fetch: async () => ({
          ok: true,
          json: async () => ({
            order_id: 'SW_DIFFERENT_ORDER', order_status: 'PAID', order_amount: 299,
            order_currency: 'INR', customer_details: { customer_id: 'user-555' }
          })
        }),
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(gwRes.statusCode).toBe(409);
      expect(gwRes.body.code).toBe('ERR_CASHFREE_ORDER_MISMATCH');
      expect((await mockDb.collection('orders').doc('SW_ORD_IDENTITY_BAD').get()).data()).toEqual(initialOrder);
      expect((await mockDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(initialPayerCredits);
      expect((await mockDb.collection('referralCredits').doc('ref-user-6').get()).data()).toEqual(initialReferrerCredits);

      const { req: dbReq, res: dbRes } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_IDENTITY_BAD' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(dbReq, dbRes, {
        db: mockDb,
        fetch: async () => ({
          ok: true,
          json: async () => ({
            order_id: 'SW_ORD_IDENTITY_BAD', order_status: 'PAID', order_amount: 299,
            order_currency: 'INR', customer_details: { customer_id: 'user-555' }
          })
        }),
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(dbRes.statusCode).toBe(409);
      expect(dbRes.body.code).toBe('ERR_ORDER_IDENTITY_MISMATCH');
      expect(dbRes.body.is_paid).toBe(false);
      expect(sendEmailSpy).not.toHaveBeenCalled();
      expect((await mockDb.collection('orders').doc('SW_ORD_IDENTITY_BAD').get()).data()).toEqual(initialOrder);
      expect((await mockDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(initialPayerCredits);
      expect((await mockDb.collection('referralCredits').doc('ref-user-6').get()).data()).toEqual(initialReferrerCredits);
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('16h. Genuine PENDING -> PAID applies credits once and sends email once; repeat verification leaves order & credit docs byte-identical with zero extra email', async () => {
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORD_PENDING_OK': {
          orderId: 'SW_ORD_PENDING_OK',
          uid: 'user-555',
          willId: 'will-pending-16h',
          evaluationId: 'eval-pending-16h',
          status: 'PENDING',
          expectedAmount: 249,
          amount: 249,
          creditRedeemed: 50,
          referredBy: 'ref-user-2',
          currency: 'INR'
        }
      },
      referralCredits: {
        'user-555': { balance: 50, creditPendingOrderId: 'SW_ORD_PENDING_OK', completedFirstPurchase: false },
        'ref-user-2': { balance: 0, totalEarned: 0, totalReferred: 0, creditedOrderIds: [] }
      }
    });
    const cfPaidFetch = async () => ({
      ok: true,
      json: async () => ({
        order_id: 'SW_ORD_PENDING_OK', order_status: 'PAID', order_amount: 249,
        order_currency: 'INR', customer_details: { customer_id: 'user-555' }
      })
    });

    try {
      const { req: req1, res: res1 } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_PENDING_OK' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req1, res1, {
        db: mockDb,
        fetch: cfPaidFetch,
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(res1.statusCode).toBe(200);
      expect(res1.body).toEqual({
        order_id: 'SW_ORD_PENDING_OK',
        status: 'PAID',
        is_paid: true,
        amount: 249,
        willId: 'will-pending-16h',
        evaluationId: 'eval-pending-16h'
      });
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);

      const settledOrderSnapshot = structuredClone((await mockDb.collection('orders').doc('SW_ORD_PENDING_OK').get()).data());
      const settledPayerCredits = structuredClone((await mockDb.collection('referralCredits').doc('user-555').get()).data());
      const settledReferrerCredits = structuredClone((await mockDb.collection('referralCredits').doc('ref-user-2').get()).data());

      // Exact first-transition assertions matching applyCreditWrites contract (api/_lib/referral-helpers.js:183-201)
      expect(settledPayerCredits.balance).toBe(0);
      expect(settledPayerCredits.creditPendingOrderId).toBeNull();
      expect(settledPayerCredits.completedFirstPurchase).toBe(false);
      expect(settledPayerCredits.lastRedeemedAt).toBeTruthy();

      expect(settledReferrerCredits.balance).toBe(0);
      expect(settledReferrerCredits.totalEarned).toBe(0);
      expect(settledReferrerCredits.totalReferred).toBe(1);
      expect(settledReferrerCredits.unusedReferralVersionBonus).toBe(1);
      expect(settledReferrerCredits.creditedOrderIds).toEqual(['SW_ORD_PENDING_OK']);
      expect(settledReferrerCredits.lastCreditedAt).toBeTruthy();

      const { req: req2, res: res2 } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_PENDING_OK' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req2, res2, {
        db: mockDb,
        fetch: cfPaidFetch,
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(res2.statusCode).toBe(200);
      expect(res2.body.status).toBe('PAID');
      expect(res2.body.is_paid).toBe(true);
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      expect((await mockDb.collection('orders').doc('SW_ORD_PENDING_OK').get()).data()).toEqual(settledOrderSnapshot);
      expect((await mockDb.collection('referralCredits').doc('user-555').get()).data()).toEqual(settledPayerCredits);
      expect((await mockDb.collection('referralCredits').doc('ref-user-2').get()).data()).toEqual(settledReferrerCredits);
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('16i. FAILED/non-PAID Cashfree response with mismatched customer_id must NOT poison pending order for later legitimate owner verification', async () => {
    const emailModule = require('../../api/email');
    const sendEmailSpy = vi.spyOn(emailModule, 'sendTransactionEmail').mockResolvedValue({ success: true });
    const mockDb = createMockFirestore({
      orders: {
        'SW_ORD_CF_CUST_MISMATCH': {
          orderId: 'SW_ORD_CF_CUST_MISMATCH',
          uid: 'user-555',
          willId: 'will-16i',
          evaluationId: 'eval-16i',
          status: 'PENDING',
          expectedAmount: 249,
          amount: 249,
          creditRedeemed: 0,
          referredBy: null,
          currency: 'INR'
        }
      },
      referralCredits: {
        'user-555': { balance: 0 }
      }
    });

    const failedMismatchedFetch = async () => ({
      ok: true,
      json: async () => ({
        order_id: 'SW_ORD_CF_CUST_MISMATCH',
        order_status: 'FAILED',
        order_amount: 249,
        order_currency: 'INR',
        customer_details: { customer_id: 'attacker-uid-999' }
      })
    });

    const paidOwnerFetch = async () => ({
      ok: true,
      json: async () => ({
        order_id: 'SW_ORD_CF_CUST_MISMATCH',
        order_status: 'PAID',
        order_amount: 249,
        order_currency: 'INR',
        customer_details: { customer_id: 'user-555' }
      })
    });

    try {
      const { req: req1, res: res1 } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_CF_CUST_MISMATCH' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req1, res1, {
        db: mockDb,
        fetch: failedMismatchedFetch,
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(res1.statusCode).toBe(200);
      expect(res1.body).toEqual({
        order_id: 'SW_ORD_CF_CUST_MISMATCH',
        status: 'FAILED',
        is_paid: false,
        amount: 249,
        willId: 'will-16i',
        evaluationId: 'eval-16i'
      });

      const afterFailedOrder = (await mockDb.collection('orders').doc('SW_ORD_CF_CUST_MISMATCH').get()).data();
      expect(afterFailedOrder.status).toBe('FAILED');
      expect(afterFailedOrder.cashfreeCustomerId).toBeNull();
      expect(afterFailedOrder.paidAt).toBeNull();
      expect(sendEmailSpy).not.toHaveBeenCalled();

      const { req: req2, res: res2 } = createMockReqRes(
        'POST', {}, { order_id: 'SW_ORD_CF_CUST_MISMATCH' }, { uid: 'user-555', email: 'buyer@example.com' }
      );
      await verifyPaymentHandler(req2, res2, {
        db: mockDb,
        fetch: paidOwnerFetch,
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(res2.statusCode).toBe(200);
      expect(res2.body).toEqual({
        order_id: 'SW_ORD_CF_CUST_MISMATCH',
        status: 'PAID',
        is_paid: true,
        amount: 249,
        willId: 'will-16i',
        evaluationId: 'eval-16i'
      });

      const afterPaidOrder = (await mockDb.collection('orders').doc('SW_ORD_CF_CUST_MISMATCH').get()).data();
      expect(afterPaidOrder.status).toBe('PAID');
      expect(afterPaidOrder.cashfreeCustomerId).toBe('user-555');
      expect(afterPaidOrder.amount_paid).toBe(249);
      expect(afterPaidOrder.paidAt).toBeTruthy();
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    } finally {
      sendEmailSpy.mockRestore();
    }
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
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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

    const { mockDb: baseDb, evaluationId, releaseGovernanceConfig } = buildEligibleNonGoaCheckoutContext({
      uid: 'user-555',
      willId: 'will-999'
    });

    const failingDb = {
      collection: (colName) => ({
        doc: (docId) => ({
          ...baseDb.collection(colName).doc(docId),
          set: async () => { throw new Error('Firestore connection timeout'); }
        }),
        where: baseDb.collection(colName).where
      }),
      runTransaction: async () => {
        throw new Error('Firestore connection timeout');
      }
    };

    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Rohan Verma',
      phone: '9876543210',
      willId: 'will-999',
      evaluationId
    }, { uid: 'user-555' });

    await createOrderHandler(req, res, {
      db: failingDb,
      releaseGovernanceConfig,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ERR_ORDER_PERSISTENCE_FAILED');
    expect(cashfreeCalled).toBe(false); // Verified: Zero orphaned payable orders!
  });

  it('19. Order creation binds willId and persists pending order', async () => {
    const { mockDb, evaluationId, releaseGovernanceConfig } = buildEligibleNonGoaCheckoutContext({
      uid: 'user-555',
      willId: 'will-target-888'
    });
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
      willId: 'will-target-888',
      evaluationId
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      releaseGovernanceConfig,
      fetch: mockFetch,
      skipRateLimit: true,
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.payment_session_id).toBe('sess_live_999');

    const createdOrder = await mockDb.collection('orders').doc(res.body.order_id).get();
    expect(createdOrder.exists).toBe(true);
    expect(createdOrder.data().willId).toBe('will-target-888');
    expect(createdOrder.data().evaluationId).toBe(evaluationId);
    expect(createdOrder.data().amount).toBe(299);
    expect(createdOrder.data().status).toBe('PENDING');
  });

  it('19a. Web checkout writes a deterministic user-Will reservation even without referral credit', async () => {
    const { mockDb, evaluationId, releaseGovernanceConfig } = buildEligibleNonGoaCheckoutContext({
      uid: 'user-555',
      willId: 'will-idempotency-zero-credit',
      initialData: { referralCredits: { 'user-555': { balance: 0 } } }
    });
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer',
      phone: '9876543210',
      willId: 'will-idempotency-zero-credit',
      evaluationId
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      releaseGovernanceConfig,
      fetch: async (_url, opts) => ({
        ok: true,
        json: async () => ({ order_id: JSON.parse(opts.body).order_id, payment_session_id: 'sess_zero_credit' })
      }),
      skipRateLimit: true,
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
    const { mockDb, evaluationId, releaseGovernanceConfig } = buildEligibleNonGoaCheckoutContext({
      uid: 'user-555',
      willId: 'will-cashfree-failure',
      initialData: {
        referralCredits: {
          'user-555': { balance: 50, totalEarned: 50, totalReferred: 1 }
        }
      }
    });
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer',
      phone: '9876543210',
      willId: 'will-cashfree-failure',
      evaluationId
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      releaseGovernanceConfig,
      fetch: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ message: 'controlled gateway rejection' })
      }),
      skipRateLimit: true,
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
    const { mockDb, evaluationId, releaseGovernanceConfig } = buildEligibleNonGoaCheckoutContext({
      uid: 'user-555',
      willId: 'will-cashfree-ambiguous',
      initialData: {
        referralCredits: {
          'user-555': { balance: 50, totalEarned: 50, totalReferred: 1 }
        }
      }
    });
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer',
      phone: '9876543210',
      willId: 'will-cashfree-ambiguous',
      evaluationId
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      releaseGovernanceConfig,
      fetch: async () => ({
        ok: false,
        status: 502,
        json: async () => ({ message: 'gateway outcome unknown' })
      }),
      skipRateLimit: true,
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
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
      orderId: 'SW_PENDING_249',
      uid: 'user-555',
      willId: 'will-target-888',
      status: 'PENDING',
      amount: 249,
      expectedAmount: 249,
      currency: 'INR',
      createdAt: Date.now() - 1000,
      cashfreeSessionId: 'sess_existing_249'
    };
    const { mockDb: baseDb, evaluationId, releaseGovernanceConfig } = buildEligibleNonGoaCheckoutContext({
      uid: 'user-555',
      willId: 'will-target-888',
      initialData: {
        orders: { SW_PENDING_249: existingOrder },
        referralCredits: { 'user-555': { balance: 50 } }
      }
    });
    const makeTrackingQuery = (filters = []) => ({
      where(field, operator, value) {
        const nextFilters = [...filters, { field, operator, value }];
        capturedFilters.push({ field, operator, value });
        return makeTrackingQuery(nextFilters);
      },
      limit() { return this; },
      get: async () => {
        const docs = [...baseDb._store.orders.entries()]
          .filter(([, val]) => filters.every(f => val?.[f.field] === f.value))
          .map(([id, val]) => ({ id, data: () => JSON.parse(JSON.stringify(val)) }));
        return { empty: docs.length === 0, docs };
      }
    });
    const mockDb = {
      collection(name) {
        if (name === 'orders') {
          return {
            where(field, operator, value) {
              capturedFilters.push({ field, operator, value });
              return makeTrackingQuery([{ field, operator, value }]);
            }
          };
        }
        return baseDb.collection(name);
      }
    };
    let cashfreeCalled = false;
    const { req, res } = createMockReqRes('POST', {}, {
      name: 'Kavita Iyer',
      phone: '9876543210',
      willId: 'will-target-888',
      evaluationId
    }, { uid: 'user-555', email: 'kavita@example.com' });

    await createOrderHandler(req, res, {
      db: mockDb,
      releaseGovernanceConfig,
      fetch: async () => {
        cashfreeCalled = true;
        throw new Error('Cashfree must not be called when an order is reused');
      },
      skipRateLimit: true,
      cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.reused).toBe(true);
    expect(res.body.order_id).toBe('SW_PENDING_249');
    expect(cashfreeCalled).toBe(false);
    expect(capturedFilters).toContainEqual({ field: 'willId', operator: '==', value: 'will-target-888' });
  });
});
