const { execSync } = require('child_process');
const baselineDir = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-wp43-baseline';
const out = execSync('npx firebase emulators:exec --only firestore "node tests/integration/stage4WP42BConcurrencyEmulator.cjs"', { cwd: baselineDir, encoding: 'utf8' });
console.log(out);
