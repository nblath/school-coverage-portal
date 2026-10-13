/* eslint-disable no-console */
/**
 * Offline test runner (`tests/run-tests.js`).
 * Loads every suite in tests/suites/*.test.js (alphabetical), then runs the registered cases
 * against the fake Apps Script runtime in tests/harness.js.
 *
 *   node tests/run-tests.js
 */
const fs = require('fs');
const path = require('path');
const { tests } = require('./harness');

const suitesDir = path.join(__dirname, 'suites');
fs.readdirSync(suitesDir)
  .filter(f => f.endsWith('.test.js'))
  .sort()
  .forEach(f => require(path.join(suitesDir, f)));

// ---------------------------------------------------------------------------- Runner
let failed = 0;
for (const { name, fn } of tests) {
  try { fn(); console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.log('  \u2717 ' + name + '\n      ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n      ')); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
