const fs = require('fs');
const path = require('path');

// 1. Update tests/unit/collationCalculationIntegration.test.js
const collationTestPath = path.join(__dirname, '../tests/unit/collationCalculationIntegration.test.js');
let collationContent = fs.readFileSync(collationTestPath, 'utf8');

const targetCollation = `        set: async () => ({ writeTime: new Date() })
      })
    })
  });`;

const replaceCollation = `        set: async () => ({ writeTime: new Date() }),
        collection: (subCol) => ({
          doc: (subId) => ({
            get: async () => ({ exists: false, data: () => null }),
            set: async () => ({ writeTime: new Date() })
          })
        })
      })
    })
  });`;

if (collationContent.replace(/\r?\n/g, '\n').includes(targetCollation.replace(/\r?\n/g, '\n'))) {
  const norm = collationContent.replace(/\r?\n/g, '\n');
  const replaced = norm.replace(targetCollation.replace(/\r?\n/g, '\n'), replaceCollation.replace(/\r?\n/g, '\n'));
  fs.writeFileSync(collationTestPath, collationContent.includes('\r\n') ? replaced.replace(/\n/g, '\r\n') : replaced, 'utf8');
  console.log('[PASS] Updated collationCalculationIntegration.test.js');
} else {
  console.error('[FAIL] Could not match target in collationCalculationIntegration.test.js');
}

// 2. Update tests/unit/stage4GoaDataEntry.test.js
const goaTestPath = path.join(__dirname, '../tests/unit/stage4GoaDataEntry.test.js');
let goaContent = fs.readFileSync(goaTestPath, 'utf8');

const targetGoa = `                  async set(data, options) {
                    if (options && options.merge && store.wills.has(id)) {
                      store.wills.set(id, { ...store.wills.get(id), ...data });
                    } else {
                      store.wills.set(id, data);
                    }
                  }
                };
              }
            };
          }`;

const replaceGoa = `                  async set(data, options) {
                    if (options && options.merge && store.wills.has(id)) {
                      store.wills.set(id, { ...store.wills.get(id), ...data });
                    } else {
                      store.wills.set(id, data);
                    }
                  },
                  collection(sub) {
                    return {
                      doc(docId) {
                        return {
                          async get() { return { exists: false, data: () => null }; },
                          async set() {}
                        };
                      }
                    };
                  }
                };
              }
            };
          }`;

if (goaContent.replace(/\r?\n/g, '\n').includes(targetGoa.replace(/\r?\n/g, '\n'))) {
  const norm = goaContent.replace(/\r?\n/g, '\n');
  const replaced = norm.replace(targetGoa.replace(/\r?\n/g, '\n'), replaceGoa.replace(/\r?\n/g, '\n'));
  fs.writeFileSync(goaTestPath, goaContent.includes('\r\n') ? replaced.replace(/\n/g, '\r\n') : replaced, 'utf8');
  console.log('[PASS] Updated stage4GoaDataEntry.test.js');
} else {
  console.error('[FAIL] Could not match target in stage4GoaDataEntry.test.js');
}
