import { createEvaluateLegalHandler } from '../../api/evaluate-legal.js';
import { createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';
import { JURISDICTION_DOCUMENT_TYPES } from '../../js/legal/goaJurisdiction.js';
import { describe, expect, it } from 'vitest';
import { calculateGoaInheritance, CALCULATION_STATUS } from '../../js/legal/inheritanceCalculator.js';

const baseWill = (overrides = {}) => ({
  assets: [{ id: 'estate', type: 'Cash', value: 10_000_000, allocations: [] }],
  debts: [],
  hasNoEnforceableDebtsDeclared: true,
  lifetimeGifts: [],
  hasNoLifetimeGiftsDeclared: true,
  collations: [],
  hasNoCollationsDeclared: true,
  beneficiaries: [
    { id: 'child-1', name: 'Child One', relationshipCode: 'SON', relationship: 'Son' },
    { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relationship: 'Daughter' }
  ],
  familyStructure: {
    children: [
      { id: 'child-1', name: 'Child One', isDeceased: false, relationship: 'SON' },
      { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' }
    ]
  },
  ...overrides
});

const collation = (overrides = {}) => ({
  collationId: 'col-1',
  beneficiaryId: 'child-1',
  entryType: 'EXPENSE_ADVANCEMENT',
  expenseCategory: 'SETTLEMENT_IN_LIFE',
  amount: 2_000_000,
  currency: 'INR',
  incurredDate: '2020-01-10',
  ...overrides
});

describe('WP2.1C collation and Section 112 integration', () => {
  it('includes qualifying Section 97 advancements only under an explicit provisional Section 89/97 assumption', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [{ id: 'estate', type: 'FD', value: 5_000_000, allocations: [] }],
      collations: [collation()],
      hasNoCollationsDeclared: false
    }));

    expect(result.section89ComputationBase).toBe(7_000_000);
    expect(result.totalSection97Collations).toBe(2_000_000);
    expect(result.status).toBe(CALCULATION_STATUS.PROVISIONAL_ADVISORY_PENDING_COUNSEL);
    expect(result.requiresCounselVerification).toBe(true);
    expect(result.warnings).toContainEqual(expect.stringContaining('ADV_SECTION89_SECTION97_MASS_ADDITION'));
  });

  it('excludes ordinary maintenance, remuneratory and parental embezzlement categories', () => {
    const categories = [
      'ORDINARY_MAINTENANCE_EDUCATION',
      'REMUNERATORY',
      'PARENTAL_EMBEZZLEMENT_COMPENSATION'
    ];
    const result = calculateGoaInheritance(baseWill({
      assets: [{ id: 'estate', type: 'FD', value: 5_000_000, allocations: [{ beneficiaryId: 'residuary', percentage: 25 }] }],
      collations: categories.map((expenseCategory, index) => collation({
        collationId: `excluded-${index}`,
        expenseCategory,
        amount: 100_000
      })),
      hasNoCollationsDeclared: false
    }));

    expect(result.section89ComputationBase).toBe(5_000_000);
    expect(result.excludedCollationExpenses).toBe(300_000);
    expect(result.status).toBe(CALCULATION_STATUS.COMPLIANT);
  });

  it('does not apply an unverified Section 97(3) parent-expense credit', () => {
    const result = calculateGoaInheritance(baseWill({
      collations: [collation({ expenseCategory: 'EXPENSE_FOR_PARENT', amount: 200_000 })],
      hasNoCollationsDeclared: false
    }));

    expect(result.potentialSection97_3Credits).toBe(200_000);
    expect(result.totalSection97Collations).toBe(0);
    expect(result.warnings).toContainEqual(expect.stringContaining('WARN_SECTION97_3_EVIDENCE_UNVERIFIED'));
    expect(result.status).toBe(CALCULATION_STATUS.PROVISIONAL_ADVISORY_PENDING_COUNSEL);
  });

  it('rejects string booleans and string priority ranks at the calculator boundary', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [{
        id: 'estate', value: 10_000_000,
        allocations: [{ beneficiaryId: 'friend', percentage: 100, isExemptFromReduction: 'false', reductionPriorityOrder: '1' }]
      }]
    }));

    expect(result.status).toBe(CALCULATION_STATUS.INCOMPLETE);
    expect(result.blockers.join(' ')).toContain('ERR_INVALID_SECTION112_EXEMPTION');
    expect(result.blockers.join(' ')).toContain('ERR_INVALID_SECTION112_PRIORITY');
  });

  it('preserves an exempt legacy and reduces only non-exempt legacies first', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [{
        id: 'estate', value: 10_000_000,
        allocations: [
          { beneficiaryId: 'friend', beneficiaryName: 'Friend A', percentage: 40 },
          { beneficiaryId: 'orphanage', beneficiaryName: 'Orphanage B', percentage: 30, isExemptFromReduction: true }
        ]
      }]
    }));

    expect(result.reductionSchedule.legacies[0].reductionAmount).toBeCloseTo(2_000_000, 5);
    expect(result.reductionSchedule.legacies[0].netValueAfterReduction).toBeCloseTo(2_000_000, 5);
    expect(result.reductionSchedule.legacies[1].reductionAmount).toBe(0);
    expect(result.reductionSchedule.legacies[1].netValueAfterReduction).toBe(3_000_000);
  });

  it('bypasses exempt legacies and reduces eligible inter vivos gifts after non-exempt legacies', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [
        { id: 'friend-estate', value: 2_000_000, allocations: [{ beneficiaryId: 'friend', percentage: 100 }] },
        { id: 'orphanage-estate', value: 10_000_000, allocations: [{ beneficiaryId: 'orphanage', percentage: 100, isExemptFromReduction: true }] }
      ],
      debts: [{ id: 'debt', amount: 2_000_000 }],
      lifetimeGifts: [{ id: 'gift-x', value: 10_000_000, date: '2020-01-10', recipientRelation: 'Third Party' }],
      hasNoLifetimeGiftsDeclared: false
    }));

    expect(result.reductionSchedule.legacies[0].netValueAfterReduction).toBe(0);
    expect(result.reductionSchedule.legacies[1].netValueAfterReduction).toBe(10_000_000);
    expect(result.reductionSchedule.lifetimeGifts[0].reductionAmount).toBe(10_000_000);
    expect(result.reductionSchedule.unabsorbedExcess).toBe(0);
  });

  it('applies explicit priority groups in ascending order and pro-rata within equal priority', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [{
        id: 'estate', value: 10_000_000,
        allocations: [
          { beneficiaryId: 'a', percentage: 20, reductionPriorityOrder: 1 },
          { beneficiaryId: 'b', percentage: 20, reductionPriorityOrder: 1 },
          { beneficiaryId: 'c', percentage: 30, reductionPriorityOrder: 2 }
        ]
      }]
    }));

    expect(result.reductionSchedule.legacies[0].reductionAmount).toBeCloseTo(1_000_000, 5);
    expect(result.reductionSchedule.legacies[1].reductionAmount).toBeCloseTo(1_000_000, 5);
    expect(result.reductionSchedule.legacies[2].reductionAmount).toBe(0);
  });

  it('marks conflicting exemption and priority instructions provisional', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [{
        id: 'estate', value: 10_000_000,
        allocations: [
          { beneficiaryId: 'a', percentage: 30, isExemptFromReduction: true, reductionPriorityOrder: 1 },
          { beneficiaryId: 'b', percentage: 40, reductionPriorityOrder: 2 }
        ]
      }]
    }));

    expect(result.status).toBe(CALCULATION_STATUS.PROVISIONAL_ADVISORY_PENDING_COUNSEL);
    expect(result.reductionSchedule.legacies[0].reductionAmount).toBe(0);
    expect(result.warnings).toContainEqual(expect.stringContaining('WARN_SECTION112_CONFLICTING_INSTRUCTIONS'));
  });


  it('allocates the descendants’ collective legitime per capita when all children are alive', () => {
    const result = calculateGoaInheritance(baseWill());

    expect(result.legitimeDistribution.status).toBe('CALCULATED');
    expect(result.legitimeDistribution.statutoryBasis).toBe('SECTION_70_PER_CAPITA');
    expect(result.legitimeDistribution.branchCount).toBe(2);
    expect(result.legitimeDistribution.branches.map(branch => branch.branchShare)).toEqual([2_500_000, 2_500_000]);
  });

  it('allocates a predeceased child’s branch per stirpes among verified grandchildren', () => {
    const result = calculateGoaInheritance(baseWill({
      beneficiaries: [
        { id: 'grandchild-1', name: 'Grandchild One', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD', representsChildId: 'child-1' },
        { id: 'grandchild-2', name: 'Grandchild Two', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD', representsChildId: 'child-1' },
        { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relation: 'Daughter' }
      ],
      familyStructure: {
        children: [
          { id: 'child-1', name: 'Predeceased Child', isDeceased: true, relationship: 'SON' },
          { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' }
        ]
      }
    }));

    expect(result.legitimeDistribution.statutoryBasis).toBe('SECTION_71_PER_STIRPES');
    expect(result.legitimeDistribution.branchCount).toBe(2);
    expect(result.legitimeDistribution.branches[0].branchShare).toBe(2_500_000);
    expect(result.legitimeDistribution.branches[0].members.map(member => member.share)).toEqual([1_250_000, 1_250_000]);
    expect(result.legitimeDistribution.branches[1].members[0].share).toBe(2_500_000);
  });

  it('transfers a predeceased child’s Section 97 collation duty to the representing grandchildren under Section 93', () => {
    const result = calculateGoaInheritance(baseWill({
      beneficiaries: [
        { id: 'grandchild-1', name: 'Grandchild One', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD', representsChildId: 'child-1' },
        { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relation: 'Daughter' }
      ],
      familyStructure: {
        children: [
          { id: 'child-1', name: 'Predeceased Child', isDeceased: true, relationship: 'SON' },
          { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' }
        ]
      },
      collations: [collation({ beneficiaryId: 'child-1', amount: 300_000 })],
      hasNoCollationsDeclared: false
    }));

    expect(result.processedCollations[0].section93Applied).toBe(true);
    expect(result.processedCollations[0].branchId).toBe('child-1');
    expect(result.processedCollations[0].classification).toBe('COLLATION_ADVANCEMENT_SECTION93');
    expect(result.legitimeDistribution.branches[0].section93InheritedAdvancements).toBe(300_000);
    expect(result.legitimeDistribution.branches[0].netBranchShareAfterCollation).toBe(2_275_000);
  });

  it('does not deduct an expressly dispensed Section 97 advancement from the branch share as a collation', () => {
    const result = calculateGoaInheritance(baseWill({
      beneficiaries: [
        { id: 'grandchild-1', name: 'Grandchild One', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD', representsChildId: 'child-1' },
        { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relation: 'Daughter' }
      ],
      familyStructure: {
        children: [
          { id: 'child-1', name: 'Predeceased Child', isDeceased: true, relationship: 'SON' },
          { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' }
        ]
      },
      collations: [collation({ amount: 300_000, dispensationDeclared: true })],
      hasNoCollationsDeclared: false
    }));

    expect(result.processedCollations[0].classification).toBe('DISPENSED_ADVANCEMENT');
    expect(result.legitimeDistribution.branches[0].section93InheritedAdvancements).toBe(0);
    expect(result.legitimeDistribution.branches[0].netBranchShareAfterCollation).toBe(result.legitimeDistribution.branches[0].branchShare);
  });

  it('does not invent a Section 71 branch when a deceased child has no verified representatives', () => {
    const result = calculateGoaInheritance(baseWill({
      familyStructure: {
        children: [
          { id: 'child-1', name: 'Predeceased Child', isDeceased: true, relationship: 'SON' },
          { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' }
        ]
      }
    }));

    expect(result.legitimeDistribution.status).toBe('UNRESOLVED_COUNSEL_REVIEW');
    expect(result.requiresCounselVerification).toBe(true);
    expect(result.warnings).toContainEqual(expect.stringContaining('WARN_SECTION71_DESCENDANT_BRANCHES_UNRESOLVED'));
  });

  it('calculates Section 105 restitution after charging branch excess to the available disposable portion', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [{ id: 'estate', type: 'Cash', value: 1_000_000, allocations: [] }],
      lifetimeGifts: [{ id: 'gift-child-1', beneficiaryId: 'child-1', recipientRelation: 'Child', value: 10_000_000, date: '2020-01-10' }],
      hasNoLifetimeGiftsDeclared: false
    }));

    expect(result.section105Restitution.status).toBe('PROVISIONAL_CALCULATED');
    expect(result.section105Restitution.branches[0].branchLegitime).toBe(2_750_000);
    expect(result.section105Restitution.totalExcessOverBranchLegitime).toBe(7_250_000);
    expect(result.section105Restitution.availableDisposablePortion).toBe(4_500_000);
    expect(result.section105Restitution.requiredRestitutionToEstate).toBe(2_750_000);
    expect(result.status).toBe(CALCULATION_STATUS.PROVISIONAL_ADVISORY_PENDING_COUNSEL);
  });

  it('exposes the latest inter vivos gift to Section 113 restitution before earlier gifts', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [{ id: 'estate', type: 'Cash', value: 1_000_000, allocations: [] }],
      beneficiaries: [
        { id: 'child-1', name: 'Child One', relationshipCode: 'SON', relation: 'Son' },
        { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relation: 'Daughter' },
        { id: 'child-3', name: 'Child Three', relationshipCode: 'SON', relation: 'Son' }
      ],
      familyStructure: { children: [
        { id: 'child-1', name: 'Child One', isDeceased: false, relationship: 'SON' },
        { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' },
        { id: 'child-3', name: 'Child Three', isDeceased: false, relationship: 'SON' }
      ] },
      lifetimeGifts: [
        { id: 'gift-earlier', beneficiaryId: 'child-1', recipientRelation: 'Child', value: 100_000_000, date: '2019-01-10' },
        { id: 'gift-later', beneficiaryId: 'child-2', recipientRelation: 'Child', value: 100_000_000, date: '2021-01-10' }
      ],
      hasNoLifetimeGiftsDeclared: false
    }));

    const earlier = result.section105Restitution.gifts.find(gift => gift.giftId === 'gift-earlier');
    const later = result.section105Restitution.gifts.find(gift => gift.giftId === 'gift-later');
    expect(result.section105Restitution.allocationRule).toBe('LATEST_GIFT_FIRST_FOR_RESTITUTION; SAME_DATE_PRO_RATA');
    expect(earlier.restitutionRequired).toBe(0);
    expect(later.restitutionRequired).toBe(33_500_000);
  });

  it('applies Section 114 pro-rata restitution attribution to same-day gifts from multiple donee branches', () => {
    const result = calculateGoaInheritance(baseWill({
      assets: [{ id: 'estate', type: 'Cash', value: 1_000_000, allocations: [] }],
      beneficiaries: [
        { id: 'child-1', name: 'Child One', relationshipCode: 'SON', relation: 'Son' },
        { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relation: 'Daughter' },
        { id: 'child-3', name: 'Child Three', relationshipCode: 'SON', relation: 'Son' }
      ],
      familyStructure: { children: [
        { id: 'child-1', name: 'Child One', isDeceased: false, relationship: 'SON' },
        { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' },
        { id: 'child-3', name: 'Child Three', isDeceased: false, relationship: 'SON' }
      ] },
      lifetimeGifts: [
        { id: 'gift-child-1', beneficiaryId: 'child-1', recipientRelation: 'Child', value: 100_000_000, date: '2020-01-10' },
        { id: 'gift-child-2', beneficiaryId: 'child-2', recipientRelation: 'Child', value: 100_000_000, date: '2020-01-10' }
      ],
      hasNoLifetimeGiftsDeclared: false
    }));

    expect(result.section105Restitution.status).toBe('PROVISIONAL_CALCULATED');
    expect(result.section105Restitution.branchOrderingRequired).toBe(true);
    expect(result.section105Restitution.allocationRule).toBe('LATEST_GIFT_FIRST_FOR_RESTITUTION; SAME_DATE_PRO_RATA');
    expect(result.section105Restitution.gifts.map(gift => gift.disposablePortionApplied)).toEqual([49_750_000, 49_750_000]);
    expect(result.section105Restitution.gifts.map(gift => gift.restitutionRequired)).toEqual([16_750_000, 16_750_000]);
  });

  it('does not treat a grandchild’s own expense as the represented parent’s Section 93 advancement', () => {
    const result = calculateGoaInheritance(baseWill({
      beneficiaries: [
        { id: 'grandchild-1', name: 'Grandchild One', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD', representsChildId: 'child-1' },
        { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relation: 'Daughter' }
      ],
      familyStructure: {
        children: [
          { id: 'child-1', name: 'Predeceased Child', isDeceased: true, relationship: 'SON' },
          { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' }
        ]
      },
      collations: [collation({ beneficiaryId: 'grandchild-1' })],
      hasNoCollationsDeclared: false
    }));

    expect(result.totalSection97Collations).toBe(0);
    expect(result.processedCollations[0].classification).toBe('SECTION93_PARENT_RECORD_NOT_LINKED');
    expect(result.requiresCounselVerification).toBe(true);
  });

});


function createMockRes() {
  let statusCode = 200;
  let headers = {};
  let bodyData = null;
  let ended = false;

  const res = {
    setHeader: (k, v) => { headers[k] = v; return res; },
    status: (code) => { statusCode = code; return res; },
    json: (data) => { bodyData = data; ended = true; return res; },
    end: () => { ended = true; return res; },
    getStatus: () => statusCode,
    getBody: () => bodyData,
    isEnded: () => ended
  };
  return res;
}

describe('/api/evaluate-legal.js fail-closed collation & legitime integration', () => {
  const testUid = 'usr-goa-eval-1';
  const testWillId = 'will-goa-eval-101';
  const testOrderId = 'order-goa-paid-202';

  const makeMockDb = (willData, orderOverride = {}) => ({
    collection: (colName) => ({
      doc: (docId) => ({
        get: async () => {
          if (colName === 'wills' && docId === testWillId) {
            return {
              exists: true,
              data: () => ({ ...willData, userId: testUid, willId: testWillId })
            };
          }
          if (colName === 'orders' && docId === testOrderId) {
            return {
              exists: true,
              data: () => ({
                orderId: testOrderId,
                uid: testUid,
                willId: testWillId,
                status: 'PAID',
                currency: 'INR',
                amount: 299,
                expectedAmount: 299,
                amount_paid: 299,
                cashfreeOrderId: testOrderId,
                cashfreeCustomerId: testUid,
                paidAt: new Date().toISOString(),
                verifiedAt: new Date().toISOString(),
                ...orderOverride
              })
            };
          }
          return { exists: false, data: () => null };
        },
        set: async () => ({ writeTime: new Date() }),
        collection: (subCol) => ({
          doc: (subId) => ({
            get: async () => ({ exists: false, data: () => null }),
            set: async () => ({ writeTime: new Date() }),
            create: async () => ({ writeTime: new Date() })
          })
        })
      })
    })
  });

  const baseGoaWill = (overrides = {}) => ({
    userId: testUid,
    willId: testWillId,
    personal: {
      fullName: 'António Fernandes',
      pob: 'Margao, Goa',
      dob: '1958-04-12',
      motherName: 'Maria Fernandes',
      occupation: 'Civil Engineer',
      maritalStatus: 'UNMARRIED',
      pre1961PortugueseRegime: true,
      clauseAEvidence: createTrustedServerEvidenceFixture({
        userId: testUid,
        willId: testWillId,
        documentStorageId: 'users/' + testUid + '/wills/' + testWillId + '/evidence/DOC-STORE-GOA-1959.pdf',
        documentRef: 'REG-CIVIL-1959/882',
        documentType: JURISDICTION_DOCUMENT_TYPES.HISTORICAL_PORTUGUESE_CIVIL_RECORD,
        issuingAuthority: 'Conservatória do Registo Civil de Salcete (Margao)',
        registrationDate: '1959-06-12',
        verifiedParties: 'Testator António Fernandes',
        reviewerRole: 'ADVOCATE',
        enrollmentNumber: 'GOA/123/2005',
        verifiedBy: 'Advocate Carlos Pereira, Bar of Goa'
      })
    },
    matrimonial: {
      regime: 'NOT_APPLICABLE'
    },
    familyStructure: {
      children: [
        { id: 'child-1', name: 'Child One', isDeceased: false, relationship: 'SON' },
        { id: 'child-2', name: 'Child Two', isDeceased: false, relationship: 'DAUGHTER' }
      ]
    },
    beneficiaries: [
      { id: 'child-1', name: 'Child One', relationshipCode: 'SON', relationship: 'Son' },
      { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relationship: 'Daughter' }
    ],
    assets: [
      { id: 'estate-fd', type: 'FD', value: 10_000_000, allocations: [{ beneficiaryId: 'child-1', percentage: 50 }, { beneficiaryId: 'child-2', percentage: 50 }] }
    ],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    residuary: {
      type: 'EQUAL_TO_BENEFICIARIES'
    },
    ...overrides
  });

  it('rejects Will generation when inheritance result is provisional, returning ERR_INHERITANCE_COUNSEL_REVIEW_REQUIRED and null PDF token', async () => {
    const provisionalWill = baseGoaWill({
      collations: [
        {
          collationId: 'col-1',
          beneficiaryId: 'child-1',
          entryType: 'EXPENSE_ADVANCEMENT',
          expenseCategory: 'SETTLEMENT_IN_LIFE',
          amount: 2_000_000,
          currency: 'INR',
          incurredDate: '2020-01-10'
        }
      ],
      hasNoCollationsDeclared: false
    });

    const mockDb = makeMockDb(provisionalWill);
    const handler = createEvaluateLegalHandler({
      db: mockDb,
      verifyAuth: async () => ({ uid: testUid })
    });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: {
        willId: testWillId,
        orderId: testOrderId
      }
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.getStatus()).toBe(200);
    const body = res.getBody();
    expect(body.success).toBe(true);
    expect(body.canGenerateWill).toBe(false);
    expect(body.pdfIssuanceToken).toBeNull();
    expect(body.audit.isExecutionReady).toBe(false);
    expect(body.audit.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'ERR_INHERITANCE_COUNSEL_REVIEW_REQUIRED',
          preventsGeneration: true
        })
      ])
    );
    expect(body.inheritanceCalculation.status).toBe(CALCULATION_STATUS.PROVISIONAL_ADVISORY_PENDING_COUNSEL);
    expect(body.inheritanceCalculation.requiresCounselVerification).toBe(true);
  });

  it('blocks Will generation with ERR_LEGITIME_BREACH when bequests exceed disposable quota', async () => {
    const inofficiousWill = baseGoaWill({
      beneficiaries: [
        { id: 'child-1', name: 'Child One', relationshipCode: 'SON', relationship: 'Son' },
        { id: 'child-2', name: 'Child Two', relationshipCode: 'DAUGHTER', relationship: 'Daughter' },
        { id: 'stranger-1', name: 'Third Party Beneficiary', relationshipCode: 'OTHER', relationship: 'Friend' }
      ],
      assets: [
        {
          id: 'estate-fd',
          type: 'FD',
          value: 10_000_000,
          allocations: [
            { beneficiaryId: 'stranger-1', percentage: 80 },
            { beneficiaryId: 'child-1', percentage: 10 },
            { beneficiaryId: 'child-2', percentage: 10 }
          ]
        }
      ]
    });

    const mockDb = makeMockDb(inofficiousWill);
    const handler = createEvaluateLegalHandler({
      db: mockDb,
      verifyAuth: async () => ({ uid: testUid })
    });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: {
        willId: testWillId,
        orderId: testOrderId
      }
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.getStatus()).toBe(200);
    const body = res.getBody();
    expect(body.success).toBe(true);
    expect(body.canGenerateWill).toBe(false);
    expect(body.pdfIssuanceToken).toBeNull();
    expect(body.audit.isExecutionReady).toBe(false);
    expect(body.audit.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'ERR_LEGITIME_BREACH',
          preventsGeneration: true
        })
      ])
    );
  });

  it('fails closed when estate is insolvent (liabilities exceed assets), prohibiting Will generation', async () => {
    const insolventWill = baseGoaWill({
      assets: [
        { id: 'estate-fd', type: 'FD', value: 5_000_000, allocations: [{ beneficiaryId: 'child-1', percentage: 50 }, { beneficiaryId: 'child-2', percentage: 50 }] }
      ],
      debts: [
        { id: 'debt-bank', description: 'Overdraft liability', amount: 8_000_000, creditor: 'Bank' }
      ],
      hasNoEnforceableDebtsDeclared: false
    });

    const mockDb = makeMockDb(insolventWill);
    const handler = createEvaluateLegalHandler({
      db: mockDb,
      verifyAuth: async () => ({ uid: testUid })
    });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: {
        willId: testWillId,
        orderId: testOrderId
      }
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.getStatus()).toBe(200);
    const body = res.getBody();
    expect(body.success).toBe(true);
    expect(body.canGenerateWill).toBe(false);
    expect(body.pdfIssuanceToken).toBeNull();
    expect(body.audit.isExecutionReady).toBe(false);
  });

  it('fails closed when collation declaration is incomplete, rejecting Will generation', async () => {
    const incompleteCollationWill = baseGoaWill({
      collations: []
    });
    delete incompleteCollationWill.hasNoCollationsDeclared;

    const mockDb = makeMockDb(incompleteCollationWill);
    const handler = createEvaluateLegalHandler({
      db: mockDb,
      verifyAuth: async () => ({ uid: testUid })
    });

    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: {
        willId: testWillId,
        orderId: testOrderId
      }
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.getStatus()).toBe(200);
    const body = res.getBody();
    expect(body.success).toBe(true);
    expect(body.canGenerateWill).toBe(false);
    expect(body.pdfIssuanceToken).toBeNull();
    expect(body.audit.isExecutionReady).toBe(false);
    expect(body.audit.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'ERR_INCOMPLETE_COLLATION_DECLARATION',
          preventsGeneration: true
        })
      ])
    );
  });
});
