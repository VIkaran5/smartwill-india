/* Draft Serializer, Versioning & Migration Service for SmartWill India */

export const CURRENT_SCHEMA_VERSION = 7;

export function getDeviceId() {
  let devId = localStorage.getItem('smartwill_device_id');
  if (!devId) {
    devId = 'dev_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    localStorage.setItem('smartwill_device_id', devId);
  }
  return devId;
}


const SUPPORTED_LANGS = new Set(['en', 'te', 'hi']);
const PLAIN_PROTOTYPE_BLOCKED = new Set(['__proto__', 'constructor', 'prototype']);

const GOA_PERSONAL_TRIGGER_BOOL_KEYS = Object.freeze([
  'parentsPortugueseRegime',
  'parentsCivilCode1867',
  'parentsRestOfIndiaGoverned',
  'parentsGovernedByRestOfIndiaLaw',
  'fatherPortugueseRegime',
  'motherPortugueseRegime',
  'pre1961PortugueseRegime',
  'hasGoaAncestryClaim',
  'hasGoaProperty',
  'isConsularOrDiplomaticPosting',
  'isTemporaryMilitaryPosting',
  'isGovernmentPosting',
  'statutoryElectionClauseD',
  'statutoryElectionGoa',
  'tenYearResidencyClaim',
  'marriageToGoanClaim',
  'isAdopted',
  'isDamanOrDiuConnection'
]);

const PERSONAL_EVIDENCE_OBJECT_KEYS = Object.freeze([
  'adoptionEvidence',
  'adoptiveParentsEvidence',
  'citizenshipEvidence',
  'clauseAEvidence',
  'clauseBEvidence',
  'clauseCEvidence',
  'clauseDEvidence',
  'clauseEEvidence',
  'clauseFEvidence',
  'clauseGEvidence',
  'electionEvidence',
  'foundlingEvidence',
  'jurisdictionEvidence',
  'optOutEvidence',
  'parentsCivilCodeEvidence',
  'parentsRestOfIndiaEvidence',
  'permanentResidenceEvidence',
  'postingEvidence',
  'pre1961Evidence'
]);

const ASSET_DETAIL_FIELDS = Object.freeze({
  'Bank Account / FD': ['bankName', 'accType', 'last4', 'branch', 'legacyDesc'],
  'Bank Account': ['bankName', 'accType', 'last4', 'branch', 'legacyDesc'],
  Bank: ['bankName', 'accType', 'last4', 'branch', 'legacyDesc'],
  'Property / Land': [
    'propType', 'unitNo', 'flatNo', 'locality', 'city', 'surveyNo', 'ownershipShare',
    'titleDocType', 'registrationNumber', 'subRegistrarOffice', 'registrationDate', 'legacyDesc',
    'boundaries', 'isInherited', 'hasPartitionDeed', 'isAllottedToTestator', 'partitionDetails'
  ],
  'Mutual Funds / Stocks': ['platform', 'clientId', 'legacyDesc'],
  'Gold / Jewelry': ['weight', 'location', 'legacyDesc'],
  'Insurance Policy': ['provider', 'policyType', 'policyNo', 'legacyDesc'],
  Vehicle: ['vehicleType', 'makeModel', 'regNo', 'legacyDesc'],
  'Other Asset': ['assetName', 'title', 'details', 'legacyDesc']
});

const ASSET_BOOL_FLAGS = Object.freeze([
  'isInherited',
  'isPartitioned',
  'hasRegisteredPartitionDeed',
  'hasPartitionDeed',
  'isAllottedToTestator',
  'hasIncommunicabilityClause'
]);

const ASSET_STRING_TITLE_FIELDS = Object.freeze([
  'titleDocType',
  'registrationNumber',
  'subRegistrarOffice',
  'registrationDate',
  'surveyNo'
]);

function isPlainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizePlainValue(value, depth = 0, seen = new WeakSet()) {
  if (depth > 10) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    if (seen.has(value)) return undefined;
    seen.add(value);
    const arr = value
      .map(item => sanitizePlainValue(item, depth + 1, seen))
      .filter(item => item !== undefined);
    seen.delete(value);
    return arr;
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) return undefined;
    seen.add(value);
    const out = {};
    for (const key of Object.keys(value)) {
      if (PLAIN_PROTOTYPE_BLOCKED.has(key)) continue;
      const sanitized = sanitizePlainValue(value[key], depth + 1, seen);
      if (sanitized !== undefined) out[key] = sanitized;
    }
    seen.delete(value);
    return out;
  }
  return undefined;
}

