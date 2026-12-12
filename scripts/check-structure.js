/* eslint-disable no-console */
/**
 * Guardrail: structural invariants for parallel feature work (`scripts/check-structure.js`).
 *
 * Fails (exit 1) when:
 *   1. any source file (.gs / .html / .js, excluding generated demo.html, docs/, node_modules/)
 *      exceeds MAX_LINES lines;
 *   2. any .gs file uses LockService (RULE 2 — claims rely on appendRow + flush + read-back);
 *   3. `.setValue(` / `.setValues(` appears in a .gs file outside SET_VALUES_ALLOWLIST (RULE 1 —
 *      coverage state changes must be appended to Event_Log, never written in place);
 *   4. Index.html (recursively) includes a template missing from ALLOWED_INCLUDES_ in Code.gs,
 *      or an allowlist entry has no matching .html file;
 *   5. two .gs files (or two client <script> modules) declare the same top-level name — Apps Script
 *      and classic browser scripts share ONE global scope, so duplicates silently override or crash.
 *
 * Checks 2/3 are token-based (comments and strings are ignored).
 */
const fs = require('fs');
const path = require('path');
const { ROOT, discoverTemplates, listGsFiles, loadEspree, extractScripts } = require('./demo/templates');

const espree = loadEspree();
const MAX_LINES = 500;

/**
 * .gs files allowed to call Range.setValue()/setValues(). None of these touch live coverage state:
 *   Code.gs        — ensureSheet_() repairs tab header rows during setupWorkbook (bootstrap).
 *   EventLog.gs    — midnightArchiveAndReset() nightly compaction: appends finished days to
 *                    Historical_Archive and rewrites Event_Log with only still-active events.
 *   RosterAdmin.gs — writeRosterRows_() writes Master_Schedule reference data (roster editor/import).
 *   SampleData.gs  — insertSampleRoster() seeds the demo roster into an empty Master_Schedule.
 */
const SET_VALUES_ALLOWLIST = Object.freeze(['Code.gs', 'EventLog.gs', 'RosterAdmin.gs', 'SampleData.gs']);

const SKIP_DIRS = new Set(['node_modules', 'docs', 'dist', '.git']);
const SKIP_FILES = new Set(['demo.html', 'package-lock.json']);

function walk(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(ent => {
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) walk(path.join(dir, ent.name), out);
    } else if (/\.(gs|html|js)$/.test(ent.name) && !SKIP_FILES.has(ent.name)) {
      out.push(path.join(dir, ent.name));
    }
  });
  return out;
}

function tokens(src) {
  return espree.tokenize(src, { ecmaVersion: 2022, sourceType: 'script', loc: true });
}

function readConstStringList(src, varName) {
  const ast = espree.parse(src || '', { ecmaVersion: 2022, sourceType: 'script' });
  for (const stmt of ast.body) {
    if (stmt.type !== 'VariableDeclaration') continue;
    for (const d of stmt.declarations) {
      if (d.id.name !== varName) continue;
      let node = d.init;
      if (node && (node.type === 'CallExpression' || node.type === 'NewExpression')) {
        node = node.arguments[0]; // Object.freeze([...]) or new Set([...])
      }
      if (node && node.type === 'ArrayExpression') return node.elements.map(e => e.value);
    }
  }
  return null;
}

function extractPatternNames(node, out) {
  if (!node) return;
  if (node.type === 'Identifier') out.push(node.name);
  else if (node.type === 'ObjectPattern') {
    node.properties.forEach(p => {
      if (p.type === 'RestElement') extractPatternNames(p.argument, out);
      else if (p.value) extractPatternNames(p.value, out);
    });
  } else if (node.type === 'ArrayPattern') {
    node.elements.forEach(el => { if (el) extractPatternNames(el, out); });
  } else if (node.type === 'AssignmentPattern') extractPatternNames(node.left, out);
  else if (node.type === 'RestElement') extractPatternNames(node.argument, out);
}

