'use strict';

/**
 * SmartWill India — Vercel Email Facade
 * Reuses the single shared implementation in functions/receiptEmail.internal.cjs
 * so Vercel and the standalone Firebase Functions package share identical logic.
 */
module.exports = require('../functions/receiptEmail.internal.cjs');