function cleanAssetDetails(type, details) {
  if (!isPlainRecord(details)) return undefined;
  const allowed = ASSET_DETAIL_FIELDS[type];
  if (!allowed) return undefined;
  const clean = {};
  for (const field of allowed) {
    if (!Object.prototype.hasOwnProperty.call(details, field)) continue;
    const raw = details[field];
    if (field === 'isInherited' || field === 'hasPartitionDeed' || field === 'isAllottedToTestator') {
      if (typeof raw === 'boolean') clean[field] = raw;
      continue;
    }
    if (field === 'partitionDetails' || field === 'boundaries') {
      if (typeof raw === 'string') clean[field] = raw;
      else if (isPlainRecord(raw)) clean[field] = sanitizePlainValue(raw);
      continue;
    }
    clean[field] = raw;
  }
  return clean;
}

function cleanAssetAllocations(allocations) {
  if (allocations === undefined || allocations === null) return [];
  if (!Array.isArray(allocations)) return allocations;
  const allowed = ['beneficiaryId', 'percentage', 'isExemptFromReduction', 'reductionPriorityOrder'];
  return allocations.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const clean = {};
    for (const field of allowed) {
      if (Object.prototype.hasOwnProperty.call(item, field)) clean[field] = item[field];
    }
    return clean;
  });
}

