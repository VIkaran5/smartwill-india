/**
 * SmartWill India — Evidence Verification Cloud Function
 * 
 * Firebase Cloud Function for trusted backend evidence verification.
 * Authenticates user tokens, verifies Firestore will ownership, verifies Cloud Storage
 * object ownership, retrieves raw bytes from private bucket, verifies reviewer credentials,
 * and records immutable verification tickets in Firestore.
 * 
 * Version: 2.1.3 (Revision 13 Forensic Standard)
 */

let functions;
try {
  functions = require('firebase-functions');
} catch (e) {
  // Graceful fallback for root unit test environments where functions/ has separate package.json
  functions = {
    https: {
      onCall: (fn) => {
        const handler = (data, context) => fn(data, context);
        handler.run = fn;
        return handler;
      },
      HttpsError: class HttpsError extends Error {
        constructor(code, message) {
          super(message);
          this.code = code;
          this.name = 'HttpsError';
        }
      }
    }
  };
}

const admin = require('firebase-admin');
const { computeSha256 } = require('./evidenceVerificationEngine.cjs');
const {
  commitVerifyEvidenceRoute,
  registerIsolatedTestEnv,
  resolveRuntimeDeploymentPolicy,
  rejectForbiddenOrDormantToken
} = require('./track1Persistence.internal.cjs');

if (!admin.apps.length) {
  admin.initializeApp();
}

/**
 * Callable Cloud Function: verifyEvidence
 * 
 * Enforces:
 * 1. Mandatory Firebase Authentication
 * 2. Firestore Will Ownership Verification (Authorization)
 * 3. Rejection of client-supplied document bytes
 * 4. Private Storage retrieval & ownership audit
 * 5. Immutable ticket persistence in Firestore
 */
