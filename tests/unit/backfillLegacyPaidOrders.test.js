import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(process.cwd());
const SCRIPT_PATH = path.join(ROOT, 'scripts', 'backfillLegacyPaidOrders.cjs');

function makeLegacyOrder(overrides = {}) {
  const uid = overrides.uid || 'uid_leg_1';
  const orderId = overrides.orderId || 'SW_LEGACY_001';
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
    cashfreeSessionId: 'session_fake',
    plan: 'standard',
    ...overrides
  };
}

function makeFakeDb({ orders = {}, wills = {}, drafts = {} } = {}) {
  const stores = {
    orders: new Map(Object.entries(orders).map(([k, v]) => [k, structuredClone(v)])),
    wills: new Map(Object.entries(wills).map(([k, v]) => [k, structuredClone(v)])),
    drafts: new Map(Object.entries(drafts).map(([k, v]) => [k, structuredClone(v)]))
  };
  let writeCount = 0;

  function matches(data, filters) {
    return filters.every(([f, op, v]) => op === '==' && data[f] === v);
  }

  return {
    _stores: stores,
    getWriteCount: () => writeCount,
    collection(colName) {
      if (colName === 'users') {
        return {
          doc(uid) {
            return {
              collection(sub) {
                if (sub !== 'drafts') throw new Error(`unexpected subcol ${sub}`);
                return {
                  doc(draftId) {
                    return {
                      async get() {
                        const d = stores.drafts.get(`${uid}/${draftId}`);
                        return { id: draftId, exists: Boolean(d), data: () => (d ? structuredClone(d) : undefined) };
                      }
                    };
                  }
                };
              }
            };
          }
        };
      }
      return {
        doc(id) {
          return {
            id,
            async get() {
              const d = stores[colName].get(id);
              return { id, exists: Boolean(d), data: () => (d ? structuredClone(d) : undefined), ref: this };
            },
            async update(patch) {
              writeCount += 1;
              const prev = stores[colName].get(id) || {};
              stores[colName].set(id, { ...prev, ...structuredClone(patch) });
            },
            async set(val, opts) {
              writeCount += 1;
              const prev = stores[colName].get(id);
              stores[colName].set(id, opts?.merge && prev ? { ...prev, ...structuredClone(val) } : structuredClone(val));
            }
          };
        },
        where(f, op, v) {
          const filters = [[f, op, v]];
          const q = {
            where(f2, op2, v2) { filters.push([f2, op2, v2]); return q; },
            async get() {
              const docs = [];
              for (const [id, data] of stores[colName].entries()) {
                if (matches(data, filters)) {
                  const ref = {
                    id,
                    async update(patch) {
                      writeCount += 1;
                      const prev = stores[colName].get(id) || {};
                      stores[colName].set(id, { ...prev, ...structuredClone(patch) });
                    }
                  };
                  docs.push({ id, exists: true, data: () => structuredClone(data), ref });
                }
              }
              return { empty: docs.length === 0, size: docs.length, docs };
            }
          };
          return q;
        }
      };
    }
  };
}

function makeCfFetch(map) {
  return async (url) => {
    const orderId = String(url).split('/').pop();
    const entry = map[orderId];
    if (!entry) {
      return { ok: false, status: 404, json: async () => ({ message: 'not found' }) };
    }
    return { ok: true, status: 200, json: async () => entry };
  };
}

