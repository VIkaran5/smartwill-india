/**
 * SmartWill India — Pure Step 5 Witness Validation & Early v1 Support Detection
 *
 * Shared across client wizard UI, guards, Step 2/5 notices, and Step 6 checkout lock.
 * Strictly mirrors existing server rules in:
 *  - api/_lib/validation/executionReadinessValidator.js (witnesses, SMA, Muslim)
 *  - js/legal/personalLawRouter.js (Muslim, SMA, presidency towns Mumbai/Chennai/Kolkata)
 * Does NOT weaken or replace any server rule.
 */

const PLACEHOLDER_STRINGS = new Set([
  'n/a', 'na', 'none', 'null', 'undefined', 'tbd', 'test', 'sample', 'dummy'
]);

const PRESIDENCY_CITY_RE = /\b(mumbai|bombay|chennai|madras|kolkata|calcutta)\b/i;

const IMMOVABLE_TERMS = [
  'real estate', 'land', 'plot', 'house', 'flat', 'apartment', 'villa', 'penthouse',
  'shop', 'office', 'commercial', 'residential', 'godown', 'warehouse', 'shed',
  'building', 'bungalow', 'farmhouse', 'premises', 'property', 'site', 'factory', 'unit'
];

function isPlainRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isSubstantiveString(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return !PLACEHOLDER_STRINGS.has(trimmed.toLowerCase());
}

function parseStrictNonNegativeAge(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= 130 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d{1,3}$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 130 ? parsed : null;
  }
  return null;
}

/**
 * Validates attesting witnesses on Step 5 strictly matching executionReadinessValidator.js.
 * Optional address matches server rules (recommended in UI, optional in validator).
 */
export function validateWitnesses(witnesses, testatorFullName = '') {
  if (!Array.isArray(witnesses) || witnesses.length === 0) {
    return {
      ok: false,
      code: 'ERR_INSUFFICIENT_WITNESSES',
      field: 'witness1Name',
      message: 'Section 63(c) requires two distinct attesting witnesses.'
    };
  }
  if (witnesses.length < 2) {
    return {
      ok: false,
      code: 'ERR_INSUFFICIENT_WITNESSES',
      field: 'witness2Name',
      message: 'Please enter the full legal name of the second attesting witness.'
    };
  }

  const testatorLower = String(testatorFullName || '').trim().toLowerCase();
  const seenWitnessNames = new Set();

  for (let i = 0; i < witnesses.length; i += 1) {
    const w = witnesses[i];
    const fieldId = i === 0 ? 'witness1Name' : (i === 1 ? 'witness2Name' : 'witness1Name');
    if (!isPlainRecord(w) || !isSubstantiveString(w.name)) {
      return {
        ok: false,
        code: 'ERR_WITNESSES_MALFORMED',
        field: fieldId,
        message: `Witness ${i + 1} must have a valid non-empty, non-placeholder full legal name.`
      };
    }
    const witLower = w.name.trim().toLowerCase();
    if (testatorLower && witLower === testatorLower) {
      return {
        ok: false,
        code: 'ERR_TESTATOR_AS_WITNESS',
        field: fieldId,
        message: 'You cannot act as your own attesting witness under Section 63(c).'
      };
    }
    if (seenWitnessNames.has(witLower)) {
      return {
        ok: false,
        code: 'ERR_DUPLICATE_WITNESS',
        field: fieldId,
        message: 'Both witnesses must be two distinct individuals with different names.'
      };
    }
    seenWitnessNames.add(witLower);

    if (w.age !== undefined && w.age !== null && w.age !== '') {
      const witAge = parseStrictNonNegativeAge(w.age);
      if (witAge === null || witAge < 18) {
        return {
          ok: false,
          code: 'ERR_WITNESS_INCOMPETENT',
          field: fieldId,
          message: `Witness ${i + 1} must be an adult at least 18 years of age.`
        };
      }
    }
  }

  return { ok: true, code: null, field: null, message: null };
}

/**
 * Returns non-blocking advisory warning strings when an entered witness name
 * matches a declared beneficiary (Section 67, Indian Succession Act, 1925).
 */
export function findBeneficiaryWitnessWarnings(witnesses, beneficiaries, lang = 'en') {
  if (!Array.isArray(witnesses) || !Array.isArray(beneficiaries)) return [];
  const benNames = new Set(
    beneficiaries
      .filter((b) => isPlainRecord(b) && isSubstantiveString(b.name))
      .map((b) => b.name.trim().replace(/\s+/g, ' ').toLowerCase())
  );
  if (benNames.size === 0) return [];
  const warnings = [];
  for (let i = 0; i < witnesses.length; i += 1) {
    const w = witnesses[i];
    if (!isPlainRecord(w) || !isSubstantiveString(w.name)) continue;
    const norm = w.name.trim().replace(/\s+/g, ' ').toLowerCase();
    if (benNames.has(norm)) {
      const displayName = w.name.trim();
      if (lang === 'te') {
        warnings.push(
          `సాక్షి ${i + 1} (${displayName}) లబ్ధిదారుని పేరుతో సరిపోలుతోంది. సెక్షన్ 67 ప్రకారం, లబ్ధిదారుడు లేదా వారి జీవిత భాగస్వామి సాక్షిగా ఉండకూడదు.`
        );
      } else if (lang === 'hi') {
        warnings.push(
          `गवाह ${i + 1} (${displayName}) लाभार्थी के नाम से मेल खाता है। धारा 67 के तहत लाभार्थी या उनके जीवनसाथी को गवाह नहीं बनाया जाना चाहिए।`
        );
      } else {
        warnings.push(
          `Witness ${i + 1} (${displayName}) matches a beneficiary. Under Section 67, a beneficiary or their spouse should NOT act as a witness.`
        );
      }
    }
  }
  return warnings;
}

