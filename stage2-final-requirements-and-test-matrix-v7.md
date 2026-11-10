# SmartWill India — Stage 2 Final Implementation Specification (v7)

**Document Version:** 7.0.0 (Final implementation specification; controlling reconciliation over v6;
statutory matrix retained) acceptance matrix)\
**Date:** 06 November 2026\
**Prepared by:** Independent review of v3, source audit, and official
Goa Act\
**Target Repository:** `smartwill-india`\
**Active Branch:** `legal-engine-2.1.3-stage1`\
**Baseline Git Commit:** `293245dd69c5f7b480f159541a20787a7e822892`\
**Primary Statutory Authority:** *Goa Succession, Special Notaries and
Inventory Proceeding Act, 2012 (Goa Act 23 of 2016)*, as published by
Government of Goa and Government of India on India Code (amended up to
2024; official Gazette text: `upload.indiacode.nic.in`); read with *Goa
Act 35 of 2023*.\
**Status:** FINAL IMPLEMENTATION SPECIFICATION — READY FOR OWNER APPROVAL; NOT IMPLEMENTATION AUTHORIZATION; STRICT 0-DIFF CODE FREEZE

------------------------------------------------------------------------

## Executive Summary

This v4 is an independent correction of v3 against the official
Government of Goa / India Code consolidated Act text (amended up to
2024). It preserves the 65 original test entries, corrects statutory
descriptions and test-register errors, and adds targeted acceptance
tests. It is a requirements document, not a legal opinion or
implementation approval.

### v4 corrections and retained v3 improvements:

1.  **Section 97 Subsection Mapping Completely Corrected:**
    -   **97(1):** Expenses for higher studies, settling children in
        life, and payment of their debts are collatable.
    -   **97(2):** Ordinary expenses parents are bound to incur for
        maintenance and education are excluded; parents may dispense
        with collation of 97(1) expenses provided they do not exceed the
        disposable portion.
    -   **97(3):** Money children spent for the benefit of parents, or
        gave them without it being a gift, is deducted from amounts to
        be collated.
    -   **97(4):** Specified settling-in-life, debt-payment, and
        authorized co-heir improvements are calculated taking changes in
        the cost of living or purchasing power of currency into account.
    -   **97(5):** Sums spent towards maintenance, remuneratory gifts
        for services rendered, and compensation for parental
        embezzlement are excluded from collation (decree requirement
        removed).
2.  **Section 99 Collation Valuation Reconciled:**
    -   **Section 99(1)** applies valuation at the **date of opening of
        inheritance** (*abertura da sucessão*) to collation generally
        (both immovables and movables), unless parties agree to
        collation in kind.
    -   Movable valuation at the *time the gift was made* belongs
        exclusively to **Section 115 reduction**, not Section 99
        collation.
    -   **Section 99(4)** securities rule accurately models the
        statutory comparison: where securities are no longer in the
        donee's possession, the value to be collated is
        $\max(\text{AlienationValue}, \text{ValueAtOpening})$.
3.  **Section 100 Excess Property & In-Kind Return Restored:**
    -   Removed the invented general cash election. Implemented the
        statutory starting rule: excess gifted property must be
        **returned in kind**, with the donee possessing the right to
        choose the gifted properties necessary to make up their share,
        subject to encumbrance discharge, exclusion from licitation, and
        physical indivisibility rules.
4.  **Sections 102, 106, 108 Correct Statutory Wording:**
    -   **Section 102 (Family Arrangement):** Specifies the statutory
        elements; changes in asset value at opening are irrelevant;
        unpaid owelty carries **8% per annum**. The accrual commencement
        and day-count convention remain counsel questions.
    -   **Section 106 (Several Donees):** Formulated as a direct
        statutory cross-reference to Sections 113 and 114 (chronological
        inter vivos reduction and same-deed/same-day pro-rata reduction)
        when the disposable portion is insufficient.
    -   **Section 108 (Preferentially Devolving Assets):** Restored
        actual statutory subject: assets not subject to partition that
        devolve preferentially, requiring collation of improvements and,
        where acquired for valuable consideration, collation of
        acquisition price or value at successor's option.
5.  **Section 112 & Reduction Hierarchy Clarified:**
    -   Default rule: Partial reduction of legacies is strictly
        **pro-rata** among legatees without distinction (Section 112).
    -   Specified priority rank is an express exception grounded in a
        specific Will clause, not an arbitrary default.
6.  **Section 117 Exact Statutory Text (Two Branches):**
    -   Quoted exact statutory text: donee *"shall have the remainder in
        cash"* (Branch 1: reduction $> 50.00\%$), or *"shall return the
        amount of the reduction"* (Branch 2: reduction $\le 50.00\%$).
        Exact $50.00\%$ is the statutory upper boundary of Branch 2.
        Reversion of title and cash payment mechanics are explicitly
        labeled as Legal Interpretation.
7.  **Sections 45--46 Engineering Treatment Separated:**
    -   Clarified that Section 45 (statutory order of liabilities) and
        Section 46 (creditor priority over legatees) govern post-death
        estate settlement, not the capacity to execute a Will.
        `ESTATE_INSOLVENT` is strictly an application-level engineering
        guard.
8.  **Sections 119, 120, 121 Statutory Precision:**
    -   Section 119 covers immovable assets **not in donee's
        possession** at reduction.
    -   Section 120 measures transferee liability strictly at the **time
        of acquisition by such transferee**.
    -   Section 121 specifies **date of demand** (not judicial demand).
9.  **Section 114 Graph Mechanics Separated:**
    -   Confirmed pro-rata reduction for same-deed or same-day gifts as
        the sole statutory rule; multi-date deed reconciliation is
        categorized strictly as an engineering safeguard.
10. **Test register reconciled:** the 65 v3 entries (5 reserved + 60
    proposed) are retained, corrected, and supplemented by 12 additional
    acceptance tests (261--272). The v4 matrix therefore contains 77
    entries in total: 5 reserved benchmarks and 72 proposed dedicated
    tests. The additional tests cover confirmed P0 implementation
    defects, relationship classification, representation, and Sections
    91, 103, 104 and 107.

------------------------------------------------------------------------

## 1. Statutory Sections 90--109: Master Collation Specification

### 1.1 Doctrinal Definition and Purpose

`[STATUTORY TEXT]` --- Section 90 of Goa Act 23 of 2016: \> *"Collation
is the restitution which descendants who wish to participate in the
succession of an ascendant have to make to the mass of the inheritance,
of all that they received from the ascendant by way of donation or gift
during his lifetime, for the purpose of equalising their shares in the
inheritance."*

`[LEGAL INTERPRETATION]`: In Goan succession law, a lifetime gift made
by an ascendant to a descendant is legally presumed to be an advancement
on their legitime share (*adiantamento da legítima*), rather than an
outright benefit, unless the donor expressly dispenses with collation.

------------------------------------------------------------------------

### 1.2 Verbatim Statutory Section Mapping (Sections 90--109)

#### Section 90 --- Collation Duty

-   `[STATUTORY TEXT]`: Descendants wishing to participate in the
    succession must restore gifted assets to the mass to equalize
    shares.
-   `[CALCULATION RULE]`: Imputed against descendant's individual
    legitime share:
    $$\text{IndividualShare}_i = \frac{\text{DescendantLegitimePool}}{N}$$
    $$\text{NetPayableFromDeathMass}_i = \max(0, \text{IndividualShare}_i - A_i)$$

#### Section 91 --- Exemption from Collation

-   `[STATUTORY TEXT]`: A forced heir may be exempted from collation if
    the donor expressly states so, **or if the donee renounces the
    inheritance**. Other heirs retain the right to obtain reduction if
    the gift is inofficious. An exempted gift is deemed intended to be
    reckoned in the disposable portion.
-   `[CALCULATION RULE]`: An established exemption moves the gift out of
    the collatable advancement calculation and charges it to the
    disposable portion for inofficiousness/reduction analysis. Do not
    treat renunciation as a bare Boolean: determine its legal effect and
    scope under the Act's acceptance/renunciation provisions.
-   `[ENGINEERING SAFEGUARD]`: Require documentary evidence for an
    express exemption (instrument/Will clause reference) or legally
    effective evidence of renunciation. An unsupported flag must fail
    closed with `LEGAL_REVIEW_REQUIRED`. Exemption does not immunize an
    inofficious gift from reduction.

#### Section 92 --- Presumption of Advancement

-   `[STATUTORY TEXT]`: Every gift made to descendants is legally deemed
    an advancement of the legitime unless express exemption under
    Section 91 is proven.

#### Section 93 --- Collation by Grandchildren

-   `[STATUTORY TEXT]`: Grandchildren representing their deceased parent
    must collate what the parent received from the ascendant, even if
    the grandchildren did not inherit from their parent or repudiated
    their parent's inheritance.
-   `[CALCULATION RULE]`: Advancements made to a deceased child are
    fully imputed against the collective legitime share of the
    representing grandchildren.

#### Section 94 --- Non-Collation of Ascendant Gifts

-   `[STATUTORY TEXT]`: Gifts made to a child by an ascendant are not
    collatable in the succession of the parents of the child.
-   `[LEGAL INTERPRETATION]`: A gift made by a grandfather to a grandson
    is not collated in the father's estate.

#### Section 95 --- Ascendants' Duty to Collate

-   `[STATUTORY TEXT]`: Ascendants succeeding to descendants are not
    bound to collate.

#### Section 96 --- Gifts to Spouses of Children

-   `[STATUTORY TEXT]`: Gifts made to the spouse of a child are not
    collatable. If made jointly to the child and the child's spouse, the
    child collates exactly **one-half** (50%).

#### Section 97 --- Expenses to be Collated and Specified Exceptions

-   `[STATUTORY TEXT — Section 97(1)]`: Expenses incurred by parents for
    **higher studies**, for **settling children in life**, or for
    **payment of their debts**, are subject to collation.
-   `[STATUTORY TEXT — Section 97(2)]`: Ordinary expenses which parents
    are bound to incur are not taken into account for collation. The
    parents may dispense with the collation of expenses mentioned in
    sub-section (1), provided that the expenses so dispensed with do not
    exceed the disposable portion of their estate.
-   `[STATUTORY TEXT — Section 97(3)]`: Money which the children have
    spent for the benefit of their parents, or which they have given to
    them without it being a gift, shall be **deducted from the amounts
    to be collated**.
-   `[STATUTORY TEXT — Section 97(4)]`: The expenses mentioned in
    sub-section (1) for settling children in life or for payment of
    their debts, and the improvements made by a co-heir with the written
    consent of the others, shall be calculated taking into account
    **changes in the cost of living or in the purchasing power of the
    currency**.
-   `[STATUTORY TEXT — Section 97(5)]`: Sums spent towards
    **maintenance**, **remuneratory gifts** for services rendered, and
    **gifts made to compensate children for properties embezzled by
    their parents** are not subject to collation.
-   `[LEGAL INTERPRETATION & SAFEGUARD]`: Do not create a blanket
    exemption for all education expenses. Apply the statutory
    distinction between higher studies under 97(1) and ordinary expenses
    parents are bound to incur under 97(2). Do not add a court-decree
    requirement to the exclusions in 97(5).

#### Section 98 --- Fruits and Profits of Gifted Things

-   `[STATUTORY TEXT]`: Fruits and interest of things subject to
    collation are due **only from the date of the opening of the
    succession**. Pre-death fruits belong exclusively to the donee.

#### Section 99 --- Valuation Rules for Collation

-   `[STATUTORY TEXT — Section 99(1)]`: Collation is made on the basis
    of the **value which the gifted property has at the time of the
    opening of the inheritance**, unless the parties agree to collation
    in kind.
-   `[STATUTORY TEXT — Section 99(2)]`: From the value at opening, the
    assessed value of any improvements made by the donee shall be
    deducted.
-   `[STATUTORY TEXT — Section 99(3)]`: Deterioration resulting from the
    fault or negligence of the donee or his representatives shall NOT be
    taken into account (cannot be deducted).
-   `[STATUTORY TEXT — Section 99(4)]`: Covers livestock, fungibles,
    consumables, and wear-and-tear property. For shares/securities **no
    longer in the donee's possession**, the value to be collated is the
    **alienation value, if it is higher than the value at the opening of
    the inheritance**:
    $$\text{CollatableSecuritiesValue} = \max(\text{AlienationValue}, \text{ValueAtOpening})$$

#### Section 100 --- Gifted Assets Exceeding the Donee's Share

-   `[STATUTORY TEXT]`: Where gifted properties exceed the donee's
    share, the excess is returned in kind. The donee may choose from
    among the gifted properties those necessary to make up the donee's
    share. The donee cannot participate in licitation of properties to
    be returned, except that where a gifted property is physically
    indivisible and does not fit within the share, it is collated in
    kind and the donee may participate in licitation subject to Section
    427. 
-   `[TEXTUAL AMBIGUITY / COUNSEL VALIDATION REQUIRED]`: The official
    English text contains the phrase "and the encumbrances on the gift"
    in the donee-choice sentence. Do not convert that phrase into an
    automatic encumbrance-discharge or cash-compensation formula without
    checking the authoritative Gazette image, original-language text if
    available, and counsel interpretation.
-   `[ENGINEERING SAFEGUARD]`: Represent encumbrances and indivisibility
    as explicit facts; where their legal treatment affects the result,
    return `LEGAL_REVIEW_REQUIRED` rather than inventing a settlement
    formula.

#### Section 101 --- Updating Payments with Official Inflation Index

-   `[STATUTORY TEXT]`: Cash payments or equalizing owelty to be
    collated shall be updated according to the **official inflation
    index**.

#### Section 102 --- Family Arrangement

-   `[STATUTORY TEXT]`: A gift inter vivos by a married couple (with or
    without reservation of usufruct), with written consent of all
    presumed forced heirs, of all or part of their assets to one or more
    presumed forced heirs, where the donees compensate or undertake to
    compensate the presumed forced heirs for their future mandatory
    shares, is valid and is not contractual succession. Changes in asset
    value at opening of inheritance are irrelevant. Owelty money not
    paid immediately carries interest at 8% per annum.
-   `[LEGAL INTERPRETATION / COUNSEL VALIDATION REQUIRED]`: The Act does
    not expressly state in that sentence a calendar commencement date,
    compounding method, or day-count convention. Do not assert "from the
    date of gift" as verbatim statutory text. Record arrangement date
    and payment facts, but route accrual commencement and calculation
    convention for counsel confirmation.

#### Section 103 --- Gift of Community Assets

