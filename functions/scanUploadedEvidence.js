/**
 * SmartWill India — Authoritative Cloud Storage Malware Scanner & Trigger
 *
 * Strictly self-contained inside `functions/` (zero `../api/**` imports).
 * Architecture:
 *  1. `scanFormatAndHeuristicPreScreen`: Deterministic local format, size, EICAR,
 *     PE header, and active-script pre-screen. NEVER issues authoritative `CLEAN`
 *     clearance on its own.
 *  2. Authoritative External AV Engine (fail-closed):
 *     - ClamAV daemon via native `zINSTREAM\0` wire protocol (`CLAMAV_HOST` / `CLAMAV_PORT`),
 *       MANDATORY TLS (`rejectUnauthorized: true`, optional `CLAMAV_CA_CERT` / mTLS) for
 *       every non-loopback host (no VPC plain-TCP exception).
 *     - Bidirectionally HMAC-signed Managed AV HTTPS Webhook (`SMARTWILL_AV_WEBHOOK_URL`
 *       + `SMARTWILL_AV_WEBHOOK_SECRET`), verifying response HMAC, Content-Type, 64 KB cap,
 *       nonce, expectedHash, storagePath, and storageGeneration.
 *     If neither external AV engine is configured (or if it errors/times out),
 *     scanning fails closed (`ERR_AV_ENGINE_UNAVAILABLE`) and evidence remains `PENDING_SCAN`.
 *  3. Triggers & Workers:
 *     - `scanUploadedEvidence` (`storage.object().onFinalize`)
 *     - `scanRegisteredEvidenceWorker` (`https.onCall` — `trustedScanners` checked before I/O,
 *       ignores client bucket/contentType/evidenceId, returns generic error messages only)
 *     - `retryPendingEvidenceScans` (`pubsub.schedule('every 15 minutes')` — retries only
 *       eligible `PENDING_SCAN` records with lease + backoff, max 5 attempts; never retries
 *       `CLEAN`, `INFECTED`, or oversized/non-retryable `SCAN_FAILED` records)
 */

'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const https = require('node:https');
const functions = require('firebase-functions');
const {
  initializeFirebaseAdmin,
  resolveRuntimeDeploymentPolicy,
  resolveBucketFromInit
} = require('./firebaseAdmin.internal.cjs');
const { computeSha256 } = require('./evidenceVerificationEngine.cjs');
const {
  commitServerMalwareScanResult,
  commitAdminRequeueExhaustedScan,
  registerIsolatedTestEnv
} = require('./track1Persistence.internal.cjs');

const EVIDENCE_OBJECT_PATH_REGEX = /^users\/([A-Za-z0-9_.:-]+)\/wills\/([A-Za-z0-9_.-]+)\/evidence\/([^/\\]+)$/;
const MAX_SCAN_BYTES = 10 * 1024 * 1024;
const MAX_WEBHOOK_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_CLAMAV_PORT = 3310;
const DEFAULT_SCAN_TIMEOUT_MS = 15000;
const CLAMAV_CHUNK_BYTES = 64 * 1024;
const MAX_SCAN_ATTEMPTS = 5;
const RETRY_BASE_BACKOFF_MS = 15 * 60 * 1000;
const RETRY_LEASE_MS = 5 * 60 * 1000;
const MAX_RETRY_BATCH = 25;
const NON_RETRYABLE_REASONS = new Set([
  'OVERSIZED_PAYLOAD',
  'EMPTY_OR_OVERSIZED_PAYLOAD',
  'EMPTY_PAYLOAD',
  'EMPTY_OR_INVALID_SIZE',
  'MAX_SCAN_RETRIES_EXCEEDED'
]);
const EICAR_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

const SCANNER_CONFIG_ERROR_CODES = new Set([
  'ERR_UNAUTHENTICATED_SCANNER',
  'ERR_SCANNER_NOT_AUTHORIZED',
  'ERR_SCANNER_IDENTITY_MISMATCH',
  'ERR_STORAGE_BUCKET_REQUIRED',
  'ERR_STORAGE_BUCKET_MISMATCH',
  'ERR_TEST_DOUBLE_FORBIDDEN'
]);

function isScannerConfigError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.isConfigError === true) return true;
  return SCANNER_CONFIG_ERROR_CODES.has(String(err.code || ''));
}

function createScannerErr(code, message, statusCode = 403, extra = {}) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  err.statusCode = statusCode;
  if (extra && typeof extra === 'object') {
    Object.assign(err, extra);
  }
  return err;
}

function isValidEvidenceStoragePath(storagePath) {
  if (typeof storagePath !== 'string' || !storagePath || storagePath.includes('\0')) return false;
  const trimmed = storagePath.trim();
  if (!EVIDENCE_OBJECT_PATH_REGEX.test(trimmed)) return false;
  const parts = trimmed.split('/');
  return !parts.some((seg) => seg === '.' || seg === '..' || seg === '');
}

function isLoopbackHost(host) {
  const clean = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return clean === '127.0.0.1' || clean === 'localhost' || clean === '::1';
}

function normalizePemEnv(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  return raw.replace(/\\n/g, '\n');
}

