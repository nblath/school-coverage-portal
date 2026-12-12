/**
 * Regression Suite: BellCycle, Schedule, Exemptions, Recommender & AutoScheduler
 * Covers BUG-19, 32, 41, 42, 43, 50, 55, 56, 57, 60, 68, 69, 70.
 */
const { test, assert, bootstrap, today, addDays, T } = require('../harness');

const ADMIN = 'admin@school.edu';

function setSmallRoster(env, rows) {
  const ctx = env.ctx.loadContext_(ADMIN);
  env.ctx.writeRosterRows_(ctx.ss, rows);
}

function makeTeacher(email, name, dept, periodOverrides, extra) {
  const periods = { HR: '', 1: 'Algebra - Rm 201', 2: 'Algebra - Rm 201', 3: 'Algebra - Rm 201', 4: 'LUNCH', 5: 'Algebra - Rm 201', 6: 'Algebra - Rm 201', 7: 'Algebra - Rm 201', 8: 'Algebra - Rm 201', 9: 'Algebra - Rm 201' };
  Object.assign(periods, periodOverrides || {});
  return Object.assign({
    email, name, department: dept || 'Math', homeroom: periods.HR || '',
    role: 'TEACHER', periods, exemptStart: '', exemptUntil: '', exemptReason: ''
  }, extra || {});
}

test('[BUG-19] evaluateTeacherHalfDayAbsence_ includes HR for PM-absent and incomplete AM-absent teachers', () => {
  const env = bootstrap();
  const t = today();
  env.call('saveTeacherScheduleRow', makeTeacher(T('adoe'), 'Alice Doe', 'Science', {
    HR: 'Rm 101', 1: 'PREP', 2: 'PREP', 3: 'PREP', 4: 'LUNCH',
    5: 'Chemistry - Rm 101', 6: 'PREP', 7: 'Biology - Rm 101', 8: 'Chemistry - Rm 101', 9: 'PREP'
  }));
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['5', '7', '8']);
  env.call('createCoverageSlot', 'Brian Smith', '2', 'Rm 204', t);
  const adoeAmSlot = env.as(T('adoe')).call('getDashboardData').slots.find(s => s.absentTeacher === 'Brian Smith' && s.period === '2');
  assert.strictEqual(adoeAmSlot.myEval.code, 'STATUS_AVAILABLE');
  assert.strictEqual(adoeAmSlot.myEval.hardBlock, false);

  env.as(ADMIN).call('saveTeacherScheduleRow', makeTeacher(T('fnguyen'), 'Franklin Nguyen', 'Math', {
    HR: 'Rm 210', 1: 'Calculus - Rm 210', 2: 'PREP', 3: 'PREP', 4: 'LUNCH',
    5: 'PREP', 6: 'PREP', 7: 'Statistics - Rm 210', 8: 'PREP', 9: 'PREP'
  }));
  env.call('createTeacherAbsenceDay', T('fnguyen'), t, ['1']); // Omit active HR from AM absence
  env.call('createCoverageSlot', 'Brian Smith', '3', 'Rm 204', t);
  const fngSlot = env.as(T('fnguyen')).call('getDashboardData').slots.find(s => s.absentTeacher === 'Brian Smith' && s.period === '3');
  assert.strictEqual(fngSlot.myEval.code, 'STATUS_CONFLICT_BUSY');
  assert.ok(fngSlot.myEval.flags.some(f => f.label === 'Absent Today'));
});

test('[BUG-32] SUB exemptions are rejected without corrupting [SUB_DAYS:] and buildExemptionObject_ avoids mutating subSchedule', () => {
  const env = bootstrap();
  const tue = addDays(today(), 6); // 2026-10-20 (Tuesday — dbennett works M/W/F)
  env.call('createCoverageSlot', 'Alice Doe', '1', 'Rm 101', tue);
  const dash = env.call('getDashboardData');
  const dbRoster = dash.roster.find(r => r.email === T('dbennett'));
  assert.strictEqual(dbRoster.subSchedule.availableOnDate, true, 'Evaluating Tuesday slot must not mutate Wednesday subSchedule');

  assert.throws(() => env.call('setCoverageExemption', {
    email: T('mcarter'), start: today(), until: tue, reason: 'Unavailable'
  }), /Substitute days-in-building/i);
  assert.throws(() => env.call('clearCoverageExemption', T('dbennett')), /Substitute days-in-building/i);

  const ctx = env.ctx.loadContext_(ADMIN);
  assert.match(ctx.roster.byEmail[T('mcarter')].exemptReason, /^\[SUB_DAYS:MON,TUE,WED,THU,FRI\]/);
  assert.match(ctx.roster.byEmail[T('dbennett')].exemptReason, /^\[SUB_DAYS:MON,WED,FRI\]/);
});

