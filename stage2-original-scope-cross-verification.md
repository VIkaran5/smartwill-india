# SmartWill India — Stage 2 Original Scope Cross-Verification Report
**Document Version:** 1.0.0 (Forensic Roadmap Audit)  
**Date:** 06 November 2026  
**Auditor / Agent:** Antigravity (Google DeepMind Team)  
**Target Repository:** `smartwill-india`  
**Active Branch:** `legal-engine-2.1.3-stage1`  
**Baseline Git Commit:** `293245dd69c5f7b480f159541a20787a7e822892`  
**Status:** READ-ONLY CROSS-VERIFICATION COMPLETE — SOURCE FREEZE STRICTLY MAINTAINED (0-DIFF)

---

## Executive Summary

Pursuant to the governance directive, Antigravity conducted an exhaustive, strictly read-only forensic audit across repository history, git commit logs, architectural blueprints, and source files to verify the **original intended scope of Stage 2**.

### Key Findings at a Glance:
1. **Hypothesis Confirmed:** Stage 2 was indeed originally, explicitly, and exclusively planned as **"Stage 2: Inheritance Calculator & Statutory Reductions"**.
2. **Dedicated Target File:** The intended target file for Stage 2 is `js/legal/inheritanceCalculator.js`.
3. **Deliberate Stage 1 Protection:** `js/legal/inheritanceCalculator.js` was deliberately designated as one of the **5 Protected Statutory Legal Files** during Stage 1 specifically because its development, testing, and certification were reserved for Stage 2.
4. **Architectural Nature:** Stage 2 was planned as an **integrated legal-engine core module** (called by Gate 5 of `js/legal/legalBlockers.js` and by `js/services/pdfGoaSection333.js`), not merely an isolated standalone UI widget.
5. **Partial Baseline Exists:** `js/legal/inheritanceCalculator.js` already contains a 382-line prototype covering Section 89 base calculation, Section 83 legitime quotas, and basic pro-rata/reverse-chronological reductions, supported by 5 active regression benchmarks (Tests 11–14, 31). However, the advanced statutory reduction mechanics (Sections 112, 114–121) and Muslim personal law calculation rules (Mulla/Fyzee/Shehammal) planned in the original 36-test blueprint remain unimplemented.

---

## 1. Original Roadmap & Architecture Evidence

The statutory transition from Legal Engine 1.x to Legal Engine 2.1.3 was codified in git commit `3b53e2b` (`feat(legal-engine-2.1.3): complete Stage 1 jurisdiction and personal law layer with 28 tests`) and documented in `legal_engine_2_1_plan.md`.

In Section 3 (*Stage File Ownership & System Architectural Boundaries*) and Section 4 (*Strict 4-Stage Implementation Protocol & 100-Test Reconciliation*), the project architecture was partitioned into four sequential stages:

```
┌────────────────────────────────────────────────────────────────────────┐
│ STAGE 1: JURISDICTION, PERSONAL LAW & CENTRAL BLOCKER LAYER            │
│ Files: js/legal/goaJurisdiction.js, js/legal/personalLawRouter.js,     │
│        js/legal/legalBlockers.js (Central Gate)                        │
│ Scope: Goa Sec 1(4)(a)–(g), Jose Paulo Coutinho & Ashabi Khan routing, │
│        ISA Sec 57(a)–(c), Shariat Sec 1(2), 2 & 3, Central Gate        │
│ Tests: 28 original tests (expanded to 125 active forensic tests)       │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│ STAGE 2: INHERITANCE CALCULATOR & STATUTORY REDUCTIONS                 │
│ Files: js/legal/inheritanceCalculator.js                               │
│ Scope: Sec 89 gross base, Sec 118 reduced-gift formula, Sec 110–121,   │
│        Sec 99(3)/(4), Muslim Mulla/Fyzee/Shehammal calculation        │
│ Tests: 36 statutory tests (5 reserved benchmarks currently active)     │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│ STAGE 3: MATRIMONIAL REGIME & PROPERTY TITLE VERIFICATION              │
│ Files: js/legal/matrimonialRegime.js, js/legal/titleVerification.js,   │
│        js/legal/legalBlockers.js (Section 82 Functions)                │
│ Scope: Sec 219 documentary exceptions, Title vs Heirship separation,   │
│        Sec 82 residential habitation and owelty                        │
│ Tests: 19 statutory tests                                              │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│ STAGE 4: SECTION 333 PDF GENERATOR & READINESS INDEX                   │
│ Files: js/services/pdfGoaSection333.js, js/legal/readinessIndex.js     │
│ Scope: Sec 333(1)–(8) complete checklist, Sec 333(8) boolean rule,     │
│        dynamic page geometry, cross-signature photo, manifest ZIP        │
│ Tests: 17 statutory tests                                              │
└────────────────────────────────────────────────────────────────────────┘
```