function verifyHexHmacSignature(secret, rawBuf, headerVal) {
  if (typeof headerVal !== 'string') return false;
  const provided = headerVal.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(provided)) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBuf).digest('hex');
  const providedBuf = Buffer.from(provided, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Local deterministic format and heuristic pre-screen ONLY.
 * Rejects empty/oversized payloads, EICAR signatures, PE executables, embedded active scripts,
 * and header/content-type mismatches. Cannot authorize CLEAN on its own.
 */
function scanFormatAndHeuristicPreScreen(bytes, { contentType = '', storagePath = '' } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_SCAN_BYTES) {
    return Object.freeze({
      preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED',
      reason: 'EMPTY_OR_OVERSIZED_PAYLOAD',
      authoritativeClearance: false
    });
  }

  const asciiWindow = bytes.toString('latin1');
  if (asciiWindow.includes(EICAR_SIGNATURE)) {
    return Object.freeze({
      preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED',
      reason: 'EICAR_SIGNATURE_DETECTED',
      authoritativeClearance: false
    });
  }
  if (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
    return Object.freeze({
      preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED',
      reason: 'PE_EXECUTABLE_FORBIDDEN',
      authoritativeClearance: false
    });
  }
  if (/<script[\s>]/i.test(asciiWindow) || /\/JavaScript\b|\/JS\s*\(/i.test(asciiWindow)) {
    return Object.freeze({
      preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED',
      reason: 'ACTIVE_SCRIPT_PAYLOAD_FORBIDDEN',
      authoritativeClearance: false
    });
  }

  const ct = String(contentType || '').trim().toLowerCase();
  const lowerPath = String(storagePath || '').trim().toLowerCase();
  const isPdfMagic = bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  const isJpgMagic = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPngMagic = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  if (ct === 'application/pdf' || lowerPath.endsWith('.pdf')) {
    return isPdfMagic
      ? Object.freeze({ preScreenStatus: 'FORMAT_AND_HEURISTIC_PASSED', reason: null, authoritativeClearance: false })
      : Object.freeze({ preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED', reason: 'PDF_MAGIC_HEADER_MISMATCH', authoritativeClearance: false });
  }
  if (ct === 'image/jpeg' || ct === 'image/jpg' || lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg')) {
    return isJpgMagic
      ? Object.freeze({ preScreenStatus: 'FORMAT_AND_HEURISTIC_PASSED', reason: null, authoritativeClearance: false })
      : Object.freeze({ preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED', reason: 'JPEG_MAGIC_HEADER_MISMATCH', authoritativeClearance: false });
  }
  if (ct === 'image/png' || lowerPath.endsWith('.png')) {
    return isPngMagic
      ? Object.freeze({ preScreenStatus: 'FORMAT_AND_HEURISTIC_PASSED', reason: null, authoritativeClearance: false })
      : Object.freeze({ preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED', reason: 'PNG_MAGIC_HEADER_MISMATCH', authoritativeClearance: false });
  }

  if (isPdfMagic || isJpgMagic || isPngMagic) {
    return Object.freeze({ preScreenStatus: 'FORMAT_AND_HEURISTIC_PASSED', reason: null, authoritativeClearance: false });
  }
  return Object.freeze({
    preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED',
    reason: 'UNRECOGNIZED_EVIDENCE_FORMAT',
    authoritativeClearance: false
  });
}

/**
 * ClamAV clamd `zINSTREAM\0` client (real binary length-prefixed framing).
 * MANDATORY TLS (`tls.connect`, `rejectUnauthorized: true`) for ALL non-loopback hosts
 * — no VPC/RFC1918 plain-TCP exception. Plain TCP allowed only on loopback unless
 * `CLAMAV_TLS=true` is explicitly set.
 * Fails closed (`ERR_AV_ENGINE_UNAVAILABLE`) on TLS/network/timeout/malformed responses.
 */
function scanWithClamAvInstream(bytes, {
  host,
  port = DEFAULT_CLAMAV_PORT,
  timeoutMs = DEFAULT_SCAN_TIMEOUT_MS,
  tls: forceTls = undefined,
  env = process.env
} = {}) {
  const cleanHost = typeof host === 'string' ? host.trim() : '';
  const rawHost = cleanHost.replace(/^\[|\]$/g, '');
  const numPort = Number(port);
  if (!rawHost || !Number.isSafeInteger(numPort) || numPort <= 0 || numPort > 65535) {
    return Promise.reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Invalid ClamAV daemon host or port.', 503, {
      isConfigError: true,
      reasonCode: 'ERR_AV_CLAMAV_CONFIG_INVALID'
    }));
  }

  const loopback = isLoopbackHost(rawHost);
  const envTls = String(env && env.CLAMAV_TLS !== undefined ? env.CLAMAV_TLS : '').trim().toLowerCase();
  if (!loopback && envTls === 'false') {
    return Promise.reject(createScannerErr(
      'ERR_AV_ENGINE_UNAVAILABLE',
      'Encrypted TLS connection is required for non-loopback ClamAV hosts.',
      503,
      { isConfigError: true, reasonCode: 'ERR_AV_TLS_REQUIRED' }
    ));
  }
  const useTls = !loopback || forceTls === true || envTls === 'true';

  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks = [];
    let socket;
    if (useTls) {
      const tlsOpts = {
        host: rawHost,
        port: numPort,
        rejectUnauthorized: true
      };
      const servername = String((env && env.CLAMAV_SERVERNAME) || '').trim();
      if (servername) {
        tlsOpts.servername = servername;
      } else if (net.isIP(rawHost) === 0) {
        tlsOpts.servername = rawHost;
      }
      const ca = normalizePemEnv(env && env.CLAMAV_CA_CERT);
      const cert = normalizePemEnv(env && env.CLAMAV_CLIENT_CERT);
      const key = normalizePemEnv(env && env.CLAMAV_CLIENT_KEY);
      if (ca) tlsOpts.ca = ca;
      if (cert) tlsOpts.cert = cert;
      if (key) tlsOpts.key = key;
      socket = tls.connect(tlsOpts);
    } else {
      socket = net.createConnection({ host: rawHost, port: numPort });
    }
    socket.setTimeout(timeoutMs);

    const failClosed = (msg) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', msg, 503));
    };

    socket.on('timeout', () => failClosed(`ClamAV INSTREAM timed out after ${timeoutMs}ms.`));
    socket.on('error', (err) => failClosed(`ClamAV INSTREAM connection error: ${err && err.message ? err.message : 'unknown'}`));
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      if (settled) return;
      settled = true;
      const rawReply = Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim();
      if (rawReply === 'stream: OK') {
        resolve(Object.freeze({
          scanResult: 'CLEAN',
          scanEngine: 'CLAMAV_INSTREAM',
          engineDetail: rawReply,
          reason: null
        }));
        return;
      }
      const foundMatch = /^stream:\s*(.+?)\s+FOUND$/i.exec(rawReply);
      if (foundMatch) {
        resolve(Object.freeze({
          scanResult: 'INFECTED',
          scanEngine: 'CLAMAV_INSTREAM',
          engineDetail: rawReply,
          reason: `CLAMAV_THREAT_${foundMatch[1].replace(/[^A-Za-z0-9_.-]/g, '_')}`
        }));
        return;
      }
      reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', `Unexpected ClamAV response '${rawReply || 'EMPTY'}'.`, 503));
    });

    const connectEvent = useTls ? 'secureConnect' : 'connect';
    socket.on(connectEvent, () => {
      if (settled) return;
      socket.write(Buffer.from('zINSTREAM\0', 'ascii'));
      for (let offset = 0; offset < bytes.length; offset += CLAMAV_CHUNK_BYTES) {
        const slice = bytes.subarray(offset, Math.min(offset + CLAMAV_CHUNK_BYTES, bytes.length));
        const lenBuf = Buffer.allocUnsafe(4);
        lenBuf.writeUInt32BE(slice.length, 0);
        socket.write(lenBuf);
        socket.write(slice);
      }
      socket.end(Buffer.alloc(4, 0));
    });
  });
}