test('[BUG-41] 2-opt swap never moves staff onto LUNCH/AVOID, preserves role/isSub, and refreshes sibling assignments', () => {
  const env = bootstrap();
  const t = today();
  setSmallRoster(env, [
    makeTeacher('absent@school.edu', 'Absent Teacher', 'History', { 1: 'US History - Rm 220', 2: 'World History - Rm 220', 5: 'English 10 - Rm 112' }),
    makeTeacher('sub@school.edu', 'Building Sub', 'Substitute', { 1: 'PREP', 2: 'PREP', 5: 'LUNCH' }, { role: 'SUB', exemptReason: '[SUB_DAYS:MON,TUE,WED,THU,FRI] Full Sub' }),
    makeTeacher('hist@school.edu', 'History Teacher', 'History', { 1: 'PREP', 2: 'Civics - Rm 220', 5: 'PREP' }),
    makeTeacher('eng@school.edu', 'English Teacher', 'English', { 1: 'PREP', 2: 'PREP', 5: 'PREP' })
  ]);
  env.call('createCoverageSlot', 'Absent Teacher', '1', 'US History - Rm 220', t);
  env.call('createCoverageSlot', 'Absent Teacher', '5', 'English 10 - Rm 112', t);
  const plan1 = env.call('autoScheduleCoveragePlan', t);
  assert.notStrictEqual(plan1.assignments.find(a => a.period === '5').assignedTeacher.email, 'sub@school.edu', '2-opt must not move Sub onto P5 LUNCH');

  const envAvoid = bootstrap();
  envAvoid.call('savePortalSettings', {
    scheduleChips: [{ id: 'TUTOR', code: 'TUTOR', label: 'Tutoring', tag: 'TUTOR', color: 'amber', behavior: 'PREP', selfClaim: 'ALLOW', autoSchedule: 'AVOID', isBreak: true }]
  });
  setSmallRoster(envAvoid, [
    makeTeacher('absent@school.edu', 'Absent Teacher', 'History', { 1: 'US History - Rm 220', 2: 'World History - Rm 220', 5: 'English 10 - Rm 112' }),
    makeTeacher('sub@school.edu', 'Building Sub', 'Substitute', { 1: 'PREP', 2: 'PREP', 5: 'TUTOR' }, { role: 'SUB', exemptReason: '[SUB_DAYS:MON,TUE,WED,THU,FRI] Full Sub' }),
    makeTeacher('hist@school.edu', 'History Teacher', 'History', { 1: 'PREP', 2: 'Civics - Rm 220', 5: 'PREP' }),
    makeTeacher('eng@school.edu', 'English Teacher', 'English', { 1: 'PREP', 2: 'PREP', 5: 'PREP' })
  ]);
  envAvoid.call('createCoverageSlot', 'Absent Teacher', '1', 'US History - Rm 220', t);
  envAvoid.call('createCoverageSlot', 'Absent Teacher', '5', 'English 10 - Rm 112', t);
  const planAvoid = envAvoid.call('autoScheduleCoveragePlan', t);
  assert.notStrictEqual(planAvoid.assignments.find(a => a.period === '5').assignedTeacher.email, 'sub@school.edu', '2-opt must not move Sub onto P5 AVOID chip');

  // Genuine 2-opt swap (P2 t_b <-> P5 t_a) preserves role/isSub & refreshes sibling P1 (t_a) pacing/warnings
  const env2 = bootstrap();
  setSmallRoster(env2, [
    makeTeacher('absent1@school.edu', 'Absent One', 'Math', { 1: 'Math - Rm 999', 2: 'PREP', 5: 'Art - Rm 300' }),
    makeTeacher('absent2@school.edu', 'Absent Two', 'English', { 1: 'PREP', 2: 'World Lit - Rm 112', 5: 'PREP' }),
    makeTeacher('t_a@school.edu', 'Alpha Teacher', 'English', { 1: 'PREP', 2: 'PREP', 3: 'PREP', 4: 'LUNCH', 5: 'PREP', 6: 'PREP', 7: 'Eng - Rm 112', 8: 'Art - Rm 300', 9: 'PREP' }),
    makeTeacher('t_b@school.edu', 'Beta Teacher', 'History', { 1: 'Hist - Rm 220', 2: 'PREP', 3: 'Hist - Rm 220', 4: 'LUNCH', 5: 'DUTY_OFFICE', 6: 'PREP', 7: 'Hist - Rm 220', 8: 'PREP', 9: 'PREP' })
  ]);
  env2.call('createCoverageSlot', 'Absent One', '1', 'Math - Rm 999', t);
  env2.call('createCoverageSlot', 'Absent Two', '2', 'World Lit - Rm 112', t);
  env2.call('createCoverageSlot', 'Absent One', '5', 'Art - Rm 300', t);
  const plan2 = env2.call('autoScheduleCoveragePlan', t);
  const assigned = plan2.assignments.filter(a => a.status === 'ASSIGNED');
  assert.strictEqual(assigned.length, 3);
  assert.strictEqual(assigned.find(a => a.period === '2').assignedTeacher.email, 't_a@school.edu', '2-opt swaps Alpha Teacher onto P2 English');
  assert.strictEqual(assigned.find(a => a.period === '5').assignedTeacher.email, 't_b@school.edu', '2-opt swaps Beta Teacher onto P5');
  assigned.forEach(a => {
    assert.strictEqual(a.assignedTeacher.role, 'TEACHER');
    assert.strictEqual(a.assignedTeacher.isSub, false);
  });
  const taSlots = assigned.filter(a => a.assignedTeacher.email === 't_a@school.edu');
  assert.strictEqual(taSlots.length, 2);
  assert.ok(taSlots.every(a => a.warnings.some(w => /2 classes/.test(w))), 'Sibling P1 reflects multi-coverage warning after swap');
});

