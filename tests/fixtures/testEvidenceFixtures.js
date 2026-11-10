/**
 * SmartWill India — Test Evidence Fixtures & Authentication Helpers
 * 
 * Test-only module providing authoritative server-verified evidence fixtures
 * and test authentication contexts.
 * 
 * RESTRICTED: Test fixture only. Never bundled or exposed in client distribution.
 * 
 * Version: 2.1.5 (Revision 14.1 Forensic Standard)
 */

import crypto from 'node:crypto';

// Dynamically generate a cryptographically secure 256-bit test signing key for this test run process
// ZERO hardcoded secret literals are committed in source code or configuration
if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
}
if (!process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS) {
  process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = '31536000000'; // 1 year for tests
}

import {
  registerAndVerifyEvidence,
  clearServerVerificationRegistry,
  verifyTicketSignature,
  canonicalizeTicketPayload,
  computeTicketSignature,
  computeSha256,
  canonicalizeContextClaims,
  getSigningKey,
  verifyCryptographicContextToken
} from '../../server/evidenceVerificationEngine.js';

import {
  setCryptographicTicketVerifier,
  setCryptographicContextVerifier
} from '../../js/legal/evidenceValidator.js';

// Register authoritative cryptographic ticket and context verifiers in the legal validator
setCryptographicTicketVerifier(verifyTicketSignature);
setCryptographicContextVerifier(verifyCryptographicContextToken);

/**
 * Test fixture context signer.
 * For production requests, issueAuthenticatedServerContext MUST be used.
 *
 * @param {Object} params
 * @param {string} params.userId
 * @param {string} params.willId
 * @param {string} params.purpose
 * @param {number} [params.ttlMs=60000]
 * @returns {Object} { claims, signature, userId, willId, purpose }
 */
export function createAuthenticatedServerContext({ userId, willId, purpose, ttlMs = 60_000 } = {}) {
  if (!userId || !willId || !purpose) {
    throw new Error('ERR_INVALID_SERVER_CONTEXT');
  }

  const now = Date.now();
  const claims = {
    version: 1,
    userId: String(userId).trim(),
    willId: String(willId).trim(),
    purpose: String(purpose).trim(),
    issuedAt: now,
    expiresAt: now + ttlMs
  };

  const signature = crypto
    .createHmac('sha256', getSigningKey())
    .update(canonicalizeContextClaims(claims))
    .digest('hex');

  return {
    claims,
    signature,
    userId: claims.userId,
    willId: claims.willId,
    purpose: claims.purpose
  };
}

/**
 * Creates a cryptographically signed test server context token.
 * @param {Object} [options]
 * @param {string} [options.userId='usr-default-101']
 * @param {string} [options.willId='will-default-202']
 * @param {string} [options.purpose='LEGAL_EVALUATION']
 * @returns {Object} { claims, signature }
 */
export function createTestAuthContext(options = {}) {
  const userId = options.userId || 'usr-default-101';
  const willId = options.willId || 'will-default-202';
  const purpose = options.purpose || 'LEGAL_EVALUATION';
  return createAuthenticatedServerContext({ userId, willId, purpose });
}

/**
 * Creates an unauthenticated plain object context (for negative adversarial testing).
 * @param {Object} [options]
 * @returns {Object} { userId, willId }
 */
export function createPlainTestAuthContext(options = {}) {
  return {
    userId: options.userId || 'usr-default-101',
    willId: options.willId || 'will-default-202'
  };
}

/**
 * Helper to build an authentic server-verified evidence object for test suites.
 * Executes genuine canonical serialization and cryptographic HMAC signing.
 * 
 * @param {Object} [options]
 * @returns {Object} Server-verified evidence record
 */
