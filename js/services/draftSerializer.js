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


const ASSET_DETAIL_FIELDS = Object.freeze({
  'Bank Account / FD': ['bankName', 'accType', 'last4', 'branch', 'legacyDesc'],
  'Bank Account': ['bankName', 'accType', 'last4', 'branch', 'legacyDesc'],
  Bank: ['bankName', 'accType', 'last4', 'branch', 'legacyDesc'],
  'Property / Land': ['propType', 'unitNo', 'flatNo', 'locality', 'city', 'surveyNo', 'ownershipShare', 'titleDocType', 'registrationNumber', 'subRegistrarOffice', 'registrationDate', 'legacyDesc'],
  'Mutual Funds / Stocks': ['platform', 'clientId', 'legacyDesc'],
  'Gold / Jewelry': ['weight', 'location', 'legacyDesc'],
  'Insurance Policy': ['provider', 'policyType', 'policyNo', 'legacyDesc'],
  Vehicle: ['vehicleType', 'makeModel', 'regNo', 'legacyDesc'],
  'Other Asset': ['assetName', 'title', 'details', 'legacyDesc']
});

function cleanAssetDetails(type, details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const allowed = ASSET_DETAIL_FIELDS[type];
  if (!allowed) return undefined;
  const clean = {};
  for (const field of allowed) {
    if (Object.prototype.hasOwnProperty.call(details, field)) clean[field] = details[field];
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

  const cleanPersonal = {
    fullName: state.personal?.fullName || '',
    fatherName: state.personal?.fatherName || '',
    dob: state.personal?.dob || '',
    gender: state.personal?.gender || 'Male',
    religion: state.personal?.religion || 'Hindu',
    govtIdType: state.personal?.govtIdType || 'PAN Card',
    govtIdDigits: state.personal?.govtIdDigits || '',
    phone: state.personal?.phone || '',
    email: state.personal?.email || '',
    addressLine1: state.personal?.addressLine1 || '',
    addressCity: state.personal?.addressCity || '',
    addressState: state.personal?.addressState || '',
    addressPincode: state.personal?.addressPincode || '',
    pincode: state.personal?.pincode || state.personal?.addressPincode || '',
    pob: state.personal?.pob || state.personal?.placeOfBirth || '',
    motherName: state.personal?.motherName || '',
    occupation: state.personal?.occupation || '',
    maritalStatus: state.personal?.maritalStatus || state.familyStructure?.maritalStatus || '',
    age: state.personal?.age !== undefined && state.personal?.age !== '' ? state.personal.age : ''
  };

  const cleanAssets = Array.isArray(state.assets) ? state.assets.map(a => {
    const type = a.type || 'Bank Account / FD';
    const details = cleanAssetDetails(type, a.details);
    return {
      id: a.id,
      type,
      desc: a.desc || '',
      value: a.value || '',
      ...(a.ownershipPercentage !== undefined ? { ownershipPercentage: a.ownershipPercentage } : {}),
      ...(details !== undefined ? { details } : {}),
      allocations: cleanAssetAllocations(a.allocations)
    };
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
    collations: cleanCollations,
    hasNoCollationsDeclared: state.hasNoCollationsDeclared ?? null,
    debts: cleanDebts,
    hasNoEnforceableDebtsDeclared: state.hasNoEnforceableDebtsDeclared ?? null,
    lifetimeGifts: cleanLifetimeGifts,
    hasNoLifetimeGiftsDeclared: state.hasNoLifetimeGiftsDeclared ?? null,
    executor: cleanExecutor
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
  if (payload.collations !== undefined) hashPayload.c = payload.collations;
  if (payload.hasNoCollationsDeclared !== undefined) hashPayload.n = payload.hasNoCollationsDeclared;
  if (payload.debts !== undefined) hashPayload.d = payload.debts;
  if (payload.hasNoEnforceableDebtsDeclared !== undefined) hashPayload.nd = payload.hasNoEnforceableDebtsDeclared;
  if (payload.lifetimeGifts !== undefined) hashPayload.g = payload.lifetimeGifts;
  if (payload.hasNoLifetimeGiftsDeclared !== undefined) hashPayload.ng = payload.hasNoLifetimeGiftsDeclared;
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
  if (!Array.isArray(draft.collations)) draft.collations = [];
  if (!Array.isArray(draft.debts)) draft.debts = [];
  if (!Array.isArray(draft.lifetimeGifts)) draft.lifetimeGifts = [];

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