export function serializeDraft(state) {
  if (!state) return null;

  const rawPersonal = isPlainRecord(state.personal) ? state.personal : {};
  const cleanPersonal = {
    fullName: rawPersonal.fullName || '',
    fatherName: rawPersonal.fatherName || '',
    dob: rawPersonal.dob || '',
    gender: typeof rawPersonal.gender === 'string' ? rawPersonal.gender : '',
    religion: typeof rawPersonal.religion === 'string' ? rawPersonal.religion : '',
    govtIdType: rawPersonal.govtIdType || 'PAN Card',
    govtIdDigits: rawPersonal.govtIdDigits || '',
    phone: rawPersonal.phone || '',
    email: rawPersonal.email || '',
    addressLine1: rawPersonal.addressLine1 || '',
    addressCity: rawPersonal.addressCity || '',
    addressState: rawPersonal.addressState || '',
    addressPincode: rawPersonal.addressPincode || '',
    pincode: rawPersonal.pincode || rawPersonal.addressPincode || '',
    pob: rawPersonal.pob || rawPersonal.placeOfBirth || '',
    motherName: rawPersonal.motherName || '',
    occupation: rawPersonal.occupation || '',
    maritalStatus: rawPersonal.maritalStatus || state.familyStructure?.maritalStatus || '',
    age: rawPersonal.age !== undefined && rawPersonal.age !== '' ? rawPersonal.age : ''
  };
  for (const uiStrKey of ['countryCode', 'localPhone', 'pincodeStatus', 'addressLine2', 'willExecutionDate', 'willExecutionPlace']) {
    if (typeof rawPersonal[uiStrKey] === 'string') {
      cleanPersonal[uiStrKey] = rawPersonal[uiStrKey];
    }
  }
  for (const triggerKey of GOA_PERSONAL_TRIGGER_BOOL_KEYS) {
    if (typeof rawPersonal[triggerKey] === 'boolean') {
      cleanPersonal[triggerKey] = rawPersonal[triggerKey];
    }
  }
  for (const marriageBoolKey of ['isSpecialMarriageAct', 'civilMarriage']) {
    if (typeof rawPersonal[marriageBoolKey] === 'boolean') {
      cleanPersonal[marriageBoolKey] = rawPersonal[marriageBoolKey];
    }
  }
  for (const evKey of PERSONAL_EVIDENCE_OBJECT_KEYS) {
    if (rawPersonal[evKey] === null) {
      cleanPersonal[evKey] = null;
    } else if (isPlainRecord(rawPersonal[evKey])) {
      const sanitizedEvidence = sanitizePlainValue(rawPersonal[evKey]);
      if (sanitizedEvidence) cleanPersonal[evKey] = sanitizedEvidence;
    }
  }
  if (rawPersonal.roiSelfDeclaration === null) {
    cleanPersonal.roiSelfDeclaration = null;
  } else if (isPlainRecord(rawPersonal.roiSelfDeclaration)) {
    const sanitizedRoiDecl = sanitizePlainValue(rawPersonal.roiSelfDeclaration);
    if (sanitizedRoiDecl) cleanPersonal.roiSelfDeclaration = sanitizedRoiDecl;
  }

  const cleanAssets = Array.isArray(state.assets) ? state.assets.map(a => {
    const type = a.type || 'Bank Account / FD';
    const details = cleanAssetDetails(type, a.details);
    const cleaned = {
      id: a.id,
      type,
      desc: a.desc || '',
      value: a.value || '',
      ...(a.ownershipPercentage !== undefined ? { ownershipPercentage: a.ownershipPercentage } : {}),
      ...(details !== undefined ? { details } : {}),
      allocations: cleanAssetAllocations(a.allocations)
    };
    for (const boolKey of ASSET_BOOL_FLAGS) {
      if (typeof a[boolKey] === 'boolean') cleaned[boolKey] = a[boolKey];
    }
    for (const strKey of ASSET_STRING_TITLE_FIELDS) {
      if (typeof a[strKey] === 'string') cleaned[strKey] = a[strKey];
    }
    return cleaned;
  }) : [];

  const cleanBeneficiaries = Array.isArray(state.beneficiaries) ? state.beneficiaries.map(b => ({
    id: b.id,
    name: b.name || '',
    relation: b.relation || 'Spouse',
    phone: b.phone || '',
    idType: b.idType || 'PAN Card',
    idDigits: b.idDigits || '',
    allocations: b.allocations || {},
    ...(b.relationshipCode !== undefined ? { relationshipCode: b.relationshipCode } : {}),
    ...(b.representsChildId !== undefined ? { representsChildId: b.representsChildId } : {}),
    ...(b.guardian !== undefined ? { guardian: b.guardian } : {})
  })) : [];

  const cleanExecutor = {
    name: state.executor?.name || '',
    relation: state.executor?.relation || '',
    fatherName: state.executor?.fatherName || '',
    address: state.executor?.address || '',
    age: state.executor?.age || '',
    alternateName: state.executor?.alternateName || '',
    alternateRelation: state.executor?.alternateRelation || '',
    altFatherName: state.executor?.altFatherName || '',
    altAddress: state.executor?.altAddress || '',
    altAge: state.executor?.altAge || ''
  };

  // Required Change A: always write both fields explicitly in drafts so Firestore
  // merge:true clears any previously saved trustee name on removal.
  const cleanTrustees = {
    primaryName: typeof state.trustees?.primaryName === 'string' ? state.trustees.primaryName : '',
    alternateName: typeof state.trustees?.alternateName === 'string' ? state.trustees.alternateName : ''
  };

  const cleanFamilyStructure = state.familyStructure ? {
    ...(state.familyStructure.maritalStatus !== undefined ? { maritalStatus: state.familyStructure.maritalStatus } : {}),
    ...(state.familyStructure.spouseDetails !== undefined ? { spouseDetails: state.familyStructure.spouseDetails } : {}),
    ...(state.familyStructure.spouseAge !== undefined && state.familyStructure.spouseAge !== ''
      ? { spouseAge: Number(state.familyStructure.spouseAge) } : {}),
    children: Array.isArray(state.familyStructure.children) ? state.familyStructure.children.map(child => ({
      id: child.id,
      name: child.name || '',
      isDeceased: Boolean(child.isDeceased),
      ...(child.relationship ? { relationship: child.relationship } : {}),
      ...(child.dateOfDeath ? { dateOfDeath: child.dateOfDeath } : {})
    })) : []
  } : null;

  const cleanDebts = Array.isArray(state.debts) ? state.debts.map(d => ({
    id: d.id,
    ...(d.description !== undefined ? { description: d.description } : {}),
    amount: d.amount === '' || d.amount === undefined ? d.amount : Number(d.amount)
  })) : [];

  const cleanLifetimeGifts = Array.isArray(state.lifetimeGifts) ? state.lifetimeGifts.map(g => ({
    id: g.id,
    ...(g.desc !== undefined || g.description !== undefined ? { desc: g.desc || g.description || '' } : {}),
    value: g.value === '' || g.value === undefined ? (g.amount === '' || g.amount === undefined ? g.value : Number(g.amount)) : Number(g.value),
    ...(g.date ? { date: g.date } : {}),
    ...(g.recipientRelation ? { recipientRelation: g.recipientRelation } : {}),
    ...(g.beneficiaryId ? { beneficiaryId: g.beneficiaryId } : {})
  })) : [];

  const cleanCollations = Array.isArray(state.collations) ? state.collations.map(item => ({
    collationId: item.collationId,
    beneficiaryId: String(item.beneficiaryId ?? ''),
    entryType: 'EXPENSE_ADVANCEMENT',
    expenseCategory: item.expenseCategory,
    amount: item.amount === '' || item.amount === undefined ? item.amount : Number(item.amount),
    currency: item.currency || 'INR',
    incurredDate: item.incurredDate || '',
    ...(item.description !== undefined ? { description: item.description } : {}),
    ...(item.evidenceReference !== undefined ? { evidenceReference: item.evidenceReference } : {}),
    ...(item.dispensationDeclared !== undefined ? { dispensationDeclared: Boolean(item.dispensationDeclared) } : {}),
    ...(item.dispensationEvidenceReference !== undefined ? { dispensationEvidenceReference: item.dispensationEvidenceReference } : {})
  })) : [];

  const cleanMatrimonial = isPlainRecord(state.matrimonial) ? sanitizePlainValue(state.matrimonial) : undefined;
  const cleanAssetInventoryDeclaration = isPlainRecord(state.assetInventoryDeclaration)
    ? sanitizePlainValue(state.assetInventoryDeclaration) : undefined;
  const cleanResiduary = {
    allocations: Array.isArray(state.residuary?.allocations)
      ? state.residuary.allocations.map(item => ({
          beneficiaryId: item.beneficiaryId,
          percentage: item.percentage
        }))
      : []
  };
  const cleanWitnesses = Array.isArray(state.witnesses)
    ? state.witnesses.filter(isPlainRecord).map(item => sanitizePlainValue(item)).filter(Boolean)
    : undefined;
  const cleanNotes = typeof state.notes === 'string' ? state.notes.slice(0, 2000) : undefined;
  const cleanDeclarationAccepted = typeof state.declarationAccepted === 'boolean' ? state.declarationAccepted : undefined;
  const cleanLang = typeof state.lang === 'string' && SUPPORTED_LANGS.has(state.lang) ? state.lang : undefined;

  const payload = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    draftVersion: (state.draftVersion || 0) + 1,
    ...(typeof state.userId === 'string' && state.userId.trim() ? { userId: state.userId.trim() } : {}),
    deviceId: getDeviceId(),
    updatedAtClient: Date.now(),
    currentStep: state.currentStep || 1,
    personal: cleanPersonal,
    assets: cleanAssets,
    beneficiaries: cleanBeneficiaries,
    ...(cleanFamilyStructure ? { familyStructure: cleanFamilyStructure } : {}),
    ...(cleanMatrimonial !== undefined ? { matrimonial: cleanMatrimonial } : {}),
    ...(cleanAssetInventoryDeclaration !== undefined ? { assetInventoryDeclaration: cleanAssetInventoryDeclaration } : {}),
    collations: cleanCollations,
    hasNoCollationsDeclared: state.hasNoCollationsDeclared ?? null,
    debts: cleanDebts,
    hasNoEnforceableDebtsDeclared: state.hasNoEnforceableDebtsDeclared ?? null,
    lifetimeGifts: cleanLifetimeGifts,
    hasNoLifetimeGiftsDeclared: state.hasNoLifetimeGiftsDeclared ?? null,
    residuary: cleanResiduary,
    trustees: cleanTrustees,
    executor: cleanExecutor,
    ...(cleanWitnesses !== undefined ? { witnesses: cleanWitnesses } : {}),
    ...(cleanNotes !== undefined ? { notes: cleanNotes } : {}),
    ...(cleanDeclarationAccepted !== undefined ? { declarationAccepted: cleanDeclarationAccepted } : {}),
    ...(cleanLang !== undefined ? { lang: cleanLang } : {})
  };

  payload.contentHash = hashDraft(payload);
  return payload;
}

