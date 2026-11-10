# SmartWill India — Stage 4 Work Package 4.2: Implementation Plan
## Authoritative Calculator-to-PDF Integration

**Document Reference:** `STAGE4_WP42_IMPLEMENTATION_PLAN.md`  
**Date:** 9 November 2026  
**Status:** **PROPOSED PLAN — PENDING EXTERNAL ADVERSARIAL REVIEW & APPROVAL (NO CODE MODIFIED)**  
**Governing Protocol:** SmartWill India Permanent Engineering Governance Protocol (§§1–8)  
**Target Milestone:** Stage 4 Work Package 4.2 (WP4.2)  
**Preceding Milestone:** Stage 4 Work Package 4.3 (WP4.3 — Technically Certified in Review 26)

---

## 1. Executive Summary & Objectives

Following the technical certification and closure of **WP4.3** in Review 26, this document specifies the detailed engineering implementation plan for **WP4.2 — Authoritative Calculator-to-PDF Integration**.

### Core Non-Negotiable Directives (Review 26):
1. **Preserve All Protected Files:** The Stage 3 calculation formulas in `js/legal/inheritanceCalculator.js` and the nine frozen protected files remain **100% untouched**.
2. **Backend-Authoritative Binding:** PDF generation must consume the backend-authoritative calculation (`inheritanceCalculation`) produced by `api/evaluate-legal.js` and bound to the verified statutory `snapshotHash`.
3. **Backend-Enforced Verification Gate:** Security, payment, and statutory verification gates must be strictly enforced on the server (`api/evaluate-legal.js` and `api/verify-download.js`), never delegating trust to browser-supplied calculations or snapshot hashes.
4. **Exact PDF Visual Preservation:** Maintain the certified 4-page layout, 50mm left margin, Helvetica 8.5pt typography, and double line spacing (6.8mm) of the Goa Section 333 Open Will deed with zero visual degradation.
5. **Fail-Closed Architecture:** Strict abortion upon detection of inofficious legitime breach, provisional advisory status, estate insolvency, or snapshot tampering.
6. **Zero Code Modification Before Plan Approval:** Antigravity will make **zero code modifications** until this plan is formally reviewed and approved by the external reviewer.

---

## 2. Producer-to-Consumer Data Flow Trace (§§1, 8 Protocol)

```mermaid
flowchart TD
    subgraph Client ["Client Browser / Wizard UI"]
        A["Testator Data in State Store (store.js)"] --> B["draftSerializer.js / cloudSync.js"]
        B --> C["Client calls evaluateWillLegalCompliance() in legalCompliance.js"]
    end

    subgraph Backend_Eval ["Backend Serverless API: /api/evaluate-legal.js"]
        C --> D["Verify Firebase ID Token & Firestore Will Ownership"]
        D --> E["Validate Will Schema (willDataSchema.js)"]
        E --> F["Execute calculateGoaInheritance(effectiveWillData)"]
        F --> G["canonicalizeWillSnapshot() -> Compute snapshotHash"]
        G --> H{"Authoritative Gate: canGenerateWill?"}
        H -->|Inofficious Breach / Counsel Required / Debts Exceed Assets| I["Blocker Added: canGenerateWill = false; pdfIssuanceToken = null"]
        H -->|All Checks Pass & Paid Order Verified| J["Issue pdfIssuanceToken (claims: snapshotHash, canGenerateWill)"]
        J --> K["Assemble evaluatedWillData: attach authoritativeCalculation & snapshotHash"]
        K --> L["Return HTTP 200 with evaluatedWillData & pdfIssuanceToken"]
    end

    subgraph Backend_Download ["Backend Serverless API: /api/verify-download.js"]
        L --> M["Client calls /api/verify-download with orderId, willId, snapshotHash, token"]
        M --> N["Verify pdfIssuanceToken signature & claims: canGenerateWill == true"]
        N --> O["Firestore Transaction: Verify Paid Order & canonicalize(persistedWill) == snapshotHash"]
        O --> P["Record Issuance Audit & Return authorized: true"]
    end

    subgraph Client_PDF ["PDF Generation Engine (js/services/)"]
        P --> Q["pdf.js: generateWillPDF(evaluatedWillData)"]
        Q --> R["Routes to generateGoaSection333PDF(evaluatedWillData)"]
        R --> S["Verify willData.authoritativeCalculation.snapshotHash == willData.snapshotHash"]
        S --> T{"Enforce Fail-Closed Status Checks"}
        T -->|INOFFICIOUS_BREACH| U["THROW ERR_LEGITIME_BREACH"]
        T -->|PROVISIONAL_ADVISORY| V["THROW ERR_INHERITANCE_COUNSEL_REVIEW_REQUIRED"]
        T -->|ESTATE_INSOLVENT| W["THROW ERR_ESTATE_INSOLVENT"]
        T -->|Sound Status| X["Render Section III using authoritative calc values"]
        X --> Y["Produce 4-Page Goa Section 333 Open Will Deed (Identical Layout)"]
    end
```

