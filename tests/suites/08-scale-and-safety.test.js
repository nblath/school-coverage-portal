/**
 * Suite: 10-Month Scale Performance & Careless-Admin / Re-Bootstrapping Safeguards (`tests/suites/08-scale-and-safety.test.js`)
 */
const { test, assert, bootstrap, today, addDays, T } = require('../harness');

test('10-month scale simulation (2,000 archived slots across 180 school days) + CacheService RL summary', () => {
  const env = bootstrap();
  const t = today();
  const arch = env.ss.getSheetByName('Historical_Archive');

  const sampleTeachers = [
    ['egarcia', 'Elena Garcia', 'Rm 130'],
    ['dlee', 'David Lee', 'Rm 220'],
    ['fnguyen', 'Franklin Nguyen', 'Rm 210'],
    ['cjones', 'Clara Jones', 'Rm 112'],
    ['mchen', 'Marcus Chen', 'Rm 202'],
    ['hkim', 'Hannah Kim', 'Rm 300'],
    ['gpatel', 'Grace Patel', 'Rm 105'],
    ['jrivera', 'Jordan Rivera', 'Rm 215'],
    ['soconnor', "Sean O'Connor", 'Rm 206'],
    ['kwashington', 'Kayla Washington', 'Rm 108']
  ];

  // Seed 2,000 historical slots across 180 school days (~10 months)
  const bulkRows = [];
  for (let i = 0; i < 2000; i++) {
    const dayOffset = -1 - (i % 180);
    const dStr = addDays(t, dayOffset);
    const period = String((i % 9) + 1);
    const cover = sampleTeachers[i % sampleTeachers.length];
    bulkRows.push([
      dStr,
      `${dStr}_P${period}_Hist_${i}`,
      'Alice Doe',
      period,
      cover[2],
      T(cover[0]),
      cover[1]
    ]);
  }
  arch.getRange(2, 1, bulkRows.length, 7).setValues(bulkRows);
  assert.strictEqual(arch.getLastRow(), 2001, '2,000 archived slots + header');

  // Post active slots today
  const dayRes = env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', '2', '5']);
  const offerP1 = dayRes.data.slots[0].offerId;

  // 1. Measure getDashboardData (only reads active view, unaffected by 2,000 archive rows)
  const t0 = Date.now();
  const dash = env.call('getDashboardData');
  const dashMs = Date.now() - t0;
  assert.strictEqual(dash.slots.length, 3);
  assert.ok(dashMs < 200, `getDashboardData should be fast (<200ms), took ${dashMs}ms`);

  // 2. First call to getAssignmentCandidates folds Historical_Archive and populates CacheService
  const c1 = env.call('getAssignmentCandidates', offerP1);
  assert.strictEqual(c1.candidates.length, 25);

  // Spy on Historical_Archive getRange calls to prove subsequent RL calls use the CacheService summary (0 archive reads!)
  let archiveReads = 0;
  const origGetRange = arch.getRange.bind(arch);
  arch.getRange = function (...args) {
    // Allow 1x1 tail offer check on row 2001, count full table reads (nr > 10)
    if (args[2] && args[2] > 10) archiveReads++;
    return origGetRange(...args);
  };

  const t1 = Date.now();
  const c2 = env.call('getAssignmentCandidates', offerP1);
  const plan = env.call('autoScheduleCoveragePlan', t);
  const staffData = env.call('getStaffAccessData');
  const rlCachedMs = Date.now() - t1;

  assert.strictEqual(archiveReads, 0, 'CacheService RL summary eliminates full Historical_Archive table scans on subsequent requests');
  assert.strictEqual(c2.candidates.length, 25);
  assert.strictEqual(plan.assignments.length, 3);
  assert.strictEqual(staffData.staff.length, 25);
  assert.ok(staffData.staff.find(s => s.email === T('egarcia')).coverageYtd > 0);
  assert.ok(rlCachedMs < 250, `Cached RL & StaffAccess calls should be fast (<250ms), took ${rlCachedMs}ms`);

  // 3. Fast single-day historical lookup on 2,000-row archive
  const targetPastDay = addDays(t, -15);
  const t2 = Date.now();
  const hist = env.call('getHistoricalCoverage', targetPastDay);
  const histMs = Date.now() - t2;
  assert.ok(hist.slots.length >= 10);
  assert.ok(hist.slots.every(s => s.dateStr === targetPastDay));
  assert.ok(histMs < 150, `Filtered getHistoricalCoverage should be fast (<150ms), took ${histMs}ms`);
});

