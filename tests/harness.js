/**
 * Offline test harness (`tests/harness.js`): fakes for the Apps Script services + helpers.
 * Mocks SpreadsheetApp/Session/Utilities/CacheService/PropertiesService/GmailApp/ScriptApp and
 * emulates the Materialized_View formulas (FILTER of un-released OPEN rows + top-down VLOOKUP
 * first-CLAIM-wins) on every flush(). Every *.gs file is loaded (glob) into one vm context,
 * mirroring how Apps Script concatenates files into a single global scope.
 *
 * Suites live in tests/suites/*.test.js and register cases with `test(name, fn)`.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const assert = require('assert');
const { listGsFiles } = require('../scripts/demo/templates');

const ROOT = path.join(__dirname, '..');
const TZ = 'America/New_York';

// ---------------------------------------------------------------------------- A1 helpers
function colToNum(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
function parseA1(a1, sheet) {
  // Supports 'A2', 'B:B', '1:1', 'D2:M', 'A2:G10'
  const m = a1.match(/^([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?$/);
  const [, c1, r1, c2, r2] = m;
  const row = r1 ? +r1 : 1;
  const col = c1 ? colToNum(c1) : 1;
  const lastRow = r2 ? +r2 : (a1.includes(':') ? sheet.maxRows : row);
  const lastCol = c2 ? colToNum(c2) : (a1.includes(':') ? (c1 && !c2 && !r2 ? col : sheet.maxCols) : col);
  return [row, col, lastRow - row + 1, lastCol - col + 1];
}

// ---------------------------------------------------------------------------- Fake sheets
class FakeRange {
  constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nr; r++) {
      const line = [];
      for (let c = 0; c < this.nc; c++) line.push(this.sheet.get(this.row + r, this.col + c));
      out.push(line);
    }
    return out;
  }
  setValues(vals) {
    assert.strictEqual(vals.length, this.nr, 'setValues row mismatch');
    vals.forEach((line, r) => { assert.strictEqual(line.length, this.nc, 'setValues col mismatch'); line.forEach((v, c) => this.sheet.set(this.row + r, this.col + c, v)); });
    return this;
  }
  setValue(val) {
    this.sheet.set(this.row, this.col, val);
    return this;
  }
  setFormula(f) { this.sheet.formulas[`${this.row},${this.col}`] = f; return this; }
  getFormula() { return this.sheet.formulas[`${this.row},${this.col}`] || ''; }
  clearContent() { for (let r = 0; r < this.nr; r++) for (let c = 0; c < this.nc; c++) this.sheet.set(this.row + r, this.col + c, ''); return this; }
  setNumberFormat(fmt) { if (this.nr >= this.sheet.maxRows - 1 || this.nr === this.sheet.maxRows) for (let c = 0; c < this.nc; c++) this.sheet.colFormats[this.col + c] = fmt; return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
}

class FakeSheet {
  constructor(ss, name) { Object.assign(this, { ss, name, data: [], formulas: {}, colFormats: {}, hidden: false, maxRows: 1000, maxCols: 26, cfRules: [] }); }
  get(r, c) { return (this.data[r - 1] && this.data[r - 1][c - 1] !== undefined) ? this.data[r - 1][c - 1] : ''; }
  set(r, c, v) {
    while (this.data.length < r) this.data.push([]);
    const line = this.data[r - 1];
    while (line.length < c) line.push('');
    line[c - 1] = this.coerce(c, v);
  }
  coerce(c, v) {
    if (typeof v !== 'string') return v;
    if (v.startsWith("'")) return v.slice(1);                    // apostrophe = force text
    if (v.startsWith('=')) throw new Error('Formula injection reached sheet: ' + v);
    if (this.colFormats[c] !== '@' && /^\d{4}-\d{2}-\d{2}$/.test(v)) { // Sheets auto-converts dates
      const [y, m, d] = v.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, d, 4)); // midnight New York
    }
    if (this.colFormats[c] !== '@' && /^\d+$/.test(v)) return Number(v);
    return v;
  }
  getName() { return this.name; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if (this.data[i].some(v => v !== '' && v != null)) return i + 1;
    return 0;
  }
  getLastColumn() {
    let max = 0;
    this.data.forEach(r => { for (let i = r.length - 1; i >= 0; i--) if (r[i] !== '' && r[i] != null) { max = Math.max(max, i + 1); break; } });
    return max;
  }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  insertColumnsAfter(_, n) { this.maxCols += n; }
  getRange(a, b, c, d) {
    if (typeof a === 'string') return new FakeRange(this, ...parseA1(a, this));
    return new FakeRange(this, a, b, c || 1, d || 1);
  }
  getDataRange() { return new FakeRange(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, ...this.data.map(r => r.length))); }
  appendRow(row) {
    if (this.ss.onAppend) this.ss.onAppend(this, row);
    const r = this.getLastRow() + 1;
    row.forEach((v, i) => this.set(r, i + 1, v));
    this.ss.dirty = true;
  }
  deleteRow(r) {
    if (r >= 1 && r <= this.data.length) this.data.splice(r - 1, 1);
  }
  deleteRows(r, count) {
    const n = Math.max(1, Number(count) || 1);
    if (r >= 1 && r <= this.data.length) this.data.splice(r - 1, n);
  }
  clear() { this.data = []; this.formulas = {}; }
  setFrozenRows() {}
  hideSheet() { this.hidden = true; }
  isSheetHidden() { return this.hidden; }
  getConditionalFormatRules() { return this.cfRules; }
  setConditionalFormatRules(r) { this.cfRules = r; }
}

class FakeSpreadsheet {
  constructor() { this.sheets = []; this.dirty = false; this.editors = ['admin@school.edu']; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new FakeSheet(this, n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets.slice(); }
  deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); }
  setActiveSheet(s) { this.active = s; }
  moveActiveSheet(i) { this.sheets = this.sheets.filter(x => x !== this.active); this.sheets.splice(i - 1, 0, this.active); }
  getSpreadsheetTimeZone() { return TZ; }
  getEditors() { return this.editors.map(e => ({ getEmail: () => e })); }
  getOwner() { return { getEmail: () => 'owner@school.edu' }; }

  /** Emulates the Materialized_View formulas exactly as specified. */
  recompute() {
    const log = this.getSheetByName('Event_Log');
    const view = this.getSheetByName('Materialized_View');
    if (!log || !view) return;
    if (!view.formulas['2,1'] || !view.formulas['2,6']) return; // formulas not injected
    const rows = log.data.slice(1).filter(r => r && r.length);
    const released = new Set(rows.filter(r => r[6] === 'RELEASE').map(r => r[2]));
    const out = rows.filter(r => r[6] === 'OPEN' && !released.has(r[2])).map(r => {
      const claim = rows.find(c => c[6] === 'CLAIM' && c[2] === r[2]); // VLOOKUP: first top-down match
      return [r[1], r[2], r[3], r[4], r[5], claim ? claim[7] : 'OPEN', claim ? claim[8] : 'Unassigned'];
    });
    view.data = [view.data[0] || []].concat(out);
    this.dirty = false;
  }
}

