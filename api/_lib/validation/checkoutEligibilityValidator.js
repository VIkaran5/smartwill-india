/**
 * Server-side Checkout Legal Eligibility Validator (Work Package A)
 *
 * Fail-closed verification run inside POST /api/create-order BEFORE reusing any
 * pending order, touching referral reservations, or calling Cashfree /pg/orders.
 *
 * Enforces parity with /api/evaluate-legal and /api/generate-pdf:
 * - Auth user owns wills/{willId} and wills/{willId}/evaluations/{evaluationId}
 * - Persisted canonical Will snapshot hash matches evaluation.snapshotHash
 * - Evaluation is non-provisional, execution-ready, and free of blockers
 * - Jurisdiction status is canonical GOA_APPLICABLE or GOA_NOT_APPLICABLE
 * - Live asset allocation & regime execution-readiness invariants pass
 * - For GOA_NOT_APPLICABLE (Rest of India), live Gate B release governance passes
 */

const crypto = require('crypto');
const { resolveRuntimeDeploymentPolicy } = require('../../../functions/firebaseAdmin.internal.cjs');
const { canonicalizeWillSnapshot } = require('../../../functions/willSnapshotSerializer.cjs');
const { validateAssetAllocations } = require('./assetAllocationValidator.cjs');
const { validateExecutionReadiness, validateNonGoaExecutionReadiness } = require('./executionReadinessValidator.js');
const { verifyNonGoaReleaseGovernance } = require('./releaseApprovalValidator.js');
const { isRoiSelfDeclarationEnabled } = require('./roiSelfDeclarationConfig.js');
const { evaluateRepaymentEligibility } = require('../payments/paidOrderLookup.js');

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const CANONICAL_JURISDICTION_STATUSES = new Set(['GOA_APPLICABLE', 'GOA_NOT_APPLICABLE']);

function rejectEligibility({
  httpStatus = 403,
  code,
  blockerCode = code,
  reasonCode = null,
  error,
  canGenerateWill = false,
  nonGoaReleaseApproved = false,
  jurisdictionStatus = null,
  alreadyPaid = undefined,
  orderId = undefined,
  details = undefined
}) {
  return {
    eligible: false,
    eligibleForCheckout: false,
    httpStatus,
    code,
    blockerCode,
    reasonCode,
    error,
    canGenerateWill: canGenerateWill === true,
    nonGoaReleaseApproved: nonGoaReleaseApproved === true,
    jurisdictionStatus,
    ...(alreadyPaid === true ? { alreadyPaid: true } : {}),
    ...(orderId ? { orderId } : {}),
    ...(details !== undefined ? { details } : {})
  };
}

function firstBlockerMessage(evaluation) {
  const candidates = [
    ...(Array.isArray(evaluation?.jurisdiction?.blockers) ? evaluation.jurisdiction.blockers : []),
    ...(Array.isArray(evaluation?.personalLaw?.blockers) ? evaluation.personalLaw.blockers : []),
    ...(Array.isArray(evaluation?.audit?.blockers) ? evaluation.audit.blockers : [])
  ];
  for (const entry of candidates) {
    if (typeof entry === 'string' && entry.trim()) return entry.trim();
    if (entry && typeof entry === 'object' && typeof entry.message === 'string' && entry.message.trim()) {
      return entry.message.trim();
    }
  }
  return null;
}

function resolveCanonicalBlockerCode(evaluation) {
  if (typeof evaluation?.blockerCode === 'string' && SAFE_ID_RE.test(evaluation.blockerCode.trim())) {
    return evaluation.blockerCode.trim();
  }
  if (Array.isArray(evaluation?.audit?.blockers)) {
    for (const blocker of evaluation.audit.blockers) {
      if (blocker && typeof blocker === 'object' && typeof blocker.code === 'string' && SAFE_ID_RE.test(blocker.code.trim())) {
        return blocker.code.trim();
      }
    }
  }
  return 'ERR_CANNOT_GENERATE_WILL';
}

let testWinAnsiValidatorLoader = null;

