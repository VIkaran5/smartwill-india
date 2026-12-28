import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  validateNonGoaExecutionReadiness
} = require('../../api/_lib/validation/executionReadinessValidator.js');
const willSnapshotMod = require('../../functions/willSnapshotSerializer.cjs');
const versionLimitMod = require('../../functions/willVersionLimit.internal.cjs');

import { generateEnglishWillPDFDynamic } from '../../js/services/pdfEnglish.js';
import { derivePaidOrderStatus } from '../../js/services/checkoutEligibility.js';
import { findBeneficiaryWitnessWarnings } from '../../js/legal/v1Support.js';
import { ROI_SELF_DECL_UI_TEXT, ROI_SELF_DECL_QUESTIONS, ROI_SELF_DECL_VERSION, CANONICAL_ROI_SELF_DECL_TEXT, computeLocalizedDeclarationHash, computeRoiContextFingerprint } from '../../js/legal/roiSelfDeclaration.js';
import { updateState, resetState, getState } from '../../js/state/store.js';
import { initGoaPersonalMetadata, syncRoiSelfDeclarationUiFromState, syncRoiStep5AcknowledgementUiFromState } from '../../js/stage4/goaPersonalMetadata.js';
import { setLanguage } from '../../js/i18n/index.js';
import { resetPaymentState } from '../../js/services/payment.js';
import { renderVersionAllowanceUI } from '../../js/services/pdf.js';

function extractPdfText(buffer) {
  const raw = buffer.toString('latin1');
  const parts = [raw];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = streamRe.exec(raw)) !== null) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(m[1], 'latin1'));
      parts.push(inflated.toString('latin1'));
    } catch {
      // Uncompressed or non-zlib stream
    }
  }
  return parts.join('\n');
}

function buildValidNonGoaWill(overrides = {}) {
  return {
    willId: 'will-batch-test-1',
    userId: 'uid-batch-1',
    personal: {
      fullName: 'Test User Batch',
      fatherName: 'Test Father',
      motherName: 'Test Mother',
      dob: '1985-01-01',
      gender: 'Male',
      religion: 'Hindu',
      isSpecialMarriageAct: false,
      civilMarriage: false,
      govtIdType: 'Aadhaar Card',
      govtIdDigits: '1234',
      phone: '+91 9876543210',
      email: 'test@example.com',
      addressLine1: '12-3-456 Banjara Hills',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500034',
      pincode: '500034',
      pob: 'Hyderabad, Telangana',
      placeOfBirth: 'Hyderabad, Telangana',
      occupation: 'Engineer',
      maritalStatus: 'MARRIED',
      willExecutionDate: '2026-12-20',
      willExecutionPlace: 'Hyderabad',
      ...(overrides.personal || {})
    },
    assets: overrides.assets || [
      {
        id: 1,
        type: 'Bank Account / FD',
        desc: 'SBI Savings Account ending in 4589, Hyderabad',
        value: 500000,
        ownershipPercentage: 100,
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      }
    ],
    beneficiaries: overrides.beneficiaries || [
      { id: 1, name: 'Test Spouse', relation: 'Spouse', phone: '9876543211' }
    ],
    residuary: overrides.residuary || {
      allocations: [{ beneficiaryId: 1, percentage: 100 }]
    },
    executor: overrides.executor || {
      name: 'Test Executor',
      relation: 'Friend'
    },
    witnesses: overrides.witnesses || [
      { name: 'Dr. Ashok Mehta', address: 'Road No 2, Banjara Hills, Hyderabad' },
      { name: 'Suresh Nambiar', address: 'High Court Road, Secunderabad' }
    ],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    ...(overrides.extra || {})
  };
}

function buildValidNonGoaPersonalLaw() {
  return {
    regime: 'HINDU',
    isGoa: false,
    isHindu: true,
    requiresLegalReview: false,
    section57Clause: 'SECTION_57_C',
    scheduleIIIApplicable: true,
    blockers: []
  };
}

function allNoAnswers() {
  const out = {};
  for (const q of ROI_SELF_DECL_QUESTIONS) out[q.id] = 'NO';
  return out;
}

