# SmartWill India — Stage 4 WP 4.1 Implementation & Architecture Report (Reconciled Final v11)

**Milestone:** Stage 4 Work Package 4.1 — Wizard Data Contracts, Persistence & Cloud Synchronization  
**Status:** IMPLEMENTATION COMPLETE & ADVERSARIALLY VERIFIED  
**Date:** 2026-11-09  
**Baseline:** `smartwill-india-wp21c-stage3-final-verified.zip` (SHA-256: `7B0B8426E7050D3F6E41B4343CCD012775C4E858CBDAB11182C2357AA68FFFC3`)  
**Final Patch File:** `STAGE4_WP41_FINAL.patch`  
**Final Patch SHA-256:** `C86B072647D68E5F3F17486E7745A1612245414C838F4A95CFA93B11212EF5F7`  
**Final Patch Size:** 222,615 bytes  

---

## 1. Executive Summary

In response to independent external adversarial review (Review 15), this release pass addresses the edge case identified by the independent reviewer in the asynchronous stale-response branch:
- **Review 15 Edge Case — Stale-Branch State Mutation Without Fingerprint Verification:**
  In `js/services/legalCompliance.js`, in the stale-response branch after `isRequestCurrentAndActive()` returned false, the nested condition around the stale-state mutation previously checked `targetWillId === latestWillId && latestLifecycle.generation === requestGeneration && latestLifecycle.status === PENDING`, but did not check `requestFingerprint` against the active lifecycle and current computed state.
  Consequently, if inputs on the *same* Will changed without incrementing the generation counter, an outdated response arriving while the lifecycle was pending could mutate `legalEvaluationLifecycle.status = STALE` and modify stale flags.
- **Review 14 Hardening (Confirmed Fixed):**
  Defensive consistency across HTTP failure, malformed response, and catch blocks using shared `isRequestCurrentAndActive` identity checks.
- **Review 13 Blockers (Confirmed Fixed):**
  1. *Blocker 1 — Stepper Navigation Bypass:* Direct stepper jumps (e.g. Step 2 -> Step 4+) strictly gated by pending evaluation and declaration validation (`WizardController` & `bindings.js`).
  2. *Blocker 2 — Cross-Will Asynchronous State Contamination:* Cross-Will evaluation isolation preventing delayed responses from Will A corrupting Will B.

### Core Architecture & Implementation Decisions for Review 15
1. **Strict Identity Enforcement in Stale-Response Branch (`legalCompliance.js`):**
   - In `js/services/legalCompliance.js`, updated the nested condition inside the stale-response branch to strictly require `isRequestCurrentAndActive({ targetWillId, requestGeneration, requestFingerprint, candidateState: latestState })` before permitting any state mutation:
     ```javascript
     const latestLifecycle = getEvaluationLifecycle(latestState);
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
     }
     ```
   - If `requestFingerprint` does not match the active state's computed fingerprint (even on the same Will with generation unchanged), no state mutation occurs. `legalEvaluation`, `legalEvaluationLifecycle`, `legalEvaluationError`, and stale flags remain completely unmutated.
2. **Dedicated Adversarial Test 32 (`stage4GoaDataEntry.test.js`):**
   - Added Test 32:
     * *Scenario:* Same Will (`will-adv-32-pending-fingerprint-mismatch`), evaluation is initiated and lifecycle is pending. While in flight, user modifies Place of Birth without calling `markEvaluationStale()` (leaving lifecycle pending and generation unchanged, but changing the computed fingerprint).
     * *Action:* Delayed Request 1 returns HTTP 200 with old Place of Birth and valid Version 3 token.
     * *Verification:* `evaluateWillLegalCompliance` rejects with `ERR_EVALUATION_STALE`.
     * *Assertion:* Outdated response CANNOT mutate active state: `legalEvaluation` remains null, `legalEvaluationLifecycle.status` remains `'pending'` (not mutated to `'stale'`), generation remains unchanged, and `legalEvaluationError` remains null.
   - Preserved all existing Tests 24–31.
