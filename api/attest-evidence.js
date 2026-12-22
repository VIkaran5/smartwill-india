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
const { computePinnedStorageHash, verifyAuthorizedReviewer } = require('../functions/evidenceVerificationEngine.cjs');
const {
  commitDispatcherAssignmentOp,
  commitEvidenceAttestation,
  authorizeEvidenceDownloadRead,
  commitKeyGovernanceRevocation,
  registerIsolatedTestEnv,
  resolveRuntimeDeploymentPolicy,
  rejectForbiddenOrDormantToken
} = require('../functions/track1Persistence.internal.cjs');

const MAX_REVIEW_DOWNLOAD_BYTES = 3_670_016; // 3.5 MB ceiling (CF-08)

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
      const body = req.body || {};
      if (body.authenticatedServerContext !== undefined || body.legalEvaluationContext !== undefined || body._testDb !== undefined || body._testBucket !== undefined) {
        rejectForbiddenOrDormantToken(body.authenticatedServerContext || body.legalEvaluationContext, 'attest-evidence');
        return res.status(403).json({
          success: false,
          error: 'External context tokens and test overrides are prohibited on /api/attest-evidence.',
          blockerCode: 'ERR_FLOW_B_TOKEN_FORBIDDEN'
        });
      }

      const runtimePolicy = resolveRuntimeDeploymentPolicy();
      if ((testDeps.db || testDeps.bucket) && !runtimePolicy.allowTestDouble) {
        return res.status(403).json({
          success: false,
          error: 'Test dependency overrides are forbidden outside isolated unit tests.',
          blockerCode: 'ERR_TEST_DOUBLE_FORBIDDEN'
        });
      }
      let effectiveBucket = null;
      if (runtimePolicy.allowTestDouble && testDeps.bucket) {
        effectiveBucket = testDeps.bucket;
      } else if (defaultAdmin && Array.isArray(defaultAdmin.apps) && defaultAdmin.apps.length > 0 && defaultAdmin.storage) {
        const appOpts = defaultAdmin.app().options || {};
        const explicitBucketName = appOpts.storageBucket || process.env.FIREBASE_STORAGE_BUCKET || (appOpts.projectId ? `${appOpts.projectId}.appspot.com` : undefined);
        effectiveBucket = explicitBucketName ? defaultAdmin.storage().bucket(explicitBucketName) : defaultAdmin.storage().bucket();
      }
      const isolatedEnv = (runtimePolicy.allowTestDouble && effectiveDb && effectiveDb !== defaultDb)
        ? registerIsolatedTestEnv({ db: effectiveDb, bucket: effectiveBucket })
        : null;

      const action = typeof body.action === 'string' && body.action.trim() ? body.action.trim().toUpperCase() : 'ATTEST';

      if (action === 'ASSIGN_REVIEWER' || action === 'REASSIGN_REVIEWER' || action === 'REVOKE_ASSIGNMENT') {
        const result = await commitDispatcherAssignmentOp({
          action,
          dispatcherUid: auth.uid,
          willId: String(body.willId || '').trim(),
          evidenceId: String(body.evidenceId || '').trim(),
          reviewerUid: body.reviewerUid ? String(body.reviewerUid).trim() : null,
          ttlHours: body.ttlHours,
          reason: body.reason ? String(body.reason).trim() : '',
          _isolatedEnv: isolatedEnv
        });
        return res.status(200).json({ success: true, ...result });
      }

      if (action === 'REVOKE_REVIEWER' || action === 'REVOKE_ATTESTATION' || action === 'REVOKE_SIGNING_KEY') {
        const revRes = await commitKeyGovernanceRevocation({
          actorUid: auth.uid,
          action,
          targetId: String(body.targetId || '').trim(),
          reason: body.reason ? String(body.reason).trim() : '',
          _isolatedEnv: isolatedEnv
        });
        return res.status(200).json({ success: true, ...revRes });
      }

      if (action === 'GET_REVIEW_DOWNLOAD') {
        const cleanWillId = String(body.willId || '').trim();
        const cleanEvId = String(body.evidenceId || '').trim();
        if (!cleanWillId || !cleanEvId || cleanEvId.includes('/')) {
          return res.status(400).json({ success: false, error: 'willId and valid evidenceId required.', blockerCode: 'ERR_INVALID_EVIDENCE_ID' });
        }
        if (!effectiveBucket || typeof effectiveBucket.file !== 'function') {
          return res.status(500).json({ success: false, error: 'Storage repository is unavailable.', blockerCode: 'ERR_STORAGE_BUCKET_REQUIRED' });
        }
        const dlBucketName = String(effectiveBucket.name || '').trim();
        if (!dlBucketName) {
          return res.status(500).json({ success: false, error: 'Authoritative storageBucket is required.', blockerCode: 'ERR_STORAGE_BUCKET_REQUIRED' });
        }
        const dlAuth = await authorizeEvidenceDownloadRead({
          reviewerUid: auth.uid,
          willId: cleanWillId,
          evidenceId: cleanEvId,
          _isolatedEnv: isolatedEnv
        });
        if (dlAuth.storageBucket !== dlBucketName) {
          return res.status(403).json({ success: false, error: 'ERR_STORED_EVIDENCE_MISMATCH: Evidence bucket does not match active storage bucket.', blockerCode: 'ERR_STORED_EVIDENCE_MISMATCH' });
        }
        const file = effectiveBucket.file(dlAuth.storagePath, { generation: dlAuth.storageGeneration });
        const [meta] = await file.getMetadata();
        const fileSize = Number(meta && meta.size ? meta.size : 0);
        if (fileSize > MAX_REVIEW_DOWNLOAD_BYTES) {
          return res.status(413).json({ success: false, error: 'Evidence file exceeds 3.5 MB review download ceiling.', blockerCode: 'ERR_DOWNLOAD_SIZE_EXCEEDED' });
        }
        const [bytes] = await file.download();
        if (!bytes || bytes.length > MAX_REVIEW_DOWNLOAD_BYTES) {
          return res.status(413).json({ success: false, error: 'Evidence payload exceeds 3.5 MB ceiling.', blockerCode: 'ERR_DOWNLOAD_SIZE_EXCEEDED' });
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `attachment; filename="evidence-${cleanEvId}.bin"`);
        res.setHeader('Cache-Control', 'no-store, max-age=0');
        return res.status(200).json({
          success: true,
          storagePath: dlAuth.storagePath,
          storageGeneration: dlAuth.storageGeneration,
          byteLength: bytes.length,
          contentBase64: bytes.toString('base64')
        });
      }

      const {
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        reviewerConfirmed,
        attestedMetadata
      } = body;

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

      if (!VALID_STATUTORY_FACTS.includes(claimedStatutoryFact.trim())) {
        return res.status(400).json({
          success: false,
          error: `INVALID_STATUTORY_FACT: '${claimedStatutoryFact}' is not an authorized statutory fact code.`,
          blockerCode: 'ERR_INVALID_STATUTORY_FACT'
        });
      }

      if (!effectiveBucket || typeof effectiveBucket.file !== 'function') {
        return res.status(500).json({
          success: false,
          error: 'Storage repository is unavailable.',
          blockerCode: 'ERR_STORAGE_BUCKET_REQUIRED'
        });
      }

      const cleanWillId = willId.trim();
      const cleanEvidenceId = evidenceId.trim();

      // Pre-tx verification & generation-pinned storage byte hashing (per R1 retry rules)
      await verifyAuthorizedReviewer({ auth, reviewerEnrollmentNumber: reviewerEnrollmentNumber.trim(), db: effectiveDb });
      let evSnap = await effectiveDb.collection('wills').doc(cleanWillId).collection('evidence').doc(cleanEvidenceId).get();
      if (!evSnap || !evSnap.exists) {
        evSnap = await effectiveDb.collection('wills').doc(cleanWillId).collection('evidenceUploads').doc(cleanEvidenceId).get();
      }
      if (!evSnap || !evSnap.exists) {
        return res.status(404).json({ success: false, error: 'EVIDENCE_NOT_FOUND', blockerCode: 'EVIDENCE_NOT_FOUND' });
      }
      const evData = (typeof evSnap.data === 'function' ? evSnap.data() : evSnap) || {};
      const storagePath = String(evData.storagePath || '').trim();
      const generation = String(evData.storageGeneration || evData.generation || '').trim();
      if (!storagePath || !/^[1-9]\d*$/.test(generation)) {
        return res.status(400).json({ success: false, error: 'ERR_UNVERIFIED_STORAGE_OBJECT', blockerCode: 'ERR_UNVERIFIED_STORAGE_OBJECT' });
      }
      const pinnedServerHash = await computePinnedStorageHash({ bucket: effectiveBucket, storagePath, generation });

      const pinnedStorageBucket = String((effectiveBucket && effectiveBucket.name) || '').trim();
      if (!pinnedStorageBucket) {
        return res.status(500).json({ success: false, error: 'Authoritative storageBucket is mandatory for attestation.', blockerCode: 'ERR_STORAGE_BUCKET_REQUIRED' });
      }
      const attestation = await commitEvidenceAttestation({
        reviewerUid: auth.uid,
        willId: cleanWillId,
        evidenceId: cleanEvidenceId,
        claimedStatutoryFact: claimedStatutoryFact.trim(),
        reviewerEnrollmentNumber: reviewerEnrollmentNumber.trim(),
        attestedMetadata: attestedMetadata || {},
        pinnedServerHash,
        pinnedStoragePath: storagePath,
        pinnedStorageGeneration: generation,
        pinnedStorageBucket,
        _isolatedEnv: isolatedEnv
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
      if (err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500) {
        return res.status(err.statusCode).json({
          success: false,
          error: msg,
          blockerCode: err.code || (msg.startsWith('ERR_') ? msg.split(':')[0] : 'ERR_ATTESTATION_REJECTED')
        });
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
