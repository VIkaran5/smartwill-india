/* Allocation Step Renderer */
import { getState, updateState } from '../state/store.js';
import { escapeHTML } from '../utils/sanitizer.js';
import { t } from '../i18n/index.js';
import { showToast } from '../ui/toast.js';
import { normalizeBeneficiaryId } from '../wizard/guards.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';
import { resolveGoaJurisdictionStatus } from '../stage4/goaPersonalMetadata.js';

function isGoaResiduaryCardHidden(state) {
  let resolvedStatus = null;
  try {
    resolvedStatus = resolveGoaJurisdictionStatus(state);
    if (resolvedStatus === JURISDICTION_STATUS.GOA_APPLICABLE) return true;
    if (resolvedStatus === JURISDICTION_STATUS.GOA_NOT_APPLICABLE) return false;
  } catch (_) {}
  try {
    if (classifyGoaJurisdiction(state?.personal || {})?.status === JURISDICTION_STATUS.GOA_APPLICABLE) return true;
  } catch (_) {}
  return String(state?.personal?.addressState || '').trim().toLowerCase() === 'goa';
}

export function getAllocStatus(totalPct, rowsValid = true) {
  if (!rowsValid) {
    return { text: 'Invalid allocation entries', badgeClass: 'badge-invalid', color: '#f43f5e' };
  }
  const displayTotal = Number.isFinite(totalPct) ? Number(totalPct.toFixed(2)) : 0;
  if (displayTotal === 100) {
    return {
      text: t('form.allocatedValid') || '✓ 100% Allocated',
      badgeClass: 'badge-valid',
      color: '#10b981'
    };
  }
  if (displayTotal < 100) {
    const remaining = Number((100 - displayTotal).toFixed(2));
    return {
      text: `${displayTotal}% (${remaining}% ${t('form.remaining') || 'remaining'})`,
      badgeClass: 'badge-warning',
      color: '#f59e0b'
    };
  }
  const over = Number((displayTotal - 100).toFixed(2));
  return {
    text: `${displayTotal}% (${over}% ${t('form.overallocated') || 'over limit'})`,
    badgeClass: 'badge-invalid',
    color: '#f43f5e'
  };
}

export function areAllocationRowsStructurallyValid(allocations, beneficiaries) {
  if (!Array.isArray(allocations) || allocations.length === 0 || !Array.isArray(beneficiaries)) return false;
  const activeIds = new Set(beneficiaries.map(item => normalizeBeneficiaryId(item?.id)).filter(Boolean));
  if (activeIds.size !== beneficiaries.length) return false;
  const seen = new Set();
  const allowed = new Set(['beneficiaryId', 'percentage', 'isExemptFromReduction', 'reductionPriorityOrder']);
  for (const allocation of allocations) {
    if (!allocation || typeof allocation !== 'object' || Array.isArray(allocation) ||
        Object.keys(allocation).some(key => !allowed.has(key))) return false;
    const id = normalizeBeneficiaryId(allocation.beneficiaryId);
    if (!id || !activeIds.has(id) || seen.has(id)) return false;
    if (typeof allocation.percentage !== 'number' || !Number.isInteger(allocation.percentage) ||
        allocation.percentage < 1 || allocation.percentage > 100) return false;
    if (Object.prototype.hasOwnProperty.call(allocation, 'isExemptFromReduction') &&
        typeof allocation.isExemptFromReduction !== 'boolean') return false;
    if (Object.prototype.hasOwnProperty.call(allocation, 'reductionPriorityOrder') &&
        (!Number.isInteger(allocation.reductionPriorityOrder) || allocation.reductionPriorityOrder <= 0)) return false;
    seen.add(id);
  }
  return true;
}

/** Pure whole-number split. Remainder points are distributed one-by-one. */
export function calculateSplitEqually(beneficiaries) {
  if (!Array.isArray(beneficiaries) || beneficiaries.length === 0) return [];
  if (beneficiaries.length > 100) {
    throw new RangeError('EXCEEDS_MAX_BENEFICIARIES_FOR_SPLIT');
  }

  const ids = new Set();
  const normalized = beneficiaries.map((beneficiary, index) => {
    const id = normalizeBeneficiaryId(beneficiary?.id);
    if (!id) throw new TypeError(`INVALID_BENEFICIARY_ID:${index}`);
    if (ids.has(id)) throw new TypeError(`DUPLICATE_BENEFICIARY_ID:${id}`);
    ids.add(id);
    return beneficiary.id;
  });

  const base = Math.floor(100 / normalized.length);
  const remainder = 100 % normalized.length;
  return normalized.map((beneficiaryId, index) => ({
    beneficiaryId,
    percentage: base + (index < remainder ? 1 : 0)
  }));
}