export function hashDraft(payload) {
  if (!payload) return '';
  const hashPayload = {
    p: payload.personal,
    a: payload.assets,
    b: payload.beneficiaries,
    e: payload.executor
  };
  if (payload.familyStructure !== undefined) hashPayload.f = payload.familyStructure;
  if (payload.matrimonial !== undefined) hashPayload.m = payload.matrimonial;
  if (payload.assetInventoryDeclaration !== undefined) hashPayload.ai = payload.assetInventoryDeclaration;
  if (payload.collations !== undefined) hashPayload.c = payload.collations;
  if (payload.hasNoCollationsDeclared !== undefined) hashPayload.n = payload.hasNoCollationsDeclared;
  if (payload.debts !== undefined) hashPayload.d = payload.debts;
  if (payload.hasNoEnforceableDebtsDeclared !== undefined) hashPayload.nd = payload.hasNoEnforceableDebtsDeclared;
  if (payload.lifetimeGifts !== undefined) hashPayload.g = payload.lifetimeGifts;
  if (payload.hasNoLifetimeGiftsDeclared !== undefined) hashPayload.ng = payload.hasNoLifetimeGiftsDeclared;
  if (payload.residuary && typeof payload.residuary === 'object' &&
      Array.isArray(payload.residuary.allocations) && payload.residuary.allocations.length > 0) {
    hashPayload.r = payload.residuary;
  }
  // Empty/whitespace-only trustee fields are treated as absent so clearing or
  // storing explicit empty strings leaves the draft hash unchanged.
  if (payload.trustees && typeof payload.trustees === 'object' && !Array.isArray(payload.trustees)) {
    const normalizedTrustees = {};
    if (typeof payload.trustees.primaryName === 'string' && payload.trustees.primaryName.trim() !== '') {
      normalizedTrustees.primaryName = payload.trustees.primaryName.trim();
    }
    if (typeof payload.trustees.alternateName === 'string' && payload.trustees.alternateName.trim() !== '') {
      normalizedTrustees.alternateName = payload.trustees.alternateName.trim();
    }
    if (Object.keys(normalizedTrustees).length > 0) {
      hashPayload.tr = normalizedTrustees;
    }
  }
  if (payload.witnesses !== undefined) hashPayload.w = payload.witnesses;
  if (payload.notes !== undefined) hashPayload.nt = payload.notes;
  if (payload.declarationAccepted !== undefined) hashPayload.da = payload.declarationAccepted;
  if (payload.lang !== undefined) hashPayload.l = payload.lang;
  const str = JSON.stringify(hashPayload);
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return hash.toString(36);
}

