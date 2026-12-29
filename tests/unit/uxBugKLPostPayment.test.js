import { describe, it, expect, beforeEach, vi } from 'vitest';
import { derivePaidOrderStatus } from '../../js/services/checkoutEligibility.js';
import {
  renderPostPaymentEligibilityBanner,
  unlockPostPaymentUI,
  resetPaymentState
} from '../../js/services/payment.js';
import { renderVersionAllowanceUI, generateWillPDF } from '../../js/services/pdf.js';
import { updateState, resetState } from '../../js/state/store.js';

function makeStep6Dom() {
  document.body.innerHTML = `
    <div id="toastNotification" class="toast-notification hidden">
      <div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p>
    </div>
    <div id="step6" class="wizard-step active">
      <div id="prePaymentState">
        <div id="prePaymentEligibilityBanner" class="eligibility-banner hidden"></div>
        <button id="payNowBtn" type="button">Pay ₹299</button>
        <div class="hidden" id="versionAllowanceDisplay"></div>
      </div>
      <div id="postPaymentState" class="hidden">
        <h3 id="postPaymentTitle">Payment Successful!</h3>
        <span id="txnId"></span>
        <div class="hidden" id="postPaymentVersionAllowanceDisplay" role="status" aria-live="polite"></div>
        <div id="postPaymentEligibilityBanner" class="eligibility-banner hidden" role="status" aria-live="polite"></div>
        <div id="versionLimitReachedBox" class="hidden">
          <div id="versionLimitReachedText"></div>
          <button id="payNewVersionPackBtn" type="button">Pay ₹299 for 3 more Will versions</button>
        </div>
        <input type="radio" name="pdfLangChoice" value="en" checked id="pdfLangEn">
        <input type="checkbox" id="sendEmailCheckbox">
        <button id="downloadPdfBtn" type="button">Download Will PDF Document</button>
      </div>
    </div>
  `;
}

function makeEligibleEval(overrides = {}) {
  return {
    success: true,
    willId: 'will-kl-1',
    evaluationId: 'eval_order_1',
    isProvisional: false,
    isStale: false,
    canGenerateWill: true,
    nonGoaReleaseApproved: true,
    jurisdictionStatus: 'GOA_NOT_APPLICABLE',
    jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
    personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
    audit: { isExecutionReady: true, blockers: [] },
    payloadDigest: 'd'.repeat(64),
    snapshotHash: 'a'.repeat(64),
    ...overrides
  };
}

function makeBlockedEval(overrides = {}) {
  return {
    success: true,
    willId: 'will-kl-1',
    evaluationId: 'eval_blocked_1',
    isProvisional: false,
    isStale: false,
    canGenerateWill: false,
    blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
    jurisdictionStatus: 'GOA_STATUS_UNDETERMINED',
    jurisdiction: { status: 'GOA_STATUS_UNDETERMINED', blockers: ['Undetermined Goa status'] },
    personalLaw: { regime: 'UNDETERMINED', requiresLegalReview: true, blockers: [] },
    audit: { isExecutionReady: false, blockers: [] },
    payloadDigest: 'e'.repeat(64),
    snapshotHash: 'f'.repeat(64),
    ...overrides
  };
}