export function createTrustedServerEvidenceFixture(options = {}) {
  const userId = options.userId || (options.user ? options.user.uid : 'usr-default-101');
  const willId = options.willId || 'will-default-202';
  const documentStorageId = options.documentStorageId || `users/${userId}/wills/${willId}/evidence/DOC-STORE-${Date.now()}-${Math.floor(Math.random() * 1000)}.pdf`;
  const fileBytes = options.documentBytes || Buffer.from(`SmartWill Statutory Document Content for ${documentStorageId} at ${new Date().toISOString()}`);

  const effectiveDate = options.issueDate || options.registrationDate || options.statutoryDate || "2020-01-15";
  const metadata = {
    documentType: options.documentType,
    documentRef: options.documentRef || `REF-${Date.now()}`,
    issuingAuthority: options.issuingAuthority || "Competent Authority of India",
    issueDate: options.issueDate || (options.registrationDate ? options.registrationDate : effectiveDate),
    registrationDate: options.registrationDate || (options.issueDate ? options.issueDate : effectiveDate),
    verifiedParties: options.verifiedParties || "Testator Name",
    ...options.documentMetadata
  };

  const isBarCouncilVerified = options.credentialVerified !== undefined
    ? options.credentialVerified
    : (options.authoritativeAdminVerified !== false);

  const reviewer = {
    verifiedBy: options.verifiedBy || "Advocate Tariq Khan, High Court of Allahabad",
    reviewerRole: options.reviewerRole || "ADVOCATE",
    enrollmentNumber: options.enrollmentNumber || "UP/789/1985",
    credentialVerified: isBarCouncilVerified,
    verificationStatus: isBarCouncilVerified ? 'VERIFIED' : 'PENDING_MANUAL_VERIFICATION',
    reviewedAt: new Date().toISOString(),
    reviewerNotes: isBarCouncilVerified ? 'Authoritatively verified for test suite.' : 'Pending manual verification.',
    ...options.reviewer
  };

  const computedHash = computeSha256(fileBytes);
  const ticketId = `TICKET-${crypto.randomUUID()}`;
  const verifiedAt = new Date().toISOString();
  const ttlMs = parseInt(process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS || '31536000000', 10);
  const expiresAt = Date.now() + ttlMs;

  const evidenceId = options.evidenceId || `ev-${ticketId}`;
  const attestationId = options.attestationId || `att-${ticketId}`;
  const hasAttestation = options.statutoryAttestation !== false && options.hasAttestation !== false;
  const statutoryAttestation = hasAttestation
    ? {
        attestationId,
        evidenceId,
        issuerId: reviewer.verifiedBy,
        issuedAt: verifiedAt,
        reviewerEnrollmentNumber: reviewer.enrollmentNumber
      }
    : null;

  const ticket = {
    schemaVersion: 2,
    verificationTicketId: ticketId,
    evidenceId,
    documentStorageId,
    userId,
    willId,
    subjectId: options.subjectId || metadata.verifiedParties,
    parcelId: options.parcelId || null,
    documentType: metadata.documentType,
    documentRef: metadata.documentRef,
    issuingAuthority: metadata.issuingAuthority,
    issueDate: metadata.issueDate,
    verifiedParties: metadata.verifiedParties,
    serverComputedHash: computedHash,
    documentVersion: options.documentVersion || 1,
    storageGeneration: String(options.storageGeneration || '1'),
    claimedStatutoryFact: options.claimedStatutoryFact || null,
    keyVersion: 'v1',
    verifiedAt,
    expiresAt,
    reviewer,
    reviewerCredentialVerified: reviewer.credentialVerified === true,
    documentReviewed: true,
    statutoryAttestation,
    statutoryFactEstablished: options.statutoryFactEstablished !== undefined
      ? options.statutoryFactEstablished
      : (reviewer.credentialVerified === true && statutoryAttestation !== null),
    verificationStatus: reviewer.verificationStatus
  };

  const canonicalPayload = canonicalizeTicketPayload(ticket, 2);
  ticket.serverSignature = computeTicketSignature(canonicalPayload);

  return {
    ...metadata,
    evidenceId: ticket.evidenceId,
    statutoryAttestation: ticket.statutoryAttestation,
    documentStorageId,
    documentHash: ticket.serverComputedHash,
    computedHash: ticket.serverComputedHash,
    documentBytesSha256Verified: true,
    verificationTicketId: ticket.verificationTicketId,
    verifiedBy: reviewer.verifiedBy,
    reviewerRole: reviewer.reviewerRole,
    enrollmentNumber: reviewer.enrollmentNumber,
    serverVerified: true,
    storageVerified: true,
    reviewerVerified: ticket.reviewer.credentialVerified,
    credentialVerified: ticket.reviewer.credentialVerified,
    statutoryFactEstablished: ticket.statutoryFactEstablished,
    verificationStatus: ticket.verificationStatus,
    documentVersion: ticket.documentVersion,
    auditSessionId: ticket.verificationTicketId,
    verificationDate: ticket.verifiedAt.split('T')[0],
    serverVerificationTicket: ticket
  };
}

/**
 * Creates a server-verified asset completeness declaration fixture for test suites.
 * 
 * @param {Object} [options]
 * @returns {Object} Structured asset inventory declaration with valid server ticket
 */
export function createTestCompletenessDeclaration(options = {}) {
  const userId = options.userId || 'usr-default-101';
  const willId = options.willId || 'will-default-202';
  const sessionId = options.auditSessionId || `AUDIT-SESS-${Date.now()}`;

  const fixture = createTrustedServerEvidenceFixture({
    userId,
    willId,
    documentStorageId: `AUDIT-STORE-${sessionId}`,
    documentBytes: Buffer.from(`Asset Completeness Audit Record for ${sessionId} on will ${willId}`),
    documentType: 'ASSET_COMPLETENESS_ATTESTATION',
    documentRef: sessionId,
    verifiedParties: options.testatorName || 'Testator Name',
    verifiedBy: 'Advocate Tariq Khan, High Court of Allahabad',
    reviewerRole: 'ADVOCATE',
    enrollmentNumber: 'UP/789/1985',
    claimedStatutoryFact: 'ASSET_COMPLETENESS',
    statutoryFactEstablished: true,
    credentialVerified: true
  });

  const ticket = fixture.serverVerificationTicket;

  return {
    hasNoAssets: options.hasNoAssets !== undefined ? options.hasNoAssets : true,
    hasNoImmovableProperty: options.hasNoImmovableProperty || false,
    declarationSigned: true,
    declarationDate: options.declarationDate || '2026-06-15',
    verifiedCompletenessAudit: true,
    auditSessionId: sessionId,
    completenessAttestationTicket: ticket,
    serverAuditTicket: ticket,
    serverVerificationTicket: ticket
  };
}

export {
  registerAndVerifyEvidence,
  clearServerVerificationRegistry
};
