'use strict';

/**
 * SmartWill India — Shared Idempotent Receipt Email Helper
 *
 * Lives under functions/ so it works identically in:
 *  - Firebase Cloud Functions standalone package (reconcileOrders.js)
 *  - Vercel Serverless Functions (api/email.js & api/verify-payment.js)
 *
 * Guarantee:
 *  - Legacy PAID orders with NO receiptEmail state map are NEVER emailed.
 *  - Only writers transitioning an order to PAID set receiptEmail.status = 'PENDING'.
 *  - Transactional claim/lease lock ensures at most one active sender at a time.
 *  - Resend Idempotency-Key header ("receipt-<orderId>") provides 24h provider-side dedup.
 *  - Missing RESEND_API_KEY records 'SKIPPED_NO_KEY' without consuming an attempt.
 *  - Email failure or timeout NEVER changes payment settlement status.
 */

const crypto = require('node:crypto');

const SENDER_EMAIL = process.env.SENDER_EMAIL || 'SmartWill India <onboarding@resend.dev>';
const SUPPORT_EMAIL = 'smartwillindia.help@gmail.com';
const DASHBOARD_URL = 'https://www.smartwillindia.in/app';

const DEFAULT_SEND_TIMEOUT_MS = 8000;
const DEFAULT_LEASE_MS = 120000; // 2 minutes
const MAX_RECEIPT_ATTEMPTS = 5;
const RETRYABLE_STATUSES = new Set(['PENDING', 'FAILED', 'SKIPPED_NO_KEY']);

