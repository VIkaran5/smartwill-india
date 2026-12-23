/* Summary Preview Step Renderer with Localized Labels */
import { getState } from '../state/store.js';
import { escapeHTML } from '../utils/sanitizer.js';
import { buildCleanAddress } from '../utils/formatters.js';
import { t } from '../i18n/index.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';
import { resolveGoaJurisdictionStatus } from '../stage4/goaPersonalMetadata.js';

const TRUSTEE_PLACEHOLDER_RE = /^(?:nominated\s+trustee|testamentary\s+trustee|appointed\s+trustee|guardian|executor|tbd|n\/a|na|none|null|undefined|test|sample|dummy)$/i;
const MINOR_RELATION_RE = /\bminor\b|under\s*18|మైనర్|नाबालिग/i;

function normalizeTrusteeName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function isGoaTrusteeCardHidden(state) {
  let resolvedStatus = null;
  try {
    resolvedStatus = resolveGoaJurisdictionStatus(state);
    if (resolvedStatus === JURISDICTION_STATUS.GOA_APPLICABLE) return true;
    if (resolvedStatus === JURISDICTION_STATUS.GOA_NOT_APPLICABLE) return false;
  } catch (_) {}
  try {
    if (classifyGoaJurisdiction(state?.personal || {})?.status === JURISDICTION_STATUS.GOA_APPLICABLE) return true;
  } catch (_) {}
  const addrState = String(state?.personal?.addressState || '').trim().toLowerCase();
  if (addrState === 'goa') return true;
  return false;
}

function findMinorBequestRecipients(state) {
  const bens = Array.isArray(state?.beneficiaries) ? state.beneficiaries : [];
  const minorById = new Map();
  for (const ben of bens) {
    if (!ben || typeof ben !== 'object') continue;
    const isMinor = ben.isMinor === true ||
      (ben.age !== undefined && ben.age !== null && String(ben.age).trim() !== '' && Number(ben.age) >= 0 && Number(ben.age) < 18) ||
      MINOR_RELATION_RE.test(String(ben.relation || ben.relationship || ''));
    if (isMinor && ben.id !== undefined && ben.id !== null) {
      minorById.set(String(ben.id).trim(), ben);
    }
  }
  if (minorById.size === 0) return [];

  const matched = new Map();
  const scanRows = (rows) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      if (Number(row.percentage) > 0) {
        const refId = String(row.beneficiaryId ?? '').trim();
        if (minorById.has(refId)) matched.set(refId, minorById.get(refId));
      }
    }
  };
  for (const asset of (Array.isArray(state?.assets) ? state.assets : [])) {
    scanRows(asset?.allocations);
  }
  scanRows(state?.residuary?.allocations);
  return Array.from(matched.values());
}

