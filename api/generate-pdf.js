/**
 * SmartWill India — Stage 4 WP4.2-C Backend PDF Generation Endpoint
 * POST /api/generate-pdf
 *
 * Implements authoritative backend-only generation of Goa Section 333 Printed Open Will PDF.
 * Governed by SmartWill India Permanent Engineering Governance Protocol (§§1–8)
 * and ChatGPT WP4.2-C Implementation Review Approval Directives.
 *
 * ARCHITECTURAL SEQUENCE (Safe Token-Consumption Sequence):
 * - Phase A: Authenticate Firebase caller and cryptographically verify signed pdfIssuanceToken (purpose: 'PDF_ISSUANCE')
 * - Phase B: Load authoritative records (order, will, evaluation); re-canonicalize snapshot and verify hash
 * - Phase C: Generate PDF in memory (pure Node.js); validate binary buffer (%PDF- / %%EOF). DO NOT consume JTI yet.
 * - Phase D: Final atomic authorization in Firestore transaction: re-read docs, verify state, atomically commit issuance and audit records via transaction.create()
 * - Phase E: Stream binary PDF buffer (Content-Type: application/pdf) with audit headers
 *
 * OPERATIONAL LIMITATION (Condition D):
 * Once the Firestore transaction commits in Phase D, the single-use JTI is atomically consumed.
 * If a network disconnect, TCP socket reset, or client crash occurs during PDF binary streaming in Phase E,
 * the JTI remains consumed in Firestore even though the client may not have received all bytes.
 * The architecture prioritizes fail-closed single-use token security over re-issuing without re-verification.
 */

const { db } = require('./_lib/firebase');
const { handleCORS, enforcePost, verifyAuth, generateRequestId, checkRateLimit } = require('./_lib/middleware');
const {
  verifyCryptographicContextToken,
  verifyCryptographicContextTokenDistributed,
  issueAuthenticatedServerContext,
  verifyTicketSignature,
  verifyTicketSignatureDistributed
} = require('../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot, canonicalizeVersionLimitKey } = require('../functions/willSnapshotSerializer.cjs');
const crypto = require('crypto');
const { validateAssetAllocations } = require('./_lib/validation/assetAllocationValidator.cjs');
const { checkAndRecordVersionIssuanceInTx } = require('../functions/willVersionLimit.internal.cjs');
const { findPaidOrdersForWill } = require('./_lib/payments/paidOrderLookup');
const { isRoiSelfDeclarationEnabled } = require('./_lib/validation/roiSelfDeclarationConfig');

/**
 * Strict validator for Firestore payment timestamps.
 * Accepts:
 *  1. Firestore Timestamp instance (with toDate/toMillis or seconds/nanoseconds)
 *  2. Serialized Firestore Timestamp ({ seconds, nanoseconds } or { _seconds, _nanoseconds })
 *     Strictly enforcing Firestore component constraints:
 *     - seconds: integer > 0
 *     - nanoseconds: integer in [0, 999999999]
 *  3. JavaScript Date instance (!isNaN(ts.getTime()))
 *  4. Valid non-empty ISO 8601 date string (!isNaN(Date.parse(ts)))
 * Rejects:
 *  - null, undefined, empty/malformed strings
 *  - non-integer or out-of-range seconds/nanoseconds (e.g. >= 1e9 or floats)
 *  - arbitrary objects without valid timestamp methods/properties
 *  - numbers, booleans, arrays
 */
function isValidPaymentTimestamp(ts) {
  if (!ts) return false;
  if (typeof ts === 'object' && ts !== null) {
    if (ts instanceof Date) return !isNaN(ts.getTime());
    const hasSecProp = typeof ts.seconds !== 'undefined' || typeof ts._seconds !== 'undefined';
    const hasNanoProp = typeof ts.nanoseconds !== 'undefined' || typeof ts._nanoseconds !== 'undefined';
    if (hasSecProp || hasNanoProp) {
      const seconds = typeof ts.seconds === 'number' ? ts.seconds : (typeof ts._seconds === 'number' ? ts._seconds : null);
      const nanoseconds = typeof ts.nanoseconds === 'number' ? ts.nanoseconds : (typeof ts._nanoseconds === 'number' ? ts._nanoseconds : null);
      if (
        seconds === null ||
        !Number.isInteger(seconds) ||
        seconds <= 0 ||
        nanoseconds === null ||
        !Number.isInteger(nanoseconds) ||
        nanoseconds < 0 ||
        nanoseconds >= 1000000000
      ) {
        return false;
      }
      if (typeof ts.toDate === 'function') {
        try {
          const d = ts.toDate();
          if (!(d instanceof Date) || isNaN(d.getTime())) return false;
        } catch {
          return false;
        }
      }
      if (typeof ts.toMillis === 'function') {
        try {
          const ms = ts.toMillis();
          if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return false;
        } catch {
          return false;
        }
      }
      return true;
    }
    if (typeof ts.toDate === 'function') {
      try {
        const d = ts.toDate();
        return d instanceof Date && !isNaN(d.getTime());
      } catch {
        return false;
      }
    }
    if (typeof ts.toMillis === 'function') {
      try {
        const ms = ts.toMillis();
        return typeof ms === 'number' && Number.isFinite(ms) && ms > 0;
      } catch {
        return false;
      }
    }
    return false;
  }
  if (typeof ts === 'string') {
    const trimmed = ts.trim();
    if (trimmed.length < 10) return false;
    const parsed = Date.parse(trimmed);
    return !isNaN(parsed) && parsed > 0;
  }
  return false;
}

/**
 * Shared strict payment validation enforcing all payment invariants.
 * Applied during Phase B preflight AND inside Phase D final transaction.
 */
function validateOrderPaymentRecord(order, { expectedUid, expectedWillId, expectedOrderId }) {
  if (!order || typeof order !== 'object') {
    return { valid: false, code: 'ERR_ORDER_NOT_FOUND', error: 'Order record was not found or is invalid.' };
  }
  if (order.uid !== expectedUid) {
    return { valid: false, code: 'ERR_ORDER_OWNER_MISMATCH', error: 'Order does not belong to authenticated user.' };
  }
  if (!order.willId) {
    return { valid: false, code: 'ERR_UNBOUND_LEGACY_ORDER', error: 'Historical unbound orders cannot authorize PDF generation.' };
  }
  if (order.willId !== expectedWillId) {
    return { valid: false, code: 'ERR_ORDER_WILL_MISMATCH', error: 'Order is bound to a different Will.' };
  }

  const expectedAmount = Number(order.expectedAmount);
  const paidAmount = Number(order.amount_paid);
  const recordedAmount = Number(order.amount);

  if (order.status !== 'PAID') {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Order status is not PAID.' };
  }
  if (order.currency !== 'INR') {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Order currency is not INR.' };
  }
  if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Invalid expected payment amount.' };
  }
  if (!Number.isFinite(recordedAmount) || recordedAmount !== expectedAmount) {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Recorded order amount does not match expected amount.' };
  }
  if (!Number.isFinite(paidAmount) || paidAmount !== expectedAmount) {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Paid order amount does not match expected amount.' };
  }
  if (!order.cashfreeOrderId || String(order.cashfreeOrderId).trim() !== expectedOrderId) {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Cashfree order ID does not match order record.' };
  }
  if (!order.cashfreeCustomerId || String(order.cashfreeCustomerId).trim() !== expectedUid) {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Cashfree customer ID does not match authenticated user.' };
  }
  if (!isValidPaymentTimestamp(order.paidAt)) {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Order paid timestamp is missing or invalid.' };
  }
  if (!isValidPaymentTimestamp(order.verifiedAt)) {
    return { valid: false, code: 'ERR_PAYMENT_NOT_VERIFIED', error: 'Order verified timestamp is missing or invalid.' };
  }

  return { valid: true };
}

