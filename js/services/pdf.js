/* Certified Server-Side PDF Download Gateway & Device Saver for SmartWill India
 * All final Will PDFs are generated and authorized exclusively server-side via POST /api/generate-pdf */
import { sendWillToEmail } from './email.js';
import { showToast } from '../ui/toast.js';
import { logger } from './logger.js';
import { getAuthHeaders, resetPaymentState, renderPostPaymentEligibilityBanner } from './payment.js';
import { formatVersionAllowanceText } from './checkoutEligibility.js';
import { getState, updateState } from '../state/store.js';
import { JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';

import { evaluateWillLegalCompliance as evaluateComplianceService, isEvaluationCurrent, markEvaluationStale, invalidateLegalEvaluation } from './legalCompliance.js';
export { isEvaluationCurrent, markEvaluationStale, invalidateLegalEvaluation };

/**
 * Re-exports evaluateWillLegalCompliance from legalCompliance service for backward compatibility.
 * Supports both ({ willData, orderId, force }) and positional (willData, orderId) call styles.
 */
export async function evaluateWillLegalCompliance(willDataOrOptions, orderId = null) {
  if (typeof willDataOrOptions === 'object' && willDataOrOptions !== null && !Array.isArray(willDataOrOptions) && 'willData' in willDataOrOptions) {
    return evaluateComplianceService(willDataOrOptions);
  }
  return evaluateComplianceService({ willData: willDataOrOptions, orderId });
}

export async function generateWillPDF(willData) {
  const downloadBtnEl = typeof document !== 'undefined' ? document.getElementById('downloadPdfBtn') : null;
  const prevDownloadDisabled = downloadBtnEl ? downloadBtnEl.disabled : false;
  if (downloadBtnEl) {
    downloadBtnEl.disabled = true;
    downloadBtnEl.dataset.downloadingPdf = 'true';
  }
  try {
    return await generateWillPDFInner(willData);
  } finally {
    if (downloadBtnEl) {
      downloadBtnEl.disabled = prevDownloadDisabled;
      delete downloadBtnEl.dataset.downloadingPdf;
    }
  }
}

async function generateWillPDFInner(willData) {
  // ── Security Check (VULN-001): Server-Side Payment Verification ──
  const user = window.currentUser || (typeof firebase !== 'undefined' && firebase.auth ? firebase.auth().currentUser : null);
  if (!user) {
    showToast('warning', 'Sign In Required', 'Please sign in to verify your payment and download your Will.');
    if (typeof window.openAuthModal === 'function') window.openAuthModal('signin');
    throw new Error('Authentication required for Will PDF download');
  }

  // Fail-closed language check BEFORE calling backend or consuming single-use JTIs.
  // Paid Telugu ('te') and Hindi ('hi') downloads are deferred pending server-side Unicode rendering.
  const pdfLangChoice = typeof document !== 'undefined' ? document.querySelector('input[name="pdfLangChoice"]:checked') : null;
  const selectedLang = String(willData?.requestedPdfLanguage || (pdfLangChoice ? pdfLangChoice.value : 'en')).trim().toLowerCase();
  if (selectedLang === 'te' || selectedLang === 'hi') {
    const deferredMsg = 'Telugu and Hindi PDF downloads are temporarily deferred while server-side rendering is implemented. Please select Legal English to download your certified Will.';
    showToast('warning', 'Regional PDF Temporarily Unavailable', deferredMsg);
    throw new Error(`ERR_REGIONAL_PDF_DEFERRED: ${deferredMsg}`);
  }
  if (selectedLang !== 'en') {
    throw new Error(`ERR_UNSUPPORTED_PDF_LANGUAGE: Unsupported language '${selectedLang}'. Only Legal English ('en') is supported.`);
  }

  const orderId = willData?.paidOrderId || localStorage.getItem('sw_last_paid_order_id') || null;

  // ── Statutory Security Check (Rule 8 / Final 7 Finding 3): Authoritative Server-Side Legal Evaluation ──
  showToast('loading', 'Evaluating Statutory Compliance...', 'Validating legal regime and execution readiness with compliance server...');
  if (typeof document !== 'undefined' && window.isPaymentUnlocked) {
    renderPostPaymentEligibilityBanner(orderId, false, { checking: true });
  }

  let legalEvaluation;
  try {
    legalEvaluation = await evaluateWillLegalCompliance({
      willData,
      orderId,
      reuseIfUnchanged: true
    });

    // Option A: If an explicit local orderId was sent, evaluation passed canGenerateWill,
    // and the server returned no paidOrderId (stale/unpaid/invalid local cache), retry
    // EXACTLY ONCE with orderId: null (stripping any consumed context token) so the server
    // can recover the user's real PAID order for this Will without relaxing server strictness.
    if (orderId && legalEvaluation?.canGenerateWill === true &&
        (legalEvaluation?.paidOrderId === null || (!legalEvaluation?.paidOrderId && !legalEvaluation?.pdfIssuanceToken))) {
      const retryWillData = { ...willData };
      delete retryWillData.legalEvaluationContext;
      delete retryWillData.authenticatedServerContext;
      if (retryWillData.personal && typeof retryWillData.personal === 'object') {
        retryWillData.personal = { ...retryWillData.personal };
        delete retryWillData.personal.authenticatedServerContext;
      }
      legalEvaluation = await evaluateWillLegalCompliance({
        willData: retryWillData,
        orderId: null,
        force: true,
        reuseIfUnchanged: false
      });
    }

    const evalJurStatus = legalEvaluation.jurisdiction?.status || legalEvaluation.jurisdictionStatus || null;
    if (legalEvaluation?.blockerCode === 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED' ||
        (evalJurStatus === JURISDICTION_STATUS.GOA_NOT_APPLICABLE &&
         (legalEvaluation?.nonGoaReleaseApproved === false || legalEvaluation?.releaseGate?.nonGoaEnglishReleaseApproved === false))) {
      const gateMsg = 'Rest-of-India English server PDF issuance is currently disabled pending explicit legal and product approval.';
      if (typeof document !== 'undefined' && window.isPaymentUnlocked) {
        renderPostPaymentEligibilityBanner(legalEvaluation?.paidOrderId || orderId, true);
      }
      showToast('error', 'PDF Release Pending Approval', gateMsg);
      throw new Error(`ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED: ${gateMsg}`);
    }

    if (legalEvaluation.canGenerateWill !== true) {
      // Determine exact fail-closed reason
      const jurStatus = legalEvaluation.jurisdiction?.status;
      const requiresReview = legalEvaluation.personalLaw?.requiresLegalReview;
      const blockers = [
        ...(legalEvaluation.jurisdiction?.blockers || []),
        ...(legalEvaluation.personalLaw?.blockers || []),
        ...(legalEvaluation.audit?.blockers || [])
      ];

      let detailedMsg = 'Statutory compliance check determined this Will cannot be generated.';
      if (jurStatus === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED) {
        detailedMsg = 'Goa jurisdiction status is undetermined. Official statutory evidence verification is mandatory before generating a Will. Generic Indian Succession Act Will cannot be generated for Goa testators.';
      } else if (requiresReview) {
        detailedMsg = 'This personal law regime requires legal review by an advocate before a Will can be executed.';
      } else if (blockers.length > 0) {
        const blockerTexts = blockers
          .map((b) => (typeof b === 'string' ? b : (b && (b.message || b.code) ? (b.message || b.code) : '')))
          .filter(Boolean);
        detailedMsg = `Execution blockers detected: ${blockerTexts.join('; ')}`;
      }

      logger.warn('[Legal Evaluation] Will generation rejected by compliance server:', detailedMsg);
      if (typeof document !== 'undefined') {
        renderVersionAllowanceUI(legalEvaluation.versionAllowance || null);
        if (window.isPaymentUnlocked) {
          renderPostPaymentEligibilityBanner(legalEvaluation?.paidOrderId || orderId, true);
        }
      }
      showToast('error', 'Will Generation Blocked', detailedMsg);
      throw new Error(`ERR_CANNOT_GENERATE_WILL: ${detailedMsg}`);
    }
  } catch (evalErr) {
    if (evalErr.message && (evalErr.message.includes('ERR_CANNOT_GENERATE_WILL') || evalErr.message.includes('ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED'))) {
      throw evalErr;
    }
    if (typeof document !== 'undefined' && window.isPaymentUnlocked) {
      renderPostPaymentEligibilityBanner(orderId);
    }
    logger.error('[Legal Evaluation] Backend evaluation failed closed:', evalErr);
    showToast('error', 'Compliance Verification Failed', 'Unable to verify legal compliance with server. Please check your internet connection.');
    throw evalErr;
  }

  // ── Legal/Product release gate check for Rest-of-India English ──
  const preJurStatus = legalEvaluation?.jurisdiction?.status || legalEvaluation?.jurisdictionStatus || null;
  if (preJurStatus === JURISDICTION_STATUS.GOA_NOT_APPLICABLE && legalEvaluation?.nonGoaReleaseApproved === false) {
    const gateMsg = 'Rest-of-India English server PDF issuance is currently disabled pending explicit legal and product approval.';
    showToast('error', 'PDF Release Pending Approval', gateMsg);
    throw new Error(`ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED: ${gateMsg}`);
  }

  // ── Update versions-left indicator & Pay ₹299 button when server returns versionAllowance ──
  if (typeof document !== 'undefined') {
    renderVersionAllowanceUI(legalEvaluation?.versionAllowance || null);
  }

  // ── Payment + V2 issuance authorization (after successful legal evaluation) ──
  // Always prefer authoritative server paidOrderId over localStorage and replace/clear stale cache.
  // Real server always returns paidOrderId (string or null); only allow local orderId fallback when
  // an older test mock omits paidOrderId (undefined) AND still returns a pdfIssuanceToken.
  const serverReturnedPaidOrderId = typeof legalEvaluation?.paidOrderId === 'string' && legalEvaluation.paidOrderId.trim()
    ? legalEvaluation.paidOrderId.trim()
    : null;
  const serverExplicitlyOmittedOrder = legalEvaluation && Object.prototype.hasOwnProperty.call(legalEvaluation, 'paidOrderId');
  const effectiveOrderId = serverReturnedPaidOrderId ||
    (!serverExplicitlyOmittedOrder && legalEvaluation?.pdfIssuanceToken ? orderId : null);
  if (serverReturnedPaidOrderId) {
    try {
      if (localStorage.getItem('sw_last_paid_order_id') !== serverReturnedPaidOrderId) {
        localStorage.setItem('sw_last_paid_order_id', serverReturnedPaidOrderId);
      }
    } catch (_) {}
  } else if (serverExplicitlyOmittedOrder && orderId) {
    try { localStorage.removeItem('sw_last_paid_order_id'); } catch (_) {}
  }
  if (!effectiveOrderId || !legalEvaluation?.pdfIssuanceToken || !legalEvaluation?.snapshotHash ||
      legalEvaluation.canGenerateWill !== true) {
    throw new Error('ERR_ISSUANCE_AUTHORIZATION_MISSING: A paid order and valid backend issuance token are required.');
  }
  let pdfFileName;
  // Snapshot binding (Rule 8 / Final 8 Finding 3): bind to evaluated snapshot returned by server
  const evaluatedWillData = legalEvaluation?.evaluatedWillData;
  if (!evaluatedWillData || typeof evaluatedWillData !== 'object') {
    throw new Error('ERR_EVALUATED_WILL_DATA_MISSING: Refusing to proceed without evaluated server snapshot.');
  }
  const authContext = legalEvaluation?.legalEvaluationContext || null;
  const snapshotHash = legalEvaluation?.snapshotHash || null;

  if (!authContext || !authContext.claims || typeof authContext.signature !== 'string' || !/^[a-f0-9]{64}$/i.test(authContext.signature)) {
    throw new Error('ERR_AUTHENTICATED_CONTEXT_REQUIRED: Authoritative server legalEvaluationContext token is required.');
  }
  if (authContext.claims.purpose !== 'LEGAL_EVALUATION' ||
      typeof authContext.claims.expiresAt !== 'number' ||
      !Number.isSafeInteger(authContext.claims.expiresAt) ||
      authContext.claims.expiresAt <= Date.now()) {
    throw new Error('ERR_AUTHENTICATED_CONTEXT_REQUIRED: Server legalEvaluationContext claims must be unexpired LEGAL_EVALUATION.');
  }
  if (typeof snapshotHash !== 'string' || !snapshotHash.trim() ||
      typeof authContext.claims.snapshotHash !== 'string' || !authContext.claims.snapshotHash.trim()) {
    throw new Error('ERR_SNAPSHOT_HASH_REQUIRED: Both evaluated snapshot and server context hashes are required.');
  }
  if (authContext.claims.snapshotHash.trim() !== snapshotHash.trim()) {
    throw new Error('ERR_SNAPSHOT_HASH_MISMATCH: legalEvaluation.snapshotHash does not match legalEvaluationContext.claims.snapshotHash.');
  }

  if (authContext) {
    if (!evaluatedWillData.personal) evaluatedWillData.personal = {};
    evaluatedWillData.personal.authenticatedServerContext = authContext;
    evaluatedWillData.authenticatedServerContext = authContext;
  }
  if (snapshotHash) {
    evaluatedWillData.snapshotHash = snapshotHash;
  }

  const responseJurStatus = legalEvaluation?.jurisdiction?.status || null;
  const contextJurStatus = authContext?.claims?.jurisdictionStatus || null;
  if (!contextJurStatus || !responseJurStatus || responseJurStatus !== contextJurStatus) {
    throw new Error(
      `ERR_JURISDICTION_CONTEXT_MISMATCH: Authoritative legalEvaluationContext.claims.jurisdictionStatus ('${contextJurStatus}') must match legalEvaluation.jurisdiction.status ('${responseJurStatus}').`
    );
  }
  const jurStatus = contextJurStatus;
  if (jurStatus === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED || jurStatus === 'LEGAL_REVIEW_REQUIRED') {
    throw new Error('ERR_GOA_STATUS_UNDETERMINED: Cannot route Will generation when Goa jurisdiction status is undetermined.');
  }
  const isGoaRegime = jurStatus === JURISDICTION_STATUS.GOA_APPLICABLE;
  if (!isGoaRegime && jurStatus !== JURISDICTION_STATUS.GOA_NOT_APPLICABLE) {
    throw new Error(`ERR_INVALID_JURISDICTION_STATUS: Unrecognized canonical jurisdictionStatus '${jurStatus}'.`);
  }

  // ── Unified Certified Server PDF Generation Path (Goa Section 333 & Rest-of-India English) ──
  showToast('loading', 'Generating Official Legal Will...', isGoaRegime
    ? 'Authorizing and generating certified Section 333 Will deed on compliance server...'
    : 'Authorizing and generating certified English Will document on compliance server...');

  const headers = await getAuthHeaders();
  headers['Content-Type'] = 'application/json';
  const apiBase = (typeof window !== 'undefined' && window.location && (window.location.protocol === 'capacitor:' || window.location.protocol === 'file:' || (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())))
    ? 'https://www.smartwillindia.in' : '';

  let genRes;
  try {
    genRes = await fetch(`${apiBase}/api/generate-pdf`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        orderId: effectiveOrderId,
        willId: legalEvaluation.willId,
        snapshotHash: legalEvaluation.snapshotHash,
        pdfIssuanceToken: legalEvaluation.pdfIssuanceToken,
        language: 'en'
      })
    });
  } catch (networkErr) {
    logger.error('[PDF Generation] Network failure calling /api/generate-pdf:', networkErr);
    showToast('error', 'Network Error', 'Unable to reach the PDF generation server. Please check your internet connection.');
    throw networkErr;
  }

  if (!genRes.ok) {
    let errPayload = {};
    try {
      errPayload = await genRes.json();
    } catch {
      // Not JSON
    }
    const code = errPayload.code || 'ERR_PDF_GENERATION_FAILED';
    const msg = errPayload.error || 'Failed to generate official Will document.';
    logger.error(`[PDF Generation Error] HTTP ${genRes.status}: code=${code}, error=${msg}`);

    if (code === 'ERR_PAYMENT_NOT_VERIFIED') {
      showToast('error', 'Payment Verification Failed', msg);
      resetPaymentState();
    } else if (code === 'ERR_VERSION_LIMIT_REACHED') {
      if (errPayload.versionAllowance) {
        renderVersionAllowanceUI(errPayload.versionAllowance);
      }
      showToast('error', 'Version Limit Reached', msg);
    } else if (code === 'ERR_TOKEN_ALREADY_CONSUMED') {
      showToast('error', 'Token Already Consumed', 'This PDF issuance token has already been consumed. Please re-evaluate your Will.');
    } else if (code === 'ERR_STALE_EVALUATION_SNAPSHOT') {
      showToast('error', 'Outdated Evaluation', 'Your Will data was modified after evaluation. Please re-evaluate to download.');
    } else {
      showToast('error', 'PDF Generation Failed', msg);
    }

    // STRICT FAIL-CLOSED: NEVER fall back to client-side statutory generation after backend failure!
    throw new Error(`[${code}] ${msg}`);
  }

  const contentType = genRes.headers.get('Content-Type') || '';
  if (!contentType.includes('application/pdf')) {
    logger.error('[PDF Generation Error] Server returned non-PDF content type:', contentType);
    showToast('error', 'Invalid Response', 'Server returned an invalid document format.');
    throw new Error('ERR_INVALID_PDF_RESPONSE: Expected application/pdf');
  }

  const pdfBlob = await genRes.blob();
  if (!pdfBlob || pdfBlob.size === 0) {
    logger.error('[PDF Generation Error] Server returned empty PDF buffer.');
    showToast('error', 'Empty Document', 'Server generated an empty document.');
    throw new Error('ERR_EMPTY_PDF_RESPONSE: Generated PDF is 0 bytes');
  }

  const disposition = genRes.headers.get('Content-Disposition') || '';
  let serverFileName = '';
  const filenameMatch = disposition.match(/filename="?([^";]+)"?/i);
  if (filenameMatch && filenameMatch[1]) {
    serverFileName = filenameMatch[1].trim();
  }
  const safeFullName = (evaluatedWillData?.personal?.fullName || 'Draft').trim().replace(/\s+/g, '_');
  pdfFileName = serverFileName || (isGoaRegime
    ? `SmartWill_${safeFullName}_Goa_Section333_Open_Will.pdf`
    : `SmartWill_${safeFullName}_EN.pdf`);

  const updatedVaHeader = genRes.headers.get('X-Version-Allowance');
  if (updatedVaHeader && typeof document !== 'undefined') {
    try {
      const parsedVa = JSON.parse(updatedVaHeader);
      if (parsedVa && typeof parsedVa === 'object') {
        const curState = getState();
        if (curState?.legalEvaluation && typeof curState.legalEvaluation === 'object') {
          updateState({
            legalEvaluation: {
              ...curState.legalEvaluation,
              versionAllowance: parsedVa
            }
          });
        }
        renderVersionAllowanceUI(parsedVa);
      }
    } catch {
      // Ignore malformed optional header; PDF download succeeded
    }
  }

  await savePdfToDevice(pdfBlob, pdfFileName);
  if (typeof document !== 'undefined' && window.isPaymentUnlocked) {
    renderPostPaymentEligibilityBanner(effectiveOrderId, true);
  }

  const sendEmailCheckbox = document.getElementById('sendEmailCheckbox');
  if (sendEmailCheckbox && sendEmailCheckbox.checked) {
    await sendWillToEmail(evaluatedWillData, null, pdfFileName);
  }
  return pdfFileName;
}

