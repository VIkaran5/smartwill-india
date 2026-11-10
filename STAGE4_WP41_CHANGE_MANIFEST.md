# SmartWill India — Stage 4 WP 4.1 Change Manifest (Reconciled Final v11)

**Milestone:** Stage 4 Work Package 4.1 — Wizard Data Contracts, Persistence & Cloud Synchronization  
**Review Status:** ALL ADVERSARIAL REVIEW FINDINGS (Findings 1, 2, Review 11, Review 12, Review 13, Review 14 & Review 15 Items) FULLY RESOLVED  
**Baseline Archive:** `smartwill-india-wp21c-stage3-final-verified.zip`  
**Baseline Archive SHA-256:** `7B0B8426E7050D3F6E41B4343CCD012775C4E858CBDAB11182C2357AA68FFFC3`  
**Final Patch File:** `STAGE4_WP41_FINAL.patch`  
**Final Patch SHA-256:** `C86B072647D68E5F3F17486E7745A1612245414C838F4A95CFA93B11212EF5F7`  
**Final Patch Size:** 222,615 bytes  
**Working Directory:** `c:\Users\dasar\OneDrive\Documents\New folder\smartwill-india`  
**Date:** 2026-11-09  

---

## 1. Resolution of External Adversarial Review Findings

| Finding | Review Finding Description | Engineering Implementation & Architectural Resolution | Verification Evidence |
|---|---|---|---|
| **Review 15 Edge Case: Stale Branch Gated by Fingerprint** | In `js/services/legalCompliance.js`, after `isRequestCurrentAndActive()` returned false, the nested condition around stale mutation checked Will ID, generation and PENDING status, but not the input fingerprint. If same-Will inputs changed without incrementing generation, an old response could mutate the lifecycle status to `stale` or mutate stale flags. | In `js/services/legalCompliance.js`, updated the nested condition to require `isRequestCurrentAndActive({ targetWillId, requestGeneration, requestFingerprint, candidateState: latestState })` before permitting any state mutation. If input fingerprint has changed, `isRequestCurrentAndActive` is false, completely preventing any mutation to `legalEvaluation`, `legalEvaluationLifecycle`, `legalEvaluationError`, or stale flags.<br>Added dedicated adversarial unit test (Test 32 in `stage4GoaDataEntry.test.js`). | **PASS (Test 32 passes; same-Will input change with lifecycle pending leaves lifecycle status pending, evaluation null, 0 mutations)** |
| **Review 14 Hardening: Defensive Consistency in Error Paths** | In `js/services/legalCompliance.js`, HTTP failure and malformed-response branches previously validated `generation` and `willId`, but did not check `inputFingerprint`. Outdated failure on same Will could still mark lifecycle failed. | Implemented shared `isRequestCurrentAndActive({ targetWillId, requestGeneration, requestFingerprint, candidateState })` helper validating Will ID, lifecycle generation, lifecycle fingerprint, and current computed state fingerprint. Applied consistently across all 5 asynchronous branches: HTTP failure, malformed response, in-flight modification, success commit, and catch handler.<br>Added Tests 28–31. | **PASS (Tests 28–31 pass; delayed 500 error or malformed response after same-Will input change does not mutate active state or lifecycle)** |
| **Review 13 Blocker 1: Stepper Navigation Bypass** | When user was on Step 1 or Step 2 and clicked Step 4 directly in Stepper Header, existing wizard guard allowed transition (`allowed: true`), bypassing Step 3 inheritance declarations and pending evaluation checks. | 1. In `js/wizard/controller.js`, added central transition guard to `handleTransition()`: any transition entering Step 4 or beyond from prior steps (`targetStep >= 4 && currentStepNum < 4`) strictly checks pending evaluation lifecycle and Step 3 declarations validity. If pending or invalid, returns `false` with error toast.<br>2. Added static method `WizardController.canTransitionToStep(targetStep)`: evaluates FSM transition and enforces Step 3 pending evaluation and declaration gates, returning `{ allowed: false, error: ... }` when incomplete.<br>3. In `js/events/bindings.js`, updated Stepper Header click listener from `if (current === 3 && stepNum > 3)` to `if (stepNum > current && stepNum >= 4)`.<br>4. Added dedicated adversarial unit tests (Tests 24 & 25 in `stage4GoaDataEntry.test.js`). | **PASS (Tests 24 & 25 pass; direct Stepper jump Step 2 -> Step 4 is strictly blocked when pending or declarations incomplete)** |
| **Review 13 Blocker 2: Cross-Will Asynchronous State Contamination** | When Will A evaluation was in-flight and user switched to Will B, if Will A's delayed request failed (e.g. 500 error) or completed late, Will A's handler unconditionally set `patch.legalEvaluation = null` or `isStale: true`, wiping out or corrupting Will B's valid evaluation while leaving Will B lifecycle as `completed`. | In `js/services/legalCompliance.js`, guarded every store mutation (`legalEvaluation`, `legalEvaluationError`, `legalEvaluationLifecycle`) with strict identity and generation matching: only mutate store if `latestLifecycle.willId === targetWillId && latestWillId === targetWillId && latestLifecycle.generation === requestGeneration`. Any delayed response, failure, or stale notification for an inactive Will is completely discarded without touching store state.<br>Added dedicated adversarial unit tests (Tests 26 & 27). | **PASS (Tests 26 & 27 pass; Will A delayed failure or late success leaves Will B evaluation and lifecycle 100% intact)** |
| **Review 12: Step 3 Pending-Evaluation Gate** | Step 1 initiates `evaluateWillLegalCompliance()` asynchronously without awaiting. If user navigates to Step 3 before evaluation finishes, `resolveGoaJurisdictionStatus()` had no explicit `pending` state and could fall back to client-side `classifyGoaJurisdiction(personal, null)`. `validateInheritanceDeclarations()` could accept `GOA_NOT_APPLICABLE` without confirming fresh, completed backend evaluation. | 1. Introduced explicit evaluation lifecycle state (`idle`, `pending`, `completed`, `failed`, `stale`) in `store.js` and `legalCompliance.js` tied to active `willId`, `inputFingerprint`, and `generation`.<br>2. Set `pending` immediately before network fetch begins; clears only upon verified response, failure, or stale discard.<br>3. In `goaPersonalMetadata.js`, `resolveGoaJurisdictionStatus()` checks `lifecycle.status`. While `pending`, `failed`, `stale`, or `lifecycle.willId !== activeWillId`, strictly returns `GOA_STATUS_UNDETERMINED`, barring client fallback.<br>4. In `goaInheritanceDeclarations.js`, `validateInheritanceDeclarations()` checks `lifecycle.status === 'pending'` (blocks with `isPending: true`) and requires `isCompletedAndCurrent === true` to accept `GOA_NOT_APPLICABLE` exemption.<br>5. In `bindings.js`, Step 3 Next button and stepper header click guard verify pending lifecycle and block advance with error toast.<br>6. Added 6 dedicated adversarial tests (Tests 18–23). | **PASS (All 6 adversarial lifecycle tests pass; Step 3 strictly blocked while evaluation is pending)** |
| **Review 11 Finding 1: Browser-Side Forged Token Rejection** | When running in the browser without cryptographic verifier (`getCryptographicContextVerifier() === null`), `resolveGoaJurisdictionStatus()` previously checked structural agreement without HMAC verification, accepting a forged Version 3 token with a 64-zero signature. | Strictly fail closed: `resolveGoaJurisdictionStatus()` checks `typeof verifier === 'function'`. If no cryptographic verifier is registered (browser runtime without HMAC secrets), the resolver strictly refuses to treat client-held HMAC claims as authenticated, returning `GOA_STATUS_UNDETERMINED`. Fallback to domain evaluation occurs only when no server context is present, ensuring fabricated tokens can NEVER turn undetermined status into an unverified bypass. | **PASS (Adversarial test with 64-zero signature and null verifier returns GOA_STATUS_UNDETERMINED)** |
| **Review 11 Finding 2: In-Flight Evaluation Race Condition & Staleness** | Step 1 evaluation runs asynchronously without awaiting; if the user edits personal particulars while the request is in flight, the response unconditionally wrote `isStale: false`. Dynamic Goa metadata DOM inputs did not trigger `markEvaluationStale()`. | Implemented evaluation generation counter (`currentEvaluationGeneration`) and canonical input fingerprinting (`computeEvaluationInputFingerprint`). `markEvaluationStale()` increments generation on every input change. Dynamic inputs (`stage4PlaceOfBirth`, `stage4MotherName`, `stage4Occupation`, `stage4MaritalStatus`) call `markEvaluationStale()`. If generation, input fingerprint, or willId mismatches when the response arrives, the stale response is discarded (throws `ERR_EVALUATION_STALE`) and `isStale: false` is never written. Cross-Will isolation prevents response reuse across Wills. | **PASS (5 dedicated adversarial race condition and staleness tests pass)** |
| **Clean Patch Application with ZERO Warnings** | Patch requires clear documentation of line ending configuration to ensure reproducible clean application without whitespace preimage failures. | Preserved baseline CRLF line endings and stripped trailing whitespace. When applied with `git -c core.autocrlf=true apply --check STAGE4_WP41_FINAL.patch`, exits with code `0`. Actual apply `git -c core.autocrlf=true apply STAGE4_WP41_FINAL.patch` completes with **ZERO warnings**. | **PASS (0 errors, 0 warnings, exit code 0)** |
| **Deliverable Integrity & Credential Hygiene** | Embedded patch must match standalone patch byte-for-byte; zero `.env` credentials in archive. | Standalone patch matches embedded patch in `smartwill-india-stage4-wip.zip` and `STAGE4_WP41_SUBMISSION_PACKAGE.zip` byte-for-byte. Exactly 0 `.env` files in WIP and submission package (only `.env.example`). | **PASS (Byte-for-byte MATCH, 0 credentials)** |

