# SmartWill India --- Stage 2 Statutory Requirements & Master Test Matrix (v4)

**Document Version:** 4.0.0 (Independent statutory reconciliation and
acceptance matrix)\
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
**Status:** READ-ONLY REQUIREMENTS BASELINE --- IMPLEMENTATION NOT
APPROVED; SOURCE FREEZE MAINTAINED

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

  ----------------------------------------------------------------------------------------------------------------
  Test ID           Category          Governing Legal   Brief Scenario & Exact Assertions
                                      Section           
  ----------------- ----------------- ----------------- ----------------------------------------------------------
  **Test 11**       Benchmark         Goa Act 23/2016,  Base adds gifts; perished property excluded.
  *(Reserved)*                        Sec 89(1)/(2)     

  **Test 12**       Benchmark         Goa Act 35/2023,  Omitted forced heir identified from `familyStructure`.
  *(Reserved)*                        Sec 83            

  **Test 13**       Benchmark         Goa Act 35/2023,  Ascendants other than parents receive 1/3rd legitime.
  *(Reserved)*                        Sec 83(d)         

  **Test 14**       Benchmark         Goa Act 23/2016,  Estate insufficiency engineering check: debts exceed
  *(Reserved)*                        Sec 45 & 46       assets; fatal blocker emitted.

  **Test 31**       Benchmark         Goa Act 23/2016,  Priority: legacies reduced first pro-rata; gifts in
  *(Reserved)*                        Sec 111--113      reverse chronological order.

  **Test 201**      Collation         Goa Act 23/2016,  Advancement to descendant imputed towards individual
                                      Sec 90            legitime share.

  **Test 202**      Collation         Goa Act 23/2016,  Equalization of descendant legitime shares across advanced
                                      Sec 90            and non-advanced children.

  **Test 203**      Collation         Goa Act 23/2016,  Express exemption from collation in gift deed/will imputed
                                      Sec 91            against disposable quota.

  **Test 204**      Collation         Goa Act 23/2016,  Presumption of advancement: gift to child treated as
                                      Sec 92            advancement by default.

  **Test 205**      Collation         Goa Act 23/2016,  Grandchild inheriting by representation must collate
                                      Sec 93            parent's advancement.

  **Test 206**      Collation         Goa Act 23/2016,  Gift from grandfather to grandson not collatable in
                                      Sec 94            father's succession.

  **Test 207**      Collation         Goa Act 23/2016,  Ascendant inheriting from descendant does not collate
                                      Sec 95            gifts received from descendant.

  **Test 208**      Collation         Goa Act 23/2016,  Gift to spouse of child not collatable; joint gift
                                      Sec 96            collated 50% by child.

  **Test 209**      Collation         Goa Act 23/2016,  Higher studies, professional establishment, or debt
                                      Sec 97(1)         payments are collatable.

  **Test 210**      Collation         Goa Act 23/2016,  Ordinary expenses which parents are bound to incur
                                      Sec 97(2)         excluded; do not hard-code an exhaustive category list not
                                                        found in the statutory wording.

  **Test 211**      Collation         Goa Act 23/2016,  Parental dispensation of 97(1) expenses valid up to
                                      Sec 97(2)         disposable portion.

  **Test 212**      Collation         Goa Act 23/2016,  Money child spent for parents or gave without gift
                                      Sec 97(3)         deducted from collation amount.

  **Test 213**      Collation         Goa Act 23/2016,  Settling-in-life, debt-payment, and improvements adjusted
                                      Sec 97(4)         for purchasing power changes.

  **Test 214**      Collation         Goa Act 23/2016,  Sums spent on maintenance, remuneratory gifts, and
                                      Sec 97(5)         parental embezzlement excluded.

  **Test 215**      Collation         Goa Act 23/2016,  Fruits and profits of collated assets due only from date
                                      Sec 98            of opening of succession.

  **Test 216**      Collation         Goa Act 23/2016,  Collation valuation: immovables and movables valued at
                                      Sec 99(1)         opening of succession.

  **Test 217**      Collation         Goa Act 23/2016,  Assessed value of donee improvements deducted from opening
                                      Sec 99(2)         value.

  **Test 218**      Collation         Goa Act 23/2016,  Donee negligent deterioration cannot be deducted; valued
                                      Sec 99(3)         in sound state.

  **Test 219**      Collation         Goa Act 23/2016,  Alienated securities valued at
                                      Sec 99(4)         $\max(\text{AlienationValue}, \text{OpeningValue})$.

  **Test 220**      Collation         Goa Act 23/2016,  Gift exceeding share: excess returned in kind; donee
                                      Sec 100           chooses properties to retain.

  **Test 221**      Collation         Goa Act 23/2016,  Physically indivisible property exceeding share governed
                                      Sec 100           by indivisible rules.

  **Test 222**      Collation         Goa Act 23/2016,  Monetary updating of cash collation payments via official
                                      Sec 101           inflation index.

  **Test 223**      Collation         Goa Act 23/2016,  Family arrangement: married couple gift with written
                                      Sec 102           consent of all forced heirs.

  **Test 224**      Collation         Goa Act 23/2016,  Unpaid owelty carries 8% per annum; do not hard-code
                                      Sec 102           accrual commencement/day-count convention without
                                                        counsel-approved interpretation.

  **Test 225**      Collation         Goa Act 23/2016,  Community gift: only the deceased spouse's respective half
                                      Sec 103           is collated at that spouse's death; second half is
                                                        collated on the other spouse's death.

  **Test 226**      Collation         Goa Act 23/2016,  Same-nature/same-kind assets used as far as possible; test
                                      Sec 104           movable fair-value compensation and immovable cash
                                                        compensation where same-kind allocation is not possible.
                                                        Public auction is tested separately in Test 270.

  **Test 227**      Collation         Goa Act 23/2016,  Excess advancement is imputed to the disposable portion;
                                      Sec 105 and       any remaining impairment is reduced under the statutory
                                      Sections 110--114 reduction order. Use a mathematically reconciled scenario;
                                                        final partition/owelty must not be inferred from Section
                                                        105 arithmetic alone.

  **Test 228**      Collation         Goa Act 23/2016,  Multiple donees: reduced chronologically under Sec 113/114
                                      Sec 106           if disposable quota short.

  **Test 229**      Collation         Goa Act 23/2016,  Disputed collation requires security (Sec 107); collation
                                      Sec 107--109      is charge in rem (Sec 109).

  **Test 230**      Valuation         Goa Act 23/2016,  Section 89 base values gifted assets at date of opening of
                                      Sec 89(2)         succession.

  **Test 231**      Valuation         Goa Act 23/2016,  Gifted thing perished without donee fault: exclude only
                                      Sec 89(2)         for computation of the legitime as the provision directs;
                                                        preserve historical gift data and test the statutory
                                                        "unless otherwise provided" qualification.

  **Test 232**      Valuation         Goa Act 23/2016,  Movable gift reduction computed on value at time gift was
                                      Sec 115           made.

  **Test 233**      Valuation         Goa Act 23/2016,  Immovable gift reduction valued on the date reduction is
                                      Sec 116(2)        made.

  **Test 234**      Valuation         Goa Act 23/2016,  Immovable reduction excludes donee improvements and adds
                                      Sec 116(2)        attributable deterioration.

  **Test 235**      Valuation         Goa Act 23/2016,  Special classes: livestock at delivery; consumable
                                      Sec 99(4)         wear-and-tear valuation.

  **Test 236**      Valuation         Goa Act 23/2016,  Naked Sec 91 exemption boolean without deed citation fails
                                      Anti-Bypass       closed.

  **Test 237**      Reduction         Goa Act 23/2016,  Dedicated Section 110 inofficious disposition threshold
                                      Sec 110           breach assertion.

  **Test 238**      Reduction         Goa Act 23/2016,  Default pro-rata reduction of legacies without distinction
                                      Sec 111 & 112     between legatees.

  **Test 239**      Reduction         Goa Act 23/2016,  Express priority clause in Will respected: lower-priority
                                      Sec 112           reduced first.

  **Test 240**      Reduction         Goa Act 23/2016,  Express exemption clause protects specific legacy from
                                      Sec 112           reduction.

  **Test 241**      Reduction         Goa Act 23/2016,  Exemption boundary: gifts reduced before exempt legacy is
                                      Sec 112           touched.

  **Test 242**      Reduction         Goa Act 23/2016,  Naked preference boolean without Will clause reference
                                      Sec 112           fails closed.

  **Test 243**      Reduction         Goa Act 23/2016,  Reverse chronological reduction of gifts: most recent gift
                                      Sec 113           reduced first.

  **Test 244**      Reduction         Goa Act 23/2016,  Same date or same deed gifts reduced pro-rata within
                                      Sec 114           tranche.

  **Test 245**      Reduction         Goa Act 23/2016,  Engineering multi-date deed grouping logs audit trail;
                                      Safeguard         circular reference review.

  **Test 246**      Reduction         Goa Act 23/2016,  Branch 1 (Reduction $> 50.00\%$): Donee has remainder in
                                      Sec 117           cash; forced heir takes property.

  **Test 247**      Reduction         Goa Act 23/2016,  Branch 2 Boundary ($== 50.00\%$): Donee retains property;
                                      Sec 117           returns reduction in cash.

  **Test 248**      Reduction         Goa Act 23/2016,  Branch 2 ($< 50.00\%$): Donee retains property; returns
                                      Sec 117           reduction in cash.

  **Test 249**      Reduction         Goa Act 23/2016,  Co-heir retention condition satisfied
                                      Sec 118           ($\text{Val} \le \text{Legitime} + \text{ReducedGift}$).

  **Test 250**      Reduction         Goa Act 23/2016,  Co-heir retention condition failed: property returns to
                                      Sec 118           mass for partition.

  **Test 251**      Reduction         Goa Act 23/2016,  Sensitivity comparison: unreduced vs reduced gift value
                                      Sec 118           produce distinct outcomes.

  **Test 252**      Compensation      Goa Act 23/2016,  Immovable not in donee's possession: compensation based on
                                      Sec 119           value at opening.

  **Test 253**      Compensation      Goa Act 23/2016,  Mortgaged immovable: redemption sum and legal expenses
                                      Sec 119           recoverable from donee.

  **Test 254**      Transferee        Goa Act 23/2016,  Insolvent donee of movables: transferee liable for value
                                      Sec 120           at acquisition.

  **Test 255**      Transferee        Goa Act 23/2016,  Prescribed transferee claim extinguished under statutory
                                      Sec 120           limitation.

  **Test 256**      Fruits            Goa Act 23/2016,  General donee liable for fruits from date of demand.
                                      Sec 121           

  **Test 257**      Fruits            Goa Act 23/2016,  Co-heir donee liable for fruits from date of donor's
                                      Sec 121           death.

  **Test 258**      Preferential      Goa Act 23/2016,  Dedicated Sec 108: Non-partitionable preferentially
                                      Sec 108           devolving assets and options.

  **Test 259**      Muslim Law        Shariat Act 1937, Muslim estate base calculated after funeral expenses and
                                      Sec 2 & 3         enforceable debts.

  **Test 260**      Muslim Law        Shariat Act 1937  Sunni Will: bequest to heir inoperative without post-death
                                      / Mulla Sec 117   consent of all heirs.
  ----------------------------------------------------------------------------------------------------------------

