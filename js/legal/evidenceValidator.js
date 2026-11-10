/**
 * SmartWill India — Evidence Ticket Validator (Client Runtime)
 *
 * In accordance with Zero Trust Architecture, client-side browser evaluation
 * never performs authoritative cryptographic verification of evidence documents.
 * All evidence verification must be performed by the authenticated backend.
 *
 * Version: 2.1.5 (Revision 14.1 Forensic Standard)
 */

import {
  AUTHORIZED_REVIEWER_ROLES,
  BAR_ENROLLMENT_REGEX,
  VALID_LAND_CLASSIFICATION_DOC_TYPES,
  VALID_PROPERTY_TERRITORY_DOC_TYPES
} from './evidenceConstants.js';

let cryptographicTicketVerifier = null;
let cryptographicContextVerifier = null;

/**
 * Registers an authoritative server-side cryptographic ticket verifier hook
 * for test environments and server runtimes.
 * @param {Function} verifier - (ticket) => boolean
 */
export function setCryptographicTicketVerifier(verifier) {
  cryptographicTicketVerifier = verifier;
}

/**
 * Registers an authoritative server-side cryptographic context verifier hook.
 * @param {Function} verifier - (context, expectedPurpose) => Object (claims)
 */
export function setCryptographicContextVerifier(verifier) {
  cryptographicContextVerifier = verifier;
}

export function getCryptographicContextVerifier() {
  return cryptographicContextVerifier;
}

/**
 * Validates a cryptographically signed server context token.
 * Enforces strict TTL, purpose binding, signature format, and fail-closed security.
 *
 * @param {Object} context
 * @param {string} [expectedPurpose='LEGAL_EVALUATION']
 * @returns {Object} { isValid: boolean, blockerCode: string|null, reason: string|null, claims: Object|null }
 */
export function verifyServerContextToken(context, expectedPurpose = 'LEGAL_EVALUATION') {
  if (!context || typeof context !== 'object' || !context.claims || !context.signature) {
    return {
      isValid: false,
      blockerCode: 'ERR_UNAUTHENTICATED_SERVER_CONTEXT',
      reason: 'ERR_UNAUTHENTICATED_EVIDENCE_CONTEXT: Plain client-supplied context objects cannot establish server authentication. Cryptographically verified server context is mandatory.',
      claims: null
    };
  }

  // Client browser fail closed: browser runtimes cannot independently verify HMAC signatures
  if (context.isBrowserContext) {
    return {
      isValid: false,
      blockerCode: 'ERR_BACKEND_VERIFICATION_REQUIRED',
      reason: 'Authoritative server context verification cannot be performed client-side in the browser. Backend verification via API is mandatory.',
      claims: null
    };
  }

  const claims = context.claims;
  if (!claims || typeof claims !== 'object') {
    return {
      isValid: false,
      blockerCode: 'ERR_INVALID_SERVER_CONTEXT',
      reason: 'Server context claims must be an object.',
      claims: null
    };
  }

  if (claims.purpose !== expectedPurpose) {
    return {
      isValid: false,
      blockerCode: 'ERR_INVALID_CONTEXT_PURPOSE',
      reason: `Server context token purpose '${claims.purpose}' does not match expected '${expectedPurpose}'.`,
      claims: null
    };
  }

  const exp = Number(claims.expiresAt);
  if (!exp || isNaN(exp) || exp <= Date.now()) {
    return {
      isValid: false,
      blockerCode: 'ERR_EXPIRED_SERVER_CONTEXT',
      reason: 'Server context token has expired.',
      claims: null
    };
  }

  if (typeof context.signature !== 'string' || !/^[a-f0-9]{64}$/i.test(context.signature)) {
    return {
      isValid: false,
      blockerCode: 'ERR_INVALID_SERVER_CONTEXT_SIGNATURE',
      reason: 'Server context token signature format is invalid (must be 64-char hexadecimal string).',
      claims: null
    };
  }

  // 1. Authoritative Server/Node verification with registered HMAC verifier
  if (typeof cryptographicContextVerifier === 'function') {
    try {
      const verifiedClaims = cryptographicContextVerifier(context, expectedPurpose);
      return {
        isValid: true,
        claims: verifiedClaims,
        blockerCode: null,
        reason: null
      };
    } catch (err) {
      return {
        isValid: false,
        blockerCode: err.message || 'ERR_INVALID_SERVER_CONTEXT',
        reason: `Cryptographic server context token verification failed: ${err.message}`,
        claims: null
      };
    }
  }

  // 2. Fail Closed: Zero Trust Architecture (Rule 2 & Rule 8)
  // Without a registered authoritative cryptographic verifier hook (Node.js backend with HMAC secrets),
  // a client runtime cannot cryptographically prove token authenticity. Structural validity is NOT proof.
  return {
    isValid: false,
    blockerCode: 'ERR_BACKEND_VERIFICATION_REQUIRED',
    reason: 'Authoritative server context verification cannot be performed without registered cryptographic verifier. Backend verification via API is mandatory.',
    claims: null
  };
}

