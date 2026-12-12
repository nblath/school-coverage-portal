/**
 * School Coverage Portal — Web App Entry, Template Includes & Workbook Bootstrap (`Code.gs`)
 *
 * doGet/include_ serve the HtmlService SPA; setupWorkbook() idempotently builds the 5 tabs,
 * formulas, formats and nightly trigger. Domain logic lives in the sibling modules.
 * @OnlyCurrentDoc
 */

/**
 * Serves the Single Page Application UI.
 * Standard Apps Script include() pattern is used to assemble modular components.
 */
function doGet() {
  const isNonAdminCaller = typeof isAdmin_ === 'function' && typeof currentUserEmail_ === 'function' && !isAdmin_(currentUserEmail_());
  const bundled = globalThis.BUNDLED_INDEX_HTML_;
  const out = (typeof bundled === 'string' && bundled)
    ? HtmlService.createHtmlOutput(isNonAdminCaller ? stripAdminMarkupForNonAdmin_(bundled) : bundled)
    : HtmlService.createTemplateFromFile('Index').evaluate();
  out.setTitle('School Coverage Portal')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  if (typeof out.setFaviconUrl === 'function') {
    out.setFaviconUrl('https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f3eb.png');
  }
  return out;
}

// Every include_('X') in Index.html must be listed here (enforced by scripts/check-structure.js
// and tests/suites/structure.test.js); each entry must exist as X.html.
const ALLOWED_INCLUDES_ = Object.freeze([
  // <head> styles
  'Css', 'ThemeCss',
  // Layout & tab views
  'Header', 'Nav', 'BoardView', 'ScheduleView', 'AnalyticsView', 'LedgerView', 'PermissionsView', 'SettingsView',
  // Modals
  'AssignModal', 'EmailModal', 'HealthModal', 'AutoScheduleModal', 'TeacherEditModal', 'ImportScheduleModal', 'ModalGeneric',
  // Client scripts (dependency order: RbacClient, ClientCore first ... ClientInit last)
  'RbacClient', 'ClientCore', 'ClientTheme', 'ClientBoard', 'ClientBoardWidgets', 'ClientActions', 'ClientAssign',
  'ClientAutoSchedule', 'ClientAbsence', 'ClientSchedule', 'ClientRosterEditor', 'ClientAnalytics', 'ClientLedger',
  'ClientAdmin', 'ClientPrint', 'ClientPermissions', 'ClientSettings', 'ClientInit'
]);

const ADMIN_ONLY_INCLUDES_ = Object.freeze([
  'AnalyticsView', 'LedgerView', 'PermissionsView', 'SettingsView',
  'AssignModal', 'EmailModal', 'HealthModal', 'AutoScheduleModal',
  'TeacherEditModal', 'ImportScheduleModal',
  'ClientAssign', 'ClientAutoSchedule', 'ClientRosterEditor',
  'ClientAnalytics', 'ClientLedger', 'ClientPermissions', 'ClientSettings'
]);

function stripAdminMarkupForNonAdmin_(html) {
  return String(html || '')
    .replace(/<!--\s*ADMIN_MODULE_START\s*-->[\s\S]*?<!--\s*ADMIN_MODULE_END\s*-->/g, '')
    .replace(/<!--\s*ADMIN_ONLY_START\s*-->[\s\S]*?<!--\s*ADMIN_ONLY_END\s*-->/g, '');
}

function getFullUnstrippedPortalHtml_() {
  const bundled = globalThis.BUNDLED_INDEX_HTML_;
  if (typeof bundled === 'string' && bundled) return bundled;
  if (typeof HtmlService !== 'undefined' && typeof HtmlService.createTemplateFromFile === 'function') {
    return HtmlService.createTemplateFromFile('Index').evaluate().getContent();
  }
  const indexRaw = HtmlService.createHtmlOutputFromFile('Index').getContent();
  return indexRaw.replace(/<\?!=\s*include_\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*\?>/g, function(_m, name) {
    return include_(name);
  });
}