/**
 * Detects Mumbai/Bombay, Chennai/Madras, or Kolkata/Calcutta using whole-word boundaries.
 */
export function detectPresidencyCitySignal(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { detected: false, city: null };
  }
  const m = PRESIDENCY_CITY_RE.exec(text);
  if (!m) return { detected: false, city: null };
  const raw = m[1].toLowerCase();
  const city = raw.charAt(0).toUpperCase() + raw.slice(1);
  return { detected: true, city };
}

function isLikelyImmovableAsset(asset) {
  if (!isPlainRecord(asset)) return false;
  if (asset.type === 'Property / Land') return true;
  if (asset.isImmovable === true || asset.immovableProperty === true || asset.immovable === true) return true;
  const combined = `${asset.type || ''} ${asset.desc || ''} ${asset.name || ''} ${asset.category || ''}`.toLowerCase();
  return IMMOVABLE_TERMS.some((term) => combined.includes(term));
}

export function detectPresidencyCityInAssets(assets) {
  if (!Array.isArray(assets)) return { detected: false, city: null, assetId: null };
  for (const a of assets) {
    if (!isLikelyImmovableAsset(a)) continue;
    const d = isPlainRecord(a.details) ? a.details : {};
    const combined = [
      d.city, d.locality, d.unitNo, d.subRegistrarOffice, d.address,
      a.location, a.city, a.addressCity, a.state, a.desc
    ].filter((v) => typeof v === 'string' && v.trim()).join(' ');
    const hit = detectPresidencyCitySignal(combined);
    if (hit.detected) {
      return { detected: true, city: hit.city, assetId: a.id ?? null };
    }
  }
  return { detected: false, city: null, assetId: null };
}

/**
 * Returns early v1 unsupported reasons for display on Step 1/2/5/6 and payment lock.
 * Server-side rules remain authoritative and unchanged.
 */
export function getV1UnsupportedReasons(willData = {}) {
  const safe = isPlainRecord(willData) ? willData : {};
  const p = isPlainRecord(safe.personal) ? safe.personal : {};
  const reasons = [];

  const relLower = String(p.religion || '').trim().toLowerCase();
  if (relLower.includes('muslim') || relLower.includes('islam')) {
    reasons.push({
      code: 'ERR_V1_UNSUPPORTED_MUSLIM',
      title: 'Muslim Wills Not Supported in v1',
      message: 'Muslim Wills are not supported in SmartWill v1 yet. Payment is unavailable until Shariat personal-law support is released.'
    });
  }

  const isSma = p.isSpecialMarriageAct === true ||
    p.civilMarriage === true ||
    p.marriageRegime === 'SPECIAL_MARRIAGE_ACT_1954' ||
    p.marriageAct === 'SPECIAL_MARRIAGE_ACT';
  if (isSma) {
    reasons.push({
      code: 'ERR_V1_UNSUPPORTED_SMA',
      title: 'Special Marriage Act Marriages Not Supported in v1',
      message: 'Marriages registered under the Special Marriage Act, 1954 require documentary verification and are not supported in SmartWill v1 yet.'
    });
  } else if (p.isSpecialMarriageAct !== false) {
    reasons.push({
      code: 'ERR_V1_SMA_ANSWER_REQUIRED',
      title: 'Special Marriage Act Answer Required',
      message: 'Please answer the Special Marriage Act, 1954 question in Step 1 (Yes or No) before proceeding to payment.'
    });
  }

  const cityHit = detectPresidencyCitySignal(p.addressCity || '');
  const execHit = detectPresidencyCitySignal(p.willExecutionPlace || p.executionPlace || '');
  const assetHit = detectPresidencyCityInAssets(safe.assets);
  const matchedCity = cityHit.city || execHit.city || assetHit.city;
  if (matchedCity) {
    reasons.push({
      code: 'ERR_V1_UNSUPPORTED_PRESIDENCY_CITY',
      city: matchedCity,
      title: `${matchedCity} Cases Not Supported in v1`,
      message: `Wills involving ${matchedCity} (historical presidency town under Section 57 of the Indian Succession Act, 1925) require advocate verification and are not supported in SmartWill v1 yet.`
    });
  }

  return reasons;
}
