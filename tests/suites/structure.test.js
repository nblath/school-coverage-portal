/**
 * Suite: Module structure guardrails (`tests/suites/structure.test.js`)
 *
 * (a) Apps Script concatenates .gs files in an order we do not control, so loading every file in
 *     REVERSE alphabetical order must still bootstrap the workbook (no load-time cross-file coupling).
 * (b) Every include_('X') reachable from Index.html must be in the include_ allowlist (Code.gs),
 *     and every allowlist entry must exist as X.html.
 * (c) Client <script> modules, concatenated in Index.html order, must parse as one script without
 *     duplicate top-level declarations (classic scripts share one global scope).
 */
const fs = require('fs');
const path = require('path');
const { test, assert, makeEnv, vm, ROOT } = require('../harness');
const { discoverTemplates, listGsFiles, loadEspree, extractScripts } = require('../../scripts/demo/templates');

const espree = loadEspree();

test('structure: .gs files load in reverse alphabetical order and bootstrap the workbook', () => {
  const reversed = listGsFiles(ROOT).slice().reverse();
  assert.ok(reversed.length > 1, 'expected multiple .gs files');
  const env = makeEnv({ gsFiles: reversed });
  env.call('setupWorkbook');
  env.call('insertSampleRoster');
  const names = env.ss.getSheets().map(s => s.name);
  assert.deepStrictEqual(names, ['Materialized_View', 'Stats_View', 'Master_Schedule', 'Historical_Archive', 'Event_Log']);
  assert.strictEqual(env.ss.getSheetByName('Master_Schedule').getLastRow(), 26, '25 sample staff + header');
  assert.strictEqual(env.call('getDashboardData').roster.length, 25);
});

test('structure: Index.html includes match the include_ allowlist and every entry exists', () => {
  const env = makeEnv();
  const allowlist = vm.runInContext('ALLOWED_INCLUDES_.slice()', env.ctx);
  const included = discoverTemplates(ROOT, 'Index');
  included.forEach(name => {
    assert.ok(allowlist.includes(name), `Index.html includes '${name}' but it is missing from ALLOWED_INCLUDES_ in Code.gs`);
  });
  allowlist.forEach(name => {
    assert.ok(fs.existsSync(path.join(ROOT, name + '.html')), `ALLOWED_INCLUDES_ lists '${name}' but ${name}.html does not exist`);
  });
  assert.strictEqual(new Set(allowlist).size, allowlist.length, 'ALLOWED_INCLUDES_ has duplicate entries');
  assert.throws(() => env.call('include_', 'Index'), /Disallowed template include/);
});

test('structure: client script modules concatenate without duplicate top-level declarations', () => {
  const included = discoverTemplates(ROOT, 'Index');
  const seen = {};
  let code = '';
  included.forEach(name => {
    extractScripts(fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8')).forEach(block => {
      espree.parse(block, { ecmaVersion: 2022, sourceType: 'script' }).body.forEach(stmt => {
        const ids = stmt.type === 'VariableDeclaration' ? stmt.declarations.map(d => d.id.name)
          : (stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') ? [stmt.id.name] : [];
        ids.forEach(id => {
          assert.ok(!seen[id], `top-level '${id}' declared in both ${seen[id]}.html and ${name}.html`);
          seen[id] = name;
        });
      });
      code += block + '\n';
    });
  });
  espree.parse(code, { ecmaVersion: 2022, sourceType: 'script' });
  assert.strictEqual(included[included.length - 1], 'ClientInit', 'ClientInit must be the last include');
  assert.strictEqual(included.filter(n => /^Client/.test(n))[0], 'ClientCore', 'ClientCore must load before other client modules');
});