function getAdminUiBundle() {
  requireAdmin_();
  return { ok: true, adminHtml: getFullUnstrippedPortalHtml_() };
}

/**
 * Private template include helper for modular HTML components.
 */
function include_(filename) {
  const safeName = String(filename || '').trim();
  if (ALLOWED_INCLUDES_.indexOf(safeName) === -1) {
    throw new Error('Disallowed template include: ' + safeName);
  }
  const isNonAdminCaller = typeof isAdmin_ === 'function' && typeof currentUserEmail_ === 'function' && !isAdmin_(currentUserEmail_());
  const isAdminModule = ADMIN_ONLY_INCLUDES_.indexOf(safeName) !== -1;
  if (isNonAdminCaller && isAdminModule) {
    return '';
  }
  const content = HtmlService.createHtmlOutputFromFile(safeName).getContent();
  if (isNonAdminCaller) return stripAdminMarkupForNonAdmin_(content);
  return isAdminModule ? ('<!-- ADMIN_MODULE_START -->\n' + content + '\n<!-- ADMIN_MODULE_END -->') : content;
}

/**
 * Spreadsheet custom menu
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Coverage Admin')
    .addItem('Initialize Workbook', 'setupWorkbook')
    .addItem('Run Nightly Archive Now', NIGHTLY_HANDLER)
    .addSeparator()
    .addItem('Insert Sample Roster (demo)', 'insertSampleRoster')
    .addToUi();
}

/**
 * Simple trigger: bumps the live board revision token whenever a cell in the spreadsheet is edited directly.
 */
function onEdit() {
  if (typeof publishBoardRevision_ === 'function') publishBoardRevision_();
}

function getRangeFormulaSafe_(range) {
  try {
    if (range && typeof range.getFormula === 'function') {
      return String(range.getFormula() || '').trim();
    }
  } catch (_e) {
    // Fallback if getFormula is unavailable
  }
  return '';
}

function hasFormulaErrorSafe_(range) {
  try {
    const val = String((range && range.getValues && range.getValues()[0] && range.getValues()[0][0]) || '').trim();
    return val.indexOf('#REF!') === 0 || val.indexOf('#ERROR!') === 0 || val.indexOf('#NAME?') === 0 || val.indexOf('#VALUE!') === 0;
  } catch (_e) {
    return false;
  }
}

/**
 * Creates/repairs the 5 tabs, headers, formulas, formats, and the nightly trigger.
 * Strictly non-destructive: never clears Event_Log, Historical_Archive, or Master_Schedule data rows,
 * and avoids blanking Materialized_View or Stats_View when their live formulas are already intact.
 * Guarded by requireAdmin_().
 */
