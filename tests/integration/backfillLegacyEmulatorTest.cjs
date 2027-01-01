'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const admin = require('firebase-admin');
const { initIsolatedEmulatorAdmin } = require('./_emulatorGuard.cjs');
const { runLegacyBackfill } = require('../../scripts/backfillLegacyPaidOrders.cjs');
const { isValidPaidOrderRecord, evaluateRepaymentEligibility } = require('../../api/_lib/payments/paidOrderLookup.js');
const { computeVersionAllowance } = require('../../functions/willVersionLimit.internal.cjs');

(async () => {
  const { db, projectId } = initIsolatedEmulatorAdmin(admin, process.env, {
    requiredServices: ['firestore']
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-backfill-emu-'));
  const backupFile = path.join(tmpDir, 'backup.json');
  const tag = Date.now();
  const uidExisting = `uid_emu_exist_${tag}`;
  const uidDraftOnly = `uid_emu_draft_${tag}`;
  const uidNewer = `uid_emu_newer_${tag}`;
  const ordExisting = `SW_EMU_EXIST_${tag}`;
  const ordDraftOnly = `SW_EMU_DRAFT_${tag}`;
  const ordNewer = `SW_EMU_NEW_${tag}`;

  const refs = [];
  try {
    // Seed 3 orders: (1) legacy with existing will doc, (2) legacy with draft only, (3) newer valid order
    const r1 = db.collection('orders').doc(ordExisting);
    const r2 = db.collection('orders').doc(ordDraftOnly);
    const r3 = db.collection('orders').doc(ordNewer);
    const w1 = db.collection('wills').doc(`will-${uidExisting}`);
    const d2 = db.collection('users').doc(uidDraftOnly).collection('drafts').doc('latest');
    refs.push(r1, r2, r3, w1, d2);

    await r1.set({
      orderId: ordExisting, uid: uidExisting, status: 'PAID', currency: 'INR',
      expectedAmount: 299, amount: 299, amount_paid: 299,
      paidAt: '2026-10-01T10:00:00.000Z', verifiedAt: '2026-10-01T10:00:05.000Z', plan: 'standard'
    });
    await w1.set({ userId: uidExisting, willId: `will-${uidExisting}` });

    await r2.set({
      orderId: ordDraftOnly, uid: uidDraftOnly, status: 'PAID', currency: 'INR',
      expectedAmount: 299, amount: 299, amount_paid: 299,
      paidAt: '2026-10-02T10:00:00.000Z', verifiedAt: '2026-10-02T10:00:05.000Z', plan: 'nri'
    });
    await d2.set({ personal: { fullName: 'Legacy Buyer Draft' } });

    await r3.set({
      orderId: ordNewer, uid: uidNewer, willId: `will-${uidNewer}`,
      status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
      cashfreeOrderId: ordNewer, cashfreeCustomerId: uidNewer,
      paidAt: '2026-12-28T10:00:00.000Z', verifiedAt: '2026-12-28T10:00:05.000Z', plan: 'standard'
    });

    const cfStub = {
      [ordExisting]: { order_id: ordExisting, order_status: 'PAID', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: uidExisting } },
      [ordDraftOnly]: { order_id: ordDraftOnly, order_status: 'PAID', order_currency: 'INR', order_amount: 299, customer_details: { customer_id: uidDraftOnly } }
    };
    const fetchFn = async (url) => {
      const id = decodeURIComponent(String(url).split('/').pop());
      return cfStub[id]
        ? { ok: true, status: 200, json: async () => cfStub[id] }
        : { ok: false, status: 404, json: async () => ({}) };
    };
    const cashfreeConfig = { baseUrl: 'https://sandbox.cashfree.com', appId: 'a', secretKey: 's' };

    // 1. Before backfill: duplicate checkout blocked with ERR_PAID_ORDER_NEEDS_REVIEW
    const preRepay = await evaluateRepaymentEligibility(db, { uid: uidExisting, willId: `will-${uidExisting}` });
    assert.equal(preRepay.allowed, false);
    assert.equal(preRepay.code, 'ERR_PAID_ORDER_NEEDS_REVIEW');

    // 2. Dry-run default: 0 writes, strict skips ordDraftOnly
    const dryReport = await runLegacyBackfill({ db, fetchFn, cashfreeConfig, projectId });
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.applied, 0);
    assert.equal((await r1.get()).data().willId, undefined);
    assert.equal((await r2.get()).data().willId, undefined);

    // 3. Apply with opt-in allowCanonicalWillId: writes backup first, updates r1 & r2, skips r3
    const applyReport = await runLegacyBackfill({
      db, fetchFn, cashfreeConfig, projectId,
      apply: true, allowCanonicalWillId: true, backupFile
    });
    assert.equal(applyReport.backupWritten, true);
    assert.equal(fs.existsSync(backupFile), true);
    assert.equal(applyReport.applied, 2);

    const d1After = (await r1.get()).data();
    const d2After = (await r2.get()).data();
    const d3After = (await r3.get()).data();

    assert.equal(isValidPaidOrderRecord(d1After, { uid: uidExisting, willId: `will-${uidExisting}`, orderId: ordExisting }), true);
    assert.equal(computeVersionAllowance(d1After).unlimited, true);
    assert.equal(isValidPaidOrderRecord(d2After, { uid: uidDraftOnly, willId: `will-${uidDraftOnly}`, orderId: ordDraftOnly }), true);
    assert.equal(computeVersionAllowance(d2After).unlimited, true);
    assert.equal(d3After.legacyUnlimitedEdits, undefined);

    // 4. After backfill: evaluateRepaymentEligibility returns ERR_WILL_ALREADY_PAID (unlimited!)
    const postRepay = await evaluateRepaymentEligibility(db, { uid: uidExisting, willId: `will-${uidExisting}` });
    assert.equal(postRepay.allowed, false);
    assert.equal(postRepay.code, 'ERR_WILL_ALREADY_PAID');
    assert.equal(postRepay.versionAllowance.unlimited, true);

    // 5. Idempotency: second run applies 0
    const rerun = await runLegacyBackfill({
      db, fetchFn, cashfreeConfig, projectId,
      apply: true, allowCanonicalWillId: true, backupFile: path.join(tmpDir, 'backup2.json')
    });
    assert.equal(rerun.applied, 0);
    assert.equal(rerun.eligible, 0);

    console.log('BACKFILL_LEGACY_EMULATOR_TEST: PASS (5/5 scenarios verified)');
  } finally {
    for (const ref of refs) {
      await ref.delete().catch(() => {});
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error('BACKFILL_LEGACY_EMULATOR_TEST: FAIL', err);
  process.exit(1);
});
