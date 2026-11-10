const fs = require('fs');
const path = require('path');

const targetFile = path.join(__dirname, '../tests/unit/stage4WP42BAuthoritativeEvaluation.test.js');
let content = fs.readFileSync(targetFile, 'utf8');

const isCRLF = content.includes('\r\n');
let norm = content.replace(/\r\n/g, '\n');

// 1. Replace createMockFirestore definition
const startMarker = 'function createMockFirestore(initialData = {}) {';
const endMarker = '  return db;\n}';

const startIndex = norm.indexOf(startMarker);
const endIndex = norm.indexOf(endMarker, startIndex);

if (startIndex === -1 || endIndex === -1) {
  throw new Error('Could not find createMockFirestore block in stage4WP42BAuthoritativeEvaluation.test.js');
}

const replacementFirestore = `function createMockFirestore(initialData = {}, options = {}) {
  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    evaluations: new Map(Object.entries(initialData.evaluations || {})),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    auditLogs: [],
    _auditLogsMap: new Map()
  };

  const docVersions = new Map();

  const getDoc = (col, id) => {
    const data = col === 'auditLogs' ? store._auditLogsMap.get(id) : store[col]?.get(id);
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
      doc: (docId) => {
        const id = docId || ('auto_' + Math.random().toString(36).slice(2));
        return {
          id,
          colName,
          get: async () => getDoc(colName, id),
          set: async (val, opts) => {
            const copy = JSON.parse(JSON.stringify(val));
            if (colName === 'auditLogs') {
              store.auditLogs.push(copy);
              store._auditLogsMap.set(id, copy);
            } else {
              if (!store[colName]) store[colName] = new Map();
              const curr = (opts && opts.merge) ? (store[colName].get(id) || {}) : {};
              store[colName].set(id, { ...curr, ...copy });
              const vKey = \`\${colName}:\${id}\`;
              docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
            }
          },
          update: async (val) => {
            const copy = JSON.parse(JSON.stringify(val));
            if (colName === 'auditLogs') {
              store.auditLogs.push(copy);
              store._auditLogsMap.set(id, copy);
            } else {
              const curr = store[colName]?.get(id) || {};
              store[colName].set(id, { ...curr, ...copy });
              const vKey = \`\${colName}:\${id}\`;
              docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
            }
          },
          collection: (subCol) => ({
            doc: (subId) => {
              const sid = subId || ('auto_' + Math.random().toString(36).slice(2));
              return {
                id: sid,
                colName: subCol,
                parentDocId: id,
                get: async () => getDoc(subCol, \`\${id}_\${sid}\`) || getDoc(subCol, sid),
                set: async (val, opts) => {
                  if (!store[subCol]) store[subCol] = new Map();
                  const curr = (opts && opts.merge) ? (store[subCol].get(\`\${id}_\${sid}\`) || {}) : {};
                  const record = JSON.parse(JSON.stringify({ ...curr, ...val }));
                  store[subCol].set(\`\${id}_\${sid}\`, record);
                  store[subCol].set(sid, record);
                  const vKey = \`\${subCol}:\${id}_\${sid}\`;
                  docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
                },
                update: async (val) => {
                  const curr = store[subCol]?.get(\`\${id}_\${sid}\`) || store[subCol]?.get(sid) || {};
                  const record = { ...curr, ...JSON.parse(JSON.stringify(val)) };
                  store[subCol].set(\`\${id}_\${sid}\`, record);
                  store[subCol].set(sid, record);
                  const vKey = \`\${subCol}:\${id}_\${sid}\`;
                  docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
                }
              };
            }
          })
        };
      },
      add: async (val) => {
        const id = 'audit_' + Date.now();
        const copy = JSON.parse(JSON.stringify(val));
        store.auditLogs.push(copy);
        store._auditLogsMap.set(id, copy);
        return { id };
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
            if (options.failOnAuditCreate && ref.colName === 'auditLogs') {
              throw new Error('INJECTED_AUDIT_CREATE_FAILURE');
            }
            if (options.failOnIssuanceCreate && ref.colName === 'issuances') {
              throw new Error('INJECTED_ISSUANCE_CREATE_FAILURE');
            }
            const key = ref.parentDocId ? \`\${ref.parentDocId}_\${ref.id}\` : ref.id;
            const map = ref.colName === 'auditLogs' ? store._auditLogsMap : store[ref.colName];
            if (map?.has(key)) {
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

        if (options.failOnCommit) {
          throw new Error('INJECTED_TRANSACTION_COMMIT_FAILURE');
        }

        // Apply buffered writes atomically to store
        for (const write of pendingWrites) {
          const { type, ref, val } = write;
          const key = ref.parentDocId ? \`\${ref.parentDocId}_\${ref.id}\` : ref.id;
          const copy = JSON.parse(JSON.stringify(val));

          if (ref.colName === 'auditLogs') {
            store.auditLogs.push(copy);
            store._auditLogsMap.set(key, copy);
          } else {
            if (!store[ref.colName]) store[ref.colName] = new Map();

            if (type === 'create') {
              if (store[ref.colName].has(key)) {
                const err = new Error(\`6 ALREADY_EXISTS: Document already exists: \${ref.colName}/\${key}\`);
                err.code = 6;
                throw err;
              }
              store[ref.colName].set(key, copy);
              if (ref.parentDocId) store[ref.colName].set(ref.id, copy);
            } else if (type === 'set') {
              store[ref.colName].set(key, copy);
              if (ref.parentDocId) store[ref.colName].set(ref.id, copy);
            } else if (type === 'update') {
              const curr = store[ref.colName].get(key) || {};
              const record = { ...curr, ...copy };
              store[ref.colName].set(key, record);
              if (ref.parentDocId) store[ref.colName].set(ref.id, record);
            }

            const vKey = \`\${ref.colName}:\${key}\`;
            docVersions.set(vKey, (docVersions.get(vKey) || 0) + 1);
          }
        }

        return result;
      }
      throw new Error('10 ABORTED: Transaction contention retry limit reached');
    }
  };

  return db;
}`;

