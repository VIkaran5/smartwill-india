const fs = require('fs');
const filePath = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-wp43-baseline/api/evaluate-legal.js';
let content = fs.readFileSync(filePath, 'utf8');

const target = `      // 14. Immutable Authoritative Evaluation Persistence (WP4.2-B)
      const evaluationId = 'eval_' + crypto.randomUUID();`;

const replacement = `      // 14. Immutable Authoritative Evaluation Persistence (WP4.2-B)
      const evaluationId = (process.env.NODE_ENV === 'test' && req.body && typeof req.body._testEvaluationId === 'string' && req.body._testEvaluationId.trim())
        ? req.body._testEvaluationId.trim()
        : ('eval_' + crypto.randomUUID());`;

const targetSet = `        await willDocRef.collection('evaluations').doc(evaluationId).set(evaluationRecord);`;
const replacementSet = `        const evalDocRef = willDocRef.collection('evaluations').doc(evaluationId);
        if (typeof evalDocRef.create === 'function') {
          // Strict create-only persistence: fails closed if document already exists
          await evalDocRef.create(evaluationRecord);
        } else {
          // Interface fallback: verify document does not exist before write to guarantee immutability
          const existingDoc = await evalDocRef.get();
          if (existingDoc && existingDoc.exists) {
            const collisionErr = new Error('6 ALREADY_EXISTS: Evaluation document already exists: ' + evaluationId);
            collisionErr.code = 6;
            throw collisionErr;
          }
          await evalDocRef.set(evaluationRecord);
        }`;

const normContent = content.replace(/\r\n/g, '\n');
if (!normContent.includes(target)) {
  console.error('Target 1 not found in content!');
  process.exit(1);
}
if (!normContent.includes(targetSet)) {
  console.error('TargetSet not found in content!');
  process.exit(1);
}

const updatedNorm = normContent.replace(target, replacement).replace(targetSet, replacementSet);
const finalContent = content.includes('\r\n') ? updatedNorm.replace(/\n/g, '\r\n') : updatedNorm;
fs.writeFileSync(filePath, finalContent, 'utf8');
console.log('Successfully updated api/evaluate-legal.js with create-only persistence!');
