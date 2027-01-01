'use strict';

const crypto = require('node:crypto');

const MAX_WEBHOOK_BYTES = 256 * 1024;
const SUPPORTED_PAYMENT_WEBHOOK_TYPES = Object.freeze(new Set([
  'PAYMENT_SUCCESS_WEBHOOK',
  'PAYMENT_FAILED_WEBHOOK',
  'PAYMENT_USER_DROPPED_WEBHOOK'
]));

function getHeaderSingle(headers, targetName) {
  if (!headers || typeof headers !== 'object') return { present: false, value: null };
  const target = targetName.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) {
      const raw = headers[key];
      if (raw === undefined || raw === null) return { present: false, value: null };
      if (Array.isArray(raw)) {
        if (raw.length === 0) return { present: false, value: null };
        return { present: true, value: null }; // Reject duplicate headers fail-closed.
      }
      const trimmed = String(raw).trim();
      return { present: true, value: trimmed || null };
    }
  }
  return { present: false, value: null };
}

function isCashfreeWebhookRequest(req) {
  const headers = req && req.headers;
  const sig = getHeaderSingle(headers, 'x-webhook-signature');
  const ts = getHeaderSingle(headers, 'x-webhook-timestamp');
  return Boolean(sig.present || ts.present);
}

function extractWebhookHeaders(req) {
  const headers = req && req.headers;
  const sig = getHeaderSingle(headers, 'x-webhook-signature');
  const ts = getHeaderSingle(headers, 'x-webhook-timestamp');
  const attempt = getHeaderSingle(headers, 'x-webhook-attempt');
  const version = getHeaderSingle(headers, 'x-webhook-version');

  if (!sig.present || !ts.present || !sig.value || !ts.value) {
    return { ok: false, code: 'ERR_WEBHOOK_HEADERS_INVALID', error: 'Missing or invalid webhook signature headers.' };
  }
  // Format check only — NO hard timestamp age cutoff until real Cashfree sandbox
  // retry timestamp behavior (regenerated vs reused) is observed.
  if (!/^\d{10,16}$/.test(ts.value)) {
    return { ok: false, code: 'ERR_WEBHOOK_HEADERS_INVALID', error: 'Invalid webhook timestamp format.' };
  }
  return {
    ok: true,
    signature: sig.value,
    timestamp: ts.value,
    attempt: attempt.value || null,
    version: version.value || null
  };
}

function readRawBodyUtf8(req, maxBytes = MAX_WEBHOOK_BYTES) {
  return new Promise((resolve, reject) => {
    if (!req || typeof req.on !== 'function') {
      const err = new Error('Request stream unavailable for webhook signature verification.');
      err.code = 'ERR_WEBHOOK_STREAM_ERROR';
      reject(err);
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;

    const finishReject = (code, message) => {
      if (settled) return;
      settled = true;
      const err = new Error(message);
      err.code = code;
      reject(err);
    };

    // Use data/end/error events (not for-await) because @vercel/node's restoreBody()
    // patches req.on / req.addListener specifically for 'data' and 'end'.
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        finishReject('ERR_WEBHOOK_PAYLOAD_TOO_LARGE', 'Webhook payload exceeds maximum allowed size.');
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => {
      finishReject('ERR_WEBHOOK_STREAM_ERROR', 'Failed to read raw webhook request body.');
    });
  });
}

function verifyCashfreeWebhookSignature({ rawBodyUtf8, timestamp, signature, secretKey }) {
  if (typeof rawBodyUtf8 !== 'string' || !rawBodyUtf8.length) return false;
  if (typeof timestamp !== 'string' || !timestamp.length) return false;
  if (typeof signature !== 'string' || !signature.length) return false;
  if (typeof secretKey !== 'string' || !secretKey.length) return false;

  const expectedB64 = crypto
    .createHmac('sha256', secretKey)
    .update(timestamp + rawBodyUtf8)
    .digest('base64');

  const expectedBuf = Buffer.from(expectedB64, 'utf8');
  const receivedBuf = Buffer.from(signature, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

module.exports = {
  MAX_WEBHOOK_BYTES,
  SUPPORTED_PAYMENT_WEBHOOK_TYPES,
  isCashfreeWebhookRequest,
  extractWebhookHeaders,
  readRawBodyUtf8,
  verifyCashfreeWebhookSignature
};