/**
 * Bidirectionally HMAC-authenticated Managed Antivirus HTTP/HTTPS webhook verifier.
 * Requires HTTPS outside local loopback and requires SMARTWILL_AV_WEBHOOK_SECRET so
 * BOTH outbound requests and inbound responses are HMAC-SHA256 authenticated.
 * Enforces 64 KB response cap, JSON Content-Type, timing-safe HMAC verification,
 * and exact binding of nonce, expectedHash, storagePath, and storageGeneration.
 */
function scanWithManagedAvWebhook(bytes, {
  webhookUrl,
  secret = '',
  bearerToken = '',
  storagePath = '',
  storageBucket = '',
  storageGeneration = '',
  expectedHash = '',
  timeoutMs = DEFAULT_SCAN_TIMEOUT_MS,
  policy = {}
} = {}) {
  let parsedUrl;
  try {
    parsedUrl = new URL(String(webhookUrl || '').trim());
  } catch {
    return Promise.reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Invalid SMARTWILL_AV_WEBHOOK_URL.', 503, {
      isConfigError: true,
      reasonCode: 'ERR_AV_WEBHOOK_URL_INVALID'
    }));
  }
  const cleanSecret = typeof secret === 'string' ? secret.trim() : '';
  const cleanBearer = typeof bearerToken === 'string' ? bearerToken.trim() : '';
  if (!cleanSecret) {
    return Promise.reject(createScannerErr(
      'ERR_AV_ENGINE_UNAVAILABLE',
      'Managed AV webhook requires SMARTWILL_AV_WEBHOOK_SECRET for bidirectional HMAC authentication.',
      503,
      { isConfigError: true, reasonCode: 'ERR_AV_WEBHOOK_SECRET_MISSING' }
    ));
  }
  const isLoopback = isLoopbackHost(parsedUrl.hostname);
  if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLoopback && (policy.allowTestDouble || policy.tier === 'LOCAL_EMULATOR'))) {
    return Promise.reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Managed AV webhook URL must use HTTPS.', 503, {
      isConfigError: true,
      reasonCode: 'ERR_AV_HTTPS_REQUIRED'
    }));
  }

  const nonce = crypto.randomBytes(16).toString('hex');
  const timestamp = Date.now();
  const payloadStr = JSON.stringify({
    expectedHash,
    storagePath,
    storageBucket,
    storageGeneration: String(storageGeneration),
    nonce,
    timestamp,
    contentBase64: bytes.toString('base64')
  });
  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payloadStr, 'utf8'),
    'X-SmartWill-AV-Signature': crypto.createHmac('sha256', cleanSecret).update(payloadStr).digest('hex'),
    'X-SmartWill-AV-Nonce': nonce,
    'X-SmartWill-AV-Timestamp': String(timestamp)
  };
  if (cleanBearer) {
    headers['Authorization'] = `Bearer ${cleanBearer}`;
  }

  const transport = parsedUrl.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const failClosed = (msg, destroyTarget = null) => {
      if (settled) return;
      settled = true;
      if (destroyTarget && typeof destroyTarget.destroy === 'function') destroyTarget.destroy();
      reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', msg, 503));
    };

    const req = transport.request(parsedUrl, { method: 'POST', headers, timeout: timeoutMs }, (res) => {
      const respChunks = [];
      let respTotal = 0;

      res.on('data', (c) => {
        if (settled) return;
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        respTotal += buf.length;
        if (respTotal > MAX_WEBHOOK_RESPONSE_BYTES) {
          failClosed('Managed AV webhook response exceeded 64 KB limit.', req);
          return;
        }
        respChunks.push(buf);
      });

      res.on('error', (err) => failClosed(`Managed AV webhook response error: ${err && err.message ? err.message : 'unknown'}`));
      res.on('end', () => {
        if (settled) return;
        if (res.statusCode < 200 || res.statusCode >= 300) {
          failClosed(`Managed AV webhook returned HTTP ${res.statusCode}.`);
          return;
        }
        const respCt = String(res.headers['content-type'] || '').toLowerCase();
        if (!respCt.includes('application/json')) {
          failClosed('Managed AV webhook response must be application/json.');
          return;
        }
        const rawRespBuf = Buffer.concat(respChunks);
        const respSig = res.headers['x-smartwill-av-response-signature'];
        if (!verifyHexHmacSignature(cleanSecret, rawRespBuf, respSig)) {
          failClosed('Managed AV webhook response failed HMAC signature verification.');
          return;
        }
        let body;
        try {
          body = JSON.parse(rawRespBuf.toString('utf8'));
        } catch {
          failClosed('Managed AV webhook returned invalid JSON.');
          return;
        }
        if (
          !body || typeof body !== 'object' ||
          String(body.expectedHash || '').toLowerCase() !== String(expectedHash || '').toLowerCase() ||
          body.storagePath !== storagePath ||
          String(body.storageGeneration || '') !== String(storageGeneration || '') ||
          body.nonce !== nonce ||
          (body.storageBucket !== undefined && body.storageBucket !== storageBucket)
        ) {
          failClosed('Managed AV webhook response binding mismatch (hash, path, generation, bucket, or nonce).');
          return;
        }
        if (body.verdict === 'CLEAN') {
          settled = true;
          resolve(Object.freeze({
            scanResult: 'CLEAN',
            scanEngine: 'MANAGED_AV_WEBHOOK',
            engineDetail: String(body.engineVersion || body.signatureId || 'managed-av-clean'),
            reason: null
          }));
          return;
        }
        if (body.verdict === 'INFECTED') {
          settled = true;
          resolve(Object.freeze({
            scanResult: 'INFECTED',
            scanEngine: 'MANAGED_AV_WEBHOOK',
            engineDetail: String(body.engineVersion || 'managed-av-infected'),
            reason: String(body.threatName || 'MANAGED_AV_THREAT_DETECTED')
          }));
          return;
        }
        failClosed('Managed AV webhook returned ambiguous verdict.');
      });
    });

    req.on('timeout', () => failClosed(`Managed AV webhook timed out after ${timeoutMs}ms.`, req));
    req.on('error', (err) => failClosed(`Managed AV webhook error: ${err && err.message ? err.message : 'unknown'}`));
    req.end(payloadStr);
  });
}

/**
 * Executes authoritative external AV verification. Always fails closed when unconfigured
 * or unreachable — heuristic pre-screening alone never authorizes CLEAN.
 */
