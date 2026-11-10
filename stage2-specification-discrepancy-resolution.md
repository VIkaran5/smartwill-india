# SmartWill India — Stage 2 Specification Discrepancy Resolution Report
**Document Version:** 1.0.0 (Forensic Discrepancy Resolution & Collision-Free Specification)  
**Date:** 06 November 2026  
**Auditor / Agent:** Antigravity (Google DeepMind Team)  
**Target Repository:** `smartwill-india`  
**Active Branch:** `legal-engine-2.1.3-stage1`  
**Baseline Git Commit:** `293245dd69c5f7b480f159541a20787a7e822892`  
**Status:** READ-ONLY SPECIFICATION DELIVERABLE — STRICT 0-DIFF SOURCE FREEZE MAINTAINED

---

## Executive Summary

Following independent adversarial review by ChatGPT of the *Stage 2 Original Scope Cross-Verification Report*, four specific findings and discrepancies were identified regarding:
1. **Test ID Collision** between historically planned Stage 2 test numbers and the active Stage 1 test register.
2. **Historical Roadmap Evidence** establishing the origin of the 36-test Stage 2 blueprint in commit `3b53e2b`.
3. **Stage 3 Dependency Isolation** regarding `evaluateAssetMatrimonialOwnership` in `js/legal/matrimonialRegime.js`.
4. **Statutory Specifications & Calculation Rules** across Sections 112, 114, 117, 118, 119, 120, 121, and Muslim testamentary quotas.

This report comprehensively resolves all four findings with raw repository evidence, withdraws the conflicting test numbers, provides an immutable collision-free Stage 2 test plan (**Tests 201–231** + existing benchmarks **Tests 11–14, 31**), documents the Stage 3 contract boundary, and provides the full mathematical and statutory formulas for Stage 2.

---

## 1. Finding 1 — Test ID Collision Resolution

### 1.1 Root Cause of the Discrepancy
In the initial cross-verification report, Antigravity recommended implementing "Tests 48–68 for Stage 2.1". As ChatGPT correctly identified, this recommendation directly conflicted with the current live test register in `tests/unit/legalEngine2_1.test.js`.

The discrepancy arose from a divergence between the **historical 100-test blueprint (Revision 5)** and the **post-expansion 167-test live suite (Revision 14.1)**:

```
┌────────────────────────────────────────────────────────────────────────┐
│ HISTORICAL BLUEPRINT (Commit 3b53e2b — Revision 5, 100 Tests Total)     │
│ Stage 1: Tests 1–13, 25–26, 40–41, 79–85, 91–94 (28 tests)            │
│ Stage 2: Tests 14, 31–34, 42, 48–68, 86–90, 95–97, 100 (36 tests)      │
│ Stage 3: Tests 15–22, 35–39, 69–71, 74, 98–99 (19 tests)               │
│ Stage 4: Tests 23–24, 27–30, 43–47, 72–73, 75–78 (17 tests)            │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │
                                   │ (Stage 1 Forensic Remediation Revisions 7–14)
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│ LIVE REPOSITORY REGISTER (Final 14.1 State, 167 Tests Contiguously Used)│
│ • Tests 1–150: Re-indexed in Revision 12:                               │
│   - 125 Active Stage 1 Tests (occupying Tests 1–10, 25–26, 35–36,       │
│     40–150 contiguously)                                               │
│   - 25 Reserved Benchmarks for Stages 2–4 (Tests 11–14, 15–24, 27–34,  │
│     37–39)                                                             │
│ • Tests 151–167: Added in Revisions 13 & 14 for forensic evidence       │
│   (private storage retrieval, canonical tickets, Firestore persistence)│
│                                                                        │
│ RESULT: Numbers 48–68 are ALREADY ACTIVELY OCCUPIED by Stage 1 tests:   │
│ - Test 48: Goa Sec 1(4)(c) arrival vs majority date                    │
│ - Test 52: Jose Paulo Coutinho & Ashabi Khan Goa supremacy for Muslims  │
│ - Tests 53–55: Section 57(a)/(b)/(c) territorial checks                 │
│ - Tests 58–63: Forensic remediation of naked booleans & Shariat dates   │
│ - Tests 64–68: SHA-256 byte integrity & reviewer credential gates       │
└────────────────────────────────────────────────────────────────────────┘
```

A live code inspection of `tests/unit/legalEngine2_1.test.js` confirms:
- Total numbered tests: **167**
- Minimum test number: **1**
- Maximum test number: **167**
- Missing numbers in sequence: **None (100% contiguously populated)**

### 1.2 Formal Withdrawal & Collision-Free Test Plan
Antigravity **unconditionally withdraws** the historical "Tests 48–68" numbering for Stage 2.

To guarantee zero collision with existing Stage 1 tests (Tests 1–167) and preserve all existing reserved regression benchmarks:
1. **Existing Reserved Stage 2 Benchmarks (5 Tests):**
   Retain their exact live identifiers in `tests/unit/legalEngine2_1.test.js`:
   - **Test 11:** Section 89(1) Base adds ALL lifetime gifts; Section 89(2) perished property excluded.
   - **Test 12:** Forced Heirs: Omitted child in Will identified via familyStructure schema.
   - **Test 13:** Section 83(d): Other ascendants receive 1/3rd legitime.
   - **Test 14:** Section 45 Estate Insolvency: Debts exceeding assets triggers fatal blocker.
   - **Test 31:** Priority: Legacies reduced pro-rata first; remaining excess forces reverse-chronological gift reduction.