Furthermore, `AUDIT_HANDOFF.md` explicitly noted under Known Limitations:
> *"Stage 2–4 remains intentionally blocked awaiting independent Stage 1 sign-off."*

---

## 2. Exact Stage 2 Scope Specification

| Attribute | Specification from Original Architectural Plan |
| :--- | :--- |
| **1. Original Stage Name** | **Stage 2: Inheritance Calculator & Statutory Reductions** |
| **2. Exact Objective** | Implement a deterministic, court-admissible statutory calculation engine for estate base valuation, forced heirship legitime determination, collation of advancements, inofficious reduction hierarchies, and personal law testamentary quotas. |
| **3. Features & Modules Included** | 1. Section 89 Gross Computation Base (`netAssetsAtDeath + totalLifetimeGifts - enforceableDebts`).<br>2. Substituted Section 83 Legitime Quotas (Goa Act 35 of 2023).<br>3. Independent Forced Heir Discovery (`familyStructure` schema audit).<br>4. Sections 110–121 Statutory Reduction Hierarchy (pro-rata legacies first, reverse-chronological inter vivos gifts second).<br>5. Sections 114–121 Advanced Reductions (same-date gift grouping, indivisible properties, co-heir retention, fruits and profits).<br>6. Sections 99(3)/(4), 115, 116 Asset Valuation Dynamics.<br>7. Section 45 Estate Insolvency Protection.<br>8. Muslim Personal Law Testamentary Quotas (1/3rd net estate limit, Sunni/Shia heir assent rules). |
| **4. Governing Legal Provisions** | - *Goa Succession Act, 2012 (Goa Act 23 of 2016)*: Sections 45, 83, 89, 90–109, 110–121.<br>- *Goa Succession Amendment Act, 2023 (Goa Act 35 of 2023)*: Substituted Section 83.<br>- *Muslim Personal Law (Shariat) Application Act, 1937*: Sections 2 & 3.<br>- *Judicial Precedents*: *Jose Paulo Coutinho v. Maria Luiza Valentina Pereira*, (2019) 20 SCC 85; *Ashabi Khan v. Pravin Khan*, 2007 (4) ALL MR 604; *Shehammal v. Hasan Khani Rawther*, (2011) 9 SCC 223; Sir Dinshah Mulla *Principles of Mahomedan Law* (22nd Ed., Sec 115, 117, 118). |
| **5. Expected User Journey** | In the Will Creation Wizard (Steps 2, 3, 4, 5):<br>1. User declares family structure (identifying surviving forced heirs: descendants, spouse, parents, ascendants).<br>2. User records itemized assets with valuations and matrimonial classification.<br>3. User declares enforceable estate debts (or affirmatively certifies zero debts).<br>4. User declares lifetime gifts (or affirmatively certifies zero gifts).<br>5. The calculation engine audits the bequests: if dispositions exceed the disposable quota, an inofficious breach warning/blocker is displayed with an executable reduction schedule. |
| **6. Frontend & Backend Components** | - **Core Engine:** `js/legal/inheritanceCalculator.js`.<br>- **Pre-flight Audit Gate:** `js/legal/legalBlockers.js` (Gate 5 `ERR_INHERITANCE_INCOMPLETE`, `ERR_ESTATE_INSOLVENT`, `ERR_LEGITIME_BREACH`).<br>- **Statutory Document Producer:** `js/services/pdfGoaSection333.js` (populates Section III estate valuation & legitime percentages).<br>- **Quality Gate:** `js/legal/readinessIndex.js` (factors legitime compliance into draft readiness score).<br>- **Server API:** `api/evaluate-legal.js` (server-side verification of calculation compliance). |
| **7. Existing Target File** | `js/legal/inheritanceCalculator.js` (currently 382 lines, exports `calculateGoaInheritance` and `CALCULATION_STATUS`). |
| **8. Dependencies on Stage 1** | - Requires Stage 1 jurisdiction determination (`classifyGoaJurisdiction`): Section 83/89 calculations only apply when Goa jurisdiction is confirmed.<br>- Requires Stage 1 personal law routing (`resolvePersonalLawRegime`): routes Muslim wills to Shariat 1/3rd calculations if Section 3 declaration is verified.<br>- Requires Stage 1 fail-closed anti-bypass discipline: rejects naked booleans, enforces affirmative declarations for debts and gifts. |
| **9. Expected Deliverables** | 1. Fully certified `js/legal/inheritanceCalculator.js` implementing all Sections 110–121 reduction rules and Muslim calculations.<br>2. Comprehensive unit regression suite covering all 36 Stage 2 statutory test scenarios in `tests/unit/legalEngine2_1.test.js`.<br>3. Integration verification with `js/legal/legalBlockers.js` and `api/evaluate-legal.js`.<br>4. Zero regression across all 125 Stage 1 active tests and full repo suites. |
| **10. Original Acceptance Criteria** | 1. Strict mathematical compliance with Section 89 formula: `ComputationBase = max(0, Assets - Debts) + LifetimeGifts`.<br>2. Exact application of substituted Section 83 quotas: Descendants = 50% / 50%; Spouse only = 100% / 0%; Parents only = 100% / 0%; Other ascendants = 33.33% / 66.67%; No forced heirs = 0% / 100%.<br>3. Deterministic reduction schedule: Legacies reduced pro-rata first; remaining excess triggers reverse-chronological inter vivos gift reduction.<br>4. Indivisible immovable reduction handling (>50% vs =50% vs <50%) pursuant to Section 117.<br>5. Co-heir retention formula under Section 118.<br>6. Muslim estate calculations enforcing funeral/debt deductions and Sunni/Shia heir consent rules.<br>7. Strict fail-closed error codes: `ERR_INHERITANCE_INCOMPLETE`, `ERR_ESTATE_INSOLVENT`, `ERR_LEGITIME_BREACH`. |

