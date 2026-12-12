/**
 * Suite: Tooling, Static Guards & Demo Server Regressions (`tests/suites/17b-reg-tooling.test.js`)
 * Covers BUG-28, BUG-59, BUG-76 by executing real tooling modules and demo-server.js.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { test, assert, ROOT } = require('../harness');
const { analyzeStructure } = require('../../scripts/check-structure');
const { GAS_GLOBALS } = require('../../scripts/lint-gs');
const { simulateGasHtmlServiceEs5Stripper, checkScriptBlockForGas, buildBundle } = require('../../scripts/lint-client');
const { extractScripts } = require('../../scripts/demo/templates');

function withTempRepo(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-tool-'));
  try {
    Object.keys(files).forEach(rel => {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, files[rel], 'utf8');
    });
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function minimalRepoFiles(extra) {
  return Object.assign({
    'Code.gs': [
      "const ALLOWED_INCLUDES_ = Object.freeze(['ClientCore', 'SettingsView']);",
      "const ADMIN_ONLY_INCLUDES_ = Object.freeze(['SettingsView']);",
      'function setupWorkbook() { return "ok"; }'
    ].join('\n'),
    'Index.html': "<html><body><?!= include_('ClientCore'); ?><?!= include_('SettingsView'); ?></body></html>",
    'ClientCore.html': '<script>const CORE_OK = 1;</script>',
    'SettingsView.html': '<div>Settings</div>',
    'scripts/build-demo.js': "const ADMIN_ONLY_SET = new Set(['SettingsView']); module.exports = {};"
  }, extra || {});
}

test('[BUG-59] check-structure catches ?.setValue, ["setValue"], destructuring collisions, Object.prototype names, and ADMIN_ONLY parity', () => {
  const realRes = analyzeStructure(ROOT);
  assert.deepStrictEqual(realRes.failures, [], 'Real repository must pass analyzeStructure');

  withTempRepo(minimalRepoFiles({
    'BadOptional.gs': "function bad1(sh) { sh.getRange('A1')?.setValue('x'); }",
    'BadBracket.gs': "function bad2(sh) { sh.getRange('A1')['setValues']([[1]]); }"
  }), dir => {
    const res = analyzeStructure(dir);
    assert.ok(res.failures.some(f => f.includes('BadOptional.gs') && f.includes('setValue')), 'Catches ?.setValue(');
    assert.ok(res.failures.some(f => f.includes('BadBracket.gs') && f.includes("['setValues']")), "Catches ['setValues']");
  });

  withTempRepo(minimalRepoFiles({
    'DestructA.gs': 'const { sharedCfg, nested: [arrItem = 1], ...restCfg } = {};',
    'DestructB.gs': 'function sharedCfg() {} function arrItem() {} function restCfg() {}'
  }), dir => {
    const res = analyzeStructure(dir);
    assert.ok(res.failures.some(f => f.includes("'sharedCfg'")), 'Catches ObjectPattern collision');
    assert.ok(res.failures.some(f => f.includes("'arrItem'")), 'Catches ArrayPattern + default collision');
    assert.ok(res.failures.some(f => f.includes("'restCfg'")), 'Catches RestElement collision');
  });

  withTempRepo(minimalRepoFiles({
    'ProtoA.gs': 'function toString() { return "a"; }'
  }), dir => {
    const res = analyzeStructure(dir);
    assert.deepStrictEqual(res.failures, [], 'Single toString declaration must not false-positive on Object.prototype');
  });

  withTempRepo(minimalRepoFiles({
    'ProtoA.gs': 'function toString() { return "a"; }',
    'ProtoB.gs': 'function toString() { return "b"; }'
  }), dir => {
    const res = analyzeStructure(dir);
    assert.ok(res.failures.some(f => f.includes("'toString'") && f.includes('ProtoA.gs') && f.includes('ProtoB.gs')));
  });

  withTempRepo(minimalRepoFiles({
    'scripts/build-demo.js': "const ADMIN_ONLY_SET = new Set(['SettingsView', 'ExtraAdminView']);"
  }), dir => {
    const res = analyzeStructure(dir);
    assert.ok(res.failures.some(f => f.includes('ExtraAdminView') && f.includes('ADMIN_ONLY_INCLUDES_')));
  });
});

test('[BUG-76] lint-gs forbids GmailApp/ScriptApp/LockService, lint-client enforces endState/templates, templates handles script attrs, and CI verifies build parity', () => {
  assert.strictEqual(Object.prototype.hasOwnProperty.call(GAS_GLOBALS, 'GmailApp'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(GAS_GLOBALS, 'ScriptApp'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(GAS_GLOBALS, 'LockService'), false);

  const eslintCfg = JSON.parse(fs.readFileSync(path.join(ROOT, '.eslintrc.json'), 'utf8'));
  assert.strictEqual(Boolean(eslintCfg.globals && eslintCfg.globals.GmailApp), false);
  assert.strictEqual(Boolean(eslintCfg.globals && eslintCfg.globals.ScriptApp), false);

  const lintOut = execFileSync(process.execPath, ['-e', [
    "const { lintGsBundle } = require('./scripts/lint-gs');",
    "const code = 'function f() { GmailApp.sendEmail(); ScriptApp.getProjectTriggers(); LockService.getScriptLock(); }\\n';",
    "lintGsBundle(code, [{ file: 'Test.gs', startLine: 1, lineCount: 1 }]).then(r => console.log(JSON.stringify(r)));"
  ].join('\n')], { cwd: ROOT, encoding: 'utf8' });
  const parsedLint = JSON.parse(lintOut.trim());
  assert.strictEqual(parsedLint.errors, 3, 'All 3 forbidden GAS globals caught as no-undef');

  const realClient = buildBundle(ROOT);
  assert.strictEqual(realClient.segments.length, 18, 'Real repo still has 18 inline client script blocks');
  assert.deepStrictEqual(realClient.gasErrors, [], 'All 18 real client templates pass ES5 stripper checks');

  const tplErrs = checkScriptBlockForGas('T.html', 1, 'const x = `teacher\'s /* keep */`;');
  assert.ok(tplErrs.some(e => e.includes('/*') && e.includes('template literals')), 'Flags /* inside template literal');

  const sqErrs = checkScriptBlockForGas('T.html', 1, "const s = 'unclosed;");
  assert.ok(sqErrs.some(e => e.includes('non-CODE state (SQ)')), 'Flags unclosed SQ string');

  const tplOpenErrs = checkScriptBlockForGas('T.html', 1, 'const s = `unclosed;');
  assert.ok(tplOpenErrs.some(e => e.includes('non-CODE state (TEMPLATE)')), 'Flags unclosed TEMPLATE');

  const okSim = simulateGasHtmlServiceEs5Stripper('const ok = `a ${`b "c"`} d`; const re = /foo\'bar/;');
  assert.strictEqual(okSim.endState, 'CODE');
  assert.strictEqual(okSim.templateComments.length, 0);

  const extracted = extractScripts('<script src="https://cdn.example/a.js"></script><script type="text/javascript">const a = 1;</script>');
  assert.strictEqual(extracted.length, 1);
  assert.strictEqual(extracted[0], 'const a = 1;');

  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy-pages.yml'), 'utf8');
  assert.ok(/pull_request:/.test(wf), 'CI runs on pull_request');
  assert.ok(/pip install.*playwright/.test(wf), 'CI installs Python playwright for e2e-browser.py');
  assert.ok(/\bverify:/.test(wf) && /npm run lint && npm test/.test(wf), 'CI has verify job running lint and test');
  assert.ok(/npm run build && git diff --exit-code demo\.html docs dist/.test(wf), 'CI verifies generated bundle parity');
  assert.ok(/needs:\s*verify/.test(wf), 'deploy job depends on verify');
});

