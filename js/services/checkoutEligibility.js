/**
 * Pure Pre-Payment & Post-Payment Eligibility Assessment Helpers (Work Package A)
 * Shared by Step 6 checkout UI (payment.js) and Member Dashboard (auth.js)
 * without introducing circular imports or synthetic legal fallbacks.
 */

import {
  formatUnsupportedCharacterMessage,
  sanitizeUnsupportedCharacterIssues
} from '../wizard/preflightValidator.js';
import { ROI_SELF_DECL_UI_TEXT } from '../legal/roiSelfDeclaration.js';

export const SUPPORT_EMAIL = 'support@smartwillindia.in';

const CANONICAL_ELIGIBLE_JURISDICTIONS = new Set(['GOA_APPLICABLE', 'GOA_NOT_APPLICABLE']);

function extractRawBlockers(evaluation) {
  if (!evaluation || typeof evaluation !== 'object') return [];
  const raw = [
    ...(Array.isArray(evaluation.jurisdiction?.blockers) ? evaluation.jurisdiction.blockers : []),
    ...(Array.isArray(evaluation.personalLaw?.blockers) ? evaluation.personalLaw.blockers : []),
    ...(Array.isArray(evaluation.audit?.blockers) ? evaluation.audit.blockers : [])
  ];
  return raw
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object' && typeof item.message === 'string') return item.message.trim();
      return '';
    })
    .filter(Boolean);
}

export function resolveJurisdictionStatus(evaluation) {
  if (!evaluation || typeof evaluation !== 'object') return null;
  const topLevel = typeof evaluation.jurisdictionStatus === 'string' && evaluation.jurisdictionStatus.trim()
    ? evaluation.jurisdictionStatus.trim()
    : null;
  const nested = evaluation.jurisdiction && typeof evaluation.jurisdiction.status === 'string' && evaluation.jurisdiction.status.trim()
    ? evaluation.jurisdiction.status.trim()
    : null;
  if (topLevel && nested && topLevel !== nested) return null;
  return nested || topLevel;
}