async function runAuthoritativeAntivirusScan(bytes, metadata, { context = {}, env = process.env, policy = {} } = {}) {
  const clamHost = String(env.CLAMAV_HOST || '').trim();
  const clamPort = env.CLAMAV_PORT ? Number(env.CLAMAV_PORT) : DEFAULT_CLAMAV_PORT;
  const timeoutMs = env.SMARTWILL_AV_TIMEOUT_MS ? Number(env.SMARTWILL_AV_TIMEOUT_MS) : DEFAULT_SCAN_TIMEOUT_MS;
  if (clamHost) {
    return scanWithClamAvInstream(bytes, { host: clamHost, port: clamPort, timeoutMs, env });
  }

  const webhookUrl = String(env.SMARTWILL_AV_WEBHOOK_URL || '').trim();
  if (webhookUrl) {
    return scanWithManagedAvWebhook(bytes, {
      webhookUrl,
      secret: String(env.SMARTWILL_AV_WEBHOOK_SECRET || ''),
      bearerToken: String(env.SMARTWILL_AV_BEARER_TOKEN || ''),
      timeoutMs,
      policy,
      ...metadata
    });
  }

  if (policy.allowTestDouble && context && typeof context.avScanner === 'function') {
    const res = await context.avScanner(bytes, metadata);
    if (!res || (res.scanResult !== 'CLEAN' && res.scanResult !== 'INFECTED')) {
      throw createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Test AV scanner returned invalid verdict.', 503);
    }
    return Object.freeze({
      scanResult: res.scanResult,
      scanEngine: res.scanEngine || 'CLAMAV_INSTREAM',
      engineDetail: String(res.engineDetail || 'injected-test-av'),
      reason: res.reason || null
    });
  }

  throw createScannerErr(
    'ERR_AV_ENGINE_UNAVAILABLE',
    'No authoritative AV engine (CLAMAV_HOST or SMARTWILL_AV_WEBHOOK_URL) is configured; heuristic pre-screen cannot grant CLEAN.',
    503,
    { isConfigError: true, reasonCode: 'ERR_AV_NOT_CONFIGURED' }
  );
}

/**
 * Resolves and binds authenticated scanner identity exclusively from trusted server runtime config
 * or authenticated Firebase session — NEVER from storage object metadata or request body params.
 */
function resolveAuthenticatedScannerIdentity({ context = {}, env = process.env } = {}) {
  if (context && context.auth && typeof context.auth.uid === 'string' && context.auth.uid.trim()) {
    const uid = context.auth.uid.trim();
    const email = (context.auth.token && typeof context.auth.token.email === 'string')
      ? context.auth.token.email.trim()
      : (typeof context.auth.email === 'string' ? context.auth.email.trim() : null);
    return Object.freeze({
      scannerUid: uid,
      scannerAuth: Object.freeze({
        uid,
        email,
        authSource: 'FIREBASE_CALLABLE_AUTH'
      })
    });
  }

  const configuredUid = String(
    env.SMARTWILL_TRUSTED_SCANNER_UID ||
    env.FUNCTION_IDENTITY ||
    env.K_SERVICE_ACCOUNT ||
    ''
  ).trim();
  const configuredEmail = String(env.SMARTWILL_SCANNER_SERVICE_ACCOUNT || '').trim() || null;

  if (!configuredUid) {
    throw createScannerErr(
      'ERR_UNAUTHENTICATED_SCANNER',
      'Server malware scanner runtime identity (SMARTWILL_TRUSTED_SCANNER_UID / auth context) is not configured.',
      401
    );
  }

  return Object.freeze({
    scannerUid: configuredUid,
    scannerAuth: Object.freeze({
      uid: configuredUid,
      email: configuredEmail,
      authSource: 'CLOUD_STORAGE_TRIGGER_RUNTIME'
    })
  });
}

/**
 * Early trustedScanners authorization check executed BEFORE any GCS download or AV call.
 */
async function verifyAuthorizedScanner(db, scannerUid, scannerAuth) {
  const scannerSnap = await db.collection('trustedScanners').doc(scannerUid).get();
  const scannerData = scannerSnap && scannerSnap.exists ? (scannerSnap.data() || {}) : null;
  if (!scannerData || scannerData.status !== 'ACTIVE' || scannerData.revokedAt) {
    throw createScannerErr('ERR_SCANNER_NOT_AUTHORIZED', 'Caller is not an authorized active malware scanner.', 403);
  }
  if (scannerData.serviceAccountEmail) {
    const callerEmail = typeof scannerAuth.email === 'string' ? scannerAuth.email.trim().toLowerCase() : '';
    const expectedEmail = String(scannerData.serviceAccountEmail).trim().toLowerCase();
    if (!callerEmail || callerEmail !== expectedEmail) {
      throw createScannerErr('ERR_SCANNER_IDENTITY_MISMATCH', 'Authenticated scanner service account email does not match trustedScanners registry.', 403);
    }
  }
}

async function readBoundedObjectBytes(pinnedFile, { maxBytes = MAX_SCAN_BYTES, allowDownloadFallback = false } = {}) {
  if (typeof pinnedFile.createReadStream === 'function') {
    return new Promise((resolve, reject) => {
      let settled = false;
      const chunks = [];
      let total = 0;
      const stream = pinnedFile.createReadStream();
      const abort = (err) => {
        if (settled) return;
        settled = true;
        if (stream && typeof stream.destroy === 'function') stream.destroy();
        reject(err);
      };
      stream.on('data', (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
          abort(createScannerErr('ERR_OVERSIZED_PAYLOAD', 'Storage object exceeded maximum allowed scan size.', 413));
          return;
        }
        chunks.push(buf);
      });
      stream.on('error', (err) => abort(err));
      stream.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks));
      });
    });
  }

  if (allowDownloadFallback && typeof pinnedFile.download === 'function') {
    const [downloaded] = await pinnedFile.download();
    const buf = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded || '');
    if (buf.length > maxBytes) {
      throw createScannerErr('ERR_OVERSIZED_PAYLOAD', 'Storage object exceeded maximum allowed scan size.', 413);
    }
    return buf;
  }

  throw createScannerErr('ERR_STREAM_READ_UNAVAILABLE', 'Bounded streaming download is required for malware scanning.', 500);
}

