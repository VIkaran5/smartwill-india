'use strict';

/**
 * Validates Cashfree's order response against the server-created order terms.
 * No client-supplied amount, owner, or order identifier is trusted.
 */
function isCashfreeOrderPaymentValid(cfData, { expectedAmount, userId, orderId } = {}) {
  const expected = Number(expectedAmount);
  return Boolean(
    cfData &&
    typeof orderId === 'string' && orderId.length > 0 &&
    typeof userId === 'string' && userId.length > 0 &&
    Number.isFinite(expected) && expected >= 0 &&
    cfData.order_id === orderId &&
    cfData.customer_details && cfData.customer_details.customer_id === userId &&
    cfData.order_status === 'PAID' &&
    Number(cfData.order_amount) === expected &&
    cfData.order_currency === 'INR'
  );
}

function resolveCashfreeOrderStatus(cfData, isPaid) {
  if (isPaid === true) return 'PAID';
  if (cfData && cfData.order_status === 'PAID') return 'PAYMENT_MISMATCH';
  return (cfData && typeof cfData.order_status === 'string' && cfData.order_status) || 'PAYMENT_UNVERIFIED';
}

module.exports = { isCashfreeOrderPaymentValid, resolveCashfreeOrderStatus };
