import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function createMockOrdersDb(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  const makeSnap = (id, data) => ({ id, exists: data !== undefined, data: () => (data === undefined ? undefined : structuredClone(data)) });
  const runQuery = (filters) => {
    const docs = [];
    for (const [id, data] of store.entries()) {
      if (filters.every(([field, _op, val]) => data[field] === val)) {
        docs.push(makeSnap(id, data));
      }
    }
    return { empty: docs.length === 0, docs };
  };
  const makeQuery = (filters = []) => ({
    where(field, op, val) {
      return makeQuery([...filters, [field, op, val]]);
    },
    async get() {
      return runQuery(filters);
    },
    _filters: filters
  });

  return {
    _store: store,
    collection(name) {
      if (name === 'orders') {
        return {
          doc(id) {
            return {
              id,
              async get() { return makeSnap(id, store.get(id)); }
            };
          },
          where(field, op, val) {
            return makeQuery([[field, op, val]]);
          }
        };
      }
      return {
        doc(id) { return { id, async get() { return makeSnap(id, undefined); } }; }
      };
    },
    async runTransaction(fn) {
      const t = {
        async get(target) {
          if (target && Array.isArray(target._filters)) {
            return runQuery(target._filters);
          }
          return target.get();
        }
      };
      return fn(t);
    }
  };
}

function validPaidOrder(overrides = {}) {
  const uid = overrides.uid || 'uid_alice';
  const orderId = overrides.orderId || 'SW_ORD_ALICE_1';
  return {
    orderId,
    uid,
    willId: `will-${uid}`,
    status: 'PAID',
    currency: 'INR',
    expectedAmount: 299,
    amount: 299,
    amount_paid: 299,
    cashfreeOrderId: orderId,
    cashfreeCustomerId: uid,
    paidAt: '2026-12-20T10:00:00.000Z',
    verifiedAt: '2026-12-20T10:00:05.000Z',
    ...overrides
  };
}

