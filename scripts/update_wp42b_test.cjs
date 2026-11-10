const fs = require('fs');
const path = require('path');

const target = path.resolve(__dirname, '../tests/unit/stage4WP42BAuthoritativeEvaluation.test.js');
let content = fs.readFileSync(target, 'utf8');
const isCRLF = content.includes('\r\n');
content = content.replace(/\r\n/g, '\n');

// 1. Replace createMockFirestore with OCC-enabled mock implementing create and retry semantics
const oldCreateMockFirestore = `function createMockFirestore(initialData = {}) {
  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    evaluations: new Map(Object.entries(initialData.evaluations || {})),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    auditLogs: []
  };

  const getDoc = (col, id) => {
    const data = store[col]?.get(id);
    return {
      exists: Boolean(data),
      id,
      data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined)
    };
  };

  const db = {
    _store: store,
    collection: (colName) => ({
      doc: (docId) => ({
        id: docId,
        colName,
        get: async () => getDoc(colName, docId),
        set: async (val, opts) => {
          if (!store[colName]) store[colName] = new Map();
          const curr = (opts && opts.merge) ? (store[colName].get(docId) || {}) : {};
          store[colName].set(docId, JSON.parse(JSON.stringify({ ...curr, ...val })));
        },
        update: async (val) => {
          const curr = store[colName]?.get(docId) || {};
          store[colName].set(docId, { ...curr, ...JSON.parse(JSON.stringify(val)) });
        },
        collection: (subCol) => ({
          doc: (subId) => ({
            id: subId,
            colName: subCol,
            parentDocId: docId,
            get: async () => getDoc(subCol, \`\${docId}_\${subId}\`) || getDoc(subCol, subId),
            set: async (val, opts) => {
              if (!store[subCol]) store[subCol] = new Map();
              const curr = (opts && opts.merge) ? (store[subCol].get(\`\${docId}_\${subId}\`) || {}) : {};
              const record = JSON.parse(JSON.stringify({ ...curr, ...val }));
              store[subCol].set(\`\${docId}_\${subId}\`, record);
              store[subCol].set(subId, record);
            },
            update: async (val) => {
              const curr = store[subCol]?.get(\`\${docId}_\${subId}\`) || store[subCol]?.get(subId) || {};
              const record = { ...curr, ...JSON.parse(JSON.stringify(val)) };
              store[subCol].set(\`\${docId}_\${subId}\`, record);
              store[subCol].set(subId, record);
            }
          })
        })
      }),
      add: async (val) => {
        store.auditLogs.push(val);
        return { id: 'audit_' + Date.now() };
      }
    }),
    runTransaction: async (updateFunction) => {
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
    }
  };

  return db;
}`;