test('release bundle & auto-migrator: 2-file dist/ bundle boots cleanly and ensureSchemaVersion_ auto-upgrades without data loss', () => {
  const codeBundlePath = path.join(ROOT, 'dist', 'Code.bundle.gs');
  const indexBundlePath = path.join(ROOT, 'dist', 'Index.bundle.html');
  const manifestBundlePath = path.join(ROOT, 'dist', 'appsscript.json');
  assert.ok(fs.existsSync(codeBundlePath), 'dist/Code.bundle.gs exists after build');
  assert.ok(fs.existsSync(indexBundlePath), 'dist/Index.bundle.html exists after build');
  assert.ok(fs.existsSync(manifestBundlePath), 'dist/appsscript.json exists after build');

  // 1. Verify dist/Index.bundle.html has zero unresolved include_ tags and all scripts parse cleanly
  const indexHtml = fs.readFileSync(indexBundlePath, 'utf8');
  assert.ok(!/include_\s*\(/.test(indexHtml), 'dist/Index.bundle.html has all partial templates inlined');
  const scripts = extractScripts(indexHtml);
  assert.ok(scripts.length >= 18, 'dist/Index.bundle.html contains all client script blocks');
  scripts.forEach(block => espree.parse(block, { ecmaVersion: 2022, sourceType: 'script' }));

  // 2. Load ONLY the single dist/Code.bundle.gs file in a fresh VM and verify full portal workflow + auto-migration
  const bundleEnv = makeEnv({ gsFiles: [path.join('dist', 'Code.bundle.gs')] });
  bundleEnv.call('setupWorkbook');
  bundleEnv.call('insertSampleRoster');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const health1 = bundleEnv.call('getSystemHealthStatus');
  assert.strictEqual(health1.version, pkg.version, 'PORTAL_VERSION matches package.json version');
  assert.strictEqual(health1.installedSchemaVersion, pkg.version, 'setupWorkbook records INSTALLED_SCHEMA_VERSION');

  // 3. Simulate an existing deployment on v0.9.0 with live coverage events and corrupted Materialized_View formula
  bundleEnv.call('createCoverageSlot', 'Alice Doe', '1', 'Biology - Rm 101');
  bundleEnv.props.INSTALLED_SCHEMA_VERSION = '0.9.0';
  bundleEnv.ss.getSheetByName('Materialized_View').getRange('A2').setFormula('=BROKEN_OLD_FORMULA()');

  // Next request automatically triggers ensureSchemaVersion_ -> repairs formula non-destructively & logs SYSTEM_UPGRADE
  const dash = bundleEnv.call('getDashboardData');
  assert.strictEqual(dash.version, pkg.version);
  assert.strictEqual(dash.slots.length, 1, 'active coverage slot preserved across automatic schema upgrade');
  assert.strictEqual(bundleEnv.props.INSTALLED_SCHEMA_VERSION, pkg.version, 'INSTALLED_SCHEMA_VERSION updated to current version');
  const ledger = bundleEnv.call('getActivityLedger', 20);
  assert.ok(ledger.some(e => e.action === 'SYSTEM_UPGRADE' && /0\.9\.0/.test(e.location)), 'SYSTEM_UPGRADE event recorded in Event_Log');

  // 4. Verify minimal OAuth scopes (no scary full-Gmail or background ScriptApp scopes in appsscript.json or Code.bundle.gs)
  const manifest = JSON.parse(fs.readFileSync(manifestBundlePath, 'utf8'));
  assert.deepStrictEqual(manifest.oauthScopes, [
    'https://www.googleapis.com/auth/spreadsheets.currentonly',
    'https://www.googleapis.com/auth/script.send_mail',
    'https://www.googleapis.com/auth/userinfo.email'
  ]);
  const codeBundleSrc = fs.readFileSync(codeBundlePath, 'utf8');
  assert.ok(!/\bGmailApp\b/.test(codeBundleSrc), 'Code.bundle.gs must not reference GmailApp (prevents full-mailbox scope)');
  assert.ok(!/\bScriptApp\b/.test(codeBundleSrc), 'Code.bundle.gs must not reference ScriptApp (prevents background trigger scope)');

  // 5. Verify .claspignore excludes dist/** (prevents clasp push duplicate symbols) and Settings UI wires Google JWKS sync
  const claspIgnore = fs.readFileSync(path.join(ROOT, '.claspignore'), 'utf8');
  assert.ok(/^dist\/\*\*$/m.test(claspIgnore), '.claspignore must exclude dist/** so clasp push does not upload bundle alongside modular .gs files');
  assert.ok(indexHtml.includes('data-action="settings-sync-google-jwks"'), 'SettingsView must include Sync Google Keys action button');
  assert.ok(indexHtml.includes('syncGoogleSigningKeysAction') && indexHtml.includes("run('syncGoogleSigningKeys'"), 'ClientSettings must wire browser JWKS sync to syncGoogleSigningKeys');
});