describe('New-device paid order recovery & single repayment gate', () => {
  it('blocks paying again with ERR_WILL_ALREADY_PAID when a valid PAID order exists for uid+willId', async () => {
    const { evaluateRepaymentEligibility } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_ALICE_1: validPaidOrder()
    });
    const res = await evaluateRepaymentEligibility(db, { uid: 'uid_alice', willId: 'will-uid_alice' });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('ERR_WILL_ALREADY_PAID');
    expect(res.orderId).toBe('SW_ORD_ALICE_1');
  });

  it('blocks paying again with ERR_PAID_ORDER_NEEDS_REVIEW (contact support) when ANY PAID order fails strict validation', async () => {
    const { evaluateRepaymentEligibility } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_BAD: validPaidOrder({ orderId: 'SW_ORD_BAD', paidAt: null }) // missing paidAt
    });
    const res = await evaluateRepaymentEligibility(db, { uid: 'uid_alice', willId: 'will-uid_alice' });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('ERR_PAID_ORDER_NEEDS_REVIEW');
    expect(res.message).toMatch(/contact support/i);
  });

  it('allows payment when no PAID order exists for this uid+willId (ignoring other users and other Wills)', async () => {
    const { evaluateRepaymentEligibility } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_BOB: validPaidOrder({ orderId: 'SW_ORD_BOB', uid: 'uid_bob' }),
      SW_ORD_OTHER_WILL: validPaidOrder({ orderId: 'SW_ORD_OTHER_WILL', uid: 'uid_alice', willId: 'will-other' })
    });
    const res = await evaluateRepaymentEligibility(db, { uid: 'uid_alice', willId: 'will-uid_alice' });
    expect(res.allowed).toBe(true);
    expect(res.orderId).toBeNull();
  });

  it('recovers latest valid PAID order for evaluate-legal when orderId is omitted', async () => {
    const { resolveAuthoritativePaidOrderForEvaluation } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_OLDER: validPaidOrder({ orderId: 'SW_ORD_OLDER', paidAt: '2026-12-01T10:00:00.000Z' }),
      SW_ORD_NEWER: validPaidOrder({ orderId: 'SW_ORD_NEWER', paidAt: '2026-12-22T10:00:00.000Z' })
    });
    const res = await resolveAuthoritativePaidOrderForEvaluation(db, {
      uid: 'uid_alice',
      willId: 'will-uid_alice',
      requestedOrderId: null
    });
    expect(res.isVerifiedPaid).toBe(true);
    expect(res.orderId).toBe('SW_ORD_NEWER');
  });

  it('Option A: strictly rejects an invalid/cross-user explicit orderId on server (no fallback), and recovers only when orderId is omitted', async () => {
    const { resolveAuthoritativePaidOrderForEvaluation } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_BOB: validPaidOrder({ orderId: 'SW_ORD_BOB', uid: 'uid_bob' }),
      SW_ORD_ALICE_VALID: validPaidOrder({ orderId: 'SW_ORD_ALICE_VALID', uid: 'uid_alice' })
    });
    const explicitInvalid = await resolveAuthoritativePaidOrderForEvaluation(db, {
      uid: 'uid_alice',
      willId: 'will-uid_alice',
      requestedOrderId: 'SW_ORD_BOB'
    });
    expect(explicitInvalid.isVerifiedPaid).toBe(false);
    expect(explicitInvalid.orderId).toBeNull();

    const omittedRecovery = await resolveAuthoritativePaidOrderForEvaluation(db, {
      uid: 'uid_alice',
      willId: 'will-uid_alice',
      requestedOrderId: null
    });
    expect(omittedRecovery.isVerifiedPaid).toBe(true);
    expect(omittedRecovery.orderId).toBe('SW_ORD_ALICE_VALID');
  });

  it('allows download with a valid PAID order even if another PAID record for this Will is invalid (invalid only blocks create-order)', async () => {
    const { resolveAuthoritativePaidOrderForEvaluation, evaluateRepaymentEligibility } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_BROKEN: validPaidOrder({ orderId: 'SW_ORD_BROKEN', paidAt: null }),
      SW_ORD_GOOD: validPaidOrder({ orderId: 'SW_ORD_GOOD', paidAt: '2026-12-22T10:00:00.000Z' })
    });
    const evalRes = await resolveAuthoritativePaidOrderForEvaluation(db, {
      uid: 'uid_alice',
      willId: 'will-uid_alice',
      requestedOrderId: null
    });
    expect(evalRes.isVerifiedPaid).toBe(true);
    expect(evalRes.orderId).toBe('SW_ORD_GOOD');

    const repayRes = await evaluateRepaymentEligibility(db, { uid: 'uid_alice', willId: 'will-uid_alice' });
    expect(repayRes.allowed).toBe(false);
    expect(repayRes.code).toBe('ERR_PAID_ORDER_NEEDS_REVIEW');
  });

  it('returns false/null when client passes another user\'s orderId and caller has NO valid PAID order of their own', async () => {
    const { resolveAuthoritativePaidOrderForEvaluation } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_BOB: validPaidOrder({ orderId: 'SW_ORD_BOB', uid: 'uid_bob' })
    });
    const res = await resolveAuthoritativePaidOrderForEvaluation(db, {
      uid: 'uid_alice',
      willId: 'will-uid_alice',
      requestedOrderId: 'SW_ORD_BOB'
    });
    expect(res.isVerifiedPaid).toBe(false);
    expect(res.orderId).toBeNull();
  });

  it('order marked PAID by real runReconciliation passes isValidPaidOrderRecord', async () => {
    const { runReconciliation } = require('../../functions/reconcileOrders.js');
    const { isValidPaidOrderRecord } = require('../../api/_lib/payments/paidOrderLookup.js');
    const orderId = 'SW_ORD_RECON_VALID_1';
    const uid = 'uid_recon_buyer';
    const willId = `will-${uid}`;
    const store = new Map([[orderId, {
      orderId,
      uid,
      willId,
      status: 'PENDING',
      currency: 'INR',
      expectedAmount: 299,
      amount: 299,
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    }]]);
    const makeRef = (col, id) => ({
      id,
      async get() {
        const d = col === 'orders' ? store.get(id) : undefined;
        return { id, exists: d !== undefined, data: () => (d === undefined ? undefined : structuredClone(d)) };
      },
      async update(patch) {
        if (col === 'orders') {
          const resolved = {};
          for (const [k, v] of Object.entries(patch)) {
            resolved[k] = (v && typeof v === 'object' && v.constructor && v.constructor.name === 'ServerTimestampTransform')
              ? new Date().toISOString()
              : v;
          }
          store.set(id, { ...store.get(id), ...resolved });
        }
      },
      async set() {}
    });
    const db = {
      collection(col) {
        return {
          doc: (id) => makeRef(col, id),
          where() {
            return {
              where() {
                return {
                  limit() {
                    return {
                      async get() {
                        const d = store.get(orderId);
                        return { empty: false, docs: [{ id: orderId, data: () => structuredClone(d) }] };
                      }
                    };
                  }
                };
              }
            };
          }
        };
      },
      async runTransaction(fn) {
        return fn({
          get: (ref) => ref.get(),
          update: (ref, patch) => ref.update(patch),
          set: (ref, data, opts) => ref.set(data, opts)
        });
      }
    };
    const origFetch = global.fetch;
    global.fetch = async () => ({
      ok: true,
      json: async () => ({
        order_id: orderId,
        order_status: 'PAID',
        order_amount: 299,
        order_currency: 'INR',
        customer_details: { customer_id: uid }
      })
    });
    try {
      await runReconciliation({}, {
        db,
        env: {
          GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
          CASHFREE_ENV: 'SANDBOX',
          CASHFREE_APP_ID: 'TEST_app_12345',
          CASHFREE_SECRET_KEY: 'cfsk_ma_test_secret_12345'
        },
        sendEmail: async () => ({ success: true, provider: 'resend', id: 're_ok' }),
        authAdmin: { getUser: async () => ({ email: 'recon@example.com' }) }
      });
    } finally {
      global.fetch = origFetch;
    }
    const stored = store.get(orderId);
    expect(stored.status).toBe('PAID');
    expect(isValidPaidOrderRecord(stored, { uid, willId, orderId })).toBe(true);
  });

  it('never leaks or accepts a client orderId with invalid settlement evidence', async () => {
    const { resolveAuthoritativePaidOrderForEvaluation } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_TAMPERED: validPaidOrder({ orderId: 'SW_ORD_TAMPERED', amount_paid: 1 })
    });
    const res = await resolveAuthoritativePaidOrderForEvaluation(db, {
      uid: 'uid_alice',
      willId: 'will-uid_alice',
      requestedOrderId: 'SW_ORD_TAMPERED'
    });
    expect(res.isVerifiedPaid).toBe(false);
    expect(res.orderId).toBeNull();
  });
});