---

## 2. Patch Scope & File Inventory (Exactly 18 Files)

```
 api/evaluate-legal.js                    |   30 +-
 functions/evidenceVerificationEngine.cjs |   81 +-
 js/app.js                                |    2 +
 js/events/bindings.js                    |   72 +-
 js/legal/evidenceValidator.js            |   18 +-
 js/render/beneficiaries.js               |    2 +
 js/services/cloudSync.js                 |   47 +-
 js/services/draftSerializer.js           |   94 +-
 js/services/legalCompliance.js           |  520 +++++++
 js/services/pdf.js                       |   70 +-
 js/stage4/goaInheritanceDeclarations.js  |  356 +++++
 js/stage4/goaPersonalMetadata.js         |  284 ++++
 js/state/store.js                        |   50 +-
 js/wizard/controller.js                  |   64 +
 js/wizard/stateAdapter.js                |    4 +
 server/evidenceVerificationEngine.js     |    3 +-
 tests/unit/stage4DraftContract.test.js   |  260 ++++
 tests/unit/stage4GoaDataEntry.test.js    | 2294 ++++++++++++++++++++++++++++++
 18 files changed, 4158 insertions(+), 93 deletions(-)
```

### Modified Source Files (13 Files)
1. `api/evaluate-legal.js` — Server-side legal evaluation endpoint, issues Version 3 HMAC-signed context tokens bound to canonical snapshot hash and jurisdiction status.
2. `functions/evidenceVerificationEngine.cjs` — Issues and verifies Version 3 tokens with constant-time HMAC check, strict TTL, snapshotHash binding, and jurisdictionStatus binding.
3. `server/evidenceVerificationEngine.js` — Re-exports context token verification and issuance helpers.
4. `js/app.js` — Initializes Stage 4 Goa metadata and inheritance declaration listeners on wizard startup.
5. `js/events/bindings.js` — Dynamic Goa input event wiring (`markEvaluationStale`), Step 1 evaluation initiation, Step 3 Next button pending-evaluation blocker guard, and Stepper header guard (`stepNum >= 4`).
6. `js/legal/evidenceValidator.js` — Central evidence and server context token validation; provides registered verifier hook.
7. `js/render/beneficiaries.js` — Renders Step 3 Goa inheritance declarations container.
8. `js/services/cloudSync.js` — Sanitizes draft state during Firestore cloud sync; converts Firestore Timestamps; strips transient evaluation contexts.
9. `js/services/draftSerializer.js` — Serializes, validates, and hydrates Stage 4 draft state with migration safeguards, schema versioning, and legacy compatibility.
10. `js/services/pdf.js` — Passes evaluated legal compliance context to PDF generation pipelines.
11. `js/state/store.js` — Atomic state store schema updates: `legalEvaluationLifecycle` state machine, Stage 4 declarations schema, and store reset.
12. `js/wizard/controller.js` — Central wizard transition guard: enforces Step 3 pending evaluation and declaration gates before entering Step 4+; adds `canTransitionToStep(targetStep)`.
13. `js/wizard/stateAdapter.js` — Adapts Stage 4 Goa declarations to domainState and uiState interfaces.

