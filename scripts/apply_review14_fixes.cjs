const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');

// 1. Update js/services/legalCompliance.js
const legalPath = path.join(repoRoot, 'js/services/legalCompliance.js');
let legalCode = fs.readFileSync(legalPath, 'utf8').replace(/\r\n/g, '\n');

// Find start of resolveActiveWillId and end of evaluateWillLegalCompliance
const resolveStart = legalCode.indexOf('function resolveActiveWillId(candidateState) {');
if (resolveStart === -1) {
  console.error('ERROR: Could not find resolveActiveWillId in legalCompliance.js');
  process.exit(1);
}

const newImplementation = `function resolveActiveWillId(candidateState) {
  const s = candidateState || getState();
  const user = (typeof window !== 'undefined' && window.currentUser)
    || (typeof firebase !== 'undefined' && firebase.auth ? firebase.auth().currentUser : null);
  return String(
    s?.willId || s?.id || (user ? \`will-\${user.uid}\` : null)
    || (typeof localStorage !== 'undefined' ? localStorage.getItem('sw_current_will_id') : null) || 'draft-will'
  ).trim();
}

/**
 * Validates request identity, generation counter, and input fingerprint
 * before permitting any asynchronous state mutation.
 *
 * Enforces:
 * 1. Active Will ID in store matches request targetWillId.
 * 2. Store lifecycle willId and generation match request targetWillId and requestGeneration.
 * 3. Store lifecycle inputFingerprint matches requestFingerprint.
 * 4. Current computed state fingerprint matches requestFingerprint.
 */
function isRequestCurrentAndActive({
  targetWillId,
  requestGeneration,
  requestFingerprint,
  candidateState = null
}) {
  const latestState = candidateState || getState();
  const latestLifecycle = getEvaluationLifecycle(latestState);
  const latestWillId = resolveActiveWillId(latestState);
  const latestFingerprint = computeEvaluationInputFingerprint(latestState);

  return (
    latestWillId === targetWillId &&
    latestLifecycle.willId === targetWillId &&
    latestLifecycle.generation === requestGeneration &&
    latestLifecycle.inputFingerprint === requestFingerprint &&
    latestFingerprint === requestFingerprint
  );
}

/**
 * Evaluates statutory legal compliance via backend API (/api/evaluate-legal)
 * and populates the wizard state (state.legalEvaluation) with the authoritative result.
 *
 * Deduplicates concurrent requests, detects in-flight input modifications via generation tracking,
 * handles network/server errors fail-closed, and binds the evaluated Version 3 context token.
 *
 * @param {Object} [options={}]
 * @param {Object} [options.willData=null]
 * @param {string|null} [options.orderId=null]
 * @param {boolean} [options.force=false]
 * @returns {Promise<Object>} Authoritative legalEvaluation response
 */
export async function evaluateWillLegalCompliance({ willData = null, orderId = null, force = false } = {}) {
  const state = getState();
  const effectiveWillData = willData || state;
  const user = (typeof window !== 'undefined' && window.currentUser)
    || (typeof firebase !== 'undefined' && firebase.auth ? firebase.auth().currentUser : null);

  const targetWillId = resolveActiveWillId(effectiveWillData);
  const requestFingerprint = computeEvaluationInputFingerprint(effectiveWillData);

  // Deduplication check: only reuse in-flight promise if it matches exact willId and input fingerprint
  if (activeInFlightPromise && activeInFlightWillId === targetWillId && activeInFlightFingerprint === requestFingerprint) {
    return activeInFlightPromise;
  }

  // Freshness check: if not forced and evaluation is current, check fingerprint match
  if (!force && isEvaluationCurrent(state)) {
    const cachedFingerprint = computeEvaluationInputFingerprint(state);
    if (cachedFingerprint === requestFingerprint) {
      return state.legalEvaluation;
    }
  }

  const requestGeneration = ++currentEvaluationGeneration;
  activeInFlightWillId = targetWillId;
  activeInFlightFingerprint = requestFingerprint;

  // Set pending lifecycle before backend request begins
  updateState({
    legalEvaluationLifecycle: {
      status: EVALUATION_LIFECYCLE.PENDING,
      willId: targetWillId,
      inputFingerprint: requestFingerprint,
      generation: requestGeneration,
      startedAt: Date.now(),
      completedAt: null,
      error: null
    }
  });

  let thisPromise;
  thisPromise = (async () => {
    try {
      let headers = {};
      try {
        headers = await getAuthHeaders();
      } catch (authErr) {
        logger.warn('[Legal Compliance] Auth headers unavailable; proceeding with public headers', authErr.message);
      }

      const apiBase = (typeof window !== 'undefined' && window.location && (window.location.protocol === 'capacitor:' || window.location.protocol === 'file:' || (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())))
        ? 'https://www.smartwillindia.in' : '';

      const response = await fetch(\`\${apiBase}/api/evaluate-legal\`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers
        },
        body: JSON.stringify({
          willId: targetWillId,
          orderId,
          willData: effectiveWillData,
          saveBeforeEvaluate: true
        })
      });

      const responseData = await response.json().catch(() => ({}));

      if (!response.ok || !responseData.success) {
        const errCode = responseData.blockerCode || 'ERR_LEGAL_EVALUATION_FAILED';
        const errMsg = responseData.error || 'Server-side legal evaluation failed.';
        logger.error('[Legal Compliance] Evaluation request failed:', errCode, errMsg);

        const latestState = getState();
        const latestLifecycle = getEvaluationLifecycle(latestState);

        if (isRequestCurrentAndActive({
          targetWillId,
          requestGeneration,
          requestFingerprint,
          candidateState: latestState
        })) {
          updateState({
            legalEvaluation: null,
            legalEvaluationError: errCode,
            legalEvaluationLifecycle: {
              status: EVALUATION_LIFECYCLE.FAILED,
              willId: targetWillId,
              inputFingerprint: requestFingerprint,
              generation: requestGeneration,
              startedAt: latestLifecycle.startedAt,
              completedAt: Date.now(),
              error: errCode
            }
          });

          if (typeof showToast === 'function') {
            showToast('error', 'Legal Verification Failed', errMsg);
          }
        } else {
          logger.warn('[Legal Compliance] Discarding evaluation failure for inactive will/stale generation/outdated inputs:', {
            targetWillId,
            requestGeneration,
            requestFingerprint
          });
        }

        const error = new Error(\`[\${errCode}] \${errMsg}\`);
        error.blockerCode = errCode;
        error.details = responseData.details;
        throw error;
      }

      // Validate required response contracts
      const contextToken = responseData.legalEvaluationContext;
      if (!contextToken || !contextToken.claims || !contextToken.signature) {
        const err = new Error('[ERR_MALFORMED_EVALUATION_RESPONSE] Backend response missing legalEvaluationContext token.');
        err.blockerCode = 'ERR_MALFORMED_EVALUATION_RESPONSE';
        const latestState = getState();
        const latestLifecycle = getEvaluationLifecycle(latestState);

        if (isRequestCurrentAndActive({
          targetWillId,
          requestGeneration,
          requestFingerprint,
          candidateState: latestState
        })) {
          updateState({
            legalEvaluation: null,
            legalEvaluationError: err.blockerCode,
            legalEvaluationLifecycle: {
              status: EVALUATION_LIFECYCLE.FAILED,
              willId: targetWillId,
              inputFingerprint: requestFingerprint,
              generation: requestGeneration,
              startedAt: latestLifecycle.startedAt,
              completedAt: Date.now(),
              error: err.blockerCode
            }
          });
        } else {
          logger.warn('[Legal Compliance] Discarding malformed response error for inactive will/stale generation/outdated inputs:', {
            targetWillId,
            requestGeneration,
            requestFingerprint
          });
        }
        throw err;
      }

      // Check whether state changed or will changed while the request was in flight
      const latestState = getState();
      if (!isRequestCurrentAndActive({
        targetWillId,
        requestGeneration,
        requestFingerprint,
        candidateState: latestState
      })) {
        logger.warn('[Legal Compliance] Stale in-flight evaluation response discarded (inputs modified or will changed in flight)');
        const latestLifecycle = getEvaluationLifecycle(latestState);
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
        }
        const staleErr = new Error('[ERR_EVALUATION_STALE] In-flight evaluation discarded due to subsequent input modification.');
        staleErr.blockerCode = 'ERR_EVALUATION_STALE';
        staleErr.isStale = true;
        throw staleErr;
      }

      // Store authoritative backend-authenticated legal evaluation
      const legalEvaluationPayload = {
        ...responseData,
        authenticatedServerContext: contextToken,
        evaluatedAt: Date.now(),
        inputFingerprint: requestFingerprint,
        isStale: false
      };

      const latestLifecycle = getEvaluationLifecycle(getState());
      if (isRequestCurrentAndActive({
        targetWillId,
        requestGeneration,
        requestFingerprint
      })) {
        updateState({
          legalEvaluation: legalEvaluationPayload,
          legalEvaluationError: null,
          legalEvaluationLifecycle: {
            status: EVALUATION_LIFECYCLE.COMPLETED,
            willId: targetWillId,
            inputFingerprint: requestFingerprint,
            generation: requestGeneration,
            startedAt: latestLifecycle.startedAt || Date.now(),
            completedAt: Date.now(),
            error: null
          }
        });
      } else {
        logger.warn('[Legal Compliance] Discarding successful evaluation payload for inactive will/stale generation/outdated inputs:', {
          targetWillId,
          requestGeneration,
          requestFingerprint
        });
      }

      return legalEvaluationPayload;
    } catch (err) {
      const latestState = getState();
      const latestLifecycle = getEvaluationLifecycle(latestState);
      if (
        isRequestCurrentAndActive({
          targetWillId,
          requestGeneration,
          requestFingerprint,
          candidateState: latestState
        }) &&
        latestLifecycle.status === EVALUATION_LIFECYCLE.PENDING
      ) {
        updateState({
          legalEvaluationLifecycle: {
            status: err.isStale ? EVALUATION_LIFECYCLE.STALE : EVALUATION_LIFECYCLE.FAILED,
            willId: targetWillId,
            inputFingerprint: requestFingerprint,
            generation: requestGeneration,
            startedAt: latestLifecycle.startedAt,
            completedAt: Date.now(),
            error: err.blockerCode || err.message
          }
        });
      }
      throw err;
    } finally {
      if (activeInFlightPromise === thisPromise) {
        activeInFlightPromise = null;
        activeInFlightWillId = null;
        activeInFlightFingerprint = null;
      }
    }
  })();

  activeInFlightPromise = thisPromise;
  return activeInFlightPromise;
}
`;