async function findRegisteredEvidenceId(db, willId, storagePath) {
  const deterministicId = crypto.createHash('sha256').update(storagePath).digest('hex');
  const colRef = db.collection('wills').doc(willId).collection('evidence');
  const directSnap = await colRef.doc(deterministicId).get();
  if (directSnap && directSnap.exists) {
    return deterministicId;
  }
  if (typeof colRef.where === 'function') {
    const querySnap = await colRef.where('storagePath', '==', storagePath).limit(1).get();
    if (querySnap && Array.isArray(querySnap.docs) && querySnap.docs.length > 0) {
      return querySnap.docs[0].id;
    }
  }
  return null;
}

/**
 * Checks object metadata size BEFORE download, enforces bounded streaming cap, runs
 * heuristic/format pre-screening, obtains an authoritative verdict from ClamAV / Managed AV,
 * and records the result via `commitServerMalwareScanResult`.
 */
async function processUploadedEvidenceObject(object, context = {}) {
  if (!object || typeof object.name !== 'string') {
    return { status: 'IGNORED_INVALID_EVENT' };
  }
  const objectPath = object.name.trim();
  if (!isValidEvidenceStoragePath(objectPath)) {
    return { status: 'IGNORED_NON_EVIDENCE_PATH', storagePath: objectPath };
  }
  const match = EVIDENCE_OBJECT_PATH_REGEX.exec(objectPath);
  const willId = match[2];

  const policy = resolveRuntimeDeploymentPolicy();
  if ((context.db || context.bucket || context.avScanner) && !policy.allowTestDouble) {
    throw createScannerErr('ERR_TEST_DOUBLE_FORBIDDEN', 'Injected scanner dependencies forbidden outside isolated unit tests.', 403);
  }

  const initRes = initializeFirebaseAdmin({
    db: policy.allowTestDouble && context.db ? context.db : undefined
  });
  const db = initRes.db;
  if (!db || typeof db.collection !== 'function') {
    throw createScannerErr('ERR_DB_UNAVAILABLE', 'Firestore database unavailable for malware scanner.', 500);
  }

  const isolatedEnv = (policy.allowTestDouble && context.db)
    ? registerIsolatedTestEnv({ db, bucket: context.bucket || null })
    : null;

  const { scannerUid, scannerAuth } = resolveAuthenticatedScannerIdentity({ context });

  // Authorize caller against trustedScanners BEFORE any Storage or AV I/O.
  await verifyAuthorizedScanner(db, scannerUid, scannerAuth);

  // Authoritative bucket ONLY — fixes resolveBucketFromInit(initRes) bug and rejects mismatches.
  const bucket = (policy.allowTestDouble && context.bucket)
    ? context.bucket
    : resolveBucketFromInit(initRes);
  const actualBucketName = String((bucket && bucket.name) || '').trim();
  if (!bucket || typeof bucket.file !== 'function' || !actualBucketName) {
    throw createScannerErr('ERR_STORAGE_BUCKET_REQUIRED', 'Authoritative storageBucket is mandatory for malware scanning.', 500);
  }
  const eventBucket = (object.bucket && String(object.bucket).trim()) ? String(object.bucket).trim() : '';
  if (eventBucket && eventBucket !== actualBucketName) {
    throw createScannerErr('ERR_STORAGE_BUCKET_MISMATCH', 'Object bucket does not match authoritative storage bucket.', 403);
  }

  const evidenceId = (policy.allowTestDouble && context.evidenceId)
    ? String(context.evidenceId).trim()
    : await findRegisteredEvidenceId(db, willId, objectPath);
  if (!evidenceId) {
    return { status: 'SKIPPED_NOT_YET_REGISTERED', willId, storagePath: objectPath };
  }

  const evSnap = await db.collection('wills').doc(willId).collection('evidence').doc(evidenceId).get();
  const evData = evSnap && evSnap.exists ? (evSnap.data() || {}) : null;
  if (!evData) {
    return { status: 'SKIPPED_NOT_YET_REGISTERED', willId, storagePath: objectPath };
  }
  // Short-circuit terminal INFECTED verdicts before downloading or calling AV.
  if (evData.malwareScanStatus === 'INFECTED') {
    throw createScannerErr('ERR_INFECTED_VERDICT_IMMUTABLE', 'An INFECTED malware scan verdict is final and cannot be overwritten.', 409);
  }

  // Always inspect metadata FIRST (size + generation + authoritative contentType).
  let generation = object.generation ? String(object.generation).trim() : '';
  const metaTargetFile = /^[1-9]\d*$/.test(generation)
    ? bucket.file(objectPath, { generation })
    : bucket.file(objectPath);
  const [meta] = await metaTargetFile.getMetadata();
  if (!/^[1-9]\d*$/.test(generation)) {
    generation = String((meta && meta.generation) || '').trim();
  }
  if (!/^[1-9]\d*$/.test(generation)) {
    throw createScannerErr('ERR_INVALID_STORAGE_GENERATION', 'Storage object missing valid positive generation.', 400);
  }

  const commitTerminalScanFailure = async (reason) => {
    const registeredHash = String(evData.serverComputedHash || '').trim().toLowerCase();
    if (!registeredHash) {
      throw createScannerErr('ERR_STORED_EVIDENCE_MISMATCH', 'Registered evidence missing serverComputedHash.', 409);
    }
    const committed = await commitServerMalwareScanResult({
      scannerUid,
      scannerAuth,
      willId,
      evidenceId,
      storageBucket: actualBucketName,
      storagePath: objectPath,
      storageGeneration: generation,
      expectedHash: registeredHash,
      scanResult: 'SCAN_FAILED',
      scanEngine: 'SIZE_GUARD',
      preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED',
      engineDetail: reason,
      reason,
      scanRetryable: false,
      _isolatedEnv: isolatedEnv
    });
    return {
      ...committed,
      scanEngine: 'SIZE_GUARD',
      preScreenStatus: 'FORMAT_AND_HEURISTIC_REJECTED',
      reason,
      willId,
      storageBucket: actualBucketName,
      storagePath: objectPath,
      storageGeneration: generation
    };
  };

  const hasDeclaredSize = Boolean(meta && meta.size !== undefined && meta.size !== null && String(meta.size).trim() !== '');
  if (hasDeclaredSize) {
    const declaredSize = Number(meta.size);
    if (!Number.isFinite(declaredSize) || declaredSize <= 0) {
      return commitTerminalScanFailure('EMPTY_OR_INVALID_SIZE');
    }
    if (declaredSize > MAX_SCAN_BYTES) {
      return commitTerminalScanFailure('OVERSIZED_PAYLOAD');
    }
  } else if (!policy.allowTestDouble) {
    throw createScannerErr('ERR_INVALID_OBJECT_METADATA', 'Storage object metadata size is required before download.', 400);
  }

  const pinnedFile = bucket.file(objectPath, { generation });
  let fileBytes;
  try {
    fileBytes = await readBoundedObjectBytes(pinnedFile, {
      maxBytes: MAX_SCAN_BYTES,
      allowDownloadFallback: policy.allowTestDouble
    });
  } catch (readErr) {
    if (readErr && readErr.code === 'ERR_OVERSIZED_PAYLOAD') {
      return commitTerminalScanFailure('OVERSIZED_PAYLOAD');
    }
    throw readErr;
  }

  if (fileBytes.length === 0) {
    return commitTerminalScanFailure('EMPTY_PAYLOAD');
  }
  if (fileBytes.length > MAX_SCAN_BYTES) {
    return commitTerminalScanFailure('OVERSIZED_PAYLOAD');
  }

  const expectedHash = computeSha256(fileBytes);
  const authoritativeContentType = String((meta && meta.contentType) || '').trim() || String(object.contentType || '').trim();

  const preScreen = scanFormatAndHeuristicPreScreen(fileBytes, {
    contentType: authoritativeContentType,
    storagePath: objectPath
  });

  let finalVerdict;
  if (preScreen.preScreenStatus !== 'FORMAT_AND_HEURISTIC_PASSED') {
    const isSizeReason = NON_RETRYABLE_REASONS.has(preScreen.reason);
    finalVerdict = {
      scanResult: isSizeReason ? 'SCAN_FAILED' : 'INFECTED',
      scanEngine: 'FORMAT_AND_HEURISTIC_PRE_SCREEN',
      preScreenStatus: preScreen.preScreenStatus,
      engineDetail: preScreen.reason,
      reason: preScreen.reason,
      scanRetryable: false
    };
  } else {
    const avOutcome = await runAuthoritativeAntivirusScan(
      fileBytes,
      {
        storagePath: objectPath,
        storageBucket: actualBucketName,
        storageGeneration: generation,
        expectedHash
      },
      { context, env: process.env, policy }
    );
    finalVerdict = {
      scanResult: avOutcome.scanResult,
      scanEngine: avOutcome.scanEngine,
      preScreenStatus: preScreen.preScreenStatus,
      engineDetail: avOutcome.engineDetail || null,
      reason: avOutcome.reason || null,
      scanRetryable: false
    };
  }

  const committed = await commitServerMalwareScanResult({
    scannerUid,
    scannerAuth,
    willId,
    evidenceId,
    storageBucket: actualBucketName,
    storagePath: objectPath,
    storageGeneration: generation,
    expectedHash,
    scanResult: finalVerdict.scanResult,
    scanEngine: finalVerdict.scanEngine,
    preScreenStatus: finalVerdict.preScreenStatus,
    engineDetail: finalVerdict.engineDetail,
    reason: finalVerdict.reason,
    scanRetryable: finalVerdict.scanRetryable,
    _isolatedEnv: isolatedEnv
  });

  return {
    ...committed,
    scanEngine: finalVerdict.scanEngine,
    preScreenStatus: finalVerdict.preScreenStatus,
    reason: finalVerdict.reason,
    willId,
    storageBucket: actualBucketName,
    storagePath: objectPath,
    storageGeneration: generation
  };
}

