/**
 * Local Interactive Demo Server for School Coverage Portal
 *
 * Runs a local HTTP server on port 3000 that serves Index.html with a client-side
 * bridge polyfilling `google.script.run` to local API endpoints backed by the
 * Code.gs Apps Script runtime and in-memory spreadsheet engine.
 *
 * Usage:
 *   node demo-server.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { discoverTemplates, listGsFiles, renderTemplate: renderIncludes } = require('./scripts/demo/templates');

const PORT = process.env.PORT || 3000;
const TZ = 'America/New_York';

// ----------------------------------------------------------------------------
// In-Memory Spreadsheet Engine (same engine as test suite)
// ----------------------------------------------------------------------------
function colToNum(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
function parseA1(a1, sheet) {
  const m = a1.match(/^([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?$/);
  const [, c1, r1, c2, r2] = m;
  const row = r1 ? +r1 : 1;
  const col = c1 ? colToNum(c1) : 1;
  const lastRow = r2 ? +r2 : (a1.includes(':') ? sheet.maxRows : row);
  const lastCol = c2 ? colToNum(c2) : (a1.includes(':') ? (c1 && !c2 && !r2 ? col : sheet.maxCols) : col);
  return [row, col, lastRow - row + 1, lastCol - col + 1];
}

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
    vals.forEach((line, r) => { line.forEach((v, c) => this.sheet.set(this.row + r, this.col + c, v)); });
    return this;
  }
  setFormula(f) { this.sheet.formulas[`${this.row},${this.col}`] = f; return this; }
  getFormula() { return this.sheet.formulas[`${this.row},${this.col}`] || ''; }
  clearContent() { for (let r = 0; r < this.nr; r++) for (let c = 0; c < this.nc; c++) this.sheet.set(this.row + r, this.col + c, ''); return this; }
  setNumberFormat(fmt) { for (let c = 0; c < this.nc; c++) this.sheet.colFormats[this.col + c] = fmt; return this; }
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
    if (v.startsWith("'")) return v.slice(1);
    if (this.colFormats[c] !== '@' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
      const [y, m, d] = v.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, d, 4));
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
    const r = this.getLastRow() + 1;
    row.forEach((v, i) => this.set(r, i + 1, v));
    this.ss.dirty = true;
  }
  deleteRow(r) { if (r >= 1 && r <= this.data.length) this.data.splice(r - 1, 1); }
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

  recompute() {
    const log = this.getSheetByName('Event_Log');
    const view = this.getSheetByName('Materialized_View');
    if (!log || !view) return;
    const rows = log.data.slice(1).filter(r => r && r.length);
    const released = new Set(rows.filter(r => r[6] === 'RELEASE').map(r => r[2]));
    const out = rows.filter(r => r[6] === 'OPEN' && !released.has(r[2])).map(r => {
      const claim = rows.find(c => c[6] === 'CLAIM' && c[2] === r[2]);
      return [r[1], r[2], r[3], r[4], r[5], claim ? claim[7] : 'OPEN', claim ? claim[8] : 'Unassigned'];
    });
    view.data = [view.data[0] || []].concat(out);
    this.dirty = false;
  }
}

// ----------------------------------------------------------------------------
// Apps Script Runtime Environment
// ----------------------------------------------------------------------------
const ss = new FakeSpreadsheet();
let currentUser = 'admin@school.edu';
const outbox = [];

const scriptPropsStore = {};
const cacheStore = {};
const propBag = {
  getProperty: k => (scriptPropsStore[k] !== undefined ? scriptPropsStore[k] : null),
  setProperty: (k, v) => { scriptPropsStore[k] = String(v); },
  deleteProperty: k => { delete scriptPropsStore[k]; }
};

const context = {
  console: { log: console.log, warn: console.warn, error: console.error },
  Date: Date,
  SpreadsheetApp: {
    getActiveSpreadsheet: () => ss,
    flush: () => { ss.recompute(); },
    getUi: () => ({ alert: msg => console.log('[UI ALERT]', msg) }),
    newConditionalFormatRule: () => {
      const b = { whenTextEqualTo: () => b, setBackground: () => b, setFontColor: () => b, setRanges: () => b, build: () => ({}) };
      return b;
    }
  },
  Session: { getActiveUser: () => ({ getEmail: () => currentUser }), getTemporaryActiveUserKey: () => 'LOCAL_DEMO_SESSION', getScriptTimeZone: () => TZ },
  Utilities: {
    getUuid: () => crypto.randomUUID(),
    formatDate: (d, tz, fmt) => {
      const date = d === undefined ? new Date() : d;
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true })
        .formatToParts(date).map(p => [p.type, p.value]));
      if (fmt === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
      return `${parts.hour}:${parts.minute}:${parts.second} ${parts.dayPeriod}`;
    }
  },
  CacheService: { getScriptCache: () => ({
    get: k => (cacheStore[k] !== undefined ? cacheStore[k] : null),
    put: (k, v) => { cacheStore[k] = String(v); },
    remove: k => { delete cacheStore[k]; }
  }) },
  PropertiesService: {
    getScriptProperties: () => propBag,
    getDocumentProperties: () => propBag
  },
  MailApp: {
    sendEmail: (to, subject, body) => {
      outbox.unshift({ to, subject, body, time: new Date().toLocaleTimeString() });
      console.log(`\n📨 [INTERNAL EMAIL SENT] To: ${to} | Subject: ${subject}`);
    }
  },
  GmailApp: {
    sendEmail: (to, subject, body) => {
      outbox.unshift({ to, subject, body, time: new Date().toLocaleTimeString() });
      console.log(`\n📨 [INTERNAL EMAIL SENT] To: ${to} | Subject: ${subject}`);
    },
    getAliases: () => []
  },
  ScriptApp: {
    getProjectTriggers: () => [],
    newTrigger: () => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ nearMinute: () => ({ create: () => {} }) }) }) }) })
  },
  HtmlService: {}
};

vm.createContext(context);
// Apps Script concatenates every .gs file into one global scope; load them all (alphabetical).
const gsFiles = listGsFiles(__dirname);
gsFiles.forEach(file => {
  const codePath = path.join(__dirname, file);
  vm.runInContext(fs.readFileSync(codePath, 'utf8'), context, { filename: file });
});

// Initialize data
context.setupWorkbook();
context.insertSampleRoster();

// Pre-populate demo historical coverages so the stats view and RL recommender look great out of the box!
const arch = ss.getSheetByName('Historical_Archive');
const d = new Date();
const fmtD = n => { const x = new Date(d); x.setDate(x.getDate() - n); return x.toISOString().slice(0, 10); };
const fmtFuture = n => { const x = new Date(d); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const demoPast = [
  [fmtD(1), 'ARCH_1', 'Kayla Washington', '4', 'Biology H - Rm 108', 'jrivera@school.edu', 'Jordan Rivera'],
  [fmtD(1), 'ARCH_2', 'Robert Kowalski', '3', 'Forensics - Rm 110', 'egarcia@school.edu', 'Elena Garcia'],
  [fmtD(2), 'ARCH_3', 'Thomas Brooks', '3', 'US History I H - Rm 222', 'jrivera@school.edu', 'Jordan Rivera'],
  [fmtD(2), 'ARCH_4', 'Alice Doe', '1', 'Biology - Rm 101', 'fnguyen@school.edu', 'Franklin Nguyen'],
  [fmtD(3), 'ARCH_5', 'David Lee', '5', 'World History - Rm 220', 'plindqvist@school.edu', 'Petra Lindqvist'],
  [fmtD(3), 'ARCH_6', 'Nathan Sterling', '6', 'Chemistry - Rm 103', 'lmorales@school.edu', 'Lucia Morales'],
  [fmtD(4), 'ARCH_7', 'Elena Garcia', '3', 'Spanish I - Rm 130', 'tbrooks@school.edu', 'Thomas Brooks'],
  [fmtD(5), 'ARCH_8', 'Hannah Kim', '7', 'Ceramics - Rm 300', 'evance@school.edu', 'Evelyn Vance'],
  [fmtD(6), 'ARCH_9', 'Franklin Nguyen', '6', 'Calculus - Rm 210', 'mchen@school.edu', 'Marcus Chen'],
  [fmtD(7), 'ARCH_10', 'Evelyn Vance', '2', 'Aerospace Eng - Rm 308', 'nsterling@school.edu', 'Nathan Sterling']
];
demoPast.forEach(r => arch.appendRow(r));

// Seed active coverage needs today + tomorrow so the board, upcoming tracker, and alerts widget have rich anonymous data immediately
const todayIso = context.Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
const tomorrowIso = fmtFuture(1);
context.createTeacherAbsenceDay('kwashington@school.edu', todayIso, ['HR', '1', '2', '3', '5'], {}, { acknowledgeWeekend: true });
context.createTeacherAbsenceDay('adoe@school.edu', todayIso, ['1'], {}, { acknowledgeWeekend: true });
context.createTeacherAbsenceDay('rkowalski@school.edu', tomorrowIso, ['1', '3'], {}, { acknowledgeWeekend: true });

// Claim a couple of slots and create a sample pending teacher release request
const initialBoard = context.getDashboardData();
const slotP3 = initialBoard.slots.find(s => s.dateStr === todayIso && s.period === '3' && s.absentTeacher === 'Kayla Washington');
if (slotP3) {
  context.assignCoverageSlot(slotP3.offerId, 'jrivera@school.edu', { acknowledgeWarnings: true });
}
const slotP1 = initialBoard.slots.find(s => s.dateStr === todayIso && s.period === '1' && s.absentTeacher === 'Alice Doe');
if (slotP1) {
  context.assignCoverageSlot(slotP1.offerId, 'egarcia@school.edu', { acknowledgeWarnings: true, override: true });
  currentUser = 'egarcia@school.edu';
  context.requestSlotRelease(slotP1.offerId, 'IEP parent conference scheduled in guidance office during Period 1');
  currentUser = 'admin@school.edu';
}
const slotTom = initialBoard.slots.find(s => s.dateStr === tomorrowIso && s.period === '3');
if (slotTom) {
  context.assignCoverageSlot(slotTom.offerId, 'jrivera@school.edu', { acknowledgeWarnings: true });
}

// ----------------------------------------------------------------------------
// Client-side bridge script to emulate `google.script.run`
// ----------------------------------------------------------------------------
const clientBridge = `
<!-- DEMO ROLE SWITCHER BAR -->
<div class="bg-indigo-950 text-white px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-3 shadow-md border-b border-indigo-900">
  <div class="flex items-center gap-2.5">
    <span class="font-bold tracking-wider uppercase bg-indigo-800 text-indigo-100 px-2.5 py-0.5 rounded text-[10px]">Local Demo Mode</span>
    <span class="text-indigo-200">Oakridge STEM Academy (@school.edu) — Simulated Google Workspace</span>
  </div>
  <div class="flex items-center gap-2.5">
    <label for="demoUserSelect" class="text-indigo-200 font-medium">Switch signed-in user (all 25 staff):</label>
    <select id="demoUserSelect" onchange="switchUser(this.value)" class="h-8 bg-indigo-900 text-white rounded-lg px-2.5 text-xs border border-indigo-700">
      <option value="admin@school.edu">Admin (admin@school.edu) — Full Access</option>
    </select>
  </div>
</div>

<script>
window.syncDemoUserSelect = function(roster) {
  const sel = document.getElementById('demoUserSelect');
  if (!sel || !Array.isArray(roster)) return;
  const prev = sel.value !== undefined ? sel.value : 'admin@school.edu';
  const sorted = roster.slice().sort((a, b) => a.name.localeCompare(b.name));
  sel.innerHTML = '<option value="admin@school.edu">Admin (admin@school.edu) — Full Access</option>' +
    '<option value="">👤 Guest / External Visitor (Not Signed In)</option>' +
    sorted.map(t => {
      const safeEmail = String(t.email || '').replace(/"/g, '&quot;');
      const safeName = String(t.name || '').replace(/</g, '&lt;');
      const safeDept = String(t.department || '').replace(/</g, '&lt;');
      return '<option value="' + safeEmail + '">' + safeName + ' — ' + safeDept + ' (' + safeEmail + ')</option>';
    }).join('');
  if (Array.from(sel.options).some(o => o.value === prev)) sel.value = prev;
};

window.google = {
  script: {
    run: {
      withSuccessHandler(success) {
        return {
          withFailureHandler(failure) {
            return new Proxy({}, {
              get(target, prop) {
                return (...args) => {
                  fetch('/api/call', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fn: prop, args })
                  })
                  .then(r => r.json())
                  .then(res => {
                    if (res.error) (failure || console.error)(new Error(res.error));
                    else (success || console.log)(res.data);
                  })
                  .catch(err => (failure || console.error)(err));
                };
              }
            });
          }
        };
      }
    }
  }
};

function switchUser(email) {
  fetch('/api/user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: email })
  }).then(() => {
    if (typeof viewAsEmail !== 'undefined') viewAsEmail = '';
    refreshBoard();
  });
}
</script>
`;

// Every template reachable from Index.html via include_('X') (recursively) — no hardcoded list.
const ALLOWED_TEMPLATES = new Set(['Index'].concat(discoverTemplates(__dirname, 'Index')));

const ALLOWED_RPC = new Set([
  'getDashboardData', 'createCoverageSlot', 'createTeacherAbsenceDay',
  'claimCoverageSlot', 'assignCoverageSlot', 'swapCoverageSlot', 'updateCoverageSlotDetails', 'getAssignmentCandidates',
  'releaseCoverageSlot', 'requestSlotRelease', 'cancelSlotReleaseRequest',
  'approveSlotRelease', 'denySlotRelease', 'cancelCoverageSlot', 'cancelCoverageNeed',
  'bulkReleaseSlots', 'bulkCancelNeeds', 'autoScheduleCoveragePlan', 'applyAutoSchedulePlan',
  'saveTeacherScheduleRow', 'deleteTeacherScheduleRow', 'previewScheduleImport', 'applyScheduleImport', 'restoreRosterBackup', 'getScheduleImportTemplateCsv',
  'getAdminManagementData', 'addPortalAdmin', 'removePortalAdmin',
  'getStaffAccessData', 'setCoverageExemption', 'clearCoverageExemption',
  'getPortalSettingsData', 'savePortalSettings', 'flushEmailQueueNow',
  'cancelQueuedEmail', 'clearEmailQueue', 'sendTestPortalEmail',
  'getTeacherScheduleForAbsence', 'getMasterScheduleData', 'getStaffAvailabilityByPeriod',
  'getAdminAnalytics', 'getHistoricalCoverage', 'getCoverageExportData',
  'getSystemHealthStatus', 'adminRepairWorkbook', 'adminRunArchiveNow',
  'getActivityLedger', 'setupWorkbook', 'insertSampleRoster', 'midnightArchiveAndReset',
  'silenceOptimizationAdvisory', 'getBoardRevision', 'getBellCycleStatus', 'setBellCycleConfig',
  'requestEmailSignIn', 'verifyEmailSignIn', 'verifyGoogleIdToken', 'signOutPortalSession', 'adminGenerateSignInCode', 'adminResetSignInLockout', 'getAdminUiBundle'
]);

function renderTemplate(filename) {
  return renderIncludes(__dirname, filename, ALLOWED_TEMPLATES);
}

const MAX_BODY_BYTES = 100 * 1024; // 100 KB limit

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('Request payload too large.'));
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch (e) {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

// ----------------------------------------------------------------------------
// HTTP Server
// ----------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];

  if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
    let html = renderTemplate('Index.html');
    // Inject the bridge right after <body...>
    html = html.replace(/<body[^>]*>/i, '$&\n' + clientBridge);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  if (req.method === 'POST' && url === '/api/user') {
    try {
      const payload = await readJsonBody(req);
      currentUser = String(payload.user || '').trim().toLowerCase();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, user: currentUser }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (req.method === 'POST' && url === '/api/call') {
    try {
      const payload = await readJsonBody(req);
      const fnName = String(payload.fn || '');
      const args = Array.isArray(payload.args) ? payload.args : [];
      if (!ALLOWED_RPC.has(fnName) || fnName.endsWith('_') || typeof context[fnName] !== 'function') {
        throw new Error('Disallowed or unknown server function: ' + fnName);
      }
      const result = context[fnName](...args);
      // JSON clone to emulate Apps Script IPC serialization
      const clean = result === undefined ? null : JSON.parse(JSON.stringify(result));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, data: clean }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || String(err) }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

const HOST = process.env.HOST || '127.0.0.1';
server.listen(PORT, HOST, () => {
  console.log('\n========================================================');
  console.log('🚀 School Coverage Portal Demo Server Running!');
  console.log(`👉 Open in your browser: http://${HOST}:${PORT}`);
  console.log('========================================================\n');
  console.log('- Simulated Google Workspace domain: @school.edu');
  console.log('- Role switcher is visible in the top banner');
  console.log('- Press Ctrl+C to stop the server\n');
});
