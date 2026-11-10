/**
 * SmartWill India — Evidence Ticket Validation Endpoint (Vercel Serverless Function)
 * 
 * Authoritative production endpoint for client applications to validate evidence tickets
 * against backend cryptographic signatures and user ownership without exposing server secrets.
 * 
 * POST /api/validate-ticket
 * Headers:
 *   Authorization: Bearer <Firebase_ID_Token>
 *   Content-Type: application/json
 * 
 * Body:
 *   {
 *     "verificationTicketId": "TICKET-..."
 *   }
 * 
 * Version: 2.1.5 (Revision 14.1 Forensic Standard)
 */

const { db: defaultDb } = require('./_lib/firebase');
const { handleCORS, enforcePost, verifyAuth: defaultVerifyAuth, checkRateLimit } = require('./_lib/middleware');
const { verifyTicketSignature, getTicketFromFirestore, assertTicketExpiry, issueAuthenticatedServerContext } = require('../functions/evidenceVerificationEngine.cjs');

/**
 * Factory for creating a ticket validation handler with isolated dependencies for testing.
 * @param {Object} [deps]
 * @param {Object} [deps.db]
 * @param {Function} [deps.verifyAuth]
 * @returns {Function} Express/Vercel request handler
 */
function createValidateTicketHandler({ db = defaultDb, verifyAuth = defaultVerifyAuth } = {}) {
  return async function handler(req, res, testDeps = {}) {
    const effectiveDb = testDeps.db || db;
    const effectiveVerifyAuth = testDeps.verifyAuth || (testDeps.auth ? async () => testDeps.auth : verifyAuth);

    // 1. CORS Preflight
    if (handleCORS(req, res)) return res.status(200).end();

    // 2. Enforce POST Method
    if (enforcePost(req, res)) return;

    // 3. Authenticate User via Firebase ID Token
    const auth = await effectiveVerifyAuth(req, res);
    if (!auth) return;

    // 4. Rate Limiting (60 requests per minute per user)
    if (checkRateLimit(req, res, {
      windowMs: 60000,
      max: 60,
      keyPrefix: 'validate-ticket',
      identifier: auth.uid,
      message: 'Too many ticket validation requests. Please wait.'
    })) return;

    try {
      const { verificationTicketId } = req.body || {};
      const cleanTicketId = (verificationTicketId || '').trim();

      // Prohibit caller-supplied ticket objects attempting to override server state
      if (req.body && req.body.ticket !== undefined) {
        return res.status(400).json({
          isValid: false,
          error: 'Invalid request: caller-supplied ticket object is prohibited. Only verificationTicketId is accepted.',
          blockerCode: 'ERR_CALLER_TICKET_OVERRIDE_PROHIBITED'
        });
      }

      if (!cleanTicketId || !cleanTicketId.startsWith('TICKET-')) {
        return res.status(400).json({
          isValid: false,
          error: 'Invalid request: valid verificationTicketId is required.',
          blockerCode: 'ERR_MALFORMED_TICKET'
        });
      }

      // 2. Require Firestore to be available (Fail closed)
      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
        return res.status(500).json({
          isValid: false,
          error: 'Firestore database is unavailable.',
          blockerCode: 'ERR_DB_UNAVAILABLE'
        });
      }

      // 3. Retrieve the ticket using getTicketFromFirestore()
      let persistedTicket;
      try {
        persistedTicket = await getTicketFromFirestore(cleanTicketId, effectiveDb);
      } catch (dbErr) {
        if (dbErr.message && dbErr.message.includes('ERR_PERSISTED_TICKET_TAMPERED')) {
          return res.status(403).json({
            isValid: false,
            error: 'Persisted ticket failed cryptographic signature verification. Tampering detected.',
            blockerCode: 'ERR_PERSISTED_TICKET_TAMPERED'
          });
        }
        console.error('[Firestore Persisted Ticket Retrieval Error]', dbErr.message);
        return res.status(500).json({
          isValid: false,
          error: `Failed to retrieve persisted ticket from database: ${dbErr.message}`,
          blockerCode: 'ERR_DB_LOOKUP_FAILED'
        });
      }

      // 4. Reject missing persisted records (404)
      if (!persistedTicket) {
        return res.status(404).json({
          isValid: false,
          error: `Verification ticket '${cleanTicketId}' was not found in authoritative database.`,
          blockerCode: 'ERR_TICKET_NOT_FOUND'
        });
      }

      // 5. Verify the persisted HMAC signature
      const isSignatureValid = verifyTicketSignature(persistedTicket);
      if (!isSignatureValid) {
        return res.status(403).json({
          isValid: false,
          error: 'Persisted ticket failed cryptographic signature verification. Tampering detected.',
          blockerCode: 'ERR_PERSISTED_TICKET_TAMPERED'
        });
      }

      // 6. Reject expired tickets
      try {
        assertTicketExpiry(persistedTicket);
      } catch (expiryErr) {
        return res.status(403).json({
          isValid: false,
          error: `Ticket has expired or has invalid expiry: ${expiryErr.message}`,
          blockerCode: 'ERR_TICKET_EXPIRED_OR_INVALID'
        });
      }

      // 7. Verify persistedTicket.userId === auth.uid
      if (persistedTicket.userId !== auth.uid) {
        return res.status(403).json({
          isValid: false,
          error: `Ticket belongs to user '${persistedTicket.userId}', not authenticated caller '${auth.uid}'. Cross-user access is prohibited.`,
          blockerCode: 'ERR_CROSS_USER_EVIDENCE_REUSE'
        });
      }

      // 8. Issue Authenticated Server Context Token for downstream legal evaluation
      const legalEvaluationContext = await issueAuthenticatedServerContext({
        auth,
        willId: persistedTicket.willId,
        db: effectiveDb,
        purpose: 'LEGAL_EVALUATION'
      });

      // 9. Enforce Migration Safeguard: Legacy tickets (schemaVersion < 2 or missing attestation)
      // must NEVER establish statutory facts through this API endpoint
      const hasAttestation = Boolean(
        persistedTicket.statutoryAttestation &&
        persistedTicket.statutoryAttestation.attestationId &&
        (!persistedTicket.statutoryAttestation.evidenceId || !persistedTicket.evidenceId || persistedTicket.statutoryAttestation.evidenceId === persistedTicket.evidenceId)
      );

      const effectiveStatutoryFactEstablished =
        persistedTicket.schemaVersion === 2 &&
        hasAttestation &&
        persistedTicket.statutoryFactEstablished === true;

      const safeTicket = {
        ...persistedTicket,
        statutoryFactEstablished: effectiveStatutoryFactEstablished
      };

      // 10. Build response exclusively from sanitized safe ticket
      return res.status(200).json({
        isValid: true,
        ticketId: safeTicket.verificationTicketId,
        statutoryFactEstablished: effectiveStatutoryFactEstablished,
        verificationStatus: safeTicket.verificationStatus,
        expiresAt: safeTicket.expiresAt,
        documentType: safeTicket.documentType,
        ticket: safeTicket,
        legalEvaluationContext
      });
    } catch (error) {
      console.error('[Ticket Validation Error]', error.message);
      return res.status(500).json({
        isValid: false,
        error: error.message || 'Ticket validation failed.',
        blockerCode: 'ERR_VALIDATION_FAILED'
      });
    }
  };
}

const defaultHandler = createValidateTicketHandler();
module.exports = defaultHandler;
module.exports.default = defaultHandler;
module.exports.createValidateTicketHandler = createValidateTicketHandler;
