import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const createOrderHandler = require('../../api/create-order.js');
const {
  isValidPaidOrderRecord,
  evaluateRepaymentEligibility
} = require('../../api/_lib/payments/paidOrderLookup.js');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
const {
  deterministicCanonicalJson,
  computeRendererSha256,
  buildApprovalClaims
} = require('../../api/_lib/validation/releaseApprovalValidator.js');

const REAL_RENDERER_SHA = computeRendererSha256();
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const TEST_PUB_PEM = publicKey.export({ type: 'spki', format: 'pem' }).trim().replace(/\n/g, '\\n');

function makeApproval() {
  const doc = {
    approvalId: 'APR_LEGACY_TEST',
    approvedByLegal: true,
    approvedByProduct: true,
    keyAlgorithm: 'Ed25519',
    keyId: 'KEY_LEGACY_TEST',
    legalSignOff: {
      approved: true,
      approverUid: 'leg_uid',
      approverName: 'Test Legal',
      barEnrollmentNumber: 'BAR/1/2026',
      writtenOpinionRef: 'OP-1',
      writtenOpinionSha256: crypto.createHash('sha256').update('OP-1').digest('hex'),
      approvedAt: '2026-12-01T00:00:00.000Z'
    },
    permittedRegimes: ['HINDU'],
    productSignOff: {
      approved: true,
      approverUid: 'prod_uid',
      approverName: 'Test Product',
      approverRole: 'PRODUCT_OWNER',
      releaseChecklistRef: 'CHK-1',
      releaseChecklistSha256: crypto.createHash('sha256').update('CHK-1').digest('hex'),
      approvedAt: '2026-12-01T00:00:00.000Z'
    },
    rendererModule: 'js/services/pdfEnglish.js',
    rendererSha256: REAL_RENDERER_SHA,
    scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
    status: 'ACTIVE',
    validFrom: '2026-12-01T00:00:00.000Z',
    validUntil: '2027-12-31T23:59:59.000Z'
  };
  doc.signature = crypto.sign(null, Buffer.from(deterministicCanonicalJson(doc), 'utf8'), privateKey).toString('hex');
  return doc;
}

const APPROVAL_DOC = makeApproval();

function makeWill({ uid = 'uid_legacy_1', willId = 'will-uid_legacy_1' } = {}) {
  return {
    userId: uid,
    willId,
    personal: {
      fullName: 'Test Buyer',
      dob: '1980-05-14',
      willExecutionDate: '2026-12-20',
      willExecutionPlace: 'Hyderabad, Telangana',
      soundMind: true,
      gender: 'Male',
      religion: 'Hindu',
      isSpecialMarriageAct: false,
      civilMarriage: false,
      pob: 'Hyderabad, Telangana',
      addressLine1: '10 MG Road',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500034',
      motherName: 'Lakshmi Rao',
      fatherName: 'Narasimha Rao',
      occupation: 'Engineer',
      maritalStatus: 'MARRIED',
      parentsPortugueseRegime: false,
      parentsRestOfIndiaGoverned: true,
      parentsRestOfIndiaEvidence: {
        evidenceId: 'ev_roi_leg',
        verificationStatus: 'VERIFIED',
        documentType: 'DOMICILE_CERTIFICATE',
        statutoryFact: 'REST_OF_INDIA_DOMICILE'
      }
    },
    assets: [{
      id: 1,
      type: 'Bank Account / FD',
      desc: 'SBI Savings 4589',
      value: 500000,
      ownershipPercentage: 100,
      allocations: [{ beneficiaryId: 1, percentage: 100 }]
    }],
    beneficiaries: [{ id: 1, name: 'Test Spouse', relation: 'Spouse', age: 38 }],
    residuary: { allocations: [{ beneficiaryId: 1, percentage: 100 }] },
    executor: { name: 'Test Executor', relation: 'Brother' },
    witnesses: [
      { name: 'Dr. Ashok Mehta', address: 'Road No 2, Hyderabad' },
      { name: 'Suresh Nambiar', address: 'High Court Road, Secunderabad' }
    ],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true
  };
}

function makeEval(will, { evaluationId = 'eval_legacy_1', orderId = null } = {}) {
  const snapshotHash = crypto.createHash('sha256').update(canonicalizeWillSnapshot(will)).digest('hex');
  return {
    evaluationId,
    userId: will.userId,
    willId: will.willId,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    orderId,
    jurisdictionStatus: 'GOA_NOT_APPLICABLE',
    jurisdiction: { status: 'GOA_NOT_APPLICABLE', canGenerateWill: true },
    personalLaw: {
      regime: 'HINDU',
      section57Clause: 'SECTION_57_C',
      scheduleIIIApplicable: true,
      requiresLegalReview: false,
      blockers: []
    },
    audit: { isExecutionReady: true, blockers: [] },
    releaseGate: {
      nonGoaEnglishReleaseApproved: true,
      approvalId: 'APR_LEGACY_TEST',
      releaseApprovalHash: crypto.createHash('sha256').update(deterministicCanonicalJson(buildApprovalClaims(APPROVAL_DOC)), 'utf8').digest('hex').toLowerCase()
    }
  };
}

