import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(process.cwd());

describe('Referral Option A (+1 free edit only, grandfather old balance) & old-claim cleanup', () => {
  it('1. api/_lib/referral-helpers.js and functions/referral-helpers.js stop granting new ₹50 balance/totalEarned while keeping +1 edit bonus and totalReferred', () => {
    const apiPath = path.join(ROOT, 'api', '_lib', 'referral-helpers.js');
    const fnPath = path.join(ROOT, 'functions', 'referral-helpers.js');
    expect(fs.readFileSync(apiPath, 'utf8')).toBe(fs.readFileSync(fnPath, 'utf8'));

    for (const modPath of [apiPath, fnPath]) {
      const { processReferralRewardState, applyCreditWrites } = require(modPath);
      const next = processReferralRewardState({ balance: 0, totalEarned: 0, totalReferred: 0, creditedOrderIds: [] }, 'SW_ORD_1');
      expect(next.shouldCredit).toBe(true);
      expect(next.state.balance).toBe(0);
      expect(next.state.totalEarned).toBe(0);
      expect(next.state.totalReferred).toBe(1);
      expect(next.state.creditedOrderIds).toEqual(['SW_ORD_1']);

      const writes = [];
      const fakeAdmin = {
        firestore: {
          FieldValue: {
            serverTimestamp: () => 'TS',
            arrayUnion: (v) => ({ __arrayUnion: v })
          }
        }
      };
      const db = { collection: (col) => ({ doc: (id) => ({ path: `${col}/${id}` }) }) };
      applyCreditWrites(
        { set: (ref, data, opts) => writes.push({ path: ref.path, data, opts }), update: () => {} },
        db,
        fakeAdmin,
        {
          orderId: 'SW_FRIEND_1',
          payerUid: 'uid_friend',
          referredBy: 'uid_ref',
          creditRedeemed: 0,
          isPaid: true,
          payerCreditDoc: { exists: false, data: () => ({}) },
          referrerCreditDoc: { exists: false, data: () => ({}) },
          referrerPaidOrdersSnap: { empty: true, docs: [] },
          payerPriorReferredOrdersSnap: { empty: true, docs: [] }
        }
      );
      const refWrite = writes.find((w) => w.path === 'referralCredits/uid_ref');
      expect(refWrite).toBeDefined();
      expect(refWrite.data.balance).toBeUndefined();
      expect(refWrite.data.totalEarned).toBeUndefined();
      expect(refWrite.data.totalReferred).toBe(1);
      expect(refWrite.data.unusedReferralVersionBonus).toBe(1);
    }
  });

  it('2. Option A preserves any pre-existing grandfathered ₹50 balance for redemption and never overwrites it during new referrals', () => {
    const { calculateReferralDiscount, processReferralRewardState, applyCreditWrites } = require(path.join(ROOT, 'api', '_lib', 'referral-helpers.js'));
    expect(calculateReferralDiscount(50, 299)).toEqual({ creditRedeemed: 50, expectedAmount: 249 });
    expect(calculateReferralDiscount(0, 299)).toEqual({ creditRedeemed: 0, expectedAmount: 299 });

    const next = processReferralRewardState({ balance: 50, totalEarned: 50, totalReferred: 1, creditedOrderIds: ['SW_OLD'] }, 'SW_NEW');
    expect(next.state.balance).toBe(50);
    expect(next.state.totalEarned).toBe(50);
    expect(next.state.totalReferred).toBe(2);

    const writes = [];
    const fakeAdmin = {
      firestore: { FieldValue: { serverTimestamp: () => 'TS', arrayUnion: (v) => ({ __arrayUnion: v }) } }
    };
    const db = { collection: (col) => ({ doc: (id) => ({ path: `${col}/${id}` }) }) };
    applyCreditWrites(
      { set: (ref, data, opts) => writes.push({ path: ref.path, data, opts }), update: () => {} },
      db, fakeAdmin,
      {
        orderId: 'SW_FRIEND_2',
        payerUid: 'uid_friend_2',
        referredBy: 'uid_ref',
        creditRedeemed: 0,
        isPaid: true,
        payerCreditDoc: { exists: false, data: () => ({}) },
        referrerCreditDoc: { exists: true, data: () => ({ balance: 50, totalEarned: 50, totalReferred: 1, creditedOrderIds: ['SW_OLD'], creditedFriendUids: [] }) },
        referrerPaidOrdersSnap: { empty: true, docs: [] },
        payerPriorReferredOrdersSnap: { empty: true, docs: [] }
      }
    );
    const refWrite = writes.find((w) => w.path === 'referralCredits/uid_ref');
    expect(refWrite.data.balance).toBeUndefined();
    expect(refWrite.data.totalEarned).toBeUndefined();
    expect(refWrite.data.totalReferred).toBe(2);
  });

  it('3. js/ui/legalBot.js has zero leftover lifetime/unlimited edit promises (EN & TE)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'js', 'ui', 'legalBot.js'), 'utf8');
    expect(src).not.toMatch(/free lifetime digital/i);
    expect(src).not.toMatch(/unlimited free lifetime/i);
    expect(src).not.toMatch(/Start with Free Lifetime Edits/i);
    expect(src).not.toMatch(/edited or revoked anytime for free/i);
    expect(src).not.toContain('ఉచిత లైఫ్‌టైమ్ ఎడిట్స్');
    expect(src).not.toContain('అపరిమిత ఉచిత లైఫ్‌టైమ్');
    expect(src).not.toContain('ఎప్పుడైనా ఉచితంగా మార్చుకోవచ్చు');
    expect(src).toMatch(/2 free edited versions/i);
    expect(src).toMatch(/\+1/);
  });

  it('4. js/services/auth.js replaces ₹50 referral card copy with +1 free edit and hides ₹0 credit pill unless grandfathered balance > 0', () => {
    const src = fs.readFileSync(path.join(ROOT, 'js', 'services', 'auth.js'), 'utf8');
    expect(src).not.toMatch(/Earn ₹50 per Will/i);
    expect(src).not.toMatch(/they save ₹50/i);
    expect(src).not.toMatch(/earn ₹50 credit/i);
    expect(src).toMatch(/\+1 Free Edit/i);
    expect(src).toMatch(/refData\.balance > 0/);
  });

  it('5. privacy.html describes referral edit bonus rather than only referral balance', () => {
    const src = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
    expect(src).toMatch(/referral count and edit bonus/i);
  });

  it('6. auth.js, terms.html, legalBot.js, FAQ (en/te/hi), index.html, and app.html state at most ONE referral bonus version per ₹299 order', () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    expect(read('js/services/auth.js')).not.toMatch(/\+1 edit \/ friend/i);
    expect(read('js/services/auth.js')).toMatch(/At most one extra version for each ₹299 order/i);
    expect(read('terms.html')).toMatch(/at most one referral bonus version per ₹299 order/i);
    expect(read('js/ui/legalBot.js')).toMatch(/at most one referral bonus version per ₹299 order/i);
    expect(read('js/ui/legalBot.js')).toContain('ప్రతి ₹299 ఆర్డర్‌కు గరిష్ఠంగా 1 రిఫరల్ బోనస్ వెర్షన్ మాత్రమే');
    expect(read('js/i18n/dictionaries/en.js')).toMatch(/at most one referral bonus version per ₹299 order/i);
    expect(read('js/i18n/dictionaries/te.js')).toContain('ప్రతి ₹299 ఆర్డర్‌కు గరిష్ఠంగా 1 రిఫరల్ బోనస్ వెర్షన్ మాత్రమే');
    expect(read('js/i18n/dictionaries/hi.js')).toContain('प्रति ₹299 ऑर्डर अधिकतम एक रेफरल बोनस संस्करण ही मिलेगा');
    expect(read('index.html')).toMatch(/at most one referral bonus version per ₹299 order/i);
    expect(read('app.html')).toMatch(/at most one referral bonus version per ₹299 order/i);
  });
});