const INITIAL_PAID_RECEIPT_EMAIL = Object.freeze({
  status: 'PENDING',
  attempts: 0
});

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toValidDate(value) {
  if (value === null || value === undefined) return new Date();
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? new Date() : value;
  }
  if (typeof value === 'object') {
    if (typeof value.toDate === 'function') {
      try {
        const d = value.toDate();
        if (d instanceof Date && !Number.isNaN(d.getTime())) return d;
      } catch (_) {}
    }
    const secs = value._seconds !== undefined ? Number(value._seconds) : Number(value.seconds);
    const nanos = value._nanoseconds !== undefined ? Number(value._nanoseconds) : Number(value.nanoseconds || 0);
    if (Number.isFinite(secs)) {
      const d = new Date(secs * 1000 + Math.floor((Number.isFinite(nanos) ? nanos : 0) / 1e6));
      if (!Number.isNaN(d.getTime())) return d;
    }
    return new Date();
  }
  if (typeof value === 'number' || typeof value === 'string') {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function formatPaidAtDate(paidAt) {
  return toValidDate(paidAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

function buildReceiptHtml({ name, orderId, amount, dateStr }) {
  const safeName = escapeHtml(name || 'Customer');
  const safeOrderId = escapeHtml(orderId || '');
  const safeDateStr = escapeHtml(dateStr || '');
  const safeAmount = escapeHtml(amount ?? '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Your SmartWill Document & Payment Receipt</title>
  <style>
    body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0b0c16; color: #f1f5f9; }
    .wrapper { width: 100%; max-width: 620px; margin: 0 auto; padding: 24px 16px; box-sizing: border-box; }
    .card { background-color: #151828; border: 1px solid #232942; border-radius: 12px; padding: 32px 24px; }
    .header { text-align: center; margin-bottom: 24px; }
    .brand-title { color: #f6c860; font-size: 24px; font-weight: 700; margin: 0; letter-spacing: -0.5px; }
    .brand-sub { color: #94a3b8; font-size: 13px; margin-top: 4px; text-transform: uppercase; letter-spacing: 1px; }
    .receipt-box { background-color: #1c2136; border: 1px solid #2d3553; border-radius: 8px; padding: 18px; margin: 20px 0; }
    .receipt-row { display: flex; justify-content: space-between; padding: 6px 0; font-size: 14px; border-bottom: 1px solid #242a42; }
    .receipt-row:last-child { border-bottom: none; font-weight: 700; color: #4ade80; font-size: 16px; margin-top: 4px; }
    .guide-box { background-color: rgba(246, 200, 96, 0.08); border-left: 4px solid #f6c860; padding: 16px; border-radius: 4px; margin: 24px 0; }
    .guide-step { margin-bottom: 12px; font-size: 14px; line-height: 1.5; color: #e2e8f0; }
    .btn { display: inline-block; background: linear-gradient(135deg, #f6c860, #d4a337); color: #0b0c16 !important; text-decoration: none; font-weight: 700; font-size: 15px; padding: 14px 28px; border-radius: 8px; text-align: center; margin: 20px 0; }
    .footer { text-align: center; font-size: 12px; color: #64748b; margin-top: 24px; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="card">
      <div class="header">
        <h1 class="brand-title">SmartWill India</h1>
        <div class="brand-sub">Order Confirmation & Legal Guide</div>
      </div>

      <p style="font-size: 16px; line-height: 1.6; color: #e2e8f0;">
        Dear <strong>${safeName}</strong>,
      </p>
      <p style="font-size: 14px; line-height: 1.6; color: #cbd5e1;">
        Thank you for choosing SmartWill India. Your payment of <strong>₹${safeAmount} INR</strong> has been verified successfully via Cashfree, and your legally structured Will document is finalized.
      </p>

      <div class="receipt-box">
        <div class="receipt-row">
          <span style="color: #94a3b8;">Order Reference:</span>
          <span style="font-family: monospace; color: #f1f5f9;">${safeOrderId}</span>
        </div>
        <div class="receipt-row">
          <span style="color: #94a3b8;">Date &amp; Time:</span>
          <span>${safeDateStr}</span>
        </div>
        <div class="receipt-row">
          <span style="color: #94a3b8;">Status:</span>
          <span style="color: #4ade80;">PAID &amp; CONFIRMED</span>
        </div>
        <div class="receipt-row">
          <span>Amount Paid:</span>
          <span>₹${safeAmount} INR</span>
        </div>
      </div>

      <div style="text-align: center;">
        <a href="${DASHBOARD_URL}" class="btn">Access / Re-Download Your Will</a>
      </div>

      <div class="guide-box">
        <h3 style="margin: 0 0 12px 0; color: #f6c860; font-size: 15px;">
          ⚠️ Next Steps: Making Your Will Legally Valid (Indian Succession Act 1925)
        </h3>
        <div class="guide-step">
          <strong>1. Plain Paper Printout:</strong> Print the downloaded PDF on standard A4 paper. (Under Indian law, non-testamentary stamp paper is NOT mandatory).
        </div>
        <div class="guide-step">
          <strong>2. Sign Each Page:</strong> Sign or place your thumb impression at the bottom of <em>every single page</em> in the designated area.
        </div>
        <div class="guide-step">
          <strong>3. Two Independent Witnesses:</strong> Two adult witnesses must physically watch you sign, and then sign the attestation section. <em>Important: Beneficiaries or their spouses cannot act as witnesses.</em>
        </div>
        <div class="guide-step">
          <strong>4. Safe Storage:</strong> Registration at the Sub-Registrar's office is optional. Keep the signed physical original in a secure locker or with a trusted family executor.
        </div>
      </div>

      <p style="font-size: 13px; color: #94a3b8; line-height: 1.6;">
        If you ever need to access or review your document again, simply log into <a href="${DASHBOARD_URL}" style="color: #f6c860;">SmartWill India</a> with your registered email.
      </p>

      <div class="footer">
        SmartWill Digital Technologies India &bull; Hyderabad, Telangana, India<br>
        For questions or assistance: <a href="mailto:${SUPPORT_EMAIL}" style="color: #94a3b8;">${SUPPORT_EMAIL}</a><br>
        <em>SmartWill India provides automated legal document technology under the Indian Succession Act 1925 and is not a law firm.</em>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildReceiptText({ name, orderId, amount, dateStr }) {
  const safeName = name || 'Customer';
  return `SMARTWILL INDIA — ORDER CONFIRMATION & PAYMENT RECEIPT
============================================================

Dear ${safeName},

Thank you for choosing SmartWill India. Your payment has been received and verified.

RECEIPT DETAILS:
----------------
• Order ID: ${orderId}
• Date: ${dateStr}
• Status: PAID & VERIFIED
• Amount: ₹${amount} INR
• Payment Gateway: Cashfree Payments India

ACCESS YOUR WILL:
-----------------
You can download or re-access your finalized document anytime by visiting:
${DASHBOARD_URL}

HOW TO MAKE YOUR WILL LEGALLY VALID (Indian Succession Act 1925):
-----------------------------------------------------------------
1. PRINT: Print your PDF on plain A4 paper (stamp paper is not required).
2. SIGN: Sign or affix your thumb impression at the bottom of EVERY page.
3. ATTEST: Have TWO (2) adult independent witnesses physically observe you sign and attest the document. (Beneficiaries cannot be witnesses).
4. SAFEKEEPING: Keep the original signed document in a secure location or safe deposit box. (Registration is optional under Indian law).

Need help? Contact support at: ${SUPPORT_EMAIL}

Warm regards,
SmartWill India Team
https://www.smartwillindia.in
`;
}

async function sendTransactionEmail({ to, name, orderId, amount, paidAt, timeoutMs = DEFAULT_SEND_TIMEOUT_MS }) {
  if (!to || typeof to !== 'string' || !to.includes('@')) {
    console.warn(`[Mailer Skipped] Invalid recipient email: "${to}" for order ${orderId}`);
    return { success: false, reason: 'Invalid recipient email' };
  }

  const dateStr = formatPaidAtDate(paidAt);
  const html = buildReceiptHtml({ name, orderId, amount: amount || 299, dateStr });
  const text = buildReceiptText({ name, orderId, amount: amount || 299, dateStr });
  const subject = `Order Confirmed: Your Will Document (Order #${orderId}) — SmartWill India`;

  const senderEmail = process.env.SENDER_EMAIL || SENDER_EMAIL;
  const resendApiKey = process.env.RESEND_API_KEY;
  if (!resendApiKey) {
    console.log(`[Mailer Prepared] Automated receipt prepared for ${to} (Order #${orderId}). To send live emails, set RESEND_API_KEY.`);
    return { success: false, skipped: true, provider: 'mock_prepared', note: 'RESEND_API_KEY pending' };
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  try {
    if (controller && timeoutMs > 0) {
      timer = setTimeout(() => controller.abort(), timeoutMs);
    }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `receipt-${String(orderId).slice(0, 200)}`
      },
      body: JSON.stringify({
        from: senderEmail,
        to: [to],
        subject,
        html,
        text
      }),
      ...(controller ? { signal: controller.signal } : {})
    });

    const data = await response.json();
    if (response.ok) {
      console.log(`[Mailer Success] Receipt email sent via Resend to ${to} for order ${orderId}. ResendId=${data.id}`);
      return { success: true, provider: 'resend', id: data.id };
    }
    console.error(`[Mailer Resend Error] Status=${response.status}:`, data);
    return { success: false, provider: 'resend', error: data.message || `Resend API error (${response.status})` };
  } catch (err) {
    const isTimeout = err && (err.name === 'AbortError' || /abort|timeout/i.test(String(err.message || '')));
    const msg = isTimeout ? `Resend send timeout after ${timeoutMs}ms` : err.message;
    console.error(`[Mailer Network Error] Failed to call Resend API: ${msg}`);
    return { success: false, provider: 'resend', error: msg };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function runWithTimeout(promise, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer = null;
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Receipt email send timeout after ${timeoutMs}ms`)), timeoutMs);
    Promise.resolve(promise).then(
      (val) => { clearTimeout(timer); resolve(val); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

function sanitizeError(errOrMsg) {
  const raw = typeof errOrMsg === 'string' ? errOrMsg : (errOrMsg && errOrMsg.message) || 'SEND_FAILED';
  return String(raw).slice(0, 200);
}

/**
 * Atomically claims, sends (with timeout), and finalizes the receipt email state
 * on orders/{orderId}. Never throws for delivery failures.
 */
async function dispatchOrderReceiptEmail({
  db,
  orderId,
  recipientEmail = null,
  recipientName = null,
  sendEmail = sendTransactionEmail,
  timeoutMs = DEFAULT_SEND_TIMEOUT_MS,
  leaseMs = DEFAULT_LEASE_MS,
  maxAttempts = MAX_RECEIPT_ATTEMPTS,
  now = () => Date.now()
}) {
  if (!db || !orderId) {
    return { sent: false, reason: 'INVALID_ARGS' };
  }
  const orderRef = db.collection('orders').doc(orderId);
  const claimId = crypto.randomUUID();
  const isDefaultSender = sendEmail === sendTransactionEmail;

  // Phase 1: Transactional eligibility check & lease claim
  let claim = null;
  try {
    claim = await db.runTransaction(async (t) => {
      const snap = await t.get(orderRef);
      if (!snap.exists) return { proceed: false, reason: 'ORDER_NOT_FOUND' };
      const data = snap.data() || {};
      if (data.status !== 'PAID') return { proceed: false, reason: 'ORDER_NOT_PAID' };

      // Legacy PAID orders with no receiptEmail map must NEVER be emailed
      const re = data.receiptEmail;
      if (!re || typeof re !== 'object' || Array.isArray(re)) {
        return { proceed: false, reason: 'LEGACY_NO_RECEIPT_STATE' };
      }

      if (re.status === 'SENT') return { proceed: false, reason: 'ALREADY_SENT' };

      const nowMs = now();
      const priorAttempts = Number.isFinite(Number(re.attempts)) ? Number(re.attempts) : 0;

      if (re.status === 'SENDING') {
        const leaseExpiryMs = typeof re.leaseExpiresAt === 'string' ? Date.parse(re.leaseExpiresAt) : Number(re.leaseExpiresAt);
        if (Number.isFinite(leaseExpiryMs) && leaseExpiryMs > nowMs) {
          return { proceed: false, reason: 'LEASE_ACTIVE' };
        }
      } else if (!RETRYABLE_STATUSES.has(re.status)) {
        return { proceed: false, reason: 'UNRETRYABLE_STATUS' };
      }

      if (priorAttempts >= maxAttempts) {
        return { proceed: false, reason: 'MAX_ATTEMPTS_REACHED' };
      }

      // Missing RESEND_API_KEY on default sender must NOT consume an attempt
      if (isDefaultSender && !process.env.RESEND_API_KEY) {
        t.update(orderRef, {
          receiptEmail: {
            ...re,
            status: 'SKIPPED_NO_KEY',
            attempts: priorAttempts,
            claimId: null,
            leaseExpiresAt: null,
            lastError: 'RESEND_API_KEY_MISSING'
          }
        });
        return { proceed: false, reason: 'SKIPPED_NO_KEY' };
      }

      const nextAttempts = priorAttempts + 1;
      t.update(orderRef, {
        receiptEmail: {
          ...re,
          status: 'SENDING',
          claimId,
          leaseExpiresAt: new Date(nowMs + leaseMs).toISOString(),
          attempts: nextAttempts,
          lastAttemptAt: new Date(nowMs).toISOString()
        }
      });

      return {
        proceed: true,
        priorAttempts,
        amount: data.amount_paid ?? data.amount ?? 299,
        paidAt: data.paidAt || nowMs,
        to: recipientEmail || data.customerEmail || data.email || null,
        name: recipientName || data.customerName || data.name || null
      };
    });
  } catch (claimErr) {
    console.warn(`[Receipt Email Claim Warning] orderId=${orderId}, error=${sanitizeError(claimErr)}`);
    return { sent: false, reason: 'CLAIM_FAILED' };
  }

  if (!claim || !claim.proceed) {
    return { sent: false, reason: claim ? claim.reason : 'SKIPPED' };
  }

  // Phase 2: Execute send outside transaction with hard timeout
  let sendResult = null;
  let sendError = null;
  if (!claim.to || typeof claim.to !== 'string' || !claim.to.includes('@')) {
    sendError = 'INVALID_RECIPIENT_EMAIL';
  } else {
    try {
      sendResult = await runWithTimeout(
        sendEmail({
          to: claim.to,
          name: claim.name,
          orderId,
          amount: claim.amount,
          paidAt: claim.paidAt,
          timeoutMs
        }),
        timeoutMs
      );
    } catch (err) {
      sendError = sanitizeError(err);
    }
  }

  // Phase 3: Finalize only if this worker still owns claimId
  const skippedNoKey = Boolean(sendResult && sendResult.provider === 'mock_prepared');
  const didSend = Boolean(!sendError && sendResult && sendResult.success === true && !skippedNoKey);
  try {
    await db.runTransaction(async (t) => {
      const snap = await t.get(orderRef);
      if (!snap.exists) return;
      const cur = (snap.data() || {}).receiptEmail;
      if (!cur || cur.claimId !== claimId) return;

      if (skippedNoKey) {
        t.update(orderRef, {
          receiptEmail: {
            ...cur,
            status: 'SKIPPED_NO_KEY',
            attempts: claim.priorAttempts,
            claimId: null,
            leaseExpiresAt: null,
            lastError: 'RESEND_API_KEY_MISSING'
          }
        });
      } else if (didSend) {
        t.update(orderRef, {
          receiptEmail: {
            ...cur,
            status: 'SENT',
            provider: sendResult.provider || 'resend',
            providerMessageId: sendResult.id || null,
            sentAt: new Date(now()).toISOString(),
            claimId: null,
            leaseExpiresAt: null,
            lastError: null
          }
        });
      } else {
        t.update(orderRef, {
          receiptEmail: {
            ...cur,
            status: 'FAILED',
            claimId: null,
            leaseExpiresAt: null,
            lastError: sanitizeError(sendError || (sendResult && (sendResult.error || sendResult.reason)) || 'SEND_FAILED')
          }
        });
      }
    });
  } catch (finErr) {
    console.warn(`[Receipt Email Finalize Warning] orderId=${orderId}, error=${sanitizeError(finErr)}`);
  }

  return didSend
    ? { sent: true, providerMessageId: sendResult.id || null }
    : { sent: false, reason: skippedNoKey ? 'SKIPPED_NO_KEY' : sanitizeError(sendError || (sendResult && (sendResult.error || sendResult.reason)) || 'SEND_FAILED') };
}

module.exports = {
  DEFAULT_SEND_TIMEOUT_MS,
  DEFAULT_LEASE_MS,
  MAX_RECEIPT_ATTEMPTS,
  INITIAL_PAID_RECEIPT_EMAIL,
  sendTransactionEmail,
  dispatchOrderReceiptEmail,
  buildReceiptHtml,
  buildReceiptText
};