exports.verifyEvidence = functions.https.onCall(async (data, context) => {
  // 1. Mandatory Firebase Authentication
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError(
      'unauthenticated',
      'ERR_UNAUTHENTICATED_REQUEST: Evidence verification requires an authenticated Firebase user session.'
    );
  }

  // 2. Reject client-supplied raw bytes & forbidden tokens/overrides unconditionally
  if (data && data.documentBytes !== undefined) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'ERR_CLIENT_BYTES_PROHIBITED: Submitting raw document bytes from client payload is strictly prohibited. Documents must be retrieved from private cloud storage.'
    );
  }
  if (data && (data._testDb !== undefined || data._testBucket !== undefined)) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'ERR_TEST_DOUBLE_FORBIDDEN: Caller-supplied _testDb or _testBucket overrides are strictly prohibited.'
    );
  }
  if (data && (data.authenticatedServerContext !== undefined || data.legalEvaluationContext !== undefined)) {
    rejectForbiddenOrDormantToken(data.authenticatedServerContext || data.legalEvaluationContext, 'verifyEvidence');
    throw new functions.https.HttpsError(
      'permission-denied',
      'ERR_FLOW_B_TOKEN_FORBIDDEN: Callable verifyEvidence runs Flow B and forbids external EVIDENCE_VERIFICATION tokens.'
    );
  }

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
  } = data || {};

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
      throw new functions.https.HttpsError(
        'invalid-argument',
        'ERR_INVALID_EVIDENCE_ID: evidenceId must be a valid Firestore document ID without path separators.'
      );
    }
    cleanEvidenceId = evidenceId.trim();
  }

  const statutoryAttestationId = data.statutoryAttestationId || (typeof data.statutoryAttestation === 'string' ? data.statutoryAttestation : null) || null;
  if (statutoryAttestationId && !cleanEvidenceId) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'ERR_EVIDENCE_ID_REQUIRED: evidenceId is mandatory when statutoryAttestationId is supplied.'
    );
  }

  if (!cleanWillId) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'ERR_WILL_BINDING_REQUIRED: Evidence must be bound to a specific will identifier.'
    );
  }

  if (!cleanStorageId) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'ERR_INVALID_STORAGE_ID: Storage identifier is mandatory.'
    );
  }

  const runtimePolicy = resolveRuntimeDeploymentPolicy();
  const isolatedEnv = (runtimePolicy.allowTestDouble && context && context.db)
    ? registerIsolatedTestEnv({ db: context.db, bucket: context.bucket || null })
    : null;
  const db = (runtimePolicy.allowTestDouble && context && context.db)
    ? context.db
    : admin.firestore();

  // 3. Firestore Will Ownership Verification (P0-3: Authorization)
  let willDoc;
  try {
    willDoc = await db.collection('wills').doc(cleanWillId).get();
  } catch (err) {
    console.error('[Firestore Will Lookup Error]', err.message);
    throw new functions.https.HttpsError('internal', 'ERR_WILL_LOOKUP_FAILED: Failed to verify will record.');
  }

  if (!willDoc.exists) {
    throw new functions.https.HttpsError(
      'not-found',
      `ERR_WILL_NOT_FOUND: Will '${cleanWillId}' does not exist.`
    );
  }

  const willData = willDoc.data() || {};
  const willOwnerUid = willData.userId || willData.ownerId || willData.uid;
  if (willOwnerUid !== context.auth.uid) {
    throw new functions.https.HttpsError(
      'permission-denied',
      `ERR_FORBIDDEN_WILL_ACCESS: Authenticated user '${context.auth.uid}' is not the owner of will '${cleanWillId}'. Cross-user access is prohibited.`
    );
  }

  // 4. Private Cloud Storage Retrieval & Ownership Audit (P0-2, P0-3)
  let fileBytes;
  let actualStorageGeneration = '1';
  let actualBucketName = null;
  try {
    // Validate storage path against path traversal
    if (cleanStorageId.includes('..') || cleanStorageId.startsWith('/') || cleanStorageId.includes('\\')) {
      throw new functions.https.HttpsError(
        'invalid-argument',
        'ERR_FORBIDDEN_STORAGE_PATH: Invalid storage identifier path. Directory traversal is prohibited.'
      );
    }

    const bucket = (runtimePolicy.allowTestDouble && context && context.bucket)
      ? context.bucket
      : admin.storage().bucket();
    actualBucketName = String((bucket && bucket.name) || process.env.FIREBASE_STORAGE_BUCKET || '').trim() || null;
    if (!actualBucketName) {
      throw new functions.https.HttpsError(
        'invalid-argument',
        'ERR_STORAGE_BUCKET_REQUIRED: Authoritative storageBucket is mandatory for evidence verification.'
      );
    }
    const file = bucket.file(cleanStorageId);
    const [exists] = await file.exists();
    if (!exists) {
      throw new functions.https.HttpsError(
        'not-found',
        `ERR_STORAGE_OBJECT_NOT_FOUND: Evidence document '${cleanStorageId}' was not found in private storage repository.`
      );
    }

    const [metadata] = await file.getMetadata();
    const customMeta = metadata.metadata || {};

    const metaUserId = customMeta.userId ? String(customMeta.userId).trim() : null;
    const metaWillId = customMeta.willId ? String(customMeta.willId).trim() : null;

    // Mandatory metadata existence check: missing or empty metadata strictly fails closed
    if (!metaUserId || !metaWillId) {
      throw new functions.https.HttpsError(
        'permission-denied',
        'ERR_STORAGE_METADATA_MISSING: Storage object is missing mandatory ownership metadata (userId and willId). Direct download prohibited.'
      );
    }

    // Verify storage object ownership matches authenticated user and will
    if (metaUserId !== context.auth.uid) {
      throw new functions.https.HttpsError(
        'permission-denied',
        `ERR_CROSS_USER_DOCUMENT_STORAGE: Storage object belongs to user '${metaUserId}', not authenticated user '${context.auth.uid}'.`
      );
    }
    if (metaWillId !== cleanWillId) {
      throw new functions.https.HttpsError(
        'permission-denied',
        `ERR_CROSS_WILL_DOCUMENT_STORAGE: Storage object is bound to will '${metaWillId}', not requested will '${cleanWillId}'.`
      );
    }

    actualStorageGeneration = metadata.generation || metadata.metageneration || '1';

    const [downloaded] = await file.download();
    if (!downloaded || downloaded.length === 0) {
      throw new functions.https.HttpsError(
        'invalid-argument',
        'ERR_EMPTY_DOCUMENT_BYTES: Stored document object contains 0 bytes.'
      );
    }
    fileBytes = downloaded;
  } catch (storageErr) {
    if (storageErr.code && storageErr.message && storageErr.message.startsWith('ERR_')) {
      throw storageErr;
    }
    console.error('[Cloud Storage Retrieval Error]', storageErr.message);
    throw new functions.https.HttpsError('internal', `ERR_STORAGE_RETRIEVAL_FAILED: ${storageErr.message}`);
  }

  // Sanitize reviewer: strip client-supplied booleans
  const sanitizedReviewer = reviewer ? {
    verifiedBy: (reviewer.verifiedBy || '').trim(),
    reviewerRole: (reviewer.reviewerRole || '').trim(),
    enrollmentNumber: (reviewer.enrollmentNumber || reviewer.barEnrollmentNumber || '').trim(),
    reviewedAt: reviewer.reviewedAt || null
  } : {};

  // 5. Flow B Atomic Domain Commit (zero dummy EVIDENCE_VERIFICATION v1 token)
  try {
    const serverComputedHash = computeSha256(fileBytes);
    const { ticket, legalEvaluationContext } = await commitVerifyEvidenceRoute({
      authenticatedUid: context.auth.uid,
      willId: cleanWillId,
      documentStorageId: cleanStorageId,
      evidenceId: cleanEvidenceId,
      documentMetadata: documentMetadata || {},
      reviewer: sanitizedReviewer,
      subjectId,
      parcelId,
      documentVersion: Number(documentVersion) || 1,
      storageGeneration: actualStorageGeneration,
      storageBucket: actualBucketName,
      serverComputedHash,
      claimedStatutoryFact,
      statutoryAttestationId,
      _isolatedEnv: isolatedEnv
    });

    return {
      success: true,
      ticket,
      legalEvaluationContext
    };
  } catch (err) {
    console.error('[Cloud Function Evidence Verification Error]', err.message);
    if (err.statusCode === 403) throw new functions.https.HttpsError('permission-denied', err.message);
    if (err.statusCode === 404) throw new functions.https.HttpsError('not-found', err.message);
    if (err.statusCode === 400) throw new functions.https.HttpsError('invalid-argument', err.message);
    throw new functions.https.HttpsError('internal', err.message);
  }
});
