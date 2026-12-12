/**
 * School Coverage Portal — System Configuration & Constants (`Config.gs`)
 * @OnlyCurrentDoc
 */

const PORTAL_VERSION = '1.1.0';
const DEFAULT_UPDATE_REPO = 'nblath/school-coverage-portal';

// Spreadsheet Tab Identifiers
const SHEETS = Object.freeze({
  EVENT_LOG: 'Event_Log',
  VIEW: 'Materialized_View',
  ARCHIVE: 'Historical_Archive',
  STATS: 'Stats_View',
  ROSTER: 'Master_Schedule',
  // Backward compatibility aliases
  LOG: 'Event_Log',
  SCHEDULE: 'Master_Schedule'
});

const SLOT_HEADERS = Object.freeze([
  'Date_Str', 'Offer_ID', 'Absent_Teacher', 'Period', 'Location', 'Covering_Email', 'Covering_Name'
]);

const HEADERS = Object.freeze({
  Event_Log: ['Timestamp', 'Date_Str', 'Offer_ID', 'Absent_Teacher', 'Period', 'Location', 'Action', 'Actor_Email', 'Actor_Name'],
  Materialized_View: SLOT_HEADERS,
  Historical_Archive: SLOT_HEADERS,
  Master_Schedule: [
    'Teacher_Email', 'Teacher_Name', 'Department', 'Homeroom',
    'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9',
    'Role', 'Exempt_Start', 'Exempt_Until', 'Exempt_Reason'
  ]
});

const FORMULAS = Object.freeze({
  VIEW_A2:
    '=ARRAYFORMULA(IFERROR(FILTER(Event_Log!B2:F, Event_Log!G2:G = "OPEN", ' +
    'ISNA(MATCH(Event_Log!C2:C, {"__NONE__"; IFERROR(FILTER(Event_Log!C2:C, Event_Log!G2:G = "RELEASE"), "__NONE__")}, 0))), ""))',
  VIEW_F2:
    '=ARRAYFORMULA(IF(B2:B = "", "", {' +
    'IFNA(VLOOKUP(B2:B, {"__NONE__", ""; IFERROR(FILTER({Event_Log!C2:C, Event_Log!H2:H}, Event_Log!G2:G = "CLAIM"), {"__NONE__", ""})}, 2, FALSE), "OPEN"), ' +
    'IFNA(VLOOKUP(B2:B, {"__NONE__", ""; IFERROR(FILTER({Event_Log!C2:C, Event_Log!I2:I}, Event_Log!G2:G = "CLAIM"), {"__NONE__", ""})}, 2, FALSE), "Unassigned")}))',
  STATS_A1:
    '=IFERROR(QUERY({Historical_Archive!A2:G; Materialized_View!A2:G}, ' +
    '"SELECT Col7, Col6, COUNT(Col2) WHERE Col6 IS NOT NULL AND Col6 <> \'\' AND Col6 <> \'OPEN\' ' +
    'GROUP BY Col7, Col6 ORDER BY COUNT(Col2) DESC ' +
    'LABEL Col7 \'Teacher Name\', Col6 \'Email\', COUNT(Col2) \'Total Verified Coverages\'", 0), ' +
    '{"Teacher Name", "Email", "Total Verified Coverages"})'
});

// Event Sourcing Append-Only Action Types
const ACTIONS = Object.freeze({
  OPEN: 'OPEN',
  CLAIM: 'CLAIM',
  ASSIGN: 'ASSIGN',
  RELEASE: 'RELEASE',
  REQUEST_RELEASE: 'REQUEST_RELEASE',
  DENY_RELEASE: 'DENY_RELEASE',
  CANCEL_RELEASE: 'CANCEL_RELEASE',
  EXEMPT: 'EXEMPT',
  UNEXEMPT: 'UNEXEMPT',
  GRANT_ADMIN: 'GRANT_ADMIN',
  REVOKE_ADMIN: 'REVOKE_ADMIN',
  ROSTER_EDIT: 'ROSTER_EDIT',
  ROSTER_DELETE: 'ROSTER_DELETE',
  ROSTER_IMPORT: 'ROSTER_IMPORT',
  ROSTER_RESTORE: 'ROSTER_RESTORE',
  SETTINGS_UPDATE: 'SETTINGS_UPDATE',
  SILENCE_ADVISORY: 'SILENCE_ADVISORY',
  SYSTEM_UPGRADE: 'SYSTEM_UPGRADE',
  SLOT_NOTE: 'SLOT_NOTE'
});

