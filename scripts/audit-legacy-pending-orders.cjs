#!/usr/bin/env node
'use strict';

/**
 * SmartWill India - Operational Audit Script: Legacy Pending Orders
 *
 * Scans Firestore for orders remaining in PENDING status, identifies users
 * with multiple PENDING orders for the same Will (legacy pre-Final13 concurrency),
 * inspects Cashfree status, detects reservation ownership conflicts using the
 * production `pendingOrderId` schema, and produces an actionable reconciliation
 * report without blindly failing payable orders.
 *
 * Safety Protocol:
 *   - Strictly READ-ONLY. Never mutates, cancels, or deletes orders.
 *   - Safeguards ACTIVE_FRESH orders (<30 min old) against premature cancellation.
 *   - Unverified orders (missing credentials or gateway errors) are classified
 *     as UNCHECKED / VERIFICATION_FAILED, NEVER as STALE_UNATTEMPTED.
 *   - Production-ready schema verification against `orderReservations.pendingOrderId`.
 *   - Explicit Cashfree environment resolution (prevents accidental sandbox queries in prod).
 *
 * Usage:
 *   node scripts/audit-legacy-pending-orders.cjs [--seed-demo] [--test] [--env=production|sandbox] [--json]
 */

const crypto = require('crypto');
const admin = require('firebase-admin');

// Configuration
const PROJECT_ID = process.env.GCLOUD_PROJECT || 'smartwill-india';
const IS_EMULATOR = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

if (!admin.apps.length) {
  admin.initializeApp({ projectId: PROJECT_ID });
}
const db = admin.firestore();

function getOrderReservationId(uid, willId) {
  return crypto.createHash('sha256')
    .update(`${uid}\0${willId}`)
    .digest('hex');
}

/**
 * Safely resolve Cashfree environment without guessing in production.
 */
function resolveCashfreeEnvironment(cliEnv) {
  if (cliEnv) {
    const norm = String(cliEnv).toLowerCase().trim();
    if (norm === 'production' || norm === 'prod') return 'production';
    if (norm === 'sandbox' || norm === 'test') return 'sandbox';
    throw new Error(`Invalid --env specified: "${cliEnv}". Must be "production" or "sandbox".`);
  }

  if (process.env.CASHFREE_ENV) {
    const norm = String(process.env.CASHFREE_ENV).toLowerCase().trim();
    if (norm === 'production' || norm === 'prod') return 'production';
    if (norm === 'sandbox' || norm === 'test') return 'sandbox';
  }

  if (IS_EMULATOR) {
    return 'sandbox';
  }

  // In real production, require explicit selection
  return null;
}

/**
 * Query Cashfree order status via REST API with explicit endpoint and error handling.
 */
async function queryCashfreeOrder(orderId, options = {}) {
  const {
    customFetch,
    env = null,
    appId = process.env.CASHFREE_APP_ID,
    secretKey = process.env.CASHFREE_SECRET_KEY
  } = options;
  const fetchFn = customFetch || global.fetch;
  const effectiveAppId = appId || (customFetch ? 'mock-app-id' : null);
  const effectiveSecretKey = secretKey || (customFetch ? 'mock-secret-key' : null);

  if (!env) {
    return {
      status: 'UNCHECKED',
      reason: 'Environment unspecified (--env=production|sandbox required in production mode)'
    };
  }

  if (!effectiveAppId || !effectiveSecretKey) {
    return {
      status: 'UNCHECKED',
      reason: 'Missing CASHFREE_APP_ID or CASHFREE_SECRET_KEY credentials'
    };
  }

  const baseUrl = env === 'production'
    ? 'https://api.cashfree.com'
    : 'https://sandbox.cashfree.com';

  try {
    const res = await fetchFn(`${baseUrl}/pg/orders/${encodeURIComponent(orderId)}`, {
      method: 'GET',
      headers: {
        'x-client-id': effectiveAppId,
        'x-client-secret': effectiveSecretKey,
        'x-api-version': '2023-08-01'
      }
    });

    if (res.status === 404) {
      return {
        status: 'NOT_FOUND',
        httpStatus: 404,
        description: 'Order not found on Cashfree gateway (404)'
      };
    }
    if (!res.ok) {
      return {
        status: 'GATEWAY_ERROR',
        httpStatus: res.status,
        description: `Cashfree gateway returned HTTP ${res.status}`
      };
    }
    const data = await res.json();
    return {
      status: 'OK',
      httpStatus: 200,
      cashfreeOrderStatus: data.order_status,
      cashfreeAmount: data.order_amount,
      cashfreeCurrency: data.order_currency,
      customerDetails: data.customer_details,
      description: `Cashfree status: ${data.order_status} (₹${data.order_amount})`
    };
  } catch (err) {
    return {
      status: 'NETWORK_ERROR',
      error: err.message,
      description: `Network I/O error querying Cashfree: ${err.message}`
    };
  }
}

