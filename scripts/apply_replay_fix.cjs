const fs = require('fs');
const path = require('path');

const targetFile = path.resolve(__dirname, '../api/verify-download.js');
let content = fs.readFileSync(targetFile, 'utf8');

// Normalize line endings to LF for replacement, then restore original
const isCRLF = content.includes('\r\n');
content = content.replace(/\r\n/g, '\n');

// 1. Replace the replay block and transaction write
const oldReplayBlock = `      if (issuanceDoc.exists) {
        const existing = issuanceDoc.data() || {};
        if (existing.userId !== auth.uid || existing.willId !== willId ||
            existing.orderId !== orderId || existing.snapshotHash !== claims.snapshotHash ||
            existing.evaluationId !== cleanEvaluationId) {
          throw new Error('ERR_TOKEN_REPLAY_ATTACK');
        }
        transaction.update(issuanceRef, {
          lastAuthorizedAt: serverTimestamp,
          authorizationCount: (existing.authorizationCount || 1) + 1
        });
        return { retry: true, evaluationId: existing.evaluationId || cleanEvaluationId };
      }

      transaction.set(issuanceRef, {
        jti: claims.jti,
        userId: auth.uid,
        willId,
        orderId,
        evaluationId: cleanEvaluationId,
        snapshotHash: claims.snapshotHash,
        status: 'AUTHORIZED_FOR_CLIENT_RENDER',
        authorizedAt: serverTimestamp,
        lastAuthorizedAt: serverTimestamp,
        authorizationCount: 1
      });
      return { retry: false, evaluationId: cleanEvaluationId };`;

const newReplayBlock = `      // A JTI is a one-time issuance authorization. Never turn a replay
      // into another successful authorization, even when every claim matches.
      if (issuanceDoc.exists) {
        throw new Error('ERR_TOKEN_ALREADY_CONSUMED');
      }

      const issuanceRecord = {
        jti: claims.jti,
        userId: auth.uid,
        willId,
        orderId,
        evaluationId: cleanEvaluationId,
        snapshotHash: claims.snapshotHash,
        status: 'AUTHORIZED_FOR_CLIENT_RENDER',
        authorizedAt: serverTimestamp,
        consumedAt: serverTimestamp
      };

      // Use create semantics so Firestore rejects an already-existing JTI.
      // The transaction has already read issuanceRef; contention causes a
      // transaction retry, which then observes exists and fails closed.
      transaction.create(issuanceRef, issuanceRecord);
      return { retry: false, evaluationId: cleanEvaluationId };`;

if (!content.includes(oldReplayBlock)) {
  console.error('ERROR: oldReplayBlock not found!');
  process.exit(1);
}
content = content.replace(oldReplayBlock, newReplayBlock);

// 2. Remove isRetry from response
const oldResponse = `    return res.status(200).json({
      authorized: true,
      orderId,
      willId,
      jti: claims.jti,
      evaluationId: cleanEvaluationId,
      snapshotHash: claims.snapshotHash,
      authorizationStatus: 'AUTHORIZED_FOR_CLIENT_RENDER',
      isRetry: result.retry,
      verifiedAt: Date.now()
    });`;

const newResponse = `    return res.status(200).json({
      authorized: true,
      orderId,
      willId,
      jti: claims.jti,
      evaluationId: cleanEvaluationId,
      snapshotHash: claims.snapshotHash,
      authorizationStatus: 'AUTHORIZED_FOR_CLIENT_RENDER',
      verifiedAt: Date.now()
    });`;

if (!content.includes(oldResponse)) {
  console.error('ERROR: oldResponse not found!');
  process.exit(1);
}
content = content.replace(oldResponse, newResponse);