test('[BUG-42] autoSchedule EXCLUDE chips are never auto-scheduled or recommended and AVOID tiers below PREP', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', {
    scheduleChips: [
      { id: 'IEP', code: 'IEP', label: 'IEP Block', tag: 'IEP', color: 'rose', behavior: 'PREP', selfClaim: 'ALLOW', autoSchedule: 'EXCLUDE', isBreak: true },
      { id: 'TUTOR', code: 'TUTOR', label: 'Tutoring', tag: 'TUTOR', color: 'amber', behavior: 'PREP', selfClaim: 'ALLOW', autoSchedule: 'AVOID', isBreak: true }
    ]
  });
  setSmallRoster(env, [
    makeTeacher('absent@school.edu', 'Absent One', 'Science', { 1: 'Bio - Rm 101', 2: 'Bio - Rm 101' }),
    makeTeacher('iep@school.edu', 'IEP Only', 'Science', { 1: 'IEP', 2: 'Bio - Rm 101' }),
    makeTeacher('tutor@school.edu', 'Tutor Avoid', 'Science', { 1: 'Bio - Rm 101', 2: 'TUTOR' }),
    makeTeacher('prep@school.edu', 'Prep Teacher', 'English', { 1: 'English - Rm 112', 2: 'PREP' })
  ]);
  env.call('createCoverageSlot', 'Absent One', '1', 'Bio - Rm 101', t);
  env.call('createCoverageSlot', 'Absent One', '2', 'Bio - Rm 101', t);
  const plan = env.call('autoScheduleCoveragePlan', t);
  const p1 = plan.assignments.find(a => a.period === '1');
  const p2 = plan.assignments.find(a => a.period === '2');
  assert.strictEqual(p1.status, 'NO_CANDIDATE', 'EXCLUDE chip teacher must not be auto-scheduled even when sole non-busy staff');
  assert.strictEqual(p1.assignedTeacher, null);
  assert.strictEqual(p2.assignedTeacher.email, 'prep@school.edu', 'PREP teacher outranks AVOID chip teacher');

  // Optimality advisory must also exclude IEP (EXCLUDE)
  const p1Slot = env.call('getDashboardData').slots.find(s => s.period === '1');
  env.call('assignCoverageSlot', p1Slot.offerId, 'prep@school.edu', { override: true, acknowledgeWarnings: true });
  const p1After = env.call('getDashboardData').slots.find(s => s.period === '1');
  assert.strictEqual(p1After.optimizationAdvisory, null, 'evaluateSlotOptimality_ must not recommend EXCLUDE chip teacher');
});

