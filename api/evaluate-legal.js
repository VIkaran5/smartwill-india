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
  verifyTicketSignatureDistributed,
  verifyCryptographicContextToken
} = require('../functions/evidenceVerificationEngine.cjs');
const {
  commitInitWillShell,
  readEvaluateLegalPhaseASource,
  commitEvaluateLegalPhaseB,
  registerIsolatedTestEnv,
  resolveRuntimeDeploymentPolicy,
  rejectForbiddenOrDormantToken
} = require('../functions/track1Persistence.internal.cjs');
const { canonicalizeWillSnapshot } = require('../functions/willSnapshotSerializer.cjs');
const { validateWillDataPayload } = require('./_lib/validation/willDataSchema');
const { validateAssetAllocations } = require('./_lib/validation/assetAllocationValidator.cjs');
const { isRoiSelfDeclarationEnabled } = require('./_lib/validation/roiSelfDeclarationConfig.js');
const { resolveAuthoritativePaidOrderForEvaluation } = require('./_lib/payments/paidOrderLookup');
const { computeTotalVersionAllowance } = require('../functions/willVersionLimit.internal.cjs');

function persistedImmutableToPlainDto(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (value.__immutableType === 'Date' && typeof value.iso === 'string') return value.iso;
  if (value.__immutableType === 'Timestamp' && typeof value.toISOString === 'function') return value.toISOString();
  if (Array.isArray(value)) return value.map(persistedImmutableToPlainDto);
  const out = {};
  for (const k of Object.keys(value)) {
    out[k] = persistedImmutableToPlainDto(value[k]);
  }
  return out;
}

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
  'trustees',
  'executor',
  'witnesses',
  'currentStep',
  'schemaVersion',
  'notes'
];

function normalizeTrusteesForPersistence(rawTrustees) {
  if (!rawTrustees || typeof rawTrustees !== 'object' || Array.isArray(rawTrustees)) {
    return null;
  }
  const normalized = {};
  if (typeof rawTrustees.primaryName === 'string' && rawTrustees.primaryName.trim() !== '') {
    normalized.primaryName = rawTrustees.primaryName.trim();
  }
  if (typeof rawTrustees.alternateName === 'string' && rawTrustees.alternateName.trim() !== '') {
    normalized.alternateName = rawTrustees.alternateName.trim();
  }
  return Object.keys(normalized).length > 0 ? normalized : null;
}

function buildDraftMirrorTrustees(normalizedTrustees) {
  return {
    primaryName: (normalizedTrustees && normalizedTrustees.primaryName) || '',
    alternateName: (normalizedTrustees && normalizedTrustees.alternateName) || ''
  };
}

const GOA_PERSONAL_EVIDENCE_KEYS = Object.freeze([
  'adoptionEvidence',
  'adoptiveParentsEvidence',
  'citizenshipEvidence',
  'clauseAEvidence',
  'clauseBEvidence',
  'clauseCEvidence',
  'clauseDEvidence',
  'clauseEEvidence',
  'clauseFEvidence',
  'clauseGEvidence',
  'electionEvidence',
  'foundlingEvidence',
  'jurisdictionEvidence',
  'optOutEvidence',
  'parentsCivilCodeEvidence',
  'parentsRestOfIndiaEvidence',
  'permanentResidenceEvidence',
  'postingEvidence',
  'pre1961Evidence'
]);
function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isResiduaryEmptyObject(rawResiduary) {
  if (rawResiduary === null || rawResiduary === undefined) return true;
  if (typeof rawResiduary !== 'object' || Array.isArray(rawResiduary)) return false;
  if (Object.keys(rawResiduary).length === 0) return true;
  return Array.isArray(rawResiduary.allocations) && rawResiduary.allocations.length === 0;
}