describe('UX Bug K & Bug L — Post-payment version allowance and calm verification banner', () => {
  beforeEach(() => {
    resetState();
    localStorage.clear();
    sessionStorage.clear();
    window.isPaymentUnlocked = false;
    window.currentUser = {
      uid: 'uid-kl-1',
      email: 'kl@example.com',
      emailVerified: true,
      getIdToken: async () => 'tok_kl'
    };
    vi.restoreAllMocks();
    makeStep6Dom();
  });

  // ── Bug K: Version allowance visible on paid/download screen ──────────────
  it('Bug K1: app.html includes #postPaymentVersionAllowanceDisplay inside #postPaymentState', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const appHtml = fs.readFileSync(path.resolve(process.cwd(), 'app.html'), 'utf8');
    const postIdx = appHtml.indexOf('id="postPaymentState"');
    expect(postIdx).toBeGreaterThan(-1);
    const postSection = appHtml.slice(postIdx);
    expect(postSection).toContain('id="postPaymentVersionAllowanceDisplay"');
  });

  it('Bug K2: renderVersionAllowanceUI updates both pre- and post-payment displays and clears both on null', () => {
    renderVersionAllowanceUI({ used: 3, totalAllowed: 6, remaining: 3 });
    const preEl = document.getElementById('versionAllowanceDisplay');
    const postEl = document.getElementById('postPaymentVersionAllowanceDisplay');

    expect(preEl.classList.contains('hidden')).toBe(false);
    expect(preEl.textContent).toBe('Versions used: 3 of 6 (3 edits left) — re-downloads are free.');
    expect(postEl.classList.contains('hidden')).toBe(false);
    expect(postEl.textContent).toBe('Versions used: 3 of 6 (3 edits left) — re-downloads are free.');

    renderVersionAllowanceUI({ used: 6, totalAllowed: 6, remaining: 0 });
    expect(postEl.textContent).toContain('All 6 Will versions used');
    expect(document.getElementById('versionLimitReachedBox').classList.contains('hidden')).toBe(false);

    renderVersionAllowanceUI(null);
    expect(preEl.classList.contains('hidden')).toBe(true);
    expect(preEl.textContent).toBe('');
    expect(postEl.classList.contains('hidden')).toBe(true);
    expect(postEl.textContent).toBe('');
  });

  it('Bug K3: unlockPostPaymentUI shows existing server versionAllowance on #postPaymentState and resetPaymentState clears it', () => {
    updateState({
      willId: 'will-kl-1',
      paidOrderId: 'SW_KL_1',
      legalEvaluation: makeEligibleEval({
        versionAllowance: { used: 2, totalAllowed: 3, remaining: 1 }
      }),
      legalEvaluationLifecycle: { status: 'completed', generation: 1 }
    });
    unlockPostPaymentUI('SW_KL_1', true, { willId: 'will-kl-1', evaluationId: 'eval_order_1' });

    const postEl = document.getElementById('postPaymentVersionAllowanceDisplay');
    expect(postEl.classList.contains('hidden')).toBe(false);
    expect(postEl.textContent).toBe('Versions used: 2 of 3 (1 edit left) — re-downloads are free.');

    resetPaymentState();
    expect(postEl.classList.contains('hidden')).toBe(true);
    expect(postEl.textContent).toBe('');
  });

  // ── Bug L: Calm Checking... / changes-will-be-verified banner; real blockers stay blocked ──
  it('Bug L1: checking in flight (lifecycle pending) shows calm Checking... without red blocked class, ERR_LEGAL_VERIFICATION_NEEDED, or Email Support', () => {
    updateState({
      willId: 'will-kl-1',
      paidOrderId: 'SW_KL_1',
      legalEvaluation: makeEligibleEval({ evaluationId: 'eval_prev', isStale: true }),
      legalEvaluationLifecycle: { status: 'pending', generation: 2 }
    });
    localStorage.setItem('sw_paid_order_uid-kl-1', JSON.stringify({
      orderId: 'SW_KL_1',
      willId: 'will-kl-1',
      evaluationId: 'eval_order_1',
      status: 'PAID'
    }));

    const status = renderPostPaymentEligibilityBanner('SW_KL_1', false);
    const banner = document.getElementById('postPaymentEligibilityBanner');

    expect(status.status).toBe('PENDING_VERIFICATION');
    expect(status.isBlocked).toBe(false);
    expect(status.isChecking).toBe(true);
    expect(status.title).toMatch(/Checking\.\.\./i);
    expect(status.blockerCode).toBeNull();
    expect(banner.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('eligibility-banner--blocked')).toBe(false);
    expect(banner.textContent).toMatch(/Checking\.\.\./i);
    expect(banner.textContent).not.toContain('ERR_LEGAL_VERIFICATION_NEEDED');
    expect(banner.textContent).not.toMatch(/Email Support/i);
  });

  it('Bug L2: after a real edit (stale eval) shows calm "changes will be verified when you download" without red blocked class or fake error code', () => {
    updateState({
      willId: 'will-kl-1',
      paidOrderId: 'SW_KL_1',
      legalEvaluation: makeEligibleEval({ evaluationId: 'eval_order_1', isStale: true }),
      legalEvaluationLifecycle: { status: 'stale', generation: 3 }
    });
    localStorage.setItem('sw_paid_order_uid-kl-1', JSON.stringify({
      orderId: 'SW_KL_1',
      willId: 'will-kl-1',
      evaluationId: 'eval_order_1',
      status: 'PAID'
    }));

    const status = renderPostPaymentEligibilityBanner('SW_KL_1', false);
    const banner = document.getElementById('postPaymentEligibilityBanner');

    expect(status.status).toBe('PENDING_VERIFICATION');
    expect(status.isBlocked).toBe(false);
    expect(status.blockerCode).toBeNull();
    expect(status.title).toMatch(/Draft Changed/i);
    expect(status.message).toMatch(/changes will be verified when you download/i);
    expect(banner.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('eligibility-banner--blocked')).toBe(false);
    expect(banner.textContent).toMatch(/changes will be verified when you download/i);
    expect(banner.textContent).not.toContain('ERR_LEGAL_VERIFICATION_NEEDED');
    expect(banner.textContent).not.toMatch(/Email Support/i);
  });

  it('Bug L3: newer eligible evaluation for the SAME willId (post-redirect / post-edit evalId mismatch) stays NOT validated yet calm (no red box, no ERR_LEGAL_VERIFICATION_NEEDED)', () => {
    updateState({
      willId: 'will-kl-1',
      paidOrderId: 'SW_KL_2',
      legalEvaluation: makeEligibleEval({ evaluationId: 'eval_newer_2' }),
      legalEvaluationLifecycle: { status: 'completed', generation: 4 }
    });
    localStorage.setItem('sw_paid_order_uid-kl-1', JSON.stringify({
      orderId: 'SW_KL_2',
      willId: 'will-kl-1',
      evaluationId: 'eval_order_2',
      status: 'PAID'
    }));

    const status = renderPostPaymentEligibilityBanner('SW_KL_2', true);
    const banner = document.getElementById('postPaymentEligibilityBanner');

    expect(status.status).toBe('PENDING_VERIFICATION');
    expect(status.isValidated).toBe(false);
    expect(status.isBlocked).toBe(false);
    expect(status.blockerCode).toBeNull();
    expect(banner.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('eligibility-banner--blocked')).toBe(false);
    expect(banner.textContent).toMatch(/changes will be verified when you download/i);
    expect(banner.textContent).not.toContain('ERR_LEGAL_VERIFICATION_NEEDED');
    expect(banner.textContent).not.toMatch(/Email Support/i);
  });

  it('Bug L4: real legal blocker on the same willId (even with newer evalId when current) MUST still render red blocked banner, real blockerCode, and Email Support', () => {
    updateState({
      willId: 'will-kl-1',
      paidOrderId: 'SW_KL_1',
      legalEvaluation: makeBlockedEval({ evaluationId: 'eval_blocked_newer' }),
      legalEvaluationLifecycle: { status: 'completed', generation: 5 }
    });
    localStorage.setItem('sw_paid_order_uid-kl-1', JSON.stringify({
      orderId: 'SW_KL_1',
      willId: 'will-kl-1',
      evaluationId: 'eval_order_1',
      status: 'PAID'
    }));

    const status = renderPostPaymentEligibilityBanner('SW_KL_1', true);
    const banner = document.getElementById('postPaymentEligibilityBanner');

    expect(status.status).toBe('BLOCKED');
    expect(status.isBlocked).toBe(true);
    expect(status.blockerCode).toBe('ERR_JURISDICTION_NOT_RESOLVED');
    expect(banner.classList.contains('eligibility-banner--blocked')).toBe(true);
    expect(banner.textContent).toContain('ERR_JURISDICTION_NOT_RESOLVED');
    expect(banner.textContent).toMatch(/Email Support/i);
    expect(banner.textContent).not.toContain('ERR_LEGAL_VERIFICATION_NEEDED');
  });

  it('Bug L5: cross-Will mismatch stays unvalidated, keeps mismatch warning and Email Support, and does NOT invent ERR_LEGAL_VERIFICATION_NEEDED', () => {
    const mismatch = derivePaidOrderStatus(
      {
        willId: 'will-OTHER',
        paidOrderId: 'SW_KL_1',
        legalEvaluation: makeEligibleEval({ willId: 'will-OTHER', evaluationId: 'eval_OTHER', orderId: 'SW_OTHER' })
      },
      { orderId: 'SW_KL_1', willId: 'will-kl-1', evaluationId: 'eval_order_1' },
      false
    );
    expect(mismatch.status).toBe('PENDING_VERIFICATION');
    expect(mismatch.isValidated).toBe(false);
    expect(mismatch.isMismatch).toBe(true);
    expect(mismatch.needsSupport).toBe(true);
    expect(mismatch.blockerCode).toBeNull();
    expect(mismatch.message).toMatch(/does not match/i);

    updateState({
      willId: 'will-OTHER',
      paidOrderId: 'SW_KL_1',
      legalEvaluation: makeEligibleEval({ willId: 'will-OTHER', evaluationId: 'eval_OTHER', orderId: 'SW_OTHER' }),
      legalEvaluationLifecycle: { status: 'completed', generation: 1 }
    });
    localStorage.setItem('sw_paid_order_uid-kl-1', JSON.stringify({
      orderId: 'SW_KL_1',
      willId: 'will-kl-1',
      evaluationId: 'eval_order_1',
      status: 'PAID'
    }));
    renderPostPaymentEligibilityBanner('SW_KL_1', false);
    const banner = document.getElementById('postPaymentEligibilityBanner');
    expect(banner.textContent).toMatch(/does not match/i);
    expect(banner.textContent).toMatch(/Email Support/i);
    expect(banner.textContent).not.toContain('ERR_LEGAL_VERIFICATION_NEEDED');
  });

  it('Bug L6: generateWillPDF refreshes #postPaymentEligibilityBanner and #postPaymentVersionAllowanceDisplay on success and shows real blocker on failure', async () => {
    window.isPaymentUnlocked = true;
    localStorage.setItem('sw_last_paid_order_id', 'SW_KL_1');
    localStorage.setItem('sw_paid_order_uid-kl-1', JSON.stringify({
      orderId: 'SW_KL_1',
      willId: 'will-kl-1',
      evaluationId: 'eval_order_1',
      status: 'PAID'
    }));
    updateState({
      willId: 'will-kl-1',
      userId: 'uid-kl-1',
      paidOrderId: 'SW_KL_1',
      personal: {
        fullName: 'Test User',
        dob: '1985-01-01',
        gender: 'Male',
        religion: 'Hindu',
        isSpecialMarriageAct: false,
        pob: 'Hyderabad, Telangana',
        motherName: 'Mother Name',
        occupation: 'Engineer',
        maritalStatus: 'MARRIED'
      },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI 1234', value: 500000, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Test Spouse', relation: 'Spouse' }],
      executor: { name: 'Test Executor', relation: 'Friend' },
      witnesses: [
        { name: 'Witness One', address: 'Hyderabad' },
        { name: 'Witness Two', address: 'Secunderabad' }
      ],
      legalEvaluation: makeEligibleEval({ evaluationId: 'eval_order_1', isStale: true }),
      legalEvaluationLifecycle: { status: 'stale', generation: 1 }
    });

    // Seed an old scary red box in the DOM to prove generateWillPDF refreshes it
    const banner = document.getElementById('postPaymentEligibilityBanner');
    banner.classList.remove('hidden');
    banner.classList.add('eligibility-banner--blocked');
    banner.textContent = 'ERR_LEGAL_VERIFICATION_NEEDED';

    // Mock fetch: /api/evaluate-legal (OK) + /api/generate-pdf (OK with X-Version-Allowance)
    let sawCheckingDuringEval = false;
    const validCtx = {
      claims: {
        purpose: 'LEGAL_EVALUATION',
        userId: 'uid-kl-1',
        willId: 'will-kl-1',
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        snapshotHash: 'a'.repeat(64),
        expiresAt: Date.now() + 60000
      },
      signature: 's'.repeat(64).replace(/s/g, 'b')
    };
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes('/api/evaluate-legal')) {
        sawCheckingDuringEval =
          /Checking\.\.\./i.test(banner.textContent) &&
          !banner.classList.contains('eligibility-banner--blocked') &&
          !banner.textContent.includes('ERR_LEGAL_VERIFICATION_NEEDED');
        return new Response(JSON.stringify({
          ...makeEligibleEval({
            evaluationId: 'eval_order_1',
            versionAllowance: { used: 3, totalAllowed: 6, remaining: 3 }
          }),
          paidOrderId: 'SW_KL_1',
          pdfIssuanceToken: 'tok_iss_1',
          legalEvaluationContext: validCtx,
          evaluatedWillData: {
            willId: 'will-kl-1',
            personal: { fullName: 'Test User' },
            snapshotHash: 'a'.repeat(64)
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (String(url).includes('/api/generate-pdf')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'attachment; filename="SmartWill_Test_EN.pdf"',
            'X-Version-Allowance': JSON.stringify({ used: 4, totalAllowed: 6, remaining: 2 })
          }),
          blob: async () => new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' })
        };
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:mock';
    if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};

    await generateWillPDF({
      willId: 'will-kl-1',
      userId: 'uid-kl-1',
      paidOrderId: 'SW_KL_1',
      personal: {
        fullName: 'Test User',
        dob: '1985-01-01',
        gender: 'Male',
        religion: 'Hindu',
        isSpecialMarriageAct: false,
        pob: 'Hyderabad, Telangana',
        motherName: 'Mother Name',
        occupation: 'Engineer',
        maritalStatus: 'MARRIED'
      },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI 1234', value: 500000, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Test Spouse', relation: 'Spouse' }],
      executor: { name: 'Test Executor', relation: 'Friend' },
      witnesses: [
        { name: 'Witness One', address: 'Hyderabad' },
        { name: 'Witness Two', address: 'Secunderabad' }
      ]
    });

    expect(sawCheckingDuringEval).toBe(true);
    const postVa = document.getElementById('postPaymentVersionAllowanceDisplay');
    expect(postVa.classList.contains('hidden')).toBe(false);
    expect(postVa.textContent).toBe('Versions used: 4 of 6 (2 edits left) — re-downloads are free.');
    expect(banner.classList.contains('eligibility-banner--blocked')).toBe(false);
    expect(banner.textContent).not.toContain('ERR_LEGAL_VERIFICATION_NEEDED');
    expect(banner.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('postPaymentTitle').textContent).toBe('Payment Successful!');

    // Now simulate a real legal blocker on next download attempt (after editing pob to Goa)
    updateState({
      personal: {
        fullName: 'Test User',
        dob: '1985-01-01',
        gender: 'Male',
        religion: 'Hindu',
        isSpecialMarriageAct: false,
        pob: 'Panaji, Goa',
        motherName: 'Mother Name',
        occupation: 'Engineer',
        maritalStatus: 'MARRIED'
      }
    });
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({
      ...makeBlockedEval({ evaluationId: 'eval_order_1' }),
      paidOrderId: 'SW_KL_1',
      legalEvaluationContext: {
        claims: {
          purpose: 'LEGAL_EVALUATION',
          userId: 'uid-kl-1',
          willId: 'will-kl-1',
          jurisdictionStatus: 'GOA_STATUS_UNDETERMINED',
          snapshotHash: 'f'.repeat(64),
          expiresAt: Date.now() + 60000
        },
        signature: 'c'.repeat(64)
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await expect(generateWillPDF({
      willId: 'will-kl-1',
      userId: 'uid-kl-1',
      paidOrderId: 'SW_KL_1',
      personal: {
        fullName: 'Test User',
        dob: '1985-01-01',
        gender: 'Male',
        religion: 'Hindu',
        isSpecialMarriageAct: false,
        pob: 'Panaji, Goa',
        motherName: 'Mother Name',
        occupation: 'Engineer',
        maritalStatus: 'MARRIED'
      }
    })).rejects.toThrow(/ERR_CANNOT_GENERATE_WILL/);

    expect(banner.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('eligibility-banner--blocked')).toBe(true);
    expect(banner.textContent).toContain('ERR_JURISDICTION_NOT_RESOLVED');
    expect(banner.textContent).toMatch(/Email Support/i);
  });
});