test('[BUG-43] applyAutoSchedulePlan gates dutyBlock on override, keeps [ASSIGN_BY:] tag intact, and signals PLAN_PARTIAL', () => {
  const env = bootstrap();
  const t = today();
  const longLoc = 'AP Honors Organic Chemistry Lab Seminar & Practicum Suite — North Science Wing Building Room 101-A Annex Extra';
  env.call('createCoverageSlot', 'Alice Doe', '1', 'Bio - Rm 101', t);
  env.call('createCoverageSlot', 'Alice Doe', '8', longLoc, t);
  const slots = env.call('getDashboardData').slots;
  const p1 = slots.find(s => s.period === '1');
  const p8 = slots.find(s => s.period === '8');

  // fnguyen: P1 = PREP, P8 = DUTY_CAF
  const partial = env.call('applyAutoSchedulePlan', [
    { offerId: p1.offerId, teacherEmail: T('fnguyen'), override: false },
    { offerId: p8.offerId, teacherEmail: T('fnguyen'), override: false, acknowledgeWarnings: true }
  ]);
  assert.strictEqual(partial.ok, true);
  assert.strictEqual(partial.status, 'PLAN_PARTIAL');
  assert.strictEqual(partial.successCount, 1);
  assert.strictEqual(partial.failedCount, 1);
  assert.ok(/1 skipped:/i.test(partial.message), partial.message);
  assert.strictEqual(partial.data.slots.find(s => s.offerId === p8.offerId).isOpen, true);

  // Applying with override: true succeeds and keeps intact [ASSIGN_BY:...] tag on long location
  const ov = env.call('applyAutoSchedulePlan', [
    { offerId: p8.offerId, teacherEmail: T('fnguyen'), override: true, acknowledgeWarnings: true }
  ]);
  assert.strictEqual(ov.ok, true);
  assert.strictEqual(ov.status, 'PLAN_APPLIED');
  const ledger = env.call('getActivityLedger', 20);
  const p8Entry = ledger.find(e => e.offerId === p8.offerId && e.action === 'ASSIGN');
  assert.ok(p8Entry, 'Long-location auto-assign parsed cleanly as ASSIGN in Activity Ledger');
  assert.strictEqual(p8Entry.actorEmail, ADMIN);
});

test('[BUG-50] clearBellCycleMemo_ invalidates _memoCellRules_ when custom scheduleChips change', () => {
  const env = bootstrap();
  const t = today(); // Wednesday 2026-10-14
  env.call('saveTeacherScheduleRow', makeTeacher(T('adoe'), 'Alice Doe', 'Science', { 4: 'WED: PLC / PREP' }));
  const before = env.call('getMasterScheduleData', t).teachers.find(x => x.email === T('adoe'));
  assert.strictEqual(before.periodMeta['4'].kind, 'CLASS');

  env.call('savePortalSettings', {
    scheduleChips: [{ id: 'PLC', code: 'PLC', label: 'PLC', tag: 'PLC', color: 'indigo', behavior: 'PREP', selfClaim: 'ALLOW', autoSchedule: 'PREFER', isBreak: true }]
  });
  const after = env.call('getMasterScheduleData', t).teachers.find(x => x.email === T('adoe'));
  assert.strictEqual(after.periodMeta['4'].kind, 'PREP', 'periodMeta.kind must reflect updated chip behavior');
});

test('[BUG-55] buildExemptionObject_ recognizes Exempt_Until-only rows in Master_Schedule', () => {
  const env = bootstrap();
  const t = today();
  const until = addDays(t, 3);
  const sheet = env.ss.getSheetByName('Master_Schedule');
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 17).getValues();
  const idx = rows.findIndex(r => String(r[0]).trim().toLowerCase() === T('egarcia'));
  assert.ok(idx !== -1);
  sheet.getRange(idx + 2, 15, 1, 3).setValues([['', "'" + until, '']]);

  env.call('createCoverageSlot', 'Alice Doe', '3', 'Bio - Rm 101', t);
  const dash = env.as(T('egarcia')).call('getDashboardData');
  assert.strictEqual(dash.slots[0].myEval.code, 'STATUS_EXEMPT');
  assert.strictEqual(dash.slots[0].myEval.exemption.until, until);
  const ctx = env.ctx.loadContext_(ADMIN);
  const expired = env.ctx.buildExemptionObject_(ctx.roster.byEmail[T('egarcia')], addDays(until, 1));
  assert.strictEqual(expired.state, 'EXPIRED');
});