/**
 * Validates scanner runtime identity, trustedScanners registry status, authoritative bucket,
 * and AV backend configuration ONCE before retryPendingEvidenceScans claims any document.
 */
async function preflightScannerConfiguration({ db, initRes, context = {}, env = process.env, policy = {} } = {}) {
  const { scannerUid, scannerAuth } = resolveAuthenticatedScannerIdentity({ context, env });
  await verifyAuthorizedScanner(db, scannerUid, scannerAuth);

  const bucket = (policy.allowTestDouble && context.bucket)
    ? context.bucket
    : resolveBucketFromInit(initRes);
  const actualBucketName = String((bucket && bucket.name) || '').trim();
  if (!bucket || typeof bucket.file !== 'function' || !actualBucketName) {
    throw createScannerErr('ERR_STORAGE_BUCKET_REQUIRED', 'Authoritative storageBucket is mandatory for malware scanning.', 500);
  }

  const clamHost = String(env.CLAMAV_HOST || '').trim();
  if (clamHost) {
    const rawHost = clamHost.replace(/^\[|\]$/g, '');
    const numPort = env.CLAMAV_PORT ? Number(env.CLAMAV_PORT) : DEFAULT_CLAMAV_PORT;
    if (!rawHost || !Number.isSafeInteger(numPort) || numPort <= 0 || numPort > 65535) {
      throw createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Invalid ClamAV daemon host or port.', 503, {
        isConfigError: true,
        reasonCode: 'ERR_AV_CLAMAV_CONFIG_INVALID'
      });
    }
    const envTls = String(env.CLAMAV_TLS !== undefined ? env.CLAMAV_TLS : '').trim().toLowerCase();
    if (!isLoopbackHost(rawHost) && envTls === 'false') {
      throw createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Encrypted TLS connection is required for non-loopback ClamAV hosts.', 503, {
        isConfigError: true,
        reasonCode: 'ERR_AV_TLS_REQUIRED'
      });
    }
    return { scannerUid, bucketName: actualBucketName, backend: 'CLAMAV_INSTREAM' };
  }

  const webhookUrl = String(env.SMARTWILL_AV_WEBHOOK_URL || '').trim();
  if (webhookUrl) {
    let parsedUrl;
    try {
      parsedUrl = new URL(webhookUrl);
    } catch {
      throw createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Invalid SMARTWILL_AV_WEBHOOK_URL.', 503, {
        isConfigError: true,
        reasonCode: 'ERR_AV_WEBHOOK_URL_INVALID'
      });
    }
    const cleanSecret = String(env.SMARTWILL_AV_WEBHOOK_SECRET || '').trim();
    if (!cleanSecret) {
      throw createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Managed AV webhook requires SMARTWILL_AV_WEBHOOK_SECRET for bidirectional HMAC authentication.', 503, {
        isConfigError: true,
        reasonCode: 'ERR_AV_WEBHOOK_SECRET_MISSING'
      });
    }
    const isLoopback = isLoopbackHost(parsedUrl.hostname);
    if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLoopback && (policy.allowTestDouble || policy.tier === 'LOCAL_EMULATOR'))) {
      throw createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Managed AV webhook URL must use HTTPS.', 503, {
        isConfigError: true,
        reasonCode: 'ERR_AV_HTTPS_REQUIRED'
      });
    }
    return { scannerUid, bucketName: actualBucketName, backend: 'MANAGED_AV_WEBHOOK' };
  }

  if (policy.allowTestDouble && typeof context.avScanner === 'function') {
    return { scannerUid, bucketName: actualBucketName, backend: 'TEST_DOUBLE' };
  }

  throw createScannerErr(
    'ERR_AV_ENGINE_UNAVAILABLE',
    'No authoritative AV engine (CLAMAV_HOST or SMARTWILL_AV_WEBHOOK_URL) is configured; heuristic pre-screen cannot grant CLEAN.',
    503,
    { isConfigError: true, reasonCode: 'ERR_AV_NOT_CONFIGURED' }
  );
}

