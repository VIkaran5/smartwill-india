import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { formatVersionAllowanceText } from '../../js/services/checkoutEligibility.js';
import { renderVersionAllowanceUI } from '../../js/services/pdf.js';

const require = createRequire(import.meta.url);
const {
  computeVersionAllowance,
  computeTotalVersionAllowance,
  checkAndRecordVersionIssuanceInTx
} = require('../../functions/willVersionLimit.internal.cjs');
const { evaluateRepaymentEligibility } = require('../../api/_lib/payments/paidOrderLookup.js');

const ROOT = path.resolve(process.cwd());

function makeOrder(overrides = {}) {
  const uid = overrides.uid || 'uid_leg_unlim';
  const orderId = overrides.orderId || 'SW_LEG_UNLIM_1';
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
    paidAt: '2026-10-01T10:00:00.000Z',
    verifiedAt: '2026-10-01T10:00:05.000Z',
    ...overrides
  };
}

function makeOrderRef(store, id) {
  return {
    id,
    async update(patch) {
      const cur = store.get(id) || {};
      store.set(id, { ...cur, ...structuredClone(patch) });
    }
  };
}

function makeDbWithOrders(orderMap) {
  return {
    collection(name) {
      if (name !== 'orders') throw new Error(`unexpected col ${name}`);
      return {
        where(field, op, value) {
          const filters = [[field, op, value]];
          const q = {
            where(f2, op2, v2) { filters.push([f2, op2, v2]); return q; },
            async get() {
              const docs = [];
              for (const [id, data] of Object.entries(orderMap)) {
                if (filters.every(([f, o, v]) => o === '==' && data[f] === v)) {
                  docs.push({ id, data: () => structuredClone(data) });
                }
              }
              return { empty: docs.length === 0, docs };
            }
          };
          return q;
        }
      };
    }
  };
}