test('[BUG-28] demo-server.js provides HtmlService/Utilities/PropertiesService stubs, TZ-safe seed dates, and callback bridge injection', () => {
  const srv = require('../../demo-server');
  const { context, ss, injectClientBridge, TZ } = srv;

  const bv = context.HtmlService.createHtmlOutputFromFile('BoardView').getContent();
  assert.ok(bv.includes('boardBody'), 'createHtmlOutputFromFile loads BoardView.html');
  const idxHtml = context.HtmlService.createTemplateFromFile('Index').evaluate().getContent();
  assert.ok(idxHtml.includes('id="tabViewSettings"') && idxHtml.includes('ADMIN_MODULE_START'), 'createTemplateFromFile expands includes for admin');

  assert.strictEqual(
    context.Utilities.formatDate(new Date('2026-10-14T18:05:09Z'), 'America/New_York', 'yyyy-MM-dd HH:mm:ss'),
    '2026-10-14 14:05:09'
  );
  assert.ok(/2:05:09\s+PM/i.test(context.Utilities.formatDate(new Date('2026-10-14T18:05:09Z'), 'America/New_York', 'h:mm:ss a')));
  assert.throws(() => context.Utilities.formatDate(new Date(), TZ, 'MM/dd/yyyy'), /Unsupported/);

  const rawDig = context.Utilities.computeDigest(context.Utilities.DigestAlgorithm.SHA_256, 'abc');
  const expectedDig = Array.from(new Int8Array(crypto.createHash('sha256').update('abc').digest()));
  assert.deepStrictEqual(rawDig, expectedDig);
  assert.ok(rawDig.some(b => b < 0), 'computeDigest returns signed Int8 bytes like GAS');

  const decoded = context.Utilities.base64DecodeWebSafe(Buffer.from('{"a":1,"ü":2}').toString('base64url'));
  assert.strictEqual(context.Utilities.newBlob(decoded).getDataAsString(), '{"a":1,"ü":2}');

  const sp = context.PropertiesService.getScriptProperties();
  sp.setProperty('DEMO_TMP_KEY', 'val1');
  assert.ok(sp.getKeys().includes('DEMO_TMP_KEY'));
  assert.strictEqual(sp.getProperties().DEMO_TMP_KEY, 'val1');
  sp.deleteProperty('DEMO_TMP_KEY');
  assert.strictEqual(sp.getProperty('DEMO_TMP_KEY'), null);
  assert.throws(() => sp.setProperty('TOO_BIG', 'é'.repeat(5000)), /9KB/i);

  const injected = injectClientBridge('<body>Hello $& $$ world</body>', '<script>ok();</script>');
  assert.ok(injected.includes('Hello $& $$ world'), 'Body injection preserves $& and $$ literally');

  const archRows = ss.getSheetByName('Historical_Archive').getDataRange().getValues();
  const arch1 = archRows.find(r => r[1] === 'ARCH_1');
  const todayIso = context.Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const [y, m, d] = todayIso.split('-').map(Number);
  const expectedYday = context.Utilities.formatDate(new Date(Date.UTC(y, m - 1, d - 1, 12, 0, 0)), TZ, 'yyyy-MM-dd');
  assert.strictEqual(arch1[0], expectedYday, 'ARCH_1 seed date aligns with TZ yesterday');
});
