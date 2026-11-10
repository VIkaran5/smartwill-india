const fs = require('fs');

const emuPath = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-wp43-baseline/tests/integration/stage4WP42BConcurrencyEmulator.cjs';
let content = fs.readFileSync(emuPath, 'utf8').replace(/\r\n/g, '\n');

// 1. Add evaluateLegalHandler import
const importTarget = "const verifyDownloadHandler = require('../../api/verify-download.js');";
const importRepl = `const verifyDownloadHandler = require('../../api/verify-download.js');
const evaluateLegalHandler = require('../../api/evaluate-legal.js');`;

if (!content.includes(importTarget)) {
  console.error('Import target not found!');
  process.exit(1);
}
content = content.replace(importTarget, importRepl);

// 2. Add Section 7 before cleanup
const cleanupTarget = `  console.log('\\n7. Cleaning up test data in Emulator...');`;
const section7Code = `  console.log('\\n7. Testing REAL Firestore Emulator create-only immutable evaluation persistence...');
  const immutableEvalId = 'eval-emu-immutable-test-' + Date.now();
  const immutableEvalRef = db.collection('wills').doc(willId).collection('evaluations').doc(immutableEvalId);
  await immutableEvalRef.set({
    evaluationId: immutableEvalId,
    originalProtectedData: 'CANNOT_BE_OVERWRITTEN_IN_REAL_EMULATOR',
    createdAt: '2026-01-01T00:00:00Z'
  });

  const reqEvalCollision = makeReq({
    willData: {
      willId,
      personalDetails: { fullName: 'Emulator Immutable Testator', domicile: 'Karnataka', religion: 'Hindu' }
    },
    orderId,
    _testEvaluationId: immutableEvalId
  }, { uid: testUid });
  const resEvalCollision = makeRes();

  let capturedEvalError = '';
  const origErr2 = console.error;
  console.error = function(...args) {
    capturedEvalError += args.join(' ') + '\\n';
    origErr2.apply(console, args);
  };

  await evaluateLegalHandler(reqEvalCollision, resEvalCollision, {
    db,
    verifyAuth: async () => ({ uid: testUid })
  });
  console.error = origErr2;

  console.log(\`   - Evaluation Collision Response: HTTP \${resEvalCollision.statusCode} (\${JSON.stringify(resEvalCollision.body)})\`);
  console.log(\`   - Unfiltered Evaluation Collision Server Error:\\n     \${capturedEvalError.trim()}\`);
  assert.equal(resEvalCollision.statusCode, 500, 'Evaluation persistence collision must fail closed with HTTP 500');
  assert.equal(resEvalCollision.body.error, 'ERR_EVALUATION_PERSISTENCE_FAILED');
  assert.equal(resEvalCollision.body.pdfIssuanceToken, undefined, 'No token must be issued on evaluation collision');
  assert(/ALREADY_EXISTS/i.test(capturedEvalError), 'Unfiltered error must show ALREADY_EXISTS');

  const docCheck = await immutableEvalRef.get();
  assert.equal(docCheck.data().originalProtectedData, 'CANNOT_BE_OVERWRITTEN_IN_REAL_EMULATOR', 'Existing evaluation doc must not be overwritten');
  console.log('   - Confirmed: Real Firestore Emulator rejected overwrite via create-only persistence (0 tokens issued, original doc preserved).');

  await immutableEvalRef.delete();

  console.log('\\n8. Cleaning up test data in Emulator...');`;

if (!content.includes(cleanupTarget)) {
  console.error('Cleanup target not found!');
  process.exit(1);
}
content = content.replace(cleanupTarget, section7Code);

fs.writeFileSync(emuPath, content, 'utf8');
console.log('Successfully updated tests/integration/stage4WP42BConcurrencyEmulator.cjs with Section 7!');
