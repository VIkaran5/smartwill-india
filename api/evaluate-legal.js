/**
 * SmartWill India — Production Backend Legal Evaluation Endpoint (Vercel Serverless Function)
 *
 * Authoritative production endpoint that performs backend legal evaluation for Wills.
 * Authenticates the user via Firebase ID token, verifies Firestore Will ownership,
 * binds an authoritative cryptographic server-context token (purpose: LEGAL_EVALUATION),
 * and executes authoritative legal engines (Goa Section 1(4) classification,
 * personal law regime routing, and pre-flight statutory blocker audit).
 *
 * POST /api/evaluate-legal
 * Headers:
 *   Authorization: Bearer <Firebase_ID_Token>
 *   Content-Type: application/json
 *
 * Body:
 *   {
 *     "willId": "will-123",
 *     "willData": { ... },                // Optional draft updates
 *     "legalEvaluationContext": { ... }   // Optional pre-issued context token
 *   }
 *
 * Version: 2.1.5 (Revision 14.1 Forensic Standard)
 */

const crypto = require('crypto');
const { db: defaultDb } = require('./_lib/firebase');
const { handleCORS, enforcePost, verifyAuth: defaultVerifyAuth, checkRateLimit } = require('./_lib/middleware');
const {
  verifyTicketSignature,
  verifyCryptographicContextToken,
  issueAuthenticatedServerContext,
  issueLegalEvaluationToken,
  issuePdfIssuanceToken
} = require('../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot } = require('../functions/willSnapshotSerializer.cjs');
const { validateWillDataPayload } = require('./_lib/validation/willDataSchema');
const { validateAssetAllocations } = require('./_lib/validation/assetAllocationValidator.cjs');

/**
 * Strict allowlist of client-editable fields (Rule 1 & Final 8 Finding 4)
 * Server-controlled fields (userId, willId, tickets, attestations) are immutable.
 */
const EDITABLE_WILL_FIELDS = [
  'personal',
  'familyStructure',
  'matrimonial',
  'assetInventoryDeclaration',
  'assets',
  'debts',
  'hasNoEnforceableDebtsDeclared',
  'lifetimeGifts',
  'hasNoLifetimeGiftsDeclared',
  'collations',
  'hasNoCollationsDeclared',
  'beneficiaries',
  'residuary',
  'executor',
  'witnesses',
  'currentStep',
  'schemaVersion',
  'notes'
];

function sanitizeWillData(data = {}) {
  const sanitized = {};
  for (const field of EDITABLE_WILL_FIELDS) {
    if (data && data[field] !== undefined) {
      sanitized[field] = data[field];
    }
  }
  return sanitized;
}

function validateCompleteWillData(data) {
  const validationPayload = {
    ...data,
    beneficiaries: Array.isArray(data && data.beneficiaries) ? data.beneficiaries : [],
    collations: Array.isArray(data && data.collations) ? data.collations : [],
    familyStructure: {
      ...((data && data.familyStructure && typeof data.familyStructure === 'object') ? data.familyStructure : {}),
      children: Array.isArray(data && data.familyStructure && data.familyStructure.children)
        ? data.familyStructure.children
        : []
    }
  };
  return validateWillDataPayload(validationPayload);
}

/**
 * Factory for creating a legal evaluation handler with isolated dependencies for testing.
 * @param {Object} [deps]
 * @param {Object} [deps.db]
 * @param {Function} [deps.verifyAuth]
 * @returns {Function} Express/Vercel request handler
 */
function createEvaluateLegalHandler({
  db = defaultDb,
  verifyAuth = defaultVerifyAuth,
  releaseGovernanceConfig = undefined
} = {}) {
  return async function handler(req, res, testDeps = {}) {
    const effectiveDb = testDeps.db || db;
    const effectiveVerifyAuth = testDeps.verifyAuth || (testDeps.auth ? async () => testDeps.auth : verifyAuth);
    const effectiveReleaseConfig = testDeps.releaseGovernanceConfig || releaseGovernanceConfig;

    // 1. CORS Preflight
    if (handleCORS(req, res)) return res.status(200).end();

    // 2. Enforce POST Method
    if (enforcePost(req, res)) return;

    // 3. Authenticate User via Firebase ID Token
    const auth = await effectiveVerifyAuth(req, res);
    if (!auth || !auth.uid) return;

    // 4. Rate Limiting (60 requests per minute per authenticated user)
    if (checkRateLimit(req, res, {
      windowMs: 60000,
      max: 60,
      keyPrefix: 'evaluate-legal',
      identifier: auth.uid,
      message: 'Too many legal evaluation requests. Please wait.'
    })) return;

    try {
      const { willId, orderId, saveBeforeEvaluate, legalEvaluationContext: inputLegalEvaluationContext, purpose: requestedPurpose } = req.body || {};
      let callerWillData = req.body ? req.body.willData : undefined;
      const clientProvidedWillData = Boolean(callerWillData && typeof callerWillData === 'object' &&
        !Array.isArray(callerWillData) && Object.keys(callerWillData).length > 0);
      const cleanOrderId = typeof orderId === 'string' && orderId.trim() ? orderId.trim() : null;
      const cleanWillId = (willId || '').trim();

      if (cleanOrderId && !/^[A-Za-z0-9_-]{1,128}$/.test(cleanOrderId)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request: malformed orderId.',
          blockerCode: 'ERR_MALFORMED_ORDER_ID'
        });
      }

      if (!cleanWillId) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request: willId is mandatory.',
          blockerCode: 'ERR_WILL_ID_REQUIRED'
        });
      }

      if (cleanWillId.includes('/') || cleanWillId.includes('\\') || cleanWillId.includes('..')) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request: malformed willId.',
          blockerCode: 'ERR_MALFORMED_WILL_ID'
        });
      }

      // Validate every client-supplied will payload before it can be persisted or evaluated.
      if (callerWillData !== undefined && callerWillData !== null) {
        if (typeof callerWillData !== 'object' || Array.isArray(callerWillData)) {
          return res.status(400).json({
            success: false,
            error: 'Invalid request: willData must be an object.',
            blockerCode: 'ERR_INVALID_WILL_DATA'
          });
        }
        try {
          callerWillData = validateWillDataPayload(callerWillData, { applyDefaults: false });
        } catch (validationError) {
          return res.status(400).json({
            success: false,
            error: 'Invalid willData payload.',
            blockerCode: validationError.message && validationError.message.startsWith('ERR_')
              ? validationError.message.split(':')[0]
              : 'ERR_INVALID_WILL_DATA',
            details: validationError.issues
              ? validationError.issues.map(issue => ({ path: issue.path, message: issue.message }))
              : undefined
          });
        }
      }

      // 5. Require Firestore to be available (Fail closed)
      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
        return res.status(500).json({
          success: false,
          error: 'Firestore database is unavailable.',
          blockerCode: 'ERR_DB_UNAVAILABLE'
        });
      }

      // 6. Firestore Will Ownership Verification & Canonical Record Resolution (Final 8 Finding 2 & 4)
      const hasClientData = clientProvidedWillData;
      let willDoc;
      try {
        willDoc = await effectiveDb.collection('wills').doc(cleanWillId).get();
      } catch (dbErr) {
        console.error('[Firestore Will Lookup Error]', dbErr.message);
        return res.status(500).json({
          success: false,
          error: `Failed to lookup Will document: ${dbErr.message}`,
          blockerCode: 'ERR_DB_LOOKUP_FAILED'
        });
      }

      let persistedWill = null;
      if (willDoc && willDoc.exists) {
        persistedWill = willDoc.data() || {};
        if (persistedWill.userId !== auth.uid) {
          return res.status(403).json({
            success: false,
            error: `Will '${cleanWillId}' belongs to user '${persistedWill.userId}', not authenticated caller '${auth.uid}'. Access denied.`,
            blockerCode: 'ERR_FORBIDDEN_WILL_ACCESS'
          });
        }
      } else {
        // Document does not exist in wills/{cleanWillId} yet.
        // Check if user has an existing canonical wizard draft under users/{auth.uid}/drafts/latest
        let userDraftDoc = null;
        try {
          if (typeof effectiveDb.collection === 'function') {
            const usersCol = effectiveDb.collection('users');
            if (usersCol && typeof usersCol.doc === 'function') {
              const uDoc = usersCol.doc(auth.uid);
              if (uDoc && typeof uDoc.collection === 'function') {
                const draftsCol = uDoc.collection('drafts');
                if (draftsCol && typeof draftsCol.doc === 'function') {
                  userDraftDoc = await draftsCol.doc('latest').get();
                }
              }
            }
          }
        } catch (e) {
          // Soft ignore lookup error on user draft
        }

        const existingDraft = (userDraftDoc && userDraftDoc.exists) ? (userDraftDoc.data() || {}) : null;
        const sourceData = hasClientData ? callerWillData : existingDraft;

        if (!sourceData) {
          return res.status(404).json({
            success: false,
            error: `Will '${cleanWillId}' was not found in database, and no cloud draft exists under users/${auth.uid}/drafts/latest.`,
            blockerCode: 'ERR_WILL_NOT_FOUND'
          });
        }

        // Initialize canonical server-controlled wills/{cleanWillId} document bound to auth.uid
        const sanitizedInit = sanitizeWillData(sourceData);
        try {
          validateCompleteWillData(sanitizedInit);
        } catch (validationError) {
          return res.status(400).json({
            success: false,
            error: 'Will draft failed schema validation.',
            blockerCode: 'ERR_INVALID_WILL_DATA',
            details: validationError.issues ? validationError.issues.map(issue => ({ path: issue.path, message: issue.message })) : undefined
          });
        }
        persistedWill = {
          ...sanitizedInit,
          userId: auth.uid,
          willId: cleanWillId,
          sourceDraftPath: existingDraft ? `users/${auth.uid}/drafts/latest` : null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        await effectiveDb.collection('wills').doc(cleanWillId).set(persistedWill);
      }

      // 7. Saved-Data Integrity vs Provisional Overrides (Rule 8 / Final 8 Finding 3 & 4)
      let isProvisional = false;
      let provisionalNotice = null;

      if (hasClientData) {
        if (saveBeforeEvaluate === true) {
          // Persist latest draft data before authoritative evaluation using EDITABLE_WILL_FIELDS allowlist
          const sanitizedUpdates = sanitizeWillData(callerWillData);

          const updatedRecord = {
            ...persistedWill,
            ...sanitizedUpdates,
            userId: auth.uid, // Immutable ownership
            willId: cleanWillId,
            updatedAt: new Date().toISOString()
          };

          try {
            validateCompleteWillData(updatedRecord);
          } catch (validationError) {
            return res.status(400).json({
              success: false,
              error: 'Will draft failed schema validation.',
              blockerCode: 'ERR_INVALID_WILL_DATA',
              details: validationError.issues ? validationError.issues.map(issue => ({ path: issue.path, message: issue.message })) : undefined
            });
          }

          await effectiveDb.collection('wills').doc(cleanWillId).set(updatedRecord, { merge: true });

          // Also mirror to users/{auth.uid}/drafts/latest for CloudSync consistency
          try {
            const usersCol = effectiveDb.collection('users');
            if (usersCol && typeof usersCol.doc === 'function') {
              const uDoc = usersCol.doc(auth.uid);
              if (uDoc && typeof uDoc.collection === 'function') {
                const draftsCol = uDoc.collection('drafts');
                if (draftsCol && typeof draftsCol.doc === 'function') {
                  await draftsCol.doc('latest').set(updatedRecord, { merge: true });
                }
              }
            }
          } catch (syncErr) {
            // Non-fatal if users collection is not mocked
          }

          const refreshedDoc = await effectiveDb.collection('wills').doc(cleanWillId).get();
          persistedWill = refreshedDoc.data() || updatedRecord;
          isProvisional = false;
        } else {
          // Unsaved client modifications evaluated as draft preview only
          isProvisional = true;
          provisionalNotice = 'Draft preview evaluation only. Unsaved client modifications detected. Document generation requires saved Firestore record.';
        }
      }

      if (requestedPurpose === 'DRAFT_PREVIEW') {
        isProvisional = true;
        provisionalNotice = provisionalNotice || 'Draft preview evaluation only. Document generation requires an authoritative evaluation.';
      }

      // 8. Authoritative Server Context Token Binding
      let activeContext;
      if (inputLegalEvaluationContext !== undefined && inputLegalEvaluationContext !== null) {
        let verifiedClaims;
        try {
          verifiedClaims = verifyCryptographicContextToken(inputLegalEvaluationContext, 'LEGAL_EVALUATION');
        } catch (ctxErr) {
          return res.status(403).json({
            success: false,
            error: `Server context token verification failed: ${ctxErr.message}`,
            blockerCode: ctxErr.message.includes('ERR_') ? ctxErr.message.split(':')[0].trim() : 'ERR_UNAUTHENTICATED_SERVER_CONTEXT'
          });
        }
        if (verifiedClaims.userId !== auth.uid || verifiedClaims.willId !== cleanWillId) {
          return res.status(403).json({
            success: false,
            error: 'Server context token does not match authenticated user or target will.',
            blockerCode: 'ERR_CROSS_USER_SERVER_CONTEXT'
          });
        }
        activeContext = inputLegalEvaluationContext;
      } else {
        // Automatically issue authoritative context for authenticated session
        activeContext = await issueAuthenticatedServerContext({
          auth,
          willId: cleanWillId,
          db: effectiveDb,
          purpose: 'LEGAL_EVALUATION'
        });
      }

      // 9. Dynamically import ESM legal engines with backend cryptographic verifiers wired
      const { setCryptographicTicketVerifier, setCryptographicContextVerifier } = await import('../js/legal/evidenceValidator.js');
      setCryptographicTicketVerifier(verifyTicketSignature);
      setCryptographicContextVerifier(verifyCryptographicContextToken);

      const { classifyGoaJurisdiction } = await import('../js/legal/goaJurisdiction.js');
      const { resolvePersonalLawRegime } = await import('../js/legal/personalLawRouter.js');
      const { runPreFlightLegalBlockerAudit } = await import('../js/legal/legalBlockers.js');
      const { calculateGoaInheritance, CALCULATION_STATUS } = await import('../js/legal/inheritanceCalculator.js');
      const { validateExecutionReadiness, validateNonGoaExecutionReadiness } = require('./_lib/validation/executionReadinessValidator.js');
      const { verifyNonGoaReleaseGovernance } = require('./_lib/validation/releaseApprovalValidator.js');

      // 10. Construct evaluation inputs
      const clientData = hasClientData ? callerWillData : {};
      const effectiveWillData = isProvisional ? {
        ...persistedWill,
        ...clientData,
        userId: auth.uid,
        willId: cleanWillId,
        authenticatedServerContext: activeContext
      } : {
        ...persistedWill,
        userId: auth.uid,
        willId: cleanWillId,
        authenticatedServerContext: activeContext
      };

      try {
        validateCompleteWillData(effectiveWillData);
      } catch (validationError) {
        return res.status(422).json({
          success: false,
          error: 'Persisted Will data failed schema validation.',
          blockerCode: 'ERR_INVALID_PERSISTED_WILL_DATA',
          details: validationError.issues ? validationError.issues.map(issue => ({ path: issue.path, message: issue.message })) : undefined
        });
      }

      const effectivePersonalData = {
        ...(persistedWill.personal || {}),
        ...(isProvisional ? (clientData.personal || {}) : {}),
        authenticatedServerContext: activeContext
      };
      const assetAllocationValidation = validateAssetAllocations(effectiveWillData);

      // 11. Execute Authoritative Backend Legal Evaluations
      const jurisdiction = classifyGoaJurisdiction(effectivePersonalData, activeContext);
      const personalLaw = resolvePersonalLawRegime(effectiveWillData, activeContext);
      const audit = runPreFlightLegalBlockerAudit(effectiveWillData, activeContext);
      const isGoaInheritance = jurisdiction.status === 'GOA_APPLICABLE';
      const inheritanceCalculation = isGoaInheritance
        ? calculateGoaInheritance(effectiveWillData)
        : null;

      // 12. Compute Cryptographic Snapshot Hash of Evaluated Record (Final 8 Finding 3)
      // Canonical statutory snapshot: excludes transient server context while preserving
      // exact legal strings and testator-supplied array order.
      const snapshotString = canonicalizeWillSnapshot({
        ...effectiveWillData,
        personal: effectivePersonalData,
        willId: cleanWillId,
        userId: auth.uid
      });
      const snapshotHash = crypto.createHash('sha256').update(snapshotString, 'utf8').digest('hex');

      // Issue authoritative Version 3 context token bound to snapshotHash and jurisdiction.status
      const legalEvaluationContext = await issueLegalEvaluationToken({
        auth,
        willId: cleanWillId,
        db: effectiveDb,
        snapshotHash,
        jurisdictionStatus: jurisdiction.status
      });

      // 13. Fail-Closed Will Generation Authorization (Final 7 Finding 1 & Final 8 Finding 3)
      // canGenerateWill is true ONLY when:
      // - Evaluation is authoritative (not provisional draft preview)
      // - Jurisdiction explicitly permits will generation
      // - Personal law regime does not require manual advocate review
      // - Personal law has zero blockers
      // - Pre-flight audit confirms execution readiness
      // - Audit blockers array is strictly empty
      const collationRecords = Array.isArray(effectiveWillData.collations)
        ? effectiveWillData.collations
        : [];
      const collationDeclarationIncomplete = collationRecords.length === 0 &&
        effectiveWillData.hasNoCollationsDeclared !== true;
      const effectiveAuditBlockers = Array.isArray(audit.blockers) ? [...audit.blockers] : [];
      const effectiveAuditWarnings = Array.isArray(audit.warnings) ? [...audit.warnings] : [];
      if (!assetAllocationValidation.ok) {
        effectiveAuditBlockers.push({
          code: assetAllocationValidation.code,
          message: assetAllocationValidation.message,
          preventsGeneration: true,
          ...(assetAllocationValidation.meta ? { meta: assetAllocationValidation.meta } : {})
        });
      }
      if (inheritanceCalculation && Array.isArray(inheritanceCalculation.warnings)) {
        effectiveAuditWarnings.push(...inheritanceCalculation.warnings);
      }
      if (collationDeclarationIncomplete && !effectiveAuditBlockers.some(blocker =>
        (typeof blocker === 'string' ? blocker : blocker && blocker.code) === 'ERR_INCOMPLETE_COLLATION_DECLARATION')) {
        effectiveAuditBlockers.push({
          code: 'ERR_INCOMPLETE_COLLATION_DECLARATION',
          message: 'Declare that there are no collation advancements or provide the collation records.',
          preventsGeneration: true
        });
      }

      const inheritanceRequiresCounsel = Boolean(
        inheritanceCalculation && (
          inheritanceCalculation.requiresCounselVerification === true ||
          inheritanceCalculation.status === CALCULATION_STATUS.PROVISIONAL_ADVISORY_PENDING_COUNSEL
        )
      );
      if (inheritanceRequiresCounsel) {
        effectiveAuditBlockers.push({
          code: 'ERR_INHERITANCE_COUNSEL_REVIEW_REQUIRED',
          message: 'Inheritance arithmetic is provisional. Qualified Goa succession-law counsel must verify the unresolved statutory assumptions before Will generation.',
          preventsGeneration: true
        });
      }

      if (inheritanceCalculation && inheritanceCalculation.mathematicalStatus === CALCULATION_STATUS.INOFFICIOUS_BREACH &&
          !effectiveAuditBlockers.some(blocker => blocker && blocker.code === 'ERR_LEGITIME_BREACH')) {
        effectiveAuditBlockers.push({
          code: 'ERR_LEGITIME_BREACH',
          message: 'The provisional inheritance arithmetic identifies an inofficious disposition; review the calculation and reduction schedule.',
          preventsGeneration: true
        });
      }

      // Authoritative Execution-Readiness Preflight Check (WP4.3 Goa & Stage 4.2C Option A Non-Goa)
      const effectivePurpose = requestedPurpose || (activeContext && activeContext.claims && activeContext.claims.purpose) || (activeContext && activeContext.purpose);
      const isNonGoaRegime = jurisdiction.status === 'GOA_NOT_APPLICABLE';
      const releaseGateResult = isNonGoaRegime
        ? await verifyNonGoaReleaseGovernance({
            db: effectiveDb,
            env: process.env,
            runtimeConfig: effectiveReleaseConfig,
            requiredRegime: personalLaw && personalLaw.regime ? personalLaw.regime : null
          })
        : { approved: true, code: null, reasonCode: null };
      const isNonGoaReleaseApproved = releaseGateResult.approved === true;
      const executionReadiness = isGoaInheritance
        ? validateExecutionReadiness(effectiveWillData, inheritanceCalculation, {
            purpose: effectivePurpose,
            isProvisional
          })
        : isNonGoaRegime
          ? validateNonGoaExecutionReadiness(effectiveWillData, {
              purpose: effectivePurpose,
              isProvisional,
              jurisdictionStatus: jurisdiction.status,
              personalLaw
            })
          : {
              isValid: false,
              code: 'ERR_EXECUTION_READINESS_FAILED',
              subCode: 'ERR_JURISDICTION_NOT_RESOLVED',
              error: `Execution readiness cannot pass with non-final jurisdiction status '${jurisdiction.status}'.`,
              details: []
            };
      if (!executionReadiness.isValid) {
        effectiveAuditBlockers.push({
          code: executionReadiness.subCode || executionReadiness.code,
          message: executionReadiness.error,
          preventsGeneration: true,
          details: executionReadiness.details
        });
      }
      if (!isGoaInheritance && !isNonGoaRegime) {
        // Preserve WP4.3 Goa/MVP readiness blockers (e.g. collations/gifts/witnesses) even before jurisdiction is finalized.
        const preflightReadiness = validateExecutionReadiness(effectiveWillData, inheritanceCalculation, {
          purpose: effectivePurpose,
          isProvisional
        });
        if (!preflightReadiness.isValid) {
          const preflightCode = preflightReadiness.subCode || preflightReadiness.code;
          if (!effectiveAuditBlockers.some(b => b && b.code === preflightCode)) {
            effectiveAuditBlockers.push({
              code: preflightCode,
              message: preflightReadiness.error,
              preventsGeneration: true,
              details: preflightReadiness.details
            });
          }
        }
      }

      const canGenerateWill = Boolean(
        isProvisional !== true &&
        assetAllocationValidation.ok === true &&
        collationDeclarationIncomplete !== true &&
        inheritanceRequiresCounsel !== true &&
        (!inheritanceCalculation || inheritanceCalculation.status !== CALCULATION_STATUS.INCOMPLETE) &&
        jurisdiction.canGenerateWill === true &&
        personalLaw.requiresLegalReview !== true &&
        (!personalLaw.blockers || personalLaw.blockers.length === 0) &&
        audit.isExecutionReady === true &&
        Array.isArray(audit.blockers) &&
        effectiveAuditBlockers.length === 0
      );

      // A V2 PDF token is issued only for the exact server-persisted, verified PAID order.
      // The final /api/verify-download transaction repeats these checks before authorization.
      let isVerifiedPaidOrderForWill = false;
      if (canGenerateWill === true && cleanOrderId) {
        try {
          const orderDoc = await effectiveDb.collection('orders').doc(cleanOrderId).get();
          const order = orderDoc && orderDoc.exists ? (orderDoc.data() || {}) : null;
          const expectedAmount = Number(order && order.expectedAmount);
          isVerifiedPaidOrderForWill = Boolean(
            order &&
            order.uid === auth.uid &&
            order.willId === cleanWillId &&
            order.status === 'PAID' &&
            order.currency === 'INR' &&
            Number.isFinite(expectedAmount) && expectedAmount >= 0 &&
            Number(order.amount) === expectedAmount &&
            Number(order.amount_paid) === expectedAmount &&
            order.cashfreeOrderId === cleanOrderId &&
            order.cashfreeCustomerId === auth.uid &&
            order.paidAt &&
            order.verifiedAt
          );
        } catch (orderLookupError) {
          // Payment/order lookup failure must never mint a PDF issuance token.
          console.error('[PDF Issuance Order Check Failed]', orderLookupError.message);
          isVerifiedPaidOrderForWill = false;
        }
      }

      // 14. Immutable Authoritative Evaluation Persistence (WP4.2-B)
      const evaluationId = (process.env.NODE_ENV === 'test' && req.body && typeof req.body._testEvaluationId === 'string' && req.body._testEvaluationId.trim())
        ? req.body._testEvaluationId.trim()
        : ('eval_' + crypto.randomUUID());
      const evaluationRecord = {
        evaluationId,
        userId: auth.uid,
        willId: cleanWillId,
        snapshotHash,
        isProvisional,
        canGenerateWill,
        orderId: cleanOrderId || null,
        jurisdictionStatus: jurisdiction.status || null,
        releaseGate: isNonGoaRegime
          ? {
              nonGoaEnglishReleaseApproved: releaseGateResult.approved === true,
              approvalId: releaseGateResult.approvalId,
              releaseApprovalHash: releaseGateResult.releaseApprovalHash,
              verifiedAt: releaseGateResult.verifiedAt,
              reasonCode: releaseGateResult.reasonCode
            }
          : {
              nonGoaEnglishReleaseApproved: true,
              scope: 'GOA_SECTION_333_NOT_GATED'
            },
        jurisdiction: {
          status: jurisdiction.status || null,
          statutoryClause: jurisdiction.statutoryClause || null,
          applicableAct: jurisdiction.applicableAct || null,
          canGenerateWill: Boolean(jurisdiction.canGenerateWill)
        },
        personalLaw: {
          regime: personalLaw.regime || null,
          governingAct: personalLaw.governingAct || null,
          governingSuccessionRegime: personalLaw.governingSuccessionRegime || null,
          section57Clause: personalLaw.section57Clause || null,
          scheduleIIIApplicable: personalLaw.scheduleIIIApplicable === true,
          shariatApplicable: typeof personalLaw.shariatApplicable === 'boolean' ? personalLaw.shariatApplicable : null,
          requiresLegalReview: Boolean(personalLaw.requiresLegalReview)
        },
        inheritanceCalculation: inheritanceCalculation || null,
        audit: {
          isExecutionReady: audit.isExecutionReady === true &&
            !collationDeclarationIncomplete && !inheritanceRequiresCounsel && effectiveAuditBlockers.length === 0,
          blockers: effectiveAuditBlockers,
          warnings: effectiveAuditWarnings,
          draftReadinessIndex: (audit && audit.draftReadinessIndex !== undefined && audit.draftReadinessIndex !== null)
            ? audit.draftReadinessIndex
            : null
        },
        createdAt: new Date().toISOString()
      };

      const sanitizeForFirestore = (val) => {
        if (val === undefined) return null;
        if (val === null || typeof val !== 'object') return val;
        if (Array.isArray(val)) return val.map(sanitizeForFirestore);
        const out = {};
        for (const [k, v] of Object.entries(val)) {
          out[k] = (v === undefined) ? null : sanitizeForFirestore(v);
        }
        return out;
      };

      const sanitizedEvaluationRecord = sanitizeForFirestore(evaluationRecord);

      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
        console.error('[Evaluation Persistence Blocked] Database unavailable to persist evaluation record');
        return res.status(500).json({
          success: false,
          error: 'ERR_EVALUATION_PERSISTENCE_FAILED',
          message: 'Database unavailable to persist authoritative evaluation record.'
        });
      }

      try {
        const willDocRef = effectiveDb.collection('wills').doc(cleanWillId);
        if (typeof willDocRef.collection !== 'function') {
          throw new Error('Firestore subcollection method unavailable on will reference');
        }
        const evalDocRef = willDocRef.collection('evaluations').doc(evaluationId);
        if (typeof evalDocRef.create !== 'function') {
          console.error('[Evaluation Persistence Blocked] Firestore adapter lacks atomic create() method');
          return res.status(500).json({
            success: false,
            error: 'ERR_EVALUATION_PERSISTENCE_FAILED',
            message: 'Database adapter does not support atomic create-only persistence.'
          });
        }
        // Strict create-only persistence: fails closed if document already exists
        await evalDocRef.create(sanitizedEvaluationRecord);

        // Retain detailed Gate B release-governance identity/verification evidence strictly in
        // backend-admin-only auditLogs (firestore.rules: allow read, write: if false),
        // never in client HTTP responses or evaluation docs.
        if (isNonGoaRegime) {
          const auditLogDocRef = effectiveDb.collection('auditLogs').doc(`relgate_${evaluationId}`);
          if (typeof auditLogDocRef.create === 'function') {
            await auditLogDocRef.create(sanitizeForFirestore({
              event: 'NON_GOA_RELEASE_GOVERNANCE_EVALUATED',
              evaluationId,
              willId: cleanWillId,
              userId: auth.uid,
              approved: releaseGateResult.approved === true,
              approvalId: releaseGateResult.approvalId,
              releaseApprovalHash: releaseGateResult.releaseApprovalHash,
              keyId: releaseGateResult.keyId,
              rendererSha256: releaseGateResult.rendererSha256,
              legalApproverUid: releaseGateResult.legalApproverUid,
              legalBarEnrollment: releaseGateResult.legalBarEnrollment,
              productApproverUid: releaseGateResult.productApproverUid,
              verifiedAt: releaseGateResult.verifiedAt,
              reasonCode: releaseGateResult.reasonCode,
              recordedAt: new Date().toISOString()
            }));
          }
        }
      } catch (evalPersistError) {
        console.error('[Evaluation Persistence Failed]', evalPersistError.message);
        return res.status(500).json({
          success: false,
          error: 'ERR_EVALUATION_PERSISTENCE_FAILED',
          message: 'Failed to persist authoritative evaluation record: ' + evalPersistError.message
        });
      }

      const isReleasePermittedForIssuance = !isNonGoaRegime || isNonGoaReleaseApproved;
      const pdfIssuanceToken = canGenerateWill === true && isVerifiedPaidOrderForWill && isReleasePermittedForIssuance
        ? await issuePdfIssuanceToken({
            auth,
            willId: cleanWillId,
            orderId: cleanOrderId,
            db: effectiveDb,
            snapshotHash,
            canGenerateWill,
            evaluationId
          })
        : null;

      // 15. Return Authoritative Response Bound to Exact Evaluated Snapshot
      return res.status(200).json({
        success: true,
        willId: cleanWillId,
        evaluationId,
        isProvisional,
        provisionalNotice: isProvisional ? provisionalNotice : null,
        canGenerateWill,
        ...(collationDeclarationIncomplete ? { blockerCode: 'ERR_INCOMPLETE_COLLATION_DECLARATION' } : {}),
        ...(!executionReadiness.isValid
          ? { blockerCode: executionReadiness.subCode || executionReadiness.code }
          : (canGenerateWill === true && isNonGoaRegime && !isNonGoaReleaseApproved
              ? { blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED' }
              : {})),
        nonGoaReleaseApproved: isReleasePermittedForIssuance,
        releaseStatus: isReleasePermittedForIssuance ? 'ACTIVE' : 'PENDING_LEGAL_AND_PRODUCT_APPROVAL',
        releaseGate: isNonGoaRegime
          ? {
              nonGoaEnglishReleaseApproved: releaseGateResult.approved === true,
              reasonCode: releaseGateResult.approved === true
                ? null
                : (releaseGateResult.reasonCode || 'ERR_RELEASE_GOVERNANCE_UNVERIFIED')
            }
          : {
              nonGoaEnglishReleaseApproved: true,
              scope: 'GOA_SECTION_333_NOT_GATED'
            },
        snapshotHash,
        pdfIssuanceToken,
        inheritanceCalculation,
        evaluatedWillData: {
          ...effectiveWillData,
          personal: effectivePersonalData,
          snapshotHash,
          evaluationId,
          authoritativeCalculation: inheritanceCalculation,
          authenticatedServerContext: legalEvaluationContext
        },
        jurisdiction: {
          status: jurisdiction.status,
          statutoryClause: jurisdiction.statutoryClause,
          applicableAct: jurisdiction.applicableAct,
          reasons: jurisdiction.reasons || [],
          blockers: jurisdiction.blockers || [],
          canGenerateWill: jurisdiction.canGenerateWill
        },
        personalLaw: {
          regime: personalLaw.regime,
          governingAct: personalLaw.governingAct,
          governingSuccessionRegime: personalLaw.governingSuccessionRegime || null,
          section57Clause: personalLaw.section57Clause || null,
          scheduleIIIApplicable: personalLaw.scheduleIIIApplicable === true,
          shariatApplicable: typeof personalLaw.shariatApplicable === 'boolean' ? personalLaw.shariatApplicable : null,
          requiresLegalReview: Boolean(personalLaw.requiresLegalReview),
          testamentaryCapacity: personalLaw.testamentaryCapacity,
          reasons: personalLaw.reasons || [],
          blockers: personalLaw.blockers || []
        },
        audit: {
          isExecutionReady: audit.isExecutionReady === true &&
            !collationDeclarationIncomplete && !inheritanceRequiresCounsel && effectiveAuditBlockers.length === 0,
          blockers: effectiveAuditBlockers,
          warnings: effectiveAuditWarnings,
          draftReadinessIndex: audit.draftReadinessIndex
        },
        legalEvaluationContext
      });

    } catch (error) {
      console.error('[Backend Legal Evaluation Error]', error.message);
      return res.status(500).json({
        success: false,
        error: error.message || 'Legal evaluation failed.',
        blockerCode: 'ERR_LEGAL_EVALUATION_FAILED'
      });
    }
  };
}

const defaultHandler = createEvaluateLegalHandler();
module.exports = defaultHandler;
module.exports.default = defaultHandler;
module.exports.createEvaluateLegalHandler = createEvaluateLegalHandler;
