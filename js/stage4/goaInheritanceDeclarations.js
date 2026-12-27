import { getState, updateState } from '../state/store.js';
import { resolveGoaJurisdictionStatus } from './goaPersonalMetadata.js';
import { JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';
import { areAllRoiAnswersNo, detectGoaDamanDiuSignals } from '../legal/roiSelfDeclaration.js';

const COLLATION_CATEGORIES = [
  ['HIGHER_STUDIES', 'Higher studies'],
  ['SETTLEMENT_IN_LIFE', 'Settlement in life'],
  ['PAYMENT_OF_DEBTS', 'Payment of debts'],
  ['ORDINARY_MAINTENANCE_EDUCATION', 'Ordinary maintenance / education'],
  ['EXPENSE_FOR_PARENT', 'Expense for parent'],
  ['REMUNERATORY', 'Remuneratory expense'],
  ['PARENTAL_EMBEZZLEMENT_COMPENSATION', 'Parental embezzlement compensation'],
  ['OTHER', 'Other']
];

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function makeId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function declarationSelect(id, label, value, hasRecords) {
  return `<div class="form-group">
    <label class="form-label" for="${id}">${label} <span class="required">*</span></label>
    <select class="form-select" id="${id}" required>
      <option value="">Select a declaration</option>
      <option value="HAS" ${value === false ? 'selected' : ''}>I have records to disclose</option>
      <option value="NONE" ${value === true ? 'selected' : ''}>I declare that there are none</option>
    </select>
    ${hasRecords ? '<small class="form-help-text">Records are present; the declaration must remain “I have records to disclose”.</small>' : ''}
  </div>`;
}

function beneficiaryOptions(beneficiaries, children = [], selected = '') {
  const seen = new Set();
  const people = [
    ...beneficiaries.map(person => ({
      id: person.id ?? person.beneficiaryId,
      name: person.name,
      relation: person.relation || person.relationship || 'Beneficiary'
    })),
    ...children.map(child => ({
      id: child.id,
      name: child.name,
      relation: child.relationship || 'Child'
    }))
  ];
  return people.map(person => {
    const id = String(person.id ?? '');
    if (!id || seen.has(id)) return '';
    seen.add(id);
    return `<option value="${escapeHTML(id)}" ${id === String(selected) ? 'selected' : ''}>${escapeHTML(person.name || 'Unnamed beneficiary')} — ${escapeHTML(person.relation)}</option>`;
  }).join('');
}

export function renderGoaInheritanceDeclarations(container = document.getElementById('beneficiariesContainer')) {
  if (!container) return false;
  container.querySelector('#stage4GoaInheritanceDeclarations')?.remove();

  const state = getState();
  const debts = Array.isArray(state.debts) ? state.debts : [];
  const gifts = Array.isArray(state.lifetimeGifts) ? state.lifetimeGifts : [];
  const collations = Array.isArray(state.collations) ? state.collations : [];
  const beneficiaries = Array.isArray(state.beneficiaries) ? state.beneficiaries : [];
  const family = state.familyStructure || {};
  const children = Array.isArray(family.children) ? family.children : [];

  const jurStatus = resolveGoaJurisdictionStatus(state);
  const isGoaStatutoryMandatory = (jurStatus === JURISDICTION_STATUS.GOA_APPLICABLE || jurStatus === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

  // Invariant: Contradictory declarations (records present + NONE declared) must be set to null (unresolved),
  // NEVER silently manufactured into an affirmative "HAS" (false) declaration.
  const consistentDeclarations = {};
  if (debts.length && state.hasNoEnforceableDebtsDeclared === true) consistentDeclarations.hasNoEnforceableDebtsDeclared = null;
  if (gifts.length && state.hasNoLifetimeGiftsDeclared === true) consistentDeclarations.hasNoLifetimeGiftsDeclared = null;
  if (collations.length && state.hasNoCollationsDeclared === true) consistentDeclarations.hasNoCollationsDeclared = null;
  if (!debts.length && state.hasNoEnforceableDebtsDeclared === false) consistentDeclarations.hasNoEnforceableDebtsDeclared = null;
  if (!gifts.length && state.hasNoLifetimeGiftsDeclared === false) consistentDeclarations.hasNoLifetimeGiftsDeclared = null;
  if (!collations.length && state.hasNoCollationsDeclared === false) consistentDeclarations.hasNoCollationsDeclared = null;
  if (Object.keys(consistentDeclarations).length) updateState(consistentDeclarations);

  const debtDeclaration = debts.length && state.hasNoEnforceableDebtsDeclared === true ? null : state.hasNoEnforceableDebtsDeclared ?? null;
  const giftDeclaration = gifts.length && state.hasNoLifetimeGiftsDeclared === true ? null : state.hasNoLifetimeGiftsDeclared ?? null;
  const collationDeclaration = collations.length && state.hasNoCollationsDeclared === true ? null : state.hasNoCollationsDeclared ?? null;

  const section = document.createElement('section');
  section.id = 'stage4GoaInheritanceDeclarations';
  section.className = 'glass-card p-3 mt-4';
  section.innerHTML = `
    <details ${isGoaStatutoryMandatory ? 'open' : ''}>
      <summary><strong>Goa statutory declarations and lifetime transactions</strong></summary>
      <p class="form-help-text mt-2">Complete this section if the legal evaluation determines that Goa succession law applies. Your address alone does not determine the applicable succession law. Never select “none” unless that declaration is accurate.</p>

      <div class="mt-3">
        <h4>Enforceable debts</h4>
        ${declarationSelect('stage4DebtDeclaration', 'Debt declaration', debtDeclaration, debts.length > 0)}
        <div class="stage4-record-list" id="stage4DebtList">
          ${debts.map((debt, index) => `<div class="dynamic-row p-2" data-debt-id="${escapeHTML(debt.id)}"><strong>${escapeHTML(debt.description || `Debt ${index + 1}`)}</strong><span> — ₹${escapeHTML(debt.amount)}</span><button type="button" class="btn btn-outline btn-sm stage4-remove-debt" data-id="${escapeHTML(debt.id)}">Remove</button></div>`).join('')}
        </div>
        <div class="grid grid-2">
          <div class="form-group"><label class="form-label" for="stage4DebtDescription">Creditor / debt description</label><input id="stage4DebtDescription" class="form-control" maxlength="250" placeholder="Creditor and nature of debt"></div>
          <div class="form-group"><label class="form-label" for="stage4DebtAmount">Outstanding amount (₹)</label><input id="stage4DebtAmount" class="form-control" type="number" min="0.01" step="0.01" inputmode="decimal"></div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="stage4AddDebt">Add debt record</button>
        <p class="text-sm" id="stage4DebtError" role="alert" aria-live="polite"></p>
      </div>

      <div class="mt-4">
        <h4>Lifetime gifts</h4>
        ${declarationSelect('stage4GiftDeclaration', 'Lifetime-gift declaration', giftDeclaration, gifts.length > 0)}
        <div class="stage4-record-list" id="stage4GiftList">
          ${gifts.map((gift, index) => `<div class="dynamic-row p-2" data-gift-id="${escapeHTML(gift.id)}"><strong>${escapeHTML(gift.desc || `Gift ${index + 1}`)}</strong><span> — ${escapeHTML(gift.recipientRelation || 'Recipient')}, ₹${escapeHTML(gift.value)}</span><button type="button" class="btn btn-outline btn-sm stage4-remove-gift" data-id="${escapeHTML(gift.id)}">Remove</button></div>`).join('')}
        </div>
        <div class="grid grid-2">
          <div class="form-group"><label class="form-label" for="stage4GiftDescription">Gift / property description</label><input id="stage4GiftDescription" class="form-control" maxlength="250" placeholder="Describe the gift"></div>
          <div class="form-group"><label class="form-label" for="stage4GiftValue">Estimated gift value for review (₹)</label><input id="stage4GiftValue" class="form-control" type="number" min="0.01" step="0.01" inputmode="decimal"><small class="form-help-text">Valuation basis at opening of inheritance may require independent evidence and qualified counsel review.</small></div>
          <div class="form-group"><label class="form-label" for="stage4GiftDate">Gift date</label><input id="stage4GiftDate" class="form-control" type="date"></div>
          <div class="form-group"><label class="form-label" for="stage4GiftRecipient">Recipient</label><select id="stage4GiftRecipient" class="form-select"><option value="THIRD_PARTY">Third party</option>${beneficiaryOptions(beneficiaries, children)}</select></div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="stage4AddGift">Add lifetime gift</button>
        <p class="text-sm" id="stage4GiftError" role="alert" aria-live="polite"></p>
      </div>

      <div class="mt-4">
        <h4>Collation / expense advancements</h4>
        ${declarationSelect('stage4CollationDeclaration', 'Collation declaration', collationDeclaration, collations.length > 0)}
        <div class="stage4-record-list" id="stage4CollationList">
          ${collations.map((item, index) => `<div class="dynamic-row p-2" data-collation-id="${escapeHTML(item.collationId)}"><strong>${escapeHTML(item.description || `Collation ${index + 1}`)}</strong><span> — ${escapeHTML(item.expenseCategory)}, ₹${escapeHTML(item.amount)}</span><button type="button" class="btn btn-outline btn-sm stage4-remove-collation" data-id="${escapeHTML(item.collationId)}">Remove</button></div>`).join('')}
        </div>
        <div class="grid grid-2">
          <div class="form-group"><label class="form-label" for="stage4CollationBeneficiary">Beneficiary / descendant</label><select id="stage4CollationBeneficiary" class="form-select"><option value="">Select beneficiary</option>${beneficiaryOptions(beneficiaries, children)}</select></div>
          <div class="form-group"><label class="form-label" for="stage4CollationCategory">Expense category</label><select id="stage4CollationCategory" class="form-select"><option value="">Select category</option>${COLLATION_CATEGORIES.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></div>
          <div class="form-group"><label class="form-label" for="stage4CollationAmount">Expense amount (₹)</label><input id="stage4CollationAmount" class="form-control" type="number" min="0.01" step="0.01" inputmode="decimal"></div>
          <div class="form-group"><label class="form-label" for="stage4CollationDate">Expense date</label><input id="stage4CollationDate" class="form-control" type="date"></div>
          <div class="form-group"><label class="form-label" for="stage4CollationDescription">Description</label><input id="stage4CollationDescription" class="form-control" maxlength="500"></div>
          <div class="form-group"><label class="form-label" for="stage4CollationEvidence">Evidence reference (optional)</label><input id="stage4CollationEvidence" class="form-control" maxlength="200"></div>
        </div>
        <label class="form-check-label"><input type="checkbox" id="stage4CollationDispensation"> Dispensation from collation is declared</label>
        <div class="form-group mt-2"><label class="form-label" for="stage4CollationDispensationEvidence">Dispensation evidence reference (required when selected)</label><input id="stage4CollationDispensationEvidence" class="form-control" maxlength="200"></div>
        <button type="button" class="btn btn-secondary btn-sm" id="stage4AddCollation">Add collation record</button>
        <p class="text-sm" id="stage4CollationError" role="alert" aria-live="polite"></p>
      </div>
    </details>`;
  container.appendChild(section);

  const setDeclaration = (field, selectId, records, label) => {
    section.querySelector(`#${selectId}`)?.addEventListener('change', event => {
      const value = event.currentTarget.value;
      if (value === 'NONE' && records.length) {
        const errorId = label === 'Debt' ? 'stage4DebtError' : label === 'Gift' ? 'stage4GiftError' : 'stage4CollationError';
        const error = section.querySelector(`#${errorId}`);
        if (error) error.textContent = `Remove the ${label} records before declaring that none exist.`;
        event.currentTarget.value = '';
        updateState({ [field]: null });
        return;
      }
      updateState({ [field]: value === '' ? null : value === 'NONE' });
    });
  };
  setDeclaration('hasNoEnforceableDebtsDeclared', 'stage4DebtDeclaration', debts, 'Debt');
  setDeclaration('hasNoLifetimeGiftsDeclared', 'stage4GiftDeclaration', gifts, 'Gift');
  setDeclaration('hasNoCollationsDeclared', 'stage4CollationDeclaration', collations, 'Collation');

  section.querySelector('#stage4AddDebt')?.addEventListener('click', () => {
    const description = section.querySelector('#stage4DebtDescription')?.value.trim() || '';
    const amount = Number(section.querySelector('#stage4DebtAmount')?.value);
    const error = section.querySelector('#stage4DebtError');
    if (!description || !Number.isFinite(amount) || amount <= 0) { error.textContent = 'Enter a debt description and a positive amount.'; return; }
    updateState({ debts: [...debts, { id: makeId('debt'), description, amount }], hasNoEnforceableDebtsDeclared: false });
    renderGoaInheritanceDeclarations(container);
  });

  section.querySelector('#stage4AddGift')?.addEventListener('click', () => {
    const desc = section.querySelector('#stage4GiftDescription')?.value.trim() || '';
    const value = Number(section.querySelector('#stage4GiftValue')?.value);
    const date = section.querySelector('#stage4GiftDate')?.value || '';
    const recipient = section.querySelector('#stage4GiftRecipient')?.value || 'THIRD_PARTY';
    const error = section.querySelector('#stage4GiftError');
    const beneficiary = beneficiaries.find(person => String(person.id ?? person.beneficiaryId) === recipient);
    const childRecipient = children.find(child => String(child.id) === recipient);
    if (!desc || !Number.isFinite(value) || value <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { error.textContent = 'Enter the gift description, a positive value and a valid gift date.'; return; }
    const gift = {
      id: makeId('gift'), desc, value, date,
      recipientRelation: beneficiary ? (beneficiary.relation || beneficiary.relationship || 'Beneficiary') : childRecipient ? (childRecipient.relationship || 'Child') : 'Third Party',
      ...((beneficiary || childRecipient) ? { beneficiaryId: recipient } : {})
    };
    updateState({ lifetimeGifts: [...gifts, gift], hasNoLifetimeGiftsDeclared: false });
    renderGoaInheritanceDeclarations(container);
  });

  section.querySelector('#stage4AddCollation')?.addEventListener('click', () => {
    const beneficiaryId = section.querySelector('#stage4CollationBeneficiary')?.value || '';
    const expenseCategory = section.querySelector('#stage4CollationCategory')?.value || '';
    const amount = Number(section.querySelector('#stage4CollationAmount')?.value);
    const incurredDate = section.querySelector('#stage4CollationDate')?.value || '';
    const description = section.querySelector('#stage4CollationDescription')?.value.trim() || '';
    const evidenceReference = section.querySelector('#stage4CollationEvidence')?.value.trim() || '';
    const dispensationDeclared = Boolean(section.querySelector('#stage4CollationDispensation')?.checked);
    const dispensationEvidenceReference = section.querySelector('#stage4CollationDispensationEvidence')?.value.trim() || '';
    const error = section.querySelector('#stage4CollationError');
    if (!beneficiaryId || !COLLATION_CATEGORIES.some(([value]) => value === expenseCategory) || !Number.isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(incurredDate)) {
      error.textContent = 'Select a beneficiary and category, and enter a positive amount and valid expense date.'; return;
    }
    if (dispensationDeclared && !dispensationEvidenceReference) { error.textContent = 'Provide the evidence reference for the declared dispensation.'; return; }
    const item = {
      collationId: makeId('collation'), beneficiaryId, entryType: 'EXPENSE_ADVANCEMENT',
      expenseCategory, amount, currency: 'INR', incurredDate,
      ...(description ? { description } : {}),
      ...(evidenceReference ? { evidenceReference } : {}),
      ...(dispensationDeclared ? { dispensationDeclared: true, dispensationEvidenceReference } : {})
    };
    updateState({ collations: [...collations, item], hasNoCollationsDeclared: false });
    renderGoaInheritanceDeclarations(container);
  });

  section.querySelectorAll('.stage4-remove-debt').forEach(button => button.addEventListener('click', event => {
    const id = event.currentTarget.dataset.id;
    const remaining = debts.filter(item => String(item.id) !== String(id));
    updateState({
      debts: remaining,
      ...(remaining.length === 0 ? { hasNoEnforceableDebtsDeclared: null } : {})
    });
    renderGoaInheritanceDeclarations(container);
  }));
  section.querySelectorAll('.stage4-remove-gift').forEach(button => button.addEventListener('click', event => {
    const id = event.currentTarget.dataset.id;
    const remaining = gifts.filter(item => String(item.id) !== String(id));
    updateState({
      lifetimeGifts: remaining,
      ...(remaining.length === 0 ? { hasNoLifetimeGiftsDeclared: null } : {})
    });
    renderGoaInheritanceDeclarations(container);
  }));
  section.querySelectorAll('.stage4-remove-collation').forEach(button => button.addEventListener('click', event => {
    const id = event.currentTarget.dataset.id;
    const remaining = collations.filter(item => String(item.collationId) !== String(id));
    updateState({
      collations: remaining,
      ...(remaining.length === 0 ? { hasNoCollationsDeclared: null } : {})
    });
    renderGoaInheritanceDeclarations(container);
  }));

  return true;
}

export function validateInheritanceDeclarations(state = getState()) {
  const lifecycle = state?.legalEvaluationLifecycle;

  // 1. Pending Evaluation Gate:
  // Step 3 must not consume a pending or incomplete backend legal evaluation.
  // If evaluation is currently pending, progression past Step 3 is strictly blocked.
  if (lifecycle && lifecycle.status === 'pending') {
    return {
      isValid: false,
      isPending: true,
      errors: [{
        field: 'legalEvaluation',
        elementId: 'stage4GoaDeclarationsContainer',
        message: 'Legal compliance evaluation is in progress. Please wait for evaluation to complete before proceeding.'
      }],
      jurisdictionStatus: JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED
    };
  }

  const jurStatus = resolveGoaJurisdictionStatus(state);

  // 2. Authoritative Exemption Check:
  // validateInheritanceDeclarations cannot accept GOA_NOT_APPLICABLE without confirming
  // that the current backend evaluation has completed, is fresh, and matches the active Will.
  const activeWillId = String(
    state?.willId || state?.id
    || (typeof localStorage !== 'undefined' ? localStorage.getItem('sw_current_will_id') : null) || 'draft-will'
  ).trim();

  const isCompletedAndCurrent = Boolean(
    lifecycle &&
    lifecycle.status === 'completed' &&
    lifecycle.willId === activeWillId &&
    state.legalEvaluation &&
    state.legalEvaluation.isStale !== true
  );

  // If jurStatus is GOA_NOT_APPLICABLE, verify it is backed by a completed, current evaluation.
  // If not completed and current (e.g. idle client fallback, stale, failed, or mismatched),
  // it CANNOT be accepted as an authoritative exemption: treat as GOA_STATUS_UNDETERMINED!
  const effectiveJurStatus = (jurStatus === JURISDICTION_STATUS.GOA_NOT_APPLICABLE && !isCompletedAndCurrent)
    ? JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED
    : jurStatus;

  // Narrow ROI self-declaration exemption for Step 3:
  // Exempt Goa debt/gift/collation questions ONLY when ALL 3 hold:
  //  1) server flag legalEvaluation.roiSelfDeclarationEnabled === true (strictly server value)
  //  2) all 6 factual ROI answers are 'NO'
  //  3) no Goa/Daman/Diu signal exists in personal/Will data
  const serverFlagOn = state?.legalEvaluation?.roiSelfDeclarationEnabled === true;
  const isRoiStep3Exempt = Boolean(
    serverFlagOn &&
    areAllRoiAnswersNo(state?.personal || {}) &&
    !detectGoaDamanDiuSignals(state?.personal || {}, state).detected
  );
  if (isRoiStep3Exempt) {
    return { isValid: true, errors: [], jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE };
  }

  const isGoaMandatory = (effectiveJurStatus === JURISDICTION_STATUS.GOA_APPLICABLE || effectiveJurStatus === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
  if (!isGoaMandatory) return { isValid: true, errors: [], jurisdictionStatus: effectiveJurStatus };

  const errors = [];
  const debts = Array.isArray(state.debts) ? state.debts : [];
  const gifts = Array.isArray(state.lifetimeGifts) ? state.lifetimeGifts : [];
  const collations = Array.isArray(state.collations) ? state.collations : [];

  // 1. Debts declaration validation
  if (state.hasNoEnforceableDebtsDeclared === null || state.hasNoEnforceableDebtsDeclared === undefined) {
    errors.push({ field: 'hasNoEnforceableDebtsDeclared', elementId: 'stage4DebtDeclaration', message: 'Enforceable debts declaration is mandatory for Goa succession.' });
  } else if (state.hasNoEnforceableDebtsDeclared === false) {
    if (debts.length === 0) {
      errors.push({ field: 'debts', elementId: 'stage4DebtDeclaration', message: 'You declared having enforceable debts, but no debt records were added. Please add at least one debt record or select None.' });
    } else {
      const invalidDebt = debts.find(d => !d.description || !String(d.description).trim() || !(Number(d.amount) > 0));
      if (invalidDebt) {
        errors.push({ field: 'debts', elementId: 'stage4DebtDeclaration', message: 'Enforceable debt record requires a valid description and positive amount.' });
      }
    }
  } else if (state.hasNoEnforceableDebtsDeclared === true && debts.length > 0) {
    errors.push({ field: 'hasNoEnforceableDebtsDeclared', elementId: 'stage4DebtDeclaration', message: 'You declared no enforceable debts, but debt records exist. Remove existing records or update declaration.' });
  }

  // 2. Lifetime gifts declaration validation
  if (state.hasNoLifetimeGiftsDeclared === null || state.hasNoLifetimeGiftsDeclared === undefined) {
    errors.push({ field: 'hasNoLifetimeGiftsDeclared', elementId: 'stage4GiftDeclaration', message: 'Lifetime-gift declaration is mandatory for Goa succession.' });
  } else if (state.hasNoLifetimeGiftsDeclared === false) {
    if (gifts.length === 0) {
      errors.push({ field: 'lifetimeGifts', elementId: 'stage4GiftDeclaration', message: 'You declared having lifetime gifts, but no gift records were added. Please add at least one gift record or select None.' });
    } else {
      const invalidGift = gifts.find(g => {
        const desc = g.desc || g.description;
        const val = g.value !== undefined ? g.value : g.amount;
        return !desc || !String(desc).trim() || !(Number(val) > 0);
      });
      if (invalidGift) {
        errors.push({ field: 'lifetimeGifts', elementId: 'stage4GiftDeclaration', message: 'Lifetime gift record requires a valid description and positive value.' });
      }
    }
  } else if (state.hasNoLifetimeGiftsDeclared === true && gifts.length > 0) {
    errors.push({ field: 'hasNoLifetimeGiftsDeclared', elementId: 'stage4GiftDeclaration', message: 'You declared no lifetime gifts, but gift records exist. Remove existing records or update declaration.' });
  }

  // 3. Collation advancements declaration validation
  if (state.hasNoCollationsDeclared === null || state.hasNoCollationsDeclared === undefined) {
    errors.push({ field: 'hasNoCollationsDeclared', elementId: 'stage4CollationDeclaration', message: 'Collation declaration is mandatory for Goa succession.' });
  } else if (state.hasNoCollationsDeclared === false) {
    if (collations.length === 0) {
      errors.push({ field: 'collations', elementId: 'stage4CollationDeclaration', message: 'Collation advancements exist to disclose, but no collation records were added. Please add at least one collation record or select None.' });
    } else {
      const invalidCollation = collations.find(c => !c.beneficiaryId || !String(c.beneficiaryId).trim() || !(Number(c.amount) > 0));
      if (invalidCollation) {
        errors.push({ field: 'collations', elementId: 'stage4CollationDeclaration', message: 'Collation record requires a recipient beneficiary and positive amount.' });
      }
    }
  } else if (state.hasNoCollationsDeclared === true && collations.length > 0) {
    errors.push({ field: 'hasNoCollationsDeclared', elementId: 'stage4CollationDeclaration', message: 'You declared no collation advancements, but collation records exist. Remove existing records or update declaration.' });
  }

  return { isValid: errors.length === 0, errors, jurisdictionStatus: jurStatus };
}
