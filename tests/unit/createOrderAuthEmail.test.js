import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const createOrderHandler = require('../../api/create-order.js');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    end() { return this; }
  };
}

function makeChainableQuery(docs = []) {
  const q = {
    where: () => q,
    limit: () => q,
    get: async () => ({ empty: docs.length === 0, docs })
  };
  return q;
}

function buildOrderTestHarness(uid, willId) {
  const evaluationId = `eval_auth_email_${uid}`;
  const willData = {
    userId: uid,
    willId,
    personal: {
      fullName: 'Antonio Fernandes',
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
      desc: 'SBI Panaji Savings Account',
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
  const snapshotHash = crypto.createHash('sha256').update(canonicalizeWillSnapshot(willData), 'utf8').digest('hex');
  const evalData = {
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
        determinationId: 'det_auth_email_001',
        verifiedAt: '2026-12-02T12:00:00.000Z',
        evidenceRefs: [{ evidenceId: 'ev_1', verificationId: 'ver_1' }]
      },
      itemizedAssets: [
        { id: 'ast-1', legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP', testatorPercentage: 100, testatorValue: 1000000 }
      ]
    },
    releaseGate: { nonGoaEnglishReleaseApproved: true, scope: 'GOA_SECTION_333_NOT_GATED' }
  };

  let persistedOrder = null;
  let cashfreePayload = null;

  const mockDb = {
    collection(col) {
      if (col === 'orders') {
        return {
          doc: (id) => ({
            _col: 'orders',
            _id: id,
            get: async () => ({ exists: false, data: () => ({}) }),
            update: vi.fn(async (patch) => {
              if (persistedOrder) persistedOrder = { ...persistedOrder, ...patch };
            })
          }),
          where: () => makeChainableQuery([])
        };
      }
      if (col === 'wills') {
        return {
          doc: () => ({
            get: async () => ({ exists: true, data: () => structuredClone(willData) }),
            collection: () => ({
              doc: () => ({
                _col: 'evaluations',
                get: async () => ({ exists: true, data: () => structuredClone(evalData) })
              })
            })
          })
        };
      }
      return {
        doc: (id) => ({
          _col: col,
          _id: id,
          get: async () => ({ exists: false, data: () => ({}) })
        })
      };
    },
    runTransaction: async (fn) => {
      const tx = {
        get: async (ref) => (ref && typeof ref.get === 'function' ? ref.get() : { exists: false, data: () => ({}) }),
        set: (ref, data) => {
          if (ref && ref._col === 'orders') persistedOrder = structuredClone(data);
        },
        update: vi.fn(),
        delete: vi.fn()
      };
      return fn(tx);
    }
  };

  const mockFetch = vi.fn(async (_url, opts) => {
    cashfreePayload = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        cf_order_id: 'cf_auth_email_1',
        order_id: cashfreePayload.order_id,
        payment_session_id: 'session_auth_email_1',
        order_status: 'ACTIVE'
      })
    };
  });

  const cashfree = {
    env: {
      NODE_ENV: 'test',
      CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
      CASHFREE_CLIENT_ID: 'TEST_APP_123456',
      CASHFREE_SECRET_KEY: 'test_secret_key'
    },
    baseUrl: 'https://sandbox.cashfree.com',
    appId: 'TEST_APP_123456',
    secretKey: 'test_secret_key'
  };

  return {
    evaluationId,
    mockDb,
    mockFetch,
    cashfree,
    getPersistedOrder: () => persistedOrder,
    getCashfreePayload: () => cashfreePayload
  };
}