export function updateTestamentaryTrusteeSection(state = getState()) {
  if (typeof document === 'undefined') return;
  const box = document.getElementById('testamentaryTrusteeBox');
  if (!box) return;
  if (isGoaTrusteeCardHidden(state)) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');

  const noticeEl = document.getElementById('trusteeMinorNotice');
  const errEl = document.getElementById('trusteeValidationMsg');
  const tr = state?.trustees || {};
  const primary = typeof tr.primaryName === 'string' ? tr.primaryName.trim() : '';
  const alternate = typeof tr.alternateName === 'string' ? tr.alternateName.trim() : '';
  const primaryValid = Boolean(primary) && !TRUSTEE_PLACEHOLDER_RE.test(primary);
  const minorRecipients = findMinorBequestRecipients(state);

  if (noticeEl) {
    if (minorRecipients.length > 0 && !primaryValid) {
      noticeEl.textContent = 'A minor beneficiary is allocated a share. Enter an explicit Primary Testamentary Trustee full legal name before generating your Will.';
      noticeEl.classList.remove('hidden');
    } else {
      noticeEl.textContent = '';
      noticeEl.classList.add('hidden');
    }
  }

  if (errEl) {
    let errText = '';
    const normPrimary = normalizeTrusteeName(primary);
    const normAlt = normalizeTrusteeName(alternate);
    const minorNames = new Set(minorRecipients.map(b => normalizeTrusteeName(b.name)).filter(Boolean));
    if (primary && TRUSTEE_PLACEHOLDER_RE.test(primary)) {
      errText = 'Please enter the actual full legal name of the Primary Testamentary Trustee (not a placeholder like TBD, N/A, Executor, or Guardian).';
    } else if (alternate && TRUSTEE_PLACEHOLDER_RE.test(alternate)) {
      errText = 'Please enter the actual full legal name of the Alternate Testamentary Trustee (not a placeholder).';
    } else if (primary && alternate && normPrimary === normAlt) {
      errText = 'Alternate Testamentary Trustee cannot be the same person as the Primary Testamentary Trustee.';
    } else if (primary && minorNames.has(normPrimary)) {
      errText = 'A minor beneficiary receiving a bequest cannot be appointed as Primary Testamentary Trustee.';
    } else if (alternate && minorNames.has(normAlt)) {
      errText = 'A minor beneficiary receiving a bequest cannot be appointed as Alternate Testamentary Trustee.';
    }
    if (errText) {
      errEl.textContent = errText;
      errEl.classList.remove('hidden');
    } else {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
  }
}

export function renderSummary() {
  const container = document.getElementById('willSummaryPreview');
  if (!container) return;

  const state = getState();
  const p = state.personal || {};
  const fullAddress = buildCleanAddress(p);
  const notProvidedStr = t('summary.notProvided');
  const idRef = (p.govtIdType && p.govtIdDigits) ? `${p.govtIdType} (Ending in: ${p.govtIdDigits})` : notProvidedStr;

  let formattedDob = escapeHTML(p.dob || notProvidedStr);
  if (p.dob && p.dob.includes('-')) {
    const parts = p.dob.split('-');
    if (parts.length === 3) {
      const year = Number(parts[0]);
      if (year > new Date().getFullYear()) {
        formattedDob = `${escapeHTML(p.dob)} <span style="color:#f43f5e; font-size:0.75rem;">${t('summary.checkYearWarning')}</span>`;
      }
    }
  }

  const assets = Array.isArray(state.assets) ? state.assets : [];
  const beneficiaries = Array.isArray(state.beneficiaries) ? state.beneficiaries : [];

  let html = `
    <div class="summary-section">
      <h4>${t('summary.testatorDetails') || '👤 Testator (Will Creator) Details'}</h4>
      <p><strong>${t('summary.name') || 'Name:'}</strong> ${escapeHTML(p.fullName || notProvidedStr)}</p>
      <p><strong>${t('summary.dob') || 'DOB:'}</strong> ${formattedDob} | <strong>${t('summary.religion') || 'Religion:'}</strong> ${escapeHTML(p.religion || notProvidedStr)}</p>
      <p><strong>${t('summary.govtIdRef') || 'Govt Identity Reference:'}</strong> ${escapeHTML(idRef)}</p>
      <p><strong>${t('summary.address') || 'Permanent Address:'}</strong> ${escapeHTML(fullAddress || notProvidedStr)}</p>
    </div>

    <div class="summary-section">
      <h4>${t('summary.assets') || '📦 Assets'} (${assets.length})</h4>
      <ul>
  `;

  if (assets.length === 0) {
    html += `<li><em>${notProvidedStr}</em></li>`;
  } else {
    assets.forEach(a => {
      html += `<li><strong>${escapeHTML(a.type || 'Asset')}:</strong> ${escapeHTML(a.desc || notProvidedStr)} ${a.value ? '(' + (t('summary.approx') || 'Approx') + ' ₹' + Number(a.value).toLocaleString('en-IN') + ')' : ''}</li>`;
    });
  }

  html += `
      </ul>
    </div>

    <div class="summary-section">
      <h4>${t('summary.beneficiaries') || '👨‍👩‍👧‍👦 Beneficiaries'} (${beneficiaries.length})</h4>
      <ul>
  `;

  if (beneficiaries.length === 0) {
    html += `<li><em>${notProvidedStr}</em></li>`;
  } else {
    beneficiaries.forEach(b => {
      const benIdRef = (b.idType && b.idDigits) ? ` [${t('summary.idLabel') || 'ID'}: ${b.idType} ${t('summary.endingLabel') || 'Ending'} XXXX-${b.idDigits}]` : '';
      html += `<li><strong>${escapeHTML(b.name || 'Beneficiary')}:</strong> ${escapeHTML(b.relation || '')} (${escapeHTML(b.phone || '')})${escapeHTML(benIdRef)}</li>`;
    });
  }

  html += `
      </ul>
    </div>

    <div class="summary-section">
      <h4>${t('summary.allocations') || '📊 Asset Allocations (Distribution)'}</h4>
  `;

  if (assets.length === 0) {
    html += `<p><em>${notProvidedStr}</em></p>`;
  } else {
    assets.forEach(asset => {
      const rawAllocs = asset.allocations || [];
      const allocs = rawAllocs.filter(al => Number(al.percentage) > 0);
      const shareLabel = (t('summary.share') && t('summary.share') !== 'summary.share') ? t('summary.share') : 'Share';
      html += `
        <div style="margin-bottom: 12px; padding: 10px 14px; background: rgba(0,0,0,0.02); border-left: 3px solid var(--primary, #1e3a8a); border-radius: 6px;">
          <div style="font-weight: 700; color: var(--text-main); margin-bottom: 6px;">📦 ${escapeHTML(asset.type || 'Asset')}: ${escapeHTML(asset.desc || notProvidedStr)}</div>
          <ul style="margin: 0; padding: 0; list-style: none;">
      `;
      if (allocs.length === 0) {
        html += `<li style="color:var(--text-muted); font-style:italic; padding:4px 0;">100% Equal distribution among all beneficiaries</li>`;
      } else {
        allocs.forEach(al => {
          const ben = beneficiaries.find(b => b.id === al.beneficiaryId);
          const benName = ben ? `${ben.name || 'Beneficiary'} (${ben.relation || ''})` : `Beneficiary #${al.beneficiaryId}`;
          html += `
            <li style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; border-bottom:1px dashed var(--border-light, rgba(0,0,0,0.08));">
              <span>👤 ${escapeHTML(benName)}</span>
              <span style="background:rgba(245, 158, 11, 0.12); color:#b45309; font-weight:700; padding:2px 10px; border-radius:999px; font-size:0.85rem; border:1px solid rgba(245, 158, 11, 0.3);">${al.percentage}% ${shareLabel}</span>
            </li>
          `;
        });
      }
      html += `
          </ul>
        </div>
      `;
    });
  }

  const resAllocs = Array.isArray(state.residuary?.allocations)
    ? state.residuary.allocations.filter(al => Number(al?.percentage) > 0)
    : [];
  if (!isGoaTrusteeCardHidden(state) && resAllocs.length > 0) {
    const shareLabel = (t('summary.share') && t('summary.share') !== 'summary.share') ? t('summary.share') : 'Share';
    html += `
      <div style="margin-bottom: 12px; padding: 10px 14px; background: rgba(0,0,0,0.02); border-left: 3px solid var(--accent-gold, #f59e0b); border-radius: 6px;">
        <div style="font-weight: 700; color: var(--text-main); margin-bottom: 6px;">${t('summary.residuary') || '📜 Residuary Estate (Remaining / Unlisted Assets)'}</div>
        <ul style="margin: 0; padding: 0; list-style: none;">
    `;
    resAllocs.forEach(al => {
      const ben = beneficiaries.find(b => String(b.id) === String(al.beneficiaryId));
      const benName = ben ? `${ben.name || 'Beneficiary'} (${ben.relation || ''})` : `Beneficiary #${al.beneficiaryId}`;
      html += `
          <li style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; border-bottom:1px dashed var(--border-light, rgba(0,0,0,0.08));">
            <span>👤 ${escapeHTML(benName)}</span>
            <span style="background:rgba(245, 158, 11, 0.12); color:#b45309; font-weight:700; padding:2px 10px; border-radius:999px; font-size:0.85rem; border:1px solid rgba(245, 158, 11, 0.3);">${escapeHTML(al.percentage)}% ${shareLabel}</span>
          </li>
      `;
    });
    html += `
        </ul>
      </div>
    `;
  }

  html += `
    </div>

    <div class="summary-section">
      <h4>${t('summary.executor') || '⚖️ Appointed Will Executor'}</h4>
  `;

  const executor = state.executor || {};
  const execName = (executor.name || '').trim();
  const execRelation = (executor.relation || '').trim();

  if (execName) {
    html += `
      <p><strong>${t('summary.name') || 'Name:'}</strong> ${escapeHTML(execName)} | <strong>${t('summary.relation') || 'Relationship:'}</strong> ${escapeHTML(execRelation || notProvidedStr)}</p>
    `;
    if (executor.alternateName) {
      html += `
        <p class="text-xs text-muted" style="margin-top:4px;"><strong>Alternate:</strong> ${escapeHTML(executor.alternateName)} (${escapeHTML(executor.alternateRelation || notProvidedStr)})</p>
      `;
    }
  } else {
    html += `
      <p style="color: var(--text-muted); font-style: italic; font-size: 0.9rem;">${t('summary.executorNone') || 'No Executor appointed (Under Indian Succession Act, court will appoint administrator if unassigned).'}</p>
    `;
  }

  html += `
    </div>
  `;

  const trustees = state.trustees || {};
  const trusteePrimary = (typeof trustees.primaryName === 'string' ? trustees.primaryName : '').trim();
  const trusteeAlternate = (typeof trustees.alternateName === 'string' ? trustees.alternateName : '').trim();
  if (!isGoaTrusteeCardHidden(state) && (trusteePrimary || trusteeAlternate)) {
    html += `
    <div class="summary-section">
      <h4>${t('summary.trustee') || '🛡️ Testamentary Trustee (Minor Beneficiaries)'}</h4>
      <p><strong>${t('summary.name') || 'Name:'}</strong> ${escapeHTML(trusteePrimary || notProvidedStr)}</p>
      ${trusteeAlternate ? `<p class="text-xs text-muted" style="margin-top:4px;"><strong>${t('summary.trusteeAlternate') || 'Alternate Trustee:'}</strong> ${escapeHTML(trusteeAlternate)}</p>` : ''}
    </div>
    `;
  }

  container.innerHTML = html;
  updateTestamentaryTrusteeSection(state);
}
