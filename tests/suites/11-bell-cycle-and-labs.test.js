/**
 * Suite: Bell Schedule Cycle & Lab Period Resolution (`tests/suites/11-bell-cycle-and-labs.test.js`)
 *
 * Comprehensive tests & optimality evaluations covering:
 * 1. Weekly lab period pull-outs in default MON_FRI mode (zero configuration required).
 * 2. Lab replacing another class once a week & course names with slashes.
 * 3. A/B alternating block schedule, skip dates, day overrides, pacing analysis, and 6-day cycle.
 */
const { test, assert, bootstrap, T } = require('../harness');

const ADMIN = 'admin@school.edu';

// ----------------------------------------------------------------------------
// 1. Weekly Lab Period Pull-Outs (MON_FRI mode — zero config required)
// ----------------------------------------------------------------------------
test('weekly lab period pull-outs in default MON_FRI mode (Robert Kowalski P6 lab vs prep)', () => {
  const env = bootstrap();

  // (a) Verify seeded 25-staff roster has Robert Kowalski with P6 pull-out lab rule
  const sched = env.call('getMasterScheduleData');
  const rk = sched.teachers.find(t => t.email === T('rkowalski'));
  assert.ok(rk, 'Robert Kowalski must exist in the seeded roster');
  assert.strictEqual(rk.periods['6'], 'THU: AP Bio Lab - Rm 110 / PREP');

  // (b) On Wednesday 2026-10-14 (today()): Kowalski is on PREP in P6 and can self-claim with 0 conflicts
  env.ctx.todayStr_ = () => '2026-10-14';
  const wed = '2026-10-14';
  const availWed = env.call('getStaffAvailabilityByPeriod', '6', wed);
  const rkWed = availWed.availablePrep.find(t => t.email === T('rkowalski'));
  assert.ok(rkWed, 'Robert Kowalski should be classified in availablePrep on Wednesday');
  assert.strictEqual(rkWed.scheduleValue, 'PREP');
  assert.strictEqual(rkWed.scheduleKind, 'PREP');

  // Post an open P6 slot on Wednesday; Kowalski claims with zero conflicts
  env.as(ADMIN).call('createCoverageSlot', 'Alice Doe', '6', 'Rm 101', wed);
  const boardWed = env.as(T('rkowalski')).call('getDashboardData');
  const slotWed = boardWed.slots.find(s => s.period === '6' && s.dateStr === wed);
  assert.ok(slotWed, 'Found open P6 slot on Wednesday');
  assert.strictEqual(slotWed.myEval.code, 'STATUS_AVAILABLE', '0 conflicts when Kowalski covers on PREP day');
  const claimWed = env.call('claimCoverageSlot', slotWed.offerId, '', {});
  assert.ok(claimWed.ok, claimWed.message);

  // (c) On Thursday 2026-10-15: Kowalski is teaching AP Bio Lab, blocked from self-claim, and excluded from auto-plan
  const thu = '2026-10-15';
  const availThu = env.call('getStaffAvailabilityByPeriod', '6', thu);
  const rkThu = availThu.busyTeaching.find(t => t.email === T('rkowalski'));
  assert.ok(rkThu, 'Robert Kowalski should be classified in busyTeaching on Thursday');
  assert.strictEqual(rkThu.scheduleValue, 'AP Bio Lab - Rm 110');
  assert.strictEqual(rkThu.scheduleKind, 'CLASS');

  // Open slot on Thursday: Kowalski is hard-blocked by STATUS_CONFLICT_BUSY
  env.as(ADMIN).call('createCoverageSlot', 'Alice Doe', '6', 'Rm 101', thu);
  const boardThu = env.as(T('rkowalski')).call('getDashboardData');
  const slotThu = boardThu.slots.find(s => s.period === '6' && s.dateStr === thu);
  assert.ok(slotThu, 'Found open P6 slot on Thursday');
  assert.strictEqual(slotThu.myEval.code, 'STATUS_CONFLICT_BUSY', 'teaching own lab class');
  const claimBlocked = env.call('claimCoverageSlot', slotThu.offerId, '', {});
  assert.strictEqual(claimBlocked.ok, false);
  assert.strictEqual(claimBlocked.status, 'BLOCKED');

  // Global RL auto-scheduler excludes Kowalski from P6 on Thursday
  const planThu = env.as(ADMIN).call('autoScheduleCoveragePlan', thu);
  const p6Assignment = (planThu.assignments || planThu.plan || []).find(a => a.period === '6');
  assert.ok(p6Assignment && p6Assignment.assignedTeacher && p6Assignment.assignedTeacher.email, 'P6 auto-plan assignment exists');
  assert.notStrictEqual(p6Assignment.assignedTeacher.email, T('rkowalski'), 'Excluded from autoScheduleCoveragePlan on lab day');

  // (d) Verify getTeacherScheduleForAbsence on Thursday vs Wednesday
  const schedThu = env.as(ADMIN).call('getTeacherScheduleForAbsence', T('rkowalski'), thu);
  const p6Thu = schedThu.periods.find(p => p.period === '6');
  assert.ok(p6Thu, 'Found P6 in Thursday absence schedule');
  assert.strictEqual(p6Thu.defaultSelected, true, 'Lab class should be default selected for absence');
  assert.strictEqual(p6Thu.value, 'AP Bio Lab - Rm 110');
  assert.strictEqual(p6Thu.isLab, true, 'isLab flag must be set for lab period');

  const schedWed = env.call('getTeacherScheduleForAbsence', T('rkowalski'), wed);
  const p6Wed = schedWed.periods.find(p => p.period === '6');
  assert.ok(p6Wed, 'Found P6 in Wednesday absence schedule');
  assert.strictEqual(p6Wed.defaultSelected, false, 'Prep period must not be default selected');
  assert.strictEqual(p6Wed.value, 'PREP');

  // (e) Verify createTeacherAbsenceDay posts location 'AP Bio Lab - Rm 110'
  const absRes = env.call('createTeacherAbsenceDay', T('rkowalski'), thu, ['6']);
  assert.ok(absRes.ok, absRes.message);
  const postedSlot = absRes.data.slots.find(s => s.period === '6' && s.absentTeacher === 'Robert Kowalski');
  assert.ok(postedSlot, 'P6 absence slot posted for Robert Kowalski');
  assert.strictEqual(postedSlot.location, 'AP Bio Lab - Rm 110');
});

