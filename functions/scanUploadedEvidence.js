/**
 * SmartWill India — Authoritative Cloud Storage Malware Scanner & Trigger
 *
 * Strictly self-contained inside `functions/` (zero `../api/**` imports).
 * Architecture:
 *  1. `scanFormatAndHeuristicPreScreen`: Deterministic local format, size, EICAR,
 *     PE header, and active-script pre-screen. NEVER issues authoritative `CLEAN`
 *     clearance on its own.
 *  2. Authoritative External AV Engine (fail-closed):
 *     - ClamAV TCP daemon via native `zINSTREAM\0` wire protocol (`CLAMAV_HOST` / `CLAMAV_PORT`), OR
 *     - Authenticated Managed AV HTTP Webhook (`SMARTWILL_AV_WEBHOOK_URL` + HMAC/Bearer).
 *     If neither external AV engine is configured (or if it errors/times out),
 *     scanning fails closed (`ERR_AV_ENGINE_UNAVAILABLE`) and evidence remains `PENDING_SCAN`.
 *  3. `scanUploadedEvidence` (`storage.object().onFinalize`) &
 *     `scanRegisteredEvidenceWorker` (`https.onCall`).
 */

'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const functions = require('firebase-functions');
const {
  admin,
  initializeFirebaseAdmin,
  resolveRuntimeDeploymentPolicy,
  resolveBucketFromInit
} = require('./firebaseAdmin.internal.cjs');
const { computeSha256 } = require('./evidenceVerificationEngine.cjs');
const {
  commitServerMalwareScanResult,
  registerIsolatedTestEnv
} = require('./track1Persistence.internal.cjs');

const EVIDENCE_OBJECT_PATH_REGEX = /^users\/([A-Za-z0-9_.:-]+)\/wills\/([A-Za-z0-9_.-]+)\/evidence\/([^/\\]+)$/;
const MAX_SCAN_BYTES = 10 * 1024 * 1024;
const DEFAULT_CLAMAV_PORT = 3310;
const DEFAULT_SCAN_TIMEOUT_MS = 15000;
const CLAMAV_CHUNK_BYTES = 64 * 1024;
const EICAR_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

function createScannerErr(code, message, statusCode = 403) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  err.statusCode = statusCode;
  return err;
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
 * ClamAV clamd TCP `zINSTREAM\0` client (real binary length-prefixed framing).
 * Fails closed (`ERR_AV_ENGINE_UNAVAILABLE`) on network/timeout/malformed responses.
 */
function scanWithClamAvInstream(bytes, { host, port = DEFAULT_CLAMAV_PORT, timeoutMs = DEFAULT_SCAN_TIMEOUT_MS } = {}) {
  const cleanHost = typeof host === 'string' ? host.trim() : '';
  const numPort = Number(port);
  if (!cleanHost || !Number.isSafeInteger(numPort) || numPort <= 0 || numPort > 65535) {
    return Promise.reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Invalid ClamAV daemon host or port.', 503));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks = [];
    const socket = net.createConnection({ host: cleanHost, port: numPort });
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

    socket.on('connect', () => {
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
 * Authenticated Managed Antivirus HTTP/HTTPS webhook verifier.
 * Requires HTTPS in non-local/non-test runtimes and validates JSON verdict strictly.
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
    return Promise.reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Invalid SMARTWILL_AV_WEBHOOK_URL.', 503));
  }
  const cleanSecret = typeof secret === 'string' ? secret.trim() : '';
  const cleanBearer = typeof bearerToken === 'string' ? bearerToken.trim() : '';
  if (!cleanSecret && !cleanBearer) {
    return Promise.reject(createScannerErr(
      'ERR_AV_ENGINE_UNAVAILABLE',
      'Managed AV webhook requires at least one configured authentication credential (SMARTWILL_AV_WEBHOOK_SECRET or SMARTWILL_AV_BEARER_TOKEN).',
      503
    ));
  }
  const isLoopback = parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '::1';
  if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLoopback && (policy.allowTestDouble || policy.tier === 'LOCAL_EMULATOR'))) {
    return Promise.reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Managed AV webhook URL must use HTTPS.', 503));
  }

  const payloadStr = JSON.stringify({
    expectedHash,
    storagePath,
    storageBucket,
    storageGeneration,
    contentBase64: bytes.toString('base64')
  });
  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payloadStr, 'utf8')
  };
  if (cleanSecret) {
    headers['X-SmartWill-AV-Signature'] = crypto.createHmac('sha256', cleanSecret).update(payloadStr).digest('hex');
  }
  if (cleanBearer) {
    headers['Authorization'] = `Bearer ${cleanBearer}`;
  }

  const transport = parsedUrl.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = transport.request(parsedUrl, { method: 'POST', headers, timeout: timeoutMs }, (res) => {
      const respChunks = [];
      res.on('data', (c) => respChunks.push(c));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', `Managed AV webhook returned HTTP ${res.statusCode}.`, 503));
          return;
        }
        let body;
        try {
          body = JSON.parse(Buffer.concat(respChunks).toString('utf8'));
        } catch {
          reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Managed AV webhook returned invalid JSON.', 503));
          return;
        }
        if (body && body.verdict === 'CLEAN') {
          resolve(Object.freeze({
            scanResult: 'CLEAN',
            scanEngine: 'MANAGED_AV_WEBHOOK',
            engineDetail: String(body.engineVersion || body.signatureId || 'managed-av-clean'),
            reason: null
          }));
          return;
        }
        if (body && body.verdict === 'INFECTED') {
          resolve(Object.freeze({
            scanResult: 'INFECTED',
            scanEngine: 'MANAGED_AV_WEBHOOK',
            engineDetail: String(body.engineVersion || 'managed-av-infected'),
            reason: String(body.threatName || 'MANAGED_AV_THREAT_DETECTED')
          }));
          return;
        }
        reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', 'Managed AV webhook returned ambiguous verdict.', 503));
      });
    });

    req.on('timeout', () => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', `Managed AV webhook timed out after ${timeoutMs}ms.`, 503));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(createScannerErr('ERR_AV_ENGINE_UNAVAILABLE', `Managed AV webhook error: ${err && err.message ? err.message : 'unknown'}`, 503));
    });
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
    return scanWithClamAvInstream(bytes, { host: clamHost, port: clamPort, timeoutMs });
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
    503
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
 * Downloads generation-pinned object bytes from Firebase Storage, runs heuristic/format
 * pre-screening, obtains an authoritative verdict from ClamAV / Managed AV, and records
 * the result via `commitServerMalwareScanResult`.
 */
