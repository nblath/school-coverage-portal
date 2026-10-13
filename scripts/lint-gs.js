/* eslint-disable no-console */
/**
 * Guardrail: lint all Apps Script (.gs) files as ONE program (`scripts/lint-gs.js`).
 *
 * Apps Script concatenates every .gs file into a single global scope, so a per-file lint cannot
 * see cross-file references. This concatenates all *.gs files (alphabetical), lints the bundle
 * with the ESLint Node API (repo .eslintrc.json + Apps Script globals), and maps every reported
 * line back to the original `File.gs:line`.
 *
 *   node scripts/lint-gs.js        (exit 1 on any error)
 */
const fs = require('fs');
const path = require('path');
const { ESLint } = require('eslint');
const { ROOT, listGsFiles } = require('./demo/templates');

const GAS_GLOBALS = {
  SpreadsheetApp: 'readonly',
  HtmlService: 'readonly',
  Session: 'readonly',
  Utilities: 'readonly',
  GmailApp: 'readonly',
  MailApp: 'readonly',
  ScriptApp: 'readonly',
  Logger: 'readonly',
  CacheService: 'readonly',
  PropertiesService: 'readonly',
  LockService: 'readonly',
  console: 'readonly'
};

function buildBundle() {
  const files = listGsFiles(ROOT);
  const segments = [];
  let line = 1;
  const parts = files.map(file => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\s*$/, '\n');
    const lineCount = src.split('\n').length - 1;
    segments.push({ file, startLine: line, lineCount });
    line += lineCount;
    return src;
  });
  return { code: parts.join(''), segments };
}

function mapLine(segments, bundleLine) {
  const seg = segments.find(s => bundleLine >= s.startLine && bundleLine < s.startLine + s.lineCount);
  return seg ? { file: seg.file, line: bundleLine - seg.startLine + 1 } : { file: '<bundle>', line: bundleLine };
}

async function main() {
  const { code, segments } = buildBundle();
  const eslint = new ESLint({
    cwd: ROOT,
    useEslintrc: true,
    overrideConfig: {
      // Server-side V8 runtime: no DOM, no Node globals — only Apps Script services.
      env: { browser: false, node: false, es2021: true },
      parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
      globals: GAS_GLOBALS,
      rules: {
        'no-undef': 'error',
        // vars:'local' — top-level functions are public google.script.run / trigger entry points.
        'no-unused-vars': ['error', { vars: 'local', args: 'none' }],
        'no-redeclare': 'error'
      }
    }
  });
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, '__gas_bundle__.js'), warnIgnored: false });
  const messages = (result && result.messages) || [];
  let errors = 0;
  let warnings = 0;
  messages.forEach(m => {
    const loc = mapLine(segments, m.line || 1);
    const sev = m.severity === 2 ? 'error' : 'warning';
    if (m.severity === 2) errors++; else warnings++;
    console.log(`  ${loc.file}:${loc.line}:${m.column || 0}  ${sev}  ${m.message}  ${m.ruleId || ''}`);
  });
  console.log(`lint-gs: ${segments.length} .gs files, ${errors} error(s), ${warnings} warning(s)`);
  process.exit(errors ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
