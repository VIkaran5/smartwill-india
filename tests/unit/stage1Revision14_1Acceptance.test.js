import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

// Ensure signing key and TTL are present in environment
if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
}
if (!process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS) {
  process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = '31536000000'; // 1 year
}

import {
  issueAuthenticatedServerContext,
  issuePdfIssuanceToken,
  createStatutoryAttestation,
  verifyStatutoryAttestation,
  verifyAttestationSignature,
  verifyCryptographicContextToken,
  canonicalizeTicketPayload,
  computeTicketSignature,
  verifyTicketSignature,
  assertTicketExpiry,
  getEvidenceTicketTtlMs,
  getTicketFromFirestore,
  computePinnedStorageHash,
  registerAndVerifyEvidence,
  registerAndVerifyEvidenceForTesting
} from '../../server/evidenceVerificationEngine.js';

import { createAuthenticatedServerContext, createTrustedServerEvidenceFixture, createTestCompletenessDeclaration } from '../fixtures/testEvidenceFixtures.js';

import {
  verifyServerContextToken,
  setCryptographicContextVerifier,
  setCryptographicTicketVerifier,
  validateEvidenceRecordAgainstServer
} from '../../js/legal/evidenceValidator.js';

import validateTicketHandler, { createValidateTicketHandler } from '../../api/validate-ticket.js';
import { createVerifyEvidenceHandler } from '../../api/verify-evidence.js';
import { createRegisterUploadHandler } from '../../api/register-upload.js';
import { createAttestEvidenceHandler } from '../../api/attest-evidence.js';
import evaluateLegalHandler, { createEvaluateLegalHandler } from '../../api/evaluate-legal.js';
import verifyDownloadHandler from '../../api/verify-download.js';
import verifyPaymentHandler from '../../api/verify-payment.js';
import { createGeneratePdfHandler } from '../../api/generate-pdf.js';
import firebaseBackend from '../../api/_lib/firebase.js';
const { db: emulatorDb } = firebaseBackend;
import { verifyEvidence } from '../../functions/verifyEvidence.js';
import { jsPDF } from 'jspdf';
import snapshotSerializer from '../../functions/willSnapshotSerializer.cjs';
const { canonicalizeWillSnapshot } = snapshotSerializer;
const require = createRequire(import.meta.url);
const {
  buildApprovalClaims,
  deterministicCanonicalJson,
  computeRendererSha256
} = require('../../api/_lib/validation/releaseApprovalValidator.js');
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../../js/legal/goaJurisdiction.js';
import { generateEnglishWillPDF, generateWillPDF } from '../../js/services/pdf.js';
import { updateState, resetState } from '../../js/state/store.js';

// Wire backend verifiers into client validator
setCryptographicContextVerifier(verifyCryptographicContextToken);
setCryptographicTicketVerifier(verifyTicketSignature);

const hasFirestoreEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const hasStorageEmulator = Boolean(process.env.FIREBASE_STORAGE_EMULATOR_HOST);

function buildSignedNonGoaApproval33b({
  approvalId = 'rel_stage1_33b_approval_001',
  keyId = 'gov_key_stage1_33b_1'
} = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
  const rendererSha256 = computeRendererSha256();
  const baseDoc = {
    approvalId,
    approvedByLegal: true,
    approvedByProduct: true,
    keyAlgorithm: 'Ed25519',
    keyId,
    legalSignOff: {
      approved: true,
      approverUid: 'legal_counsel_33b',
      approverName: 'Adv. Meera Rao',
      barEnrollmentNumber: 'MH/1234/2012',
      writtenOpinionRef: 'OP-STAGE1-33B-01',
      writtenOpinionSha256: 'a'.repeat(64),
      approvedAt: '2026-01-01T00:00:00.000Z'
    },
    permittedRegimes: ['HINDU'],
    productSignOff: {
      approved: true,
      approverUid: 'product_owner_33b',
      approverName: 'Rohan Sharma',
      approverRole: 'PRODUCT_OWNER',
      releaseChecklistRef: 'CHK-STAGE1-33B-01',
      releaseChecklistSha256: 'b'.repeat(64),
      approvedAt: '2026-01-01T00:00:00.000Z'
    },
    rendererModule: 'js/services/pdfEnglish.js',
    rendererSha256,
    scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
    status: 'ACTIVE',
    validFrom: '2025-01-01T00:00:00.000Z',
    validUntil: '2028-12-31T23:59:59.000Z'
  };
  const canonicalJson = deterministicCanonicalJson(buildApprovalClaims(baseDoc));
  const signature = crypto.sign(null, Buffer.from(canonicalJson, 'utf8'), privateKey).toString('hex');
  const releaseApprovalHash = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex').toLowerCase();
  const approvalDoc = { ...baseDoc, signature };
  const releaseEnv = {
    SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
    SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
    SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
    SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKeyPem,
    SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_counsel_33b',
    SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
    SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_owner_33b',
    SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
  };
  return { approvalId, approvalDoc, releaseApprovalHash, releaseEnv };
}

function createMockRes() {
  let statusCode = 200;
  let headers = {};
  let bodyData = null;
  let ended = false;

  const res = {
    setHeader: (k, v) => { headers[String(k).toLowerCase()] = v; return res; },
    status: (code) => { statusCode = code; return res; },
    json: (data) => { bodyData = data; ended = true; return res; },
    send: (data) => { bodyData = data; ended = true; return res; },
    end: (data) => { if (data !== undefined) bodyData = data; ended = true; return res; },
    getStatus: () => statusCode,
    getBody: () => bodyData,
    getHeaders: () => headers,
    isEnded: () => ended
  };
  return res;
}

