import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLegacyBackfill } from '../../scripts/backfillLegacyPaidOrders.cjs';

const order = (orderId) => ({
  orderId, uid: 'u1', status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299,
  amount_paid: 299, paidAt: 'x', verifiedAt: 'x'
});
function setup(docId, storedId) {
  const update = vi.fn();
  const db = { collection: (name) => ({
    where: () => ({ get: async () => ({ docs: name === 'orders'
      ? [{ id: docId, data: () => order(storedId), ref: { update } }]
      : [{ id: 'will-u1', data: () => ({ userId: 'u1' }) }] }) })
  }) };
  const fetchFn = vi.fn(async () => ({ ok: true, json: async () => ({ order_id: storedId,
    order_status: 'PAID', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: 'u1' } }) }));
  const run = (backupFile) => runLegacyBackfill({ db, fetchFn, projectId: 'demo-x', apply: true, backupFile,
    cashfreeConfig: { baseUrl: 'https://x', appId: 'a', secretKey: 'b' }, env: {} });
  return { run, update };
}
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bf-'));

describe('backfill safety gaps', () => {
  it('skips an order whose stored orderId is not its document ID', async () => {
    const { run, update } = setup('SW_A', 'SW_B');
    const report = await run(path.join(dir(), 'b.json'));
    expect(report.skippedReasons.ORDER_ID_DOC_ID_MISMATCH).toBe(1);
    expect(update).not.toHaveBeenCalled();
  });
  it('never overwrites an earlier backup, and writes nothing when refused', async () => {
    const { run, update } = setup('SW_A', 'SW_A');
    const file = path.join(dir(), 'b.json');
    fs.writeFileSync(file, 'ORIGINAL');
    await expect(run(file)).rejects.toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe('ORIGINAL');
    expect(update).not.toHaveBeenCalled();
  });
});
