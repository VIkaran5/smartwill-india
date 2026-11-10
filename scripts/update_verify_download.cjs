const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const verifyDownloadPath = path.join(repoRoot, 'api/verify-download.js');
let content = fs.readFileSync(verifyDownloadPath, 'utf8');

const isCrlf = content.includes('\r\n');
const normalize = (str) => str.replace(/\r?\n/g, '\n');

// 1. Replace evaluationId validation before transaction
const targetClaimsCheck = `    if (claims.evaluationId !== undefined && claims.evaluationId !== null) {
      if (typeof claims.evaluationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(claims.evaluationId.trim())) {
        return res.status(403).json({ authorized: false, code: 'ERR_ISSUANCE_CLAIM_MISMATCH', error: 'Issuance authorization contains an invalid evaluation ID.' });
      }
    }`;

const replaceClaimsCheck = `    // Blocker 3: Reject legacy PDF issuance tokens without a valid evaluationId
    if (!claims.evaluationId || typeof claims.evaluationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(claims.evaluationId.trim())) {
      return res.status(403).json({
        authorized: false,
        code: 'ERR_MISSING_EVALUATION_ID',
        error: 'PDF issuance authorization requires a valid authoritative evaluation ID.'
      });
    }
    const cleanEvaluationId = claims.evaluationId.trim();`;

// 2. Replace transaction setup and verification
const targetTx = `    const admin = require('firebase-admin');
    const orderRef = effectiveDb.collection('orders').doc(orderId);
    const willRef = effectiveDb.collection('wills').doc(willId);
    const issuanceRef = willRef.collection('issuances').doc(claims.jti);

    const result = await effectiveDb.runTransaction(async (transaction) => {
      // All reads occur before any writes
      const [orderDoc, willDoc, issuanceDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(willRef),
        transaction.get(issuanceRef)
      ]);

      // Requirement 1.3: If order document does not exist, reject with HTTP 403
      if (!orderDoc.exists) throw new Error('ERR_ORDER_NOT_FOUND');
      if (!willDoc.exists) throw new Error('ERR_WILL_NOT_FOUND');

      const order = orderDoc.data() || {};
      const will = willDoc.data() || {};
      const expectedAmount = Number(order.expectedAmount);
      const paidAmount = Number(order.amount_paid);`;

const replaceTx = `    const admin = require('firebase-admin');
    const orderRef = effectiveDb.collection('orders').doc(orderId);
    const willRef = effectiveDb.collection('wills').doc(willId);
    const evalRef = willRef.collection('evaluations').doc(cleanEvaluationId);
    const issuanceRef = willRef.collection('issuances').doc(claims.jti);

    const result = await effectiveDb.runTransaction(async (transaction) => {
      // All reads occur before any writes
      const [orderDoc, willDoc, evalDoc, issuanceDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(willRef),
        transaction.get(evalRef),
        transaction.get(issuanceRef)
      ]);

      // Requirement 1.3: If order document does not exist, reject with HTTP 403
      if (!orderDoc.exists) throw new Error('ERR_ORDER_NOT_FOUND');
      if (!willDoc.exists) throw new Error('ERR_WILL_NOT_FOUND');
      // Blocker 2: Verify immutable evaluation document exists in Firestore
      if (!evalDoc.exists) throw new Error('ERR_EVALUATION_NOT_FOUND');

      const order = orderDoc.data() || {};
      const will = willDoc.data() || {};
      const evaluation = evalDoc.data() || {};

      // Blocker 2: Enforce all statutory evaluation integrity conditions
      if (evaluation.evaluationId !== cleanEvaluationId ||
          evaluation.userId !== auth.uid ||
          evaluation.willId !== willId) {
        throw new Error('ERR_EVALUATION_OWNER_MISMATCH');
      }

      if (evaluation.snapshotHash !== claims.snapshotHash) {
        throw new Error('ERR_EVALUATION_SNAPSHOT_MISMATCH');
      }

      if (evaluation.canGenerateWill !== true) {
        throw new Error('ERR_EVALUATION_CANNOT_GENERATE');
      }

      if (evaluation.isProvisional !== false) {
        throw new Error('ERR_EVALUATION_PROVISIONAL');
      }

      if (evaluation.orderId !== orderId) {
        throw new Error('ERR_EVALUATION_ORDER_MISMATCH');
      }

      const expectedAmount = Number(order.expectedAmount);
      const paidAmount = Number(order.amount_paid);`;

