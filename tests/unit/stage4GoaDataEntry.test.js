import { beforeEach, describe, expect, it } from 'vitest';
import { getState, resetState, updateState, recordConsent } from '../../js/state/store.js';
import { initGoaPersonalMetadata, validateGoaPersonalMetadata, resolveGoaJurisdictionStatus } from '../../js/stage4/goaPersonalMetadata.js';
import { renderGoaInheritanceDeclarations, validateInheritanceDeclarations } from '../../js/stage4/goaInheritanceDeclarations.js';
import { bindEvents } from '../../js/events/bindings.js';
import { WizardController } from '../../js/wizard/controller.js';
import { JURISDICTION_STATUS } from '../../js/legal/goaJurisdiction.js';
import { createAuthenticatedServerContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';
import crypto from 'node:crypto';
import { setCryptographicContextVerifier, verifyServerContextToken } from '../../js/legal/evidenceValidator.js';
import { verifyCryptographicContextToken, canonicalizeContextClaims, getSigningKey } from '../../server/evidenceVerificationEngine.js';
import {
  evaluateWillLegalCompliance,
  isEvaluationCurrent,
  markEvaluationStale,
  invalidateLegalEvaluation,
  computeEvaluationInputFingerprint
} from '../../js/services/legalCompliance.js';
import { createEvaluateLegalHandler } from '../../api/evaluate-legal.js';

if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
}

function setupFullWizardDom() {
  document.body.innerHTML = `
    <div id="wizardContainer">
      <div class="step-item active" data-step="1"></div>
      <div class="step-item" data-step="2"></div>
      <div class="step-item" data-step="3"></div>
      <div class="step-item" data-step="4"></div>
      <div class="step-item" data-step="5"></div>
      <div class="step-item" data-step="6"></div>

      <div id="step1" class="wizard-step active">
        <input id="dpdpConsentCheckbox" type="checkbox" checked>
        <div class="address-section-box"></div>
        <input id="fullName" value="Antonio Fernandes">
        <input id="fatherName" value="Joao Fernandes">
        <input id="dob" type="date" value="1980-01-01">
        <select id="gender"><option value="Male" selected>Male</option></select>
        <select id="religion"><option value="Christian" selected>Christian</option></select>
        <select id="govtIdType"><option value="PAN Card" selected>PAN Card</option></select>
        <input id="govtIdDigits" value="123F">
        <input id="phone" value="9876543210">
        <input id="email" value="antonio@example.com">
        <input id="addressLine1" value="House 123">
        <input id="addressCity" value="Margao">
        <input id="addressState" value="Goa">
        <input id="addressPincode" value="403601" data-status="verified">
        <div id="pincodeStatusBadge" class="hidden"></div>
        <button id="btnVerifyPincode" type="button">Verify</button>
      </div>

      <div id="step2" class="wizard-step hidden">
        <div id="assetsContainer"></div>
        <button id="addAssetBtn" type="button">Add Asset</button>
      </div>

      <div id="step3" class="wizard-step hidden">
        <div id="beneficiariesContainer"></div>
        <button id="addBeneficiaryBtn" type="button">Add Beneficiary</button>
      </div>

      <div id="step4" class="wizard-step hidden"><div id="allocationsContainer"></div></div>
      <div id="step5" class="wizard-step hidden"><div id="summaryContainer"></div></div>
      <div id="step6" class="wizard-step hidden"></div>

      <button id="prevBtn" type="button">Previous</button>
      <button id="nextBtn" type="button">Next</button>
      <button id="resetDataBtn" type="button">Reset</button>
    </div>
  `;
}

beforeEach(() => {
  if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = function() {};
  }
  setCryptographicContextVerifier(verifyCryptographicContextToken);
  resetState();
  recordConsent();
  setupFullWizardDom();
  updateState({
    currentStep: 1,
    personal: {
      fullName: 'Antonio Fernandes',
      fatherName: 'Joao Fernandes',
      dob: '1980-01-01',
      addressPincode: '403601',
      addressState: 'Goa',
      phone: '9876543210',
      govtIdType: 'PAN Card',
      govtIdDigits: '123F',
      pob: 'Margao, Goa',
      motherName: 'Maria Fernandes',
      occupation: 'Architect',
      maritalStatus: 'MARRIED'
    },
    assets: [{ id: 1, type: 'Bank Account / FD', desc: 'HDFC Savings', value: 100000 }],
    beneficiaries: [{ id: 'b1', name: 'Paulo Fernandes', relation: 'Son', phone: '9876543210', idType: 'PAN Card', idDigits: '5678' }],
    familyStructure: { maritalStatus: 'MARRIED', children: [] }
  });
});

