const fs = require('fs');
const path = require('path');

const target = path.resolve(__dirname, '../tests/unit/verifyDownload.test.js');
let content = fs.readFileSync(target, 'utf8');
const isCRLF = content.includes('\r\n');
content = content.replace(/\r\n/g, '\n');

// 1. Add create to transaction in createMockFirestore
const oldTx = `    runTransaction: async (updateFunction) => {
      const tx = {
        get: async (ref) => {
          if (ref.colName && ref.id) {
            const composite = ref.parentDocId ? \`\${ref.parentDocId}_\${ref.id}\` : null;
            if (composite && store[ref.colName]?.has(composite)) {
              return getDoc(ref.colName, composite);
            }
            return getDoc(ref.colName, ref.id);
          }
          return { exists: false, data: () => undefined };
        },
        set: (ref, val) => {
          if (!store[ref.colName]) store[ref.colName] = new Map();
          store[ref.colName].set(ref.id, JSON.parse(JSON.stringify(val)));
        },
        update: (ref, val) => {
          const curr = store[ref.colName]?.get(ref.id) || {};
          store[ref.colName].set(ref.id, { ...curr, ...JSON.parse(JSON.stringify(val)) });
        }
      };
      return updateFunction(tx);
    }`;

const newTx = `    runTransaction: async (updateFunction) => {
      const tx = {
        get: async (ref) => {
          if (ref.colName && ref.id) {
            const composite = ref.parentDocId ? \`\${ref.parentDocId}_\${ref.id}\` : null;
            if (composite && store[ref.colName]?.has(composite)) {
              return getDoc(ref.colName, composite);
            }
            return getDoc(ref.colName, ref.id);
          }
          return { exists: false, data: () => undefined };
        },
        create: (ref, val) => {
          const key = ref.parentDocId ? \`\${ref.parentDocId}_\${ref.id}\` : ref.id;
          if (store[ref.colName]?.has(key)) {
            const err = new Error(\`6 ALREADY_EXISTS: Document already exists: \${ref.colName}/\${key}\`);
            err.code = 6;
            throw err;
          }
          if (!store[ref.colName]) store[ref.colName] = new Map();
          const copy = JSON.parse(JSON.stringify(val));
          store[ref.colName].set(key, copy);
          if (ref.parentDocId) store[ref.colName].set(ref.id, copy);
        },
        set: (ref, val) => {
          if (!store[ref.colName]) store[ref.colName] = new Map();
          const copy = JSON.parse(JSON.stringify(val));
          store[ref.colName].set(ref.id, copy);
          if (ref.parentDocId) store[ref.colName].set(\`\${ref.parentDocId}_\${ref.id}\`, copy);
        },
        update: (ref, val) => {
          const curr = store[ref.colName]?.get(ref.id) || {};
          const merged = { ...curr, ...JSON.parse(JSON.stringify(val)) };
          store[ref.colName].set(ref.id, merged);
          if (ref.parentDocId) store[ref.colName].set(\`\${ref.parentDocId}_\${ref.id}\`, merged);
        }
      };
      return updateFunction(tx);
    }`;

if (!content.includes(oldTx)) {
  console.error('ERROR: oldTx not found in verifyDownload.test.js');
  process.exit(1);
}
content = content.replace(oldTx, newTx);

// 2. Update Test 12 retry assertions
const oldTest12End = `    expect(res.body.authorizationStatus).toBe('AUTHORIZED_FOR_CLIENT_RENDER');
    expect(res.body.isRetry).toBe(false);

    // Verify retry idempotency
    const retryRes = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId }).res;

    await verifyDownloadHandler(req, retryRes, { db: mockDb, skipRateLimit: true });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.body.authorized).toBe(true);
    expect(retryRes.body.isRetry).toBe(true);
  });`;

const newTest12End = `    expect(res.body.authorizationStatus).toBe('AUTHORIZED_FOR_CLIENT_RENDER');

    // Verify replay rejection with ERR_TOKEN_ALREADY_CONSUMED -> HTTP 409
    const retryRes = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId }).res;

    await verifyDownloadHandler(req, retryRes, { db: mockDb, skipRateLimit: true });
    expect(retryRes.statusCode).toBe(409);
    expect(retryRes.body.authorized).toBe(false);
    expect(retryRes.body.code).toBe('ERR_TOKEN_ALREADY_CONSUMED');
  });`;

if (!content.includes(oldTest12End)) {
  console.error('ERROR: oldTest12End not found in verifyDownload.test.js');
  process.exit(1);
}
content = content.replace(oldTest12End, newTest12End);

if (isCRLF) {
  content = content.replace(/\n/g, '\r\n');
}

fs.writeFileSync(target, content, 'utf8');
console.log('SUCCESS: verifyDownload.test.js updated with create support and 409 replay rejection in test 12.');