/**
 * Cross-platform PDF save/share.
 * 1. Android Capacitor Native:
 *    - Uses @capacitor/filesystem to write base64 PDF into CACHE directory.
 *    - Uses @capacitor/share to trigger native Android Intent Share Sheet.
 *    - Allows user to immediately open with PDF viewer, save to Drive/Files, or send via WhatsApp/Email.
 * 2. Mobile Browser: Web Share API if supported.
 * 3. Desktop Browser: Programmatic anchor download (<a download>).
 */
/**
 * Resolves a Blob from a Blob, ArrayBuffer, or jsPDF instance.
 */
async function resolveBlob(docOrBlob) {
  if (typeof Blob !== 'undefined' && docOrBlob instanceof Blob) {
    return docOrBlob;
  }
  if (docOrBlob instanceof ArrayBuffer) {
    return new Blob([docOrBlob], { type: 'application/pdf' });
  }
  if (docOrBlob && typeof docOrBlob.output === 'function') {
    return docOrBlob.output('blob');
  }
  throw new Error('ERR_INVALID_PDF_DATA: Expected Blob, ArrayBuffer, or jsPDF instance');
}

/**
 * Resolves a base64 string from a Blob, ArrayBuffer, or jsPDF instance.
 */
async function resolveBase64(docOrBlob) {
  if (docOrBlob && typeof docOrBlob.output === 'function') {
    const dataUri = docOrBlob.output('datauristring');
    return dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
  }
  if (docOrBlob instanceof ArrayBuffer) {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(docOrBlob).toString('base64');
    }
  }
  const blob = await resolveBlob(docOrBlob);
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const dataUrl = reader.result;
        const base64 = typeof dataUrl === 'string' && dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
  const arrayBuffer = await blob.arrayBuffer();
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(arrayBuffer).toString('base64');
  }
  let binary = '';
  const bytes = new Uint8Array(arrayBuffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Cross-platform PDF save/share.
 * Accepts:
 *  - Blob or ArrayBuffer (from backend PDF stream)
 *  - jsPDF document instance (from client-side generator)
 * Supported platforms:
 * 1. Android Capacitor Native:
 *    - Uses @capacitor/filesystem to write base64 PDF into CACHE directory.
 *    - Uses @capacitor/share to trigger native Android Intent Share Sheet.
 * 2. Mobile Browser: Web Share API if supported.
 * 3. Desktop Browser: Programmatic anchor download (<a download>).
 */
export async function savePdfToDevice(docOrBlob, fileName) {
  const isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const plugins = window.Capacitor?.Plugins || window.SmartWillNative?.plugins || {};
  const Filesystem = plugins.Filesystem;
  const Share = plugins.Share;

  // ── 1. Native Capacitor (Android) ──
  if (isCapacitor && Filesystem) {
    try {
      showToast('info', 'Saving Will Document...', 'Preparing PDF for your device...');

      const base64Data = await resolveBase64(docOrBlob);

      // Write to CACHE directory (universally writable without runtime storage permissions)
      const fileResult = await Filesystem.writeFile({
        path: fileName,
        data: base64Data,
        directory: 'CACHE',
        recursive: true
      });

      const fileUri = fileResult.uri;
      logger.info('PDF written natively to cache:', fileUri);

      // Open native Android Share sheet
      if (Share) {
        Share.share({
          title: 'SmartWill India — Legal Will Document',
          text: 'Here is your official Legal Will document drafted under the Indian Succession Act 1925.',
          url: fileUri,
          dialogTitle: 'Save / Print / Share Will PDF'
        }).catch(shareErr => {
          logger.info('Native share sheet dismissed or closed:', shareErr?.message);
        });
        showToast('success', 'PDF Ready! 🎉', 'Choose an app to open, print, or save your Will.');
        return;
      } else {
        showToast('success', 'PDF Saved! 🎉', `Saved to device: ${fileName}`);
        return;
      }
    } catch (nativeErr) {
      logger.error('Native PDF save/share failed:', nativeErr);
      // Fall through to web share / anchor download if native bridge encounters an error
    }
  }

  const blob = await resolveBlob(docOrBlob);

  // ── 2. Web Share API — mobile only (Chrome/Safari on phone/tablet) ──
  const isMobile = ('ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0))
    && (typeof window !== 'undefined' && window.innerWidth <= 768);

  if (isMobile && typeof navigator !== 'undefined' && navigator.share && typeof navigator.canShare === 'function') {
    try {
      const file = new File([blob], fileName, { type: 'application/pdf' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'SmartWill India — Your Legal Will Document',
        });
        showToast('success', 'PDF Ready! 🎉', 'Your Will PDF is ready.');
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        // User intentionally dismissed or cancelled the mobile share sheet (W3C Web Share AbortError); respect user intent and do not force download
        logger.info('User cancelled Web Share sheet (AbortError); suppressing unwanted anchor download.');
        return;
      }
      // System error or unsupported file transfer — fall through to anchor download fallback
      logger.warn('Web Share failed, trying anchor download fallback:', err?.message);
    }
  }

  // ── 3. Desktop / fallback: programmatic anchor download ──
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    if (typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      showToast('success', 'PDF Downloaded! 🎉', 'Your Will PDF document has been downloaded.');
      setTimeout(() => {
        URL.revokeObjectURL(url);
        if (a.parentNode) {
          a.parentNode.removeChild(a);
        }
      }, 1500);
      return;
    }
  }
}