### New Stage 4 Core Implementation Modules (2 Files)
14. `js/services/legalCompliance.js` — Authoritative client-side evaluation service with lifecycle state machine, generation counter, input fingerprinting, `isRequestCurrentAndActive` validation across all completion, failure, and stale branches, fail-closed error handling, and cross-Will mutation isolation.
15. `js/stage4/goaInheritanceDeclarations.js` — Step 3 Goa inheritance declarations UI, record CRUD, and validation engine with pending evaluation gate.
16. `js/stage4/goaPersonalMetadata.js` — Step 1 personal metadata inputs, PIN code age derivation, and server-authenticated jurisdiction status resolver.

### New Test Suites (2 Files)
17. `tests/unit/stage4DraftContract.test.js` — 9 unit tests for Stage 4 contract serialization, cloud sync sanitization, and migration compatibility.
18. `tests/unit/stage4GoaDataEntry.test.js` — 50 unit, contract, integration, and adversarial tests covering personal metadata, inheritance declarations, server context authentication, in-flight race conditions, Stepper navigation bypass, cross-Will isolation, same-Will error path defenses, and stale-branch pending fingerprint verification (Test 32).

---

## 3. Byte-for-Byte Preservation of Protected Stage 3 Baseline Files (0-Diff)

| # | File Path | Baseline SHA-256 | Applied SHA-256 | Status |
|---|---|---|---|---|
| 1 | `api/_lib/validation/willDataSchema.js` | `64427CD4596C71D469E44B3A8384030AFADB112FD418BEEE024D415135453651` | `64427CD4596C71D469E44B3A8384030AFADB112FD418BEEE024D415135453651` | **MATCH (0-diff)** |
| 2 | `functions/willSnapshotSerializer.cjs` | `43770679BED926ED826CFB6FCA727C04FAC0C4CA13ECB111F306AC8D45ACD762` | `43770679BED926ED826CFB6FCA727C04FAC0C4CA13ECB111F306AC8D45ACD762` | **MATCH (0-diff)** |
| 3 | `app.html` | `12DEE2BE9C04F6CAAB42E3DBE763FA972E3D37D5735DA295BAFCFDE8E64AD3E2` | `12DEE2BE9C04F6CAAB42E3DBE763FA972E3D37D5735DA295BAFCFDE8E64AD3E2` | **MATCH (0-diff)** |
| 4 | `js/services/pdfGoaSection333.js` | `D140C6916AD216B6AC6D4D160EA3D29BBF9B3A63753E678FCD38A6B72829AF22` | `D140C6916AD216B6AC6D4D160EA3D29BBF9B3A63753E678FCD38A6B72829AF22` | **MATCH (0-diff)** |
| 5 | `js/legal/matrimonialRegime.js` | `A5AFCFE36B0590B8A3548D22AFCEC2522B677ADE746D3A488C5235A341F36DB4` | `A5AFCFE36B0590B8A3548D22AFCEC2522B677ADE746D3A488C5235A341F36DB4` | **MATCH (0-diff)** |
| 6 | `js/legal/titleVerification.js` | `D6BAD7C7B7A2ECC86381C1784988D987A03EAE4D8D4D8131CE8519B86AB4641C` | `D6BAD7C7B7A2ECC86381C1784988D987A03EAE4D8D4D8131CE8519B86AB4641C` | **MATCH (0-diff)** |
| 7 | `js/legal/readinessIndex.js` | `D9D216883C89799A67C598DBF305BB9C91F077F1FAE3F27DAFA0F73F9D9F4264` | `D9D216883C89799A67C598DBF305BB9C91F077F1FAE3F27DAFA0F73F9D9F4264` | **MATCH (0-diff)** |
| 8 | `js/wizard/fsm.js` | `48D45D1835ED3E6F5C27B57F6F7A47B6E86464A259618FBA03CA6A9AF9587B55` | `48D45D1835ED3E6F5C27B57F6F7A47B6E86464A259618FBA03CA6A9AF9587B55` | **MATCH (0-diff)** |
| 9 | `js/wizard/stepper.js` | `15A2E1E29E8FFF27156A866DBDD951D255E6B9480005FD108A0676C77C84354D` | `15A2E1E29E8FFF27156A866DBDD951D255E6B9480005FD108A0676C77C84354D` | **MATCH (0-diff)** |
| 10 | `js/wizard/guards.js` | `FCCBF6A0604DAF6B39DC1EDCF73582949658EC1E57BD380D6DF28D1AFE4C4A8D` | `FCCBF6A0604DAF6B39DC1EDCF73582949658EC1E57BD380D6DF28D1AFE4C4A8D` | **MATCH (0-diff)** |
