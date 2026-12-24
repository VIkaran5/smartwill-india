import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

describe('Receipt Email Helper (shared functions/ module)', () => {
  const origKey = process.env.RESEND_API_KEY;
  const origFetch = global.fetch;

  beforeEach(() => {
    process.env.RESEND_API_KEY = 're_test_key_123';
  });

  afterEach(() => {
    if (origKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origKey;
    global.fetch = origFetch;
    vi.restoreAllMocks();
  });

  function createInMemoryOrdersDb(initial = {}) {
    const store = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
    const getDocRef = (id) => ({
      id,
      _kind: 'order',
      async get() {
        const val = store.get(id);
        return { exists: val !== undefined, data: () => (val === undefined ? undefined : structuredClone(val)) };
      },
      async set(data, opts) {
        if (opts?.merge) {
          store.set(id, { ...(store.get(id) || {}), ...structuredClone(data) });
        } else {
          store.set(id, structuredClone(data));
        }
      },
      async update(patch) {
        const cur = store.get(id);
        if (!cur) throw new Error(`Doc ${id} not found`);
        const next = structuredClone(cur);
        for (const [k, v] of Object.entries(patch)) {
          if (k.includes('.')) {
            const parts = k.split('.');
            let target = next;
            for (let i = 0; i < parts.length - 1; i += 1) {
              if (!target[parts[i]] || typeof target[parts[i]] !== 'object') target[parts[i]] = {};
              target = target[parts[i]];
            }
            target[parts[parts.length - 1]] = structuredClone(v);
          } else {
            next[k] = structuredClone(v);
          }
        }
        store.set(id, next);
      }
    });

    let txQueue = Promise.resolve();
    return {
      _store: store,
      collection(name) {
        return {
          doc(id) {
            if (name === 'orders') return getDocRef(id);
            return getDocRef(`${name}/${id}`);
          }
        };
      },
      runTransaction(fn) {
        const next = txQueue.then(async () => {
          const t = {
            async get(ref) { return ref.get(); },
            set(ref, data, opts) { return ref.set(data, opts); },
            update(ref, patch) { return ref.update(patch); }
          };
          return fn(t);
        });
        txQueue = next.catch(() => {});
        return next;
      }
    };
  }

  it('sends nothing for an old PAID order with no receiptEmail field', async () => {
    const { dispatchOrderReceiptEmail } = require('../../functions/receiptEmail.internal.cjs');
    const db = createInMemoryOrdersDb({
      ORD_OLD: { status: 'PAID', amount_paid: 299, email: 'old@example.com', paidAt: '2026-01-01T00:00:00.000Z' }
    });
    const sendEmail = vi.fn().mockResolvedValue({ success: true, provider: 'resend', id: 're_1' });
    const res = await dispatchOrderReceiptEmail({ db, orderId: 'ORD_OLD', sendEmail });
    expect(res.sent).toBe(false);
    expect(res.reason).toBe('LEGACY_NO_RECEIPT_STATE');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(db._store.get('ORD_OLD').receiptEmail).toBeUndefined();
  });

  it('sends exactly once across concurrent calls on a PENDING order', async () => {
    const { dispatchOrderReceiptEmail } = require('../../functions/receiptEmail.internal.cjs');
    const db = createInMemoryOrdersDb({
      ORD_CONC: {
        status: 'PAID',
        amount_paid: 299,
        email: 'buyer@example.com',
        receiptEmail: { status: 'PENDING', attempts: 0 }
      }
    });
    let calls = 0;
    const sendEmail = vi.fn(async () => {
      calls += 1;
      await new Promise(r => setTimeout(r, 25));
      return { success: true, provider: 'resend', id: 're_once_1' };
    });

    const [r1, r2] = await Promise.all([
      dispatchOrderReceiptEmail({ db, orderId: 'ORD_CONC', sendEmail }),
      dispatchOrderReceiptEmail({ db, orderId: 'ORD_CONC', sendEmail })
    ]);
    expect(calls).toBe(1);
    expect([r1.sent, r2.sent].filter(Boolean)).toHaveLength(1);
    expect(db._store.get('ORD_CONC').receiptEmail.status).toBe('SENT');
    expect(db._store.get('ORD_CONC').receiptEmail.providerMessageId).toBe('re_once_1');
    expect(db._store.get('ORD_CONC').receiptEmail.attempts).toBe(1);
  });

  it('records SKIPPED_NO_KEY without consuming an attempt when RESEND_API_KEY is missing', async () => {
    const { dispatchOrderReceiptEmail, sendTransactionEmail } = require('../../functions/receiptEmail.internal.cjs');
    delete process.env.RESEND_API_KEY;
    const db = createInMemoryOrdersDb({
      ORD_NOKEY: {
        status: 'PAID',
        amount_paid: 299,
        email: 'buyer@example.com',
        receiptEmail: { status: 'PENDING', attempts: 0 }
      }
    });
    const res = await dispatchOrderReceiptEmail({ db, orderId: 'ORD_NOKEY', sendEmail: sendTransactionEmail });
    expect(res.sent).toBe(false);
    expect(db._store.get('ORD_NOKEY').receiptEmail.status).toBe('SKIPPED_NO_KEY');
    expect(db._store.get('ORD_NOKEY').receiptEmail.attempts).toBe(0);
  });

  it('marks FAILED on send error or timeout, preserves PAID, retries up to 5 attempts, and stops at 5', async () => {
    const { dispatchOrderReceiptEmail } = require('../../functions/receiptEmail.internal.cjs');
    const db = createInMemoryOrdersDb({
      ORD_FAIL: {
        status: 'PAID',
        amount_paid: 299,
        email: 'buyer@example.com',
        receiptEmail: { status: 'PENDING', attempts: 0 }
      }
    });
    const failingSender = vi.fn().mockResolvedValue({ success: false, provider: 'resend', error: 'HTTP 500' });
    for (let i = 1; i <= 5; i += 1) {
      const r = await dispatchOrderReceiptEmail({ db, orderId: 'ORD_FAIL', sendEmail: failingSender });
      expect(r.sent).toBe(false);
      expect(db._store.get('ORD_FAIL').status).toBe('PAID');
      expect(db._store.get('ORD_FAIL').receiptEmail.status).toBe('FAILED');
      expect(db._store.get('ORD_FAIL').receiptEmail.attempts).toBe(i);
    }
    const r6 = await dispatchOrderReceiptEmail({ db, orderId: 'ORD_FAIL', sendEmail: failingSender });
    expect(r6.sent).toBe(false);
    expect(r6.reason).toBe('MAX_ATTEMPTS_REACHED');
    expect(failingSender).toHaveBeenCalledTimes(5);
  });

  it('reclaims an expired SENDING lease and sends once', async () => {
    const { dispatchOrderReceiptEmail } = require('../../functions/receiptEmail.internal.cjs');
    const db = createInMemoryOrdersDb({
      ORD_LEASE: {
        status: 'PAID',
        amount_paid: 299,
        email: 'buyer@example.com',
        receiptEmail: {
          status: 'SENDING',
          claimId: 'stale_claim',
          leaseExpiresAt: new Date(Date.now() - 60_000).toISOString(),
          attempts: 1
        }
      }
    });
    const sendEmail = vi.fn().mockResolvedValue({ success: true, provider: 'resend', id: 're_reclaimed' });
    const res = await dispatchOrderReceiptEmail({ db, orderId: 'ORD_LEASE', sendEmail });
    expect(res.sent).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(db._store.get('ORD_LEASE').receiptEmail.status).toBe('SENT');
    expect(db._store.get('ORD_LEASE').receiptEmail.attempts).toBe(2);
  });

  it('sends Idempotency-Key header to Resend API', async () => {
    const { sendTransactionEmail } = require('../../functions/receiptEmail.internal.cjs');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 're_idem_1' })
    });
    const res = await sendTransactionEmail({
      to: 'buyer@example.com',
      name: 'Ravi',
      orderId: 'ORD_IDEM_99',
      amount: 299,
      paidAt: '2026-12-24T00:00:00.000Z'
    });
    expect(res).toEqual({ success: true, provider: 'resend', id: 're_idem_1' });
    const [, opts] = global.fetch.mock.calls[0];
    expect(opts.headers['Idempotency-Key']).toBe('receipt-ORD_IDEM_99');
  });

  it('enforces send timeout so a hung email provider never stalls payment verification', async () => {
    const { dispatchOrderReceiptEmail } = require('../../functions/receiptEmail.internal.cjs');
    const db = createInMemoryOrdersDb({
      ORD_TIMEOUT: {
        status: 'PAID',
        amount_paid: 299,
        email: 'buyer@example.com',
        receiptEmail: { status: 'PENDING', attempts: 0 }
      }
    });
    const hungSender = () => new Promise(() => {});
    const res = await dispatchOrderReceiptEmail({
      db,
      orderId: 'ORD_TIMEOUT',
      sendEmail: hungSender,
      timeoutMs: 50
    });
    expect(res.sent).toBe(false);
    expect(db._store.get('ORD_TIMEOUT').receiptEmail.status).toBe('FAILED');
    expect(db._store.get('ORD_TIMEOUT').receiptEmail.lastError).toMatch(/timeout/i);
  });

  it('formats Firestore Timestamp, Date, ISO string, number, and invalid paidAt without ever outputting Invalid Date', async () => {
    const admin = require('firebase-admin');
    const { sendTransactionEmail } = require('../../functions/receiptEmail.internal.cjs');
    const bodies = [];
    global.fetch = vi.fn(async (_url, opts) => {
      bodies.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ id: 're_ts_1' }) };
    });

    const realTs = admin.firestore.Timestamp.fromDate(new Date('2026-12-24T05:30:00.000Z'));
    const cases = [
      realTs,
      { _seconds: 1798089600, _nanoseconds: 0 },
      new Date('2026-12-24T05:30:00.000Z'),
      '2026-12-24T05:30:00.000Z',
      Date.parse('2026-12-24T05:30:00.000Z'),
      'not-a-real-date'
    ];
    for (let i = 0; i < cases.length; i += 1) {
      await sendTransactionEmail({
        to: 'buyer@example.com',
        name: 'Ravi',
        orderId: `ORD_TS_${i}`,
        amount: 299,
        paidAt: cases[i]
      });
    }
    expect(bodies).toHaveLength(cases.length);
    for (const b of bodies) {
      expect(b.html).not.toContain('Invalid Date');
      expect(b.text).not.toContain('Invalid Date');
    }
    expect(bodies[0].text).toContain('24/12/2026');
  });

  it('HTML-escapes customer name (e.g. <a href=x>) inside receipt HTML', () => {
    const { buildReceiptHtml } = require('../../functions/receiptEmail.internal.cjs');
    const html = buildReceiptHtml({
      name: '<a href=x>Click & "Win"</a>',
      orderId: 'ORD_XSS_1',
      amount: 299,
      dateStr: '24/12/2026, 11:00:00 am'
    });
    expect(html).not.toContain('<a href=x>');
    expect(html).toContain('&lt;a href=x&gt;Click &amp; &quot;Win&quot;&lt;/a&gt;');
  });

  it('reconcileOrders looks up customer email from Firebase Auth by order.uid when order has no email field', async () => {
    const { runReconciliation } = require('../../functions/reconcileOrders.js');
    const orderId = 'ORD_RECON_NO_EMAIL';
    const orderDoc = {
      orderId,
      uid: 'uid_auth_lookup_1',
      status: 'PENDING',
      amount: 299,
      expectedAmount: 299,
      currency: 'INR',
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    };
    const db = createInMemoryOrdersDb({ [orderId]: orderDoc });
    const origCollection = db.collection.bind(db);
    db.collection = (name) => {
      if (name === 'orders') {
        return {
          ...origCollection('orders'),
          where() {
            return {
              where() {
                return {
                  limit() {
                    return {
                      async get() {
                        const cur = db._store.get(orderId);
                        return {
                          empty: !cur || cur.status !== 'PENDING',
                          docs: cur ? [{ id: orderId, data: () => structuredClone(cur) }] : []
                        };
                      }
                    };
                  }
                };
              }
            };
          }
        };
      }
      return origCollection(name);
    };
    const sendEmail = vi.fn().mockResolvedValue({ success: true, provider: 'resend', id: 're_recon_1' });
    const getUser = vi.fn().mockResolvedValue({ email: 'auth.user@example.com', displayName: 'Auth User' });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        order_id: orderId,
        order_status: 'PAID',
        order_amount: 299,
        order_currency: 'INR',
        customer_details: { customer_id: 'uid_auth_lookup_1' }
      })
    });

    await runReconciliation({}, {
      db,
      env: {
        GCLOUD_PROJECT: 'smartwill-india-staging-65a7f',
        CASHFREE_ENV: 'SANDBOX',
        CASHFREE_APP_ID: 'TEST_app_12345',
        CASHFREE_SECRET_KEY: 'cfsk_ma_test_secret_12345'
      },
      sendEmail,
      authAdmin: { getUser }
    });
    expect(getUser).toHaveBeenCalledWith('uid_auth_lookup_1');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].to).toBe('auth.user@example.com');
  });
});