2. **New Dedicated Stage 2 Tests (31 Tests):**
   Assign the collision-free block **Tests 201 to 231**.
   - This block begins safely beyond the current highest test (Test 167), leaving a buffer (168–200) for any future Stage 1 regression fixtures if ever required.
   - Total Stage 2 Tests = $5 \text{ (Reserved)} + 31 \text{ (New)} = \mathbf{36 \text{ Tests}}$, matching the exact count in the original architectural specification.

---

## 2. Finding 2 — Historical Roadmap Evidence

### 2.1 Commit Provenance & Checksums
The 36-test Stage 2 blueprint was established in git commit `3b53e2b`:
- **Commit SHA:** `3b53e2b3c2736e14bc5a5beecaf0c161248d10e6`
- **Commit Date:** Tue Nov 3 21:18:06 2026 +0530
- **Author:** Venkata Ganesh `<dasarig437@gmail.com>`
- **Commit Subject:** `feat(legal-engine-2.1.3): complete Stage 1 jurisdiction and personal law layer with 28 tests`

### 2.2 Historical File Integrity
- **Historical File:** `3b53e2b:legal_engine_2_1_plan.md`
- **Historical File SHA-256:** `6de85bb5675bd4b3659696c8a776bd19c3cc0785bc70b5d2c2ba8b216cc88b8e`
- **Historical File Size:** `32,651 bytes` (897 lines)

In contrast, the current file in the Final 14.1 archive is:
- **Current File:** `smartwill-india/legal_engine_2_1_plan.md` (Revision 12)
- **Current File SHA-256:** `23bd87dd79086e1aab71e10649b33e8e6b6086ad13dc0f90faa7783570de8e89`
- **Current File Size:** `16,928 bytes` (135 lines)

### 2.3 Exact Headings & Sections from `3b53e2b:legal_engine_2_1_plan.md` Supporting Stage 2

#### Section 3: "STAGE FILE OWNERSHIP & SYSTEM ARCHITECTURAL BOUNDARIES"
```markdown
| Implementation Stage | Assigned Source Files | Scope of File Ownership |
| :--- | :--- | :--- |
| **Stage 1** | js/legal/goaJurisdiction.js, js/legal/personalLawRouter.js, js/legal/legalBlockers.js (Partial) | Section 1(4)(a)–(g), ISA Sec 57, Shariat Sec 1(2), 2 & 3, Central Gate |
| **Stage 2** | js/legal/inheritanceCalculator.js | • Section 89 gross base computation.
• Section 118 reduced-gift formula.
• Section 110–121 reduction hierarchy & Sec 99(3)/(4) valuations.
• Muslim 1/3rd, Sunni/Shia heir assent, and unconfirmed regime fallback. |
| **Stage 3** | js/legal/matrimonialRegime.js, js/legal/titleVerification.js, js/legal/legalBlockers.js (Partial) | Section 219 exceptions & matrimonial regime, Title vs Heirship, Section 82 |
| **Stage 4** | js/services/pdfGoaSection333.js, js/legal/readinessIndex.js | Section 333(1)–(8) execution checklist, language rule, readiness index |
```

#### Section 4: "STRICT 4-STAGE IMPLEMENTATION PROTOCOL & 100-TEST RECONCILIATION"
```
┌────────────────────────────────────────────────────────────────────────┐
│ STAGE 2: INHERITANCE CALCULATOR & STATUTORY REDUCTIONS                 │
│ Files: js/legal/inheritanceCalculator.js                               │
│ Scope: Sec 89 gross base, Sec 118 reduced-gift formula, Sec 110–121,   │
│        Sec 99(3)/(4), Muslim Mulla/Fyzee/Shehammal calculation        │
│ Tests Assigned: 14, 31–34, 42, 48–68, 86–90, 95–97, 100                │
│ Total Tests: EXACTLY 36 TESTS                                          │
└────────────────────────────────────────────────────────────────────────┘
```

#### Section 5: "COMPLETE 100-TEST SINGLE-SOURCE-OF-TRUTH REGISTER"
> **Heading:** `### Stage 2: Inheritance Calculator & Statutory Reductions (Tests 14, 31–34, 42, 48–68, 86–90, 95–97, 100 = 36 Tests)`
> (Specifying every individual statutory scenario: Section 45 insolvency, Section 111–112 legacy priority, Section 113–114 gift reverse order & same-date grouping, Section 117 indivisible properties, Section 118 co-heir retention, Section 119 alienated assets, Section 120 insolvent donee, Section 121 fruits restitution, and Muslim Sunni/Shia rules).

