const fs = require('fs');

const testPath = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-wp43-baseline/tests/unit/stage4WP42BAuthoritativeEvaluation.test.js';
let content = fs.readFileSync(testPath, 'utf8').replace(/\r\n/g, '\n');

// Replace the existing it('19. ... with the correct version using validCompliantWillData and mockDb
const target19Start = "  it('19. Review 33: Immutable evaluation persistence:";
const target19Index = content.indexOf(target19Start);

const test19Code = `  it('19. Review 33: Immutable evaluation persistence: Pre-seeded evaluation document cannot be overwritten via create-only persistence (HTTP 500 ERR_EVALUATION_PERSISTENCE_FAILED), does not overwrite existing record, and issues NO token', async () => {
    const collisionEvalId = 'eval_collision_immutable_protected_999';

    // Pre-seed an existing evaluation document with specific data
    mockDb._store.evaluations.set(\`\${willId}_\${collisionEvalId}\`, {
      evaluationId: collisionEvalId,
      userId,
      willId,
      originalProtectedData: 'ORIGINAL_IMMUTABLE_RECORD_NEVER_OVERWRITE',
      canGenerateWill: true,
      snapshotHash: 'original_snapshot_hash_immutable',
      createdAt: '2026-01-01T00:00:00Z'
    });

    const { req, res } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validCompliantWillData,
      legalEvaluationContext,
      _testEvaluationId: collisionEvalId
    }, { uid: userId });

    await evaluateLegalHandler(req, res);

    // Must fail closed with HTTP 500 ERR_EVALUATION_PERSISTENCE_FAILED
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('ERR_EVALUATION_PERSISTENCE_FAILED');
    expect(res.body.pdfIssuanceToken).toBeUndefined();

    // Verify existing document was NOT overwritten in Firestore
    const storedEval = mockDb._store.evaluations.get(\`\${willId}_\${collisionEvalId}\`);
    expect(storedEval).toBeDefined();
    expect(storedEval.originalProtectedData).toBe('ORIGINAL_IMMUTABLE_RECORD_NEVER_OVERWRITE');
    expect(storedEval.createdAt).toBe('2026-01-01T00:00:00Z');
  });
});
`;

if (target19Index !== -1) {
  content = content.substring(0, target19Index) + test19Code;
} else {
  const lastClose = content.lastIndexOf('});');
  content = content.substring(0, lastClose) + test19Code;
}

fs.writeFileSync(testPath, content, 'utf8');
console.log('Successfully fixed Test 19 in tests/unit/stage4WP42BAuthoritativeEvaluation.test.js!');