function makeDb({ wills = {}, evaluations = {}, orders = {}, users = {}, releaseApprovals = {} }) {
  const stores = {
    wills: new Map(Object.entries(wills)),
    evaluations: new Map(Object.entries(evaluations)),
    orders: new Map(Object.entries(orders)),
    users: new Map(Object.entries(users)),
    referralCredits: new Map(),
    orderReservations: new Map(),
    releaseApprovals: new Map(Object.entries(releaseApprovals)),
    releaseRevocations: new Map()
  };

  function matches(data, filters) {
    return filters.every(([f, op, v]) => op === '==' && data[f] === v);
  }

  function makeCol(colName, parentWillId = null) {
    const keyFor = (id) => (colName === 'evaluations' ? `${parentWillId}_${id}` : id);
    const col = {
      doc(id) {
        const key = keyFor(id);
        return {
          id,
          _col: colName,
          _key: key,
          async get() {
            const d = stores[colName].get(key);
            return { id, exists: Boolean(d), data: () => (d ? structuredClone(d) : undefined), ref: this };
          },
          async set(val, opts) {
            const prev = stores[colName].get(key);
            stores[colName].set(key, opts?.merge && prev ? { ...prev, ...structuredClone(val) } : structuredClone(val));
          },
          collection(sub) { return makeCol(sub, id); }
        };
      },
      where(field, op, value) {
        const filters = [[field, op, value]];
        const q = {
          _col: colName,
          _filters: filters,
          where(f2, op2, v2) { filters.push([f2, op2, v2]); return q; },
          limit() { return q; },
          async get() {
            const docs = [];
            for (const [id, data] of stores[colName].entries()) {
              if (matches(data, filters)) {
                docs.push({ id, exists: true, data: () => structuredClone(data), ref: col.doc(id) });
              }
            }
            return { empty: docs.length === 0, size: docs.length, docs };
          }
        };
        return q;
      }
    };
    return col;
  }

  return {
    _stores: stores,
    collection: (name) => makeCol(name),
    async runTransaction(fn) {
      const tx = {
        async get(target) { return target.get(); },
        set(ref, val, opts) {
          const prev = stores[ref._col].get(ref._key);
          stores[ref._col].set(ref._key, opts?.merge && prev ? { ...prev, ...structuredClone(val) } : structuredClone(val));
        },
        update(ref, val) {
          const prev = stores[ref._col].get(ref._key) || {};
          stores[ref._col].set(ref._key, { ...prev, ...structuredClone(val) });
        }
      };
      return fn(tx);
    }
  };
}

function makeLegacyLiveOrder({ uid = 'uid_legacy_1', orderId = 'SW_LEGACY_LIVE_01', extra = {} } = {}) {
  // Exact schema observed on all 8 live smartwill-india PAID orders:
  // NO willId, NO cashfreeOrderId, NO cashfreeCustomerId, NO issuedVersionKeys, NO evaluationId.
  return {
    orderId,
    uid,
    status: 'PAID',
    currency: 'INR',
    expectedAmount: 299,
    amount: 299,
    amount_paid: 299,
    paidAt: '2026-10-01T10:00:00.000Z',
    verifiedAt: '2026-10-01T10:00:05.000Z',
    cashfreeSessionId: 'session_mock_test_only',
    plan: 'standard',
    ...extra
  };
}

function createMockReqRes(body) {
  const req = {
    method: 'POST',
    headers: {
      origin: 'https://www.smartwillindia.in',
      authorization: 'Bearer mock_token'
    },
    body
  };
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    getHeader(k) { return this.headers[k]; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
    end() { return this; }
  };
  return { req, res };
}

const VALID_GATE_ENV = {
  NODE_ENV: 'test',
  SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
  SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: 'APR_LEGACY_TEST',
  SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: REAL_RENDERER_SHA,
  SMARTWILL_NON_GOA_RELEASE_KEY_ID: 'KEY_LEGACY_TEST',
  SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: TEST_PUB_PEM,
  SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'leg_uid',
  SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'BAR/1/2026',
  SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'prod_uid'
};