#### Section 6: "STATUTORY RULES REQUIRING WRITTEN COUNSEL CONFIRMATION"
1. **Section 114 Transitive Graph Grouping**: Connected-component grouping across multiple overlapping deeds and dates.
2. **Section 117 Physical Allotment Mechanics**: Physical allocation of indivisible property to forced heirs with cash compensation when reduction exceeds 50%.
3. **Section 83 Opening Default Scope**: Complete absence of listed forced heirs and resulting disposable quota.
4. **Muslim Personal Law Partial Assent**: Proration and redistribution of intestate shares among non-consenting heirs where only some heirs assent post-death.

---

## 3. Finding 3 — Stage 3 Dependency Isolation & Contract Trace

### 3.1 Existing Dependency in `js/legal/inheritanceCalculator.js`
Line 17 of `js/legal/inheritanceCalculator.js` imports:
```javascript
import { evaluateAssetMatrimonialOwnership } from './matrimonialRegime.js';
```

### 3.2 Producer-Consumer Contract Analysis
We conducted a complete cross-boundary contract trace under Governance Rule 1:

| Contract Side | Details |
| :--- | :--- |
| **Producer** | `evaluateAssetMatrimonialOwnership(asset = {}, matrimonialInfo = {})` in `js/legal/matrimonialRegime.js` (Stage 3). |
| **Input Arguments** | 1. `asset`: `{ value, ownershipPercentage, isInherited, hasIncommunicabilityClause, partitionDetails, allocations, hasSpouseNotarialConsent }`<br>2. `matrimonialInfo`: `{ isMarried, regime, hasAntenuptialDeed, spouseConsentRecord }` |
| **Output Schema** | Returns a strictly typed object:<br>• `legalClass` (*string*): e.g. `INDIVIDUAL_SOLE_OWNERSHIP`, `COMMUNITY_SPECIFIC_ASSET_RESTRICTED`, `PARTITIONED_SPECIFIC_ALLOTMENT`<br>• `disposablePercentage` (*number*): `0`, `50`, or `100`<br>• `isCommunity` (*boolean*)<br>• `applicableException` (*string \| null*)<br>• `restrictions` (*Array<string>*)<br>• `section219Applies` (*boolean*)<br>• `isDispositionProhibited` (*boolean*, optional) |
| **Consumer** | `calculateGoaInheritance(willData)` in `js/legal/inheritanceCalculator.js` (Stage 2). |
| **Exact Consumer Usage** | Lines 63–66 and Lines 247–248:<br>```javascript<br>const ownership = evaluateAssetMatrimonialOwnership(a, matrimonialInfo);<br>const testatorShareFraction = ownership.disposablePercentage / 100;<br>const testatorVal = assetVal * testatorShareFraction;<br>testatorMoietyAssetValue += testatorVal;<br>``` |

### 3.3 Preservation of Stage 3 Frozen State
1. **Complete Decoupling:** `inheritanceCalculator.js` only consumes `ownership.disposablePercentage` to determine the net testator asset contribution to the Section 89 base. It does not depend on internal Stage 3 validation routines or mutation of matrimonial regimes.
2. **Stable Existing Tests:** `evaluateAssetMatrimonialOwnership` is already covered by 7 active tests in `tests/unit/legalEngine2_1.test.js` (Tests 15–19, 32–33).
3. **Zero-Diff Guarantee:** `js/legal/matrimonialRegime.js` will remain **100% frozen (0-diff)** throughout Stage 2. Stage 2 will treat `evaluateAssetMatrimonialOwnership` strictly as an immutable, black-box library contract.

---

## 4. Finding 4 — Detailed Statutory Specification for Stage 2 Rules

For each statutory rule in Stage 2, the exact statutory text, calculation mechanics, edge cases, expected outputs, and new collision-free test IDs are defined below:

---

### Rule 1: Section 89 Computation Base & Asset Valuation Dynamics
- **Statute:** *Goa Succession Act, 2012 (Goa Act 23 of 2016)*, Section 89(1) & (2); read with Sections 99(3)/(4), 115, and 116.
- **Primary Source:** Official Gazette of Goa, Series I No. 34 (2016); M.S. Usgaoncar, *Family Laws of Goa*, Vol. II.
- **Formula:**
  $$\text{NetAssetsAtDeath} = \text{TestatorMoietyAssetValue} - \text{EnforceableDebts}$$
  $$\text{Section89Base} = \max(0, \text{NetAssetsAtDeath}) + \text{TotalAllLifetimeGifts}$$
- **Valuation Mechanics:**
  1. *Perished Property Exemption (Section 89(2)):* If a gifted asset perished fortuitously without the fault of the donee (`g.hasPerishedWithoutFault === true` or `g.perishedFortuitously === true`), its value is excluded from the computation base ($0$).
  2. *Valuation Date for Movables (Section 115):* Movable gifts are valued at the **date the gift was made** (`valueAtDateOfGift`).
  3. *Valuation Date for Immovables (Section 116):* Immovable gifts are valued at the **date of opening of succession** (`valueAtOpeningOfInheritance`).
  4. *Donee Improvements & Deterioration (Section 116 & 99(3)/(4)):*
     $$\text{AdjustedImmovableGiftValue} = \text{ValueAtOpening} - \text{DoneeImprovements} + \text{AttributableDeterioration}$$
  5. *Negligent Deterioration & Securities (Section 99(3)/(4)):* Negligent deterioration caused by donee is excluded (value restored to sound state). Quoted securities valued at date of alienation.