/**
 * Seed realistic test data in Firestore emulator for audit demonstration.
 * Uses the exact production schema (orderReservations.pendingOrderId).
 */
async function seedDemoData() {
  if (!IS_EMULATOR) {
    throw new Error('Refusing to seed demo data outside Firestore Emulator.');
  }

  console.log('Seeding simulated legacy orders in Firestore emulator (production schema)...');
  const batch = db.batch();
  const now = Date.now();
  const fortyFiveMinAgo = admin.firestore.Timestamp.fromMillis(now - 45 * 60 * 1000);
  const fiveMinAgo = admin.firestore.Timestamp.fromMillis(now - 5 * 60 * 1000);
  const sixtyMinAgo = admin.firestore.Timestamp.fromMillis(now - 60 * 60 * 1000);

  // 1. User with DUPLICATE pending orders for same Will (Legacy pre-Final13 concurrency race)
  const uidDup = 'audit-demo-duplicate-user';
  const willDup = 'will-demo-duplicate';
  const order1 = 'SW_LEGACY_DUP_001';
  const order2 = 'SW_LEGACY_DUP_002';
  const resIdDup = getOrderReservationId(uidDup, willDup);

  batch.set(db.collection('orders').doc(order1), {
    orderId: order1,
    uid: uidDup,
    willId: willDup,
    amount: 249,
    expectedAmount: 249,
    creditRedeemed: 50,
    status: 'PENDING',
    currency: 'INR',
    createdAt: fortyFiveMinAgo
  });
  batch.set(db.collection('orders').doc(order2), {
    orderId: order2,
    uid: uidDup,
    willId: willDup,
    amount: 299,
    expectedAmount: 299,
    creditRedeemed: 0,
    status: 'PENDING',
    currency: 'INR',
    createdAt: fortyFiveMinAgo
  });
  // Production Schema: pendingOrderId strictly written
  batch.set(db.collection('orderReservations').doc(resIdDup), {
    pendingOrderId: order1,
    uid: uidDup,
    willId: willDup,
    updatedAt: fortyFiveMinAgo
  });
  batch.set(db.collection('referralCredits').doc(uidDup), {
    balance: 50,
    totalEarned: 50,
    creditPendingOrderId: order1
  });

  // 2. User with ACTIVE_FRESH pending order (recent user checkout < 30m, must NOT be cancelled)
  const uidFresh = 'audit-demo-fresh-user';
  const willFresh = 'will-demo-fresh';
  const orderFresh = 'SW_FRESH_003';
  const resIdFresh = getOrderReservationId(uidFresh, willFresh);

  batch.set(db.collection('orders').doc(orderFresh), {
    orderId: orderFresh,
    uid: uidFresh,
    willId: willFresh,
    amount: 299,
    expectedAmount: 299,
    creditRedeemed: 0,
    status: 'PENDING',
    currency: 'INR',
    createdAt: fiveMinAgo
  });
  batch.set(db.collection('orderReservations').doc(resIdFresh), {
    pendingOrderId: orderFresh,
    uid: uidFresh,
    willId: willFresh,
    updatedAt: fiveMinAgo
  });

  // 3. User with STALE unattempted pending order
  const uidStale = 'audit-demo-stale-user';
  const willStale = 'will-demo-stale';
  const orderStale = 'SW_STALE_004';

  batch.set(db.collection('orders').doc(orderStale), {
    orderId: orderStale,
    uid: uidStale,
    willId: willStale,
    amount: 299,
    expectedAmount: 299,
    creditRedeemed: 0,
    status: 'PENDING',
    currency: 'INR',
    createdAt: sixtyMinAgo
  });

  await batch.commit();
  console.log('Demo seed completed successfully using production schema (pendingOrderId).\n');
}

