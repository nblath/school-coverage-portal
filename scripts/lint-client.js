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
  const stack = [{ mode: 'CODE', braceDepth: 0 }];
  let out = '';
  let prevSigToken = '';
  const regexPrevChars = new Set(['', '(', '[', '{', ',', ';', '=', ':', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~', '<', '>']);
  const regexPrevWords = new Set(['return', 'throw', 'case', 'in', 'instanceof', 'typeof', 'void', 'delete', 'new', 'else', 'do', 'yield', 'await', 'of']);
  const isRegexStart = () => regexPrevChars.has(prevSigToken) || regexPrevWords.has(prevSigToken);
  const templateComments = [];
  let line = 1;

  for (let i = 0; i < src.length; i++) {
    const top = stack[stack.length - 1];
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '\n') line++;

    if (top.mode === 'CODE') {
      if (ch === "'") {
        stack.push({ mode: 'SQ' }); out += ch;
      } else if (ch === '"') {
        stack.push({ mode: 'DQ' }); out += ch;
      } else if (ch === '`') {
        stack.push({ mode: 'TEMPLATE' }); out += ch;
      } else if (ch === '/' && next === '/') {
        stack.push({ mode: 'LINE_COMMENT' }); i++;
      } else if (ch === '/' && next === '*') {
        stack.push({ mode: 'BLOCK_COMMENT' }); i++;
      } else if (ch === '/' && isRegexStart()) {
        stack.push({ mode: 'REGEX', inClass: false }); out += ch;
      } else if (ch === '{') {
        top.braceDepth++;
        out += ch;
        prevSigToken = '{';
      } else if (ch === '}') {
        if (top.braceDepth > 0) {
          top.braceDepth--;
          out += ch;
          prevSigToken = '}';
        } else if (stack.length > 1 && stack[stack.length - 2].mode === 'TEMPLATE') {
          stack.pop();
          out += ch;
        } else {
          out += ch;
          prevSigToken = '}';
        }
      } else {
        out += ch;
        if (!/\s/.test(ch)) {
          if (/[A-Za-z0-9_$]/.test(ch)) {
            prevSigToken = /[A-Za-z0-9_$]/.test(prevSigToken) ? prevSigToken + ch : ch;
          } else {
            prevSigToken = ch;
          }
        }
      }
    } else if (top.mode === 'SQ') {
      out += ch;
      if (ch === '\\' && next) { if (next === '\n') line++; out += next; i++; }
      else if (ch === "'") { stack.pop(); prevSigToken = "'"; }
    } else if (top.mode === 'DQ') {
      out += ch;
      if (ch === '\\' && next) { if (next === '\n') line++; out += next; i++; }
      else if (ch === '"') { stack.pop(); prevSigToken = '"'; }
    } else if (top.mode === 'REGEX') {
      out += ch;
      if (ch === '\\' && next) { out += next; i++; }
      else if (ch === '[' && !top.inClass) { top.inClass = true; }
      else if (ch === ']' && top.inClass) { top.inClass = false; }
      else if (ch === '/' && !top.inClass) { stack.pop(); prevSigToken = '/'; }
    } else if (top.mode === 'TEMPLATE') {
      if (ch === '\\' && next) { if (next === '\n') line++; out += ch + next; i++; }
      else if (ch === '$' && next === '{') {
        out += '${';
        i++;
        stack.push({ mode: 'CODE', braceDepth: 0 });
        prevSigToken = '{';
      } else if (ch === '`') {
        out += ch;
        stack.pop();
        prevSigToken = '`';
      } else {
        if (ch === '/' && (next === '/' || next === '*')) {
          templateComments.push({ line, token: ch + next });
        }
        out += ch;
      }
    } else if (top.mode === 'LINE_COMMENT') {
      if (ch === '\n') { stack.pop(); out += '\n'; }
    } else if (top.mode === 'BLOCK_COMMENT') {
      if (ch === '*' && next === '/') { stack.pop(); i++; }
      else if (ch === '\n') out += '\n';
    }
  }
  const top = stack[stack.length - 1];
  const endState = stack.length === 1 && top.mode === 'CODE' ? 'CODE' : top.mode;
  return { out, endState, templateComments };
}

function checkScriptBlockForGas(file, offsetLine, body) {
  const gasErrors = [];
  const sim = simulateGasHtmlServiceEs5Stripper(body);
  try {
    new vm.Script(sim.out, { filename: file });
  } catch (err) {
    gasErrors.push(`${file}:${offsetLine}  error  Apps Script HtmlService ES5 comment-stripper would corrupt this <script> (${err.message})  gas-htmlservice-stripper`);
  }
  if (sim.endState !== 'CODE') {
    gasErrors.push(`${file}:${offsetLine}  error  Apps Script HtmlService ES5 stripper ended in non-CODE state (${sim.endState})  gas-htmlservice-stripper`);
  }
  if (sim.templateComments && sim.templateComments.length) {
    const hit = sim.templateComments[0];
    gasErrors.push(`${file}:${offsetLine + hit.line - 1}  error  Avoid "${hit.token}" inside template literals (HtmlService ES5 comment-stripper is template-unaware)  gas-htmlservice-stripper`);
  }
  if (/https?:\/\//.test(body)) {
    gasErrors.push(`${file}:${offsetLine}  error  Avoid raw "http://" or "https://" in <script> blocks (split as "'https:' + '/' + '/...'") to protect against HtmlService ES5 comment stripping  gas-no-raw-url`);
  }
  return gasErrors;
}

function buildBundle(rootDir) {
  const base = rootDir || ROOT;
  const segments = [];
  const gasErrors = [];
  let line = 1;
  let code = '';
  discoverTemplates(base, 'Index').forEach(name => {
    const file = name + '.html';
    const html = fs.readFileSync(path.join(base, file), 'utf8');
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
      if (/\bsrc\s*=/i.test(m[1] || '')) continue;
      const openLen = m[0].indexOf('>') + 1;
      const offsetLine = html.slice(0, m.index + openLen).split('\n').length;
      const body = m[2].replace(/\s*$/, '\n');
      checkScriptBlockForGas(file, offsetLine, body).forEach(msg => gasErrors.push(msg));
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

function createClientLinter(rootDir) {
  const base = rootDir || ROOT;
  const major = parseInt(ESLint.version || '8', 10) || 8;
  const rules = {
    'no-undef': 'error',
    'no-unused-vars': ['error', { vars: 'local', args: 'none' }],
    'no-redeclare': 'error'
  };
  if (major >= 9) {
    return new ESLint({
      cwd: base,
      overrideConfigFile: true,
      overrideConfig: {
        languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: { google: 'readonly' } },
        rules
      }
    });
  }
  return new ESLint({
    cwd: base,
    useEslintrc: true,
    overrideConfig: {
      env: { browser: true, node: false, es2021: true },
      parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
      // google.script.run is injected by HtmlService at runtime.
      globals: { google: 'readonly' },
      rules
    }
  });
}

async function main() {
  const { code, segments, gasErrors } = buildBundle(ROOT);
  const eslint = createClientLinter(ROOT);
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

if (require.main === module) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { simulateGasHtmlServiceEs5Stripper, checkScriptBlockForGas, buildBundle, mapLine };