$$\text{v4 Total} = 5 \text{ (Reserved Benchmarks)} + 72 \text{ (Proposed Tests 201–272)} = \mathbf{77 \text{ Entries}}$$

------------------------------------------------------------------------

## 9A. v4 Additional Acceptance Tests (Tests 261--272)

These tests supplement, and do not replace, the 65 v3 entries. Tests
261--272 are proposed acceptance tests and have not been implemented or
executed. Illustrative inputs must be mapped to the actual production
schema before coding.

  -------------------------------------------------------------------------------
  Test ID           Category          Governing         Scenario and required
                                      provision /       assertions
                                      control           
  ----------------- ----------------- ----------------- -------------------------
  **Test 261**      P0 Calculation    Section 89(1)     Assets at death ₹5L,
                    Integrity                           lifetime gifts ₹10L,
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

  **Test 262**      P0 Input          Engineering       Missing debt/gift
                    Completeness      safeguard         declaration produces an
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

  **Test 263**      P0 Allocation     Engineering       Allocation percentages
                    Integrity         safeguard         over 100%, negative,
                                                        non-finite or malformed
                                                        are rejected or marked
                                                        incomplete. Do not count
                                                        150% of an asset as a
                                                        valid bequest. Define
                                                        whether partial
                                                        allocations are allowed
                                                        and report unallocated
                                                        balance explicitly.

  **Test 264**      P0 Gift Valuation Sections 89, 99,  Invalid/missing gift
                    Integrity         115--116;         valuation is not silently
                                      engineering       skipped or treated as
                                      safeguard         zero. Return an
                                                        incomplete/review result
                                                        with gift identifier and
                                                        required valuation field.

  **Test 265**      Relationship      Section 96        `daughter-in-law` and
                    Classification                      `son-in-law` are not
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

  **Test 266**      Representation    Sections 63--71   Two predeceased children
                                      and 93            each represented by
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

  **Test 267**      Representation    Sections 93--94   Test (a) grandchildren
                    Boundary                            representing a deceased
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

  **Test 268**      Community /       Section 103(1)    Separate community assets
                    Exclusive Assets                    gifted by both spouses
                                                        from exclusive assets
                                                        gifted by only one
                                                        spouse. On each spouse's
                                                        death, collate only the
                                                        legally attributable
                                                        share/assets of that
                                                        deceased donor.

  **Test 269**      Successive /      Section           Test successive deaths
                    Joint Partition   103(2)--(3)       with second-partition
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

  **Test 270**      Co-heir Payment   Section           If same-nature immovables
                    Mechanics         104(1)--(2)       cannot fill co-heirs'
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

  **Test 271**      Disputed          Section 107       If dispute cannot be
                    Collation                           decided in inventory,
                                                        inventory proceeding
                                                        continues; person bound
                                                        to collate furnishes
                                                        security over gifted
                                                        properties pending
                                                        competent-court decision.
                                                        Assert no automatic stay
                                                        and no unsupported
                                                        custody remedy.

  **Test 272**      Exemption by      Section 91 read   Legally effective
                    Renunciation      with Sections     renunciation of
                                      21--41            inheritance is recognised
                                                        as a statutory basis for
                                                        exemption from collation;
                                                        gift remains subject to
                                                        reduction if inofficious.
                                                        Verify form/effect of
                                                        renunciation and preserve
                                                        evidence; a bare user
                                                        Boolean is insufficient.
  -------------------------------------------------------------------------------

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