export function migrateDraft(rawDraft) {
  if (!rawDraft) return null;
  let draft = { ...rawDraft };
  const version = draft.schemaVersion || 1;

  if (version < 4) {
    draft.schemaVersion = 4;
    if (!draft.personal) draft.personal = {};
    if (!draft.assets) draft.assets = [];
    if (!draft.beneficiaries) draft.beneficiaries = [];
    if (!draft.executor) draft.executor = {};
  }

  if (version < 5) {
    if (draft.familyStructure && !Array.isArray(draft.familyStructure.children)) draft.familyStructure.children = [];
    if (!Array.isArray(draft.collations)) draft.collations = [];
    if (draft.hasNoCollationsDeclared === undefined) draft.hasNoCollationsDeclared = null;
  }

  if (version < 6) {
    if (!draft.personal || typeof draft.personal !== 'object') draft.personal = {};
    if (!Array.isArray(draft.debts)) draft.debts = [];
    if (draft.hasNoEnforceableDebtsDeclared === undefined) draft.hasNoEnforceableDebtsDeclared = null;
    if (!Array.isArray(draft.lifetimeGifts)) draft.lifetimeGifts = [];
    if (draft.hasNoLifetimeGiftsDeclared === undefined) draft.hasNoLifetimeGiftsDeclared = null;
    if (!Array.isArray(draft.collations)) draft.collations = [];
    if (draft.hasNoCollationsDeclared === undefined) draft.hasNoCollationsDeclared = null;
    draft.schemaVersion = CURRENT_SCHEMA_VERSION;
  }

  if (version < 7) {
    // Preserve existing allocation records; never manufacture beneficiary shares.
    if (Array.isArray(draft.assets)) {
      draft.assets = draft.assets.map(asset => {
        if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return asset;
        return {
          ...asset,
          allocations: asset.allocations === undefined || asset.allocations === null
            ? [] : asset.allocations
        };
      });
    }
    draft.schemaVersion = CURRENT_SCHEMA_VERSION;
  }

  // Defensive sanitization across all payloads:
  if (!draft.personal || typeof draft.personal !== 'object') {
    draft.personal = {
      pob: '',
      motherName: '',
      occupation: '',
      pincode: '',
      maritalStatus: ''
    };
  } else {
    draft.personal = {
      ...draft.personal,
      pob: draft.personal.pob || draft.personal.placeOfBirth || '',
      motherName: draft.personal.motherName || '',
      occupation: draft.personal.occupation || '',
      pincode: draft.personal.pincode || draft.personal.addressPincode || '',
      maritalStatus: draft.personal.maritalStatus || draft.familyStructure?.maritalStatus || ''
    };
  }

  if (!draft.familyStructure || typeof draft.familyStructure !== 'object') {
    draft.familyStructure = { children: [] };
  } else if (!Array.isArray(draft.familyStructure.children)) {
    draft.familyStructure.children = [];
  }

  if (!Array.isArray(draft.assets)) draft.assets = [];
  else draft.assets = draft.assets.map(asset => {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return asset;
    return {
      ...asset,
      allocations: asset.allocations === undefined || asset.allocations === null ? [] : asset.allocations
    };
  });
  if (!Array.isArray(draft.beneficiaries)) draft.beneficiaries = [];
  if (!draft.executor || typeof draft.executor !== 'object') draft.executor = {};
  if (!draft.trustees || typeof draft.trustees !== 'object' || Array.isArray(draft.trustees)) {
    draft.trustees = { primaryName: '', alternateName: '' };
  } else {
    draft.trustees = {
      primaryName: typeof draft.trustees.primaryName === 'string' ? draft.trustees.primaryName : '',
      alternateName: typeof draft.trustees.alternateName === 'string' ? draft.trustees.alternateName : ''
    };
  }
  if (!Array.isArray(draft.collations)) draft.collations = [];
  if (!Array.isArray(draft.debts)) draft.debts = [];
  if (!Array.isArray(draft.lifetimeGifts)) draft.lifetimeGifts = [];
  if (Object.prototype.hasOwnProperty.call(draft, 'lang') && !SUPPORTED_LANGS.has(draft.lang)) {
    delete draft.lang;
  }
  if (Object.prototype.hasOwnProperty.call(draft, 'declarationAccepted') && typeof draft.declarationAccepted !== 'boolean') {
    draft.declarationAccepted = draft.declarationAccepted === true;
  }

  // Declarations must be strict boolean or null:
  if (typeof draft.hasNoEnforceableDebtsDeclared !== 'boolean') draft.hasNoEnforceableDebtsDeclared = null;
  if (typeof draft.hasNoLifetimeGiftsDeclared !== 'boolean') draft.hasNoLifetimeGiftsDeclared = null;
  if (typeof draft.hasNoCollationsDeclared !== 'boolean') draft.hasNoCollationsDeclared = null;

  // Invariant: records present prohibits affirmative "NONE" declaration.
  // Per SmartWill Governance & Legal requirements, do NOT silently manufacture an affirmative declaration (false).
  // Set declaration to null (unresolved) so the testator is required to explicitly confirm again, while preserving records:
  if (draft.debts.length > 0 && draft.hasNoEnforceableDebtsDeclared === true) {
    draft.hasNoEnforceableDebtsDeclared = null;
  }
  if (draft.lifetimeGifts.length > 0 && draft.hasNoLifetimeGiftsDeclared === true) {
    draft.hasNoLifetimeGiftsDeclared = null;
  }
  if (draft.collations.length > 0 && draft.hasNoCollationsDeclared === true) {
    draft.hasNoCollationsDeclared = null;
  }

  return draft;
}
