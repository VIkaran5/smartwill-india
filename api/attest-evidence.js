/**
 * SmartWill India — Dedicated Reviewer Statutory Attestation Route (Vercel Serverless Function)
 *
 * Production endpoint for Bar Council advocates to authoritatively attest
 * to statutory facts for a reviewed evidence document.
 *
 * POST /api/attest-evidence
 * Headers:
 *   Authorization: Bearer <Firebase_ID_Token>
 *   Content-Type: application/json
 *
 * Body:
 *   {
 *     "willId": "will-123",
 *     "evidenceId": "ev-123",
 *     "claimedStatutoryFact": "HISTORICAL_TERRITORY_PROPERTY",
 *     "reviewerEnrollmentNumber": "GOA/123/2005",
 *     "reviewerConfirmed": true
 *   }
 */

const { admin: defaultAdmin, db: defaultDb } = require('./_lib/firebase');
const { handleCORS, enforcePost, verifyAuth: defaultVerifyAuth, checkRateLimit } = require('./_lib/middleware');
const { createStatutoryAttestation } = require('../functions/evidenceVerificationEngine.cjs');

const VALID_STATUTORY_FACTS = [
  'NON_AGRICULTURAL',
  'HISTORICAL_TERRITORY_PROPERTY'
];

function createAttestEvidenceHandler({
  db = defaultDb,
  verifyAuth = defaultVerifyAuth
} = {}) {
  return async function handler(req, res, testDeps = {}) {
    const effectiveDb = testDeps.db || db;
    const effectiveVerifyAuth = testDeps.verifyAuth || (testDeps.auth ? async () => testDeps.auth : verifyAuth);

    // 1. CORS Preflight
    if (handleCORS(req, res)) return res.status(200).end();

    // 2. Enforce POST
    if (enforcePost(req, res)) return;

    // 3. Authenticate User via Firebase ID Token (Never trust req.body)
    const auth = await effectiveVerifyAuth(req, res);
    if (!auth || !auth.uid) {
      return res.status(401).json({
        success: false,
        error: 'UNAUTHENTICATED: Valid reviewer authentication required.',
        blockerCode: 'ERR_UNAUTHENTICATED'
      });
    }

    // 4. Rate limit
    if (checkRateLimit(req, res, {
      windowMs: 60000,
      max: 30,
      keyPrefix: 'attest-evidence',
      identifier: auth.uid,
      message: 'Too many attestation requests. Please wait.'
    })) return;

    try {
      const {
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        reviewerConfirmed
      } = req.body || {};

      if (
        typeof willId !== 'string' || !willId.trim() ||
        typeof evidenceId !== 'string' || !evidenceId.trim() ||
        evidenceId.includes('/') ||
        typeof claimedStatutoryFact !== 'string' || !claimedStatutoryFact.trim() ||
        typeof reviewerEnrollmentNumber !== 'string' || !reviewerEnrollmentNumber.trim() ||
        reviewerConfirmed !== true
      ) {
        return res.status(400).json({
          success: false,
          error: 'INVALID_ATTESTATION_REQUEST: willId, evidenceId (valid Firestore document ID without path separators), claimedStatutoryFact, reviewerEnrollmentNumber, and reviewerConfirmed=true are mandatory.',
          blockerCode: 'INVALID_ATTESTATION_REQUEST'
        });
      }

      // Validate statutory fact against permitted codes
      if (!VALID_STATUTORY_FACTS.includes(claimedStatutoryFact)) {
        return res.status(400).json({
          success: false,
          error: `INVALID_STATUTORY_FACT: '${claimedStatutoryFact}' is not an authorized statutory fact code.`,
          blockerCode: 'ERR_INVALID_STATUTORY_FACT'
        });
      }

      const effectiveBucket = testDeps.bucket || (defaultAdmin && defaultAdmin.storage ? defaultAdmin.storage().bucket() : null);

      if (!effectiveBucket || typeof effectiveBucket.file !== 'function') {
        return res.status(500).json({
          success: false,
          error: 'Storage repository is unavailable.',
          blockerCode: 'ERR_STORAGE_BUCKET_REQUIRED'
        });
      }

      const attestation = await createStatutoryAttestation({
        auth,
        willId: willId.trim(),
        evidenceId: evidenceId.trim(),
        claimedStatutoryFact: claimedStatutoryFact.trim(),
        reviewerEnrollmentNumber: reviewerEnrollmentNumber.trim(),
        db: effectiveDb,
        bucket: effectiveBucket
      });

      return res.status(201).json({
        success: true,
        attestationId: attestation.attestationId,
        attestation
      });
    } catch (err) {
      const msg = err.message || '';
      if (
        msg.includes('ERR_ATTESTATION_PREREQUISITES_MISSING') ||
        msg.includes('ERR_UNAUTHENTICATED_REVIEWER') ||
        msg.includes('UNAUTHORIZED_ATTESTATION_REQUEST')
      ) {
        return res.status(401).json({ success: false, error: msg, blockerCode: 'ERR_UNAUTHENTICATED_REVIEWER' });
      }
      if (msg.includes('ERR_REVIEWER_NOT_AUTHORIZED') || msg.includes('REVIEWER_NOT_AUTHORIZED')) {
        return res.status(403).json({ success: false, error: msg, blockerCode: 'ERR_REVIEWER_NOT_AUTHORIZED' });
      }
      if (msg.includes('ERR_REVIEWER_CREDENTIAL_MISMATCH') || msg.includes('INVALID_REVIEWER_CREDENTIALS')) {
        return res.status(403).json({ success: false, error: msg, blockerCode: 'ERR_REVIEWER_CREDENTIAL_MISMATCH' });
      }
      if (msg.includes('ERR_WILL_NOT_FOUND')) {
        return res.status(404).json({ success: false, error: msg, blockerCode: 'ERR_WILL_NOT_FOUND' });
      }
      if (msg.includes('EVIDENCE_NOT_FOUND')) {
        return res.status(404).json({ success: false, error: msg, blockerCode: 'EVIDENCE_NOT_FOUND' });
      }
      if (msg.includes('ERR_CROSS_WILL_EVIDENCE') || msg.includes('ERR_STORAGE_PATH_WILL_MISMATCH') || msg.includes('ERR_STORAGE_PATH_OWNER_MISMATCH')) {
        return res.status(403).json({ success: false, error: msg, blockerCode: 'ERR_CROSS_WILL_EVIDENCE' });
      }
      if (
        msg.includes('ERR_UNVERIFIED_STORAGE_OBJECT') ||
        msg.includes('ERR_INVALID_EVIDENCE_ID') ||
        msg.includes('ERR_STORAGE_PATH_MALFORMED') ||
        msg.includes('ERR_INVALID_STORAGE_GENERATION') ||
        msg.includes('ERR_STORAGE_GENERATION_MISMATCH') ||
        msg.includes('ERR_STORED_EVIDENCE_HASH_MISMATCH') ||
        msg.includes('ERR_INVALID_SERVER_HASH') ||
        msg.includes('ERR_UNVERIFIED_SERVER_EVIDENCE')
      ) {
        return res.status(400).json({ success: false, error: msg, blockerCode: 'ERR_UNVERIFIED_STORAGE_OBJECT' });
      }
      if (msg.includes('ERR_INVALID_STATUTORY_FACT')) {
        return res.status(400).json({ success: false, error: msg, blockerCode: 'ERR_INVALID_STATUTORY_FACT' });
      }
      console.error('[Attest Evidence Error]', err.message);
      return res.status(500).json({
        success: false,
        error: err.message || 'Attestation failed.',
        blockerCode: 'ERR_ATTESTATION_FAILED'
      });
    }
  };
}

const defaultHandler = createAttestEvidenceHandler();
module.exports = defaultHandler;
module.exports.default = defaultHandler;
module.exports.createAttestEvidenceHandler = createAttestEvidenceHandler;