// ---------------------------------------------------------------------------- Globals
const TEST_ANCHOR_MS = new Date('2026-10-14T14:00:00Z').getTime(); // Deterministic Wednesday school day

const MAX_PROP_BYTES = 9216;
const MAX_PROP_TOTAL_BYTES = 512000;
const MAX_CACHE_BYTES = 102400;

function makePropStore(store) {
  return {
    getProperty: k => (String(k) in store ? store[String(k)] : null),
    setProperty: (k, v) => {
      const key = String(k);
      const val = String(v);
      const valBytes = Buffer.byteLength(val, 'utf8');
      if (valBytes > MAX_PROP_BYTES) {
        throw new Error(`Argument too large: property "${key}" exceeds ${MAX_PROP_BYTES} byte limit (${valBytes} bytes).`);
      }
      let total = Buffer.byteLength(key, 'utf8') + valBytes;
      Object.keys(store).forEach(ek => {
        if (ek !== key) total += Buffer.byteLength(ek, 'utf8') + Buffer.byteLength(String(store[ek]), 'utf8');
      });
      if (total > MAX_PROP_TOTAL_BYTES) {
        throw new Error(`Properties storage quota exceeded (${total} > ${MAX_PROP_TOTAL_BYTES} bytes).`);
      }
      store[key] = val;
    },
    deleteProperty: k => { delete store[String(k)]; },
    deleteAllProperties: () => { Object.keys(store).forEach(k => delete store[k]); },
    getKeys: () => Object.keys(store),
    getProperties: () => Object.assign({}, store)
  };
}