/**
 * Validates whether an evidence record carries an authentic, untampered server verification ticket.
 * In browser runtimes (or when no verifier hook is registered), fails closed immediately
 * returning ERR_BACKEND_VERIFICATION_REQUIRED.
 *
 * @param {Object} record - The evidence record supplied to the engine
 * @param {Object} context - Mandatory caller verification context
 * @param {string} context.userId - Authenticated user identifier
 * @param {string} context.willId - Authenticated will identifier
 * @param {string} [context.testatorName] - Expected testator name
 * @param {Array<string>} [context.parentNames] - Expected parent names
 * @param {string} [context.requiredSubject] - 'TESTATOR' or 'PARENTS'
 * @param {string} [context.parcelId] - Expected property survey/CTS/plot ID
 * @returns {Object} { isValid: boolean, blockerCode: string|null, reason: string|null, ticket: Object|null }
 */
export function validateEvidenceRecordAgainstServer(record, context = {}) {
  // Browser-side evaluation must not claim cryptographic verification.
  // When running in a browser window or when verifier hook is unavailable:
  const isBrowser = (typeof window !== 'undefined' && (typeof process === 'undefined' || !process.versions || !process.versions.node)) || (context && context.isBrowserContext === true);
  if (isBrowser) {
    return {
      isValid: false,
      blockerCode: 'ERR_BACKEND_VERIFICATION_REQUIRED',
      reason: 'Authoritative evidence verification must be performed by the authenticated backend.',
      ticket: null
    };
  }

  if (typeof cryptographicTicketVerifier !== 'function') {
    return {
      isValid: false,
      blockerCode: 'ERR_CRYPTO_VERIFIER_UNAVAILABLE',
      reason: 'Authoritative evidence verification must be performed by the authenticated backend.',
      ticket: null
    };
  }

  // 1. Mandatory Context Check with Cryptographic Verification Support
  const contextToken = (context && context.authenticatedServerContext)
    ? context.authenticatedServerContext
    : context;

  const contextVerification = verifyServerContextToken(contextToken, 'LEGAL_EVALUATION');
  if (!contextVerification.isValid) {
    return {
      isValid: false,
      blockerCode: (contextVerification.blockerCode === 'ERR_UNAUTHENTICATED_SERVER_CONTEXT')
        ? 'ERR_UNAUTHENTICATED_SERVER_CONTEXT'
        : 'ERR_INVALID_OR_EXPIRED_SERVER_CONTEXT',
      reason: contextVerification.reason || "Cryptographic server context token verification failed.",
      ticket: null
    };
  }

  const verifiedClaims = contextVerification.claims;
  const activeUserId = (verifiedClaims && verifiedClaims.userId) ? verifiedClaims.userId.trim() : null;
  const activeWillId = (verifiedClaims && verifiedClaims.willId) ? verifiedClaims.willId.trim() : null;

  if (!activeUserId || !activeWillId) {
    return {
      isValid: false,
      blockerCode: "ERR_UNAUTHENTICATED_SERVER_CONTEXT",
      reason: "Server context token missing verified userId or willId claims.",
      ticket: null
    };
  }

  if (!record || typeof record !== 'object') {
    return {
      isValid: false,
      blockerCode: "ERR_GOA_EVIDENCE_UNVERIFIED",
      reason: "Missing documentary evidence record.",
      ticket: null
    };
  }

  // 2. Locate Server Verification Ticket
  const ticket = record.serverVerificationTicket ||
    (record.verificationTicketId && record.serverSignature ? record : null);

  if (!ticket || !ticket.verificationTicketId) {
    return {
      isValid: false,
      blockerCode: "ERR_UNTRUSTED_CLIENT_EVIDENCE",
      reason: "Evidence record lacks a verified server verification ticket. Client-supplied verification booleans and hashes are untrusted without authoritative backend verification.",
      ticket: null
    };
  }

  // 3. Cryptographic Signature Format Check
  const sig = (ticket.serverSignature || '').toString().trim();
  if (!sig || !/^[a-f0-9]{64}$/i.test(sig)) {
    return {
      isValid: false,
      blockerCode: "ERR_FORGED_EVIDENCE_TICKET",
      reason: "Server verification ticket signature is missing, invalid, or malformed.",
      ticket: null
    };
  }

  // 4. Authoritative Cryptographic Verification (Fail-Closed)
  const isCryptoValid = cryptographicTicketVerifier(ticket);
  if (!isCryptoValid) {
    return {
      isValid: false,
      blockerCode: "ERR_FORGED_EVIDENCE_TICKET",
      reason: "Server verification ticket signature failed cryptographic verification.",
      ticket: null
    };
  }

  // 5. Expiry Check
  if (ticket.expiresAt !== undefined && ticket.expiresAt !== null) {
    if (!Number.isSafeInteger(ticket.expiresAt) || ticket.expiresAt <= Date.now()) {
      return {
        isValid: false,
        blockerCode: "ERR_TICKET_EXPIRED_OR_INVALID",
        reason: "Evidence verification ticket has expired.",
        ticket: null
      };
    }
  }

  // 6. Authenticated User Binding (Reject Cross-User Evidence Reuse)
  if (ticket.userId !== activeUserId) {
    return {
      isValid: false,
      blockerCode: "ERR_CROSS_USER_EVIDENCE_REUSE",
      reason: `Evidence belongs to user '${ticket.userId}', not authenticated user '${activeUserId}'. Cross-user evidence reuse is prohibited.`,
      ticket: null
    };
  }

  // 7. Will Binding (Reject Cross-Will Evidence Reuse)
  if (ticket.willId !== activeWillId) {
    return {
      isValid: false,
      blockerCode: "ERR_CROSS_WILL_EVIDENCE_REUSE",
      reason: `Evidence was verified for will '${ticket.willId}', but submitted for will '${activeWillId}'. Cross-will evidence reuse is prohibited.`,
      ticket: null
    };
  }

  // 8. Document Version Check (Reject Stale Verification Results)
  if (record.documentVersion && ticket.documentVersion && Number(record.documentVersion) !== Number(ticket.documentVersion)) {
    return {
      isValid: false,
      blockerCode: "ERR_DOCUMENT_VERSION_STALE",
      reason: `Document version '${record.documentVersion}' does not match verified server generation '${ticket.documentVersion}'. Evidence must be re-verified following changes.`,
      ticket: null
    };
  }

  // 9. Parcel Binding for Property Evidence
  if (context.parcelId) {
    const cleanExpectedParcel = context.parcelId.trim().toLowerCase();
    const cleanTicketParcel = (ticket.parcelId || '').trim().toLowerCase();
    if (!cleanTicketParcel || cleanTicketParcel !== cleanExpectedParcel) {
      return {
        isValid: false,
        blockerCode: "ERR_PARCEL_MISMATCH",
        reason: `Evidence parcel identifier '${ticket.parcelId || 'UNRECORDED'}' does not match required property parcel '${context.parcelId}'.`,
        ticket: null
      };
    }
  }

  // 10. Subject Identity Matching
  if (context.requiredSubject === 'PARENTS') {
    const parentNames = (context.parentNames || []).filter(Boolean);
    const vpLower = (ticket.verifiedParties || '').toLowerCase();
    const tNameLower = (context.testatorName || '').toLowerCase();

    // Reject testator's own name on parental record
    if (tNameLower && vpLower.includes(tNameLower) && !vpLower.includes('parent') && !vpLower.includes('father') && !vpLower.includes('mother')) {
      return {
        isValid: false,
        blockerCode: "ERR_PARTY_MISMATCH",
        reason: `Evidence record verified parties '${ticket.verifiedParties}' matches testator's name. Parental legal regime verification requires document issued in parents' name.`,
        ticket: null
      };
    }

    if (parentNames.length > 0) {
      const parentMatches = parentNames.some(pName => pName && vpLower.includes(pName.toLowerCase()));
      if (!parentMatches) {
        return {
          isValid: false,
          blockerCode: "ERR_PARTY_MISMATCH",
          reason: `Evidence record verified parties '${ticket.verifiedParties}' does not match required parental subjects (${parentNames.join(', ')}).`,
          ticket: null
        };
      }
    }
  } else if (context.requiredSubject === 'TESTATOR') {
    const tNameLower = (context.testatorName || '').toLowerCase();
    const vpLower = (ticket.verifiedParties || '').toLowerCase();
    const isGenericTestatorParty = vpLower.includes('testator') || vpLower.includes('declarant');
    if (tNameLower && !vpLower.includes(tNameLower) && !isGenericTestatorParty) {
      return {
        isValid: false,
        blockerCode: "ERR_PARTY_MISMATCH",
        reason: `Evidence record verified parties '${ticket.verifiedParties}' does not match testator '${context.testatorName}'.`,
        ticket: null
      };
    }
  }

  // Migration safeguard (Final 4 Item A):
  // Legacy tickets (schemaVersion < 2 or missing statutoryAttestation) must NEVER establish
  // statutory facts merely because the old signed statutoryFactEstablished field was true.
  // Reviewer credential verification alone never establishes a statutory fact without
  // an authentic, evidence-bound statutory attestation under Schema v2.
  const hasAttestation = Boolean(ticket.statutoryAttestation && ticket.statutoryAttestation.attestationId);
  const effectiveStatutoryFactEstablished = (ticket.schemaVersion === 2 && hasAttestation)
    ? (ticket.statutoryFactEstablished === true)
    : false;

  const sanitizedTicket = {
    ...ticket,
    statutoryFactEstablished: effectiveStatutoryFactEstablished
  };

  return {
    isValid: true,
    blockerCode: null,
    reason: null,
    ticket: sanitizedTicket
  };
}

export {
  AUTHORIZED_REVIEWER_ROLES,
  BAR_ENROLLMENT_REGEX,
  VALID_LAND_CLASSIFICATION_DOC_TYPES,
  VALID_PROPERTY_TERRITORY_DOC_TYPES
};