function setupWorkbook() {
  requireAdmin_();
  if (typeof _memoLastAutoArchive_ !== 'undefined') _memoLastAutoArchive_ = null;
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const view = ensureSheet_(ss, SHEETS.VIEW, HEADERS.Materialized_View);
  const stats = ensureSheet_(ss, SHEETS.STATS, null);
  const schedule = ensureSheet_(ss, SHEETS.ROSTER, HEADERS.Master_Schedule);
  const archive = ensureSheet_(ss, SHEETS.ARCHIVE, HEADERS.Historical_Archive);
  const log = ensureSheet_(ss, SHEETS.EVENT_LOG, HEADERS.Event_Log);

  // Format Materialized_View A:A as yyyy-mm-dd and Event_Log/Archive date & period columns as '@' (and self-heal any 46309 serial dates)
  view.getRange('A:A').setNumberFormat('yyyy-mm-dd');
  view.getRange('D:D').setNumberFormat('@');
  log.getRange('A:A').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  log.getRange('B:B').setNumberFormat('@');
  log.getRange('E:E').setNumberFormat('@');
  archive.getRange('A:A').setNumberFormat('@');
  archive.getRange('D:D').setNumberFormat('@');
  schedule.getRange('O:P').setNumberFormat('@');

  const tz = getTimeZone_(ss);
  if (typeof repairDateColInSheet_ === 'function') {
    repairDateColInSheet_(log, 2, 3, tz);
    repairDateColInSheet_(archive, 1, 2, tz);
  }

  // Materialized_View is 100% computed from Event_Log: only clear & re-inject if missing or errored
  const a2Range = view.getRange('A2');
  const f2Range = view.getRange('F2');
  const viewFormulasIntact =
    getRangeFormulaSafe_(a2Range) === FORMULAS.VIEW_A2 &&
    getRangeFormulaSafe_(f2Range) === FORMULAS.VIEW_F2 &&
    !hasFormulaErrorSafe_(a2Range) &&
    !hasFormulaErrorSafe_(f2Range);

  if (!viewFormulasIntact) {
    if (view.getMaxRows() > 1) {
      view.getRange(2, 1, view.getMaxRows() - 1, SLOT_HEADERS.length).clearContent();
    }
    a2Range.setFormula(FORMULAS.VIEW_A2);
    f2Range.setFormula(FORMULAS.VIEW_F2);
  }

  const statsA1Range = stats.getRange('A1');
  const statsFormulaIntact =
    getRangeFormulaSafe_(statsA1Range) === FORMULAS.STATS_A1 &&
    !hasFormulaErrorSafe_(statsA1Range);

  if (!statsFormulaIntact) {
    stats.clear();
    statsA1Range.setFormula(FORMULAS.STATS_A1);
  }
  stats.getRange('1:1').setFontWeight('bold');
  stats.setFrozenRows(1);

  applyScheduleFormatting_(schedule);

  // Remove default empty "Sheet1" only if completely empty
  const ours = [SHEETS.VIEW, SHEETS.STATS, SHEETS.ROSTER, SHEETS.ARCHIVE, SHEETS.EVENT_LOG];
  ss.getSheets().forEach(sh => {
    if (ours.indexOf(sh.getName()) === -1 && /^(Sheet|Hoja|Feuille|Tabelle)\s?1$/.test(sh.getName()) && sh.getLastRow() === 0) {
      ss.deleteSheet(sh);
    }
  });

  // Tab order
  [SHEETS.VIEW, SHEETS.STATS, SHEETS.ROSTER, SHEETS.ARCHIVE, SHEETS.EVENT_LOG].forEach((name, i) => {
    const sh = ss.getSheetByName(name);
    ss.setActiveSheet(sh);
    ss.moveActiveSheet(i + 1);
  });
  ss.setActiveSheet(view);

  if (!log.isSheetHidden()) log.hideSheet();

  bootstrapAdmins_(ss);
  const triggerCreated = ensureNightlyTrigger_();
  SpreadsheetApp.flush();
  try {
    const props = PropertiesService.getScriptProperties();
    if (props) props.setProperty('INSTALLED_SCHEMA_VERSION', PORTAL_VERSION);
  } catch (_e) {
    // ignore
  }

  const preservedEvents = Math.max(0, log.getLastRow() - 1);
  const preservedArchive = Math.max(0, archive.getLastRow() - 1);
  const preservedTeachers = Math.max(0, schedule.getLastRow() - 1);

  const msg = 'Workbook verified (non-destructive): 5 tabs ready, formulas intact, Event_Log hidden. ' +
    'Preserved ' + preservedTeachers + ' teacher(s), ' + preservedEvents + ' active event(s), and ' + preservedArchive + ' archived slot(s). ' +
    (triggerCreated ? 'Nightly archive trigger created (runs ~12–1 AM).' : 'Nightly archive trigger already present.') +
    (schedule.getLastRow() < 2 ? '\n\nNext: fill in Master_Schedule (or use Coverage Admin > Insert Sample Roster).' : '');
  notify_(msg);
  return msg;
}

function ensureSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (headers && headers.length) {
    if (sheet.getMaxColumns() < headers.length) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), headers.length - sheet.getMaxColumns());
    }
    // Only inspect and repair Row 1 headers; never touch data rows 2..N
    const headerRange = sheet.getRange(1, 1, 1, headers.length);
    const current = headerRange.getValues()[0].map(v => String(v).trim());
    if (current.join('|') !== headers.join('|')) headerRange.setValues([headers]);
    headerRange.setFontWeight('bold').setBackground('#f1f5f9');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function ensureNightlyTrigger_() {
  try {
    const props = PropertiesService.getScriptProperties();
    if (props) {
      const already = props.getProperty('AUTO_ARCHIVE_ENABLED') === 'true';
      props.setProperty('AUTO_ARCHIVE_ENABLED', 'true');
      if (!props.getProperty('LAST_AUTO_ARCHIVE_DATE')) {
        props.setProperty('LAST_AUTO_ARCHIVE_DATE', todayStr_(getTimeZone_(SpreadsheetApp.getActiveSpreadsheet())));
      }
      return !already;
    }
  } catch (_e) {
    // ignore
  }
  return false;
}

function applyScheduleFormatting_(sheet) {
  if (sheet.getConditionalFormatRules().length > 0) return;
  const range = sheet.getRange('D2:M');
  const rule = (text, bg, fg) => SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo(text).setBackground(bg).setFontColor(fg).setRanges([range]).build();
  sheet.setConditionalFormatRules([
    rule('PREP', '#d1fae5', '#065f46'),
    rule('LUNCH', '#ede9fe', '#5b21b6'),
    rule('DUTY_CAF', '#fed7aa', '#991b1b'),
    rule('DUTY_HALL', '#fed7aa', '#991b1b'),
    rule('DUTY_OFFICE', '#e2e8f0', '#334155')
  ]);
}

function notify_(msg) {
  try {
    SpreadsheetApp.getUi().alert(msg);
  } catch (e) {
    console.log(msg);
  }
}

// Backward compatibility alias
function getUserEmail_() {
  return currentUserEmail_();
}

function getInstalledSchemaVersion_() {
  try {
    const props = PropertiesService.getScriptProperties();
    return (props && props.getProperty('INSTALLED_SCHEMA_VERSION')) || '';
  } catch (_e) {
    return '';
  }
}

function ensureSchemaVersion_(ss, user) {
  try {
    const props = PropertiesService.getScriptProperties();
    if (!props) return null;
    const prev = props.getProperty('INSTALLED_SCHEMA_VERSION') || '';
    // Only auto-migrate when the 5 core tabs already exist (i.e. already initialized workbook)
    const view = ss.getSheetByName(SHEETS.VIEW);
    const log = ss.getSheetByName(SHEETS.EVENT_LOG);
    if (!view || !log) return prev;
    const formulasCurrent =
      getRangeFormulaSafe_(view.getRange('A2')) === FORMULAS.VIEW_A2 &&
      getRangeFormulaSafe_(view.getRange('F2')) === FORMULAS.VIEW_F2 &&
      !hasFormulaErrorSafe_(view.getRange('A2')) &&
      !hasFormulaErrorSafe_(view.getRange('F2'));
    if (prev === PORTAL_VERSION && formulasCurrent) return prev;
    if (isAdmin_(user)) {
      setupWorkbook();
      if (prev && prev !== PORTAL_VERSION) {
        const tz = getTimeZone_(ss);
        log.appendRow(sanitizeRow_([
          new Date(),
          todayStr_(tz),
          'UPGRADE_' + PORTAL_VERSION.replace(/[^0-9a-zA-Z]/g, '_'),
          'Portal v' + PORTAL_VERSION,
          'SYSTEM',
          'Auto-migrated workbook schema & formulas from v' + prev + ' to v' + PORTAL_VERSION,
          ACTIONS.SYSTEM_UPGRADE,
          user || 'system',
          user || 'System Auto-Migrator'
        ]));
      }
      props.setProperty('INSTALLED_SCHEMA_VERSION', PORTAL_VERSION);
    }
    return PORTAL_VERSION;
  } catch (_e) {
    return PORTAL_VERSION;
  }
}