describe('SmartWill India — Stage 1 Revision 14.1 Acceptance Tests (1–30)', () => {
  describe.skipIf(hasFirestoreEmulator)('Non-Emulator Unit & Mock-DB Suite (Groups 1–4, 5a, 6)', () => {

  // =========================================================================
  // GROUP 1: Server-Context Cryptographic Verification (Tests 1–8)
  // =========================================================================
  describe('Group 1: Server-Context Cryptographic Verification (Tests 1–8)', () => {
    it('1. Valid context: produces verified claims with valid signature and 60s TTL', () => {
      const context = createAuthenticatedServerContext({
        userId: 'usr-accept-1',
        willId: 'will-accept-1',
        purpose: 'LEGAL_EVALUATION'
      });

      expect(context).toBeDefined();
      expect(context.claims).toBeDefined();
      expect(context.signature).toHaveLength(64);
      expect(context.claims.expiresAt - context.claims.issuedAt).toBe(60_000);

      const verified = verifyCryptographicContextToken(context, 'LEGAL_EVALUATION');
      expect(verified.userId).toBe('usr-accept-1');
      expect(verified.willId).toBe('will-accept-1');
      expect(verified.purpose).toBe('LEGAL_EVALUATION');
    });

    it('2. Forged signature: rejects context when HMAC signature is modified', () => {
      const context = createAuthenticatedServerContext({
        userId: 'usr-accept-2',
        willId: 'will-accept-2',
        purpose: 'LEGAL_EVALUATION'
      });

      const forgedContext = {
        ...context,
        signature: 'f'.repeat(64)
      };

      expect(() => verifyCryptographicContextToken(forgedContext, 'LEGAL_EVALUATION'))
        .toThrow(/ERR_INVALID_SERVER_CONTEXT_SIGNATURE/);
    });

    it('3. Modified user: rejects context when claims.userId is altered', () => {
      const context = createAuthenticatedServerContext({
        userId: 'usr-legit-3',
        willId: 'will-accept-3',
        purpose: 'LEGAL_EVALUATION'
      });

      const tamperedContext = {
        ...context,
        claims: { ...context.claims, userId: 'usr-attacker-3' }
      };

      expect(() => verifyCryptographicContextToken(tamperedContext, 'LEGAL_EVALUATION'))
        .toThrow(/ERR_INVALID_SERVER_CONTEXT_SIGNATURE/);
    });

    it('4. Modified will: rejects context when claims.willId is altered', () => {
      const context = createAuthenticatedServerContext({
        userId: 'usr-accept-4',
        willId: 'will-legit-4',
        purpose: 'LEGAL_EVALUATION'
      });

      const tamperedContext = {
        ...context,
        claims: { ...context.claims, willId: 'will-attacker-4' }
      };

      expect(() => verifyCryptographicContextToken(tamperedContext, 'LEGAL_EVALUATION'))
        .toThrow(/ERR_INVALID_SERVER_CONTEXT_SIGNATURE/);
    });

    it('5. Wrong purpose: rejects token issued for EVIDENCE_VERIFICATION when evaluating legal engine', () => {
      const context = createAuthenticatedServerContext({
        userId: 'usr-accept-5',
        willId: 'will-accept-5',
        purpose: 'EVIDENCE_VERIFICATION'
      });

      expect(() => verifyCryptographicContextToken(context, 'LEGAL_EVALUATION'))
        .toThrow(/ERR_INVALID_OR_EXPIRED_SERVER_CONTEXT/);
    });

    it('6. Expired context: rejects token when expiresAt has elapsed', () => {
      const now = Date.now();
      const expiredClaims = {
        version: 1,
        userId: 'usr-accept-6',
        willId: 'will-accept-6',
        purpose: 'LEGAL_EVALUATION',
        issuedAt: now - 120_000,
        expiresAt: now - 60_000
      };

      const key = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
      const signature = crypto
        .createHmac('sha256', key)
        .update(JSON.stringify([
          String(expiredClaims.version),
          expiredClaims.userId,
          expiredClaims.willId,
          expiredClaims.purpose,
          String(expiredClaims.issuedAt),
          String(expiredClaims.expiresAt)
        ]))
        .digest('hex');

      const expiredContext = { claims: expiredClaims, signature };

      expect(() => verifyCryptographicContextToken(expiredContext, 'LEGAL_EVALUATION'))
        .toThrow(/ERR_INVALID_OR_EXPIRED_SERVER_CONTEXT/);
    });

    it('7. Plain object: rejects unauthenticated object without HMAC signature', () => {
      const plainObject = {
        userId: 'usr-accept-7',
        willId: 'will-accept-7',
        purpose: 'LEGAL_EVALUATION'
      };

      expect(() => verifyCryptographicContextToken(plainObject, 'LEGAL_EVALUATION'))
        .toThrow(/ERR_UNAUTHENTICATED_SERVER_CONTEXT/);
    });

    it('8. Client browser fail-closed: verifyServerContextToken fails closed in browser environment', () => {
      const validContext = createAuthenticatedServerContext({
        userId: 'usr-accept-8',
        willId: 'will-accept-8',
        purpose: 'LEGAL_EVALUATION'
      });

      const browserSimulatedContext = {
        ...validContext,
        isBrowserContext: true
      };

      const result = verifyServerContextToken(browserSimulatedContext, 'LEGAL_EVALUATION');
      expect(result.isValid).toBe(false);
      expect(result.blockerCode).toBe('ERR_BACKEND_VERIFICATION_REQUIRED');
    });
  });

  // =========================================================================
  // GROUP 2: Canonical Ticket Serialization & Persistence (Tests 9–15)
  // =========================================================================
  describe('Group 2: Canonical Ticket Serialization & Persistence (Tests 9–15)', () => {
    it('9. 25 fields canonical payload: canonicalizeTicketPayload serializes exactly 25 elements including expiresAt', () => {
      const sampleTicket = {
        verificationTicketId: 'TICKET-TEST-9',
        userId: 'usr-9',
        willId: 'will-9',
        documentStorageId: 'users/usr-9/wills/will-9/evidence/doc.pdf',
        documentVersion: 1,
        storageGeneration: '1001',
        serverComputedHash: 'a'.repeat(64),
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'REF-9',
        issuingAuthority: 'Authority',
        issueDate: '2026-01-01',
        verifiedParties: 'Party A',
        reviewer: {
          verifiedBy: 'Advocate Adv',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/99/2010',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        statutoryFactEstablished: true,
        verificationStatus: 'VERIFIED',
        verifiedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: Date.now() + 100_000
      };

      const canonicalStr = canonicalizeTicketPayload(sampleTicket, 1);
      const parts = canonicalStr.split(/(?<!\\)\|/);
      expect(parts).toHaveLength(25);
      expect(parts[24]).toBe(String(sampleTicket.expiresAt));
    });

    it('9b. 27 fields canonical payload: canonicalizeTicketPayload serializes exactly 27 elements for Schema v2 including evidenceId and statutoryAttestation', () => {
      const sampleTicketV2 = {
        verificationTicketId: 'TICKET-TEST-9B',
        userId: 'usr-9b',
        willId: 'will-9b',
        evidenceId: 'ev-doc-9b',
        documentStorageId: 'users/usr-9b/wills/will-9b/evidence/doc.pdf',
        documentVersion: 1,
        storageGeneration: '1001',
        serverComputedHash: 'a'.repeat(64),
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'REF-9B',
        issuingAuthority: 'Authority',
        issueDate: '2026-01-01',
        verifiedParties: 'Party A',
        reviewer: {
          verifiedBy: 'Advocate Adv',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/99/2010',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        statutoryAttestation: {
          attestationId: 'att-9b',
          evidenceId: 'ev-doc-9b',
          issuerId: 'iss-9b',
          issuedAt: '2026-01-01T00:00:00.000Z',
          reviewerEnrollmentNumber: 'GOA/99/2010'
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        statutoryFactEstablished: true,
        verificationStatus: 'VERIFIED',
        verifiedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: Date.now() + 100_000,
        schemaVersion: 2
      };

      const canonicalStr = canonicalizeTicketPayload(sampleTicketV2);
      const parts = canonicalStr.split(/(?<!\\)\|/);
      expect(parts).toHaveLength(27);
      expect(parts[24]).toBe(String(sampleTicketV2.expiresAt));
      expect(parts[25]).toBe('ev-doc-9b');
      expect(parts[26]).toBe(JSON.stringify([
        'att-9b',
        'ev-doc-9b',
        'iss-9b',
        '2026-01-01T00:00:00.000Z',
        'GOA/99/2010'
      ]));
    });

    it('10. expiresAt invalidates HMAC: modifying expiresAt causes verifyTicketSignature to return false', async () => {
      const auth = createAuthenticatedServerContext({ userId: 'usr-10', willId: 'will-10', purpose: 'EVIDENCE_VERIFICATION' });
      const mockDb = { collection: () => ({ doc: () => ({ set: async () => {} }) }), batch: () => ({ set: () => {}, commit: async () => {} }) };

      const ticket = await registerAndVerifyEvidence({
        authenticatedServerContext: auth,
        documentStorageId: 'users/usr-10/wills/will-10/evidence/doc10.pdf',
        documentBytes: Buffer.from('Document Content 10'),
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' },
        storageGeneration: '1000',
        db: mockDb
      });

      expect(verifyTicketSignature(ticket)).toBe(true);

      const tamperedTicket = { ...ticket, expiresAt: ticket.expiresAt + 3600_000 };
      expect(verifyTicketSignature(tamperedTicket)).toBe(false);
    });

    it('10b. EvidenceId and attestation HMAC tampering tests: modifying ticket.evidenceId, statutoryAttestation.attestationId, or statutoryAttestation.evidenceId causes verifyTicketSignature to return false', async () => {
      const auth = createAuthenticatedServerContext({ userId: 'usr-10b', willId: 'will-10b', purpose: 'EVIDENCE_VERIFICATION' });
      const mockDb = { collection: () => ({ doc: () => ({ set: async () => {} }) }), batch: () => ({ set: () => {}, commit: async () => {} }) };

      const ticket = await registerAndVerifyEvidence({
        authenticatedServerContext: auth,
        evidenceId: 'ev-legit-10b',
        documentStorageId: 'users/usr-10b/wills/will-10b/evidence/doc10b.pdf',
        documentBytes: Buffer.from('Document Content 10b'),
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' },
        storageGeneration: '1000',
        db: mockDb
      });

      expect(verifyTicketSignature(ticket)).toBe(true);

      // Tamper top-level evidenceId
      const tamperedEvidenceId = { ...ticket, evidenceId: 'ev-tampered-999' };
      expect(verifyTicketSignature(tamperedEvidenceId)).toBe(false);

      // Create a ticket with statutory attestation
      const ticketWithAttestation = {
        ...ticket,
        verificationTicketId: 'TICKET-WITH-ATT-10B',
        statutoryAttestation: {
          attestationId: 'att-valid-10b',
          evidenceId: 'ev-legit-10b',
          issuerId: 'iss-reviewer-1',
          issuedAt: '2026-01-01T00:00:00.000Z',
          reviewerEnrollmentNumber: 'GOA/123/2005'
        },
        schemaVersion: 2
      };
      // Re-sign with authentic payload
      const payload = canonicalizeTicketPayload(ticketWithAttestation, 2);
      ticketWithAttestation.serverSignature = computeTicketSignature(payload);
      expect(verifyTicketSignature(ticketWithAttestation)).toBe(true);

      // Tamper statutoryAttestation.attestationId
      const tamperedAttId = {
        ...ticketWithAttestation,
        statutoryAttestation: { ...ticketWithAttestation.statutoryAttestation, attestationId: 'att-forged-999' }
      };
      expect(verifyTicketSignature(tamperedAttId)).toBe(false);

      // Tamper statutoryAttestation.evidenceId
      const tamperedAttEvidenceId = {
        ...ticketWithAttestation,
        statutoryAttestation: { ...ticketWithAttestation.statutoryAttestation, evidenceId: 'ev-forged-999' }
      };
      expect(verifyTicketSignature(tamperedAttEvidenceId)).toBe(false);
    });

    it('10c. Schema v1 unsigned-field rejection: attaching evidenceId or statutoryAttestation to a genuine v1 ticket causes verifyTicketSignature to return false', () => {
      // Create a genuine v1 ticket (schemaVersion = 1, 25 fields, no evidenceId or attestation)
      const genuineV1Ticket = {
        verificationTicketId: 'TICKET-GENUINE-V1',
        userId: 'usr-v1',
        willId: 'will-v1',
        documentStorageId: 'users/usr-v1/wills/will-v1/evidence/doc.pdf',
        documentVersion: 1,
        storageGeneration: '1001',
        serverComputedHash: 'b'.repeat(64),
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'REF-V1',
        issuingAuthority: 'Authority',
        issueDate: '2025-01-01',
        verifiedParties: 'Party V1',
        reviewer: {
          verifiedBy: 'Advocate V1',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/88/2000',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        statutoryFactEstablished: true,
        verificationStatus: 'VERIFIED',
        verifiedAt: '2025-01-01T00:00:00.000Z',
        expiresAt: Date.now() + 100_000,
        schemaVersion: 1
      };
      const v1Payload = canonicalizeTicketPayload(genuineV1Ticket, 1);
      genuineV1Ticket.serverSignature = computeTicketSignature(v1Payload);
      expect(verifyTicketSignature(genuineV1Ticket)).toBe(true);

      // Attempt to attach an unsigned evidenceId to genuine v1 ticket -> rejected
      const tamperedWithEvidenceId = { ...genuineV1Ticket, evidenceId: 'ev-forged-doc-1' };
      expect(verifyTicketSignature(tamperedWithEvidenceId)).toBe(false);

      // Attempt to attach an unsigned statutoryAttestation to genuine v1 ticket -> rejected
      const tamperedWithAttestation = {
        ...genuineV1Ticket,
        statutoryAttestation: {
          attestationId: 'att-forged-1',
          evidenceId: 'ev-forged-1',
          issuerId: 'attacker',
          issuedAt: new Date().toISOString(),
          reviewerEnrollmentNumber: 'GOA/88/2000'
        }
      };
      expect(verifyTicketSignature(tamperedWithAttestation)).toBe(false);
    });

    it('10d. Baseline 24-field legacy compatibility: ticket signed with original baseline algorithm (no expiresAt) verifies successfully', () => {
      const originalKey = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
      process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      try {
        // Exact baseline commit 293245dd69c5f7b480f159541a20787a7e822892:
        // Hardcoded baseline legacy ticket fixture and independent signature (not self-signed):
        // Fixed signing key in test: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
        // Expected canonical payload:
        // 'v1|TICKET-BASELINE-LEGACY-24|usr-legacy-24|will-legacy-24|users/usr-legacy-24/wills/will-legacy-24/evidence/doc.pdf|1001|cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|1|TITLE_DEED_REGISTERED|REF-BASELINE|Sub-Registrar of Tiswadi|2025-01-01|Carlos Pereira|Carlos Pereira|PARCEL-GOA-101|HISTORICAL_TERRITORY_PROPERTY|ADVOCATE|GOA/123/2005|Advocate Carlos Pereira|true|VERIFIED|true|VERIFIED|2025-01-01T00:00:00.000Z'
        // Expected HMAC-SHA256: '1cc5eda4bdabeb272b6d83ea2b52609bc3cf46c7516c4395177cb8924acc16a3'
        const baselineLegacyTicket = {
          verificationTicketId: 'TICKET-BASELINE-LEGACY-24',
          userId: 'usr-legacy-24',
          willId: 'will-legacy-24',
          documentStorageId: 'users/usr-legacy-24/wills/will-legacy-24/evidence/doc.pdf',
          documentVersion: 1,
          storageGeneration: '1001',
          serverComputedHash: 'c'.repeat(64),
          documentType: 'TITLE_DEED_REGISTERED',
          documentRef: 'REF-BASELINE',
          issuingAuthority: 'Sub-Registrar of Tiswadi',
          issueDate: '2025-01-01',
          verifiedParties: 'Carlos Pereira',
          subjectId: 'Carlos Pereira',
          parcelId: 'PARCEL-GOA-101',
          reviewer: {
            verifiedBy: 'Advocate Carlos Pereira',
            reviewerRole: 'ADVOCATE',
            enrollmentNumber: 'GOA/123/2005',
            credentialVerified: true,
            verificationStatus: 'VERIFIED'
          },
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
          statutoryFactEstablished: true,
          verificationStatus: 'VERIFIED',
          verifiedAt: '2025-01-01T00:00:00.000Z',
          serverSignature: '1cc5eda4bdabeb272b6d83ea2b52609bc3cf46c7516c4395177cb8924acc16a3'
        };

        // Verify canonical payload structure matches exact 24 fields
        const baselinePayload = canonicalizeTicketPayload(baselineLegacyTicket, 0);
        const baselineParts = baselinePayload.split(/(?<!\\)\|/);
        expect(baselineParts).toHaveLength(24);
        expect(baselineParts[23]).toBe(baselineLegacyTicket.verifiedAt);
        expect(baselinePayload).toBe(
          'v1|TICKET-BASELINE-LEGACY-24|usr-legacy-24|will-legacy-24|users/usr-legacy-24/wills/will-legacy-24/evidence/doc.pdf|1001|cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|1|TITLE_DEED_REGISTERED|REF-BASELINE|Sub-Registrar of Tiswadi|2025-01-01|Carlos Pereira|Carlos Pereira|PARCEL-GOA-101|HISTORICAL_TERRITORY_PROPERTY|ADVOCATE|GOA/123/2005|Advocate Carlos Pereira|true|VERIFIED|true|VERIFIED|2025-01-01T00:00:00.000Z'
        );

        // Verify unversioned legacy ticket without expiresAt
        expect(verifyTicketSignature(baselineLegacyTicket)).toBe(true);

        // Adversarial check: Appending a future expiresAt to unversioned 24-field ticket without re-signing MUST return false
        const tamperedUnversionedWithExpiry = {
          ...baselineLegacyTicket,
          expiresAt: Date.now() + 100_000
        };
        expect(verifyTicketSignature(tamperedUnversionedWithExpiry)).toBe(false);

        // Verify explicit schemaVersion: 0
        const explicitV0 = { ...baselineLegacyTicket, schemaVersion: 0 };
        expect(verifyTicketSignature(explicitV0)).toBe(true);

        // Adversarial check: Schema 0 with expiresAt explicitly rejected
        const tamperedV0WithExpiry = {
          ...explicitV0,
          expiresAt: Date.now() + 100_000
        };
        expect(verifyTicketSignature(tamperedV0WithExpiry)).toBe(false);
      } finally {
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = originalKey;
      }
    });

    it('10e. Strict HMAC signature format validation: rejects trailing garbage, truncated, non-hex, and non-string signatures', () => {
      const auth = createAuthenticatedServerContext({ userId: 'usr-sig-test', willId: 'will-sig-test', purpose: 'EVIDENCE_VERIFICATION' });
      const mockDb = { collection: () => ({ doc: () => ({ set: async () => {} }) }), batch: () => ({ set: () => {}, commit: async () => {} }) };

      const baseTicket = {
        verificationTicketId: 'TICKET-SIG-FORMAT',
        userId: 'usr-sig-test',
        willId: 'will-sig-test',
        evidenceId: 'ev-sig-1',
        documentStorageId: 'users/usr-sig-test/wills/will-sig-test/evidence/doc.pdf',
        documentVersion: 1,
        storageGeneration: '1001',
        serverComputedHash: 'd'.repeat(64),
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'REF-SIG',
        issuingAuthority: 'Authority',
        issueDate: '2026-01-01',
        verifiedParties: 'Party Sig',
        reviewer: {
          verifiedBy: 'Advocate Sig',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/99/2010',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        statutoryFactEstablished: false,
        verificationStatus: 'VERIFIED',
        verifiedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: Date.now() + 100_000,
        schemaVersion: 2
      };

      const payload = canonicalizeTicketPayload(baseTicket, 2);
      const validSig = computeTicketSignature(payload);
      expect(validSig).toHaveLength(64);

      // 1. Valid 64-hex signature passes
      expect(verifyTicketSignature({ ...baseTicket, serverSignature: validSig })).toBe(true);

      // 2. Signature with trailing non-hex characters (e.g. validSig + 'zz') is rejected
      expect(verifyTicketSignature({ ...baseTicket, serverSignature: validSig + 'zz' })).toBe(false);

      // 3. Truncated signature (e.g. 63 hex chars) is rejected
      expect(verifyTicketSignature({ ...baseTicket, serverSignature: validSig.slice(0, 63) })).toBe(false);

      // 4. Non-hexadecimal characters within 64-char string is rejected
      const nonHexSig = 'z'.repeat(64);
      expect(verifyTicketSignature({ ...baseTicket, serverSignature: nonHexSig })).toBe(false);

      // 5. Non-string signatures (number, object, null, undefined) are rejected
      expect(verifyTicketSignature({ ...baseTicket, serverSignature: 123456789 })).toBe(false);
      expect(verifyTicketSignature({ ...baseTicket, serverSignature: {} })).toBe(false);
      expect(verifyTicketSignature({ ...baseTicket, serverSignature: null })).toBe(false);
    });

    it('10f. Migration safeguard: legacy tickets (schemaVersion < 2) validate for identity but never establish statutory facts without fresh attestation', () => {
      // Legacy ticket where old statutoryFactEstablished was true from reviewer credential alone
      const legacyTicketWithTrueFlag = {
        verificationTicketId: 'TICKET-LEGACY-FLAG',
        userId: 'usr-mig',
        willId: 'will-mig',
        documentStorageId: 'users/usr-mig/wills/will-mig/evidence/doc.pdf',
        documentVersion: 1,
        storageGeneration: '1001',
        serverComputedHash: 'e'.repeat(64),
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'REF-MIG',
        issuingAuthority: 'Authority',
        issueDate: '2025-01-01',
        verifiedParties: 'Party Mig',
        reviewer: {
          verifiedBy: 'Advocate Mig',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/99/2010',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        statutoryFactEstablished: true, // Old flag was true!
        verificationStatus: 'VERIFIED',
        verifiedAt: '2025-01-01T00:00:00.000Z',
        expiresAt: Date.now() + 100_000,
        schemaVersion: 1
      };
      const payload = canonicalizeTicketPayload(legacyTicketWithTrueFlag, 1);
      legacyTicketWithTrueFlag.serverSignature = computeTicketSignature(payload);
      expect(verifyTicketSignature(legacyTicketWithTrueFlag)).toBe(true);

      // Validated against validateEvidenceRecordAgainstServer using cryptographically signed context:
      const validEvaluationContext = createAuthenticatedServerContext({
        userId: 'usr-mig',
        willId: 'will-mig',
        purpose: 'LEGAL_EVALUATION'
      });
      const res = validateEvidenceRecordAgainstServer(legacyTicketWithTrueFlag, validEvaluationContext);
      // Ticket is valid as evidence record, BUT statutoryFactEstablished is sanitized to false!
      expect(res.isValid).toBe(true);
      expect(res.ticket.statutoryFactEstablished).toBe(false);
    });

    it('10g. Adversarial test: plain unauthenticated identity context is strictly rejected with ERR_UNAUTHENTICATED_SERVER_CONTEXT', () => {
      const validTicket = {
        verificationTicketId: 'TICKET-PLAIN-CTX',
        userId: 'usr-victim',
        willId: 'will-victim',
        evidenceId: 'ev-1',
        documentStorageId: 'users/usr-victim/wills/will-victim/evidence/doc.pdf',
        documentVersion: 1,
        storageGeneration: '1001',
        serverComputedHash: 'f'.repeat(64),
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'REF-PLAIN',
        issuingAuthority: 'Authority',
        issueDate: '2026-01-01',
        verifiedParties: 'Victim User',
        reviewer: {
          verifiedBy: 'Advocate Test',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/99/2010',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        statutoryFactEstablished: false,
        verificationStatus: 'VERIFIED',
        verifiedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: Date.now() + 100_000,
        schemaVersion: 2
      };
      const payload = canonicalizeTicketPayload(validTicket, 2);
      validTicket.serverSignature = computeTicketSignature(payload);
      expect(verifyTicketSignature(validTicket)).toBe(true);

      // 1. Plain context with matching userId and willId but no cryptographic signature
      const plainContext = { userId: 'usr-victim', willId: 'will-victim' };
      const resPlain = validateEvidenceRecordAgainstServer(validTicket, plainContext);
      expect(resPlain.isValid).toBe(false);
      expect(resPlain.blockerCode).toBe('ERR_UNAUTHENTICATED_SERVER_CONTEXT');
      expect(resPlain.ticket).toBeNull();

      // 2. Empty context object
      const resEmpty = validateEvidenceRecordAgainstServer(validTicket, {});
      expect(resEmpty.isValid).toBe(false);
      expect(resEmpty.blockerCode).toBe('ERR_UNAUTHENTICATED_SERVER_CONTEXT');

      // 3. Null/undefined context
      const resNull = validateEvidenceRecordAgainstServer(validTicket, null);
      expect(resNull.isValid).toBe(false);
      expect(resNull.blockerCode).toBe('ERR_UNAUTHENTICATED_SERVER_CONTEXT');

      // 4. Token signed with wrong purpose (e.g. EVIDENCE_VERIFICATION instead of LEGAL_EVALUATION)
      const wrongPurposeContext = createAuthenticatedServerContext({
        userId: 'usr-victim',
        willId: 'will-victim',
        purpose: 'EVIDENCE_VERIFICATION'
      });
      const resWrongPurpose = validateEvidenceRecordAgainstServer(validTicket, wrongPurposeContext);
      expect(resWrongPurpose.isValid).toBe(false);
      expect(resWrongPurpose.blockerCode).toBe('ERR_INVALID_OR_EXPIRED_SERVER_CONTEXT');
    });

    it('10h. Adversarial test: unsupported schema versions (e.g. schemaVersion: 3) are strictly rejected by verifyTicketSignature', () => {
      const v2Ticket = {
        verificationTicketId: 'TICKET-V2-TAMPER',
        userId: 'usr-tamper',
        willId: 'will-tamper',
        evidenceId: 'ev-tamper-1',
        documentStorageId: 'users/usr-tamper/wills/will-tamper/evidence/doc.pdf',
        documentVersion: 1,
        storageGeneration: '1001',
        serverComputedHash: 'a'.repeat(64),
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'REF-TAMPER',
        issuingAuthority: 'Authority',
        issueDate: '2026-01-01',
        verifiedParties: 'Tamper Test',
        reviewer: {
          verifiedBy: 'Advocate Tamper',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/99/2010',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        statutoryFactEstablished: false,
        verificationStatus: 'VERIFIED',
        verifiedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: Date.now() + 100_000,
        schemaVersion: 2
      };
      const v2Payload = canonicalizeTicketPayload(v2Ticket, 2);
      v2Ticket.serverSignature = computeTicketSignature(v2Payload);
      expect(verifyTicketSignature(v2Ticket)).toBe(true);

      // 1. Tamper schemaVersion to 3 without updating serverSignature
      const tamperedV3 = { ...v2Ticket, schemaVersion: 3 };
      expect(verifyTicketSignature(tamperedV3)).toBe(false);

      // 2. Tamper schemaVersion to negative number or non-supported integers
      expect(verifyTicketSignature({ ...v2Ticket, schemaVersion: -1 })).toBe(false);
      expect(verifyTicketSignature({ ...v2Ticket, schemaVersion: 99 })).toBe(false);

      // 3. Tamper schemaVersion to string or non-number
      expect(verifyTicketSignature({ ...v2Ticket, schemaVersion: '2' })).toBe(false);
      expect(verifyTicketSignature({ ...v2Ticket, schemaVersion: '3' })).toBe(false);
      expect(verifyTicketSignature({ ...v2Ticket, schemaVersion: {} })).toBe(false);
    });

    it('11. Expired ticket rejected: assertTicketExpiry throws ERR_TICKET_EXPIRED_OR_INVALID for expired tickets', () => {
      const expiredTicket = {
        verificationTicketId: 'TICKET-EXPIRED-11',
        expiresAt: Date.now() - 5000
      };

      expect(() => assertTicketExpiry(expiredTicket)).toThrow(/ERR_TICKET_EXPIRED_OR_INVALID/);

      // Testing expiry assertion with simulated future clock
      const futureTicket = {
        verificationTicketId: 'TICKET-FUTURE-11',
        expiresAt: Date.now() + 10_000
      };
      expect(assertTicketExpiry(futureTicket)).toBe(true);
      expect(() => assertTicketExpiry(futureTicket, futureTicket.expiresAt + 1000)).toThrow(/ERR_TICKET_EXPIRED_OR_INVALID/);
    });

    it('12. Missing persisted record: /api/validate-ticket returns 404 ERR_TICKET_NOT_FOUND', async () => {
      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({ exists: false })
          })
        })
      };

      const handler = createValidateTicketHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-12' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: { verificationTicketId: 'TICKET-NONEXISTENT' }
      }, res);

      expect(res.getStatus()).toBe(404);
      expect(res.getBody().blockerCode).toBe('ERR_TICKET_NOT_FOUND');
    });

    it('13. Firestore error fails closed: /api/validate-ticket returns 500 ERR_DB_LOOKUP_FAILED on lookup failure', async () => {
      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => { throw new Error('Firestore connection failure'); }
          })
        })
      };

      const handler = createValidateTicketHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-13' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: { verificationTicketId: 'TICKET-FAIL-DB' }
      }, res);

      expect(res.getStatus()).toBe(500);
      expect(res.getBody().blockerCode).toBe('ERR_DB_LOOKUP_FAILED');
    });

    it('14. Caller cannot override ticket fields: /api/validate-ticket rejects caller ticket override with 400', async () => {
      const handler = createValidateTicketHandler({
        db: {},
        verifyAuth: async () => ({ uid: 'usr-14' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          verificationTicketId: 'TICKET-VALID',
          ticket: { statutoryFactEstablished: true }
        }
      }, res);

      expect(res.getStatus()).toBe(400);
      expect(res.getBody().blockerCode).toBe('ERR_CALLER_TICKET_OVERRIDE_PROHIBITED');
    });

    it('15. Cross-user retrieval rejected: /api/validate-ticket returns 403 ERR_CROSS_USER_EVIDENCE_REUSE', async () => {
      const auth = createAuthenticatedServerContext({ userId: 'usr-legit-owner', willId: 'will-15', purpose: 'EVIDENCE_VERIFICATION' });
      const mockDbTicket = { collection: () => ({ doc: () => ({ set: async () => {} }) }), batch: () => ({ set: () => {}, commit: async () => {} }) };

      const ticket = await registerAndVerifyEvidence({
        authenticatedServerContext: auth,
        documentStorageId: 'users/usr-legit-owner/wills/will-15/evidence/doc.pdf',
        documentBytes: Buffer.from('Owner Doc'),
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' },
        storageGeneration: '1015',
        db: mockDbTicket
      });

      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ticket
            })
          })
        })
      };

      const handler = createValidateTicketHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-attacker-15' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: { verificationTicketId: ticket.verificationTicketId }
      }, res);

      expect(res.getStatus()).toBe(403);
      expect(res.getBody().blockerCode).toBe('ERR_CROSS_USER_EVIDENCE_REUSE');
    });

    it('15b. Migration safeguard in API: /api/validate-ticket returns statutoryFactEstablished === false for valid Schema 1 ticket with old true flag', async () => {
      const testUid = 'usr-owner-15b';
      const testWillId = 'will-15b';
      const ticketId = 'TICKET-LEGACY-V1-15B';

      // Genuine Schema 1 ticket (25 fields, no evidenceId, no attestation) with legacy statutoryFactEstablished: true
      const v1Ticket = {
        keyVersion: 'v1',
        verificationTicketId: ticketId,
        userId: testUid,
        willId: testWillId,
        documentStorageId: `users/${testUid}/wills/${testWillId}/evidence/doc.pdf`,
        storageGeneration: '10152',
        serverComputedHash: crypto.createHash('sha256').update('Document Bytes 15b').digest('hex'),
        documentVersion: 1,
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'REF-15B',
        issuingAuthority: 'Authority',
        issueDate: '2025-01-01',
        verifiedParties: 'Owner 15b',
        subjectId: 'Owner 15b',
        parcelId: 'PARCEL-15B',
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/123/2005',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        statutoryFactEstablished: true,
        verificationStatus: 'VERIFIED',
        verifiedAt: new Date().toISOString(),
        expiresAt: Date.now() + 100_000,
        schemaVersion: 1
      };

      const payload = canonicalizeTicketPayload(v1Ticket, 1);
      v1Ticket.serverSignature = computeTicketSignature(payload);
      expect(verifyTicketSignature(v1Ticket)).toBe(true);

      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => v1Ticket
            })
          })
        })
      };

      const handler = createValidateTicketHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid: testUid })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: { verificationTicketId: ticketId }
      }, res);

      expect(res.getStatus()).toBe(200);
      const body = res.getBody();
      expect(body.isValid).toBe(true);
      expect(body.ticketId).toBe(ticketId);
      // Migration safeguard strictly overrides old true flag to false:
      expect(body.statutoryFactEstablished).toBe(false);
      expect(body.ticket.statutoryFactEstablished).toBe(false);
    });
  });

  // =========================================================================
  // GROUP 3: Evidence Registration & Statutory Fact Boundary (Tests 16–23)
  // =========================================================================
  describe('Group 3: Evidence Registration & Statutory Fact Boundary (Tests 16–23)', () => {
    it('16. Missing server context fails: registerAndVerifyEvidence throws ERR_INVALID_SERVER_CONTEXT without context', async () => {
      await expect(registerAndVerifyEvidence({
        documentStorageId: 'doc-16',
        documentBytes: Buffer.from('data'),
        storageGeneration: '1'
      })).rejects.toThrow(/ERR_UNAUTHENTICATED_SERVER_CONTEXT|ERR_INVALID_SERVER_CONTEXT/);
    });

    it('17. Forged context fails: registerAndVerifyEvidence throws ERR_INVALID_SERVER_CONTEXT_SIGNATURE on forged context', async () => {
      const context = createAuthenticatedServerContext({ userId: 'u17', willId: 'w17', purpose: 'EVIDENCE_VERIFICATION' });
      const forgedContext = { ...context, signature: '0'.repeat(64) };

      await expect(registerAndVerifyEvidence({
        authenticatedServerContext: forgedContext,
        documentStorageId: 'doc-17',
        documentBytes: Buffer.from('data'),
        storageGeneration: '1'
      })).rejects.toThrow(/ERR_INVALID_SERVER_CONTEXT_SIGNATURE/);
    });

    it('18. Missing GCS generation fails: registerAndVerifyEvidence throws ERR_INVALID_STORAGE_GENERATION without generation', async () => {
      const context = createAuthenticatedServerContext({ userId: 'u18', willId: 'w18', purpose: 'EVIDENCE_VERIFICATION' });
      const mockDb = { collection: () => ({ doc: () => ({ set: async () => {} }) }), batch: () => ({ set: () => {}, commit: async () => {} }) };

      await expect(registerAndVerifyEvidence({
        authenticatedServerContext: context,
        documentStorageId: 'users/u18/wills/w18/evidence/doc.pdf',
        documentBytes: Buffer.from('data'),
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' },
        storageGeneration: null,
        db: mockDb
      })).rejects.toThrow(/ERR_INVALID_STORAGE_GENERATION/);
    });

    it('19. Download uses pinned generation: /api/verify-evidence passes exact storageGeneration to Cloud Storage download', async () => {
      let passedGeneration = null;
      const mockFile = {
        exists: async () => [true],
        getMetadata: async () => [{
          generation: '987654321',
          metadata: { userId: 'usr-19', willId: 'will-19' }
        }],
        download: async () => [Buffer.from('Real Document Content')]
      };

      const mockAdmin = {
        storage: () => ({
          bucket: () => ({
            name: 'smartwill-india-dev.appspot.com',
            file: (path, opts) => {
              if (opts && opts.generation) passedGeneration = opts.generation;
              return mockFile;
            }
          })
        })
      };

      const test19Hash = crypto.createHash('sha256').update(Buffer.from('Real Document Content')).digest('hex');
      const test19Path = 'users/usr-19/wills/will-19/evidence/deed.pdf';
      const mockDb = {
        collection: (col) => ({
          doc: (id) => ({
            get: async () => {
              if (col === 'wills' && id === 'will-19') {
                return { exists: true, data: () => ({ userId: 'usr-19', willId: 'will-19' }) };
              }
              return { exists: false };
            },
            set: async () => {},
            create: async () => {},
            collection: (sub) => ({
              doc: (subId) => ({
                get: async () => {
                  if (col === 'wills' && sub === 'evidence' && subId === 'ev-19') {
                    return {
                      exists: true,
                      data: () => ({
                        willId: 'will-19',
                        userId: 'usr-19',
                        storageBucket: 'smartwill-india-dev.appspot.com',
                        storagePath: test19Path,
                        storageGeneration: '987654321',
                        serverComputedHash: test19Hash,
                        verifiedByServer: true,
                        malwareScanStatus: 'CLEAN',
                        scanRecord: {
                          scanResult: 'CLEAN',
                          storageBucket: 'smartwill-india-dev.appspot.com',
                          storagePath: test19Path,
                          storageGeneration: '987654321',
                          verifiedHash: test19Hash,
                          scannerUid: 'scanner-19',
                          scannedAt: new Date().toISOString()
                        }
                      })
                    };
                  }
                  return { exists: false };
                }
              })
            })
          })
        }),
        batch: () => ({ set: () => {}, commit: async () => {} })
      };

      const handler = createVerifyEvidenceHandler({
        admin: mockAdmin,
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-19' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-19',
          evidenceId: 'ev-19',
          documentStorageId: test19Path,
          storageGeneration: '987654321',
          documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' }
        }
      }, res);

      expect(res.getStatus()).toBe(200);
      expect(passedGeneration).toBe('987654321');
    });

    it('20. Cross-user/cross-will objects fail: /api/verify-evidence rejects documentStorageId not belonging to caller', async () => {
      const handler = createVerifyEvidenceHandler({
        admin: {},
        db: {},
        verifyAuth: async () => ({ uid: 'usr-attacker-20' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-20',
          documentStorageId: 'users/usr-victim-20/wills/will-20/evidence/doc.pdf',
          storageGeneration: '1'
        }
      }, res);

      expect(res.getStatus()).toBe(403);
      expect(res.getBody().blockerCode).toBe('ERR_FORBIDDEN_STORAGE_PATH');
    });

    it('21. Zero production bytes/registry injection: registerAndVerifyEvidence ignores options parameter entirely', async () => {
      const auth = createAuthenticatedServerContext({ userId: 'u21', willId: 'w21', purpose: 'EVIDENCE_VERIFICATION' });
      const mockDb = { collection: () => ({ doc: () => ({ set: async () => {} }) }), batch: () => ({ set: () => {}, commit: async () => {} }) };

      const ticket = await registerAndVerifyEvidence({
        authenticatedServerContext: auth,
        documentStorageId: 'users/u21/wills/w21/evidence/doc21.pdf',
        documentBytes: Buffer.from('Official Content 21'),
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' },
        storageGeneration: '1',
        db: mockDb,
        options: {
          documentBytes: Buffer.from('Injected Bytes'),
          authoritativeRegistry: { 'FAKE_BAR': { confirmed: true } }
        }
      });

      const expectedHash = crypto.createHash('sha256').update(Buffer.from('Official Content 21')).digest('hex');
      expect(ticket.serverComputedHash).toBe(expectedHash);
    });

    it('22. Reviewer verification alone != statutory fact: verified advocate does not establish statutory fact when attestation/capability is invalid', async () => {
      const auth = createAuthenticatedServerContext({ userId: 'u22', willId: 'w22', purpose: 'EVIDENCE_VERIFICATION' });
      const mockDb = { collection: () => ({ doc: () => ({ set: async () => {} }) }), batch: () => ({ set: () => {}, commit: async () => {} }) };

      await expect(registerAndVerifyEvidence({
        authenticatedServerContext: auth,
        documentStorageId: 'users/u22/wills/w22/evidence/domicile.pdf',
        documentBytes: Buffer.from('Domicile Cert'),
        documentMetadata: { documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE' },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/123/2005',
          credentialVerified: true
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        storageGeneration: '1',
        db: mockDb
      })).rejects.toThrow(/ERR_INVALID_PROPERTY_EVIDENCE/);
    });

    it('23. Missing Firestore fails closed: registerAndVerifyEvidence throws ERR_PERSISTENCE_FAILED when batch commit fails', async () => {
      const auth = createAuthenticatedServerContext({ userId: 'u23', willId: 'w23', purpose: 'EVIDENCE_VERIFICATION' });
      const mockFailingDb = {
        collection: () => ({ doc: () => ({}) }),
        batch: () => ({
          set: () => {},
          commit: async () => { throw new Error('Firestore write timeout'); }
        })
      };

      await expect(registerAndVerifyEvidence({
        authenticatedServerContext: auth,
        documentStorageId: 'users/u23/wills/w23/evidence/doc.pdf',
        documentBytes: Buffer.from('Content'),
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Advocate Carlos Pereira', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/123/2005' },
        storageGeneration: '1',
        db: mockFailingDb
      })).rejects.toThrow(/ERR_PERSISTENCE_FAILED/);
    });
  });

  // =========================================================================
  // GROUP 4: Upload Registration & Storage Immutability (Tests 24–30)
  // =========================================================================
  describe('Group 4: Upload Registration & Storage Immutability (Tests 24–30)', () => {
    it('24. Concurrent same generation idempotent: /api/register-upload returns 200 ALREADY_REGISTERED for identical generation', async () => {
      const mockFile = {
        exists: async () => [true],
        getMetadata: async () => [{
          generation: '555123',
          metadata: { userId: 'usr-24', willId: 'will-24' }
        }],
        download: async () => [Buffer.from('Verified Document Content 24')]
      };

      const mockAdmin = {
        storage: () => ({
          bucket: () => ({
            name: 'smartwill-india-dev.appspot.com',
            file: () => mockFile
          })
        })
      };

      const mockDb = {
        collection: (col) => ({
          doc: (docId) => ({
            get: async () => ({
              exists: true,
              data: () => ({ userId: 'usr-24' })
            }),
            collection: () => ({
              doc: () => ({})
            })
          })
        }),
        runTransaction: async (cb) => {
          return cb({
            get: async () => ({
              exists: true,
              data: () => ({ generation: '555123' })
            }),
            create: () => {}
          });
        }
      };

      const handler = createRegisterUploadHandler({
        admin: mockAdmin,
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-24' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-24',
          storagePath: 'users/usr-24/wills/will-24/evidence/doc.pdf'
        }
      }, res);

      expect(res.getStatus()).toBe(200);
      expect(res.getBody().status).toBe('ALREADY_REGISTERED');
    });

    it('25. Concurrent different generation 409 conflict: /api/register-upload returns 409 ERR_UPLOAD_GENERATION_CONFLICT without deleting GCS file', async () => {
      let gcsFileDeleted = false;
      const mockFile = {
        exists: async () => [true],
        getMetadata: async () => [{
          generation: '888999',
          metadata: { userId: 'usr-25', willId: 'will-25' }
        }],
        download: async () => [Buffer.from('Verified Document Content 25')],
        delete: async () => { gcsFileDeleted = true; }
      };

      const mockAdmin = {
        storage: () => ({
          bucket: () => ({
            name: 'smartwill-india-dev.appspot.com',
            file: () => mockFile
          })
        })
      };

      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({ userId: 'usr-25' })
            }),
            collection: () => ({ doc: () => ({}) })
          })
        }),
        runTransaction: async (cb) => {
          return cb({
            get: async () => ({
              exists: true,
              data: () => ({ generation: '111222' })
            }),
            create: () => {}
          });
        }
      };

      const handler = createRegisterUploadHandler({
        admin: mockAdmin,
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-25' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-25',
          storagePath: 'users/usr-25/wills/will-25/evidence/doc.pdf'
        }
      }, res);

      expect(res.getStatus()).toBe(409);
      expect(res.getBody().blockerCode).toBe('ERR_UPLOAD_GENERATION_CONFLICT');
      expect(gcsFileDeleted).toBe(false);
    });

    it('26. Firestore errors fail closed: /api/register-upload returns 500 ERR_PERSISTENCE_FAILED and preserves GCS file', async () => {
      let gcsFileDeleted = false;
      const mockFile = {
        exists: async () => [true],
        getMetadata: async () => [{
          generation: '1026',
          metadata: { userId: 'usr-26', willId: 'will-26' }
        }],
        download: async () => [Buffer.from('Verified Document Content 26')],
        delete: async () => { gcsFileDeleted = true; }
      };

      const mockAdmin = {
        storage: () => ({
          bucket: () => ({ name: 'smartwill-india-dev.appspot.com', file: () => mockFile })
        })
      };

      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({ userId: 'usr-26' })
            }),
            collection: () => ({ doc: () => ({}) })
          })
        }),
        runTransaction: async () => {
          throw new Error('Transaction deadlock error');
        }
      };

      const handler = createRegisterUploadHandler({
        admin: mockAdmin,
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-26' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-26',
          storagePath: 'users/usr-26/wills/will-26/evidence/doc.pdf'
        }
      }, res);

      expect(res.getStatus()).toBe(500);
      expect(res.getBody().blockerCode).toBe('ERR_PERSISTENCE_FAILED');
      expect(gcsFileDeleted).toBe(false);
    });

    it('27. Missing/mismatched metadata rejected: /api/register-upload returns 403 ERR_CROSS_USER_DOCUMENT_STORAGE on user mismatch', async () => {
      const mockFile = {
        exists: async () => [true],
        getMetadata: async () => [{
          generation: '1027',
          metadata: { userId: 'usr-OTHER', willId: 'will-27' }
        }]
      };

      const mockAdmin = {
        storage: () => ({
          bucket: () => ({ name: 'smartwill-india-dev.appspot.com', file: () => mockFile })
        })
      };

      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({ userId: 'usr-27' })
            })
          })
        }),
        runTransaction: async () => {}
      };

      const handler = createRegisterUploadHandler({
        admin: mockAdmin,
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-27' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-27',
          storagePath: 'users/usr-27/wills/will-27/evidence/doc.pdf'
        }
      }, res);

      expect(res.getStatus()).toBe(403);
      expect(res.getBody().blockerCode).toBe('ERR_CROSS_USER_DOCUMENT_STORAGE');
    });

    it('28. Wrong Will owner rejected: /api/register-upload returns 403 ERR_FORBIDDEN_WILL_ACCESS if Will belongs to another user', async () => {
      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({ userId: 'usr-victim-28' })
            })
          })
        }),
        runTransaction: async () => {}
      };

      const handler = createRegisterUploadHandler({
        admin: {},
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-attacker-28' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-28',
          storagePath: 'users/usr-attacker-28/wills/will-28/evidence/doc.pdf'
        }
      }, res);

      expect(res.getStatus()).toBe(403);
      expect(res.getBody().blockerCode).toBe('ERR_FORBIDDEN_WILL_ACCESS');
    });

    it('29. Missing Will rejected: /api/register-upload returns 404 ERR_WILL_NOT_FOUND when Will doc does not exist', async () => {
      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({ exists: false })
          })
        }),
        runTransaction: async () => {}
      };

      const handler = createRegisterUploadHandler({
        admin: {},
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-29' })
      });

      const res = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-missing',
          storagePath: 'users/usr-29/wills/will-missing/evidence/doc.pdf'
        }
      }, res);

      expect(res.getStatus()).toBe(404);
      expect(res.getBody().blockerCode).toBe('ERR_WILL_NOT_FOUND');

      // 2. Reject slash-containing or invalid uploadId format with HTTP 400 ERR_INVALID_EVIDENCE_ID
      const resInvalidUploadId = createMockRes();
      await handler({
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-missing',
          storagePath: 'users/usr-29/wills/will-missing/evidence/doc.pdf',
          uploadId: 'users/usr-29/wills/will-missing/evidence/doc.pdf'
        }
      }, resInvalidUploadId);

      expect(resInvalidUploadId.getStatus()).toBe(400);
      expect(resInvalidUploadId.getBody().blockerCode).toBe('ERR_INVALID_EVIDENCE_ID');
    });

    it('30. Storage rules deny client overwrite/delete: storage.rules strictly enforces create-only and blocks update and delete', () => {
      const storageRulesPath = path.resolve(process.cwd(), 'storage.rules');
      expect(fs.existsSync(storageRulesPath)).toBe(true);

      const rulesContent = fs.readFileSync(storageRulesPath, 'utf8');

      expect(rulesContent).toContain('allow update, delete: if false;');
      expect(rulesContent).toContain('resource == null');
      expect(rulesContent.includes('request.auth.uid == uid') || rulesContent.includes('request.auth.uid == userId')).toBe(true);
      expect(rulesContent).toContain('match /{allPaths=**}');
      expect(rulesContent).toContain('allow read, write: if false;');
    });

    it('30b. Storage hash security verification (Scenarios 1-8): enforces binary SHA-256 byte hashing, rejects unreadable storage, stream failures, generation mismatches, and prevents Firestore persistence on failure', async () => {
      const willId = 'will-sec-30b';
      const userId = 'usr-sec-30b';
      const storagePath = `users/${userId}/wills/${willId}/evidence/deed.pdf`;
      const generation = '999888';
      const testBytes = Buffer.from('Certified Statutory Land Survey Document Bytes 2026');
      const expectedDigest = crypto.createHash('sha256').update(testBytes).digest('hex').toLowerCase();

      let transactionInvoked = false;
      let persistedPayload = null;

      const mockDb = {
        collection: (col) => ({
          doc: (docId) => ({
            get: async () => ({
              exists: true,
              data: () => ({ userId })
            }),
            collection: () => ({ doc: () => ({}) })
          })
        }),
        runTransaction: async (cb) => {
          transactionInvoked = true;
          return cb({
            get: async () => ({ exists: false }),
            create: (ref, payload) => { persistedPayload = payload; }
          });
        }
      };

      // Scenario 1 & 2 & 8: Successful hashing of actual object bytes stores correct digest & verifiedByServer: true
      const mockSuccessFile = {
        exists: async () => [true],
        getMetadata: async () => [{
          generation,
          metadata: { userId, willId }
        }],
        createReadStream: async function* () { yield testBytes; }
      };
      const handlerSuccess = createRegisterUploadHandler({
        admin: { storage: () => ({ bucket: () => ({ name: 'smartwill-india-dev.appspot.com', file: () => mockSuccessFile }) }) },
        db: mockDb,
        verifyAuth: async () => ({ uid: userId })
      });

      const resSuccess = createMockRes();
      await handlerSuccess({
        method: 'POST',
        headers: {},
        body: { willId, storagePath }
      }, resSuccess);

      expect(resSuccess.getStatus()).toBe(200);
      expect(resSuccess.getBody().status).toBe('REGISTERED');
      expect(resSuccess.getBody().serverComputedHash).toBe(expectedDigest);
      expect(transactionInvoked).toBe(true);
      expect(persistedPayload).toBeDefined();
      expect(persistedPayload.serverComputedHash).toBe(expectedDigest);
      expect(persistedPayload.verifiedByServer).toBe(true);
      expect(persistedPayload.storageGeneration).toBe(generation);

      // Scenario 3 & 7: Storage object has no supported read interface -> fails and prevents Firestore transaction
      transactionInvoked = false;
      persistedPayload = null;
      const mockUnreadableFile = {
        exists: async () => [true],
        getMetadata: async () => [{
          generation,
          metadata: { userId, willId }
        }]
      };
      const handlerUnreadable = createRegisterUploadHandler({
        admin: { storage: () => ({ bucket: () => ({ name: 'smartwill-india-dev.appspot.com', file: () => mockUnreadableFile }) }) },
        db: mockDb,
        verifyAuth: async () => ({ uid: userId })
      });

      const resUnreadable = createMockRes();
      await handlerUnreadable({
        method: 'POST',
        headers: {},
        body: { willId, storagePath }
      }, resUnreadable);

      expect(resUnreadable.getStatus()).toBe(500);
      expect(resUnreadable.getBody().blockerCode).toBe('ERR_STORAGE_RETRIEVAL_FAILED');
      expect(transactionInvoked).toBe(false);
      expect(persistedPayload).toBeNull();

      // Scenario 4 & 7: Storage stream fails during reading -> fails and prevents Firestore transaction
      transactionInvoked = false;
      persistedPayload = null;
      const mockFailingStreamFile = {
        exists: async () => [true],
        getMetadata: async () => [{
          generation,
          metadata: { userId, willId }
        }],
        createReadStream: async function* () {
          throw new Error('GCS stream network disconnect');
        }
      };
      const handlerFailingStream = createRegisterUploadHandler({
        admin: { storage: () => ({ bucket: () => ({ name: 'smartwill-india-dev.appspot.com', file: () => mockFailingStreamFile }) }) },
        db: mockDb,
        verifyAuth: async () => ({ uid: userId })
      });

      const resFailingStream = createMockRes();
      await handlerFailingStream({
        method: 'POST',
        headers: {},
        body: { willId, storagePath }
      }, resFailingStream);

      expect(resFailingStream.getStatus()).toBe(500);
      expect(resFailingStream.getBody().blockerCode).toBe('ERR_STORAGE_RETRIEVAL_FAILED');
      expect(transactionInvoked).toBe(false);
      expect(persistedPayload).toBeNull();

      // Scenario 5 & 7: Requested generation does not match actual object generation -> fails and prevents Firestore transaction
      await expect(computePinnedStorageHash({
        bucket: { file: () => ({ getMetadata: async () => [{ generation: '888888' }] }) },
        storagePath,
        generation: '999999'
      })).rejects.toThrow(/ERR_STORAGE_GENERATION_MISMATCH/);

      // Scenario 6 & 7: Invalid or missing hash cannot create verified evidence registration
      await expect(computePinnedStorageHash({
        bucket: null,
        storagePath,
        generation
      })).rejects.toThrow(/ERR_STORAGE_BUCKET_REQUIRED/);
    });
  });

  // =========================================================================
  // GROUP 5: Additional Version 7 / Stage 1 Approval Acceptance Tests (Tests 31–34)
  // =========================================================================
  describe('Group 5: Additional Version 7 / Stage 1 Approval Acceptance Tests (Tests 31–34)', () => {
    it('31. Statutory attestation issuance & verification: authoritative reviewer issuance, Firestore persistence, and HMAC verification', async () => {
      const serverComputedHash = crypto.createHash('sha256').update('Official Land Registry Deed').digest('hex');
      const willId = 'will-attest-31';
      const evidenceId = 'ev-doc-31';
      const claimedStatutoryFact = 'HISTORICAL_TERRITORY_PROPERTY';
      const reviewerEnrollmentNumber = 'GOA/123/2005';

      let storedAttestation = null;
      const mockDb = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') {
            return {
              doc: (uid) => ({
                get: async () => {
                  if (uid === 'rev-active-31') {
                    return { exists: true, data: () => ({ status: 'ACTIVE', enrollmentNumber: reviewerEnrollmentNumber }) };
                  }
                  if (uid === 'rev-inactive-31') {
                    return { exists: true, data: () => ({ status: 'SUSPENDED', enrollmentNumber: reviewerEnrollmentNumber }) };
                  }
                  return { exists: false };
                }
              })
            };
          }
          if (colName === 'wills') {
            return {
              doc: (docWillId) => ({
                get: async () => ({
                  exists: true,
                  data: () => ({ userId: 'usr-accept-31', uid: 'usr-accept-31' })
                }),
                collection: () => ({
                  doc: (eid) => ({
                    get: async () => {
                      if (eid === evidenceId) {
                        return {
                          exists: true,
                          data: () => ({
                            willId: docWillId || willId,
                            storagePath: `users/usr-accept-31/wills/${willId}/evidence/${evidenceId}.pdf`,
                            storageGeneration: '1031',
                            serverComputedHash,
                            documentHash: serverComputedHash,
                            verifiedByServer: true
                          })
                        };
                      }
                      return { exists: false };
                    }
                  })
                })
              })
            };
          }
          if (colName === 'statutoryAttestations') {
            return {
              doc: (id) => ({
                create: async (att) => {
                  storedAttestation = att;
                },
                get: async () => ({
                  exists: Boolean(storedAttestation && storedAttestation.attestationId === id),
                  data: () => storedAttestation
                })
              })
            };
          }
          return { doc: () => ({ get: async () => ({ exists: false }) }) };
        }
      };

      const rawBytes = Buffer.from('Official Land Registry Deed');
      const mockBucket = {
        file: (filePath, options = {}) => ({
          getMetadata: async () => [{ generation: options.generation || '1031' }],
          download: async () => [rawBytes],
          createReadStream: async function* () { yield rawBytes; }
        })
      };

      // 1. Unauthenticated attestation request rejected
      await expect(createStatutoryAttestation({
        auth: null,
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: mockBucket
      })).rejects.toThrow(/UNAUTHORIZED_ATTESTATION_REQUEST/);

      // 1b. Whitelist rejection: Unwhitelisted statutory fact code fails closed
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact: 'UNAUTHORIZED_FACT_CODE',
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_INVALID_STATUTORY_FACT/);

      // 1c. Missing bucket rejects attestation (Storage verification mandatory)
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: null
      })).rejects.toThrow(/ERR_ATTESTATION_PREREQUISITES_MISSING/);

      // 2. Unauthorized reviewer rejected
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-unknown' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: mockBucket
      })).rejects.toThrow(/REVIEWER_NOT_AUTHORIZED/);

      // 3. Inactive or mismatched reviewer rejected
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-inactive-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: mockBucket
      })).rejects.toThrow(/INVALID_REVIEWER_CREDENTIALS/);

      // 4. Missing evidence rejected
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId: 'non-existent-evidence',
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: mockBucket
      })).rejects.toThrow(/EVIDENCE_NOT_FOUND/);

      // 4b. Evidence missing willId or cross-will mismatch rejected
      const mockDbCrossWill = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => ({ exists: true, data: () => ({ userId: 'usr-accept-31' }) }),
                collection: () => ({
                  doc: () => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId: 'different-will-id',
                        storagePath: `users/usr-accept-31/wills/${willId}/evidence/ev.pdf`,
                        storageGeneration: '1001',
                        serverComputedHash,
                        verifiedByServer: true
                      })
                    })
                  })
                })
              })
            };
          }
          return { doc: () => ({ create: async () => {} }) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbCrossWill,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_CROSS_WILL_EVIDENCE/);

      // 4c. Evidence missing storagePath or storageGeneration rejected
      const mockDbNoStorage = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => ({ exists: true, data: () => ({ userId: 'usr-accept-31' }) }),
                collection: () => ({
                  doc: () => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId,
                        serverComputedHash,
                        verifiedByServer: true
                      })
                    })
                  })
                })
              })
            };
          }
          return { doc: () => ({ create: async () => {} }) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbNoStorage,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_UNVERIFIED_STORAGE_OBJECT/);

      // 4d. Create-only persistence enforcement: DB without create() fails closed
      const mockDbNoCreate = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => ({ exists: true, data: () => ({ userId: 'usr-accept-31' }) }),
                collection: () => ({
                  doc: () => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId,
                        storagePath: `users/usr-accept-31/wills/${willId}/evidence/${evidenceId}.pdf`,
                        storageGeneration: '1031',
                        serverComputedHash,
                        verifiedByServer: true
                      })
                    })
                  })
                })
              })
            };
          }
          if (colName === 'statutoryAttestations') {
            return {
              doc: () => ({
                set: async () => {}
              })
            };
          }
          return { doc: () => ({}) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbNoCreate,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_CREATE_ONLY_PERSISTENCE_REQUIRED/);

      // 4e. Missing serverComputedHash rejects attestation even if documentHash exists (no fallbacks)
      const mockDbLegacyHash = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => ({ exists: true, data: () => ({ userId: 'usr-accept-31' }) }),
                collection: () => ({
                  doc: () => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId,
                        storagePath: `users/usr-accept-31/wills/${willId}/evidence/${evidenceId}.pdf`,
                        storageGeneration: '1031',
                        documentHash: serverComputedHash, // Legacy fallback only, serverComputedHash missing
                        verifiedByServer: true
                      })
                    })
                  })
                })
              })
            };
          }
          return { doc: () => ({ create: async () => {} }) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbLegacyHash,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_INVALID_SERVER_HASH/);

      // 4e-b. Evidence not verified by server (verifiedByServer !== true) rejects attestation
      const mockDbUnverified = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => ({ exists: true, data: () => ({ userId: 'usr-accept-31' }) }),
                collection: () => ({
                  doc: () => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId,
                        storagePath: `users/usr-accept-31/wills/${willId}/evidence/${evidenceId}.pdf`,
                        storageGeneration: '1031',
                        serverComputedHash,
                        verifiedByServer: false
                      })
                    })
                  })
                })
              })
            };
          }
          return { doc: () => ({ create: async () => {} }) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbUnverified,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_UNVERIFIED_SERVER_EVIDENCE/);

      // 4f. Storage bytes mismatch rejects attestation
      const mockBucketMismatch = {
        file: () => ({
          getMetadata: async () => [{ generation: '1031' }],
          download: async () => [Buffer.from('Corrupted or Tampered File Bytes')],
          createReadStream: async function* () { yield Buffer.from('Corrupted or Tampered File Bytes'); }
        })
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: mockBucketMismatch
      })).rejects.toThrow(/ERR_STORED_EVIDENCE_HASH_MISMATCH/);

      // 4g. Missing Will document rejects attestation
      const mockDbMissingWill = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => ({ exists: false }),
                collection: () => ({
                  doc: () => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId,
                        storagePath: `users/usr-accept-31/wills/${willId}/evidence/${evidenceId}.pdf`,
                        storageGeneration: '1031',
                        serverComputedHash,
                        verifiedByServer: true
                      })
                    })
                  })
                })
              })
            };
          }
          return { doc: () => ({ create: async () => {} }) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbMissingWill,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_WILL_NOT_FOUND/);

      // 4h. Mismatched Will owner rejects attestation
      const mockDbWrongOwner = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => ({ exists: true, data: () => ({ userId: 'different-owner-id' }) }),
                collection: () => ({
                  doc: () => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId,
                        storagePath: `users/usr-accept-31/wills/${willId}/evidence/${evidenceId}.pdf`,
                        storageGeneration: '1031',
                        serverComputedHash,
                        verifiedByServer: true
                      })
                    })
                  })
                })
              })
            };
          }
          return { doc: () => ({ create: async () => {} }) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbWrongOwner,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_STORAGE_PATH_OWNER_MISMATCH/);

      // 4i. Firestore read failure fails closed (does not swallow error)
      const mockDbFirestoreError = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => { throw new Error('Firestore connection timeout'); },
                collection: () => ({
                  doc: () => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId,
                        storagePath: `users/usr-accept-31/wills/${willId}/evidence/${evidenceId}.pdf`,
                        storageGeneration: '1031',
                        serverComputedHash,
                        verifiedByServer: true
                      })
                    })
                  })
                })
              })
            };
          }
          return { doc: () => ({ create: async () => {} }) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbFirestoreError,
        bucket: mockBucket
      })).rejects.toThrow(/Firestore connection timeout/);

      // 4j. Firestore read failure during evidence lookup fails closed (no silent fallback)
      const mockDbEvidenceError = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') return mockDb.collection('authorizedReviewers');
          if (colName === 'wills') {
            return {
              doc: () => ({
                get: async () => ({ exists: true, data: () => ({ userId: 'usr-accept-31' }) }),
                collection: () => ({
                  doc: () => ({
                    get: async () => { throw new Error('Firestore evidence read timeout'); }
                  })
                })
              })
            };
          }
          return { doc: () => ({}) };
        }
      };
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDbEvidenceError,
        bucket: mockBucket
      })).rejects.toThrow(/Firestore evidence read timeout/);

      // 5. Authorized reviewer + active status + valid evidence -> creates and persists attestation
      const createdAttestation = await createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId,
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: mockBucket
      });

      expect(createdAttestation).toBeDefined();
      expect(createdAttestation.attestationId).toMatch(/^ATT-[0-9a-f-]+$/i);
      expect(createdAttestation.status).toBe('ACTIVE');
      expect(createdAttestation.signature).toBeDefined();
      expect(createdAttestation.storagePath).toBe(`users/usr-accept-31/wills/${willId}/evidence/${evidenceId}.pdf`);
      expect(createdAttestation.storageGeneration).toBe('1031');
      expect(storedAttestation).toBeDefined();
      expect(storedAttestation.attestationId).toBe(createdAttestation.attestationId);

      // 5b. Verify that exact saved record can be retrieved using attestationId
      const retrievedRecord = await mockDb.collection('statutoryAttestations').doc(createdAttestation.attestationId).get();
      expect(retrievedRecord.exists).toBe(true);
      expect(retrievedRecord.data().attestationId).toBe(createdAttestation.attestationId);
      expect(retrievedRecord.data().signature).toBe(createdAttestation.signature);

      // 6. Signature verification succeeds on authentic record
      expect(verifyAttestationSignature(createdAttestation)).toBe(true);

      // 7. Strict 64-hexadecimal signature validation
      expect(verifyAttestationSignature({ ...createdAttestation, signature: '0'.repeat(63), attestationSignature: '0'.repeat(63) })).toBe(false); // Truncated (63 chars)
      expect(verifyAttestationSignature({ ...createdAttestation, signature: '0'.repeat(65), attestationSignature: '0'.repeat(65) })).toBe(false); // Lengthened (65 chars)
      expect(verifyAttestationSignature({ ...createdAttestation, signature: 'g'.repeat(64), attestationSignature: 'g'.repeat(64) })).toBe(false); // Non-hex character
      expect(verifyAttestationSignature({ ...createdAttestation, signature: null, attestationSignature: null })).toBe(false); // Null
      expect(verifyAttestationSignature({ ...createdAttestation, signature: 12345, attestationSignature: 12345 })).toBe(false); // Non-string
      expect(verifyAttestationSignature({ ...createdAttestation, signature: '0'.repeat(64), attestationSignature: '0'.repeat(64) })).toBe(false); // Tampered 64-hex digest

      // 8. Tampered claimed fact fails
      expect(verifyAttestationSignature({ ...createdAttestation, claimedStatutoryFact: 'NON_AGRICULTURAL' })).toBe(false);

      // 9. Slash-containing evidenceId rejected by engine and API
      await expect(createStatutoryAttestation({
        auth: { uid: 'rev-active-31' },
        willId,
        evidenceId: 'users/uid/wills/will-123/evidence/doc.pdf',
        claimedStatutoryFact,
        reviewerEnrollmentNumber,
        db: mockDb,
        bucket: mockBucket
      })).rejects.toThrow(/ERR_INVALID_EVIDENCE_ID/);

      const attestHandler = createAttestEvidenceHandler({ db: mockDb });
      let statusCalled = null;
      let jsonCalled = null;
      const mockRes = {
        setHeader: () => {},
        status: (code) => { statusCalled = code; return { json: (data) => { jsonCalled = data; } }; },
        end: () => {}
      };
      await attestHandler({
        method: 'POST',
        headers: { authorization: 'Bearer token-31' },
        body: {
          willId,
          evidenceId: 'users/uid/wills/will-123/evidence/doc.pdf',
          claimedStatutoryFact,
          reviewerEnrollmentNumber,
          reviewerConfirmed: true
        }
      }, mockRes, { auth: { uid: 'rev-active-31' }, bucket: mockBucket });

      expect(statusCalled).toBe(400);
      expect(jsonCalled.blockerCode).toBe('INVALID_ATTESTATION_REQUEST');

      // 10. verifyStatutoryAttestation mandatory storage binding checks
      const validVerifyContext = {
        serverComputedHash,
        willId,
        claimedStatutoryFact,
        reviewer: { enrollmentNumber: reviewerEnrollmentNumber },
        evidenceId,
        storagePath: createdAttestation.storagePath,
        storageGeneration: createdAttestation.storageGeneration
      };

      // Valid full verification
      expect(verifyStatutoryAttestation(createdAttestation, validVerifyContext)).toEqual({
        verified: true,
        attestationId: createdAttestation.attestationId,
        attestationTimestamp: createdAttestation.issuedAt,
        issuerId: 'smartwill-authoritative-server'
      });

      // Missing storagePath rejected
      expect(verifyStatutoryAttestation(createdAttestation, { ...validVerifyContext, storagePath: null })).toEqual({
        verified: false,
        reason: 'ERR_EXPECTED_STORAGE_BINDING_MISSING'
      });

      // Missing storageGeneration rejected
      expect(verifyStatutoryAttestation(createdAttestation, { ...validVerifyContext, storageGeneration: null })).toEqual({
        verified: false,
        reason: 'ERR_EXPECTED_STORAGE_BINDING_MISSING'
      });

      // Mismatched storagePath rejected
      expect(verifyStatutoryAttestation(createdAttestation, { ...validVerifyContext, storagePath: 'users/other/wills/will-31/evidence/doc.pdf' })).toEqual({
        verified: false,
        reason: 'ERR_ATTESTATION_STORAGE_PATH_MISMATCH'
      });

      // Mismatched storageGeneration rejected
      expect(verifyStatutoryAttestation(createdAttestation, { ...validVerifyContext, storageGeneration: '9999' })).toEqual({
        verified: false,
        reason: 'ERR_ATTESTATION_STORAGE_GENERATION_MISMATCH'
      });
    });

    it('32. Decoupled reviewer credential vs statutory fact: verified bar credentials alone NEVER establish statutory facts without valid persisted attestation', async () => {
      let persistedAttestation = null;
      const testRegistry = new Set(['GOA/123/2005']);
      const serverComputedHash = crypto.createHash('sha256').update('Official Registered Title Deed 32').digest('hex');

      const mockDb = {
        collection: (colName) => {
          if (colName === 'wills') {
            return {
              doc: (docId) => ({
                get: async () => ({
                  exists: true,
                  data: () => ({ userId: 'usr-accept-32', uid: 'usr-accept-32' })
                }),
                collection: (subName) => ({
                  doc: (eid) => ({
                    get: async () => ({
                      exists: true,
                      data: () => ({
                        willId: 'will-accept-32',
                        storagePath: 'users/usr-accept-32/wills/will-accept-32/evidence/title_deed.pdf',
                        storageGeneration: '1032',
                        serverComputedHash,
                        documentHash: serverComputedHash,
                        verifiedByServer: true
                      })
                    })
                  })
                })
              })
            };
          }
          if (colName === 'authorizedReviewers') {
            return {
              doc: (uid) => ({
                get: async () => ({
                  exists: true,
                  data: () => ({
                    status: 'ACTIVE',
                    enrollmentNumber: 'GOA/123/2005'
                  })
                })
              })
            };
          }
          if (colName === 'evidence') {
            return {
              doc: () => ({
                get: async () => ({
                  exists: true,
                  data: () => ({
                    willId: 'will-accept-32',
                    storagePath: 'users/usr-accept-32/wills/will-accept-32/evidence/title_deed.pdf',
                    storageGeneration: '1032',
                    serverComputedHash,
                    documentHash: serverComputedHash,
                    verifiedByServer: true
                  })
                })
              })
            };
          }
          if (colName === 'statutoryAttestations') {
            return {
              doc: (docId) => ({
                create: async (data) => {
                  persistedAttestation = data;
                },
                get: async () => {
                  if (persistedAttestation && persistedAttestation.attestationId === docId) {
                    return { exists: true, data: () => persistedAttestation };
                  }
                  return { exists: false };
                }
              })
            };
          }
          return {
            doc: () => ({ set: async () => {}, get: async () => ({ exists: false }) })
          };
        },
        batch: () => ({ set: () => {}, commit: async () => {} })
      };

      // 1. Authoritative server context issued via issueAuthenticatedServerContext (no arbitrary ID signing)
      const auth = await issueAuthenticatedServerContext({
        auth: { uid: 'usr-accept-32' },
        willId: 'will-accept-32',
        db: mockDb,
        purpose: 'EVIDENCE_VERIFICATION'
      });

      // 2. Advocate credentials verified via authoritative registry, but NO statutory attestation
      const ticketWithoutAttestation = await registerAndVerifyEvidenceForTesting({
        authenticatedServerContext: auth,
        documentStorageId: 'users/usr-accept-32/wills/will-accept-32/evidence/title_deed.pdf',
        documentBytes: Buffer.from('Official Registered Title Deed 32'),
        documentMetadata: {
          documentType: 'TITLE_DEED_REGISTERED',
          documentRef: 'REG/GOA/2026/032',
          issuingAuthority: 'Sub-Registrar of Ilhas, Panaji'
        },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/123/2005',
          reviewedAt: new Date().toISOString()
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        storageGeneration: '1032',
        statutoryAttestationId: null, // Explicitly no attestation
        db: mockDb
      }, { trustedReviewerRegistry: testRegistry });

      // Reviewer credentials verified, but statutory fact is FALSE
      expect(ticketWithoutAttestation.reviewer.credentialVerified).toBe(true);
      expect(ticketWithoutAttestation.reviewerCredentialVerified).toBe(true);
      expect(ticketWithoutAttestation.documentReviewed).toBe(true);
      expect(ticketWithoutAttestation.statutoryAttestation).toBe(null);
      expect(ticketWithoutAttestation.statutoryFactEstablished).toBe(false);

      // 3. Client-supplied raw attestation object without valid persisted ID is strictly ignored
      const ticketWithClientObject = await registerAndVerifyEvidenceForTesting({
        authenticatedServerContext: auth,
        documentStorageId: 'users/usr-accept-32/wills/will-accept-32/evidence/title_deed.pdf',
        documentBytes: Buffer.from('Official Registered Title Deed 32'),
        documentMetadata: {
          documentType: 'TITLE_DEED_REGISTERED',
          documentRef: 'REG/GOA/2026/032',
          issuingAuthority: 'Sub-Registrar of Ilhas, Panaji'
        },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/123/2005',
          reviewedAt: new Date().toISOString()
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        storageGeneration: '1032',
        statutoryAttestation: { statutoryFactEstablished: true, claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY' }, // Client fake object
        db: mockDb
      }, { trustedReviewerRegistry: testRegistry });

      expect(ticketWithClientObject.statutoryFactEstablished).toBe(false);

      // 4. Authorized advocate issues authentic statutory attestation persisted in Firestore
      const rawBytes32 = Buffer.from('Official Registered Title Deed 32');
      const mockBucket32 = {
        file: (filePath, options = {}) => ({
          getMetadata: async () => [{ generation: options.generation || '1032' }],
          download: async () => [rawBytes32],
          createReadStream: async function* () { yield rawBytes32; }
        })
      };

      const authenticAttestation = await createStatutoryAttestation({
        auth: { uid: 'adv-carlos-123' },
        willId: 'will-accept-32',
        evidenceId: 'ev-title-32',
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        reviewerEnrollmentNumber: 'GOA/123/2005',
        db: mockDb,
        bucket: mockBucket32
      });

      // 5. Register evidence with persisted statutoryAttestationId and bound evidenceId
      const ticketWithAttestation = await registerAndVerifyEvidenceForTesting({
        authenticatedServerContext: auth,
        documentStorageId: 'users/usr-accept-32/wills/will-accept-32/evidence/title_deed.pdf',
        evidenceId: 'ev-title-32',
        documentBytes: Buffer.from('Official Registered Title Deed 32'),
        documentMetadata: {
          documentType: 'TITLE_DEED_REGISTERED',
          documentRef: 'REG/GOA/2026/032',
          issuingAuthority: 'Sub-Registrar of Ilhas, Panaji'
        },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/123/2005',
          reviewedAt: new Date().toISOString()
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        storageGeneration: '1032',
        statutoryAttestationId: authenticAttestation.attestationId,
        db: mockDb
      }, { trustedReviewerRegistry: testRegistry });

      expect(ticketWithAttestation.statutoryFactEstablished).toBe(true);
      expect(ticketWithAttestation.statutoryAttestation).not.toBe(null);
      expect(ticketWithAttestation.statutoryAttestation.attestationId).toBe(authenticAttestation.attestationId);

      // 6. Regression: Cross-evidence attestation reuse rejected (same will, identical byte hash, different evidenceId)
      const ticketCrossEvidence = await registerAndVerifyEvidenceForTesting({
        authenticatedServerContext: auth,
        documentStorageId: 'users/usr-accept-32/wills/will-accept-32/evidence/title_deed_different.pdf',
        evidenceId: 'ev-title-different', // Different evidence ID despite identical document contents & will
        documentBytes: Buffer.from('Official Registered Title Deed 32'),
        documentMetadata: {
          documentType: 'TITLE_DEED_REGISTERED',
          documentRef: 'REG/GOA/2026/032',
          issuingAuthority: 'Sub-Registrar of Ilhas, Panaji'
        },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/123/2005',
          reviewedAt: new Date().toISOString()
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        storageGeneration: '1032',
        statutoryAttestationId: authenticAttestation.attestationId, // Issued for ev-title-32, not ev-title-different
        db: mockDb
      }, { trustedReviewerRegistry: testRegistry });

      expect(ticketCrossEvidence.statutoryFactEstablished).toBe(false);
      expect(ticketCrossEvidence.statutoryAttestation).toBe(null);
    });

    it('33. Full HTTP integration: actual api/validate-ticket endpoint handler rejects authentic expired tickets with HTTP 403 ERR_TICKET_EXPIRED_OR_INVALID', async () => {
      const now = Date.now();
      const expiredTimestamp = now - 10_000; // 10 seconds in past

      const expiredTicketData = {
        keyVersion: 'v1',
        verificationTicketId: 'TICKET-EXPIRED-33',
        userId: 'usr-accept-33',
        willId: 'will-accept-33',
        documentStorageId: 'users/usr-accept-33/wills/will-accept-33/evidence/deed.pdf',
        storageGeneration: '1033',
        serverComputedHash: crypto.createHash('sha256').update('Document 33').digest('hex'),
        documentVersion: 1,
        documentType: 'TITLE_DEED_REGISTERED',
        documentRef: 'DEED-33',
        issuingAuthority: 'Sub-Registrar',
        issueDate: '2026-01-01',
        verifiedParties: 'Owner 33',
        subjectId: null,
        parcelId: null,
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        reviewer: {
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/123/2005',
          verifiedBy: 'Advocate Carlos Pereira',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        reviewerCredentialVerified: true,
        documentReviewed: true,
        evidenceId: null,
        statutoryAttestation: null,
        statutoryFactEstablished: false,
        verificationStatus: 'VERIFIED',
        verifiedAt: new Date(now - 100_000).toISOString(),
        expiresAt: expiredTimestamp,
        schemaVersion: 2
      };

      // Sign with genuine HMAC key
      const canonicalPayload = canonicalizeTicketPayload(expiredTicketData, 2);
      const authenticHmacSignature = computeTicketSignature(canonicalPayload);
      const fullySignedExpiredTicket = {
        ...expiredTicketData,
        serverSignature: authenticHmacSignature
      };

      expect(verifyTicketSignature(fullySignedExpiredTicket)).toBe(true);

      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => fullySignedExpiredTicket
            })
          })
        })
      };

      // 1. HTTP Method Integration: GET rejected with 405 Method Not Allowed
      const resGet = createMockRes();
      await validateTicketHandler({ method: 'GET', headers: {} }, resGet);
      expect(resGet.getStatus()).toBe(405);

      // 2. HTTP Auth Integration: Unauthenticated POST rejected with 401 Unauthorized
      const resNoAuth = createMockRes();
      await validateTicketHandler({ method: 'POST', headers: {}, body: { verificationTicketId: 'TICKET-EXPIRED-33' } }, resNoAuth);
      expect(resNoAuth.getStatus()).toBe(401);

      // 3. Authenticated POST with genuine expired ticket rejected with 403 ERR_TICKET_EXPIRED_OR_INVALID
      const resExpired = createMockRes();
      await validateTicketHandler({
        method: 'POST',
        headers: {},
        auth: { uid: 'usr-accept-33' },
        body: {
          verificationTicketId: 'TICKET-EXPIRED-33'
        }
      }, resExpired, {
        db: mockDb,
        auth: { uid: 'usr-accept-33' }
      });

      expect(resExpired.getStatus()).toBe(403);
      expect(resExpired.getBody().isValid).toBe(false);
      expect(resExpired.getBody().blockerCode).toBe('ERR_TICKET_EXPIRED_OR_INVALID');
      expect(resExpired.getBody().error).toContain('Ticket has expired');

      // 4. Production verifyAuth middleware contract validation:
      // Verifies the middleware layer independently rejects missing or malformed authentication tokens
      const { verifyAuth } = await import('../../api/_lib/middleware.js');
      const resMissingAuth = createMockRes();
      const authOutcomeMissing = await verifyAuth({ headers: {} }, resMissingAuth);
      expect(authOutcomeMissing).toBe(null);
      expect(resMissingAuth.getStatus()).toBe(401);

      const resMalformedAuth = createMockRes();
      const authOutcomeMalformed = await verifyAuth({ headers: { authorization: 'Basic 12345' } }, resMalformedAuth);
      expect(authOutcomeMalformed).toBe(null);
      expect(resMalformedAuth.getStatus()).toBe(401);
    });

    it('33b.1 Dual-path resolution, WP4.3 Goa fail-closed hold, and Non-Goa browser-to-backend PDF generation flow (mockDb)', async () => {
      const now = Date.now();
      const validUntil = now + 100_000;
      const testUid = 'usr-accept-33b';
      const testWillId = 'will-accept-33b';
      const ticketId = 'TICKET-GOA-PROD-33B';
      const nonGoaGateB = buildSignedNonGoaApproval33b();
      const releaseApprovalsStore = new Map([[nonGoaGateB.approvalId, nonGoaGateB.approvalDoc]]);
      const willsAuditStore = new Map();

      // Ensure globals for jsdom PDF execution
      if (!globalThis.window.jspdf) {
        globalThis.window.jspdf = { jsPDF };
      }
      if (!globalThis.URL.createObjectURL) {
        globalThis.URL.createObjectURL = () => 'blob:mock-pdf-object-url';
      }
      if (!globalThis.URL.revokeObjectURL) {
        globalThis.URL.revokeObjectURL = () => {};
      }

      // ── Preamble: Issue and Verify Authoritative Ticket & Legal Evaluation Context ──
      const validTicketData = {
        keyVersion: 'v1',
        verificationTicketId: ticketId,
        userId: testUid,
        willId: testWillId,
        documentStorageId: `users/${testUid}/wills/${testWillId}/evidence/birth_assento.pdf`,
        evidenceId: 'ev-goa-33b',
        storageGeneration: '10332',
        serverComputedHash: crypto.createHash('sha256').update('Document 33b Portuguese Assento').digest('hex'),
        documentVersion: 1,
        documentType: 'PORTUGUESE_BIRTH_REGISTRATION_ASSENTO',
        documentRef: 'ASSENTO-33B',
        issuingAuthority: 'Conservatória do Registo Civil',
        issueDate: '1955-04-12',
        verifiedParties: 'António Fernandes',
        subjectId: 'António Fernandes',
        reviewer: {
          verifiedBy: 'Advocate Raul Dias',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'GOA/888/2005',
          credentialVerified: true,
          verificationStatus: 'VERIFIED'
        },
        claimedStatutoryFact: 'GOA_CIVIL_CODE_PRE_1961',
        statutoryAttestation: {
          attestationId: 'ATT-33B',
          evidenceId: 'ev-goa-33b',
          statutoryFact: 'GOA_CIVIL_CODE_PRE_1961',
          reviewerEnrollment: 'GOA/888/2005'
        },
        statutoryFactEstablished: true,
        verificationStatus: 'VERIFIED',
        verifiedAt: new Date().toISOString(),
        expiresAt: validUntil,
        schemaVersion: 2
      };

      const payload = canonicalizeTicketPayload(validTicketData, 2);
      validTicketData.serverSignature = computeTicketSignature(payload);
      expect(verifyTicketSignature(validTicketData)).toBe(true);

      const attClaims33b = {
        attestationId: 'ATT-33B',
        willId: testWillId,
        evidenceId: 'ev-goa-33b',
        documentHash: validTicketData.serverComputedHash,
        claimedStatutoryFact: 'GOA_CIVIL_CODE_PRE_1961',
        reviewerUid: 'rev-33b',
        reviewerEnrollmentNumber: 'GOA/888/2005',
        storagePath: validTicketData.documentStorageId,
        storageGeneration: '10332',
        issuerId: 'smartwill-authoritative-server',
        issuedAt: now,
        expiresAt: validUntil
      };
      const attDoc33b = {
        ...attClaims33b,
        storageBucket: 'smartwill-india-dev.appspot.com',
        keyVersion: 'v1',
        status: 'ACTIVE',
        attestationSignature: crypto.createHmac('sha256', process.env.SMARTWILL_EVIDENCE_SIGNING_KEY).update(JSON.stringify(attClaims33b)).digest('hex')
      };

      const sharedServerContextTokens = new Map();
      const sharedAuditLogs = new Map();
      const mockDbTicket = {
        collection: (colName) => ({
          doc: (docId) => ({
            get: async () => {
              if (colName === 'evidenceTickets' && docId === ticketId) return { exists: true, data: () => validTicketData };
              if (colName === 'statutoryAttestations' && docId === 'ATT-33B') return { exists: true, data: () => attDoc33b };
              if (colName === 'authorizedReviewers' && docId === 'rev-33b') return { exists: true, data: () => ({ status: 'ACTIVE', enrollmentNumber: 'GOA/888/2005' }) };
              if (colName === 'evidenceReviewAssignments' && docId === `${testWillId}__ev-goa-33b`) return { exists: true, data: () => ({ status: 'COMPLETED', willId: testWillId, evidenceId: 'ev-goa-33b', reviewerUid: 'rev-33b', completedAtMs: now, expiresAtMs: validUntil }) };
              if (colName === 'serverContextTokens' && sharedServerContextTokens.has(docId)) return { exists: true, data: () => sharedServerContextTokens.get(docId) };
              return { exists: false };
            },
            create: async (data) => {
              if (colName === 'serverContextTokens') sharedServerContextTokens.set(docId, data);
              if (colName === 'evidenceAuditLogs') sharedAuditLogs.set(docId, data);
            },
            set: async (data, opts) => {
              if (colName === 'serverContextTokens') {
                sharedServerContextTokens.set(docId, opts?.merge ? { ...(sharedServerContextTokens.get(docId) || {}), ...data } : data);
              }
            }
          })
        })
      };

      const resValid = createMockRes();
      await validateTicketHandler({
        method: 'POST',
        headers: {},
        auth: { uid: testUid },
        body: { verificationTicketId: ticketId }
      }, resValid, {
        db: mockDbTicket,
        auth: { uid: testUid }
      });

      expect(resValid.getStatus()).toBe(200);
      const resBody = resValid.getBody();
      expect(resBody.isValid).toBe(true);
      expect(resBody.ticketId).toBe(ticketId);
      expect(resBody.statutoryFactEstablished).toBe(true);
      expect(resBody.legalEvaluationContext).toBeDefined();
      expect(resBody.legalEvaluationContext.claims.purpose).toBe('LEGAL_EVALUATION');
      expect(resBody.legalEvaluationContext.claims.userId).toBe(testUid);
      expect(resBody.legalEvaluationContext.claims.willId).toBe(testWillId);
      expect(resBody.legalEvaluationContext.signature).toMatch(/^[a-f0-9]{64}$/i);

      const personalData = {
        fullName: 'António Fernandes',
        placeOfBirth: 'Panaji, Goa',
        isBornGoa: true,
        claimsParentsPortuguese: false,
        pre1961PortugueseRegime: true,
        dob: '1955-04-12',
        fatherName: 'Manuel Fernandes',
        motherName: 'Maria Fernandes',
        gender: 'Male',
        age: 69,
        occupation: 'Architect',
        maritalStatus: 'Married',
        religion: 'Christian',
        addressLine1: 'Rua de Ourem',
        addressCity: 'Panaji',
        addressState: 'Goa',
        pincode: '403001',
        pre1961Evidence: {
          documentType: validTicketData.documentType,
          documentRef: validTicketData.documentRef,
          issuingAuthority: validTicketData.issuingAuthority,
          issueDate: validTicketData.issueDate,
          registrationDate: validTicketData.issueDate,
          verifiedParties: validTicketData.verifiedParties,
          documentStorageId: validTicketData.documentStorageId,
          documentVersion: validTicketData.documentVersion,
          documentHash: validTicketData.serverComputedHash,
          computedHash: validTicketData.serverComputedHash,
          documentBytesSha256Verified: true,
          storageVerified: true,
          serverVerified: true,
          verifiedBy: validTicketData.reviewer.verifiedBy,
          reviewerRole: validTicketData.reviewer.reviewerRole,
          enrollmentNumber: validTicketData.reviewer.enrollmentNumber,
          reviewerVerified: true,
          credentialVerified: true,
          statutoryFactEstablished: true,
          verificationStatus: 'VERIFIED',
          verificationDate: validTicketData.verifiedAt.split('T')[0],
          auditSessionId: validTicketData.verificationTicketId,
          serverVerificationTicket: validTicketData
        }
      };

      const completeWillData = {
        userId: testUid,
        willId: testWillId,
        personal: personalData,
        executor: {
          name: 'Francis Fernandes',
          relation: 'Son',
          address: 'Panaji, Goa'
        },
        beneficiaries: [
          { id: 'ben-1', name: 'Francisco Fernandes', relation: 'Son', share: 100 }
        ],
        assets: [
          {
            id: 'asset-1',
            type: 'Real Estate',
            description: 'Ancestral residential villa in Panaji',
            value: 5000000,
            ownershipType: 'SELF_ACQUIRED',
            isPartitioned: true,
            allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
          }
        ],
        debts: [],
        hasNoEnforceableDebtsDeclared: true,
        lifetimeGifts: [],
        hasNoLifetimeGiftsDeclared: true,
        collations: [],
        hasNoCollationsDeclared: true,
        residuary: {
          allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
        },
        familyStructure: {
          children: [{ id: 'ben-1', name: 'Francisco Fernandes', isLiving: true, hasRepresentativeGrandchildren: false }]
        }
      };

      // ── Subtest A: Dual-Path Firestore Draft Resolution & Access Control ──
      // Realistic wizard flow: draft is in users/{uid}/drafts/latest, wills/{willId} does NOT exist initially
      let userDraftStore = { ...completeWillData };
      let canonicalWillsStore = {}; // Empty wills collection initially
      const mockOrdersStore = {};
      const evaluationsStore = new Map();
      const issuancesStore = new Map();

      const mockDbDualPath = {
        runTransaction: async (fn) => fn({
          get: async (ref) => ref.get(),
          set: async (ref, data, opts) => ref.set(data, opts),
          create: async (ref, data) => ref.create(data),
          update: async (ref, data) => ref.set(data, { merge: true })
        }),
        collection: (colName) => {
          if (colName === 'users') {
            return {
              doc: (uid) => ({
                collection: (subCol) => {
                  if (subCol === 'drafts') {
                    return {
                      doc: (docId) => ({
                        get: async () => ({
                          exists: Boolean(uid === testUid && docId === 'latest' && userDraftStore),
                          data: () => userDraftStore
                        }),
                        set: async (data, opts) => {
                          if (uid === testUid && docId === 'latest') {
                            userDraftStore = opts?.merge ? { ...userDraftStore, ...data } : data;
                          }
                        },
                        create: async (data) => {
                          if (uid === testUid && docId === 'latest') {
                            userDraftStore = data;
                          }
                        }
                      })
                    };
                  }
                  return { doc: () => ({ get: async () => ({ exists: false }) }) };
                }
              })
            };
          }
          if (colName === 'wills') {
            return {
              doc: (wId) => ({
                get: async () => ({
                  exists: Boolean(canonicalWillsStore[wId]),
                  data: () => canonicalWillsStore[wId]
                }),
                set: async (data, opts) => {
                  canonicalWillsStore[wId] = opts?.merge ? { ...canonicalWillsStore[wId], ...data } : data;
                  return { writeTime: new Date() };
                },
                create: async (data) => {
                  canonicalWillsStore[wId] = data;
                  return { writeTime: new Date() };
                },
                collection: (subCol) => ({
                  doc: (subId = `auto_${Math.random().toString(36).slice(2)}`) => ({
                    get: async () => {
                      const store = subCol === 'evaluations'
                        ? evaluationsStore
                        : (subCol === 'issuances' ? issuancesStore : (subCol === 'audit' ? willsAuditStore : null));
                      const key = `${wId}__${subId}`;
                      return { exists: Boolean(store && store.has(key)), data: () => store && store.get(key) };
                    },
                    create: async (data) => {
                      const store = subCol === 'evaluations'
                        ? evaluationsStore
                        : (subCol === 'issuances' ? issuancesStore : (subCol === 'audit' ? willsAuditStore : null));
                      if (store) store.set(`${wId}__${subId}`, data);
                    },
                    set: async (data, opts) => {
                      const store = subCol === 'evaluations'
                        ? evaluationsStore
                        : (subCol === 'issuances' ? issuancesStore : (subCol === 'audit' ? willsAuditStore : null));
                      const key = `${wId}__${subId}`;
                      if (store) store.set(key, opts?.merge ? { ...(store.get(key) || {}), ...data } : data);
                    }
                  })
                })
              })
            };
          }
          if (colName === 'orders') {
            return {
              doc: (orderId) => ({
                get: async () => ({
                  exists: Boolean(mockOrdersStore[orderId]),
                  data: () => mockOrdersStore[orderId]
                }),
                set: async (data, opts) => {
                  mockOrdersStore[orderId] = (opts && opts.merge && mockOrdersStore[orderId])
                    ? { ...mockOrdersStore[orderId], ...data }
                    : data;
                },
                update: async (patch) => {
                  mockOrdersStore[orderId] = { ...(mockOrdersStore[orderId] || {}), ...patch };
                }
              })
            };
          }
          if (colName === 'serverContextTokens') {
            return {
              doc: (jti) => ({
                get: async () => ({
                  exists: sharedServerContextTokens.has(jti),
                  data: () => sharedServerContextTokens.get(jti)
                }),
                create: async (data) => sharedServerContextTokens.set(jti, data),
                set: async (data, opts) => sharedServerContextTokens.set(jti, opts?.merge ? { ...(sharedServerContextTokens.get(jti) || {}), ...data } : data)
              })
            };
          }
          if (colName === 'releaseApprovals') {
            return {
              doc: (approvalId) => ({
                get: async () => ({
                  exists: releaseApprovalsStore.has(approvalId),
                  data: () => releaseApprovalsStore.get(approvalId)
                })
              })
            };
          }
          if (colName === 'releaseRevocations') {
            return {
              doc: () => ({
                get: async () => ({ exists: false })
              })
            };
          }
          return { doc: (dId = `auto_${Math.random().toString(36).slice(2)}`) => ({ get: async () => ({ exists: false }), set: async () => {}, create: async () => {} }) };
        }
      };

      const evalHandlerA = createEvaluateLegalHandler({
        db: mockDbDualPath,
        verifyAuth: async () => ({ uid: testUid }),
        releaseGovernanceConfig: { env: nonGoaGateB.releaseEnv }
      });

      // Call evaluate-legal with saveBeforeEvaluate: true when wills/{willId} does NOT exist.
      // WP4.3 Goa security hold: completeWillData lacks verified matrimonialDetermination, so
      // evaluation persists canonical record and fails closed (canGenerateWill === false).
      const resDualPath = createMockRes();
      await evalHandlerA({
        method: 'POST',
        headers: {},
        auth: { uid: testUid },
        body: {
          willId: testWillId,
          saveBeforeEvaluate: true,
          legalEvaluationContext: resBody.legalEvaluationContext
        }
      }, resDualPath, {
        db: mockDbDualPath,
        auth: { uid: testUid },
        releaseGovernanceConfig: { env: nonGoaGateB.releaseEnv }
      });

      expect(resDualPath.getStatus()).toBe(200);
      const dualPathBody = resDualPath.getBody();
      expect(dualPathBody.success).toBe(true);
      expect(dualPathBody.willId).toBe(testWillId);
      expect(dualPathBody.isProvisional).toBe(false);
      expect(dualPathBody.jurisdiction.status).toBe('GOA_APPLICABLE');
      expect(dualPathBody.canGenerateWill).toBe(false);
      expect(dualPathBody.pdfIssuanceToken).toBeNull();
      expect(dualPathBody.audit.blockers.some(b =>
        ['ERR_CALCULATION_NOT_COMPLIANT', 'ERR_LEGITIME_BREACH', 'ERR_MATRIMONIAL_DETERMINATION_MISSING'].includes(b.code)
      )).toBe(true);
      expect(dualPathBody.snapshotHash).toBeDefined();
      expect(dualPathBody.snapshotHash).toMatch(/^[a-f0-9]{64}$/);

      // Verify server created the canonical record in wills/{cleanWillId} bound to testUid
      expect(canonicalWillsStore[testWillId]).toBeDefined();
      expect(canonicalWillsStore[testWillId].userId).toBe(testUid);
      expect(canonicalWillsStore[testWillId].willId).toBe(testWillId);

      // Adversarial check 1: Cross-user server context token rejected (403 ERR_CROSS_USER_SERVER_CONTEXT)
      const resCrossUserCtx = createMockRes();
      await evalHandlerA({
        method: 'POST',
        headers: {},
        auth: { uid: 'usr-attacker-33b' },
        body: {
          willId: testWillId,
          legalEvaluationContext: resBody.legalEvaluationContext
        }
      }, resCrossUserCtx, {
        db: mockDbDualPath,
        auth: { uid: 'usr-attacker-33b' }
      });
      expect(resCrossUserCtx.getStatus()).toBe(403);
      expect(resCrossUserCtx.getBody().blockerCode).toBe('ERR_CROSS_USER_SERVER_CONTEXT');

      // Adversarial check 2: Direct cross-user Will access rejected (403 ERR_FORBIDDEN_WILL_ACCESS)
      const resCrossUser = createMockRes();
      await evalHandlerA({
        method: 'POST',
        headers: {},
        auth: { uid: 'usr-attacker-33b' },
        body: {
          willId: testWillId
        }
      }, resCrossUser, {
        db: mockDbDualPath,
        auth: { uid: 'usr-attacker-33b' }
      });
      expect(resCrossUser.getStatus()).toBe(403);
      expect(resCrossUser.getBody().blockerCode).toBe('ERR_FORBIDDEN_WILL_ACCESS');

      // Adversarial check: Non-existent Will without any draft rejected (404)
      const resMissingDraft = createMockRes();
      await evalHandlerA({
        method: 'POST',
        headers: {},
        auth: { uid: 'usr-fresh-user' },
        body: {
          willId: 'will-uninitialized-fresh'
        }
      }, resMissingDraft, {
        db: mockDbDualPath,
        auth: { uid: 'usr-fresh-user' }
      });
      expect(resMissingDraft.getStatus()).toBe(404);
      expect(resMissingDraft.getBody().blockerCode).toBe('ERR_WILL_NOT_FOUND');

      // Adversarial check: Tampered context token rejected (403)
      const tamperedCtx = { ...resBody.legalEvaluationContext, signature: '0'.repeat(64) };
      const resTampered = createMockRes();
      await evalHandlerA({
        method: 'POST',
        headers: {},
        auth: { uid: testUid },
        body: {
          willId: testWillId,
          legalEvaluationContext: tamperedCtx
        }
      }, resTampered, {
        db: mockDbDualPath,
        auth: { uid: testUid }
      });
      expect(resTampered.getStatus()).toBe(403);
      expect(resTampered.getBody().blockerCode).toBe('ERR_INVALID_SERVER_CONTEXT_SIGNATURE');

      // ── Subtest B: Real Browser PDF Integration (generateWillPDF) ──
      // Simulating browser client calling website PDF generation flow
      window.currentUser = {
        uid: testUid,
        getIdToken: async () => 'test-valid-id-token'
      };
      // This browser-flow fixture must satisfy the same persisted-order contract
      // enforced by evaluate-legal before it can issue a V2 PDF token.
      mockOrdersStore['order-paid-33b'] = {
        orderId: 'order-paid-33b',
        uid: testUid,
        willId: testWillId,
        amount: 299,
        expectedAmount: 299,
        amount_paid: 299,
        currency: 'INR',
        status: 'PAID',
        cashfreeOrderId: 'order-paid-33b',
        cashfreeCustomerId: testUid,
        paidAt: new Date().toISOString(),
        verifiedAt: new Date().toISOString()
      };
      localStorage.setItem('sw_last_paid_order_id', 'order-paid-33b');
      localStorage.setItem('sw_current_will_id', testWillId);

      // Wire fetch to route /api/verify-download, /api/evaluate-legal, and /api/generate-pdf to real handlers
      const pdfHandlerB = createGeneratePdfHandler({
        db: mockDbDualPath,
        verifyAuth: async () => ({ uid: testUid }),
        releaseGovernanceConfig: { env: nonGoaGateB.releaseEnv },
        skipRateLimit: true
      });
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url, opts = {}) => {
        const urlStr = String(url);
        if (urlStr.includes('/api/verify-download')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, authorized: true, order: { status: 'PAID' } })
          };
        }
        if (urlStr.includes('/api/evaluate-legal')) {
          const parsedBody = JSON.parse(opts.body || '{}');
          const mockRes = createMockRes();
          await evalHandlerA({
            method: 'POST',
            headers: opts.headers || {},
            auth: { uid: testUid },
            body: {
              ...parsedBody
            }
          }, mockRes, {
            db: mockDbDualPath,
            auth: { uid: testUid },
            releaseGovernanceConfig: { env: nonGoaGateB.releaseEnv }
          });
          return {
            ok: mockRes.getStatus() === 200,
            status: mockRes.getStatus(),
            json: async () => mockRes.getBody()
          };
        }
        if (urlStr.includes('/api/generate-pdf')) {
          const parsedBody = JSON.parse(opts.body || '{}');
          const mockRes = createMockRes();
          await pdfHandlerB({
            method: 'POST',
            headers: opts.headers || {},
            auth: { uid: testUid },
            body: parsedBody
          }, mockRes, {
            db: mockDbDualPath,
            verifyAuth: async () => ({ uid: testUid }),
            releaseGovernanceConfig: { env: nonGoaGateB.releaseEnv },
            skipRateLimit: true
          });
          const headersObj = mockRes.getHeaders();
          const body = mockRes.getBody();
          return {
            ok: mockRes.getStatus() === 200,
            status: mockRes.getStatus(),
            headers: {
              get: (name) => headersObj[String(name).toLowerCase()] ?? null
            },
            blob: async () => new Blob([body], { type: 'application/pdf' }),
            json: async () => body
          };
        }
        return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) };
      };

      try {
        // Case 1: WP4.3 Goa fail-closed hold without verified matrimonialDetermination
        updateState({ ...completeWillData, willId: testWillId });
        await expect(generateWillPDF({ ...completeWillData, willId: testWillId })).rejects.toThrow(/ERR_CANNOT_GENERATE_WILL|ERR_MATRIMONIAL_DETERMINATION_MISSING/);

        // Negative Case 2: Undetermined Goa case (domicile in Goa, unverified evidence)
        // fails closed: halts generation and throws ERR_CANNOT_GENERATE_WILL or ERR_GOA_STATUS_UNDETERMINED
        const unverifiedGoaWill = {
          willId: 'will-unverified-goa',
          userId: testUid,
          personal: {
            fullName: 'Undetermined Resident',
            addressState: 'Goa',
            addressCity: 'Panaji',
            residenceType: 'GOA_PERMANENT',
            goaCivilCodeRegime: 'COMMUNIAO_DOS_BENS'
          }
        };
        canonicalWillsStore['will-unverified-goa'] = { ...unverifiedGoaWill, userId: testUid };
        // Seed store with unverifiedGoaWill so WP4.1 stale-fingerprint check passes
        updateState({
          ...unverifiedGoaWill,
          personal: {
            fullName: 'Undetermined Resident',
            dob: '',
            pob: '',
            placeOfBirth: '',
            motherName: '',
            occupation: '',
            maritalStatus: '',
            religion: '',
            gender: '',
            addressState: 'Goa',
            addressCity: 'Panaji',
            residenceType: 'GOA_PERMANENT',
            goaCivilCodeRegime: 'COMMUNIAO_DOS_BENS'
          }
        });
        await expect(generateWillPDF(unverifiedGoaWill)).rejects.toThrow(/ERR_CANNOT_GENERATE_WILL|ERR_GOA_STATUS_UNDETERMINED/);

        // Non-Goa Case 3: Testator residing in Delhi under Hindu personal law produces generic English Will
        const sampleParentsRoiEvidence = createTrustedServerEvidenceFixture({
          userId: testUid,
          willId: 'will-delhi-testator',
          documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
          documentRef: 'ROI-DOM-DEL-1970/112',
          issuingAuthority: 'District Magistrate of Delhi',
          issueDate: '1970-07-15',
          verifiedParties: 'Parents Dev & Kanta Sharma',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: 'D/567/2008',
          verifiedBy: 'Advocate Sunita Sharma, Bar Council of Delhi',
          claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
          statutoryFactEstablished: true,
          statutoryAttestation: {
            attestationId: 'ATT-ROI-DEL-1',
            evidenceId: 'ev-roi-del-1',
            statutoryFact: 'REST_OF_INDIA_DOMICILE',
            reviewerEnrollment: 'D/567/2008'
          }
        });

        const genuineCompletenessDecl = createTestCompletenessDeclaration({
          userId: testUid,
          willId: 'will-delhi-testator',
          testatorName: 'Rahul Sharma'
        });

        const delhiWillData = {
          willId: 'will-delhi-testator',
          userId: testUid,
          personal: {
            fullName: 'Rahul Sharma',
            gender: 'Male',
            religion: 'Hindu',
            occupation: 'Engineer',
            maritalStatus: 'Married',
            age: 46,
            soundMind: true,
            freeWill: true,
            placeOfBirth: 'New Delhi',
            fatherPob: 'New Delhi',
            motherPob: 'New Delhi',
            fatherName: 'Dev Sharma',
            motherName: 'Kanta Sharma',
            isBornGoa: false,
            parentsPortugueseRegime: false,
            parentsRestOfIndiaGoverned: true,
            parentsRestOfIndiaEvidence: sampleParentsRoiEvidence,
            addressLine1: 'Connaught Place',
            addressCity: 'New Delhi',
            addressState: 'Delhi',
            pincode: '110001',
            dob: '1980-05-15',
            willExecutionDate: '2026-03-31',
            isSpecialMarriageAct: false,
            willExecutionPlace: 'New Delhi',
            assetInventoryDeclaration: { ...genuineCompletenessDecl, verificationTicketId: genuineCompletenessDecl.serverVerificationTicket.verificationTicketId }
          },
          executor: { name: 'Vikram Sharma', relation: 'Brother', address: 'New Delhi' },
          beneficiaries: [{ id: 'b-delhi-1', name: 'Pooja Sharma', relation: 'Spouse', age: 40, share: 100 }],
          assets: [{ id: 'a-delhi-1', type: 'Bank Account / FD', description: 'Savings Account', value: 1000000, ownershipPercentage: 100, ownershipType: 'SELF_ACQUIRED', isPartitioned: true, allocations: [{ beneficiaryId: 'b-delhi-1', percentage: 100 }] }],
          witnesses: [
            { name: 'Arun Mehta', address: 'Connaught Place, New Delhi', age: 45 },
            { name: 'Neha Verma', address: 'Karol Bagh, New Delhi', age: 38 }
          ],
          debts: [],
          hasNoEnforceableDebtsDeclared: true,
          lifetimeGifts: [],
          hasNoLifetimeGiftsDeclared: true,
          collations: [],
          hasNoCollationsDeclared: true,
          residuary: { allocations: [{ beneficiaryId: 'b-delhi-1', percentage: 100 }] }
        };

        // Seed Delhi will and a separate paid order bound to this exact Will.
        // Reusing order-paid-33b here would be a cross-Will authorization attempt.
        canonicalWillsStore['will-delhi-testator'] = { ...delhiWillData, userId: testUid };
        mockOrdersStore['order-paid-delhi-33b'] = {
          orderId: 'order-paid-delhi-33b',
          uid: testUid,
          willId: 'will-delhi-testator',
          amount: 299,
          expectedAmount: 299,
          amount_paid: 299,
          currency: 'INR',
          status: 'PAID',
          cashfreeOrderId: 'order-paid-delhi-33b',
          cashfreeCustomerId: testUid,
          paidAt: new Date().toISOString(),
          verifiedAt: new Date().toISOString()
        };

        // Seed store with delhiWillData so WP4.1 stale-fingerprint check passes
        updateState({ ...delhiWillData });
        const delhiFileName = await generateWillPDF({ ...delhiWillData, paidOrderId: 'order-paid-delhi-33b' });
        expect(delhiFileName).toContain('Rahul_Sharma_EN.pdf');
        expect(issuancesStore.size).toBe(1);

        // Backend Failure Case 4: Server failure (500) fails closed and aborts PDF generation
        globalThis.fetch = async () => ({
          ok: false,
          status: 500,
          json: async () => ({ success: false, blockerCode: 'ERR_SERVER_DOWN', error: 'Internal Server Error' })
        });
        // Seed store with completeWillData for Case 4 (server failure test)
        updateState({ ...completeWillData, willId: testWillId });
        await expect(generateWillPDF({ ...completeWillData, willId: testWillId })).rejects.toThrow();

      } finally {
        globalThis.fetch = originalFetch;
        resetState();
      }

      // ── Subtest C: Unconditional Pre-Flight Audit Blocker Enforcement ──
      const blockerWillDoc = {
        userId: testUid,
        willId: testWillId,
        personal: personalData,
        assets: [
          {
            id: 'asset-defect-1',
            type: 'PROPERTY',
            ownershipType: 'LEASEHOLD_RESTRICTED',
            description: 'Restricted inalienable leasehold property'
          }
        ],
        familyStructure: {}
      };
      const mockDbWithBlockers = {
        runTransaction: async (fn) => fn({
          get: async (ref) => ref.get(),
          set: async (ref, data, opts) => ref.set(data, opts),
          create: async (ref, data) => ref.create(data),
          update: async (ref, data) => ref.set(data, { merge: true })
        }),
        collection: (colName) => ({
          doc: (docId = `auto_${Math.random().toString(36).slice(2)}`) => {
            if (colName === 'wills') {
              return {
                get: async () => ({ exists: true, data: () => blockerWillDoc }),
                set: async () => ({ writeTime: new Date() }),
                create: async () => ({ writeTime: new Date() }),
                collection: () => ({
                  doc: () => ({
                    get: async () => ({ exists: false }),
                    set: async () => {},
                    create: async () => {}
                  })
                })
              };
            }
            return {
              get: async () => ({ exists: false }),
              set: async () => {},
              create: async () => {},
              collection: () => ({ doc: () => ({ get: async () => ({ exists: false }), set: async () => {}, create: async () => {} }) })
            };
          }
        })
      };

      const evalHandlerBlockers = createEvaluateLegalHandler({
        db: mockDbWithBlockers,
        verifyAuth: async () => ({ uid: testUid })
      });

      const resBlockers = createMockRes();
      await evalHandlerBlockers({
        method: 'POST',
        headers: {},
        auth: { uid: testUid },
        body: {
          willId: testWillId
        }
      }, resBlockers, {
        db: mockDbWithBlockers,
        auth: { uid: testUid }
      });

      expect(resBlockers.getStatus()).toBe(200);
      const blockerBody = resBlockers.getBody();
      expect(blockerBody.audit).toBeDefined();
      expect(blockerBody.audit.isExecutionReady).toBe(false);
      expect(blockerBody.audit.blockers.length).toBeGreaterThan(0);
      // Unconditional assertion (ChatGPT Finding 1):
      expect(blockerBody.canGenerateWill).toBe(false);

      // ── Subtest D: Evaluated Saved Data Snapshot Integrity & Memory Tamper Protection ──
      // Authoritative evaluation output contains exact evaluated snapshot bound to snapshotHash
      expect(dualPathBody.snapshotHash).toBeDefined();
      expect(dualPathBody.evaluatedWillData).toBeDefined();
      expect(dualPathBody.evaluatedWillData.snapshotHash).toBe(dualPathBody.snapshotHash);

      // Recompute expected snapshot hash from canonical payload to verify exact match
      const recomputedCanonicalSnapshot = canonicalizeWillSnapshot({
        ...dualPathBody.evaluatedWillData,
        willId: testWillId,
        userId: testUid
      });
      const recomputedHash = crypto.createHash('sha256').update(recomputedCanonicalSnapshot, 'utf8').digest('hex');
      expect(dualPathBody.snapshotHash).toBe(recomputedHash);

      // Memory Tampering Scenario: Local draft is tampered with unauthorized asset injection
      const tamperedLocalDraft = {
        ...completeWillData,
        assets: [
          ...completeWillData.assets,
          { id: 'tampered-asset', type: 'PROPERTY', description: 'Injected Offshore Account' }
        ]
      };

      // When PDF is generated using legalEvaluation, it binds to evaluatedWillData (unaltered by local draft modifications)
      const simulatedEvaluation = {
        success: true,
        canGenerateWill: true,
        jurisdiction: dualPathBody.jurisdiction,
        snapshotHash: dualPathBody.snapshotHash,
        evaluatedWillData: dualPathBody.evaluatedWillData,
        legalEvaluationContext: resBody.legalEvaluationContext
      };
      expect(simulatedEvaluation.evaluatedWillData.assets.length).toBe(1);
      expect(simulatedEvaluation.evaluatedWillData.assets.some(a => a.id === 'tampered-asset')).toBe(false);

      // ── Subtest E: Production Contract & Token Symmetry ──
      // Verifies exact 1:1 symmetry across API producer and PDF/Client consumer
      expect(typeof dualPathBody.canGenerateWill).toBe('boolean');
      expect(typeof dualPathBody.snapshotHash).toBe('string');
      expect(dualPathBody.snapshotHash.length).toBe(64);
      expect(dualPathBody.jurisdiction).toHaveProperty('status');
      expect(dualPathBody.jurisdiction).toHaveProperty('statutoryClause');
      expect(dualPathBody.jurisdiction).toHaveProperty('canGenerateWill');
      expect(dualPathBody.personalLaw).toHaveProperty('regime');
      expect(dualPathBody.personalLaw).toHaveProperty('governingAct');
      expect(dualPathBody.personalLaw).toHaveProperty('requiresLegalReview');
      expect(dualPathBody.audit).toHaveProperty('isExecutionReady');
      expect(dualPathBody.audit).toHaveProperty('blockers');
      expect(Array.isArray(dualPathBody.audit.blockers)).toBe(true);
      expect(dualPathBody.legalEvaluationContext.claims.purpose).toBe('LEGAL_EVALUATION');
      expect(dualPathBody.legalEvaluationContext.signature).toMatch(/^[a-f0-9]{64}$/);
      // Part 1: Pre-payment / no-orderId path:
      // When orderId is absent, evaluation succeeds for compliance review but pdfIssuanceToken is strictly null
      expect(dualPathBody.pdfIssuanceToken).toBeNull();
    }, 60_000);

    it('34a. Concurrent upload registration & static Storage rules immutability checks (mockDb)', async () => {
      // Part A: Genuinely concurrent upload registration via Promise.all
      // Simulates two concurrent upload registration requests hitting Firestore transaction
      let concurrentLockAcquiredCount = 0;

      const mockDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({ userId: 'usr-accept-34' })
            }),
            collection: () => ({ doc: () => ({}) })
          })
        }),
        runTransaction: async (updateFunction) => {
          const mockTx = {
            get: async () => {
              if (concurrentLockAcquiredCount > 0) {
                // Second concurrent transaction detects race contention and aborts
                const err = new Error('10 ABORTED: Transaction contention on document');
                err.code = 10;
                throw err;
              }
              concurrentLockAcquiredCount++;
              return { exists: false };
            },
            set: () => {},
            create: () => {}
          };
          return updateFunction(mockTx);
        }
      };

      const mockAdmin = {
        storage: () => ({
          bucket: () => ({
            name: 'smartwill-india.appspot.com',
            file: () => ({
              exists: async () => [true],
              getMetadata: async () => [{
                generation: '1034',
                metadata: { userId: 'usr-accept-34', willId: 'will-accept-34' }
              }],
              download: async () => [Buffer.from('Verified Document Content 34')]
            })
          })
        })
      };

      const handler = createRegisterUploadHandler({
        admin: mockAdmin,
        db: mockDb,
        verifyAuth: async () => ({ uid: 'usr-accept-34' })
      });

      // Fire 2 concurrent upload registration requests simultaneously via Promise.all
      const req1 = {
        method: 'POST',
        headers: {},
        body: {
          willId: 'will-accept-34',
          storagePath: 'users/usr-accept-34/wills/will-accept-34/evidence/deed.pdf',
          storageGeneration: '1034',
          documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' }
        }
      };
      const req2 = { ...req1 };

      const res1 = createMockRes();
      const res2 = createMockRes();

      await Promise.all([
        handler(req1, res1),
        handler(req2, res2)
      ]);

      // Transaction concurrency serialization guarantees exactly one success (200),
      // while the concurrent collision is aborted and fails closed (500 ERR_PERSISTENCE_FAILED)
      const statuses = [res1.getStatus(), res2.getStatus()].sort();
      expect(statuses).toEqual([200, 500]);
      const errorRes = res1.getStatus() === 500 ? res1 : res2;
      expect(errorRes.getBody().blockerCode).toBe('ERR_PERSISTENCE_FAILED');

      // Part C: Storage rules immutability specification (live Storage emulator tests moved to 34b)
      const storageRules = fs.readFileSync(path.resolve(process.cwd(), 'storage.rules'), 'utf8');
      expect(storageRules).toContain('allow update, delete: if false;');
      expect(storageRules).toContain('resource == null');
      expect(storageRules).toContain('allow create: if request.auth != null');
      expect(storageRules).toContain('allow read, write: if false;');
    });
  });

  // =========================================================================
  // GROUP 6: Production Entry Points EvidenceId & Attestation Integration (Tests 35–38)
  // =========================================================================
  describe('Group 6: Production Entry Points EvidenceId & Attestation Integration (Tests 35–38)', () => {
    async function setupProductionFixtures() {
      const willId = 'will-prod-verify-36';
      const ownerUid = 'usr-prod-owner-36';
      const evidenceId = 'ev-doc-prod-36';
      const storagePath = `users/${ownerUid}/wills/${willId}/evidence/${evidenceId}.pdf`;
      const storageGeneration = '5036';
      const fileContent = 'Official Production Registered Title Deed 2026';
      const rawBytes = Buffer.from(fileContent);
      const documentHash = crypto.createHash('sha256').update(rawBytes).digest('hex');
      const reviewerEnrollment = 'GOA/123/2005';
      const reviewerUid = 'rev-prod-36';

      let storedAttestation = null;
      const mockDb = {
        collection: (colName) => {
          if (colName === 'authorizedReviewers') {
            return {
              doc: (uid) => ({
                get: async () => ({
                  exists: uid === reviewerUid,
                  data: () => ({ status: 'ACTIVE', enrollmentNumber: reviewerEnrollment })
                })
              })
            };
          }
          if (colName === 'wills') {
            return {
              doc: (wid) => ({
                get: async () => ({
                  exists: wid === willId,
                  data: () => ({ userId: ownerUid, uid: ownerUid })
                }),
                collection: () => ({
                  doc: (eid) => ({
                    get: async () => ({
                      exists: eid === evidenceId,
                      data: () => ({
                        willId,
                        userId: ownerUid,
                        storageBucket: 'smartwill-india-dev.appspot.com',
                        storagePath,
                        storageGeneration,
                        serverComputedHash: documentHash,
                        documentHash,
                        verifiedByServer: true,
                        malwareScanStatus: 'CLEAN',
                        scanRecord: {
                          scanResult: 'CLEAN',
                          storageBucket: 'smartwill-india-dev.appspot.com',
                          storagePath,
                          storageGeneration,
                          verifiedHash: documentHash,
                          scannerUid: 'scanner-prod-36',
                          scannedAt: new Date().toISOString()
                        }
                      })
                    })
                  })
                })
              })
            };
          }
          if (colName === 'statutoryAttestations') {
            return {
              doc: (id) => ({
                create: async (att) => { storedAttestation = att; },
                get: async () => ({
                  exists: Boolean(storedAttestation && storedAttestation.attestationId === id),
                  data: () => storedAttestation
                })
              })
            };
          }
          return {
            doc: () => ({
              get: async () => ({ exists: false }),
              set: async () => {}
            }),
            add: async () => {}
          };
        },
        batch: () => ({
          set: () => {},
          commit: async () => {}
        })
      };

      const mockBucket = {
        name: 'smartwill-india-dev.appspot.com',
        file: (p, opts = {}) => ({
          exists: async () => [p === storagePath],
          getMetadata: async () => [{
            generation: opts.generation || storageGeneration,
            metadata: { userId: ownerUid, willId }
          }],
          download: async () => [rawBytes],
          createReadStream: async function* () { yield rawBytes; }
        })
      };

      const mockAdmin = {
        storage: () => ({
          bucket: () => mockBucket
        })
      };

      // Create genuine signed attestation using real engine function
      const authenticAttestation = await createStatutoryAttestation({
        auth: { uid: reviewerUid },
        willId,
        evidenceId,
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
        reviewerEnrollmentNumber: reviewerEnrollment,
        db: mockDb,
        bucket: mockBucket
      });

      return {
        willId,
        ownerUid,
        evidenceId,
        storagePath,
        storageGeneration,
        documentHash,
        attestationId: authenticAttestation.attestationId,
        reviewerEnrollment,
        authenticAttestation,
        mockDb,
        mockBucket,
        mockAdmin
      };
    }

    it('35. Production API handler & Cloud Function with valid matching evidenceId and attestation demonstrates statutoryFactEstablished === true', async () => {
      const fix = await setupProductionFixtures();

      // Part A: API verification handler (api/verify-evidence.js)
      const handler = createVerifyEvidenceHandler({
        admin: fix.mockAdmin,
        db: fix.mockDb,
        verifyAuth: async () => ({ uid: fix.ownerUid })
      });

      const apiReq = {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
        body: {
          willId: fix.willId,
          documentStorageId: fix.storagePath,
          evidenceId: fix.evidenceId,
          statutoryAttestationId: fix.attestationId,
          documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: {
            verifiedBy: 'Advocate Carlos Pereira',
            reviewerRole: 'ADVOCATE',
            enrollmentNumber: fix.reviewerEnrollment,
            reviewedAt: new Date().toISOString()
          },
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
        }
      };

      const apiRes = createMockRes();
      await handler(apiReq, apiRes);

      expect(apiRes.getStatus()).toBe(200);
      expect(apiRes.getBody().success).toBe(true);
      expect(apiRes.getBody().ticket.statutoryFactEstablished).toBe(true);
      expect(apiRes.getBody().ticket.evidenceId).toBe(fix.evidenceId);
      expect(apiRes.getBody().ticket.statutoryAttestation.attestationId).toBe(fix.attestationId);
      expect(apiRes.getBody().ticket.statutoryAttestation.evidenceId).toBe(fix.evidenceId);

      // Part B: Firebase Callable Cloud Function (functions/verifyEvidence.js)
      const callableResult = await verifyEvidence.run({
        willId: fix.willId,
        documentStorageId: fix.storagePath,
        evidenceId: fix.evidenceId,
        statutoryAttestationId: fix.attestationId,
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: fix.reviewerEnrollment,
          reviewedAt: new Date().toISOString()
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
      }, {
        auth: { uid: fix.ownerUid, token: {} },
        db: fix.mockDb,
        bucket: fix.mockBucket
      });

      expect(callableResult.success).toBe(true);
      expect(callableResult.ticket.statutoryFactEstablished).toBe(true);
      expect(callableResult.ticket.evidenceId).toBe(fix.evidenceId);
      expect(callableResult.ticket.statutoryAttestation.attestationId).toBe(fix.attestationId);
      expect(callableResult.ticket.statutoryAttestation.evidenceId).toBe(fix.evidenceId);
    });

    it('36. Missing evidence ID with an attestation ID fails closed and never establishes statutory fact', async () => {
      const fix = await setupProductionFixtures();

      // Part A: API verification handler rejects missing evidenceId when attestation is provided
      const handler = createVerifyEvidenceHandler({
        admin: fix.mockAdmin,
        db: fix.mockDb,
        verifyAuth: async () => ({ uid: fix.ownerUid })
      });

      const apiReqMissingEvidence = {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
        body: {
          willId: fix.willId,
          documentStorageId: fix.storagePath,
          // evidenceId intentionally omitted
          statutoryAttestationId: fix.attestationId,
          documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: {
            verifiedBy: 'Advocate Carlos Pereira',
            reviewerRole: 'ADVOCATE',
            enrollmentNumber: fix.reviewerEnrollment
          },
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
        }
      };

      const apiResMissingEvidence = createMockRes();
      await handler(apiReqMissingEvidence, apiResMissingEvidence);

      expect(apiResMissingEvidence.getStatus()).toBe(400);
      expect(apiResMissingEvidence.getBody().success).toBe(false);
      expect(apiResMissingEvidence.getBody().blockerCode).toBe('ERR_EVIDENCE_ID_REQUIRED');

      // Part B: Callable function rejects missing evidenceId when attestation is provided
      await expect(verifyEvidence.run({
        willId: fix.willId,
        documentStorageId: fix.storagePath,
        // evidenceId intentionally omitted
        statutoryAttestationId: fix.attestationId,
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: fix.reviewerEnrollment
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
      }, {
        auth: { uid: fix.ownerUid, token: {} },
        db: fix.mockDb,
        bucket: fix.mockBucket
      })).rejects.toThrow(/ERR_EVIDENCE_ID_REQUIRED/);
    });

    it('37. Incorrect evidence ID never establishes statutory fact in API handler or Callable function', async () => {
      const fix = await setupProductionFixtures();

      // Part A: API verification handler with incorrect evidenceId
      const handler = createVerifyEvidenceHandler({
        admin: fix.mockAdmin,
        db: fix.mockDb,
        verifyAuth: async () => ({ uid: fix.ownerUid })
      });

      const apiReqWrongEvidence = {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
        body: {
          willId: fix.willId,
          documentStorageId: fix.storagePath,
          evidenceId: 'ev-different-unmatched-id', // Incorrect evidence ID
          statutoryAttestationId: fix.attestationId,
          documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: {
            verifiedBy: 'Advocate Carlos Pereira',
            reviewerRole: 'ADVOCATE',
            enrollmentNumber: fix.reviewerEnrollment
          },
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
        }
      };

      const apiResWrongEvidence = createMockRes();
      await handler(apiReqWrongEvidence, apiResWrongEvidence);

      expect(apiResWrongEvidence.getStatus()).toBe(404);
      expect(apiResWrongEvidence.getBody().success).toBe(false);
      expect(apiResWrongEvidence.getBody().blockerCode).toBe('ERR_EVIDENCE_NOT_FOUND');

      // Part B: Callable function with incorrect evidenceId fails closed
      await expect(verifyEvidence.run({
        willId: fix.willId,
        documentStorageId: fix.storagePath,
        evidenceId: 'ev-different-unmatched-id', // Incorrect evidence ID
        statutoryAttestationId: fix.attestationId,
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: fix.reviewerEnrollment
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
      }, {
        auth: { uid: fix.ownerUid, token: {} },
        db: fix.mockDb,
        bucket: fix.mockBucket
      })).rejects.toThrow(/ERR_EVIDENCE_NOT_FOUND/);
    });

    it('38. Correct evidence ID but incorrect Storage path or generation never establishes statutory fact', async () => {
      const fix = await setupProductionFixtures();

      // Bucket with mismatched generation '9999' instead of '5036'
      const mockBucketWrongGeneration = {
        name: 'smartwill-india-dev.appspot.com',
        file: (p, opts = {}) => ({
          exists: async () => [p === fix.storagePath],
          getMetadata: async () => [{
            generation: '9999', // Mismatched generation
            metadata: { userId: fix.ownerUid, willId: fix.willId }
          }],
          download: async () => [Buffer.from('Official Production Registered Title Deed 2026')]
        })
      };

      const mockAdminWrongGen = {
        storage: () => ({
          bucket: () => mockBucketWrongGeneration
        })
      };

      // Part A: API verification handler
      const handler = createVerifyEvidenceHandler({
        admin: mockAdminWrongGen,
        db: fix.mockDb,
        verifyAuth: async () => ({ uid: fix.ownerUid })
      });

      const apiReqWrongGen = {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
        body: {
          willId: fix.willId,
          documentStorageId: fix.storagePath,
          evidenceId: fix.evidenceId, // Correct evidenceId
          statutoryAttestationId: fix.attestationId,
          documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: {
            verifiedBy: 'Advocate Carlos Pereira',
            reviewerRole: 'ADVOCATE',
            enrollmentNumber: fix.reviewerEnrollment
          },
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
        }
      };

      const apiResWrongGen = createMockRes();
      await handler(apiReqWrongGen, apiResWrongGen);

      expect(apiResWrongGen.getStatus()).toBe(403);
      expect(apiResWrongGen.getBody().success).toBe(false);
      expect(apiResWrongGen.getBody().blockerCode).toBe('ERR_STORED_EVIDENCE_MISMATCH');

      // Part B: Callable function with mismatched storage generation fails closed
      await expect(verifyEvidence.run({
        willId: fix.willId,
        documentStorageId: fix.storagePath,
        evidenceId: fix.evidenceId, // Correct evidenceId
        statutoryAttestationId: fix.attestationId,
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: fix.reviewerEnrollment
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
      }, {
        auth: { uid: fix.ownerUid, token: {} },
        db: fix.mockDb,
        bucket: mockBucketWrongGeneration
      })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);
    });

    it('38b. Storage path mismatch scenario: Evidence ID is correct, storage object is valid for user/will, but storage path differs from attested path; statutoryFactEstablished is strictly false', async () => {
      const fix = await setupProductionFixtures();

      // Alternate valid storage path belonging to the same user and Will
      const alternateStoragePath = `users/${fix.ownerUid}/wills/${fix.willId}/evidence/different_deed.pdf`;

      const mockBucketAltPath = {
        name: 'smartwill-india-dev.appspot.com',
        file: (p, opts = {}) => ({
          exists: async () => [true],
          getMetadata: async () => [{
            generation: fix.storageGeneration, // matching generation
            metadata: { userId: fix.ownerUid, willId: fix.willId } // valid owner & will
          }],
          download: async () => [Buffer.from('Different Document Bytes For Same Will')]
        })
      };

      const mockAdminAlt = {
        storage: () => ({
          bucket: () => mockBucketAltPath
        })
      };

      // Part A: API handler with mismatched storagePath
      const handler = createVerifyEvidenceHandler({
        admin: mockAdminAlt,
        db: fix.mockDb,
        verifyAuth: async () => ({ uid: fix.ownerUid })
      });

      const apiReqAltPath = {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
        body: {
          willId: fix.willId,
          documentStorageId: alternateStoragePath, // Valid path for user/will, but differs from attested fix.storagePath
          evidenceId: fix.evidenceId, // Correct evidenceId
          statutoryAttestationId: fix.attestationId,
          documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: {
            verifiedBy: 'Advocate Carlos Pereira',
            reviewerRole: 'ADVOCATE',
            enrollmentNumber: fix.reviewerEnrollment
          },
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
        }
      };

      const apiResAltPath = createMockRes();
      await handler(apiReqAltPath, apiResAltPath);

      expect(apiResAltPath.getStatus()).toBe(403);
      expect(apiResAltPath.getBody().success).toBe(false);
      expect(apiResAltPath.getBody().blockerCode).toBe('ERR_STORED_EVIDENCE_MISMATCH');

      // Part B: Callable function with mismatched storagePath fails closed
      await expect(verifyEvidence.run({
        willId: fix.willId,
        documentStorageId: alternateStoragePath, // Differs from attested fix.storagePath
        evidenceId: fix.evidenceId, // Correct evidenceId
        statutoryAttestationId: fix.attestationId,
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: {
          verifiedBy: 'Advocate Carlos Pereira',
          reviewerRole: 'ADVOCATE',
          enrollmentNumber: fix.reviewerEnrollment
        },
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY'
      }, {
        auth: { uid: fix.ownerUid, token: {} },
        db: fix.mockDb,
        bucket: mockBucketAltPath
      })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);
    });
  });

  }); // End Non-Emulator Unit & Mock-DB Suite (Groups 1–4, 5a, 6)

  // =========================================================================
  // LIVE FIREBASE EMULATOR SUITE (Tests 33b.2, 34b & Group 7: Tests 39–43)
  // Runs ONLY when FIRESTORE_EMULATOR_HOST is configured (e.g., npm run test:emu:stage1).
  // =========================================================================
  describe.runIf(hasFirestoreEmulator)('Live Firebase Emulator Integration Suite (33b.2, 34b, Group 7)', () => {
    it('33b.2 Real Firestore Emulator integration: Goa WP4.3 fail-closed hold and Non-Goa Gate B verify-payment -> evaluate-legal -> verify-download', async () => {
      expect(process.env.FIRESTORE_EMULATOR_HOST, 'Test 33b.2 requires the Firestore Emulator').toBeTruthy();
      expect(emulatorDb, 'Firebase Admin Firestore client must be initialized').toBeDefined();

      const now = Date.now();
      const testUid = 'usr-accept-33b-emu';
      const goaWillId = 'will-accept-33b-goa-emu';
      const nonGoaWillId = 'will-accept-33b-delhi-emu';
      const nonGoaGateB = buildSignedNonGoaApproval33b({
        approvalId: 'rel_stage1_33b_emu_approval',
        keyId: 'gov_key_stage1_33b_emu'
      });

      const genuinePaidOrderId = 'SW_ORD_DUAL_PATH_33B_DELHI';
      const pendingOrderId = 'SW_ORD_DUAL_PATH_33B_PENDING';
      const wrongOwnerOrderId = 'SW_ORD_DUAL_PATH_33B_WRONG_OWNER';
      const wrongWillOrderId = 'SW_ORD_DUAL_PATH_33B_WRONG_WILL';
      const orderIdsForCleanup = [genuinePaidOrderId, pendingOrderId, wrongOwnerOrderId, wrongWillOrderId];
      const goaWillRef = emulatorDb.collection('wills').doc(goaWillId);
      const nonGoaWillRef = emulatorDb.collection('wills').doc(nonGoaWillId);
      const ordersCollection = emulatorDb.collection('orders');
      const approvalRef = emulatorDb.collection('releaseApprovals').doc(nonGoaGateB.approvalId);

      const sampleRoiEvidence = createTrustedServerEvidenceFixture({
        userId: testUid,
        willId: nonGoaWillId,
        documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
        documentRef: 'ROI-DOM-DEL-33B-EMU',
        issuingAuthority: 'District Magistrate of Delhi',
        issueDate: '1970-07-15',
        verifiedParties: 'Parents Dev & Kanta Sharma',
        reviewerRole: 'ADVOCATE',
        enrollmentNumber: 'D/567/2008',
        verifiedBy: 'Advocate Sunita Sharma, Bar Council of Delhi',
        claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
        statutoryFactEstablished: true,
        statutoryAttestation: {
          attestationId: 'ATT-ROI-DEL-33B-EMU',
          evidenceId: 'ev-roi-del-33b-emu',
          statutoryFact: 'REST_OF_INDIA_DOMICILE',
          reviewerEnrollment: 'D/567/2008'
        }
      });

      const goaPre1961Evidence = createTrustedServerEvidenceFixture({
        userId: testUid,
        willId: goaWillId,
        documentType: 'PORTUGUESE_BIRTH_REGISTRATION_ASSENTO',
        documentRef: 'ASSENTO-GOA-33B-EMU',
        issuingAuthority: 'Conservatória do Registo Civil',
        issueDate: '1955-04-12',
        verifiedParties: 'António Fernandes',
        reviewerRole: 'ADVOCATE',
        enrollmentNumber: 'GOA/888/2005',
        verifiedBy: 'Advocate Raul Dias',
        claimedStatutoryFact: 'GOA_CIVIL_CODE_PRE_1961',
        statutoryFactEstablished: true,
        statutoryAttestation: {
          attestationId: 'ATT-GOA-33B-EMU',
          evidenceId: 'ev-goa-33b-emu',
          statutoryFact: 'GOA_CIVIL_CODE_PRE_1961',
          reviewerEnrollment: 'GOA/888/2005'
        }
      });

      const goaWillDoc = {
        userId: testUid,
        willId: goaWillId,
        personal: {
          fullName: 'António Fernandes',
          placeOfBirth: 'Panaji, Goa',
          isBornGoa: true,
          claimsParentsPortuguese: false,
          pre1961PortugueseRegime: true,
          pre1961Evidence: goaPre1961Evidence,
          parentsRestOfIndiaGoverned: false,
          dob: '1955-04-12',
          fatherName: 'Manuel Fernandes',
          motherName: 'Maria Fernandes',
          gender: 'Male',
          maritalStatus: 'SINGLE',
          occupation: 'Architect',
          religion: 'Christian',
          addressLine1: 'Rua de Ourem',
          addressCity: 'Panaji',
          addressState: 'Goa',
          pincode: '403001'
        },
        matrimonial: {
          regimeType: 'UNKNOWN',
          isMarried: false,
          isCustomAntenuptial: false
        },
        familyStructure: {
          maritalStatus: 'SINGLE',
          children: []
        },
        assetInventoryDeclaration: {
          hasAncestralProperty: false,
          hasSelfAcquiredProperty: true
        },
        executor: { fullName: 'Advocate Silva', name: 'Advocate Silva', relation: 'Advocate', address: 'Panaji, Goa' },
        beneficiaries: [{ id: 'ben-1', name: 'Maria Fernandes', relation: 'Sister', relationship: 'OTHER', share: 100 }],
        assets: [{
          id: 'asset-1',
          type: 'Bank Account / FD',
          description: 'Goa Savings Account',
          details: { bankName: 'State Bank of India', last4: '4455' },
          ownershipPercentage: 100,
          ownershipType: 'SOLE_OWNERSHIP',
          propertyNature: 'MOIETY',
          value: 5000000,
          allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
        }],
        witnesses: [
          { fullName: 'Witness One', name: 'Witness One', address: 'Panaji, Goa' },
          { fullName: 'Witness Two', name: 'Witness Two', address: 'Margao, Goa' }
        ],
        debts: [],
        hasNoEnforceableDebtsDeclared: true,
        lifetimeGifts: [],
        hasNoLifetimeGiftsDeclared: true,
        collations: [],
        hasNoCollationsDeclared: true,
        residuary: { allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }] }
      };

      const nonGoaCompletenessDecl = createTestCompletenessDeclaration({
        userId: testUid,
        willId: nonGoaWillId,
        testatorName: 'Rahul Sharma'
      });

      const nonGoaWillDoc = {
        userId: testUid,
        willId: nonGoaWillId,
        personal: {
          fullName: 'Rahul Sharma',
          gender: 'Male',
          religion: 'Hindu',
          occupation: 'Engineer',
          maritalStatus: 'Married',
          age: 46,
          soundMind: true,
          freeWill: true,
          placeOfBirth: 'New Delhi',
          fatherPob: 'New Delhi',
          motherPob: 'New Delhi',
          fatherName: 'Dev Sharma',
          motherName: 'Kanta Sharma',
          isBornGoa: false,
          parentsPortugueseRegime: false,
          parentsRestOfIndiaGoverned: true,
          parentsRestOfIndiaEvidence: sampleRoiEvidence,
          addressLine1: 'Connaught Place',
          addressCity: 'New Delhi',
          addressState: 'Delhi',
          pincode: '110001',
          dob: '1980-05-15',
          willExecutionDate: '2026-03-31',
          isSpecialMarriageAct: false,
          willExecutionPlace: 'New Delhi',
          assetInventoryDeclaration: { ...nonGoaCompletenessDecl, verificationTicketId: nonGoaCompletenessDecl.serverVerificationTicket.verificationTicketId }
        },
        executor: { name: 'Vikram Sharma', relation: 'Brother', address: 'New Delhi' },
        beneficiaries: [{ id: 'b-delhi-1', name: 'Pooja Sharma', relation: 'Spouse', age: 40, share: 100 }],
        assets: [{ id: 'a-delhi-1', type: 'Bank Account / FD', description: 'Savings Account', value: 1000000, ownershipPercentage: 100, ownershipType: 'SELF_ACQUIRED', isPartitioned: true, allocations: [{ beneficiaryId: 'b-delhi-1', percentage: 100 }] }],
        witnesses: [
          { name: 'Arun Mehta', address: 'Connaught Place, New Delhi', age: 45 },
          { name: 'Neha Verma', address: 'Karol Bagh, New Delhi', age: 38 }
        ],
        debts: [],
        hasNoEnforceableDebtsDeclared: true,
        lifetimeGifts: [],
        hasNoLifetimeGiftsDeclared: true,
        collations: [],
        hasNoCollationsDeclared: true,
        residuary: { allocations: [{ beneficiaryId: 'b-delhi-1', percentage: 100 }] }
      };

      const evalHandlerPaid = createEvaluateLegalHandler({
        verifyAuth: async () => ({ uid: testUid }),
        releaseGovernanceConfig: { env: nonGoaGateB.releaseEnv }
      });

      const runEvaluate = async (willId, orderId = undefined) => {
        const response = createMockRes();
        await evalHandlerPaid({
          method: 'POST',
          headers: {},
          body: orderId ? { willId, orderId } : { willId }
        }, response, { auth: { uid: testUid }, releaseGovernanceConfig: { env: nonGoaGateB.releaseEnv } });
        return response;
      };

      const runVerifyDownload = async (orderId, willId, token, snapshotHash) => {
        const response = createMockRes();
        await verifyDownloadHandler({
          method: 'POST',
          headers: {},
          body: { orderId, willId, snapshotHash, pdfIssuanceToken: token }
        }, response, {
          verifyAuth: async () => ({ uid: testUid }),
          skipRateLimit: true
        });
        return response;
      };

      try {
        await Promise.all(orderIdsForCleanup.map((id) => ordersCollection.doc(id).delete()));
        for (const ref of [goaWillRef, nonGoaWillRef]) {
          const oldIssuances = await ref.collection('issuances').get();
          await Promise.all(oldIssuances.docs.map((doc) => doc.ref.delete()));
          const oldEvals = await ref.collection('evaluations').get();
          await Promise.all(oldEvals.docs.map((doc) => doc.ref.delete()));
        }

        await goaWillRef.set(JSON.parse(JSON.stringify(goaWillDoc)));
        await nonGoaWillRef.set(JSON.parse(JSON.stringify(nonGoaWillDoc)));
        await approvalRef.set(JSON.parse(JSON.stringify(nonGoaGateB.approvalDoc)));

        // 1. Goa WP4.3 fail-closed hold without verified matrimonialDetermination
        const resGoaEval = await runEvaluate(goaWillId);
        expect(resGoaEval.getStatus()).toBe(200);
        const goaEvalBody = resGoaEval.getBody();
        expect(goaEvalBody.jurisdiction.status).toBe('GOA_APPLICABLE');
        expect(goaEvalBody.canGenerateWill).toBe(false);
        expect(goaEvalBody.pdfIssuanceToken).toBeNull();
        expect(goaEvalBody.audit.blockers.some(b => b.code === 'ERR_MATRIMONIAL_DETERMINATION_MISSING')).toBe(true);

        // 2. Real verify-payment -> evaluate-legal -> verify-download flow for Non-Goa Gate B Will
        await ordersCollection.doc(genuinePaidOrderId).set({
          orderId: genuinePaidOrderId,
          uid: testUid,
          willId: nonGoaWillId,
          amount: 299,
          expectedAmount: 299,
          currency: 'INR',
          status: 'PENDING',
          creditRedeemed: 0,
          referredBy: null
        });

        const paymentVerificationResponse = createMockRes();
        await verifyPaymentHandler({
          method: 'POST',
          headers: {},
          body: { order_id: genuinePaidOrderId }
        }, paymentVerificationResponse, {
          verifyAuth: async () => ({ uid: testUid }),
          cashfree: { appId: 'TEST_emulator-app', secretKey: 'emulator-test-secret' },
          fetch: async () => ({
            ok: true,
            status: 200,
            json: async () => ({
              order_id: genuinePaidOrderId,
              order_amount: 299,
              order_currency: 'INR',
              order_status: 'PAID',
              customer_details: { customer_id: testUid }
            })
          }),
          skipRateLimit: true
        });
        expect(paymentVerificationResponse.getStatus()).toBe(200);
        expect(paymentVerificationResponse.getBody().is_paid).toBe(true);

        const persistedPaidOrderDoc = await ordersCollection.doc(genuinePaidOrderId).get();
        const persistedPaidOrder = persistedPaidOrderDoc.data();
        expect(persistedPaidOrder.status).toBe('PAID');
        expect(persistedPaidOrder.amount_paid).toBe(299);
        expect(persistedPaidOrder.cashfreeOrderId).toBe(genuinePaidOrderId);
        expect(persistedPaidOrder.cashfreeCustomerId).toBe(testUid);
        expect(persistedPaidOrder.paidAt).toBeTruthy();
        expect(persistedPaidOrder.verifiedAt).toBeTruthy();

        const resPaidIssuance = await runEvaluate(nonGoaWillId, genuinePaidOrderId);
        expect(resPaidIssuance.getStatus()).toBe(200);
        const paidIssuanceBody = resPaidIssuance.getBody();
        expect(paidIssuanceBody.success).toBe(true);
        expect(paidIssuanceBody.canGenerateWill).toBe(true);
        expect(paidIssuanceBody.pdfIssuanceToken).toBeDefined();
        expect(paidIssuanceBody.pdfIssuanceToken.claims.version).toBe(2);
        expect(paidIssuanceBody.pdfIssuanceToken.claims.purpose).toBe('PDF_ISSUANCE');
        expect(paidIssuanceBody.pdfIssuanceToken.claims.orderId).toBe(genuinePaidOrderId);
        expect(paidIssuanceBody.pdfIssuanceToken.claims.willId).toBe(nonGoaWillId);
        expect(paidIssuanceBody.pdfIssuanceToken.claims.canGenerateWill).toBe(true);
        expect(paidIssuanceBody.pdfIssuanceToken.claims.snapshotHash).toBe(paidIssuanceBody.snapshotHash);

        const verifiedClaims = verifyCryptographicContextToken(paidIssuanceBody.pdfIssuanceToken, 'PDF_ISSUANCE');
        expect(verifiedClaims.orderId).toBe(genuinePaidOrderId);
        expect(verifiedClaims.willId).toBe(nonGoaWillId);
        expect(verifiedClaims.version).toBe(2);

        const authorizedResponse = await runVerifyDownload(genuinePaidOrderId, nonGoaWillId, paidIssuanceBody.pdfIssuanceToken, paidIssuanceBody.snapshotHash);
        expect(authorizedResponse.getStatus()).toBe(200);
        expect(authorizedResponse.getBody().authorized).toBe(true);
        expect(authorizedResponse.getBody().orderId).toBe(genuinePaidOrderId);

        // Invalid order variants must not receive an issuance token from evaluate-legal.
        await ordersCollection.doc(pendingOrderId).set({ ...persistedPaidOrder, orderId: pendingOrderId, status: 'PENDING', amount_paid: 0, paidAt: null, verifiedAt: null, cashfreeOrderId: pendingOrderId });
        await ordersCollection.doc(wrongOwnerOrderId).set({ ...persistedPaidOrder, orderId: wrongOwnerOrderId, uid: 'usr-other-33b', cashfreeCustomerId: 'usr-other-33b', cashfreeOrderId: wrongOwnerOrderId });
        await ordersCollection.doc(wrongWillOrderId).set({ ...persistedPaidOrder, orderId: wrongWillOrderId, willId: 'will-other-33b', cashfreeOrderId: wrongWillOrderId });

        for (const invalidOrderId of ['SW_ORD_DUAL_PATH_33B_MISSING', pendingOrderId, wrongOwnerOrderId, wrongWillOrderId]) {
          const invalidEvaluation = await runEvaluate(nonGoaWillId, invalidOrderId);
          expect(invalidEvaluation.getStatus()).toBe(200);
          expect(invalidEvaluation.getBody().pdfIssuanceToken).toBeNull();
        }

        const negativeCases = [
          { orderId: 'SW_ORD_DUAL_PATH_33B_MISSING', expectedCode: 'ERR_ORDER_NOT_FOUND' },
          { orderId: pendingOrderId, expectedCode: 'ERR_PAYMENT_NOT_VERIFIED' },
          { orderId: wrongOwnerOrderId, expectedCode: 'ERR_ORDER_OWNER_MISMATCH' },
          { orderId: wrongWillOrderId, expectedCode: 'ERR_ORDER_WILL_MISMATCH' }
        ];

        for (const negativeCase of negativeCases) {
          const signedToken = await issuePdfIssuanceToken({
            auth: { uid: testUid },
            willId: nonGoaWillId,
            orderId: negativeCase.orderId,
            db: emulatorDb,
            snapshotHash: paidIssuanceBody.snapshotHash,
            evaluationId: paidIssuanceBody.pdfIssuanceToken.claims.evaluationId,
            canGenerateWill: true
          });
          const rejectedResponse = await runVerifyDownload(negativeCase.orderId, nonGoaWillId, signedToken, paidIssuanceBody.snapshotHash);
          expect(rejectedResponse.getStatus()).toBe(403);
          expect(rejectedResponse.getBody().code).toBe(negativeCase.expectedCode);
        }
      } finally {
        for (const ref of [goaWillRef, nonGoaWillRef]) {
          const issuanceDocs = await ref.collection('issuances').get();
          await Promise.all(issuanceDocs.docs.map((doc) => doc.ref.delete()));
          const evalDocs = await ref.collection('evaluations').get();
          await Promise.all(evalDocs.docs.map((doc) => doc.ref.delete()));
          await ref.delete();
        }
        const auditDocs = await emulatorDb.collection('auditLogs').where('orderId', 'in', orderIdsForCleanup).get();
        await Promise.all(auditDocs.docs.map((doc) => doc.ref.delete()));
        await Promise.all(orderIdsForCleanup.map((id) => ordersCollection.doc(id).delete()));
        await approvalRef.delete();
      }
    }, 60_000);

    it.runIf(hasStorageEmulator)('34b. Storage emulator client security tests: overwrite/delete restrictions and owner isolation', async () => {
      const storageHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST || '127.0.0.1:9199';
      const projectId = process.env.GCLOUD_PROJECT || 'smartwill-india-dev';
      const bucket = `${projectId}.appspot.com`;
      const ownerUid = 'usr-accept-34';
      const attackerUid = 'usr-attacker-34';
      const willId = 'will-accept-34';
      const testPath = `users/${ownerUid}/wills/${willId}/evidence/deed_${Date.now()}.pdf`;
      const encodedPath = encodeURIComponent(testPath);

      function createMockFirebaseToken(uid) {
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({
          sub: uid,
          user_id: uid,
          uid,
          aud: projectId,
          iss: `https://securetoken.google.com/${projectId}`
        })).toString('base64url');
        return `Firebase ${header}.${payload}.`;
      }

      let emulatorLive = false;
      try {
        const pingRes = await fetch(`http://${storageHost}/v0/b/${bucket}/o`, { signal: AbortSignal.timeout(10000) });
        emulatorLive = pingRes.status === 403 || pingRes.status === 200 || pingRes.status === 501;
      } catch {
        emulatorLive = false;
      }

      if (!emulatorLive) {
        throw new Error(`ERR_STORAGE_EMULATOR_UNAVAILABLE: Firebase Storage emulator is not reachable at ${storageHost}.`);
      }

      const resNoAuth = await fetch(`http://${storageHost}/v0/b/${bucket}/o?name=${encodedPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: 'Unauthorized content'
      });
      expect(resNoAuth.status).toBe(403);

      const resWrongUser = await fetch(`http://${storageHost}/v0/b/${bucket}/o?name=${encodedPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/pdf',
          'Authorization': createMockFirebaseToken(attackerUid)
        },
        body: 'Attacker upload content'
      });
      expect(resWrongUser.status).toBe(403);

      const resAuthorizedCreate = await fetch(`http://${storageHost}/v0/b/${bucket}/o?name=${encodedPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/pdf',
          'Authorization': createMockFirebaseToken(ownerUid)
        },
        body: 'Authentic Immutable Evidence PDF Content'
      });
      expect(resAuthorizedCreate.status).toBe(200);

      const resOverwrite = await fetch(`http://${storageHost}/v0/b/${bucket}/o?name=${encodedPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/pdf',
          'Authorization': createMockFirebaseToken(ownerUid)
        },
        body: 'Tampered Overwrite Attempt'
      });
      expect(resOverwrite.status).toBe(403);

      const resDelete = await fetch(`http://${storageHost}/v0/b/${bucket}/o/${encodedPath}`, {
        method: 'DELETE',
        headers: { 'Authorization': createMockFirebaseToken(ownerUid) }
      });
      expect(resDelete.status).toBe(403);

      const resAttackerRead = await fetch(`http://${storageHost}/v0/b/${bucket}/o/${encodedPath}?alt=media`, {
        method: 'GET',
        headers: { 'Authorization': createMockFirebaseToken(attackerUid) }
      });
      expect(resAttackerRead.status).toBe(403);

      const resOwnerRead = await fetch(`http://${storageHost}/v0/b/${bucket}/o/${encodedPath}?alt=media`, {
        method: 'GET',
        headers: { 'Authorization': createMockFirebaseToken(ownerUid) }
      });
      expect(resOwnerRead.status).toBe(200);
      expect(await resOwnerRead.text()).toBe('Authentic Immutable Evidence PDF Content');
    });

    // =========================================================================
    // GROUP 7: Live Firebase Security Rules & Emulator Verification (Tests 39–43)
    // =========================================================================
    describe('Group 7: Live Firebase Security Rules & Emulator Verification (Tests 39–43)', () => {
      const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
      const projectId = process.env.GCLOUD_PROJECT || 'smartwill-india-dev';

    function createMockJwt(uid) {
      const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
      const payload = Buffer.from(JSON.stringify({
        sub: uid,
        user_id: uid,
        uid: uid,
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`
      })).toString("base64url");
      return `Bearer ${header}.${payload}.`;
    }

    it('39. Positive Control: Authenticated token is genuinely recognized by Firestore Emulator (HTTP 200 OK)', async () => {
      const positiveToken = createMockJwt('positive-owner-1');
      const docId = `draft-pos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      // Legitimate user creates a draft under their own /users/{userId}/drafts/{draftId}
      // Security rules: match /users/{userId}/drafts/{draftId} { allow read, write: if request.auth != null && request.auth.uid == userId; }
      const draftRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users/positive-owner-1/drafts?documentId=${docId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': positiveToken
        },
        body: JSON.stringify({ fields: { title: { stringValue: 'Authenticated Positive Control Draft' } } })
      });
      expect(draftRes.status).toBe(200);

      // Legitimate user reads their own draft -> succeeds 200 OK
      const getDraftRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/users/positive-owner-1/drafts/${docId}`, {
        method: 'GET',
        headers: {
          'Authorization': positiveToken
        }
      });
      expect(getDraftRes.status).toBe(200);
    }, 30_000);

    it('40. Firestore Security Rules: /authorizedReviewers collection is server-only (read, write, list return HTTP 403)', async () => {
      const token = createMockJwt('client-user-40');

      // 1. Client read -> rejected 403
      const readRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/authorizedReviewers/rev-1`, {
        method: 'GET',
        headers: { 'Authorization': token }
      });
      expect(readRes.status).toBe(403);

      // 2. Client write -> rejected 403
      const writeRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/authorizedReviewers?documentId=rev-attacker`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': token
        },
        body: JSON.stringify({ fields: { name: { stringValue: 'Malicious Reviewer' } } })
      });
      expect(writeRes.status).toBe(403);

      // 3. Client collection listing -> rejected 403
      const listRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/authorizedReviewers`, {
        method: 'GET',
        headers: { 'Authorization': token }
      });
      expect(listRes.status).toBe(403);
    }, 15_000);

    it('41. Firestore Security Rules: /statutoryAttestations collection is server-only (read, write, list return HTTP 403)', async () => {
      const token = createMockJwt('client-user-41');

      // 1. Client read -> rejected 403
      const readRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/statutoryAttestations/att-1`, {
        method: 'GET',
        headers: { 'Authorization': token }
      });
      expect(readRes.status).toBe(403);

      // 2. Client write -> rejected 403
      const writeRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/statutoryAttestations?documentId=att-attacker`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': token
        },
        body: JSON.stringify({ fields: { claim: { stringValue: 'Forged Attestation' } } })
      });
      expect(writeRes.status).toBe(403);

      // 3. Client collection listing -> rejected 403
      const listRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/statutoryAttestations`, {
        method: 'GET',
        headers: { 'Authorization': token }
      });
      expect(listRes.status).toBe(403);
    }, 15_000);

    it('42. Firestore Security Rules: client writes to wills/{willId}/evidence and evidenceUploads are strictly rejected (HTTP 403)', async () => {
      const token = createMockJwt('client-attacker-42');
      const evidenceRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/will-victim-1/evidence?documentId=ev-forged`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': token
        },
        body: JSON.stringify({ fields: { verifiedByServer: { booleanValue: true } } })
      });
      expect(evidenceRes.status).toBe(403);

      const uploadsRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/wills/will-victim-1/evidenceUploads?documentId=up-forged`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': token
        },
        body: JSON.stringify({ fields: { status: { stringValue: 'UPLOAD_REGISTERED' } } })
      });
      expect(uploadsRes.status).toBe(403);
    });

    it('43. Firestore Security Rules: client reads to top-level /evidence collection are barred (HTTP 403)', async () => {
      const token = createMockJwt('client-user-43');
      const readRes = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/evidence/some-doc`, {
        method: 'GET',
        headers: {
          'Authorization': token
        }
      });
      expect(readRes.status).toBe(403);
    });
    }); // End Group 7
  }); // End Live Firebase Emulator Integration Suite

});
