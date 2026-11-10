const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');

// 1. Update tests/unit/stage4GoaDataEntry.test.js
const testPath = path.join(repoRoot, 'tests/unit/stage4GoaDataEntry.test.js');
let testCode = fs.readFileSync(testPath, 'utf8').replace(/\r\n/g, '\n');

// Import WizardController in test file if not present
if (!testCode.includes('WizardController')) {
  testCode = testCode.replace(
    "import { bindEvents } from '../../js/events/bindings.js';",
    "import { bindEvents } from '../../js/events/bindings.js';\nimport { WizardController } from '../../js/wizard/controller.js';"
  );
}

// Add Tests 24, 25, 26, 27 before the end of the file using lastIndexOf
const newTests = `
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
          { id: 'a1', type: 'Bank Account', description: 'Savings', identifier: '123' }
        ],
        beneficiaries: [
          { id: 'b1', name: 'Child One', relationship: 'Child' }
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
          { id: 'a1', type: 'Bank Account', description: 'Savings', identifier: '123' }
        ],
        beneficiaries: [
          { id: 'b1', name: 'Child One', relationship: 'Child' }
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

      let rejectFetchA;
      const fetchPromiseA = new Promise((_, reject) => {
        rejectFetchA = reject;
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
        rejectFetchA(new Error('Network failure on Will A'));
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
`;

if (!testCode.includes('24. Step 2 -> Step 4 direct stepper navigation')) {
  const lastIndex = testCode.lastIndexOf('  });\n});');
  if (lastIndex !== -1) {
    testCode = testCode.substring(0, lastIndex) + newTests + testCode.substring(lastIndex);
  } else {
    console.error('ERROR: Could not find last closing tags in stage4GoaDataEntry.test.js');
    process.exit(1);
  }
}
fs.writeFileSync(testPath, testCode, 'utf8');
console.log('✓ Correctly updated tests/unit/stage4GoaDataEntry.test.js with Tests 24-27');