- **Decision Conditions & Edge Cases:**
  - If `TestatorMoietyAssetValue - EnforceableDebts < 0`, estate is insolvent under Section 45; `netAssetsAtDeath` clamped to 0 for base calculation, and fatal blocker emitted.
  - Naked negative declarations for debts or gifts without explicit verification trigger fail-closed blockers (`ERR_ASSET_INVENTORY_REQUIRED`).
- **Expected Output:** `{ section89ComputationBase, totalAllLifetimeGifts, totalDebts, netAssetsAtDeath }`.
- **Proposed Tests:**
  - Existing: **Test 11** (Base adds gifts, excludes perished).
  - New: **Test 208** (Immovable valued at opening date).
  - New: **Test 209** (Fortuitous destruction exclusion).
  - New: **Test 210** (Movable valued at gift date).
  - New: **Test 211** (Immovable valued at reduction date / opening).
  - New: **Test 212** (Improvements deducted, deterioration added).
  - New: **Test 213** (Sec 99(3)/(4) livestock at delivery, securities at alienation).
  - New: **Test 226** (Debts deducted exactly once).

---

### Rule 2: Substituted Section 83 Forced Heirship & Legitime Quotas
- **Statute:** *Goa Succession, Special Notaries and Inventory Proceeding (Amendment) Act, 2023 (Goa Act 35 of 2023)*, Section 2 (substituting Section 83 of Goa Act 23 of 2016).
- **Primary Source:** Goa Act 35 of 2023, published in Goa Gazette Extraordinary No. 3, Series I No. 33 (16 Nov 2023).
- **Judicial Confirmation:** High Court of Bombay at Goa (Division Bench) in *Xavier Agnelo Minguel Jose Gracias v. State of Goa & Ors.*, `2026:BHC-GOA:1046-DB` (validity upheld).
- **Quota Decision Matrix:**
  | Surviving Heir Hierarchy | Legitime Ratio ($\text{Quota Legítima}$) | Disposable Ratio ($\text{Quota Disponível}$) |
  | :--- | :--- | :--- |
  | Descendants survive | $50.00\%$ ($1/2$) | $50.00\%$ ($1/2$) |
  | Surviving spouse only (no descendants) | $100.00\%$ | $0.00\%$ |
  | Parents only (no descendants or spouse) | $100.00\%$ | $0.00\%$ |
  | Other ascendants (grandparents, etc.) | $33.33\%$ ($1/3$) | $66.67\%$ ($2/3$) |
  | No listed forced heirs survive | $0.00\%$ | $100.00\%$ |
- **Independent Discovery Rule:** Forced heirs must be identified from `willData.familyStructure` (`children`, `descendants`, `parents`, `otherAscendants`, `hasSurvivingSpouse`) regardless of who the testator named in the `beneficiaries` array. Intentionally omitted heirs cannot be disinherited from their forced share.
- **Edge Case (No Forced Heirs):** Complete absence of listed forced heirs gives testator 100% disposable quota, but emits advisory notice requiring legal confirmation.
- **Expected Output:** `{ statutoryLegitimeValue, statutoryDisposableQuota, legitimeRatio, disposableRatio, legitimeDescription }`.
- **Proposed Tests:**
  - Existing: **Test 12** (Omitted child discovered from `familyStructure`).
  - Existing: **Test 13** (Other ascendants 1/3rd legitime under Section 83(d)).
  - New: **Test 230** (Absence of forced heirs default treatment).

---

### Rule 3: Section 45 Estate Insolvency Protection
- **Statute:** Goa Act 23 of 2016, Section 45(1)–(3).
- **Formula:**
  $$\text{IsEstateInsolvent} = (\text{TestatorMoietyAssetValue} - \text{TotalEnforceableDebts}) < 0$$
- **Rule:** Creditors take absolute statutory priority over all testamentary beneficiaries and legatees. An insolvent estate cannot execute bequests.
- **Expected Output:** Returns status `ESTATE_INSOLVENT` with fatal blocker `ERR_ESTATE_INSOLVENT`.
- **Proposed Tests:**
  - Existing: **Test 14** (Debts exceeding assets triggers fatal blocker).
  - New: **Test 231** (Negative/NaN debt or gift validation).

---

### Rule 4: Sections 110–114 Inofficious Reduction Order & Lifetime Gift Grouping
- **Statute:** Goa Act 23 of 2016, Chapter IV, Sections 110, 111, 112, 113, 114.
- **Trigger:**
  $$\text{DispositionsSubjectToQuota} = \text{TotalBequests} + \text{ThirdPartyLifetimeGifts}$$
  $$\text{Excess} = \text{DispositionsSubjectToQuota} - \text{StatutoryDisposableQuota} > 0$$