const SCHOOL_YEAR_START_MONTH = 8;
const NIGHTLY_HANDLER = 'midnightArchiveAndReset';

// Status & Conflict Codes
const STATUS = Object.freeze({
  OPEN: 'STATUS_OPEN',
  COVERED: 'STATUS_COVERED',
  AVAILABLE: 'STATUS_AVAILABLE',
  RELEASE_REQUESTED: 'STATUS_RELEASE_REQUESTED',
  DOUBLE_BOOKED: 'STATUS_DOUBLE_BOOKED',
  CONFLICT_BUSY: 'STATUS_CONFLICT_BUSY',
  EXEMPT: 'STATUS_EXEMPT',
  CONFLICT_DUTY: 'STATUS_CONFLICT_DUTY',
  WARNING_LUNCH: 'STATUS_WARNING_LUNCH',
  WARN_2_CLASSES: 'STATUS_WARN_2_CLASSES',
  WARN_3_CLASSES: 'STATUS_WARN_3_CLASSES'
});

const STATUS_PRIORITY = Object.freeze([
  STATUS.CONFLICT_BUSY,
  STATUS.EXEMPT,
  STATUS.CONFLICT_DUTY,
  STATUS.WARN_3_CLASSES,
  STATUS.WARNING_LUNCH,
  STATUS.WARN_2_CLASSES
]);

const WARNING_CODES = Object.freeze([
  STATUS.EXEMPT,
  STATUS.WARN_3_CLASSES,
  STATUS.WARNING_LUNCH,
  STATUS.WARN_2_CLASSES
]);

// Period Definitions
const PERIODS = Object.freeze(['HR', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16']);

// Helpers for period labels and ordering
function normPeriod_(p) {
  if (p === null || p === undefined) return '';
  const s = String(p).trim().toUpperCase();
  if (s === 'HR' || s === 'HOMEROOM' || s === '0') return 'HR';
  if (s === 'ALL' || s === 'RBAC' || s === 'ROSTER' || s === 'SETTINGS' || s === 'SYSTEM') return s;
  const m = s.match(/\d+/);
  return m ? m[0] : s;
}

function periodLabel_(p) {
  const norm = normPeriod_(p);
  if (norm === 'HR') return 'Homeroom';
  if (norm === 'ALL') return 'All Periods';
  if (norm === 'RBAC') return 'Admin Role';
  if (norm === 'ROSTER') return 'Master Schedule';
  if (norm === 'SETTINGS') return 'Settings';
  if (norm === 'SYSTEM') return 'System';
  return norm ? 'Period ' + norm : '';
}

function periodSortVal_(p) {
  const norm = normPeriod_(p);
  if (norm === 'HR') return 0;
  const n = parseInt(norm, 10);
  return isNaN(n) ? 99 : n;
}

function compareSlots_(a, b) {
  if (a.dateStr !== b.dateStr) return a.dateStr.localeCompare(b.dateStr);
  return periodSortVal_(a.period) - periodSortVal_(b.period);
}

// Date helpers
function resolveTimeZone_(tz) {
  if (tz) return tz;
  let ss = null;
  try {
    ss = (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.getActiveSpreadsheet) ? SpreadsheetApp.getActiveSpreadsheet() : null;
  } catch (_e) {
    ss = null;
  }
  return (ss ? (typeof getTimeZone_ === 'function' ? getTimeZone_(ss) : (ss.getSpreadsheetTimeZone ? ss.getSpreadsheetTimeZone() : '')) : '') || 'America/New_York';
}

function todayStr_(tz) {
  return Utilities.formatDate(new Date(), resolveTimeZone_(tz), 'yyyy-MM-dd');
}

function normDateCell_(val, tz, offerId) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, resolveTimeZone_(tz), 'yyyy-MM-dd');
  }
  const s = String(val == null ? '' : val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial >= 30000 && serial <= 80000) {
      return new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
    }
  }
  const m = String(offerId || '').match(/^(\d{4}-\d{2}-\d{2})_/);
  return m ? m[1] : s;
}