legalCode = legalCode.substring(0, resolveStart) + newImplementation;
fs.writeFileSync(legalPath, legalCode, 'utf8');
console.log('✓ Updated legalCompliance.js with shared isRequestCurrentAndActive() validation');

// 2. Add Review 14 Adversarial Tests (Tests 28-31) to tests/unit/stage4GoaDataEntry.test.js
const testPath = path.join(repoRoot, 'tests/unit/stage4GoaDataEntry.test.js');
let testCode = fs.readFileSync(testPath, 'utf8').replace(/\r\n/g, '\n');

const review14Tests = `
    it('28. Same-Will input change followed by delayed HTTP 500 failure does not overwrite active state or lifecycle', async () => {
      const willId = 'will-adv-28-same-will-fail';
      const uid = 'usr-adv-28';

      let resolveFetchA;
      const fetchPromiseA = new Promise(resolve => {
        resolveFetchA = resolve;
      });

      const originalFetch = global.fetch;
      try {
        // Request 1 dispatches for will-adv-28 with POB = 'Mumbai'
        global.fetch = () => fetchPromiseA;

        updateState({
          willId,
          userId: uid,
          currentStep: 1,
          personal: { pob: 'Mumbai', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromiseA = evaluateWillLegalCompliance({ willData: getState() });
        evalPromiseA.catch(() => {});
        expect(getState().legalEvaluationLifecycle.willId).toBe(willId);
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        const req1Fingerprint = getState().legalEvaluationLifecycle.inputFingerprint;

        // While Request 1 is in-flight, user modifies Place of Birth on the SAME Will
        updateState({
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' }
        });
        markEvaluationStale();

        const modifiedFingerprint = getState().legalEvaluationLifecycle.inputFingerprint;
        expect(modifiedFingerprint).not.toBe(req1Fingerprint);

        // Delayed Request 1 fails with HTTP 500
        resolveFetchA({
          ok: false,
          status: 500,
          json: async () => ({
            success: false,
            blockerCode: 'ERR_INTERNAL_EVALUATION_ERROR',
            error: 'Server error on outdated request'
          })
        });

        await expect(evalPromiseA).rejects.toThrow();

        // Critical Verification: Store state must NOT be marked failed by the outdated request!
        expect(getState().legalEvaluationLifecycle.status).not.toBe('failed');
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('29. Same-Will input change followed by delayed malformed response does not overwrite active state or lifecycle', async () => {
      const willId = 'will-adv-29-same-will-malformed';
      const uid = 'usr-adv-29';

      let resolveFetchA;
      const fetchPromiseA = new Promise(resolve => {
        resolveFetchA = resolve;
      });

      const originalFetch = global.fetch;
      try {
        // Request 1 dispatches for will-adv-29 with maritalStatus = 'SINGLE'
        global.fetch = () => fetchPromiseA;

        updateState({
          willId,
          userId: uid,
          currentStep: 1,
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromiseA = evaluateWillLegalCompliance({ willData: getState() });
        evalPromiseA.catch(() => {});
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');

        // While Request 1 is in-flight, user changes maritalStatus to 'MARRIED'
        updateState({
          personal: { pob: 'Margao, Goa', maritalStatus: 'MARRIED' }
        });
        markEvaluationStale();

        // Delayed Request 1 arrives missing legalEvaluationContext token
        resolveFetchA({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_APPLICABLE }
            // missing legalEvaluationContext
          })
        });

        await expect(evalPromiseA).rejects.toThrow('ERR_MALFORMED_EVALUATION_RESPONSE');

        // Critical Verification: Malformed response from outdated inputs does not set lifecycle to failed!
        expect(getState().legalEvaluationLifecycle.status).not.toBe('failed');
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('30. Delayed response arriving after a newer evaluation has completed: leaves newer evaluation and lifecycle intact', async () => {
      const willId = 'will-adv-30-newer-complete';
      const uid = 'usr-adv-30';

      let resolveFetch1;
      const fetchPromise1 = new Promise(resolve => {
        resolveFetch1 = resolve;
      });

      const originalFetch = global.fetch;
      try {
        // Request 1 dispatches
        global.fetch = () => fetchPromise1;

        updateState({
          willId,
          userId: uid,
          currentStep: 1,
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromise1 = evaluateWillLegalCompliance({ willData: getState() });
        evalPromise1.catch(() => {});
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        const gen1 = getState().legalEvaluationLifecycle.generation;

        // User modifies inputs and dispatches Request 2
        const v3Token2 = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });

        const will2Payload = {
          success: true,
          willId,
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          snapshotHash: v3Token2.claims.snapshotHash,
          legalEvaluationContext: v3Token2
        };

        global.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => will2Payload
        });

        updateState({
          personal: { pob: 'Panaji, Goa', maritalStatus: 'SINGLE' }
        });

        const result2 = await evaluateWillLegalCompliance({ willData: getState(), force: true });
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluationLifecycle.generation).toBeGreaterThan(gen1);
        expect(getState().legalEvaluation).toBeTruthy();
        expect(getState().legalEvaluation.jurisdiction.status).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);

        // Now delayed Request 1 returns HTTP 200 with old GOA_APPLICABLE data
        const v3Token1 = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_APPLICABLE
        });
        resolveFetch1({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_APPLICABLE },
            snapshotHash: v3Token1.claims.snapshotHash,
            legalEvaluationContext: v3Token1
          })
        });

        await expect(evalPromise1).rejects.toThrow('ERR_EVALUATION_STALE');

        // Critical Verification: Newer evaluation and lifecycle remain 100% intact!
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluation.jurisdiction.status).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);
        expect(getState().legalEvaluation.isStale).toBe(false);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('31. Comprehensive confirmation that no outdated request can mutate active evaluation, error, lifecycle, or stale flags', async () => {
      const willId = 'will-adv-31-comprehensive';
      const uid = 'usr-adv-31';

      let resolveFetchOld;
      const fetchPromiseOld = new Promise(resolve => {
        resolveFetchOld = resolve;
      });

      const originalFetch = global.fetch;
      try {
        global.fetch = () => fetchPromiseOld;

        updateState({
          willId,
          userId: uid,
          personal: { pob: 'Mumbai', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const oldPromise = evaluateWillLegalCompliance({ willData: getState() });
        oldPromise.catch(() => {});

        // Establish established completed active state
        const activeToken = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });
        const activePayload = {
          success: true,
          willId,
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          snapshotHash: activeToken.claims.snapshotHash,
          legalEvaluationContext: activeToken,
          isStale: false
        };

        global.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => activePayload
        });

        updateState({
          personal: { pob: 'Delhi', maritalStatus: 'SINGLE' }
        });

        await evaluateWillLegalCompliance({ willData: getState(), force: true });
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluation.isStale).toBe(false);

        // Old request fails with 500
        resolveFetchOld({
          ok: false,
          status: 500,
          json: async () => ({ success: false, blockerCode: 'ERR_OLD_FAILURE' })
        });

        await expect(oldPromise).rejects.toThrow();

        // None of active state changed
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluation.jurisdiction.status).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);
        expect(getState().legalEvaluation.isStale).toBe(false);
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });
`;

if (!testCode.includes('28. Same-Will input change followed by delayed HTTP 500 failure')) {
  const lastIndex = testCode.lastIndexOf('  });\n});');
  if (lastIndex !== -1) {
    testCode = testCode.substring(0, lastIndex) + review14Tests + testCode.substring(lastIndex);
  } else {
    console.error('ERROR: Could not find last closing tags in stage4GoaDataEntry.test.js');
    process.exit(1);
  }
}
fs.writeFileSync(testPath, testCode, 'utf8');
console.log('✓ Added Review 14 Adversarial Tests (Tests 28-31) to stage4GoaDataEntry.test.js');
