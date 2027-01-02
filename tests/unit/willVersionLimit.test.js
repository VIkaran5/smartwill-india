import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { serializeDraft, migrateDraft } from '../../js/services/draftSerializer.js';

const require = createRequire(import.meta.url);

function makeOrder(overrides = {}) {
  const uid = overrides.uid || 'uid_user1';
  const orderId = overrides.orderId || 'SW_ORD_1';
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

function makeMockOrderRef(store, id) {
  return {
    id,
    async get() {
      const val = store.get(id);
      return { id, exists: val !== undefined, data: () => (val === undefined ? undefined : structuredClone(val)) };
    },
    async update(patch) {
      const cur = store.get(id) || {};
      store.set(id, { ...cur, ...structuredClone(patch) });
    }
  };
}

describe('Will Version Limit — shared functions/willVersionLimit.internal.cjs', () => {
  it('allows 1st, 2nd, 3rd distinct snapshot hashes and blocks 4th with ERR_VERSION_LIMIT_REACHED', async () => {
    const { checkAndRecordVersionIssuanceInTx } = require('../../functions/willVersionLimit.internal.cjs');
    const store = new Map([['SW_ORD_1', makeOrder()]]);
    const ref = makeMockOrderRef(store, 'SW_ORD_1');
    const tx = { update: (r, p) => r.update(p) };

    for (const h of ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]) {
      const res = await checkAndRecordVersionIssuanceInTx({
        tx, orderRef: ref, orderData: store.get('SW_ORD_1'),
        allValidOrdersForWill: [store.get('SW_ORD_1')],
        snapshotHash: h
      });
      expect(res.allowed).toBe(true);
      expect(res.isRedownload).toBe(false);
    }

    await expect(
      checkAndRecordVersionIssuanceInTx({
        tx, orderRef: ref, orderData: store.get('SW_ORD_1'),
        allValidOrdersForWill: [store.get('SW_ORD_1')],
        snapshotHash: 'd'.repeat(64)
      })
    ).rejects.toThrow('ERR_VERSION_LIMIT_REACHED');
  });

  it('re-downloading an already-issued snapshotHash is free and unlimited even at limit', async () => {
    const { checkAndRecordVersionIssuanceInTx } = require('../../functions/willVersionLimit.internal.cjs');
    const issued = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)];
    const store = new Map([['SW_ORD_1', makeOrder({
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusRevoked: false, issuedSnapshotHashes: issued }
    })]]);
    const ref = makeMockOrderRef(store, 'SW_ORD_1');
    const tx = { update: (r, p) => r.update(p) };

    const res = await checkAndRecordVersionIssuanceInTx({
      tx, orderRef: ref, orderData: store.get('SW_ORD_1'),
      allValidOrdersForWill: [store.get('SW_ORD_1')],
      snapshotHash: 'a'.repeat(64)
    });
    expect(res.allowed).toBe(true);
    expect(res.isRedownload).toBe(true);
    expect(store.get('SW_ORD_1').versionAllowance.issuedSnapshotHashes).toHaveLength(3);
  });

  it('re-downloading a snapshotHash issued on an OLDER PAID order for this Will is free on the NEW order', async () => {
    const { checkAndRecordVersionIssuanceInTx } = require('../../functions/willVersionLimit.internal.cjs');
    const oldOrder = makeOrder({
      orderId: 'SW_ORD_OLD',
      paidAt: '2026-11-01T10:00:00.000Z',
      versionAllowance: { baseVersions: 3, issuedSnapshotHashes: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)] }
    });
    const newOrder = makeOrder({
      orderId: 'SW_ORD_NEW',
      paidAt: '2026-12-20T10:00:00.000Z',
      versionAllowance: { baseVersions: 3, issuedSnapshotHashes: [] }
    });
    const store = new Map([['SW_ORD_OLD', oldOrder], ['SW_ORD_NEW', newOrder]]);
    const ref = makeMockOrderRef(store, 'SW_ORD_NEW');
    const tx = { update: (r, p) => r.update(p) };

    const res = await checkAndRecordVersionIssuanceInTx({
      tx, orderRef: ref, orderData: newOrder,
      allValidOrdersForWill: [newOrder, oldOrder],
      snapshotHash: 'b'.repeat(64)
    });
    expect(res.allowed).toBe(true);
    expect(res.isRedownload).toBe(true);
    expect(store.get('SW_ORD_NEW').versionAllowance.issuedSnapshotHashes).toHaveLength(0);
  });

  it('grants referral bonus +1 (total 4) only on friend\'s FIRST paid order, once per friend, never self-referral, and grants no new ₹50 credit (Option A)', () => {
    const { computeReferralVersionBonus } = require('../../functions/willVersionLimit.internal.cjs');
    const r1 = computeReferralVersionBonus({
      referrerUid: 'uid_ref',
      payerUid: 'uid_friend',
      referrerCredits: { balance: 0, totalEarned: 0, totalReferred: 0, creditedOrderIds: [], creditedFriendUids: [], unusedReferralVersionBonus: 0 }
    });
    expect(r1.eligible).toBe(true);

    // Same friend second order -> blocked!
    const r2 = computeReferralVersionBonus({
      referrerUid: 'uid_ref',
      payerUid: 'uid_friend',
      referrerCredits: { creditedFriendUids: ['uid_friend'] }
    });
    expect(r2.eligible).toBe(false);

    // Self-referral -> blocked!
    const rSelf = computeReferralVersionBonus({
      referrerUid: 'uid_same',
      payerUid: 'uid_same',
      referrerCredits: { creditedFriendUids: [] }
    });
    expect(rSelf.eligible).toBe(false);
  });

  it('revoked referral bonus removes unused 4th slot while keeping base 3', () => {
    const { computeVersionAllowance } = require('../../functions/willVersionLimit.internal.cjs');
    const active = computeVersionAllowance(makeOrder({
      versionAllowance: { baseVersions: 3, referralBonusGranted: true, referralBonusRevoked: false, issuedSnapshotHashes: ['a'.repeat(64)] }
    }));
    expect(active.totalAllowed).toBe(4);
    expect(active.remaining).toBe(3);

    const revoked = computeVersionAllowance(makeOrder({
      versionAllowance: { baseVersions: 3, referralBonusGranted: true, referralBonusRevoked: true, issuedSnapshotHashes: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)] }
    }));
    expect(revoked.totalAllowed).toBe(3);
    expect(revoked.remaining).toBe(0);
  });

  it('allows a fresh ₹299 payment through evaluateRepaymentEligibility once version limit is exhausted', async () => {
    const { evaluateRepaymentEligibility } = require('../../api/_lib/payments/paidOrderLookup.js');
    const exhaustedOrder = makeOrder({
      orderId: 'SW_ORD_EXHAUSTED',
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, issuedSnapshotHashes: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)] }
    });
    const db = {
      collection() {
        return {
          where() {
            const q = {
              where() { return q; },
              async get() {
                return { empty: false, docs: [{ id: 'SW_ORD_EXHAUSTED', data: () => structuredClone(exhaustedOrder) }] };
              }
            };
            return q;
          }
        };
      }
    };
    const res = await evaluateRepaymentEligibility(db, { uid: 'uid_user1', willId: 'will-uid_user1' });
    expect(res.allowed).toBe(true);
  });

  it('produces identical snapshotHash for the same Will after serializeDraft -> migrateDraft (reload / new device)', () => {
    const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
    const will = {
      userId: 'uid_user1',
      willId: 'will-uid_user1',
      personal: {
        fullName: 'Ramesh Sharma',
        dob: '1980-05-14',
        addressState: 'Maharashtra',
        addressCity: 'Pune',
        phone: '9876543210',
        email: 'ramesh@example.com'
      },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI FD', value: 100000, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Sunita Sharma', relation: 'Spouse', phone: '9876543211' }],
      residuary: { allocations: [{ beneficiaryId: 1, percentage: 100 }] },
      executor: { name: 'Raghav Sharma', relation: 'Brother' }
    };
    const h1 = crypto.createHash('sha256').update(canonicalizeWillSnapshot({ ...migrateDraft(serializeDraft(will)), userId: will.userId, willId: will.willId }), 'utf8').digest('hex');
    const h2 = crypto.createHash('sha256').update(canonicalizeWillSnapshot({ ...migrateDraft(serializeDraft(JSON.parse(JSON.stringify(will)))), userId: will.userId, willId: will.willId }), 'utf8').digest('hex');
    expect(h1).toBe(h2);
  });

  it('Item 2: counts a new snapshotHash on the latest valid PAID order with a free slot even if token names an older exhausted order', async () => {
    const { checkAndRecordVersionIssuanceInTx } = require('../../functions/willVersionLimit.internal.cjs');
    const oldOrder = makeOrder({
      orderId: 'SW_ORD_OLD',
      paidAt: '2026-11-01T10:00:00.000Z',
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusRevoked: false, issuedSnapshotHashes: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)] }
    });
    const newOrder = makeOrder({
      orderId: 'SW_ORD_NEW',
      paidAt: '2026-12-20T10:00:00.000Z',
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusRevoked: false, issuedSnapshotHashes: [] }
    });
    const store = new Map([['SW_ORD_OLD', oldOrder], ['SW_ORD_NEW', newOrder]]);
    const oldRef = makeMockOrderRef(store, 'SW_ORD_OLD');
    const newRef = makeMockOrderRef(store, 'SW_ORD_NEW');
    const tx = { update: (r, p) => r.update(p) };

    const res = await checkAndRecordVersionIssuanceInTx({
      tx,
      orderRef: oldRef,
      orderData: oldOrder,
      allValidOrdersForWill: [newOrder, oldOrder],
      allValidOrderEntries: [
        { orderId: 'SW_ORD_NEW', ref: newRef, data: newOrder, paidAtMs: Date.parse(newOrder.paidAt) },
        { orderId: 'SW_ORD_OLD', ref: oldRef, data: oldOrder, paidAtMs: Date.parse(oldOrder.paidAt) }
      ],
      snapshotHash: 'd'.repeat(64)
    });
    expect(res.allowed).toBe(true);
    expect(res.isRedownload).toBe(false);
    expect(res.countedOrderId).toBe('SW_ORD_NEW');
    expect(store.get('SW_ORD_OLD').versionAllowance.issuedSnapshotHashes).toHaveLength(3);
    expect(store.get('SW_ORD_NEW').versionAllowance.issuedSnapshotHashes).toEqual(['d'.repeat(64)]);
  });

  it('Item 1 & 4: applyCreditWrites applies bonus directly to referrer latest valid PAID order with friend orderId (not banked)', () => {
    const { applyCreditWrites } = require('../../functions/referral-helpers.js');
    const writes = [];
    const fakeAdmin = {
      firestore: {
        FieldValue: {
          serverTimestamp: () => 'SERVER_TS',
          arrayUnion: (v) => ({ __arrayUnion: v })
        }
      }
    };
    const t = {
      set: (ref, data, opts) => writes.push({ path: ref.path, data, opts }),
      update: (ref, data) => writes.push({ path: ref.path, data })
    };
    const db = {
      collection: (col) => ({
        doc: (id) => ({ path: `${col}/${id}` })
      })
    };
    const refOrder = makeOrder({
      orderId: 'SW_REF_ORD_1',
      uid: 'uid_ref',
      paidAt: '2026-12-10T10:00:00.000Z',
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusRevoked: false, issuedSnapshotHashes: ['a'.repeat(64)] }
    });
    applyCreditWrites(t, db, fakeAdmin, {
      orderId: 'SW_FRIEND_ORD_1',
      payerUid: 'uid_friend',
      referredBy: 'uid_ref',
      creditRedeemed: 0,
      isPaid: true,
      payerCreditDoc: { exists: false, data: () => ({}) },
      referrerCreditDoc: { exists: true, data: () => ({ balance: 0, totalEarned: 0, totalReferred: 0, creditedOrderIds: [], creditedFriendUids: [] }) },
      referrerPaidOrdersSnap: { empty: false, docs: [{ id: 'SW_REF_ORD_1', ref: { path: 'orders/SW_REF_ORD_1' }, data: () => refOrder }] },
      payerPriorReferredOrdersSnap: { empty: true, docs: [] }
    });

    const orderWrite = writes.find((w) => w.path === 'orders/SW_REF_ORD_1');
    const creditWrite = writes.find((w) => w.path === 'referralCredits/uid_ref');
    expect(orderWrite).toBeDefined();
    expect(orderWrite.data.versionAllowance.referralBonusGranted).toBe(true);
    expect(orderWrite.data.versionAllowance.referralBonusOrderId).toBe('SW_FRIEND_ORD_1');
    expect(orderWrite.data.versionAllowance.referralBonusRevoked).toBe(false);
    expect(orderWrite.data.versionAllowance.issuedSnapshotHashes).toEqual(['a'.repeat(64)]);
    expect(creditWrite.data.unusedReferralVersionBonus).toBeUndefined();
    expect(creditWrite.data.balance).toBeUndefined();
    expect(creditWrite.data.totalEarned).toBeUndefined();
    expect(creditWrite.data.totalReferred).toBe(1);
  });

  it('Item 4 & 5: banks with unusedReferralVersionBonusOrderId when no eligible order; blocks legacy prior-credited friend', () => {
    const { applyCreditWrites } = require('../../functions/referral-helpers.js');
    const fakeAdmin = {
      firestore: {
        FieldValue: {
          serverTimestamp: () => 'SERVER_TS',
          arrayUnion: (v) => ({ __arrayUnion: v })
        }
      }
    };
    const db = { collection: (col) => ({ doc: (id) => ({ path: `${col}/${id}` }) }) };

    // Bank when no eligible order
    const bankWrites = [];
    applyCreditWrites(
      { set: (ref, data, opts) => bankWrites.push({ path: ref.path, data, opts }), update: () => {} },
      db, fakeAdmin,
      {
        orderId: 'SW_FRIEND_ORD_BANK',
        payerUid: 'uid_friend_new',
        referredBy: 'uid_ref',
        creditRedeemed: 0,
        isPaid: true,
        payerCreditDoc: { exists: false, data: () => ({}) },
        referrerCreditDoc: { exists: false, data: () => ({}) },
        referrerPaidOrdersSnap: { empty: true, docs: [] },
        payerPriorReferredOrdersSnap: { empty: true, docs: [] }
      }
    );
    const bankCreditWrite = bankWrites.find((w) => w.path === 'referralCredits/uid_ref');
    expect(bankCreditWrite.data.unusedReferralVersionBonus).toBe(1);
    expect(bankCreditWrite.data.unusedReferralVersionBonusOrderId).toBe('SW_FRIEND_ORD_BANK');

    // Legacy friend with prior PAID order absent from creditedFriendUids -> NO bonus
    const legacyWrites = [];
    applyCreditWrites(
      { set: (ref, data, opts) => legacyWrites.push({ path: ref.path, data, opts }), update: () => {} },
      db, fakeAdmin,
      {
        orderId: 'SW_FRIEND_ORD_2',
        payerUid: 'uid_friend_legacy',
        referredBy: 'uid_ref',
        creditRedeemed: 0,
        isPaid: true,
        payerCreditDoc: { exists: false, data: () => ({}) },
        referrerCreditDoc: { exists: true, data: () => ({ balance: 50, totalEarned: 50, totalReferred: 1, creditedOrderIds: ['SW_FRIEND_ORD_1'], creditedFriendUids: [] }) },
        referrerPaidOrdersSnap: { empty: true, docs: [] },
        payerPriorReferredOrdersSnap: { empty: false, docs: [{ id: 'SW_FRIEND_ORD_1', data: () => makeOrder({ orderId: 'SW_FRIEND_ORD_1', uid: 'uid_friend_legacy', referredBy: 'uid_ref' }) }] }
      }
    );
    const legacyCreditWrite = legacyWrites.find((w) => w.path === 'referralCredits/uid_ref');
    expect(legacyCreditWrite.data.unusedReferralVersionBonus).toBeUndefined();
    expect(legacyCreditWrite.data.unusedReferralVersionBonusOrderId).toBeUndefined();
    expect(legacyCreditWrite.data.creditedFriendUids).toBeUndefined();
  });

  it('Aggregate allowance: newest order exhausted (4/4), older order has 1 bonus slot (3/4) blocks repayment, shows 1 left, downloads on older order, then allows repayment at 0', async () => {
    const {
      computeTotalVersionAllowance,
      checkAndRecordVersionIssuanceInTx
    } = require('../../functions/willVersionLimit.internal.cjs');
    const {
      evaluateRepaymentEligibility,
      resolveAuthoritativePaidOrderForEvaluation
    } = require('../../api/_lib/payments/paidOrderLookup.js');

    const olderOrder = makeOrder({
      orderId: 'SW_ORD_OLDER_BONUS',
      paidAt: '2026-11-01T10:00:00.000Z',
      versionAllowance: {
        baseVersions: 3,
        referralBonusGranted: true,
        referralBonusOrderId: 'SW_FRIEND_ORD_9',
        referralBonusRevoked: false,
        issuedSnapshotHashes: ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)]
      }
    });
    const newestOrder = makeOrder({
      orderId: 'SW_ORD_NEWEST_FULL',
      paidAt: '2026-12-20T10:00:00.000Z',
      versionAllowance: {
        baseVersions: 3,
        referralBonusGranted: true,
        referralBonusOrderId: 'SW_FRIEND_ORD_10',
        referralBonusRevoked: false,
        issuedSnapshotHashes: ['4'.repeat(64), '5'.repeat(64), '6'.repeat(64), '7'.repeat(64)]
      }
    });

    const store = new Map([
      ['SW_ORD_OLDER_BONUS', olderOrder],
      ['SW_ORD_NEWEST_FULL', newestOrder]
    ]);
    const oldRef = makeMockOrderRef(store, 'SW_ORD_OLDER_BONUS');
    const newRef = makeMockOrderRef(store, 'SW_ORD_NEWEST_FULL');
    const db = {
      collection() {
        return {
          doc: (id) => makeMockOrderRef(store, id),
          where() {
            const q = {
              where() { return q; },
              async get() {
                const docs = Array.from(store.entries()).map(([id, data]) => ({
                  id,
                  ref: makeMockOrderRef(store, id),
                  data: () => structuredClone(data)
                }));
                return { empty: docs.length === 0, docs };
              }
            };
            return q;
          }
        };
      }
    };

    // 1. Single aggregate function returns 1 remaining across all orders
    const agg = computeTotalVersionAllowance([newestOrder, olderOrder]);
    expect(agg.totalAllowed).toBe(8);
    expect(agg.used).toBe(7);
    expect(agg.remaining).toBe(1);

    // 2. evaluateRepaymentEligibility MUST refuse payment while 1 slot remains on older order
    const repayBefore = await evaluateRepaymentEligibility(db, { uid: 'uid_user1', willId: 'will-uid_user1' });
    expect(repayBefore.allowed).toBe(false);
    expect(repayBefore.code).toBe('ERR_WILL_ALREADY_PAID');
    expect(repayBefore.versionAllowance.remaining).toBe(1);

    // 3. resolveAuthoritativePaidOrderForEvaluation returns allValidOrders even when newest orderId is passed
    const resolved = await resolveAuthoritativePaidOrderForEvaluation(db, {
      uid: 'uid_user1',
      willId: 'will-uid_user1',
      requestedOrderId: 'SW_ORD_NEWEST_FULL'
    });
    expect(resolved.isVerifiedPaid).toBe(true);
    expect(resolved.allValidOrders).toHaveLength(2);
    expect(computeTotalVersionAllowance(resolved.allValidOrders).remaining).toBe(1);

    // 4. Issuance uses the 1 remaining slot on the older order (leaving newest untouched)
    const tx = { update: (r, p) => r.update(p) };
    const issueRes = await checkAndRecordVersionIssuanceInTx({
      tx,
      orderRef: newRef,
      orderData: newestOrder,
      allValidOrdersForWill: [newestOrder, olderOrder],
      allValidOrderEntries: [
        { orderId: 'SW_ORD_NEWEST_FULL', ref: newRef, data: newestOrder, paidAtMs: Date.parse(newestOrder.paidAt) },
        { orderId: 'SW_ORD_OLDER_BONUS', ref: oldRef, data: olderOrder, paidAtMs: Date.parse(olderOrder.paidAt) }
      ],
      snapshotHash: '8'.repeat(64)
    });
    expect(issueRes.allowed).toBe(true);
    expect(issueRes.countedOrderId).toBe('SW_ORD_OLDER_BONUS');
    expect(issueRes.allowance.remaining).toBe(0);
    expect(issueRes.allowance.totalAllowed).toBe(8);
    expect(issueRes.allowance.used).toBe(8);

    // 5. After that slot is consumed (total remaining === 0), repayment IS allowed
    const repayAfter = await evaluateRepaymentEligibility(db, { uid: 'uid_user1', willId: 'will-uid_user1' });
    expect(repayAfter.allowed).toBe(true);
    expect(repayAfter.versionAllowance.remaining).toBe(0);
  });
});
