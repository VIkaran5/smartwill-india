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
const {
  commitValidateTicketRoute,
  registerIsolatedTestEnv,
  resolveRuntimeDeploymentPolicy,
  rejectForbiddenOrDormantToken
} = require('../functions/track1Persistence.internal.cjs');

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

      if (req.body && (req.body.authenticatedServerContext !== undefined || req.body.legalEvaluationContext !== undefined)) {
        rejectForbiddenOrDormantToken(req.body.authenticatedServerContext || req.body.legalEvaluationContext, 'validate-ticket');
        return res.status(403).json({
          isValid: false,
          error: 'External server context tokens are not accepted by validate-ticket.',
          blockerCode: 'ERR_FLOW_B_TOKEN_FORBIDDEN'
        });
      }

      const runtimePolicy = resolveRuntimeDeploymentPolicy();
      const candidateDb = testDeps.db || db;
      if (testDeps.db && !runtimePolicy.allowTestDouble) {
        return res.status(403).json({
          isValid: false,
          error: 'Injected test database is prohibited outside isolated unit tests.',
          blockerCode: 'ERR_TEST_DOUBLE_FORBIDDEN'
        });
      }
      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
        return res.status(500).json({
          isValid: false,
          error: 'Firestore database is unavailable.',
          blockerCode: 'ERR_DB_UNAVAILABLE'
        });
      }

      const isolatedEnv = (runtimePolicy.allowTestDouble && candidateDb && candidateDb !== defaultDb)
        ? registerIsolatedTestEnv({ db: candidateDb })
        : null;

      const {
        safeTicket,
        effectiveStatutoryFactEstablished,
        legalEvaluationContext
      } = await commitValidateTicketRoute({
        authenticatedUid: auth.uid,
        ticketId: cleanTicketId,
        allowLegacyV1NumericString: process.env.ALLOW_LEGACY_V1_NUMERIC_STRING_EXPIRY === 'true',
        _isolatedEnv: isolatedEnv
      });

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
      const code = error.code || (error.message && error.message.startsWith('ERR_') ? error.message.split(':')[0] : 'ERR_VALIDATION_FAILED');
      const status = error.statusCode || (code === 'ERR_TICKET_NOT_FOUND' ? 404 : (code.startsWith('ERR_') && !code.includes('DB_') && !code.includes('UNAVAILABLE') ? 403 : 500));
      console.error('[Ticket Validation Error]', error.message);
      return res.status(status).json({
        isValid: false,
        error: error.message || 'Ticket validation failed.',
        blockerCode: code
      });
    }
  };
}

const defaultHandler = createValidateTicketHandler();
module.exports = defaultHandler;
module.exports.default = defaultHandler;
module.exports.createValidateTicketHandler = createValidateTicketHandler;
