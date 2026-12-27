import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getState, updateState, resetState, recordConsent, bindDraftToAuthenticatedUser } from '../../js/state/store.js';
import { serializeDraft } from '../../js/services/draftSerializer.js';
import { evaluateWillLegalCompliance, isEvaluationCurrent, invalidateLegalEvaluation } from '../../js/services/legalCompliance.js';
import { initCloudSync, initUserSync, cancelPendingAndHeldCloudWrites } from '../../js/services/cloudSync.js';
import { syncStep6EligibilityUI, initPaymentService } from '../../js/services/payment.js';
import { generateWillPDF } from '../../js/services/pdf.js';
import { getV1UnsupportedReasons } from '../../js/legal/v1Support.js';
import { logger } from '../../js/services/logger.js';

function makeEvalResponse(willId, uid, snapHash = 'a'.repeat(64)) {
  return {
    success: true,
    willId,
    evaluationId: `eval_b6_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    snapshotHash: snapHash,
    isProvisional: false,
    canGenerateWill: true,
    nonGoaReleaseApproved: true,
    jurisdictionStatus: 'GOA_NOT_APPLICABLE',
    jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
    personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
    audit: { isExecutionReady: true, blockers: [] },
    legalEvaluationContext: {
      claims: {
        version: 3,
        purpose: 'LEGAL_EVALUATION',
        userId: uid,
        willId,
        snapshotHash: snapHash,
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        expiresAt: Date.now() + 60 * 60 * 1000
      },
      signature: 'b'.repeat(64)
    }
  };
}

function seedValidUserAndWill(uid = 'usr_b6_test', personalOverrides = {}) {
  recordConsent();
  resetState();
  window.currentUser = {
    uid,
    email: 'b6@example.com',
    emailVerified: true,
    getIdToken: async () => 'tok_b6_test'
  };
  updateState({
    willId: `will-${uid}`,
    currentStep: 6,
    personal: {
      fullName: 'Test User B6',
      fatherName: 'Test Father',
      dob: '1985-01-01',
      gender: 'Male',
      religion: 'Hindu',
      govtIdType: 'Aadhaar Card',
      govtIdDigits: '1234',
      phone: '+91 9876543210',
      email: 'b6@example.com',
      addressLine1: '12-3-456 Banjara Hills',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500034',
      pob: 'Hyderabad, Telangana',
      isSpecialMarriageAct: false,
      willExecutionDate: '2026-12-20',
      willExecutionPlace: 'Hyderabad, Telangana',
      ...personalOverrides
    },
    assets: [{
      id: 1,
      type: 'Bank Account / FD',
      desc: 'SBI Savings 4589',
      value: '500000',
      details: { bankName: 'State Bank of India', last4: '4589' },
      allocations: [{ beneficiaryId: 1, percentage: 100 }]
    }],
    beneficiaries: [{ id: 1, name: 'Test Spouse', relation: 'Spouse', phone: '9876543211' }],
    residuary: { allocations: [{ beneficiaryId: 1, percentage: 100 }] },
    executor: { name: 'Test Executor', relation: 'Brother' },
    witnesses: [
      { name: 'Dr. Ashok Mehta', address: 'Hyderabad' },
      { name: 'Suresh Nambiar', address: 'Secunderabad' }
    ],
    declarationAccepted: true
  });
  bindDraftToAuthenticatedUser(uid);
}

describe('Blocker #6: Single-flight evaluate-legal, identical cloud echo guard, button locks & blank SMA block', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    cancelPendingAndHeldCloudWrites();
    invalidateLegalEvaluation();
    document.body.innerHTML = '';
    window.isPaymentUnlocked = false;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    cancelPendingAndHeldCloudWrites();
    invalidateLegalEvaluation();
    vi.restoreAllMocks();
  });

  it('1. Allows only ONE evaluate-legal HTTP call at a time; Pay reuses running result only when draft is unchanged', async () => {
    const uid = 'usr_b6_single';
    seedValidUserAndWill(uid);

    let inFlight = 0;
    let maxInFlight = 0;
    let totalCalls = 0;
    let releaseFirst = null;
    const firstStarted = new Promise((r) => { globalThis.__b6FirstStarted = r; });

    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/evaluate-legal')) {
        totalCalls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (totalCalls === 1) {
          globalThis.__b6FirstStarted();
          await new Promise((r) => { releaseFirst = r; });
        }
        inFlight -= 1;
        return {
          ok: true,
          status: 200,
          json: async () => makeEvalResponse(`will-${uid}`, uid)
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const p1 = evaluateWillLegalCompliance({ willData: getState() });
    await firstStarted;
    // Pay caller arrives while p1 is still running on unchanged draft
    const p2 = evaluateWillLegalCompliance({ willData: getState(), force: true, reuseIfUnchanged: true });
    releaseFirst();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(maxInFlight).toBe(1);
    expect(totalCalls).toBe(1);
    expect(r2.evaluationId).toBe(r1.evaluationId);
  });

  it('2. If draft changes while evaluate-legal is running, Pay waits for it and re-evaluates sequentially (never concurrent)', async () => {
    const uid = 'usr_b6_changed';
    seedValidUserAndWill(uid);

    let inFlight = 0;
    let maxInFlight = 0;
    let totalCalls = 0;
    let releaseFirst = null;
    const firstStarted = new Promise((r) => { globalThis.__b6ChangedStarted = r; });

    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/evaluate-legal')) {
        totalCalls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const callNo = totalCalls;
        if (callNo === 1) {
          globalThis.__b6ChangedStarted();
          await new Promise((r) => { releaseFirst = r; });
        }
        inFlight -= 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({ ...makeEvalResponse(`will-${uid}`, uid), evaluationId: `eval_seq_${callNo}` })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const p1 = evaluateWillLegalCompliance({ willData: getState() });
    await firstStarted;

    // Real edit occurs while p1 is running (changes fingerprint + digest)
    updateState({ personal: { dob: '1986-02-02' } });
    const p2 = evaluateWillLegalCompliance({ willData: getState(), force: true, reuseIfUnchanged: true });

    // Even after a tick, p2 MUST NOT have started a concurrent request
    await Promise.resolve();
    expect(maxInFlight).toBe(1);

    releaseFirst();
    const settled1 = await p1.catch((e) => e);
    const r2 = await p2;
    expect(settled1).toBeInstanceOf(Error);
    expect(maxInFlight).toBe(1);
    expect(totalCalls).toBe(2);
    expect(r2.evaluationId).toBe('eval_seq_2');
  });

  it('3. Logs exact stale reason when input mutates during an in-flight evaluation (stale check NOT weakened)', async () => {
    const uid = 'usr_b6_log';
    seedValidUserAndWill(uid);
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    let releaseCall = null;
    const started = new Promise((r) => { globalThis.__b6LogStarted = r; });
    global.fetch = vi.fn(async () => {
      globalThis.__b6LogStarted();
      await new Promise((r) => { releaseCall = r; });
      return { ok: true, status: 200, json: async () => makeEvalResponse(`will-${uid}`, uid) };
    });

    const evalPromise = evaluateWillLegalCompliance({ willData: getState() });
    await started;
    updateState({ personal: { dob: '1986-02-02' } });
    releaseCall();

    await expect(evalPromise).rejects.toMatchObject({ blockerCode: 'ERR_EVALUATION_STALE' });
    const staleLog = warnSpy.mock.calls.find((args) => String(args[0]).toLowerCase().includes('stale'));
    expect(staleLog).toBeTruthy();
    expect(JSON.stringify(staleLog)).toContain('state_fingerprint_mismatch');
  });

  it('4. Disables #payNowBtn while syncStep6EligibilityUI checks and disables #downloadPdfBtn while generateWillPDF checks', async () => {
    const uid = 'usr_b6_btns';
    seedValidUserAndWill(uid);
    document.body.innerHTML = `
      <div id="step6" class="wizard-step active">
        <div id="prePaymentState">
          <div id="prePaymentEligibilityBanner" class="hidden"></div>
          <button id="payNowBtn" type="button">Pay ₹299</button>
        </div>
        <div id="postPaymentState" class="hidden">
          <button id="downloadPdfBtn" type="button">Download Will PDF</button>
        </div>
      </div>
    `;

    let releaseEval = null;
    const started = new Promise((r) => { globalThis.__b6BtnStarted = r; });
    global.fetch = vi.fn(async () => {
      globalThis.__b6BtnStarted();
      await new Promise((r) => { releaseEval = r; });
      return { ok: true, status: 200, json: async () => makeEvalResponse(`will-${uid}`, uid) };
    });

    const payBtn = document.getElementById('payNowBtn');
    const checkPromise = syncStep6EligibilityUI({ runServerCheck: true, force: true });
    await started;
    expect(payBtn.disabled).toBe(true);
    releaseEval();
    await checkPromise;
    expect(payBtn.disabled).toBe(false);

    // Download button protection (use a distinct orderId so a real server check runs)
    localStorage.setItem('sw_last_paid_order_id', 'SW_ORD_DL_LOCK_1');
    const dlBtn = document.getElementById('downloadPdfBtn');
    let releaseDlEval = null;
    const dlStarted = new Promise((r) => { globalThis.__b6DlStarted = r; });
    global.fetch = vi.fn(async () => {
      globalThis.__b6DlStarted();
      await new Promise((r) => { releaseDlEval = r; });
      return { ok: false, status: 500, json: async () => ({ error: 'Simulated fail' }) };
    });
    const dlPromise = generateWillPDF(getState()).catch(() => {});
    await dlStarted;
    expect(dlBtn.disabled).toBe(true);
    releaseDlEval();
    await dlPromise;
    expect(dlBtn.disabled).toBe(false);
  });

  it('5. Identical-content cloud echo does NOT mark evaluation stale; real remote edit DOES mark it stale', async () => {
    const uid = 'usr_b6_echo';
    seedValidUserAndWill(uid);

    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => makeEvalResponse(`will-${uid}`, uid)
    }));
    await evaluateWillLegalCompliance({ willData: getState() });
    expect(isEvaluationCurrent(getState())).toBe(true);

    let snapshotCb = null;
    const mockDb = {
      collection: () => ({
        doc: () => ({
          collection: () => ({
            doc: () => ({
              onSnapshot: (cb) => { snapshotCb = cb; return () => {}; },
              set: async () => {}
            })
          })
        })
      })
    };
    initCloudSync(mockDb);
    initUserSync(window.currentUser);

    const rehydrateEvents = [];
    const onRehydrate = () => rehydrateEvents.push(1);
    window.addEventListener('smartwill_draft_rehydrated', onRehydrate);

    try {
      const localSerialized = serializeDraft(getState());
      const futureTs = Date.now() + 60000;
      if (snapshotCb) {
        // Identical content echo with newer server timestamp
        snapshotCb({
          exists: true,
          data: () => ({
            ...localSerialized,
            userId: uid,
            updatedAtClient: futureTs,
            draftVersion: 99,
            deviceId: localSerialized.deviceId
          })
        });
        expect(rehydrateEvents.length).toBe(0);
        expect(isEvaluationCurrent(getState())).toBe(true);

        // Real remote edit from another device (asset changed -> different contentHash)
        const remoteEdited = serializeDraft({
          ...getState(),
          assets: [{
            id: 1,
            type: 'Bank Account / FD',
            desc: 'ICICI Savings 9999',
            value: '900000',
            details: { bankName: 'ICICI Bank', last4: '9999' },
            allocations: [{ beneficiaryId: 1, percentage: 100 }]
          }]
        });
        snapshotCb({
          exists: true,
          data: () => ({
            ...remoteEdited,
            userId: uid,
            updatedAtClient: futureTs + 1000,
            draftVersion: 100,
            deviceId: 'other_device_xyz'
          })
        });
        expect(rehydrateEvents.length).toBe(1);
        expect(getState().legalEvaluation?.isStale).toBe(true);
        expect(isEvaluationCurrent(getState())).toBe(false);
      } else {
        throw new Error('Expected cloudSync snapshotCb to be attached');
      }
    } finally {
      window.removeEventListener('smartwill_draft_rehydrated', onRehydrate);
    }
  });

  it('6. Blank Special Marriage Act answer blocks payment before /api/create-order', async () => {
    const uid = 'usr_b6_sma_blank';
    seedValidUserAndWill(uid, { isSpecialMarriageAct: undefined, civilMarriage: undefined });

    const reasons = getV1UnsupportedReasons(getState());
    expect(reasons.some((r) => r.code === 'ERR_V1_SMA_ANSWER_REQUIRED')).toBe(true);

    document.body.innerHTML = `
      <div id="step6" class="wizard-step active">
        <div id="prePaymentState">
          <div id="prePaymentEligibilityBanner" class="hidden"></div>
          <button id="payNowBtn" type="button">Pay ₹299</button>
        </div>
        <div id="postPaymentState" class="hidden"></div>
      </div>
    `;
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    global.fetch = fetchSpy;

    initPaymentService();
    document.getElementById('payNowBtn').click();
    await vi.waitFor(() => {
      expect(document.getElementById('payNowBtn').disabled).toBe(true);
    }, { timeout: 2000 });
    expect(document.getElementById('prePaymentEligibilityBanner').textContent).toMatch(/Special Marriage Act/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('7. #payNowBtn re-reads bound state after bindDraftToAuthenticatedUser(uid) so userId does not trigger ERR_EVALUATION_STALE', async () => {
    const uid = 'usr_b6_bind_uid';
    recordConsent();
    resetState();
    window.currentUser = {
      uid,
      email: 'b6bind@example.com',
      emailVerified: true,
      getIdToken: async () => 'tok_b6_bind'
    };
    updateState({
      willId: `will-${uid}`,
      currentStep: 6,
      personal: {
        fullName: 'Bind User',
        dob: '1985-01-01',
        gender: 'Male',
        religion: 'Hindu',
        email: 'b6bind@example.com',
        pob: 'Hyderabad, Telangana',
        isSpecialMarriageAct: false,
        willExecutionDate: '2026-12-20',
        willExecutionPlace: 'Hyderabad, Telangana'
      },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI 4589', value: '500000', details: { bankName: 'SBI', last4: '4589' }, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Spouse', relation: 'Spouse', phone: '9876543211' }],
      residuary: { allocations: [{ beneficiaryId: 1, percentage: 100 }] },
      executor: { name: 'Exec', relation: 'Brother' },
      witnesses: [{ name: 'Witness One', address: 'Hyd' }, { name: 'Witness Two', address: 'Hyd' }],
      declarationAccepted: true
    });
    // Explicitly confirm state.userId is NOT yet set before clicking Pay
    expect(getState().userId).toBeUndefined();

    document.body.innerHTML = `
      <div id="step6" class="wizard-step active">
        <div id="prePaymentState">
          <div id="prePaymentEligibilityBanner" class="hidden"></div>
          <button id="payNowBtn" type="button">Pay ₹299</button>
        </div>
        <div id="postPaymentState" class="hidden"></div>
      </div>
    `;
    let createOrderCalled = false;
    window.Cashfree = () => ({ checkout: async () => ({ error: { message: 'stub_stop' } }) });
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/evaluate-legal')) {
        return { ok: true, status: 200, json: async () => makeEvalResponse(`will-${uid}`, uid) };
      }
      if (String(url).includes('/api/create-order')) {
        createOrderCalled = true;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ order_id: 'SW_B6_BIND_1', payment_session_id: 'sess_b6', cfMode: 'sandbox', eligibleForCheckout: true })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    initPaymentService();
    document.getElementById('payNowBtn').click();
    await vi.waitFor(() => {
      expect(createOrderCalled).toBe(true);
    }, { timeout: 3000 });
    expect(getState().userId).toBe(uid);
  });
});