function setWinAnsiValidatorLoaderForTests(loader) {
  const runtimePolicy = resolveRuntimeDeploymentPolicy();
  if (!runtimePolicy.allowTestDouble) {
    throw new Error('ERR_TEST_DOUBLE_FORBIDDEN');
  }
  testWinAnsiValidatorLoader = typeof loader === 'function' ? loader : null;
}

async function runWinAnsiCheckoutCheck(will, { normalize, jurisdictionStatus, loadWinAnsiValidator }) {
  const runtimePolicy = resolveRuntimeDeploymentPolicy();
  if (loadWinAnsiValidator && !runtimePolicy.allowTestDouble) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_TEST_DOUBLE_FORBIDDEN',
      blockerCode: 'ERR_TEST_DOUBLE_FORBIDDEN',
      jurisdictionStatus,
      error: 'Injected test validator loader is forbidden outside isolated unit tests.'
    });
  }

  const activeTestLoader = runtimePolicy.allowTestDouble
    ? (typeof loadWinAnsiValidator === 'function' ? loadWinAnsiValidator : testWinAnsiValidatorLoader)
    : null;

  let findUnsupportedCharacter;
  try {
    const winAnsiMod = activeTestLoader
      ? await activeTestLoader()
      : await import('../../../js/legal/winAnsiValidator.js');
    if (!winAnsiMod || typeof winAnsiMod.findUnsupportedCharacter !== 'function') {
      throw new Error('WinAnsi validator export missing.');
    }
    findUnsupportedCharacter = winAnsiMod.findUnsupportedCharacter;
  } catch (_winAnsiLoadErr) {
    return rejectEligibility({
      httpStatus: 500,
      code: 'ERR_PREFLIGHT_UNAVAILABLE',
      blockerCode: 'ERR_PREFLIGHT_UNAVAILABLE',
      jurisdictionStatus,
      error: 'Pre-issuance character validation service is unavailable.'
    });
  }

  const winAnsiResult = findUnsupportedCharacter(will, {
    normalize,
    includeTrustees: jurisdictionStatus === 'GOA_NOT_APPLICABLE'
  });
  if (!winAnsiResult.ok) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      blockerCode: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      jurisdictionStatus,
      error: `Unsupported character ${winAnsiResult.codePoint} in field "${winAnsiResult.field}".`,
      details: [{ field: winAnsiResult.field, codePoint: winAnsiResult.codePoint }]
    });
  }
  return null;
}