test('[BUG-56] prevPeriodRoom and nextPeriodRoom walk getActivePeriodKeys_ instead of hardcoded 17-period PERIODS', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', { maxPeriods: '9', includeHomeroom: false });
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', '9']);
  const slots = env.call('getDashboardData').slots;
  const p1 = slots.find(s => s.period === '1');
  const p9 = slots.find(s => s.period === '9');
  const c1 = env.call('getAssignmentCandidates', p1.offerId).candidates.find(c => c.email === T('egarcia'));
  const c9 = env.call('getAssignmentCandidates', p9.offerId).candidates.find(c => c.email === T('egarcia'));
  assert.strictEqual(c1.evaluation.prevPeriodRoom, null, 'Disabled HR must not leak as P1 prevPeriodRoom');
  assert.strictEqual(c9.evaluation.nextPeriodRoom, null, 'Inactive P10 must not leak as P9 nextPeriodRoom');

  env.call('savePortalSettings', { maxPeriods: '10', includeHomeroom: true });
  const c1On = env.call('getAssignmentCandidates', p1.offerId).candidates.find(c => c.email === T('egarcia'));
  const c9On = env.call('getAssignmentCandidates', p9.offerId).candidates.find(c => c.email === T('egarcia'));
  assert.strictEqual(c1On.evaluation.prevPeriodRoom.period, 'HR');
  assert.strictEqual(c9On.evaluation.nextPeriodRoom.period, '10');
});

test('[BUG-57] BellCycle prefers explicit optCfg over PortalSettings defaults and returns None for 1-period pmRangeLabel', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', { maxPeriods: '10', includeHomeroom: true, halfDayMaxPeriod: '5', halfDayDismissalMode: 'DISMISS_PM' });
  const keys = env.call('getActivePeriodKeys_', { maxPeriods: '6', includeHomeroom: false });
  assert.deepStrictEqual(keys, ['1', '2', '3', '4', '5', '6']);

  const info = env.call('resolveBellCycleForDate_', t, {
    mode: 'A_B', maxPeriods: '6', includeHomeroom: false, halfDayMaxPeriod: '3', halfDayDismissalMode: 'SHORTENED_ALL'
  });
  assert.strictEqual(info.maxPeriods, '6');
  assert.strictEqual(info.includeHomeroom, false);
  assert.strictEqual(info.halfDayMaxPeriod, '3');
  assert.strictEqual(info.halfDayDismissalMode, 'SHORTENED_ALL');
  assert.deepStrictEqual(info.activePeriods, ['1', '2', '3', '4', '5', '6']);

  const onePeriod = env.call('resolveBellCycleForDate_', t, { mode: 'MON_FRI', maxPeriods: '1', includeHomeroom: false });
  assert.strictEqual(onePeriod.pmRangeLabel, 'None');
});

test('[BUG-60] autoScheduleCoveragePlan checks assignedTeacher.email non-vacuously on lab day', () => {
  const env = bootstrap();
  const thu = '2026-10-15';
  env.call('createCoverageSlot', 'Alice Doe', '6', 'Rm 101', thu);
  const plan = env.call('autoScheduleCoveragePlan', thu);
  const p6 = (plan.assignments || []).find(a => a.period === '6');
  assert.ok(p6 && p6.assignedTeacher && p6.assignedTeacher.email, 'assignedTeacher.email must exist');
  assert.strictEqual(p6.candidateEmail, undefined, 'Legacy candidateEmail field does not exist');
  assert.notStrictEqual(p6.assignedTeacher.email, T('rkowalski'));
  assert.ok(!p6.alternatives.some(c => c.email === T('rkowalski')));
  const rkCand = p6.allCandidates.find(c => c.email === T('rkowalski'));
  assert.strictEqual(rkCand.hardBlock, true);
});