async function processUploadedEvidenceObject(object, context = {}) {
  if (!object || typeof object.name !== 'string') {
    return { status: 'IGNORED_INVALID_EVENT' };
  }
  const objectPath = object.name.trim();
  const match = EVIDENCE_OBJECT_PATH_REGEX.exec(objectPath);
  if (!match) {
    return { status: 'IGNORED_NON_EVIDENCE_PATH', storagePath: objectPath };
  }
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

  const explicitBucket = (object.bucket && String(object.bucket).trim())
    ? String(object.bucket).trim()
    : resolveBucketFromInit(admin);
  const bucket = (policy.allowTestDouble && context.bucket)
    ? context.bucket
    : (explicitBucket ? admin.storage().bucket(explicitBucket) : null);
  const actualBucketName = String((bucket && bucket.name) || explicitBucket || '').trim();
  if (!bucket || typeof bucket.file !== 'function' || !actualBucketName) {
    throw createScannerErr('ERR_STORAGE_BUCKET_REQUIRED', 'Authoritative storageBucket is mandatory for malware scanning.', 500);
  }

  const evidenceId = context.evidenceId
    ? String(context.evidenceId).trim()
    : await findRegisteredEvidenceId(db, willId, objectPath);
  if (!evidenceId) {
    return { status: 'SKIPPED_NOT_YET_REGISTERED', willId, storagePath: objectPath };
  }

  let generation = object.generation ? String(object.generation).trim() : '';
  if (!/^[1-9]\d*$/.test(generation)) {
    const metaFile = bucket.file(objectPath);
    const [meta] = await metaFile.getMetadata();
    generation = String((meta && meta.generation) || '').trim();
  }
  if (!/^[1-9]\d*$/.test(generation)) {
    throw createScannerErr('ERR_INVALID_STORAGE_GENERATION', 'Storage object missing valid positive generation.', 400);
  }

  const pinnedFile = bucket.file(objectPath, { generation });
  const [downloaded] = await pinnedFile.download();
  const fileBytes = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded || '');
  const expectedHash = computeSha256(fileBytes);

  const preScreen = scanFormatAndHeuristicPreScreen(fileBytes, {
    contentType: object.contentType || '',
    storagePath: objectPath
  });

  let finalVerdict;
  if (preScreen.preScreenStatus !== 'FORMAT_AND_HEURISTIC_PASSED') {
    finalVerdict = {
      scanResult: 'INFECTED',
      scanEngine: 'FORMAT_AND_HEURISTIC_PRE_SCREEN',
      preScreenStatus: preScreen.preScreenStatus,
      engineDetail: preScreen.reason,
      reason: preScreen.reason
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
      reason: avOutcome.reason || null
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

const scanUploadedEvidence = functions.storage.object().onFinalize(async (object, context) => {
  return processUploadedEvidenceObject(object, context || {});
});

const scanRegisteredEvidenceWorker = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError('unauthenticated', 'ERR_UNAUTHENTICATED_SCANNER: Authenticated scanner session required.');
  }
  const storagePath = String((data && data.storagePath) || '').trim();
  const storageBucket = String((data && data.storageBucket) || '').trim();
  const generation = String((data && data.storageGeneration) || '').trim();
  const contentType = String((data && data.contentType) || '').trim();
  const evidenceId = data && data.evidenceId ? String(data.evidenceId).trim() : null;
  if (!storagePath) {
    throw new functions.https.HttpsError('invalid-argument', 'ERR_INVALID_SCAN_RESULT_PAYLOAD: storagePath is required.');
  }
  try {
    return await processUploadedEvidenceObject(
      { name: storagePath, bucket: storageBucket, generation, contentType },
      { ...context, evidenceId }
    );
  } catch (err) {
    if (err && err.statusCode === 401) throw new functions.https.HttpsError('unauthenticated', err.message);
    if (err && err.statusCode === 403) throw new functions.https.HttpsError('permission-denied', err.message);
    if (err && err.statusCode === 404) throw new functions.https.HttpsError('not-found', err.message);
    if (err && err.statusCode === 400) throw new functions.https.HttpsError('invalid-argument', err.message);
    if (err && err.statusCode === 503) throw new functions.https.HttpsError('unavailable', err.message);
    throw new functions.https.HttpsError('internal', err && err.message ? err.message : 'ERR_SCAN_FAILED');
  }
});

module.exports = {
  scanUploadedEvidence,
  scanRegisteredEvidenceWorker,
  scanFormatAndHeuristicPreScreen,
  scanWithClamAvInstream,
  scanWithManagedAvWebhook,
  runAuthoritativeAntivirusScan,
  processUploadedEvidenceObject,
  resolveAuthenticatedScannerIdentity
};