/**
 * Creates the generate-pdf handler with optional injected test dependencies.
 */
function createGeneratePdfHandler(factoryDeps = {}) {
  return async function handler(req, res, callDeps = {}) {
    const testDeps = { ...factoryDeps, ...callDeps };
    const effectiveDb = testDeps.db !== undefined ? testDeps.db : db;

    if (handleCORS(req, res)) return res.status(200).end();
    if (enforcePost(req, res)) return;

    const auth = await (testDeps.verifyAuth ? testDeps.verifyAuth(req, res) : verifyAuth(req, res));
    if (!auth) return;

    if (!testDeps.skipRateLimit && checkRateLimit(req, res, {
      windowMs: 60000,
      max: 20,
      keyPrefix: 'generate-pdf',
      identifier: auth.uid,
      message: 'Too many PDF generation requests. Please wait a moment.'
    })) return;

    const requestId = generateRequestId();

    try {
      // ── PHASE A: AUTHENTICATE AND VERIFY TOKEN ──────────────────────────────
      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
        return res.status(503).json({
          success: false,
          code: 'ERR_DB_UNAVAILABLE',
          error: 'PDF generation service temporarily unavailable.'
        });
      }

      const body = req.body || {};
      const orderId = String(body.orderId || body.order_id || '').trim();
      const willId = String(body.willId || '').trim();
      const snapshotHash = String(body.snapshotHash || '').trim();
      const token = body.pdfIssuanceToken;
      const requestedLang = (body.language !== undefined && body.language !== null)
        ? String(body.language).trim().toLowerCase()
        : 'en';

      // Fail-closed BEFORE Firestore transaction / JTI consumption for deferred or unsupported languages
      if (requestedLang === 'te' || requestedLang === 'hi') {
        return res.status(403).json({
          success: false,
          code: 'ERR_REGIONAL_PDF_DEFERRED',
          error: 'Paid Telugu and Hindi PDF generation is deferred pending server-side Unicode rendering.'
        });
      }
      if (requestedLang !== 'en') {
        return res.status(400).json({
          success: false,
          code: 'ERR_UNSUPPORTED_PDF_LANGUAGE',
          error: `Unsupported PDF generation language '${requestedLang}'. Only Legal English ('en') is supported.`
        });
      }

      // Validate request parameters strictly with regex
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(orderId) ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(willId) ||
          !/^[a-f0-9]{64}$/.test(snapshotHash) ||
          !token) {
        return res.status(400).json({
          success: false,
          code: 'ERR_INVALID_PDF_REQUEST',
          error: 'A valid orderId, willId, snapshotHash and pdfIssuanceToken are required.'
        });
      }

      // Cryptographically verify signed issuance token (including distributed Firestore key revocation check)
      let claims;
      try {
        claims = await verifyCryptographicContextTokenDistributed(token, 'PDF_ISSUANCE', { db: effectiveDb });
      } catch (tokenError) {
        const msg = String((tokenError && tokenError.message) || '');
        if (msg.includes('ERR_SIGNING_KEY_REVOKED')) {
          return res.status(403).json({
            success: false,
            code: 'ERR_SIGNING_KEY_REVOKED',
            error: 'PDF issuance signing key has been revoked.'
          });
        }
        if (msg.includes('ERR_KEY_REVOCATION_STORE_UNAVAILABLE')) {
          return res.status(503).json({
            success: false,
            code: 'ERR_KEY_REVOCATION_STORE_UNAVAILABLE',
            error: 'Signing-key revocation store temporarily unavailable.'
          });
        }
        return res.status(403).json({
          success: false,
          code: 'ERR_INVALID_PDF_ISSUANCE_TOKEN',
          error: 'PDF issuance authorization is invalid or expired.'
        });
      }

      // Validate claims binding
      if (claims.userId !== auth.uid ||
          claims.willId !== willId ||
          claims.orderId !== orderId ||
          claims.snapshotHash !== snapshotHash ||
          claims.canGenerateWill !== true) {
        return res.status(403).json({
          success: false,
          code: 'ERR_ISSUANCE_CLAIM_MISMATCH',
          error: 'Issuance authorization does not match this user, Will or snapshot.'
        });
      }

      if (!claims.jti || typeof claims.jti !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(claims.jti.trim())) {
        return res.status(403).json({
          success: false,
          code: 'ERR_INVALID_PDF_ISSUANCE_TOKEN',
          error: 'PDF issuance authorization missing valid JTI.'
        });
      }

      if (!claims.evaluationId || typeof claims.evaluationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(claims.evaluationId.trim())) {
        return res.status(403).json({
          success: false,
          code: 'ERR_MISSING_EVALUATION_ID',
          error: 'PDF issuance authorization requires a valid authoritative evaluation ID.'
        });
      }
      const cleanEvaluationId = claims.evaluationId.trim();

      // ── PHASE B: LOAD AUTHORITATIVE DATA ────────────────────────────────────
      const orderRef = effectiveDb.collection('orders').doc(orderId);
      const willRef = effectiveDb.collection('wills').doc(willId);
      const evalRef = willRef.collection('evaluations').doc(cleanEvaluationId);
      const issuanceRef = willRef.collection('issuances').doc(claims.jti);

      // Pre-flight check: Soft lookup to reject already consumed JTI before expensive generation
      const [orderDoc, willDoc, evalDoc, preIssuanceDoc] = await Promise.all([
        orderRef.get(),
        willRef.get(),
        evalRef.get(),
        issuanceRef.get()
      ]);

      if (preIssuanceDoc && preIssuanceDoc.exists) {
        return res.status(409).json({
          success: false,
          code: 'ERR_TOKEN_ALREADY_CONSUMED',
          error: 'This PDF issuance token has already been consumed.'
        });
      }

      if (!orderDoc || !orderDoc.exists) {
        return res.status(403).json({
          success: false,
          code: 'ERR_ORDER_NOT_FOUND',
          error: 'Order record was not found.'
        });
      }
      if (!willDoc || !willDoc.exists) {
        return res.status(404).json({
          success: false,
          code: 'ERR_WILL_NOT_FOUND',
          error: 'Will record was not found.'
        });
      }
      if (!evalDoc || !evalDoc.exists) {
        return res.status(404).json({
          success: false,
          code: 'ERR_EVALUATION_NOT_FOUND',
          error: 'Authoritative evaluation record was not found.'
        });
      }

      const order = orderDoc.data() || {};
      const will = willDoc.data() || {};
      const evaluation = evalDoc.data() || {};
      // Verify Order via shared strict validation function (ChatGPT Finding 2)
      const paymentCheck = validateOrderPaymentRecord(order, {
        expectedUid: auth.uid,
        expectedWillId: willId,
        expectedOrderId: orderId
      });
      if (!paymentCheck.valid) {
        const status = paymentCheck.code === 'ERR_ORDER_NOT_FOUND' ? 404 : 403;
        return res.status(status).json({
          success: false,
          code: paymentCheck.code,
          error: paymentCheck.error
        });
      }

      // Verify Will ownership & Snapshot Hash
      if (will.userId !== auth.uid) {
        return res.status(403).json({
          success: false,
          code: 'ERR_FORBIDDEN_WILL_ACCESS',
          error: 'Will does not belong to authenticated user.'
        });
      }

      const persistedCanonical = canonicalizeWillSnapshot({ ...will, willId, userId: auth.uid });
      const persistedHash = crypto.createHash('sha256').update(persistedCanonical, 'utf8').digest('hex');
      if (persistedHash !== claims.snapshotHash) {
        return res.status(409).json({
          success: false,
          code: 'ERR_STALE_EVALUATION_SNAPSHOT',
          error: 'Persisted Will snapshot differs from evaluated snapshot.'
        });
      }

      // Verify Evaluation Document (ChatGPT Condition B)
      if (evaluation.evaluationId !== cleanEvaluationId ||
          evaluation.userId !== auth.uid ||
          evaluation.willId !== willId) {
        return res.status(403).json({
          success: false,
          code: 'ERR_EVALUATION_OWNER_MISMATCH',
          error: 'Evaluation record does not match authenticated user or target Will.'
        });
      }

      if (evaluation.orderId !== orderId) {
        return res.status(403).json({
          success: false,
          code: 'ERR_EVALUATION_ORDER_MISMATCH',
          error: 'Evaluation record was issued for a different order.'
        });
      }

      if (evaluation.snapshotHash !== claims.snapshotHash || evaluation.snapshotHash !== persistedHash) {
        return res.status(409).json({
          success: false,
          code: 'ERR_EVALUATION_SNAPSHOT_MISMATCH',
          error: 'Evaluation snapshot hash does not match current persisted Will.'
        });
      }

      if (evaluation.canGenerateWill !== true) {
        return res.status(403).json({
          success: false,
          code: 'ERR_EVALUATION_CANNOT_GENERATE',
          error: 'Evaluation indicates Will cannot be generated due to statutory blockers.'
        });
      }

      if (evaluation.isProvisional !== false) {
        return res.status(403).json({
          success: false,
          code: 'ERR_EVALUATION_PROVISIONAL',
          error: 'Provisional evaluations cannot authorize final PDF generation.'
        });
      }

      // Verify Authoritative Jurisdiction Status (Canonical Enums & Parity Zero Synthetic Fallbacks)
      const topLevelJur = (typeof evaluation.jurisdictionStatus === 'string' && evaluation.jurisdictionStatus.trim())
        ? evaluation.jurisdictionStatus.trim()
        : null;
      const nestedJur = (evaluation.jurisdiction && typeof evaluation.jurisdiction.status === 'string' && evaluation.jurisdiction.status.trim())
        ? evaluation.jurisdiction.status.trim()
        : null;
      if (topLevelJur && nestedJur && topLevelJur !== nestedJur) {
        return res.status(403).json({
          success: false,
          code: 'ERR_JURISDICTION_CONTEXT_MISMATCH',
          error: `Evaluation jurisdictionStatus ('${topLevelJur}') disagrees with evaluation.jurisdiction.status ('${nestedJur}').`
        });
      }
      const rawJurisdiction = topLevelJur || nestedJur;
      if (!rawJurisdiction || typeof rawJurisdiction !== 'string' || !rawJurisdiction.trim()) {
        return res.status(403).json({
          success: false,
          code: 'ERR_MISSING_JURISDICTION_STATUS',
          error: 'Authoritative evaluation record lacks verified jurisdictionStatus. Affirmative legal classification is mandatory.'
        });
      }

      const jurisdictionStatus = String(rawJurisdiction).trim();
      if (jurisdictionStatus === 'GOA_STATUS_UNDETERMINED' || jurisdictionStatus === 'LEGAL_REVIEW_REQUIRED') {
        return res.status(403).json({
          success: false,
          code: 'ERR_JURISDICTION_UNDETERMINED',
          error: 'Testator jurisdiction status is undetermined or requires legal review. Certified Will cannot be generated.'
        });
      }

      const isGoaRegime = jurisdictionStatus === 'GOA_APPLICABLE';
      const isNonGoaEnglishRegime = jurisdictionStatus === 'GOA_NOT_APPLICABLE';
      if (!isGoaRegime && !isNonGoaEnglishRegime) {
        return res.status(403).json({
          success: false,
          code: 'ERR_INVALID_JURISDICTION_STATUS',
          error: `Unrecognized or invalid jurisdiction status: '${jurisdictionStatus}'. Canonical 'GOA_APPLICABLE' or 'GOA_NOT_APPLICABLE' is required.`
        });
      }

      // Legal & Product Release Governance Gate (Gate B):
      // Env flags alone never unlock issuance; verify releaseRevocations tombstone, live Firestore releaseApprovals record,
      // signed status === 'ACTIVE', pinned Ed25519 signature, and live pdfEnglish.js SHA-256.
      const { verifyNonGoaReleaseGovernance } = require('./_lib/validation/releaseApprovalValidator.js');
      const effectiveReleaseConfig = testDeps.releaseGovernanceConfig || factoryDeps.releaseGovernanceConfig;
      const roiEffectiveEnv = testDeps.env || process.env;
      const roiRuntimePolicy = (effectiveReleaseConfig && effectiveReleaseConfig.runtimePolicy) || testDeps.runtimePolicy || null;
      const roiDeclEnabled = isRoiSelfDeclarationEnabled({
        env: roiEffectiveEnv,
        runtimePolicy: roiRuntimePolicy
      });

      const usesRoiSelfDeclaration = Boolean(
        evaluation.roiSelfDeclarationUsed === true ||
        (will.personal && will.personal.roiSelfDeclaration && typeof will.personal.roiSelfDeclaration === 'object')
      );
      if (isNonGoaEnglishRegime && usesRoiSelfDeclaration) {
        if (!roiDeclEnabled) {
          return res.status(403).json({
            success: false,
            code: 'ERR_ROI_SELF_DECLARATION_DISABLED',
            error: 'Rest-of-India factual self-declaration is disabled in this environment (Preview only until legal approval).'
          });
        }
        const { validateRoiSelfDeclaration } = await import('../js/legal/roiSelfDeclaration.js');
        const roiCheck = validateRoiSelfDeclaration(will.personal || {}, {
          fullWill: will,
          requireServerStamp: true,
          expectedUid: auth.uid
        });
        if (!roiCheck.valid) {
          return res.status(403).json({
            success: false,
            code: roiCheck.code || 'ERR_ROI_SELF_DECLARATION_INVALID',
            error: roiCheck.reason || 'Rest-of-India factual self-declaration is missing, stale, or invalid.'
          });
        }
      }

      let releaseGateResult = { approved: true, approvalId: null, releaseApprovalHash: null };
      if (isNonGoaEnglishRegime) {
        const evalGate = evaluation.releaseGate && typeof evaluation.releaseGate === 'object' ? evaluation.releaseGate : null;
        releaseGateResult = await verifyNonGoaReleaseGovernance({
          db: effectiveDb,
          env: roiEffectiveEnv,
          runtimeConfig: effectiveReleaseConfig,
          requiredRegime: evaluation.personalLaw && evaluation.personalLaw.regime ? evaluation.personalLaw.regime : null,
          expectedApprovalId: evalGate && evalGate.approvalId ? evalGate.approvalId : null,
          expectedReleaseApprovalHash: evalGate && evalGate.releaseApprovalHash ? evalGate.releaseApprovalHash : null
        });
        if (!releaseGateResult.approved) {
          return res.status(403).json({
            success: false,
            code: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
            reasonCode: releaseGateResult.reasonCode || 'ERR_RELEASE_GOVERNANCE_UNVERIFIED',
            error: releaseGateResult.reason || 'Rest-of-India English server PDF issuance requires verified Legal Counsel and Product Owner release approval.'
          });
        }
      }

      const allocationValidation = validateAssetAllocations(will);
      if (!allocationValidation.ok) {
        return res.status(403).json({
          success: false,
          code: 'ERR_INVALID_ASSET_ALLOCATIONS',
          error: 'Asset allocations must be valid and complete before PDF issuance.'
        });
      }

      // Verify Authoritative Statutory Audit Record (WP4.2-C Zero Synthetic Fallbacks)
      const audit = evaluation.audit;
      if (!audit || typeof audit !== 'object' || !Array.isArray(audit.blockers)) {
        return res.status(403).json({
          success: false,
          code: 'ERR_MISSING_SERVER_AUDIT',
          error: 'Authoritative evaluation record lacks verified statutory blocker audit.'
        });
      }

      if (audit.isExecutionReady !== true || audit.blockers.length > 0) {
        return res.status(403).json({
          success: false,
          code: 'ERR_EVALUATION_CANNOT_GENERATE',
          error: 'Evaluation indicates Will cannot be generated due to statutory blockers.'
        });
      }

      const { validateExecutionReadiness, validateNonGoaExecutionReadiness } = require('./_lib/validation/executionReadinessValidator.js');
      if (isGoaRegime) {
        // Verify Authoritative Inheritance Calculation (WP4.2-C Goa Section 333 path)
        const calculation = evaluation.inheritanceCalculation;
        if (!calculation || typeof calculation !== 'object') {
          return res.status(403).json({
            success: false,
            code: 'ERR_MISSING_AUTHORITATIVE_CALCULATION',
            error: 'Authoritative evaluation record lacks verified inheritance calculation.'
          });
        }

        if (!calculation.status || typeof calculation.status !== 'string' || !calculation.status.trim()) {
          return res.status(403).json({
            success: false,
            code: 'ERR_CALCULATION_STATUS_MISSING',
            error: 'Authoritative calculation must contain an explicit status.'
          });
        }

        if (!calculation.mathematicalStatus || typeof calculation.mathematicalStatus !== 'string' || !calculation.mathematicalStatus.trim()) {
          return res.status(403).json({
            success: false,
            code: 'ERR_CALCULATION_MATHEMATICAL_STATUS_MISSING',
            error: 'Authoritative calculation must contain an explicit mathematicalStatus.'
          });
        }

        if (calculation.status === 'PROVISIONAL_ADVISORY_PENDING_COUNSEL' || calculation.requiresCounselVerification === true) {
          return res.status(403).json({
            success: false,
            code: 'ERR_CALCULATION_REQUIRES_COUNSEL',
            error: 'Inheritance calculation is provisional and requires counsel verification. Cannot generate execution-ready Section 333 Will deed.'
          });
        }

        if (calculation.status === 'INOFFICIOUS_BREACH' || calculation.mathematicalStatus === 'INOFFICIOUS_BREACH') {
          return res.status(403).json({
            success: false,
            code: 'ERR_CALCULATION_INOFFICIOUS_BREACH',
            error: 'Inheritance calculation identifies an inofficious disposition breach.'
          });
        }

        if (calculation.status === 'ESTATE_INSOLVENT' || calculation.mathematicalStatus === 'ESTATE_INSOLVENT') {
          return res.status(403).json({
            success: false,
            code: 'ERR_CALCULATION_ESTATE_INSOLVENT',
            error: 'Estate is insolvent; enforceable debts exceed computation base.'
          });
        }

        if (calculation.status !== 'COMPLIANT' || calculation.mathematicalStatus !== 'COMPLIANT') {
          return res.status(403).json({
            success: false,
            code: 'ERR_CALCULATION_NOT_COMPLIANT',
            error: `Inheritance calculation status is not compliant: status='${calculation.status}', mathematicalStatus='${calculation.mathematicalStatus}'.`
          });
        }

        // Verify Authoritative Execution-Readiness Invariants (WP4.3) against persisted `will`
        const readiness = validateExecutionReadiness(will, calculation, {
          purpose: evaluation.purpose,
          isProvisional: evaluation.isProvisional
        });
        if (!readiness.isValid) {
          return res.status(403).json({
            success: false,
            code: 'ERR_EXECUTION_READINESS_FAILED',
            subCode: readiness.subCode,
            error: readiness.error,
            details: readiness.details
          });
        }
      } else {
        // Verify Rest-of-India English Execution Readiness against persisted `will` & `evaluation.personalLaw`
        const nonGoaReadiness = validateNonGoaExecutionReadiness(will, {
          purpose: evaluation.purpose,
          isProvisional: evaluation.isProvisional,
          jurisdictionStatus,
          personalLaw: evaluation.personalLaw
        });
        if (!nonGoaReadiness.isValid) {
          return res.status(403).json({
            success: false,
            code: 'ERR_EXECUTION_READINESS_FAILED',
            subCode: nonGoaReadiness.subCode,
            error: nonGoaReadiness.error,
            details: nonGoaReadiness.details
          });
        }
      }

      // ── PHASE C: GENERATE PDF IN MEMORY (DO NOT CONSUME JTI YET) ───────────
      // Distributed key-revocation & signature verification for all embedded evidence tickets in persisted Will data
      // Canonical structure may be an enclosing evidence record `{ verificationTicketId, serverVerificationTicket: ticket }`
      // or a direct signed ticket `{ verificationTicketId, serverSignature }`.
      const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
      const uniqueTickets = new Set();
      const visitedNodes = new WeakSet();
      const ticketWalkStack = [will];
      while (ticketWalkStack.length > 0) {
        const node = ticketWalkStack.pop();
        if (!node || typeof node !== 'object' || visitedNodes.has(node)) continue;
        visitedNodes.add(node);

        const hasNestedProp = hasOwn(node, 'serverVerificationTicket');
        const hasTicketIdProp = hasOwn(node, 'verificationTicketId');
        const hasSigProp = hasOwn(node, 'serverSignature');

        if (hasNestedProp) {
          const nestedTicket = node.serverVerificationTicket;
          if (!nestedTicket || typeof nestedTicket !== 'object' || Array.isArray(nestedTicket)) {
            return res.status(403).json({
              success: false,
              code: 'ERR_INVALID_EMBEDDED_EVIDENCE_TICKET',
              error: 'Enclosing evidence record is missing a valid nested serverVerificationTicket.'
            });
          }
          const nestedId = typeof nestedTicket.verificationTicketId === 'string'
            ? nestedTicket.verificationTicketId.trim()
            : '';
          const nestedSig = typeof nestedTicket.serverSignature === 'string'
            ? nestedTicket.serverSignature.trim()
            : '';
          if (!nestedId || !nestedSig) {
            return res.status(403).json({
              success: false,
              code: 'ERR_INVALID_EMBEDDED_EVIDENCE_TICKET',
              error: 'Nested serverVerificationTicket is malformed or missing verificationTicketId/serverSignature.'
            });
          }
          const parentId = hasTicketIdProp && typeof node.verificationTicketId === 'string'
            ? node.verificationTicketId.trim()
            : '';
          if (!parentId || parentId !== nestedId) {
            return res.status(403).json({
              success: false,
              code: 'ERR_EMBEDDED_TICKET_ID_MISMATCH',
              error: 'Enclosing evidence verificationTicketId must be a non-empty string matching nested serverVerificationTicket.verificationTicketId.'
            });
          }
          uniqueTickets.add(nestedTicket);
        } else if (hasTicketIdProp && hasSigProp) {
          uniqueTickets.add(node);
        } else if (
          (hasTicketIdProp && node.verificationTicketId !== null && node.verificationTicketId !== undefined) ||
          (hasSigProp && node.serverSignature !== null && node.serverSignature !== undefined)
        ) {
          return res.status(403).json({
            success: false,
            code: 'ERR_INVALID_EMBEDDED_EVIDENCE_TICKET',
            error: 'Evidence reference carries verificationTicketId or serverSignature without a valid nested serverVerificationTicket.'
          });
        }

        const children = Array.isArray(node) ? node : Object.values(node);
        for (const v of children) {
          if (v && typeof v === 'object') ticketWalkStack.push(v);
        }
      }
      for (const ticket of uniqueTickets) {
        let ticketOk = false;
        try {
          ticketOk = await verifyTicketSignatureDistributed(ticket, { db: effectiveDb });
        } catch (ticketKeyErr) {
          const tMsg = String((ticketKeyErr && ticketKeyErr.message) || '');
          if (tMsg.includes('ERR_KEY_REVOCATION_STORE_UNAVAILABLE')) {
            return res.status(503).json({
              success: false,
              code: 'ERR_KEY_REVOCATION_STORE_UNAVAILABLE',
              error: 'Signing-key revocation store temporarily unavailable.'
            });
          }
          if (tMsg.includes('ERR_SIGNING_KEY_REVOKED')) {
            return res.status(403).json({ success: false, code: 'ERR_SIGNING_KEY_REVOKED', error: tMsg });
          }
          if (tMsg.includes('ERR_KEY_RETIRED_BEFORE_ISSUANCE')) {
            return res.status(403).json({ success: false, code: 'ERR_KEY_RETIRED_BEFORE_ISSUANCE', error: tMsg });
          }
          if (tMsg.includes('ERR_SIGNING_KEY_MISSING')) {
            return res.status(403).json({ success: false, code: 'ERR_SIGNING_KEY_MISSING', error: tMsg });
          }
          if (tMsg.includes('ERR_SIGNING_KEY_UNRECOGNIZED_STATUS')) {
            return res.status(403).json({ success: false, code: 'ERR_SIGNING_KEY_UNRECOGNIZED_STATUS', error: tMsg });
          }
          return res.status(403).json({
            success: false,
            code: 'ERR_TICKET_VERIFICATION_FAILED',
            error: 'Embedded evidence ticket verification failed closed.'
          });
        }
        if (ticketOk !== true) {
          return res.status(403).json({
            success: false,
            code: 'ERR_INVALID_EMBEDDED_EVIDENCE_TICKET',
            error: 'Embedded evidence ticket is malformed or failed distributed signature verification.'
          });
        }
      }

      // ChatGPT Condition A: Wire cryptographic verifiers and establish authoritative server context
      const { setCryptographicTicketVerifier, setCryptographicContextVerifier } = await import('../js/legal/evidenceValidator.js');
      setCryptographicTicketVerifier(verifyTicketSignature);
      setCryptographicContextVerifier(verifyCryptographicContextToken);

      const serverContext = await issueAuthenticatedServerContext({
        auth,
        willId,
        db: effectiveDb,
        snapshotHash: persistedHash,
        purpose: 'LEGAL_EVALUATION',
        jurisdictionStatus,
        version: 3
      });

      const evaluatedWillData = {
        ...will,
        willId,
        userId: auth.uid,
        snapshotHash: persistedHash,
        authoritativeCalculation: evaluation.inheritanceCalculation,
        audit: evaluation.audit,
        authenticatedServerContext: serverContext,
        personal: {
          ...(will.personal || {})
        }
      };

      let doc;
      try {
        if (isGoaRegime) {
          const pdfGeneratorFn = testDeps.generatePdf || (await import('../js/services/pdfGoaSection333.js')).generateGoaSection333PDF;
          doc = await pdfGeneratorFn(evaluatedWillData);
        } else {
          const englishPdfGeneratorFn = testDeps.generateEnglishPdf || testDeps.generatePdf || (await import('../js/services/pdfEnglish.js')).generateEnglishWillPDFDynamic;
          doc = await englishPdfGeneratorFn(evaluatedWillData, {
            ...serverContext,
            authContext: serverContext,
            allowRoiSelfDeclaration: roiDeclEnabled
          });
        }
      } catch (pdfGenErr) {
        console.error(`[PDF Engine Error] requestId=${requestId}, error=${pdfGenErr.message}`);
        // Safe Token Sequence: PDF generation failed in memory. JTI was NOT consumed!
        if (pdfGenErr && typeof pdfGenErr.message === 'string' && (
          pdfGenErr.message.includes('ERR_CANNOT_GENERATE_ENGLISH_WILL') ||
          pdfGenErr.message.includes('ERR_GOA_STATUS_UNDETERMINED')
        )) {
          return res.status(403).json({
            success: false,
            code: pdfGenErr.message.split(':')[0].trim(),
            error: pdfGenErr.message
          });
        }
        return res.status(500).json({
          success: false,
          code: 'ERR_PDF_GENERATION_FAILED',
          error: 'Failed to generate PDF document in memory.'
        });
      }

      // Validate resulting PDF buffer
      let pdfBuffer;
      try {
        const arrayBuf = doc.output('arraybuffer');
        pdfBuffer = Buffer.from(arrayBuf);
      } catch (bufErr) {
        console.error(`[PDF Buffer Conversion Error] requestId=${requestId}, error=${bufErr.message}`);
        return res.status(500).json({
          success: false,
          code: 'ERR_PDF_BUFFER_CONVERSION_FAILED',
          error: 'Failed to convert generated PDF document to binary buffer.'
        });
      }

      if (!pdfBuffer ||
          pdfBuffer.length === 0 ||
          !pdfBuffer.subarray(0, 5).toString('utf8').startsWith('%PDF-') ||
          !pdfBuffer.toString('utf8').includes('%%EOF')) {
        return res.status(500).json({
          success: false,
          code: 'ERR_INVALID_PDF_BUFFER',
          error: 'Generated PDF buffer failed binary format validation.'
        });
      }

      // ── PHASE D: FINAL ATOMIC AUTHORIZATION (FIRESTORE TRANSACTION) ─────────
      // ChatGPT Findings 2, 3, 4:
      // - Finding 2: Re-validate every payment invariant on the freshly read transaction snapshot.
      // - Finding 3: Store audit record at wills/{willId}/audit/{auditId}.
      // - Finding 4: Record authorization and issuance commitment without falsely asserting client delivery.
      const admin = require('firebase-admin');
      const auditCollectionRef = willRef.collection('audit');
      const auditRef = testDeps.auditRef || (testDeps.auditDocId ? auditCollectionRef.doc(testDeps.auditDocId) : auditCollectionRef.doc());

      const approvalRef = isNonGoaEnglishRegime
        ? effectiveDb.collection('releaseApprovals').doc(releaseGateResult.approvalId)
        : null;
      const revocationRef = isNonGoaEnglishRegime
        ? effectiveDb.collection('releaseRevocations').doc(releaseGateResult.approvalId)
        : null;

      const txVersionResult = await effectiveDb.runTransaction(async (transaction) => {
        const txGets = [
          transaction.get(orderRef),
          transaction.get(willRef),
          transaction.get(evalRef),
          transaction.get(issuanceRef)
        ];
        const hasOrdersWhere = typeof effectiveDb.collection('orders').where === 'function';
        const paidOrdersQuery = hasOrdersWhere
          ? effectiveDb.collection('orders').where('uid', '==', auth.uid).where('willId', '==', willId).where('status', '==', 'PAID')
          : null;
        if (approvalRef && revocationRef) {
          txGets.push(transaction.get(approvalRef));
          txGets.push(transaction.get(revocationRef));
        }
        const [txOrderDoc, txWillDoc, txEvalDoc, txIssuanceDoc, txApprovalDoc, txRevocationDoc] = await Promise.all(txGets);
        const txValidOrderRecords = paidOrdersQuery
          ? (await findPaidOrdersForWill(effectiveDb, { uid: auth.uid, willId, tx: transaction })).validOrders
          : [];
        const txAllValidOrders = txValidOrderRecords.map(v => v.order);
        const txAllValidOrderEntries = txValidOrderRecords
          .filter(v => v && v.ref)
          .map(v => ({ orderId: v.orderId, ref: v.ref, data: v.order, paidAtMs: v.paidAtMs }));

        if (!txOrderDoc.exists) throw new Error('ERR_ORDER_NOT_FOUND');
        if (!txWillDoc.exists) throw new Error('ERR_WILL_NOT_FOUND');
        if (!txEvalDoc.exists) throw new Error('ERR_EVALUATION_NOT_FOUND');

        const txOrder = txOrderDoc.data() || {};
        const txWill = txWillDoc.data() || {};
        const txEval = txEvalDoc.data() || {};
        // Re-validate EVERY payment invariant inside the transaction (Finding 2)
        const txPaymentCheck = validateOrderPaymentRecord(txOrder, {
          expectedUid: auth.uid,
          expectedWillId: willId,
          expectedOrderId: orderId
        });
        if (!txPaymentCheck.valid) {
          throw new Error(txPaymentCheck.code);
        }

        if (txWill.userId !== auth.uid) throw new Error('ERR_FORBIDDEN_WILL_ACCESS');
        const txCanonical = canonicalizeWillSnapshot({ ...txWill, willId, userId: auth.uid });
        const txHash = crypto.createHash('sha256').update(txCanonical, 'utf8').digest('hex');
        if (txHash !== claims.snapshotHash || txHash !== persistedHash) {
          throw new Error('ERR_STALE_EVALUATION_SNAPSHOT');
        }

        const txTopJur = (typeof txEval.jurisdictionStatus === 'string' && txEval.jurisdictionStatus.trim())
          ? txEval.jurisdictionStatus.trim()
          : null;
        const txNestedJur = (txEval.jurisdiction && typeof txEval.jurisdiction.status === 'string' && txEval.jurisdiction.status.trim())
          ? txEval.jurisdiction.status.trim()
          : null;
        if (txTopJur && txNestedJur && txTopJur !== txNestedJur) {
          throw new Error('ERR_JURISDICTION_CONTEXT_MISMATCH');
        }
        const txJur = txTopJur || txNestedJur;
        if (txEval.evaluationId !== cleanEvaluationId ||
            txEval.userId !== auth.uid ||
            txEval.willId !== willId ||
            txEval.orderId !== orderId ||
            txEval.snapshotHash !== claims.snapshotHash ||
            txEval.canGenerateWill !== true ||
            txEval.isProvisional !== false ||
            txJur !== jurisdictionStatus) {
          throw new Error('ERR_EVALUATION_OWNER_MISMATCH');
        }
        if (isNonGoaEnglishRegime) {
          const txEvalGate = txEval.releaseGate && typeof txEval.releaseGate === 'object' ? txEval.releaseGate : null;
          const txGateCheck = await verifyNonGoaReleaseGovernance({
            approvalDoc: txApprovalDoc,
            revocationDoc: txRevocationDoc,
            env: process.env,
            runtimeConfig: effectiveReleaseConfig,
            requiredRegime: txEval.personalLaw && txEval.personalLaw.regime ? txEval.personalLaw.regime : null,
            expectedApprovalId: (txEvalGate && txEvalGate.approvalId) || releaseGateResult.approvalId,
            expectedReleaseApprovalHash: (txEvalGate && txEvalGate.releaseApprovalHash) || releaseGateResult.releaseApprovalHash
          });
          if (!txGateCheck.approved) {
            throw new Error('ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
          }
        }
        if (!txEval.audit || typeof txEval.audit !== 'object' || !Array.isArray(txEval.audit.blockers) ||
            txEval.audit.isExecutionReady !== true || txEval.audit.blockers.length > 0) {
          throw new Error('ERR_EVALUATION_CANNOT_GENERATE');
        }

        const txAllocationValidation = validateAssetAllocations(txWill);
        if (!txAllocationValidation.ok) throw new Error('ERR_INVALID_ASSET_ALLOCATIONS');

        const txReadiness = isGoaRegime
          ? validateExecutionReadiness(txWill, txEval.inheritanceCalculation, {
              purpose: txEval.purpose,
              isProvisional: txEval.isProvisional
            })
          : validateNonGoaExecutionReadiness(txWill, {
              purpose: txEval.purpose,
              isProvisional: txEval.isProvisional,
              jurisdictionStatus: txJur,
              personalLaw: txEval.personalLaw
            });
        if (!txReadiness.isValid) throw new Error('ERR_EXECUTION_READINESS_FAILED');

        if (txIssuanceDoc.exists) {
          throw new Error('ERR_TOKEN_ALREADY_CONSUMED');
        }

        const serverTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
          ? admin.firestore.FieldValue.serverTimestamp()
          : Date.now();

        // Finding 4: Accurately record authorization and issuance commitment without claiming client delivery
        const issuanceRecord = {
          jti: claims.jti,
          userId: auth.uid,
          willId,
          orderId,
          evaluationId: cleanEvaluationId,
          snapshotHash: claims.snapshotHash,
          jurisdictionStatus,
          ...(isNonGoaEnglishRegime ? {
            releaseApprovalId: releaseGateResult.approvalId,
            releaseApprovalHash: releaseGateResult.releaseApprovalHash
          } : {}),
          status: 'PDF_AUTHORIZED_AND_ISSUED',
          authorizedAt: serverTimestamp,
          consumedAt: serverTimestamp
        };

        const auditRecord = {
          event: 'Backend PDF Authorized and Issued',
          action: 'PDF_AUTHORIZED_AND_ISSUED',
          orderId,
          willId,
          evaluationId: cleanEvaluationId,
          jti: claims.jti,
          uid: auth.uid,
          requestId,
          status: 'SUCCESS',
          deliveryStatus: 'PENDING_STREAM',
          timestamp: serverTimestamp
        };

        // Atomic version-limit check & recorder (runs AFTER PDF bytes verified in Phase C;
        // re-downloads of ANY hash issued on ANY valid PAID order for this Will and
        // date/place-only edits sharing the same versionKey are free).
        const versionKey = crypto
          .createHash('sha256')
          .update(canonicalizeVersionLimitKey({ ...txWill, willId, userId: auth.uid }), 'utf8')
          .digest('hex');
        const versionResult = await checkAndRecordVersionIssuanceInTx({
          tx: transaction,
          orderRef,
          orderData: txOrder,
          allValidOrdersForWill: txAllValidOrders.length > 0 ? txAllValidOrders : [txOrder],
          allValidOrderEntries: txAllValidOrderEntries,
          snapshotHash: claims.snapshotHash,
          versionKey
        });

        // Strict create-only semantics — fails closed if record already exists
        transaction.create(issuanceRef, issuanceRecord);
        transaction.create(auditRef, auditRecord);
        return versionResult;
      });

      // ── PHASE E: STREAM BINARY PDF BUFFER ───────────────────────────────────
      const safeTestatorName = (will.personal?.fullName || 'Draft')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = isGoaRegime
        ? `SmartWill_${safeTestatorName}_Goa_Section333_Open_Will.pdf`
        : `SmartWill_${safeTestatorName}_EN.pdf`;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', pdfBuffer.length);
      res.setHeader('X-Snapshot-Hash', claims.snapshotHash);
      res.setHeader('X-Evaluation-Id', cleanEvaluationId);
      res.setHeader('X-Issuance-JTI', claims.jti);
      if (txVersionResult && txVersionResult.allowance) {
        const a = txVersionResult.allowance;
        const isUnlimited = a.unlimited === true;
        res.setHeader('X-Version-Allowance', JSON.stringify({
          used: Number(a.used || 0),
          unlimited: isUnlimited,
          legacyUnlimitedEdits: isUnlimited,
          totalAllowed: isUnlimited ? null : Number(a.totalAllowed || 0),
          remaining: isUnlimited ? null : Number(a.remaining || 0),
          isRedownload: Boolean(txVersionResult.isRedownload),
          isDatePlaceOnlyChange: Boolean(txVersionResult.isDatePlaceOnlyChange)
        }));
      }

      if (typeof res.send === 'function') {
        return res.status(200).send(pdfBuffer);
      }
      res.status(200);
      return res.end(pdfBuffer);

    } catch (err) {
      const knownErrors = new Set([
        'ERR_ORDER_NOT_FOUND', 'ERR_WILL_NOT_FOUND', 'ERR_ORDER_OWNER_MISMATCH',
        'ERR_PAYMENT_NOT_VERIFIED', 'ERR_ORDER_WILL_MISMATCH', 'ERR_FORBIDDEN_WILL_ACCESS',
        'ERR_STALE_EVALUATION_SNAPSHOT', 'ERR_UNBOUND_LEGACY_ORDER',
        'ERR_EVALUATION_NOT_FOUND', 'ERR_EVALUATION_OWNER_MISMATCH', 'ERR_EVALUATION_SNAPSHOT_MISMATCH',
        'ERR_EVALUATION_CANNOT_GENERATE', 'ERR_EVALUATION_PROVISIONAL', 'ERR_EVALUATION_ORDER_MISMATCH',
        'ERR_TOKEN_ALREADY_CONSUMED', 'ERR_INVALID_ASSET_ALLOCATIONS', 'ERR_JURISDICTION_CONTEXT_MISMATCH',
        'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED', 'ERR_EXECUTION_READINESS_FAILED', 'ERR_VERSION_LIMIT_REACHED'
      ]);

      const code = knownErrors.has(err.message) ? err.message : 'ERR_PDF_ISSUANCE_FAILED';
      const status = (code === 'ERR_STALE_EVALUATION_SNAPSHOT' ||
                      code === 'ERR_EVALUATION_SNAPSHOT_MISMATCH' ||
                      code === 'ERR_TOKEN_ALREADY_CONSUMED') ? 409
        : (code === 'ERR_PDF_ISSUANCE_FAILED' ? 500
          : (code === 'ERR_WILL_NOT_FOUND' || code === 'ERR_EVALUATION_NOT_FOUND' ? 404 : 403));

      console.error(`[Generate PDF Error] requestId=${requestId}, uid=${auth.uid}, code=${code}, message=${err.message}`);
      return res.status(status).json({
        success: false,
        code,
        ...(err && err.versionAllowance ? { versionAllowance: err.versionAllowance } : {}),
        error: code === 'ERR_VERSION_LIMIT_REACHED'
          ? 'All changed Will versions on this order have been used. Re-downloads of existing versions remain free.'
          : 'PDF generation and authorization failed.'
      });
    }
  };
}

const defaultHandler = createGeneratePdfHandler();
defaultHandler.createGeneratePdfHandler = createGeneratePdfHandler;
defaultHandler.validateOrderPaymentRecord = validateOrderPaymentRecord;
defaultHandler.isValidPaymentTimestamp = isValidPaymentTimestamp;
module.exports = defaultHandler;