test('non-destructive re-bootstrapping: setupWorkbook, adminRepairWorkbook, and insertSampleRoster preserve in-use state', () => {
  const env = bootstrap();
  const t = today();

  // 1. Create active day state: open slot, claimed slot, pending release request, exemption, and archive row
  const abs = env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', '2']);
  const [offer1, offer2] = abs.data.slots.map(s => s.offerId);

  env.as(T('cjones'));
  const claimRes = env.call('claimCoverageSlot', offer1, 'Clara Jones');
  assert.ok(claimRes.ok, claimRes.message);
  env.call('requestSlotRelease', offer1, 'Parent meeting Period 1');

  env.as('admin@school.edu');
  env.call('setCoverageExemption', {
    email: T('fnguyen'),
    start: t,
    until: addDays(t, 7),
    reason: 'State testing coordinator'
  });

  const arch = env.ss.getSheetByName('Historical_Archive');
  arch.appendRow([addDays(t, -1), 'HIST_1', 'Brian Smith', '3', 'Rm 204', T('dlee'), 'David Lee']);

  // 2. Careless admin runs setupWorkbook(), adminRepairWorkbook(), and insertSampleRoster() mid-day
  const setupMsg = env.call('setupWorkbook');
  assert.ok(/Preserved 25 teacher\(s\)/.test(setupMsg), setupMsg);
  const repairRes = env.call('adminRepairWorkbook');
  assert.ok(repairRes.ok);
  env.call('insertSampleRoster');

  // 3. Verify zero data loss across all sheets and views
  const dash = env.call('getDashboardData');
  assert.strictEqual(dash.roster.length, 25, 'All 25 staff preserved');
  const fnEx = dash.roster.find(r => r.email === T('fnguyen'));
  assert.ok(fnEx && fnEx.exemption && fnEx.exemption.state === 'ACTIVE', 'Exemption preserved across setupWorkbook');

  const slot1 = dash.slots.find(s => s.offerId === offer1);
  const slot2 = dash.slots.find(s => s.offerId === offer2);
  assert.ok(slot1 && !slot1.isOpen && slot1.coveringEmail === T('cjones'), 'Claimed slot preserved');
  assert.ok(slot1.pendingRelease && slot1.releaseReason === 'Parent meeting Period 1', 'Pending release request preserved');
  assert.ok(slot2 && slot2.isOpen, 'Open slot preserved');
  assert.strictEqual(arch.getLastRow(), 2, 'Historical_Archive row preserved');
});

test('careless-admin safeguards: active-day delete/REPLACE_ALL protection, zero-loss archive, and 1-click restoreRosterBackup', () => {
  const env = bootstrap();
  const t = today();

  // Post an absence for Alice Doe and assign Elena Garcia on today's board
  const abs = env.call('createTeacherAbsenceDay', T('adoe'), t, ['1']);
  const offer1 = abs.data.slots[0].offerId;
  env.call('assignCoverageSlot', offer1, T('egarcia'), { acknowledgeWarnings: true, override: true });

  // 1. Careless admin tries to delete Elena Garcia while she is covering a class today -> blocked!
  assert.throws(
    () => env.call('deleteTeacherScheduleRow', T('egarcia')),
    /Safety Block: Elena Garcia has active coverage or absence slots scheduled today/
  );

  // 2. Careless admin pastes a 1-row CSV and selects REPLACE_ALL while Alice & Elena have active slots today -> blocked!
  const tinyCsv = [
    'Teacher_Email,Teacher_Name,Department,Homeroom,P1,P2,P3,P4,P5,P6,P7,P8,P9,Role',
    'mchen@school.edu,Marcus Chen,Math,Rm 202,PREP,PREP,PREP,LUNCH,PREP,PREP,PREP,PREP,PREP,TEACHER'
  ].join('\n');

  const preview = env.call('previewScheduleImport', tinyCsv);
  assert.strictEqual(preview.removedIfReplaceCount, 24, 'Preview warns that 24 teachers would be removed on REPLACE_ALL');

  assert.throws(
    () => env.call('applyScheduleImport', tinyCsv, 'REPLACE_ALL'),
    /Safety Block: REPLACE_ALL would remove 24 existing teacher\(s\)/
  );
  assert.strictEqual(env.call('getMasterScheduleData').teachers.length, 25, 'Roster untouched after blocked REPLACE_ALL');

  // 3. If admin explicitly confirms REPLACE_ALL ({ confirmReplaceAll: true }), it saves an automatic snapshot first
  const repRes = env.call('applyScheduleImport', tinyCsv, 'REPLACE_ALL', { confirmReplaceAll: true });
  assert.ok(repRes.ok);
  assert.strictEqual(repRes.totalRoster, 1);
  assert.ok(repRes.scheduleData.rosterBackupMeta, 'Backup snapshot metadata present');
  assert.strictEqual(repRes.scheduleData.rosterBackupMeta.teacherCount, 25);

  // 4. Admin clicks "Restore Backup" (restoreRosterBackup) -> all 25 teachers + schedules restored!
  const restored = env.call('restoreRosterBackup');
  assert.ok(restored.ok);
  assert.strictEqual(restored.restoredCount, 25);
  assert.strictEqual(restored.scheduleData.teachers.length, 25);

  // 5. Running midnightArchiveAndReset mid-day never touches today's active slots
  env.call('adminRunArchiveNow');
  const dashAfterArchive = env.call('getDashboardData');
  assert.strictEqual(dashAfterArchive.slots.length, 1);
  assert.strictEqual(dashAfterArchive.slots[0].offerId, offer1);
  assert.strictEqual(dashAfterArchive.slots[0].coveringEmail, T('egarcia'));
});
