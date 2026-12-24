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

  it('ignores a client-supplied orderId that belongs to another user or Will without leaking it', async () => {
    const { resolveAuthoritativePaidOrderForEvaluation } = require('../../api/_lib/payments/paidOrderLookup.js');
    const db = createMockOrdersDb({
      SW_ORD_BOB: validPaidOrder({ orderId: 'SW_ORD_BOB', uid: 'uid_bob' }),
      SW_ORD_ALICE_VALID: validPaidOrder({ orderId: 'SW_ORD_ALICE_VALID', uid: 'uid_alice' })
    });
    const res = await resolveAuthoritativePaidOrderForEvaluation(db, {
      uid: 'uid_alice',
      willId: 'will-uid_alice',
      requestedOrderId: 'SW_ORD_BOB'
    });
    expect(res.isVerifiedPaid).toBe(false);
    expect(res.orderId).toBeNull();
    expect(res.order).toBeNull();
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
