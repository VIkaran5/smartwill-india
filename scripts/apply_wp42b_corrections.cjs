const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');

// 1. Update api/evaluate-legal.js
const evalLegalPath = path.join(repoRoot, 'api/evaluate-legal.js');
let evalLegalContent = fs.readFileSync(evalLegalPath, 'utf8');

const evalLegalTarget = `      if (effectiveDb && typeof effectiveDb.collection === 'function') {
        try {
          await effectiveDb.collection('wills').doc(cleanWillId)
            .collection('evaluations').doc(evaluationId).set(evaluationRecord);
        } catch (evalPersistError) {
          console.error('[Evaluation Persistence Note]', evalPersistError.message);
        }
      }`;

const evalLegalReplacement = `      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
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
        await willDocRef.collection('evaluations').doc(evaluationId).set(evaluationRecord);
      } catch (evalPersistError) {
        console.error('[Evaluation Persistence Failed]', evalPersistError.message);
        return res.status(500).json({
          success: false,
          error: 'ERR_EVALUATION_PERSISTENCE_FAILED',
          message: 'Failed to persist authoritative evaluation record: ' + evalPersistError.message
        });
      }`;

// Normalize line endings for replacement
const normalizeTarget = (str) => str.replace(/\r?\n/g, '\n');
const isCrlf = evalLegalContent.includes('\r\n');

if (normalizeTarget(evalLegalContent).includes(normalizeTarget(evalLegalTarget))) {
  const normContent = normalizeTarget(evalLegalContent);
  const replaced = normContent.replace(normalizeTarget(evalLegalTarget), normalizeTarget(evalLegalReplacement));
  fs.writeFileSync(evalLegalPath, isCrlf ? replaced.replace(/\n/g, '\r\n') : replaced, 'utf8');
  console.log('Successfully updated api/evaluate-legal.js with fail-closed evaluation persistence.');
} else {
  console.error('Target not found in api/evaluate-legal.js!');
}
