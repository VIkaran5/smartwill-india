/**
 * SmartWill India — Evidence Verification API Endpoint (Vercel Serverless Function)
 * 
 * Authenticates client requests via Firebase ID token, checks will ownership in Firestore,
 * issues a cryptographically signed authenticated server context token,
 * downloads document bytes directly from private cloud storage pinned to exact generation,
 * verifies reviewer credentials, and records immutable verification tickets in Firestore.
 * 
 * POST /api/verify-evidence
 * Headers:
 *   Authorization: Bearer <Firebase_ID_Token>
 *   Content-Type: application/json
 * 
 * Body:
 *   {
 *     "willId": "will-123",
 *     "documentStorageId": "users/uid/wills/will-123/evidence/doc.pdf",
 *     "documentMetadata": { "documentType": "...", ... },
 *     "reviewer": { "verifiedBy": "...", "reviewerRole": "...", "enrollmentNumber": "..." },
 *     "subjectId": "...",
 *     "parcelId": "...",
 *     "documentVersion": 1,
 *     "claimedStatutoryFact": "..."
 *   }
 * 
 * Version: 2.1.5 (Revision 14.1 Forensic Standard)
 */

const { admin: defaultAdmin, db: defaultDb } = require('./_lib/firebase');
const { handleCORS, enforcePost, verifyAuth: defaultVerifyAuth, checkRateLimit } = require('./_lib/middleware');
const {
  registerAndVerifyEvidence,
  issueAuthenticatedServerContext
} = require('../functions/evidenceVerificationEngine.cjs');

/**
 * Factory for creating an evidence verification handler with isolated dependencies for testing.
 * @param {Object} [deps]
 * @param {Object} [deps.admin]
 * @param {Object} [deps.db]
 * @param {Function} [deps.verifyAuth]
 * @returns {Function} Express/Vercel request handler
 */
