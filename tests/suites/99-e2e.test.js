/**
 * Suite: End-to-End & Regression Completeness Gates (`tests/suites/99-e2e.test.js`)
 *
 * 1. Verifies every bug tag [BUG-01] through [BUG-82] (82/82) is registered in `tests`.
 * 2. Runs the live HTTP full-stack suite (`tests/e2e-http.js`).
 * 3. Runs the headless Chromium Playwright suite (`tests/e2e-browser.py`).
 */
const path = require('path');
const { execFileSync } = require('child_process');
const { test, assert, tests, ROOT } = require('../harness');

test('completeness: all 82 [BUG-01]..[BUG-82] regression tags are registered across test suites', () => {
  const covered = new Set();
  tests.forEach(t => {
    const matches = String(t && t.name || '').matchAll(/\[BUG-(\d{2})\]/g);
    for (const m of matches) {
      covered.add(Number(m[1]));
    }
  });
  const missing = [];
  for (let i = 1; i <= 82; i++) {
    if (!covered.has(i)) missing.push(`BUG-${String(i).padStart(2, '0')}`);
  }
  assert.deepStrictEqual(missing, [], `Missing regression test tags: ${missing.join(', ')}`);
  assert.strictEqual(covered.size >= 82, true, `Expected >= 82 bug tags, found ${covered.size}`);
});

test('e2e-http: live demo-server HTTP API, security gates, OTP sign-in & lifecycle pass', () => {
  const script = path.join(ROOT, 'tests', 'e2e-http.js');
  try {
    const out = execFileSync(process.execPath, [script], {
      cwd: ROOT,
      timeout: 60000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    assert.ok(/e2e-http: PASSED/.test(out), `Unexpected e2e-http output: ${out}`);
  } catch (err) {
    const detail = (err && (err.stdout || err.stderr)) ? `\n${err.stdout || ''}\n${err.stderr || ''}` : '';
    assert.fail(`e2e-http.js failed: ${err && err.message}${detail}`);
  }
});

test('e2e-browser: headless Chromium Playwright Journey A (demo-server) & Journey B (demo.html) pass with 0 pageerrors', () => {
  const probePy = [
    'import os, shutil',
    'from playwright.sync_api import sync_playwright',
    'cands = [os.environ.get("CHROME_PATH"), "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]',
    'sys_bin = next((c for c in cands if c and os.path.isfile(c) and os.access(c, os.X_OK)), None) or next((shutil.which(n) for n in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser") if shutil.which(n)), None)',
    'pw_ok = False',
    'if not sys_bin:',
    '    with sync_playwright() as p:',
    '        pw_ok = os.path.isfile(p.chromium.executable_path)',
    'assert sys_bin or pw_ok, "No Chromium binary found"',
  ].join('\n');
  let browserReady = false;
  try {
    execFileSync('python3', ['-c', probePy], {
      cwd: ROOT,
      timeout: 15000,
      stdio: 'ignore'
    });
    browserReady = true;
  } catch (_e) {
    browserReady = false;
  }
  assert.ok(browserReady, 'Playwright or Chromium/Chrome executable is unavailable to run e2e-browser.py');

  const script = path.join(ROOT, 'tests', 'e2e-browser.py');
  try {
    const out = execFileSync('python3', [script], {
      cwd: ROOT,
      timeout: 120000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    assert.ok(/e2e-browser: PASSED/.test(out), `Unexpected e2e-browser output: ${out}`);
  } catch (err) {
    const stderrLines = String((err && err.stderr) || '').trim().split('\n').filter(Boolean);
    const pyFrames = stderrLines.filter(l => /e2e-browser\.py/.test(l)).slice(-2);
    const stderrTail = pyFrames.concat(stderrLines.slice(-4)).join(' || ');
    const detail = (err && (err.stdout || err.stderr)) ? `\n${err.stdout || ''}\n${err.stderr || ''}` : '';
    assert.fail(`e2e-browser.py failed [${stderrTail}]: ${err && err.message}${detail}`);
  }
});