/**
 * Main Audit Execution
 */
async function runAudit(options = {}) {
  const {
    isJson = false,
    customFetch = null,
    cliEnv = null
  } = options;

  const now = Date.now();
  const env = resolveCashfreeEnvironment(cliEnv);

  console.log('========================================================================');
  console.log('SmartWill India — Legacy Pending Order Audit & Reconciliation Inspection');
  console.log(`Timestamp: ${new Date(now).toISOString()} | Project: ${PROJECT_ID}`);
  console.log(`Environment: ${IS_EMULATOR ? 'Firestore Emulator' : 'Production'} | Cashfree Gateway: ${env || 'UNSPECIFIED (Safety Pause)'}`);
  console.log('Mode: STRICTLY READ-ONLY (Zero Mutation Guarantee)');
  console.log('========================================================================\n');

  if (!env && !IS_EMULATOR) {
    console.warn('⚠️  [SAFETY NOTICE] Cashfree environment not explicitly specified (--env=production or --env=sandbox).');
    console.warn('    Cashfree API calls are held in UNCHECKED status to avoid querying incorrect endpoints.\n');
  }

  // Step 1: Query all PENDING orders
  const pendingSnap = await db.collection('orders').where('status', '==', 'PENDING').get();
  const totalPending = pendingSnap.size;
  console.log(`[Query] Found ${totalPending} order(s) currently with status PENDING.\n`);

  if (totalPending === 0) {
    console.log('No pending orders found. System state is clean.');
    return { totalPending: 0, duplicateGroups: 0, groups: [] };
  }

  // Step 2: Group orders by composite key (uid, willId)
  const groupsMap = new Map();

  for (const doc of pendingSnap.docs) {
    const data = doc.data();
    const orderId = doc.id;
    const uid = data.uid || 'UNKNOWN_UID';
    const willId = data.willId || 'UNKNOWN_WILL';
    const groupKey = `${uid}:::${willId}`;

    if (!groupsMap.has(groupKey)) {
      groupsMap.set(groupKey, {
        uid,
        willId,
        orders: []
      });
    }

    let createdMillis = null;
    if (data.createdAt && typeof data.createdAt.toMillis === 'function') {
      createdMillis = data.createdAt.toMillis();
    } else if (data.createdAt instanceof Date) {
      createdMillis = data.createdAt.getTime();
    } else if (typeof data.createdAt === 'number') {
      createdMillis = data.createdAt;
    }

    const ageMinutes = createdMillis ? Math.round((now - createdMillis) / (60 * 1000)) : null;

    groupsMap.get(groupKey).orders.push({
      orderId,
      amount: data.amount,
      expectedAmount: data.expectedAmount,
      creditRedeemed: data.creditRedeemed || 0,
      currency: data.currency || 'INR',
      createdMillis,
      ageMinutes,
      rawStatus: data.status
    });
  }

  // Step 3: Audit each group against orderReservations and referralCredits
  const auditResults = [];
  let duplicateGroupsCount = 0;
  let reservationConflictCount = 0;
  let activeFreshCount = 0;
  let staleCount = 0;
  let settledPendingCount = 0;
  let uncheckedCount = 0;
  let verificationFailedCount = 0;

  for (const [groupKey, group] of groupsMap.entries()) {
    const { uid, willId, orders } = group;
    const isDuplicate = orders.length > 1;
    if (isDuplicate) duplicateGroupsCount++;

    // Fetch orderReservation doc using production pendingOrderId schema
    const resId = getOrderReservationId(uid, willId);
    const resDoc = await db.collection('orderReservations').doc(resId).get();
    const reservationData = resDoc.exists ? resDoc.data() : null;
    // CRITICAL: Production api/create-order.js writes `pendingOrderId`
    const activeOrderIdInReservation = reservationData
      ? (reservationData.pendingOrderId || reservationData.activeOrderId || null)
      : null;

    // Fetch referralCredit doc
    const creditDoc = await db.collection('referralCredits').doc(uid).get();
    const creditData = creditDoc.exists ? creditDoc.data() : null;
    const creditPendingOrderId = creditData ? creditData.creditPendingOrderId : null;

    const auditedOrders = [];

    for (const ord of orders) {
      // Query Cashfree with explicit environment
      const cfStatus = await queryCashfreeOrder(ord.orderId, { customFetch, env });

      // Keep gateway verification and reservation ownership as independent facts.
      // An unverified gateway response must never be hidden by a reservation mismatch.
      const holdsUserWillReservation = activeOrderIdInReservation === ord.orderId;
      const holdsCreditReservation = creditPendingOrderId === ord.orderId;
      const reservationIssues = [];

      if (isDuplicate && !holdsUserWillReservation && activeOrderIdInReservation) {
        reservationIssues.push('WILL_RESERVATION_MISMATCH');
      }
      if (ord.creditRedeemed > 0 && !holdsCreditReservation && creditPendingOrderId) {
        reservationIssues.push('CREDIT_RESERVATION_MISMATCH');
      }

      const reservationClassification = reservationIssues.length > 1
        ? 'MULTIPLE_RESERVATION_MISMATCHES'
        : (reservationIssues[0] || 'NO_RESERVATION_MISMATCH');
      const reservationMismatch = reservationIssues.length > 0;
      if (reservationMismatch) reservationConflictCount++;

      let classification = 'UNVERIFIED_PENDING';
      let reason = '';
      let isPayableRisk = false;

      // 1. Definite Cashfree PAID settlement always takes precedence.
      if (cfStatus.status === 'OK' && cfStatus.cashfreeOrderStatus === 'PAID') {
        classification = 'CASHFREE_SETTLED';
        reason = 'Payment confirmed PAID on Cashfree gateway, but Firestore status is still PENDING. Immediate settlement / PDF issuance required.';
        settledPendingCount++;
      }
      // 2. Missing credentials / unspecified environment: payment state is unknown.
      else if (cfStatus.status === 'UNCHECKED') {
        classification = 'UNCHECKED';
        reason = `Cashfree verification not performed (${cfStatus.reason}). Cannot determine if user paid; DO NOT CANCEL.`;
        isPayableRisk = true;
        uncheckedCount++;
      }
      // 3. Network / gateway failures must remain visible even for duplicate orders.
      else if (cfStatus.status === 'GATEWAY_ERROR' || cfStatus.status === 'NETWORK_ERROR') {
        classification = 'VERIFICATION_FAILED';
        reason = `Cashfree verification failed (${cfStatus.description || cfStatus.error}). Gateway status unconfirmed; retain PENDING.`;
        isPayableRisk = true;
        verificationFailedCount++;
      }
      // 4. Fresh checkout sessions are protected from premature reconciliation.
      else if (ord.ageMinutes !== null && ord.ageMinutes < 30) {
        classification = 'ACTIVE_FRESH';
        reason = `Order is ${ord.ageMinutes}m old (<30m). Active user payment attempt in flight. SAFEGUARDED from cancellation.`;
        isPayableRisk = true;
        activeFreshCount++;
      }
      // 5. Surface reservation conflicts separately from the gateway result.
      else if (reservationMismatch) {
        classification = 'RESERVATION_MISMATCH';
        reason = reservationIssues.map(issue => issue === 'WILL_RESERVATION_MISMATCH'
          ? `Legacy duplicate order does not hold the active user-Will reservation (held by ${activeOrderIdInReservation}).`
          : `Credit redeemed (₹${ord.creditRedeemed}) but referral credit reservation is held by ${creditPendingOrderId}.`).join(' ');
      }
      // 6. Cashfree definitively confirms a terminal non-paid order.
      else if (cfStatus.status === 'NOT_FOUND' || (cfStatus.status === 'OK' && ['EXPIRED', 'TERMINATED', 'CANCELLED', 'FAILED'].includes(cfStatus.cashfreeOrderStatus))) {
        classification = 'STALE_UNATTEMPTED';
        reason = `Order is ${ord.ageMinutes}m old (>30m) and Cashfree confirms status=${cfStatus.cashfreeOrderStatus || 'NOT_FOUND'}. Eligible for automated reconciliation.`;
        staleCount++;
      }
      // 7. Cashfree reports an active gateway order.
      else if (cfStatus.status === 'OK' && cfStatus.cashfreeOrderStatus === 'ACTIVE') {
        classification = 'ACTIVE_ON_GATEWAY';
        reason = `Order is ${ord.ageMinutes}m old but Cashfree reports status ACTIVE. Webhook or user return pending.`;
        isPayableRisk = true;
      }
      else {
        classification = 'UNVERIFIED_PENDING';
        reason = `Order is ${ord.ageMinutes}m old with indeterminate outcome. Requires operator review before closing.`;
        isPayableRisk = true;
      }

      auditedOrders.push({
        ...ord,
        cashfreeStatus: cfStatus,
        paymentVerificationStatus: cfStatus.status,
        paymentGatewayStatus: cfStatus.cashfreeOrderStatus || null,
        holdsUserWillReservation,
        holdsCreditReservation,
        reservationClassification,
        reservationMismatch,
        classification,
        reason,
        isPayableRisk
      });
    }

    auditResults.push({
      uid,
      willId,
      reservationId: resId,
      activeOrderIdInReservation,
      creditPendingOrderId,
      creditBalance: creditData ? creditData.balance : null,
      isDuplicate,
      orderCount: orders.length,
      orders: auditedOrders
    });
  }

  // Step 4: Output structured reporting
  if (isJson) {
    console.log(JSON.stringify(auditResults, null, 2));
    return {
      totalPending,
      duplicateGroups: duplicateGroupsCount,
      reservationConflicts: reservationConflictCount,
      activeFresh: activeFreshCount,
      stale: staleCount,
      cashfreeSettled: settledPendingCount,
      unchecked: uncheckedCount,
      verificationFailed: verificationFailedCount,
      results: auditResults
    };
  }

  console.log('------------------------------------------------------------------------');
  console.log('AUDIT SUMMARY METRICS:');
  console.log(`  - Total PENDING Orders:               ${totalPending}`);
  console.log(`  - Users/Wills with Duplicate Orders:  ${duplicateGroupsCount}`);
  console.log(`  - Reservation Conflicts / Mismatches: ${reservationConflictCount}`);
  console.log(`  - Active Fresh Orders (<30 min):      ${activeFreshCount} [SAFEGUARDED]`);
  console.log(`  - Stale Verified Orders (>30 min):    ${staleCount} [CONFIRMED TERMINAL/404]`);
  console.log(`  - Settled Cashfree Orders Pending:    ${settledPendingCount} [NEEDS SETTLEMENT]`);
  console.log(`  - Unchecked Orders:                   ${uncheckedCount} [NEEDS CREDENTIALS/ENV]`);
  console.log(`  - Gateway Verification Failures:      ${verificationFailedCount} [RETAIN PENDING]`);
  console.log('------------------------------------------------------------------------\n');

  for (const group of auditResults) {
    const flag = group.isDuplicate ? '⚠️  [DUPLICATE GROUP DETECTED]' : 'ℹ️  [SINGLE ORDER]';
    console.log(`${flag} User: ${group.uid} | Will: ${group.willId}`);
    console.log(`  Reservation ID: ${group.reservationId}`);
    console.log(`  Active Reservation Order (pendingOrderId): ${group.activeOrderIdInReservation || 'NONE'}`);
    console.log(`  Referral Credit Pending Order: ${group.creditPendingOrderId || 'NONE'} (Balance: ₹${group.creditBalance ?? 0})`);
    console.log(`  Orders (${group.orderCount}):`);

    for (const ord of group.orders) {
      const lock1 = ord.holdsUserWillReservation ? ' [HOLDS USER-WILL LOCK: pendingOrderId]' : '';
      const lock2 = ord.holdsCreditReservation ? ' [HOLDS CREDIT LOCK]' : '';
      const cfDesc = ord.cashfreeStatus.description || ord.cashfreeStatus.reason || ord.cashfreeStatus.status;
      console.log(`    - Order ID: ${ord.orderId}`);
      console.log(`      Amount: ₹${ord.expectedAmount} (Credit: ₹${ord.creditRedeemed}) | Age: ${ord.ageMinutes}m`);
      console.log(`      Cashfree Verification: ${cfDesc}`);
      console.log(`      Classification: ${ord.classification} | Payment: ${ord.paymentVerificationStatus}${ord.paymentGatewayStatus ? `/${ord.paymentGatewayStatus}` : ''} | Reservation: ${ord.reservationClassification}${lock1}${lock2}`);
      console.log(`      Audit Evaluation: ${ord.reason}`);
      if (ord.isPayableRisk) {
        console.log(`      🛡️  SAFETY ACTION: DO NOT CANCEL OR EXPIRE. Order cannot be proven unpayable.`);
      }
    }
    console.log('');
  }

  console.log('========================================================================');
  console.log('OPERATIONAL RECONCILIATION PROTOCOL & RECOMMENDATIONS:');
  console.log('1. ZERO BLIND FAILURES: Never bulk-transition PENDING orders to FAILED.');
  console.log('2. ACTIVE ORDERS (<30 min): Leave untouched. Handled by client pull / webhook.');
  console.log('3. CASHFREE_SETTLED: Invoke verify-payment or reconcileOrders to issue Will PDF.');
  console.log('4. UNCHECKED / VERIFICATION_FAILED: Provide valid Cashfree credentials and endpoint.');
  console.log('   Do NOT cancel or assume stale without positive gateway confirmation.');
  console.log('5. STALE ORDERS: Only orders confirmed 404/EXPIRED/TERMINATED by Cashfree are safe');
  console.log('   for automated transition to FAILED by functions/reconcileOrders.');
  console.log('6. LEGACY DUPLICATES: For groups with >1 order, reconcileOrders handles each order');
  console.log('   independently. The production pendingOrderId reservation prevents future duplicates.');
  console.log('========================================================================\n');

  return {
    totalPending,
    duplicateGroups: duplicateGroupsCount,
    reservationConflicts: reservationConflictCount,
    activeFresh: activeFreshCount,
    stale: staleCount,
    cashfreeSettled: settledPendingCount,
    unchecked: uncheckedCount,
    verificationFailed: verificationFailedCount,
    results: auditResults
  };
}