function topLevelNames(src) {
  const names = [];
  espree.parse(src, { ecmaVersion: 2022, sourceType: 'script' }).body.forEach(stmt => {
    if (stmt.type === 'VariableDeclaration') stmt.declarations.forEach(d => extractPatternNames(d.id, names));
    else if ((stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') && stmt.id) names.push(stmt.id.name);
  });
  return names;
}

function analyzeStructure(rootDir) {
  const base = rootDir || ROOT;
  const failures = [];
  const fail = msg => failures.push(msg);

  // 1. File length
  walk(base, []).forEach(file => {
    const lines = fs.readFileSync(file, 'utf8').replace(/\n$/, '').split('\n').length;
    if (lines > MAX_LINES) fail(`${path.relative(base, file)} has ${lines} lines (max ${MAX_LINES}) — split it into modules.`);
  });

  // 2 + 3. Forbidden APIs in .gs (token-based so comments/docs may mention them)
  const gsFiles = listGsFiles(base);
  const gsSources = Object.create(null);
  gsFiles.forEach(file => {
    const src = fs.readFileSync(path.join(base, file), 'utf8');
    gsSources[file] = src;
    const toks = tokens(src);
    toks.forEach((t, i) => {
      if (t.type === 'Identifier' && t.value === 'LockService') {
        fail(`${file}:${t.loc.start.line} uses LockService — forbidden by RULE 2 (use appendRow + flush + read-back).`);
      }
      if (SET_VALUES_ALLOWLIST.indexOf(file) !== -1) return;
      const prev = toks[i - 1];
      const next = toks[i + 1];
      const next2 = toks[i + 2];
      const isDotSet = t.type === 'Identifier' && (t.value === 'setValue' || t.value === 'setValues') &&
        prev && (prev.value === '.' || prev.value === '?.') &&
        next && (next.value === '(' || (next.value === '?.' && next2 && next2.value === '('));
      const isBracketSet = prev && prev.value === '[' && next && next.value === ']' &&
        ((t.type === 'String' && /^['"]setValues?['"]$/.test(t.value)) ||
         (t.type === 'Template' && /^`setValues?`$/.test(t.value)));
      if (isDotSet || isBracketSet) {
        const label = isBracketSet ? `[${t.value}]` : `.${t.value}(`;
        fail(`${file}:${t.loc.start.line} calls ${label} — forbidden by RULE 1 outside ${SET_VALUES_ALLOWLIST.join(', ')} (append to Event_Log instead).`);
      }
    });
  });

  // 4. include_ allowlist <-> Index.html and ADMIN_ONLY_INCLUDES_ <-> ADMIN_ONLY_SET parity
  const allowlist = readConstStringList(gsSources['Code.gs'], 'ALLOWED_INCLUDES_');
  if (!allowlist) {
    fail('Code.gs: could not find `const ALLOWED_INCLUDES_ = Object.freeze([...])`.');
  } else {
    const included = discoverTemplates(base, 'Index');
    included.filter(n => allowlist.indexOf(n) === -1)
      .forEach(n => fail(`Index.html includes '${n}' but it is missing from ALLOWED_INCLUDES_ in Code.gs.`));
    allowlist.filter(n => !fs.existsSync(path.join(base, n + '.html')))
      .forEach(n => fail(`ALLOWED_INCLUDES_ lists '${n}' but ${n}.html does not exist.`));
  }

  const adminIncludes = readConstStringList(gsSources['Code.gs'], 'ADMIN_ONLY_INCLUDES_');
  const buildDemoPath = path.join(base, 'scripts', 'build-demo.js');
  const adminSet = fs.existsSync(buildDemoPath)
    ? readConstStringList(fs.readFileSync(buildDemoPath, 'utf8'), 'ADMIN_ONLY_SET')
    : null;
  if (!adminIncludes) {
    fail('Code.gs: could not find `const ADMIN_ONLY_INCLUDES_ = Object.freeze([...])`.');
  } else if (!adminSet) {
    fail('scripts/build-demo.js: could not find `const ADMIN_ONLY_SET = new Set([...])`.');
  } else {
    adminIncludes.filter(n => adminSet.indexOf(n) === -1)
      .forEach(n => fail(`ADMIN_ONLY_INCLUDES_ in Code.gs lists '${n}' missing from ADMIN_ONLY_SET in scripts/build-demo.js.`));
    adminSet.filter(n => adminIncludes.indexOf(n) === -1)
      .forEach(n => fail(`ADMIN_ONLY_SET in scripts/build-demo.js lists '${n}' missing from ADMIN_ONLY_INCLUDES_ in Code.gs.`));
    if (allowlist) {
      adminIncludes.filter(n => allowlist.indexOf(n) === -1)
        .forEach(n => fail(`ADMIN_ONLY_INCLUDES_ lists '${n}' missing from ALLOWED_INCLUDES_ in Code.gs.`));
    }
  }

  // 5. Duplicate top-level declarations in a shared global scope
  function checkDuplicates(units, scopeLabel) {
    const seen = Object.create(null);
    units.forEach(({ label, src }) => {
      let names;
      try {
        names = topLevelNames(src);
      } catch (e) {
        fail(`${label}: syntax error — ${e.message}`);
        return;
      }
      names.forEach(n => {
        if (seen[n] && seen[n] !== label) fail(`${scopeLabel}: top-level '${n}' is declared in both ${seen[n]} and ${label}.`);
        else seen[n] = label;
      });
    });
  }
  checkDuplicates(gsFiles.map(f => ({ label: f, src: gsSources[f] })), 'Apps Script global scope');
  const clientUnits = [];
  if (fs.existsSync(path.join(base, 'Index.html'))) {
    discoverTemplates(base, 'Index').forEach(name => {
      extractScripts(fs.readFileSync(path.join(base, name + '.html'), 'utf8'))
        .forEach(src => clientUnits.push({ label: name + '.html', src }));
    });
    checkDuplicates(clientUnits, 'Client global scope');
  }

  return { failures, gsCount: gsFiles.length, clientCount: clientUnits.length };
}

if (require.main === module) {
  const { failures, gsCount, clientCount } = analyzeStructure(ROOT);
  if (failures.length) {
    console.log('check-structure: FAILED');
    failures.forEach(f => console.log('  ✗ ' + f));
    process.exit(1);
  }
  console.log(`check-structure: OK (${gsCount} .gs files, ${clientCount} client script blocks, max ${MAX_LINES} lines/file)`);
}

module.exports = { analyzeStructure, topLevelNames, readConstStringList, SET_VALUES_ALLOWLIST, MAX_LINES };