function sanitizeWillData(data = {}) {
  const sanitized = {};
  for (const field of EDITABLE_WILL_FIELDS) {
    if (field === 'trustees') {
      const normalizedTrustees = normalizeTrusteesForPersistence(data && data.trustees);
      if (normalizedTrustees) {
        sanitized.trustees = normalizedTrustees;
      }
      continue;
    }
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
      const callerProvidedTrusteesKey = Boolean(
        callerWillData &&
        typeof callerWillData === 'object' &&
        !Array.isArray(callerWillData) &&
        Object.prototype.hasOwnProperty.call(callerWillData, 'trustees')
      );
      const callerProvidedResiduaryKey = Boolean(
        callerWillData &&
        typeof callerWillData === 'object' &&
        !Array.isArray(callerWillData) &&
        Object.prototype.hasOwnProperty.call(callerWillData, 'residuary')
      );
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

      // 5. Runtime policy & test-double guard
      const runtimePolicy = resolveRuntimeDeploymentPolicy();
      if ((testDeps.db || testDeps.loadWinAnsiValidator) && !runtimePolicy.allowTestDouble) {
        return res.status(403).json({
          success: false,
          error: 'Injected test database is forbidden outside isolated unit tests.',
          blockerCode: 'ERR_TEST_DOUBLE_FORBIDDEN'
        });
      }
      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
        return res.status(500).json({
          success: false,
          error: 'Firestore database is unavailable.',
          blockerCode: 'ERR_DB_UNAVAILABLE'
        });
      }
      const isolatedEnv = (runtimePolicy.allowTestDouble && effectiveDb && effectiveDb !== defaultDb)
        ? registerIsolatedTestEnv({ db: effectiveDb })
        : null;

      if (req.body && req.body.action === 'INIT_WILL_SHELL') {
        const shellRes = await commitInitWillShell({
          authenticatedUid: auth.uid,
          willId: cleanWillId,
          _isolatedEnv: isolatedEnv
        });
        return res.status(200).json({ success: true, ...shellRes });
      }

      // 6. Phase A Sealed Read, Ownership Parity, Hash Capture & v1 Input Validation
      const hasClientData = clientProvidedWillData;
      let phaseASource;
      try {
        if (inputLegalEvaluationContext !== undefined && inputLegalEvaluationContext !== null) {
          rejectForbiddenOrDormantToken(inputLegalEvaluationContext, 'evaluate-legal');
        }
        phaseASource = await readEvaluateLegalPhaseASource({
          authenticatedUid: auth.uid,
          willId: cleanWillId,
          inputLegalEvaluationContext: inputLegalEvaluationContext || null,
          _isolatedEnv: isolatedEnv
        });
      } catch (phaseAErr) {
        const code = phaseAErr.code || (phaseAErr.message && phaseAErr.message.startsWith('ERR_') ? phaseAErr.message.split(':')[0] : 'ERR_UNAUTHENTICATED_SERVER_CONTEXT');
        const status = phaseAErr.statusCode || (code.includes('DB') ? 500 : 403);
        return res.status(status).json({
          success: false,
          error: phaseAErr.message,
          blockerCode: code
        });
      }

      const expectedSourceHash = phaseASource.willSource.canonicalStateHash;
      const expectedSourceDescriptor = phaseASource.sourceDescriptor;
      const isPreviewOnly = requestedPurpose === 'DRAFT_PREVIEW' || saveBeforeEvaluate === false;
      let persistedWill = phaseASource.willSource.exists
        ? persistedImmutableToPlainDto(phaseASource.willSource.persistedData)
        : null;
      let willWritePayload = null;
      let draftMirrorPayload = null;
      let deleteWillFields = [];
      let isProvisional = isPreviewOnly;
      let provisionalNotice = isPreviewOnly
        ? 'Draft preview evaluation only. Document generation requires an authoritative evaluation.'
        : null;

      if (!phaseASource.willSource.exists) {
        const existingDraft = (phaseASource.draftSource && phaseASource.draftSource.exists)
          ? persistedImmutableToPlainDto(phaseASource.draftSource.persistedData)
          : null;
        const sourceData = hasClientData ? callerWillData : existingDraft;
        if (!sourceData) {
          return res.status(404).json({
            success: false,
            error: `Will '${cleanWillId}' was not found in database, and no cloud draft exists under users/${auth.uid}/drafts/latest.`,
            blockerCode: 'ERR_WILL_NOT_FOUND'
          });
        }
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
        if (!isPreviewOnly) {
          willWritePayload = persistedWill;
        }
      }

      if (requestedPurpose === 'DRAFT_PREVIEW') {
        isProvisional = true;
        provisionalNotice = 'Draft preview evaluation only. Document generation requires an authoritative evaluation.';
      }

      // CF-01: Empty intake-shell guard & atomic promotion validation
      if (persistedWill && persistedWill.lifecycleState === 'EVIDENCE_INTAKE_ONLY' && persistedWill.isLegalDraftInitialized === false) {
        if (!(hasClientData && saveBeforeEvaluate === true && !isPreviewOnly)) {
          return res.status(409).json({
            success: false,
            error: 'Will intake shell is not legally initialized yet. Provide complete draft with saveBeforeEvaluate=true.',
            blockerCode: 'ERR_WILL_DRAFT_NOT_INITIALIZED'
          });
        }
      }

      const roiMod = await import('../js/legal/roiSelfDeclaration.js');
      const effectiveRoiEnv = (runtimePolicy.allowTestDouble && testDeps.env) ? testDeps.env : process.env;
      const roiDeclEnabled = isRoiSelfDeclarationEnabled({ env: effectiveRoiEnv, runtimePolicy });

      if (hasClientData) {
        if (saveBeforeEvaluate === true && !isPreviewOnly) {
          const sanitizedUpdates = sanitizeWillData(callerWillData);
          const updatedRecord = {
            ...persistedWill,
            ...sanitizedUpdates,
            userId: auth.uid,
            willId: cleanWillId,
            ...(persistedWill && persistedWill.lifecycleState === 'EVIDENCE_INTAKE_ONLY' ? {
              lifecycleState: 'WILL_DRAFT_ACTIVE',
              isLegalDraftInitialized: true,
              promotedFromIntakeAt: new Date().toISOString()
            } : {}),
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
          draftMirrorPayload = { ...updatedRecord };
          if (callerWillData && isPlainObject(callerWillData.personal)) {
            const callerPersonal = callerWillData.personal;
            // persistedWill is the stored will, or the stored draft when no will exists yet
            const prevPersonal = persistedWill && isPlainObject(persistedWill.personal)
              ? persistedWill.personal
              : null;
            const nextPersonal = isPlainObject(updatedRecord.personal) ? { ...updatedRecord.personal } : {};
            const nextDraftPersonal = isPlainObject(draftMirrorPayload.personal) ? { ...draftMirrorPayload.personal } : {};
            for (const evKey of GOA_PERSONAL_EVIDENCE_KEYS) {
              const callerHasKey = Object.prototype.hasOwnProperty.call(callerPersonal, evKey);
              const prevHasKey = Boolean(prevPersonal && Object.prototype.hasOwnProperty.call(prevPersonal, evKey));
              if (!callerHasKey) {
                // Case 1: absent key preserves stored evidence in updatedRecord.personal BEFORE evaluation & hashing
                if (prevHasKey) {
                  nextPersonal[evKey] = prevPersonal[evKey];
                  nextDraftPersonal[evKey] = prevPersonal[evKey];
                }
              } else if (callerPersonal[evKey] === null) {
                // Case 2: explicit null removes the evidence field
                delete nextPersonal[evKey];
                delete nextDraftPersonal[evKey];
              }
              // Case 3: a new object replaces the stored one (top-level "personal" is rewritten whole)
            }

            // ROI Self-Declaration handling:
            // - null explicitly removes stored declaration
            // - client-supplied answers/language/version/fingerprint are verified & server-stamped
            // - stale declarations whose contextFingerprint no longer matches updatedRecord are cleared/invalidated
            const prevRoiDecl = prevPersonal && isPlainObject(prevPersonal.roiSelfDeclaration)
              ? prevPersonal.roiSelfDeclaration
              : null;
            if (Object.prototype.hasOwnProperty.call(callerPersonal, 'roiSelfDeclaration') &&
                callerPersonal.roiSelfDeclaration === null) {
              delete nextPersonal.roiSelfDeclaration;
              nextDraftPersonal.roiSelfDeclaration = null;
            } else {
              const candidateRoi = isPlainObject(nextPersonal.roiSelfDeclaration)
                ? nextPersonal.roiSelfDeclaration
                : null;
              if (candidateRoi) {
                const candidateForStamp = {
                  version: roiMod.ROI_SELF_DECL_VERSION,
                  textVersion: String(candidateRoi.textVersion || candidateRoi.version || roiMod.ROI_SELF_DECL_VERSION).trim(),
                  language: candidateRoi.language,
                  acknowledged: candidateRoi.acknowledged === true,
                  answers: isPlainObject(candidateRoi.answers) ? { ...candidateRoi.answers } : {},
                  localizedTextHash: candidateRoi.localizedTextHash ||
                    roiMod.computeLocalizedDeclarationHash(candidateRoi.language, candidateRoi.textVersion || roiMod.ROI_SELF_DECL_VERSION),
                  contextFingerprint: candidateRoi.contextFingerprint ||
                    roiMod.computeRoiContextFingerprint(nextPersonal, updatedRecord)
                };
                // Check validity BEFORE stamping (strip client-supplied server fields; server computes authoritatively)
                const preStampCheck = roiMod.validateRoiSelfDeclaration(
                  { ...nextPersonal, roiSelfDeclaration: candidateForStamp },
                  { fullWill: updatedRecord, requireServerStamp: false }
                );
                if (roiDeclEnabled && preStampCheck.valid) {
                  const samePrevious = Boolean(
                    prevRoiDecl &&
                    prevRoiDecl.signedByUid === auth.uid &&
                    prevRoiDecl.contextFingerprint === candidateForStamp.contextFingerprint &&
                    prevRoiDecl.language === candidateForStamp.language &&
                    prevRoiDecl.textVersion === candidateForStamp.textVersion &&
                    prevRoiDecl.localizedTextHash === candidateForStamp.localizedTextHash &&
                    typeof prevRoiDecl.signedAt === 'string'
                  );
                  const stamped = {
                    ...candidateForStamp,
                    signedByUid: auth.uid,
                    signedAt: samePrevious ? prevRoiDecl.signedAt : new Date().toISOString(),
                    declarationText: roiMod.CANONICAL_ROI_SELF_DECL_TEXT
                  };
                  nextPersonal.roiSelfDeclaration = stamped;
                  nextDraftPersonal.roiSelfDeclaration = stamped;
                } else if (candidateForStamp.contextFingerprint !== roiMod.computeRoiContextFingerprint(nextPersonal, updatedRecord)) {
                  // Context edited after prior signing: clear stale approval so it cannot resurrect
                  const invalidated = {
                    ...candidateForStamp,
                    acknowledged: false
                  };
                  delete invalidated.signedByUid;
                  delete invalidated.signedAt;
                  delete invalidated.declarationText;
                  nextPersonal.roiSelfDeclaration = invalidated;
                  nextDraftPersonal.roiSelfDeclaration = invalidated;
                }
              }
            }
            updatedRecord.personal = nextPersonal;
            draftMirrorPayload.personal = nextDraftPersonal;
          }
          persistedWill = updatedRecord;
          if (callerProvidedTrusteesKey) {
            if (sanitizedUpdates.trustees) {
              updatedRecord.trustees = sanitizedUpdates.trustees;
              draftMirrorPayload.trustees = buildDraftMirrorTrustees(sanitizedUpdates.trustees);
            } else {
              delete updatedRecord.trustees;
              draftMirrorPayload.trustees = buildDraftMirrorTrustees(null);
              if (phaseASource.willSource.exists && phaseASource.willSource.persistedData &&
                  Object.prototype.hasOwnProperty.call(phaseASource.willSource.persistedData, 'trustees')) {
                deleteWillFields = ['trustees'];
              }
            }
          } else {
            // Item 3: absent trustees key (e.g. old open tab) MUST preserve stored trustees
            const preservedTrustees = normalizeTrusteesForPersistence(persistedWill && persistedWill.trustees);
            if (preservedTrustees) {
              updatedRecord.trustees = preservedTrustees;
              draftMirrorPayload.trustees = buildDraftMirrorTrustees(preservedTrustees);
            } else {
              delete updatedRecord.trustees;
              delete draftMirrorPayload.trustees;
            }
          }
          if (callerProvidedResiduaryKey) {
            if (isResiduaryEmptyObject(callerWillData.residuary)) {
              // Change E & item 1: remove residuary from updatedRecord AND delete wills/{id}.residuary
              delete updatedRecord.residuary;
              draftMirrorPayload.residuary = { allocations: [] };
              if (phaseASource.willSource.exists && phaseASource.willSource.persistedData &&
                  Object.prototype.hasOwnProperty.call(phaseASource.willSource.persistedData, 'residuary')) {
                deleteWillFields.push('residuary');
              }
            } else {
              updatedRecord.residuary = sanitizedUpdates.residuary;
              draftMirrorPayload.residuary = sanitizedUpdates.residuary;
            }
          } else {
            // Absent residuary key (e.g. old open tab) preserves stored residuary
            if (phaseASource.willSource.exists && phaseASource.willSource.persistedData &&
                Object.prototype.hasOwnProperty.call(phaseASource.willSource.persistedData, 'residuary')) {
              updatedRecord.residuary = phaseASource.willSource.persistedData.residuary;
              draftMirrorPayload.residuary = phaseASource.willSource.persistedData.residuary;
            } else {
              delete draftMirrorPayload.residuary;
            }
          }
          willWritePayload = updatedRecord;
          isProvisional = false;
        } else {
          isProvisional = true;
          provisionalNotice = provisionalNotice || 'Draft preview evaluation only. Unsaved client modifications detected. Document generation requires saved Firestore record.';
        }
      }

      const activeContext = phaseASource.phaseAContext;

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

      let findUnsupportedCharacter;
      try {
        const winAnsiMod = (runtimePolicy.allowTestDouble && typeof testDeps.loadWinAnsiValidator === 'function')
          ? await testDeps.loadWinAnsiValidator()
          : await import('../js/legal/winAnsiValidator.js');
        if (!winAnsiMod || typeof winAnsiMod.findUnsupportedCharacter !== 'function') {
          throw new Error('WinAnsi validator export missing.');
        }
        findUnsupportedCharacter = winAnsiMod.findUnsupportedCharacter;
      } catch (winAnsiLoadErr) {
        console.error('[Backend WinAnsi Validator Load Error]', winAnsiLoadErr && winAnsiLoadErr.message);
        return res.status(500).json({
          success: false,
          error: 'Pre-issuance character validation service is unavailable.',
          blockerCode: 'ERR_PREFLIGHT_UNAVAILABLE'
        });
      }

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

      // Distributed signing-key check against authoritative Firestore state for all embedded evidence tickets
      const ticketQueue = [effectiveWillData];
      const visitedForTickets = new WeakSet();
      const embeddedTickets = [];
      while (ticketQueue.length > 0) {
        const cur = ticketQueue.pop();
        if (!cur || typeof cur !== 'object' || visitedForTickets.has(cur)) continue;
        visitedForTickets.add(cur);
        if (typeof cur.verificationTicketId === 'string' && typeof cur.serverSignature === 'string') {
          embeddedTickets.push(cur);
        }
        const children = Array.isArray(cur) ? cur : Object.values(cur);
        for (const ch of children) {
          if (ch && typeof ch === 'object') ticketQueue.push(ch);
        }
      }
      for (const embTicket of embeddedTickets) {
        try {
          await verifyTicketSignatureDistributed(embTicket, { db: effectiveDb });
        } catch (distKeyErr) {
          const code = (distKeyErr && distKeyErr.message && distKeyErr.message.startsWith('ERR_'))
            ? distKeyErr.message.split(':')[0]
            : 'ERR_SIGNING_KEY_REVOKED';
          return res.status(403).json({
            success: false,
            error: distKeyErr.message || 'Embedded evidence ticket signing key rejected by distributed revocation store.',
            blockerCode: code
          });
        }
      }

      // 11. Execute Authoritative Backend Legal Evaluations
      const evalJurContext = {
        ...activeContext,
        allowRoiSelfDeclaration: roiDeclEnabled,
        fullWillData: effectiveWillData,
        requireServerStamp: !isProvisional
      };
      const jurisdiction = classifyGoaJurisdiction(effectivePersonalData, evalJurContext);
      const personalLaw = resolvePersonalLawRegime(effectiveWillData, evalJurContext);
      const audit = runPreFlightLegalBlockerAudit(effectiveWillData, evalJurContext);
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

      // Phase B issues the legacy 0-diff context atomically inside commitEvaluateLegalPhaseB; remove stale pre-tx mint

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
      const collationDeclarationIncomplete = jurisdiction.status !== 'GOA_NOT_APPLICABLE' &&
        collationRecords.length === 0 &&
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
      const roiSelfDeclarationUsed = isNonGoaRegime && jurisdiction.classificationMethod === 'ROI_SELF_DECLARATION';
      const releaseGateResult = isNonGoaRegime
        ? await verifyNonGoaReleaseGovernance({
            db: effectiveDb,
            env: effectiveRoiEnv,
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

      let winAnsiBlocker = null;
      if (!isProvisional && (isGoaInheritance || isNonGoaRegime)) {
        const winAnsiCheck = findUnsupportedCharacter(effectiveWillData, {
          normalize: isGoaInheritance,
          includeTrustees: isNonGoaRegime
        });
        if (!winAnsiCheck.ok) {
          winAnsiBlocker = {
            code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
            field: winAnsiCheck.field,
            codePoint: winAnsiCheck.codePoint,
            message: `Unsupported character ${winAnsiCheck.codePoint} in field "${winAnsiCheck.field}".`,
            preventsGeneration: true
          };
          if (!effectiveAuditBlockers.some(b => b && b.code === 'ERR_PDF_UNSUPPORTED_CHARACTER')) {
            effectiveAuditBlockers.push(winAnsiBlocker);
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
      let resolvedOrderId = null;
      let resolvedVersionAllowance = null;
      if (canGenerateWill === true) {
        try {
          const orderResolution = await resolveAuthoritativePaidOrderForEvaluation(effectiveDb, {
            uid: auth.uid,
            willId: cleanWillId,
            requestedOrderId: cleanOrderId
          });
          isVerifiedPaidOrderForWill = orderResolution.isVerifiedPaid;
          resolvedOrderId = orderResolution.orderId;
          resolvedVersionAllowance = (orderResolution.allValidOrders && orderResolution.allValidOrders.length > 0)
            ? computeTotalVersionAllowance(orderResolution.allValidOrders)
            : (orderResolution.order ? computeTotalVersionAllowance([orderResolution.order]) : null);
        } catch (orderLookupError) {
          // Payment/order lookup failure must never mint a PDF issuance token.
          console.error('[PDF Issuance Order Check Failed]', orderLookupError.message);
          isVerifiedPaidOrderForWill = false;
          resolvedOrderId = null;
          resolvedVersionAllowance = null;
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
        orderId: resolvedOrderId || null,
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
        createdAt: new Date().toISOString(),
        roiSelfDeclarationEnabled: roiDeclEnabled,
        roiSelfDeclarationUsed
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

      // 14. Phase B Atomic Transaction Persist, Source Hash Recheck & Entitlement Issuance
      const isReleasePermittedForIssuance = !isNonGoaRegime || isNonGoaReleaseApproved;
      const sanitizedAuditLogRecord = isNonGoaRegime
        ? sanitizeForFirestore({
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
          })
        : null;

      let pdfIssuanceToken = null;
      let legalEvaluationContext = null;
      const effectiveEvaluationId = isPreviewOnly ? null : evaluationId;
      if (!isPreviewOnly) {
        try {
          const phaseBResult = await commitEvaluateLegalPhaseB({
            authenticatedUid: auth.uid,
            willId: cleanWillId,
            expectedSourceHash,
            expectedSourceDescriptor,
            isPreviewOnly: false,
            willWritePayload: willWritePayload ? sanitizeForFirestore(willWritePayload) : null,
            draftMirrorPayload: draftMirrorPayload ? sanitizeForFirestore(draftMirrorPayload) : null,
            deleteWillFields,
            evaluationId,
            evaluationRecord: sanitizedEvaluationRecord,
            auditLogRecord: sanitizedAuditLogRecord,
            inputLegalEvaluationJti: phaseASource.consumedInputJti,
            isProvisional,
            requestedPurpose: requestedPurpose || null,
            cleanOrderId: resolvedOrderId,
            snapshotHash,
            jurisdictionStatus: jurisdiction.status,
            canGenerateWill,
            isReleasePermittedForIssuance,
            _isolatedEnv: isolatedEnv
          });
          pdfIssuanceToken = phaseBResult.pdfIssuanceToken;
          legalEvaluationContext = phaseBResult.legalEvaluationContext;
        } catch (evalPersistError) {
          if (evalPersistError.statusCode === 409 || evalPersistError.code === 'ERR_CONCURRENT_WILL_MODIFICATION' || evalPersistError.code === 'ERR_SOURCE_KIND_CHANGED') {
            return res.status(409).json({
              success: false,
              error: evalPersistError.code || 'ERR_CONCURRENT_WILL_MODIFICATION',
              blockerCode: evalPersistError.code || 'ERR_CONCURRENT_WILL_MODIFICATION',
              message: evalPersistError.message
            });
          }
          if (evalPersistError.statusCode === 403) {
            return res.status(403).json({
              success: false,
              error: evalPersistError.code || 'ERR_CONTEXT_TOKEN_REPLAYED',
              blockerCode: evalPersistError.code || 'ERR_CONTEXT_TOKEN_REPLAYED',
              message: evalPersistError.message
            });
          }
          console.error('[Evaluation Persistence Failed]', evalPersistError.message);
          return res.status(500).json({
            success: false,
            error: 'ERR_EVALUATION_PERSISTENCE_FAILED',
            message: 'Failed to persist authoritative evaluation record: ' + evalPersistError.message
          });
        }
      }

      // 15. Return Authoritative Response Bound to Exact Evaluated Snapshot
      return res.status(200).json({
        success: true,
        willId: cleanWillId,
        evaluationId: effectiveEvaluationId,
        isPreviewOnly,
        isProvisional,
        provisionalNotice: isProvisional ? provisionalNotice : null,
        canGenerateWill,
        ...(collationDeclarationIncomplete ? { blockerCode: 'ERR_INCOMPLETE_COLLATION_DECLARATION' } : {}),
        ...(!executionReadiness.isValid
          ? { blockerCode: executionReadiness.subCode || executionReadiness.code }
          : (winAnsiBlocker
              ? { blockerCode: 'ERR_PDF_UNSUPPORTED_CHARACTER' }
              : (canGenerateWill === true && isNonGoaRegime && !isNonGoaReleaseApproved
                  ? { blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED' }
                  : {}))),
        nonGoaReleaseApproved: isReleasePermittedForIssuance,
        roiSelfDeclarationEnabled: roiDeclEnabled,
        roiSelfDeclarationUsed,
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
        paidOrderId: resolvedOrderId || null,
        versionAllowance: resolvedVersionAllowance,
        pdfIssuanceToken,
        inheritanceCalculation,
        evaluatedWillData: {
          ...effectiveWillData,
          personal: effectivePersonalData,
          snapshotHash,
          evaluationId: effectiveEvaluationId,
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
