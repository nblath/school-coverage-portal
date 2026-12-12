/**
 * Suite: Ledger, Compaction, Timezone, Auth Boot & Sync Regressions (`tests/suites/12a-reg-ledger.test.js`)
 * Covers BUG-02, 03, 05, 07, 08, 09, 31, 52, 53, 81 (+ BUG-30 skipEmailFlush).
 */
const { test, assert, makeEnv, bootstrap, today, addDays, vm, T } = require('../harness');

test('[BUG-02] appendEventsBatch_ uses atomic appendRow per row so concurrent appends never overwrite', () => {
  const env = bootstrap();
  const t = today();
  const log = env.ss.getSheetByName('Event_Log');
  let appendCalls = 0;
  const origAppend = log.appendRow.bind(log);
  log.appendRow = function (row) {
    appendCalls++;
    return origAppend(row);
  };

  env.ss.onAppend = (sheet, row) => {
    if (sheet.getName() === 'Event_Log' && row[6] === 'OPEN' && String(row[4]) === '1') {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, 'CONC_P2_SLOT', 'Brian Smith', '2', 'Rm 204', 'OPEN', 'admin@school.edu', 'Admin']);
    }
  };

  const revBefore = env.call('getBoardRevision').revision;
  const res = env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', '3']);
  assert.ok(res.ok, res.message);
  assert.strictEqual(appendCalls, 3, 'appendEventsBatch_ invoked appendRow for both batch rows plus concurrent row');

  const openIds = res.data.slots.map(s => s.offerId);
  assert.strictEqual(res.data.slots.length, 3, 'Both batch rows and concurrent row preserved');
  assert.ok(openIds.includes('CONC_P2_SLOT'), 'Concurrent appendRow was not overwritten');
  assert.ok(res.data.slots.some(s => s.period === '1' && s.absentTeacher === 'Alice Doe'));
  assert.ok(res.data.slots.some(s => s.period === '3' && s.absentTeacher === 'Alice Doe'));
  assert.notStrictEqual(env.call('getBoardRevision').revision, revBefore);
});

test('[BUG-03] midnightArchiveAndReset enforces admin RBAC even when authenticated non-admin passes trigger args', () => {
  const env = bootstrap();

  // Authenticated non-admin cannot bypass requireAdmin_ with fake trigger event properties
  env.as(T('egarcia'));
  assert.throws(() => env.call('midnightArchiveAndReset', { triggerUid: 'spoof-uid', authMode: 'FULL' }), /Admin access required/);
  assert.throws(() => env.call('midnightArchiveAndReset', { authMode: 'FULL' }), /Admin access required/);

  // Headless trigger (empty caller) requires trigger event OR AUTO_ARCHIVE_ENABLED === 'true'
  env.as('');
  env.props.AUTO_ARCHIVE_ENABLED = 'false';
  assert.throws(() => env.call('midnightArchiveAndReset'), /Admin access required/);
  assert.ok(/Nightly archive completed/.test(env.call('midnightArchiveAndReset', { triggerUid: 'real-trig' })));

  env.props.AUTO_ARCHIVE_ENABLED = 'true';
  assert.ok(/Nightly archive completed/.test(env.call('midnightArchiveAndReset')));

  // Admin caller succeeds regardless of AUTO_ARCHIVE_ENABLED
  env.as('admin@school.edu');
  env.props.AUTO_ARCHIVE_ENABLED = 'false';
  assert.ok(/Nightly archive completed/.test(env.call('midnightArchiveAndReset')));
});

test('[BUG-05] getDashboardData allows anonymous realUser === "" to boot with guestBoardBlocked and googleSignInNonce under allowedDomains', () => {
  const env = bootstrap();
  env.call('savePortalSettings', {
    allowedDomains: 'school.edu',
    externalSignInMode: 'ALLOW_ALL',
    allowGuestBoardView: true
  });

  env.as('');
  env.tempKey = 'tk-anon-acl';
  const anon = env.call('getDashboardData');
  assert.strictEqual(anon.currentUser, '');
  assert.strictEqual(anon.guestBoardBlocked, true);
  assert.strictEqual(anon.slots.length, 0);
  assert.ok(anon.googleSignInNonce && anon.googleSignInNonce.length >= 16, 'Nonce provided for guest sign-in');

  // Non-empty caller from disallowed domain is still denied
  env.as('outsider@gmail.com');
  assert.throws(() => env.call('getDashboardData'), /Access denied/);
});