---

## 3. Verification of the Inheritance Calculator Assumption

### Question 1: Was Stage 2 originally planned as an Inheritance Calculator?
**CONFIRMED (YES).**  
In `legal_engine_2_1_plan.md` (authored at commit `3b53e2b` and maintained through Revision 12), Stage 2 is explicitly titled:  
`STAGE 2: INHERITANCE CALCULATOR & STATUTORY REDUCTIONS`.

### Question 2: Standalone calculator vs. integrated legal-engine module?
**INTEGRATED MODULE.**  
It was designed as a core engine library (`js/legal/inheritanceCalculator.js`) called directly by:
- `js/legal/legalBlockers.js` at Gate 5 of the central pre-flight audit.
- `js/services/pdfGoaSection333.js` to render statutory clauses in the Section 333 PDF.
- `js/legal/readinessIndex.js` to compute the readiness score.
While its calculation functions can power an interactive user-facing widget, its architectural specification is an integrated deterministic legal engine component.

### Question 3: Which specific inheritance laws and statutory provisions were included?
1. **Goa Succession Act, 2012 (Goa Act 23 of 2016)**:
   - Section 45: Estate insolvency and creditor priority over testamentary bequests.
   - Section 83 (as amended by Goa Act 35 of 2023): Substituted forced heirship quotas (legitime vs disposable portion).
   - Section 89: Calculation base (`netAssetsAtDeath + lifetimeGifts`) and fortuitously perished gift exemption (Section 89(2)).
   - Sections 90–109: Collation (*colação*) of advancements by descendants into the legitime pool.
   - Sections 110–121: Reduction of inofficious bequests and gifts (*redução das liberalidades inoficiosas*).
   - Section 99(3)/(4), 115, 116: Valuation of movables, immovables, livestock, and securities.