// 3. Replace replay check and issuance persistence
const targetReplay = `      if (issuanceDoc.exists) {
        const existing = issuanceDoc.data() || {};
        if (existing.userId !== auth.uid || existing.willId !== willId ||
            existing.orderId !== orderId || existing.snapshotHash !== claims.snapshotHash ||
            (claims.evaluationId && existing.evaluationId && existing.evaluationId !== claims.evaluationId)) {
          throw new Error('ERR_TOKEN_REPLAY_ATTACK');
        }
        transaction.update(issuanceRef, {
          lastAuthorizedAt: serverTimestamp,
          authorizationCount: (existing.authorizationCount || 1) + 1
        });
        return { retry: true, evaluationId: existing.evaluationId || claims.evaluationId || null };
      }

      transaction.set(issuanceRef, {
        jti: claims.jti,
        userId: auth.uid,
        willId,
        orderId,
        evaluationId: claims.evaluationId ? claims.evaluationId.trim() : null,
        snapshotHash: claims.snapshotHash,
        status: 'AUTHORIZED_FOR_CLIENT_RENDER',
        authorizedAt: serverTimestamp,
        lastAuthorizedAt: serverTimestamp,
        authorizationCount: 1
      });
      return { retry: false, evaluationId: claims.evaluationId ? claims.evaluationId.trim() : null };`;

const replaceReplay = `      if (issuanceDoc.exists) {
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

// 4. Replace audit log & response evaluationId
const targetAuditAndRes = `    effectiveDb.collection('auditLogs').add({
      event: 'Will PDF Issuance Authorized',
      orderId,
      willId,
      evaluationId: claims.evaluationId ? claims.evaluationId.trim() : null,
      jti: claims.jti,
      uid: auth.uid,
      requestId,
      status: 'AUTHORIZED_FOR_CLIENT_RENDER',
      timestamp: auditServerTimestamp
    }).catch(err => console.warn('[Audit Log Note] Non-blocking write exception:', err.message));

    // Requirement 1.10: Return the exact verified order ID in the response
    return res.status(200).json({
      authorized: true,
      orderId,
      willId,
      jti: claims.jti,
      evaluationId: claims.evaluationId ? claims.evaluationId.trim() : null,`;

const replaceAuditAndRes = `    effectiveDb.collection('auditLogs').add({
      event: 'Will PDF Issuance Authorized',
      orderId,
      willId,
      evaluationId: cleanEvaluationId,
      jti: claims.jti,
      uid: auth.uid,
      requestId,
      status: 'AUTHORIZED_FOR_CLIENT_RENDER',
      timestamp: auditServerTimestamp
    }).catch(err => console.warn('[Audit Log Note] Non-blocking write exception:', err.message));

    // Requirement 1.10: Return the exact verified order ID in the response
    return res.status(200).json({
      authorized: true,
      orderId,
      willId,
      jti: claims.jti,
      evaluationId: cleanEvaluationId,`;

// 5. Replace catch block known errors and status mapping
const targetCatch = `    const known = new Set([
      'ERR_ORDER_NOT_FOUND', 'ERR_WILL_NOT_FOUND', 'ERR_ORDER_OWNER_MISMATCH',
      'ERR_PAYMENT_NOT_VERIFIED', 'ERR_ORDER_WILL_MISMATCH', 'ERR_FORBIDDEN_WILL_ACCESS',
      'ERR_STALE_EVALUATION_SNAPSHOT', 'ERR_TOKEN_REPLAY_ATTACK', 'ERR_UNBOUND_LEGACY_ORDER'
    ]);
    const code = known.has(error.message) ? error.message : 'ERR_ISSUANCE_AUTHORIZATION_FAILED';
    
    // Status mapping:
    // ERR_ORDER_NOT_FOUND -> 403 (per Prompt rule 3: "If the document does not exist, reject with HTTP 403")
    // ERR_WILL_NOT_FOUND -> 404
    // ERR_STALE_EVALUATION_SNAPSHOT -> 409
    // ERR_ISSUANCE_AUTHORIZATION_FAILED -> 500
    // all other authorization failures -> 403
    const status = code === 'ERR_STALE_EVALUATION_SNAPSHOT' ? 409
      : (code === 'ERR_ISSUANCE_AUTHORIZATION_FAILED' ? 500
        : (code === 'ERR_WILL_NOT_FOUND' ? 404 : 403));`;

const replaceCatch = `    const known = new Set([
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

let norm = normalize(content);

const replacements = [
  [targetClaimsCheck, replaceClaimsCheck, 'Claims Check'],
  [targetTx, replaceTx, 'Transaction Setup'],
  [targetReplay, replaceReplay, 'Replay and Persistence'],
  [targetAuditAndRes, replaceAuditAndRes, 'Audit and Response'],
  [targetCatch, replaceCatch, 'Catch Block']
];

for (const [t, r, label] of replacements) {
  if (norm.includes(normalize(t))) {
    norm = norm.replace(normalize(t), normalize(r));
    console.log(`[PASS] Replaced ${label}`);
  } else {
    console.error(`[FAIL] Could not find ${label}`);
  }
}

fs.writeFileSync(verifyDownloadPath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
console.log('Finished updating api/verify-download.js');