const newCreateMockFirestore = `function createMockFirestore(initialData = {}) {
  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    evaluations: new Map(Object.entries(initialData.evaluations || {})),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    auditLogs: []
  };

  const docVersions = new Map();

  const getDoc = (col, id) => {
    const data = store[col]?.get(id);
    return {
      exists: Boolean(data),
      id,
      data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined)
    };
  };

  const db = {
    _store: store,
    _docVersions: docVersions,
    collection: (colName) => ({
      doc: (docId) => ({
        id: docId,
        colName,
        get: async () => getDoc(colName, docId),
        set: async (val, opts) => {
          if (!store[colName]) store[colName] = new Map();
          const curr = (opts && opts.merge) ? (store[colName].get(docId) || {}) : {};
          store[colName].set(docId, JSON.parse(JSON.stringify({ ...curr, ...val })));
          const vKey = \`\${colName}:\${docId}\`;
          docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
        },
        update: async (val) => {
          const curr = store[colName]?.get(docId) || {};
          store[colName].set(docId, { ...curr, ...JSON.parse(JSON.stringify(val)) });
          const vKey = \`\${colName}:\${docId}\`;
          docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
        },
        collection: (subCol) => ({
          doc: (subId) => ({
            id: subId,
            colName: subCol,
            parentDocId: docId,
            get: async () => getDoc(subCol, \`\${docId}_\${subId}\`) || getDoc(subCol, subId),
            set: async (val, opts) => {
              if (!store[subCol]) store[subCol] = new Map();
              const curr = (opts && opts.merge) ? (store[subCol].get(\`\${docId}_\${subId}\`) || {}) : {};
              const record = JSON.parse(JSON.stringify({ ...curr, ...val }));
              store[subCol].set(\`\${docId}_\${subId}\`, record);
              store[subCol].set(subId, record);
              const vKey = \`\${subCol}:\${docId}_\${subId}\`;
              docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
            },
            update: async (val) => {
              const curr = store[subCol]?.get(\`\${docId}_\${subId}\`) || store[subCol]?.get(subId) || {};
              const record = { ...curr, ...JSON.parse(JSON.stringify(val)) };
              store[subCol].set(\`\${docId}_\${subId}\`, record);
              store[subCol].set(subId, record);
              const vKey = \`\${subCol}:\${docId}_\${subId}\`;
              docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
            }
          })
        })
      }),
      add: async (val) => {
        store.auditLogs.push(val);
        return { id: 'audit_' + Date.now() };
      }
    }),
    runTransaction: async (updateFunction) => {
      const maxRetries = 5;
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        const readVersions = new Map();
        const pendingWrites = [];

        const tx = {
          get: async (ref) => {
            if (ref.colName && ref.id) {
              const composite = ref.parentDocId ? \`\${ref.parentDocId}_\${ref.id}\` : null;
              const storeKey = composite || ref.id;
              const versionKey = \`\${ref.colName}:\${storeKey}\`;

              readVersions.set(versionKey, docVersions.get(versionKey) || 0);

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
            pendingWrites.push({ type: 'create', ref, val });
          },
          set: (ref, val) => {
            pendingWrites.push({ type: 'set', ref, val });
          },
          update: (ref, val) => {
            pendingWrites.push({ type: 'update', ref, val });
          }
        };

        let result;
        try {
          result = await updateFunction(tx);
        } catch (err) {
          throw err;
        }

        // Commit phase: check for conflict against readVersions
        let hasConflict = false;
        for (const [vKey, vVal] of readVersions.entries()) {
          if ((docVersions.get(vKey) || 0) !== vVal) {
            hasConflict = true;
            break;
          }
        }

        if (hasConflict) {
          // Contention! Retry transaction from beginning with backoff
          await new Promise(r => setTimeout(r, 5));
          continue;
        }

        // Apply writes atomically
        for (const write of pendingWrites) {
          const { type, ref, val } = write;
          const key = ref.parentDocId ? \`\${ref.parentDocId}_\${ref.id}\` : ref.id;
          if (!store[ref.colName]) store[ref.colName] = new Map();

          if (type === 'create') {
            if (store[ref.colName].has(key)) {
              const err = new Error(\`6 ALREADY_EXISTS: Document already exists: \${ref.colName}/\${key}\`);
              err.code = 6;
              throw err;
            }
            const record = JSON.parse(JSON.stringify(val));
            store[ref.colName].set(key, record);
            if (ref.parentDocId) store[ref.colName].set(ref.id, record);
          } else if (type === 'set') {
            const record = JSON.parse(JSON.stringify(val));
            store[ref.colName].set(key, record);
            if (ref.parentDocId) store[ref.colName].set(ref.id, record);
          } else if (type === 'update') {
            const curr = store[ref.colName].get(key) || {};
            const record = { ...curr, ...JSON.parse(JSON.stringify(val)) };
            store[ref.colName].set(key, record);
            if (ref.parentDocId) store[ref.colName].set(ref.id, record);
          }

          const vKey = \`\${ref.colName}:\${key}\`;
          docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
        }

        return result;
      }
      throw new Error('10 ABORTED: Transaction contention retry limit reached');
    }
  };

  return db;
}`;

if (!content.includes(oldCreateMockFirestore)) {
  console.error('ERROR: oldCreateMockFirestore not found in stage4WP42BAuthoritativeEvaluation.test.js');
  process.exit(1);
}
content = content.replace(oldCreateMockFirestore, newCreateMockFirestore);

// 2. Replace Test 6 (sequential replay) and add Test 15 (concurrent replay)
const oldTest6 = `  it('6. Replay with matching evaluationId succeeds (isRetry: true), but mismatched evaluationId is rejected', async () => {
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validCompliantWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalHandler(evalReq, evalRes);

    expect(evalRes.statusCode).toBe(200);
    const { evaluationId, pdfIssuanceToken, snapshotHash } = evalRes.body;

    // First call to verify-download
    const { req: dlReq1, res: dlRes1 } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await verifyDownloadHandler(dlReq1, dlRes1, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });
    expect(dlRes1.statusCode).toBe(200);
    expect(dlRes1.body.isRetry).toBe(false);

    // Second call to verify-download with identical token (safe retry)
    const { req: dlReq2, res: dlRes2 } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await verifyDownloadHandler(dlReq2, dlRes2, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });
    expect(dlRes2.statusCode).toBe(200);
    expect(dlRes2.body.isRetry).toBe(true);
    expect(dlRes2.body.evaluationId).toBe(evaluationId);
  });`;