2. **Muslim Personal Law (Shariat) Application Act, 1937**:
   - 1/3rd disposable limitation on net estate (after funeral expenses and enforceable debts).
   - Sunni (Hanafi) bequest-to-heir consent requirement of all other heirs post-death.
   - Shia (Ithna Ashari) exception permitting bequests to heirs up to 1/3rd without co-heir consent.
3. **Supreme Court Precedent**:
   - *Jose Paulo Coutinho (2019)* & *Ashabi Khan (2007)*: Goa special law supremacy over personal laws for Goan domiciles.
   - *Shehammal v. Hasan Khani Rawther (2011)*: Muslim heir assent mechanics.

### Question 4: Was the calculation engine already partially implemented?
**YES.**  
`js/legal/inheritanceCalculator.js` exists in the repository (382 lines). It currently contains:
- `calculateGoaInheritance(willData)` function.
- Section 89 base calculation.
- Substituted Section 83 legitime ratio allocation.
- Independent `familyStructure` extraction.
- Section 45 estate insolvency check.
- Preliminary pro-rata legacy and reverse-chronological gift reduction.
Currently, 5 active tests in `tests/unit/legalEngine2_1.test.js` verify this partial baseline:
- `Test 11`: Section 89(1) Base adds ALL lifetime gifts; Section 89(2) perished property excluded.
- `Test 12`: Forced Heirs: Omitted child in Will identified via familyStructure.
- `Test 13`: Section 83(d): Other ascendants receive 1/3 legitime.
- `Test 14`: Estate Insolvency: Debts exceeding assets triggers fatal blocker.
- `Test 31`: Priority: Legacies reduced pro-rata first; remaining excess forces reverse-chronological gift reduction.

### Question 5: Is `js/legal/inheritanceCalculator.js` the intended Stage 2 development target?
**CONFIRMED (YES).**  
Table 3 of `legal_engine_2_1_plan.md` explicitly assigns `js/legal/inheritanceCalculator.js` as the sole primary source file owned by Stage 2.

### Question 6: Was it deliberately protected during Stage 1 because it was reserved for Stage 2?
**CONFIRMED (YES).**  
During Stage 1 (Revisions 7 through 14.1), the engineering protocol locked down 5 statutory legal files:
1. `js/legal/inheritanceCalculator.js` (Stage 2)
2. `js/legal/matrimonialRegime.js` (Stage 3)
3. `js/legal/titleVerification.js` (Stage 3)
4. `js/legal/readinessIndex.js` (Stage 4)
5. `js/services/pdfGoaSection333.js` (Stage 4)
These files were protected with a strict 0-diff mandate to ensure that Stage 1 focused exclusively on jurisdiction, personal law routing, and backend evidence security without premature mutation of downstream calculation layers.

---

## 4. Completed vs. Pending Requirements for Stage 2

