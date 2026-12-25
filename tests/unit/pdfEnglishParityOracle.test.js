import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { generateEnglishWillPDFDynamic } from '../../js/services/pdfEnglish.js';
import { findUnsupportedCharacter } from '../../js/legal/winAnsiValidator.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';
  const testUid = 'usr_roi_test_001';
  const testWillId = 'will_roi_test_001';

  // Helper to create a valid server-verified Rest-of-India fixture
  const createStandardWillFixture = () => {
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: testWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    const snapshotHash = 'a'.repeat(64);
    authContext.claims.snapshotHash = snapshotHash;

    const parentsRoiEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: testWillId,
      documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
      documentRef: 'ROI-DOM-HYD-1975/089',
      issuingAuthority: 'Tehsildar Office of Hyderabad Urban',
      issueDate: '1975-01-15',
      verifiedParties: 'Parents Rajesh & Sunita Singhania',
      reviewerRole: 'ADVOCATE',
      enrollmentNumber: 'TS/456/1998',
      verifiedBy: 'Advocate V. K. Rao, Bar Council of Telangana',
      claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-ROI-HYD-1',
        evidenceId: 'ev-roi-hyd-1',
        statutoryFact: 'REST_OF_INDIA_DOMICILE',
        reviewerEnrollment: 'TS/456/1998'
      }
    });

    return {
      willId: testWillId,
      snapshotHash,
      authenticatedServerContext: authContext,
      personal: {
        fullName: 'Vikramaditya Singhania',
        gender: 'Male',
        fatherName: 'Rajesh Singhania',
        motherName: 'Sunita Singhania',
        dob: '1975-08-15',
        pob: 'Hyderabad, Telangana',
        religion: 'Hindu',
        addressLine1: 'Villa 14, Jubilee Hills',
        addressCity: 'Hyderabad',
        addressState: 'Telangana',
        addressPincode: '500033',
        govtIdType: 'Aadhaar',
        govtIdDigits: '8912',
        parentsRestOfIndiaEvidence: parentsRoiEvidence,
        authenticatedServerContext: authContext
      },
      executor: {
        name: 'Anand Vardhan',
        relation: 'Brother-in-law',
        fatherName: 'Shri Mohan Vardhan',
        age: 48,
        address: 'Plot 42, Road No 10, Banjara Hills, Hyderabad'
      },
      beneficiaries: [
        { id: 1, name: 'Sunita Singhania', relation: 'Spouse', idType: 'PAN Card', idDigits: '991A' },
        { id: 2, name: 'Aarav Singhania', relation: 'Son', idType: 'Aadhaar', idDigits: '1122' }
      ],
      residuary: {
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      },
      assets: [
        {
          id: 'asset-1',
          type: 'Immovable Property',
          desc: 'Residential Villa No. 14, Jubilee Hills, Hyderabad',
          value: '35000000',
          ownershipPercentage: 100,
          allocations: [{ beneficiaryId: 1, percentage: 100 }]
        },
        {
          id: 'asset-2',
          type: 'Bank Account / FD',
          desc: 'State Bank of India Fixed Deposit Account',
          details: { bankName: 'State Bank of India', accountNumber: '30998877661' },
          value: '5000000',
          ownershipPercentage: 100,
          allocations: [{ beneficiaryId: 2, percentage: 100 }]
        }
      ],
      witnesses: [
        { name: 'Dr. Ashok Mehta', fatherName: 'Shri Ramesh Mehta', age: 58, address: 'Road No 2, Banjara Hills' },
        { name: 'Suresh Nambiar', fatherName: 'Shri K. Nambiar', age: 52, address: 'High Court Road, Hyderabad' }
      ]
    };
  };

const BAD = '\u0921';
const make = () => { const w = createStandardWillFixture();
  w.trustees = { primaryName: 'Priya Rao', alternateName: 'Karthik Rao' };
  w.executor.alternateName = 'Ravi Kumar';
  w.debts = [{ creditorName: 'HDFC', amount: '1000', description: 'loan' }];
  w.witnesses = [{ name: 'W One', address: 'Pune' }, { name: 'W Two', address: 'Pune' }];
  return w; };
const clone = (w) => { const { authenticatedServerContext: c, ...r } = w;
  const x = JSON.parse(JSON.stringify(r)); x.authenticatedServerContext = c; x.personal.authenticatedServerContext = c; return x; };
const get = (o, p) => p.reduce((a, k) => a?.[k], o);
async function rejects(w) { try { await generateEnglishWillPDFDynamic(w); return false; }
  catch (e) { return String(e.code || e.message).includes('UNSUPPORTED_CHARACTER'); } }
it('independent oracle: whatever the English PDF rejects, the server check rejects', async () => {
  const base = make(); await generateEnglishWillPDFDynamic(clone(base));
  const leaves = [], containers = [[]];
  (function walk(v, p) { if (/authenticated|Evidence/.test(p.at(-1) || '')) return;
    if (typeof v === 'string') return leaves.push(p);
    if (v && typeof v === 'object') { if (!Array.isArray(v) && p.length) containers.push(p);
      for (const k of Object.keys(v)) walk(v[k], [...p, k]); } })(base, []);
  containers.push(['assets', '0', 'details']);
  const vocab = [...new Set([...readFileSync('js/services/pdfEnglish.js', 'utf8').matchAll(/(?:\?\.|\.)([a-zA-Z_]\w*)\b(?!\s*\()/g)].map(m => m[1]))];
  const missed = new Set(); let rejected = 0;
  const check = async (w, label) => { if (await rejects(w)) { rejected++;
    if (findUnsupportedCharacter(w, { normalize: false }).ok) missed.add(label.replace(/\.\d+\./g, '[].')); } };
  for (const p of leaves) { const w = clone(base); get(w, p.slice(0, -1))[p.at(-1)] += BAD; await check(w, p.join('.')); }
  for (const c of containers) for (const key of vocab) {
    if (get(base, c)?.[key] !== undefined) continue;
    const w = clone(base); let t = w;
    for (const k of c) { t[k] ??= {}; t = t[k]; }
    t[key] = 'Abc ' + BAD; await check(w, 'alias:' + [...c, key].join('.')); }
  expect(rejected).toBeGreaterThan(0);
  expect([...missed]).toEqual([]);
}, 200000);