test('[BUG-68] evaluateSlotOptimality_ ranks PREP ahead of LUNCH and gates losesLastPrep on PREP/FREE', () => {
  const env = bootstrap();
  const t = today();
  setSmallRoster(env, [
    makeTeacher('absent@school.edu', 'Absent Teacher', 'Math', { 3: 'Algebra - Rm 204', 8: 'Geometry - Rm 204' }),
    makeTeacher('curr_lunch@school.edu', 'Current Lunch', 'English', { 1: 'Eng - Rm 112', 2: 'Eng - Rm 112', 3: 'LUNCH', 4: 'Eng - Rm 112', 5: 'Eng - Rm 112', 6: 'Eng - Rm 112', 7: 'Eng - Rm 112', 8: 'DUTY_CAF', 9: 'Eng - Rm 112' }),
    makeTeacher('alt_lunch@school.edu', 'HighRL Lunch', 'Math', { 1: 'PREP', 2: 'Algebra - Rm 204', 3: 'LUNCH', 4: 'PREP', 5: 'PREP', 6: 'PREP', 7: 'PREP', 8: 'Algebra - Rm 204', 9: 'PREP' }),
    makeTeacher('alt_prep@school.edu', 'Clean Prep', 'Arts', { 1: 'Art - Rm 300', 2: 'Art - Rm 300', 3: 'PREP', 4: 'LUNCH', 5: 'Art - Rm 300', 6: 'PREP', 7: 'Art - Rm 300', 8: 'PREP', 9: 'PREP' })
  ]);
  env.call('createCoverageSlot', 'Absent Teacher', '3', 'Algebra - Rm 204', t);
  env.call('createCoverageSlot', 'Absent Teacher', '8', 'Geometry - Rm 204', t);
  const slots = env.call('getDashboardData').slots;
  env.call('assignCoverageSlot', slots.find(s => s.period === '3').offerId, 'curr_lunch@school.edu', { acknowledgeWarnings: true });
  env.call('assignCoverageSlot', slots.find(s => s.period === '8').offerId, 'curr_lunch@school.edu', { acknowledgeWarnings: true });

  const after = env.call('getDashboardData').slots;
  const p3 = after.find(s => s.period === '3');
  const p8 = after.find(s => s.period === '8');
  assert.strictEqual(p3.optimizationAdvisory.recommendedEmail, 'alt_prep@school.edu', 'PREP candidate must beat higher-affinity LUNCH candidate');
  assert.ok(!p3.optimizationAdvisory.issues.some(i => /only Prep period/i.test(i)), 'LUNCH cover must not report losesLastPrep');
  assert.ok(p8.optimizationAdvisory, 'P8 duty cover has a clean advisory candidate');
  assert.ok(!p8.optimizationAdvisory.issues.some(i => /only Prep period/i.test(i)), 'DUTY_CAF cover must not report losesLastPrep');
});

test('[BUG-69] custom chip with behavior PREP and selfClaim BLOCK classifies into availableDuty and non-Prep note', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', {
    scheduleChips: [{ id: 'PLC', code: 'PLC', label: 'PLC Duty', tag: 'PLC', color: 'orange', behavior: 'PREP', selfClaim: 'BLOCK', autoSchedule: 'EXCLUDE', isBreak: true }]
  });
  env.call('saveTeacherScheduleRow', makeTeacher(T('egarcia'), 'Elena Garcia', 'World Languages', { 3: 'PLC' }));
  env.call('createCoverageSlot', 'Alice Doe', '3', 'Bio - Rm 101', t);

  const avail = env.call('getStaffAvailabilityByPeriod', '3', t);
  assert.ok(avail.availableDuty.some(x => x.email === T('egarcia')), 'PLC (behavior PREP, selfClaim BLOCK) must be in availableDuty');
  assert.ok(!avail.availablePrep.some(x => x.email === T('egarcia')), 'Must not be in availablePrep');

  const egarciaSlot = env.as(T('egarcia')).call('getDashboardData').slots[0];
  assert.strictEqual(egarciaSlot.myEval.code, 'STATUS_CONFLICT_DUTY');
  assert.strictEqual(egarciaSlot.myEval.dutyBlock, true);
  assert.notStrictEqual(egarciaSlot.myEval.note, 'Available (Prep)');
  assert.strictEqual(env.call('claimCoverageSlot', egarciaSlot.offerId, '', {}).status, 'BLOCKED');
});