describe('Preview Batch Fixes A-I (failing tests first)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    resetState();
    setLanguage('en');
  });

  // ── Bug A: [OBJECT OBJECT] on English PDF headings ──
  it('Bug A: generated English PDF headings contain zero [OBJECT OBJECT] and include proper tags', async () => {
    const baseWill = buildValidNonGoaWill({ extra: { snapshotHash: 'a'.repeat(64) } });
    const will = {
      ...baseWill,
      personal: {
        ...baseWill.personal,
        roiSelfDeclaration: {
          version: ROI_SELF_DECL_VERSION,
          textVersion: ROI_SELF_DECL_VERSION,
          language: 'en',
          localizedTextHash: computeLocalizedDeclarationHash('en', ROI_SELF_DECL_VERSION),
          answers: allNoAnswers(),
          acknowledged: true,
          contextFingerprint: computeRoiContextFingerprint(baseWill.personal, baseWill),
          declarationText: CANONICAL_ROI_SELF_DECL_TEXT,
          signedByUid: baseWill.userId,
          signedAt: '2026-12-28T10:00:00.000Z'
        }
      }
    };
    const doc = await generateEnglishWillPDFDynamic(will, {
      allowRoiSelfDeclaration: true,
      claims: {
        purpose: 'LEGAL_EVALUATION',
        userId: will.userId,
        willId: will.willId,
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        snapshotHash: 'a'.repeat(64),
        expiresAt: Date.now() + 60000
      },
      signature: 'b'.repeat(64),
      authContext: {
        claims: {
          purpose: 'LEGAL_EVALUATION',
          userId: will.userId,
          willId: will.willId,
          jurisdictionStatus: 'GOA_NOT_APPLICABLE',
          snapshotHash: 'a'.repeat(64),
          expiresAt: Date.now() + 60000
        },
        signature: 'b'.repeat(64)
      }
    });
    const pdfBuf = Buffer.from(doc.output('arraybuffer'));
    const text = extractPdfText(pdfBuf);
    expect(text).not.toMatch(/\[object\s+object\]/i);
    expect(text).toMatch(/SECTION I:/i);
    expect(text).toMatch(/SECTION IV:/i);
    expect(text).toMatch(/ATTESTATION BY TWO WITNESSES/i);
    expect(text).toMatch(/Test Executor/i);
  });

  // ── Bug B: saveCurrentStepInputs wiping executor outside Step 5 + missing markEvaluationStale ──
  it('Bug B1: saveCurrentStepInputs outside Step 5 never wipes populated state.executor/trustees/declarationAccepted', async () => {
    document.body.innerHTML = `
      <input id="executorName" value="">
      <input id="executorRelation" value="">
      <input id="trusteePrimaryName" value="">
      <input id="trusteeAlternateName" value="">
      <input id="confirmCheckbox" type="checkbox">
    `;
    updateState({
      currentStep: 1,
      executor: { name: 'Test Executor', relation: 'Friend' },
      trustees: { primaryName: 'Trustee One', alternateName: '' },
      declarationAccepted: true
    });
    const { saveCurrentStepInputs } = await import('../../js/events/bindings.js');
    saveCurrentStepInputs();
    const st = getState();
    expect(st.executor.name).toBe('Test Executor');
    expect(st.executor.relation).toBe('Friend');
    expect(st.trustees.primaryName).toBe('Trustee One');
    expect(st.declarationAccepted).toBe(true);
  });

  it('Bug B2: editing #executorName marks an active legal evaluation stale', async () => {
    document.body.innerHTML = `
      <div id="step5">
        <input id="executorName" value="">
        <input id="confirmCheckbox" type="checkbox">
      </div>
    `;
    const { bindEvents } = await import('../../js/events/bindings.js');
    bindEvents();
    updateState({
      currentStep: 5,
      legalEvaluation: { evaluationId: 'eval_1', isStale: false },
      legalEvaluationLifecycle: { status: 'completed', generation: 1 }
    });
    const execEl = document.getElementById('executorName');
    execEl.value = 'Test Executor';
    execEl.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().legalEvaluation.isStale).toBe(true);
    expect(getState().legalEvaluationLifecycle.status).toBe('stale');
  });

  // ── Bug C: Scary amber banner on fresh post-Cashfree redirect reload ──
  it('Bug C: fresh post-payment reload (null local evaluation, no mismatch) shows reassuring non-scary status', () => {
    const status = derivePaidOrderStatus(
      { willId: 'will-1', paidOrderId: 'SW_123', legalEvaluation: null },
      { orderId: 'SW_123', willId: 'will-1', evaluationId: 'eval_1' },
      false
    );
    expect(status.status).toBe('PENDING_VERIFICATION');
    expect(status.isBlocked).toBe(false);
    expect(status.title).toMatch(/Payment Confirmed/i);
    expect(status.title).not.toMatch(/Verify Legal Status Before Download/i);
    expect(status.message).toMatch(/Download Will PDF/i);

    // Fresh reload where evaluation matched & passed, lifecycle idle (NOT stale) -> reassuring
    const postReloadEval = derivePaidOrderStatus(
      {
        willId: 'will-1',
        paidOrderId: 'SW_123',
        legalEvaluation: {
          evaluationId: 'eval_1',
          willId: 'will-1',
          orderId: null,
          canGenerateWill: true,
          nonGoaReleaseApproved: true,
          isProvisional: false,
          isStale: false,
          jurisdictionStatus: 'GOA_NOT_APPLICABLE',
          jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
          personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
          audit: { isExecutionReady: true, blockers: [] }
        },
        legalEvaluationLifecycle: { status: 'idle', generation: 0 }
      },
      { orderId: 'SW_123', willId: 'will-1', evaluationId: 'eval_1' },
      false
    );
    expect(postReloadEval.title).toMatch(/Payment Confirmed/i);
    expect(postReloadEval.title).not.toMatch(/Draft Changed/i);

    // Verification currently in flight right after Cashfree redirect (status='pending', old eval marked stale) -> reassuring
    const pendingEval = derivePaidOrderStatus(
      {
        willId: 'will-1',
        paidOrderId: 'SW_123',
        legalEvaluation: {
          evaluationId: 'eval_1',
          willId: 'will-1',
          orderId: null,
          canGenerateWill: true,
          nonGoaReleaseApproved: true,
          isProvisional: false,
          isStale: true,
          jurisdictionStatus: 'GOA_NOT_APPLICABLE',
          jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
          personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
          audit: { isExecutionReady: true, blockers: [] }
        },
        legalEvaluationLifecycle: { status: 'pending', generation: 5 }
      },
      { orderId: 'SW_123', willId: 'will-1', evaluationId: 'eval_1' },
      false
    );
    expect(pendingEval.title).toMatch(/Payment Confirmed/i);
    expect(pendingEval.title).not.toMatch(/Draft Changed/i);

    // Explicitly stale draft -> truthful "Draft Changed" warning
    const staleEval = derivePaidOrderStatus(
      {
        willId: 'will-1',
        paidOrderId: 'SW_123',
        legalEvaluation: {
          evaluationId: 'eval_1',
          willId: 'will-1',
          orderId: null,
          canGenerateWill: true,
          nonGoaReleaseApproved: true,
          isProvisional: false,
          isStale: true,
          jurisdictionStatus: 'GOA_NOT_APPLICABLE',
          jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
          personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
          audit: { isExecutionReady: true, blockers: [] }
        },
        legalEvaluationLifecycle: { status: 'stale', generation: 2 }
      },
      { orderId: 'SW_123', willId: 'will-1', evaluationId: 'eval_1' },
      false
    );
    expect(staleEval.title).toMatch(/Draft Changed/i);

    // Real mismatch MUST still keep the strict warning
    const mismatch = derivePaidOrderStatus(
      {
        willId: 'will-1',
        paidOrderId: 'SW_123',
        legalEvaluation: { evaluationId: 'eval_OTHER', willId: 'will-OTHER', orderId: 'SW_OTHER' }
      },
      { orderId: 'SW_123', willId: 'will-1', evaluationId: 'eval_1' },
      false
    );
    expect(mismatch.message).toMatch(/does not match/i);
  });

  // ── Bug D: Server-side blank Special Marriage Act check ──
  it('Bug D: validateNonGoaExecutionReadiness rejects blank isSpecialMarriageAct with ERR_V1_SMA_ANSWER_REQUIRED', () => {
    const will = buildValidNonGoaWill({ personal: { isSpecialMarriageAct: undefined, civilMarriage: undefined } });
    const res = validateNonGoaExecutionReadiness(will, {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      personalLaw: buildValidNonGoaPersonalLaw(),
      referenceDate: '2026-12-28'
    });
    expect(res.isValid).toBe(false);
    expect(res.subCode).toBe('ERR_V1_SMA_ANSWER_REQUIRED');

    const okWill = buildValidNonGoaWill({ personal: { isSpecialMarriageAct: false, civilMarriage: false } });
    const okRes = validateNonGoaExecutionReadiness(okWill, {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      personalLaw: buildValidNonGoaPersonalLaw(),
      referenceDate: '2026-12-28'
    });
    expect(okRes.isValid).toBe(true);
  });

  // ── Feature E: Date/Place-only change free (excluded from version-limit key, kept in snapshotHash) ──
  it('Feature E: canonicalizeVersionLimitKey ignores only willExecutionDate and willExecutionPlace while snapshotHash keeps them', () => {
    expect(typeof willSnapshotMod.canonicalizeVersionLimitKey).toBe('function');
    const willA = buildValidNonGoaWill({ personal: { willExecutionDate: '2026-12-20', willExecutionPlace: 'Hyderabad' } });
    const willB = buildValidNonGoaWill({ personal: { willExecutionDate: '2026-12-25', willExecutionPlace: 'Secunderabad' } });
    const willC = buildValidNonGoaWill({
      personal: { willExecutionDate: '2026-12-20', willExecutionPlace: 'Hyderabad' },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'ICICI FD 9999', value: 600000, ownershipPercentage: 100, allocations: [{ beneficiaryId: 1, percentage: 100 }] }]
    });

    const snapA = crypto.createHash('sha256').update(willSnapshotMod.canonicalizeWillSnapshot(willA)).digest('hex');
    const snapB = crypto.createHash('sha256').update(willSnapshotMod.canonicalizeWillSnapshot(willB)).digest('hex');
    expect(snapA).not.toBe(snapB);

    const keyA = crypto.createHash('sha256').update(willSnapshotMod.canonicalizeVersionLimitKey(willA)).digest('hex');
    const keyB = crypto.createHash('sha256').update(willSnapshotMod.canonicalizeVersionLimitKey(willB)).digest('hex');
    const keyC = crypto.createHash('sha256').update(willSnapshotMod.canonicalizeVersionLimitKey(willC)).digest('hex');
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);
  });

  it('Feature E: checkAndRecordVersionIssuanceInTx does not consume a version slot for date/place-only changes', async () => {
    let storedOrder = {
      orderId: 'SW_V1',
      status: 'PAID',
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusRevoked: false, issuedSnapshotHashes: [] }
    };
    const fakeRef = { id: 'SW_V1' };
    const fakeTx = {
      update: async (_ref, patch) => {
        storedOrder = { ...storedOrder, ...patch };
      }
    };
    const h1 = '1'.repeat(64);
    const h2 = '2'.repeat(64);
    const h3 = '3'.repeat(64);
    const k1 = 'a'.repeat(64);
    const k3 = 'c'.repeat(64);

    const r1 = await versionLimitMod.checkAndRecordVersionIssuanceInTx({
      tx: fakeTx,
      orderRef: fakeRef,
      orderData: storedOrder,
      allValidOrderEntries: [{ ref: fakeRef, data: storedOrder, orderId: 'SW_V1' }],
      snapshotHash: h1,
      versionKey: k1
    });
    expect(r1.isRedownload).toBe(false);
    expect(r1.allowance.used).toBe(1);
    expect(storedOrder.versionAllowance.issuedSnapshotHashes).toEqual([h1]);
    expect(storedOrder.versionAllowance.issuedVersionKeys).toEqual([k1]);

    // Date/place-only edit -> different snapshotHash h2, SAME versionKey k1 -> free!
    const r2 = await versionLimitMod.checkAndRecordVersionIssuanceInTx({
      tx: fakeTx,
      orderRef: fakeRef,
      orderData: storedOrder,
      allValidOrderEntries: [{ ref: fakeRef, data: storedOrder, orderId: 'SW_V1' }],
      snapshotHash: h2,
      versionKey: k1
    });
    expect(r2.isRedownload).toBe(true);
    expect(r2.isDatePlaceOnlyChange).toBe(true);
    expect(r2.allowance.used).toBe(1);
    expect(storedOrder.versionAllowance.issuedSnapshotHashes).toEqual([h1]);

    // Substantive edit -> new versionKey k3 -> consumes slot 2
    const r3 = await versionLimitMod.checkAndRecordVersionIssuanceInTx({
      tx: fakeTx,
      orderRef: fakeRef,
      orderData: storedOrder,
      allValidOrderEntries: [{ ref: fakeRef, data: storedOrder, orderId: 'SW_V1' }],
      snapshotHash: h3,
      versionKey: k3
    });
    expect(r3.isRedownload).toBe(false);
    expect(r3.allowance.used).toBe(2);
    expect(storedOrder.versionAllowance.issuedSnapshotHashes).toEqual([h1, h3]);
  });

  // ── Bug F: Stale versionAllowance UI clear helper ──
  it('Bug F: renderVersionAllowanceUI(null) hides and clears stale version text', () => {
    document.body.innerHTML = `
      <div id="versionAllowanceDisplay">Versions used: 0 of 3 (3 edits left) — re-downloads are free.</div>
      <div id="versionLimitReachedBox"></div>
      <div id="versionLimitReachedText">old</div>
    `;
    expect(typeof renderVersionAllowanceUI).toBe('function');
    renderVersionAllowanceUI(null);
    const vaEl = document.getElementById('versionAllowanceDisplay');
    expect(vaEl.classList.contains('hidden')).toBe(true);
    expect(vaEl.textContent).toBe('');
  });

  // ── Bug G: ROI Not sure / Yes / blank shows green "All 6 questions answered No" ──
  it('Bug G: Step 1 ROI banner never shows green when any answer is UNSURE, YES, or blank (even while acknowledged=false)', () => {
    document.body.innerHTML = `
      <div id="step1"><div class="address-section-box"></div></div>
      <div id="step5"><input id="confirmCheckbox" type="checkbox"></div>
    `;
    initGoaPersonalMetadata();
    const basePersonal = {
      pob: 'Hyderabad, Telangana',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500034',
      pincode: '500034'
    };

    // 1. Q1 = UNSURE, acknowledged = false
    updateState({
      personal: {
        ...basePersonal,
        roiSelfDeclaration: {
          version: ROI_SELF_DECL_VERSION,
          textVersion: ROI_SELF_DECL_VERSION,
          language: 'en',
          localizedTextHash: computeLocalizedDeclarationHash('en', ROI_SELF_DECL_VERSION),
          answers: { ...allNoAnswers(), bornInGoaDamanDiu: 'UNSURE' },
          acknowledged: false,
          declarationText: CANONICAL_ROI_SELF_DECL_TEXT
        }
      }
    });
    syncRoiSelfDeclarationUiFromState(getState());
    let statusText = document.getElementById('roiSelfDeclStatus')?.textContent || '';
    expect(statusText).not.toMatch(/All 6 questions answered "No"/i);
    expect(statusText).toMatch(/Yes, Not sure, or Goa/i);

    // 2. Q1 = YES, acknowledged = false
    updateState({
      personal: {
        ...basePersonal,
        roiSelfDeclaration: {
          ...getState().personal.roiSelfDeclaration,
          answers: { ...allNoAnswers(), bornInGoaDamanDiu: 'YES' },
          acknowledged: false
        }
      }
    });
    syncRoiSelfDeclarationUiFromState(getState());
    statusText = document.getElementById('roiSelfDeclStatus')?.textContent || '';
    expect(statusText).not.toMatch(/All 6 questions answered "No"/i);
    expect(statusText).toMatch(/Yes, Not sure, or Goa/i);

    // 3. Only 5 of 6 answered NO (1 blank), acknowledged = false
    const fiveNo = allNoAnswers();
    delete fiveNo.hasPropertyInGoaDamanDiu;
    updateState({
      personal: {
        ...basePersonal,
        roiSelfDeclaration: {
          ...getState().personal.roiSelfDeclaration,
          answers: fiveNo,
          acknowledged: false
        }
      }
    });
    syncRoiSelfDeclarationUiFromState(getState());
    statusText = document.getElementById('roiSelfDeclStatus')?.textContent || '';
    expect(statusText).not.toMatch(/All 6 questions answered "No"/i);
    expect(statusText).toMatch(/Complete all 6 questions/i);

    // 4. All 6 NO, acknowledged = false -> green ready notice!
    updateState({
      personal: {
        ...basePersonal,
        roiSelfDeclaration: {
          ...getState().personal.roiSelfDeclaration,
          answers: allNoAnswers(),
          acknowledged: false
        }
      }
    });
    syncRoiSelfDeclarationUiFromState(getState());
    statusText = document.getElementById('roiSelfDeclStatus')?.textContent || '';
    expect(statusText).toMatch(/All 6 questions answered "No"/i);

    // 5. Goa PIN 403001 shows top locked notice + disables radios, then 500034 re-enables them!
    updateState({ personal: { ...basePersonal, addressCity: 'Panaji', addressState: 'Goa', addressPincode: '403001', pincode: '403001' } });
    syncRoiSelfDeclarationUiFromState(getState());
    expect(document.getElementById('roiSelfDeclLockedNotice')).not.toBeNull();
    expect(document.querySelector('input[name="roiDeclQ_bornInGoaDamanDiu"]')?.disabled).toBe(true);

    updateState({ personal: { ...basePersonal, addressCity: 'Hyderabad', addressState: 'Telangana', addressPincode: '500034', pincode: '500034' } });
    syncRoiSelfDeclarationUiFromState(getState());
    expect(document.getElementById('roiSelfDeclLockedNotice')).toBeNull();
    expect(document.querySelector('input[name="roiDeclQ_bornInGoaDamanDiu"]')?.disabled).toBe(false);
  });

  // ── Bug H: resetPaymentState clears stale legalEvaluation ──
  it('Bug H: resetPaymentState clears stale legalEvaluation so bound evaluationId cannot be reused', () => {
    document.body.innerHTML = `
      <div id="prePaymentState" class="hidden"></div>
      <div id="postPaymentState"></div>
      <div id="postPaymentEligibilityBanner"></div>
      <button id="payNowBtn"></button>
    `;
    updateState({
      paidOrderId: 'SW_OLD',
      legalEvaluation: { evaluationId: 'eval_bound_to_old_order', isStale: false },
      legalEvaluationLifecycle: { status: 'completed', generation: 2 }
    });
    resetPaymentState();
    expect(getState().legalEvaluation).toBeNull();
    expect(getState().legalEvaluationLifecycle.status).toBe('idle');
  });

  // ── Bug I: Telugu & Hindi localization of dynamic messages ──
  it('Bug I: Telugu and Hindi strings exist for ROI status, witness Sec 67 warning, and Additional legal particulars', () => {
    expect(ROI_SELF_DECL_UI_TEXT.te.readyNotice).toBeTruthy();
    expect(ROI_SELF_DECL_UI_TEXT.te.incompleteNotice).toBeTruthy();
    expect(ROI_SELF_DECL_UI_TEXT.te.lockedTopNotice).toBeTruthy();
    expect(ROI_SELF_DECL_UI_TEXT.hi.readyNotice).toBeTruthy();
    expect(ROI_SELF_DECL_UI_TEXT.hi.incompleteNotice).toBeTruthy();
    expect(ROI_SELF_DECL_UI_TEXT.hi.lockedTopNotice).toBeTruthy();

    const teWarn = findBeneficiaryWitnessWarnings([{ name: 'Test Spouse' }], [{ name: 'Test Spouse' }], 'te');
    const hiWarn = findBeneficiaryWitnessWarnings([{ name: 'Test Spouse' }], [{ name: 'Test Spouse' }], 'hi');
    expect(teWarn[0]).toMatch(/సెక్షన్ 67/);
    expect(hiWarn[0]).toMatch(/धारा 67/);

    document.body.innerHTML = `<div id="step1"><div class="address-section-box"></div></div>`;
    setLanguage('te');
    initGoaPersonalMetadata();
    expect(document.getElementById('stage4GoaMetadataTitle')?.textContent).not.toBe('Additional legal particulars');
  });
});