export function renderAllocations() {
  const container = document.getElementById('allocationContainer');
  if (!container) return;

  const state = getState();
  const assets = Array.isArray(state.assets) ? state.assets : [];
  const beneficiaries = Array.isArray(state.beneficiaries) ? state.beneficiaries : [];
  container.innerHTML = '';

  // Rendering is deliberately pure: an unallocated asset remains unallocated
  // until the testator explicitly enters percentages or selects Split Equally.
  assets.forEach(asset => {
    const allocations = Array.isArray(asset.allocations) ? asset.allocations : [];
    const card = document.createElement('div');
    card.className = 'allocation-card';
    card.id = `alloc-card-${asset.id}`;

    const totalPct = allocations.reduce((sum, allocation) => {
      return sum + (typeof allocation?.percentage === 'number' && Number.isFinite(allocation.percentage)
        ? allocation.percentage : 0);
    }, 0);
    const status = getAllocStatus(totalPct, allocations.length === 0 ? true : areAllocationRowsStructurallyValid(allocations, beneficiaries));

    let html = `
      <div class="alloc-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <h4 class="alloc-asset-title" style="margin:0;">📦 ${escapeHTML(asset.type)}: ${escapeHTML(asset.desc || 'Unspecified Asset')}</h4>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-xs btn-split-equal" data-asset="${escapeHTML(asset.id)}" style="font-size:0.78rem; padding:4px 10px; border-color:var(--accent-gold, #f59e0b); color:var(--accent-gold, #b45309); border-radius:6px; cursor:pointer; font-weight:600;">${t('form.splitEqually') || '⚡ Split Equally'}</button>
          <span class="alloc-status-badge ${status.badgeClass}" id="alloc-badge-${escapeHTML(asset.id)}">${status.text}</span>
        </div>
      </div>
      <div class="alloc-progress-bar-bg" style="margin-top:10px; margin-bottom:14px;">
        <div class="alloc-progress-bar-fill" id="alloc-bar-${escapeHTML(asset.id)}" style="width: ${Math.min(Math.max(totalPct, 0), 100)}%; background-color: ${status.color};"></div>
      </div>
    `;

    beneficiaries.forEach(beneficiary => {
      const beneficiaryKey = normalizeBeneficiaryId(beneficiary.id);
      const currentAllocation = allocations.find(allocation =>
        normalizeBeneficiaryId(allocation?.beneficiaryId) === beneficiaryKey
      );
      const percentage = currentAllocation !== undefined ? currentAllocation.percentage : 0;
      const benIdStr = (beneficiary.idType && beneficiary.idDigits)
        ? ` [${beneficiary.idType}: XXXX-${beneficiary.idDigits}]` : '';

      html += `
        <div class="alloc-ben-row">
          <span class="alloc-ben-name">👤 ${escapeHTML(beneficiary.name || 'Beneficiary')} <span style="color:var(--text-muted); font-size:0.88rem;">(${escapeHTML(beneficiary.relation || '')})${escapeHTML(benIdStr)}</span></span>
          <div class="alloc-input-wrap">
            <input type="number" class="form-control alloc-pct-input"
                   data-asset="${escapeHTML(asset.id)}" data-ben="${escapeHTML(beneficiary.id)}"
                   min="1" max="100" step="1" value="${escapeHTML(percentage)}">
            <span style="font-weight:700; color:var(--text-muted);">%</span>
          </div>
        </div>
      `;
    });

    card.innerHTML = html;
    container.appendChild(card);
  });

  bindAllocationEvents();
  renderResiduaryAllocation(state);
}

