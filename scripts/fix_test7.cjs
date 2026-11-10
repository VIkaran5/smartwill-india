const fs = require('fs');
const path = require('path');

const testPath = path.join(__dirname, '../tests/unit/verifyDownload.test.js');
let content = fs.readFileSync(testPath, 'utf8');

const isCrlf = content.includes('\r\n');
const normalize = (str) => str.replace(/\r?\n/g, '\n');

// 1. Move definitions of sampleWill and snapshotHash above createMockFirestore
const targetTop = `function createMockFirestore(initialData = {}) {
  const defaultEvaluations = {
    'eval-test-101': {
      evaluationId: 'eval-test-101',
      userId: 'usr-test-101',
      willId: 'will-101',
      snapshotHash: '1a1a1a', // will be replaced dynamically if needed
      isProvisional: false,
      canGenerateWill: true,
      orderId: 'SW_ORDER_101'
    }
  };`;

const replaceTop = `const defaultUserId = 'usr-test-101';
const defaultWillId = 'will-101';
const defaultOrderId = 'SW_ORDER_101';
const defaultEvalId = 'eval-test-101';

const defaultWill = {
  userId: defaultUserId,
  willId: defaultWillId,
  personal: { fullName: 'Rajesh Sharma', city: 'Mumbai', state: 'Maharashtra' },
  familyStructure: { maritalStatus: 'MARRIED' },
  beneficiaries: [{ name: 'Aarav Sharma', share: 100 }],
  assets: [{ type: 'BANK', accountNo: '12345' }]
};

const defaultSnapshot = canonicalizeWillSnapshot(defaultWill);
const defaultSnapshotHash = crypto.createHash('sha256').update(defaultSnapshot, 'utf8').digest('hex');

function createMockFirestore(initialData = {}) {
  const defaultEvaluations = {
    [defaultEvalId]: {
      evaluationId: defaultEvalId,
      userId: defaultUserId,
      willId: defaultWillId,
      snapshotHash: defaultSnapshotHash,
      isProvisional: false,
      canGenerateWill: true,
      orderId: defaultOrderId
    }
  };`;

let norm = normalize(content);
if (norm.includes(normalize(targetTop))) {
  norm = norm.replace(normalize(targetTop), normalize(replaceTop));
  console.log('[PASS] Updated top definitions in verifyDownload.test.js');
} else {
  console.error('[FAIL] Could not match targetTop');
}

// 2. Fix Test 7 to pass evaluationId and include matching evaluation doc
const targetTest7 = `  it('7. Legacy unbound paid order (no willId) -> rejected under explicit safe policy with HTTP 403', async () => {
    // Historical order that has status PAID but no willId
    const mockDb = createMockFirestore({
      orders: {
        'SW_LEGACY_PAID': {
          orderId: 'SW_LEGACY_PAID',
          uid: userId,
          // willId is deliberately undefined
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'SW_LEGACY_PAID',
          cashfreeCustomerId: userId,
          paidAt: Date.now() - 100000,
          verifiedAt: Date.now() - 100000
        }
      },
      wills: { [willId]: sampleWill }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId: 'SW_LEGACY_PAID',
      db: mockDb,
      snapshotHash,
      canGenerateWill: true
    });`;

const replaceTest7 = `  it('7. Legacy unbound paid order (no willId) -> rejected under explicit safe policy with HTTP 403', async () => {
    // Historical order that has status PAID but no willId
    const mockDb = createMockFirestore({
      orders: {
        'SW_LEGACY_PAID': {
          orderId: 'SW_LEGACY_PAID',
          uid: userId,
          // willId is deliberately undefined
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'SW_LEGACY_PAID',
          cashfreeCustomerId: userId,
          paidAt: Date.now() - 100000,
          verifiedAt: Date.now() - 100000
        }
      },
      wills: { [willId]: sampleWill },
      evaluations: {
        [evaluationId]: {
          evaluationId,
          userId,
          willId,
          snapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId: 'SW_LEGACY_PAID'
        }
      }
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId: 'SW_LEGACY_PAID',
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId
    });`;

if (norm.includes(normalize(targetTest7))) {
  norm = norm.replace(normalize(targetTest7), normalize(replaceTest7));
  console.log('[PASS] Updated Test 7 in verifyDownload.test.js');
} else {
  console.error('[FAIL] Could not match targetTest7');
}

fs.writeFileSync(testPath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
console.log('Saved verifyDownload.test.js');