test('[BUG-07] ensureNightlyTrigger_ preserves LAST_AUTO_ARCHIVE_DATE so schema migration does not suppress pending compaction', () => {
  const env = bootstrap();
  const yesterday = addDays(today(), -1);
  const log = env.ss.getSheetByName('Event_Log');
  log.appendRow([new Date(), yesterday, 'MIG_PAST_1', 'Alice Doe', '1', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']);
  env.ss.recompute();

  env.props.LAST_AUTO_ARCHIVE_DATE = yesterday;
  env.props.INSTALLED_SCHEMA_VERSION = '0.9.0';
  env.freshExecution();

  const dash = env.call('getDashboardData');
  assert.strictEqual(dash.slots.length, 0, 'Past slot compacted on same request after ensureSchemaVersion_');
  const arch = env.ss.getSheetByName('Historical_Archive').data.slice(1);
  assert.strictEqual(arch.length, 1);
  assert.strictEqual(arch[0][1], 'MIG_PAST_1');
  assert.strictEqual(env.props.LAST_AUTO_ARCHIVE_DATE, today());

  // When LAST_AUTO_ARCHIVE_DATE is unset, ensureNightlyTrigger_ initializes it to today
  delete env.props.LAST_AUTO_ARCHIVE_DATE;
  env.ctx.ensureNightlyTrigger_();
  assert.strictEqual(env.props.LAST_AUTO_ARCHIVE_DATE, today());
});

test('[BUG-08] syncSlotsAndLogState_ falls back to foldedSlots without blanking intact formulas, and clears spill blockers when broken', () => {
  const env = bootstrap();
  env.call('createCoverageSlot', 'Alice Doe', '1', 'Biology - Rm 101', today());
  const view = env.ss.getSheetByName('Materialized_View');

  // Part A: Simulate stale Materialized_View cache while formulas A2/F2 are still intact
  view.data = [view.data[0]];
  let clearCalls = 0;
  let formulaWrites = 0;
  const origGetRange = view.getRange.bind(view);
  view.getRange = function (...args) {
    const r = origGetRange(...args);
    const origClear = r.clearContent.bind(r);
    const origSetF = r.setFormula.bind(r);
    r.clearContent = function () { clearCalls++; return origClear(); };
    r.setFormula = function (f) { formulaWrites++; return origSetF(f); };
    return r;
  };

  const dash = env.call('getDashboardData');
  assert.strictEqual(dash.slots.length, 1, 'Recovered live slot from Event_Log in memory');
  assert.strictEqual(clearCalls, 0, 'Did not clear intact Materialized_View');
  assert.strictEqual(formulaWrites, 0, 'Did not rewrite intact formulas');

  // Part B: Simulate #REF! spill blocker in A2/B5 + corrupted formula
  view.set(2, 1, '#REF!');
  view.set(5, 2, 'USER_TYPED_BLOCKER');
  view.formulas['2,1'] = '=BROKEN_FORMULA()';
  const dashRepaired = env.call('getDashboardData');
  assert.strictEqual(dashRepaired.slots.length, 1);
  assert.ok(clearCalls > 0 && formulaWrites >= 2, 'Cleared spill blocker range and restored A2/F2 formulas');
  assert.strictEqual(view.get(5, 2), '', 'Spill blocker in rows 2..maxRows cleared');
  const formulas = vm.runInContext('FORMULAS', env.ctx);
  assert.strictEqual(view.formulas['2,1'], formulas.VIEW_A2);
  assert.strictEqual(view.formulas['2,6'], formulas.VIEW_F2);
});

test('[BUG-09] todayStr_ and normDateCell_ use active spreadsheet timezone and never poison _memoTimeZone_ when ss is null', () => {
  const env = makeEnv();
  // 2026-10-15T05:00:00Z is 2026-10-15 01:00 in America/New_York (EDT) vs 2026-10-14 22:00 in America/Los_Angeles (PDT)
  env.now = new Date('2026-10-15T05:00:00Z').getTime();
  env.ss.getSpreadsheetTimeZone = () => 'America/Los_Angeles';

  // Simulate null spreadsheet first; must not poison _memoTimeZone_ with America/New_York
  const origGetActive = env.ctx.SpreadsheetApp.getActiveSpreadsheet;
  env.ctx.SpreadsheetApp.getActiveSpreadsheet = () => null;
  assert.strictEqual(env.ctx.getTimeZone_(null), 'America/New_York');
  assert.strictEqual(env.ctx.resolveTimeZone_(), 'America/New_York');
  assert.strictEqual(vm.runInContext('_memoTimeZone_', env.ctx), null, '_memoTimeZone_ not poisoned when ss is null');

  // Restore active LA spreadsheet and omit tz
  env.ctx.SpreadsheetApp.getActiveSpreadsheet = origGetActive;
  assert.strictEqual(env.ctx.todayStr_(), '2026-10-14', 'todayStr_() honors active spreadsheet LA timezone');
  assert.strictEqual(env.ctx.normDateCell_(new Date('2026-10-15T05:00:00Z')), '2026-10-14', 'normDateCell_() honors active spreadsheet LA timezone');
});

test('[BUG-31][BUG-81] compaction honors CacheService lease, prunes SYSTEM_UPGRADE, and survives row-shift & tail appends', () => {
  const env = bootstrap();
  const yest = addDays(today(), -1);
  const tom = addDays(today(), 1);
  const log = env.ss.getSheetByName('Event_Log');
  log.appendRow([new Date(), yest, 'PAST_LEASE_1', 'Alice Doe', '1', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']);
  log.appendRow([new Date(), yest, 'UPG_OLD', 'Portal v0.9', 'SYSTEM', 'Old upgrade', 'SYSTEM_UPGRADE', 'admin@school.edu', 'Admin']);
  log.appendRow([new Date(), today(), 'UPG_TODAY', 'Portal v1.0', 'SYSTEM', 'Current upgrade', 'SYSTEM_UPGRADE', 'admin@school.edu', 'Admin']);
  env.ss.recompute();

  // 1. Active CacheService lease blocks compaction AND prevents marking LAST_AUTO_ARCHIVE_DATE = today
  env.props.LAST_AUTO_ARCHIVE_DATE = yest;
  env.cache.ARCHIVE_COMPACTION_LEASE_V1 = 'active-worker-token';
  env.freshExecution();
  assert.ok(/^SKIPPED_LEASE/.test(env.ctx.runMidnightArchiveInternal_()));
  env.call('getDashboardData');
  assert.strictEqual(env.props.LAST_AUTO_ARCHIVE_DATE, yest, 'Skipped lease must not suppress next compaction');
  assert.strictEqual(env.ss.getSheetByName('Historical_Archive').getLastRow(), 1);

  // Release lease -> compaction runs, archives PAST_LEASE_1, prunes past SYSTEM_UPGRADE, preserves today SYSTEM_UPGRADE
  delete env.cache.ARCHIVE_COMPACTION_LEASE_V1;
  env.freshExecution();
  env.call('getDashboardData');
  assert.strictEqual(env.props.LAST_AUTO_ARCHIVE_DATE, today());
  assert.strictEqual(env.ss.getSheetByName('Historical_Archive').data.slice(1).length, 1);
  const remainingIds = log.data.slice(1).map(r => r[2]);
  assert.ok(!remainingIds.includes('UPG_OLD'), '[BUG-81] past SYSTEM_UPGRADE pruned');
  assert.ok(remainingIds.includes('UPG_TODAY'), '[BUG-81] today SYSTEM_UPGRADE preserved');

  // 2. Concurrent row-shift + tail append + duplicate archive protection during runMidnightArchiveInternal_
  log.appendRow([new Date(), yest, 'Y_PRE', 'Alice Doe', '1', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']);
  log.appendRow([new Date(), yest, 'Y_PRE', 'Alice Doe', '1', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']); // dup OPEN
  log.appendRow([new Date(), tom, 'T_MID', 'Brian Smith', '2', 'Rm 204', 'OPEN', 'admin@school.edu', 'Admin']);
  log.appendRow([new Date(), yest, 'Y_RUN1', 'Alice Doe', '3', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']);
  log.appendRow([new Date(), yest, 'Y_RUN2', 'Alice Doe', '4', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']);
  env.ss.recompute();

  // When verifyRunSliceMatches_ inspects the Y_RUN1..Y_RUN2 slice, simulate another worker deleting Y_PRE (shifting rows up)
  // AND appending T_TAIL at the tail.
  let injectedShift = false;
  const origLogGetRange = log.getRange.bind(log);
  log.getRange = function (r, c, nr, nc) {
    if (!injectedShift && typeof r === 'number' && nr === 2 && nc === 9 && r >= 5) {
      injectedShift = true;
      log.deleteRows(3, 2); // removes Y_PRE rows -> shifts T_MID, Y_RUN1, Y_RUN2 up
      log.appendRow([new Date(), tom, 'T_TAIL', 'Clara Jones', '5', 'Rm 112', 'OPEN', 'admin@school.edu', 'Admin']);
    }
    return origLogGetRange(r, c, nr, nc);
  };
  env.call('midnightArchiveAndReset');
  log.getRange = origLogGetRange;

  const archOfferIds = env.ss.getSheetByName('Historical_Archive').data.slice(1).map(r => r[1]);
  assert.strictEqual(archOfferIds.filter(id => id === 'Y_PRE').length, 1, 'Duplicate OPEN rows archived at most once');
  const postShiftIds = log.data.slice(1).map(r => r[2]);
  assert.ok(postShiftIds.includes('T_MID'), 'Non-prunable mid row survived concurrent shift');
  assert.ok(postShiftIds.includes('T_TAIL'), 'Concurrent tail append survived compaction');
  assert.ok(!postShiftIds.includes('Y_RUN1') && !postShiftIds.includes('Y_RUN2'), 'Shifted past rows safely pruned');

  // 3. Fallback rewrite path (no deleteRows/deleteRow) preserves concurrent tail appends
  log.appendRow([new Date(), yest, 'Y_FB', 'Alice Doe', '6', 'Rm 101', 'OPEN', 'admin@school.edu', 'Admin']);
  env.ss.recompute();
  const origDelRows = log.deleteRows;
  const origDelRow = log.deleteRow;
  log.deleteRows = undefined;
  log.deleteRow = undefined;
  let injectedTail = false;
  const origArchAppend = env.ss.getSheetByName('Historical_Archive').appendRow.bind(env.ss.getSheetByName('Historical_Archive'));
  env.ss.getSheetByName('Historical_Archive').appendRow = function (row) {
    origArchAppend(row);
    if (!injectedTail) {
      injectedTail = true;
      log.appendRow([new Date(), tom, 'T_FALLBACK_TAIL', 'David Lee', '7', 'Rm 220', 'OPEN', 'admin@school.edu', 'Admin']);
    }
  };
  env.call('midnightArchiveAndReset');
  log.deleteRows = origDelRows;
  log.deleteRow = origDelRow;
  const fbIds = log.data.slice(1).map(r => r[2]);
  assert.ok(fbIds.includes('T_FALLBACK_TAIL'), 'Fallback rewrite preserved concurrent tail append');
  assert.ok(!fbIds.includes('Y_FB'), 'Fallback rewrite compacted past Y_FB row');
});

test('[BUG-52][BUG-53][BUG-30] Stats_View IFERROR wrapper, HistoricalCoverage offerId dedupe, and skipEmailFlush', () => {
  const env = bootstrap();
  const yest = addDays(today(), -1);
  const statsFormula = env.ss.getSheetByName('Stats_View').formulas['1,1'];
  assert.ok(statsFormula.startsWith('=IFERROR(QUERY('), 'Stats_View uses IFERROR wrapper');
  assert.ok(statsFormula.includes('{"Teacher Name", "Email", "Total Verified Coverages"})'));

  // BUG-53: duplicate offerId in Historical_Archive is deduplicated by getHistoricalCoverage
  const arch = env.ss.getSheetByName('Historical_Archive');
  arch.appendRow([yest, 'HIST_DUP_1', 'Alice Doe', '1', 'Rm 101', T('egarcia'), 'Elena Garcia']);
  arch.appendRow([yest, 'HIST_DUP_1', 'Alice Doe', '1', 'Rm 101', T('egarcia'), 'Elena Garcia']);
  arch.appendRow([yest, 'HIST_UNIQ_2', 'Brian Smith', '2', 'Rm 204', 'OPEN', 'Unassigned']);
  const hist = env.call('getHistoricalCoverage', yest);
  assert.strictEqual(hist.slots.length, 2, 'Duplicate offerId deduplicated in getHistoricalCoverage');

  // BUG-30 contract: loadContext_(user, { skipEmailFlush: true }) + buildDashboard_ does not flush due emails
  env.call('savePortalSettings', { emailMode: 'DELAYED_QUEUE', emailDelayMinutes: 1 });
  env.call('sendTestPortalEmail', T('egarcia'));
  env.now = new Date('2026-10-14T14:00:00Z').getTime() + 120000;
  const skippedCtx = env.ctx.loadContext_('admin@school.edu', { skipEmailFlush: true });
  env.ctx.buildDashboard_(skippedCtx);
  assert.strictEqual(env.emails.length, 0, 'skipEmailFlush prevented premature queue flush');
  env.call('getDashboardData');
  assert.strictEqual(env.emails.length, 1, 'Normal loadContext_ flushes due email');
});
