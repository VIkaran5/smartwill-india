import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import { STEP_GUARDS } from '../../js/wizard/guards.js';
import { serializeDraft, hashDraft } from '../../js/services/draftSerializer.js';
import { renderDraftContent } from '../../js/render/draftPreview.js';
import { generateEnglishWillPDFDynamic } from '../../js/services/pdfEnglish.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';
import {
  validateWitnesses,
  findBeneficiaryWitnessWarnings,
  detectPresidencyCitySignal,
  getV1UnsupportedReasons
} from '../../js/legal/v1Support.js';

function inflatePdfText(pdfResult) {
  const rawBytes = (pdfResult && typeof pdfResult.output === 'function')
    ? pdfResult.output('arraybuffer')
    : pdfResult;
  const buf = Buffer.from(rawBytes);
  const latin = buf.toString('latin1');
  const chunks = [latin];
  let idx = 0;
  while (idx < latin.length) {
    const streamStart = latin.indexOf('stream', idx);
    if (streamStart === -1) break;
    let dataStart = streamStart + 6;
    if (latin[dataStart] === '\r' && latin[dataStart + 1] === '\n') dataStart += 2;
    else if (latin[dataStart] === '\n') dataStart += 1;
    const streamEnd = latin.indexOf('endstream', dataStart);
    if (streamEnd === -1) break;
    const raw = buf.subarray(dataStart, streamEnd);
    try {
      const inflated = zlib.inflateSync(raw).toString('latin1');
      chunks.push(inflated);
    } catch {
      // non-flate stream
    }
    idx = streamEnd + 9;
  }
  return chunks.join('\n');
}

function makeNonGoaWillFixture(overrides = {}) {
  return {
    willId: 'will-witness-test',
    userId: 'usr-witness-test',
    personal: {
      fullName: 'Ramesh Rao',
      fatherName: 'Venkata Rao',
      dob: '1985-05-15',
      gender: 'Male',
      religion: 'Hindu',
      govtIdType: 'Aadhaar Card',
      govtIdDigits: '1234',
      phone: '+91 9876543210',
      email: 'ramesh.rao@example.com',
      addressLine1: '12-3-456 Banjara Hills',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500034',
      willExecutionDate: '2026-12-20',
      willExecutionPlace: 'Hyderabad, Telangana',
      pob: 'Hyderabad, Telangana',
      isSpecialMarriageAct: false,
      isAdopted: false,
      hasGoaProperty: false,
      ...(overrides.personal || {})
    },
    assets: overrides.assets || [
      {
        id: 1,
        type: 'Bank Account / FD',
        desc: 'State Bank of India Savings Account ending in 4589',
        value: '500000',
        details: { bankName: 'State Bank of India', accType: 'Savings Account', last4: '4589', branch: 'Banjara Hills' },
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      }
    ],
    beneficiaries: overrides.beneficiaries || [
      { id: 1, name: 'Priya Rao', relation: 'Spouse', phone: '9876543211' }
    ],
    residuary: overrides.residuary || { allocations: [{ beneficiaryId: 1, percentage: 100 }] },
    executor: overrides.executor || { name: 'Karthik Rao', relation: 'Brother' },
    witnesses: overrides.witnesses !== undefined ? overrides.witnesses : [
      { name: 'Dr. Ashok Mehta', address: 'Road No 2, Banjara Hills, Hyderabad' },
      { name: 'Suresh Nambiar', address: 'High Court Road, Secunderabad' }
    ],
    declarationAccepted: true,
    legalEvaluation: {
      jurisdiction: { status: 'GOA_NOT_APPLICABLE' },
      roiSelfDeclarationEnabled: true
    }
  };
}