export function buildSupportMailto({
  subject = 'SmartWill India — Legal Review / Order Support',
  willId = null,
  evaluationId = null,
  orderId = null,
  blockerCode = null
} = {}) {
  const details = [
    'Hello SmartWill Support Team,',
    '',
    'Please review the following Will compliance status:',
    willId ? `Will ID: ${willId}` : null,
    evaluationId ? `Evaluation ID: ${evaluationId}` : null,
    orderId ? `Order ID: ${orderId}` : null,
    blockerCode ? `Blocker Code: ${blockerCode}` : null,
    '',
    'Please let me know the next steps.'
  ].filter((line) => line !== null).join('\n');

  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(details)}`;
}

/**
 * Assesses whether an authoritative `/api/evaluate-legal` response permits ₹299 checkout.
 * Checks BOTH legal generation eligibility AND Rest-of-India release governance approval.
 */
export function assessCheckoutEligibility(legalEvaluation, context = {}) {
  const willId = context.willId || legalEvaluation?.willId || null;
  const orderId = context.orderId || legalEvaluation?.orderId || null;

  if (!legalEvaluation || typeof legalEvaluation !== 'object' || legalEvaluation.success === false) {
    const code = legalEvaluation?.blockerCode || legalEvaluation?.code || 'ERR_LEGAL_EVALUATION_REQUIRED';
    if (code === 'ERR_PDF_UNSUPPORTED_CHARACTER') {
      const issues = sanitizeUnsupportedCharacterIssues(
        Array.isArray(legalEvaluation?.details) && legalEvaluation.details.length > 0
          ? legalEvaluation.details
          : (legalEvaluation?.field || legalEvaluation?.codePoint ? [legalEvaluation] : [])
      );
      const formattedMessage = formatUnsupportedCharacterMessage(issues);
      return {
        evaluated: false,
        eligibleForCheckout: false,
        canGenerateWill: false,
        nonGoaReleaseApproved: false,
        category: 'EXECUTION_BLOCKER',
        blockerCode: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        evaluationId: null,
        jurisdictionStatus: null,
        title: 'Unsupported Characters Detected — Payment Paused',
        message: formattedMessage,
        actionHint: 'Return to Steps 1–5 and retype the noted fields using English letters (for example, "Srinivasa"), then re-verify before payment.',
        blockers: [formattedMessage],
        issues,
        supportMailto: buildSupportMailto({ willId, orderId, blockerCode: 'ERR_PDF_UNSUPPORTED_CHARACTER' })
      };
    }
    return {
      evaluated: false,
      eligibleForCheckout: false,
      canGenerateWill: false,
      nonGoaReleaseApproved: false,
      category: 'UNVERIFIED',
      blockerCode: code,
      evaluationId: null,
      jurisdictionStatus: null,
      title: 'Legal Verification Required Before Payment',
      message: legalEvaluation?.error || 'Complete server-side legal verification before proceeding to checkout.',
      actionHint: 'Click Pay ₹299 or return to Step 1–5 to complete legal verification.',
      blockers: [],
      supportMailto: buildSupportMailto({ willId, orderId, blockerCode: code })
    };
  }

  const evaluationId = typeof legalEvaluation.evaluationId === 'string' && legalEvaluation.evaluationId.trim()
    ? legalEvaluation.evaluationId.trim()
    : null;
  const jurisdictionStatus = resolveJurisdictionStatus(legalEvaluation);
  const blockers = extractRawBlockers(legalEvaluation);
  const auditBlockers = Array.isArray(legalEvaluation.audit?.blockers) ? legalEvaluation.audit.blockers : [];
  const personalBlockers = Array.isArray(legalEvaluation.personalLaw?.blockers) ? legalEvaluation.personalLaw.blockers : [];

  if (!evaluationId) {
    return {
      evaluated: true,
      eligibleForCheckout: false,
      canGenerateWill: false,
      nonGoaReleaseApproved: false,
      category: 'UNVERIFIED',
      blockerCode: 'ERR_MISSING_EVALUATION_ID',
      evaluationId: null,
      jurisdictionStatus,
      title: 'Authoritative Verification Missing',
      message: 'This evaluation is missing a server-issued verification reference. Re-verify before payment.',
      actionHint: 'Re-run legal verification or contact support if the issue persists.',
      blockers,
      supportMailto: buildSupportMailto({ willId, orderId, blockerCode: 'ERR_MISSING_EVALUATION_ID' })
    };
  }

  if (legalEvaluation.isProvisional === true) {
    return {
      evaluated: true,
      eligibleForCheckout: false,
      canGenerateWill: false,
      nonGoaReleaseApproved: false,
      category: 'EXECUTION_BLOCKER',
      blockerCode: 'ERR_EVALUATION_PROVISIONAL',
      evaluationId,
      jurisdictionStatus,
      title: 'Provisional Evaluation — Checkout Blocked',
      message: 'A final non-provisional statutory evaluation is required before payment.',
      actionHint: 'Complete all mandatory steps cleanly before checkout.',
      blockers,
      supportMailto: buildSupportMailto({ willId, evaluationId, orderId, blockerCode: 'ERR_EVALUATION_PROVISIONAL' })
    };
  }

  if (jurisdictionStatus === 'GOA_STATUS_UNDETERMINED' ||
      jurisdictionStatus === 'LEGAL_REVIEW_REQUIRED' ||
      legalEvaluation.blockerCode === 'ERR_JURISDICTION_NOT_RESOLVED') {
    return {
      evaluated: true,
      eligibleForCheckout: false,
      canGenerateWill: false,
      nonGoaReleaseApproved: false,
      category: 'GOA_EVIDENCE_REVIEW',
      blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
      evaluationId,
      jurisdictionStatus: jurisdictionStatus || 'GOA_STATUS_UNDETERMINED',
      title: 'Jurisdiction Verification Required Before Payment',
      message:
        'Goa Civil Code / Indian Succession Act applicability could not be finalized automatically because statutory domicile/lineage evidence requires advocate verification.',
      actionHint:
        'You have not been charged. Contact our legal support team with your Will ID and Evaluation ID for authorized advocate review before paying, or review Step 1 birth/domicile details if entered in error.',
      blockers,
      supportMailto: buildSupportMailto({
        subject: `SmartWill Jurisdiction Review Request (${evaluationId})`,
        willId,
        evaluationId,
        orderId,
        blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED'
      })
    };
  }

  if (!jurisdictionStatus || !CANONICAL_ELIGIBLE_JURISDICTIONS.has(jurisdictionStatus)) {
    return {
      evaluated: true,
      eligibleForCheckout: false,
      canGenerateWill: false,
      nonGoaReleaseApproved: false,
      category: 'GOA_EVIDENCE_REVIEW',
      blockerCode: 'ERR_INVALID_JURISDICTION_STATUS',
      evaluationId,
      jurisdictionStatus,
      title: 'Jurisdiction Status Unresolved',
      message: 'A valid statutory jurisdiction classification is required before payment.',
      actionHint: 'Review Step 1 details or contact support with your Evaluation ID.',
      blockers,
      supportMailto: buildSupportMailto({ willId, evaluationId, orderId, blockerCode: 'ERR_INVALID_JURISDICTION_STATUS' })
    };
  }

  // Separate gate for Rest-of-India English (`GOA_NOT_APPLICABLE`)
  const isNonGoa = jurisdictionStatus === 'GOA_NOT_APPLICABLE';
  const releaseApproved = isNonGoa
    ? (legalEvaluation.nonGoaReleaseApproved === true &&
      (!legalEvaluation.releaseGate || legalEvaluation.releaseGate.nonGoaEnglishReleaseApproved !== false))
    : true;

  if (legalEvaluation.personalLaw?.requiresLegalReview === true || personalBlockers.length > 0) {
    const code = legalEvaluation.blockerCode || 'ERR_PERSONAL_LAW_REVIEW_REQUIRED';
    return {
      evaluated: true,
      eligibleForCheckout: false,
      canGenerateWill: false,
      nonGoaReleaseApproved: releaseApproved,
      category: 'PERSONAL_LAW_REVIEW',
      blockerCode: code,
      evaluationId,
      jurisdictionStatus,
      title: 'Advocate Review Required Before Payment',
      message: blockers[0] || 'Your declared personal law or succession details require advocate review before PDF generation.',
      actionHint: 'Payment is blocked so you are not charged for a Will requiring review. Contact support with your Evaluation ID.',
      blockers,
      supportMailto: buildSupportMailto({
        subject: `SmartWill Personal Law Review (${evaluationId})`,
        willId,
        evaluationId,
        orderId,
        blockerCode: code
      })
    };
  }

  if (legalEvaluation.canGenerateWill !== true ||
      legalEvaluation.audit?.isExecutionReady === false ||
      auditBlockers.length > 0) {
    const unsupportedCharBlockers = auditBlockers.filter(
      (b) => b && typeof b === 'object' && b.code === 'ERR_PDF_UNSUPPORTED_CHARACTER'
    );
    const code = legalEvaluation.blockerCode ||
      (unsupportedCharBlockers.length > 0 ? 'ERR_PDF_UNSUPPORTED_CHARACTER' : 'ERR_CANNOT_GENERATE_WILL');
    if (code === 'ERR_PDF_UNSUPPORTED_CHARACTER') {
      const issues = sanitizeUnsupportedCharacterIssues(unsupportedCharBlockers);
      const formattedMessage = formatUnsupportedCharacterMessage(issues);
      return {
        evaluated: true,
        eligibleForCheckout: false,
        canGenerateWill: false,
        nonGoaReleaseApproved: releaseApproved,
        category: 'EXECUTION_BLOCKER',
        blockerCode: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        evaluationId,
        jurisdictionStatus,
        title: 'Unsupported Characters Detected — Payment Paused',
        message: formattedMessage,
        actionHint: 'Return to Steps 1–5 and retype the noted fields using English letters (for example, "Srinivasa"), then re-verify before payment.',
        blockers: [formattedMessage],
        issues,
        supportMailto: buildSupportMailto({
          subject: `SmartWill Compliance Help (${evaluationId})`,
          willId,
          evaluationId,
          orderId,
          blockerCode: 'ERR_PDF_UNSUPPORTED_CHARACTER'
        })
      };
    }
    return {
      evaluated: true,
      eligibleForCheckout: false,
      canGenerateWill: false,
      nonGoaReleaseApproved: releaseApproved,
      category: 'EXECUTION_BLOCKER',
      blockerCode: code,
      evaluationId,
      jurisdictionStatus,
      title: 'Compliance Blocker — Payment Paused',
      message: blockers[0] || 'Your Will has unresolved legal or execution blockers that prevent PDF generation.',
      actionHint: 'Go back to Steps 1–5 to resolve the noted blocker, or contact support with your Evaluation ID.',
      blockers,
      supportMailto: buildSupportMailto({
        subject: `SmartWill Compliance Help (${evaluationId})`,
        willId,
        evaluationId,
        orderId,
        blockerCode: code
      })
    };
  }

  if (isNonGoa && !releaseApproved) {
    return {
      evaluated: true,
      eligibleForCheckout: false,
      canGenerateWill: true,
      nonGoaReleaseApproved: false,
      category: 'NON_GOA_RELEASE_PENDING',
      blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
      evaluationId,
      jurisdictionStatus,
      title: 'Rest-of-India PDF Release Pending Approval',
      message:
        'Your Will passed personal law checks, but server-side Rest-of-India English PDF issuance is currently disabled pending release approval.',
      actionHint:
        'Payment is blocked until Rest-of-India English release approval is active so you are not charged without download access.',
      blockers,
      supportMailto: buildSupportMailto({
        subject: `SmartWill Rest-of-India Release Inquiry (${evaluationId})`,
        willId,
        evaluationId,
        orderId,
        blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED'
      })
    };
  }

  const normalizedLang = (context && (context.lang === 'te' || context.lang === 'hi')) ? context.lang : 'en';
  const roiUsed = Boolean(legalEvaluation?.roiSelfDeclarationUsed);
  const roiWarningText = roiUsed
    ? (ROI_SELF_DECL_UI_TEXT[normalizedLang]?.prePaymentWarning || ROI_SELF_DECL_UI_TEXT.en.prePaymentWarning)
    : null;

  return {
    evaluated: true,
    eligibleForCheckout: true,
    canGenerateWill: true,
    nonGoaReleaseApproved: releaseApproved,
    roiSelfDeclarationUsed: roiUsed,
    prePaymentDeclarationNotice: roiWarningText,
    category: 'ELIGIBLE',
    blockerCode: null,
    evaluationId,
    jurisdictionStatus,
    title: 'Legal Eligibility Verified',
    message: 'Your Will passed statutory compliance checks and is eligible for checkout and PDF generation.',
    actionHint: null,
    blockers: [],
    supportMailto: buildSupportMailto({ willId, evaluationId, orderId })
  };
}

function cleanIdentityString(value) {
  return (typeof value === 'string' && value.trim()) ? value.trim() : null;
}

export function formatVersionAllowanceText(va) {
  if (!va || typeof va !== 'object') return '';
  const used = Number(va.used || 0);
  if (va.unlimited === true || va.legacyUnlimitedEdits === true) {
    return `Legacy unlimited edits active (${used} version${used === 1 ? '' : 's'} generated) — edits and re-downloads are free.`;
  }
  const totalAllowed = Number(va.totalAllowed || 3);
  const remaining = Number(va.remaining || 0);
  return remaining > 0
    ? `Versions used: ${used} of ${totalAllowed} (${remaining} edit${remaining === 1 ? '' : 's'} left) — re-downloads are free.`
    : `All ${totalAllowed} Will versions used — re-downloads remain free. Refer a friend for 1 extra version or pay ₹299 for 3 more versions.`;
}

/**
 * Derives a truthful status for an already-PAID order across Step 6 & Member Dashboard.
 * Never claims "Paid & Legally Validated" unless the current evaluation matches the
 * paid order's exact evaluationId and willId and passed all statutory/release gates.
 */
export function derivePaidOrderStatus(state = {}, paidOrder = null, isCurrentEval = false) {
  const orderId = cleanIdentityString(paidOrder?.orderId || paidOrder?.id || state?.paidOrderId);
  const orderWillId = cleanIdentityString(paidOrder?.willId);
  const orderEvalId = cleanIdentityString(paidOrder?.evaluationId);
  const stateWillId = cleanIdentityString(state?.willId);
  const evaluation = (state?.legalEvaluation && typeof state.legalEvaluation === 'object')
    ? state.legalEvaluation
    : null;
  const evalId = cleanIdentityString(evaluation?.evaluationId);
  const evalWillId = cleanIdentityString(evaluation?.willId);
  const evalOrderId = cleanIdentityString(evaluation?.orderId);
  const isChecking = state?.legalEvaluationLifecycle?.status === 'pending';

  const fallbackWillId = orderWillId || stateWillId;
  const orderBindingConflict = Boolean(evaluation && evalOrderId && orderId && evalOrderId !== orderId);
  const willIdMismatch = Boolean(evaluation && orderWillId && evalWillId !== orderWillId);
  const evalIdMismatch = Boolean(evaluation && orderEvalId && evalId !== orderEvalId);

  if (isChecking && !orderBindingConflict && !willIdMismatch) {
    return {
      status: 'PENDING_VERIFICATION',
      isValidated: false,
      isBlocked: false,
      isChecking: true,
      isMismatch: false,
      needsSupport: false,
      orderId,
      willId: fallbackWillId,
      evaluationId: orderEvalId || (orderWillId ? evalId : null),
      blockerCode: null,
      badgeLabel: 'Paid — Checking...',
      title: 'Payment Confirmed — Checking...',
      message: 'Checking your Will compliance status now. Do not pay again.',
      supportMailto: buildSupportMailto({
        subject: `SmartWill Order Support (${orderId || 'Paid Order'})`,
        willId: fallbackWillId,
        evaluationId: orderEvalId || (orderWillId ? evalId : null),
        orderId
      })
    };
  }

  if (!evaluation || !orderWillId) {
    return {
      status: 'PENDING_VERIFICATION',
      isValidated: false,
      isBlocked: false,
      isChecking: false,
      isMismatch: false,
      needsSupport: false,
      orderId,
      willId: fallbackWillId,
      evaluationId: orderEvalId || (orderWillId ? evalId : null),
      blockerCode: null,
      badgeLabel: 'Paid — Ready to Verify',
      title: 'Payment Confirmed — Ready to Verify & Download',
      message: 'Your payment is confirmed. Click Download Will PDF Document below to run final compliance verification and download your Will. Do not pay again.',
      supportMailto: buildSupportMailto({
        subject: `SmartWill Order Support (${orderId || 'Paid Order'})`,
        willId: fallbackWillId,
        evaluationId: orderEvalId || (orderWillId ? evalId : null),
        orderId
      })
    };
  }

  // Cross-Will or cross-order conflict: never treat local evaluation as validating
  // or describing this paid order, and preserve support escalation.
  if (orderBindingConflict || willIdMismatch) {
    return {
      status: 'PENDING_VERIFICATION',
      isValidated: false,
      isBlocked: false,
      isChecking: false,
      isMismatch: true,
      needsSupport: true,
      orderId,
      willId: fallbackWillId,
      evaluationId: orderEvalId || null,
      blockerCode: null,
      badgeLabel: 'Paid — Verification Needed',
      title: 'Payment Recorded — Verify Legal Status Before Download',
      message:
        'Your current local draft or evaluation does not match this paid order. Verify legal compliance for the paid Will before downloading. Do not pay again.',
      supportMailto: buildSupportMailto({
        subject: `SmartWill Order Support (${orderId || 'Paid Order'})`,
        willId: fallbackWillId,
        evaluationId: orderEvalId,
        orderId
      })
    };
  }

  const assessment = assessCheckoutEligibility(evaluation, {
    willId: orderWillId || evalWillId || stateWillId,
    orderId
  });
  const isExplicitlyStale = Boolean(
    !isChecking &&
    (evaluation?.isStale === true || state?.legalEvaluationLifecycle?.status === 'stale')
  );

  // Same Will & no conflicting order binding, but evaluationId differs from the
  // order's original evaluationId (e.g. post-edit or post-redirect re-evaluation).
  // Never mark VALIDATED; show a real current blocker if blocked, otherwise stay calm.
  if (evalIdMismatch) {
    if (!assessment.eligibleForCheckout && isCurrentEval) {
      return {
        status: 'BLOCKED',
        isValidated: false,
        isBlocked: true,
        isChecking: false,
        isMismatch: false,
        needsSupport: true,
        orderId,
        willId: fallbackWillId || evalWillId,
        evaluationId: assessment.evaluationId || evalId || orderEvalId,
        blockerCode: assessment.blockerCode,
        badgeLabel: '⚠ Paid — Legal Review Required',
        title: 'Payment Recorded — Download Blocked Pending Legal Review',
        message:
          `${assessment.message} Your payment is already recorded under Order ${orderId || '(see Ref)'} — please do not pay again. Contact ${SUPPORT_EMAIL} with your Order ID and Evaluation ID for authorized review or refund assistance.`,
        supportMailto: buildSupportMailto({
          subject: `SmartWill Paid Order Review / Refund Request (${orderId || 'Order'})`,
          willId: fallbackWillId || evalWillId,
          evaluationId: assessment.evaluationId || evalId || orderEvalId,
          orderId,
          blockerCode: assessment.blockerCode
        })
      };
    }

    return {
      status: 'PENDING_VERIFICATION',
      isValidated: false,
      isBlocked: false,
      isChecking: false,
      isMismatch: false,
      needsSupport: false,
      orderId,
      willId: fallbackWillId || evalWillId,
      evaluationId: evalId || orderEvalId,
      blockerCode: null,
      badgeLabel: isExplicitlyStale ? 'Paid — Changes Pending Verification' : 'Paid — Ready to Verify',
      title: isExplicitlyStale
        ? 'Payment Recorded — Draft Changed Since Last Check'
        : 'Payment Confirmed — Ready to Verify & Download',
      message: 'Your changes will be verified when you download your Will PDF. Do not pay again.',
      supportMailto: buildSupportMailto({
        subject: `SmartWill Order Support (${orderId || 'Paid Order'})`,
        willId: fallbackWillId || evalWillId,
        evaluationId: evalId || orderEvalId,
        orderId
      })
    };
  }

  const hasOrderIdentityMatch = Boolean(
    orderEvalId &&
    orderWillId &&
    evalId === orderEvalId &&
    evalWillId === orderWillId &&
    (!stateWillId || stateWillId === orderWillId)
  );

  if (assessment.eligibleForCheckout && isCurrentEval && hasOrderIdentityMatch) {
    return {
      status: 'VALIDATED',
      isValidated: true,
      isBlocked: false,
      isChecking: false,
      isMismatch: false,
      needsSupport: false,
      orderId,
      willId: orderWillId,
      evaluationId: orderEvalId,
      blockerCode: null,
      badgeLabel: '✓ Paid & Legally Validated',
      title: 'Payment Successful!',
      message: 'Your payment is verified and your Will passed legal compliance checks.',
      supportMailto: assessment.supportMailto
    };
  }

  if (assessment.eligibleForCheckout) {
    return {
      status: 'PENDING_VERIFICATION',
      isValidated: false,
      isBlocked: false,
      isChecking: false,
      isMismatch: false,
      needsSupport: false,
      orderId,
      willId: fallbackWillId || evalWillId,
      evaluationId: orderEvalId || assessment.evaluationId || evalId,
      blockerCode: null,
      badgeLabel: isExplicitlyStale ? 'Paid — Re-verification Needed' : 'Paid — Ready to Verify',
      title: isExplicitlyStale
        ? 'Payment Recorded — Draft Changed Since Last Check'
        : 'Payment Confirmed — Ready to Verify & Download',
      message: isExplicitlyStale
        ? 'Your changes will be verified when you download your Will PDF. Do not pay again.'
        : 'Your payment is confirmed. Click Download Will PDF Document below to run final compliance verification and download your Will. Do not pay again.',
      supportMailto: buildSupportMailto({
        subject: `SmartWill Order Support (${orderId || 'Paid Order'})`,
        willId: fallbackWillId || evalWillId,
        evaluationId: orderEvalId || assessment.evaluationId || evalId,
        orderId
      })
    };
  }

  return {
    status: 'BLOCKED',
    isValidated: false,
    isBlocked: true,
    isChecking: false,
    isMismatch: false,
    needsSupport: true,
    orderId,
    willId: fallbackWillId || evalWillId,
    evaluationId: orderEvalId || assessment.evaluationId || evalId,
    blockerCode: assessment.blockerCode,
    badgeLabel: '⚠ Paid — Legal Review Required',
    title: 'Payment Recorded — Download Blocked Pending Legal Review',
    message:
      `${assessment.message} Your payment is already recorded under Order ${orderId || '(see Ref)'} — please do not pay again. Contact ${SUPPORT_EMAIL} with your Order ID and Evaluation ID for authorized review or refund assistance.`,
    supportMailto: buildSupportMailto({
      subject: `SmartWill Paid Order Review / Refund Request (${orderId || 'Order'})`,
      willId: fallbackWillId || evalWillId,
      evaluationId: orderEvalId || assessment.evaluationId || evalId,
      orderId,
      blockerCode: assessment.blockerCode
    })
  };
}