// ----------------------------------------------------------------------------
// 2. Lab Replacing Another Class Once a Week & Course Names with Slashes
// ----------------------------------------------------------------------------
test('lab replacing another class once a week & course names with slashes', () => {
  const env = bootstrap();

  // (a) Save a teacher schedule with weekly lab replacing study hall and course name with slash
  const saveRes = env.as(ADMIN).call('saveTeacherScheduleRow', {
    email: 'labteacher@school.edu',
    name: 'Lab Teacher',
    department: 'Science',
    homeroom: 'Rm 110',
    role: 'TEACHER',
    periods: {
      '1': 'PREP',
      '2': 'PREP',
      '3': 'WED: Forensics Lab - Rm 110 / Study Hall - Rm 110',
      '4': 'AP Physics C: Mech/E&M - Rm 112',
      '5': 'PREP',
      '6': 'PREP',
      '7': 'PREP',
      '8': 'PREP',
      '9': 'PREP'
    }
  });
  assert.ok(saveRes.ok, saveRes.message);

  // (b) Verify P4 is NOT split by / because 'AP Physics C' is not a day/cycle token
  const schedWed = env.call('getTeacherScheduleForAbsence', 'labteacher@school.edu', '2026-10-14');
  const p4 = schedWed.periods.find(p => p.period === '4');
  assert.ok(p4, 'P4 found in teacher absence schedule');
  assert.strictEqual(p4.hasRules, false, 'Course name with slash should not be parsed as rule');
  assert.strictEqual(p4.value, 'AP Physics C: Mech/E&M - Rm 112');

  const parsedRules = env.ctx.parsePeriodCellRules_('AP Physics C: Mech/E&M - Rm 112');
  assert.strictEqual(parsedRules.hasRules, false);
  assert.strictEqual(parsedRules.segments[0].value, 'AP Physics C: Mech/E&M - Rm 112');

  // (c) Verify P3 resolves to 'Forensics Lab - Rm 110' on Wednesday (2026-10-14)
  const p3Wed = schedWed.periods.find(p => p.period === '3');
  assert.strictEqual(p3Wed.value, 'Forensics Lab - Rm 110');

  const availWed = env.call('getStaffAvailabilityByPeriod', '3', '2026-10-14');
  const teacherWed = availWed.busyTeaching.find(t => t.email === 'labteacher@school.edu');
  assert.ok(teacherWed, 'Lab Teacher teaching Forensics Lab on Wednesday');
  assert.strictEqual(teacherWed.scheduleValue, 'Forensics Lab - Rm 110');

  // and 'Study Hall - Rm 110' on Thursday (2026-10-15)
  const schedThu = env.call('getTeacherScheduleForAbsence', 'labteacher@school.edu', '2026-10-15');
  const p3Thu = schedThu.periods.find(p => p.period === '3');
  assert.strictEqual(p3Thu.value, 'Study Hall - Rm 110');

  const availThu = env.call('getStaffAvailabilityByPeriod', '3', '2026-10-15');
  const teacherThu = availThu.busyTeaching.find(t => t.email === 'labteacher@school.edu');
  assert.ok(teacherThu, 'Lab Teacher teaching Study Hall on Thursday');
  assert.strictEqual(teacherThu.scheduleValue, 'Study Hall - Rm 110');
});