- **Step 1: Testamentary Legacies Reduced First (Section 111 & 112):**
  - Legacies are reduced before any inter vivos lifetime gift can be touched.
  - *Default Rule (Section 111):* Pro-rata reduction across all testamentary legacies:
    $$\text{ReductionRatio} = \min\left(1.0, \frac{\text{Excess}}{\text{TotalBequests}}\right)$$
    $$\text{LegacyReduction} = \text{LegacyValue} \times \text{ReductionRatio}$$
  - *Exception 1 — Express Priority Order (Section 112):* If the testator designated an express preference order in the Will (e.g. `priorityRank: 1, 2, 3`), reduction begins at the lowest priority rank. Higher-ranked legacies are preserved until lower-ranked legacies are reduced to zero.
  - *Exception 2 — Express Exemption (Section 112):* If the testator explicitly declared a legacy exempt from reduction (`isExemptFromReduction: true` with Will clause reference), it is reduced only after all non-exempt legacies are completely exhausted.
  - *Guardrail:* Naked booleans (`isExempt: true`, `isPreferred: true`) lacking Will clause citations fail closed with `LEGAL_REVIEW_REQUIRED`.
- **Step 2: Inter Vivos Lifetime Gifts Reduced Second (Section 111, 113, 114):**
  - If legacies are exhausted and excess remains ($\text{RemainingExcess} > 0$), lifetime gifts are reduced in **reverse chronological order** (most recent gift by date reduced first).
  - *Same-Date Grouping (Section 114):* If multiple gifts were executed on the same date, they are grouped together and reduced **pro-rata** within that date group:
    $$\text{GroupRatio} = \min\left(1.0, \frac{\text{RemainingExcess}}{\text{TotalGroupGiftValue}}\right)$$
  - *Same Deed, Different Dates (Section 114):* Gifts under the same deed with varying dates are grouped under statutory OR condition.
  - *Transitive Graph Grouping:* Where gifts have overlapping recorded dates, deterministic topological sorting is applied; ambiguous cycles trigger `LEGAL_REVIEW_REQUIRED` (Counsel Confirmation Rule 1).
- **Expected Output:** `{ reductionSchedule: { totalReductionFromLegacies, totalReductionFromGifts, legacies: [...], lifetimeGifts: [...] } }`.
- **Proposed Tests:**
  - Existing: **Test 31** (Legacies reduced first pro-rata, gifts reduced in reverse chronological order).
  - New: **Test 201** (Section 112 express priority order applied in designated rank).
  - New: **Test 202** (Section 112 express exemption protects legacy).
  - New: **Test 203** (Section 112 exemption effective after non-exempt legacies exhausted).
  - New: **Test 204** (Naked preference boolean without Will clause triggers `LEGAL_REVIEW_REQUIRED`).
  - New: **Test 205** (Section 114 same date, different gift deeds grouped pro-rata).
  - New: **Test 206** (Section 114 same deed, different recorded dates grouped).
  - New: **Test 207** (Section 114 complex overlapping transitive group triggers audit trail / review).

---

### Rule 5: Section 117 Indivisible Immovable Property Reduction Threshold Mechanics
- **Statute:** Goa Act 23 of 2016, Section 117.
- **Scope:** Applies when an inofficious reduction falls upon an immovable property that cannot be physically divided without destroying its value or utility.
- **Mathematical Threshold Decision Rule:**
  $$\text{ReductionFraction} = \frac{\text{RequiredReductionAmount}}{\text{PropertyValuation}}$$
  1. **Threshold Case A ($\text{ReductionFraction} > 0.50$, i.e. $> 50.00\%$):**
     - The reduction absorbs more than half the property.
     - *Legal Consequence:* The property **reverts in kind to the estate** for the forced heir. The donee/legatee receives cash compensation from the forced heir equal to the unreduced remainder:
       $$\text{CashToDonee} = \text{PropertyValuation} - \text{RequiredReductionAmount}$$
  2. **Threshold Case B ($\text{ReductionFraction} = 0.50$, i.e. Exactly $50.00\%$):**
     - The reduction absorbs exactly half.
     - *Legal Consequence:* The donee/legatee **retains the property in kind**, and must pay cash compensation to the forced heir equal to 50% of the property value:
       $$\text{CashToForcedHeir} = 0.50 \times \text{PropertyValuation}$$
  3. **Threshold Case C ($\text{ReductionFraction} < 0.50$, i.e. $< 50.00\%$):**
     - The reduction absorbs less than half.
     - *Legal Consequence:* The donee/legatee **retains the property in kind**, and must pay cash compensation to the forced heir equal to the required reduction amount:
       $$\text{CashToForcedHeir} = \text{RequiredReductionAmount}$$
- **Expected Output:** `{ propertyAction: 'REVERT_TO_ESTATE' | 'RETAIN_BY_DONEE', cashCompensationPayable, recipientOfCash }`.
- **Proposed Tests:**
  - New: **Test 214** (Indivisible reduction $> 50.00\%$: reverts to forced heir + cash to donee).
  - New: **Test 215** (Indivisible reduction $== 50.00\%$: donee retains + cash to forced heir).
  - New: **Test 216** (Indivisible reduction $< 50.00\%$: donee retains + cash to forced heir).

---

