/**
 * SmartWill India — Evidence Upload Registration Endpoint (Vercel Serverless Function)
 *
 * Atomically registers completed evidence uploads into Firestore after verifying
 * Firebase authentication, Will ownership, and Cloud Storage object metadata & generation.
 * Handles concurrent upload races with idempotent success on identical generations
 * and HTTP 409 Conflict on differing generations. Zero file deletion on failure.
 *
 * POST /api/register-upload
 * Headers:
 *   Authorization: Bearer <Firebase_ID_Token>
 *   Content-Type: application/json
 *
 * Body:
 *   {
 *     "willId": "will-123",
 *     "storagePath": "users/<uid>/wills/will-123/evidence/doc.pdf",
 *     "uploadId": "upload-abc" (optional)
 *   }
 *
 * Version: 2.1.5 (Revision 14.1 Forensic Standard)
 */

const crypto = require('crypto');
const { admin: defaultAdmin, db: defaultDb } = require('./_lib/firebase');
const { handleCORS, enforcePost, verifyAuth: defaultVerifyAuth, checkRateLimit } = require('./_lib/middleware');
const { computePinnedStorageHash } = require('../functions/evidenceVerificationEngine.cjs');

/**
 * Factory for creating an upload registration handler with isolated dependencies for testing.
 * @param {Object} [deps]
 * @param {Object} [deps.admin]
 * @param {Object} [deps.db]
 * @param {Function} [deps.verifyAuth]
 * @returns {Function} Express/Vercel request handler
 */
