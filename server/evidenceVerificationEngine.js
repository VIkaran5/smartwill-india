/**
 * SmartWill India — Authoritative Backend Evidence Verification Engine (ESM)
 *
 * Re-exports the authoritative CommonJS server verification engine for ESM consumers.
 */

import cjsModule from './evidenceVerificationEngine.cjs';
import {
  setCryptographicTicketVerifier,
  setCryptographicContextVerifier
} from '../js/legal/evidenceValidator.js';

// Auto-wire backend cryptographic verifiers into legal validator for server runtimes
setCryptographicTicketVerifier(cjsModule.verifyTicketSignature);
setCryptographicContextVerifier(cjsModule.verifyCryptographicContextToken);

export const {
  getSigningKey,
  getEvidenceTicketTtlMs,
  assertTicketExpiry,
  computeSha256,
  canonicalizeContextClaims,
  issueAuthenticatedServerContext,
  issueLegalEvaluationToken,
  issuePdfIssuanceToken,
  verifyCryptographicContextToken,
  canonicalizeTicketPayload,
  computeTicketSignature,
  verifyTicketSignature,
  verifyReviewerCredentials,
  verifyAuthorizedReviewer,
  computePinnedStorageHash,
  createStatutoryAttestation,
  verifyAttestationSignature,
  verifyStatutoryAttestation,
  registerAndVerifyEvidence,
  registerAndVerifyEvidenceForTesting,
  persistTicketToFirestore,
  getTicketFromFirestore,
  validateEvidenceRecordAgainstServer,
  clearServerVerificationRegistry,
  AUTHORIZED_REVIEWER_ROLES,
  BAR_ENROLLMENT_REGEX,
  VALID_LAND_CLASSIFICATION_DOC_TYPES,
  VALID_PROPERTY_TERRITORY_DOC_TYPES
} = cjsModule;

export default cjsModule;