// 3. Update catch error handling with ERR_TOKEN_ALREADY_CONSUMED -> 409
const oldCatch = `    const known = new Set([
      'ERR_ORDER_NOT_FOUND', 'ERR_WILL_NOT_FOUND', 'ERR_ORDER_OWNER_MISMATCH',
      'ERR_PAYMENT_NOT_VERIFIED', 'ERR_ORDER_WILL_MISMATCH', 'ERR_FORBIDDEN_WILL_ACCESS',
      'ERR_STALE_EVALUATION_SNAPSHOT', 'ERR_TOKEN_REPLAY_ATTACK', 'ERR_UNBOUND_LEGACY_ORDER',
      'ERR_EVALUATION_NOT_FOUND', 'ERR_EVALUATION_OWNER_MISMATCH', 'ERR_EVALUATION_SNAPSHOT_MISMATCH',
      'ERR_EVALUATION_CANNOT_GENERATE', 'ERR_EVALUATION_PROVISIONAL', 'ERR_EVALUATION_ORDER_MISMATCH'
    ]);
    const code = known.has(error.message) ? error.message : 'ERR_ISSUANCE_AUTHORIZATION_FAILED';
    
    // Status mapping:
    // ERR_ORDER_NOT_FOUND -> 403 (per Prompt rule 3: "If the document does not exist, reject with HTTP 403")
    // ERR_WILL_NOT_FOUND -> 404
    // ERR_EVALUATION_NOT_FOUND -> 404
    // ERR_STALE_EVALUATION_SNAPSHOT -> 409
    // ERR_EVALUATION_SNAPSHOT_MISMATCH -> 409
    // ERR_ISSUANCE_AUTHORIZATION_FAILED -> 500
    // all other authorization failures -> 403
    const status = (code === 'ERR_STALE_EVALUATION_SNAPSHOT' || code === 'ERR_EVALUATION_SNAPSHOT_MISMATCH') ? 409
      : (code === 'ERR_ISSUANCE_AUTHORIZATION_FAILED' ? 500
        : (code === 'ERR_WILL_NOT_FOUND' || code === 'ERR_EVALUATION_NOT_FOUND' ? 404 : 403));`;

const newCatch = `    const known = new Set([
      'ERR_ORDER_NOT_FOUND', 'ERR_WILL_NOT_FOUND', 'ERR_ORDER_OWNER_MISMATCH',
      'ERR_PAYMENT_NOT_VERIFIED', 'ERR_ORDER_WILL_MISMATCH', 'ERR_FORBIDDEN_WILL_ACCESS',
      'ERR_STALE_EVALUATION_SNAPSHOT', 'ERR_TOKEN_REPLAY_ATTACK', 'ERR_UNBOUND_LEGACY_ORDER',
      'ERR_EVALUATION_NOT_FOUND', 'ERR_EVALUATION_OWNER_MISMATCH', 'ERR_EVALUATION_SNAPSHOT_MISMATCH',
      'ERR_EVALUATION_CANNOT_GENERATE', 'ERR_EVALUATION_PROVISIONAL', 'ERR_EVALUATION_ORDER_MISMATCH',
      'ERR_TOKEN_ALREADY_CONSUMED'
    ]);
    const code = known.has(error.message) ? error.message : 'ERR_ISSUANCE_AUTHORIZATION_FAILED';
    
    // Status mapping:
    // ERR_ORDER_NOT_FOUND -> 403 (per Prompt rule 3: "If the document does not exist, reject with HTTP 403")
    // ERR_WILL_NOT_FOUND -> 404
    // ERR_EVALUATION_NOT_FOUND -> 404
    // ERR_STALE_EVALUATION_SNAPSHOT -> 409
    // ERR_EVALUATION_SNAPSHOT_MISMATCH -> 409
    // ERR_TOKEN_ALREADY_CONSUMED -> 409 (Conflict on token replay)
    // ERR_ISSUANCE_AUTHORIZATION_FAILED -> 500
    // all other authorization failures -> 403
    const status = (code === 'ERR_STALE_EVALUATION_SNAPSHOT' || code === 'ERR_EVALUATION_SNAPSHOT_MISMATCH' || code === 'ERR_TOKEN_ALREADY_CONSUMED') ? 409
      : (code === 'ERR_ISSUANCE_AUTHORIZATION_FAILED' ? 500
        : (code === 'ERR_WILL_NOT_FOUND' || code === 'ERR_EVALUATION_NOT_FOUND' ? 404 : 403));`;

if (!content.includes(oldCatch)) {
  console.error('ERROR: oldCatch not found!');
  process.exit(1);
}
content = content.replace(oldCatch, newCatch);

if (isCRLF) {
  content = content.replace(/\n/g, '\r\n');
}

fs.writeFileSync(targetFile, content, 'utf8');
console.log('SUCCESS: api/verify-download.js updated with one-time JTI create semantics and ERR_TOKEN_ALREADY_CONSUMED -> HTTP 409.');