describe('api/create-order.js — order email strictly sourced from signed-in auth record', () => {
  it('1. uses auth.email and ignores spoofed req.body.email', async () => {
    const uid = 'usr_email_verified';
    const willId = 'will_email_verified';
    const h = buildOrderTestHarness(uid, willId);
    const res = makeRes();

    await createOrderHandler(
      {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId, evaluationId: h.evaluationId, name: 'Alice', phone: '9876543210', email: 'attacker@evil.example' }
      },
      res,
      {
        db: h.mockDb,
        fetch: h.mockFetch,
        verifyAuth: async () => ({ uid, email: 'alice@verified.example' }),
        cashfree: h.cashfree,
        skipRateLimit: true
      }
    );

    expect(res.statusCode).toBe(200);
    expect(h.getPersistedOrder().email).toBe('alice@verified.example');
    expect(h.getCashfreePayload().customer_details.customer_email).toBe('alice@verified.example');
  });

  it('2. phone-only / no-email user ignores req.body.email, stores null, omits customer_email from Cashfree, and checkout succeeds', async () => {
    const uid = 'usr_phone_only';
    const willId = 'will_phone_only';
    const h = buildOrderTestHarness(uid, willId);
    const res = makeRes();

    await createOrderHandler(
      {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId, evaluationId: h.evaluationId, name: 'Ravi', phone: '9876543210', email: 'attacker@evil.example' }
      },
      res,
      {
        db: h.mockDb,
        fetch: h.mockFetch,
        verifyAuth: async () => ({ uid }),
        authAdmin: { getUser: async () => ({ uid }) },
        cashfree: h.cashfree,
        skipRateLimit: true
      }
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.payment_session_id).toBe('session_auth_email_1');
    expect(h.getPersistedOrder().email).toBeNull();
    expect('customer_email' in h.getCashfreePayload().customer_details).toBe(false);
    expect(h.getCashfreePayload().customer_details.customer_phone).toBe('9876543210');
  });

  it('3. falls back to server-side authAdmin.getUser(uid) when ID token lacks email claim (never req.body.email)', async () => {
    const uid = 'usr_auth_lookup';
    const willId = 'will_auth_lookup';
    const h = buildOrderTestHarness(uid, willId);
    const res = makeRes();
    const getUser = vi.fn(async () => ({ uid, email: 'bob@authrecord.example' }));

    await createOrderHandler(
      {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId, evaluationId: h.evaluationId, name: 'Bob', phone: '9876543210', email: 'attacker@evil.example' }
      },
      res,
      {
        db: h.mockDb,
        fetch: h.mockFetch,
        verifyAuth: async () => ({ uid, email: '' }),
        authAdmin: { getUser },
        cashfree: h.cashfree,
        skipRateLimit: true
      }
    );

    expect(res.statusCode).toBe(200);
    expect(getUser).toHaveBeenCalledWith(uid);
    expect(h.getPersistedOrder().email).toBe('bob@authrecord.example');
    expect(h.getCashfreePayload().customer_details.customer_email).toBe('bob@authrecord.example');
  });

  it('4. rejects placeholder customer@smartwill.in and whitespace emails from auth/body', async () => {
    const uid = 'usr_placeholder';
    const willId = 'will_placeholder';
    const h = buildOrderTestHarness(uid, willId);
    const res = makeRes();

    await createOrderHandler(
      {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId, evaluationId: h.evaluationId, name: 'Carol', phone: '9876543210', email: 'attacker@evil.example' }
      },
      res,
      {
        db: h.mockDb,
        fetch: h.mockFetch,
        verifyAuth: async () => ({ uid, email: 'customer@smartwill.in' }),
        authAdmin: { getUser: async () => ({ uid, email: '   ' }) },
        cashfree: h.cashfree,
        skipRateLimit: true
      }
    );

    expect(res.statusCode).toBe(200);
    expect(h.getPersistedOrder().email).toBeNull();
    expect('customer_email' in h.getCashfreePayload().customer_details).toBe(false);
  });

  it('5. when authAdmin.getUser fails transiently, does NOT fall back to req.body.email or break checkout', async () => {
    const uid = 'usr_auth_err';
    const willId = 'will_auth_err';
    const h = buildOrderTestHarness(uid, willId);
    const res = makeRes();

    await createOrderHandler(
      {
        method: 'POST',
        headers: { origin: 'https://www.smartwillindia.in' },
        body: { willId, evaluationId: h.evaluationId, name: 'Dave', phone: '9876543210', email: 'attacker@evil.example' }
      },
      res,
      {
        db: h.mockDb,
        fetch: h.mockFetch,
        verifyAuth: async () => ({ uid }),
        authAdmin: { getUser: async () => { throw new Error('Transient Auth RPC failure'); } },
        cashfree: h.cashfree,
        skipRateLimit: true
      }
    );

    expect(res.statusCode).toBe(200);
    expect(h.getPersistedOrder().email).toBeNull();
    expect('customer_email' in h.getCashfreePayload().customer_details).toBe(false);
  });

  it('6. Android Capacitor origin without email succeeds with email: null and omits customer_email', async () => {
    const uid = 'usr_android_no_email';
    const willId = 'will_android_no_email';
    const h = buildOrderTestHarness(uid, willId);
    const res = makeRes();

    await createOrderHandler(
      {
        method: 'POST',
        headers: { origin: 'https://localhost' },
        body: { willId, evaluationId: h.evaluationId, name: 'Suresh', phone: '9876543210' }
      },
      res,
      {
        db: h.mockDb,
        fetch: h.mockFetch,
        verifyAuth: async () => ({ uid }),
        authAdmin: { getUser: async () => ({ uid }) },
        cashfree: h.cashfree,
        skipRateLimit: true
      }
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.payment_session_id).toBe('session_auth_email_1');
    expect(h.getPersistedOrder().email).toBeNull();
    expect('customer_email' in h.getCashfreePayload().customer_details).toBe(false);
    expect(h.getCashfreePayload().order_meta.return_url).toBe('https://www.smartwillindia.in/pay.html?order_id={order_id}');
  });
});