norm = norm.slice(0, startIndex) + replacementFirestore + norm.slice(endIndex + endMarker.length);

// 2. Add Tests 16, 17, and 18 before the last closing });
const lastClosingMarker = '\n});';
const lastClosingIndex = norm.lastIndexOf(lastClosingMarker);

if (lastClosingIndex === -1) {
  throw new Error('Could not find last closing }); in stage4WP42BAuthoritativeEvaluation.test.js');
}

const newTests = `
  it('16. Atomic rollback on audit-write failure: commits neither issuance nor audit record, returns HTTP 500', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const atomicEvalId = 'eval_atomic_audit_fail_123';

    mockDb._store.evaluations.set(\`\${willId}_\${atomicEvalId}\`, {
      evaluationId: atomicEvalId,
      userId,
      willId,
      snapshotHash,
      isProvisional: false,
      canGenerateWill: true,
      orderId
    });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: atomicEvalId
    });
    const jti = token.claims.jti;

    // Create a mockDb with failure injected specifically on audit creation in transaction
    const atomicFailDb = createMockFirestore({
      orders: { [orderId]: paidOrderData },
      wills: { [willId]: { ...validCompliantWillData, willId, userId } },
      evaluations: {
        [\`\${willId}_\${atomicEvalId}\`]: {
          evaluationId: atomicEvalId,
          userId,
          willId,
          snapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId
        }
      }
    }, { failOnAuditCreate: true });

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: atomicFailDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    // Request must fail with 500 (transaction aborted)
    expect(res.statusCode).toBe(500);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_ISSUANCE_AUTHORIZATION_FAILED');

    // ATOMIC ROLLBACK ASSERTIONS:
    // 1. Issuance record was queued but transaction aborted: 0 issuance records committed!
    expect(atomicFailDb._store.issuances.has(jti)).toBe(false);
    expect(atomicFailDb._store.issuances.has(\`\${willId}_\${jti}\`)).toBe(false);
    expect(atomicFailDb._store.issuances.size).toBe(0);

    // 2. Audit record was never committed: 0 audit logs!
    expect(atomicFailDb._store.auditLogs.length).toBe(0);
  });

  it('17. Atomic rollback on issuance-write failure: commits neither record, returns HTTP 500', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const atomicEvalId = 'eval_atomic_issuance_fail_123';

    const atomicFailDb = createMockFirestore({
      orders: { [orderId]: paidOrderData },
      wills: { [willId]: { ...validCompliantWillData, willId, userId } },
      evaluations: {
        [\`\${willId}_\${atomicEvalId}\`]: {
          evaluationId: atomicEvalId,
          userId,
          willId,
          snapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId
        }
      }
    }, { failOnIssuanceCreate: true });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: atomicEvalId
    });
    const jti = token.claims.jti;

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: atomicFailDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_ISSUANCE_AUTHORIZATION_FAILED');

    // Both stores must remain completely empty
    expect(atomicFailDb._store.issuances.has(jti)).toBe(false);
    expect(atomicFailDb._store.issuances.size).toBe(0);
    expect(atomicFailDb._store.auditLogs.length).toBe(0);
  });

  it('18. Atomic rollback on transaction commit failure: buffers writes and commits neither on crash', async () => {
    const canonical = canonicalizeWillSnapshot({ ...validCompliantWillData, willId, userId });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const atomicEvalId = 'eval_atomic_commit_fail_123';

    const atomicFailDb = createMockFirestore({
      orders: { [orderId]: paidOrderData },
      wills: { [willId]: { ...validCompliantWillData, willId, userId } },
      evaluations: {
        [\`\${willId}_\${atomicEvalId}\`]: {
          evaluationId: atomicEvalId,
          userId,
          willId,
          snapshotHash,
          isProvisional: false,
          canGenerateWill: true,
          orderId
        }
      }
    }, { failOnCommit: true });

    const token = await issuePdfIssuanceToken({
      auth: { uid: userId },
      willId,
      orderId,
      db: mockDb,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: atomicEvalId
    });
    const jti = token.claims.jti;

    const { req, res } = createMockReqRes('POST', {}, {
      orderId,
      willId,
      snapshotHash,
      pdfIssuanceToken: token
    }, { uid: userId });

    await verifyDownloadHandler(req, res, {
      db: atomicFailDb,
      verifyAuth: async () => ({ uid: userId }),
      skipRateLimit: true
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.authorized).toBe(false);
    expect(res.body.code).toBe('ERR_ISSUANCE_AUTHORIZATION_FAILED');

    // Even though the callback ran, commit crashed -> 0 records committed
    expect(atomicFailDb._store.issuances.has(jti)).toBe(false);
    expect(atomicFailDb._store.issuances.size).toBe(0);
    expect(atomicFailDb._store.auditLogs.length).toBe(0);
  });
`;

norm = norm.slice(0, lastClosingIndex) + newTests + norm.slice(lastClosingIndex);

const finalContent = isCRLF ? norm.replace(/\n/g, '\r\n') : norm;
fs.writeFileSync(targetFile, finalContent, 'utf8');
console.log('Successfully updated stage4WP42BAuthoritativeEvaluation.test.js with Tests 16-18 and atomic mock');