describe('Stage 4 Goa personal metadata & statutory jurisdiction routing', () => {
  it('captures mandatory personal metadata and derives age/PIN mapping', () => {
    expect(initGoaPersonalMetadata()).toBe(true);
    document.getElementById('stage4PlaceOfBirth').value = 'Margao, Goa';
    document.getElementById('stage4PlaceOfBirth').dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('stage4MotherName').value = 'Mother Name';
    document.getElementById('stage4MotherName').dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('stage4Occupation').value = 'Teacher';
    document.getElementById('stage4Occupation').dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('stage4MaritalStatus').value = 'MARRIED';
    document.getElementById('stage4MaritalStatus').dispatchEvent(new Event('change', { bubbles: true }));

    expect(getState().personal.pob).toBe('Margao, Goa');
    expect(getState().personal.motherName).toBe('Mother Name');
    expect(getState().personal.occupation).toBe('Teacher');
    expect(getState().personal.pincode).toBe('403601');
    expect(getState().personal.age).toBeGreaterThan(0);
    expect(getState().familyStructure.maritalStatus).toBe('MARRIED');
  });

  it('validates Goa personal particulars and rejects missing statutory fields', () => {
    // Missing pob: place of birth is mandatory to evaluate Section 1(4)
    updateState({ personal: { pob: '', motherName: 'Mother', occupation: 'Lawyer', maritalStatus: 'SINGLE' } });
    let val = validateGoaPersonalMetadata(getState());
    expect(val.isValid).toBe(false);
    expect(val.errors.some(e => e.field === 'pob')).toBe(true);

    // Missing motherName when Goa jurisdiction is applicable/undetermined
    updateState({ personal: { pob: 'Panaji, Goa', motherName: '', occupation: 'Lawyer', maritalStatus: 'SINGLE' } });
    val = validateGoaPersonalMetadata(getState());
    expect(val.isValid).toBe(false);
    expect(val.errors.some(e => e.field === 'motherName')).toBe(true);

    // Missing occupation
    updateState({ personal: { pob: 'Panaji, Goa', motherName: 'Mother', occupation: '', maritalStatus: 'SINGLE' } });
    val = validateGoaPersonalMetadata(getState());
    expect(val.isValid).toBe(false);
    expect(val.errors.some(e => e.field === 'occupation')).toBe(true);

    // Missing marital status
    updateState({ personal: { pob: 'Panaji, Goa', motherName: 'Mother', occupation: 'Lawyer', maritalStatus: '' }, familyStructure: { maritalStatus: '' } });
    val = validateGoaPersonalMetadata(getState());
    expect(val.isValid).toBe(false);
    expect(val.errors.some(e => e.field === 'maritalStatus')).toBe(true);

    // All fields valid
    updateState({ personal: { pob: 'Panaji, Goa', motherName: 'Mother', occupation: 'Lawyer', maritalStatus: 'SINGLE' } });
    val = validateGoaPersonalMetadata(getState());
    expect(val.isValid).toBe(true);
    expect(val.errors).toHaveLength(0);
  });

  describe('Blocker 2: Server-authenticated jurisdiction resolution', () => {
    it('fails closed to GOA_STATUS_UNDETERMINED when client injects legalEvaluation status without authentic server context', () => {
      // Adversarial tamper simulation: client state attempts to force GOA_NOT_APPLICABLE
      const manipulatedState = {
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE }
        }
      };

      const resolved = resolveGoaJurisdictionStatus(manipulatedState);
      // Must NOT accept unauthenticated client claim; must fail closed
      expect(resolved).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    it('accepts authoritative backend legal evaluation when signed server context token is valid', () => {
      const validContext = createAuthenticatedServerContext({
        userId: 'usr-stage4-valid',
        willId: 'will-stage4-valid',
        purpose: 'LEGAL_EVALUATION'
      });

      const authenticatedState = {
        personal: { pob: 'Mumbai, Maharashtra' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: validContext
        }
      };

      const resolved = resolveGoaJurisdictionStatus(authenticatedState);
      expect(resolved).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);

      const nonGoaVal = validateGoaPersonalMetadata(authenticatedState);
      expect(nonGoaVal.isValid).toBe(true);
      expect(nonGoaVal.jurisdictionStatus).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);
    });

    it('rejects forged 64-character hex signature and fails closed to GOA_STATUS_UNDETERMINED', () => {
      const validContext = createAuthenticatedServerContext({
        userId: 'usr-stage4-forged',
        willId: 'will-stage4-forged',
        purpose: 'LEGAL_EVALUATION'
      });

      const forgedContext = {
        ...validContext,
        signature: 'f'.repeat(64) // Forged signature
      };

      const tokenCheck = verifyServerContextToken(forgedContext, 'LEGAL_EVALUATION');
      expect(tokenCheck.isValid).toBe(false);
      expect(tokenCheck.blockerCode).toMatch(/ERR_INVALID_SERVER_CONTEXT_SIGNATURE/);

      const forgedState = {
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: forgedContext
        }
      };

      const resolved = resolveGoaJurisdictionStatus(forgedState);
      expect(resolved).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    it('fails closed to GOA_STATUS_UNDETERMINED when server context token has expired', () => {
      const expiredContext = createAuthenticatedServerContext({
        userId: 'usr-stage4-exp',
        willId: 'will-stage4-exp',
        purpose: 'LEGAL_EVALUATION',
        ttlMs: -1000 // Expired in the past
      });

      const tokenCheck = verifyServerContextToken(expiredContext, 'LEGAL_EVALUATION');
      expect(tokenCheck.isValid).toBe(false);
      expect(tokenCheck.blockerCode).toBe('ERR_EXPIRED_SERVER_CONTEXT');

      const expiredState = {
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: expiredContext
        }
      };

      const resolved = resolveGoaJurisdictionStatus(expiredState);
      expect(resolved).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    it('fails closed to GOA_STATUS_UNDETERMINED when server context token has wrong purpose', () => {
      const wrongPurposeContext = createAuthenticatedServerContext({
        userId: 'usr-stage4-wp',
        willId: 'will-stage4-wp',
        purpose: 'EVIDENCE_VERIFICATION' // Wrong purpose
      });

      const tokenCheck = verifyServerContextToken(wrongPurposeContext, 'LEGAL_EVALUATION');
      expect(tokenCheck.isValid).toBe(false);
      expect(tokenCheck.blockerCode).toBe('ERR_INVALID_CONTEXT_PURPOSE');

      const wrongPurposeState = {
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: wrongPurposeContext
        }
      };

      const resolved = resolveGoaJurisdictionStatus(wrongPurposeState);
      expect(resolved).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    it('fails closed to GOA_STATUS_UNDETERMINED when backend legal evaluation is missing or null', () => {
      const missingStateGoa = {
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: null
      };
      expect(resolveGoaJurisdictionStatus(missingStateGoa)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

      const missingStateMumbai = {
        personal: { pob: 'Mumbai, Maharashtra' },
        legalEvaluation: null
      };
      expect(resolveGoaJurisdictionStatus(missingStateMumbai)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    it('central verifier: verifyServerContextToken returns ERR_BACKEND_VERIFICATION_REQUIRED and isValid: false when verifier hook is unregistered', () => {
      const validContext = createAuthenticatedServerContext({
        userId: 'usr-stage4-nov',
        willId: 'will-stage4-nov',
        purpose: 'LEGAL_EVALUATION'
      });

      try {
        setCryptographicContextVerifier(null); // Unregister verifier hook
        const result = verifyServerContextToken(validContext, 'LEGAL_EVALUATION');
        expect(result.isValid).toBe(false);
        expect(result.blockerCode).toBe('ERR_BACKEND_VERIFICATION_REQUIRED');
        expect(result.claims).toBeNull();
      } finally {
        setCryptographicContextVerifier(verifyCryptographicContextToken);
      }
    });

    it('does not treat client-side token structure as cryptographic proof when verifier is unregistered', () => {
      const validContext = createAuthenticatedServerContext({
        userId: 'usr-stage4-nov',
        willId: 'will-stage4-nov',
        purpose: 'LEGAL_EVALUATION'
      });

      try {
        setCryptographicContextVerifier(null); // Simulate client browser runtime without HMAC secrets
        const unverifiedState = {
          personal: { pob: 'Margao, Goa' },
          legalEvaluation: {
            jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
            authenticatedServerContext: validContext
          }
        };

        const resolved = resolveGoaJurisdictionStatus(unverifiedState);
        expect(resolved).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
      } finally {
        setCryptographicContextVerifier(verifyCryptographicContextToken);
      }
    });

    it('adversarial review finding: strictly rejects forged Version 3 token with 64-zero signature in browser runtime', () => {
      const forgedSnapshotHash = 'a'.repeat(64);
      const forgedV3Token = {
        claims: {
          version: 3,
          userId: 'usr-forgery-check',
          willId: 'will-forgery-check',
          purpose: 'LEGAL_EVALUATION',
          issuedAt: Date.now(),
          expiresAt: Date.now() + 3600000,
          snapshotHash: forgedSnapshotHash,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        },
        signature: '0'.repeat(64)
      };

      try {
        setCryptographicContextVerifier(null);
        const forgedState = {
          userId: 'usr-forgery-check',
          willId: 'will-forgery-check',
          personal: { pob: 'Margao, Goa' },
          legalEvaluation: {
            snapshotHash: forgedSnapshotHash,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
            authenticatedServerContext: forgedV3Token
          }
        };

        const resolved = resolveGoaJurisdictionStatus(forgedState);
        expect(resolved).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
      } finally {
        setCryptographicContextVerifier(verifyCryptographicContextToken);
      }
    });
  });
});

describe('Stage 4 declarations, record addition, removal & re-declaration', () => {
  it('requires affirmative debt, gift and collation declarations', () => {
    expect(renderGoaInheritanceDeclarations()).toBe(true);
    for (const id of ['stage4DebtDeclaration', 'stage4GiftDeclaration', 'stage4CollationDeclaration']) {
      const select = document.getElementById(id);
      select.value = 'NONE';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(getState().hasNoEnforceableDebtsDeclared).toBe(true);
    expect(getState().hasNoLifetimeGiftsDeclared).toBe(true);
    expect(getState().hasNoCollationsDeclared).toBe(true);
  });

  it('adds typed debt, lifetime-gift and collation records and sets declarations to records-present', () => {
    renderGoaInheritanceDeclarations();

    document.getElementById('stage4DebtDescription').value = 'Bank loan';
    document.getElementById('stage4DebtAmount').value = '10000';
    document.getElementById('stage4AddDebt').click();
    expect(getState().debts).toHaveLength(1);
    expect(getState().hasNoEnforceableDebtsDeclared).toBe(false);

    document.getElementById('stage4GiftDescription').value = 'Gift to child';
    document.getElementById('stage4GiftValue').value = '20000';
    document.getElementById('stage4GiftDate').value = '2020-01-15';
    document.getElementById('stage4GiftRecipient').value = 'b1';
    document.getElementById('stage4AddGift').click();
    expect(getState().lifetimeGifts).toHaveLength(1);
    expect(getState().lifetimeGifts[0].beneficiaryId).toBe('b1');
    expect(getState().hasNoLifetimeGiftsDeclared).toBe(false);

    document.getElementById('stage4CollationBeneficiary').value = 'b1';
    document.getElementById('stage4CollationCategory').value = 'HIGHER_STUDIES';
    document.getElementById('stage4CollationAmount').value = '30000';
    document.getElementById('stage4CollationDate').value = '2022-01-01';
    document.getElementById('stage4AddCollation').click();
    expect(getState().collations).toHaveLength(1);
    expect(getState().collations[0].amount).toBe(30000);
    expect(getState().hasNoCollationsDeclared).toBe(false);
  });

  it('rejects selecting NONE when records exist, displays error and reverts to unresolved null', () => {
    renderGoaInheritanceDeclarations();

    // Add a debt record first
    document.getElementById('stage4DebtDescription').value = 'Bank loan';
    document.getElementById('stage4DebtAmount').value = '10000';
    document.getElementById('stage4AddDebt').click();
    expect(getState().debts).toHaveLength(1);
    expect(getState().hasNoEnforceableDebtsDeclared).toBe(false);

    // Now attempt to select NONE
    const select = document.getElementById('stage4DebtDeclaration');
    select.value = 'NONE';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    // Must show error, must NOT set declaration to true, must revert
    expect(document.getElementById('stage4DebtError').textContent).toContain('Remove the Debt records');
    expect(getState().hasNoEnforceableDebtsDeclared).toBeNull();
  });

  it('rejects selecting NONE when lifetime gifts exist, displays error and reverts to unresolved null', () => {
    renderGoaInheritanceDeclarations();

    document.getElementById('stage4GiftDescription').value = 'Gift ring';
    document.getElementById('stage4GiftValue').value = '25000';
    document.getElementById('stage4GiftDate').value = '2021-05-10';
    document.getElementById('stage4GiftRecipient').value = 'b1';
    document.getElementById('stage4AddGift').click();
    expect(getState().lifetimeGifts).toHaveLength(1);
    expect(getState().hasNoLifetimeGiftsDeclared).toBe(false);

    const select = document.getElementById('stage4GiftDeclaration');
    select.value = 'NONE';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    expect(document.getElementById('stage4GiftError').textContent).toContain('Remove the Gift records');
    expect(getState().hasNoLifetimeGiftsDeclared).toBeNull();
  });

  it('rejects selecting NONE when collations exist, displays error and reverts to unresolved null', () => {
    renderGoaInheritanceDeclarations();

    document.getElementById('stage4CollationBeneficiary').value = 'b1';
    document.getElementById('stage4CollationCategory').value = 'HIGHER_STUDIES';
    document.getElementById('stage4CollationAmount').value = '30000';
    document.getElementById('stage4CollationDate').value = '2022-01-01';
    document.getElementById('stage4AddCollation').click();
    expect(getState().collations).toHaveLength(1);
    expect(getState().hasNoCollationsDeclared).toBe(false);

    const select = document.getElementById('stage4CollationDeclaration');
    select.value = 'NONE';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    expect(document.getElementById('stage4CollationError').textContent).toContain('Remove the Collation records');
    expect(getState().hasNoCollationsDeclared).toBeNull();
  });

  it('removes records and allows re-declaring none', () => {
    renderGoaInheritanceDeclarations();

    // Add debt
    document.getElementById('stage4DebtDescription').value = 'Temp loan';
    document.getElementById('stage4DebtAmount').value = '5000';
    document.getElementById('stage4AddDebt').click();
    expect(getState().debts).toHaveLength(1);

    // Remove debt
    const removeBtn = document.querySelector('.stage4-remove-debt');
    expect(removeBtn).toBeTruthy();
    removeBtn.click();
    expect(getState().debts).toHaveLength(0);
    expect(getState().hasNoEnforceableDebtsDeclared).toBeNull();

    // Now select NONE
    const select = document.getElementById('stage4DebtDeclaration');
    select.value = 'NONE';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(getState().hasNoEnforceableDebtsDeclared).toBe(true);

    const val = validateInheritanceDeclarations(getState());
    // Since gifts and collations are not yet declared, overall validation is not valid yet
    expect(val.errors.some(e => e.field === 'hasNoEnforceableDebtsDeclared')).toBe(false);
  });

  it('blocks wizard progression via bindings guard when Step 1 or Step 3 Goa validations fail', async () => {
    bindEvents();
    const flushAsync = () => new Promise(resolve => setTimeout(resolve, 0));
    const prevSnapshotSpy = globalThis.__authVerificationSnapshotSpy;
    globalThis.__authVerificationSnapshotSpy = () => ({
      email: 'antonio@example.com',
      emailVerified: true
    });

    try {
      const basePersonal = {
        fullName: 'Antonio Fernandes',
        dob: '1980-01-01',
        addressLine1: 'House 123',
        addressCity: 'Margao',
        addressState: 'Goa',
        addressPincode: '403601',
        phone: '9876543210',
        email: 'antonio@example.com',
        govtIdType: 'PAN Card',
        govtIdDigits: '123F',
        motherName: 'Mother',
        occupation: 'Lawyer',
        maritalStatus: 'SINGLE'
      };

      // Step 1: Missing Place of Birth
      updateState({
        currentStep: 1,
        personal: { ...basePersonal, pob: '' }
      });
      document.getElementById('nextBtn').click();
      await flushAsync();
      expect(getState().currentStep).toBe(1); // Blocked on step 1

      // Step 1: Valid personal data moves to step 2
      updateState({ personal: { ...basePersonal, pob: 'Margao, Goa' } });
      document.getElementById('nextBtn').click();
      await flushAsync();
      expect(getState().currentStep).toBe(2);

      // Move to step 3
      updateState({ currentStep: 3, debts: [], hasNoEnforceableDebtsDeclared: null });
      document.getElementById('nextBtn').click();
      await flushAsync();
      expect(getState().currentStep).toBe(3); // Blocked on step 3 due to missing declarations
    } finally {
      if (prevSnapshotSpy === undefined) {
        delete globalThis.__authVerificationSnapshotSpy;
      } else {
        globalThis.__authVerificationSnapshotSpy = prevSnapshotSpy;
      }
    }
  });

  describe('Mandatory Adversarial & Real API Integration Scenarios (Findings 1 & 2)', () => {
    function createMockFirestore(initialWills = {}) {
      const store = {
        wills: new Map(Object.entries(initialWills)),
        users: new Map()
      };

      return {
        collection(name) {
          if (name === 'wills') {
            return {
              doc(id) {
                return {
                  async get() {
                    const data = store.wills.get(id);
                    return { exists: Boolean(data), data: () => data };
                  },
                  async set(data, options) {
                    if (options && options.merge && store.wills.has(id)) {
                      store.wills.set(id, { ...store.wills.get(id), ...data });
                    } else {
                      store.wills.set(id, data);
                    }
                  },
                  collection(sub) {
                    return {
                      doc(docId) {
                        return {
                          async get() { return { exists: false, data: () => null }; },
                          async set() {},
                          async create() {}
                        };
                      }
                    };
                  }
                };
              }
            };
          }
          return {
            doc(uid) {
              return {
                collection(sub) {
                  return {
                    doc(docId) {
                      return {
                        async get() { return { exists: false, data: () => null }; },
                        async set() {},
                        async create() {}
                      };
                    }
                  };
                }
              };
            }
          };
        }
      };
    }

    function wireRealApiHandler(mockDb, authUid) {
      const realHandler = createEvaluateLegalHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid: authUid })
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        if (String(url).includes('/api/evaluate-legal')) {
          const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
          const req = {
            method: options.method || 'POST',
            headers: options.headers || {},
            body,
            socket: { remoteAddress: '127.0.0.1' }
          };
          let resData = null;
          let statusCode = 200;
          const res = {
            setHeader() {},
            status(code) { statusCode = code; return this; },
            json(data) { resData = data; return this; },
            end() { return this; }
          };
          await realHandler(req, res);
          return {
            ok: statusCode >= 200 && statusCode < 300,
            status: statusCode,
            json: async () => resData
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };

      return () => { global.fetch = originalFetch; };
    }

    // Scenario 1: Actual API handler response mapped into the production wizard state
    it('1. Actual API handler response mapped into the production wizard state with Version 3 token', async () => {
      const willId = 'will-adv-1';
      const uid = 'usr-adv-1';
      const mockDb = createMockFirestore({
        [willId]: {
          willId,
          userId: uid,
          personal: {
            fullName: 'Antonio Fernandes',
            pob: 'Margao, Goa',
            religion: 'Christian',
            maritalStatus: 'MARRIED'
          },
          beneficiaries: [],
          collations: [],
          familyStructure: { children: [] },
          hasNoCollationsDeclared: true,
          hasNoEnforceableDebtsDeclared: true,
          hasNoLifetimeGiftsDeclared: true
        }
      });

      const unbind = wireRealApiHandler(mockDb, uid);
      try {
        updateState({
          willId,
          userId: uid,
          personal: {
            fullName: 'Antonio Fernandes',
            pob: 'Margao, Goa',
            religion: 'Christian',
            maritalStatus: 'MARRIED'
          },
          legalEvaluation: null
        });

        const evalResult = await evaluateWillLegalCompliance({ willData: getState() });
        expect(evalResult.success).toBe(true);

        const state = getState();
        expect(state.legalEvaluation).toBeDefined();
        expect(state.legalEvaluation.legalEvaluationContext).toBeDefined();

        const token = state.legalEvaluation.legalEvaluationContext;
        expect(token.claims.version).toBe(3);
        expect(token.claims.userId).toBe(uid);
        expect(token.claims.willId).toBe(willId);
        expect(token.claims.purpose).toBe('LEGAL_EVALUATION');
        expect(token.claims.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
        expect(token.claims.jurisdictionStatus).toBe(state.legalEvaluation.jurisdiction.status);
        expect(token.signature).toMatch(/^[a-f0-9]{64}$/);

        // Verify cryptographic HMAC signature using server verifier
        const verifiedClaims = verifyCryptographicContextToken(token, 'LEGAL_EVALUATION');
        expect(verifiedClaims.userId).toBe(uid);
        expect(verifiedClaims.version).toBe(3);
      } finally {
        unbind();
      }
    });

    // Scenario 2: Wizard jurisdiction resolution before and after backend evaluation
    it('2. Wizard jurisdiction resolution before and after backend evaluation', async () => {
      const willId = 'will-adv-2';
      const uid = 'usr-adv-2';
      const mockDb = createMockFirestore({
        [willId]: {
          willId,
          userId: uid,
          personal: { pob: 'Margao, Goa' },
          beneficiaries: [],
          collations: [],
          familyStructure: { children: [] },
          hasNoCollationsDeclared: true,
          hasNoEnforceableDebtsDeclared: true,
          hasNoLifetimeGiftsDeclared: true
        }
      });

      const unbind = wireRealApiHandler(mockDb, uid);
      try {
        updateState({ willId, userId: uid, personal: { pob: 'Margao, Goa' }, legalEvaluation: null });

        // BEFORE backend evaluation: resolver returns domain classification (undetermined due to unrecorded parental regime)
        const beforeStatus = resolveGoaJurisdictionStatus(getState());
        expect(beforeStatus).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

        // Execute real backend evaluation
        await evaluateWillLegalCompliance({ willData: getState() });

        // AFTER backend evaluation: resolver consumes authoritative backend status bound to Version 3 token
        const afterStatus = resolveGoaJurisdictionStatus(getState());
        expect(afterStatus).toBe(getState().legalEvaluation.jurisdiction.status);
      } finally {
        unbind();
      }
    });

    // Scenario 3: Backend unavailable: wizard remains safely blocked/undetermined
    it('3. Backend unavailable: wizard remains safely blocked/undetermined', async () => {
      const unbind = (() => {
        const orig = global.fetch;
        global.fetch = async () => ({
          ok: false,
          status: 503,
          json: async () => ({ success: false, blockerCode: 'ERR_SERVICE_UNAVAILABLE', error: 'Database offline' })
        });
        return () => { global.fetch = orig; };
      })();

      try {
        updateState({ willId: 'will-adv-3', personal: { pob: 'Margao, Goa' }, legalEvaluation: null });

        await expect(evaluateWillLegalCompliance({ willData: getState() })).rejects.toThrow(/ERR_SERVICE_UNAVAILABLE/);

        // Wizard state records error and fails closed
        expect(getState().legalEvaluation).toBeNull();
        expect(getState().legalEvaluationError).toBe('ERR_SERVICE_UNAVAILABLE');
        expect(resolveGoaJurisdictionStatus(getState())).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
      } finally {
        unbind();
      }
    });

    // Scenario 4: Malformed or incomplete response: rejected
    it('4. Malformed or incomplete response: rejected', () => {
      // Incomplete token missing claims
      const malformedState = {
        willId: 'will-adv-4',
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: { signature: 'a'.repeat(64) } // Missing claims
        }
      };
      expect(resolveGoaJurisdictionStatus(malformedState)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

      // Incomplete token with non-hex signature
      const nonHexState = {
        willId: 'will-adv-4',
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: {
            claims: { version: 3, userId: 'u', willId: 'w', purpose: 'LEGAL_EVALUATION', expiresAt: Date.now() + 60000 },
            signature: 'invalid-non-hex-signature'
          }
        }
      };
      expect(resolveGoaJurisdictionStatus(nonHexState)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    // Scenario 5: Expired evaluation: rejected
    it('5. Expired evaluation: rejected', () => {
      const expiredContext = createAuthenticatedServerContext({
        userId: 'usr-adv-5',
        willId: 'will-adv-5',
        purpose: 'LEGAL_EVALUATION',
        ttlMs: -5000 // Expired 5 seconds ago
      });

      const expiredState = {
        userId: 'usr-adv-5',
        willId: 'will-adv-5',
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: expiredContext,
          snapshotHash: 's'.repeat(64)
        }
      };

      expect(resolveGoaJurisdictionStatus(expiredState)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    // Scenario 6: Wrong Will ID: rejected
    it('6. Wrong Will ID: rejected', () => {
      const validContext = createAuthenticatedServerContext({
        userId: 'usr-adv-6',
        willId: 'will-id-A',
        purpose: 'LEGAL_EVALUATION'
      });

      const wrongWillState = {
        userId: 'usr-adv-6',
        willId: 'will-id-B', // Active will is B, but token was issued for A
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: validContext
        }
      };

      expect(resolveGoaJurisdictionStatus(wrongWillState)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    // Scenario 7: Wrong user: rejected
    it('7. Wrong user: rejected', () => {
      const validContext = createAuthenticatedServerContext({
        userId: 'usr-legitimate',
        willId: 'will-adv-7',
        purpose: 'LEGAL_EVALUATION'
      });

      const wrongUserState = {
        userId: 'usr-attacker', // Attacker logged in, attempting to reuse legitimate user's token
        willId: 'will-adv-7',
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          authenticatedServerContext: validContext
        }
      };

      expect(resolveGoaJurisdictionStatus(wrongUserState)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    // Scenario 8: Valid token combined with modified jurisdiction status: rejected
    it('8. Valid token combined with modified jurisdiction status: rejected', () => {
      // Version 3 token signed for GOA_NOT_APPLICABLE
      const v3Token = {
        claims: {
          version: 3,
          userId: 'usr-adv-8',
          willId: 'will-adv-8',
          purpose: 'LEGAL_EVALUATION',
          issuedAt: Date.now(),
          expiresAt: Date.now() + 60000,
          snapshotHash: 'b'.repeat(64),
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        },
        signature: 'c'.repeat(64)
      };

      // Attacker attempts to modify adjacent state to GOA_APPLICABLE while leaving token
      const tamperedState = {
        userId: 'usr-adv-8',
        willId: 'will-adv-8',
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_APPLICABLE }, // TAMPERED!
          snapshotHash: 'b'.repeat(64),
          authenticatedServerContext: v3Token
        }
      };

      // Status mismatch between token claims and adjacent property MUST fail closed
      expect(resolveGoaJurisdictionStatus(tamperedState)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    // Scenario 9: Valid token combined with modified snapshot hash: rejected
    it('9. Valid token combined with modified snapshot hash: rejected', () => {
      const v3Token = {
        claims: {
          version: 3,
          userId: 'usr-adv-9',
          willId: 'will-adv-9',
          purpose: 'LEGAL_EVALUATION',
          issuedAt: Date.now(),
          expiresAt: Date.now() + 60000,
          snapshotHash: 'd'.repeat(64),
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        },
        signature: 'e'.repeat(64)
      };

      // Attacker alters state.legalEvaluation.snapshotHash
      const tamperedHashState = {
        userId: 'usr-adv-9',
        willId: 'will-adv-9',
        personal: { pob: 'Margao, Goa' },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          snapshotHash: 'f'.repeat(64), // TAMPERED HASH!
          authenticatedServerContext: v3Token
        }
      };

      expect(resolveGoaJurisdictionStatus(tamperedHashState)).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    // Scenario 10: Old evaluation after relevant Will data changes: rejected or refreshed
    it('10. Old evaluation after relevant Will data changes: rejected until refreshed', () => {
      const claims = {
        version: 3,
        userId: 'usr-adv-10',
        willId: 'will-adv-10',
        purpose: 'LEGAL_EVALUATION',
        issuedAt: Date.now(),
        expiresAt: Date.now() + 60000,
        snapshotHash: 'a'.repeat(64),
        jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
      };
      const signature = crypto.createHmac('sha256', getSigningKey()).update(canonicalizeContextClaims(claims)).digest('hex');
      const v3Token = { claims, signature };

      updateState({
        userId: 'usr-adv-10',
        willId: 'will-adv-10',
        personal: { pob: 'Mumbai, Maharashtra' },
        legalEvaluationLifecycle: {
          status: 'completed',
          willId: 'will-adv-10',
          generation: 1
        },
        legalEvaluation: {
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          snapshotHash: 'a'.repeat(64),
          authenticatedServerContext: v3Token,
          isStale: false
        }
      });

      // Initially active evaluation returns valid status
      expect(resolveGoaJurisdictionStatus(getState())).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);

      // User changes personal details in Step 1
      markEvaluationStale();
      expect(getState().legalEvaluation.isStale).toBe(true);

      // Resolver detects stale evaluation and strictly rejects it
      expect(resolveGoaJurisdictionStatus(getState())).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
    });

    // Scenario 11: Browser runtime without a cryptographic verifier: no false authentication claim
    it('11. Browser runtime without a cryptographic verifier: no false authentication claim', () => {
      const validContext = createAuthenticatedServerContext({
        userId: 'usr-adv-11',
        willId: 'will-adv-11',
        purpose: 'LEGAL_EVALUATION'
      });

      try {
        setCryptographicContextVerifier(null); // Simulate client browser environment

        // Direct call to central evidenceValidator.verifyServerContextToken MUST fail closed
        const directVerification = verifyServerContextToken(validContext, 'LEGAL_EVALUATION');
        expect(directVerification.isValid).toBe(false);
        expect(directVerification.blockerCode).toBe('ERR_BACKEND_VERIFICATION_REQUIRED');
        expect(directVerification.claims).toBeNull();
      } finally {
        setCryptographicContextVerifier(verifyCryptographicContextToken);
      }
    });

    // Request Deduplication and Caching
    it('12. In-flight request deduplication and freshness cache prevent duplicate network calls', async () => {
      let networkCallCount = 0;
      const willId = 'will-adv-12';
      const uid = 'usr-adv-12';

      const mockDb = createMockFirestore({
        [willId]: {
          willId,
          userId: uid,
          personal: { pob: 'Margao, Goa' },
          beneficiaries: [],
          collations: [],
          familyStructure: { children: [] },
          hasNoCollationsDeclared: true,
          hasNoEnforceableDebtsDeclared: true,
          hasNoLifetimeGiftsDeclared: true
        }
      });

      const realHandler = createEvaluateLegalHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid })
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        networkCallCount++;
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
        const req = {
          method: 'POST',
          headers: {},
          body,
          socket: { remoteAddress: '127.0.0.1' }
        };
        let resData = null;
        let statusCode = 200;
        const res = {
          setHeader() {},
          status(code) { statusCode = code; return this; },
          json(data) { resData = data; return this; },
          end() { return this; }
        };
        await realHandler(req, res);
        return {
          ok: statusCode >= 200 && statusCode < 300,
          status: statusCode,
          json: async () => resData
        };
      };

      try {
        updateState({ willId, userId: uid, personal: { pob: 'Margao, Goa' }, legalEvaluation: null });

        // Concurrent calls during single transition
        const [res1, res2, res3] = await Promise.all([
          evaluateWillLegalCompliance({ willData: getState() }),
          evaluateWillLegalCompliance({ willData: getState() }),
          evaluateWillLegalCompliance({ willData: getState() })
        ]);

        expect(res1.success).toBe(true);
        expect(res2).toBe(res1); // Identical promise resolved
        expect(res3).toBe(res1);
        expect(networkCallCount).toBe(1); // Exactly ONE network call made

        // Freshness check: subsequent call reuses cached evaluation without network call
        expect(isEvaluationCurrent(getState())).toBe(true);
        const cachedRes = await evaluateWillLegalCompliance({ willData: getState() });
        expect(cachedRes.success).toBe(true);
        expect(networkCallCount).toBe(1); // Still exactly ONE network call
      } finally {
        global.fetch = originalFetch;
      }
    });

    // In-Flight Mutation & Staleness Protection (Review 11 Finding 2)
    it('13. In-flight race condition: discards stale response when Place of Birth changes during evaluation', async () => {
      const willId = 'will-adv-race-pob';
      const uid = 'usr-adv-race-pob';

      let resolveHandlerFetch;
      const delayedFetchPromise = new Promise(resolve => {
        resolveHandlerFetch = resolve;
      });

      const mockDb = createMockFirestore({
        [willId]: {
          willId,
          userId: uid,
          personal: { pob: 'Panaji, Goa' },
          beneficiaries: [],
          collations: [],
          familyStructure: { children: [] },
          hasNoCollationsDeclared: true,
          hasNoEnforceableDebtsDeclared: true,
          hasNoLifetimeGiftsDeclared: true
        }
      });

      const realHandler = createEvaluateLegalHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid })
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
        const req = {
          method: 'POST',
          headers: {},
          body,
          socket: { remoteAddress: '127.0.0.1' }
        };
        let resData = null;
        let statusCode = 200;
        const res = {
          setHeader() {},
          status(code) { statusCode = code; return this; },
          json(data) { resData = data; return this; },
          end() { return this; }
        };
        await realHandler(req, res);
        await delayedFetchPromise;
        return {
          ok: statusCode >= 200 && statusCode < 300,
          status: statusCode,
          json: async () => resData
        };
      };

      try {
        updateState({
          willId,
          userId: uid,
          personal: { pob: 'Panaji, Goa', dob: '1980-01-01' },
          legalEvaluation: null
        });

        const evalPromise = evaluateWillLegalCompliance({ willData: getState() });

        // User edits Place of Birth while request is in-flight:
        updateState({
          personal: { ...getState().personal, pob: 'Mumbai, Maharashtra' }
        });
        markEvaluationStale();

        resolveHandlerFetch();

        await expect(evalPromise).rejects.toThrow('ERR_EVALUATION_STALE');
        const finalState = getState();
        expect(finalState.legalEvaluation?.isStale !== false).toBe(true);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('14. In-flight race condition: discards response when marital status changes in flight', async () => {
      const willId = 'will-adv-race-marital';
      const uid = 'usr-adv-race-marital';

      let resolveHandlerFetch;
      const delayedFetchPromise = new Promise(resolve => {
        resolveHandlerFetch = resolve;
      });

      const mockDb = createMockFirestore({
        [willId]: {
          willId,
          userId: uid,
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' },
          beneficiaries: [],
          collations: [],
          familyStructure: { children: [] },
          hasNoCollationsDeclared: true,
          hasNoEnforceableDebtsDeclared: true,
          hasNoLifetimeGiftsDeclared: true
        }
      });

      const realHandler = createEvaluateLegalHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid })
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
        const req = {
          method: 'POST',
          headers: {},
          body,
          socket: { remoteAddress: '127.0.0.1' }
        };
        let resData = null;
        let statusCode = 200;
        const res = {
          setHeader() {},
          status(code) { statusCode = code; return this; },
          json(data) { resData = data; return this; },
          end() { return this; }
        };
        await realHandler(req, res);
        await delayedFetchPromise;
        return {
          ok: statusCode >= 200 && statusCode < 300,
          status: statusCode,
          json: async () => resData
        };
      };

      try {
        updateState({
          willId,
          userId: uid,
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromise = evaluateWillLegalCompliance({ willData: getState() });

        updateState({
          personal: { ...getState().personal, maritalStatus: 'MARRIED' }
        });
        markEvaluationStale();

        resolveHandlerFetch();

        await expect(evalPromise).rejects.toThrow('ERR_EVALUATION_STALE');
        expect(isEvaluationCurrent(getState())).toBe(false);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('15. Cross-Will isolation: in-flight response for Will A is discarded if user switches to Will B', async () => {
      const willIdA = 'will-adv-will-A';
      const willIdB = 'will-adv-will-B';
      const uid = 'usr-adv-cross-will';

      let resolveHandlerFetch;
      const delayedFetchPromise = new Promise(resolve => {
        resolveHandlerFetch = resolve;
      });

      const mockDb = createMockFirestore({
        [willIdA]: {
          willId: willIdA,
          userId: uid,
          personal: { pob: 'Margao, Goa' },
          beneficiaries: [],
          collations: [],
          familyStructure: { children: [] },
          hasNoCollationsDeclared: true,
          hasNoEnforceableDebtsDeclared: true,
          hasNoLifetimeGiftsDeclared: true
        }
      });

      const realHandler = createEvaluateLegalHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid })
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
        const req = {
          method: 'POST',
          headers: {},
          body,
          socket: { remoteAddress: '127.0.0.1' }
        };
        let resData = null;
        let statusCode = 200;
        const res = {
          setHeader() {},
          status(code) { statusCode = code; return this; },
          json(data) { resData = data; return this; },
          end() { return this; }
        };
        await realHandler(req, res);
        await delayedFetchPromise;
        return {
          ok: statusCode >= 200 && statusCode < 300,
          status: statusCode,
          json: async () => resData
        };
      };

      try {
        updateState({
          willId: willIdA,
          userId: uid,
          personal: { pob: 'Margao, Goa' },
          legalEvaluation: null
        });

        const evalPromise = evaluateWillLegalCompliance({ willData: getState() });

        updateState({
          willId: willIdB,
          personal: { pob: 'Panaji, Goa' },
          legalEvaluation: null
        });
        markEvaluationStale();

        resolveHandlerFetch();

        await expect(evalPromise).rejects.toThrow('ERR_EVALUATION_STALE');
        expect(getState().legalEvaluation).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('16. Dynamic Goa metadata inputs trigger markEvaluationStale on user input and change events', () => {
      setupFullWizardDom();
      initGoaPersonalMetadata();

      updateState({
        legalEvaluation: {
          isStale: false,
          snapshotHash: 'b'.repeat(64),
          jurisdiction: { status: JURISDICTION_STATUS.GOA_APPLICABLE }
        }
      });

      expect(getState().legalEvaluation.isStale).toBe(false);

      const pobInput = document.getElementById('stage4PlaceOfBirth');
      expect(pobInput).not.toBeNull();
      pobInput.value = 'Vasco da Gama, Goa';
      pobInput.dispatchEvent(new Event('input'));

      expect(getState().legalEvaluation.isStale).toBe(true);
    });

    it('17. Fresh evaluation without in-flight modification successfully commits with isStale: false', async () => {
      const willId = 'will-adv-fresh-ok';
      const uid = 'usr-adv-fresh-ok';

      const mockDb = createMockFirestore({
        [willId]: {
          willId,
          userId: uid,
          personal: { pob: 'Margao, Goa', dob: '1985-05-15', maritalStatus: 'MARRIED' },
          beneficiaries: [],
          collations: [],
          familyStructure: { children: [] },
          hasNoCollationsDeclared: true,
          hasNoEnforceableDebtsDeclared: true,
          hasNoLifetimeGiftsDeclared: true
        }
      });

      const realHandler = createEvaluateLegalHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid })
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
        const req = {
          method: 'POST',
          headers: {},
          body,
          socket: { remoteAddress: '127.0.0.1' }
        };
        let resData = null;
        let statusCode = 200;
        const res = {
          setHeader() {},
          status(code) { statusCode = code; return this; },
          json(data) { resData = data; return this; },
          end() { return this; }
        };
        await realHandler(req, res);
        return {
          ok: statusCode >= 200 && statusCode < 300,
          status: statusCode,
          json: async () => resData
        };
      };

      try {
        updateState({
          willId,
          userId: uid,
          personal: { pob: 'Margao, Goa', dob: '1985-05-15', maritalStatus: 'MARRIED' },
          legalEvaluation: null
        });

        const result = await evaluateWillLegalCompliance({ willData: getState(), force: true });
        expect(result.success).toBe(true);
        expect(getState().legalEvaluation.isStale).toBe(false);
        expect(isEvaluationCurrent(getState())).toBe(true);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('18. Step 3 Pending Gate: reaching Step 3 while backend evaluation is pending treats jurisdiction as GOA_STATUS_UNDETERMINED', async () => {
      const willId = 'will-adv-pending-reach';
      const uid = 'usr-adv-pending-reach';

      let resolvePendingFetch;
      const pendingFetchPromise = new Promise(resolve => {
        resolvePendingFetch = resolve;
      });

      const originalFetch = global.fetch;
      global.fetch = async () => {
        await pendingFetchPromise;
        return {
          ok: true,
          status: 200,
          json: async () => ({})
        };
      };

      try {
        updateState({
          willId,
          userId: uid,
          personal: { pob: 'Margao, Goa' },
          legalEvaluation: null
        });

        // Start async evaluation (simulating Step 1 advance)
        const inFlightEval = evaluateWillLegalCompliance({ willData: getState() });

        // User reaches Step 3 while evaluation is in flight
        const lifecycle = getState().legalEvaluationLifecycle;
        expect(lifecycle.status).toBe('pending');
        expect(lifecycle.willId).toBe(willId);

        // Fallback classification must NOT return GOA_NOT_APPLICABLE while pending
        const jurStatus = resolveGoaJurisdictionStatus(getState());
        expect(jurStatus).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

        // Resolve fetch cleanly to avoid unhandled rejection in cleanup
        resolvePendingFetch();
        await inFlightEval.catch(() => {});
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('19. Step 3 Pending Gate: attempting to leave Step 3 while evaluation is pending is strictly blocked', async () => {
      const willId = 'will-adv-pending-leave';
      const uid = 'usr-adv-pending-leave';

      let resolvePendingFetch;
      const pendingFetchPromise = new Promise(resolve => {
        resolvePendingFetch = resolve;
      });

      const originalFetch = global.fetch;
      global.fetch = async () => {
        await pendingFetchPromise;
        return {
          ok: true,
          status: 200,
          json: async () => ({})
        };
      };

      try {
        updateState({
          willId,
          userId: uid,
          currentStep: 3,
          personal: { pob: 'Mumbai' }, // Non-Goa POB
          legalEvaluation: null
        });

        // Evaluation is in flight
        const inFlightEval = evaluateWillLegalCompliance({ willData: getState() });

        // Attempting to validate declarations to leave Step 3
        const declVal = validateInheritanceDeclarations(getState());
        expect(declVal.isValid).toBe(false);
        expect(declVal.isPending).toBe(true);
        expect(declVal.jurisdictionStatus).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
        expect(declVal.errors[0].field).toBe('legalEvaluation');

        // Resolve cleanly
        resolvePendingFetch();
        await inFlightEval.catch(() => {});
      } finally {
        global.fetch = originalFetch;
      }
    });

    function createSignedV3TokenFixture({ userId, willId, jurisdictionStatus, snapshotHash = 'a'.repeat(64), ttlMs = 60000 }) {
      const claims = {
        version: 3,
        userId: String(userId).trim(),
        willId: String(willId).trim(),
        purpose: 'LEGAL_EVALUATION',
        issuedAt: Date.now(),
        expiresAt: Date.now() + ttlMs,
        snapshotHash: String(snapshotHash).trim(),
        jurisdictionStatus: String(jurisdictionStatus).trim()
      };
      const signature = crypto
        .createHmac('sha256', getSigningKey())
        .update(canonicalizeContextClaims(claims))
        .digest('hex');
      return { claims, signature };
    }

    it('20. Pending evaluation resolves to GOA_NOT_APPLICABLE: unblocks Step 3 with authoritative exemption', async () => {
      const willId = 'will-adv-pending-not-app';
      const uid = 'usr-adv-pending-not-app';

      let resolvePendingFetch;
      const pendingFetchPromise = new Promise(resolve => {
        resolvePendingFetch = resolve;
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        await pendingFetchPromise;
        const v3Token = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
            snapshotHash: v3Token.claims.snapshotHash,
            legalEvaluationContext: v3Token
          })
        };
      };

      try {
        setCryptographicContextVerifier(verifyCryptographicContextToken);
        updateState({
          willId,
          userId: uid,
          currentStep: 3,
          personal: {
            pob: 'Mumbai, Maharashtra',
            religion: 'Hindu'
          },
          legalEvaluation: null
        });

        // 1. Initially pending
        const evalPromise = evaluateWillLegalCompliance({ willData: getState() });
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        expect(validateInheritanceDeclarations(getState()).isValid).toBe(false);

        // 2. Evaluation completes with GOA_NOT_APPLICABLE
        resolvePendingFetch();
        await evalPromise;

        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        const jurStatus = resolveGoaJurisdictionStatus(getState());
        expect(jurStatus).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);

        // Step 3 declarations are now legitimately exempted
        const declVal = validateInheritanceDeclarations(getState());
        expect(declVal.isValid).toBe(true);
        expect(declVal.errors.length).toBe(0);
      } finally {
        global.fetch = originalFetch;
        setCryptographicContextVerifier(null);
      }
    });

    it('21. Pending evaluation resolves to GOA_APPLICABLE: enforces mandatory declarations on Step 3', async () => {
      const willId = 'will-adv-pending-app';
      const uid = 'usr-adv-pending-app';

      let resolvePendingFetch;
      const pendingFetchPromise = new Promise(resolve => {
        resolvePendingFetch = resolve;
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        await pendingFetchPromise;
        const v3Token = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_APPLICABLE
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_APPLICABLE },
            snapshotHash: v3Token.claims.snapshotHash,
            legalEvaluationContext: v3Token
          })
        };
      };

      try {
        setCryptographicContextVerifier(verifyCryptographicContextToken);
        updateState({
          willId,
          userId: uid,
          currentStep: 3,
          personal: {
            pob: 'Margao, Goa'
          },
          legalEvaluation: null,
          hasNoEnforceableDebtsDeclared: null,
          hasNoLifetimeGiftsDeclared: null,
          hasNoCollationsDeclared: null
        });

        // 1. Initially pending
        const evalPromise = evaluateWillLegalCompliance({ willData: getState() });
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        expect(validateInheritanceDeclarations(getState()).isValid).toBe(false);

        // 2. Evaluation completes with GOA_APPLICABLE
        resolvePendingFetch();
        await evalPromise;

        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        const jurStatus = resolveGoaJurisdictionStatus(getState());
        expect(jurStatus).toBe(JURISDICTION_STATUS.GOA_APPLICABLE);

        // Declarations are strictly mandatory
        const declVal = validateInheritanceDeclarations(getState());
        expect(declVal.isValid).toBe(false);
        expect(declVal.errors.length).toBe(3); // Debts, gifts, collations all un-declared
      } finally {
        global.fetch = originalFetch;
        setCryptographicContextVerifier(null);
      }
    });

    it('22. Evaluation failure and stale-response cases: strictly fail closed to GOA_STATUS_UNDETERMINED', async () => {
      const willId = 'will-adv-fail-stale';
      const uid = 'usr-adv-fail-stale';

      // Case A: Server Error 500
      const originalFetch = global.fetch;
      global.fetch = async () => ({
        ok: false,
        status: 500,
        json: async () => ({ success: false, blockerCode: 'ERR_INTERNAL_EVALUATION_ERROR', error: 'Internal failure' })
      });

      try {
        updateState({
          willId,
          userId: uid,
          currentStep: 3,
          personal: { pob: 'Mumbai' },
          legalEvaluation: null
        });

        await expect(evaluateWillLegalCompliance({ willData: getState() })).rejects.toThrow();

        expect(getState().legalEvaluationLifecycle.status).toBe('failed');
        expect(resolveGoaJurisdictionStatus(getState())).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

        // Case B: Stale evaluation
        updateState({
          legalEvaluationLifecycle: { status: 'stale', willId, generation: 99 },
          legalEvaluation: { isStale: true }
        });

        expect(resolveGoaJurisdictionStatus(getState())).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('23. Switching Wills while evaluation is pending: prevents cross-Will lifecycle bleed', async () => {
      const willIdA = 'will-adv-lifecycle-A';
      const willIdB = 'will-adv-lifecycle-B';
      const uid = 'usr-adv-cross-lifecycle';

      let resolveFetchA;
      const fetchPromiseA = new Promise(resolve => {
        resolveFetchA = resolve;
      });

      const originalFetch = global.fetch;
      global.fetch = async () => {
        await fetchPromiseA;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            legalEvaluationContext: { claims: { version: 3, willId: willIdA }, signature: 'c'.repeat(64) }
          })
        };
      };

      try {
        // Start evaluation for Will A
        updateState({
          willId: willIdA,
          userId: uid,
          personal: { pob: 'Mumbai' },
          legalEvaluation: null
        });

        const evalPromiseA = evaluateWillLegalCompliance({ willData: getState() });
        evalPromiseA.catch(() => {});
        expect(getState().legalEvaluationLifecycle.willId).toBe(willIdA);
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');

        // User switches to Will B
        updateState({
          willId: willIdB,
          personal: { pob: 'Margao, Goa' },
          legalEvaluation: null
        });
        markEvaluationStale();

        // Step 3 for Will B must not accept Will A's pending lifecycle
        const jurStatusB = resolveGoaJurisdictionStatus(getState());
        expect(jurStatusB).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

        // Complete Will A's request
        resolveFetchA();
        await expect(evalPromiseA).rejects.toThrow('ERR_EVALUATION_STALE');

        // Will B's lifecycle must not be completed with Will A's data
        expect(getState().legalEvaluationLifecycle.status).not.toBe('completed');
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('24. Step 2 -> Step 4 direct stepper navigation while evaluation is pending is strictly blocked', () => {
      const willId = 'will-adv-24-pending';
      const uid = 'usr-adv-24';

      updateState({
        willId,
        userId: uid,
        currentStep: 2,
        personal: {
          fullName: 'Testator Name',
          dob: '1980-01-01',
          gender: 'Male',
          religion: 'Hindu',
          maritalStatus: 'SINGLE',
          pob: 'Margao, Goa'
        },
        assets: [
          {
            id: 'a1',
            type: 'Bank Account / FD',
            desc: 'Savings Account',
            value: 100000,
            ownershipPercentage: 100,
            details: { bankName: 'SBI', accountNumber: '1234' },
            allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
          }
        ],
        beneficiaries: [
          { id: 'b1', name: 'Child One', relation: 'Son', relationship: 'Son' }
        ],
        legalEvaluationLifecycle: {
          status: 'pending',
          willId,
          generation: 1
        }
      });

      // 1. canTransitionToStep(4) reports blocked
      const checkResult = WizardController.canTransitionToStep(4);
      expect(checkResult.allowed).toBe(false);
      expect(checkResult.error?.code).toBe('LEGAL_EVALUATION_PENDING');

      // 2. WizardController.goToStep(4) returns false and does not advance UI step
      const transitionSuccess = WizardController.goToStep(4);
      expect(transitionSuccess).toBe(false);
      expect(getState().currentStep).toBe(2);
    });

    it('25. Step 2 -> Step 4 direct stepper navigation when declarations are incomplete is strictly blocked', () => {
      const willId = 'will-adv-25-decl';
      const uid = 'usr-adv-25';

      updateState({
        willId,
        userId: uid,
        currentStep: 2,
        personal: {
          fullName: 'Testator Name',
          dob: '1980-01-01',
          gender: 'Male',
          religion: 'Hindu',
          maritalStatus: 'SINGLE',
          pob: 'Margao, Goa'
        },
        assets: [
          {
            id: 'a1',
            type: 'Bank Account / FD',
            desc: 'Savings Account',
            value: 100000,
            ownershipPercentage: 100,
            details: { bankName: 'SBI', accountNumber: '1234' },
            allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
          }
        ],
        beneficiaries: [
          { id: 'b1', name: 'Child One', relation: 'Son', relationship: 'Son' }
        ],
        legalEvaluationLifecycle: {
          status: 'completed',
          willId,
          generation: 1
        },
        hasNoEnforceableDebtsDeclared: null,
        hasNoLifetimeGiftsDeclared: null,
        hasNoCollationsDeclared: null
      });

      // 1. canTransitionToStep(4) reports blocked
      const checkResult = WizardController.canTransitionToStep(4);
      expect(checkResult.allowed).toBe(false);
      expect(checkResult.error?.code).toBe('DECLARATION_REQUIRED');

      // 2. WizardController.goToStep(4) returns false and does not advance UI step
      const transitionSuccess = WizardController.goToStep(4);
      expect(transitionSuccess).toBe(false);
      expect(getState().currentStep).toBe(2);
    });

    it('26. Will A fails after Will B successfully completes: Will B evaluation and lifecycle remain intact', async () => {
      const willIdA = 'will-adv-26-A';
      const willIdB = 'will-adv-26-B';
      const uid = 'usr-adv-26';

      let resolveFetchA;
      const fetchPromiseA = new Promise(resolve => {
        resolveFetchA = resolve;
      });

      const originalFetch = global.fetch;
      try {
        // Will A starts evaluation
        global.fetch = () => fetchPromiseA;

        updateState({
          willId: willIdA,
          userId: uid,
          personal: { pob: 'Mumbai' },
          legalEvaluation: null
        });

        const evalPromiseA = evaluateWillLegalCompliance({ willData: getState() });
        evalPromiseA.catch(() => {});
        expect(getState().legalEvaluationLifecycle.willId).toBe(willIdA);
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');

        // User switches to Will B and Will B evaluation completes successfully
        const v3TokenB = createSignedV3TokenFixture({
          userId: uid,
          willId: willIdB,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });

        const willBPayload = {
          success: true,
          willId: willIdB,
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          snapshotHash: v3TokenB.claims.snapshotHash,
          legalEvaluationContext: v3TokenB
        };

        global.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => willBPayload
        });

        updateState({
          willId: willIdB,
          userId: uid,
          personal: { pob: 'Delhi' },
          legalEvaluation: null
        });

        const resultB = await evaluateWillLegalCompliance({ willData: getState() });
        expect(getState().legalEvaluationLifecycle.willId).toBe(willIdB);
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluation).toBeTruthy();
        expect(getState().legalEvaluation.willId).toBe(willIdB);

        // Now delayed Will A request fails with 500 error
        resolveFetchA({
          ok: false,
          status: 500,
          json: async () => ({
            success: false,
            blockerCode: 'ERR_INTERNAL_EVALUATION_ERROR',
            error: 'Server error on Will A'
          })
        });
        await expect(evalPromiseA).rejects.toThrow();

        // Critical Verification: Will B state must NOT be wiped or corrupted by Will A's failure!
        expect(getState().willId).toBe(willIdB);
        expect(getState().legalEvaluation).not.toBeNull();
        expect(getState().legalEvaluation.willId).toBe(willIdB);
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluationLifecycle.willId).toBe(willIdB);
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('27. Will A succeeds late after Will B successfully completes: Will B evaluation and lifecycle remain intact', async () => {
      const willIdA = 'will-adv-27-A';
      const willIdB = 'will-adv-27-B';
      const uid = 'usr-adv-27';

      let resolveFetchA;
      const fetchPromiseA = new Promise(resolve => {
        resolveFetchA = resolve;
      });

      const originalFetch = global.fetch;
      try {
        // Will A starts evaluation
        global.fetch = () => fetchPromiseA;

        updateState({
          willId: willIdA,
          userId: uid,
          personal: { pob: 'Mumbai' },
          legalEvaluation: null
        });

        const evalPromiseA = evaluateWillLegalCompliance({ willData: getState() });
        evalPromiseA.catch(() => {});
        expect(getState().legalEvaluationLifecycle.willId).toBe(willIdA);
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');

        // User switches to Will B and completes Will B evaluation
        const v3TokenB = createSignedV3TokenFixture({
          userId: uid,
          willId: willIdB,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });

        const willBPayload = {
          success: true,
          willId: willIdB,
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          snapshotHash: v3TokenB.claims.snapshotHash,
          legalEvaluationContext: v3TokenB
        };

        global.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => willBPayload
        });

        updateState({
          willId: willIdB,
          userId: uid,
          personal: { pob: 'Delhi' },
          legalEvaluation: null
        });

        const resultB = await evaluateWillLegalCompliance({ willData: getState() });
        expect(getState().legalEvaluationLifecycle.willId).toBe(willIdB);
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluation.willId).toBe(willIdB);

        // Now delayed Will A request returns 200 (late success)
        const v3TokenA = createSignedV3TokenFixture({
          userId: uid,
          willId: willIdA,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_APPLICABLE
        });
        resolveFetchA({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId: willIdA,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_APPLICABLE },
            snapshotHash: v3TokenA.claims.snapshotHash,
            legalEvaluationContext: v3TokenA
          })
        });

        // Will A promise should reject as stale because active will switched to B
        await expect(evalPromiseA).rejects.toThrow('ERR_EVALUATION_STALE');

        // Critical Verification: Will B's evaluation is NOT overwritten by Will A!
        expect(getState().willId).toBe(willIdB);
        expect(getState().legalEvaluation.willId).toBe(willIdB);
        expect(getState().legalEvaluation.isStale).toBe(false);
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluationLifecycle.willId).toBe(willIdB);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('28. Same-Will input change followed by delayed HTTP 500 failure does not overwrite active state or lifecycle', async () => {
      const willId = 'will-adv-28-same-will-fail';
      const uid = 'usr-adv-28';

      let resolveFetchA;
      const fetchPromiseA = new Promise(resolve => {
        resolveFetchA = resolve;
      });

      const originalFetch = global.fetch;
      try {
        // Request 1 dispatches for will-adv-28 with POB = 'Mumbai'
        global.fetch = () => fetchPromiseA;

        updateState({
          willId,
          userId: uid,
          currentStep: 1,
          personal: { pob: 'Mumbai', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromiseA = evaluateWillLegalCompliance({ willData: getState() });
        evalPromiseA.catch(() => {});
        expect(getState().legalEvaluationLifecycle.willId).toBe(willId);
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        const req1Fingerprint = getState().legalEvaluationLifecycle.inputFingerprint;

        // While Request 1 is in-flight, user modifies Place of Birth on the SAME Will
        updateState({
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' }
        });
        markEvaluationStale();

        const currentFingerprint = computeEvaluationInputFingerprint(getState());
        expect(currentFingerprint).not.toBe(req1Fingerprint);

        // Delayed Request 1 fails with HTTP 500
        resolveFetchA({
          ok: false,
          status: 500,
          json: async () => ({
            success: false,
            blockerCode: 'ERR_INTERNAL_EVALUATION_ERROR',
            error: 'Server error on outdated request'
          })
        });

        await expect(evalPromiseA).rejects.toThrow();

        // Critical Verification: Store state must NOT be marked failed by the outdated request!
        expect(getState().legalEvaluationLifecycle.status).not.toBe('failed');
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('29. Same-Will input change followed by delayed malformed response does not overwrite active state or lifecycle', async () => {
      const willId = 'will-adv-29-same-will-malformed';
      const uid = 'usr-adv-29';

      let resolveFetchA;
      const fetchPromiseA = new Promise(resolve => {
        resolveFetchA = resolve;
      });

      const originalFetch = global.fetch;
      try {
        // Request 1 dispatches for will-adv-29 with maritalStatus = 'SINGLE'
        global.fetch = () => fetchPromiseA;

        updateState({
          willId,
          userId: uid,
          currentStep: 1,
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromiseA = evaluateWillLegalCompliance({ willData: getState() });
        evalPromiseA.catch(() => {});
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');

        // While Request 1 is in-flight, user changes maritalStatus to 'MARRIED'
        updateState({
          personal: { pob: 'Margao, Goa', maritalStatus: 'MARRIED' }
        });
        markEvaluationStale();

        // Delayed Request 1 arrives missing legalEvaluationContext token
        resolveFetchA({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_APPLICABLE }
            // missing legalEvaluationContext
          })
        });

        await expect(evalPromiseA).rejects.toThrow('ERR_MALFORMED_EVALUATION_RESPONSE');

        // Critical Verification: Malformed response from outdated inputs does not set lifecycle to failed!
        expect(getState().legalEvaluationLifecycle.status).not.toBe('failed');
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('30. Delayed response arriving after a newer evaluation has completed: leaves newer evaluation and lifecycle intact', async () => {
      const willId = 'will-adv-30-newer-complete';
      const uid = 'usr-adv-30';

      let resolveFetch1;
      const fetchPromise1 = new Promise(resolve => {
        resolveFetch1 = resolve;
      });

      const originalFetch = global.fetch;
      try {
        // Request 1 dispatches
        global.fetch = () => fetchPromise1;

        updateState({
          willId,
          userId: uid,
          currentStep: 1,
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromise1 = evaluateWillLegalCompliance({ willData: getState() });
        evalPromise1.catch(() => {});
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        const gen1 = getState().legalEvaluationLifecycle.generation;

        // User modifies inputs and dispatches Request 2
        const v3Token2 = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });

        const will2Payload = {
          success: true,
          willId,
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          snapshotHash: v3Token2.claims.snapshotHash,
          legalEvaluationContext: v3Token2
        };

        global.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => will2Payload
        });

        updateState({
          personal: { pob: 'Panaji, Goa', maritalStatus: 'SINGLE' }
        });

        const result2 = await evaluateWillLegalCompliance({ willData: getState(), force: true });
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluationLifecycle.generation).toBeGreaterThan(gen1);
        expect(getState().legalEvaluation).toBeTruthy();
        expect(getState().legalEvaluation.jurisdiction.status).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);

        // Now delayed Request 1 returns HTTP 200 with old GOA_APPLICABLE data
        const v3Token1 = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_APPLICABLE
        });
        resolveFetch1({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_APPLICABLE },
            snapshotHash: v3Token1.claims.snapshotHash,
            legalEvaluationContext: v3Token1
          })
        });

        await expect(evalPromise1).rejects.toThrow('ERR_EVALUATION_STALE');

        // Critical Verification: Newer evaluation and lifecycle remain 100% intact!
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluation.jurisdiction.status).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);
        expect(getState().legalEvaluation.isStale).toBe(false);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('31. Comprehensive confirmation that no outdated request can mutate active evaluation, error, lifecycle, or stale flags', async () => {
      const willId = 'will-adv-31-comprehensive';
      const uid = 'usr-adv-31';

      let resolveFetchOld;
      const fetchPromiseOld = new Promise(resolve => {
        resolveFetchOld = resolve;
      });

      const originalFetch = global.fetch;
      try {
        global.fetch = () => fetchPromiseOld;

        updateState({
          willId,
          userId: uid,
          personal: { pob: 'Mumbai', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const oldPromise = evaluateWillLegalCompliance({ willData: getState() });
        oldPromise.catch(() => {});

        // Establish established completed active state
        const activeToken = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });
        const activePayload = {
          success: true,
          willId,
          jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
          snapshotHash: activeToken.claims.snapshotHash,
          legalEvaluationContext: activeToken,
          isStale: false
        };

        global.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => activePayload
        });

        updateState({
          personal: { pob: 'Delhi', maritalStatus: 'SINGLE' }
        });

        await evaluateWillLegalCompliance({ willData: getState(), force: true });
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluation.isStale).toBe(false);

        // Old request fails with 500
        resolveFetchOld({
          ok: false,
          status: 500,
          json: async () => ({ success: false, blockerCode: 'ERR_OLD_FAILURE' })
        });

        await expect(oldPromise).rejects.toThrow();

        // None of active state changed
        expect(getState().legalEvaluationLifecycle.status).toBe('completed');
        expect(getState().legalEvaluation.jurisdiction.status).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);
        expect(getState().legalEvaluation.isStale).toBe(false);
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('32. Same-Will input change with lifecycle pending (generation unchanged) followed by delayed response does not mutate active state, lifecycle or stale flags', async () => {
      const willId = 'will-adv-32-pending-fingerprint-mismatch';
      const uid = 'usr-adv-32';

      let resolveFetch1;
      const fetchPromise1 = new Promise(resolve => {
        resolveFetch1 = resolve;
      });

      const originalFetch = global.fetch;
      try {
        global.fetch = () => fetchPromise1;

        // Step 1: Initial state and dispatch evaluation request
        updateState({
          willId,
          userId: uid,
          currentStep: 1,
          personal: { pob: 'Mumbai', maritalStatus: 'SINGLE' },
          legalEvaluation: null
        });

        const evalPromise1 = evaluateWillLegalCompliance({ willData: getState() });
        evalPromise1.catch(() => {});

        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        expect(getState().legalEvaluationLifecycle.willId).toBe(willId);
        const gen1 = getState().legalEvaluationLifecycle.generation;
        const req1Fingerprint = getState().legalEvaluationLifecycle.inputFingerprint;

        // Step 2: Same Will, input fingerprint changes WITHOUT generation changing
        // (e.g. state mutated without calling markEvaluationStale(), leaving lifecycle pending)
        updateState({
          personal: { pob: 'Margao, Goa', maritalStatus: 'SINGLE' }
        });

        // Verify precondition: lifecycle is still pending, generation unchanged, but fingerprint changed
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        expect(getState().legalEvaluationLifecycle.generation).toBe(gen1);
        const currentFingerprint = computeEvaluationInputFingerprint(getState());
        expect(currentFingerprint).not.toBe(req1Fingerprint);

        // Step 3: Delayed old Request 1 returns HTTP 200 with old Mumbai data
        const v3Token1 = createSignedV3TokenFixture({
          userId: uid,
          willId,
          jurisdictionStatus: JURISDICTION_STATUS.GOA_NOT_APPLICABLE
        });
        resolveFetch1({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            willId,
            jurisdiction: { status: JURISDICTION_STATUS.GOA_NOT_APPLICABLE },
            snapshotHash: v3Token1.claims.snapshotHash,
            legalEvaluationContext: v3Token1
          })
        });

        // Step 4: The outdated in-flight evaluation must reject with ERR_EVALUATION_STALE
        await expect(evalPromise1).rejects.toThrow('ERR_EVALUATION_STALE');

        // Step 5: Critical Verification: Outdated response CANNOT mutate active state
        // - legalEvaluation must NOT be set with old data (remains null)
        expect(getState().legalEvaluation).toBeNull();
        // - legalEvaluationLifecycle.status must NOT be mutated to 'stale' or 'completed' or 'failed' (remains 'pending')
        expect(getState().legalEvaluationLifecycle.status).toBe('pending');
        // - generation must remain unchanged
        expect(getState().legalEvaluationLifecycle.generation).toBe(gen1);
        // - legalEvaluationError must remain null
        expect(getState().legalEvaluationError).toBeNull();
      } finally {
        global.fetch = originalFetch;
      }
    });
  });
});
