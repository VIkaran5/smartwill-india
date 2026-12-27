import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { getState, updateState, resetState } from '../../js/state/store.js';
import {
  syncRoiSelfDeclarationUiFromState,
  syncRoiStep5AcknowledgementUiFromState
} from '../../js/stage4/goaPersonalMetadata.js';
import {
  validateInheritanceDeclarations
} from '../../js/stage4/goaInheritanceDeclarations.js';
import {
  ROI_SELF_DECL_QUESTIONS,
  ROI_SELF_DECL_VERSION,
  computeRoiContextFingerprint
} from '../../js/legal/roiSelfDeclaration.js';
import { serializeDraft } from '../../js/services/draftSerializer.js';
import { STEP_GUARDS } from '../../js/wizard/guards.js';

const require = createRequire(import.meta.url);
const crypto = require('crypto');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
const hashWillSnapshot = (rec) => crypto.createHash('sha256').update(canonicalizeWillSnapshot(rec, 2)).digest('hex');

function makeAllNoAnswers() {
  const answers = {};
  for (const q of ROI_SELF_DECL_QUESTIONS) answers[q.id] = 'NO';
  return answers;
}

describe('Preview Flow Blockers (Bugs 1, 2, and 3)', () => {
  beforeEach(() => {
    resetState();
    document.body.innerHTML = `
      <div id="step1">
        <div id="stage4GoaPersonalMetadata"></div>
      </div>
      <div id="step3">
        <div id="beneficiariesContainer"></div>
      </div>
      <div id="step5">
        <div id="roiStep5AckHost"></div>
        <div id="willExecutionDetailsBox">
          <input type="date" id="willExecutionDate" value="">
          <input type="text" id="willExecutionPlace" value="">
          <p id="willExecutionValidationMsg" class="hidden"></p>
        </div>
        <input type="checkbox" id="confirmCheckbox">
      </div>
    `;
  });

  describe('Bug 1: Six answers on Step 1, acknowledgement moved to Step 5', () => {
    it('renders 6 questions on Step 1 WITHOUT the confirmation checkbox', () => {
      updateState({
        personal: {
          fullName: 'Test User',
          dob: '1985-01-01',
          addressLine1: '12-3 Test Colony',
          addressCity: 'Hyderabad',
          addressState: 'Telangana',
          addressPincode: '500034',
          pob: 'Hyderabad'
        },
        legalEvaluation: { roiSelfDeclarationEnabled: true }
      });

      syncRoiSelfDeclarationUiFromState(getState());
      const step1Section = document.getElementById('roiSelfDeclarationSection');
      expect(step1Section).not.toBeNull();
      expect(step1Section.querySelectorAll('fieldset[data-roi-question]').length).toBe(6);
      expect(step1Section.querySelector('#roiSelfDeclConfirmCheckbox')).toBeNull();
    });

    it('renders the confirmation checkbox on Step 5 and shows visible message + link if invalidated by later change', () => {
      const basePersonal = {
        fullName: 'Test User',
        dob: '1985-01-01',
        addressLine1: '12-3 Test Colony',
        addressCity: 'Hyderabad',
        addressState: 'Telangana',
        addressPincode: '500034',
        pob: 'Hyderabad'
      };
      const oldFp = computeRoiContextFingerprint(basePersonal, { personal: basePersonal, assets: [] });
      updateState({
        personal: {
          ...basePersonal,
          roiSelfDeclaration: {
            version: ROI_SELF_DECL_VERSION,
            textVersion: ROI_SELF_DECL_VERSION,
            language: 'en',
            answers: makeAllNoAnswers(),
            acknowledged: true,
            contextFingerprint: oldFp
          }
        },
        assets: [
          {
            id: 'a1',
            type: 'Bank Account / FD',
            desc: 'SBI Banjara Hills',
            details: { city: 'Hyderabad' }
          }
        ],
        legalEvaluation: { roiSelfDeclarationEnabled: true }
      });

      expect(typeof syncRoiStep5AcknowledgementUiFromState).toBe('function');
      syncRoiStep5AcknowledgementUiFromState(getState());
      const step5Ack = document.getElementById('roiStep5AckSection');
      expect(step5Ack).not.toBeNull();
      const checkbox = step5Ack.querySelector('#roiSelfDeclConfirmCheckbox');
      expect(checkbox).not.toBeNull();
      expect(checkbox.checked).toBe(false);
      const notice = step5Ack.querySelector('#roiInvalidatedNotice');
      expect(notice).not.toBeNull();
      expect(notice.textContent.trim().length).toBeGreaterThan(10);
      expect(notice.querySelector('a, button')).not.toBeNull();
    });
  });

  describe('Bug 2: Step 3 Goa declarations exemption', () => {
    it('exempts Step 3 ONLY when server flag is true, all 6 answers are NO, and no Goa signal exists', () => {
      updateState({
        willId: 'will-roi-step3',
        personal: {
          fullName: 'Test User',
          dob: '1985-01-01',
          addressCity: 'Hyderabad',
          addressState: 'Telangana',
          addressPincode: '500034',
          pob: 'Hyderabad',
          roiSelfDeclaration: {
            version: ROI_SELF_DECL_VERSION,
            textVersion: ROI_SELF_DECL_VERSION,
            answers: makeAllNoAnswers(),
            acknowledged: false
          }
        },
        legalEvaluation: { roiSelfDeclarationEnabled: true },
        legalEvaluationLifecycle: { status: 'idle', willId: 'will-roi-step3' },
        hasNoEnforceableDebtsDeclared: null,
        hasNoLifetimeGiftsDeclared: null,
        hasNoCollationsDeclared: null
      });

      const res = validateInheritanceDeclarations(getState());
      expect(res.isValid).toBe(true);
      expect(res.errors.length).toBe(0);
    });

    it('does NOT exempt Step 3 when server flag roiSelfDeclarationEnabled is missing/false', () => {
      updateState({
        willId: 'will-roi-noflag',
        personal: {
          fullName: 'Test User',
          dob: '1985-01-01',
          addressCity: 'Hyderabad',
          addressState: 'Telangana',
          addressPincode: '500034',
          pob: 'Hyderabad',
          roiSelfDeclaration: {
            version: ROI_SELF_DECL_VERSION,
            textVersion: ROI_SELF_DECL_VERSION,
            answers: makeAllNoAnswers(),
            acknowledged: false
          }
        },
        legalEvaluation: null,
        legalEvaluationLifecycle: { status: 'idle', willId: 'will-roi-noflag' },
        hasNoEnforceableDebtsDeclared: null,
        hasNoLifetimeGiftsDeclared: null,
        hasNoCollationsDeclared: null
      });

      const res = validateInheritanceDeclarations(getState());
      expect(res.isValid).toBe(false);
    });

    it('does NOT exempt Step 3 when a Goa signal exists even if all 6 answers are NO and flag is true', () => {
      updateState({
        willId: 'will-roi-goa-signal',
        personal: {
          fullName: 'Test User',
          dob: '1985-01-01',
          addressCity: 'Panaji',
          addressState: 'Goa',
          addressPincode: '403001',
          pob: 'Hyderabad',
          roiSelfDeclaration: {
            version: ROI_SELF_DECL_VERSION,
            textVersion: ROI_SELF_DECL_VERSION,
            answers: makeAllNoAnswers(),
            acknowledged: false
          }
        },
        legalEvaluation: { roiSelfDeclarationEnabled: true },
        legalEvaluationLifecycle: { status: 'idle', willId: 'will-roi-goa-signal' },
        hasNoEnforceableDebtsDeclared: null,
        hasNoLifetimeGiftsDeclared: null,
        hasNoCollationsDeclared: null
      });

      const res = validateInheritanceDeclarations(getState());
      expect(res.isValid).toBe(false);
    });
  });

  describe('Bug 3: willExecutionDate & willExecutionPlace on Step 5', () => {
    it('rejects blank, future, or under-18 willExecutionDate in STEP_GUARDS.EXECUTOR', () => {
      const base = {
        declarationAccepted: true,
        executor: { name: 'Test Executor', relation: 'Brother' },
        witnesses: [
          { name: 'Dr. Ashok Mehta', address: 'Hyderabad' },
          { name: 'Suresh Nambiar', address: 'Secunderabad' }
        ],
        personal: {
          fullName: 'Test User',
          dob: '2000-06-15',
          religion: 'Hindu',
          willExecutionPlace: 'Hyderabad, Telangana'
        }
      };

      expect(STEP_GUARDS.EXECUTOR({ ...base, personal: { ...base.personal, willExecutionDate: '' } }).ok).toBe(false);
      expect(STEP_GUARDS.EXECUTOR({ ...base, personal: { ...base.personal, willExecutionDate: '2099-01-01' } }).ok).toBe(false);
      expect(STEP_GUARDS.EXECUTOR({ ...base, personal: { ...base.personal, willExecutionDate: '2015-01-01' } }).ok).toBe(false);
      expect(STEP_GUARDS.EXECUTOR({ ...base, personal: { ...base.personal, willExecutionDate: '2026-12-20' } }).ok).toBe(true);
    });

    it('preserves willExecutionDate and willExecutionPlace in serializeDraft', () => {
      const draft = serializeDraft({
        personal: {
          fullName: 'Test User',
          dob: '1985-01-01',
          willExecutionDate: '2026-12-20',
          willExecutionPlace: 'Hyderabad, Telangana'
        }
      });
      expect(draft.personal.willExecutionDate).toBe('2026-12-20');
      expect(draft.personal.willExecutionPlace).toBe('Hyderabad, Telangana');
    });

    it('changes snapshotHash when only willExecutionDate or willExecutionPlace changes (version slot check)', () => {
      const makeRecord = (date, place) => ({
        willId: 'will-vslot',
        userId: 'usr-vslot',
        personal: {
          fullName: 'Test User',
          dob: '1985-01-01',
          willExecutionDate: date,
          willExecutionPlace: place
        }
      });
      const h1 = hashWillSnapshot(makeRecord('2026-12-20', 'Hyderabad'));
      const hDate = hashWillSnapshot(makeRecord('2026-12-21', 'Hyderabad'));
      const hPlace = hashWillSnapshot(makeRecord('2026-12-20', 'Secunderabad'));
      expect(hDate).not.toBe(h1);
      expect(hPlace).not.toBe(h1);
    });
  });
});