function createRegisterUploadHandler({
  admin = defaultAdmin,
  db = defaultDb,
  verifyAuth = defaultVerifyAuth
} = {}) {
  return async function handler(req, res) {
    // 1. CORS Preflight
    if (handleCORS(req, res)) return res.status(200).end();

    // 2. Enforce POST Method
    if (enforcePost(req, res)) return;

    // 3. Authenticate User via Firebase ID Token
    const auth = await verifyAuth(req, res);
    if (!auth) return;

    // 4. Rate Limiting (30 upload registrations per minute per user)
    if (checkRateLimit(req, res, {
      windowMs: 60000,
      max: 30,
      keyPrefix: 'register-upload',
      identifier: auth.uid,
      message: 'Too many upload registration requests. Please wait.'
    })) return;

    try {
      const { willId, storagePath, uploadId } = req.body || {};
      const cleanWillId = (willId || '').trim();
      const cleanStoragePath = (storagePath || '').trim();

      if (!cleanWillId) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request: willId is mandatory.',
          blockerCode: 'ERR_WILL_BINDING_REQUIRED'
        });
      }

      if (!cleanStoragePath) {
        return res.status(400).json({
          success: false,
          error: 'Invalid request: storagePath is mandatory.',
          blockerCode: 'ERR_INVALID_STORAGE_PATH'
        });
      }

      // 4b. Validate client-supplied uploadId format if provided (P1: Reject slashes/special chars)
      const suppliedUploadId = typeof uploadId === 'string' ? uploadId.trim() : '';
      if (suppliedUploadId && !/^[A-Za-z0-9_-]{1,128}$/.test(suppliedUploadId)) {
        return res.status(400).json({
          success: false,
          error: 'ERR_INVALID_EVIDENCE_ID: uploadId must be alphanumeric with dashes or underscores (1-128 chars) and contain no slashes.',
          blockerCode: 'ERR_INVALID_EVIDENCE_ID'
        });
      }

      // 5. Validate Storage Path Structure
      const expectedPrefix = `users/${auth.uid}/wills/${cleanWillId}/evidence/`;
      if (
        !cleanStoragePath.startsWith(expectedPrefix) ||
        cleanStoragePath.length <= expectedPrefix.length ||
        cleanStoragePath.includes('..') ||
        cleanStoragePath.includes('\\')
      ) {
        return res.status(403).json({
          success: false,
          error: `Forbidden storage path. Path must match expected structure: users/${auth.uid}/wills/${cleanWillId}/evidence/<filename>`,
          blockerCode: 'ERR_FORBIDDEN_STORAGE_PATH'
        });
      }

      // 6. Require Firestore
      if (!db || typeof db.runTransaction !== 'function') {
        return res.status(500).json({
          success: false,
          error: 'Firestore database is unavailable.',
          blockerCode: 'ERR_DB_UNAVAILABLE'
        });
      }

      // 7. Verify Will Existence and Ownership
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
          error: `Forbidden: Authenticated user '${auth.uid}' is not the owner of will '${cleanWillId}'.`,
          blockerCode: 'ERR_FORBIDDEN_WILL_ACCESS'
        });
      }

      // 8. Verify GCS Object Existence and Metadata
      let generation;
      let serverComputedHash;
      try {
        const bucket = admin.storage().bucket();
        const file = bucket.file(cleanStoragePath);
        const [exists] = await file.exists();
        if (!exists) {
          return res.status(404).json({
            success: false,
            error: `Evidence document '${cleanStoragePath}' does not exist in storage.`,
            blockerCode: 'ERR_STORAGE_OBJECT_NOT_FOUND'
          });
        }

        const [metadata] = await file.getMetadata();
        const customMeta = metadata.metadata || {};

        const metaUserId = customMeta.userId ? String(customMeta.userId).trim() : null;
        const metaWillId = customMeta.willId ? String(customMeta.willId).trim() : null;

        if (!metaUserId || !metaWillId) {
          return res.status(403).json({
            success: false,
            error: 'Storage object is missing mandatory ownership metadata (userId and willId).',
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

        generation = String(metadata.generation || '');
        if (!/^[1-9]\d*$/.test(generation)) {
          return res.status(400).json({
            success: false,
            error: 'Storage object is missing valid positive integer generation.',
            blockerCode: 'ERR_INVALID_STORAGE_GENERATION'
          });
        }

        // Compute binary SHA-256 hash directly from the pinned storage object bytes
        const storageGeneration = String(generation);

        serverComputedHash = await computePinnedStorageHash({
          bucket,
          storagePath: cleanStoragePath,
          generation: storageGeneration
        });

        if (
          typeof serverComputedHash !== 'string' ||
          !/^[a-f0-9]{64}$/i.test(serverComputedHash)
        ) {
          throw new Error('ERR_INVALID_SERVER_HASH');
        }
      } catch (storageErr) {
        console.error('[Cloud Storage Verification Error]', storageErr.message);
        return res.status(500).json({
          success: false,
          error: `Failed to inspect storage object: ${storageErr.message}`,
          blockerCode: 'ERR_STORAGE_RETRIEVAL_FAILED'
        });
      }

      // 9. Transactional Registration in Firestore
      const uploadDocId = suppliedUploadId ||
        crypto.createHash('sha256').update(cleanStoragePath).digest('hex');

      const uploadRef = db
        .collection('wills')
        .doc(cleanWillId)
        .collection('evidence')
        .doc(uploadDocId);

      let status;
      try {
        status = await db.runTransaction(async transaction => {
          const snapshot = await transaction.get(uploadRef);

          if (snapshot.exists) {
            const existing = (typeof snapshot.data === 'function' ? snapshot.data() : snapshot) || {};
            const existingGen = existing.storageGeneration || existing.generation;

            if (String(existingGen) !== String(generation)) {
              const error = new Error('ERR_UPLOAD_GENERATION_CONFLICT');
              error.statusCode = 409;
              throw error;
            }

            return 'ALREADY_REGISTERED';
          }

          transaction.create(uploadRef, {
            evidenceId: uploadDocId,
            userId: auth.uid,
            willId: cleanWillId,
            storagePath: cleanStoragePath,
            storageGeneration: String(generation),
            generation: String(generation),
            serverComputedHash,
            verifiedByServer: true,
            registeredAt: new Date().toISOString()
          });

          return 'REGISTERED';
        });
      } catch (txErr) {
        if (txErr.statusCode === 409 || txErr.message === 'ERR_UPLOAD_GENERATION_CONFLICT') {
          return res.status(409).json({
            success: false,
            error: 'Upload generation conflict: A different generation is already registered for this evidence upload.',
            blockerCode: 'ERR_UPLOAD_GENERATION_CONFLICT'
          });
        }
        console.error('[Upload Registration Transaction Error]', txErr.message);
        return res.status(500).json({
          success: false,
          error: `Database registration transaction failed: ${txErr.message}`,
          blockerCode: 'ERR_PERSISTENCE_FAILED'
        });
      }

      return res.status(200).json({
        success: true,
        status,
        generation: String(generation),
        storageGeneration: String(generation),
        uploadId: uploadDocId,
        evidenceId: uploadDocId,
        serverComputedHash
      });
    } catch (error) {
      console.error('[Upload Registration Error]', error.message);
      return res.status(500).json({
        success: false,
        error: error.message || 'Upload registration failed.',
        blockerCode: 'ERR_REGISTRATION_FAILED'
      });
    }
  };
}

const defaultHandler = createRegisterUploadHandler();
module.exports = defaultHandler;
module.exports.default = defaultHandler;
module.exports.createRegisterUploadHandler = createRegisterUploadHandler;
