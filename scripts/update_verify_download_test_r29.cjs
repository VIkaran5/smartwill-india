const fs = require('fs');
const path = require('path');

const targetFile = path.join(__dirname, '../tests/unit/verifyDownload.test.js');
let content = fs.readFileSync(targetFile, 'utf8');

const isCRLF = content.includes('\r\n');
let norm = content.replace(/\r\n/g, '\n');

// Find function createMockFirestore(initialData = {})
const startMarker = 'function createMockFirestore(initialData = {}) {';
const endMarker = '  return db;\n}';

const startIndex = norm.indexOf(startMarker);
const endIndex = norm.indexOf(endMarker, startIndex);

if (startIndex === -1 || endIndex === -1) {
  throw new Error('Could not find createMockFirestore block in verifyDownload.test.js');
}

const replacement = `function createMockFirestore(initialData = {}, options = {}) {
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
  };

  const store = {
    orders: new Map(Object.entries(initialData.orders || {})),
    wills: new Map(Object.entries(initialData.wills || {})),
    evaluations: new Map(Object.entries(initialData.evaluations || defaultEvaluations)),
    issuances: new Map(Object.entries(initialData.issuances || {})),
    auditLogs: [],
    _auditLogsMap: new Map()
  };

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
    collection: (colName) => ({
      doc: (docId) => {
        const id = docId || ('auto_' + Math.random().toString(36).slice(2));
        return {
          id,
          colName,
          get: async () => getDoc(colName, id),
          set: async (val) => {
            const copy = JSON.parse(JSON.stringify(val));
            if (colName === 'auditLogs') {
              store.auditLogs.push(copy);
              store._auditLogsMap.set(id, copy);
            } else {
              if (!store[colName]) store[colName] = new Map();
              store[colName].set(id, copy);
            }
          },
          update: async (val) => {
            const curr = colName === 'auditLogs' ? (store._auditLogsMap.get(id) || {}) : (store[colName]?.get(id) || {});
            const merged = { ...curr, ...JSON.parse(JSON.stringify(val)) };
            if (colName === 'auditLogs') {
              store.auditLogs.push(merged);
              store._auditLogsMap.set(id, merged);
            } else {
              store[colName].set(id, merged);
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
                set: async (val) => {
                  if (!store[subCol]) store[subCol] = new Map();
                  store[subCol].set(\`\${id}_\${sid}\`, JSON.parse(JSON.stringify(val)));
                  store[subCol].set(sid, JSON.parse(JSON.stringify(val)));
                },
                update: async (val) => {
                  const curr = store[subCol]?.get(\`\${id}_\${sid}\`) || store[subCol]?.get(sid) || {};
                  const merged = { ...curr, ...JSON.parse(JSON.stringify(val)) };
                  store[subCol].set(\`\${id}_\${sid}\`, merged);
                  store[subCol].set(sid, merged);
                }
              };
            }
          })
        };
      },
      add: async (val) => {
        store.auditLogs.push(val);
        const id = 'audit_' + Date.now();
        store._auditLogsMap.set(id, val);
        return { id };
      }
    }),
    runTransaction: async (updateFunction) => {
      const pendingWrites = [];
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
          if (options.failOnAuditCreate && ref.colName === 'auditLogs') {
            throw new Error('INJECTED_AUDIT_WRITE_FAILURE');
          }
          if (options.failOnIssuanceCreate && ref.colName === 'issuances') {
            throw new Error('INJECTED_ISSUANCE_WRITE_FAILURE');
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

      const result = await updateFunction(tx);

      if (options.failOnCommit) {
        throw new Error('INJECTED_TRANSACTION_COMMIT_FAILURE');
      }

      // Commit phase: apply buffered writes atomically
      for (const write of pendingWrites) {
        const { type, ref, val } = write;
        const key = ref.parentDocId ? \`\${ref.parentDocId}_\${ref.id}\` : ref.id;
        const copy = JSON.parse(JSON.stringify(val));
        if (ref.colName === 'auditLogs') {
          store.auditLogs.push(copy);
          store._auditLogsMap.set(key, copy);
        } else {
          if (!store[ref.colName]) store[ref.colName] = new Map();
          if (type === 'create' || type === 'set') {
            store[ref.colName].set(key, copy);
            if (ref.parentDocId) store[ref.colName].set(ref.id, copy);
          } else if (type === 'update') {
            const curr = store[ref.colName].get(key) || {};
            const merged = { ...curr, ...copy };
            store[ref.colName].set(key, merged);
            if (ref.parentDocId) store[ref.colName].set(ref.id, merged);
          }
        }
      }

      return result;
    }
  };

  return db;
}`;

norm = norm.slice(0, startIndex) + replacement + norm.slice(endIndex + endMarker.length);

const finalContent = isCRLF ? norm.replace(/\n/g, '\r\n') : norm;
fs.writeFileSync(targetFile, finalContent, 'utf8');
console.log('Successfully updated verifyDownload.test.js createMockFirestore');