export function renderResiduaryAllocation(state = getState()) {
  const card = document.getElementById('residuaryAllocationCard');
  if (!card) return;
  if (isGoaResiduaryCardHidden(state)) {
    card.classList.add('hidden');
    card.innerHTML = '';
    return;
  }
  card.classList.remove('hidden');

  const beneficiaries = Array.isArray(state?.beneficiaries) ? state.beneficiaries : [];
  const allocations = Array.isArray(state?.residuary?.allocations) ? state.residuary.allocations : [];
  const totalPct = allocations.reduce((sum, allocation) =>
    sum + (typeof allocation?.percentage === 'number' && Number.isFinite(allocation.percentage)
      ? allocation.percentage : 0), 0);
  const status = getAllocStatus(totalPct, allocations.length === 0 ? true : areAllocationRowsStructurallyValid(allocations, beneficiaries));

  let html = `
    <div class="alloc-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
      <div>
        <h4 class="alloc-asset-title" style="margin:0;">${t('form.residuaryTitle') || '📜 Residuary Estate (Remaining / Unlisted Assets)'}</h4>
        <p class="text-xs text-muted" style="margin:4px 0 0 0;">${t('form.residuaryHelp') || 'Covers any remaining, unlisted, or future assets not listed above. Must total exactly 100%.'}</p>
      </div>
      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
        <button type="button" class="btn btn-outline btn-xs" id="btnResiduarySplitEqual" style="font-size:0.78rem; padding:4px 10px; border-color:var(--accent-gold, #f59e0b); color:var(--accent-gold, #b45309); border-radius:6px; cursor:pointer; font-weight:600;">${t('form.splitEqually') || '⚡ Split Equally'}</button>
        <button type="button" class="btn btn-outline btn-xs" id="btnResiduaryClear" style="font-size:0.78rem; padding:4px 10px; border-radius:6px; cursor:pointer;">${t('form.residuaryClear') || 'Clear'}</button>
        <span class="alloc-status-badge ${status.badgeClass}" id="residuary-alloc-badge">${status.text}</span>
      </div>
    </div>
    <div class="alloc-progress-bar-bg" style="margin-top:10px; margin-bottom:14px;">
      <div class="alloc-progress-bar-fill" id="residuary-alloc-bar" style="width: ${Math.min(Math.max(totalPct, 0), 100)}%; background-color: ${status.color};"></div>
    </div>
  `;

  beneficiaries.forEach(beneficiary => {
    const beneficiaryKey = normalizeBeneficiaryId(beneficiary.id);
    const currentAllocation = allocations.find(allocation =>
      normalizeBeneficiaryId(allocation?.beneficiaryId) === beneficiaryKey
    );
    const percentage = currentAllocation !== undefined ? currentAllocation.percentage : 0;
    const benIdStr = (beneficiary.idType && beneficiary.idDigits)
      ? ` [${beneficiary.idType}: XXXX-${beneficiary.idDigits}]` : '';

    html += `
      <div class="alloc-ben-row">
        <span class="alloc-ben-name">👤 ${escapeHTML(beneficiary.name || 'Beneficiary')} <span style="color:var(--text-muted); font-size:0.88rem;">(${escapeHTML(beneficiary.relation || '')})${escapeHTML(benIdStr)}</span></span>
        <div class="alloc-input-wrap">
          <input type="number" class="form-control residuary-pct-input"
                 data-ben="${escapeHTML(beneficiary.id)}"
                 min="0" max="100" step="1" value="${escapeHTML(percentage)}">
          <span style="font-weight:700; color:var(--text-muted);">%</span>
        </div>
      </div>
    `;
  });

  card.innerHTML = html;

  card.querySelectorAll('.residuary-pct-input').forEach(element => {
    element.addEventListener('input', event => {
      const beneficiaryId = event.target.dataset.ben;
      const rawValue = event.target.value;
      const value = rawValue === '' ? 0 : Number(rawValue);
      const currentState = getState();
      const beneficiary = (currentState.beneficiaries || []).find(item =>
        normalizeBeneficiaryId(item.id) === normalizeBeneficiaryId(beneficiaryId)
      );
      if (!beneficiary) return;
      const key = normalizeBeneficiaryId(beneficiary.id);
      const existingRows = Array.isArray(currentState.residuary?.allocations) ? currentState.residuary.allocations : [];
      let nextRows;
      if (rawValue === '' || value === 0) {
        nextRows = existingRows.filter(item => normalizeBeneficiaryId(item?.beneficiaryId) !== key);
      } else {
        const storedValue = Number.isFinite(value) ? value : rawValue;
        const exists = existingRows.some(item => normalizeBeneficiaryId(item?.beneficiaryId) === key);
        nextRows = exists
          ? existingRows.map(item => normalizeBeneficiaryId(item?.beneficiaryId) === key
            ? { beneficiaryId: item.beneficiaryId, percentage: storedValue } : item)
          : [...existingRows, { beneficiaryId: beneficiary.id, percentage: storedValue }];
      }
      updateState({ residuary: { allocations: nextRows } });

      const total = nextRows.reduce((sum, allocation) =>
        sum + (typeof allocation?.percentage === 'number' && Number.isFinite(allocation.percentage)
          ? allocation.percentage : 0), 0);
      const nextStatus = getAllocStatus(total, nextRows.length === 0 ? true : areAllocationRowsStructurallyValid(nextRows, currentState.beneficiaries));
      const badge = document.getElementById('residuary-alloc-badge');
      const bar = document.getElementById('residuary-alloc-bar');
      if (badge) {
        badge.className = `alloc-status-badge ${nextStatus.badgeClass}`;
        badge.textContent = nextStatus.text;
      }
      if (bar) {
        bar.style.width = `${Math.min(Math.max(total, 0), 100)}%`;
        bar.style.backgroundColor = nextStatus.color;
      }
    });
  });

  const splitBtn = document.getElementById('btnResiduarySplitEqual');
  if (splitBtn) {
    splitBtn.addEventListener('click', () => {
      const currentState = getState();
      if (!Array.isArray(currentState.beneficiaries) || currentState.beneficiaries.length === 0) return;
      try {
        const allocationsEqual = calculateSplitEqually(currentState.beneficiaries);
        updateState({ residuary: { allocations: allocationsEqual } });
        renderResiduaryAllocation(getState());
        showToast('success', t('toast.splitSuccessTitle') || '100% Split Equally! ⚡', t('form.residuaryTitle') || 'Residuary Estate');
      } catch (error) {
        showToast('error', 'Unable to Split Equally', error.message);
      }
    });
  }

  const clearBtn = document.getElementById('btnResiduaryClear');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      updateState({ residuary: { allocations: [] } });
      renderResiduaryAllocation(getState());
    });
  }
}