const newTest6And15 = `  it('6. Sequential replay with identical token/JTI is rejected with HTTP 409 ERR_TOKEN_ALREADY_CONSUMED', async () => {
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validCompliantWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalHandler(evalReq, evalRes);

    expect(evalRes.statusCode).toBe(200);
    const { evaluationId, pdfIssuanceToken, snapshotHash } = evalRes.body;

    const initialAuditCount = mockDb._store.auditLogs.length;

    // First call to verify-download (genuine initial issuance authorization)
    const { req: dlReq1, res: dlRes1 } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await verifyDownloadHandler(dlReq1, dlRes1, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });
    expect(dlRes1.statusCode).toBe(200);
    expect(dlRes1.body.authorized).toBe(true);
    expect(dlRes1.body.jti).toBeDefined();
    expect(dlRes1.body.evaluationId).toBe(evaluationId);

    // Capture issuance document state in Firestore
    const issuanceAfterFirst = JSON.parse(JSON.stringify(mockDb._store.issuances.get(dlRes1.body.jti)));
    expect(issuanceAfterFirst).toBeDefined();
    expect(issuanceAfterFirst.status).toBe('AUTHORIZED_FOR_CLIENT_RENDER');
    expect(issuanceAfterFirst.jti).toBe(dlRes1.body.jti);
    expect(mockDb._store.auditLogs.length).toBe(initialAuditCount + 1);

    // Second call to verify-download with identical token/JTI (replay attempt)
    const { req: dlReq2, res: dlRes2 } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await verifyDownloadHandler(dlReq2, dlRes2, {
      db: mockDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    // Replay attempt must be rejected with HTTP 409 Conflict
    expect(dlRes2.statusCode).toBe(409);
    expect(dlRes2.body.authorized).toBe(false);
    expect(dlRes2.body.code).toBe('ERR_TOKEN_ALREADY_CONSUMED');

    // Issuance record must remain completely unchanged
    const issuanceAfterSecond = mockDb._store.issuances.get(dlRes1.body.jti);
    expect(issuanceAfterSecond).toEqual(issuanceAfterFirst);

    // No second audit success event is recorded
    const auditLogsForJti = mockDb._store.auditLogs.filter(
      l => l.event === 'Will PDF Issuance Authorized' && l.jti === dlRes1.body.jti
    );
    expect(auditLogsForJti.length).toBe(1);
  });

  it('15. Concurrent replay with identical token/JTI: exactly one succeeds (HTTP 200), one rejected (HTTP 409)', async () => {
    const { req: evalReq, res: evalRes } = createMockReqRes('POST', {}, {
      willId,
      orderId,
      saveBeforeEvaluate: true,
      willData: validCompliantWillData,
      legalEvaluationContext
    }, { uid: userId });
    await evaluateLegalHandler(evalReq, evalRes);

    expect(evalRes.statusCode).toBe(200);
    const { evaluationId, pdfIssuanceToken, snapshotHash } = evalRes.body;

    // Submit two requests concurrently with the same valid token/JTI
    const reqA = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    const reqB = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken
    }, { uid: userId });

    await Promise.all([
      verifyDownloadHandler(reqA.req, reqA.res, {
        db: mockDb,
        verifyAuth: async () => ({ uid: userId }),
        skipRateLimit: true
      }),
      verifyDownloadHandler(reqB.req, reqB.res, {
        db: mockDb,
        verifyAuth: async () => ({ uid: userId }),
        skipRateLimit: true
      })
    ]);

    const statusCodes = [reqA.res.statusCode, reqB.res.statusCode].sort();
    expect(statusCodes).toEqual([200, 409]);

    const successRes = reqA.res.statusCode === 200 ? reqA.res : reqB.res;
    const conflictRes = reqA.res.statusCode === 409 ? reqA.res : reqB.res;

    expect(successRes.body.authorized).toBe(true);
    expect(successRes.body.evaluationId).toBe(evaluationId);

    expect(conflictRes.body.authorized).toBe(false);
    expect(conflictRes.body.code).toBe('ERR_TOKEN_ALREADY_CONSUMED');

    // Exactly one issuance record exists
    const jti = successRes.body.jti;
    expect(mockDb._store.issuances.has(jti)).toBe(true);

    // Exactly one audit success event is recorded
    const auditLogsForJti = mockDb._store.auditLogs.filter(
      l => l.event === 'Will PDF Issuance Authorized' && l.jti === jti
    );
    expect(auditLogsForJti.length).toBe(1);
  });`;

if (!content.includes(oldTest6)) {
  console.error('ERROR: oldTest6 not found in stage4WP42BAuthoritativeEvaluation.test.js');
  process.exit(1);
}
content = content.replace(oldTest6, newTest6And15);

if (isCRLF) {
  content = content.replace(/\n/g, '\r\n');
}

fs.writeFileSync(target, content, 'utf8');
console.log('SUCCESS: stage4WP42BAuthoritativeEvaluation.test.js updated with OCC transaction mock, sequential 409 replay (Test 6) and concurrent replay (Test 15).');