// Security (Stage 4.2C Option A): Client-side final Will renderers (generateEnglishWillPDF and
// generateRegionalWillPDF) are permanently removed. All official PDFs are generated and authorized
// server-side via POST /api/generate-pdf.

export function renderVersionAllowanceUI(va) {
  if (typeof document === 'undefined') return;
  const vaEl = document.getElementById('versionAllowanceDisplay');
  const postVaEl = document.getElementById('postPaymentVersionAllowanceDisplay');
  const limitBox = document.getElementById('versionLimitReachedBox');
  const limitText = document.getElementById('versionLimitReachedText');
  const repayBtn = document.getElementById('payNewVersionPackBtn');

  if (!va || typeof va !== 'object') {
    if (vaEl) {
      vaEl.textContent = '';
      vaEl.classList.add('hidden');
    }
    if (postVaEl) {
      postVaEl.textContent = '';
      postVaEl.classList.add('hidden');
    }
    if (limitBox) limitBox.classList.add('hidden');
    if (limitText) limitText.textContent = '';
    return;
  }

  const isUnlimited = va.unlimited === true || va.legacyUnlimitedEdits === true;
  const totalAllowed = Number(va.totalAllowed || 3);
  const remaining = Number(va.remaining || 0);
  const message = formatVersionAllowanceText(va);

  if (vaEl) {
    vaEl.classList.remove('hidden');
    vaEl.textContent = message;
  }
  if (postVaEl) {
    postVaEl.classList.remove('hidden');
    postVaEl.textContent = message;
  }

  if (limitBox && limitText) {
    if (!isUnlimited && remaining <= 0) {
      limitText.textContent = `All ${totalAllowed} Will versions used — re-downloads remain free. Refer a friend for 1 extra version or pay ₹299 for 3 more versions.`;
      limitBox.classList.remove('hidden');
      if (repayBtn && !repayBtn.dataset.bound) {
        repayBtn.dataset.bound = '1';
        repayBtn.addEventListener('click', () => {
          resetPaymentState();
          const payNowBtn = document.getElementById('payNowBtn');
          if (payNowBtn && typeof payNowBtn.focus === 'function') {
            payNowBtn.focus();
          }
        });
      }
    } else {
      limitBox.classList.add('hidden');
    }
  }
}

// Global window attachments
window.generateWillPDF = generateWillPDF;