function wrapHtmlOutput(html) {
  return {
    _html: String(html || ''),
    getContent() { return this._html; },
    setTitle() { return this; },
    setXFrameOptionsMode() { return this; },
    addMetaTag() { return this; },
    setFaviconUrl() { return this; }
  };
}

function makeEnv(opts) {
  const options = opts || {};
  const ss = new FakeSpreadsheet();
  const env = { ss, user: 'admin@school.edu', tempKey: '', emails: [], triggers: [], cache: {}, props: {}, docProps: {}, flushes: 0, now: null };
  const RealDate = Date;
  const gsFiles = options.gsFiles || listGsFiles(ROOT);

  function buildVmContext() {
    let tickOffset = 0;
    function TestDate(...args) {
      const baseMs = env.now != null ? env.now : TEST_ANCHOR_MS;
      if (!new.target) return new RealDate(baseMs).toString();
      if (args.length === 0) return new RealDate(baseMs + (tickOffset++));
      return new RealDate(...args);
    }
    TestDate.now = () => (env.now != null ? env.now : TEST_ANCHOR_MS) + (tickOffset++);
    TestDate.UTC = RealDate.UTC.bind(RealDate);
    TestDate.parse = RealDate.parse.bind(RealDate);
    TestDate.prototype = RealDate.prototype;

    const context = {
      console: { log() {}, warn() {}, error: console.error },
      Date: TestDate,
      SpreadsheetApp: {
        getActiveSpreadsheet: () => ss,
        flush: () => { env.flushes++; ss.recompute(); },
        getUi: () => { throw new Error('No UI in tests'); },
        newConditionalFormatRule: () => {
          const b = { whenTextEqualTo: () => b, setBackground: () => b, setFontColor: () => b, setRanges: () => b, build: () => ({}) };
          return b;
        }
      },
      Session: { getActiveUser: () => ({ getEmail: () => env.user }), getTemporaryActiveUserKey: () => env.tempKey || '', getScriptTimeZone: () => TZ },
      Utilities: {
        getUuid: () => crypto.randomUUID(),
        DigestAlgorithm: { SHA_256: 'SHA_256', SHA_1: 'SHA_1', MD5: 'MD5' },
        computeDigest: (alg, value) => {
          if (alg !== 'SHA_256' && alg !== 'SHA_1' && alg !== 'MD5') {
            throw new Error('Unsupported DigestAlgorithm in harness: ' + alg);
          }
          const nodeAlg = alg === 'SHA_256' ? 'sha256' : (alg === 'SHA_1' ? 'sha1' : 'md5');
          const buf = Buffer.isBuffer(value)
            ? value
            : (Array.isArray(value) ? Buffer.from(value.map(b => b & 0xff)) : Buffer.from(String(value == null ? '' : value), 'utf8'));
          return Array.from(new Int8Array(crypto.createHash(nodeAlg).update(buf).digest()));
        },
        base64Decode: b64 => Array.from(new Int8Array(Buffer.from(String(b64 || ''), 'base64'))),
        base64DecodeWebSafe: b64 => {
          const clean = String(b64 || '').replace(/-/g, '+').replace(/_/g, '/');
          const pad = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
          return Array.from(new Int8Array(Buffer.from(pad, 'base64')));
        },
        base64Encode: data => {
          const buf = Array.isArray(data) ? Buffer.from(data.map(b => b & 0xff)) : Buffer.from(String(data == null ? '' : data), 'utf8');
          return buf.toString('base64');
        },
        base64EncodeWebSafe: data => {
          const buf = Array.isArray(data) ? Buffer.from(data.map(b => b & 0xff)) : Buffer.from(String(data == null ? '' : data), 'utf8');
          return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        },
        newBlob: bytes => {
          const buf = Buffer.isBuffer(bytes)
            ? bytes
            : (Array.isArray(bytes) ? Buffer.from(bytes.map(b => b & 0xff)) : Buffer.from(String(bytes == null ? '' : bytes), 'utf8'));
          return {
            getBytes: () => Array.from(new Int8Array(buf)),
            getDataAsString: () => buf.toString('utf8')
          };
        },
        formatDate: (d, tz, fmt) => {
          const date = d === undefined ? new TestDate() : d;
          const zone = tz || TZ;
          if (fmt === 'yyyy-MM-dd') {
            return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
          }
          if (fmt === 'yyyy-MM-dd HH:mm:ss') {
            const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
              timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
              hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
            }).formatToParts(date).map(x => [x.type, x.value]));
            return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
          }
          if (fmt === 'h:mm:ss a') {
            const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
              timeZone: zone, hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true
            }).formatToParts(date).map(x => [x.type, x.value]));
            return `${p.hour}:${p.minute}:${p.second} ${p.dayPeriod}`;
          }
          throw new Error('Unsupported Utilities.formatDate format in harness: ' + fmt);
        }
      },
      CacheService: {
        getScriptCache: () => ({
          get: k => (String(k) in env.cache ? env.cache[String(k)] : null),
          put: (k, v) => {
            const key = String(k);
            const val = String(v);
            const valBytes = Buffer.byteLength(val, 'utf8');
            if (valBytes > MAX_CACHE_BYTES) {
              throw new Error(`Argument too large: CacheService value for "${key}" exceeds ${MAX_CACHE_BYTES} byte limit (${valBytes} bytes).`);
            }
            env.cache[key] = val;
          },
          remove: k => { delete env.cache[String(k)]; }
        })
      },
      PropertiesService: {
        getScriptProperties: () => makePropStore(env.props),
        getDocumentProperties: () => makePropStore(env.docProps)
      },
      MailApp: { sendEmail: (to, subject, body, mailOpts) => env.emails.push({ to, subject, body, options: mailOpts || null }) },
      GmailApp: { sendEmail: (to, subject, body, mailOpts) => env.emails.push({ to, subject, body, options: mailOpts || null }) },
      ScriptApp: {
        getProjectTriggers: () => env.triggers.map(h => ({ getHandlerFunction: () => h })),
        newTrigger: h => { const b = { timeBased: () => b, everyDays: () => b, atHour: () => b, nearMinute: () => b, create: () => env.triggers.push(h) }; return b; }
      },
      HtmlService: {
        XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
        createHtmlOutput: html => wrapHtmlOutput(html),
        createHtmlOutputFromFile: name => wrapHtmlOutput(fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8')),
        createTemplateFromFile: name => ({
          evaluate: () => {
            const raw = fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8');
            const rendered = raw.replace(/<\?!=\s*include_?\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*\?>/g, (_, child) => context.include_(child));
            return wrapHtmlOutput(rendered);
          }
        })
      }
    };
    vm.createContext(context);
    gsFiles.forEach(file => {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      vm.runInContext(src, context, { filename: file });
    });
    vm.runInContext('this.__exports = { SHEETS, STATUS, buildAnalytics_, evaluateTeacherForSlot_, RBAC, PERMISSIONS, ROLES };', context);
    env.ctx = context;
    return context;
  }

  buildVmContext();
  env.freshExecution = () => { buildVmContext(); return env; };
  // Round-trip through JSON like google.script.run does (also catches non-serializable returns).
  env.call = (fn, ...args) => {
    const out = env.ctx[fn](...args);
    return out === undefined ? out : JSON.parse(JSON.stringify(out));
  };
  env.as = user => { env.user = user; return env; };
  return env;
}

function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(TEST_ANCHOR_MS));
}
function addDays(d, n) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

function bootstrap() {
  const env = makeEnv();
  env.call('setupWorkbook');
  env.call('insertSampleRoster');
  return env;
}

const D = 'school.edu';
const T = name => `${name}@${D}`;

// ---------------------------------------------------------------------------- Test registry
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

module.exports = {
  ROOT, TZ, D, T, assert, vm,
  FakeRange, FakeSheet, FakeSpreadsheet,
  makeEnv, bootstrap, today, addDays,
  test, tests
};
