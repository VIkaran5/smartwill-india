const fs = require('fs');
const path = require('path');

const targetFile = path.resolve(__dirname, '../js/services/legalCompliance.js');
let content = fs.readFileSync(targetFile, 'utf8');

// Normalize newlines to LF
content = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

const oldBlock = `        const latestLifecycle = getEvaluationLifecycle(latestState);
        const latestWillId = resolveActiveWillId(latestState);
        if (
          targetWillId === latestWillId &&
          latestLifecycle.willId === targetWillId &&
          latestLifecycle.generation === requestGeneration &&
          latestLifecycle.status === EVALUATION_LIFECYCLE.PENDING
        ) {
          const patch = {};
          if (latestState?.legalEvaluation && latestState.legalEvaluation.isStale !== true) {
            patch.legalEvaluation = {
              ...latestState.legalEvaluation,
              isStale: true
            };
          }
          patch.legalEvaluationLifecycle = {
            ...latestLifecycle,
            status: EVALUATION_LIFECYCLE.STALE,
            completedAt: Date.now()
          };
          updateState(patch);
        }`;

const newBlock = `        const latestLifecycle = getEvaluationLifecycle(latestState);
        const latestWillId = resolveActiveWillId(latestState);
        const latestFingerprint = computeEvaluationInputFingerprint(latestState);
        if (
          isRequestCurrentAndActive({
            targetWillId,
            requestGeneration,
            requestFingerprint,
            candidateState: latestState
          }) &&
          latestLifecycle.status === EVALUATION_LIFECYCLE.PENDING
        ) {
          const patch = {};
          if (latestState?.legalEvaluation && latestState.legalEvaluation.isStale !== true) {
            patch.legalEvaluation = {
              ...latestState.legalEvaluation,
              isStale: true
            };
          }
          patch.legalEvaluationLifecycle = {
            ...latestLifecycle,
            status: EVALUATION_LIFECYCLE.STALE,
            completedAt: Date.now()
          };
          updateState(patch);
        } else {
          logger.warn('[Legal Compliance] Discarding stale evaluation response without mutating active state/lifecycle for outdated inputs or inactive will:', {
            targetWillId,
            requestGeneration,
            requestFingerprint,
            latestWillId,
            latestGeneration: latestLifecycle.generation,
            latestFingerprint
          });
        }`;

if (!content.includes(oldBlock)) {
  console.error('ERROR: oldBlock not found in legalCompliance.js');
  process.exit(1);
}

content = content.replace(oldBlock, newBlock);
// Convert to CRLF
content = content.replace(/\n/g, '\r\n');
fs.writeFileSync(targetFile, content, 'utf8');
console.log('✓ Successfully patched legalCompliance.js for Review 15!');