-   `[STATUTORY TEXT]`: Where both spouses gift community assets, on the
    death of one spouse only that spouse's respective half is collated;
    the other half is collated on the death of the surviving spouse. If
    the gifted assets are the exclusive assets of either spouse, they
    are collated on the death of that respective spouse. The Act also
    provides valuation and official-inflation-index rules for a second
    partition and for a single judicial partition after both donors have
    died.
-   `[TEST REQUIREMENT]`: Cover community property, exclusive property,
    sequential deaths, and a single judicial partition after both
    deaths. Do not collapse these into a universal 50/50 allocation.

#### Section 104 --- How Co-Heirs' Shares are to be Paid

-   `[STATUTORY TEXT]`: As far as possible, co-heirs' shares are filled
    with assets of the same nature and kind as those gifted. If gifted
    assets are immovables and same-nature allocation is not possible,
    co-heirs are compensated in money; if the inheritance has no funds,
    enough properties are sold by public auction to raise the required
    amount. If the gifted assets are movables, co-heirs are compensated
    with other movables having regard to fair value.

#### Section 105 --- Gifted Assets Exceeding the Donee's Legitime

-   `[STATUTORY TEXT]`: If the advancement exceeds the donee's legitime
    share, the excess is imputed against the **disposable portion**
    (*quota disponível*). If it exceeds the disposable portion, the
    excess is inofficious and liable to reduction under Section 110.

#### Section 106 --- Several Donees

-   `[STATUTORY TEXT]`: Where there are several donees and the
    disposable portion is insufficient to satisfy them, the rules of
    **Sections 113 and 114** apply: reverse chronological reduction of
    inter vivos gifts, with pro-rata reduction for gifts in the same
    deed or on the same day.

#### Section 107 --- Dispute Regarding Collation

-   `[STATUTORY TEXT]`: If a dispute between co-heirs about the
    obligation to collate or the subject of collation cannot be decided
    in the inventory, the inventory proceeding is **not stayed** on that
    ground. The person bound to collate must furnish security in respect
    of the gifted properties until the dispute is decided by a competent
    court.
-   `[ENGINEERING SAFEGUARD]`: Record the disputed subject, security
    requirement/status, and referral to competent court. Do not model
    automatic custody/impoundment of the property or suspension of the
    entire inventory.

#### Section 108 --- Assets Devolving Preferentially

-   `[STATUTORY TEXT]`: Concerns assets that by law or special statute
    are **not subject to partition and devolve preferentially** on one
    heir:
    1.  Improvements made that increased the value of such assets must
        be collated.
    2.  Where such assets were acquired for valuable consideration, the
        acquisition price or its value shall be collated, at the option
        of the successor.

#### Section 109 --- Duty to Collate as a Charge in Rem

-   `[STATUTORY TEXT]`: The statutory obligation to collate constitutes
    a **charge in rem** on the gifted immovable property.

------------------------------------------------------------------------

## 2. Statutory Valuation Taxonomy (Sections 89, 99, 115, 116)

The Act prescribes distinct valuation dates depending upon the legal
operation being conducted. These dates must never be conflated:

    ┌────────────────────────────────────────────────────────────────────────┐
    │ STATUTORY VALUATION TAXONOMY IN GOA SUCCESSION ACT, 2012                │
    ├────────────────────────────────────────────────────────────────────────┤
    │ 1. SECTION 89(2) — ESTATE BASE & DISPOSABLE QUOTA COMPUTATION           │
    │    • Valuation Date: DATE OF OPENING OF SUCCESSION (Abertura)          │
    │    • Target: All lifetime gifts (immovables and movables)              │
    │    • Statutory Exemption: Fortuitously perished property without fault │
    │      of donee is completely excluded ($0).                             │
    ├────────────────────────────────────────────────────────────────────────┤
    │ 2. SECTION 99 — COLLATION (COLAÇÃO) VALUATION                           │
    │    • Immovables & Movables: Value at DATE OF OPENING OF SUCCESSION     │
    │      (unless parties agree to collation in kind).                      │
    │    • Deductions: Assessed value of donee improvements deducted (99(2)) │
    │    • Fault: Deterioration by donee neglect not deducted (99(3)).       │
    │    • Securities Alienated: Value is max(AlienationValue, OpeningValue) │
    ├────────────────────────────────────────────────────────────────────────┤
    │ 3. SECTION 115 — MOVABLE GIFT REDUCTION                                │
    │    • Valuation Date: TIME THE GIFT WAS MADE (No momento da doação)     │
    │    • Scope: Reduction of inofficious movable gifts.                    │
    ├────────────────────────────────────────────────────────────────────────┤
    │ 4. SECTION 116(2) — IMMOVABLE GIFT REDUCTION                           │
    │    • Valuation Date: DATE THE REDUCTION IS MADE (À data da redução)    │
    │    • Scope: Reduction of inofficious immovable gifts.                  │
    │    • Statutory Adjustments: Increase from donee improvements excluded; │
    │      decrease from attributable deterioration added back.              │
    └────────────────────────────────────────────────────────────────────────┘

------------------------------------------------------------------------

## 3. v3 Worked Example Reconciliation --- Section 105 Scenario (Proposed Test 227)

### v3 Scenario Proposed for Test 227 --- Final Allocation Not Yet Validated

-   **Net Assets at Death:** ₹10 Lakhs
-   **Child A Lifetime Advancement (Un-dispensed):** ₹50 Lakhs
-   **Child B Lifetime Advancement:** ₹0
-   **Third-Party Legacy to Charity/Friend:** ₹15 Lakhs
-   **Family Structure:** Two surviving children: Child A and Child B
    (Descendants survive $\rightarrow$ Substituted Section 83 forced
    legitime pool = 50%, disposable quota = 50%).

**Step-by-Step Mathematical Calculation:** 1. **Section 89 Gross Base:**
$$\text{Base} = \text{NetAssetsAtDeath} + \text{LifetimeGifts} = ₹10\text{L} + ₹50\text{L} = \mathbf{₹60\text{ Lakhs}}$$
2. **Statutory Legitime Pool & Disposable Quota (Section 83):**
$$\text{LegitimePool} = 0.50 \times ₹60\text{L} = \mathbf{₹30\text{ Lakhs}}$$
$$\text{DisposableQuota} = 0.50 \times ₹60\text{L} = \mathbf{₹30\text{ Lakhs}}$$
3. **Equal Per-Capita Legitime Shares:**
$$\text{Share}_A = \frac{₹30\text{L}}{2} = ₹15\text{ Lakhs}, \quad \text{Share}_B = \frac{₹30\text{L}}{2} = ₹15\text{ Lakhs}$$
4. **Section 105 Advancement Imputation:** - Child A received ₹50
Lakhs. - Child A's legitime share is ₹15 Lakhs. - Excess advancement:
$$\text{ExcessAdvancement} = ₹50\text{L} - ₹15\text{L} = \mathbf{₹35\text{ Lakhs}}$$ -
Under Section 105, this excess advancement is imputed against the
disposable quota (₹30 Lakhs). 5. **Disposable Quota Breach & Inofficious
Excess:** - Available disposable quota: **₹30 Lakhs** - Total
dispositions subject to quota:
$$\text{TotalDispositions} = \text{ExcessAdvancement (₹35L)} + \text{ThirdPartyLegacy (₹15L)} = \mathbf{₹50\text{ Lakhs}}$$ -
Inofficious excess:
$$\text{InofficiousExcess} = ₹50\text{L} - ₹30\text{L} = \mathbf{₹20\text{ Lakhs}}$$
6. **Provisional assertions only (not a final partition result):** -
Section 89 arithmetic on the stated assumptions gives a ₹60L base, a
₹30L legitime pool and a ₹30L disposable portion. - Child A's stated
₹50L advancement exceeds the assumed ₹15L individual legitime by ₹35L
before disposable-portion imputation. - The aggregate ₹50L claimed
against the ₹30L disposable portion gives a preliminary ₹20L excess
before applying the Section 111--114 reduction sequence. - Do not
hard-code final Child A/Child B receipts, a ₹5L owelty claim, or the
final gift value until collation, reduction, and partition are
independently reconciled and counsel-reviewed.

------------------------------------------------------------------------

## 4. Section 117 Two-Branch Statutory Alignment

### 4.1 Verbatim Statutory Text (Section 117)

> *"If the reduction of an immovable property which cannot be
> conveniently divided exceeds half of its value, the donee or legatee
> shall have the remainder in cash; if the reduction does not exceed
> half of the value, the donee or legatee shall return the amount of the
> reduction."*

### 4.2 Exact Two-Branch Structure

$$\text{ReductionFraction } (R) = \frac{\text{RequiredReductionAmount}}{\text{PropertyValuation}}$$ -
**Branch 1 ($R > 0.50$, i.e. Exceeds Half):** - Statutory consequence:
Donee/legatee *"shall have the remainder in cash"*. -
`[LEGAL INTERPRETATION]`: The property reverts to the mass for the
forced heir; forced heir pays cash remainder to donee:
$\text{CashToDonee} = \text{PropertyValuation} - \text{ReductionAmount}$. -
**Branch 2 ($R \le 0.50$, i.e. Does Not Exceed Half):** - Statutory
consequence: Donee/legatee *"shall return the amount of the
reduction"*. - `[LEGAL INTERPRETATION]`: Donee retains the immovable
property; donee pays the cash reduction amount to the forced heir:
$\text{CashToForcedHeir} = \text{ReductionAmount}$. - Boundary: Exactly
$50.00\%$ ($R = 0.50$) belongs to Branch 2.

------------------------------------------------------------------------

## 5. Sections 45 & 46: Statutory Liabilities vs. Engineering Blocker

### 5.1 Statutory Scheme

-   **Section 45 ("Liabilities of the inheritance"):** Establishes the
    statutory order of satisfying inheritance liabilities:
    1.  Funeral expenses and costs of opening succession.
    2.  Executorship and administration expenses.
    3.  Debts of the deceased.
-   **Section 46 ("Preference of creditors"):** Establishes that
    inheritance creditors have priority over legatees.

### 5.2 Engineering Separation

-   `[LEGAL INTERPRETATION]`: Sections 45 and 46 govern post-death
    administration of the estate. They do not restrict the statutory
    capacity of a testator to execute a Will under Section 59 ISA or
    Section 333 Goa Act.
-   `[ENGINEERING / PRODUCT POLICY — APPROVAL REQUIRED]`:
    `ESTATE_INSOLVENT` may flag post-death estate-settlement risk. A
    hard block on lifetime Will drafting or issuance is not expressly
    mandated by Sections 45--46 and must be separately approved as
    product policy. Do not label it statutory incapacity.

------------------------------------------------------------------------

## 6. Precise Statutory Specification for Sections 119, 120, and 121