function isValidDateStr_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const parts = s.split('-').map(Number);
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return d.getUTCFullYear() === parts[0] && (d.getUTCMonth() + 1) === parts[1] && d.getUTCDate() === parts[2];
}

function formatAssignedLocation_(loc, actorEmail, actorName) {
  const clean = (v, max) => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
  const em = clean(actorEmail, 80).replace(/[[\]|]/g, '');
  const nm = clean(actorName || em, 60).replace(/[[\]|]/g, '') || em;
  const tag = '[ASSIGN_BY:' + em + '|' + nm + ']';
  const rawLoc = clean(loc, 180);
  const maxLocLen = Math.max(0, 180 - tag.length - (rawLoc ? 1 : 0));
  const trimmedLoc = rawLoc.slice(0, maxLocLen).trim();
  return trimmedLoc ? (trimmedLoc + ' ' + tag) : tag;
}

function isWeekendDateStr_(dateStr) {
  if (!isValidDateStr_(dateStr)) return false;
  const day = new Date(dateStr + 'T12:00:00Z').getUTCDay();
  return day === 0 || day === 6;
}

function fmtDate_(isoStr) {
  if (!isoStr || !isValidDateStr_(isoStr)) return isoStr || '';
  const parts = isoStr.split('-');
  const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return days[d.getDay()] + ', ' + months[d.getMonth()] + ' ' + d.getDate();
}

// Security: Prevent CSV / Formula Injection attacks in Google Sheets (including full-width Unicode & control chars)
function sanitizeFormula_(val) {
  if (val === null || val === undefined) return '';
  const raw = String(val);
  const cleaned = raw.replace(/^[\s\x00-\x1f]+|[\s\x00-\x1f]+$/g, '');
  if (!cleaned) return '';
  if (/^[\s\x00-\x1f]*[=+\-@\t\r\n|%\uff1d\uff0b\uff0d\uff20]/.test(raw) ||
      /^[=+\-@\t\r\n|%\uff1d\uff0b\uff0d\uff20]/.test(cleaned)) {
    return "'" + cleaned;
  }
  return cleaned;
}

// Lightweight In-Memory Pub/Sub Revision Broker (CacheService + ScriptProperties)
const BOARD_REVISION_PROP_KEY_ = 'BOARD_REVISION';

function publishBoardRevision_() {
  const rev = String(Date.now()) + '_' + Math.random().toString(36).slice(2, 7);
  try {
    if (typeof CacheService !== 'undefined' && CacheService && typeof CacheService.getScriptCache === 'function') {
      const cache = CacheService.getScriptCache();
      if (cache) cache.put(BOARD_REVISION_PROP_KEY_, rev, 21600);
    }
  } catch (_e) { /* ignore cache error */ }
  try {
    const props = PropertiesService.getScriptProperties();
    if (props) props.setProperty(BOARD_REVISION_PROP_KEY_, rev);
  } catch (_e) { /* ignore props error */ }
  return rev;
}

function getBoardRevision_() {
  try {
    if (typeof CacheService !== 'undefined' && CacheService && typeof CacheService.getScriptCache === 'function') {
      const cache = CacheService.getScriptCache();
      const cached = cache && cache.get(BOARD_REVISION_PROP_KEY_);
      if (cached) return String(cached);
    }
  } catch (_e) { /* ignore */ }
  try {
    const props = PropertiesService.getScriptProperties();
    const stored = props && props.getProperty(BOARD_REVISION_PROP_KEY_);
    if (stored) return String(stored);
  } catch (_e) { /* ignore */ }
  return 'INIT_1';
}

function getBoardRevision() {
  requireUser_();
  return { ok: true, revision: getBoardRevision_() };
}