/**
 * Bounded retry sweeper for evidence stuck in `PENDING_SCAN`.
 * Strictly NEVER retries CLEAN, INFECTED, SCAN_FAILED, non-retryable/oversized records,
 * records with an active lease, or records whose backoff has not elapsed.
 * Config errors abort before claiming documents (or roll back attempts if hit mid-batch)
 * so misconfiguration never exhausts a document's retry budget.
 */
async function runRetryPendingEvidenceScans(overrides = {}) {
  const policy = resolveRuntimeDeploymentPolicy();
  if ((overrides.db || overrides.bucket || overrides.avScanner) && !policy.allowTestDouble) {
    throw createScannerErr('ERR_TEST_DOUBLE_FORBIDDEN', 'Injected retry dependencies forbidden outside isolated unit tests.', 403);
  }

  const initRes = initializeFirebaseAdmin({
    db: policy.allowTestDouble && overrides.db ? overrides.db : undefined
  });
  const db = initRes.db;
  if (!db || typeof db.collectionGroup !== 'function') {
    throw createScannerErr('ERR_DB_UNAVAILABLE', 'Firestore database unavailable for retry sweeper.', 500);
  }

  const summary = {
    checked: 0,
    retried: 0,
    cleared: 0,
    failedTerminal: 0,
    skipped: 0,
    rescheduled: 0,
    configDeferred: 0
  };

  try {
    await preflightScannerConfiguration({
      db,
      initRes,
      context: policy.allowTestDouble ? { bucket: overrides.bucket, avScanner: overrides.avScanner } : {},
      env: process.env,
      policy
    });
  } catch (cfgErr) {
    if (isScannerConfigError(cfgErr)) {
      const configErrorCode = String(cfgErr.reasonCode || cfgErr.code || 'CONFIG_ERROR');
      console.error(`[Scanner Retry Config Error] code=${cfgErr.code || 'UNKNOWN'}, reasonCode=${configErrorCode}, msg=${cfgErr.message || cfgErr}`);
      return { ...summary, abortedReason: 'CONFIG_ERROR', configErrorCode };
    }
    throw cfgErr;
  }

  const nowMs = Number.isFinite(Number(overrides.nowMs)) ? Number(overrides.nowMs) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const limit = Number.isSafeInteger(overrides.limit) && overrides.limit > 0
    ? Math.min(overrides.limit, MAX_RETRY_BATCH)
    : MAX_RETRY_BATCH;

  const snap = await db
    .collectionGroup('evidence')
    .where('malwareScanStatus', '==', 'PENDING_SCAN')
    .where('nextScanRetryAt', '<=', nowIso)
    .orderBy('nextScanRetryAt', 'asc')
    .limit(limit)
    .get();

  if (!snap || snap.empty || !Array.isArray(snap.docs)) {
    return summary;
  }

  for (const docSnap of snap.docs) {
    summary.checked += 1;
    const docRef = docSnap.ref;
    const claim = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(docRef);
      if (!fresh || !fresh.exists) return { action: 'SKIP' };
      const d = fresh.data() || {};

      if (d.malwareScanStatus !== 'PENDING_SCAN') return { action: 'SKIP' };
      if (d.scanRetryable === false) return { action: 'SKIP' };
      const reason = String(d.scanReason || (d.scanRecord && d.scanRecord.reason) || '').trim();
      if (reason && NON_RETRYABLE_REASONS.has(reason)) return { action: 'SKIP' };
      if (d.nextScanRetryAt && Date.parse(d.nextScanRetryAt) > nowMs) return { action: 'SKIP' };
      if (d.scanLeaseUntil && Date.parse(d.scanLeaseUntil) > nowMs) return { action: 'SKIP' };

      const attempts = Number(d.scanAttempts || 0);
      if (attempts >= MAX_SCAN_ATTEMPTS) {
        tx.update(docRef, {
          malwareScanStatus: 'SCAN_FAILED',
          status: 'BLOCKED_MALWARE_SCAN',
          scanRetryable: false,
          nextScanRetryAt: null,
          scanLeaseUntil: null,
          scanReason: 'MAX_SCAN_RETRIES_EXCEEDED'
        });
        return { action: 'MAXED' };
      }

      const nextAttempts = attempts + 1;
      tx.update(docRef, {
        scanAttempts: nextAttempts,
        lastScanAttemptAt: nowIso,
        scanLeaseUntil: new Date(nowMs + RETRY_LEASE_MS).toISOString()
      });
      return {
        action: 'SCAN',
        attempts: nextAttempts,
        storagePath: d.storagePath,
        storageBucket: d.storageBucket,
        storageGeneration: d.storageGeneration || d.generation || ''
      };
    });

    if (claim.action === 'SKIP') {
      summary.skipped += 1;
      continue;
    }
    if (claim.action === 'MAXED') {
      summary.failedTerminal += 1;
      continue;
    }

    summary.retried += 1;
    try {
      const scanCtx = policy.allowTestDouble
        ? { db: overrides.db, bucket: overrides.bucket, avScanner: overrides.avScanner }
        : {};
      const out = await processUploadedEvidenceObject(
        {
          name: claim.storagePath,
          bucket: claim.storageBucket,
          generation: String(claim.storageGeneration || '')
        },
        scanCtx
      );
      if (out && out.status === 'CLEAN') summary.cleared += 1;
      else if (out && (out.status === 'INFECTED' || out.status === 'SCAN_FAILED')) summary.failedTerminal += 1;
    } catch (scanErr) {
      if (scanErr && scanErr.code === 'ERR_INFECTED_VERDICT_IMMUTABLE') {
        summary.skipped += 1;
        continue;
      }
      if (isScannerConfigError(scanErr)) {
        const configErrorCode = String(scanErr.reasonCode || scanErr.code || 'CONFIG_ERROR');
        console.error(`[Scanner Retry Config Error] attempts=${claim.attempts}, code=${scanErr.code || 'UNKNOWN'}, reasonCode=${configErrorCode}, msg=${scanErr.message || scanErr}`);
        const rolledBack = await db.runTransaction(async (tx) => {
          const fresh = await tx.get(docRef);
          if (!fresh || !fresh.exists) return false;
          const d = fresh.data() || {};
          if (d.malwareScanStatus !== 'PENDING_SCAN' || Number(d.scanAttempts || 0) !== claim.attempts) {
            return false;
          }
          tx.update(docRef, {
            scanAttempts: Math.max(0, claim.attempts - 1),
            scanLeaseUntil: null,
            nextScanRetryAt: new Date(nowMs + RETRY_BASE_BACKOFF_MS).toISOString(),
            lastScanConfigErrorCode: configErrorCode,
            lastScanConfigErrorAt: nowIso
          });
          return true;
        });
        if (rolledBack) summary.configDeferred += 1;
        summary.abortedReason = 'CONFIG_ERROR';
        summary.configErrorCode = configErrorCode;
        break;
      }
      console.error(`[Scanner Retry Error] attempts=${claim.attempts}, code=${(scanErr && scanErr.code) || 'UNKNOWN'}, msg=${(scanErr && scanErr.message) || scanErr}`);
      const retryOutcome = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(docRef);
        if (!fresh || !fresh.exists) return 'NONE';
        const d = fresh.data() || {};
        if (d.malwareScanStatus !== 'PENDING_SCAN') return 'NONE';
        if (claim.attempts >= MAX_SCAN_ATTEMPTS) {
          tx.update(docRef, {
            malwareScanStatus: 'SCAN_FAILED',
            status: 'BLOCKED_MALWARE_SCAN',
            scanRetryable: false,
            nextScanRetryAt: null,
            scanLeaseUntil: null,
            scanReason: 'MAX_SCAN_RETRIES_EXCEEDED'
          });
          return 'MAXED';
        }
        const backoffMs = RETRY_BASE_BACKOFF_MS * Math.pow(2, claim.attempts - 1);
        tx.update(docRef, {
          nextScanRetryAt: new Date(nowMs + backoffMs).toISOString(),
          scanLeaseUntil: null
        });
        return 'RESCHEDULED';
      });
      if (retryOutcome === 'MAXED') summary.failedTerminal += 1;
      else if (retryOutcome === 'RESCHEDULED') summary.rescheduled += 1;
    }
  }

  return summary;
}