describe('Legacy PAID order without willId must block duplicate checkout (ERR_PAID_ORDER_NEEDS_REVIEW)', () => {
  const prevEnv = {};
  let cfCalls = 0;

  beforeEach(() => {
    cfCalls = 0;
    for (const [k, v] of Object.entries(VALID_GATE_ENV)) {
      prevEnv[k] = process.env[k];
      process.env[k] = v;
    }
    prevEnv.VERCEL_ENV = process.env.VERCEL_ENV;
    delete process.env.VERCEL_ENV;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('1. isValidPaidOrderRecord remains strict (returns false for legacy order missing willId/cashfree fields)', () => {
    const legacy = makeLegacyLiveOrder();
    expect(isValidPaidOrderRecord(legacy, {
      uid: 'uid_legacy_1',
      willId: 'will-uid_legacy_1',
      orderId: 'SW_LEGACY_LIVE_01'
    })).toBe(false);
  });

  it('2. evaluateRepaymentEligibility blocks on any PAID order for this uid with missing/null/empty/non-string willId', async () => {
    for (const [label, extra] of [
      ['omitted', {}],
      ['null', { willId: null }],
      ['empty', { willId: '' }],
      ['whitespace', { willId: '   ' }],
      ['non-string', { willId: 12345 }]
    ]) {
      const db = makeDb({
        orders: { SW_LEGACY_LIVE_01: makeLegacyLiveOrder({ extra }) }
      });
      const res = await evaluateRepaymentEligibility(db, { uid: 'uid_legacy_1', willId: 'will-uid_legacy_1' });
      expect(res.allowed, label).toBe(false);
      expect(res.code, label).toBe('ERR_PAID_ORDER_NEEDS_REVIEW');
      expect(res.httpStatus, label).toBe(409);
      expect(res.orderId, label).toBeNull();
    }
  });

  it('3. evaluateRepaymentEligibility does NOT block when the user PAID order has a different valid willId', async () => {
    const db = makeDb({
      orders: {
        SW_OTHER_WILL: {
          orderId: 'SW_OTHER_WILL',
          uid: 'uid_legacy_1',
          willId: 'will-OTHER',
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'SW_OTHER_WILL',
          cashfreeCustomerId: 'uid_legacy_1',
          paidAt: '2026-10-01T10:00:00.000Z',
          verifiedAt: '2026-10-01T10:00:05.000Z'
        }
      }
    });
    const res = await evaluateRepaymentEligibility(db, { uid: 'uid_legacy_1', willId: 'will-uid_legacy_1' });
    expect(res.allowed).toBe(true);
  });

  it('4. real create-order handler returns 409 ERR_PAID_ORDER_NEEDS_REVIEW with zero Cashfree calls when user has legacy PAID order without willId', async () => {
    const will = makeWill({ uid: 'uid_legacy_1', willId: 'will-uid_legacy_1' });
    const ev = makeEval(will);
    const db = makeDb({
      wills: { [will.willId]: will },
      evaluations: { [`${will.willId}_${ev.evaluationId}`]: ev },
      orders: { SW_LEGACY_LIVE_01: makeLegacyLiveOrder({ uid: will.userId }) },
      users: { [will.userId]: { uid: will.userId, email: 'buyer@example.com' } },
      releaseApprovals: { APR_LEGACY_TEST: APPROVAL_DOC }
    });

    const { req, res } = createMockReqRes({
      name: 'Test Buyer',
      phone: '9876543210',
      plan: 'standard',
      willId: will.willId,
      evaluationId: ev.evaluationId
    });
    await createOrderHandler(req, res, {
      db,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid: will.userId, email: 'buyer@example.com' }),
      cashfree: { appId: 'TEST_APP', secretKey: 'sec' },
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ERR_PAID_ORDER_NEEDS_REVIEW');
    expect(cfCalls).toBe(0);
  });

  it('5. legacy PAID order without willId still blocks even when user also has an exhausted newer PAID order with valid willId', async () => {
    const db = makeDb({
      orders: {
        SW_LEGACY_LIVE_01: makeLegacyLiveOrder({ uid: 'uid_legacy_1' }),
        SW_NEWER_EXHAUSTED: {
          orderId: 'SW_NEWER_EXHAUSTED',
          uid: 'uid_legacy_1',
          willId: 'will-uid_legacy_1',
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'SW_NEWER_EXHAUSTED',
          cashfreeCustomerId: 'uid_legacy_1',
          paidAt: '2026-12-20T10:00:00.000Z',
          verifiedAt: '2026-12-20T10:00:05.000Z',
          versionAllowance: {
            baseVersions: 3,
            issuedSnapshotHashes: ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)]
          }
        }
      }
    });
    const res = await evaluateRepaymentEligibility(db, { uid: 'uid_legacy_1', willId: 'will-uid_legacy_1' });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('ERR_PAID_ORDER_NEEDS_REVIEW');
  });
});
