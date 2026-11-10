const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '../api/verify-download.js');
let content = fs.readFileSync(filePath, 'utf8');

// Normalize CRLF to LF temporarily for reliable string matching
const isCRLF = content.includes('\r\n');
let norm = content.replace(/\r\n/g, '\n');

// 1. Add auditRef before runTransaction
const oldRefs = `    const willRef = effectiveDb.collection('wills').doc(willId);
    const evalRef = willRef.collection('evaluations').doc(cleanEvaluationId);
    const issuanceRef = willRef.collection('issuances').doc(claims.jti);`;

const newRefs = `    const willRef = effectiveDb.collection('wills').doc(willId);
    const evalRef = willRef.collection('evaluations').doc(cleanEvaluationId);
    const issuanceRef = willRef.collection('issuances').doc(claims.jti);
    const auditRef = effectiveDb.collection('auditLogs').doc();`;

if (!norm.includes(oldRefs)) {
  throw new Error('Could not find oldRefs in api/verify-download.js');
}
norm = norm.replace(oldRefs, newRefs);

// 2. Add auditRecord and transaction.create(auditRef, auditRecord) inside transaction
const oldTxEnd = `      // Use create semantics so Firestore rejects an already-existing JTI.
      // The transaction has already read issuanceRef; contention causes a
      // transaction retry, which then observes exists and fails closed.
      transaction.create(issuanceRef, issuanceRecord);
      return { retry: false, evaluationId: cleanEvaluationId };
    });`;

const newTxEnd = `      const auditRecord = {
        event: 'Will PDF Issuance Authorized',
        orderId,
        willId,
        evaluationId: cleanEvaluationId,
        jti: claims.jti,
        uid: auth.uid,
        requestId,
        status: 'AUTHORIZED_FOR_CLIENT_RENDER',
        timestamp: serverTimestamp
      };

      // Use create semantics so Firestore rejects an already-existing JTI.
      // The transaction has already read issuanceRef; contention causes a
      // transaction retry, which then observes exists and fails closed.
      transaction.create(issuanceRef, issuanceRecord);
      transaction.create(auditRef, auditRecord);
      return { retry: false, evaluationId: cleanEvaluationId };
    });`;

if (!norm.includes(oldTxEnd)) {
  throw new Error('Could not find oldTxEnd in api/verify-download.js');
}
norm = norm.replace(oldTxEnd, newTxEnd);

// 3. Remove post-transaction effectiveDb.collection('auditLogs').add(...)
const oldPostTx = `    const auditServerTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
      ? admin.firestore.FieldValue.serverTimestamp()
      : Date.now();

    effectiveDb.collection('auditLogs').add({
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

    // Requirement 1.10: Return the exact verified order ID in the response`;

const newPostTx = `    // Requirement 1.10: Return the exact verified order ID in the response`;

if (!norm.includes(oldPostTx)) {
  throw new Error('Could not find oldPostTx in api/verify-download.js');
}
norm = norm.replace(oldPostTx, newPostTx);

// Restore CRLF if file was CRLF
const finalContent = isCRLF ? norm.replace(/\n/g, '\r\n') : norm;
fs.writeFileSync(filePath, finalContent, 'utf8');
console.log('Successfully applied Review 29 atomic audit update to api/verify-download.js');