| Feature / Statutory Provision | Current Status | Implemented Details | Pending Work for Stage 2 Completion |
| :--- | :--- | :--- | :--- |
| **Section 89 Calculation Base** | **Partially Implemented** | Base = `(Assets - Debts) + Gifts`. Excludes fortuitously perished gifts under Sec 89(2). Covered by Test 11. | Need explicit handling of date of opening valuation vs date of gift valuation (Sec 115 vs 116). |
| **Substituted Section 83 Quotas** | **Implemented** | Descendants (50/50), Spouse (100/0), Parents (100/0), Other Ascendants (33.33/66.67), No forced heirs (0/100). Covered by Tests 12, 13. | Fully verified against Act 35 of 2023. |
| **Section 45 Estate Insolvency** | **Implemented** | Emits `ESTATE_INSOLVENT` and fatal blocker if debts > assets. Covered by Test 14. | Refine creditor claim classifications. |
| **Sections 111 & 112 Legacy Reduction** | **Partially Implemented** | Pro-rata reduction of testamentary bequests. Covered by Test 31. | **Pending:** Express priority order in Will (Sec 112) and express exemption clauses protecting specific bequests. |
| **Sections 113 & 114 Lifetime Gift Reduction** | **Partially Implemented** | Reverse chronological reduction by date. Covered by Test 31. | **Pending:** Same-date grouping (Sec 114), same deed different dates, complex transitive groups. |
| **Section 117 Indivisible Immovable Property** | **Not Implemented** | None in current file. | **Pending:** Three-tier reduction threshold (>50% reverts to estate; =50% donee retains; <50% donee retains + cash compensation). |
| **Section 118 Donee Co-Heir Retention** | **Not Implemented** | None in current file. | **Pending:** Formula `propertyValue <= legitime + reducedGiftValue`. Partition mass return on failure. |
| **Section 119 Alienated / Mortgaged Assets** | **Not Implemented** | None in current file. | **Pending:** Alienated property value at opening of succession; mortgage redemption recovery from donee. |
| **Sections 120 & 121 Restitution & Fruits** | **Not Implemented** | None in current file. | **Pending:** Insolvent donee transferee liability (Sec 120); liability for fruits from date of demand vs death (Sec 121). |
| **Muslim Testamentary Quotas** | **Not Implemented** | Routed in `personalLawRouter.js`, but calculation logic not in `inheritanceCalculator.js`. | **Pending:** 1/3rd disposable quota ceiling, funeral expense deduction, Sunni heir assent vs Shia 1/3rd exception. |

---

## 5. Recommended First Stage 2 Work Package

To maintain the same rigor that achieved Stage 1 certification, Antigravity recommends dividing Stage 2 into manageable, reviewable work packages:

### Work Package 2.1: Section 110–121 Statutory Reduction Hierarchy
1. **Scope:**
   - Implement Section 112 express priority and exemption clauses in `calculateGoaInheritance`.
   - Implement Section 114 same-date gift grouping and transitive date/deed reconciliation.
   - Implement Section 117 indivisible property threshold mechanics (>50%, =50%, <50%).
   - Implement Section 118 co-heir donee retention formula.
2. **Test Deliverable:**
   - Implement dedicated unit test scenarios in `tests/unit/legalEngine2_1.test.js` covering Tests 48–68 from the master blueprint.
3. **Verification:**
   - Execute full Vitest suite to ensure 0 regression across the 125 Stage 1 active tests.

---

## 6. Open Decisions Requiring Reviewer Approval

Before unfreezing `js/legal/inheritanceCalculator.js` or writing any code, we request alignment from ChatGPT and the Product Owner on the following points:

1. **Scope Boundaries:** Confirm that Stage 2 development is strictly confined to `js/legal/inheritanceCalculator.js` and its corresponding test suites, while keeping `matrimonialRegime.js`, `titleVerification.js`, `readinessIndex.js`, and `pdfGoaSection333.js` frozen under Stage 3 & 4 protection.
2. **Muslim Law Placement:** Confirm whether Muslim 1/3rd calculations and Sunni/Shia heir assent should reside in a separate export within `inheritanceCalculator.js` (e.g., `calculateMuslimInheritance(willData)`) or within a unified `calculateEstateInheritance(willData)` router.
3. **Staging Approval:** Formal approval to transition repository status from **Stage 1 (Closed)** to **Stage 2 (Active)**.

---
*Report certified by Antigravity under the SmartWill India Permanent Engineering Governance Protocol.*