function bindAllocationEvents() {
  document.querySelectorAll('.alloc-pct-input').forEach(element => {
    element.addEventListener('input', event => {
      const assetId = event.target.dataset.asset;
      const beneficiaryId = event.target.dataset.ben;
      const rawValue = event.target.value;
      const value = rawValue === '' ? '' : Number(rawValue);
      const storedValue = rawValue === '' ? '' : (Number.isFinite(value) ? value : rawValue);
      const state = getState();
      const beneficiary = state.beneficiaries.find(item =>
        normalizeBeneficiaryId(item.id) === normalizeBeneficiaryId(beneficiaryId)
      );
      if (!beneficiary) return;

      const assets = state.assets.map(asset => {
        if (String(asset.id) !== String(assetId)) return asset;
        const allocations = Array.isArray(asset.allocations) ? asset.allocations : [];
        const key = normalizeBeneficiaryId(beneficiary.id);
        const exists = allocations.some(item => normalizeBeneficiaryId(item?.beneficiaryId) === key);
        const nextAllocations = exists
          ? allocations.map(item => normalizeBeneficiaryId(item?.beneficiaryId) === key
            ? { ...item, percentage: storedValue } : item)
          : [...allocations, { beneficiaryId: beneficiary.id, percentage: storedValue }];
        return { ...asset, allocations: nextAllocations };
      });
      updateState({ assets });

      const updatedAsset = assets.find(asset => String(asset.id) === String(assetId));
      const totalPct = (updatedAsset?.allocations || []).reduce((sum, allocation) =>
        sum + (typeof allocation?.percentage === 'number' && Number.isFinite(allocation.percentage)
          ? allocation.percentage : 0), 0);
      const status = getAllocStatus(totalPct, areAllocationRowsStructurallyValid(updatedAsset?.allocations || [], state.beneficiaries));
      const badge = document.getElementById(`alloc-badge-${assetId}`);
      const bar = document.getElementById(`alloc-bar-${assetId}`);
      if (badge) {
        badge.className = `alloc-status-badge ${status.badgeClass}`;
        badge.textContent = status.text;
      }
      if (bar) {
        bar.style.width = `${Math.min(Math.max(totalPct, 0), 100)}%`;
        bar.style.backgroundColor = status.color;
      }
    });
  });

  document.querySelectorAll('.btn-split-equal').forEach(element => {
    element.addEventListener('click', event => {
      const assetId = event.currentTarget?.dataset?.asset ?? event.target?.dataset?.asset;
      splitEqually(assetId);
    });
  });
}

export function splitEqually(assetId) {
  const state = getState();
  const asset = state.assets.find(item => String(item.id) === String(assetId));
  if (!asset || !Array.isArray(state.beneficiaries) || state.beneficiaries.length === 0) return false;
  if (state.beneficiaries.length > 100) {
    showToast('warning', 'Maximum Beneficiaries Reached', 'Split Equally supports at most 100 beneficiaries.');
    return false;
  }

  let allocations;
  try {
    allocations = calculateSplitEqually(state.beneficiaries);
  } catch (error) {
    showToast('error', 'Unable to Split Equally', error.message);
    return false;
  }

  const assets = state.assets.map(item => String(item.id) === String(assetId)
    ? { ...item, allocations } : item);
  updateState({ assets });
  renderAllocations();
  showToast('success', t('toast.splitSuccessTitle') || '100% Split Equally! ⚡', t('toast.splitSuccessDesc') || 'Divided asset evenly among family members.');
  return true;
}
