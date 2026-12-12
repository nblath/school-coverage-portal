/**
 * Demo/Test Tooling — Template discovery, rendering & .gs discovery (`scripts/demo/templates.js`)
 *
 * Single source of truth for which HtmlService templates make up the app: everything reachable
 * from Index.html via `<?!= include_('X'); ?>` (recursively). Used by build-demo.js,
 * demo-server.js, check-structure.js and the test suites so nothing keeps a hardcoded list.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

// Matches Apps Script printing scriptlets: <?!= include_('Name'); ?>
const INCLUDE_RE = /<\?!=\s*include_?\('([^']+)'\);?\s*\?>/g;

/** Returns include names (without .html) referenced directly in a template's source. */
function parseIncludes(source) {
  const names = [];
  const re = new RegExp(INCLUDE_RE.source, 'g');
  let m;
  while ((m = re.exec(source))) names.push(m[1]);
  return names;
}

/** Recursively discovers every template reachable from `entry` (default Index), in first-seen order. */
function discoverTemplates(root, entry) {
  const base = root || ROOT;
  const seen = [];
  (function walk(name) {
    parseIncludes(fs.readFileSync(path.join(base, name + '.html'), 'utf8')).forEach(child => {
      if (seen.indexOf(child) !== -1) return;
      seen.push(child);
      walk(child);
    });
  })(entry || 'Index');
  return seen;
}

/** Alphabetically sorted list of every top-level *.gs file (Apps Script concatenates them all). */
function listGsFiles(root) {
  return fs.readdirSync(root || ROOT).filter(f => f.endsWith('.gs')).sort();
}

/** Every source file Apps Script would receive from `clasp push`, by extension. */
function listFiles(root, ext) {
  return fs.readdirSync(root || ROOT).filter(f => f.endsWith(ext)).sort();
}

/**
 * Renders a template with all include_() scriptlets expanded recursively.
 * `allowed` (Set of names without .html) guards against path traversal like include_ on the server.
 */
function renderTemplate(root, name, allowed, transformSource) {
  const base = root || ROOT;
  const safe = path.basename(String(name || '')).replace(/\.html$/, '');
  if (allowed && !allowed.has(safe)) throw new Error('Disallowed template: ' + safe);
  let source = fs.readFileSync(path.join(base, safe + '.html'), 'utf8');
  if (transformSource) source = transformSource(safe, source);
  return source.replace(new RegExp(INCLUDE_RE.source, 'g'), (_, child) => renderTemplate(base, child, allowed, transformSource));
}

/** Loads ESLint's own parser (espree) without declaring it as a separate dependency. */
function loadEspree() {
  return require(require.resolve('espree', { paths: [path.dirname(require.resolve('eslint'))] }));
}

/** Extracts the bodies of every inline <script>...</script> block in an HTML template. */
function extractScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    if (/\bsrc\s*=/i.test(m[1] || '')) continue;
    out.push(m[2]);
  }
  return out;
}

module.exports = {
  ROOT, INCLUDE_RE, parseIncludes, discoverTemplates, listGsFiles, listFiles, renderTemplate, loadEspree, extractScripts
};
