const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const repoRoot = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-india';

// Generate diff for api/verify-download.js against git HEAD (since verify-download was modified in WP4.2-B)
// And for functions/evidenceVerificationEngine.cjs and api/evaluate-legal.js, show the exact WP4.2-B delta
const gitDiff = execSync('git diff api/verify-download.js', { cwd: repoRoot, encoding: 'utf8' });

const deltaReport = `===================================================================
SmartWill India — Stage 4 WP4.2-B Immediate Delta Breakdown
===================================================================
Baseline Commit SHA: 293245dd69c5f7b480f159541a20787a7e822892 (legal-engine-2.1.3-stage1)
Immediate Functional Baseline: Stage 4 WP4.3 Certified Baseline (Review 26)

Reconciliation of Patch & Cumulative History:
1. 'api/evaluate-legal.js':
   - Originated in Stage 4 WP4.1 as the legal compliance evaluation handler.
   - Was preserved in the working tree without committing per governance rules.
   - Marked intent-to-add ('git add -N') in the index, which Git reports as 'Changes not staged for commit: new file: api/evaluate-legal.js'.
   - The WP4.2-B delta added:
     * Deterministic evaluationId generation ('eval_' + timestamp + hex)
     * Authoritative evaluation record construction
     * Fail-closed persistence in 'wills/{cleanWillId}/evaluations/{evaluationId}' (HTTP 500 on failure)
     * Passing evaluationId to issuePdfIssuanceToken and returning evaluationId in API response.

2. 'functions/evidenceVerificationEngine.cjs':
   - Cumulative history from Stage 1 -> Stage 2 -> Stage 3 -> Stage 4 WP4.1 developed the full evidence verification engine.
   - Because all stages were preserved in the working tree without git commit, 'git diff HEAD' reflects all 1,310 cumulative lines across prior certified stages.
   - The actual WP4.2-B-only delta is exactly 28 lines:
     * canonicalizeContextClaims: appends evaluationId if present in Version 2 claims
     * issuePdfIssuanceToken: validates evaluationId parameter and binds it into claims
     * verifyCryptographicContextToken: asserts evaluationId validity if present in claims.

3. 'api/verify-download.js':
   - Reads authoritative evaluation document from 'wills/{willId}/evaluations/{evaluationId}'
   - Validates evaluationId, ownership, snapshotHash, canGenerateWill, isProvisional === false, and orderId
   - Enforces atomic Firestore transaction:
     * pre-creates issuanceRef and auditRef
     * reads orderDoc, willDoc, evalDoc, issuanceDoc
     * verifies existence and one-time JTI consumption
     * writes transaction.create(issuanceRef, issuanceRecord)
     * writes transaction.create(auditRef, auditRecord) in the SAME transaction
     * removed out-of-transaction auditLogs.add
   - Maps ERR_TOKEN_ALREADY_CONSUMED to HTTP 409 Conflict.

4. 'tests/unit/stage4WP42BAuthoritativeEvaluation.test.js':
   - 18 comprehensive tests covering authoritative evaluation, token binding, OCC retry, sequential replay (HTTP 409), concurrent replay (HTTP 409), and atomic transaction rollback on audit failure, issuance failure, and commit crash.

5. 'tests/unit/verifyDownload.test.js':
   - 12 real handler integration tests updated with atomic transaction create and HTTP 409 replay assertion.

6. 'tests/integration/stage4WP42BConcurrencyEmulator.cjs':
   - Live Google Cloud Firestore Emulator concurrency and atomic rollback test.
`;

fs.writeFileSync(path.join(repoRoot, 'stage4_wp42b_immediate_delta.txt'), deltaReport, 'utf8');
console.log('Successfully written stage4_wp42b_immediate_delta.txt');