/**
 * Dedicated Regression Test:
 * Asserts production schema compatibility and strict classification boundaries.
 */
async function runRegressionSelfTest() {
  if (!IS_EMULATOR) {
    throw new Error('Self-test can only run against Firestore Emulator.');
  }

  console.log('\n--- Running Audit Regression Self-Test ---');
  const assert = require('node:assert/strict');
  const now = Date.now();
  const fortyMinAgo = admin.firestore.Timestamp.fromMillis(now - 40 * 60 * 1000);

  const testUid = 'reg-audit-test-uid';
  const testWill = 'will-reg-prod-schema';
  const testResId = getOrderReservationId(testUid, testWill);
  const primaryOrder = 'SW_REG_PRIMARY_001';
  const duplicateOrder = 'SW_REG_DUPLICATE_002';

  // Seed strictly production-shaped documents
  const batch = db.batch();
  batch.set(db.collection('orders').doc(primaryOrder), {
    orderId: primaryOrder,
    uid: testUid,
    willId: testWill,
    amount: 249,
    expectedAmount: 249,
    creditRedeemed: 50,
    status: 'PENDING',
    currency: 'INR',
    createdAt: fortyMinAgo
  });
  batch.set(db.collection('orders').doc(duplicateOrder), {
    orderId: duplicateOrder,
    uid: testUid,
    willId: testWill,
    amount: 299,
    expectedAmount: 299,
    creditRedeemed: 0,
    status: 'PENDING',
    currency: 'INR',
    createdAt: fortyMinAgo
  });
  // Production schema: strictly pendingOrderId
  batch.set(db.collection('orderReservations').doc(testResId), {
    uid: testUid,
    willId: testWill,
    pendingOrderId: primaryOrder,
    updatedAt: fortyMinAgo
  });
  batch.set(db.collection('referralCredits').doc(testUid), {
    balance: 50,
    totalEarned: 50,
    creditPendingOrderId: primaryOrder
  });
  await batch.commit();

  // Test 1: Verify production pendingOrderId schema recognizes primaryOrder as holder
  const mockFetchOrderAware = async (url) => {
    if (url.includes(primaryOrder)) {
      return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
    }
    if (url.includes(duplicateOrder)) {
      return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
    }
    return { ok: false, status: 500 };
  };

  const auditRes = await runAudit({
    customFetch: mockFetchOrderAware,
    cliEnv: 'sandbox'
  });

  const targetGroup = auditRes.results.find(g => g.uid === testUid);
  assert.ok(targetGroup, 'Target group must be found in audit results');
  assert.equal(targetGroup.activeOrderIdInReservation, primaryOrder, 'Must read pendingOrderId from production schema');
  assert.equal(targetGroup.isDuplicate, true, 'Must detect duplicate orders for same Will');

  const primaryAudit = targetGroup.orders.find(o => o.orderId === primaryOrder);
  const dupAudit = targetGroup.orders.find(o => o.orderId === duplicateOrder);

  assert.equal(primaryAudit.holdsUserWillReservation, true, 'primaryOrder must hold user-Will reservation');
  assert.equal(dupAudit.holdsUserWillReservation, false, 'duplicateOrder must not hold reservation');
  assert.equal(dupAudit.classification, 'RESERVATION_MISMATCH', 'verified duplicateOrder must be classified as RESERVATION_MISMATCH');
  assert.equal(dupAudit.paymentVerificationStatus, 'NOT_FOUND', 'Gateway result must remain independently visible');
  assert.equal(dupAudit.reservationClassification, 'WILL_RESERVATION_MISMATCH', 'Reservation mismatch must remain independently visible');
  assert.equal(dupAudit.reservationMismatch, true, 'Duplicate reservation mismatch flag must be true');

  // Test 2: A gateway failure on a duplicate must not be masked by reservation mismatch.
  const mockFetch502ForDuplicate = async (url) => {
    if (String(url).includes(duplicateOrder)) {
      return { ok: false, status: 502, json: async () => ({ message: 'Bad Gateway' }) };
    }
    return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
  };
  const failedAuditRes = await runAudit({ customFetch: mockFetch502ForDuplicate, cliEnv: 'sandbox' });
  const failedGroup = failedAuditRes.results.find(g => g.uid === testUid);
  const failedDuplicate = failedGroup.orders.find(o => o.orderId === duplicateOrder);
  assert.equal(failedDuplicate.classification, 'VERIFICATION_FAILED', 'Gateway failure must take precedence over reservation mismatch');
  assert.equal(failedDuplicate.paymentVerificationStatus, 'GATEWAY_ERROR', 'Gateway failure status must be retained');
  assert.equal(failedDuplicate.reservationClassification, 'WILL_RESERVATION_MISMATCH', 'Reservation mismatch must still be retained independently');
  assert.equal(failedDuplicate.reservationMismatch, true, 'Reservation mismatch flag must remain true');
  assert.equal(failedDuplicate.isPayableRisk, true, 'Unverified duplicate must be treated as potential payment risk');

  // Test 3: Unchecked orders must NEVER be classified as STALE_UNATTEMPTED
  const uncheckAudit = await queryCashfreeOrder('SW_ANY', { customFetch: null, env: null });
  assert.equal(uncheckAudit.status, 'UNCHECKED', 'Must return UNCHECKED when environment is unspecified');

  // Test 4: Gateway 5xx must return GATEWAY_ERROR
  const mockFetch502 = async () => ({ ok: false, status: 502, json: async () => ({ message: 'Bad Gateway' }) });
  const errorAudit = await queryCashfreeOrder('SW_ANY', { customFetch: mockFetch502, env: 'sandbox' });
  assert.equal(errorAudit.status, 'GATEWAY_ERROR', 'Must return GATEWAY_ERROR on 502');

  console.log('ALL AUDIT REGRESSION TESTS PASSED (Production Schema + Status Safety Assertions)');
}

// Execution entry point
const args = process.argv.slice(2);
const isDemo = args.includes('--seed-demo');
const isTest = args.includes('--test');
const isJson = args.includes('--json');

let cliEnv = null;
for (const arg of args) {
  if (arg.startsWith('--env=')) {
    cliEnv = arg.split('=')[1];
  } else if (arg === '--env' && args[args.indexOf(arg) + 1]) {
    cliEnv = args[args.indexOf(arg) + 1];
  }
}

(async () => {
  try {
    if (isDemo) {
      await seedDemoData();
    }
    await runAudit({ isJson, cliEnv });
    if (isTest || isDemo) {
      await runRegressionSelfTest();
    }
    process.exit(0);
  } catch (err) {
    console.error('Audit failed:', err);
    process.exit(1);
  }
})();
