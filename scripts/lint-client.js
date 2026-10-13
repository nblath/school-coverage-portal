/* eslint-disable no-console */
/**
 * Guardrail: lint all client <script> modules as ONE program (`scripts/lint-client.js`).
 *
 * Classic <script> blocks share a single global scope, so Client*.html modules freely call each
 * other. This extracts every inline <script> from the templates reachable from Index.html (in
 * include order), lints the bundle with the ESLint Node API (browser env, no-undef as error) and
 * maps every reported line back to the original `Template.html:line`.
 *
 *   node scripts/lint-client.js     (exit 1 on any error)
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { ESLint } = require('eslint');
const { ROOT, discoverTemplates } = require('./demo/templates');

function simulateGasHtmlServiceEs5Stripper(src) {
  let state = 'CODE';
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (state === 'CODE') {
      if (ch === "'") { state = 'SQ'; out += ch; }
      else if (ch === '"') { state = 'DQ'; out += ch; }
      else if (ch === '/' && next === '/') { state = 'LINE_COMMENT'; i++; }
      else if (ch === '/' && next === '*') { state = 'BLOCK_COMMENT'; i++; }
      else { out += ch; }
    } else if (state === 'SQ') {
      out += ch;
      if (ch === '\\' && next) { out += next; i++; }
      else if (ch === "'") { state = 'CODE'; }
    } else if (state === 'DQ') {
      out += ch;
      if (ch === '\\' && next) { out += next; i++; }
      else if (ch === '"') { state = 'CODE'; }
    } else if (state === 'LINE_COMMENT') {
      if (ch === '\n') { state = 'CODE'; out += '\n'; }
    } else if (state === 'BLOCK_COMMENT') {
      if (ch === '*' && next === '/') { state = 'CODE'; i++; }
      else if (ch === '\n') { out += '\n'; }
    }
  }
  return { out, endState: state };
}

function buildBundle() {
  const segments = [];
  const gasErrors = [];
  let line = 1;
  let code = '';
  discoverTemplates(ROOT, 'Index').forEach(name => {
    const file = name + '.html';
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const re = /<script>([\s\S]*?)<\/script>/g;
    let m;
    while ((m = re.exec(html))) {
      const offsetLine = html.slice(0, m.index + '<script>'.length).split('\n').length; // line of <script>
      const body = m[1].replace(/\s*$/, '\n');
      const sim = simulateGasHtmlServiceEs5Stripper(body);
      try {
        new vm.Script(sim.out, { filename: file });
      } catch (err) {
        gasErrors.push(`${file}:${offsetLine}  error  Apps Script HtmlService ES5 comment-stripper would corrupt this <script> (${err.message})  gas-htmlservice-stripper`);
      }
      if (/https?:\/\//.test(body)) {
        gasErrors.push(`${file}:${offsetLine}  error  Avoid raw "http://" or "https://" in <script> blocks (split as "'https:' + '/' + '/...'") to protect against HtmlService ES5 comment stripping  gas-no-raw-url`);
      }
      const lineCount = body.split('\n').length - 1;
      segments.push({ file, startLine: line, lineCount, offsetLine });
      line += lineCount;
      code += body;
    }
  });
  return { code, segments, gasErrors };
}

function mapLine(segments, bundleLine) {
  const seg = segments.find(s => bundleLine >= s.startLine && bundleLine < s.startLine + s.lineCount);
  return seg ? { file: seg.file, line: seg.offsetLine + (bundleLine - seg.startLine) } : { file: '<bundle>', line: bundleLine };
}

async function main() {
  const { code, segments, gasErrors } = buildBundle();
  const eslint = new ESLint({
    cwd: ROOT,
    useEslintrc: true,
    overrideConfig: {
      env: { browser: true, node: false, es2021: true },
      parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
      // google.script.run is injected by HtmlService at runtime.
      globals: { google: 'readonly' },
      rules: {
        'no-undef': 'error',
        'no-unused-vars': ['error', { vars: 'local', args: 'none' }],
        'no-redeclare': 'error'
      }
    }
  });
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, '__client_bundle__.js'), warnIgnored: false });
  const messages = (result && result.messages) || [];
  let errors = gasErrors.length;
  let warnings = 0;
  gasErrors.forEach(msg => console.log('  ' + msg));
  messages.forEach(m => {
    const loc = mapLine(segments, m.line || 1);
    if (m.severity === 2) errors++; else warnings++;
    console.log(`  ${loc.file}:${loc.line}:${m.column || 0}  ${m.severity === 2 ? 'error' : 'warning'}  ${m.message}  ${m.ruleId || ''}`);
  });
  console.log(`lint-client: ${segments.length} <script> blocks, ${errors} error(s), ${warnings} warning(s)`);
  process.exit(errors ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