3. **Verification Suite Metrics:**
   - `stage4GoaDataEntry.test.js`: 50 tests (all passing, 100%).
   - `stage4DraftContract.test.js`: 9 tests (all passing, 100%).
   - Total Stage 4 tests: 59 tests (all passing, 100%).
   - Complete repository test suite: 469 tests (462 passed, 0 failed, 7 blocked emulator tests).
4. **Clean Patch & Protected Baseline:**
   - CRLF-clean patch applied with `git -c core.autocrlf=true apply --check STAGE4_WP41_FINAL.patch` (exit 0).
   - Actual git apply produces **ZERO warnings**.
   - All 10 Stage 3 protected baseline files verified byte-for-byte identical (0-diff).
   - Zero credentials in deliverables.
   - Production build: exactly 179 files.

---

## 2. Production Call-Flow Diagram & Lifecycle State Machine

```mermaid
sequenceDiagram
    autonumber
    actor User as Testator / Client
    participant UI as Wizard UI (DOM)
    participant Stepper as Stepper Header (.step-item)
    participant Controller as WizardController
    participant Service as js/services/legalCompliance.js
    participant API as /api/evaluate-legal (Backend)
    participant Store as js/state/store.js

    Note over User, UI: STEP 1: Personal Particulars & Dynamic Inputs
    User->>UI: Enters POB (Mumbai), Religion, Marital Status
    UI->>Service: evaluateWillLegalCompliance({ willData })
    Service->>Store: Set legalEvaluationLifecycle.status = PENDING (Gen 1, Will A, FP 1)
    Service->>API: POST /api/evaluate-legal (Will A, FP 1 in-flight)

    Note over User, UI: SAME WILL INPUT MODIFICATION WITHOUT GENERATION CHANGE
    User->>UI: Edits Place of Birth (Mumbai -> Margao, Goa)
    Note over Store: Current Computed State Fingerprint changes to FP 2
    Note over Store: Lifecycle remains PENDING (Gen 1, FP 1)

    Note over Service, API: DELAYED OUTDATED REQUEST 1 FINISHES (HTTP 200 Success with Old Data)
    API-->>Service: Request 1 Success 200 (Old FP 1 Data)
    Note over Service: isRequestCurrentAndActive({ targetWillId: Will A, Gen 1, FP 1 })
    Note over Service: Check fails: Current FP 2 !== Request FP 1
    Note over Service: Enters Stale Branch: Discards outdated response
    Note over Service: Nested Check: isRequestCurrentAndActive() is FALSE
    Service->>Service: Discard without touching Store!
    Note over Store: Active state remains PENDING, legalEvaluation remains null, 0 mutations!
    Service-->>UI: Rejects with ERR_EVALUATION_STALE
```

---

## 3. Independent Verification Instructions

To independently verify the deliverable patch against a fresh Stage 3 baseline:

```bash
# 1. Extract certified Stage 3 baseline archive
mkdir stage3_verify_fresh && cd stage3_verify_fresh
tar -xf ../smartwill-india-wp21c-stage3-final-verified.zip

# 2. Initialize git repository with CRLF preservation
git init
git config user.name "SmartWill Governance"
git config user.email "dev@smartwillindia.in"
git config core.autocrlf true
git add -A
git commit -m "Certified Stage 3 Baseline"

# 3. Check patch cleanly applies (exit code 0)
git apply --check ../STAGE4_WP41_FINAL.patch

# 4. Apply patch cleanly (emits ZERO warnings)
git apply ../STAGE4_WP41_FINAL.patch

# 5. Verify 10 protected files match baseline SHA-256 (0-diff)
# (All 10 protected files match byte-for-byte)

# 6. Execute production build
npm run build
# (Generates exactly 179 files in dist/)
```