function createVerifyEvidenceHandler({
  admin = defaultAdmin,
  db = defaultDb,
  verifyAuth = defaultVerifyAuth
} = {}) {
  return async function handler(req, res) {
    // 1. CORS Preflight
    if (handleCORS(req, res)) return res.status(200).end();

    // 2. Enforce POST Method
    if (enforcePost(req, res)) return;

    // 3. Authenticate User via Firebase ID Token (P0-3)
    const auth = await verifyAuth(req, res);
    if (!auth) return;

    // 4. Rate Limiting (20 verification requests per minute per authenticated user)
    if (checkRateLimit(req, res, {
      windowMs: 60000,
      max: 20,
      keyPrefix: 'verify-evidence',
      identifier: auth.uid,
      message: 'Too many evidence verification requests. Please wait a moment before trying again.'
    })) return;

    // 5. Reject Client-Supplied Document Bytes (P0-2)
    if (req.body && req.body.documentBytes !== undefined) {
      return res.status(400).json({
        success: false,
        error: 'Invalid request: Submitting raw document bytes from client is prohibited. Documents must be retrieved from private cloud storage.',
        blockerCode: 'ERR_CLIENT_BYTES_PROHIBITED'
      });
    }

    try {
      const {
        willId,
        documentStorageId,
        storageId,
        evidenceId,
        documentMetadata,
        reviewer,
        subjectId,
        parcelId,
        documentVersion,
        claimedStatutoryFact
      } = req.body || {};

      const cleanWillId = (willId || '').trim();
      const cleanStorageId = (documentStorageId || storageId || '').trim();

      // Validate evidenceId if provided
      let cleanEvidenceId = null;
      if (evidenceId !== undefined && evidenceId !== null) {
        if (
          typeof evidenceId !== 'string' ||
          !evidenceId.trim() ||
          evidenceId.includes('/') ||
          evidenceId.includes('\\') ||
          evidenceId.length > 1500
        ) {
          return res.status(400).json({
            success: false,
            error: 'Invalid request: evidenceId must be a valid Firestore document ID without path separators.',
            blockerCode: 'ERR_INVALID_EVIDENCE_ID'
          });
        }
        cleanEvidenceId = evidenceId.trim();
      }

      const statutoryAttestationId = req.body?.statutoryAttestationId || (typeof req.body?.statutoryAttestation === 'string' ? req.body.statutoryAttestation : null) || null;
      if (statutoryAttestationId && !cleanEvidenceId) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request: evidenceId is mandatory when statutoryAttestationId is supplied.',
          blockerCode: 'ERR_EVIDENCE_ID_REQUIRED'
        });
      }

      if (!cleanWillId) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request: willId is mandatory and must be a non-empty string.',
          blockerCode: 'ERR_WILL_BINDING_REQUIRED'
        });
      }

      if (!cleanStorageId) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request: documentStorageId is mandatory.',
          blockerCode: 'ERR_INVALID_STORAGE_ID'
        });
      }

      // 6. Strict Storage Path Validation against Expected Structure
      // Expected: users/{userId}/wills/{willId}/evidence/{filename}
      const expectedPrefix = `users/${auth.uid}/wills/${cleanWillId}/evidence/`;
      if (
        !cleanStorageId.startsWith(expectedPrefix) ||
        cleanStorageId.length <= expectedPrefix.length ||
        cleanStorageId.includes('..') ||
        cleanStorageId.includes('\\')
      ) {
        return res.status(403).json({
          success: false,
          error: `Forbidden storage path. Path must match expected structure: users/${auth.uid}/wills/${cleanWillId}/evidence/<filename>`,
          blockerCode: 'ERR_FORBIDDEN_STORAGE_PATH'
        });
      }

      // 7. Firestore Will Ownership Verification (P0-3: Authorization)
      if (!db || typeof db.collection !== 'function') {
        return res.status(500).json({
          success: false,
          error: 'Firestore database is unavailable.',
          blockerCode: 'ERR_DB_UNAVAILABLE'
        });
      }

      let willDoc;
      try {
        willDoc = await db.collection('wills').doc(cleanWillId).get();
      } catch (dbErr) {
        console.error('[Firestore Will Lookup Error]', dbErr.message);
        return res.status(500).json({
          success: false,
          error: 'Failed to access will repository.',
          blockerCode: 'ERR_WILL_LOOKUP_FAILED'
        });
      }

      if (!willDoc.exists) {
        return res.status(404).json({
          success: false,
          error: `Will '${cleanWillId}' does not exist.`,
          blockerCode: 'ERR_WILL_NOT_FOUND'
        });
      }

      const willData = willDoc.data() || {};
      const willOwnerUid = willData.userId || willData.ownerId || willData.uid;
      if (willOwnerUid !== auth.uid) {
        return res.status(403).json({
          success: false,
          error: `Forbidden: Authenticated user '${auth.uid}' is not the owner of will '${cleanWillId}'. Cross-user access is prohibited.`,
          blockerCode: 'ERR_FORBIDDEN_WILL_ACCESS'
        });
      }

      // 8. Private Cloud Storage Retrieval & Generation Pinning (P0-2, P0-3)
      let fileBytes;
      let generation;
      try {
        const bucket = admin.storage().bucket();
        const file = bucket.file(cleanStorageId);
        const [exists] = await file.exists();
        if (!exists) {
          return res.status(404).json({
            success: false,
            error: `Evidence document '${cleanStorageId}' was not found in private storage repository.`,
            blockerCode: 'ERR_STORAGE_OBJECT_NOT_FOUND'
          });
        }

        const [metadata] = await file.getMetadata();
        const customMeta = metadata.metadata || {};

        const metaUserId = customMeta.userId ? String(customMeta.userId).trim() : null;
        const metaWillId = customMeta.willId ? String(customMeta.willId).trim() : null;

        // Mandatory metadata existence check: missing or empty metadata strictly fails closed
        if (!metaUserId || !metaWillId) {
          return res.status(403).json({
            success: false,
            error: 'Storage object is missing mandatory ownership metadata (userId and willId). Direct download prohibited.',
            blockerCode: 'ERR_STORAGE_METADATA_MISSING'
          });
        }

        if (metaUserId !== auth.uid) {
          return res.status(403).json({
            success: false,
            error: `Storage object belongs to user '${metaUserId}', not authenticated user '${auth.uid}'.`,
            blockerCode: 'ERR_CROSS_USER_DOCUMENT_STORAGE'
          });
        }

        if (metaWillId !== cleanWillId) {
          return res.status(403).json({
            success: false,
            error: `Storage object is bound to will '${metaWillId}', not requested will '${cleanWillId}'.`,
            blockerCode: 'ERR_CROSS_WILL_DOCUMENT_STORAGE'
          });
        }

        // Require valid positive GCS generation (no defaulting to '1' when missing)
        generation = String(metadata.generation || '');
        if (!/^[1-9]\d*$/.test(generation)) {
          return res.status(400).json({
            success: false,
            error: 'Storage object is missing valid positive integer generation.',
            blockerCode: 'ERR_INVALID_STORAGE_GENERATION'
          });
        }

        // Pinned download to exact generation
        const generationPinnedFile = bucket.file(cleanStorageId, { generation });
        const [downloaded] = await generationPinnedFile.download();
        if (!downloaded || downloaded.length === 0) {
          return res.status(400).json({
            success: false,
            error: 'Stored document object contains 0 bytes.',
            blockerCode: 'ERR_EMPTY_DOCUMENT_BYTES'
          });
        }
        fileBytes = downloaded;
      } catch (storageErr) {
        console.error('[Cloud Storage Retrieval Error]', storageErr.message);
        return res.status(500).json({
          success: false,
          error: `Failed to retrieve document from private storage: ${storageErr.message}`,
          blockerCode: 'ERR_STORAGE_RETRIEVAL_FAILED'
        });
      }

      // 9. Issue Authenticated Server Context Token (post-authentication and ownership verification)
      const authenticatedServerContext = await issueAuthenticatedServerContext({
        auth,
        willId: cleanWillId,
        db,
        purpose: 'EVIDENCE_VERIFICATION'
      });

      // Sanitize reviewer
      const sanitizedReviewer = reviewer ? {
        verifiedBy: (reviewer.verifiedBy || '').trim(),
        reviewerRole: (reviewer.reviewerRole || '').trim(),
        enrollmentNumber: (reviewer.enrollmentNumber || reviewer.barEnrollmentNumber || '').trim(),
        reviewedAt: reviewer.reviewedAt || null
      } : {};

      // 10. Authoritative Verification Engine with Mandatory Firestore Persistence
      const ticket = await registerAndVerifyEvidence({
        authenticatedServerContext,
        documentStorageId: cleanStorageId,
        evidenceId: cleanEvidenceId,
        documentMetadata: documentMetadata || {},
        reviewer: sanitizedReviewer,
        subjectId,
        parcelId,
        documentVersion: Number(documentVersion) || 1,
        storageGeneration: generation,
        claimedStatutoryFact,
        statutoryAttestationId,
        documentBytes: fileBytes,
        db
      });

      // 11. Issue Authenticated Server Context Token for downstream legal evaluation
      const legalEvaluationContext = await issueAuthenticatedServerContext({
        auth,
        willId: cleanWillId,
        db,
        purpose: 'LEGAL_EVALUATION'
      });

      return res.status(200).json({
        success: true,
        ticket,
        legalEvaluationContext
      });
    } catch (error) {
      console.error('[Evidence Verification Error]', error.message);
      return res.status(500).json({
        success: false,
        error: error.message || 'Evidence verification failed.',
        blockerCode: 'ERR_VERIFICATION_FAILED'
      });
    }
  };
}

const defaultHandler = createVerifyEvidenceHandler();
module.exports = defaultHandler;
module.exports.default = defaultHandler;
module.exports.createVerifyEvidenceHandler = createVerifyEvidenceHandler;
