const fs = require('fs');
const path = require('path');

const testPath = path.resolve(__dirname, '../tests/unit/stage4GoaDataEntry.test.js');
let content = fs.readFileSync(testPath, 'utf8');

content = content.replace(
  'let rejectFetchA;\n      const fetchPromiseA = new Promise((_, reject) => {\n        rejectFetchA = reject;\n      });',
  'let resolveFetchA;\n      const fetchPromiseA = new Promise(resolve => {\n        resolveFetchA = resolve;\n      });'
);

content = content.replace(
  "rejectFetchA(new Error('Network failure on Will A'));",
  "resolveFetchA({\n          ok: false,\n          status: 500,\n          json: async () => ({\n            success: false,\n            blockerCode: 'ERR_INTERNAL_EVALUATION_ERROR',\n            error: 'Server error on Will A'\n          })\n        });"
);

fs.writeFileSync(testPath, content, 'utf8');
console.log('Successfully updated Test 26 to resolve 500');
