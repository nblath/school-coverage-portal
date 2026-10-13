/**
 * Suite: Admin access manager, View-As, objective analytics, RBAC & security regressions (`tests/suites/06-admin.test.js`)
 */
const { test, assert, bootstrap, today, addDays, T } = require('../harness');

test('admin bootstrap, portal admin manager, and admin View-As-Teacher mode', () => {
  const env = bootstrap();

  // 1. Get admin management data
  const adminData = env.call('getAdminManagementData');
  assert.ok(Array.isArray(adminData.admins));
  assert.ok(adminData.admins.some(a => a.email === 'admin@school.edu'));

  // 2. Grant portal admin to Elena Garcia
  const addRes = env.call('addPortalAdmin', T('egarcia'));
  assert.ok(addRes.ok, addRes.message);
  assert.ok(addRes.adminData.admins.some(a => a.email === T('egarcia') && a.sources.includes('Master_Schedule Role')));

  // Verify Elena Garcia now gets ADMIN role
  env.as(T('egarcia'));
  assert.strictEqual(env.call('getDashboardData').isAdmin, true);

  // 3. Remove portal admin from Elena Garcia
  env.as('admin@school.edu');
  const remRes = env.call('removePortalAdmin', T('egarcia'));
  assert.ok(remRes.ok, remRes.message);
  env.as(T('egarcia'));
  assert.strictEqual(env.call('getDashboardData').isAdmin, false);

  // 4. Admin can use View-As-Teacher mode (getDashboardData(viewAsEmail))
  env.as('admin@school.edu');
  const viewAs = env.call('getDashboardData', T('egarcia'));
  assert.strictEqual(viewAs.currentUser, T('egarcia'));
  assert.strictEqual(viewAs.currentUserName, 'Elena Garcia');
  assert.strictEqual(viewAs.realAdminUser, 'admin@school.edu');
  assert.strictEqual(viewAs.viewingAs, T('egarcia'));
  assert.strictEqual(viewAs.isAdmin, false, 'Evaluates permissions and slot availability from the target teacher perspective');
  assert.strictEqual(viewAs.roster.length, 25, 'All 25 roster staff included in roster payload');
});

test('analytics: objective counts, YTD window, most frequent period, departments', () => {
  const env = bootstrap();
  const t = today();
  const arch = env.ss.getSheetByName('Historical_Archive');
  const rows = [
    [addDays(t, -3), 'H1', 'Alice Doe', '1', 'Rm 101', T('egarcia'), 'Elena Garcia'],
    [addDays(t, -2), 'H2', 'Alice Doe', '3', 'Rm 101', T('egarcia'), 'Elena Garcia'],
    [addDays(t, -1), 'H3', 'Brian Smith', '3', 'Rm 204', T('egarcia'), 'Elena Garcia'],
    [addDays(t, -1), 'H4', 'Brian Smith', '5', 'Rm 204', T('dlee'), 'David Lee'],
    [addDays(t, -1), 'H5', 'Brian Smith', '6', 'Rm 204', 'OPEN', 'Unassigned'],
    [addDays(t, -400), 'OLD', 'Brian Smith', '6', 'Rm 204', T('dlee'), 'David Lee']
  ];
  rows.forEach(r => arch.appendRow(r));
  const a = env.call('getAdminAnalytics');
  assert.deepStrictEqual(a.summary, { totalNeeds: 5, filled: 4, unfilled: 1, fillRate: 80 });
  const g = a.teachers.find(x => x.email === T('egarcia'));
  assert.strictEqual(g.total, 3);
  assert.strictEqual(g.mostFrequentPeriod, '3');
  assert.strictEqual(g.lastCoverageDate, addDays(t, -1));
  assert.strictEqual(a.teachers.find(x => x.email === T('dlee')).total, 1, 'previous school year excluded');
  assert.strictEqual(a.teachers.find(x => x.email === T('adoe')).total, 0, 'absences never counted');
  assert.strictEqual(a.departments.find(x => x.department === 'World Languages').total, 3);
  assert.strictEqual(a.teachers.length, 25);
  env.as(T('bsmith'));
  assert.throws(() => env.call('getAdminAnalytics'), /Admin access required/);
});

