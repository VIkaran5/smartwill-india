import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const createOrderHandler = require('../../api/create-order.js');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
const { deterministicCanonicalJson, computeRendererSha256, buildApprovalClaims } = require('../../api/_lib/validation/releaseApprovalValidator.js');
const { createCashfreeOrderSession } = await import('../../js/services/payment.js');

const REAL_RENDERER_SHA = computeRendererSha256();
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const TEST_PUB_PEM = publicKey.export({ type: 'spki', format: 'pem' }).trim().replace(/\n/g, '\\n');

function createMockReqRes(body, { uid = 'uid_bugj' } = {}) {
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

function makeApproval() {
  const doc = {
    approvalId: 'APR_BUGJ_TEST',
    approvedByLegal: true,
    approvedByProduct: true,
    keyAlgorithm: 'Ed25519',
    keyId: 'KEY_BUGJ_TEST',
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

function makeWill({ uid = 'uid_bugj', willId = 'will-uid_bugj' } = {}) {
  return {
    userId: uid,
    willId,
    personal: {
      fullName: 'Vikram Rao',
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
        evidenceId: 'ev_roi_bugj',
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

function makeEval(will, { evaluationId = 'eval_bugj_1', orderId = null, checkoutOrderId = undefined } = {}) {
  const snapshotHash = crypto.createHash('sha256').update(canonicalizeWillSnapshot(will)).digest('hex');
  return {
    evaluationId,
    userId: will.userId,
    willId: will.willId,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    orderId,
    ...(checkoutOrderId !== undefined ? { checkoutOrderId } : {}),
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
      approvalId: 'APR_BUGJ_TEST',
      releaseApprovalHash: crypto.createHash('sha256').update(deterministicCanonicalJson(buildApprovalClaims(APPROVAL_DOC)), 'utf8').digest('hex').toLowerCase()
    }
  };
}

function makeDb({ wills = {}, evaluations = {}, orders = {}, users = {}, referralCredits = {}, releaseApprovals = {} }) {
  const stores = {
    wills: new Map(Object.entries(wills)),
    evaluations: new Map(Object.entries(evaluations)),
    orders: new Map(Object.entries(orders)),
    users: new Map(Object.entries(users)),
    referralCredits: new Map(Object.entries(referralCredits)),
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
            const d = stores[colName]?.get(key);
            return { exists: d !== undefined, id, data: () => (d !== undefined ? structuredClone(d) : undefined) };
          },
          async update(patch) {
            const cur = stores[colName].get(key) || {};
            stores[colName].set(key, { ...cur, ...structuredClone(patch) });
          },
          async set(val, opts) {
            const cur = (opts && opts.merge && stores[colName].get(key)) || {};
            stores[colName].set(key, { ...cur, ...structuredClone(val) });
          },
          collection(sub) {
            if (colName === 'wills' && sub === 'evaluations') return makeCol('evaluations', id);
            throw new Error(`Unexpected subcollection ${colName}/${sub}`);
          }
        };
      },
      where(f, op, v) {
        const filters = [[f, op, v]];
        const q = {
          where(f2, op2, v2) { filters.push([f2, op2, v2]); return q; },
          limit() { return q; },
          async get() {
            const docs = [];
            for (const [k, d] of stores[colName].entries()) {
              if (matches(d, filters)) {
                docs.push({ id: k, ref: col.doc(k), data: () => structuredClone(d) });
              }
            }
            return { empty: docs.length === 0, docs };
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
        get: (target) => target.get(),
        set: (ref, val, opts) => {
          const cur = (opts && opts.merge && stores[ref._col].get(ref._key)) || {};
          stores[ref._col].set(ref._key, { ...cur, ...structuredClone(val) });
        },
        update: (ref, patch) => {
          const cur = stores[ref._col].get(ref._key) || {};
          stores[ref._col].set(ref._key, { ...cur, ...structuredClone(patch) });
        },
        delete: (ref) => {
          stores[ref._col].delete(ref._key);
        }
      };
      return fn(tx);
    }
  };
}

function makePaidOrder({ orderId, uid = 'uid_bugj', willId = 'will-uid_bugj', issuedHashes = [], overrides = {} }) {
  return {
    orderId,
    uid,
    willId,
    status: 'PAID',
    currency: 'INR',
    expectedAmount: 299,
    amount: 299,
    amount_paid: 299,
    cashfreeOrderId: orderId,
    cashfreeCustomerId: uid,
    paidAt: '2026-12-28T05:00:00.000Z',
    verifiedAt: '2026-12-28T05:00:05.000Z',
    versionAllowance: {
      baseVersions: 3,
      referralBonusGranted: false,
      referralBonusOrderId: null,
      referralBonusRevoked: false,
      issuedSnapshotHashes: issuedHashes
    },
    ...overrides
  };
}

const VALID_GATE_ENV = {
  NODE_ENV: 'test',
  SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
  SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: 'APR_BUGJ_TEST',
  SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: REAL_RENDERER_SHA,
  SMARTWILL_NON_GOA_RELEASE_KEY_ID: 'KEY_BUGJ_TEST',
  SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: TEST_PUB_PEM,
  SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'leg_uid',
  SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'BAR/1/2026',
  SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'prod_uid'
};

describe('Bug J: create-order with evaluate-legal auto-bound paid orderId', () => {
  const prevEnv = {};
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    for (const [k, v] of Object.entries(VALID_GATE_ENV)) {
      prevEnv[k] = process.env[k];
      process.env[k] = v;
    }
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    globalThis.fetch = origFetch;
  });

  it('J1: returns 409 ERR_WILL_ALREADY_PAID with orderId (not ERR_EVALUATION_ALREADY_BOUND_TO_ORDER) when eval is auto-bound to an active PAID order', async () => {
    const will = makeWill();
    const ev = makeEval(will, { evaluationId: 'eval_auto_bound_active', orderId: 'SW_PAID_ACTIVE' });
    const db = makeDb({
      wills: { [will.willId]: will },
      evaluations: { [`${will.willId}_${ev.evaluationId}`]: ev },
      orders: { SW_PAID_ACTIVE: makePaidOrder({ orderId: 'SW_PAID_ACTIVE', issuedHashes: ['1'.repeat(64)] }) },
      users: { [will.userId]: {} },
      releaseApprovals: { APR_BUGJ_TEST: APPROVAL_DOC }
    });
    let cfCalls = 0;
    const { req, res } = createMockReqRes({ willId: will.willId, evaluationId: ev.evaluationId, name: 'Vikram Rao', phone: '9848012345' });
    await createOrderHandler(req, res, {
      db,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid: will.userId, email: 'v@example.com' }),
      cashfree: { appId: 'TEST_APP', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(cfCalls).toBe(0);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ERR_WILL_ALREADY_PAID');
    expect(res.body.alreadyPaid).toBe(true);
    expect(res.body.orderId).toBe('SW_PAID_ACTIVE');
  });

  it('J2: createCashfreeOrderSession preserves alreadyPaid and orderId on 409 ERR_WILL_ALREADY_PAID', async () => {
    window.currentUser = { uid: 'uid_bugj', getIdToken: async () => 'tok' };
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 409,
      text: async () => JSON.stringify({
        error: 'This Will is already paid (2 edits remaining).',
        code: 'ERR_WILL_ALREADY_PAID',
        blockerCode: 'ERR_WILL_ALREADY_PAID',
        alreadyPaid: true,
        orderId: 'SW_PAID_ACTIVE',
        canGenerateWill: true,
        eligibleForCheckout: false
      })
    }));
    const out = await createCashfreeOrderSession('Vikram Rao', 'v@example.com', '9848012345', 'uid_bugj', 'standard', 'will-uid_bugj', 'eval_1');
    expect(out.code).toBe('ERR_WILL_ALREADY_PAID');
    expect(out.alreadyPaid).toBe(true);
    expect(out.orderId).toBe('SW_PAID_ACTIVE');
  });

  it('J3: allows fresh ₹299 checkout when eval is auto-bound to an EXHAUSTED valid PAID order, preserves eval.orderId, blocks replay, and releases checkoutOrderId on 4xx', async () => {
    const will = makeWill();
    const ev = makeEval(will, { evaluationId: 'eval_auto_bound_exhausted', orderId: 'SW_PAID_EXHAUSTED' });
    const db = makeDb({
      wills: { [will.willId]: will },
      evaluations: { [`${will.willId}_${ev.evaluationId}`]: ev },
      orders: {
        SW_PAID_EXHAUSTED: makePaidOrder({
          orderId: 'SW_PAID_EXHAUSTED',
          issuedHashes: ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)]
        })
      },
      users: { [will.userId]: {} },
      releaseApprovals: { APR_BUGJ_TEST: APPROVAL_DOC }
    });

    // 4xx rejection releases checkoutOrderId while preserving eval.orderId
    const fail400 = createMockReqRes({ willId: will.willId, evaluationId: ev.evaluationId, name: 'Vikram Rao', phone: '9848012345' });
    await createOrderHandler(fail400.req, fail400.res, {
      db,
      fetch: async () => ({ ok: false, status: 400, json: async () => ({ message: 'bad req' }) }),
      verifyAuth: async () => ({ uid: will.userId, email: 'v@example.com' }),
      cashfree: { appId: 'TEST_APP', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(fail400.res.statusCode).toBe(400);
    const evalAfter400 = db._stores.evaluations.get(`${will.willId}_${ev.evaluationId}`);
    expect(evalAfter400.orderId).toBe('SW_PAID_EXHAUSTED');
    expect(evalAfter400.checkoutOrderId).toBeNull();

    // Retry succeeds -> binds checkoutOrderId, leaves eval.orderId intact for old PDF re-downloads
    let cfCalls = 0;
    const okAttempt = createMockReqRes({ willId: will.willId, evaluationId: ev.evaluationId, name: 'Vikram Rao', phone: '9848012345' });
    await createOrderHandler(okAttempt.req, okAttempt.res, {
      db,
      fetch: async (_u, opts) => {
        cfCalls++;
        const p = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ order_id: p.order_id, payment_session_id: `sess_${p.order_id}` }) };
      },
      verifyAuth: async () => ({ uid: will.userId, email: 'v@example.com' }),
      cashfree: { appId: 'TEST_APP', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(okAttempt.res.statusCode).toBe(200);
    expect(cfCalls).toBe(1);
    const evalAfterOk = db._stores.evaluations.get(`${will.willId}_${ev.evaluationId}`);
    expect(evalAfterOk.orderId).toBe('SW_PAID_EXHAUSTED');
    expect(evalAfterOk.checkoutOrderId).toBe(okAttempt.res.body.order_id);

    // Replay of the same evaluation MUST still fail closed with 409 ERR_EVALUATION_ALREADY_BOUND_TO_ORDER
    const replay = createMockReqRes({ willId: will.willId, evaluationId: ev.evaluationId, name: 'Vikram Rao', phone: '9848012345' });
    await createOrderHandler(replay.req, replay.res, {
      db,
      fetch: async () => { cfCalls++; return { ok: true, json: async () => ({}) }; },
      verifyAuth: async () => ({ uid: will.userId, email: 'v@example.com' }),
      cashfree: { appId: 'TEST_APP', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(replay.res.statusCode).toBe(409);
    expect(replay.res.body.code).toBe('ERR_EVALUATION_ALREADY_BOUND_TO_ORDER');
    expect(cfCalls).toBe(1);
  });

  it('J4: non-paid bound orderId (PENDING) still rejects with 409 ERR_EVALUATION_ALREADY_BOUND_TO_ORDER', async () => {
    const will = makeWill();
    const ev = makeEval(will, { evaluationId: 'eval_pending_bound', orderId: 'SW_PENDING_1' });
    const db = makeDb({
      wills: { [will.willId]: will },
      evaluations: { [`${will.willId}_${ev.evaluationId}`]: ev },
      orders: { SW_PENDING_1: { orderId: 'SW_PENDING_1', uid: will.userId, willId: will.willId, status: 'PENDING' } },
      users: { [will.userId]: {} },
      releaseApprovals: { APR_BUGJ_TEST: APPROVAL_DOC }
    });
    const { req, res } = createMockReqRes({ willId: will.willId, evaluationId: ev.evaluationId, name: 'Vikram Rao', phone: '9848012345' });
    await createOrderHandler(req, res, {
      db,
      fetch: async () => { throw new Error('must not call cashfree'); },
      verifyAuth: async () => ({ uid: will.userId, email: 'v@example.com' }),
      cashfree: { appId: 'TEST_APP', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ERR_EVALUATION_ALREADY_BOUND_TO_ORDER');
  });

  it('J5: broken/invalid PAID record returns 409 ERR_PAID_ORDER_NEEDS_REVIEW instead of ERR_EVALUATION_ALREADY_BOUND_TO_ORDER', async () => {
    const will = makeWill();
    const ev = makeEval(will, { evaluationId: 'eval_broken_paid', orderId: 'SW_BROKEN_PAID' });
    const db = makeDb({
      wills: { [will.willId]: will },
      evaluations: { [`${will.willId}_${ev.evaluationId}`]: ev },
      orders: { SW_BROKEN_PAID: { orderId: 'SW_BROKEN_PAID', uid: will.userId, willId: will.willId, status: 'PAID', amount: 1 } },
      users: { [will.userId]: {} },
      releaseApprovals: { APR_BUGJ_TEST: APPROVAL_DOC }
    });
    const { req, res } = createMockReqRes({ willId: will.willId, evaluationId: ev.evaluationId, name: 'Vikram Rao', phone: '9848012345' });
    await createOrderHandler(req, res, {
      db,
      fetch: async () => { throw new Error('must not call cashfree'); },
      verifyAuth: async () => ({ uid: will.userId, email: 'v@example.com' }),
      cashfree: { appId: 'TEST_APP', secretKey: 'sec' },
      skipRateLimit: true
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ERR_PAID_ORDER_NEEDS_REVIEW');
  });
});