describe('scripts/backfillLegacyPaidOrders.cjs (dry-run by default, Cashfree verified, backup first)', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-backfill-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. dry-run is default: zero Firestore writes, classifies eligible legacy PAID order, leaks zero PII', async () => {
    const { runLegacyBackfill } = require(SCRIPT_PATH);
    const db = makeFakeDb({
      orders: {
        SW_LEGACY_001: makeLegacyOrder({ orderId: 'SW_LEGACY_001', uid: 'uid_secret_1', email: 'secret@example.com' })
      },
      wills: {
        'will-uid_secret_1': { userId: 'uid_secret_1', willId: 'will-uid_secret_1' }
      }
    });
    const fetchFn = makeCfFetch({
      SW_LEGACY_001: {
        order_id: 'SW_LEGACY_001',
        order_status: 'PAID',
        order_currency: 'INR',
        order_amount: 299,
        customer_details: { customer_id: 'uid_secret_1' }
      }
    });

    const report = await runLegacyBackfill({
      db,
      fetchFn,
      cashfreeConfig: { baseUrl: 'https://sandbox.cashfree.com', appId: 'a', secretKey: 's' },
      projectId: 'smartwill-india-dev'
    });

    expect(report.dryRun).toBe(true);
    expect(report.eligible).toBe(1);
    expect(report.applied).toBe(0);
    expect(db.getWriteCount()).toBe(0);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('SW_LEGACY_001');
    expect(serialized).not.toContain('uid_secret_1');
    expect(serialized).not.toContain('secret@example.com');
  });

  it('2. refuses --apply when backupFile is missing or inside the repo', async () => {
    const { runLegacyBackfill } = require(SCRIPT_PATH);
    const db = makeFakeDb({
      orders: { SW_LEGACY_001: makeLegacyOrder() },
      wills: { 'will-uid_leg_1': { userId: 'uid_leg_1' } }
    });
    const fetchFn = makeCfFetch({
      SW_LEGACY_001: { order_id: 'SW_LEGACY_001', order_status: 'PAID', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: 'uid_leg_1' } }
    });

    await expect(runLegacyBackfill({
      db, fetchFn,
      cashfreeConfig: { baseUrl: 'https://sandbox.cashfree.com', appId: 'a', secretKey: 's' },
      projectId: 'smartwill-india-dev',
      apply: true
    })).rejects.toThrow(/ERR_BACKUP_FILE_REQUIRED/);

    await expect(runLegacyBackfill({
      db, fetchFn,
      cashfreeConfig: { baseUrl: 'https://sandbox.cashfree.com', appId: 'a', secretKey: 's' },
      projectId: 'smartwill-india-dev',
      apply: true,
      backupFile: path.join(ROOT, 'backup-inside-repo.json')
    })).rejects.toThrow(/ERR_BACKUP_PATH_INSIDE_REPO/);

    expect(db.getWriteCount()).toBe(0);
  });

  it('3. applies verified legacy PAID order ONLY after writing pre-change local backup, sets legacyUnlimitedEdits=true, leaves newer orders with willId untouched', async () => {
    const { runLegacyBackfill } = require(SCRIPT_PATH);
    const backupFile = path.join(tmpDir, 'pre-backfill-backup.json');
    const db = makeFakeDb({
      orders: {
        SW_LEGACY_001: makeLegacyOrder({ orderId: 'SW_LEGACY_001', uid: 'uid_leg_1' }),
        SW_NEW_002: makeLegacyOrder({
          orderId: 'SW_NEW_002',
          uid: 'uid_new_2',
          willId: 'will-uid_new_2',
          cashfreeOrderId: 'SW_NEW_002',
          cashfreeCustomerId: 'uid_new_2'
        })
      },
      wills: {
        'will-uid_leg_1': { userId: 'uid_leg_1' },
        'will-uid_new_2': { userId: 'uid_new_2' }
      }
    });
    const fetchFn = makeCfFetch({
      SW_LEGACY_001: { order_id: 'SW_LEGACY_001', order_status: 'PAID', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: 'uid_leg_1' } }
    });

    const report = await runLegacyBackfill({
      db, fetchFn,
      cashfreeConfig: { baseUrl: 'https://sandbox.cashfree.com', appId: 'a', secretKey: 's' },
      projectId: 'smartwill-india-dev',
      apply: true,
      backupFile
    });

    expect(report.dryRun).toBe(false);
    expect(report.applied).toBe(1);
    expect(report.skippedAlreadyHasWillId).toBe(1);
    expect(report.backupWritten).toBe(true);
    expect(fs.existsSync(backupFile)).toBe(true);
    const backup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
    expect(backup.orders).toHaveLength(1);
    expect(backup.orders[0].data.willId).toBeUndefined();

    const updated = db._stores.orders.get('SW_LEGACY_001');
    expect(updated.willId).toBe('will-uid_leg_1');
    expect(updated.cashfreeOrderId).toBe('SW_LEGACY_001');
    expect(updated.cashfreeCustomerId).toBe('uid_leg_1');
    expect(updated.legacyUnlimitedEdits).toBe(true);
    expect(updated.paidAt).toBe('2026-10-01T10:00:00.000Z');

    const newer = db._stores.orders.get('SW_NEW_002');
    expect(newer.legacyUnlimitedEdits).toBeUndefined();
  });

  it('4. skips Cashfree mismatch (status, amount, currency, customer_id) and skips missing/ambiguous will doc by default; allowCanonicalWillId binds only when draft exists without conflicting willId', async () => {
    const { runLegacyBackfill } = require(SCRIPT_PATH);
    const db = makeFakeDb({
      orders: {
        SW_BAD_CUST: makeLegacyOrder({ orderId: 'SW_BAD_CUST', uid: 'uid_a' }),
        SW_BAD_AMT: makeLegacyOrder({ orderId: 'SW_BAD_AMT', uid: 'uid_b' }),
        SW_BAD_STATUS: makeLegacyOrder({ orderId: 'SW_BAD_STATUS', uid: 'uid_c' }),
        SW_NO_WILL: makeLegacyOrder({ orderId: 'SW_NO_WILL', uid: 'uid_d' }),
        SW_TWO_WILLS: makeLegacyOrder({ orderId: 'SW_TWO_WILLS', uid: 'uid_e' })
      },
      wills: {
        'will-uid_a': { userId: 'uid_a' },
        'will-uid_b': { userId: 'uid_b' },
        'will-uid_c': { userId: 'uid_c' },
        'will-uid_e_1': { userId: 'uid_e' },
        'will-uid_e_2': { userId: 'uid_e' }
      },
      drafts: {
        'uid_d/latest': { personal: { fullName: 'Old Buyer' } }
      }
    });
    const fetchFn = makeCfFetch({
      SW_BAD_CUST: { order_id: 'SW_BAD_CUST', order_status: 'PAID', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: 'uid_WRONG' } },
      SW_BAD_AMT: { order_id: 'SW_BAD_AMT', order_status: 'PAID', order_currency: 'INR', order_amount: 249, customer_details: { customer_id: 'uid_b' } },
      SW_BAD_STATUS: { order_id: 'SW_BAD_STATUS', order_status: 'ACTIVE', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: 'uid_c' } },
      SW_NO_WILL: { order_id: 'SW_NO_WILL', order_status: 'PAID', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: 'uid_d' } },
      SW_TWO_WILLS: { order_id: 'SW_TWO_WILLS', order_status: 'PAID', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: 'uid_e' } }
    });

    const strictReport = await runLegacyBackfill({
      db, fetchFn,
      cashfreeConfig: { baseUrl: 'https://sandbox.cashfree.com', appId: 'a', secretKey: 's' },
      projectId: 'smartwill-india-dev',
      apply: true,
      backupFile: path.join(tmpDir, 'b1.json')
    });
    expect(strictReport.applied).toBe(0);
    expect(strictReport.skippedReasons.CASHFREE_CUSTOMER_MISMATCH).toBe(1);
    expect(strictReport.skippedReasons.CASHFREE_AMOUNT_MISMATCH).toBe(1);
    expect(strictReport.skippedReasons.CASHFREE_NOT_PAID).toBe(1);
    expect(strictReport.skippedReasons.NO_TOP_LEVEL_WILL_DOC).toBe(1);
    expect(strictReport.skippedReasons.AMBIGUOUS_MULTIPLE_WILL_DOCS).toBe(1);

    const optInReport = await runLegacyBackfill({
      db, fetchFn,
      cashfreeConfig: { baseUrl: 'https://sandbox.cashfree.com', appId: 'a', secretKey: 's' },
      projectId: 'smartwill-india-dev',
      apply: true,
      allowCanonicalWillId: true,
      backupFile: path.join(tmpDir, 'b2.json')
    });
    expect(optInReport.applied).toBe(1);
    expect(db._stores.orders.get('SW_NO_WILL').willId).toBe('will-uid_d');
    expect(db._stores.orders.get('SW_NO_WILL').legacyUnlimitedEdits).toBe(true);
    expect(db._stores.orders.get('SW_BAD_CUST').legacyUnlimitedEdits).toBeUndefined();
    expect(db._stores.orders.get('SW_TWO_WILLS').legacyUnlimitedEdits).toBeUndefined();
  });

  it('5. refuses production apply without explicit --allow-production-backfill and confirm env', async () => {
    const { runLegacyBackfill } = require(SCRIPT_PATH);
    const db = makeFakeDb();
    await expect(runLegacyBackfill({
      db,
      fetchFn: async () => ({ ok: false }),
      cashfreeConfig: { baseUrl: 'https://api.cashfree.com', appId: 'a', secretKey: 's' },
      projectId: 'smartwill-india',
      apply: true,
      backupFile: path.join(tmpDir, 'prod.json'),
      env: {}
    })).rejects.toThrow(/ERR_PRODUCTION_BACKFILL_REFUSED/);
  });
});
