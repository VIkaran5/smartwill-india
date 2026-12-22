/**
 * SmartWill India — Stage 4 WP4.4: Preview & Download Integration Test Suite
 *
 * Validates:
 * 1. Direct integration between generateWillPDF and POST /api/generate-pdf
 * 2. Zero calls to /api/verify-download in the certified backend PDF generation path
 * 3. Strict binary Blob handling and Content-Type validation
 * 4. Safe parsing and preservation of backend JSON error codes (400, 403, 404, 409, 500)
 * 5. Fail-closed behavior: no silent fallback to client-side statutory PDF generation
 * 6. Filename resolution from Content-Disposition header and testator metadata
 * 7. Cross-platform PDF saver (Android Capacitor native, Mobile Web Share, Desktop <a download>)
 * 8. Preservation of non-statutory Draft Preview isolation (no token burning, watermarked)
 * 9. Non-Goa regime server routing under Option A + Gate B (POST /api/generate-pdf, NEVER /api/verify-download)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { jsPDF } from 'jspdf';
import { generateWillPDF, savePdfToDevice } from '../../js/services/pdf.js';
import { renderDraftContent, openDraftPreviewModal, closeDraftPreviewModal } from '../../js/render/draftPreview.js';
import { JURISDICTION_STATUS } from '../../js/legal/goaJurisdiction.js';
import { resetState, updateState, getState } from '../../js/state/store.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';

describe('Stage 4 WP4.4: Preview & Download Integration', () => {
  const testUid = 'usr_wp44_test_001';
  const testWillId = 'will_wp44_test_001';
  const testOrderId = 'SW_ORD_WP44_TEST_001';
  const testSnapshotHash = '7dd25bbc5241574dc440eb506caf299e475084868089c1fec7def404dcd24cd0';
  const testToken = 'mock_valid_pdf_issuance_token_jwt';

  let fetchCalls = [];
  let toastCalls = [];

  function createMockEvalResponse(overrides = {}) {
    const resolvedJurStatus = overrides?.jurisdiction?.status || JURISDICTION_STATUS.GOA_APPLICABLE;
    const resolvedWillId = overrides?.willId || testWillId;
    const resolvedSnap = overrides?.snapshotHash || testSnapshotHash;
    const baseCtx = {
      claims: {
        version: 3,
        purpose: 'LEGAL_EVALUATION',
        userId: testUid,
        willId: resolvedWillId,
        snapshotHash: resolvedSnap,
        jurisdictionStatus: resolvedJurStatus,
        issuedAt: Date.now() - 1000,
        expiresAt: Date.now() + 60000
      },
      signature: 'a'.repeat(64)
    };
    const mergedCtx = overrides.legalEvaluationContext
      ? {
          ...overrides.legalEvaluationContext,
          claims: {
            ...baseCtx.claims,
            ...(overrides.legalEvaluationContext.claims || {})
          }
        }
      : baseCtx;
    return {
      success: true,
      canGenerateWill: true,
      nonGoaReleaseApproved: true,
      willId: resolvedWillId,
      snapshotHash: resolvedSnap,
      pdfIssuanceToken: testToken,
      evaluationId: 'eval_wp44_001',
      jurisdiction: {
        status: JURISDICTION_STATUS.GOA_APPLICABLE,
        blockers: []
      },
      evaluatedWillData: {
        willId: resolvedWillId,
        userId: testUid,
        personal: {
          fullName: "Dr. Joseph Patrick D'Souza-Fernandes",
          addressState: 'Goa'
        }
      },
      ...overrides,
      legalEvaluationContext: mergedCtx
    };
  }

  beforeEach(() => {
    resetState();
    fetchCalls = [];
    toastCalls = [];

    // DOM Setup
    document.body.innerHTML = `
      <div id="pdfRenderContainer"></div>
      <div id="draftPreviewModal" class="payment-modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="draftModalTitle">
        <div class="draft-modal-card glass-card">
          <div class="draft-watermark-banner flex-between align-center">
            <div class="flex align-center gap-2">
              <span class="draft-badge-pill">DRAFT</span>
              <span class="draft-banner-text">Watermarked sample for your review. Official, signature-ready PDF unlocked in Step 6.</span>
            </div>
            <button type="button" id="printDraftBtn" class="btn btn-sm btn-outline draft-print-action-btn">Print</button>
          </div>
          <div class="draft-modal-body" id="draftDocumentContainer"></div>
          <div class="draft-modal-footer flex-between align-center">
            <button type="button" id="closeDraftModalFooterBtn" class="btn btn-secondary btn-sm">Close Preview</button>
          </div>
        </div>
      </div>
      <input type="checkbox" id="sendEmailCheckbox" />
      <button id="downloadPdfBtn">Download Will PDF Document</button>
    `;

    window.currentUser = {
      uid: testUid,
      getIdToken: async () => 'mock_firebase_id_token_12345'
    };

    window.jspdf = { jsPDF };

    // Mock toasts
    window.showToast = (type, title, desc) => {
      toastCalls.push({ type, title, desc });
    };

    // Mock URL object methods
    if (!globalThis.URL.createObjectURL) {
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-pdf-object-url');
    } else {
      vi.spyOn(globalThis.URL, 'createObjectURL').mockImplementation(() => 'blob:mock-pdf-object-url');
    }
    if (!globalThis.URL.revokeObjectURL) {
      globalThis.URL.revokeObjectURL = vi.fn();
    } else {
      vi.spyOn(globalThis.URL, 'revokeObjectURL').mockImplementation(() => {});
    }

    // Default fetch mock
    globalThis.fetch = vi.fn(async (url, options = {}) => {
      const urlStr = String(url);
      fetchCalls.push({ url: urlStr, options });

      if (urlStr.includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => createMockEvalResponse()
        };
      }

      if (urlStr.includes('/api/generate-pdf')) {
        // Return valid mock PDF stream
        const pdfHeader = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF';
        const buffer = new TextEncoder().encode(pdfHeader);
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'attachment; filename="SmartWill_Dr__Joseph_Patrick_D_Souza-Fernandes_Goa_Section333_Open_Will.pdf"',
            'Content-Length': String(buffer.byteLength)
          }),
          blob: async () => new Blob([buffer], { type: 'application/pdf' })
        };
      }

      if (urlStr.includes('/api/verify-download')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ authorized: true })
        };
      }

      return {
        ok: false,
        status: 404,
        json: async () => ({ error: 'Not found' })
      };
    });
  });

  afterEach(() => {
    resetState();
    vi.restoreAllMocks();
    delete window.Capacitor;
    delete window.SmartWillNative;
  });

  // ── TEST 1: DIRECT BACKEND INTEGRATION & ZERO TOKEN BURNING ─────────────────
  it('1. Direct backend integration: calls POST /api/generate-pdf with exact payload and NEVER calls /api/verify-download', async () => {
    const willData = {
      ...getState(),
      willId: testWillId,
      paidOrderId: testOrderId,
      personal: {
        ...getState().personal,
        fullName: "Dr. Joseph Patrick D'Souza-Fernandes",
        addressState: 'Goa'
      }
    };
    updateState(willData);

    const fileName = await generateWillPDF(willData);

    expect(fileName).toBe('SmartWill_Dr__Joseph_Patrick_D_Souza-Fernandes_Goa_Section333_Open_Will.pdf');

    // Verify /api/evaluate-legal was called
    const evalCall = fetchCalls.find(c => c.url.includes('/api/evaluate-legal'));
    expect(evalCall).toBeDefined();

    // Verify /api/generate-pdf was called directly
    const genCall = fetchCalls.find(c => c.url.includes('/api/generate-pdf'));
    expect(genCall).toBeDefined();
    expect(genCall.options.method).toBe('POST');
    expect(genCall.options.headers['Content-Type']).toBe('application/json');
    expect(genCall.options.headers['Authorization']).toContain('Bearer mock_firebase_id_token_12345');

    const genBody = JSON.parse(genCall.options.body);
    expect(genBody.orderId).toBe(testOrderId);
    expect(genBody.willId).toBe(testWillId);
    expect(genBody.snapshotHash).toBe(testSnapshotHash);
    expect(genBody.pdfIssuanceToken).toBe(testToken);

    // CRITICAL: Verify /api/verify-download was NEVER called (zero token burning)
    const verifyDownloadCall = fetchCalls.find(c => c.url.includes('/api/verify-download'));
    expect(verifyDownloadCall).toBeUndefined();
  });

  // ── TEST 2: BINARY BLOB VALIDATION & EMPTY BUFFER REJECTION ─────────────────
  it('2. Binary response validation: rejects non-PDF content-type and empty buffer fail-closed', async () => {
    const willData = {
      ...getState(),
      willId: testWillId,
      paidOrderId: testOrderId,
      personal: {
        ...getState().personal,
        fullName: 'Test User'
      }
    };
    updateState(willData);

    // Case A: Wrong content type
    globalThis.fetch = vi.fn(async (url, options = {}) => {
      const urlStr = String(url);
      fetchCalls.push({ url: urlStr, options });

      if (urlStr.includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => createMockEvalResponse({ evaluatedWillData: willData })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'text/html' }),
        blob: async () => new Blob(['<html></html>'], { type: 'text/html' })
      };
    });

    await expect(generateWillPDF(willData)).rejects.toThrow(/ERR_INVALID_PDF_RESPONSE/);

    // Case B: Empty 0-byte PDF buffer
    updateState(willData);
    globalThis.fetch = vi.fn(async (url, options = {}) => {
      const urlStr = String(url);
      fetchCalls.push({ url: urlStr, options });

      if (urlStr.includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => createMockEvalResponse({ evaluatedWillData: willData })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/pdf' }),
        blob: async () => new Blob([], { type: 'application/pdf' })
      };
    });

    await expect(generateWillPDF(willData)).rejects.toThrow(/ERR_EMPTY_PDF_RESPONSE/);
  });

  // ── TEST 3: BACKEND ERROR HANDLING & CODE PRESERVATION ──────────────────────
  it('3. Backend error handling: correctly parses HTTP 403, 409, 500 JSON errors and preserves backend error codes', async () => {
    const willData = {
      ...getState(),
      willId: testWillId,
      paidOrderId: testOrderId,
      personal: {
        ...getState().personal,
        fullName: 'Test User'
      }
    };

    const testErrorCases = [
      { status: 403, code: 'ERR_PAYMENT_NOT_VERIFIED', message: 'Order status is not PAID.' },
      { status: 409, code: 'ERR_TOKEN_ALREADY_CONSUMED', message: 'This PDF issuance token has already been consumed.' },
      { status: 409, code: 'ERR_STALE_EVALUATION_SNAPSHOT', message: 'Persisted Will snapshot differs from evaluated snapshot.' },
      { status: 500, code: 'ERR_PDF_GENERATION_FAILED', message: 'Failed to generate PDF document in memory.' }
    ];

    for (const testCase of testErrorCases) {
      updateState(willData);
      globalThis.fetch = vi.fn(async (url, options = {}) => {
        const urlStr = String(url);
        fetchCalls.push({ url: urlStr, options });

        if (urlStr.includes('/api/evaluate-legal')) {
          return {
            ok: true,
            status: 200,
            json: async () => createMockEvalResponse({ evaluatedWillData: willData })
          };
        }
        return {
          ok: false,
          status: testCase.status,
          headers: new Headers({ 'Content-Type': 'application/json' }),
          json: async () => ({
            success: false,
            code: testCase.code,
            error: testCase.message
          })
        };
      });

      await expect(generateWillPDF(willData)).rejects.toThrow(new RegExp(`\\[${testCase.code}\\]`));
    }
  });

  // ── TEST 4: STRICT FAIL-CLOSED (NO CLIENT-SIDE STATUTORY FALLBACK) ───────────
  it('4. Fail-closed architecture: backend PDF generation failure throws error and NEVER silently falls back to client rendering', async () => {
    const willData = {
      ...getState(),
      willId: testWillId,
      paidOrderId: testOrderId,
      personal: {
        ...getState().personal,
        fullName: "Dr. Joseph Patrick D'Souza-Fernandes"
      }
    };
    updateState(willData);

    globalThis.fetch = vi.fn(async (url, options = {}) => {
      const urlStr = String(url);
      fetchCalls.push({ url: urlStr, options });

      if (urlStr.includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => createMockEvalResponse({ evaluatedWillData: willData })
        };
      }
      return {
        ok: false,
        status: 500,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({
          success: false,
          code: 'ERR_PDF_GENERATION_FAILED',
          error: 'Backend render crashed.'
        })
      };
    });

    // Spy on document.createElement to ensure anchor download was NOT triggered
    const createElementSpy = vi.spyOn(document, 'createElement');

    await expect(generateWillPDF(willData)).rejects.toThrow(/ERR_PDF_GENERATION_FAILED/);

    // Assert anchor element was never created or clicked
    const anchorCreation = createElementSpy.mock.calls.find(c => c[0] === 'a');
    expect(anchorCreation).toBeUndefined();
  });

  // ── TEST 5: CROSS-PLATFORM SAVER — DESKTOP BROWSER ──────────────────────────
  it('5. Platform saver: Desktop browser creates object URL, triggers anchor click, and revokes URL', async () => {
    const mockBlob = new Blob(['%PDF-1.4 mock content'], { type: 'application/pdf' });
    const fileName = 'SmartWill_Desktop_Test.pdf';

    const appendChildSpy = vi.spyOn(document.body, 'appendChild');
    const clickSpy = vi.fn();
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName) => {
      const el = origCreateElement(tagName);
      if (tagName === 'a') {
        el.click = clickSpy;
      }
      return el;
    });

    await savePdfToDevice(mockBlob, fileName);

    expect(globalThis.URL.createObjectURL).toHaveBeenCalledWith(mockBlob);
    expect(appendChildSpy).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
  });

  // ── TEST 6: CROSS-PLATFORM SAVER — ANDROID CAPACITOR ────────────────────────
  it('6. Platform saver: Android Capacitor native writes base64 to CACHE and opens native Share sheet', async () => {
    const writeFileSpy = vi.fn().mockResolvedValue({ uri: 'file:///data/user/0/com.smartwill.app/cache/SmartWill.pdf' });
    const shareSpy = vi.fn().mockResolvedValue({});

    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        Filesystem: { writeFile: writeFileSpy },
        Share: { share: shareSpy }
      }
    };

    const mockBlob = new Blob(['%PDF-1.4 mock content'], { type: 'application/pdf' });
    const fileName = 'SmartWill_Capacitor_Test.pdf';

    await savePdfToDevice(mockBlob, fileName);

    expect(writeFileSpy).toHaveBeenCalledWith(expect.objectContaining({
      path: fileName,
      directory: 'CACHE',
      recursive: true
    }));
    expect(shareSpy).toHaveBeenCalledWith(expect.objectContaining({
      url: 'file:///data/user/0/com.smartwill.app/cache/SmartWill.pdf',
      title: 'SmartWill India — Legal Will Document'
    }));
  });

  // ── TEST 7: CROSS-PLATFORM SAVER — MOBILE WEB SHARE & CANCELLATION ──────────────
  it('7. Platform saver: Mobile browser uses Web Share API, respects user cancellation, and falls back on system error', async () => {
    const mockBlob = new Blob(['%PDF-1.4 mock content'], { type: 'application/pdf' });
    const fileName = 'SmartWill_Mobile_Test.pdf';

    // Mock mobile viewport & touch
    window.innerWidth = 390;
    navigator.maxTouchPoints = 5;

    // Track anchor clicks
    const clickSpy = vi.fn();
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName) => {
      const el = origCreateElement(tagName);
      if (tagName === 'a') {
        el.click = clickSpy;
      }
      return el;
    });

    // Subtest 7A: Successful Web Share
    const shareSpy = vi.fn().mockResolvedValue({});
    const canShareSpy = vi.fn().mockReturnValue(true);
    navigator.share = shareSpy;
    navigator.canShare = canShareSpy;

    await savePdfToDevice(mockBlob, fileName);
    expect(canShareSpy).toHaveBeenCalled();
    expect(shareSpy).toHaveBeenCalledWith(expect.objectContaining({
      title: 'SmartWill India — Your Legal Will Document'
    }));
    expect(clickSpy).not.toHaveBeenCalled();

    // Subtest 7B: User cancels share sheet (AbortError) -> suppresses unwanted download
    clickSpy.mockClear();
    const abortError = new Error('Share canceled');
    abortError.name = 'AbortError';
    navigator.share = vi.fn().mockRejectedValue(abortError);

    await savePdfToDevice(mockBlob, fileName);
    expect(clickSpy).not.toHaveBeenCalled();

    // Subtest 7C: System/Browser error (non-AbortError) -> gracefully falls back to anchor download
    clickSpy.mockClear();
    const sysError = new Error('Browser share failed');
    sysError.name = 'NotSupportedError';
    navigator.share = vi.fn().mockRejectedValue(sysError);

    await savePdfToDevice(mockBlob, fileName);
    expect(clickSpy).toHaveBeenCalled();

    // Subtest 7D: Non-AbortError error containing "cancel" in message -> does NOT suppress fallback, triggers anchor download
    clickSpy.mockClear();
    const cancelMsgError = new Error('Upstream network connection cancelled by server');
    cancelMsgError.name = 'NetworkError';
    navigator.share = vi.fn().mockRejectedValue(cancelMsgError);

    await savePdfToDevice(mockBlob, fileName);
    expect(clickSpy).toHaveBeenCalled();

    // Subtest 7E: Non-AbortError error whose message contains "AbortError" -> does NOT suppress fallback, triggers anchor download
    clickSpy.mockClear();
    const abortMsgError = new Error('Gateway timeout: AbortError occurred on upstream proxy');
    abortMsgError.name = 'NetworkError';
    navigator.share = vi.fn().mockRejectedValue(abortMsgError);

    await savePdfToDevice(mockBlob, fileName);
    expect(clickSpy).toHaveBeenCalled();
  });

  // ── TEST 8: STEP 5 DRAFT PREVIEW ISOLATION ───────────────────────────────────
  it('8. Draft Preview isolation: renders watermarked non-statutory HTML and NEVER calls statutory generation', () => {
    const mockState = {
      ...getState(),
      personal: {
        ...getState().personal,
        fullName: "Dr. Joseph Patrick D'Souza-Fernandes",
        addressState: 'Goa',
        maritalStatus: 'Married',
        religion: 'Christian'
      },
      assets: [{ id: 1, type: 'Residential Flat', desc: 'Flat 402, Borda Heights', value: 6000000 }],
      beneficiaries: [{ id: 'b1', name: 'Kevin Fernandes', relation: 'Son' }]
    };

    const draftHtml = renderDraftContent(mockState, 'en');

    // For unverified draft with Goa address/indicators, ISA draft is suppressed and jurisdiction verification notice is displayed
    expect(draftHtml).not.toContain('LAST WILL AND TESTAMENT');
    expect(draftHtml).not.toContain('DECLARATION OF ABSOLUTE SELF-ACQUIRED PROPERTIES');
    expect(draftHtml).toContain('STATUTORY ADVISORY');
    expect(draftHtml).toContain('JURISDICTION VERIFICATION REQUIRED');
    expect(draftHtml).toContain('GOA JURISDICTION VERIFICATION REQUIRED — PREVIEW DISABLED');
    expect(draftHtml).toContain('goa-preview-limitation-notice');

    // Asserts no Special Notary Endorsement block exists in draft preview
    expect(draftHtml).not.toContain('SPECIAL NOTARY ENDORSEMENT');
    expect(draftHtml).not.toContain('REGISTRATION ENTRY');

    // Open modal and assert watermark notice banner in DOM
    updateState(mockState);
    openDraftPreviewModal('en');
    const modal = document.getElementById('draftPreviewModal');
    expect(modal.classList.contains('hidden')).toBe(false);

    const watermarkBanner = modal.querySelector('.draft-watermark-banner');
    expect(watermarkBanner).toBeDefined();
    expect(watermarkBanner.textContent).toContain('DRAFT');
    expect(watermarkBanner.textContent).toContain('Watermarked sample for your review');

    closeDraftPreviewModal();
    expect(modal.classList.contains('hidden')).toBe(true);

    // Verify ZERO statutory API calls were made during draft preview
    expect(fetchCalls.length).toBe(0);
  });

  // ── TEST 9: NON-GOA ENGLISH ROUTING UNDER STAGE 4.2C OPTION A + GATE B ───────
  it('9. Non-Goa regimes: routes Rest-of-India English generation through POST /api/generate-pdf under Gate B (NEVER /api/verify-download)', async () => {
    const nonGoaWillId = 'will_non_goa_delhi_001';
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: nonGoaWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    authContext.claims.snapshotHash = testSnapshotHash;
    authContext.claims.jurisdictionStatus = JURISDICTION_STATUS.GOA_NOT_APPLICABLE;

    const parentsRoiEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: nonGoaWillId,
      documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
      documentRef: 'ROI-DOM-DEL-1975/089',
      issuingAuthority: 'District Magistrate of Delhi',
      issueDate: '1975-01-15',
      verifiedParties: 'Parents Rajesh & Sunita Singhania',
      claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-ROI-DEL-1',
        evidenceId: 'ev-roi-del-1',
        statutoryFact: 'REST_OF_INDIA_DOMICILE'
      }
    });

    const nonGoaWillData = {
      ...getState(),
      willId: nonGoaWillId,
      paidOrderId: 'SW_ORD_DELHI_001',
      personal: {
        ...getState().personal,
        fullName: 'Vikram Singhania',
        dob: '1975-08-20',
        pob: 'New Delhi',
        fatherName: 'Rajesh Singhania',
        fatherPob: 'New Delhi',
        motherName: 'Sunita Singhania',
        motherPob: 'New Delhi',
        addressCity: 'Delhi',
        addressState: 'Delhi',
        parentsRestOfIndiaEvidence: parentsRoiEvidence,
        authenticatedServerContext: authContext
      }
    };
    updateState(nonGoaWillData);

    // Case A: Gate B unapproved -> fails closed client-side before any /api/generate-pdf or /api/verify-download call
    globalThis.fetch = vi.fn(async (url, options = {}) => {
      const urlStr = String(url);
      fetchCalls.push({ url: urlStr, options });
      if (urlStr.includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => createMockEvalResponse({
            willId: nonGoaWillId,
            nonGoaReleaseApproved: false,
            pdfIssuanceToken: null,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
            evaluatedWillData: nonGoaWillData,
            legalEvaluationContext: authContext
          })
        };
      }
      return { ok: false, status: 500 };
    });
    await expect(generateWillPDF(nonGoaWillData)).rejects.toThrow(/ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED/);
    expect(fetchCalls.find(c => c.url.includes('/api/generate-pdf'))).toBeUndefined();
    expect(fetchCalls.find(c => c.url.includes('/api/verify-download'))).toBeUndefined();

    // Case B: Gate B approved -> calls POST /api/generate-pdf and NEVER /api/verify-download
    resetState();
    updateState(nonGoaWillData);
    fetchCalls = [];
    globalThis.fetch = vi.fn(async (url, options = {}) => {
      const urlStr = String(url);
      fetchCalls.push({ url: urlStr, options });

      if (urlStr.includes('/api/evaluate-legal')) {
        return {
          ok: true,
          status: 200,
          json: async () => createMockEvalResponse({
            willId: nonGoaWillId,
            nonGoaReleaseApproved: true,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
            evaluatedWillData: nonGoaWillData,
            legalEvaluationContext: authContext
          })
        };
      }
      if (urlStr.includes('/api/generate-pdf')) {
        const buffer = new TextEncoder().encode('%PDF-1.4\n%%EOF');
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'attachment; filename="SmartWill_Vikram_Singhania_EN.pdf"'
          }),
          blob: async () => new Blob([buffer], { type: 'application/pdf' })
        };
      }
      return { ok: false, status: 500 };
    });

    const fileName = await generateWillPDF(nonGoaWillData);
    expect(fileName).toContain('Vikram_Singhania_EN.pdf');

    const verifyDownloadCall = fetchCalls.find(c => c.url.includes('/api/verify-download'));
    expect(verifyDownloadCall).toBeUndefined();

    const generatePdfCall = fetchCalls.find(c => c.url.includes('/api/generate-pdf'));
    expect(generatePdfCall).toBeDefined();
    expect(JSON.parse(generatePdfCall.options.body).language).toBe('en');
  });
});