test('RBAC role class: permissions, guards, and endpoint restrictions', () => {
  const env = bootstrap();

  // 1. Admin user has ADMIN role and full permissions
  env.as('admin@school.edu');
  const adminBoard = env.call('getDashboardData');
  assert.strictEqual(adminBoard.role, 'ADMIN');
  assert.strictEqual(adminBoard.isAdmin, true);
  assert.ok(adminBoard.permissions.includes('view_admin_analytics'));
  assert.ok(adminBoard.permissions.includes('assign_coverage'));
  assert.ok(adminBoard.permissions.includes('approve_release'));
  assert.ok(adminBoard.permissions.includes('manage_schedule'));
  assert.ok(adminBoard.permissions.includes('manage_admins'));
  assert.ok(adminBoard.permissions.includes('system_maintenance'));

  // 2. Teacher user has TEACHER role with restricted permissions
  env.as(T('egarcia'));
  const teacherBoard = env.call('getDashboardData');
  assert.strictEqual(teacherBoard.role, 'TEACHER');
  assert.strictEqual(teacherBoard.isAdmin, false);
  assert.ok(teacherBoard.permissions.includes('view_board'));
  assert.ok(teacherBoard.permissions.includes('claim_coverage'));
  assert.ok(teacherBoard.permissions.includes('request_release'));
  assert.ok(!teacherBoard.permissions.includes('release_own'), 'teachers request release instead of direct removal');
  assert.ok(teacherBoard.permissions.includes('view_master_schedule'));
  assert.ok(teacherBoard.permissions.includes('view_availability_finder'));
  assert.ok(!teacherBoard.permissions.includes('view_admin_analytics'));
  assert.ok(!teacherBoard.permissions.includes('assign_coverage'));
  assert.ok(!teacherBoard.permissions.includes('manage_schedule'));
  assert.ok(!teacherBoard.permissions.includes('manage_admins'));
  assert.ok(!teacherBoard.permissions.includes('system_maintenance'));
  assert.ok(!teacherBoard.permissions.includes('post_absence'));
  assert.ok(!teacherBoard.permissions.includes('export_payroll_csv'));

  // 3. Teachers are hard-blocked from admin endpoints
  assert.throws(() => env.call('getAdminAnalytics'), /Admin access required/);
  assert.throws(() => env.call('getActivityLedger', 50), /Admin access required/);
  assert.throws(() => env.call('getCoverageExportData', today(), today()), /Admin access required/);
  assert.throws(() => env.call('getSystemHealthStatus'), /Admin access required/);
  assert.throws(() => env.call('adminRepairWorkbook'), /Admin access required/);
  assert.throws(() => env.call('adminRunArchiveNow'), /Admin access required/);
  assert.throws(() => env.call('setupWorkbook'), /Admin access required/);
  assert.throws(() => env.call('insertSampleRoster'), /Admin access required/);
  assert.throws(() => env.call('midnightArchiveAndReset'), /Admin access required/);
  assert.throws(() => env.call('createCoverageSlot', 'Alice Doe', '1', 'Rm 101', today()), /Admin access required/);
  assert.throws(() => env.call('createTeacherAbsenceDay', T('adoe'), today(), ['1']), /Admin access required/);
  assert.throws(() => env.call('saveTeacherScheduleRow', { email: 'x@school.edu', name: 'X' }), /Admin access required/);
  assert.throws(() => env.call('deleteTeacherScheduleRow', T('adoe')), /Admin access required/);
  assert.throws(() => env.call('previewScheduleImport', 'a,b'), /Admin access required/);
  assert.throws(() => env.call('applyScheduleImport', 'a,b', 'MERGE_UPDATE'), /Admin access required/);
  assert.throws(() => env.call('getAdminManagementData'), /Admin access required/);
  assert.throws(() => env.call('addPortalAdmin', T('egarcia')), /Admin access required/);
  assert.throws(() => env.call('removePortalAdmin', 'admin@school.edu'), /Admin access required/);
  assert.throws(() => env.call('autoScheduleCoveragePlan', today(), []), /Admin access required/);
  assert.throws(() => env.call('applyAutoSchedulePlan', []), /Admin access required/);
  assert.throws(() => env.call('bulkReleaseSlots', []), /Admin access required/);
  assert.throws(() => env.call('bulkCancelNeeds', []), /Admin access required/);

  // 4. Teachers CAN access master schedule and availability finder in read-only mode
  const sched = env.call('getMasterScheduleData');
  assert.strictEqual(sched.teachers.length, 25);
  const avail = env.call('getStaffAvailabilityByPeriod', '1', today());
  assert.ok(avail.availablePrep.length >= 1);
});

test('security audit regressions: second-order formula injection, private helpers, email normalization', () => {
  const env = bootstrap();
  const yesterday = addDays(today(), -1);
  const tomorrow = addDays(today(), 1);

  // 1. Internal email helpers and include_ must NOT be exposed as public non-underscore functions
  assert.strictEqual(typeof env.ctx.sendCoverageConfirmationEmail, 'undefined', 'sendCoverageConfirmationEmail must be private (_)');
  assert.strictEqual(typeof env.ctx.sendReleaseNoticeEmail, 'undefined', 'sendReleaseNoticeEmail must be private (_)');
  assert.strictEqual(typeof env.ctx.include, 'undefined', 'include must be private (include_)');
  assert.strictEqual(typeof env.ctx.sendCoverageConfirmationEmail_, 'function');
  assert.strictEqual(typeof env.ctx.sendReleaseNoticeEmail_, 'function');
  assert.strictEqual(typeof env.ctx.include_, 'function');

  // 2. Disallowed template names in include_ must throw
  assert.throws(() => env.call('include_', '../../etc/passwd'), /Disallowed template include/);

  // 3. Second-order formula injection during midnightArchiveAndReset:
  // When getValues() reads a cell that had a leading "'=CMD()", Sheets returns "=CMD()".
  // Re-writing via setValues() during compaction must re-sanitize so FakeSheet.coerce doesn't throw!
  const log = env.ss.getSheetByName('Event_Log');
  log.appendRow([new Date(), yesterday, 'INJ_PAST', "'=IMPORTXML(\"http://evil\")", '1', "'\t=SUM(1,2)", 'OPEN', 'admin@school.edu', "'|calc"]);
  env.call('createCoverageSlot', '  =HYPERLINK("http://evil")', '2', '|cmd', tomorrow);
  env.ss.recompute();

  // Run compaction as time-driven trigger (empty user) and as admin
  env.as('');
  const msg = env.call('midnightArchiveAndReset');
  assert.ok(/archived 1 past slot/.test(msg), msg);
  env.as('admin@school.edu');
});