// ----------------------------------------------------------------------------
// 3. A/B Alternating Block Schedule & 6-Day Cycle (setBellCycleConfig)
// ----------------------------------------------------------------------------
test('A/B alternating block schedule, skip dates, overrides, pacing & 6-day cycle', () => {
  const env = bootstrap();

  // (a) Petra Lindqvist has P6 = 'A: PREP / B: Robotics Lab - Rm 305' in seeded roster
  const sched = env.call('getMasterScheduleData');
  const petra = sched.teachers.find(t => t.email === T('plindqvist'));
  assert.ok(petra, 'Petra Lindqvist must exist in seeded roster');
  assert.strictEqual(petra.periods['6'], 'A: PREP / B: Robotics Lab - Rm 305');

  // (b) Call setBellCycleConfig({ mode: 'A_B', anchorDate: '2026-10-14', anchorCycle: 'A', skipDates: [] })
  const setRes = env.as(ADMIN).call('setBellCycleConfig', {
    mode: 'A_B',
    anchorDate: '2026-10-14',
    anchorCycle: 'A',
    skipDates: []
  });
  assert.ok(setRes.ok, setRes.message);

  // (c) Verify 2026-10-14 (Wednesday) is 'A' ('A Day'): Petra is on PREP in P6 (availablePrep)
  const stWed = env.call('getBellCycleStatus', '2026-10-14').status;
  assert.strictEqual(stWed.cycleCode, 'A');
  assert.strictEqual(stWed.cycleLabel, 'A Day');
  const availWed = env.call('getStaffAvailabilityByPeriod', '6', '2026-10-14');
  const petraWed = availWed.availablePrep.find(t => t.email === T('plindqvist'));
  assert.ok(petraWed, 'Petra is on PREP on Wednesday A Day');
  assert.strictEqual(petraWed.scheduleValue, 'PREP');

  // (d) Verify 2026-10-15 (Thursday, +1 school day) rotates to 'B' ('B Day'): Petra teaches Robotics Lab
  const stThu = env.call('getBellCycleStatus', '2026-10-15').status;
  assert.strictEqual(stThu.cycleCode, 'B');
  assert.strictEqual(stThu.cycleLabel, 'B Day');
  const availThu = env.call('getStaffAvailabilityByPeriod', '6', '2026-10-15');
  const petraThu = availThu.busyTeaching.find(t => t.email === T('plindqvist'));
  assert.ok(petraThu, 'Petra is teaching Robotics Lab on Thursday B Day');
  assert.strictEqual(petraThu.scheduleValue, 'Robotics Lab - Rm 305');

  // (e) Verify 2026-10-16 (Friday, +2) rotates to 'A' and Monday 2026-10-19 (+3, skipping Sat/Sun) rotates to 'B'
  const stFri = env.call('getBellCycleStatus', '2026-10-16').status;
  assert.strictEqual(stFri.cycleCode, 'A');
  assert.strictEqual(stFri.cycleLabel, 'A Day');
  const stMon = env.call('getBellCycleStatus', '2026-10-19').status;
  assert.strictEqual(stMon.cycleCode, 'B');
  assert.strictEqual(stMon.cycleLabel, 'B Day');

  // (f) Test skipDates: add '2026-10-15' (Thursday snow day) -> Friday 2026-10-16 rotates to 'B Day'
  env.call('setBellCycleConfig', {
    mode: 'A_B',
    anchorDate: '2026-10-14',
    anchorCycle: 'A',
    skipDates: ['2026-10-15']
  });
  const stFriSkipped = env.call('getBellCycleStatus', '2026-10-16').status;
  assert.strictEqual(stFriSkipped.cycleCode, 'B');
  assert.strictEqual(stFriSkipped.cycleLabel, 'B Day');

  // (g) Test dateOverrides: set dateOverrides: { '2026-10-14': 'B' }
  // Verify 2026-10-14 flips to 'B' (isOverride: true) and analyzeDailyPacing_ reflects P6 as active class
  env.call('setBellCycleConfig', {
    mode: 'A_B',
    anchorDate: '2026-10-14',
    anchorCycle: 'A',
    skipDates: [],
    dateOverrides: { '2026-10-14': '' }
  });
  const ctxA = env.ctx.loadContext_(ADMIN);
  const petraA = ctxA.roster.byEmail[T('plindqvist')];
  const dummySlot = { dateStr: '2026-10-14', offerId: 'DUMMY_EVAL_1', period: '1', absentTeacher: 'Nobody', location: 'Rm 100', isOpen: true };
  const pacingA = env.ctx.analyzeDailyPacing_(ctxA, petraA, T('plindqvist'), dummySlot, []);

  env.call('setBellCycleConfig', {
    mode: 'A_B',
    anchorDate: '2026-10-14',
    anchorCycle: 'A',
    skipDates: [],
    dateOverrides: { '2026-10-14': 'B' }
  });
  const stOver = env.call('getBellCycleStatus', '2026-10-14').status;
  assert.strictEqual(stOver.cycleCode, 'B');
  assert.strictEqual(stOver.cycleLabel, 'B Day');
  assert.strictEqual(stOver.isOverride, true);

  const ctxB = env.ctx.loadContext_(ADMIN);
  const petraB = ctxB.roster.byEmail[T('plindqvist')];
  const pacingB = env.ctx.analyzeDailyPacing_(ctxB, petraB, T('plindqvist'), dummySlot, []);
  assert.ok(pacingB.remainingPreps < pacingA.remainingPreps, 'Active class in P6 should reduce remaining preps compared to Prep break');

  // (h) Test DAY_1_6 mode (D1..D6 rotation) with a cell 'D1,D3,D5: Concert Band - Rm 301 / D2,D4,D6: PREP'
  env.call('setBellCycleConfig', {
    mode: 'DAY_1_6',
    anchorDate: '2026-10-14',
    anchorCycle: 'D1',
    skipDates: [],
    dateOverrides: { '2026-10-14': '' }
  });
  const bandTeacher = { periods: { '1': 'D1,D3,D5: Concert Band - Rm 301 / D2,D4,D6: PREP' } };

  const rD1 = env.ctx.resolveTeacherPeriodMeta_(bandTeacher, '1', '2026-10-14'); // D1
  assert.strictEqual(rD1.value, 'Concert Band - Rm 301');
  assert.strictEqual(rD1.kind, 'CLASS');

  const rD2 = env.ctx.resolveTeacherPeriodMeta_(bandTeacher, '1', '2026-10-15'); // D2 (+1)
  assert.strictEqual(rD2.value, 'PREP');
  assert.strictEqual(rD2.kind, 'PREP');

  const rD3 = env.ctx.resolveTeacherPeriodMeta_(bandTeacher, '1', '2026-10-16'); // D3 (+2)
  assert.strictEqual(rD3.value, 'Concert Band - Rm 301');
  assert.strictEqual(rD3.kind, 'CLASS');

  const rD4 = env.ctx.resolveTeacherPeriodMeta_(bandTeacher, '1', '2026-10-19'); // D4 (+3, skips weekend)
  assert.strictEqual(rD4.value, 'PREP');

  const rD5 = env.ctx.resolveTeacherPeriodMeta_(bandTeacher, '1', '2026-10-20'); // D5 (+4)
  assert.strictEqual(rD5.value, 'Concert Band - Rm 301');

  const rD6 = env.ctx.resolveTeacherPeriodMeta_(bandTeacher, '1', '2026-10-21'); // D6 (+5)
  assert.strictEqual(rD6.value, 'PREP');

  const rD7 = env.ctx.resolveTeacherPeriodMeta_(bandTeacher, '1', '2026-10-22'); // D1 (+6 wraps around)
  assert.strictEqual(rD7.value, 'Concert Band - Rm 301');
});

