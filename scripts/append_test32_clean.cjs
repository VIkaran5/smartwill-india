const fs = require('fs');
const path = require('path');

const targetFile = path.resolve(__dirname, '../tests/unit/stage4GoaDataEntry.test.js');
let content = fs.readFileSync(targetFile, 'utf8');

// Normalize newlines to LF
content = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

const targetSnippet = `        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });
  });
});`;

const replacementSnippet = `        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('32. Same-Will input change with lifecycle pending (generation unchanged) followed by delayed response does not mutate active state, lifecycle or stale flags', async () => {
      const willId = 'will-adv-32-pending-fingerprint-mismatch';
      const uid = 'usr-adv-32';

      let resolveFetch1;
      const fetchPromise1 = new Promise(resolve => {
        resolveFetch1 = resolve;
      });

      const originalFetch = global.fetch;
      try {
        global.fetch = () => fetchPromise1;

        // Step 1: Initial state and dispatch evaluation request
        updateState({
          willId,
          userId: uid,
          currentStep: 1,
          personal: { pob: 'Mumbai', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromise1 = evaluateWillLegalCompliance({ willData: getState() });
        evalPromise1.catch(() => {});

        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        expect(getState().legalEvaluationLifecycle.willId).toBe(willId);
        const gen1 = getState().legalEvaluationLifecycle.generation;
        const req1Fingerprint = getState().legalEvaluationLifecycle.inputFingerprint;

        // Step 2: Same Will, input fingerprint changes WITHOUT generation changing
        // (e.g. state mutated without calling markEvaluationStale(), leaving lifecycle pending)
        updateState({
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' }
        });

        // Verify precondition: lifecycle is still pending, generation unchanged, but fingerprint changed
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        expect(getState().legalEvaluationLifecycle.generation).toBe(gen1);
        const currentFingerprint = computeEvaluationInputFingerprint(getState());
        expect(currentFingerprint).not.toBe(req1Fingerprint);

        // Step 3: Delayed old Request 1 returns HTTP 200 with old Mumbai data
        const v3Token1 = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });
        resolveFetch1({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
            snapshotHash: v3Token1.claims.snapshotHash,
            legalEvaluationContext: v3Token1
          })
        });

        // Step 4: The outdated in-flight evaluation must reject with ERR_EVALUATION_STALE
        await expect(evalPromise1).rejects.toThrow('ERR_EVALUATION_STALE');

        // Step 5: Critical Verification: Outdated response CANNOT mutate active state
        // - legalEvaluation must NOT be set with old data (remains null)
        expect(getState().legalEvaluation).toBeNull();
        // - legalEvaluationLifecycle.status must NOT be mutated to 'stale' or 'completed' or 'failed' (remains 'pending')
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        // - generation must remain unchanged
        expect(getState().legalEvaluationLifecycle.generation).toBe(gen1);
        // - legalEvaluationError must remain null
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });
  });
});`;

if (!content.includes(targetSnippet)) {
  console.error('ERROR: targetSnippet not found in stage4GoaDataEntry.test.js');
  process.exit(1);
}

content = content.replace(targetSnippet, replacementSnippet);

// Convert to CRLF
content = content.replace(/\n/g, '\r\n');
fs.writeFileSync(targetFile, content, 'utf8');
console.log('✓ Successfully appended Test 32 at the end of stage4GoaDataEntry.test.js!');
