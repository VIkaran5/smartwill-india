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
  issueAuthenticatedServerContext,
  verifyTicketSignature
} = require('../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot } = require('../functions/willSnapshotSerializer.cjs');
const crypto = require('crypto');
const { validateAssetAllocations } = require('./_lib/validation/assetAllocationValidator.cjs');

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

      // Cryptographically verify signed issuance token
      let claims;
      try {
        claims = verifyCryptographicContextToken(token, 'PDF_ISSUANCE');
      } catch (tokenError) {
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

      const allocationValidation = validateAssetAllocations(will);
      if (!allocationValidation.ok) {
        return res.status(403).json({
          success: false,
          code: 'ERR_INVALID_ASSET_ALLOCATIONS',
          error: 'Asset allocations must be valid and complete before PDF issuance.'
        });
      }

      // ── PHASE C: GENERATE PDF IN MEMORY (DO NOT CONSUME JTI YET) ───────────
      // ChatGPT Condition A: Wire cryptographic verifiers and establish authoritative server context
      const { setCryptographicTicketVerifier, setCryptographicContextVerifier } = await import('../js/legal/evidenceValidator.js');
      setCryptographicTicketVerifier(verifyTicketSignature);
      setCryptographicContextVerifier(verifyCryptographicContextToken);

      const serverContext = await issueAuthenticatedServerContext({
        auth,
        willId,
        db: effectiveDb,
        snapshotHash: persistedHash,
        purpose: 'LEGAL_EVALUATION'
      });

      const evaluatedWillData = {
        ...will,
        willId,
        userId: auth.uid,
        snapshotHash: persistedHash,
        authoritativeCalculation: evaluation.inheritanceCalculation || null,
        authenticatedServerContext: serverContext,
        personal: {
          ...(will.personal || {}),
          authenticatedServerContext: serverContext
        }
      };

      let doc;
      try {
        const pdfGeneratorFn = testDeps.generatePdf || (await import('../js/services/pdfGoaSection333.js')).generateGoaSection333PDF;
        doc = await pdfGeneratorFn(evaluatedWillData);
      } catch (pdfGenErr) {
        console.error(`[PDF Engine Error] requestId=${requestId}, error=${pdfGenErr.message}`);
        // Safe Token Sequence: PDF generation failed in memory. JTI was NOT consumed!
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

      await effectiveDb.runTransaction(async (transaction) => {
        const [txOrderDoc, txWillDoc, txEvalDoc, txIssuanceDoc] = await Promise.all([
          transaction.get(orderRef),
          transaction.get(willRef),
          transaction.get(evalRef),
          transaction.get(issuanceRef)
        ]);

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

        if (txEval.evaluationId !== cleanEvaluationId ||
            txEval.userId !== auth.uid ||
            txEval.willId !== willId ||
            txEval.orderId !== orderId ||
            txEval.snapshotHash !== claims.snapshotHash ||
            txEval.canGenerateWill !== true ||
            txEval.isProvisional !== false) {
          throw new Error('ERR_EVALUATION_OWNER_MISMATCH');
        }

        const txAllocationValidation = validateAssetAllocations(txWill);
        if (!txAllocationValidation.ok) throw new Error('ERR_INVALID_ASSET_ALLOCATIONS');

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

        // Strict create-only semantics — fails closed if record already exists
        transaction.create(issuanceRef, issuanceRecord);
        transaction.create(auditRef, auditRecord);
      });

      // ── PHASE E: STREAM BINARY PDF BUFFER ───────────────────────────────────
      const safeTestatorName = (will.personal?.fullName || 'Draft')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `SmartWill_${safeTestatorName}_Goa_Section333_Open_Will.pdf`;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', pdfBuffer.length);
      res.setHeader('X-Snapshot-Hash', claims.snapshotHash);
      res.setHeader('X-Evaluation-Id', cleanEvaluationId);
      res.setHeader('X-Issuance-JTI', claims.jti);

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
        'ERR_TOKEN_ALREADY_CONSUMED', 'ERR_INVALID_ASSET_ALLOCATIONS'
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
        error: 'PDF generation and authorization failed.'
      });
    }
  };
}

const defaultHandler = createGeneratePdfHandler();
defaultHandler.createGeneratePdfHandler = createGeneratePdfHandler;
defaultHandler.validateOrderPaymentRecord = validateOrderPaymentRecord;
defaultHandler.isValidPaymentTimestamp = isValidPaymentTimestamp;
module.exports = defaultHandler;