// ----------------------------------------------------------------------------
// 4. schoolName, Configurable Half-Day Definition, and AM vs PM Absence Conflict Awareness
// ----------------------------------------------------------------------------
test('schoolName setting, configurable half-day definition (halfDayMaxPeriod), school-wide half-day dates, and AM vs PM half-day teacher absence conflict awareness', () => {
  const env = bootstrap();
  env.ctx.todayStr_ = () => '2026-10-14';
  env.as(ADMIN);

  // 1. savePortalSettings persists schoolName and halfDayMaxPeriod in getDashboardData().portalSettings and getBellCycleStatus().status
  const saveRes = env.call('savePortalSettings', { schoolName: 'Lincoln High School', halfDayMaxPeriod: '5', halfDayDismissalMode: 'DISMISS_PM' });
  assert.ok(saveRes.ok);

  const dash = env.call('getDashboardData');
  assert.strictEqual(dash.portalSettings.schoolName, 'Lincoln High School');
  assert.strictEqual(dash.portalSettings.halfDayMaxPeriod, '5');

  const bellSt = env.call('getBellCycleStatus', '2026-10-14');
  assert.strictEqual(bellSt.status.halfDayMaxPeriod, '5');

  // 2. Toggling a school-wide half-day via setBellCycleConfig({ toggleHalfDayDate: '2026-10-15' })
  env.call('setBellCycleConfig', { toggleHalfDayDate: '2026-10-15' });
  const bellThu = env.call('getBellCycleStatus', '2026-10-15').status;
  assert.strictEqual(bellThu.isHalfDay, true);
  assert.strictEqual(bellThu.halfDayLabel, 'Half-Day (HR–P5)');
  assert.ok(bellThu.badgeLabel.includes('Half-Day (HR–P5)'));

  const adoeThu = env.call('getTeacherScheduleForAbsence', T('adoe'), '2026-10-15');
  const hrItem = adoeThu.periods.find(p => p.period === 'HR');
  assert.strictEqual(hrItem.defaultSelected, true);
  assert.strictEqual(hrItem.isDismissedHalfDay, false);

  const p1Item = adoeThu.periods.find(p => p.period === '1');
  assert.strictEqual(p1Item.defaultSelected, true);
  assert.strictEqual(p1Item.isDismissedHalfDay, false);

  const p2Item = adoeThu.periods.find(p => p.period === '2');
  assert.strictEqual(p2Item.defaultSelected, true);
  assert.strictEqual(p2Item.isDismissedHalfDay, false);

  const p5Item = adoeThu.periods.find(p => p.period === '5');
  assert.strictEqual(p5Item.defaultSelected, true);
  assert.strictEqual(p5Item.isDismissedHalfDay, false);

  ['6', '7', '8', '9'].forEach(pk => {
    const pItem = adoeThu.periods.find(p => p.period === pk);
    assert.ok(pItem, 'Period ' + pk + ' found');
    assert.strictEqual(pItem.isDismissedHalfDay, true, 'Period ' + pk + ' is dismissed for half-day (> 5)');
    assert.strictEqual(pItem.defaultSelected, false, 'Period ' + pk + ' defaultSelected is false');
  });

  // 3. AM Half-Day vs Full-Day Teacher Absence Conflict Awareness
  // Reset halfDayMaxPeriod to '4' and clear toggleHalfDayDate: '2026-10-15'
  env.call('savePortalSettings', { halfDayMaxPeriod: '4' });
  env.call('setBellCycleConfig', { toggleHalfDayDate: '2026-10-15' });
  const bellThuAfter = env.call('getBellCycleStatus', '2026-10-15').status;
  assert.strictEqual(bellThuAfter.isHalfDay, false);

  // Alice Doe (adoe@school.edu) teaches classes in HR, P1, P2 (AM) and P5, P7, P8 (PM), with P3 = PREP, P4 = LUNCH, P6 = PREP.
  env.call('saveTeacherScheduleRow', {
    email: T('adoe'),
    name: 'Alice Doe',
    department: 'Science',
    homeroom: 'Rm 101',
    role: 'TEACHER',
    periods: {
      HR: 'Rm 101',
      '1': 'Biology - Rm 101',
      '2': 'Biology - Rm 101',
      '3': 'PREP',
      '4': 'LUNCH',
      '5': 'Chemistry - Rm 101',
      '6': 'PREP',
      '7': 'Biology - Rm 101',
      '8': 'Chemistry - Rm 101',
      '9': 'PREP'
    }
  });

  // Post ONLY Alice Doe's AM classes (['HR', '1', '2']) as absent on 2026-10-14
  const absRes = env.call('createTeacherAbsenceDay', T('adoe'), '2026-10-14', ['HR', '1', '2']);
  assert.ok(absRes.ok);

  // Verify that during Period 3 (PREP in AM), Alice Doe is marked STATUS_CONFLICT_BUSY (Absent (AM Half-Day))
  env.call('createCoverageSlot', 'Brian Smith', '3', 'Rm 204', '2026-10-14');
  const dWed = env.as(T('adoe')).call('getDashboardData');
  const p3Slot = dWed.slots.find(s => s.absentTeacher === 'Brian Smith' && s.period === '3');
  assert.ok(p3Slot && p3Slot.myEval, 'Found Period 3 slot for Alice Doe evaluation');
  assert.strictEqual(p3Slot.myEval.code, 'STATUS_CONFLICT_BUSY');
  assert.strictEqual(p3Slot.myEval.hardBlock, true);
  assert.ok(p3Slot.myEval.flags.some(f => f.label === 'Absent (AM Half-Day)'));

  // Verify that during Period 6 (PREP in PM), because she is teaching her afternoon classes in the building (P5, P7, P8), Alice Doe IS STATUS_AVAILABLE in the afternoon!
  env.as(ADMIN).call('createCoverageSlot', 'Brian Smith', '6', 'Rm 204', '2026-10-14');
  const dWed2 = env.as(T('adoe')).call('getDashboardData');
  const p6Slot = dWed2.slots.find(s => s.absentTeacher === 'Brian Smith' && s.period === '6');
  assert.ok(p6Slot && p6Slot.myEval, 'Found Period 6 slot for Alice Doe evaluation');
  assert.strictEqual(p6Slot.myEval.code, 'STATUS_AVAILABLE');
  assert.strictEqual(p6Slot.myEval.hardBlock, false);

  // 4. Configurable Number of Periods (including custom counts like 7 or 10), Homeroom Exclusion, and A/B Rotation Mode
  env.as(ADMIN).call('savePortalSettings', {
    maxPeriods: '7',
    includeHomeroom: false,
    bellCycleMode: 'A_B',
    bellAnchorDate: '2026-10-14',
    bellAnchorCycle: 'B'
  });
  const dashAB = env.call('getDashboardData');
  assert.strictEqual(dashAB.bellCycle.mode, 'A_B');
  assert.strictEqual(dashAB.bellCycle.cycleCode, 'B');
  assert.strictEqual(dashAB.bellCycle.maxPeriods, '7');

  const adoeAbsenceSched = env.call('getTeacherScheduleForAbsence', T('adoe'), '2026-10-14');
  assert.strictEqual(adoeAbsenceSched.periods.length, 7);
  assert.deepStrictEqual(adoeAbsenceSched.periods.map(p => p.period), ['1', '2', '3', '4', '5', '6', '7']);

  // Also test setting a 10-period schedule (maxPeriods: '10') and saving a Period 10 class
  env.call('savePortalSettings', { maxPeriods: '10', includeHomeroom: true, halfDayMaxPeriod: '5' });
  env.call('saveTeacherScheduleRow', {
    email: T('adoe'),
    name: 'Alice Doe',
    department: 'Science',
    homeroom: 'Rm 101',
    role: 'TEACHER',
    periods: {
      HR: 'Rm 101', '1': 'Biology - Rm 101', '2': 'Biology - Rm 101', '3': 'PREP', '4': 'LUNCH',
      '5': 'Chemistry - Rm 101', '6': 'PREP', '7': 'Biology - Rm 101', '8': 'Chemistry - Rm 101', '9': 'PREP', '10': 'AP Bio Seminar - Rm 101'
    }
  });
  const adoe10 = env.call('getTeacherScheduleForAbsence', T('adoe'), '2026-10-14');
  assert.strictEqual(adoe10.periods.length, 11); // HR + P1..P10
  const p10Item = adoe10.periods.find(p => p.period === '10');
  assert.ok(p10Item, 'Period 10 should exist when maxPeriods is 10');
  assert.strictEqual(p10Item.value, 'AP Bio Seminar - Rm 101');
  assert.strictEqual(p10Item.defaultSelected, true);

  // Reset back to maxPeriods: '9', includeHomeroom: true, bellCycleMode: 'MON_FRI'
  env.call('savePortalSettings', {
    maxPeriods: '9',
    includeHomeroom: true,
    bellCycleMode: 'MON_FRI'
  });
  const dashReset = env.call('getDashboardData');
  assert.strictEqual(dashReset.bellCycle.maxPeriods, '9');
  assert.strictEqual(dashReset.bellCycle.includeHomeroom, true);
  assert.strictEqual(dashReset.bellCycle.mode, 'MON_FRI');
});