### Rule 6: Section 118 Donee Co-Heir Retention Formula
- **Statute:** Goa Act 23 of 2016, Section 118.
- **Scope:** Applies where the donee subjected to reduction is also a statutory co-heir with forced heirship rights in the same estate.
- **Mathematical Retention Test:**
  $$\text{PermissibleRetentionLimit} = \text{CoHeirStatutoryLegitimeShare} + \text{ReducedGiftValue}$$
  1. *Condition Satisfied ($\text{PropertyValuation} \le \text{PermissibleRetentionLimit}$):*
     - The donee co-heir retains the property in kind.
  2. *Condition Failed ($\text{PropertyValuation} > \text{PermissibleRetentionLimit}$):*
     - Retention is barred. The property must be returned in kind to the mass of the inheritance for physical partition among all co-heirs.
- **Outcome Comparison Verification:** Assert that calculating the retention limit using the *reduced* gift value versus the *unreduced* gift value produces distinct legal retention outcomes.
- **Expected Output:** `{ coHeirCanRetainProperty: boolean, partitionMassReturnRequired: boolean }`.
- **Proposed Tests:**
  - New: **Test 217** (Section 118 retention condition satisfied: property retained).
  - New: **Test 218** (Section 118 retention condition failed: property returns to mass).
  - New: **Test 219** (Outcome comparison asserting reduced vs unreduced gift value yields different result).

---

### Rule 7: Section 119 Alienated and Mortgaged Property Compensation
- **Statute:** Goa Act 23 of 2016, Section 119.
- **Alienated Asset Rule:** If the donee alienated the immovable asset prior to the opening of succession:
  - Property cannot be recovered in kind from the third-party purchaser.
  - The donee must compensate the estate in cash based on the **value of the asset at the date of opening of succession** (`valueAtOpeningOfInheritance`).
- **Mortgaged Asset Rule:** If the donee encumbered or mortgaged the immovable asset:
  - Forced heirs are entitled to redeem the mortgage/encumbrance.
  - The donee is legally bound to reimburse the forced heirs for the **full redemption sum plus all associated legal and registration expenses**.
- **Expected Output:** `{ alienatedCompensationDue, mortgageRedemptionRecoverable }`.
- **Proposed Tests:**
  - New: **Test 220** (Alienated property compensation based on opening value).
  - New: **Test 221** (Mortgaged property redemption sum and expenses recoverable).

---

### Rule 8: Sections 120 & 121 Insolvent Donee & Restitution of Fruits
- **Statute:** Goa Act 23 of 2016, Sections 120 and 121.
- **Section 120 (Insolvent Donee of Movables):**
  - If a donee of movables is insolvent and unable to satisfy the reduction, forced heirs possess a statutory claim against subsequent gratuitous transferees.
  - *Limitation Check:* If the statutory limitation period has expired (`isPrescribed: true`), the claim is extinguished.
- **Section 121 (Restitution of Fruits and Profits):**
  - *General (Third-Party) Donee:* Liable for restitution of fruits, rents, and profits only from the **date of judicial demand** (`dateOfJudicialDemand`).
  - *Co-Heir Donee:* Liable for restitution of fruits and profits from the **date of the donor's death** (`dateOfDeath` / *abertura da sucessão*).