const scanUploadedEvidence = functions.storage.object().onFinalize(async (object, context) => {
  return processUploadedEvidenceObject(object, context || {});
});

const scanRegisteredEvidenceWorker = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth || typeof context.auth.uid !== 'string' || !context.auth.uid.trim()) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication required.');
  }
  const storagePath = String((data && data.storagePath) || '').trim();
  const generation = String((data && data.storageGeneration) || '').trim();
  if (!isValidEvidenceStoragePath(storagePath)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid scan request.');
  }
  // Intentionally ignore client-supplied storageBucket, contentType, and evidenceId.
  try {
    return await processUploadedEvidenceObject(
      { name: storagePath, generation, contentType: '' },
      { auth: context.auth }
    );
  } catch (err) {
    console.error(`[scanRegisteredEvidenceWorker Error] uid=${context.auth.uid}, code=${(err && err.code) || 'INTERNAL'}, msg=${(err && err.message) || err}`);
    if (err && err.statusCode === 401) throw new functions.https.HttpsError('unauthenticated', 'Authentication required.');
    if (err && err.statusCode === 403) throw new functions.https.HttpsError('permission-denied', 'Not authorized to scan evidence.');
    if (err && err.statusCode === 404) throw new functions.https.HttpsError('not-found', 'Evidence record not found.');
    if (err && err.statusCode === 400) throw new functions.https.HttpsError('invalid-argument', 'Invalid scan request.');
    if (err && err.statusCode === 409) throw new functions.https.HttpsError('failed-precondition', 'Evidence scan state conflict.');
    if (err && err.statusCode === 503) throw new functions.https.HttpsError('unavailable', 'Evidence scanning service temporarily unavailable.');
    throw new functions.https.HttpsError('internal', 'Evidence scan could not be completed.');
  }
});

const adminRequeueExhaustedEvidenceScan = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth || typeof context.auth.uid !== 'string' || !context.auth.uid.trim()) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication required.');
  }
  const willId = String((data && data.willId) || '').trim();
  const evidenceId = String((data && data.evidenceId) || '').trim();
  const reason = String((data && data.reason) || '').trim();
  const actorEmail = (context.auth.token && typeof context.auth.token.email === 'string')
    ? context.auth.token.email.trim()
    : null;
  try {
    return await commitAdminRequeueExhaustedScan({
      actorUid: context.auth.uid.trim(),
      actorEmail,
      willId,
      evidenceId,
      reason
    });
  } catch (err) {
    console.error(`[adminRequeueExhaustedEvidenceScan Error] uid=${context.auth.uid}, code=${(err && err.code) || 'INTERNAL'}, msg=${(err && err.message) || err}`);
    if (err && err.statusCode === 401) throw new functions.https.HttpsError('unauthenticated', 'Authentication required.');
    if (err && err.statusCode === 403) throw new functions.https.HttpsError('permission-denied', 'Not authorized to re-queue evidence scans.');
    if (err && err.statusCode === 404) throw new functions.https.HttpsError('not-found', 'Evidence record not found.');
    if (err && err.statusCode === 400) throw new functions.https.HttpsError('invalid-argument', 'Invalid re-queue request.');
    if (err && err.statusCode === 409) throw new functions.https.HttpsError('failed-precondition', 'Evidence record is not eligible for re-queue.');
    throw new functions.https.HttpsError('internal', 'Evidence re-queue could not be completed.');
  }
});

const retryPendingEvidenceScans = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async () => {
    return runRetryPendingEvidenceScans();
  });

module.exports = {
  scanUploadedEvidence,
  scanRegisteredEvidenceWorker,
  adminRequeueExhaustedEvidenceScan,
  retryPendingEvidenceScans,
  runRetryPendingEvidenceScans,
  preflightScannerConfiguration,
  isScannerConfigError,
  scanFormatAndHeuristicPreScreen,
  scanWithClamAvInstream,
  scanWithManagedAvWebhook,
  runAuthoritativeAntivirusScan,
  processUploadedEvidenceObject,
  resolveAuthenticatedScannerIdentity,
  verifyAuthorizedScanner,
  isLoopbackHost
};