-   **Section 119 (Immovable Not in Donee's Possession):** Applies
    whenever the immovable property is **not in the possession of the
    donee** at reduction. Donee pays cash compensation based on the
    **value of the asset at the date of opening of succession**. If
    encumbered, forced heirs may redeem mortgage and recover **full
    redemption sum plus expenses** from donee.
-   **Section 120 (Insolvent Donee of Movables):** Forced heirs have a
    claim against the immediate gratuitous transferee for the **value of
    the movables at the time of acquisition by such transferee**.
    Extinguished if prescribed under limitation
    (`isPrescribed === true`).
-   **Section 121 (Restitution of Fruits):** Statutory text specifies
    **"date of demand"** (*data da interpelação*), NOT judicial demand.
    1.  General donee: liable for fruits from date of demand.
    2.  Co-heir donee: liable for fruits from date of donor's death
        (*abertura da sucessão*).

------------------------------------------------------------------------

## 7. Section 114: Statutory Parity vs. Engineering Safeguards

-   `[STATUTORY TEXT]`: Section 114: *"If there are two or more
    donations made in the same gift deed or on the same day, they shall
    be reduced pro rata."*
-   `[ENGINEERING SAFEGUARD]`: Multi-date deed grouping and circular
    dependency handling are strictly engineering data-normalization
    safeguards. Circular references log an audit trace and emit
    `LEGAL_REVIEW_REQUIRED`.

------------------------------------------------------------------------

## 8. Muslim Personal Law Testamentary Calculation Rules

### 8.1 Primary Statutory Authorities & Judicial Precedents

1.  **Shariat Act 1937, Section 2 & 3:**
    -   Section 2 covers intestate succession, special property,
        marriage, etc.
    -   Section 3 permits a Muslim resident of India to make a
        declaration electing that Section 2 applies to **testamentary
        dispositions**.
    -   `[UNRESOLVED COUNSEL QUESTION — COUNSEL_VALIDATION_REQUIRED]`:
        The exact interaction between Shariat Act Section 3
        declarations, non-notarized wills, and regional customary laws
        requires written counsel confirmation.
2.  **Goa Domicile Gate:** Supreme Court in *Jose Paulo Coutinho v.
    Maria Luiza Valentina Pereira*, (2020) 17 SCC 159, and Bombay HC in
    *Ashabi Khan v. Pravin Khan*, 2007 (4) ALL MR 604: Goan Muslims
    domiciled in Goa remain governed by Goa civil succession law.
3.  **1/3rd Disposable Ceiling:** Sir Dinshah Fardunji Mulla,
    *Principles of Mahomedan Law* (22nd Ed.), Section 115:
    $$\text{NetMuslimEstate} = \text{GrossAssets} - (\text{FuneralExpenses} + \text{Debts})$$
    $$\text{StatutoryDisposableQuota} = \frac{\text{NetMuslimEstate}}{3}$$
4.  **Sunni Heir Assent (Mulla Section 117):** Supreme Court in
    *Shehammal v. Hasan Khani Rawther*, (2011) 9 SCC 223: A bequest to
    an heir is inoperative without the consent of all other statutory
    heirs given **after the death of the testator**.
5.  **Shia Heir Assent (Mulla Section 117):** A bequest to an heir up to
    $1/3\text{rd}$ is valid **without the consent of other heirs**.
6.  **Partial Heir Assent:** `[COUNSEL_VALIDATION_REQUIRED]`: Proration
    of bequests where only some heirs consent post-death emits
    `LEGAL_REVIEW_REQUIRED`.

------------------------------------------------------------------------

## 9. Reconciled Master Test Matrix (65 Tests Total)

The v3 register is retained as **65 baseline entries**; v4 adds 12
proposed acceptance tests (261--272), producing **77 total entries**: -
**5 Reserved Benchmarks:** Tests 11, 12, 13, 14, 31 (retained at their
exact live IDs). - **60 New Dedicated Tests:** Tests 201 to 260 (100%
collision-free with live Stage 1 Tests 1--167).

    STAGE 2 MASTER TEST SUITE (65 TESTS TOTAL)
    ├── 5 Existing Reserved Benchmarks: Tests 11, 12, 13, 14, 31 (tests/unit/legalEngine2_1.test.js)
    └── 60 New Dedicated Tests: Tests 201 to 260 (Zero Collision with Tests 1–167)
        ├── Sections 90–109 Collation Suite (29 Tests: Tests 201–229)
        ├── Valuation Dynamics Suite (7 Tests: Tests 230–236)
        ├── Section 110–114 Reduction Hierarchy Suite (7 Tests: Tests 237–243)
        ├── Sections 115–121 Advanced Reductions Suite (11 Tests: Tests 244–254)
        └── Muslim Succession, Liabilities & Integrity Suite (6 Tests: Tests 255–260)

### Complete Test Specification Register

  ------------------------------------------------------------------------------------------------------
  Test ID        Category       Governing     Brief Scenario & Exact Assertions
                                Legal Section 
  -------------- -------------- ------------- ----------------------------------------------------------
  **Test 11**    Benchmark      Goa Act       Base adds gifts; perished property excluded.
  *(Reserved)*                  23/2016, Sec  
                                89(1)/(2)     

  **Test 12**    Benchmark      Goa Act       Omitted forced heir identified from `familyStructure`.
  *(Reserved)*                  35/2023, Sec  
                                83            

  **Test 13**    Benchmark      Goa Act       Ascendants other than parents receive 1/3rd legitime.
  *(Reserved)*                  35/2023, Sec  
                                83(d)         

  **Test 14**    Benchmark      Goa Act       Estate insufficiency engineering check: debts exceed
  *(Reserved)*                  23/2016, Sec  assets; fatal blocker emitted.
                                45 & 46       

  **Test 31**    Benchmark      Goa Act       Priority: legacies reduced first pro-rata; gifts in
  *(Reserved)*                  23/2016, Sec  reverse chronological order.
                                111--113      

  **Test 201**   Collation      Goa Act       Advancement to descendant imputed towards individual
                                23/2016, Sec  legitime share.
                                90            

  **Test 202**   Collation      Goa Act       Equalization of descendant legitime shares across advanced
                                23/2016, Sec  and non-advanced children.
                                90            

  **Test 203**   Collation      Goa Act       Express exemption from collation in gift deed/will imputed
                                23/2016, Sec  against disposable quota.
                                91            

  **Test 204**   Collation      Goa Act       Presumption of advancement: gift to child treated as
                                23/2016, Sec  advancement by default.
                                92            

  **Test 205**   Collation      Goa Act       Grandchild inheriting by representation must collate
                                23/2016, Sec  parent's advancement.
                                93            

  **Test 206**   Collation      Goa Act       Gift from grandfather to grandson not collatable in
                                23/2016, Sec  father's succession.
                                94            

  **Test 207**   Collation      Goa Act       Ascendant inheriting from descendant does not collate
                                23/2016, Sec  gifts received from descendant.
                                95            

  **Test 208**   Collation      Goa Act       Gift to spouse of child not collatable; joint gift
                                23/2016, Sec  collated 50% by child.
                                96            

  **Test 209**   Collation      Goa Act       Higher studies, professional establishment, or debt
                                23/2016, Sec  payments are collatable.
                                97(1)         

  **Test 210**   Collation      Goa Act       Ordinary expenses which parents are bound to incur
                                23/2016, Sec  excluded; do not hard-code an exhaustive category list not
                                97(2)         found in the statutory wording.

  **Test 211**   Collation      Goa Act       Parental dispensation of 97(1) expenses valid up to
                                23/2016, Sec  disposable portion.
                                97(2)         

  **Test 212**   Collation      Goa Act       Money child spent for parents or gave without gift
                                23/2016, Sec  deducted from collation amount.
                                97(3)         

  **Test 213**   Collation      Goa Act       Settling-in-life, debt-payment, and improvements adjusted
                                23/2016, Sec  for purchasing power changes.
                                97(4)         

  **Test 214**   Collation      Goa Act       Sums spent on maintenance, remuneratory gifts, and
                                23/2016, Sec  parental embezzlement excluded.
                                97(5)         

  **Test 215**   Collation      Goa Act       Fruits and profits of collated assets due only from date
                                23/2016, Sec  of opening of succession.
                                98            

  **Test 216**   Collation      Goa Act       Collation valuation: immovables and movables valued at
                                23/2016, Sec  opening of succession.
                                99(1)         

  **Test 217**   Collation      Goa Act       Assessed value of donee improvements deducted from opening
                                23/2016, Sec  value.
                                99(2)         

  **Test 218**   Collation      Goa Act       Donee negligent deterioration cannot be deducted; valued
                                23/2016, Sec  in sound state.
                                99(3)         

  **Test 219**   Collation      Goa Act       Alienated securities valued at
                                23/2016, Sec  $\max(\text{AlienationValue}, \text{OpeningValue})$.
                                99(4)         

  **Test 220**   Collation      Goa Act       Gift exceeding share: excess returned in kind; donee
                                23/2016, Sec  chooses properties to retain.
                                100           

  **Test 221**   Collation      Goa Act       Physically indivisible property exceeding share governed
                                23/2016, Sec  by indivisible rules.
                                100           

  **Test 222**   Collation      Goa Act       Monetary updating of cash collation payments via official
                                23/2016, Sec  inflation index.
                                101           

  **Test 223**   Collation      Goa Act       Family arrangement: married couple gift with written
                                23/2016, Sec  consent of all forced heirs.
                                102           

  **Test 224**   Collation      Goa Act       Unpaid owelty carries 8% per annum; do not hard-code
                                23/2016, Sec  accrual commencement/day-count convention without
                                102           counsel-approved interpretation.

  **Test 225**   Collation      Goa Act       Community gift: only the deceased spouse's respective half
                                23/2016, Sec  is collated at that spouse's death; second half is
                                103           collated on the other spouse's death.

  **Test 226**   Collation      Goa Act       Same-nature/same-kind assets used as far as possible; test
                                23/2016, Sec  movable fair-value compensation and immovable cash
                                104           compensation where same-kind allocation is not possible.
                                              Public auction is tested separately in Test 270.

  **Test 227**   Collation      Goa Act       Excess advancement is imputed to the disposable portion;
                                23/2016, Sec  any remaining impairment is reduced under the statutory
                                105 and       reduction order. Use a mathematically reconciled scenario;
                                Sections      final partition/owelty must not be inferred from Section
                                110--114      105 arithmetic alone.

  **Test 228**   Collation      Goa Act       Multiple donees: reduced chronologically under Sec 113/114
                                23/2016, Sec  if disposable quota short.
                                106           

  **Test 229**   Collation      Goa Act       Disputed collation requires security (Sec 107); collation
                                23/2016, Sec  is charge in rem (Sec 109).
                                107--109      

  **Test 230**   Valuation      Goa Act       Section 89 base values gifted assets at date of opening of
                                23/2016, Sec  succession.
                                89(2)         

  **Test 231**   Valuation      Goa Act       Gifted thing perished without donee fault: exclude only
                                23/2016, Sec  for computation of the legitime as the provision directs;
                                89(2)         preserve historical gift data and test the statutory
                                              "unless otherwise provided" qualification.

  **Test 232**   Valuation      Goa Act       Movable gift reduction computed on value at time gift was
                                23/2016, Sec  made.
                                115           

  **Test 233**   Valuation      Goa Act       Immovable gift reduction valued on the date reduction is
                                23/2016, Sec  made.
                                116(2)        

  **Test 234**   Valuation      Goa Act       Immovable reduction excludes donee improvements and adds
                                23/2016, Sec  attributable deterioration.
                                116(2)        

  **Test 235**   Valuation      Goa Act       Special classes: livestock at delivery; consumable
                                23/2016, Sec  wear-and-tear valuation.
                                99(4)         

  **Test 236**   Valuation      Goa Act       Naked Sec 91 exemption boolean without deed citation fails
                                23/2016,      closed.
                                Anti-Bypass   

  **Test 237**   Reduction      Goa Act       Dedicated Section 110 inofficious disposition threshold
                                23/2016, Sec  breach assertion.
                                110           

  **Test 238**   Reduction      Goa Act       Default pro-rata reduction of legacies without distinction
                                23/2016, Sec  between legatees.
                                111 & 112     

  **Test 239**   Reduction      Goa Act       Express priority clause in Will respected: lower-priority
                                23/2016, Sec  reduced first.
                                112           

  **Test 240**   Reduction      Goa Act       Express exemption clause protects specific legacy from
                                23/2016, Sec  reduction.
                                112           

  **Test 241**   Reduction      Goa Act       Exemption boundary: gifts reduced before exempt legacy is
                                23/2016, Sec  touched.
                                112           

  **Test 242**   Reduction      Goa Act       Naked preference boolean without Will clause reference
                                23/2016, Sec  fails closed.
                                112           

  **Test 243**   Reduction      Goa Act       Reverse chronological reduction of gifts: most recent gift
                                23/2016, Sec  reduced first.
                                113           

  **Test 244**   Reduction      Goa Act       Same date or same deed gifts reduced pro-rata within
                                23/2016, Sec  tranche.
                                114           

  **Test 245**   Reduction      Goa Act       Engineering multi-date deed grouping logs audit trail;
                                23/2016,      circular reference review.
                                Safeguard     

  **Test 246**   Reduction      Goa Act       Branch 1 (Reduction $> 50.00\%$): Donee has remainder in
                                23/2016, Sec  cash; forced heir takes property.
                                117           

  **Test 247**   Reduction      Goa Act       Branch 2 Boundary ($== 50.00\%$): Donee retains property;
                                23/2016, Sec  returns reduction in cash.
                                117           

  **Test 248**   Reduction      Goa Act       Branch 2 ($< 50.00\%$): Donee retains property; returns
                                23/2016, Sec  reduction in cash.
                                117           

  **Test 249**   Reduction      Goa Act       Co-heir retention condition satisfied
                                23/2016, Sec  ($\text{Val} \le \text{Legitime} + \text{ReducedGift}$).
                                118           

  **Test 250**   Reduction      Goa Act       Co-heir retention condition failed: property returns to
                                23/2016, Sec  mass for partition.
                                118           

  **Test 251**   Reduction      Goa Act       Sensitivity comparison: unreduced vs reduced gift value
                                23/2016, Sec  produce distinct outcomes.
                                118           

  **Test 252**   Compensation   Goa Act       Immovable not in donee's possession: compensation based on
                                23/2016, Sec  value at opening.
                                119           

  **Test 253**   Compensation   Goa Act       Mortgaged immovable: redemption sum and legal expenses
                                23/2016, Sec  recoverable from donee.
                                119           

  **Test 254**   Transferee     Goa Act       Insolvent donee of movables: transferee liable for value
                                23/2016, Sec  at acquisition.
                                120           

  **Test 255**   Transferee     Goa Act       Prescribed transferee claim extinguished under statutory
                                23/2016, Sec  limitation.
                                120           

  **Test 256**   Fruits         Goa Act       General donee liable for fruits from date of demand.
                                23/2016, Sec  
                                121           

  **Test 257**   Fruits         Goa Act       Co-heir donee liable for fruits from date of donor's
                                23/2016, Sec  death.
                                121           

  **Test 258**   Preferential   Goa Act       Dedicated Sec 108: Non-partitionable preferentially
                                23/2016, Sec  devolving assets and options.
                                108           

  **Test 259**   Muslim Law     Shariat Act   Muslim estate base calculated after funeral expenses and
                                1937, Sec 2 & enforceable debts.
                                3             

  **Test 260**   Muslim Law     Shariat Act   Sunni Will: bequest to heir inoperative without post-death
                                1937 / Mulla  consent of all heirs.
                                Sec 117       
  ------------------------------------------------------------------------------------------------------

$$\text{v4 Total} = 5 \text{ (Reserved Benchmarks)} + 72 \text{ (Proposed Tests 201–272)} = \mathbf{77 \text{ Entries}}$$

------------------------------------------------------------------------

## 9A. v4 Additional Acceptance Tests (Tests 261--272)

These tests supplement, and do not replace, the 65 v3 entries. Tests
261--272 are proposed acceptance tests and have not been implemented or
executed. Illustrative inputs must be mapped to the actual production
schema before coding.

  --------------------------------------------------------------------------
  Test ID         Category         Governing       Scenario and required
                                   provision /     assertions
                                   control         
  --------------- ---------------- --------------- -------------------------
  **Test 261**    P0 Calculation   Section 89(1)   Assets at death ₹5L,
                  Integrity                        lifetime gifts ₹10L,
                                                   debts ₹8L. Apply
                                                   statutory sequence: 5 +
                                                   10 − 8 = ₹7L. Do not
                                                   early-return zero merely
                                                   because death-date assets
                                                   alone are below debts.
                                                   Keep estate
                                                   administration/creditor
                                                   status separate from
                                                   Section 89 arithmetic.

  **Test 262**    P0 Input         Engineering     Missing debt/gift
                  Completeness     safeguard       declaration produces an
                                                   explicit
                                                   incomplete/review status,
                                                   never
                                                   `INOFFICIOUS_BREACH`
                                                   unless an actual
                                                   statutory excess has been
                                                   computed. Assert
                                                   downstream
                                                   `legalBlockers` does not
                                                   emit a false
                                                   legitime-breach
                                                   diagnosis.

  **Test 263**    P0 Allocation    Engineering     Allocation percentages
                  Integrity        safeguard       over 100%, negative,
                                                   non-finite or malformed
                                                   are rejected or marked
                                                   incomplete. Do not count
                                                   150% of an asset as a
                                                   valid bequest. Define
                                                   whether partial
                                                   allocations are allowed
                                                   and report unallocated
                                                   balance explicitly.

  **Test 264**    P0 Gift          Sections 89,    Invalid/missing gift
                  Valuation        99, 115--116;   valuation is not silently
                  Integrity        engineering     skipped or treated as
                                   safeguard       zero. Return an
                                                   incomplete/review result
                                                   with gift identifier and
                                                   required valuation field.

  **Test 265**    Relationship     Section 96      `daughter-in-law` and
                  Classification                   `son-in-law` are not
                                                   classified as
                                                   descendants/forced heirs
                                                   merely because a relation
                                                   string contains
                                                   `daughter` or `son`. A
                                                   gift to a child's spouse
                                                   is not collatable; a
                                                   joint gift to child and
                                                   spouse allocates the
                                                   child's statutory half
                                                   only.

  **Test 266**    Representation   Sections 63--71 Two predeceased children
                                   and 93          each represented by
                                                   multiple grandchildren.
                                                   Preserve branch/stirpes
                                                   representation; impute
                                                   each predeceased parent's
                                                   collatable advancement to
                                                   the appropriate
                                                   representing branch, not
                                                   equally across all
                                                   grandchildren. Counsel
                                                   review required for
                                                   unusual family
                                                   configurations.

  **Test 267**    Representation   Sections 93--94 Test (a) grandchildren
                  Boundary                         representing a deceased
                                                   parent and collating what
                                                   that parent would have
                                                   collated, even if they
                                                   did not inherit from the
                                                   parent; and (b) the
                                                   distinct Section 94 rule
                                                   concerning gifts made to
                                                   children during the
                                                   lifetime of their parents
                                                   where they later succeed
                                                   by representation. Do not
                                                   conflate these
                                                   provisions.

  **Test 268**    Community /      Section 103(1)  Separate community assets
                  Exclusive Assets                 gifted by both spouses
                                                   from exclusive assets
                                                   gifted by only one
                                                   spouse. On each spouse's
                                                   death, collate only the
                                                   legally attributable
                                                   share/assets of that
                                                   deceased donor.

  **Test 269**    Successive /     Section         Test successive deaths
                  Joint Partition  103(2)--(3)     with second-partition
                                                   valuation and official
                                                   inflation-index
                                                   adjustment; separately
                                                   test one judicial
                                                   partition after both
                                                   donor spouses have died,
                                                   using statutory
                                                   first-death valuation and
                                                   index correction for the
                                                   second inheritance.

  **Test 270**    Co-heir Payment  Section         If same-nature immovables
                  Mechanics        104(1)--(2)     cannot fill co-heirs'
                                                   shares, calculate money
                                                   compensation; where
                                                   inheritance funds are
                                                   insufficient, identify
                                                   properties/amount
                                                   required for public
                                                   auction. For movables,
                                                   use other movables at
                                                   fair value. No invented
                                                   automatic sale unless
                                                   statutory conditions are
                                                   met.

  **Test 271**    Disputed         Section 107     If dispute cannot be
                  Collation                        decided in inventory,
                                                   inventory proceeding
                                                   continues; person bound
                                                   to collate furnishes
                                                   security over gifted
                                                   properties pending
                                                   competent-court decision.
                                                   Assert no automatic stay
                                                   and no unsupported
                                                   custody remedy.

  **Test 272**    Exemption by     Section 91 read Legally effective
                  Renunciation     with Sections   renunciation of
                                   21--41          inheritance is recognised
                                                   as a statutory basis for
                                                   exemption from collation;
                                                   gift remains subject to
                                                   reduction if inofficious.
                                                   Verify form/effect of
                                                   renunciation and preserve
                                                   evidence; a bare user
                                                   Boolean is insufficient.
  --------------------------------------------------------------------------

### Test 224 worked-example reconciliation (mandatory)

The v3 worked example labelled "Test 224" is a Section 105 scenario,
whereas Test 224 in the register is the Section 102 unpaid-owelty
interest test. v4 assigns the conceptual Section 105 scenario to Test
227, but **does not certify the v3 expected distribution as correct**.

The v3 example combines an advancement to Child A, disposable-portion
computation, a third-party legacy, Section 111 legacy-first reduction,
subsequent inter vivos gift reduction, and a claimed ₹5L owelty amount
for Child B. These are distinct calculation stages. The original
assertions that Child B receives the entire ₹10L death mass and has a
₹5L owelty claim against Child A are not established by Section 105
arithmetic alone.

Test 227 must separately demonstrate the estate mass, each forced heir's
share, advancement imputation, reduction sequence and final
partition/owelty. Until that is independently reconciled under the Act,
assert only established intermediate amounts and route final
partition/owelty to `LEGAL_REVIEW_REQUIRED`.

## 9B. Corrected Suite Classification

  -----------------------------------------------------------------------
  Test IDs                Correct category        Coverage
  ----------------------- ----------------------- -----------------------
  11--14, 31              Reserved baseline       Existing live tests;
                          benchmarks              not a complete Sections
                                                  90--121 suite

  201--229                Collation               Sections 90--109

  230--236                Valuation and           Sections 89, 99,
                          anti-bypass             115--116 and evidence
                                                  validation

  237--243                Reduction hierarchy     Sections 110--113 and
                                                  Will-expressed
                                                  exceptions

  244--251                Same-day reduction and  Sections 114, 117--118
                          indivisible-property    and engineering
                          retention               safeguards

  252--257                Recovery, transferee    Sections 119--121
                          and fruits              

  258                     Preferentially          Section 108
                          devolving assets        

  259--260                Muslim succession       Counsel-gated only; no
                                                  production legal
                                                  determination

  261--264                P0 calculation/input    Confirmed
                          integrity               implementation defects

  265--267                Relationship and        Sections 63--71, 93--96
                          representation          
                          integrity               

  268--270                Community assets and    Sections 103--104
                          co-heir payment         

  271                     Disputed collation      Section 107

  272                     Exemption by            Section 91 and
                          renunciation            renunciation provisions
  -----------------------------------------------------------------------

This is a coverage index, not a claim that any test is implemented or
passed. Tests 265--272 are supplementary cross-cutting tests and must
not be double-counted as replacements for original entries.

## 10. Baseline Reconciliation & Contract Preservation

### 10.1 Current File State (`js/legal/inheritanceCalculator.js` --- 382 Lines)

The uploaded baseline audit reports a 382-line
`inheritanceCalculator.js` with `calculateGoaInheritance(willData)`,
`CALCULATION_STATUS`, Section 89/83 logic, family-structure extraction
and a `descendantCollationAdvancements` accumulator. The independent
source audit identified confirmed P0 issues in Section 89 ordering,
status classification, allocation validation and invalid gift valuation.
This v4 does not assume those defects have been fixed.

### 10.2 Proposed Additive Enhancements --- Not Approved

1.  **Collation Module:** Integrate `descendantCollationAdvancements`
    into descendant legitime pool division under Sections 90--109.
2.  **Priority Engine:** Sort legacies by `priorityRank` when express
    clause is present under Section 112 (default pro-rata).
3.  **Same-Date Grouping:** Implement Section 114 pro-rata gift
    reduction tranches.
4.  **Indivisible Properties:** Implement Section 117 Branch 1 (\>50%)
    and Branch 2 (\$`\le`{=tex}\$50%) classifications.
5.  **Muslim Law Module:** Implement non-Goan verified Section 3
    calculation functions with `COUNSEL_VALIDATION_REQUIRED` flags for
    partial assent.

### 10.3 Caller Contract Preservation

-   **`js/legal/legalBlockers.js` (Gate 5):** Relies on `calc.status`
    and `calc.blockers`. Backward compatibility must be demonstrated by
    contract tests; not yet verified.
-   **`js/services/pdfGoaSection333.js`:** Relies on
    `calc.statutoryLegitimeValue`, `calc.statutoryDisposableQuota`,
    `calc.section89ComputationBase`. Backward compatibility must be
    demonstrated by contract tests; not yet verified.
-   Proposed new output fields (`collationSchedule`,
    `indivisiblePropertyResolutions`, `retentionEvaluations`) must be
    additive and checked against all callers before implementation.

------------------------------------------------------------------------

## 11. Reproducible Historical Git Evidence (Historical claims; not re-executed in this review)

``` powershell
# 1. Verify Historical Commit SHA
git -C smartwill-india rev-parse 3b53e2b
# Output: 3b53e2b3c2736e14bc5a5beecaf0c161248d10e6

# 2. Verify Historical Plan SHA-256
node -e "const crypto = require('crypto'); const execSync = require('child_process').execSync; const buf = execSync('git -C smartwill-india show 3b53e2b:legal_engine_2_1_plan.md'); console.log('SHA-256:', crypto.createHash('sha256').update(buf).digest('hex')); console.log('Bytes:', buf.length);"
# Output:
# SHA-256: 6de85bb5675bd4b3659696c8a776bd19c3cc0785bc70b5d2c2ba8b216cc88b8e
# Bytes: 32651

# 3. Verify Current Working Tree Freeze (0-Diff on Protected Files)
git -C smartwill-india diff --stat js/legal/inheritanceCalculator.js js/legal/matrimonialRegime.js js/legal/titleVerification.js js/legal/readinessIndex.js js/services/pdfGoaSection333.js
# Output: (Empty - 0 lines modified)
```

  ------------------------------
  *Prepared as an independent
  technical/legal-requirements
  review. Not a legal opinion.
  No repository files were
  modified.*

  ------------------------------

## 12. v3-to-v4 Change Log

  --------------------------------------------------------------------------------------
  Area                          v3 state                 v4 correction
  ----------------------------- ------------------------ -------------------------------
  Section 91                    Express exemption only   Adds statutory exemption where
                                                         donee renounces inheritance;
                                                         gift remains subject to
                                                         reduction if inofficious

  Section 100                   Encumbrance phrase       Preserves statutory text; flags
                                converted into           phrase for
                                clearance/compensation   Gazette/original-text/counsel
                                rule                     interpretation; no invented
                                                         automatic formula

  Section 102                   Interest asserted from   Preserves 8% p.a. where owelty
                                date of gift             is not paid immediately;
                                                         accrual
                                                         start/day-count/compounding
                                                         require counsel confirmation

  Section 103                   Simplified half-and-half Adds exclusive-asset,
                                statement                successive-death,
                                                         second-partition index and
                                                         single-judicial-partition rules

  Section 104                   Same-nature payment only Adds immovable cash
                                                         compensation, public auction if
                                                         no funds, and movable
                                                         fair-value compensation

  Section 107                   Custody/security         Correctly states no stay of
                                ambiguity                inventory; person bound to
                                                         collate furnishes security
                                                         pending competent-court
                                                         decision

  Section 89 perished gift      Blanket exclusion        Limits exclusion to statutory
                                shorthand                computation of legitime and
                                                         preserves historical record

  Sections 45--46               Engineering block could  Separates post-death liability
                                appear statutory         priority from product policy to
                                                         block Will issuance

  Test 224 / 227                Worked example and       Test 224 remains Section 102;
                                register ID conflicted   Section 105 scenario is
                                                         assigned to Test 227, with
                                                         final allocation unapproved
                                                         pending reconciliation

  Test categorisation           244--260 categories      Corrects suite map and adds 12
                                misaligned               tests (261--272)

  P0 integrity                  Four source defects      Adds Tests 261--264
                                identified outside test  
                                register                 

  Relationship/representation   Inadequate edge coverage Adds Tests 265--267

  Sections 103--104             Under-specified          Adds Tests 268--270

  Section 107 and renunciation  Missing acceptance       Adds Tests 271--272
                                coverage                 
  --------------------------------------------------------------------------------------

## 13. Unresolved Legal Questions --- Counsel Validation Required

1.  **Section 100:** Meaning and operation of the official English
    phrase "and the encumbrances on the gift"; whether the Gazette
    image/original language resolves the syntax and what remedies
    follow.
2.  **Section 102:** Exact commencement date for 8% interest on unpaid
    owelty, compounding (if any), day-count convention, and whether the
    obligation is treated as arising on execution, demand, or another
    event.
3.  **Section 89:** Interaction of the no-fault-perished-gift rule with
    other statutory calculations and "unless otherwise provided"; retain
    separate outputs rather than a global zeroing rule.
4.  **Sections 90--105:** Combined accounting of collation, advancement
    imputation, disposable portion, reduction and final partition/owelty
    in complex multi-heir cases. The v3 Test 224 worked outcome is not
    certified.
5.  **Sections 103--104:** Operational handling of multiple succession
    openings, single versus successive inventories, inflation index
    source/date and auction workflow.
6.  **Section 117:** Cash/remainder mechanics must follow statutory
    text; counsel must confirm before translating the two branches into
    title-transfer and payment directions.
7.  **Section 118:** Verify exact retention inequality, valuation basis
    and interaction with Section 117 before implementation.
8.  **Sections 119--120:** Confirm valuation and limitation mechanics,
    including immediate gratuitous transferee liability and any
    subsequent transfer chain.
9.  **Muslim personal law:** Verify Shariat Act Section 3 declaration
    form, registration/record requirements, territorial/personal
    applicability in Goa, Sunni/Shia doctrine, post-death assent and
    partial assent. Keep these paths counsel-gated.
10. **Product policy:** Whether estate insufficiency should prevent Will
    issuance is a business/legal-risk decision requiring explicit
    approval; it is not a direct incapacity rule under Sections 45--46.

## 14. Implementation Governance and Approval Gate

-   This document is a proposed requirements baseline only.
-   Tests 201--272 are specifications; they have not been authored into
    the repository or executed.
-   No implementation, code patch, commit, push, merge or deployment is
    authorised by this document.
-   The five protected files remain protected:
    1.  `js/legal/inheritanceCalculator.js`
    2.  `js/legal/matrimonialRegime.js`
    3.  `js/legal/titleVerification.js`
    4.  `js/legal/readinessIndex.js`
    5.  `js/services/pdfGoaSection333.js`
-   Web application only. Android is excluded.
-   Before implementation approval, the v4 requirements need independent
    legal review for counsel-gated questions and technical review
    against the live repository schema/callers.
-   Any later implementation proposal must specify minimal changes,
    backward-compatible output contracts, tests and rollback plan.
    Protected-file exceptions require explicit written approval.

## 15. Primary Source

**Official Government of Goa / India Code consolidated Act:**

[The Goa Succession, Special Notaries and Inventory Proceeding Act, 2012
(Goa Act 23 of 2016), consolidated text amended up to
2024](https://upload.indiacode.nic.in/showfile?actid=AC_GA_65_829_00018_00018_1553593068426&filename=succession%2C_special_notaries_and_inventory_proceeding_act%2C_2012_%28amended_up_to_2024%29_1729766925_671a260d6cb4e.pdf&type=actfile)

Relevant statutory sections independently checked for this v4: Sections
45--46, 83, 89--109 and 110--121. Check the official Gazette page image
where OCR or English phrasing is ambiguous, especially Section 100.

------------------------------------------------------------------------

*Prepared as an independent technical/legal-requirements review. Not a
legal opinion. No repository files were modified.*

------------------------------------------------------------------------

# 10. v5 Technical Reconciliation Addendum (Supersedes conflicting v4 implementation notes)

**Purpose:** Incorporate the read-only *Stage 2 Technical Validation
Report (v4 Specification)* and independently reconcile its claims
against the previously supplied repository ZIP and source audit.

**Authority:** This addendum controls technical implementation
interpretation wherever it conflicts with v4's illustrative
implementation wording. It does not change statutory text, certify legal
interpretations, authorize code changes, or prove that every proposed
field is already supported by production forms or persistence.

## 10.1 Decision and evidence standard

The technical validation report is accepted as useful repository-mapping
evidence, but its phrase **"100% Technical Mapping Feasibility" is not
adopted as a verified conclusion**.

Use these distinctions:

-   **Existing field:** observed in the reviewed source/schema.
-   **Proposed additive field/convention:** not established as an
    existing production field; requires end-to-end implementation.
-   **Algorithmic change:** changes calculation or validation behaviour
    without necessarily changing the input schema.
-   **Unverified integration:** the report names a caller or router but
    does not provide executable regression evidence for every new
    outcome.

The previously uploaded ZIP and source audit confirm the four P0 defects
described below. The report states the five protected files and six-step
Web UI had zero diffs at baseline commit
`293245dd69c5f7b480f159541a20787a7e822892`; that is a point-in-time
read-only claim, not a new independent Git diff performed by this
document.

## 10.2 P0-1 --- Section 89 calculation sequence and insolvency separation

**Controlling requirement:** Calculate the Section 89 succession mass
using the complete statutory sequence before deriving the Section 83
legitime/disposable quota. Do not return early merely because death-date
assets are less than debts.

For Test 261:

-   Assets at death: ₹5,00,000
-   Lifetime gifts included in the Section 89 computation: ₹10,00,000
-   Debts: ₹8,00,000
-   Section 89 arithmetic base: ₹5,00,000 + ₹10,00,000 − ₹8,00,000 =
    **₹7,00,000**

**Implementation prohibition:** Do not clamp the intermediate estate
arithmetic to zero before adding gifts or subtracting debts. In
particular, a formula equivalent to
`Math.max(0, assetsAtDeath - debts) + lifetimeGifts` is not equivalent
to the required sequence and would return ₹10,00,000 for this fixture.

**Separate outputs required:**

1.  `section89ComputationBase`: the statutory calculation result,
    ₹7,00,000 for Test 261.
2.  A separately derived estate-administration/asset-shortfall
    indicator, if the product needs one. For the simplified fixture,
    death-date assets are ₹3,00,000 short of declared debts before
    considering any legally recoverable estate claims; this is not a
    substitute for the Section 89 base.
3.  `isEstateInsolvent` or equivalent may be exposed only with a
    precisely documented definition. It must not overwrite or zero the
    statutory computation base.

Do not infer from Section 89's notional computation base that lifetime
gifts are cash available to pay creditors. Sections 45--46
administration/priority and product generation policy remain separate
questions.

## 10.3 P0-2 and P0-4 --- Input completeness, invalid data, and caller messages

The following must be distinguished:

-   **Missing declaration:** user has not declared whether enforceable
    debts or lifetime gifts exist.
-   **Declared none:** user affirmatively declares none.
-   **Invalid/incomplete item:** an asset, debt, or gift is present but
    lacks a valid required value or has an invalid value.
-   **Computed statutory breach:** the required inputs are sufficiently
    complete and the statutory calculation establishes an excess.

Missing declarations and invalid gift valuations must not be converted
into `INOFFICIOUS_BREACH`. They must produce the existing
incomplete/review status (or a compatible, explicitly documented
incomplete subtype) and a specific blocker code.

**Caller contract requirement:** `legalBlockers.js` must render
actionable, accurate messages for all incomplete categories, including
missing declarations and invalid lifetime-gift valuations. It must not
continue to describe every `INCOMPLETE` result as only a missing asset
valuation. Preserve existing public status values and return-property
names unless an approved migration explicitly provides compatibility.

**No false pass:** an incomplete calculation must not be reported as
`COMPLIANT`.

## 10.4 P0-3 --- Asset allocation validation

For every asset allocation group to which percentage allocations apply:

-   Validate each percentage as a finite numeric value in the permitted
    range.
-   Validate the aggregate according to the product's declared
    allocation semantics (normally exactly 100%, with a documented
    decimal tolerance).
-   Reject negative values, values above 100%, non-numeric values,
    `NaN`, and infinite values.
-   Validate beneficiary references and duplicate allocation rows
    according to existing schema rules.
-   Do not silently normalize over-allocation or under-allocation unless
    a separately approved product rule explicitly requires it.

Test 263 must include at least 150% aggregate allocation,
under-allocation, negative allocation, non-numeric allocation, and a
valid 100% control case.

## 10.5 Canonical additive data conventions --- not claims of existing support

The following are proposed canonical names for Stage 2 fixtures and any
future schema extension. They are **not asserted to exist in current
production forms, Firestore documents, APIs, or persistence** merely
because JavaScript objects can carry them.

  -----------------------------------------------------------------------------------
  Domain                  Canonical proposed field           Meaning / validation
  ----------------------- ---------------------------------- ------------------------
  Representation          `representsChildId`                Stable ID of the
                                                             deceased child through
                                                             whom a grandchild
                                                             represents; must
                                                             reference an existing
                                                             deceased child in the
                                                             same testator/family
                                                             record.

  Section 89 / 99         `valueAtOpeningOfInheritance`      Value at opening of
  valuation                                                  succession; distinct
                                                             from current or
                                                             gift-date value.

  Section 115             `giftDateValue`                    Movable property's value
                                                             at the date of gift,
                                                             used only for the
                                                             Section 115 reduction
                                                             valuation rule.

  Section 116             `reductionDateValue`               Immovable property's
                                                             value at the legally
                                                             relevant reduction date,
                                                             subject to statutory
                                                             adjustments.

  Section 99(4)           `alienationValue`                  Value at alienation for
                                                             the securities rule;
                                                             compare with
                                                             opening-of-inheritance
                                                             value as specified by
                                                             Section 99(4).

  Improvement             `assessedImprovementsValue`        Evidence-backed value
                                                             attributable to donee
                                                             improvements; avoid
                                                             double counting.

  Deterioration           `attributableDeteriorationValue`   Evidence-backed
                                                             deterioration
                                                             attributable to donee
                                                             fault/negligence where
                                                             legally relevant.

  Same deed               `deedId`                           Stable identifier to
                                                             group gifts made by the
                                                             same deed; do not infer
                                                             same-deed status from a
                                                             matching date alone.

  Will reduction priority `priorityRank`                     Only valid where
                                                             supported by an express,
                                                             identifiable Will clause
                                                             and counsel-approved
                                                             interpretation of
                                                             Section 112.

  Will exemption          `isExemptFromReduction`            Must not be treated as
                                                             an arbitrary Boolean;
                                                             require
                                                             `willClauseCitation` and
                                                             validated statutory
                                                             effect.

  Indivisibility          `isPhysicallyIndivisible`          Evidence-backed
                                                             legal/physical
                                                             classification; do not
                                                             substitute a UI checkbox
                                                             for the statutory test.

  Donee/transferee        `isInPossessionOfDonee`,           Each field requires a
  recovery                `isDoneeInsolvent`,                defined source,
                          `transfereeAcquisitionValue`,      validation, statutory
                          `demandDate`                       use, and provenance.
  -----------------------------------------------------------------------------------

Do not add duplicate aliases such as both `giftDateValue` and
`valueAtGiftDate`, or both `reductionDateValue` and
`valueAtReductionDate`, unless the existing public API requires them. If
an alias is required, define one canonical internal property and a
tested adapter at the boundary.

### Required end-to-end mapping before coding

For each proposed field, implementation planning must identify:

1.  User input / source form or trusted internal source.
2.  API validation and normalization.
3.  Firestore/document persistence and retrieval (if persisted).
4.  Calculator consumer and statutory section.
5.  Missing/invalid-data behaviour.
6.  Test fixture and regression test.
7.  Whether old records remain valid without the new field.

A field that exists only in a unit-test fixture is not production
support.

## 10.6 Grandchild representation and branch-level collation

Use stable identifiers, not free-text relationship descriptions.

Illustrative fixture convention:

``` json
{
  "familyStructure": {
    "children": [
      { "id": "child_1", "name": "Predeceased Child", "isDeceased": true }
    ],
    "descendants": [
      {
        "id": "gc_1",
        "name": "Grandchild 1",
        "relation": "Grandchild",
        "representsChildId": "child_1"
      },
      {
        "id": "gc_2",
        "name": "Grandchild 2",
        "relation": "Grandchild",
        "representsChildId": "child_1"
      }
    ]
  }
}
```

This is a proposed fixture convention, not a claim that the live
application currently persists this shape.

Validation rules:

-   `representsChildId` must resolve to exactly one child record.
-   The represented child must satisfy the applicable
    predeceased/representation conditions.
-   A grandchild must not be counted both as an independent per-capita
    heir and as part of a represented branch.
-   Branch-level division and advancement imputation must be separately
    tested.
-   Test 267 must distinguish Section 93 representation from Section
    94's separate non-collation rule; do not infer one from the other.
-   The engine must not silently assume that every grandchild represents
    a deceased child.

## 10.7 Insolvency product policy and caller compatibility

The calculation engine must report the statutory Section 89 base and
related values independently from an application-level
estate-administration risk flag.

The `legalBlockers.js` policy decision is separate:

-   Whether `ESTATE_INSOLVENT` prevents PDF generation is a product
    decision requiring explicit approval.
-   It must not be described as statutory testamentary incapacity under
    Sections 45--46.
-   If the existing status is retained for compatibility, document
    precisely what it means and which callers act on it.
-   Any change from hard-block to warning must be tested across API
    evaluation, readiness index, PDF generation, and all relevant Web UI
    flows.
-   `pdfGoaSection333.js` must never receive misleading zero values
    merely because the estate-administration policy flags a shortfall.

The report's statement that caller contracts are backward-compatible is
a hypothesis until regression tests exercise the changed outputs through
each production caller. Preserve current exports, property names, status
enum values, and expected shapes in the first implementation pass.

## 10.8 Test 227 --- staged assertions, not a certified final distribution

For the v4 illustrative scenario, retain the report's proposed
intermediate assertions as **scenario-specific arithmetic checkpoints
only**:

-   `section89ComputationBase === 6000000`
-   `statutoryLegitimeValue === 3000000`
-   `statutoryDisposableQuota === 3000000`
-   `childALegitimeShare === 1500000`
-   `childAExcessAdvancement === 3500000`
-   `totalDispositionsSubjectToQuota === 5000000`
-   `excessOrShortfall === 2000000`

These values must be tested only after the fixture's legal assumptions
and calculation definitions are explicitly stated. In particular, define
whether `totalDispositionsSubjectToQuota` is a gross or net measure and
ensure the same value is not counted twice.

**Not approved by this test:** final partition of the estate, reduction
allocation between the lifetime gift and legacy, ownership/title
outcome, or final owelty. Those require a separate statutory algorithm
and counsel-approved expected result. Keep final partition/owelty
assertions marked `LEGAL_REVIEW_REQUIRED` until counsel signs off.

## 10.9 Caller contract and regression test matrix

Before Stage 2 can be considered implementation-ready, require
regression coverage for:

  -----------------------------------------------------------------------
  Boundary                            Required checks
  ----------------------------------- -----------------------------------
  `calculateGoaInheritance`           Existing exports, status values,
                                      return-property names, valid legacy
                                      fixtures, incomplete inputs,
                                      insolvent fixture, invalid gift
                                      values, allocation errors.

  `legalBlockers.js`                  Correct mapping for `INCOMPLETE`,
                                      actual `INOFFICIOUS_BREACH`, and
                                      estate-administration status; no
                                      false legitime breach.

  `readinessIndex.js`                 Incomplete and review statuses
                                      remain accurately represented; no
                                      accidental ready state.

  `pdfGoaSection333.js`               Existing properties remain
                                      available; no
                                      divide-by-zero/misleading
                                      percentage; correct handling of
                                      incomplete and estate-risk states.

  `matrimonialRegime.js`              No change to its protected API or
                                      output contract; calculator
                                      integration regression remains
                                      green.

  Web UI six-step flow                No layout, step-order,
                                      field-contract, or navigation
                                      changes unless separately approved.
  -----------------------------------------------------------------------

The five protected files remain frozen under the current authorization.
This matrix describes required future evidence; it does not authorize
edits.

## 10.10 Repository implementation sequence (proposal only)

When---and only when---the owner explicitly authorizes implementation:

1.  Record the approved baseline commit and verify clean working tree.
2.  Trace live form → API → persistence → calculator → caller flows for
    every proposed new field.
3.  Implement the smallest compatible P0 fixes first, with focused
    tests.
4.  Run targeted unit tests and relevant integration tests.
5.  Run the full Web test suite using the documented Firebase emulator
    setup; report emulator prerequisites and exact commands.
6.  Add P1 statutory features in isolated increments, with
    counsel-approved expected outcomes.
7.  Run caller-contract regression tests and compare protected-file
    diffs.
8.  Obtain adversarial review of the complete diff and test evidence.
9.  Stop for owner approval before commit, push, merge, or deployment.

Do not combine all 14 findings into one unreviewable change set. Do not
modify Android; it is out of scope.

## 10.11 Open legal and product decisions --- still unresolved

The following must remain explicit counsel/product questions; the v5
document does not decide them:

1.  Section 100 encumbrance discharge/compensation mechanics and any
    original-language nuance.
2.  Section 102 commencement date, day-count convention, and compounding
    (if any) for 8% annual interest.
3.  Section 103 successive-death, exclusive-property, and
    second-partition/index mechanics.
4.  Section 104 valuation and public-auction mechanics where same-nature
    immovable property is unavailable.
5.  Section 117 title, possession, and cash mechanics for both statutory
    branches.
6.  Section 118 interaction with co-heir donee retention.
7.  Section 91 renunciation route and its precise effect on collation
    versus reduction.
8.  Section 105 interaction with other dispositions and the final
    distribution/owelty result in Test 227.
9.  Muslim personal-law applicability in Goa, including Shariat Act
    Section 3 declaration and relevant personal-law school/rules.
10. Product policy for whether estate-administration insolvency risk
    blocks Will/PDF generation or produces a warning.

## 10.12 Freeze and authorization

**Current state: STRICT 0-DIFF CODE FREEZE.**

-   This v5 document is a requirements reconciliation only.
-   No source code, test code, schemas, Web UI, protected files, or
    Android files are authorized to change.
-   No test execution that modifies repository state, commits, pushes,
    merges, or deployments are authorized by this document.
-   Technical validation is not legal approval.
-   Legal review is not implementation authorization.
-   Stage 2 implementation begins only after the owner gives explicit
    approval specifying the permitted scope.

**Final v5 decision:** The v4 specification is retained as the
statutory/test baseline, with this addendum controlling the technical
conventions and acceptance criteria. The technical report is accepted
conditionally, not as proof of 100% production-schema support. Stage 2
remains **ON HOLD**.


---

# 11. v6 controlling legal and technical reconciliation (06 November 2026)

## 11.1 Authority, scope and confidence labels

This v6 addendum controls wherever it expressly corrects or qualifies v5. The v5 requirements and test matrix remain preserved as the historical baseline. This document is a product requirements and research working specification. It is **not** a formal legal opinion, counsel certification, guarantee of enforceability, or substitute for a court's determination.

Primary source set reviewed for this reconciliation:

1. Government of Goa, *Goa Succession, Special Notaries and Inventory Proceeding Act, 2012* (Goa Act 23 of 2016), official India Code consolidated PDF marked amended up to 2024:
   https://upload.indiacode.nic.in/showfile?actid=AC_GA_65_829_00018_00018_1553593068426&filename=succession%2C%20special_notaries_and_inventory_proceeding_act%2C%202012_%28amended_up_to_2024%29_1729766925_671a260d6cb4e.pdf&type=actfile
2. Government of Goa, *Goa Succession, Special Notaries and Inventory Proceeding (Amendment) Act, 2023* (Goa Act 35 of 2023), Official Gazette, 8 September 2023:
   https://goaprintingpress.gov.in/downloads/2324/2324-23-SI-EOG-3.pdf
3. Government of Goa, *Goa Succession, Special Notaries and Inventory Proceeding (Amendment) Act, 2024* (Goa Act 19 of 2024), Official Gazette, 12 September 2024:
   https://goaprintingpress.gov.in/downloads/2425/2425-24-SI-EOG-1.pdf
4. Government of India, *Muslim Personal Law (Shariat) Application Act, 1937*, India Code:
   https://www.indiacode.nic.in/bitstream/123456789/2303/1/A1937-26.pdf
5. Supreme Court of India, *Jose Paulo Coutinho v. Maria Luiza Valentina Pereira*, Civil Appeal No. 7378 of 2010, judgment dated 13 September 2019:
   https://api.sci.gov.in/supremecourt/2008/32704/32704_2008_13_1501_16758_Judgement_13-Sep-2019.pdf

**Source currency limitation:** The consolidated Goa Act PDF is expressly marked “amended up to 2024”. The 2023 and 2024 amendment Gazettes were separately checked. No later amendment to this Act was located in the official Gazette search performed for this v6 pass. This is not a legal certificate that no later notification, corrigendum, rule, or judgment exists. Before production release, refresh the official Gazette/India Code check and record the retrieval date.

Use these labels throughout implementation and product copy:

- `STATUTE_TEXT_CONFIRMED`: the stated proposition appears directly in the official statutory text reviewed.
- `JUDGMENT_HOLDING`: the proposition is expressly decided in a cited judgment, within that case's facts and issue.
- `ENGINEERING_INFERENCE`: a conservative software consequence inferred from the statute; not itself statutory language.
- `LEGAL_REVIEW_REQUIRED`: source text, applicability, translation, facts, or legal consequence is not sufficiently settled for automatic determination.
- `PRODUCT_POLICY`: an operational safeguard chosen by SmartWill, not represented as a legal rule.

## 11.2 Applicability gate — do not equate “Goa resident” with automatic Act coverage

**STATUTE_TEXT_CONFIRMED:** Section 1(2) says the Act extends to the whole State of Goa. Section 1(4), however, specifies the classes of persons to whom the Act applies. Those categories include persons previously governed by the Civil Code of 1867, certain persons born in Goa to parents governed by that Code, specified descendants born outside Goa, certain persons born in Goa to parents governed by the laws applicable in the rest of India who make the required choice/declaration, persons born in Goa to foreign citizens meeting the Citizenship Act conditions, persons born in Goa of unknown parentage/nationality, and specified adopted persons.

**Controlling requirement:** Never select the Goa succession engine solely because a user currently lives in Goa, owns property in Goa, or says “Goan”. Collect enough facts to evaluate the Section 1(4) categories, relevant declarations/elections, family lineage, birth/residence facts and property situs. If the category cannot be reliably established, return `LEGAL_REVIEW_REQUIRED` and do not assert that Goa forced-heir rules apply.

**JUDGMENT_HOLDING — limited scope:** *Jose Paulo Coutinho* concerned whether succession to a Goan's immovable property situated outside Goa in India was governed by the Portuguese Civil Code as applicable in Goa or the Indian Succession Act. It discusses the continuity and application of the pre-existing Goan Civil Code in that context. It is not a blanket ruling that every person resident in Goa is governed by the Goa Act, nor a direct ruling resolving the Shariat Act's application to every Muslim person connected with Goa.

## 11.3 Section 89 — mandatory arithmetic order and perished gifts

**STATUTE_TEXT_CONFIRMED:** Section 89(1) requires this sequence for computation of the disposable portion:
1. Add the values of all assets left by the estate-leaver on the date of death.
2. Add the value of assets gifted by the estate-leaver during life.
3. Deduct the estate-leaver's debts.
4. Calculate the disposable portion using that resulting total.

**P0 calculation invariant:** `section89Base = assetsAtDeath + lifetimeGiftValuesAtOpening - estateLeaverDebts`. Do not clamp the assets-minus-debts intermediate to zero before adding gifts. An estate-administration cash shortfall or inability to pay current debts is a separate operational measure and must not rewrite the Section 89 arithmetic.

**Perished gift qualification:** Section 89(2) says that where the gifted thing has perished without fault of the donee, it is not included in the inheritance for the purpose of computation of the legitime, unless otherwise provided. The text does not support a blanket statement that such a gift is excluded from every part of every Section 89 calculation. Preserve the gift and its evidence, including `hasPerishedWithoutFault`, date, asset identity and valuation history. The exact interaction between the statutory phrase “for the purpose of computation of the legitime” and the Section 89 disposable-portion arithmetic must not be generalized by code without a legally approved interpretation. Where this fact changes the calculated result, return `LEGAL_REVIEW_REQUIRED` rather than silently omitting the gift from the entire base.

**Required behavior:** Missing declarations, missing values, contradictory dates, or invalid gift valuations are incomplete inputs. They are not proof of an inofficious disposition and must not produce `INOFFICIOUS_BREACH` or `ERR_LEGITIME_BREACH` merely because calculation cannot be completed.

## 11.4 Section 102 — 8% interest; do not invent accrual mechanics

**STATUTE_TEXT_CONFIRMED:** Section 102 states that qualifying family arrangements are valid subject to the statutory conditions and that owelty money, if not paid immediately, carries interest at 8% per annum.

**Not stated in the reviewed text:** The section does not expressly prescribe (a) an accrual commencement date where payment is not immediate, (b) an Actual/365 or other day-count convention, or (c) simple versus compound interest.

**Correction to the legal feedback:** Do not hardcode “due date in registered arrangement”, “date of deed execution”, Actual/365, or simple interest as though those mechanics are stated in Section 102. These are not explicit in the statutory wording reviewed.

**Required behavior:** Store the principal, payment date(s), whether payment was immediate, any agreed due date, arrangement date, documentary source and actual payment history. A calculator may display the statutory 8% annual rate as a source fact, but must not calculate a legally binding accrued amount where the commencement/day-count/compounding inputs are unresolved. Mark that amount `LEGAL_REVIEW_REQUIRED`; do not use a fabricated amount in the PDF or final distribution.

## 11.5 Sections 100 and 119 — encumbrances and mortgage handling

**Correction to prior legal feedback:** Section 100 does not say in the words reviewed that a donee must return gifted property “free of encumbrances created by the donee”, nor does it establish a general cash discount in lieu of property. It states that excess gifted property is returned in kind, describes the donee's selection rights, addresses encumbrances on the gift, and contains a special rule for physically indivisible property and licitation. Do not insert a universal “free and clear” rule or a cash offset that is not stated there.

**STATUTE_TEXT_CONFIRMED:** Section 119 separately addresses immovable property not in the donee's possession at the time of reduction/revocation. It states liability by reference to value at opening of inheritance; where the donee alienated the gifted asset, cash compensation is required; where the donee mortgaged it, the heir to whom the asset is allotted may redeem the mortgage and claim the redemption amount and expenses from the donee.

**Required behavior:** Capture title/possession/alienation/mortgage/encumbrance facts and documentary evidence. Do not automatically deduct an assumed encumbrance amount or certify that title is clear. If a mortgage, transfer, disputed possession, third-party right or unclear encumbrance affects the result, surface the Section 119 pathway and return `LEGAL_REVIEW_REQUIRED` for the legal/accounting consequence. Keep Section 100 collation and Section 119 reduction workflows distinct.

## 11.6 Section 118 — exact statutory retention test; correction of proposed formula

**STATUTE_TEXT_CONFIRMED:** Section 118 says that where the donee is also a co-heir, the donee may retain the gifted immovable if its value does not exceed “the value of the legitime of the co-heir added to the value of the reduced gift”. Otherwise the donee must return the gifted property to the inheritance and be paid off for the legitime and the reduced gift in accordance with the general rules of partition.

**Rejected formula:** Do not use `individualLegitimeShare + disposableQuotaPortionAllocated` as the Section 118 threshold. The statutory words refer to the value of the co-heir's legitime plus the value of the reduced gift, not an allocated disposable-quota portion.

**Remaining interpretation issue:** The Act's phrase “value of the reduced gift” and its application to a concrete property/valuation scenario require a carefully defined statutory valuation pipeline. Do not substitute the original gift value, the reduction amount, or a computed disposable quota by assumption. Until the valuation semantics are independently established, use the literal statutory components as named inputs, show the underlying figures, and mark the retention conclusion `LEGAL_REVIEW_REQUIRED` if those components are not unambiguous.

## 11.7 Sections 103, 104, 117 and 119–121 — confirmed text versus outcome limits

The following text propositions are confirmed in the official consolidated Act reviewed:

- **Section 103:** For community assets gifted by both spouses, the respective half is brought for collation on each spouse's death. Exclusive assets are brought for collation on the death of the respective spouse. It also contains rules for using prior valuations in a second partition and correcting values by the official inflation index where applicable.
- **Section 104:** Co-heirs' shares are to be filled, as far as possible, with assets of the same nature and kind as those gifted. For immovables, where this is not possible, co-heirs are compensated in money; if the inheritance has no funds, enough properties are sold at public auction. For movables, compensation is with other movables having regard to fair value.
- **Section 117:** For an immovable not susceptible to division without detriment, if reduction exceeds half its value, the donee “shall have the remainder in cash”; if reduction does not exceed half, the donee “shall return the amount of the reduction”.
- **Section 119:** See Section 11.5 above.
- **Section 120:** For gifts consisting of movables where the donee is insolvent, parties may claim from immediate transferees if transfer was gratuitous and the right is not extinguished by prescription; the statutory value reference is the time of acquisition.
- **Section 121:** The donee affected by reduction is liable for fruits and profits from the date of demand; if the donee is a co-heir, liability runs from the donor's death.

**Outcome limit:** These text summaries do not by themselves solve every title, possession, valuation, limitation, court procedure, or partition question. The app may collect evidence, calculate clearly defined intermediate values and explain the statutory text. It must not present an automatic final judicial partition, title transfer, mortgage discharge, limitation ruling or enforceable owelty award where the necessary legal facts or interpretation remain unresolved.

## 11.8 Muslim personal law — no blanket Goa/non-Goa rule

**STATUTE_TEXT_CONFIRMED:** Section 2 of the Muslim Personal Law (Shariat) Application Act, 1937 expressly identifies intestate succession and other listed matters. Section 3 provides a declaration mechanism; after a qualifying declaration, Section 2 applies to the declarant and specified descendants as if adoption, wills and legacies were also included.

**Applicability is not resolved by a one-line rule:** The Goa Act's own Section 1(4) contains detailed personal/applicability categories. The Shariat Act's Section 2 and Section 3 have different scopes. *Jose Paulo Coutinho* does not decide every interaction between these statutes for all Muslim persons connected with Goa. A claim that all Goan Muslims are necessarily under one succession regime, or that every non-Goan Muslim is necessarily governed by a particular one-third rule, is too broad for automatic product logic on the sources reviewed.

**Required behavior:**
- Do not implement a blanket “Goa domicile = Goa Act” or “Muslim = Shariat one-third” switch.
- Collect only the facts necessary for legal applicability: birth/parentage and statutory lineage category, relevant residence/permanent-residence facts, any Section 1(4) declaration/election, Shariat Act Section 3 declaration and proof, applicable personal-law school where material, and relevant family/property facts.
- If applicability or the effect of a declaration is not clear, return `LEGAL_REVIEW_REQUIRED`; do not calculate a definitive forced-heir quota.
- Keep the current Muslim-law branch disabled for automatic legal conclusions until the rule matrix is independently validated against controlling authority and applicable Goa instruments.

## 11.9 Test 227 — arithmetic checkpoints accepted; final partition not certified

The following intermediate arithmetic remains internally consistent **only on the stated assumptions**:
- Assets at death: ₹10L.
- Lifetime advancement to Child A: ₹50L.
- Third-party legacy: ₹15L.
- Two surviving children; assumed Section 83 legitime pool 50%.
- Section 89 base: ₹60L (assuming no debts and assuming the full gift is included in the applicable base).
- Legitime pool: ₹30L; disposable portion: ₹30L.
- Equal individual legitime share: ₹15L each.
- Child A's gift exceeds that assumed individual legitime by ₹35L before imputation to disposable portion.
- Claimed total against the disposable portion: ₹50L; preliminary excess over ₹30L: ₹20L.

Section 111 states legacies are reduced first, and inter vivos gifts only if legacies are insufficient. Sections 112–114 then govern partial/pro-rata legacy reduction and chronological/pro-rata gift reduction. Section 105 addresses a gift exceeding the donee's legitime and its imputation to the disposable portion.

**Not certified:** The final statement “legacy reduced by ₹15L, gift reduced by ₹5L, Child B receives ₹10L plus ₹5L owelty, Child A retains ₹45L” is not approved as a deterministic final partition result by this v6. It may be used as a scenario to investigate, but the final allocation depends on the interaction of collation, reduction, the exact gift/legacy facts, the property types and Sections 99–105 and 111–121. Section 100/104 partition mechanics do not automatically establish that precise cash flow. Keep final partition/owelty assertions for Test 227 as `LEGAL_REVIEW_REQUIRED` until a fully reasoned source-based derivation and independent legal validation exist.

## 11.10 Section 83 and amendment register

The 2023 Amendment Act (Goa Act 35 of 2023) amended Sections 52 and 72, among other matters reflected in the Gazette. The current consolidated Act's Section 83 text sets the disposable portion and forced-heir proportions, including descendants' legitime at half, spouse's entire inheritance where there are no descendants, parents' entire inheritance where there are no descendants or spouse, and other ascendants' legitime at one third. Do not attribute the 2023 amendment to Section 83 unless a further source expressly supports that proposition.

The 2024 Amendment Act (Goa Act 19 of 2024) amended Sections 319 and 346 concerning Special Notary refusal grounds and declaration of heirship. The official Gazette notification dated 8 October 2024, published in the 10 October 2024 Gazette, appointed 15 October 2024 as its commencement date. These 2024 procedural amendments do not, on the text reviewed, alter Sections 83 or 89–121.

## 11.11 New acceptance tests (additive; no existing test is deleted)

These tests supplement, and do not replace, the existing 77-test matrix. They are requirements only; they have not been implemented or executed.

| Test ID | Requirement | Expected result |
|---|---|---|
| 273 | Section 102 interest where owelty is not paid immediately, with no legally established commencement/day-count/compounding input | Show statutory 8% p.a. rate; accrued amount is `LEGAL_REVIEW_REQUIRED`; no invented amount |
| 274 | Section 118 threshold uses the exact statutory components | Reject `legitime + disposableQuotaPortionAllocated`; use `co-heir legitime + value of reduced gift`; unresolved valuation semantics block automatic conclusion |
| 275 | Goa Act applicability based only on current Goa residence | Do not auto-select; require Section 1(4) applicability facts or `LEGAL_REVIEW_REQUIRED` |
| 276 | Muslim-law path with no verified Section 1(4)/Shariat Act declaration facts | No definitive forced-heir quota; `LEGAL_REVIEW_REQUIRED` |
| 277 | Lifetime gift perished without donee fault | Preserve gift/evidence; do not blanket-exclude from every Section 89 component; block result if legitime/disposable-base interaction changes outcome |
| 278 | Section 100 gift encumbrance | Do not assume universal “free and clear” return or cash discount; capture encumbrances and apply only supported statutory rules |
| 279 | Section 119 alienated/mortgaged immovable | Apply statutory distinction: alienation cash compensation; mortgage redemption/recovery pathway; unresolved factual amount means review |
| 280 | Section 104 immovable co-heir share cannot be filled with same nature/kind and estate has no funds | Show statutory public-auction pathway; do not invent a private cash payment source |
| 281 | Test 227 final partition/owelty assertion | Intermediate arithmetic may pass; final distribution remains `LEGAL_REVIEW_REQUIRED` until separately validated |
| 282 | Section 1(4) family applicability facts incomplete or contradictory | No automatic Goa succession regime; return `LEGAL_REVIEW_REQUIRED` |
| 283 | Section 103 community gift with deaths at different times | Track each donor's half separately and preserve the statutory valuation/index timeline; no double counting |
| 284 | Section 121 fruits/profits | Ordinary donee from date of demand; co-heir donee from donor's death; require event dates and avoid one default date |

## 11.12 Technical and product requirements carried forward

The v5 technical addendum remains in force, with these v6 clarifications:

1. Keep Section 89 statutory arithmetic separate from estate cash-flow/insolvency warnings.
2. Missing or invalid input must produce an incomplete/review state, not an inofficious breach.
3. The four P0 issues in v5 remain P0: Section 89 arithmetic order; missing declaration status; allocation validation; invalid gift valuation.
4. The UI remains the same six steps. Option B may add fields within existing steps only.
5. Web only. Android remains entirely out of scope.
6. Five protected statutory files remain protected under the current freeze.
7. New field names in v5 are proposed data-contract conventions, not claims that production UI/API/persistence already supports them.
8. All proposed fields require end-to-end trace and validation through Web form → API → Firestore snapshot → calculator → readiness/legal blocker → PDF.
9. `representsChildId` is a proposed stable identifier convention; it is not represented as already consumed by the calculator.
10. No claim of 100% schema mapping, complete statutory coverage, or legally correct final partition is accepted without actual source trace and evidence.

## 11.13 Current authorization and freeze

**STRICT 0-DIFF CODE FREEZE REMAINS ACTIVE.**

This v6 document authorizes document preparation and research only. It does not authorize:
- source-code edits;
- test-code edits or repository-mutating test runs;
- schema, API, Firestore or UI changes;
- edits to the five protected files;
- Android inspection or modification;
- commits, pushes, merges, releases or deployments.

Option B remains approved as the proposed planning scope only. Stage 2 implementation remains **ON HOLD** until a separate explicit owner authorization specifies the implementation scope.

## 11.14 v6 decision

- v5's historical test matrix and technical reconciliation are retained.
- This v6 addendum controls the legal/applicability corrections and the additional tests 273–284.
- Section 102 interest calculation, Section 118 valuation semantics, perished-gift interaction with Section 89, Muslim-law applicability, and Test 227 final partition remain `LEGAL_REVIEW_REQUIRED`.
- No final legal certification is claimed.
- No repository code was changed; no tests were run; no commit/push/deployment occurred.


---

# 12. V7 controlling implementation specification and verification reconciliation

**Control rule:** This Section 12 controls over any inconsistent earlier wording in v3–v6. Sections 1–11 are retained as the historical statutory/test baseline. V7 resolves the technical architecture choice for collation persistence, defines implementation work packages and acceptance evidence, and keeps unresolved legal outcomes quarantined. “Final” means the proposed build specification is consolidated; it does **not** mean legally certified or approved for execution.

## 12.1 Antigravity V6 report — accepted findings and corrections

### Accepted, subject to the qualifications below

1. The repository baseline reported by Antigravity is branch `legal-engine-2.1.3-stage1`, commit `293245dd69c5f7b480f159541a20787a7e822892`.
2. Antigravity reports 0-diff across the five protected files, six-step Web wizard, and Android. Android remains outside scope.
3. The report corroborates the four P0 calculator defects and ten P1 statutory gaps already listed in v5/v6.
4. The report identifies a real data-integrity issue: a new root-level `collations` field is not currently included in the canonical snapshot field allowlist.
5. `beneficiaries` is an existing allowed root field, so a nested `representsChildId` property can be preserved by the current root allowlist, subject to nested validation and referential-integrity checks.
6. The report records a fresh targeted test run of `npx vitest run tests/unit/legalEngine2_1.test.js`: 167/167 passed in 56.55 seconds. This is Antigravity-reported evidence; it has not been independently rerun during preparation of V7.

### Material technical correction: `willSnapshotSerializer.cjs` is not the Firestore persistence writer

The report uses “snapshot persistence” as shorthand. The inspected implementation shows a more precise division of responsibility:

- `functions/willSnapshotSerializer.cjs` exports `canonicalizeWillSnapshot` and `SNAPSHOT_FIELDS`. It constructs canonical JSON used for the cryptographic snapshot hash. Its allowlist determines which root fields are bound into that hash. It does **not**, by itself, write the Firestore Will document.
- `api/evaluate-legal.js` has a separate `EDITABLE_WILL_FIELDS` allowlist and `sanitizeWillData()`. That allowlist controls which client-editable root fields are accepted into the effective Will record. The endpoint writes/merges the sanitized record into `wills/{willId}` and mirrors it to `users/{uid}/drafts/latest`.
- `api/evaluate-legal.js` later passes the effective record to `canonicalizeWillSnapshot()` to create the issuance snapshot hash.
- `api/verify-download.js` recomputes the canonical snapshot from the persisted Will and compares its hash with the issuance token.

Therefore, adding `collations` to `SNAPSHOT_FIELDS` alone is insufficient: the endpoint's `EDITABLE_WILL_FIELDS` allowlist must also accept it. Conversely, adding it only to `EDITABLE_WILL_FIELDS` is unsafe: the record may be stored, but changes to the field would not be bound into the cryptographic snapshot hash.

**V7 decision:** add both `collations` and `hasNoCollationsDeclared` to both allowlists:
1. `api/evaluate-legal.js` → `EDITABLE_WILL_FIELDS`;
2. `functions/willSnapshotSerializer.cjs` → `SNAPSHOT_FIELDS`.

This is a formal, paired data-contract change. It is not an instruction to edit either file now.

### Material API-schema correction

`api/_lib/validation/createOrderSchema.js` validates payment/order metadata (`willId`, customer name, phone, email, plan). It is **not** the nested Will-data validation schema. V7 must not claim that it validates `collations`, `lifetimeGifts`, `familyStructure`, assets, or beneficiary relationships.

The actual Will payload enters `api/evaluate-legal.js` as `req.body.willData`; `sanitizeWillData()` currently applies a root-field allowlist but does not constitute full nested type/range/referential validation. The implementation must introduce or reuse a dedicated Will-data validator at the actual Will-data ingress and before persistence/evaluation. The exact module location must be chosen after tracing every live Will write path. Do not add validation only to the payment order schema.

### Persistence and cryptographic integrity consequence

The current root-level `collations` field is absent from both the Will endpoint's editable allowlist and the canonical snapshot allowlist. If sent as a root property today, it is not reliably accepted into the canonical Will record; even if some alternate writer stores it, the canonical hash would omit it. V7 closes both paths together and requires tests proving that:

- a saved `collations` change changes the canonical snapshot hash;
- a saved `hasNoCollationsDeclared` change changes the canonical snapshot hash;
- `verify-download.js` rejects an issuance token bound to a different collation record;
- legacy records without these optional fields retain their prior canonical representation/hash.

## 12.2 Canonical collation data model — selected architecture

**Selected option:** a dedicated root-level `collations` array, formally added to the API editable allowlist and canonical snapshot allowlist.

**Rejected option:** placing every collation item inside `lifetimeGifts`. That would mix non-gift advancements/expenses under a field whose existing meaning is lifetime gifts, complicate valuation and reduction rules, and risk double-counting gifts that are already represented in `lifetimeGifts`.

### 12.2.1 Data ownership boundaries

- `lifetimeGifts[]` remains the authoritative list of actual inter vivos gifts/property transfers. Add only the optional gift-specific collation/reduction metadata needed by the statutory engine. Do not duplicate the gift amount as a second `collations[]` monetary record.
- `collations[]` stores non-gift advancements/expenses potentially relevant to collation under Sections 90–109, including the Section 97 expense categories. It is not a second gift register.
- `assets[]` remains the source of assets owned at death and their ownership/valuation/encumbrance facts.
- `debts[]` remains the source of enforceable debts.
- `beneficiaries[]` remains the beneficiary register. `representsChildId` is nested in a beneficiary record and points to a stable child record identifier; it is not a free-text name.
- Owelty, reduction totals, statutory shares and partition outputs are calculation results, not user-editable input records. Do not create root `oweltys` or `priorGifts` fields in this release.

### 12.2.2 Root-level declaration fields

Add these optional root fields to the Will data contract:

| Field | Type | Purpose |
|---|---|---|
| `collations` | array of collation-expense records | Declared non-gift advancements/expenses potentially relevant to collation |
| `hasNoCollationsDeclared` | boolean | Affirmative declaration that no such collation-expense records exist |

Rules:
- The affirmative `hasNoCollationsDeclared` control is a SmartWill product/completeness requirement; it is not represented as a statutory declaration prescribed verbatim by the Act. A missing declaration is not equivalent to `true`.
- `hasNoCollationsDeclared: true` is valid only when `collations` is absent or empty.
- A non-empty `collations` array and `hasNoCollationsDeclared: true` are contradictory and must be rejected as invalid input.
- A non-empty array requires `hasNoCollationsDeclared: false` or an explicit “records declared” state under the final UI contract; do not infer declaration from an empty default array.
- Missing/contradictory declarations produce `INCOMPLETE` or a validation error, never `INOFFICIOUS_BREACH`.

### 12.2.3 Collation-expense record contract

The following is the V7 proposed canonical shape. It must be validated server-side; client-supplied classification is not authoritative.

| Field | Type | Rule |
|---|---|---|
| `collationId` | non-empty stable string | Unique within the Will |
| `beneficiaryId` | non-empty stable string | Must resolve to the relevant child/beneficiary record |
| `entryType` | literal `EXPENSE_ADVANCEMENT` | This V7 array is for non-gift expense/advancement records only |
| `expenseCategory` | enum | `HIGHER_STUDIES`, `SETTLEMENT_IN_LIFE`, `PAYMENT_OF_DEBTS`, `ORDINARY_MAINTENANCE_EDUCATION`, `EXPENSE_FOR_PARENT`, `REMUNERATORY`, `PARENTAL_EMBEZZLEMENT_COMPENSATION`, `OTHER` |
| `amount` | finite positive number | INR amount; reject non-finite, zero where not meaningful, negative and numeric strings |
| `currency` | literal `INR` | No implicit foreign-currency conversion |
| `incurredDate` | valid ISO date | Do not infer missing dates |
| `description` | bounded string | Optional explanatory detail; sanitize at output boundary |
| `evidenceReference` | bounded string or approved evidence ID | Optional reference to uploaded evidence; never trust client-supplied verification status |
| `dispensationDeclared` | boolean or explicit unknown state | Records whether an express dispensation is claimed |
| `dispensationEvidenceReference` | optional evidence reference | Required when the user claims a written/documented dispensation, subject to evidence workflow |

Legal classification of an expense is derived from the declared facts and the Act; it is not accepted from a client-provided `isCollatable` or `classification` flag. `OTHER`, contradictory facts, missing dates/amounts, uncertain statutory category, or disputed evidence must yield `LEGAL_REVIEW_REQUIRED`/`INCOMPLETE` as appropriate.

Section 97 treatment must retain the statutory distinctions:
- Section 97(1): higher studies, settling children in life, and payment of their debts are potentially collatable.
- Section 97(2): ordinary maintenance/education expenses are excluded; the statutory dispensation qualification must be applied only within its legal conditions.
- Section 97(3): qualifying child expenditure for parents is deducted as specified by the Act.
- Section 97(5): retain the statutory exclusions, including remuneratory gifts and compensation for parental embezzlement.
- Do not collapse these categories into one generic “gift” or “expense” amount.

### 12.2.4 Lifetime-gift record contract

Keep actual gifts in `lifetimeGifts[]`. V7 requires the data model to distinguish, where applicable:
- donee/beneficiary stable ID;
- gift date;
- asset/property type;
- value at opening of inheritance for the statutory collation/Section 89 path;
- value at date of gift for the relevant reduction path;
- express exemption/dispensation evidence;
- whether the thing perished without fault of the donee, with evidence;
- alienation, mortgage/encumbrance and possession facts where Sections 100/119 are engaged.

Use the v5 canonical proposed names where already specified, and map every field end-to-end. Do not silently rename or reinterpret existing production fields. If one existing field is serving two different statutory valuation dates, introduce distinct fields and preserve the legacy field's documented meaning until a migration is approved.

## 12.3 Beneficiary representation and family structure

- Add `representsChildId` inside `beneficiaries[i]` for a grandchild who claims to represent a deceased child under Section 93.
- It must point to a stable ID for the represented deceased child in the canonical family-structure child roster. If the current family structure stores only a count or lacks stable child IDs, add a child roster within the existing Step 3 workflow; do not add a seventh step.
- Validate that the referenced child exists, is marked deceased where required, belongs to the relevant testator's descendant line, and is not represented twice in a way that duplicates the same branch share.
- Do not infer representation from a “grandchild” string alone.
- Replace substring relationship classification with explicit normalized relationship codes. `SON`, `DAUGHTER`, `GRANDCHILD_REPRESENTING_DECEASED_CHILD`, `SON_IN_LAW`, `DAUGHTER_IN_LAW`, and other relationships must remain distinct. In-law relationships must never be counted as descendants merely because their labels contain “son” or “daughter”.
- Preserve legacy relationship strings through a compatibility mapper; unknown/ambiguous labels return `LEGAL_REVIEW_REQUIRED`, not forced-heir classification.

## 12.4 Asset, encumbrance and reduction facts

Asset facts remain nested in `assets[]`, which is already a root field accepted by the API and included in the canonical snapshot. The implementation must add server-side validation for the new nested fields and must not assume that root allowlisting validates nested content.

For Sections 100, 117–120, the Web UI may collect, within existing Steps 2 and 3:
- whether the asset is indivisible without detriment;
- whether it is in the donee's possession;
- whether it has been alienated, including date and consideration where known;
- whether it is mortgaged or otherwise encumbered;
- the type, amount, date, creditor/holder and discharge/redemption status of each disclosed encumbrance;
- evidence references and valuation dates.

Do not use a single unqualified `encumbranceAmount` as the complete representation of multiple mortgages/liens. Use a structured `encumbrances[]` list if multiple rights may exist. Preserve unknown/unverified values as unknown; never default them to zero or “clear”.

The engine may calculate only statutory intermediate values whose valuation date and formula are established. Section 102 accrued interest, Section 118 retention outcome where “value of reduced gift” is not resolved, contested title, mortgage redemption amount, and judicial auction/partition outcomes remain `LEGAL_REVIEW_REQUIRED`.

## 12.5 Exact end-to-end field propagation requirements

### Root field allowlists

The following paired changes are mandatory when implementation is authorized:

| File / component | Required change | Reason |
|---|---|---|
| `api/evaluate-legal.js` → `EDITABLE_WILL_FIELDS` | Add `collations`, `hasNoCollationsDeclared` | Permit accepted Will data to survive `sanitizeWillData()` and Firestore writes |
| `functions/willSnapshotSerializer.cjs` → `SNAPSHOT_FIELDS` | Add `collations`, `hasNoCollationsDeclared` | Bind these fields into canonical snapshot hash |
| `api/evaluate-legal.js` → actual Will-data validation path | Validate root declaration consistency and every nested collation/gift/asset/beneficiary record | Root allowlisting is not nested validation |
| Firestore `wills/{willId}` create/update | Verify both fields survive initial create and `saveBeforeEvaluate` merge | Persist the canonical Will record |
| `users/{uid}/drafts/latest` mirror | Verify both fields survive draft mirroring | Prevent cloud-draft loss |
| `api/verify-download.js` | No business-rule bypass; verify recomputed hash binds collation fields | Prevent issuance against altered collation data |
| Web Step 2/3 form serialization | Emit canonical fields and affirmative declarations | Ensure user-entered data reaches server without adding a step |

**Important:** `api/_lib/validation/createOrderSchema.js` is the payment-order schema. Do not put Will-specific nested fields there as a substitute for validating `req.body.willData`.

### Canonical hash and schema-version compatibility

V7 chooses an additive optional-field approach:
- Existing records with neither `collations` nor `hasNoCollationsDeclared` must serialize byte-for-byte as they did before, preserving existing snapshot hashes.
- New records include the new fields in canonical JSON when present; changes to either field must change the hash.
- Do not automatically add empty arrays or default `false` values to legacy records, because doing so may change the canonical hash.
- Keep the current canonical snapshot schema version only if compatibility tests prove all existing V2 canonical outputs/hashes are unchanged when the new optional fields are absent.
- If the serializer contract requires a version bump, implement explicit dual-version verification: existing issuance tokens must continue to verify against the exact historical V2 canonicalization, while newly issued tokens use the new version. Do not simply change the default version and invalidate old issuance records.
- Before deployment, inspect for any pre-existing root `collations`/`hasNoCollationsDeclared` fields written by alternate clients or scripts. Plan fail-closed re-evaluation for affected records; do not silently rewrite historical Will data.

## 12.6 Required snapshot/persistence regression tests

Add focused tests to the existing serializer, API and verification suites. At minimum:

| Test ID | Scenario | Required assertion |
|---|---|---|
| V7-PERSIST-01 | New Will created with `collations` | Firestore Will record retains the full validated array |
| V7-PERSIST-02 | `saveBeforeEvaluate` update with changed `collations` | Root allowlist accepts and persists the update |
| V7-PERSIST-03 | Cloud draft mirror | `users/{uid}/drafts/latest` contains the same canonical collation data |
| V7-PERSIST-04 | Canonical hash with collation entry | `collations` is present in canonical JSON and hash changes when an entry changes |
| V7-PERSIST-05 | Affirmative no-collations declaration | `hasNoCollationsDeclared` is included in canonical JSON and hash |
| V7-PERSIST-06 | Legacy record with neither new field | Canonical string/hash remains byte-for-byte identical to the pre-V7 fixture |
| V7-PERSIST-07 | Download verification | A token bound to one collation record fails against a changed persisted collation record |
| V7-PERSIST-08 | Nested validation | Invalid amount, date, duplicate ID, unknown category, contradictory declaration or unresolved beneficiary reference is rejected or quarantined |
| V7-PERSIST-09 | Beneficiary representation | `representsChildId` survives persistence/hash and resolves to exactly one valid deceased-child record |
| V7-PERSIST-10 | Unknown client fields | Unapproved root fields remain stripped; no client-supplied server-controlled fields become editable |

These are additive implementation tests, not part of the 89 statutory master matrix. Do not renumber the existing Tests 11–14, 31, or 201–284.

## 12.7 Existing jurisdiction and personal-law engines — reuse, do not duplicate

Antigravity reports that `js/legal/goaJurisdiction.js` already contains `classifyGoaJurisdiction()` for Section 1(4)(a)–(g). V7 therefore requires:
- reuse the existing classifier after verifying its inputs, outputs and production callers;
- map its result into the current readiness/legal blocker path;
- test all statutory categories, incomplete facts, contradictory declarations and unknown categories;
- do not create a second competing Goa applicability classifier;
- keep the existing `personalLawRouter.js` as the integration point, but audit its routing against the current Goa Act, the Shariat Act and the fact-specific precedents before enabling an automatic Muslim-law conclusion.

**Legal correction to Antigravity report:** Its broad statement that *Jose Paulo Coutinho* and *Ashabi Khan* together establish a uniform rule for all Goan Muslims is not accepted as written.
- *Jose Paulo Coutinho v. Maria Luiza Valentina Pereira*, Civil Appeal 7378/2010, judgment dated 13 September 2019, (2019) 20 SCC 85, decided the applicable succession law for a Goan domicile's property situated outside Goa in India. It is not a direct ruling on every Muslim-person/Shariat-declaration scenario.
- *Ashabi Khan v. Pravin Khan*, Civil Revision Application 5/2006, Bombay High Court, Panaji Bench, 28 May 2006, addressed Muslim parties whose parents had lived and worked in Goa since Portuguese times; the court accepted the finding that the Shariat Act had not been extended to Goa and that the parties were governed by Goa family law on those facts. It predates the 2016 Goa Act and does not by itself resolve every present-day Section 1(4) category or every Shariat Act Section 3 declaration scenario.
- Accordingly, V7 retains `LEGAL_REVIEW_REQUIRED` for unresolved Muslim-law applicability. No blanket “all Goan Muslims” or “all non-Goan Muslims” routing rule is approved.

## 12.8 Work package plan — approved planning order, not coding authorization

The following sequence is the implementation baseline. Dependencies must be respected; each package ends with test evidence and review before the next package begins.

### WP 2.1A — Core P0 correctness and fail-closed behavior

**Scope:** Tests 261–264.
- Correct Section 89 order: assets at death + applicable lifetime gifts − debts; no premature clamp/early return.
- Separate Section 89 statutory base from estate-administration cash shortfall.
- Distinguish incomplete declarations/invalid inputs from inofficious breach.
- Validate allocation percentages and invalid gift valuations.
- Correct `legalBlockers.js` status/error mapping and blocker-specific messages; do not hardcode an asset-only message for every incomplete state.
- Preserve existing exports, enum values and caller contracts unless a separately approved compatibility change is documented.

**Exit gate:** targeted calculator tests, Gate 5 caller tests, readiness tests, PDF output regression and all legacy calculator fixtures pass.

### WP 2.1B — Collation, family representation and data-contract foundation

**Scope:** Tests 201–229, 265–272, 277–278, 280–284, plus V7-PERSIST-01 through V7-PERSIST-10.
- Implement the paired `collations`/`hasNoCollationsDeclared` allowlist change in `evaluate-legal.js` and `willSnapshotSerializer.cjs`.
- Add actual nested Will-data validation at every live ingress/write path.
- Preserve lifetime gifts as gift records; store non-gift Section 97 advancements/expenses in `collations`.
- Add Step 2 declarations and record capture; add Step 3 beneficiary/family structure and deceased-child representation within the existing six steps.
- Implement Section 93 branch representation and Sections 90–109 collation only where the rule is deterministically supported.
- Preserve Section 97 subsections, Section 98 fruits/profits, Section 99 valuation and Section 103 community/exclusive property distinctions.
- Add dynamic incomplete/review messages and PDF disclosure of unresolved legal items.
- Do not compute a final partition/owelty for Test 227 until its separate legal outcome gate is satisfied.

**Exit gate:** full persistence/hash tests; collation and representation statutory tests; legacy flat-family and legacy gift fixtures; API → Firestore → calculator → Gate 5 → PDF end-to-end tests.

### WP 2.1C — Reduction hierarchy, valuation and indivisible property

**Scope:** Tests 230–258, 273–274, 279.
- Implement Sections 111–116 reduction order, priority, chronological and same-day pro-rata rules, and distinct movable/immovable valuation dates.
- Implement only the supported portions of Sections 117–121; preserve the exact statutory 50% boundary.
- Section 102: show statutory 8% p.a. where relevant but do not compute accrued interest without legally established commencement/day-count/compounding.
- Section 118: do not auto-issue a retain/return conclusion while “value of the reduced gift” valuation semantics remain unresolved.
- Section 119: capture alienation/mortgage facts and display the statutory pathway; disputed title/amount remains review-required.
- Do not claim that a test passing an intermediate arithmetic checkpoint certifies judicial partition.

**Exit gate:** tests for order, pro-rata ties, date-specific valuation, exact 50% boundary, legacy reduction behavior and review-state propagation.

### WP 2.1D — Muslim succession and jurisdiction gating

**Scope:** Tests 259–260, 275–276, 282.
- Reuse `classifyGoaJurisdiction()` and `personalLawRouter.js` after source/caller verification.
- Validate the Section 1(4) facts and required declarations/elections.
- Validate the relevance and proof of any Shariat Act Section 3 declaration; do not assume a declaration automatically overrides the Goa Act.
- Keep ambiguous cases blocked for legal review.
- Do not encode a one-third rule or a blanket Muslim/Goa routing shortcut without a validated applicable-law rule.

**Exit gate:** every statutory applicability branch has a test; ambiguous/contradictory facts fail closed; no automatic legal conclusion is emitted where the source matrix is unresolved.

## 12.9 Protected files and authorization boundary

The five protected files remain:
1. `js/legal/inheritanceCalculator.js`
2. `js/legal/matrimonialRegime.js`
3. `js/legal/titleVerification.js`
4. `js/legal/readinessIndex.js`
5. `js/services/pdfGoaSection333.js`

Some planned packages necessarily require changes to protected files. Those edits are **not authorized by V7**. Before implementation, the owner must separately approve:
- the exact work package(s);
- the exact protected files to be temporarily opened for that package;
- the permitted test files and supporting files;
- whether Antigravity may edit and run the specified tests;
- the stopping point for review before the next package.

The Web UI remains six steps:
1. Personal
2. Assets
3. Beneficiaries
4. Allocation
5. Executor
6. Payment

New declarations/fields may be added within the existing steps only. No new step or reordered navigation. Android is fully excluded.

## 12.10 Test evidence and release gates

Antigravity's V6 report states:
- `tests/unit/legalEngine2_1.test.js`: 167/167 passed;
- standalone suite: 370/377 passed, with seven Firestore-emulator-dependent tests failing when the emulator is not running;
- full suite: 377/377 when run through the Firebase Firestore emulator.

V7 records these as **report-reported results**, not independent V7 test evidence. Before any implementation package is accepted:
1. Record exact branch, commit SHA and clean working tree.
2. Run package-specific tests and preserve command/output/exit code.
3. Run the complete Web test suite with the documented Firestore emulator setup.
4. Run API, snapshot-hash, persistence and download-verification regressions.
5. Verify 0-diff on protected files not explicitly opened for the current package.
6. Run `git diff --check`, inspect the complete diff and check for unintended files.
7. Obtain adversarial review of the full diff and execution evidence.
8. Stop for owner review before commit, push, merge or deployment.

No test result may be reported as passing unless the exact command has actually completed successfully in the target repository.

## 12.11 V7 final decision and current status

- V7 is the consolidated implementation specification for Stage 2.
- The selected collation architecture is a dedicated root `collations` array for non-gift advancements/expenses, paired with `hasNoCollationsDeclared`.
- Both fields must be accepted by `api/evaluate-legal.js` and included by `functions/willSnapshotSerializer.cjs`; this preserves Firestore record propagation and cryptographic hash binding.
- `createOrderSchema.js` is not the Will-data validator.
- Existing `lifetimeGifts`, `assets`, `beneficiaries` and `familyStructure` remain their own data domains.
- All 89 statutory master tests remain preserved; V7 adds ten persistence/hash tests outside that count.
- Legal uncertainties remain quarantined exactly as stated in V6.
- Option B remains the approved planning scope; V7 is not implementation approval.
- No repository code was changed, no tests were executed by ChatGPT, and no commits, pushes, merges or deployments were performed while preparing V7.

**Current state: STRICT 0-DIFF CODE FREEZE — STAGE 2 IMPLEMENTATION NOT AUTHORIZED.**