### 2.1 Step-by-Step Contract Specification

| Boundary | Producer | Consumer | Data Object / Fields Passed | Expected Types & Verification |
| :--- | :--- | :--- | :--- | :--- |
| **B-1: Legal Evaluation Response** | `api/evaluate-legal.js` | `js/services/legalCompliance.js` -> `js/services/pdf.js` | `evaluatedWillData`: `{ ...willData, authoritativeCalculation, snapshotHash, authenticatedServerContext }` | `authoritativeCalculation`: Object containing `status`, `statutoryLegitimeValue`, `statutoryDisposableQuota`, `section89ComputationBase`, `snapshotHash`. Type validated against calculation schema. |
| **B-2: Download Verification** | `api/evaluate-legal.js` | `api/verify-download.js` | `pdfIssuanceToken`: HMAC-SHA256 signed JWT with `claims: { userId, willId, orderId, snapshotHash, canGenerateWill: true }` | Verified against server secret; must match Firestore transaction recomputed hash of `canonicalizeWillSnapshot(will)`. |
| **B-3: Orchestration to Goa Engine** | `js/services/pdf.js` | `js/services/pdfGoaSection333.js` | `generateGoaSection333PDF(evaluatedWillData)` | Preserves `evaluatedWillData.authoritativeCalculation` and `snapshotHash` without stripping. |
| **B-4: In-Engine Consumption** | `evaluatedWillData.authoritativeCalculation` | `pdfGoaSection333.js` Section III | `calc.statutoryLegitimeValue`, `calc.statutoryDisposableQuota`, `calc.section89ComputationBase`, `calc.legitimeDescription` | Verified `snapshotHash` match. Fail-closed on any non-sound calculation status. |

---

## 3. Strict Fail-Closed Architecture & Backend Verification Gate

### 3.1 Backend Protection Against Client Tampering (§2 & §8 Protocol)
1. **Zero Trust for Client Calculations:** The client browser is **never** permitted to calculate or override succession arithmetic. The authoritative calculation is performed solely on the server inside `api/evaluate-legal.js` using the canonical snapshot.
2. **Zero Trust for Client Snapshot Hashes:** The client cannot forge a `snapshotHash`. The `snapshotHash` is computed on the server from the Firestore record and signed into the cryptographic `pdfIssuanceToken`.
3. **Transaction-Level Integrity in `/api/verify-download`:** In `api/verify-download.js`, inside a Firestore atomic transaction:
   - The persisted Will document is re-canonicalized via `canonicalizeWillSnapshot`.
   - The SHA-256 hash of the canonical snapshot is computed.
   - If `persistedHash !== claims.snapshotHash`, the transaction immediately aborts with `HTTP 409 ERR_STALE_EVALUATION_SNAPSHOT`.
   - If the payment order is not verified, not bound to this Will, or cross-user, it aborts with `HTTP 403`.
4. **Backend Blockers on Calculation Status:**
   - In `api/evaluate-legal.js`, if `inheritanceCalculation.mathematicalStatus === CALCULATION_STATUS.INOFFICIOUS_BREACH`:
     `effectiveAuditBlockers.push({ code: 'ERR_LEGITIME_BREACH' })` -> `canGenerateWill = false`.
   - If `inheritanceCalculation.requiresCounselVerification === true`:
     `effectiveAuditBlockers.push({ code: 'ERR_INHERITANCE_COUNSEL_REVIEW_REQUIRED' })` -> `canGenerateWill = false`.
   - If `canGenerateWill === false`, `pdfIssuanceToken` is set to `null`, completely blocking `/api/verify-download`.

### 3.2 In-Engine Fail-Closed Defense in `pdfGoaSection333.js`
Even if a caller invokes `generateGoaSection333PDF` directly:
1. **Snapshot Integrity Check:**
   If `willData.authoritativeCalculation` is supplied:
   It asserts that `willData.authoritativeCalculation.snapshotHash === willData.snapshotHash`. If mismatched, throws `ERR_SNAPSHOT_HASH_MISMATCH`.