test('[BUG-70] buildRecommenderProfile_ ignores released/lost CLAIMs, strips [ASSIGN_BY:], and avoids archive double-count', () => {
  const env = bootstrap();
  const t = today();
  env.call('createCoverageSlot', 'Alice Doe', '1', 'Biology - Rm 101', t);
  env.call('createCoverageSlot', 'Brian Smith', '3', 'Geometry - Rm 204', t);
  env.call('createCoverageSlot', 'Alice Doe', '5', 'Chemistry - Rm 101', t);
  const slots = env.call('getDashboardData').slots;
  const s1 = slots.find(s => s.period === '1');
  const s3 = slots.find(s => s.period === '3');
  const s5 = slots.find(s => s.period === '5');

  // Admin assign s1 -> writes [ASSIGN_BY:...] tag in Event_Log
  const assignS1 = env.call('assignCoverageSlot', s1.offerId, T('egarcia'), { override: true, acknowledgeWarnings: true });
  assert.strictEqual(assignS1.ok, true);
  // fnguyen claims then releases s3 -> RELEASED offer must not count
  env.as(T('fnguyen')).call('claimCoverageSlot', s3.offerId, '', {});
  env.as(ADMIN).call('releaseCoverageSlot', s3.offerId);
  // fnguyen wins s5, then append a lost-race CLAIM row for cjones directly in Event_Log
  env.as(T('fnguyen')).call('claimCoverageSlot', s5.offerId, '', {});
  env.ss.getSheetByName('Event_Log').appendRow([new Date(), t, s5.offerId, 'Alice Doe', '5', 'Chemistry - Rm 101', 'CLAIM', T('cjones'), 'Clara Jones']);
  env.ss.recompute();

  const ctx = env.ctx.loadContext_(ADMIN);
  const profile = env.ctx.buildRecommenderProfile_(ctx);
  assert.strictEqual(profile.teachers[T('egarcia')].roomCounts['Biology - Rm 101'], 1, 'Clean room key stored without [ASSIGN_BY:...]');
  assert.strictEqual(profile.teachers[T('fnguyen')].totalClaims, 1, 'Released claim excluded from totalClaims');
  assert.strictEqual(profile.teachers[T('cjones')].totalClaims, 0, 'Lost-race claim excluded from totalClaims');

  // Fallback path when ctx.slots is absent (reads Event_Log directly)
  const noSlotsCtx = Object.assign({}, ctx, { slots: null, _rlProfile: null });
  const fbProfile = env.ctx.buildRecommenderProfile_(noSlotsCtx);
  assert.strictEqual(fbProfile.teachers[T('egarcia')].roomCounts['Biology - Rm 101'], 1);
  assert.strictEqual(fbProfile.teachers[T('fnguyen')].totalClaims, 1);
  assert.strictEqual(fbProfile.teachers[T('cjones')].totalClaims, 0);

  // Overlapping offerId in Historical_Archive must not double-count
  env.ss.getSheetByName('Historical_Archive').appendRow([t, s5.offerId, 'Alice Doe', '5', 'Chemistry - Rm 101', T('fnguyen'), 'Franklin Nguyen']);
  env.ctx.invalidateArchiveSummaryCache_();
  const dedupCtx = Object.assign({}, ctx, { _rlProfile: null });
  const dedupProfile = env.ctx.buildRecommenderProfile_(dedupCtx);
  const fnRow = dedupProfile.teachers[T('fnguyen')];
  assert.strictEqual(fnRow.totalCompleted + fnRow.totalClaims, 1, 'Archived offerId is not double-counted against ctx.slots');

  const openBio = { dateStr: t, offerId: 'BIO_NEXT', period: '6', absentTeacher: 'Alice Doe', location: 'Biology - Rm 101', isOpen: true };
  const ev = env.ctx.evaluateTeacherForSlot_(ctx, T('egarcia'), openBio);
  const rl = env.ctx.scoreCandidateBandit_(ctx, T('egarcia'), ev, openBio);
  assert.ok(rl.reasons.some(r => /Room Familiarity/i.test(r)), 'Room Familiarity matches prior admin-assigned room');
});
