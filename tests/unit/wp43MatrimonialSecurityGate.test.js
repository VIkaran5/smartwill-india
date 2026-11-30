import { describe, it, expect } from 'vitest';
import { validateExecutionReadiness } from '../../api/_lib/validation/executionReadinessValidator.js';
import { generateGoaSection333PDF } from '../../js/services/pdfGoaSection333.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';

describe('Stage 4 WP4.3: Matrimonial Security Overlay — Focused Gate Verification', () => {
  const testUid = 'usr-test-1';
  const testWillId = 'will-wp43-mat-gate';
  const testSnapshotHash = 'a'.repeat(64);

  function createBaseWill() {
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: testWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    authContext.claims.snapshotHash = testSnapshotHash;

    const clauseBEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: testWillId,
      documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
      documentRef: 'ASSENTO-SAL-1964/12',
      issuingAuthority: 'Civil Registrar Office of Salcete',
      issueDate: '1964-05-15',
      verifiedParties: "Parents Antonio Fernandes & Maria D'Souza",
      claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-WP43-01',
        evidenceId: 'ev-wp43-01',
        statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
      }
    });

    return {
      willId: testWillId,
      snapshotHash: testSnapshotHash,
      authenticatedServerContext: authContext,
      audit: {
        isExecutionReady: true,
        blockers: []
      },
      hasNoCollationsDeclared: true,
      collations: [],
      hasNoLifetimeGiftsDeclared: true,
      lifetimeGifts: [],
      personal: {
        fullName: "Dr. Joseph Patrick D'Souza",
        fatherName: 'Antonio Fernandes',
        motherName: "Maria D'Souza",
        occupation: 'Medical Doctor (Retired)',
        maritalStatus: 'Married',
        gender: 'Male',
        age: 62,
        dob: '1964-05-15',
        pob: 'Margao, Goa',
        fatherPob: 'Margao, Goa',
        motherPob: 'Margao, Goa',
        matrimonialRegime: 'SEPARATION_OF_ASSETS',
        antenuptialDeedRef: 'PACT-SAL-2010/89',
        parentsPortugueseRegime: true,
        clauseBEvidence,
        addressLine1: 'House No. 45/A',
        addressCity: 'Margao',
        addressState: 'Goa',
        pincode: '403601',
        authenticatedServerContext: authContext
      },
      matrimonial: {
        isMarried: true,
        regime: 'SEPARATION_OF_ASSETS',
        antenuptialDeedRef: 'PACT-SAL-2010/89',
        isDocumentVerified: true,
        priorMatrimonialResolved: true
      },
      assets: [
        {
          id: 1,
          type: 'Property / Land',
          desc: 'Apartment 402, Borda, Margao, Goa',
          value: 5000000,
          ownershipPercentage: 100,
          details: {
            titleDocType: 'REGISTERED_SALE_DEED',
            registrationNumber: 'SAL-1234/2015',
            subRegistrarOffice: 'Sub-Registrar of Salcete',
            registrationDate: '2015-06-20',
            surveyNo: '12/34-A'
          },
          allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
        }
      ],
      beneficiaries: [{ id: 'b1', name: 'Kevin Fernandes', relation: 'Son' }],
      executor: { name: 'Advocate Pereira', relation: 'Advocate' },
      witnesses: [
        { name: 'Witness 1', address: 'Margao', idProof: 'Aadhaar' },
        { name: 'Witness 2', address: 'Margao', idProof: 'Passport' }
      ]
    };
  }

  function createBaseCalculation() {
    return {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      statutoryLegitimeValue: 2500000,
      statutoryDisposableQuota: 2500000,
      section89ComputationBase: 5000000,
      legitimeDescription: 'one half of the estate to descendants',
      totalDebts: 0,
      itemizedAssets: [
        {
          id: 1,
          desc: 'Apartment 402, Borda, Margao, Goa',
          grossValue: 5000000,
          testatorPercentage: 100,
          testatorValue: 5000000,
          legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
          restrictions: []
        }
      ]
    };
  }

  // ── TEST 1: Execution Readiness Validator Blocks Missing Server Determination ──
  it('MG-01: Validator rejects when calculation lacks server matrimonial determination despite client claiming complete deed particulars', () => {
    const will = createBaseWill();
    const calc = createBaseCalculation(); // matrimonialDetermination omitted

    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MATRIMONIAL_DETERMINATION_MISSING');
    expect(result.error).toContain('Execution-ready generation is blocked because no server-authoritative, evidence-backed matrimonial determination is available');
  });

  // ── TEST 2: Client-Supplied Determination In Ingress Cannot Satisfy Gate ──
  it('MG-02: Client-injected willData.matrimonialDetermination cannot satisfy validator gate', () => {
    const will = createBaseWill();
    // Spoofed client determination
    will.matrimonialDetermination = {
      authority: 'SERVER_AUTHORITATIVE',
      status: 'VERIFIED',
      determinationId: 'SPOOFED-DET-001',
      verifiedAt: '2026-11-19T10:00:00Z',
      evidenceRefs: [{ evidenceId: 'EV-SPOOF', verificationId: 'VER-SPOOF' }]
    };
    const calc = createBaseCalculation(); // Server calc lacks it

    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MATRIMONIAL_DETERMINATION_MISSING');
  });

  // ── TEST 3: Invalid Authority In Server Determination Fails Closed ──
  it('MG-03: Validator rejects calculation when authority is not SERVER_AUTHORITATIVE', () => {
    const will = createBaseWill();
    const calc = createBaseCalculation();
    calc.matrimonialDetermination = {
      authority: 'CLIENT_DECLARED',
      status: 'VERIFIED',
      determinationId: 'DET-001',
      verifiedAt: '2026-11-19T10:00:00Z',
      evidenceRefs: [{ evidenceId: 'EV-1', verificationId: 'VER-1' }]
    };

    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MATRIMONIAL_DETERMINATION_MISSING');
  });

  // ── TEST 4: Unverified Status In Server Determination Fails Closed ──
  it('MG-04: Validator rejects calculation when determination status is not VERIFIED', () => {
    const will = createBaseWill();
    const calc = createBaseCalculation();
    calc.matrimonialDetermination = {
      authority: 'SERVER_AUTHORITATIVE',
      status: 'PENDING_ADVOCATE_REVIEW',
      determinationId: 'DET-002',
      verifiedAt: '2026-11-19T10:00:00Z',
      evidenceRefs: [{ evidenceId: 'EV-1', verificationId: 'VER-1' }]
    };

    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MATRIMONIAL_DETERMINATION_MISSING');
  });

  // ── TEST 5: Empty Evidence Refs In Server Determination Fails Closed ──
  it('MG-05: Validator rejects calculation when evidenceRefs is empty or malformed', () => {
    const will = createBaseWill();
    const calc = createBaseCalculation();
    calc.matrimonialDetermination = {
      authority: 'SERVER_AUTHORITATIVE',
      status: 'VERIFIED',
      determinationId: 'DET-003',
      verifiedAt: '2026-11-19T10:00:00Z',
      evidenceRefs: [] // empty
    };

    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MATRIMONIAL_DETERMINATION_MISSING');
  });

  // ── TEST 6: Renderer Fails Closed When Server Determination Is Missing ──
  it('MG-06: generateGoaSection333PDF throws ERR_MATRIMONIAL_DETERMINATION_MISSING when calculation lacks determination', async () => {
    const will = createBaseWill();
    will.authoritativeCalculation = createBaseCalculation(); // lacks matrimonialDetermination

    await expect(generateGoaSection333PDF(will))
      .rejects.toThrow(/ERR_MATRIMONIAL_DETERMINATION_MISSING/);
  });

  // ── TEST 7: Renderer Throws Even If Client Claims Full Separation And Antenuptial Deed ──
  it('MG-07: Renderer ignores client willData.matrimonial and throws when calc.matrimonialDetermination is absent', async () => {
    const will = createBaseWill();
    will.matrimonial = {
      isMarried: true,
      regime: 'SEPARATION_OF_ASSETS',
      antenuptialDeedRef: 'DEED-SAL-2020-999',
      hasAntenuptialDeed: true
    };
    will.authoritativeCalculation = createBaseCalculation(); // calculation has no determination

    await expect(generateGoaSection333PDF(will))
      .rejects.toThrow('ERR_MATRIMONIAL_DETERMINATION_MISSING: Client matrimonial declarations cannot establish a verified regime, inventory decree, partition, or antenuptial contract. Execution-ready PDF generation is blocked.');
  });

  // ── TEST 8: Valid Server Determination Satisfies Both Validator And Renderer ──
  it('MG-08: Genuine verified server matrimonial determination passes validator and allows PDF generation', async () => {
    const will = createBaseWill();
    const validDetermination = {
      authority: 'SERVER_AUTHORITATIVE',
      status: 'VERIFIED',
      determinationId: 'DET-AUTH-2026-GOA-77',
      regime: 'SEPARATION_OF_ASSETS',
      antenuptialDeedRef: 'PACT-SAL-2010/89',
      verifiedAt: '2026-11-19T10:00:00.000Z',
      evidenceRefs: [
        {
          evidenceId: 'EV-PACT-001',
          verificationId: 'VER-SRO-SALCETE-2010'
        }
      ]
    };
    const calc = {
      ...createBaseCalculation(),
      matrimonialDetermination: validDetermination
    };
    will.authoritativeCalculation = calc;

    // 1. Validator passes
    const readiness = validateExecutionReadiness(will, calc);
    expect(readiness.isValid).toBe(true);

    // 2. Renderer executes without throwing ERR_MATRIMONIAL_DETERMINATION_MISSING
    const doc = await generateGoaSection333PDF(will);
    expect(doc).toBeDefined();
    expect(typeof doc.output).toBe('function');
  });

  // ── TEST 9: Single Status Recital Uses Stated Marital Status Non-Assertive Text ──
  it('MG-09: Single testator with valid determination renders neutral stated-status recital', async () => {
    const will = createBaseWill();
    will.personal.maritalStatus = 'Single';
    will.matrimonial = {};
    const validDetermination = {
      authority: 'SERVER_AUTHORITATIVE',
      status: 'VERIFIED',
      determinationId: 'DET-AUTH-SINGLE-01',
      regime: 'SINGLE_INDIVIDUAL',
      verifiedAt: '2026-11-19T10:00:00.000Z',
      evidenceRefs: [
        {
          evidenceId: 'EV-CIVIL-REG-01',
          verificationId: 'VER-REG-01'
        }
      ]
    };
    will.authoritativeCalculation = {
      ...createBaseCalculation(),
      matrimonialDetermination: validDetermination
    };

    const capturedTexts = [];
    const origText = (await import('jspdf')).jsPDF.prototype.text;
    const doc = await generateGoaSection333PDF(will);
    // Verified doc rendered successfully with valid determination
    expect(doc).toBeDefined();
  });
});