2. **Status Assertion Gate:**
   - `INOFFICIOUS_BREACH`: Throws `ERR_LEGITIME_BREACH: Inofficious disposition detected. Legitime reservation cannot be satisfied.`
   - `PROVISIONAL_ADVISORY_PENDING_COUNSEL`: Throws `ERR_INHERITANCE_COUNSEL_REVIEW_REQUIRED: Inheritance arithmetic is provisional and requires qualified counsel verification.`
   - `ESTATE_INSOLVENT`: Throws `ERR_ESTATE_INSOLVENT: Estate debts exceed asset values.`
3. **Graceful Backward-Compatible Fallback for Unit Tests:**
   For existing unit test fixtures in `tests/unit/legalEngine2_1.test.js` that call `generateGoaSection333PDF(willData)` directly without passing through `/api/evaluate-legal`:
   If `willData.authoritativeCalculation` is absent, it executes `calculateGoaInheritance(willData)` and enforces the same fail-closed status assertions, preserving 100% test compatibility.

---

## 4. Visual Layout & Geometry Preservation Strategy

Review 26 demonstrated that Dr. Joseph Fernandes's Goa Section 333 deed achieved an **identical SHA-256 hash across all 4 pages** between Stage 3 baseline and WP4.3. Maintaining this exact visual preservation is a primary requirement.

### 4.1 Layout Preservation Rules:
1. **Geometry Constraints:**
   - A4 page dimensions: 210 × 297 mm.
   - Left margin: **50 mm** (statutory requirement under Section 333(1) for Special Notary binding).
   - Right margin: **10 mm**.
   - Top margin: **30 mm**.
   - Bottom margin: **30 mm**.
   - Usable content width: **150 mm**.
2. **Typography Constraints:**
   - Font family: `Helvetica` throughout.
   - Body font size: **8.5 pt**.
   - Line height: **6.8 mm** (strict double line spacing).
   - Section headers: **9.0 pt bold**.
   - Preamble title: **10.5 pt bold**.
3. **Section III Content Invariance:**
   - The authoritative calculation values (`statutoryLegitimeValue`, `section89ComputationBase`, `statutoryDisposableQuota`, and `legitimeDescription`) produced by the backend are mathematically identical to the baseline calculations for a valid estate.
   - The rendered narrative text in Section III will contain the exact same words and characters.
   - Therefore, the line breaks, paragraph flow, and page break positions will be **100% visually invariant**.
4. **No Premature Addendum Injections:**
   - Dedicated multi-row calculation addenda or audit schedules will NOT be forced into the 4-page Open Will deed body, preventing any unwanted pagination shifts or font compression.

---

## 5. Scope of Affected Files

### 5.1 Production Code Modifications (Minimal & Targeted):
1. **`api/evaluate-legal.js`** (~10 lines added):
   - Bind `snapshotHash` to `inheritanceCalculation`.
   - Embed `authoritativeCalculation: inheritanceCalculation` into `evaluatedWillData`.
2. **`js/services/pdf.js`** (~5 lines updated):
   - Ensure `evaluatedWillData.authoritativeCalculation` is retained when preparing `evaluatedWillData` for `generateGoaSection333PDF`.
3. **`js/services/pdfGoaSection333.js`** (~25 lines updated):
   - Consume `willData.authoritativeCalculation` when present.
   - Validate `snapshotHash` consistency.
   - Enforce fail-closed status assertions (`INOFFICIOUS_BREACH`, `PROVISIONAL_ADVISORY_PENDING_COUNSEL`, `ESTATE_INSOLVENT`).
   - Preserve existing Section III layout, geometry, typography, and 4-page structure.

### 5.2 Protected Files Preservation Status:
| File | Role | Status in WP4.2 |
| :--- | :--- | :---: |
| `api/_lib/validation/willDataSchema.js` | Zod Validation Schema | **FROZEN (0-diff)** |
| `functions/willSnapshotSerializer.cjs` | Canonical Snapshot Serializer | **FROZEN (0-diff)** |
| `app.html` | Application HTML Shell | **FROZEN (0-diff)** |
| `js/legal/inheritanceCalculator.js` | Goa Inheritance Calculator | **FROZEN (0-diff)** |
| `js/legal/matrimonialRegime.js` | Matrimonial Regime Engine | **FROZEN (0-diff)** |
| `js/legal/titleVerification.js` | Property Title Verification | **FROZEN (0-diff)** |
| `js/legal/readinessIndex.js` | Draft Readiness Index | **FROZEN (0-diff)** |
| `js/wizard/fsm.js` | Wizard Finite State Machine | **FROZEN (0-diff)** |
| `js/wizard/stepper.js` | Stepper Navigation | **FROZEN (0-diff)** |
| `js/wizard/guards.js` | Navigation Guards | **FROZEN (0-diff)** |

