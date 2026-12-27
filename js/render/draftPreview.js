
export function formatIndianDob(dobStr) {
  if (!dobStr) return 'DD/MM/YYYY';
  const trimmed = String(dobStr).trim();
  if (trimmed.includes('-')) {
    const parts = trimmed.split('-');
    if (parts.length === 3 && parts[0].length === 4) {
      // ISO YYYY-MM-DD -> DD/MM/YYYY
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
  }
  return trimmed;
}

/* Draft Will Document Preview Service & Modal Controller for SmartWill India
 * Renders authentic formatted legal drafts in English, Telugu, and Hindi under Indian Succession Act 1925
 */
import { getState, updateState } from '../state/store.js';
import { escapeHTML } from '../utils/sanitizer.js';
import { buildCleanAddress } from '../utils/formatters.js';
import { currentLang, t } from '../i18n/index.js';
import { showToast } from '../ui/toast.js';
import { WizardController } from '../wizard/controller.js';
import { trackDraftPreviewOpened } from '../services/analytics.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';
import { detectGoaDamanDiuSignals, isProductionRoiHost } from '../legal/roiSelfDeclaration.js';

export let activeDraftLang = 'en';

function buildExecutorKycLine(name, relation, father, age, address, fallbackRelation, labels) {
  const relText = relation || fallbackRelation;
  const parts = [`${name}${relText ? ` (${relText})` : ''}`];
  if (father) parts.push(`${labels.parentPrefix} ${father}`);
  if (age) parts.push(`${labels.agePrefix} ${age} ${labels.ageSuffix}`.trim());
  if (address) parts.push(`${labels.addressPrefix} ${address}`);
  return parts.join(', ');
}

/**
 * Validates an allocation row array against named beneficiaries and returns
 * ordered normalized items only when positive shares sum to 100% (±0.01).
 */
function validateAllocationRows(rows, beneficiaries) {
  const namedBens = Array.isArray(beneficiaries)
    ? beneficiaries.filter(b => b && b.name && String(b.name).trim())
    : [];
  if (namedBens.length === 0 || !Array.isArray(rows) || rows.length === 0) return null;

  const benById = new Map();
  const benOrderById = new Map();
  namedBens.forEach((b, index) => {
    if (b.id !== undefined && b.id !== null && String(b.id) !== '') {
      const key = String(b.id);
      benById.set(key, b);
      benOrderById.set(key, index);
    }
  });

  const seen = new Set();
  const items = [];
  let total = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') return null;
    const benId = String(row.beneficiaryId ?? '');
    const ben = benById.get(benId);
    const pct = Number(row.percentage);
    if (!ben || seen.has(benId) || !Number.isFinite(pct) || pct <= 0 || pct > 100) {
      return null;
    }
    seen.add(benId);
    total += pct;
    items.push({ beneficiary: ben, percentage: pct });
  }
  if (Math.abs(total - 100) > 0.01) return null;
  items.sort((a, b) => (benOrderById.get(String(a.beneficiary.id)) ?? 0) - (benOrderById.get(String(b.beneficiary.id)) ?? 0));
  return items;
}

/**
 * Resolves explicit residuary allocations strictly from `willData.residuary.allocations`.
 * Returns null whenever no valid explicit 100% residuary instruction exists so the
 * preview never infers equal shares or sole-beneficiary devolution.
 */
function resolveExplicitResiduaryAllocations(residuary, beneficiaries) {
  if (!residuary || !Array.isArray(residuary.allocations)) return null;
  const items = validateAllocationRows(residuary.allocations, beneficiaries);
  return items ? { source: 'RESIDUARY', items } : null;
}

/**
 * Resolves an unambiguous securities distribution ratio strictly from asset-level
 * securities holdings. Never falls back to residuary allocations or guesses splits.
 */
function resolveSecuritiesDistributionRatio(assets, beneficiaries) {
  const securitiesRegex = /\b(demat|share|shares|stock|stocks|equity|equities|mutual\s*fund|bond|debenture|securities|etf|nsdl|cdsl)\b/i;
  const securitiesAssets = (Array.isArray(assets) ? assets : []).filter(a => {
    const typeText = String(a?.type || '');
    const descText = String(a?.desc || '');
    return securitiesRegex.test(typeText) || securitiesRegex.test(descText);
  });
  if (securitiesAssets.length === 0) return null;

  const firstItems = validateAllocationRows(securitiesAssets[0]?.allocations, beneficiaries);
  if (!firstItems) return null;

  const sigOf = (items) => items
    .map(item => `${String(item.beneficiary.id)}:${item.percentage}`)
    .sort()
    .join('|');
  const firstSig = sigOf(firstItems);

  for (let i = 1; i < securitiesAssets.length; i += 1) {
    const nextItems = validateAllocationRows(securitiesAssets[i]?.allocations, beneficiaries);
    if (!nextItems || sigOf(nextItems) !== firstSig) return null;
  }

  return {
    items: firstItems,
    ratioStr: firstItems.map(item => item.percentage).join(':')
  };
}

function hasGoaOrDamanIndicators(p = {}, fullWill = null) {
  return detectGoaDamanDiuSignals(p, fullWill).detected || Boolean(
    p.parentsPortugueseRegime !== undefined ||
    p.parentsCivilCode1867 !== undefined ||
    p.parentsRestOfIndiaGoverned !== undefined
  );
}

function resolveExplicitTrustees(trusteeData) {
  if (!trusteeData || typeof trusteeData !== 'object' || Array.isArray(trusteeData)) {
    return { primary: '', alternate: '' };
  }
  const isPlaceholder = (val) => !val || /^(nominated\s+trustee|testamentary\s+trustee|appointed\s+trustee|guardian|executor|tbd|n\/a|na|none|null|undefined|test|sample|dummy)$/i.test(val);
  const pickNonEmpty = (...vals) => {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  const rawPrimary = pickNonEmpty(trusteeData.primaryName, trusteeData.primary, trusteeData.name);
  const rawAlternate = pickNonEmpty(trusteeData.alternateName, trusteeData.alternate);
  return {
    primary: isPlaceholder(rawPrimary) ? '' : escapeHTML(rawPrimary),
    alternate: isPlaceholder(rawAlternate) ? '' : escapeHTML(rawAlternate)
  };
}

function renderGoaDisabledPreviewNotice(jur, lang, safeFullName) {
  const isUndetermined = jur?.status === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
  const clauseText = escapeHTML(jur?.statutoryClause || 'Goa Act 23 of 2016 (Section 1(4))');
  const regionalBanner = renderDeferredRegionalBanner(lang);
  const localizedHeading = isUndetermined
    ? (lang === 'te'
      ? 'గోవా న్యాయపరిధి ధృవీకరణ అవసరం — ప్రివ్యూ నిలిపివేయబడింది'
      : lang === 'hi'
        ? 'गोवा क्षेत्राधिकार सत्यापन आवश्यक — पूर्वावलोकन अक्षम'
        : 'GOA JURISDICTION VERIFICATION REQUIRED — PREVIEW DISABLED')
    : (lang === 'te'
      ? 'గోవా వారసత్వ చట్టం ప్రివ్యూ పరిమితి గమనిక (Preview Disabled)'
      : lang === 'hi'
        ? 'गोवा उत्तराधिकार अधिनियम पूर्वावलोकन सीमा सूचना (Preview Disabled)'
        : 'GOA STATUTORY WILL PREVIEW NOT YET AVAILABLE');
  const localizedDetail = isUndetermined
    ? (lang === 'te'
      ? 'గోవా చిరునామా లేదా సూచికలు గుర్తించబడినప్పటికీ వర్తించే చట్టం ఇంకా ధృవీకరించబడలేదు. ధృవీకరించబడని భారతీయ వారసత్వ చట్టం 1925 నమూనాను చూపకుండా ఉండేందుకు ప్రివ్యూ నిలిపివేయబడింది. తుది విల్ రూపకల్పన న్యాయపరిధి ధృవీకరణ పూర్తయ్యే వరకు నిలిపివేయబడుతుంది.'
      : lang === 'hi'
        ? 'गोवा पता या संकेतक पाए गए हैं, किंतु लागू उत्तराधिकार कानून अभी सत्यापित नहीं है। असत्यापित भारतीय उत्तराधिकार अधिनियम 1925 का प्रारूप न दिखाने के लिए पूर्वावलोकन अक्षम किया गया है। क्षेत्राधिकार सत्यापन पूर्ण होने तक अंतिम वसीयत निर्माण अवरुद्ध रहेगा।'
        : 'Goa address or statutory indicators were detected, and the governing succession regime has not yet been authoritatively verified. Client-side non-Goa Will preview is disabled so an unverified Indian Succession Act, 1925 draft is not displayed; Final Will generation remains blocked until jurisdiction verification completes.')
    : (lang === 'te'
      ? 'భారతీయ వారసత్వ చట్టం 1925 నమూనా ప్రివ్యూ గోవా ఎస్టేట్‌లకు నిలిపివేయబడింది, తద్వారా తప్పనిసరి లెజిటైమ్, కొలేషన్ లేదా వైవాహిక ఆస్తి నియమాలపై తప్పుదోవ పట్టించే సమాచారం కనిపించదు. వర్తించే పత్రం మరియు అమలు అవసరాలు అధికారిక న్యాయ మూల్యాంకనం మరియు చట్టబద్ధమైన ధృవీకరణకు లోబడి ఉంటాయి.'
      : lang === 'hi'
        ? 'भारतीय उत्तराधिकार अधिनियम 1925 का प्रारूप पूर्वावलोकन गोवा संपत्तियों के लिए अक्षम किया गया है ताकि वैधानिक लेजिटाइम, कोलेशन या वैधानिक नियमों के बारे में कोई भ्रामक जानकारी न दिखे। लागू दस्तावेज़ और निष्पादन आवश्यकताएँ आधिकारिक विधिक मूल्यांकन और सत्यापन के अधीन हैं।'
        : 'The client-side Indian Succession Act, 1925 draft preview is disabled for Goa estates so it cannot misrepresent forced legitime, collation, matrimonial community-property rules, or Goa statutory requirements. The applicable instrument and execution requirements remain subject to authoritative legal evaluation and verification.');
  const advisoryBanner = isUndetermined
    ? `
      <div class="statutory-advisory-banner" style="background: #fef2f2; border: 1.5px solid #dc2626; color: #991b1b; padding: 12pt 14pt; border-radius: 6px; margin-bottom: 12pt; font-size: 9pt; line-height: 1.55;">
        <strong>STATUTORY ADVISORY &mdash; JURISDICTION VERIFICATION REQUIRED (PREVIEW DISABLED):</strong> Goa address or indicators detected. Under <em>Jose Paulo Coutinho v. Maria Luiza Valentina Pereira</em> (2019 20 SCC 85), official statutory evidence verification is mandatory to establish whether Goa Act 23 of 2016 or the Indian Succession Act, 1925 governs. Non-Goa draft preview is suppressed until verification; Final Will generation remains blocked until verified.
      </div>`
    : `
      <div class="statutory-advisory-banner" style="background: #fffbeb; border: 1.5px solid #d97706; color: #92400e; padding: 12pt 14pt; border-radius: 6px; margin-bottom: 12pt; font-size: 9pt; line-height: 1.55;">
        <strong>GOA STATUTORY REGIME NOTICE (Goa Act 23 of 2016):</strong> Indicators under the Goa Succession, Special Notaries and Inventory Proceeding Act, 2012 (${clauseText}) were detected. Client-side preview is disabled; whether a Section 333 Open Will deed or another statutory instrument applies, along with forced legitime, collation, matrimonial-regime, and execution requirements, remain subject to authoritative legal evaluation and verification.
      </div>`;
  const testatorLine = safeFullName ? `<p style="margin: 6pt 0 0 0;"><strong>Testator:</strong> ${safeFullName}</p>` : '';

  return `
    ${regionalBanner}
    <div class="legal-paper-preview goa-preview-disabled">
      ${advisoryBanner}
      <div class="goa-preview-limitation-notice" style="background: #f8fafc; border: 1px solid #cbd5e1; color: #1e293b; padding: 14pt; border-radius: 6px; font-size: 9.2pt; line-height: 1.6;">
        <h3 style="margin: 0 0 6pt 0; font-size: 11pt; color: ${isUndetermined ? '#991b1b' : '#92400e'};">${localizedHeading}</h3>
        <p style="margin: 0;">${localizedDetail}</p>
        ${testatorLine}
      </div>
    </div>
  `;
}

function renderDeferredRegionalBanner(lang) {
  if (lang === 'te') {
    return `
      <div class="statutory-advisory-banner regional-pdf-deferred-banner" style="background: #fff7ed; border: 1.5px solid #ea580c; color: #9a3412; padding: 9pt 12pt; border-radius: 6px; margin-bottom: 12pt; font-size: 8.5pt; line-height: 1.5;">
        <strong>PREVIEW ONLY &mdash; TELUGU PDF GENERATION DEFERRED (సమీక్ష ప్రివ్యూ మాత్రమే):</strong> Official paid PDF generation in Telugu is currently unavailable and temporarily deferred. Step 6 downloads are currently enabled in <strong>Legal English</strong> only.
      </div>
    `;
  }
  if (lang === 'hi') {
    return `
      <div class="statutory-advisory-banner regional-pdf-deferred-banner" style="background: #fff7ed; border: 1.5px solid #ea580c; color: #9a3412; padding: 9pt 12pt; border-radius: 6px; margin-bottom: 12pt; font-size: 8.5pt; line-height: 1.5;">
        <strong>PREVIEW ONLY &mdash; HINDI PDF GENERATION DEFERRED (केवल समीक्षा पूर्वावलोकन):</strong> Official paid PDF generation in Hindi is currently unavailable and temporarily deferred. Step 6 downloads are currently enabled in <strong>Legal English</strong> only.
      </div>
    `;
  }
  return '';
}

/**
 * Generates the complete legal draft HTML based on requested language and current state
 */
export function renderDraftContent(willData, lang = 'en') {
  const safeWillData = (willData && typeof willData === 'object') ? willData : {};
  const p = safeWillData.personal || {};
  const fullAddress = buildCleanAddress(p);
  const safeFullName = escapeHTML(p.fullName || '').trim();
  const idStr = (p.govtIdType && p.govtIdDigits) ? `${escapeHTML(p.govtIdType)} Ending in XXXX-${escapeHTML(p.govtIdDigits)}` : '';
  const execName = escapeHTML((safeWillData.executor && safeWillData.executor.name) || '').trim();
  const execRel = escapeHTML((safeWillData.executor && safeWillData.executor.relation) || '').trim();
  const execFather = escapeHTML((safeWillData.executor && safeWillData.executor.fatherName) || '').trim();
  const execAddress = escapeHTML((safeWillData.executor && safeWillData.executor.address) || '').trim();
  const execAge = escapeHTML(String((safeWillData.executor && safeWillData.executor.age) || '')).trim();

  const altExecName = escapeHTML((safeWillData.executor && safeWillData.executor.alternateName) || '').trim();
  const altExecRel = escapeHTML((safeWillData.executor && safeWillData.executor.alternateRelation) || '').trim();
  const altExecFather = escapeHTML((safeWillData.executor && safeWillData.executor.altFatherName) || '').trim();
  const altExecAddress = escapeHTML((safeWillData.executor && safeWillData.executor.altAddress) || '').trim();
  const altExecAge = escapeHTML(String((safeWillData.executor && safeWillData.executor.altAge) || '')).trim();

  const execDetails = {
    father: execFather,
    address: execAddress,
    age: execAge,
    altFather: altExecFather,
    altAddress: altExecAddress,
    altAge: altExecAge
  };

  const assets = Array.isArray(safeWillData.assets) ? safeWillData.assets : [];
  const beneficiaries = Array.isArray(safeWillData.beneficiaries) ? safeWillData.beneficiaries : [];
  const residuary = (safeWillData.residuary && typeof safeWillData.residuary === 'object') ? safeWillData.residuary : null;
  const trustees = resolveExplicitTrustees(safeWillData.trustees || safeWillData.trustee);
  const now = new Date();
  const currentDate = now.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });

  // Statutory Jurisdiction Awareness (Jose Paulo Coutinho v. Maria Luiza Valentina Pereira, 2019 20 SCC 85)
  const serverEval = safeWillData?.legalEvaluation;
  const allowRoiDeclPreview = serverEval && typeof serverEval.roiSelfDeclarationEnabled === 'boolean'
    ? serverEval.roiSelfDeclarationEnabled
    : !isProductionRoiHost();
  const serverCtx = p.authenticatedServerContext || safeWillData.authenticatedServerContext || null;
  const jur = classifyGoaJurisdiction(p, allowRoiDeclPreview
    ? { ...(serverCtx || {}), allowRoiSelfDeclaration: true, fullWillData: safeWillData, requireServerStamp: false }
    : serverCtx);
  const goaIndicated = hasGoaOrDamanIndicators(p, safeWillData);
  const legalEvalStatus = serverEval?.jurisdiction?.status || null;
  if (
    jur.status === JURISDICTION_STATUS.GOA_APPLICABLE ||
    jur.status === JURISDICTION_STATUS.GOA_ACT_APPLICABLE ||
    legalEvalStatus === JURISDICTION_STATUS.GOA_APPLICABLE ||
    legalEvalStatus === JURISDICTION_STATUS.GOA_ACT_APPLICABLE ||
    (jur.status === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED && (
      goaIndicated ||
      legalEvalStatus === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED ||
      Boolean(p.roiSelfDeclaration)
    ))
  ) {
    return renderGoaDisabledPreviewNotice(jur, lang, safeFullName);
  }

  const regionalBanner = renderDeferredRegionalBanner(lang);

  const witnesses = Array.isArray(safeWillData.witnesses) ? safeWillData.witnesses : [];
  let draftHtml = '';
  if (lang === 'te') {
    draftHtml = renderTeluguDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, residuary, currentDate, execDetails, trustees, witnesses);
  } else if (lang === 'hi') {
    draftHtml = renderHindiDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, residuary, currentDate, execDetails, trustees, witnesses);
  } else {
    draftHtml = renderEnglishDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, residuary, currentDate, execDetails, trustees, witnesses);
  }

  return regionalBanner + draftHtml;
}

