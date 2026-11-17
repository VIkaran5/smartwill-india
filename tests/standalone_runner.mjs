/**
 * SmartWill India — Zero-Dependency Standalone Unit Test Runner
 * Executes all 3 Step 1 unit test suites (guards.test.js, stateAdapter.test.js, pincodeLookup.test.js)
 * with 100% native Node.js APIs (Node v18+, v20+, v22+).
 * Requires ZERO npm installs and ZERO external network dependencies.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper to simulate browser CSS color parsing (hex to rgb)
function hexToRgb(hex) {
  if (typeof hex !== 'string') return hex;
  if (hex === '#10b981') return 'rgb(16, 185, 129)';
  if (hex === '#f59e0b') return 'rgb(245, 158, 11)';
  if (hex === '#f43f5e') return 'rgb(244, 63, 94)';
  return hex;
}

// Global mock DOM environment for headless Node execution
if (typeof globalThis.window === 'undefined') {
  const eventListeners = new Map();
  globalThis.window = {
    addEventListener: (event, handler) => {
      if (!eventListeners.has(event)) eventListeners.set(event, []);
      eventListeners.get(event).push(handler);
    },
    removeEventListener: (event, handler) => {
      if (eventListeners.has(event)) {
        const arr = eventListeners.get(event).filter(h => h !== handler);
        eventListeners.set(event, arr);
      }
    },
    dispatchEvent: (customEvent) => {
      const type = customEvent.type;
      if (eventListeners.has(type)) {
        for (const handler of eventListeners.get(type)) {
          handler(customEvent);
        }
      }
      return true;
    },
    location: { search: '', href: 'http://localhost' },
    scrollTo: () => {}
  };
}

if (typeof globalThis.CustomEvent === 'undefined') {
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, eventInitDict = {}) {
      this.type = type;
      this.detail = eventInitDict.detail || null;
    }
  };
}

if (typeof globalThis.Event === 'undefined') {
  globalThis.Event = class Event {
    constructor(type) {
      this.type = type;
    }
  };
}

if (typeof globalThis.sessionStorage === 'undefined') {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => store.get(k) || null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) || null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    get length() { return store.size; }
  };
}

// Minimal DOM Element Mocking
const domStore = new Map();

function createMockElement(id, tagName = 'div', initialValue = '') {
  const classes = new Set();
  const dataset = {};
  let rawColor = '';
  const style = {
    get color() { return hexToRgb(rawColor); },
    set color(c) { rawColor = c; }
  };
  const listeners = new Map();
  const options = [];

  const elem = {
    id,
    tagName: tagName.toUpperCase(),
    value: initialValue,
    disabled: false,
    checked: false,
    textContent: '',
    innerHTML: '',
    style,
    dataset,
    options,
    appendChild: (child) => { options.push(child); },
    setAttribute: (k, v) => { dataset[k] = String(v); },
    getAttribute: (k) => dataset[k] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    insertAdjacentHTML: () => {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c) => (classes.has(c) ? classes.delete(c) : classes.add(c))
    },
    addEventListener: (evt, fn) => {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    removeEventListener: (evt, fn) => {
      if (listeners.has(evt)) {
        listeners.set(evt, listeners.get(evt).filter(f => f !== fn));
      }
    },
    dispatchEvent: (evt) => {
      if (listeners.has(evt.type)) {
        for (const fn of listeners.get(evt.type)) fn(evt);
      }
      return true;
    },
    click: () => {
      if (listeners.has('click')) {
        for (const fn of listeners.get('click')) fn({ type: 'click' });
      }
    },
    reset: () => {
      classes.clear();
      listeners.clear();
      for (const k of Object.keys(dataset)) delete dataset[k];
      rawColor = '';
      elem.value = '';
      elem.disabled = false;
      elem.checked = false;
      elem.textContent = '';
      elem.innerHTML = '';
      options.length = 0;
    }
  };
  return elem;
}

if (typeof globalThis.document === 'undefined') {
  const docListeners = new Map();
  globalThis.document = {
    documentElement: { lang: 'en' },
    addEventListener: (evt, fn) => {
      if (!docListeners.has(evt)) docListeners.set(evt, []);
      docListeners.get(evt).push(fn);
    },
    removeEventListener: (evt, fn) => {
      if (docListeners.has(evt)) {
        docListeners.set(evt, docListeners.get(evt).filter(f => f !== fn));
      }
    },
    dispatchEvent: (evt) => {
      if (docListeners.has(evt.type)) {
        for (const fn of docListeners.get(evt.type)) fn(evt);
      }
      return true;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: (id) => {
      if (!domStore.has(id)) {
        domStore.set(id, createMockElement(id));
      }
      return domStore.get(id);
    },
    createElement: (tag) => createMockElement('', tag),
    body: {
      set innerHTML(html) {
        // Reset and populate mock elements from html template
        for (const el of domStore.values()) el.reset();
        const idMatches = html.matchAll(/id=["']([^"']+)["']/g);
        for (const match of idMatches) {
          const id = match[1];
          if (!domStore.has(id)) domStore.set(id, createMockElement(id));
        }
      },
      get innerHTML() { return ''; },
      appendChild: () => {}
    }
  };
}

// Global i18n fallback function
globalThis.t = (key, fallback = null) => fallback || key;

// Import Harness
const harnessPath = path.resolve(__dirname, 'harness.mjs');
const { queue } = await import(pathToFileURL(harnessPath).href);

console.log('================================================================================');
console.log('SMARTWILL INDIA — STANDALONE ZERO-DEPENDENCY UNIT TEST RUNNER');
console.log('================================================================================\n');

// List of test suites to execute
const suites = [
  'tests/unit/guards.test.js',
  'tests/unit/stateAdapter.test.js',
  'tests/unit/pincodeLookup.test.js',
  'tests/unit/assetsValidation.test.js',
  'tests/unit/step4Allocation.test.js'
];

const tempFiles = [];

for (const rel of suites) {
  const fullPath = path.resolve(__dirname, '..', rel);
  let rawCode = fs.readFileSync(fullPath, 'utf8');
  const tempPath = path.resolve(path.dirname(fullPath), `_temp_runner_${path.basename(fullPath)}`);

  // Replace vitest import with harness import
  rawCode = rawCode.replace(/from\s+['"]vitest['"]/g, `from '${pathToFileURL(harnessPath).href}'`);

  // For stateAdapter.test.js: wrap authService namespace into mutable proxy
  if (rel.includes('stateAdapter.test.js')) {
    rawCode = rawCode.replace(
      /import\s+\*\s+as\s+authService\s+from\s+['"]([^'"]+)['"];/,
      "import * as _rawAuthService from '$1';\nconst authService = Object.assign({}, _rawAuthService);"
    );
  }

  fs.writeFileSync(tempPath, rawCode, 'utf8');
  tempFiles.push(tempPath);

  console.log(`Loading suite: ${rel}...`);
  await import(pathToFileURL(tempPath).href);
  console.log(`Loaded suite: ${rel} successfully.`);
}

// Clean up temporary runner files
for (const tf of tempFiles) {
  try { fs.unlinkSync(tf); } catch (e) {}
}

console.log(`\nExecuting ${queue.length} registered unit tests...\n`);

let passed = 0;
let failed = 0;
const failureDetails = [];

for (const testItem of queue) {
  try {
    for (const h of testItem.beHooks) await h();
    await testItem.fn();
    for (const h of testItem.aeHooks) await h();
    passed++;
    console.log(`  ✓ ${testItem.name}`);
  } catch (err) {
    failed++;
    failureDetails.push({ name: testItem.name, error: err });
    console.error(`  ✗ ${testItem.name} (FAIL)`);
    console.error(`    ${err.message}`);
  }
}

console.log('\n================================================================================');
console.log('STANDALONE TEST EXECUTION SUMMARY:');
console.log(`  Total Tests Run: ${queue.length}`);
console.log(`  Tests Passed:    ${passed}`);
console.log(`  Tests Failed:    ${failed}`);
console.log(`  Status:          ${failed === 0 ? `ALL ${queue.length} TESTS PASSED (100% SUCCESS)` : 'FAILURES DETECTED'}`);
console.log('================================================================================\n');

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