*(All 10 baseline hashes verified and protected).*

---

## 6. Risk Assessment and Mitigation

| Risk | Severity | Potential Impact | Engineering Mitigation |
| :--- | :---: | :--- | :--- |
| **R-1: Browser Calculation Injection** | **HIGH** | Attacker tampers with client memory to bypass legitime reservations. | Backend `/api/verify-download` only signs and verifies `snapshotHash` computed on the server. `pdfGoaSection333.js` asserts `calc.snapshotHash === willData.snapshotHash`. |
| **R-2: Visual Regression on Goa Deed** | **HIGH** | Pagination shift or line wrap change could alter the 4-page certified layout. | Section III wording remains identical because backend arithmetic matches baseline arithmetic. Re-render every page to PNG via Playwright and compare SHA-256 hashes against baseline. |
| **R-3: Backward Compatibility Break** | **MEDIUM** | Direct calls to `generateGoaSection333PDF` in existing test suite could fail if `authoritativeCalculation` is required. | Provide safe, deterministic fallback: if `willData.authoritativeCalculation` is omitted, calculate locally while strictly enforcing the same fail-closed status checks. |
| **R-4: Stale Snapshot Race Condition** | **MEDIUM** | User modifies assets in another tab after evaluation but before PDF download. | `/api/verify-download` re-canonicalizes the live Firestore document in a transaction. If hash diverges from token, aborts with HTTP 409 `ERR_STALE_EVALUATION_SNAPSHOT`. |

---

## 7. Proposed Test & Verification Matrix

A new dedicated test suite `tests/unit/stage4CalculatorToPdfIntegration.test.js` will be created covering:

### 7.1 Integration Scenarios:
1. **Test 1 (Positive Authoritative Integration):**
   - End-to-end trace: `/api/evaluate-legal` evaluates a valid Goa Will (Dr. Joseph Fernandes) -> returns `evaluatedWillData` containing `authoritativeCalculation` with `status: MATHEMATICALLY_SOUND` and matching `snapshotHash` -> passed to `generateGoaSection333PDF` -> successfully produces 4-page Open Will deed.
2. **Test 2 (Snapshot Hash Binding Validation):**
   - Tampered payload test: modify asset values in `willData` while keeping stale `authoritativeCalculation.snapshotHash`. Assert `generateGoaSection333PDF` rejects with `ERR_SNAPSHOT_HASH_MISMATCH`.
3. **Test 3 (Inofficious Legitime Breach Fail-Closed):**
   - Bequests exceed disposable quota -> `/api/evaluate-legal` sets `canGenerateWill = false` and `pdfIssuanceToken = null` -> `/api/verify-download` rejects with HTTP 403 -> `generateGoaSection333PDF` throws `ERR_LEGITIME_BREACH`.
4. **Test 4 (Provisional Advisory Fail-Closed):**
   - Unresolved statutory assumptions requiring counsel -> `/api/evaluate-legal` flags `inheritanceRequiresCounsel` -> throws `ERR_INHERITANCE_COUNSEL_REVIEW_REQUIRED`.
5. **Test 5 (Insolvent Estate Fail-Closed):**
   - Enforceable debts exceed total estate assets -> throws `ERR_ESTATE_INSOLVENT`.
6. **Test 6 (Regression & Protected Files Audit):**
   - Full Vitest suite execution (478+ tests passing).
   - SHA-256 hash verification confirming 0-diff on all 10 protected files and `inheritanceCalculator.js`.
7. **Test 7 (Production Build Verification):**
   - `npm run build` succeeds bundling 179+ files with exit code 0.
8. **Test 8 (Visual Layout Verification):**
   - Render Dr. Joseph Fernandes PDF to PNG images via Playwright and verify that 4 pages remain strictly intact with matching geometry and typography.

---

## 8. Implementation Approval Request

This plan is submitted for external adversarial review (ChatGPT).  
**Antigravity will NOT modify any code until this plan has been reviewed and approved.**