async function verifyCheckoutEligibility({
  db,
  auth,
  willId,
  evaluationId,
  env = process.env,
  releaseGovernanceConfig = null,
  loadWinAnsiValidator = null
} = {}) {
  if (!db || typeof db.collection !== 'function') {
    return rejectEligibility({
      httpStatus: 503,
      code: 'ERR_DB_UNAVAILABLE',
      error: 'Legal compliance verification service temporarily unavailable. Please try again.'
    });
  }

  const uid = auth && typeof auth.uid === 'string' ? auth.uid.trim() : '';
  if (!uid) {
    return rejectEligibility({
      httpStatus: 401,
      code: 'ERR_UNAUTHENTICATED',
      error: 'Authentication is required before initiating checkout.'
    });
  }

  const cleanWillId = typeof willId === 'string' ? willId.trim() : '';
  const cleanEvalId = typeof evaluationId === 'string' ? evaluationId.trim() : '';
  if (!SAFE_ID_RE.test(cleanWillId) || !SAFE_ID_RE.test(cleanEvalId)) {
    return rejectEligibility({
      httpStatus: 400,
      code: 'ERR_MISSING_LEGAL_EVALUATION',
      error: 'A valid Will ID and authoritative legal evaluation ID are required before checkout.'
    });
  }

  let willDoc;
  let evalDoc;
  try {
    const willRef = db.collection('wills').doc(cleanWillId);
    if (!willRef || typeof willRef.get !== 'function' || typeof willRef.collection !== 'function') {
      return rejectEligibility({
        httpStatus: 503,
        code: 'ERR_ELIGIBILITY_CHECK_FAILED',
        error: 'Unable to load Will and legal evaluation records. Please try again.'
      });
    }
    const evalRef = willRef.collection('evaluations').doc(cleanEvalId);
    [willDoc, evalDoc] = await Promise.all([willRef.get(), evalRef.get()]);
  } catch (dbErr) {
    return rejectEligibility({
      httpStatus: 503,
      code: 'ERR_ELIGIBILITY_CHECK_FAILED',
      error: 'Unable to verify legal eligibility at this time. Please try again shortly.'
    });
  }

  if (!willDoc || !willDoc.exists) {
    return rejectEligibility({
      httpStatus: 404,
      code: 'ERR_WILL_NOT_FOUND',
      error: 'Will record was not found. Please save and verify your Will before payment.'
    });
  }

  const will = willDoc.data() || {};
  if (will.userId !== uid) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_FORBIDDEN_WILL_ACCESS',
      error: 'You are not authorized to initiate checkout for this Will.'
    });
  }

  if (!evalDoc || !evalDoc.exists) {
    return rejectEligibility({
      httpStatus: 409,
      code: 'ERR_EVALUATION_NOT_FOUND',
      error: 'Authoritative legal evaluation record was not found. Please re-verify your Will before payment.'
    });
  }

  const evaluation = evalDoc.data() || {};
  if (evaluation.evaluationId !== cleanEvalId ||
      evaluation.userId !== uid ||
      evaluation.willId !== cleanWillId) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_EVALUATION_OWNER_MISMATCH',
      error: 'Legal evaluation record does not match your account or target Will.'
    });
  }

  const boundOrderId = (evaluation.orderId !== undefined && evaluation.orderId !== null)
    ? String(evaluation.orderId).trim()
    : '';
  const boundCheckoutOrderId = (evaluation.checkoutOrderId !== undefined && evaluation.checkoutOrderId !== null)
    ? String(evaluation.checkoutOrderId).trim()
    : '';

  if (boundCheckoutOrderId) {
    return rejectEligibility({
      httpStatus: 409,
      code: 'ERR_EVALUATION_ALREADY_BOUND_TO_ORDER',
      error: 'This legal evaluation is already bound to another order. Please re-verify your Will before starting a new payment.'
    });
  }

  if (boundOrderId) {
    // evaluate-legal.js stamps an existing valid PAID orderId onto newly generated evaluations.
    // Check repayment eligibility BEFORE failing with ERR_EVALUATION_ALREADY_BOUND_TO_ORDER so
    // paid users with remaining slots unlock Download (ERR_WILL_ALREADY_PAID), broken paid
    // orders fail closed (ERR_PAID_ORDER_NEEDS_REVIEW), and exhausted paid orders can start a
    // fresh ₹299 checkout while PENDING/FAILED/unverified bound evaluations stay blocked.
    const ordersCol = db.collection('orders');
    if (ordersCol && typeof ordersCol.where === 'function') {
      const repayCheck = await evaluateRepaymentEligibility(db, { uid, willId: cleanWillId });
      if (!repayCheck.allowed) {
        return rejectEligibility({
          httpStatus: repayCheck.httpStatus || 409,
          code: repayCheck.code,
          error: repayCheck.message,
          canGenerateWill: true,
          alreadyPaid: Boolean(repayCheck.orderId),
          orderId: repayCheck.orderId || undefined
        });
      }
      const exhaustedIds = Array.isArray(repayCheck.exhaustedValidPaidOrderIds)
        ? repayCheck.exhaustedValidPaidOrderIds
        : [];
      if (!exhaustedIds.includes(boundOrderId)) {
        return rejectEligibility({
          httpStatus: 409,
          code: 'ERR_EVALUATION_ALREADY_BOUND_TO_ORDER',
          error: 'This legal evaluation is already bound to another order. Please re-verify your Will before starting a new payment.'
        });
      }
    } else {
      return rejectEligibility({
        httpStatus: 409,
        code: 'ERR_EVALUATION_ALREADY_BOUND_TO_ORDER',
        error: 'This legal evaluation is already bound to another order. Please re-verify your Will before starting a new payment.'
      });
    }
  }

  let persistedHash;
  try {
    const persistedCanonical = canonicalizeWillSnapshot({ ...will, willId: cleanWillId, userId: uid });
    persistedHash = crypto.createHash('sha256').update(persistedCanonical, 'utf8').digest('hex');
  } catch (snapshotErr) {
    return rejectEligibility({
      httpStatus: 400,
      code: 'ERR_INVALID_WILL_SNAPSHOT',
      error: 'Persisted Will snapshot is incomplete or invalid. Please review your Will before payment.'
    });
  }

  if (typeof evaluation.snapshotHash !== 'string' || evaluation.snapshotHash !== persistedHash) {
    return rejectEligibility({
      httpStatus: 409,
      code: 'ERR_STALE_EVALUATION_SNAPSHOT',
      error: 'Your Will was updated after its last legal verification. Please run legal verification again before payment.'
    });
  }

  // Jurisdiction status parity checks (exact match with /api/generate-pdf)
  const topLevelJur = (typeof evaluation.jurisdictionStatus === 'string' && evaluation.jurisdictionStatus.trim())
    ? evaluation.jurisdictionStatus.trim()
    : null;
  const nestedJur = (evaluation.jurisdiction && typeof evaluation.jurisdiction.status === 'string' && evaluation.jurisdiction.status.trim())
    ? evaluation.jurisdiction.status.trim()
    : null;

  if (topLevelJur && nestedJur && topLevelJur !== nestedJur) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_JURISDICTION_CONTEXT_MISMATCH',
      error: 'Jurisdiction classification metadata mismatch detected. Please re-verify your Will before payment.'
    });
  }

  const jurisdictionStatus = topLevelJur || nestedJur;
  if (!jurisdictionStatus) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_MISSING_JURISDICTION_STATUS',
      error: 'Authoritative legal evaluation lacks a verified jurisdiction classification.'
    });
  }

  if (jurisdictionStatus === 'GOA_STATUS_UNDETERMINED' || jurisdictionStatus === 'LEGAL_REVIEW_REQUIRED') {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_JURISDICTION_NOT_RESOLVED',
      blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
      jurisdictionStatus,
      error: firstBlockerMessage(evaluation) ||
        'Goa / statutory jurisdiction status could not be established automatically and requires authorized review before payment.'
    });
  }

  if (!CANONICAL_JURISDICTION_STATUSES.has(jurisdictionStatus)) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_INVALID_JURISDICTION_STATUS',
      jurisdictionStatus,
      error: `Unrecognized jurisdiction classification '${jurisdictionStatus}'. Payment cannot proceed.`
    });
  }

  if (evaluation.isProvisional !== false) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_EVALUATION_PROVISIONAL',
      jurisdictionStatus,
      error: 'Provisional legal evaluations cannot authorize checkout. Please complete full verification first.'
    });
  }

  if (evaluation.canGenerateWill !== true) {
    const blockerCode = resolveCanonicalBlockerCode(evaluation);
    return rejectEligibility({
      httpStatus: 403,
      code: blockerCode,
      blockerCode,
      jurisdictionStatus,
      error: firstBlockerMessage(evaluation) ||
        'Statutory compliance verification identified unresolved blockers. Resolve them before payment.'
    });
  }

  if (evaluation.personalLaw && (
    evaluation.personalLaw.requiresLegalReview === true ||
    (Array.isArray(evaluation.personalLaw.blockers) && evaluation.personalLaw.blockers.length > 0)
  )) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_PERSONAL_LAW_REVIEW_REQUIRED',
      blockerCode: 'ERR_PERSONAL_LAW_REVIEW_REQUIRED',
      jurisdictionStatus,
      error: firstBlockerMessage(evaluation) ||
        'This personal law regime requires advocate review before a Will can be generated.'
    });
  }

  const audit = evaluation.audit;
  if (!audit || typeof audit !== 'object' || !Array.isArray(audit.blockers) ||
      audit.isExecutionReady !== true || audit.blockers.length > 0) {
    const auditBlockerCode = resolveCanonicalBlockerCode(evaluation);
    return rejectEligibility({
      httpStatus: 403,
      code: auditBlockerCode,
      blockerCode: auditBlockerCode,
      jurisdictionStatus,
      error: firstBlockerMessage(evaluation) ||
        'Statutory pre-flight audit did not clear all execution blockers. Payment is disabled.'
    });
  }

  const allocationValidation = validateAssetAllocations(will);
  if (!allocationValidation || allocationValidation.ok !== true) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_INVALID_ASSET_ALLOCATIONS',
      jurisdictionStatus,
      error: 'Asset allocations must total 100% across valid beneficiaries before payment.'
    });
  }

  const isGoaRegime = jurisdictionStatus === 'GOA_APPLICABLE';
  if (isGoaRegime) {
    const calculation = evaluation.inheritanceCalculation;
    if (!calculation || typeof calculation !== 'object' ||
        calculation.requiresCounselVerification === true ||
        calculation.status !== 'COMPLIANT' ||
        calculation.mathematicalStatus !== 'COMPLIANT') {
      return rejectEligibility({
        httpStatus: 403,
        code: 'ERR_CALCULATION_NOT_COMPLIANT',
        jurisdictionStatus,
        error: 'Goa succession inheritance calculation requires counsel review or failed compliance.'
      });
    }

    const readiness = validateExecutionReadiness(will, calculation, {
      purpose: evaluation.purpose,
      isProvisional: evaluation.isProvisional
    });
    if (!readiness || readiness.isValid !== true) {
      return rejectEligibility({
        httpStatus: 403,
        code: readiness?.subCode || readiness?.code || 'ERR_EXECUTION_READINESS_FAILED',
        blockerCode: readiness?.subCode || readiness?.code || 'ERR_EXECUTION_READINESS_FAILED',
        jurisdictionStatus,
        error: readiness?.error || 'Will execution readiness check failed before checkout.',
        details: readiness?.details
      });
    }

    const goaWinAnsiRejection = await runWinAnsiCheckoutCheck(will, {
      normalize: true,
      jurisdictionStatus,
      loadWinAnsiValidator
    });
    if (goaWinAnsiRejection) {
      return goaWinAnsiRejection;
    }

    return {
      eligible: true,
      eligibleForCheckout: true,
      canGenerateWill: true,
      nonGoaReleaseApproved: true,
      jurisdictionStatus,
      evaluationId: cleanEvalId,
      snapshotHash: persistedHash,
      releaseGate: evaluation.releaseGate || { nonGoaEnglishReleaseApproved: true, scope: 'GOA_SECTION_333_NOT_GATED' }
    };
  }

  // Non-Goa Rest-of-India English (`GOA_NOT_APPLICABLE`):
  // If cleared via ROI self-declaration (or roiSelfDeclaration is present), verify flag is active
  // (never in Production) and declaration remains unstamped-tamper-free & fingerprint-current.
  if (evaluation.roiSelfDeclarationUsed === true || (will.personal && will.personal.roiSelfDeclaration)) {
    const runtimePolicy = resolveRuntimeDeploymentPolicy();
    const roiDeclEnabled = isRoiSelfDeclarationEnabled({ env, runtimePolicy });
    if (!roiDeclEnabled) {
      return rejectEligibility({
        httpStatus: 403,
        code: 'ERR_JURISDICTION_NOT_RESOLVED',
        blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
        jurisdictionStatus,
        error: 'Rest-of-India self-declaration is disabled in this environment; documentary jurisdiction verification is required.'
      });
    }
    const { validateRoiSelfDeclaration } = await import('../../../js/legal/roiSelfDeclaration.js');
    const roiCheck = validateRoiSelfDeclaration(will.personal || {}, {
      fullWill: will,
      requireServerStamp: true
    });
    if (!roiCheck.valid) {
      return rejectEligibility({
        httpStatus: 403,
        code: 'ERR_JURISDICTION_NOT_RESOLVED',
        blockerCode: 'ERR_JURISDICTION_NOT_RESOLVED',
        jurisdictionStatus,
        error: roiCheck.reason
      });
    }
  }

  // Require BOTH execution readiness AND live Gate B legal/product release governance approval.
  const nonGoaReadiness = validateNonGoaExecutionReadiness(will, {
    purpose: evaluation.purpose,
    isProvisional: evaluation.isProvisional,
    jurisdictionStatus,
    personalLaw: evaluation.personalLaw
  });
  if (!nonGoaReadiness || nonGoaReadiness.isValid !== true) {
    return rejectEligibility({
      httpStatus: 403,
      code: nonGoaReadiness?.subCode || nonGoaReadiness?.code || 'ERR_EXECUTION_READINESS_FAILED',
      blockerCode: nonGoaReadiness?.subCode || nonGoaReadiness?.code || 'ERR_EXECUTION_READINESS_FAILED',
      jurisdictionStatus,
      error: nonGoaReadiness?.error || 'Rest-of-India Will execution readiness check failed before checkout.',
      details: nonGoaReadiness?.details
    });
  }

  const nonGoaWinAnsiRejection = await runWinAnsiCheckoutCheck(will, {
    normalize: false,
    jurisdictionStatus,
    loadWinAnsiValidator
  });
  if (nonGoaWinAnsiRejection) {
    return nonGoaWinAnsiRejection;
  }

  const evalGate = evaluation.releaseGate && typeof evaluation.releaseGate === 'object' ? evaluation.releaseGate : null;
  if (evalGate && evalGate.nonGoaEnglishReleaseApproved === false) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
      blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
      reasonCode: evalGate.reasonCode || 'ERR_RELEASE_GOVERNANCE_UNVERIFIED',
      jurisdictionStatus,
      canGenerateWill: true,
      nonGoaReleaseApproved: false,
      error: 'Rest-of-India English Will issuance is currently disabled pending explicit legal and product release approval.'
    });
  }

  let releaseGateResult;
  try {
    releaseGateResult = await verifyNonGoaReleaseGovernance({
      db,
      env,
      runtimeConfig: releaseGovernanceConfig,
      requiredRegime: evaluation.personalLaw && evaluation.personalLaw.regime ? evaluation.personalLaw.regime : null,
      expectedApprovalId: evalGate && evalGate.approvalId ? evalGate.approvalId : null,
      expectedReleaseApprovalHash: evalGate && evalGate.releaseApprovalHash ? evalGate.releaseApprovalHash : null
    });
  } catch (gateErr) {
    return rejectEligibility({
      httpStatus: 503,
      code: 'ERR_RELEASE_GOVERNANCE_UNAVAILABLE',
      blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
      jurisdictionStatus,
      canGenerateWill: true,
      nonGoaReleaseApproved: false,
      error: 'Unable to verify Rest-of-India release governance approval before payment.'
    });
  }

  if (!releaseGateResult || releaseGateResult.approved !== true) {
    return rejectEligibility({
      httpStatus: 403,
      code: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
      blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
      reasonCode: releaseGateResult?.reasonCode || 'ERR_RELEASE_GOVERNANCE_UNVERIFIED',
      jurisdictionStatus,
      canGenerateWill: true,
      nonGoaReleaseApproved: false,
      error: releaseGateResult?.reason ||
        'Rest-of-India English Will issuance requires active Legal Counsel and Product Owner release approval before payment.'
    });
  }

  return {
    eligible: true,
    eligibleForCheckout: true,
    canGenerateWill: true,
    nonGoaReleaseApproved: true,
    jurisdictionStatus,
    evaluationId: cleanEvalId,
    snapshotHash: persistedHash,
    releaseGate: {
      nonGoaEnglishReleaseApproved: true,
      approvalId: releaseGateResult.approvalId,
      releaseApprovalHash: releaseGateResult.releaseApprovalHash,
      verifiedAt: releaseGateResult.verifiedAt,
      reasonCode: releaseGateResult.reasonCode || null
    }
  };
}

module.exports = {
  verifyCheckoutEligibility,
  resolveCanonicalBlockerCode,
  firstBlockerMessage,
  setWinAnsiValidatorLoaderForTests
};