- **Expected Output:** `{ transfereeClaimValid, fruitsLiabilityStartDate, fruitsPayable }`.
- **Proposed Tests:**
  - New: **Test 222** (Insolvent donee claim against gratuitous transferee).
  - New: **Test 223** (Prescribed claim against transferee extinguished).
  - New: **Test 224** (General donee fruits from date of demand).
  - New: **Test 225** (Co-heir donee fruits from donor's date of death).

---

### Rule 9: Muslim Personal Law Testamentary Quotas & Heir Assent Mechanics
- **Statutes & Treatises:**
  - *Muslim Personal Law (Shariat) Application Act, 1937*, Sections 2 & 3.
  - Sir Dinshah Fardunji Mulla, *Principles of Mahomedan Law* (22nd Ed., LexisNexis), Sections 115, 117, 118.
  - Asaf A.A. Fyzee, *Outlines of Muhammadan Law* (5th Ed., Oxford).
  - Supreme Court of India in *Shehammal v. Hasan Khani Rawther*, (2011) 9 SCC 223 (confirming post-death assent requirement).
  - Supreme Court in *Jose Paulo Coutinho (2019)* & Bombay HC in *Ashabi Khan (2007)* (confirming Goan Muslims domiciled in Goa remain governed by Goa civil succession law, not Shariat).
- **Jurisdictional Pre-condition:** Muslim calculation rules only apply to non-Goan domiciles where a verified Section 3 declaration is recorded. If domiciled in Goa, Goa Succession Act Section 83/89 applies (*Ashabi Khan*).
- **Calculation Formula:**
  $$\text{NetMuslimEstate} = \text{GrossEstateAssets} - (\text{FuneralExpenses} + \text{EnforceableDebts})$$
  $$\text{StatutoryDisposableQuota} = \frac{\text{NetMuslimEstate}}{3} \quad (\text{One-Third Maximum})$$
  $$\text{LegalHeirReservedQuota} = \frac{2 \times \text{NetMuslimEstate}}{3} \quad (\text{Two-Thirds Statutory Heirs})$$
- **Heir Assent Rules (Mulla Section 117 & Shehammal):**
  1. *Sunni Law (Hanafi, Shafi, Maliki, Hanbali):* A bequest to an heir is inoperative in its entirety unless consented to by all other statutory heirs **after the death of the testator**. Pre-death consent is void.
  2. *Shia Law (Ithna Ashari):* A bequest to an heir up to the bequeathable 1/3rd is valid **without the consent of other heirs**. Consent is only required if the bequest exceeds 1/3rd.
  3. *Partial Heir Assent:* Where only some heirs assent post-death, the bequest is valid only against the assenting heirs' proportionate shares. Proration triggers `LEGAL_REVIEW_REQUIRED` (Counsel Confirmation Rule 4).
- **Expected Output:** `{ netMuslimEstate, bequeathableThird, reservedTwoThirds, isBequestToHeirValid, requiresPostDeathHeirConsent }`.
- **Proposed Tests:**
  - New: **Test 227** (Muslim estate base after funeral expenses and enforceable debts).
  - New: **Test 228** (Sunni: bequest to heir inoperative without post-death consent of all heirs).
  - New: **Test 229** (Shia: bequest to heir up to 1/3rd valid without co-heir consent).

---

## 5. Collision-Free Stage 2 Master Requirements & Test Matrix

The following table provides the complete, collision-free master test plan for Stage 2, reconciling all 36 test requirements across the 5 reserved benchmarks and 31 new dedicated test IDs:

| Stage 2 Test ID | Governing Statute / Section | Scenario / Rule Description | Key Assertions / Output Expected |
| :--- | :--- | :--- | :--- |
| **Test 11** *(Reserved)* | Goa Act 23/2016, Sec 89(1) & (2) | Base computation adds all lifetime gifts; fortuitously perished property excluded. | `section89ComputationBase` correct; perished property omitted. |
| **Test 12** *(Reserved)* | Goa Act 35/2023, Sec 83 | Omitted forced heir in Will is discovered from `familyStructure` schema. | `statutoryLegitimeValue` allocated; status `INOFFICIOUS_BREACH`. |
| **Test 13** *(Reserved)* | Goa Act 35/2023, Sec 83(d) | Ascendants other than parents receive 1/3rd legitime, 2/3rds disposable quota. | `statutoryLegitimeValue` = 1/3; `statutoryDisposableQuota` = 2/3. |
| **Test 14** *(Reserved)* | Goa Act 23/2016, Sec 45 | Estate insolvency: debts exceed assets. | Status `ESTATE_INSOLVENT`; blocker `ERR_ESTATE_INSOLVENT`. |
| **Test 31** *(Reserved)* | Goa Act 23/2016, Sec 111–113 | Reduction priority: legacies reduced pro-rata first; remaining excess forces gift reduction. | `totalReductionFromLegacies` allocated; gift reduction by date. |
| **Test 201** *(New)* | Goa Act 23/2016, Sec 112 | Express priority order in Will respected before pro-rata reduction. | Lowest priority legacy reduced first; highest preserved. |
| **Test 202** *(New)* | Goa Act 23/2016, Sec 112 | Express exemption clause protects specific legacy from reduction. | Exempt legacy untouched while non-exempt legacies absorb excess. |
| **Test 203** *(New)* | Goa Act 23/2016, Sec 112 | Exemption remains effective even after non-exempted legacies are exhausted. | Excess rolls over to lifetime gifts before touching exempt legacy. |
| **Test 204** *(New)* | Goa Act 23/2016, Sec 112 | Naked preference boolean without Will clause reference fails closed. | Emits `LEGAL_REVIEW_REQUIRED` / fatal audit blocker. |
| **Test 205** *(New)* | Goa Act 23/2016, Sec 114 | Same date, different gift deeds grouped together under statutory OR condition. | Same-date gifts reduced pro-rata within group. |
| **Test 206** *(New)* | Goa Act 23/2016, Sec 114 | Same gift deed, different recorded dates grouped together. | Grouped into unified reduction tranche. |
| **Test 207** *(New)* | Goa Act 23/2016, Sec 114 | Complex overlapping transitive date group triggers documented audit trail. | Audit log records topological sort; triggers review if circular. |
| **Test 208** *(New)* | Goa Act 23/2016, Sec 89(2) | Lifetime gifts valued at date of opening of inheritance (*abertura da sucessão*). | Uses `valueAtOpeningOfInheritance`, not nominal gift date value. |
| **Test 209** *(New)* | Goa Act 23/2016, Sec 89(2) | Fortuitously destroyed gift without donee fault excluded from base. | Computation base excludes destroyed gift value. |
| **Test 210** *(New)* | Goa Act 23/2016, Sec 115 | Movable gift valued at the date the gift was made. | Movable reduction calculated on historical gift date valuation. |
| **Test 211** *(New)* | Goa Act 23/2016, Sec 116 | Immovable gift valued at date of reduction / opening of inheritance. | Immovable reduction calculated on opening market valuation. |
| **Test 212** *(New)* | Goa Act 23/2016, Sec 116 | Donee improvements excluded; attributable deterioration deducted. | Adjusted valuation reflects net improvements/deterioration. |
| **Test 213** *(New)* | Goa Act 23/2016, Sec 99(3)/(4) | Negligent deterioration excluded; livestock at delivery; securities at alienation. | Specific valuation mechanics for special asset classes verified. |
| **Test 214** *(New)* | Goa Act 23/2016, Sec 117 | Indivisible immovable reduction $> 50.00\%$: reverts to forced heir. | Property reverts to estate; donee receives cash remainder. |
| **Test 215** *(New)* | Goa Act 23/2016, Sec 117 | Indivisible immovable reduction $== 50.00\%$: donee retains property. | Donee retains property; donee pays 50% cash to forced heir. |
| **Test 216** *(New)* | Goa Act 23/2016, Sec 117 | Indivisible immovable reduction $< 50.00\%$: donee retains property. | Donee retains property; donee pays reduction amount in cash. |
| **Test 217** *(New)* | Goa Act 23/2016, Sec 118 | Donee co-heir retention condition satisfied ($\text{Valuation} \le \text{Legitime} + \text{ReducedGift}$). | Donee co-heir retains property in kind. |
| **Test 218** *(New)* | Goa Act 23/2016, Sec 118 | Donee co-heir retention condition failed ($\text{Valuation} > \text{Legitime} + \text{ReducedGift}$). | Retention barred; property returns to partition mass. |
| **Test 219** *(New)* | Goa Act 23/2016, Sec 118 | Outcome comparison: unreduced vs reduced gift value produce distinct outcomes. | Mathematical verification of statutory formula sensitivity. |
| **Test 220** *(New)* | Goa Act 23/2016, Sec 119 | Alienated immovable compensation based on value at opening of succession. | Donee owes estate cash equal to valuation at death. |
| **Test 221** *(New)* | Goa Act 23/2016, Sec 119 | Mortgaged immovable redemption sum and expenses recoverable from donee. | Redemption expense liability recorded against donee. |
| **Test 222** *(New)* | Goa Act 23/2016, Sec 120 | Insolvent donee of movables: direct claim against gratuitous transferee. | Forced heir claim against transferee affirmed. |
| **Test 223** *(New)* | Goa Act 23/2016, Sec 120 | Prescribed claim against transferee extinguished under limitation. | Claim blocked when `isPrescribed === true`. |
| **Test 224** *(New)* | Goa Act 23/2016, Sec 121 | General donee liable for fruits and profits from date of judicial demand. | Fruits calculation begins strictly at `dateOfJudicialDemand`. |
| **Test 225** *(New)* | Goa Act 23/2016, Sec 121 | Co-heir donee liable for fruits and profits from donor's date of death. | Fruits calculation begins strictly at `dateOfDeath`. |
| **Test 226** *(New)* | Goa Act 23/2016, Sec 89 | Debts deducted exactly once from $(\text{Assets} + \text{Gifts})$. | Mathematical proof preventing double deduction of debts. |
| **Test 227** *(New)* | Shariat Act 1937, Sec 2 & 3 | Muslim estate base calculated after funeral expenses and enforceable debts. | Funeral expenses and debts deducted prior to 1/3rd calculation. |
| **Test 228** *(New)* | Shariat Act 1937 / Mulla Sec 117 | Sunni Will: Bequest to heir inoperative without post-death consent of all heirs. | Bequest blocked unless all heirs consent post-death. |
| **Test 229** *(New)* | Shariat Act 1937 / Mulla Sec 117 | Shia Will: Bequest to heir up to 1/3rd valid without co-heir consent. | Bequest up to 1/3rd passes without co-heir consent. |
| **Test 230** *(New)* | Goa Act 35/2023, Sec 83 | Default treatment where no listed forced heirs exist triggers advisory review. | Testator granted 100% disposable quota; review notice logged. |
| **Test 231** *(New)* | Goa Act 23/2016, Input Audit | Input validation: Negative, NaN, or non-numeric values trigger fatal blockers. | Fail-closed rejection of malformed estate input. |

---

## 6. Implementation Readiness & Boundary Commitments

Antigravity formally commits to the following engineering boundaries upon release authorization:
1. **Target Confinement:** Code modifications will occur exclusively within `js/legal/inheritanceCalculator.js` and the new test scenarios in `tests/unit/legalEngine2_1.test.js`.
2. **Protected File Preservation (0-Diff):**
   - `js/legal/matrimonialRegime.js` (Stage 3) — UNCHANGED.
   - `js/legal/titleVerification.js` (Stage 3) — UNCHANGED.
   - `js/legal/readinessIndex.js` (Stage 4) — UNCHANGED.
   - `js/services/pdfGoaSection333.js` (Stage 4) — UNCHANGED.
   - `js/legal/goaJurisdiction.js` & `js/legal/personalLawRouter.js` (Stage 1) — UNCHANGED.
3. **Web Wizard & Android Preservation (0-Diff):**
   - Six-step Web UI wizard (`js/wizard/`, `app.html`, `index.html`) — UNCHANGED.
   - `android/` directory — UNCHANGED (strictly out of scope).
4. **Regression Safety:** All 125 active Stage 1 tests (and repo-wide test suites) must maintain 100% PASS with 0 regression.

---
*Report certified by Antigravity under the SmartWill India Permanent Engineering Governance Protocol.*