describe('legacyUnlimitedEdits server-only flag & truthful new-buyer copy', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="versionAllowanceDisplay" class="hidden"></div>
      <div id="postPaymentVersionAllowanceDisplay" class="hidden"></div>
      <div id="versionLimitReachedBox" class="hidden">
        <div id="versionLimitReachedText"></div>
        <button id="payNewVersionPackBtn" type="button">Pay</button>
      </div>
    `;
  });

  it('1. strict top-level legacyUnlimitedEdits === true grants unlimited versions and allows 5+ distinct snapshots without ERR_VERSION_LIMIT_REACHED', async () => {
    const order = makeOrder({ legacyUnlimitedEdits: true });
    const va = computeVersionAllowance(order);
    expect(va.unlimited).toBe(true);
    expect(va.legacyUnlimitedEdits).toBe(true);
    expect(va.totalAllowed).toBeNull();
    expect(va.remaining).toBeNull();

    const store = new Map([[order.orderId, order]]);
    const ref = makeOrderRef(store, order.orderId);
    const tx = { update: (r, p) => r.update(p) };

    for (const ch of ['1', '2', '3', '4', '5']) {
      const cur = store.get(order.orderId);
      const res = await checkAndRecordVersionIssuanceInTx({
        tx,
        orderRef: ref,
        orderData: cur,
        allValidOrdersForWill: [cur],
        allValidOrderEntries: [{ orderId: order.orderId, ref, data: cur }],
        snapshotHash: ch.repeat(64)
      });
      expect(res.allowed).toBe(true);
      expect(res.isRedownload).toBe(false);
      expect(res.allowance.unlimited).toBe(true);
      expect(res.allowance.remaining).toBeNull();
      expect(store.get(order.orderId).legacyUnlimitedEdits).toBe(true);
    }

    // Re-download stays free & marked isRedownload
    const cur = store.get(order.orderId);
    const redownload = await checkAndRecordVersionIssuanceInTx({
      tx,
      orderRef: ref,
      orderData: cur,
      allValidOrdersForWill: [cur],
      allValidOrderEntries: [{ orderId: order.orderId, ref, data: cur }],
      snapshotHash: '1'.repeat(64)
    });
    expect(redownload.isRedownload).toBe(true);
    expect(store.get(order.orderId).versionAllowance.issuedSnapshotHashes).toHaveLength(5);
  });

  it('2. non-boolean or nested legacyUnlimitedEdits values do NOT grant unlimited edits', () => {
    for (const badOrder of [
      makeOrder({ legacyUnlimitedEdits: 'true' }),
      makeOrder({ legacyUnlimitedEdits: 1 }),
      makeOrder({ versionAllowance: { baseVersions: 3, legacyUnlimitedEdits: true, issuedSnapshotHashes: ['a'.repeat(64)] } })
    ]) {
      const va = computeVersionAllowance(badOrder);
      expect(va.unlimited).not.toBe(true);
      expect(va.totalAllowed).toBe(3);
    }
  });

  it('3. aggregate allowance + evaluateRepaymentEligibility keep unlimited buyers already-paid and never prompt repayment', async () => {
    const legacy = makeOrder({
      orderId: 'SW_OLD_UNLIM',
      legacyUnlimitedEdits: true,
      versionAllowance: { baseVersions: 3, issuedSnapshotHashes: ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64), '4'.repeat(64)] }
    });
    const newer = makeOrder({
      orderId: 'SW_NEW_NORMAL',
      versionAllowance: { baseVersions: 3, issuedSnapshotHashes: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)] }
    });

    const total = computeTotalVersionAllowance([newer, legacy]);
    expect(total.unlimited).toBe(true);
    expect(total.totalAllowed).toBeNull();
    expect(total.remaining).toBeNull();
    expect(total.used).toBe(7);

    const db = makeDbWithOrders({ SW_OLD_UNLIM: legacy, SW_NEW_NORMAL: newer });
    const repay = await evaluateRepaymentEligibility(db, { uid: legacy.uid, willId: legacy.willId });
    expect(repay.allowed).toBe(false);
    expect(repay.code).toBe('ERR_WILL_ALREADY_PAID');
    expect(repay.orderId).toBe('SW_OLD_UNLIM');
  });

  it('4. UI formatting and renderVersionAllowanceUI handle unlimited edits cleanly without Infinity/NaN or limit-reached box', () => {
    const va = { used: 4, unlimited: true, legacyUnlimitedEdits: true, totalAllowed: null, remaining: null };
    const text = formatVersionAllowanceText(va);
    expect(text).toMatch(/unlimited/i);
    expect(text).not.toMatch(/Infinity|NaN|All \d+ Will versions used/i);

    renderVersionAllowanceUI(va);
    expect(document.getElementById('versionAllowanceDisplay').classList.contains('hidden')).toBe(false);
    expect(document.getElementById('postPaymentVersionAllowanceDisplay').classList.contains('hidden')).toBe(false);
    expect(document.getElementById('versionLimitReachedBox').classList.contains('hidden')).toBe(true);
    expect(document.getElementById('postPaymentVersionAllowanceDisplay').textContent).toBe(text);
  });

  it('5. index.html, app.html, terms.html, and en/te/hi dictionaries replace lifetime/unlimited edit promises and deferred Telugu/Hindi PDF claims', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const appHtml = fs.readFileSync(path.join(ROOT, 'app.html'), 'utf8');
    const termsHtml = fs.readFileSync(path.join(ROOT, 'terms.html'), 'utf8');
    const enJs = fs.readFileSync(path.join(ROOT, 'js/i18n/dictionaries/en.js'), 'utf8');
    const teJs = fs.readFileSync(path.join(ROOT, 'js/i18n/dictionaries/te.js'), 'utf8');
    const hiJs = fs.readFileSync(path.join(ROOT, 'js/i18n/dictionaries/hi.js'), 'utf8');

    for (const [label, src] of [
      ['index.html', indexHtml],
      ['en.js', enJs]
    ]) {
      expect(src, label).not.toMatch(/Free Lifetime Digital Edits/i);
      expect(src, label).not.toMatch(/Free Unlimited Storage & Digital Edits/i);
      expect(src, label).not.toMatch(/Unlimited Lifetime Updates/i);
      expect(src, label).not.toMatch(/download an updated Will for free/i);
      expect(src, label).not.toMatch(/Future Lifetime Edits/i);
    }

    expect(indexHtml).toMatch(/2 free/i);
    expect(indexHtml).toMatch(/referral/i);
    expect(indexHtml).not.toMatch(/Available in English, Telugu, & Hindi/i);
    expect(indexHtml).not.toMatch(/Instant court-admissible PDF download in English, Telugu, and Hindi/i);
    expect(appHtml).not.toMatch(/Instant court-admissible PDF download in English, Telugu, and Hindi/i);

    expect(termsHtml).toMatch(/2 free edited versions/i);
    expect(termsHtml).toMatch(/referred friend/i);
    expect(termsHtml).toMatch(/Legal English only/i);

    expect(enJs).toMatch(/2 free/i);
    expect(enJs).not.toMatch(/generating your Will in Telugu or Hindi/i);

    expect(teJs).not.toMatch(/ఉచిత పరిమితి లేని స్టోరేజ్ & మార్పులు/);
    expect(teJs).not.toMatch(/జీవితకాలంలో ఎన్నిసార్లయినా మార్చుకోవచ్చు/);
    expect(teJs).not.toMatch(/తెలుగు లేదా హిందీలో డౌన్‌లోడ్ చేసుకోవచ్చు/);
    expect(teJs).not.toMatch(/భవిష్యత్ జీవితకాల మార్పులు/);

    expect(hiJs).not.toMatch(/असीमित मुफ्त स्टोरेज और संशोधन/);
    expect(hiJs).not.toMatch(/जीवनकाल में असीमित संशोधन/);
    expect(hiJs).not.toMatch(/हिंदी या तेलुगु में डाउनलोड कर सकते हैं/);
    expect(hiJs).not.toMatch(/भविष्य में आजीवन संशोधन/);
  });
});