describe('Step 5 Witnesses & Early v1 Unsupported Detection', () => {
  describe('validateWitnesses (mirroring server executionReadinessValidator)', () => {
    it('rejects missing, empty, or single witness', () => {
      expect(validateWitnesses(undefined, 'Ramesh Rao')).toMatchObject({ ok: false, code: 'ERR_INSUFFICIENT_WITNESSES' });
      expect(validateWitnesses([], 'Ramesh Rao')).toMatchObject({ ok: false, code: 'ERR_INSUFFICIENT_WITNESSES' });
      expect(validateWitnesses([{ name: 'Dr. Ashok Mehta', address: 'Hyderabad' }], 'Ramesh Rao'))
        .toMatchObject({ ok: false, code: 'ERR_INSUFFICIENT_WITNESSES', field: 'witness2Name' });
    });

    it('rejects blank and placeholder witness names', () => {
      for (const bad of ['', '   ', 'n/a', 'NA', 'none', 'null', 'undefined', 'TBD', 'test', 'sample', 'dummy']) {
        const res = validateWitnesses(
          [{ name: bad, address: 'Hyderabad' }, { name: 'Suresh Nambiar', address: 'Hyderabad' }],
          'Ramesh Rao'
        );
        expect(res.ok, `should reject placeholder "${bad}"`).toBe(false);
        expect(res.code).toBe('ERR_WITNESSES_MALFORMED');
      }
    });

    it('rejects testator as witness (case-insensitive trimmed)', () => {
      const res = validateWitnesses(
        [{ name: '  ramesh rao ', address: 'Hyderabad' }, { name: 'Suresh Nambiar', address: 'Hyderabad' }],
        'Ramesh Rao'
      );
      expect(res).toMatchObject({ ok: false, code: 'ERR_TESTATOR_AS_WITNESS', field: 'witness1Name' });
    });

    it('rejects duplicate witness names (case-insensitive trimmed)', () => {
      const res = validateWitnesses(
        [{ name: 'Dr. Ashok Mehta', address: 'Hyderabad' }, { name: ' dr. ashok mehta ', address: 'Secunderabad' }],
        'Ramesh Rao'
      );
      expect(res).toMatchObject({ ok: false, code: 'ERR_DUPLICATE_WITNESS', field: 'witness2Name' });
    });

    it('rejects witness under age 18 if age is supplied', () => {
      const res = validateWitnesses(
        [{ name: 'Minor Friend', age: 17, address: 'Hyderabad' }, { name: 'Suresh Nambiar', address: 'Hyderabad' }],
        'Ramesh Rao'
      );
      expect(res).toMatchObject({ ok: false, code: 'ERR_WITNESS_INCOMPETENT', field: 'witness1Name' });
    });

    it('passes for two distinct valid adult witnesses (address optional to match server)', () => {
      expect(validateWitnesses(
        [{ name: 'Dr. Ashok Mehta', address: '' }, { name: 'Suresh Nambiar', address: 'Secunderabad' }],
        'Ramesh Rao'
      )).toMatchObject({ ok: true });
    });

    it('warns when a witness name matches a beneficiary name', () => {
      const warnings = findBeneficiaryWitnessWarnings(
        [{ name: 'priya rao', address: 'Hyderabad' }, { name: 'Suresh Nambiar', address: 'Secunderabad' }],
        [{ id: 1, name: 'Priya Rao', relation: 'Spouse' }]
      );
      expect(warnings.length).toBe(1);
      expect(warnings[0]).toMatch(/witness 1/i);
    });
  });

  describe('STEP_GUARDS.EXECUTOR witness enforcement', () => {
    it('blocks non-Goa Step 5 advance when witnesses are missing or invalid', () => {
      const noWitness = makeNonGoaWillFixture({ witnesses: [] });
      expect(STEP_GUARDS.EXECUTOR(noWitness)).toMatchObject({ ok: false, code: 'ERR_INSUFFICIENT_WITNESSES' });

      const dupWitness = makeNonGoaWillFixture({
        witnesses: [
          { name: 'Dr. Ashok Mehta', address: 'Hyderabad' },
          { name: 'dr. ashok mehta', address: 'Hyderabad' }
        ]
      });
      expect(STEP_GUARDS.EXECUTOR(dupWitness)).toMatchObject({ ok: false, code: 'ERR_DUPLICATE_WITNESS' });

      const valid = makeNonGoaWillFixture();
      expect(STEP_GUARDS.EXECUTOR(valid)).toMatchObject({ ok: true });
    });
  });

  describe('Draft serialization, preview rendering & PDF output', () => {
    it('preserves witnesses and isSpecialMarriageAct in serializeDraft and changes hashDraft', () => {
      const d1 = serializeDraft(makeNonGoaWillFixture({ personal: { isSpecialMarriageAct: false } }));
      const d2 = serializeDraft(makeNonGoaWillFixture({
        personal: { isSpecialMarriageAct: true, civilMarriage: true },
        witnesses: [
          { name: 'Dr. Ashok Mehta', address: 'Road No 2, Banjara Hills' },
          { name: 'Kiran Verma', address: 'Madhapur, Hyderabad' }
        ]
      }));
      expect(d1.witnesses).toEqual([
        { name: 'Dr. Ashok Mehta', address: 'Road No 2, Banjara Hills, Hyderabad' },
        { name: 'Suresh Nambiar', address: 'High Court Road, Secunderabad' }
      ]);
      expect(d2.personal.isSpecialMarriageAct).toBe(true);
      expect(d2.personal.civilMarriage).toBe(true);
      expect(hashDraft(d1)).not.toBe(hashDraft(d2));
    });

    it('renders escaped witness names and addresses in en, te, and hi draft previews', () => {
      const will = makeNonGoaWillFixture({
        witnesses: [
          { name: 'Dr. Ashok <script>x</script> Mehta', address: 'Road No 2, Banjara Hills' },
          { name: 'Suresh Nambiar', address: 'High Court Road, Secunderabad' }
        ]
      });
      for (const lang of ['en', 'te', 'hi']) {
        const html = renderDraftContent(will, lang);
        expect(html).not.toContain('<script>x</script>');
        expect(html).toContain('Dr. Ashok &lt;script&gt;x&lt;/script&gt; Mehta');
        expect(html).toContain('Road No 2, Banjara Hills');
        expect(html).toContain('Suresh Nambiar');
        expect(html).toContain('High Court Road, Secunderabad');
      }
    });

    it('prints entered witness names and addresses in real pdfEnglish.js PDF bytes', async () => {
      const testUid = 'usr_wit_pdf_01';
      const testWillId = 'will_wit_pdf_01';
      const authContext = createTestAuthContext({
        userId: testUid,
        willId: testWillId,
        purpose: 'LEGAL_EVALUATION'
      });
      const snapshotHash = 'b'.repeat(64);
      authContext.claims.snapshotHash = snapshotHash;
      const parentsRoiEvidence = createTrustedServerEvidenceFixture({
        userId: testUid,
        willId: testWillId,
        documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
        documentRef: 'ROI-DOM-HYD-1975/099',
        issuingAuthority: 'Tehsildar Office of Hyderabad Urban',
        issueDate: '1975-01-15',
        verifiedParties: 'Parents Venkata Rao & Sunita Rao',
        reviewerRole: 'ADVOCATE',
        enrollmentNumber: 'TS/456/1998',
        verifiedBy: 'Advocate V. K. Rao, Bar Council of Telangana',
        claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
        statutoryFactEstablished: true,
        statutoryAttestation: {
          attestationId: 'ATT-ROI-HYD-99',
          evidenceId: 'ev-roi-hyd-99',
          statutoryFact: 'REST_OF_INDIA_DOMICILE',
          reviewerEnrollment: 'TS/456/1998'
        }
      });
      const will = makeNonGoaWillFixture({
        personal: {
          parentsRestOfIndiaEvidence: parentsRoiEvidence,
          authenticatedServerContext: authContext
        },
        witnesses: [
          { name: 'Dr. Ashok Mehta', address: 'Road No 2, Banjara Hills, Hyderabad' },
          { name: 'Suresh Nambiar', address: 'High Court Road, Secunderabad' }
        ]
      });
      will.willId = testWillId;
      will.snapshotHash = snapshotHash;
      will.authenticatedServerContext = authContext;
      const pdfDoc = await generateEnglishWillPDFDynamic(will);
      const pdfBytes = Buffer.from(pdfDoc.output('arraybuffer'));
      const text = inflatePdfText(pdfBytes);
      expect(Buffer.from(pdfBytes).subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(text).toContain('Dr. Ashok Mehta');
      expect(text).toContain('Road No 2, Banjara Hills, Hyderabad');
      expect(text).toContain('Suresh Nambiar');
      expect(text).toContain('High Court Road, Secunderabad');
    });
  });

  describe('Early v1 unsupported detection (Muslim, SMA, Mumbai/Chennai/Kolkata)', () => {
    it('detects presidency cities with whole-word boundaries across personal, execution place, and property fields', () => {
      expect(detectPresidencyCitySignal('Mumbai')).toEqual({ detected: true, city: 'Mumbai' });
      expect(detectPresidencyCitySignal('Fort, Bombay')).toEqual({ detected: true, city: 'Bombay' });
      expect(detectPresidencyCitySignal('Chennai, Tamil Nadu')).toEqual({ detected: true, city: 'Chennai' });
      expect(detectPresidencyCitySignal('Madras')).toEqual({ detected: true, city: 'Madras' });
      expect(detectPresidencyCitySignal('Kolkata')).toEqual({ detected: true, city: 'Kolkata' });
      expect(detectPresidencyCitySignal('Calcutta')).toEqual({ detected: true, city: 'Calcutta' });
      expect(detectPresidencyCitySignal('Hyderabad')).toEqual({ detected: false, city: null });
      expect(detectPresidencyCitySignal('Madrasah Road, Hyderabad')).toEqual({ detected: false, city: null });
    });

    it('flags Muslim, Special Marriage Act, and Mumbai/Chennai/Kolkata in getV1UnsupportedReasons', () => {
      expect(getV1UnsupportedReasons(makeNonGoaWillFixture())).toEqual([]);

      const muslimReasons = getV1UnsupportedReasons(makeNonGoaWillFixture({ personal: { religion: 'Muslim' } }));
      expect(muslimReasons.some((r) => r.code === 'ERR_V1_UNSUPPORTED_MUSLIM')).toBe(true);

      const smaReasons = getV1UnsupportedReasons(makeNonGoaWillFixture({ personal: { isSpecialMarriageAct: true } }));
      expect(smaReasons.some((r) => r.code === 'ERR_V1_UNSUPPORTED_SMA')).toBe(true);

      const cityReasons = getV1UnsupportedReasons(makeNonGoaWillFixture({ personal: { addressCity: 'Chennai' } }));
      expect(cityReasons.some((r) => r.code === 'ERR_V1_UNSUPPORTED_PRESIDENCY_CITY')).toBe(true);

      const execReasons = getV1UnsupportedReasons(makeNonGoaWillFixture({ personal: { willExecutionPlace: 'Kolkata, West Bengal' } }));
      expect(execReasons.some((r) => r.code === 'ERR_V1_UNSUPPORTED_PRESIDENCY_CITY')).toBe(true);

      const propReasons = getV1UnsupportedReasons(makeNonGoaWillFixture({
        assets: [{
          id: 1,
          type: 'Property / Land',
          desc: 'Residential Flat, Andheri West, Mumbai',
          value: '5000000',
          details: { city: 'Mumbai', locality: 'Andheri West' },
          allocations: [{ beneficiaryId: 1, percentage: 100 }]
        }]
      }));
      expect(propReasons.some((r) => r.code === 'ERR_V1_UNSUPPORTED_PRESIDENCY_CITY')).toBe(true);
    });
  });
});