/**
 * 🇬🇧 English Legal Draft Template (Indian Succession Act, 1925)
 */
function renderEnglishDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, residuary, currentDate, execDetails = {}, trustees = {}, witnesses = []) {
  const executionPlace = escapeHTML((p.willExecutionPlace || p.executionPlace || p.addressCity || '').trim()) || '[Place Not Specified]';

  // Dynamic Family & Beneficiary Analysis
  const spouse = beneficiaries.find(b => b && b.relation && b.relation.toLowerCase().includes('spouse'));
  const spouseName = spouse ? escapeHTML(spouse.name).trim() : '';
  const spouseRel = spouse ? escapeHTML(spouse.relation).trim() : 'Spouse';

  const children = beneficiaries.filter(b => b && b.relation && (
    b.relation.toLowerCase().includes('son') ||
    b.relation.toLowerCase().includes('daughter') ||
    b.relation.toLowerCase().includes('child')
  ));
  const childrenNames = children.map(c => escapeHTML(c.name).trim()).filter(Boolean);
  const childrenListStr = childrenNames.length > 1
    ? `${childrenNames.slice(0, -1).join(', ')} and ${childrenNames[childrenNames.length - 1]}`
    : (childrenNames[0] || 'my children');
  const childrenNeitherNorStr = childrenNames.length > 1
    ? childrenNames.join(' nor ')
    : (childrenNames[0] || 'my children');
  const childrenOrListStr = childrenNames.length > 1
    ? childrenNames.join(' or ')
    : (childrenNames[0] || 'my other child');

  const hasSpouse = Boolean(spouseName);
  const hasChildren = children.length > 0;
  const hasSpouseAndChildren = hasSpouse && hasChildren;

  // Primary immovable asset detection
  const primaryImmovable = assets.find(a => {
    const t = (a.type || '').toLowerCase();
    return t.includes('property') || t.includes('land') || t.includes('flat') || t.includes('house');
  });

  let propShortName = 'the residential property';
  if (primaryImmovable) {
    if (primaryImmovable.details && primaryImmovable.details.flatNo) {
      propShortName = `Flat ${escapeHTML(primaryImmovable.details.flatNo)}`;
    } else if (primaryImmovable.desc) {
      const rawDesc = escapeHTML(primaryImmovable.desc);
      const flatMatch = rawDesc.match(/(Flat\s*(?:No\.?\s*)?\d+[A-Za-z]?|House\s*(?:No\.?\s*)?\d+[A-Za-z]?|Villa\s*(?:No\.?\s*)?\d+[A-Za-z]?|Plot\s*(?:No\.?\s*)?\d+[A-Za-z]?)/i);
      if (flatMatch) {
        propShortName = flatMatch[1].trim();
      } else {
        const firstChunk = rawDesc.split(/[,(]/)[0].trim();
        propShortName = firstChunk || 'the residential property';
      }
    }
  }

  // Explicit residuary allocation and separate unambiguous securities-asset ratio resolution
  const resolvedResiduary = resolveExplicitResiduaryAllocations(residuary, beneficiaries);
  const resolvedSecurities = resolveSecuritiesDistributionRatio(assets, beneficiaries);
  const securitiesRatioStr = resolvedSecurities ? resolvedSecurities.ratioStr : '';

  const declaredReligion = (p.religion || '').trim();
  const religionLower = declaredReligion.toLowerCase();
  const isMuslim = Boolean(declaredReligion) && religionLower.includes('muslim');
  const isChristianParsi = Boolean(declaredReligion) && (religionLower.includes('christian') || religionLower.includes('parsi') || religionLower.includes('jewish') || religionLower.includes('other'));
  const isHinduGroup = Boolean(declaredReligion) && !isMuslim && !isChristianParsi;

  const crestStatute = isMuslim
    ? 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 &amp; MUSLIM PERSONAL LAW (SHARIAT)'
    : isChristianParsi
      ? 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 (PART VI)'
      : 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 &amp; HINDU SUCCESSION ACT, 1956';

  const section3Text = isMuslim
    ? 'I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. Where any property listed in the Schedule is colloquially or descriptively styled with the word "Ancestral" or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired ownership and marketable title thereto, and no other person possesses any coparcenary claim or undivided interest therein. Pursuant to testamentary powers recognized under Muslim Personal Law (Shariat) and the Indian Succession Act, 1925 (with execution and attestation safeguards under Section 63), I hold testamentary power to bequeath and dispose of my lawful right, title, and interest in the estate described herein to the extent permitted by applicable law. In accordance with principles of Muslim testamentary law (Was\u012byyat) as administered in India, bequests to non-heirs are valid up to one-third (1/3) of the net estate remaining after payment of funeral expenses and enforceable debts, while bequests exceeding one-third or made in favor of legal heirs operate subject to the consent (express or implied) of all other surviving legal heirs following my demise; and this Will is executed with full knowledge of such principles, and without prejudice to genuine third-party ownership, existing encumbrances, or statutory rights that cannot legally be displaced by testamentary declaration.'
    : isChristianParsi
      ? `I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. Where any property listed in the Schedule is colloquially or descriptively styled with the word "Ancestral" or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired ownership and marketable title thereto, and no other person possesses any coparcenary claim or undivided interest therein. Pursuant to Part VI of the Indian Succession Act, 1925 (applicable to persons professing ${escapeHTML(p.religion || 'Christian')} faith in India), I hold full testamentary power to bequeath and dispose of my lawful right, title, and interest in the estate described herein that is lawfully capable of testamentary disposition, subject to Sections 59 and 63 (capacity and attestation requirements), Section 105 (anti-lapse provisions), Sections 119 and 131 (vesting and conditional gifts), and all other applicable provisions of Part VI; and without prejudice to genuine third-party ownership, existing encumbrances, or statutory rights that cannot legally be displaced by testamentary declaration.`
      : 'I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. None of the properties are ancestral, coparcenary, or Hindu Undivided Family (HUF) properties, and no person or relative has any birthright, coparcenary claim, or joint family interest therein. Where any property listed in the Schedule is colloquially or descriptively styled with the word "Ancestral" or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired title thereto, and no other person possesses any coparcenary claim or undivided interest therein. Pursuant to Section 30 of the Hindu Succession Act, 1956 and the Indian Succession Act, 1925, I hold testamentary power to bequeath and dispose of my lawful right, title, and interest in the estate described herein that is lawfully capable of testamentary disposition, subject to all applicable statutory restrictions and reservations under Schedule III of the Indian Succession Act, 1925 \u2014 including Paragraph 1 (restricting disposition of property incapable of alienation inter vivos and preserving non-displaceable statutory maintenance rights), Paragraph 2 (preserving the rule that no interest may be created which could not have been created under Hindu law prior to 1 September 1870), Paragraph 3 (preserving applicable laws of adoption and intestate succession), Paragraph 4 (modifying Section 70 by omitting the words "than by marriage or"; separately, the proviso to Section 57 provides that marriage shall not revoke such Will or codicil), and the statutory interpretation rules of Paragraph 5; and without prejudice to genuine third-party ownership, existing encumbrances, or statutory rights that cannot legally be displaced by testamentary declaration.';

  const adoptionStatute = isHinduGroup
    ? 'recognized under the Hindu Adoptions and Maintenance Act, 1956 (operating in harmony with the provisions of the Indian Succession Act, 1925)'
    : 'recognized under applicable laws of adoption, guardianship, and succession in India (operating in harmony with the provisions of the Indian Succession Act, 1925)';

  const guardianStatuteA = isHinduGroup
    ? 'in respect of her own minor children under Section 6 of the Hindu Minority and Guardianship Act, 1956'
    : 'in respect of her own minor children under the Guardians and Wards Act, 1890 and applicable personal law';

  const guardianStatuteC = isHinduGroup
    ? "under Section 8 of the Hindu Minority and Guardianship Act, 1956, all dealings with a minor's immovable property shall strictly comply with Sections 27 to 29 of the Guardians and Wards Act, 1890 and shall require prior court permission where mandated by law"
    : "under applicable guardianship law, all dealings with a minor's immovable property shall strictly comply with Sections 27 to 29 of the Guardians and Wards Act, 1890 and shall require prior court permission where mandated by law";

  let html = `
    <div class="legal-paper-preview">
      <div class="legal-paper-crest">
        <div class="crest-title">LEGAL TESTAMENTARY INSTRUMENT</div>
        <div class="crest-statute">${crestStatute}</div>
      </div>

      <div class="paper-header text-center">
        <h2 class="doc-title">LAST WILL AND TESTAMENT</h2>
        <p class="doc-subtitle">(Formal Testamentary Disposition under Indian Succession Law)</p>
      </div>

      <div class="paper-preamble">
        <p>
          ${(() => {
          const parentage = (p.fatherName && p.fatherName.trim())
            ? `, ${p.gender === 'Female' ? 'daughter/wife of' : 'son of'} ${escapeHTML(p.fatherName.trim())}`
            : '';
          return `I, <strong>${(safeFullName || '[TESTATOR NAME NOT SPECIFIED]').toUpperCase()}</strong>${parentage}${idStr ? ' [Identity Document: ' + idStr + ']' : ''},`;
        })()}
          residing at <strong>${escapeHTML(fullAddress)}</strong>,
          born on <strong>${escapeHTML(formatIndianDob(p.dob))}</strong>,
          professing <strong>${escapeHTML(declaredReligion || '[Personal Law Not Specified]')}</strong> faith,
          being of sound disposing mind, memory, and understanding, having read over and fully understood the contents hereof in a language known to me and having approved the same, and acting of my own free choice, volition, and without any coercion, undue influence, fraud, or misrepresentation from any person whatsoever,
          do hereby make, publish, and declare this writing to be my <strong>Last Will and Testament</strong>, executed at <strong>${executionPlace}</strong>, India.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION I</span> REVOCATION OF ALL FORMER WILLS & CODICILS</h4>
        <p>
          I hereby revoke, cancel, and annul all prior Wills, Codicils, Testaments, and testamentary dispositions of every nature whatsoever made by me at any time heretofore,
          and declare this to be my sole, exclusive, and operative Last Will and Testament.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION II</span> DECLARATION OF SOUND HEALTH AND TESTAMENTARY CAPACITY</h4>
        <p>
          I hereby declare that I am executing this Will in sound disposing mental faculties, memory, and understanding. I fully comprehend and appreciate the nature, extent, and value of all my movable and immovable properties, and the natural claims of those persons who are the objects of my affection and bounty.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION III</span> DECLARATION OF ABSOLUTE SELF-ACQUIRED PROPERTIES &amp; TITLE</h4>
        <p>
          ${section3Text}
        </p>
        <div class="page-gap-marker" style="border-top: 1pt dashed #cbd5e1; border-bottom: 1pt dashed #cbd5e1; font-weight: bold; font-style: normal; letter-spacing: 1.5px; color: #475569; margin-top: 8pt;">[ &mdash;&mdash;&mdash;&mdash; Continued on Page 2 for Executor Appointment &amp; Administrative Powers &mdash;&mdash;&mdash;&mdash; ]</div>
      </div>

      <div class="clause-block" style="page-break-before: always; break-before: page;">
        <h4 class="clause-title"><span class="clause-tag">SECTION IV</span> APPOINTMENT &amp; OPERATIONAL POWERS OF EXECUTOR</h4>
        <p>
  `;

  if (execName) {
    const enLabels = { parentPrefix: 'C/o', agePrefix: 'aged about', ageSuffix: 'years', addressPrefix: 'residing at' };
    const execKYC = buildExecutorKycLine(execName, execRel, execDetails.father, execDetails.age, execDetails.address, 'Legal Representative', enLabels);
    const altExecKYC = altExecName
      ? buildExecutorKycLine(altExecName, altExecRel, execDetails.altFather, execDetails.altAge, execDetails.altAddress, '', enLabels)
      : '';

    html += `
          I hereby nominate, constitute, and appoint <strong>${execKYC}</strong> as the sole Executor of this my Last Will and Testament.
    `;
    if (altExecName) {
      html += `
          In the event that <strong>${execName}</strong> is unable, unwilling, or predeceases me, I hereby nominate and appoint <strong>${altExecKYC}</strong> as the Alternate Executor of this Will with identical powers and duties.
      `;
    }
    html += `
          <p style="margin-top: 0.8rem; margin-bottom: 0.5rem; font-weight: 600;">I expressly confer upon my Executor full administrative powers to:</p>
          <ul class="executor-powers-list">
            <li>• <strong>(a) Possession & Custody:</strong> Take custody, charge, and possession of all my movable and immovable assets, title deeds, bank accounts, and lockers;</li>
            <li>• <strong>(b) Representation & Mutation:</strong> Represent my estate before all Banks, Depository Participants, Asset Management Companies, Sub-Registrars, Housing Societies, and Revenue Authorities, and execute all necessary transfer deeds, mutation applications, discharges, and conveyance instruments;</li>
            <li>• <strong>(c) Statutory Debt Settlement Priority:</strong> Discharge and pay all legitimate liabilities, funeral costs, and administrative charges strictly in the statutory order of priority mandated by the Indian Succession Act, 1925: first, funeral and death-bed expenses (Section 320); second, expenses of obtaining probate or letters of administration, including the costs of necessary judicial proceedings for administering the estate (Section 321); third, wages due for services rendered within three months preceding my demise to any labourer, artisan, or domestic servant, and thereafter all other enforceable debts in the order of their respective statutory priorities (Section 322); fourth, all remaining enforceable debts and liabilities paid equally and rateably among creditors of equal priority, subject to the preceding statutory provisions (Section 323); and pursuant to Section 325, all such enforceable debts and liabilities shall be paid prior to the payment or distribution of any legacy or bequest under this Will, payable first out of the residuary estate or available unencumbered liquid funds, with the legal rights of secured creditors preserved;</li>
            <li>• <strong>(d) Statutory Tax Obligations:</strong> Comply with all applicable income-tax and other statutory tax laws as in force for the relevant period — including the Income-tax Act, 1961 (governing Assessment Year 2026-27 and all prior assessment years) and the Income-tax Act, 2025 (in force from 1 April 2026, governing Tax Year 2026-27 and subsequent tax years) — prepare and file my final returns, discharge all outstanding and applicable tax liabilities and tax-compliance obligations of the deceased and estate (including capital gains arising from estate transactions);</li>
            <li>• <strong>(e) Realisation &amp; Conveyances:</strong> Execute all formal conveyances and transfer instruments to vest title in the designated beneficiaries in accordance with this Will; distribute securities in kind where practicable (valued at the closing market price on a single common distribution date for all beneficiaries or, where trading is suspended or no reliable market quote is available, at fair value determined by an independent qualified valuer possessing appropriate statutory registration); ${securitiesRatioStr ? `sell non-divisible or fractional holdings at the prevailing market price on the date of realisation and distribute the net sale proceeds in the asset ratio ${securitiesRatioStr}; where whole-unit securities cannot be divided precisely in the ratio ${securitiesRatioStr}, the Executor shall make a cash-balancing payment from available estate liquid funds remaining after full discharge of statutory debts, taxes, and administration expenses under Clauses IV(c) and IV(d) (or, where estate liquid funds are insufficient, sell sufficient securities to equalise the shares) so that each beneficiary's aggregate entitlement is as close as practicable to their specified proportional share, with a final consolidated allocation statement and supporting broker/valuation statements provided to all beneficiaries for inspection at least fifteen (15) calendar days prior to final executor assent and transfer of securities (during which any beneficiary may submit written arithmetic or valuation objections for documented determination by the Executor; and in the event of an unresolved valuation disagreement, the matter shall be referred to an independent registered valuer registered with the Insolvency and Bankruptcy Board of India (IBBI) in the asset class of Securities or Financial Assets, or an independent qualified professional possessing appropriate statutory authority under the applicable regulatory framework, whose written determination shall be final and binding for internal estate accounting purposes save in case of fraud, conflict of interest, manifest arithmetic error, procedural unfairness, or order of a competent court, or resolved by application to a court of competent jurisdiction, including by application to the High Court under Section 302 of the Indian Succession Act, 1925 where probate or letters of administration have been granted), reconciling the aggregate value of all securities transferred and balancing cash paid to verify strict adherence to the specified ${securitiesRatioStr} asset proportions` : `where securities proceeds are realised, distribute or hold such proceeds strictly in accordance with the explicit asset-level allocations recorded in Section V for each respective holding (without applying any presumed proportional or balancing split where unambiguous asset-level ratios have not been established)`}; and realise, sell, or lease assets strictly where necessary to discharge enforceable estate debts or statutory liabilities; provided that, notwithstanding the foregoing general restriction, the Executor shall have express authority and is hereby directed to realise and liquidate the entire net estate including immovable property to the full extent required by the Ultimate Charitable Fallback provision of this Will (Section 307(2)(i), Indian Succession Act, 1925);</li>
            <li>• <strong>(f) Compromise of Claims:</strong> Compound, compromise, abandon, or submit to arbitration all debts, claims, or accounts relating to my estate, and appoint legal advocates or attorneys for any of the aforesaid purposes; provided that the executor acts honestly and prudently in the best interests of the estate, maintains proper written records, and does not compromise or abandon substantial claims without recorded reasons;</li>
            <li>• <strong>(g) Expense Reimbursement:</strong> Be reimbursed from the estate for all actual and reasonable out-of-pocket legal, travel, and administrative expenses properly incurred in the discharge of duties, without personal profit or remuneration;</li>
            <li>• <strong>(h) Encumbrance Liability:</strong> Any specific property bequeathed subject to an existing mortgage, charge, or loan shall pass to the respective beneficiary subject to such liability in proportion to their shares, without personal recourse against other beneficiaries, unless covered and discharged by an active loan-protection or mortgage-redemption insurance policy. This internal allocation between beneficiaries shall not in any manner prejudice, impair, or limit any lender's contractual rights, mortgage security, charge, or statutory remedies against the property or the estate;</li>
            <li>• <strong>(i) Court Authority & Probate:</strong> Apply for Probate of this Will or any other court grant if deemed necessary or required by any institution or authority. In the event that no named Executor is able or willing to act, an eligible person may apply for Letters of Administration with the Will annexed in accordance with Sections 231 to 235 of the Indian Succession Act, 1925, as applicable.</li>
          </ul>
    `;
  } else {
    html += `
          Under the provisions of the Indian Succession Act, 1925, I have not nominated a private Executor. My estate shall be administered jointly by my designated beneficiaries or by an administrator appointed by a court of competent jurisdiction under Letters of Administration.
    `;
  }

  html += `
        </p>
        <div class="page-gap-marker" style="border-top: 1pt dashed #cbd5e1; border-bottom: 1pt dashed #cbd5e1; font-weight: bold; font-style: normal; letter-spacing: 1.5px; color: #475569; margin-top: 8pt;">[ &mdash;&mdash;&mdash;&mdash; Continued on Page 3 for Asset Bequests &amp; Allocations &mdash;&mdash;&mdash;&mdash; ]</div>
      </div>

      <div class="clause-block" style="page-break-before: always; break-before: page;">
        <h4 class="clause-title"><span class="clause-tag">SECTION V</span> SCHEDULE OF BEQUEST OF ASSETS &amp; BENEFICIARY ALLOCATIONS</h4>
        <p>
          ${isMuslim
            ? 'Pursuant to testamentary powers recognized under Muslim Personal Law (Shariat) and the Indian Succession Act, 1925, I hereby bequeath, devise, and distribute all my specified movable and immovable assets to the designated beneficiaries in accordance with the principles of Wasīyyat:'
            : isChristianParsi
              ? 'Pursuant to Part VI of the Indian Succession Act, 1925 (including Sections 59, 138, and 139), I hereby bequeath, devise, and distribute all my specified movable and immovable assets to the designated beneficiaries in the exact proportions set forth below:'
              : 'Pursuant to Section 30 of the Hindu Succession Act, 1956 and Sections 138 and 139 of the Indian Succession Act, 1925, I hereby bequeath, devise, and distribute all my specified movable and immovable assets to the designated beneficiaries in the exact proportions set forth below:'}
        </p>
  `;

  if (assets.length === 0) {
    html += `<p class="text-muted italic-note">No specific assets recorded. All property will pass according to Clause 7 (Residuary Estate).</p>`;
  } else {
    let globalHasSpousalResidence = false;

    assets.forEach((asset, idx) => {
      const safeType = escapeHTML(asset.type || 'Asset');
      const safeDesc = escapeHTML(asset.desc || 'Details as documented');
      const approxVal = asset.value ? ` (Approx Value: ₹${Number(asset.value).toLocaleString('en-IN')})` : '';
      const isImmovable = safeType.includes('Property') || safeType.includes('Land');

      // Fix Zerodha combined DP+BO format for display
      let displayDesc = safeDesc;
      const dpiMatch = safeDesc.match(/CDSL DP ID:\s*(\d{8})/i);
      const boiRawMatch = safeDesc.match(/BO ID:\s*(\d{8})-(\d{8,16})/i);
      if (dpiMatch && boiRawMatch) {
        const dpId = dpiMatch[1];
        const boId = boiRawMatch[2].substring(0, 8);
        const fullDemat = dpId + boId;
        displayDesc = safeDesc
          .replace(/CDSL DP ID:\s*\d{8}/i, `CDSL — DP ID: ${dpId}`)
          .replace(/BO ID:\s*\d{8}-\d{8,16}/i, `Client ID: ${boId} | BO ID (16-digit): ${fullDemat}`);
      }

      const propAllocs = asset.allocations || [];
      const spouseAlloc = propAllocs.find(al => {
        const b = beneficiaries.find(x => x.id === al.beneficiaryId);
        return b && b.relation && b.relation.toLowerCase().includes('spouse');
      });
      const nonSpouseAllocs = propAllocs.filter(al => {
        const b = beneficiaries.find(x => x.id === al.beneficiaryId);
        return !b || !b.relation || !b.relation.toLowerCase().includes('spouse');
      });

      const dwellingRegex = /\b(flat|apartment|house|villa|bungalow|dwelling|residence|residential)\b/i;
      const isResidentialDwelling = isImmovable && (dwellingRegex.test(safeType) || dwellingRegex.test(safeDesc));
      const spouseShare = spouseAlloc ? (Number(spouseAlloc.percentage) || 0) : 0;
      const isSpouseSole100 = (spouseShare === 100);
      const hasSpousalProtection = isResidentialDwelling && hasSpouse && !isSpouseSole100 && (nonSpouseAllocs.length > 0 || hasChildren);
      if (hasSpousalProtection) globalHasSpousalResidence = true;

      const validatedPropAllocs = validateAllocationRows(propAllocs, beneficiaries);
      const propRatioStr = validatedPropAllocs ? validatedPropAllocs.map(item => item.percentage).join(':') : '';

      // Dynamic repair shares breakdown strictly from validated property-level allocations
      const repairsBreakdown = validatedPropAllocs
        ? validatedPropAllocs.map(item => {
            const shortName = escapeHTML(String(item.beneficiary.name).trim().split(/\s+/)[0] || 'co-owner');
            return `${item.percentage}% by ${shortName}`;
          }).join(', ')
        : 'property ownership shares not established in this preview and requiring verification before execution';

      // Dynamic non-spouse remainder bequests text strictly from validated property allocations
      const validatedNonSpouseAllocs = validatedPropAllocs
        ? validatedPropAllocs.filter(item => !item.beneficiary.relation || !item.beneficiary.relation.toLowerCase().includes('spouse'))
        : [];
      let nonSpouseBequestsText = `remainder shares to ${childrenListStr}`;
      if (validatedNonSpouseAllocs.length === 2 && validatedNonSpouseAllocs[0].percentage === validatedNonSpouseAllocs[1].percentage) {
        const b1 = validatedNonSpouseAllocs[0].beneficiary;
        const b2 = validatedNonSpouseAllocs[1].beneficiary;
        const rel1 = b1.relation ? `my ${escapeHTML(b1.relation).toLowerCase()} ` : '';
        const rel2 = b2.relation ? `my ${escapeHTML(b2.relation).toLowerCase()} ` : '';
        nonSpouseBequestsText = `undivided ${validatedNonSpouseAllocs[0].percentage}% shares to ${rel1}${escapeHTML(b1.name)} and ${rel2}${escapeHTML(b2.name)}`;
      } else if (validatedNonSpouseAllocs.length > 0) {
        nonSpouseBequestsText = validatedNonSpouseAllocs.map(item => {
          const b = item.beneficiary;
          const relStr = b.relation ? `my ${escapeHTML(b.relation).toLowerCase()} ` : '';
          return `undivided ${item.percentage}% shares to ${relStr}${escapeHTML(b.name)}`;
        }).join(' and ');
      }

      html += `
        <div class="draft-asset-item"${idx === 2 ? ' style="page-break-before: always; break-before: page;"' : ''}>
          <div class="draft-asset-header">
            <span>Asset #${idx + 1} [${safeType}]: ${displayDesc}</span>
            <span style="font-weight: 500; font-size: 0.8rem; color: #64748b;">${approxVal}</span>
          </div>
          ${hasSpousalProtection ? `
            <div class="draft-protective-proviso" style="margin: 8px 0 12px; padding: 10px 14px; background: rgba(223, 183, 108, 0.12); border-left: 3.5pt solid #d97706; color: #1e293b; ">
              <strong>LIFELONG RESIDENTIAL PROTECTION FOR SPOUSE (${spouseName.toUpperCase()}):</strong><br>
              The bequests of the ${nonSpouseBequestsText} are expressly made subject to, encumbered by, and subordinate to the prior <strong>PERSONAL LIFETIME RIGHT OF RESIDENCE AND OCCUPATION, BURDENING AND RESTRICTING THE ENJOYMENT OF THE REMAINDER SHARES</strong> hereby granted in favor of my spouse, <strong>${spouseName.toUpperCase()}</strong>, in the whole of the said residential flat for her natural lifetime (non-terminable by any co-owner or person claiming under them, and voluntarily surrenderable only by ${spouseName} through an express registered deed):<br>
              • <strong>(i) Undisturbed Possession:</strong> ${spouseName} shall have the peaceful, undisturbed right to reside in, occupy, and use the said residential flat along with such family members as she desires during her natural lifetime, free from any eviction, interference, or demand for occupational charges or rent by the co-owners or any person claiming under them.<br>
              • <strong>(ii) Legal Character, Assent &amp; Protection of Lifetime Residence:</strong> During ${spouseName}'s natural lifetime, neither ${childrenNeitherNorStr}, nor any person claiming through or under them, shall be entitled to seek physical partition, separate possession, or division of the flat. This protection constitutes an express testamentary personal life right of residence and occupation burdening and encumbering the remainder shares, and any sale, transfer, mortgage, or alienation of an undivided remainder share by any co-owner or successor shall be strictly subject to, encumbered by, and subordinate to ${spouseName}'s lifetime right of residence. My Executor, upon transmitting the property, is directed to execute and register a formal Deed of Assent specifically incorporating and recording ${spouseName}'s lifetime residence right, and to cause notice thereof to be noted in the records of the housing society and municipal tax authorities (without such administrative notations purporting independently to create proprietary rights). Pursuant to Section 325 of the Indian Succession Act, 1925, this testamentary bequest remains subject to the prior discharge of enforceable estate debts and liabilities out of the general assets as provided herein.<br>
              <div class="page-gap-marker" style="border-top: 1pt dashed #cbd5e1; border-bottom: 1pt dashed #cbd5e1; font-weight: bold; font-style: normal; letter-spacing: 1.5px; color: #475569; margin: 8pt 0 4pt 0;">[ &mdash;&mdash;&mdash;&mdash; Continued on Page 4 for Residential Outgoings &amp; Succession Terms &mdash;&mdash;&mdash;&mdash; ]</div>
              <p class="protective-subclause" style="page-break-before: always; break-before: page; margin-top: 6pt;">• <strong>(iii) Outgoings &amp; Domestic Utilities:</strong> Routine domestic utility bills (electricity, water, gas, internet) shall be borne directly by the occupant; routine society maintenance charges and municipal property taxes shall be paid out of my residuary estate during the first three (3) years following my demise (provided that if the residuary estate is exhausted before the expiry of that three-year period, the co-owners shall contribute such charges ${propRatioStr ? `proportionately in the ratio ${propRatioStr}` : 'in proportions based on property ownership shares not established in this preview and requiring verification before execution'} from the date of exhaustion), and thereafter permanently shared by the co-owners in proportion to ${propRatioStr ? `their ownership shares (${propRatioStr})` : 'property ownership shares not established in this preview and requiring verification before execution'}; while major structural and capital repairs shall be borne by the co-owners in proportion to their shares (${repairsBreakdown}).<br>
              • <strong>(iv) Voluntary Sale &amp; Substitute Accommodation Guarantee:</strong> In the event that the flat is sold during her lifetime with ${spouseName}'s express prior written consent, the net sale proceeds shall be applied first and foremost to acquire a substitute residential flat of equivalent or better standard (defined as: located within the same city, of comparable or greater carpet area, in a structurally sound residential building with comparable amenities and accessibility, and valued at not less than the net sale price of the entire original flat (less reasonable and documented transaction costs and enforceable estate debts discharged from the proceeds)) in which ${spouseName} shall hold an identical lifelong right of residence and the substitute flat shall be held on the same terms (including the same succession, divesting, anti-alienation, and outgoings provisions) as the original flat under this Will, with remainder ownership vested in the co-owners ${propRatioStr ? `in the proportions ${propRatioStr}` : '(remainder ownership shares not established in this preview and requiring verification before execution)'}, and only the surplus sale proceeds, if any, shall be distributed among the co-owners in proportion to ${propRatioStr ? 'their shares' : 'property ownership shares verified before execution'}; provided that the original flat shall not be sold unless a substitute flat satisfying the foregoing standard has been secured or an equivalent financial provision for ${spouseName}'s lifetime accommodation has been agreed and documented in writing; any shortfall between the net sale proceeds and the cost of acquiring the substitute accommodation shall be borne by the co-owners in proportion to ${propRatioStr ? `their remainder ownership shares (${propRatioStr})` : 'property ownership shares not established in this preview and requiring verification before execution'}; and provided further that ${spouseName} may, by express registered deed, waive this residential requirement in exchange for an agreed financial provision supported by an independent valuation.<br>
              • <strong>(v) Vesting of Remainder Interest (Section 119 ISA):</strong> The remainder ownership shares of ${childrenListStr} vest, subject to divesting in the circumstances set out below, in each child immediately upon my demise under Section 119 of the Indian Succession Act, 1925, but their right to physical partition or separate unencumbered possession is postponed until the demise of ${spouseName} or her voluntary surrender of her residence right by registered deed. For the purposes of this clause, the expression "predeceases ${spouseName}" means dying before the earlier of: (a) ${spouseName}'s death; and (b) the effective date of her registered voluntary surrender of her personal right of residence. A child's death after the effective date of such voluntary surrender shall not trigger the divesting provisions of this clause. If either named child predeceases ${spouseName} (as so defined) having survived me by thirty (30) consecutive calendar days, their vested remainder interest shall divest and devolve in the following order of priority: FIRST, upon their surviving lineal descendants per stirpes, to the exclusion of spouses and collateral heirs from taking as substitute legatees under this testamentary gift-over mechanism (and a child conceived before the deceased child's death and born alive thereafter shall qualify as a lineal descendant under this Will, provided such child survives for thirty (30) consecutive days from the date of birth); SECOND, if such deceased child leaves no surviving lineal descendants, the divested share shall pass to the other named child under this Will (${childrenOrListStr}, as the case may be) if that other named child is then living, or, if that other named child is also deceased, to that other named child's own surviving lineal descendants per stirpes. Any share of ${propShortName} received by a surviving named child under this second tier shall itself remain subject to the same divesting conditions of this Clause (v) as originally applicable, until the expiry of ${spouseName}'s life right of residence; THIRD, if both named children have predeceased ${spouseName} (as defined above) and neither has any surviving lineal descendants, the divested remainder shares of both children shall pass to ${spouseName.toUpperCase()} absolutely and unconditionally as her own separate property.<br>
              • <strong>(v-A) Non-Recursive Vesting of Descendant Interests:</strong> Any share devolving upon lineal descendants under the first tier or the descendant limb of the second tier of this Clause (v) shall vest in such descendants absolutely and unconditionally as a vested remainder, subject only to ${spouseName}'s subsisting lifetime residence right, and shall not be subject to further divesting or reallocation under this clause upon their subsequent demise. For the avoidance of doubt, spouses and collateral heirs of a deceased child shall be excluded only from receiving any testamentary substitution or gift-over directly under this Will; and nothing herein shall restrict or prejudice the subsequent devolution, under applicable general succession law, of any share that has already vested absolutely in a beneficiary before their death.</p>
              <p class="protective-subclause" style="margin-top: 6pt;">• <strong>(vi) Predecease Contingency:</strong> If my spouse ${spouseName} predeceases me or does not survive me by thirty (30) days, this personal life right of residence shall never arise, and the undivided shares of the children shall vest and be enjoyed immediately and unencumbered.</p>
            </div>
          ` : (isImmovable ? `
            <div class="draft-protective-proviso" style="margin: 8px 0 12px; padding: 8px 12px; background: rgba(241, 245, 249, 0.6); border-left: 3pt solid #64748b; color: #334155;">
              <strong>UNENCUMBERED TESTAMENTARY DISPOSITION:</strong><br>
              The bequests of the shares in the said property shall vest in the designated beneficiaries immediately and absolutely upon my demise under Section 119 of the Indian Succession Act, 1925, subject only to the general debt discharge rules (Section 325) and the 30-day anti-lapse provisions of this Will.
            </div>
          ` : '')}
          <ul class="draft-alloc-list">
      `;

      const rawAllocs = asset.allocations || [];
      const allocs = rawAllocs.filter(al => Number(al.percentage) > 0);
      if (allocs.length === 0) {
        html += `<li>• <span class="alloc-badge">100% Share</span> Bequeathed to designated legal heirs in equal parts.</li>`;
      } else {
        allocs.forEach(alloc => {
          const ben = beneficiaries.find(b => b.id === alloc.beneficiaryId);
          const benName = ben ? `${escapeHTML(ben.name)} (${escapeHTML(ben.relation || 'Beneficiary')})` : 'Beneficiary';
          const benId = (ben && ben.idType && ben.idDigits) ? ` [${escapeHTML(ben.idType)}: Ending in XXXX-${escapeHTML(ben.idDigits)}]` : '';
          
          let shareBadgeLabel = `${alloc.percentage}% Absolute Share`;
          if (isImmovable && hasSpousalProtection) {
            if (ben && ben.relation && ben.relation.toLowerCase().includes('spouse')) {
              shareBadgeLabel = `${alloc.percentage}% Undivided Share (With Lifelong Personal Right of Residence)`;
            } else {
              shareBadgeLabel = `${alloc.percentage}% Undivided Share (Subject to Prior Life Right of Residence)`;
            }
          } else if (isImmovable && propAllocs.length > 1) {
            shareBadgeLabel = `${alloc.percentage}% Undivided Share`;
          }
          
          html += `<li>• <span class="alloc-badge">${shareBadgeLabel}</span> Bequeathed to <strong>${benName}</strong>${benId}</li>`;
        });
      }

      html += `
          </ul>
        </div>
      `;
    });

    html += `
        <div class="page-gap-marker" style="border-top: 1pt dashed #cbd5e1; border-bottom: 1pt dashed #cbd5e1; font-weight: bold; font-style: normal; letter-spacing: 1.5px; color: #475569; margin: 8pt 0;">[ &mdash;&mdash;&mdash;&mdash; END OF ASSET SCHEDULE &bull; SUCCESSION, ANTI-LAPSE AND CHARITABLE PROVISIONS FOLLOW &mdash;&mdash;&mdash;&mdash; ]</div>
        <div class="draft-subclause-box">
          <strong>SURVIVORSHIP &amp; ANTI-LAPSE PROVISIONS (30-DAY RULE):</strong><br>
          • <strong>(a) General Anti-Lapse &amp; Representation:</strong> If any named beneficiary predeceases me, or fails to survive me by a period of thirty (30) clear consecutive calendar days following my demise, the share bequeathed to such deceased beneficiary (including any share in the residuary estate) shall not lapse, but shall devolve per stirpes by representation across successive generations: that is, equally among their surviving children, with the surviving lineal descendants of any deceased child taking that deceased child's share by representation, provided that such substitute descendants also survive me by thirty (30) consecutive calendar days, except that the survival period for any qualifying posthumously born descendant shall be determined exclusively in accordance with Clause (c), commencing from the date of that descendant's live birth. For the purposes of Section 109 of the Indian Succession Act, 1925, it is my express contrary intention that where a named child or lineal descendant predeceases me, the relevant bequest shall devolve directly upon the qualifying substitute lineal descendants in accordance with the anti-lapse provisions of this Will, rather than passing through the estate of the predeceased legatee, to the extent permitted by applicable law.<br>
          • <strong>(b) Proportionate Accretion without Lineal Descendants:</strong> In the event that a deceased beneficiary leaves no surviving lineal descendants who survive me by thirty (30) days (except that the survival period for any qualifying posthumously born descendant shall be determined exclusively in accordance with Clause (c), commencing from the date of that descendant's live birth), their share shall be divided proportionately among the remaining surviving named beneficiaries in the relative ratio of their original shares under this Will.<br>
          • <strong>(c) Testamentary Definition of Lineal Descendants &amp; Simultaneous Demise:</strong> For the purposes of this Will, the expression "lineal descendants" is defined by this instrument to include both natural-born and legally adopted children, grandchildren, and further descendants ${adoptionStatute}; and a person conceived before the death of the beneficiary whose share is devolving under this anti-lapse clause, and born alive thereafter, shall be treated as a qualifying lineal descendant for all purposes under this Will, with the thirty (30) day survival period calculated from the date of birth of such posthumous child. ${isHinduGroup ? 'In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to Section 21 of the Hindu Succession Act, 1956 (with the elder presumed to have predeceased the younger), with no inter-se transmission of property between such simultaneously deceased persons.' : 'In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to established statutory principles of survivorship under Indian law, with no inter-se transmission of property between such simultaneously deceased persons.'}<br>
          ${globalHasSpousalResidence ? `• <strong>(d) Coordination with ${propShortName} Residence &amp; Non-Recursive Vesting:</strong> Clause (v) governs the divesting of a child's share of ${propShortName} where that child survives me by thirty (30) days but dies before ${spouseName} (as defined). The general anti-lapse provisions continue to apply to ${propShortName} where any named beneficiary predeceases me or fails to survive me by thirty (30) days, and to all other assets and the residuary estate. Any share of ${propShortName} passing to a named child, sibling, or substitute lineal descendant under these general anti-lapse provisions takes subject to ${spouseName}'s life right of residence (if she survives me by thirty (30) days, and otherwise takes free of that right under Clause (vi) above); and where ${spouseName}'s life right arises, any share so passing to a named child or sibling shall additionally remain subject to the divesting and succession conditions of Clause (v) above until the expiry or effective registered voluntary surrender of that right. Where any substitute lineal descendant receives a share of ${propShortName} by representation under these general anti-lapse provisions, such share shall vest in interest in that descendant absolutely and unconditionally as a vested remainder (subject only to ${spouseName}'s prior lifetime right of residence if she survives me by thirty days), and shall not be subject to any further divesting or reallocation under Clause (v) upon that descendant's subsequent demise. Where ${spouseName} predeceases me or fails to survive me by thirty (30) consecutive calendar days, all shares of ${propShortName} passing under this Will (whether to named children, siblings, or substitute lineal descendants) shall vest and be enjoyed immediately and unencumbered, free from any residence right or divesting restriction.` : `• <strong>(d) Non-Recursive Absolute Vesting of Descendant Shares:</strong> Where any substitute lineal descendant receives a share of any asset, bequest, or residuary estate by representation under these general anti-lapse provisions, such share shall vest in interest in that descendant absolutely and unconditionally as an indefeasible vested interest, and shall not be subject to any further divesting or reallocation under this Will upon that descendant's subsequent demise.`}
        </div>
        <div class="page-gap-marker" style="border-top: 1pt dashed #cbd5e1; border-bottom: 1pt dashed #cbd5e1; font-weight: bold; font-style: normal; letter-spacing: 1.5px; color: #475569; margin: 8pt 0;">[ &mdash;&mdash;&mdash;&mdash; Continued on Page 6 for Charitable Fallback &amp; Administrative Trusts &mdash;&mdash;&mdash;&mdash; ]</div>
        <div class="draft-subclause-box" style="page-break-before: always; break-before: page;">
          <strong>ULTIMATE CHARITABLE FALLBACK (PREVENTION OF INTESTACY):</strong><br>
          If, upon application of all preceding survivorship, substitution, and anti-lapse provisions, no named beneficiary or qualifying lineal descendant survives the Testator by thirty (30) consecutive calendar days (provided that the survival requirement for any qualifying posthumously born descendant shall be determined in accordance with the birth-based survival rule stated in the anti-lapse clause above), then my Executor is directed to realise my entire net estate (including selling immovable property at prevailing market rates and closing all accounts) and, after discharge of all enforceable debts, taxes, and testamentary expenses, pay over the net proceeds to the <strong>PRIME MINISTER'S NATIONAL RELIEF FUND (PMNRF)</strong>, Prime Minister's Office, Government of India, New Delhi, for charitable public relief purposes. In the event that PMNRF is unable to accept the bequest or has ceased to exist, the net proceeds shall be paid to the <strong>PM CARES FUND</strong> (Prime Minister's Citizen Assistance and Relief in Emergency Situations Fund), New Delhi, as named alternative charitable recipient; in the further event of their unavailability, to the <strong>INDIAN RED CROSS SOCIETY (National Headquarters, New Delhi)</strong>; and failing which, to be paid to HelpAge India, a society registered under the Societies Registration Act, XXI of 1860 (Registered Office: C-14, Qutab Institutional Area, New Delhi 110016), for the relief of poverty, education, and eldercare; and failing which, to such other institution duly registered and approved as a charitable institution under applicable income-tax law, operating in one or more of the following charitable fields: poverty relief, medical assistance, education, disaster relief, or eldercare in India, as my Executor, acting honestly and with clearly documented reasons and selection criteria, shall select with the prior approval of a court of competent jurisdiction obtained by appropriate court application, in each case to the absolute exclusion of any intestate succession.
        </div>

        <div class="draft-subclause-box">
          <strong>TESTAMENTARY TRUST &amp; MINORITY PROTECTION:</strong><br>
          Where any beneficiary's entitlement under this Will vests or becomes distributable while such beneficiary is below eighteen (18) years of age, the relevant property and shares shall be held and administered under this testamentary trust until the beneficiary attains majority:<br>
          • <strong>(a) Appointment of Testamentary Trustee:</strong> ${trustees.primary ? `Their share shall be held in trust by my expressly designated Primary Testamentary Trustee, <strong>${trustees.primary.toUpperCase()}</strong>.` : `<strong>[TESTAMENTARY TRUSTEE NOT SPECIFIED]:</strong> Complete Primary Testamentary Trustee details and express trustee appointments must be supplied by the testator and legally verified before final execution (executor or beneficiary appointments do not by themselves establish testamentary trusteeship).`}<br>
          • <strong>(b) Successor Trustees:</strong> ${trustees.alternate ? `If the Primary Trustee predeceases me, resigns, or becomes incapable of acting, <strong>${trustees.alternate.toUpperCase()}</strong> shall act as Alternate Testamentary Trustee; failing whom, any successor trusteeship requires a separate express appointment and legal verification under applicable law.` : `<strong>[ALTERNATE TRUSTEE NOT SPECIFIED]:</strong> Any alternate testamentary trustee appointment must be expressly designated by the testator and legally verified before final execution.`}<br>
          • <strong>(c) Administration &amp; Statutory Protection:</strong> The Trustee shall hold and administer the minor's property without remuneration, keeping separate trust bank accounts and annual books of account. The Trustee shall have power: (i) to invest liquid funds prudently in scheduled bank fixed deposits or central/state government securities; (ii) in respect of any undivided share in immovable property or securities, to hold, manage, and vote such share and receive rental or dividend income, provided that, where the Trustee is acting in the capacity of natural guardian ${guardianStatuteC}; and where the Trustee (whether the Primary or any Successor Trustee) is acting solely in the capacity of testamentary trustee and not as natural guardian, their actions shall be governed by the terms of this Will, applicable trust law under the Indian Trusts Act, 1882, and any court directions or permissions required by law; and (iii) to apply the net income and, if strictly necessary for the minor's benefit, reasonable portions of the corpus exclusively for the minor's education, healthcare, maintenance, and welfare.<br>
          • <strong>(d) Termination &amp; Vesting at Majority:</strong> Upon the minor attaining the age of eighteen (18) years, the entire remaining trust property, together with all accumulated income and interest (less documented minor-related expenses), shall be transferred and delivered to such beneficiary absolutely.
        </div>
    `;
  }

  html += `
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION VI</span> NOMINATION DIRECTIVE &amp; BENEFICIAL OWNERSHIP</h4>
        <p>
          Any nomination registered in respect of my bank accounts, Fixed Deposits, Demat accounts, shares, mutual funds, or other financial assets shall operate in accordance with the applicable legislation governing that asset:
        </p>
        <ul class="executor-powers-list" style="margin-top: 6px;">
          <li>• <strong>Statutory Beneficial Nominees in Life Insurance (Section 39(7), Insurance Act, 1938):</strong> In accordance with Section 39(7) of the Insurance Act, 1938 (as amended by Insurance Laws Amendment Act, 2015), where any life insurance policy taken on my life nominates my spouse, child, or parent, such nominees are recognized by statute as 'Beneficial Nominees' entitled to beneficially receive and own the policy proceeds, and the bequests in this Will stand harmonized with and confirm said statutory beneficial entitlement.</li>
          <li>• <strong>Custodial Nominees in Banking &amp; Securities (Supreme Court Precedents):</strong> Under binding Supreme Court precedents &mdash; <em>Sarbati Devi v. Usha Devi</em> (1984 1 SCC 424), <em>Ram Chander Talwar v. Devender Kumar Talwar</em> (2010 10 SCC 671), and <em>Shakti Yezdani v. Jayanand Jayant Salgaonkar</em> (2023 SCC OnLine SC 1679) &mdash; nominations in bank accounts, fixed deposits, Demat securities, mutual funds, and shares operate strictly for procedural transmission and discharge. Such nominees hold the funds/securities purely as fiduciary custodians in trust for the testamentary beneficiaries named under this Will.</li>
          <li>• <strong>Paramount Operational Direction:</strong> All financial institutions, banks, depository participants, and company registrars are directed to transfer and release assets to the beneficial legatees designated in this Will in their specified proportions.</li>
        </ul>
        <p style="margin-top: 6px;">
          Pursuant to these binding precedents, any nominee receiving estate assets (other than statutory beneficial nominees under Section 39(7) of the Insurance Act, 1938) holds the same strictly as a fiduciary trustee and custodian for the beneficial owners designated under this Will.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION VII</span> RESIDUARY ESTATE CLAUSE</h4>
        <p>
          ${(() => {
            if (resolvedResiduary && resolvedResiduary.items.length === 1) {
              const single = resolvedResiduary.items[0];
              const b = single.beneficiary;
              return `Any other real, personal, movable, or immovable property, bank accounts, investments, jewellery, digital assets, vehicles, insurance proceeds, or claims whatsoever belonging to me at the time of my death not specifically mentioned herein shall devolve upon my designated residuary beneficiary, <strong>${escapeHTML(b.name)}</strong> (${escapeHTML(b.relation || 'Beneficiary')}) &mdash; ${single.percentage}% absolute share, in accordance with my explicit residuary instruction and subject to the anti-lapse provision above.`;
            }
            if (resolvedResiduary && resolvedResiduary.items.length > 1) {
              const parts = resolvedResiduary.items.map(item => `<strong>${escapeHTML(item.beneficiary.name)}</strong> (${escapeHTML(item.beneficiary.relation || 'Beneficiary')}) &mdash; ${item.percentage}% absolute share`).join(', ');
              return `Any other real, personal, movable, or immovable property, bank accounts, investments, jewellery, digital assets, vehicles, insurance proceeds, or claims whatsoever belonging to me at the time of my death not specifically mentioned herein shall devolve and be divided among my designated beneficiaries in the explicitly specified residuary proportions: ${parts}, subject to the anti-lapse provision above.`;
            }
            return `<strong>[RESIDUARY DISTRIBUTION NOT SPECIFIED]:</strong> No valid explicit residuary estate allocation has been specified by the testator. Before execution or final Will generation, the testator's explicit residuary instructions (totaling 100%) are required to govern how any remaining or unlisted movable and immovable property shall be distributed.`;
          })()}
        </p>
      </div>

      <div class="page-gap-marker" style="border-top: 1pt dashed #cbd5e1; border-bottom: 1pt dashed #cbd5e1; font-weight: bold; font-style: normal; letter-spacing: 1.5px; color: #475569; margin-top: 8pt;">[ &mdash;&mdash;&mdash;&mdash; Continued on Page 7 for Attestation &amp; Execution &mdash;&mdash;&mdash;&mdash; ]</div>
      <div class="closing-execution-container" style="page-break-before: always; break-before: page; page-break-inside: avoid; break-inside: avoid; margin-top: 10pt;">
        <div class="clause-block" style="margin-top: 8pt; margin-bottom: 12pt;">
          <h4 class="clause-title"><span class="clause-tag">SECTION VIII</span> EXCLUSION OF UNINTENDED HEIRS &amp; THIRD PARTIES</h4>
          <p>
            Having carefully considered and provided for my beloved family in accordance with my judgment, I hereby declare that no other relative, heir, or third party shall have any claim, title, or interest whatsoever in my estate save as expressly bequeathed under this Will, to the maximum extent permitted by law.
          </p>
        </div>

        <div class="clause-block signature-section" style="margin-top: 10pt; margin-bottom: 10pt;">
          <h4 class="clause-title"><span class="clause-tag">EXECUTION</span> IN WITNESS WHEREOF</h4>
          <p>
            I, the said <strong>${safeFullName || 'Testator'}</strong>, having understood and approved this Will, have hereunto set my hand and affixed my signature to this my Last Will and Testament on this <strong>______</strong> day of <strong>____________________</strong> (Month) <strong>__________</strong> (Year) at <strong>${executionPlace}</strong>, India.
          </p>
          <div class="testator-execution-deck">
            <div class="testator-sign-box">
              <div class="sign-line"></div>
              <p class="sign-label">Signature / Mark of Testator</p>
              <p class="sign-name">Name: ${safeFullName || 'Testator'}</p>
            </div>
            <div class="thumb-impression-box">
              <span style="font-weight: 600; font-size: 0.8rem; letter-spacing: 0.5px;">LEFT THUMB IMPRESSION (LTI)</span>
              <p style="font-size: 0.72rem; color: #64748b; margin-top: 2px;">(Affix in indelible ink)</p>
            </div>
          </div>
        </div>

        <div class="clause-block witness-section" style="margin-top: 8pt; margin-bottom: 4pt;">
          <h4 class="clause-title"><span class="clause-tag">ATTESTATION</span> ATTESTATION BY TWO INDEPENDENT WITNESSES</h4>
          <p class="witness-intro" style="margin-bottom: 6pt;">
            Signed, acknowledged, published, and declared by the Testator as and for his Last Will and Testament, in the presence of us, who at his request, in his presence, and in the presence of each other, all being present at the same time, have subscribed our names as attesting witnesses. Each of us confirms that we witnessed the Testator sign this Will, or personally received his acknowledgment of his signature, and that we have each subscribed our signatures in the Testator's presence. We affirm that we are of legal age (18+ years), of sound mind, and each of us confirms that we are NEITHER beneficiaries under this Will NOR the spouses of any beneficiary.
          </p>
          <div class="witness-grid">
            <div class="witness-card" style="padding: 6pt 8pt; font-size: 8pt; ">
              <h5 class="witness-title" style="margin-bottom: 2pt; font-size: 8.5pt;">WITNESS 1</h5>
              <p>Signature: ________________________________</p>
              <p>Full Name: ${escapeHTML((witnesses[0]?.name || '').trim()) || '________________________________'}</p>
              <p>Father's / Spouse's Name: ___________________</p>
              <p>Permanent Address: ${escapeHTML((witnesses[0]?.address || '').trim()) || '________________________'}</p>
              <p>Phone / Aadhaar / PAN: ____________________</p>
              <p>Date: ________________________</p>
            </div>
            <div class="witness-card" style="padding: 6pt 8pt; font-size: 8pt; ">
              <h5 class="witness-title" style="margin-bottom: 2pt; font-size: 8.5pt;">WITNESS 2</h5>
              <p>Signature: ________________________________</p>
              <p>Full Name: ${escapeHTML((witnesses[1]?.name || '').trim()) || '________________________________'}</p>
              <p>Father's / Spouse's Name: ___________________</p>
              <p>Permanent Address: ${escapeHTML((witnesses[1]?.address || '').trim()) || '________________________'}</p>
              <p>Phone / Aadhaar / PAN: ____________________</p>
              <p>Date: ________________________</p>
            </div>
          </div>
          <div style="text-align: center; color: #94a3b8; font-size: 7.5pt; margin-top: 10pt; letter-spacing: 2px;">—— END OF TESTAMENTARY INSTRUMENT ——</div>
        </div>
      </div>
    </div>
  `;
  return html;
}

function renderTeluguDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, residuary, currentDate, execDetails = {}, trustees = {}, witnesses = []) {
  const executionPlace = escapeHTML((p.willExecutionPlace || p.executionPlace || p.addressCity || '').trim()) || '[నగరం పేర్కొనబడలేదు]';
  const resolvedResiduary = resolveExplicitResiduaryAllocations(residuary, beneficiaries);
  const declaredReligion = (p.religion || '').trim();
  const spouse = beneficiaries.find(b => b && b.relation && b.relation.toLowerCase().includes('spouse'));
  const spouseName = spouse ? escapeHTML(spouse.name).trim() : '';
  const execNameStr = execName || 'నా ఎగ్జిక్యూటర్';

  let html = `
    <div class="legal-paper-preview">
      <div class="legal-paper-crest">
        <div class="crest-title">కడపటి ఇష్టపూర్వక మరణ శాసన పత్రము</div>
        <div class="crest-statute">భారతీయ వారసత్వ చట్టం 1925 కి లోబడి తయారుచేయబడిన ముసాయిదా ప్రివ్యూ</div>
      </div>

      <div class="paper-header text-center">
        <h2 class="doc-title">కడపటి ఇష్టపూర్వక మరణ శాసన పత్రము (LAST WILL)</h2>
        <p class="doc-subtitle">(భారతీయ వారసత్వ చట్టం 1925 ప్రకారం రూపొందించబడిన ముసాయిదా ప్రివ్యూ)</p>
      </div>

      <div class="paper-preamble">
        <p>
          ${(() => {
          const parentage = (p.fatherName && p.fatherName.trim())
            ? `, ${p.gender === 'Female' ? 'కుమార్తె/భార్య' : 'కుమారుడనైన'} ${escapeHTML(p.fatherName.trim())}`
            : '';
          return `నేను, <strong>${safeFullName || '____________________ (శాసనకర్త)'}</strong>${parentage}${idStr ? ' [గుర్తింపు పత్రం: ' + idStr + ']' : ''},`;
        })()}
          నివాసము: <strong>${escapeHTML(fullAddress)}</strong>,
          పుట్టిన తేది: <strong>${escapeHTML(formatIndianDob(p.dob))}</strong>,
          మతము: <strong>${escapeHTML(declaredReligion || '[పేర్కొనబడలేదు]')}</strong>,
          సంపూర్ణ మానసిక ఆరోగ్య స్పృహతో, వివేచనతో, మరియు ఎవరి బలవంతం, మోసం లేదా ప్రలోభం లేకుండా, ఈ పత్రములోని విషయాలను పూర్తిగా చదివి అర్థం చేసుకుని, నా స్వచ్ఛంద ఆమోదంతో <strong>${executionPlace}</strong> నగరంలో ఈ క్రింది విధంగా నా కడపటి విల్ (మరణ శాసనము) వ్రాయించి ఆమోదిస్తున్నాను.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION I</span> పూర్వ విల్స్ రద్దు నిబంధన (REVOCATION OF FORMER WILLS)</h4>
        <p>
          ఈ తేదికి ముందు నేను వ్రాసిన లేదా తయారు చేసిన అన్ని రకాల పూర్వ విల్స్, దస్తావేజులు మరియు నిబంధనలను దీని ద్వారా పూర్తిగా రద్దు చేస్తున్నాను. ఇదియే నా ఏకైక మరియు తుది చెల్లుబాటు అయ్యే విల్ పత్రము.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION II</span> సంపూర్ణ ఆరోగ్య స్పృహ ప్రకటన (SOUND HEALTH & CAPACITY)</h4>
        <p>
          నేను చక్కటి శారీరక మరియు మానసిక స్థితిలో, సంపూర్ణ వివేచనతో నా స్థిర, చర ఆస్తుల విలువను మరియు నాపై ఆధారపడిన కుటుంబ సభ్యుల సంక్షేమాన్ని గుర్తించి, నా స్వంత ఆలోచనతో ఈ విల్ రాయడం జరిగినది.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION III</span> స్వార్జిత ఆస్తుల ప్రకటన (SELF-ACQUIRED PROPERTIES)</h4>
        <p>
          ఈ విల్‌లో పేర్కొన్న నా స్థిర మరియు చర ఆస్తులన్నీ నా స్వంత సంపాదనతో, కష్టార్జితంతో మరియు పెట్టుబడులతో స్వయంగా సంపాదించిన "స్వార్జిత ఆస్తులు" (Self-Acquired Properties) అని ఇందుమూలముగా ప్రకటిస్తున్నాను. వీటిపై ఎటువంటి ఉమ్మడి కుటుంబపు (HUF) లేదా పూర్వీకుల హక్కులు లేవు. హిందూ వారసత్వ చట్టం సెక్షన్ 30 ప్రకారం ఈ ఆస్తులను నా ఇష్టానుసారం పంచడానికి నాకు సంపూర్ణ చట్టపరమైన అధికారం కలదు.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION IV</span> విల్ ఎగ్జిక్యూటర్ నియామకం & అధికారాలు (POWERS OF EXECUTOR)</h4>
        <p>
  `;

  if (execName) {
    const teLabels = { parentPrefix: 'తండ్రి/సంరక్షకులు:', agePrefix: 'వయస్సు సుమారు', ageSuffix: 'సంవత్సరాలు', addressPrefix: 'నివాసము:' };
    const execKYC = buildExecutorKycLine(execName, execRel, execDetails.father, execDetails.age, execDetails.address, 'బంధువు / ప్రతినిధి', teLabels);
    const altExecKYC = altExecName
      ? buildExecutorKycLine(altExecName, altExecRel, execDetails.altFather, execDetails.altAge, execDetails.altAddress, 'బంధువు / ప్రతినిధి', teLabels)
      : '';

    html += `
          నా తదనంతరం నా ఈ విల్ ప్రకారం నా ఆస్తులను కేటాయించడానికి మరియు పంపిణీ చేయడానికి <strong>${execKYC}</strong> గారిని నా విల్ ఎగ్జిక్యూటర్‌గా నియమిస్తున్నాను.
    `;
    if (altExecName) {
      html += `
          ఒకవేళ సదరు ఎగ్జిక్యూటర్ ఈ బాధ్యతను నిర్వర్తించలేని పక్షంలో, <strong>${altExecKYC}</strong> ప్రత్యామ్నాయ ఎగ్జిక్యూటర్ (Alternate Executor) గా వ్యవహరిస్తారు.
      `;
    }
    html += `
          <p style="margin-top: 1rem; margin-bottom: 0.6rem; font-weight: 600;">నా ఎగ్జిక్యూటర్‌కు నేను క్రింది సంపూర్ణ అధికారాలను కల్పిస్తున్నాను:</p>
          <ul class="executor-powers-list">
            <li>• <strong>(ఎ) స్వాధీనం & నిర్వహణ:</strong> నా స్థిర మరియు చర ఆస్తులు, దస్తావేజులు మరియు బ్యాంక్ ఖాతాల నిర్వహణ బాధ్యత తీసుకోవడం;</li>
            <li>• <strong>(బి) బదిలీల పూర్తి:</strong> బ్యాంకులు, డీమ్యాట్ సంస్థలు, సబ్-రిజిస్ట్రార్ కార్యాలయాలు మరియు ప్రభుత్వ సంస్థలతో లావాదేవీలు నిర్వహించి ఆస్తుల బదిలీలు పూర్తి చేయడం;</li>
            <li>• <strong>(సి) అప్పుల చెల్లింపు:</strong> నా న్యాయబద్ధమైన అప్పులు, అంత్యక్రియల ఖర్చులు మరియు చట్టపరమైన బాధ్యతలను ముందుగా చెల్లించడం;</li>
            <li>• <strong>(డి) పన్ను బాధ్యతలు:</strong> నా తుది ఆదాయపు పన్ను రిటర్న్స్ (ITR) దాఖలు చేసి పన్ను బకాయిలు క్లియర్ చేయడం;</li>
            <li>• <strong>(ఇ) ఖర్చుల రీయింబర్స్‌మెంట్:</strong> ఎగ్జిక్యూటర్ నిర్వర్తించిన సేవలకు అయ్యే వాస్తవ ఖర్చులను ఎస్టేట్ నుండి రీయింబర్స్ చేసుకోవడం;</li>
            <li>• <strong>(ఎఫ్) చట్టపరమైన అధికారాలు:</strong> ఏదైనా సంస్థ కోరినచో కోర్టు ద్వారా ప్రొబేట్ (Probate) లేదా లెటర్స్ ఆఫ్ అడ్మినిస్ట్రేషన్ పొందుటకు న్యాయవాదులను నియమించడం.</li>
          </ul>
    `;
  } else {
    html += `
          భారతీయ వారసత్వ చట్టం 1925 ప్రకారం, ప్రస్తుతం ప్రత్యేక ఎగ్జిక్యూటర్‌ను నియమించలేదు. నా విల్ అమలును నా లబ్ధిదారులు సంయుక్తంగా లేదా సంబంధిత న్యాయస్థానం నియమించే అడ్మినిస్ట్రేటర్ ద్వారా జరుపవలెను.
    `;
  }

  html += `
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION V</span> ఆస్తుల కేటాయింపు పట్టిక (BEQUEST OF ASSETS SCHEDULE)</h4>
        <p>నా చర మరియు స్థిర ఆస్తులు నా తరువాత క్రింది విధంగా నా లబ్ధిదారులకు చెందవలెను:</p>
  `;

  if (assets.length === 0) {
    html += `<p class="text-muted italic-note">ప్రత్యేక ఆస్తులు నమోదు కాలేదు. మిగిలిన ఆస్తుల నిబంధన (7వ క్లాజ్) వర్తిస్తుంది.</p>`;
  } else {
    assets.forEach((asset, idx) => {
      const safeType = escapeHTML(asset.type || 'ఆస్తి');
      const safeDesc = escapeHTML(asset.desc || 'వివరములు');
      const approxVal = asset.value ? ` (అంచనా విలువ: ₹${Number(asset.value).toLocaleString('en-IN')})` : '';
      const isImmovable = safeType.includes('Property') || safeType.includes('Land') || safeType.includes('స్థిరాస్తి');

      html += `
        <div class="draft-asset-item">
          <div class="draft-asset-header">
            <span>ఆస్తి #${idx + 1} [${safeType}]: ${safeDesc}</span>
            <span style="font-weight: 500; font-size: 0.8rem; color: #64748b;">${approxVal}</span>
          </div>
          ${isImmovable ? `
            <div class="draft-protective-proviso" style="margin: 6px 0 10px; padding: 6px 12px; background: rgba(223, 183, 108, 0.12); border-left: 3px solid #dfb76c; font-style: italic; color: #475569;">
              నిబంధన: సదరు నివాస ఫ్లాట్ ${spouseName ? `నా భార్య/భర్త ${spouseName}` : 'నా లబ్ధిదారుల'} జీవిత కాలంలో వారి లిఖితపూర్వక అనుమతి లేకుండా ఎట్టి పరిస్థితుల్లోనూ విభజించబడకూడదు, విక్రయించబడకూడదు లేదా తనఖా పెట్టకూడదు. వారికి అందులో సంపూర్ణ జీవితకాల నివాస హక్కు కలదు.
            </div>
          ` : ''}
          <ul class="draft-alloc-list">
      `;

      const allocs = asset.allocations || [];
      if (allocs.length === 0) {
        html += `<li>• <span class="alloc-badge">100% వాటా</span> లబ్ధిదారులందరికీ సమాన భాగాలుగా చెందుతుంది.</li>`;
      } else {
        allocs.forEach(alloc => {
          const ben = beneficiaries.find(b => b.id === alloc.beneficiaryId);
          const benName = ben ? `${escapeHTML(ben.name)} (${escapeHTML(ben.relation || 'లబ్ధిదారుడు')})` : 'లబ్ధిదారుడు';
          const benId = (ben && ben.idType && ben.idDigits) ? ` [${escapeHTML(ben.idType)}: XXXX-${escapeHTML(ben.idDigits)}]` : '';
          html += `<li>• <span class="alloc-badge">${alloc.percentage}% సంపూర్ణ వాటా</span> <strong>${benName}</strong>${benId} కి దక్కవలెను.</li>`;
        });
      }

      html += `
          </ul>
        </div>
      `;
    });

    html += `
        <div class="draft-subclause-box">
          <strong>వారసత్వ భద్రత నిబంధన (30-రోజుల నియమం / Anti-Lapse):</strong><br>
          ఒకవేళ నా లబ్ధిదారులలో ఎవరైనా నాకంటే ముందే మరణించినచో, లేదా నా మరణం తర్వాత 30 రోజుల వరకు జీవించని పక్షంలో, వారికి కేటాయించిన వాటా వారి చట్టబద్ధమైన సంతానానికి సమానంగా (per stirpes) చెందుతుంది. సంతానం లేని పక్షంలో ఆ వాటా సజీవులైన ఇతర లబ్ధిదారులకు సమానంగా పంపిణీ కావలెను. ఒకవేళ లబ్ధిదారులందరూ మరియు వారి సంతానం దురదృష్టవశాత్తు 30 రోజుల వ్యవధిలో జీవించని పక్షంలో, నా ఎస్టేట్ మొత్తం ప్రధాన మంత్రి జాతీయ సహాయ నిధి (PMNRF / PM CARES) కి ధర్మకార్యాల నిమిత్తం చెందవలెను.
        </div>

        <div class="draft-subclause-box">
          <strong>మైనర్ల సంరక్షణ & టెస్ట్మెంటరీ ట్రస్ట్ నిబంధన (Minority Protection Trust):</strong><br>
          ఈ విల్ ద్వారా వాటా పొందే లబ్ధిదారులలో ఎవరైనా నా మరణ సమయానికి మైనర్ (18 సంవత్సరాల లోపు) అయి ఉంటే:<br>
          • <strong>(ఎ) ప్రాథమిక ట్రస్టీ:</strong> ${trustees.primary ? `వారి వాటా నాచే స్పష్టంగా నియమించబడిన ప్రాథమిక ట్రస్టీ <strong>${trustees.primary}</strong> గారి ఆధ్వర్యంలో ట్రస్ట్‌లో ఉంచబడుతుంది.` : `<strong>[ట్రస్టీ నియామకం పేర్కొనబడలేదు]:</strong> మైనర్ వాటాను నిర్వహించేందుకు ప్రాథమిక ట్రస్టీ యొక్క పూర్తి వివరాలు మరియు స్పష్టమైన నియామకాన్ని శాసనకర్త విడిగా అందించి చట్టపరంగా ధృవీకరించాలి (ఎగ్జిక్యూటర్ లేదా లబ్ధిదారుని పేరు నుండి ట్రస్టీ నియామకం అంచనా వేయబడదు).`}<br>
          • <strong>(బి) ప్రత్యామ్నాయ ట్రస్టీ:</strong> ${trustees.alternate ? `వారు అసమర్థులైన పక్షంలో, నాచే స్పష్టంగా నియమించబడిన <strong>${trustees.alternate}</strong> ప్రత్యామ్నాయ ట్రస్టీగా వ్యవహరించవలెను.` : `<strong>[ప్రత్యామ్నాయ ట్రస్టీ పేర్కొనబడలేదు]:</strong> ప్రత్యామ్నాయ ట్రస్టీ నియామకాన్ని శాసనకర్త స్పష్టంగా నమోదు చేసి తుది అమలుకు ముందు చట్టపరంగా ధృవీకరించాలి.`}<br>
          • <strong>(సి) అధికారాలు:</strong> ట్రస్టీ ఎటువంటి పారితోషికం లేకుండా మైనర్ వాటాను సురక్షిత బ్యాంక్ ఫిక్స్‌డ్ డిపాజిట్లలో ఉంచి, ఆ ఆదాయాన్ని కేవలం మైనర్ విద్య, వైద్యం, సంక్షేమం కొరకు మాత్రమే వినియోగించవలెను. మైనర్‌కు 18 సంవత్సరాలు నిండిన వెంటనే పూర్తి నిల్వను వారికి అందజేయవలెను.
        </div>
    `;
  }

  html += `
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION VI</span> నామినేషన్ల కంటే విల్ ప్రాధాన్యత నిబంధన (NOMINATION DIRECTIVE)</h4>
        <p>
          నా బ్యాంక్ ఖాతాలు, ఫిక్స్‌డ్ డిపాజిట్లు, డీమ్యాట్ అకౌంట్లు, మ్యూచువల్ ఫండ్స్ లేదా ఇతర ఆర్థిక ఖాతాలలో నమోదైన 'నామినీ' కేవలం ప్రక్రియ సౌలభ్యం కొరకు మాత్రమేనని స్పష్టం చేస్తున్నాను. ఈ విల్‌లో పేర్కొన్న లబ్ధిదారుల హక్కులే అత్యున్నతమైనవి. ఆస్తులన్నీ ఈ విల్ ప్రకారం నిర్దేశించిన లబ్ధిదారులకే చెందవలెనని మరియు నామినీలు ఇందుకు అవసరమైన రసీదులు, బాండ్లు పూర్తి చేయవలెనని నిర్దేశిస్తున్నాను.
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION VII</span> మిగిలిన ఆస్తుల నిబంధన (RESIDUARY ESTATE)</h4>
        <p>
          ${(() => {
            if (resolvedResiduary && resolvedResiduary.items.length === 1) {
              const single = resolvedResiduary.items[0];
              const b = single.beneficiary;
              return `ఈ విల్‌లో ప్రత్యేకంగా పేర్కొనబడని నా ఇతర బ్యాంక్ నిల్వలు, స్థిర, చర ఆస్తులు లేదా హక్కులు ఏవైనా నా మరణానంతరం మిగిలి ఉంటే, అవి నా స్పష్టమైన అవశిష్ట ఆస్తి సూచన ప్రకారం <strong>${escapeHTML(b.name)}</strong> (${escapeHTML(b.relation || 'లబ్ధిదారుడు')}) గారికి &mdash; ${single.percentage}% వాటాగా చెందుతాయి.`;
            }
            if (resolvedResiduary && resolvedResiduary.items.length > 1) {
              const parts = resolvedResiduary.items.map(item => `<strong>${escapeHTML(item.beneficiary.name)}</strong> (${escapeHTML(item.beneficiary.relation || '')}) &mdash; ${item.percentage}% వాటా`).join(', ');
              return `ఈ విల్‌లో ప్రత్యేకంగా పేర్కొనబడని నా ఇతర బ్యాంక్ నిల్వలు, స్థిర, చర ఆస్తులు లేదా హక్కులు ఏవైనా నా మరణానంతరం మిగిలి ఉంటే, అవి నా స్పష్టమైన అవశిష్ట ఆస్తి సూచన ప్రకారం ఈ నిష్పత్తిలో చెందుతాయి: ${parts}.`;
            }
            return `<strong>[అవశిష్ట ఆస్తి పంపిణీ పేర్కొనబడలేదు]:</strong> మిగిలిన లేదా ప్రత్యేకంగా పేర్కొనని ఆస్తుల పంపిణీకి సంబంధించిన చెల్లుబాటు అయ్యే స్పష్టమైన అవశిష్ట ఆస్తి కేటాయింపును శాసనకర్త ఇంకా పేర్కొనలేదు. తుది విల్ రూపకల్పన లేదా అమలుకు ముందు శాసనకర్త యొక్క స్పష్టమైన సూచనలు (మొత్తం 100%) అవసరం.`;
          })()}
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION VIII</span> ఇతర వ్యక్తుల మినహాయింపు (EXCLUSION OF UNINTENDED HEIRS)</h4>
        <p>
          నేను నా ప్రియమైన కుటుంబ సభ్యులకు తగిన ఆస్తి ఏర్పాటు చేశాను. ఈ విల్‌లో ప్రత్యేకంగా పేర్కొనబడిన లబ్ధిదారులు మినహా, ఇతర ఏ బంధువు లేదా మూడవ వ్యక్తికి నా ఆస్తిపై ఎటువంటి హక్కు గానీ, వాటా గానీ ఉండకూడదని స్పష్టం చేస్తున్నాను.
        </p>
      </div>

      <div class="clause-block signature-section">
        <h4 class="clause-title"><span class="clause-tag">EXECUTION</span> శాసనకర్త సంతకం</h4>
        <p>
          పై తెలిపిన వివరాలన్నీ సత్యమైనవని ధృవీకరిస్తూ ఈ తేది <strong>${currentDate}</strong> న <strong>${executionPlace}</strong> లో శాసనకర్తగా నేను నా సంతకం చేస్తున్నాను.
        </p>
        <div class="testator-execution-deck">
          <div class="testator-sign-box">
            <div class="sign-line"></div>
            <p class="sign-label">శాసనకర్త సంతకం / ముద్ర</p>
            <p class="sign-name">పేరు: ${safeFullName || 'శాసనకర్త'}</p>
            <p style="font-size: 0.78rem; color: #64748b; margin-top: 3px;">సంతకం తేది: ________________________</p>
          </div>
          <div class="thumb-impression-box">
            <span style="font-weight: 600; font-size: 0.8rem; letter-spacing: 0.5px;">ఎడమ చేతి బొటనవేలి ముద్ర (LTI)</span>
            <p style="font-size: 0.75rem; color: #64748b; margin-top: 4px;">(సిరా ప్యాడ్‌తో స్పష్టంగా వేయవలెను)</p>
          </div>
        </div>
      </div>

      <div class="clause-block witness-section">
        <h4 class="clause-title"><span class="clause-tag">ATTESTATION</span> ఇద్దరు సాక్షుల సంతకాలు</h4>
        <p class="witness-intro">
          శాసనకర్త తమ స్వచ్ఛంద నిర్ణయంతో, స్వస్థ చిత్తంతో మా సమక్షంలో సంతకం చేయగా, వారి కోరిక మేరకు, వారి సమక్షంలో మరియు ఒకరి సమక్షంలో మరొకరం సాక్షులుగా సంతకాలు చేస్తున్నాము. మేము 18 సంవత్సరాలు నిండిన స్వతంత్ర సాక్షులమని మరియు ఈ విల్‌లో ఎటువంటి ఆస్తి లబ్ధి పొందే వారము లేదా లబ్ధిదారుల జీవిత భాగస్వాములం కాదని ధృవీకరిస్తున్నాము.
        </p>
        <div class="witness-grid">
          <div class="witness-card">
            <h5 class="witness-title">సాక్షి 1 (WITNESS 1)</h5>
            <p>సంతకం: ________________________________</p>
            <p>పూర్తి పేరు: ${escapeHTML((witnesses[0]?.name || '').trim()) || '_______________________________'}</p>
            <p>తండ్రి / భర్త పేరు: ___________________________</p>
            <p>పూర్తి చిరునామా: ${escapeHTML((witnesses[0]?.address || '').trim()) || '____________________________'}</p>
            <p>ఫోన్ / ఆధార్ / పాన్: ________________________</p>
            <p>తేది: ____________________________________</p>
          </div>
          <div class="witness-card">
            <h5 class="witness-title">సాక్షి 2 (WITNESS 2)</h5>
            <p>సంతకం: ________________________________</p>
            <p>పూర్తి పేరు: ${escapeHTML((witnesses[1]?.name || '').trim()) || '_______________________________'}</p>
            <p>తండ్రి / భర్త పేరు: ___________________________</p>
            <p>పూర్తి చిరునామా: ${escapeHTML((witnesses[1]?.address || '').trim()) || '____________________________'}</p>
            <p>ఫోన్ / ఆధార్ / పాన్: ________________________</p>
            <p>తేది: ____________________________________</p>
          </div>
        </div>
      </div>

      <div class="draft-page-initials-box">
        <span>పేజీల సంతకాల భద్రత:</span>
        <span>శాసనకర్త సంతకం: [ ____________ ]</span>
        <span>సాక్షి 1: [ ____________ ]</span>
        <span>సాక్షి 2: [ ____________ ]</span>
      </div>

      <div class="paper-footer text-center mt-3">
        <small class="text-muted">SmartWill India • భారతీయ వారసత్వ చట్టం 1925 & హిందూ వారసత్వ చట్టం 1956 కి లోబడి రూపొందించబడిన అధికారిక పత్రం</small>
      </div>
    </div>
  `;
  return html;
}

function renderHindiDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, residuary, currentDate, execDetails = {}, trustees = {}, witnesses = []) {
  const executionPlace = escapeHTML((p.willExecutionPlace || p.executionPlace || p.addressCity || '').trim()) || '[निष्पादन स्थान निर्दिष्ट नहीं]';
  const resolvedResiduary = resolveExplicitResiduaryAllocations(residuary, beneficiaries);
  const declaredReligion = (p.religion || '').trim();
  const spouse = beneficiaries.find(b => b && b.relation && b.relation.toLowerCase().includes('spouse'));
  const spouseName = spouse ? escapeHTML(spouse.name).trim() : '';

  let html = `
    <div class="legal-paper-preview">
      <div class="legal-paper-crest">
        <div class="crest-title">अंतिम इच्छा पत्र / वसीयतनामा</div>
        <div class="crest-statute">भारतीय उत्तराधिकार अधिनियम 1925 के अंतर्गत ड्राफ्ट पूर्वावलोकन</div>
      </div>

      <div class="paper-header text-center">
        <h2 class="doc-title">अंतिम इच्छा पत्र / वसीयतनामा (LAST WILL)</h2>
        <p class="doc-subtitle">(भारतीय उत्तराधिकार अधिनियम 1925 के अंतर्गत तैयार पूर्वावलोकन प्रारूप)</p>
      </div>

      <div class="paper-preamble">
        <p>
          ${(() => {
            const parentage = (p.fatherName && p.fatherName.trim())
              ? `, ${p.gender === 'Female' ? 'पुत्री/पत्नी' : 'पुत्र'} ${escapeHTML(p.fatherName.trim())}`
              : '';
            return `मैं, <strong>${safeFullName || '____________________ (वसीयतकर्ता)'}</strong>${parentage}${idStr ? ' [पहचान पत्र: ' + idStr + ']' : ''},`;
          })()}
          निवासी: <strong>${escapeHTML(fullAddress)}</strong>,
          जन्म तिथि: <strong>${escapeHTML(formatIndianDob(p.dob))}</strong>,
          धर्म: <strong>${escapeHTML(declaredReligion || '[निर्दिष्ट नहीं]')}</strong>,
          स्थान: <strong>${executionPlace}</strong>,
          पूर्ण स्वस्थ चित्त, स्मरण शक्ति एवं स्वेच्छा से, बिना किसी दबाव, कपट, प्रलोभन अथवा अनुचित प्रभाव के, इस दस्तावेज़ की सभी शर्तों को भली-भांति पढ़कर व समझकर, इसे अपनी <strong>अंतिम वसीयत (LAST WILL & TESTAMENT)</strong> के रूप में निष्पादित एवं घोषित करता/करती हूँ।
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION I</span> पूर्व वसीयतों का निरस्तीकरण (REVOCATION OF FORMER WILLS)</h4>
        <p>
          मैं इस तिथि से पूर्व अपने द्वारा निष्पादित की गई सभी पूर्व वसीयतों, इच्छा पत्रों, कोडीसिल एवं संबंधित प्रपत्रों को इसके द्वारा पूर्णतः निरस्त करता/करती हूँ तथा इसे ही अपनी एकमात्र वैध वसीयत घोषित करता/करती हूँ।
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION II</span> स्वस्थ चित्त एवं स्वेच्छा की घोषणा (SOUND DISPOSING MIND)</h4>
        <p>
          मैं यह घोषित करता/करती हूँ कि मैं शारीरिक एवं मानसिक रूप से पूर्णतः स्वस्थ हूँ। मैं अपनी संपत्तियों की प्रकृति व मूल्य और अपने आश्रित उत्तराधिकारियों के भविष्य को पूर्णतः समझते हुए स्वेच्छा से यह वसीयत निष्पादित कर रहा/रही हूँ।
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION III</span> स्वअर्जित संपत्ति की घोषणा (SELF-ACQUIRED PROPERTY)</h4>
        <p>
          मैं स्पष्ट रूप से घोषित करता/करती हूँ कि इस वसीयत में वर्णित समस्त संपत्तियां मेरी व्यक्तिगत कमाई एवं निवेशों द्वारा अर्जित "स्वअर्जित संपत्तियां" (Self-Acquired Properties) हैं (अथवा हिंदू उत्तराधिकार अधिनियम 1956 की धारा 8 के अंतर्गत पूर्ण एवं अनन्य स्वामित्व के साथ प्राप्त हुई हैं)। इन पर किसी भी संयुक्त परिवार (HUF) अथवा पैतृक अधिकार का दावा नहीं है। अतः धारा 30 के अधीन मुझे इनके निस्तारण का पूर्ण विधिक अधिकार प्राप्त है।
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION IV</span> निष्पादक की नियुक्ति एवं व्यापक अधिकार (POWERS OF EXECUTOR)</h4>
        <p>
  `;

  if (execName) {
    const hiLabels = { parentPrefix: 'पिता/अभिभावक:', agePrefix: 'उम्र लगभग', ageSuffix: 'वर्ष', addressPrefix: 'निवासी:' };
    const execKYC = buildExecutorKycLine(execName, execRel, execDetails.father, execDetails.age, execDetails.address, 'कानूनी प्रतिनिधि', hiLabels);
    const altExecKYC = altExecName
      ? buildExecutorKycLine(altExecName, altExecRel, execDetails.altFather, execDetails.altAge, execDetails.altAddress, 'कानूनी प्रतिनिधि', hiLabels)
      : '';

    html += `
          मेरे उपरांत मेरी संपत्तियों का वितरण इस वसीयत के अनुसार कराने हेतु मैं <strong>${execKYC}</strong> को अपना निष्पादक (Executor) नियुक्त करता/करती हूँ।
    `;
    if (altExecName) {
      html += `
          यदि उक्त निष्पादक कार्य करने में असमर्थ रहें, तो <strong>${altExecKYC}</strong> वैकल्पिक निष्पादक (Alternate Executor) होंगे।
      `;
    }
    html += `
          <p style="margin-top: 1rem; margin-bottom: 0.6rem; font-weight: 600;">मैं अपने निष्पादक को निम्नलिखित समस्त विधिक व प्रशासनिक अधिकार प्रदान करता/करती हूँ:</p>
          <ul class="executor-powers-list">
            <li>• <strong>(क) प्रभार एवं नियंत्रण:</strong> मेरी समस्त चल एवं अचल संपत्तियों, मूल विलेखों, बैंक खातों एवं लॉकरों का प्रभार प्राप्त करना;</li>
            <li>• <strong>(ख) विधिक हस्तांतरण:</strong> बैंकों, वित्तीय संस्थानों, सब-रजिस्ट्रार एवं स्थानीय राजस्व प्राधिकरणों के समक्ष उपस्थित होकर नामान्तरण (Mutation) एवं हस्तांतरण पूर्ण कराना;</li>
            <li>• <strong>(ग) देयताओं का निपटान:</strong> सर्वप्रथम अवशिष्ट अथवा उपलब्ध तरल संपत्ति से मेरे वैध ऋणों, अंतिम संस्कार व्यय एवं प्रशासनिक शुल्कों का भुगतान करना;</li>
            <li>• <strong>(घ) कर-दायित्व:</strong> मेरा अंतिम आयकर रिटर्न (ITR) दाखिल कर समस्त विधिक कर-देयताएं चुकाना;</li>
            <li>• <strong>(ङ) भार/ऋण नियम (Encumbrance Rule):</strong> यदि किसी संपत्ति पर गृह-ऋण या बंधक है, तो वह संबंधित लाभार्थी पर उनके आनुपातिक हिस्से के अनुसार भारित होगा, जब तक कि वह ऋण-सुरक्षा बीमा द्वारा चुकता न हो जाए;</li>
            <li>• <strong>(च) व्यय प्रतिपूर्ति:</strong> निष्पादक को इस कार्य हेतु वास्तविक व उचित व्ययों की प्रतिपूर्ति मेरी संपत्ति से प्राप्त करने का अधिकार होगा (बिना किसी पारिश्रमिक के);</li>
            <li>• <strong>(छ) न्यायालयीन प्रक्रिया:</strong> आवश्यक होने पर इस वसीयत का प्रोबेट (Probate) अथवा लेटर्स ऑफ एडमिनिस्ट्रेशन प्राप्त करने हेतु सक्षम न्यायालय में आवेदन करना।</li>
          </ul>
    `;
  } else {
    html += `
          भारतीय उत्तराधिकार अधिनियम 1925 के प्रावधानों के तहत, मैंने कोई निजी निष्पादक नियुक्त नहीं किया है। मेरी संपत्ति का प्रबंधन मेरे उत्तराधिकारियों द्वारा आपसी सहमति से किया जाएगा।
    `;
  }

  html += `
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION V</span> संपत्ति आवंटन अनुसूची एवं उत्तरजीविता नियम</h4>
        <p>मेरी चल एवं अचल संपत्तियों का अधिकार मेरे उपरांत निम्नलिखित रूप से मेरे उत्तराधिकारियों को दिया जाए:</p>
  `;

  if (assets.length === 0) {
    html += `<p class="text-muted italic-note">कोई विशिष्ट संपत्ति दर्ज नहीं। अवशिष्ट संपत्ति नियम (खंड 7) लागू होगा।</p>`;
  } else {
    assets.forEach((asset, idx) => {
      const safeType = escapeHTML(asset.type || 'संपत्ति');
      const safeDesc = escapeHTML(asset.desc || 'विवरण');
      const approxVal = asset.value ? ` (अनुमानित मूल्य: ₹${Number(asset.value).toLocaleString('en-IN')})` : '';
      const isImmovable = safeType.includes('Property') || safeType.includes('Land') || safeType.includes('अचल') || safeType.includes('मकान') || safeType.includes('फ्लैट');

      html += `
        <div class="draft-asset-item">
          <div class="draft-asset-header">
            <span>संपत्ति #${idx + 1} [${safeType}]: ${safeDesc}</span>
            <span style="font-weight: 500; font-size: 0.8rem; color: #64748b;">${approxVal}</span>
          </div>
          ${isImmovable ? `
            <div class="draft-protective-proviso" style="margin: 6px 0 10px; padding: 6px 12px; background: rgba(223, 183, 108, 0.12); border-left: 3px solid #dfb76c; font-style: italic; color: #475569;">
              शर्त/निबंधन: यह आवासीय संपत्ति ${spouseName ? `मेरे जीवनसाथी ${spouseName}` : 'नामित उत्तराधिकारियों'} के संपूर्ण जीवनकाल में उनकी स्पष्ट लिखित सहमति के बिना किसी भी परिस्थिति में न तो विभाजित की जाएगी, न बेची जाएगी और न ही किसी प्रकार गिरवी/बंधक रखी जाएगी। उन्हें इसमें संपूर्ण जीवनकाल निर्बाध निवास का अधिकार प्राप्त होगा।
            </div>
          ` : ''}
          <ul class="draft-alloc-list">
      `;

      const allocs = asset.allocations || [];
      if (allocs.length === 0) {
        html += `<li>• <span class="alloc-badge">100% हिस्सा</span> सभी उत्तराधिकारियों में बराबर बंटेगा।</li>`;
      } else {
        allocs.forEach(alloc => {
          const ben = beneficiaries.find(b => b.id === alloc.beneficiaryId);
          const benName = ben ? `${escapeHTML(ben.name)} (${escapeHTML(ben.relation || 'उत्तराधिकारी')})` : 'उत्तराधिकारी';
          const benId = (ben && ben.idType && ben.idDigits) ? ` [${escapeHTML(ben.idType)}: XXXX-${escapeHTML(ben.idDigits)}]` : '';
          html += `<li>• <span class="alloc-badge">${alloc.percentage}% पूर्ण हिस्सा</span> <strong>${benName}</strong>${benId} को दिया जाता है।</li>`;
        });
      }

      html += `
          </ul>
        </div>
      `;
    });

    html += `
        <div class="draft-subclause-box">
          <strong>उत्तरजीविता एवं सुरक्षित हस्तांतरण नियम (30-दिवसीय नियम / Anti-Lapse):</strong><br>
          यदि मेरे किसी नामित उत्तराधिकारी का स्वर्गवास मुझसे पूर्व हो जाता है या वे मेरे 30 दिन पश्चात तक जीवित नहीं रहते, तो उनका हिस्सा उनके विधिक वंशजों (per stirpes - शाखा अनुसार) को समान रूप से प्राप्त होगा। वंशज न होने पर शेष जीवित उत्तराधिकारियों में बराबर बांटा जाएगा। यदि सभी उत्तराधिकारी एवं उनके वंशज 30 दिनों के भीतर दुर्भाग्यवश दिवंगत हो जाते हैं, तो मेरी संपूर्ण संपत्ति बिना किसी लावारिस स्थिति (intestacy) के प्रधानमंत्री राष्ट्रीय राहत कोष (PMNRF / PM CARES) को धर्मार्थ एवं लोकहित में समर्पित होगी।
        </div>

        <div class="draft-subclause-box">
          <strong>नाबालिग उत्तराधिकारी संरक्षण एवं टेस्टामेंटरी ट्रस्ट (Minority Protection Trust):</strong><br>
          यदि कोई उत्तराधिकारी मेरी मृत्यु के समय नाबालिग (18 वर्ष से कम) है:<br>
          • <strong>(क) प्राथमिक ट्रस्टी:</strong> ${trustees.primary ? `उनका हिस्सा मेरे द्वारा स्पष्ट रूप से नामित प्राथमिक टेस्टामेंटरी ट्रस्टी <strong>${trustees.primary}</strong> को ट्रस्ट में सौंपा जाएगा।` : `<strong>[ट्रस्टी नियुक्ति निर्दिष्ट नहीं है]:</strong> नाबालिग के हिस्से के प्रबंधन हेतु प्राथमिक ट्रस्टी का पूर्ण विवरण एवं स्पष्ट नियुक्ति वसीयतकर्ता द्वारा अलग से प्रदान की जानी और विधिक रूप से सत्यापित की जानी आवश्यक है (निष्पादक अथवा उत्तराधिकारी के उल्लेख से ट्रस्टी की नियुक्ति का अनुमान नहीं लगाया जाता)।`}<br>
          • <strong>(ख) स्थानापन्न ट्रस्टी:</strong> ${trustees.alternate ? `यदि वे असमर्थ हों, तो मेरे द्वारा स्पष्ट रूप से नामित <strong>${trustees.alternate}</strong> स्थानापन्न ट्रस्टी के रूप में कार्य करेंगे।` : `<strong>[स्थानापन्न ट्रस्टी निर्दिष्ट नहीं है]:</strong> वैकल्पिक ट्रस्टी की नियुक्ति वसीयतकर्ता द्वारा स्पष्ट रूप से दी जानी और अंतिम निष्पादन से पहले विधिक रूप से सत्यापित की जानी आवश्यक है।`}<br>
          • <strong>(ग) अधिकार व कर्तव्य:</strong> ट्रस्टी बिना किसी पारिश्रमिक के नाबालिग के हिस्से को सुरक्षित बैंक सावधि जमा (FD) अथवा सरकारी प्रतिभूतियों में रखेंगे और केवल उनकी उच्च शिक्षा, स्वास्थ्य एवं कल्याण हेतु ही व्यय करेंगे। 18 वर्ष की आयु पूर्ण होने पर संपूर्ण संचित राशि उन्हें पूर्ण स्वामित्व के साथ सौंप दी जाएगी।
        </div>
    `;
  }

  html += `
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION VI</span> नामांकन पर वसीयत की सर्वोच्चता (NOMINATION DIRECTIVE)</h4>
        <p>
          मैं यह स्पष्ट करता/करती हूँ कि मेरे किसी भी बैंक खाते, सावधि जमा, डीमैट खाते, म्यूचुअल फंड आदि में उल्लिखित 'नॉमिनी' केवल प्रशासनिक सुविधा हेतु है। इस वसीयत में नामित उत्तराधिकारियों के विधिक अधिकार ही मान्य होंगे और नॉमिनी इस वसीयत के अनुसार संपत्तियों का हस्तांतरण पूर्ण कराने हेतु बाध्य होंगे।
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION VII</span> अवशिष्ट संपत्ति नियम (RESIDUARY ESTATE)</h4>
        <p>
          ${(() => {
            if (resolvedResiduary && resolvedResiduary.items.length === 1) {
              const single = resolvedResiduary.items[0];
              const b = single.beneficiary;
              return `इस वसीयत में विशेष रूप से उल्लेख न की गई मेरी अन्य कोई भी संपत्ति मेरी स्पष्ट अवशिष्ट संपत्ति निर्देश के अनुसार <strong>${escapeHTML(b.name)}</strong> (${escapeHTML(b.relation || 'उत्तराधिकारी')}) को &mdash; ${single.percentage}% हिस्सा के रूप में प्राप्त होगी।`;
            }
            if (resolvedResiduary && resolvedResiduary.items.length > 1) {
              const parts = resolvedResiduary.items.map(item => `<strong>${escapeHTML(item.beneficiary.name)}</strong> (${escapeHTML(item.beneficiary.relation || '')}) &mdash; ${item.percentage}% हिस्सा`).join(', ');
              return `इस वसीयत में विशेष रूप से उल्लेख न की गई मेरी अन्य समस्त संपत्तियां मेरी स्पष्ट अवशिष्ट संपत्ति निर्देश के अनुसार निर्धारित अनुपात में वितरित की जाएंगी: ${parts}।`;
            }
            return `<strong>[अवशिष्ट संपत्ति वितरण निर्दिष्ट नहीं है]:</strong> शेष अथवा विशेष रूप से उल्लिखित न की गई संपत्तियों के वितरण के लिए वसीयतकर्ता द्वारा कोई वैध स्पष्ट अवशिष्ट आवंटन निर्दिष्ट नहीं किया गया है। अंतिम वसीयत निर्माण या निष्पादन से पूर्व वसीयतकर्ता के स्पष्ट निर्देश (कुल 100%) आवश्यक हैं।`;
          })()}
        </p>
      </div>

      <div class="clause-block">
        <h4 class="clause-title"><span class="clause-tag">SECTION VIII</span> अन्य उत्तराधिकारियों का विवर्जन (EXCLUSION OF OTHERS)</h4>
        <p>
          मैंने अपनी समस्त संपत्तियों का वितरण अपने परिजनों के कल्याण हेतु सोच-समझकर किया है। इस वसीयत में नामित उत्तराधिकारियों के अतिरिक्त, मेरे किसी अन्य रिश्तेदार अथवा तृतीय पक्ष का मेरी संपत्तियों पर कोई अधिकार अथवा दावा मान्य नहीं होगा।
        </p>
      </div>

      <div class="clause-block signature-section">
        <h4 class="clause-title"><span class="clause-tag">EXECUTION</span> वसीयतकर्ता के हस्ताक्षर</h4>
        <p>
          इसके साक्ष्य स्वरूप, मैंने आज दिनांक <strong>${currentDate}</strong> को <strong>${executionPlace}</strong> में अपनी पूर्ण सहमति एवं स्वस्थ चित्त से इस वसीयत पर अपने हस्ताक्षर किए हैं।
        </p>
        <div class="testator-execution-deck">
          <div class="testator-sign-box">
            <div class="sign-line"></div>
            <p class="sign-label">वसीयतकर्ता के हस्ताक्षर / अंगूठे का निशान</p>
            <p class="sign-name">नाम: ${safeFullName || 'वसीयतकर्ता'}</p>
            <p style="font-size: 0.78rem; color: #64748b; margin-top: 3px;">हस्ताक्षर दिनांक: ________________________</p>
          </div>
          <div class="thumb-impression-box">
            <span style="font-weight: 600; font-size: 0.8rem; letter-spacing: 0.5px;">बाएं अंगूठे का निशान (LTI)</span>
            <p style="font-size: 0.75rem; color: #64748b; margin-top: 4px;">(स्याही पैड से स्पष्ट निशान लगाएं)</p>
          </div>
        </div>
      </div>

      <div class="clause-block witness-section">
        <h4 class="clause-title"><span class="clause-tag">ATTESTATION</span> दो स्वतंत्र गवाहों द्वारा सत्यापन</h4>
        <p class="witness-intro">
          वसीयतकर्ता ने हमारे समक्ष इस वसीयत पर हस्ताक्षर किए और हमने उनके अनुरोध पर, उनकी उपस्थिति में तथा एक-दूसरे की उपस्थिति में स्वतंत्र गवाह के रूप में हस्ताक्षर किए हैं। हम पुष्टि करते हैं कि हमारी आयु 18 वर्ष से अधिक है तथा हम इस वसीयत में न तो लाभार्थी हैं और न ही किसी लाभार्थी के जीवनसाथी हैं।
        </p>
        <div class="witness-grid">
          <div class="witness-card">
            <h5 class="witness-title">गवाह 1 (WITNESS 1)</h5>
            <p>हस्ताक्षर: ________________________________</p>
            <p>पूरा नाम: ${escapeHTML((witnesses[0]?.name || '').trim()) || '_______________________________'}</p>
            <p>पिता / पति का नाम: ________________________</p>
            <p>स्थाई पता: ${escapeHTML((witnesses[0]?.address || '').trim()) || '_______________________________'}</p>
            <p>फोन / आधार / पैन: ________________________</p>
            <p>दिनांक: ___________________________________</p>
          </div>
          <div class="witness-card">
            <h5 class="witness-title">गवाह 2 (WITNESS 2)</h5>
            <p>हस्ताक्षर: ________________________________</p>
            <p>पूरा नाम: ${escapeHTML((witnesses[1]?.name || '').trim()) || '_______________________________'}</p>
            <p>पिता / पति का नाम: ________________________</p>
            <p>स्थाई पता: ${escapeHTML((witnesses[1]?.address || '').trim()) || '_______________________________'}</p>
            <p>फोन / आधार / पैन: ________________________</p>
            <p>दिनांक: ___________________________________</p>
          </div>
        </div>
      </div>

      <div class="draft-page-initials-box">
        <span>पृष्ठ [ ___ ] / [ ___ ]</span>
        <span>वसीयतकर्ता: [ ____________ ]</span>
        <span>गवाह 1: [ ____________ ]</span>
        <span>गवाह 2: [ ____________ ]</span>
      </div>
    </div>
  `;
  return html;
}

/**
 * Open Draft Modal and populate current state
 */
export function openDraftPreviewModal(preferredLang) {
  const modal = document.getElementById('draftPreviewModal');
  if (!modal) return;

  const currentAppLang = getState().lang || currentLang || 'en';
  activeDraftLang = preferredLang || currentAppLang;

  // Sync active state on draft lang tabs
  document.querySelectorAll('.draft-lang-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.draftLang === activeDraftLang);
  });

  updateDraftContainer();

  // Track draft preview modal opened
  try {
    trackDraftPreviewOpened(activeDraftLang);
  } catch (analyticsErr) {}

  modal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

/**
 * Close Draft Modal
 */
export function closeDraftPreviewModal() {
  const modal = document.getElementById('draftPreviewModal');
  if (!modal) return;
  modal.classList.add('hidden');
  document.body.style.overflow = '';
}

/**
 * Updates the modal paper content
 */
export function updateDraftContainer() {
  const container = document.getElementById('draftDocumentContainer');
  if (!container) return;
  const state = getState();
  container.innerHTML = renderDraftContent(state, activeDraftLang);
}

/**
 * Print the draft view
 */
export function printDraftDocument() {
  const container = document.getElementById('draftDocumentContainer');
  if (!container) {
    window.print();
    return;
  }

  const printWindow = window.open('', '_blank', 'width=850,height=900');
  if (printWindow) {
    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>SmartWill India — Draft Legal Will Preview</title>
        <style>
          body { font-family: 'Times New Roman', serif; padding: 30px; color: #111; line-height: 1.6; }
          .legal-paper-preview { max-width: 750px; margin: 0 auto; position: relative; }
          .paper-watermark {
            position: fixed; top: 40%; left: 15%; font-size: 50px;
            color: rgba(0,0,0,0.07); transform: rotate(-35deg);
            font-weight: bold; pointer-events: none; text-align: center;
          }
          h2.doc-title { text-align: center; margin-bottom: 4px; font-size: 20px; text-transform: uppercase; }
          .doc-subtitle { text-align: center; font-style: italic; margin-bottom: 22px; font-size: 13px; color: #444; }
          .clause-block { margin-top: 18px; margin-bottom: 14px; }
          .clause-title { font-size: 14px; font-weight: bold; margin-bottom: 6px; border-bottom: 1px solid #ccc; padding-bottom: 2px; }
          .draft-asset-item { margin: 8px 0; padding: 6px 10px; background: #f8f8f8; border-left: 3px solid #333; }
          .draft-alloc-list { margin: 4px 0; padding-left: 18px; }
          .witness-grid { display: flex; justify-content: space-between; margin-top: 18px; }
          .witness-card { width: 48%; border: 1px solid #777; padding: 10px; font-size: 11px; line-height: 1.8; }
          .testator-sign-box { margin-top: 25px; border-top: 1px dashed #666; width: 280px; padding-top: 6px; }
          .clause-block, .draft-asset-split-card, .witness-grid, .witness-notarial-card, .execution-signature-grid, .testator-signature-block, .lti-box, .page-auth-safeguard {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          h2, h3, h4, .clause-title, .section-number-tag {
            break-after: avoid;
            page-break-after: avoid;
          }
          @media print {
            body { padding: 0; }
            @page {
              size: A4 portrait;
              margin: 15mm 15mm 18mm 15mm;
            }
          }
        </style>
      </head>
      <body>
        ${container.innerHTML}
      </body>
      </html>
    `);
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => {
      printWindow.print();
      printWindow.close();
    }, 400);
  } else {
    window.print();
  }
}

/**
 * Advance to Step 6 from preview modal
 */
export function handleProceedFromDraft() {
  closeDraftPreviewModal();
  const confirmCheckbox = document.getElementById('confirmCheckbox');

  if (!confirmCheckbox || !confirmCheckbox.checked) {
    showToast('warning', t('toast.soundMindRequiredTitle') || 'Declaration Required', t('toast.soundMindRequiredDesc') || 'Please accept the Sound Mind declaration to proceed to Step 6.');
    if (confirmCheckbox) {
      confirmCheckbox.scrollIntoView({ behavior: 'smooth', block: 'center' });
      confirmCheckbox.focus();
      const parentLabel = confirmCheckbox.closest('.confirm-checkbox') || confirmCheckbox.parentElement;
      if (parentLabel) {
        parentLabel.classList.add('input-error-highlight');
        setTimeout(() => parentLabel.classList.remove('input-error-highlight'), 3000);
      }
    }
    return;
  }

  WizardController.next();
}

/**
 * Initialize all Draft Preview event listeners
 */
export function initDraftPreview() {
  const previewBtn = document.getElementById('previewDraftBtn');
  if (previewBtn) {
    previewBtn.addEventListener('click', (e) => {
      e.preventDefault();
      openDraftPreviewModal();
    });
  }

  const closeBtn = document.getElementById('closeDraftModalBtn');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeDraftPreviewModal);
  }

  const closeFooterBtn = document.getElementById('closeDraftModalFooterBtn');
  if (closeFooterBtn) {
    closeFooterBtn.addEventListener('click', closeDraftPreviewModal);
  }

  const modal = document.getElementById('draftPreviewModal');
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        closeDraftPreviewModal();
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
      closeDraftPreviewModal();
    }
  });

  // Language switcher inside draft modal
  document.querySelectorAll('.draft-lang-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const selectedLang = btn.dataset.draftLang;
      if (selectedLang) {
        activeDraftLang = selectedLang;
        document.querySelectorAll('.draft-lang-btn').forEach(b => {
          b.classList.toggle('active', b === btn);
        });
        updateDraftContainer();
      }
    });
  });

  const printBtn = document.getElementById('printDraftBtn');
  if (printBtn) {
    printBtn.addEventListener('click', printDraftDocument);
  }

  const proceedBtn = document.getElementById('draftProceedToStep6Btn');
  if (proceedBtn) {
    proceedBtn.addEventListener('click', handleProceedFromDraft);
  }
}

// Global window exposure for console or inline access
if (typeof window !== 'undefined') {
  window.openDraftPreviewModal = openDraftPreviewModal;
  window.closeDraftPreviewModal = closeDraftPreviewModal;
}
