/**
 * Suite: Workbook bootstrap, input sanitisation, date handling & nightly compaction (`tests/suites/01-workbook.test.js`)
 */
const { test, assert, makeEnv, bootstrap, today, addDays, T } = require('../harness');

test('setupWorkbook is idempotent and builds the 5 tabs', () => {
  const env = makeEnv();
  env.ss.insertSheet('Sheet1');
  env.call('setupWorkbook');
  env.call('setupWorkbook');
  const names = env.ss.getSheets().map(s => s.name);
  assert.deepStrictEqual(names, ['Materialized_View', 'Stats_View', 'Master_Schedule', 'Historical_Archive', 'Event_Log']);
  assert.ok(env.ss.getSheetByName('Event_Log').hidden);
  assert.strictEqual(env.props.AUTO_ARCHIVE_ENABLED, 'true', 'zero-scope daily auto-archive enabled');
  assert.ok(env.ss.getSheetByName('Materialized_View').formulas['2,1'].startsWith('=ARRAYFORMULA(IFERROR(FILTER('));
  assert.ok(env.ss.getSheetByName('Stats_View').formulas['1,1'].startsWith('=IFERROR(QUERY('));
  assert.deepStrictEqual(env.ss.getSheetByName('Event_Log').data[0], ['Timestamp', 'Date_Str', 'Offer_ID', 'Absent_Teacher', 'Period', 'Location', 'Action', 'Actor_Email', 'Actor_Name']);
});

test('formula-like input is neutralised before reaching the sheet', () => {
  const env = bootstrap();
  const r = env.call('createCoverageSlot', '=IMPORTXML("http://x")', '2', '+cmd', today());
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.data.slots[0].absentTeacher, '=IMPORTXML("http://x")');
});

test('dates survive Sheets auto-conversion and 5-digit serial numbers (e.g. 46309) self-heal in-place', () => {
  const env = bootstrap();
  env.ss.getSheetByName('Event_Log').colFormats = {}; // simulate an admin wiping formats
  env.call('createTeacherAbsenceDay', T('adoe'), today(), ['3']);
  // Also inject a raw Google Sheets serial date integer (46309 = 2026-10-14) like Sheets emits when @ format is applied after Date entry
  const log = env.ss.getSheetByName('Event_Log');
  log.appendRow([new Date(), 46309, '2026-10-14_P1_SeanOConnor_71bad9f7', "Sean O'Connor", '1', 'Algebra II - Rm 206', 'OPEN', 'admin@school.edu', 'Admin']);
  const d = env.call('getDashboardData');
  const seanSlot = d.slots.find(s => s.offerId === '2026-10-14_P1_SeanOConnor_71bad9f7');
  assert.ok(seanSlot, 'serial date slot is loaded');
  assert.strictEqual(seanSlot.dateStr, '2026-10-14', '46309 serial integer normalized to 2026-10-14');
  // Verify Event_Log cell was self-healed in-place from 46309 to "2026-10-14"
  const lastRowDateCell = log.data[log.data.length - 1][1];
  assert.strictEqual(lastRowDateCell, '2026-10-14', 'Event_Log serial date self-healed to ISO string');
});

test('nightly archive: archives past days, keeps future events, idempotent', () => {
  const env = bootstrap();
  const yesterday = addDays(today(), -1);
  const tomorrow = addDays(today(), 1);
  // Seed yesterday's events directly (can't post past dates through the API).
  const log = env.ss.getSheetByName('Event_Log');
  log.appendRow([new Date(), yesterday, 'Y1', 'Alice Doe', '1', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']);
  log.appendRow([new Date(), yesterday, 'Y1', 'Alice Doe', '1', 'Rm 101', 'CLAIM', T('egarcia'), 'Elena Garcia']);
  log.appendRow([new Date(), yesterday, 'Y2', 'Alice Doe', '2', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']);
  env.call('createTeacherAbsenceDay', T('bsmith'), tomorrow, ['1'], {}, { acknowledgeWeekend: true });
  env.call('midnightArchiveAndReset');
  env.call('midnightArchiveAndReset');
  const archive = env.ss.getSheetByName('Historical_Archive').data.slice(1);
  assert.strictEqual(archive.length, 2, 'no duplicates on re-run');
  assert.deepStrictEqual(archive[0].slice(5), [T('egarcia'), 'Elena Garcia']);
  assert.deepStrictEqual(archive[1].slice(5), ['OPEN', 'Unassigned']);
  const d = env.call('getDashboardData');
  assert.strictEqual(d.slots.length, 1);
  assert.strictEqual(d.slots[0].dateStr, tomorrow);
  assert.strictEqual(log.getLastRow(), 2, 'log compacted to 1 event + header');
});
