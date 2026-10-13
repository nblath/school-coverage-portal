/**
 * Suite: RL recommendation optimality evals & non-optimal coverage advisories (`tests/suites/10-rl-optimality-evals.test.js`)
 *
 * Anti-backslide evals for the contextual-bandit recommender, the global auto-scheduler (greedy + 2-opt),
 * and the severity-graded, silenceable "non-optimal coverage" advisories shown to admins on the board.
 * Thresholds were calibrated against the 20-teacher sample roster; a drop below them is a regression.
 */
const { test, assert, bootstrap, today, addDays, T } = require('../harness');

const ADMIN = 'admin@school.edu';

function scoreFor(env, email, period, valueOverride) {
  const ctx = env.ctx.loadContext_(ADMIN);
  const teacher = ctx.roster.byEmail[email];
  if (valueOverride !== undefined) teacher.periods[period] = valueOverride;
  const slot = { dateStr: ctx.today, offerId: 'EVAL_' + period, absentTeacher: 'Nobody Absent', period: period, location: 'Rm 999', isOpen: true, coveringEmail: 'OPEN', coveringName: 'Unassigned' };
  const ev = env.ctx.evaluateTeacherForSlot_(ctx, email, slot);
  return { ev, rl: env.ctx.scoreCandidateBandit_(ctx, email, ev, slot) };
}

function slotFor(env, absent, period) {
  return env.call('getDashboardData').slots.find(s => s.absentTeacher === absent && s.period === period);
}

function assign(env, offerId, email) {
  const res = env.call('assignCoverageSlot', offerId, email, { acknowledgeWarnings: true, override: true });
  assert.ok(res.ok, res.message);
  return res;
}

// ---------------------------------------------------------------------------- 1. Custom chip scoring parity
test('eval: custom chip autoSchedule tiers score on par with built-in PREP / DUTY_OFFICE and order PREFER > SECONDARY > AVOID > EXCLUDE', () => {
  const env = bootstrap();
  env.call('savePortalSettings', {
    scheduleChips: [
      { id: 'PLC', code: 'PLC', label: 'PLC Meeting', tag: 'PLC', color: 'indigo', behavior: 'PREP', selfClaim: 'ALLOW', autoSchedule: 'PREFER', isBreak: true },
      { id: 'MENTOR', code: 'MENTOR', label: 'Mentoring', tag: 'MENTOR', color: 'teal', behavior: 'DUTY_OFFICE', selfClaim: 'ALLOW', autoSchedule: 'SECONDARY', isBreak: false },
      { id: 'TUTOR', code: 'TUTOR', label: 'Tutoring', tag: 'TUTOR', color: 'amber', behavior: 'PREP', selfClaim: 'WARN', autoSchedule: 'AVOID', isBreak: true },
      { id: 'IEP', code: 'IEP', label: 'IEP Block', tag: 'IEP', color: 'rose', behavior: 'PREP', selfClaim: 'ALLOW', autoSchedule: 'EXCLUDE', isBreak: true }
    ]
  });
  // Hannah Kim P4 is PREP and P3 is DUTY_OFFICE in the sample roster.
  const prep = scoreFor(env, T('hkim'), '4').rl.rlScore;
  const plc = scoreFor(env, T('hkim'), '4', 'PLC').rl.rlScore;
  const office = scoreFor(env, T('hkim'), '3').rl.rlScore;
  const mentor = scoreFor(env, T('hkim'), '3', 'MENTOR').rl.rlScore;
  const tutor = scoreFor(env, T('hkim'), '4', 'TUTOR').rl.rlScore;
  const iep = scoreFor(env, T('hkim'), '4', 'IEP').rl.rlScore;

  assert.ok(Math.abs(plc - prep) <= 3, `PREFER custom chip (${plc}) should score on par with built-in PREP (${prep})`);
  assert.ok(Math.abs(mentor - office) <= 3, `SECONDARY custom chip (${mentor}) should score on par with built-in DUTY_OFFICE (${office})`);
  assert.ok(plc > tutor && tutor > iep, `tier order PREFER (${plc}) > AVOID (${tutor}) > EXCLUDE (${iep})`);
  assert.ok(plc - tutor >= 15, 'AVOID is a meaningful penalty versus PREFER');
});

// ---------------------------------------------------------------------------- 2. Ranking quality & non-punitive guarantees
test('eval: top recommendations are clean (no double-book / duty / exemption / 4+ streak) whenever a clean teacher exists', () => {
  const env = bootstrap();
  const t = today();
  const periods = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  env.call('createTeacherAbsenceDay', T('bsmith'), t, periods);
  const slots = env.call('getDashboardData').slots;
  let checked = 0;
  slots.forEach(s => {
    const res = env.call('getAssignmentCandidates', s.offerId);
    const clean = res.candidates.filter(c => !c.evaluation.hardBlock && !c.evaluation.dutyBlock && !c.evaluation.isExempt &&
      !(c.rl.pacing && c.rl.pacing.createsLongStreak) && c.evaluation.scheduleKind !== 'LUNCH');
    if (!clean.length) return;
    const top = res.topRecommended[0];
    assert.ok(top, 'a top recommendation exists for ' + s.periodLabel);
    const topCand = res.candidates.find(c => c.email === top.email);
    assert.ok(!topCand.evaluation.hardBlock && !topCand.evaluation.dutyBlock && !topCand.evaluation.isExempt,
      `${s.periodLabel}: top pick ${top.name} must not be blocked/exempt`);
    assert.ok(!(topCand.rl.pacing && topCand.rl.pacing.createsLongStreak), `${s.periodLabel}: top pick avoids a 4+ period streak when clean options exist`);
    const tier1 = clean.filter(c => ['PREP', 'FREE'].includes(c.evaluation.scheduleKind));
    if (tier1.length) {
      assert.ok(['PREP', 'FREE'].includes(topCand.evaluation.scheduleKind), `${s.periodLabel}: a free Prep teacher is preferred over secondary (office duty) tiers`);
      const bestTier1 = Math.max.apply(null, tier1.map(c => c.rl.score));
      assert.ok(topCand.rl.score >= bestTier1, `${s.periodLabel}: top pick scores at least as high as every clean Prep candidate`);
    }
    checked++;
  });
  assert.ok(checked >= 6, 'evaluated a representative spread of periods (' + checked + ')');
});

test('eval: RL is non-punitive — heavy past coverage never lowers a teacher\'s score (RULE 4)', () => {
  const env = bootstrap();
  const t = today();
  const before = scoreFor(env, T('egarcia'), '3').rl.rlScore;
  const arch = env.ss.getSheetByName('Historical_Archive');
  for (let i = 1; i <= 10; i++) arch.appendRow([addDays(t, -i - 1), 'HIST_' + i, 'Alice Doe', String((i % 9) + 1), 'Biology - Rm 101', T('egarcia'), 'Elena Garcia']);
  const after = scoreFor(env, T('egarcia'), '3');
  assert.ok(after.rl.rlScore >= before - 1, `10 prior coverages must not reduce score (${before} → ${after.rl.rlScore})`);
  assert.ok(!after.rl.reasons.some(r => /penalt/i.test(r) && /cover/i.test(r)), 'no coverage-count penalty reason surfaced');
});

// ---------------------------------------------------------------------------- 3. Global auto-scheduler quality
test('eval: auto-scheduler plan quality on a 13-slot heavy day (fill rate, no conflicts, avg affinity, zero post-apply advisories)', () => {
  const env = bootstrap();
  const t = today();
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', '2', '5', '7', '8']);
  env.call('createTeacherAbsenceDay', T('bsmith'), t, ['1', '3', '4']);
  env.call('createTeacherAbsenceDay', T('gpatel'), t, ['1', '3', '5', '8', '9']);

  const plan = env.call('autoScheduleCoveragePlan', t, []);
  assert.ok(plan.ok);
  assert.strictEqual(plan.totalSlots, 13);
  assert.ok(plan.assignedCount >= 12, 'fills at least 12 of 13 slots (got ' + plan.assignedCount + ')');
  assert.ok(plan.avgRlScore >= 75, 'average RL affinity stays >= 75 (got ' + plan.avgRlScore + ')');

  const picked = plan.assignments.filter(p => p.assignedTeacher);
  const byPeriod = {};
  const perTeacher = {};
  picked.forEach(p => {
    const key = p.period + '|' + p.assignedTeacher.email;
    assert.ok(!byPeriod[key], 'no teacher double-booked within a period: ' + key);
    byPeriod[key] = true;
    perTeacher[p.assignedTeacher.email] = (perTeacher[p.assignedTeacher.email] || 0) + 1;
  });
  // A 4+ period streak is only acceptable when no clean, not-yet-used teacher was free in that period.
  picked.filter(p => p.assignedTeacher.pacing && p.assignedTeacher.pacing.createsLongStreak).forEach(p => {
    const cands = env.call('getAssignmentCandidates', p.offerId).candidates;
    const spare = cands.filter(c => !byPeriod[p.period + '|' + c.email] && perTeacher[c.email] === undefined &&
      !c.evaluation.hardBlock && !c.evaluation.dutyBlock && !c.evaluation.isExempt && c.evaluation.scheduleKind !== 'LUNCH' &&
      !(c.rl.pacing && c.rl.pacing.createsLongStreak));
    assert.strictEqual(spare.length, 0, `${p.periodLabel}: long streak chosen although clean teachers were free: ` + spare.map(c => c.name).join(', '));
  });
  const subEmails = [T('mcarter'), T('dbennett'), T('thayes')];
  assert.ok((perTeacher[T('mcarter')] || 0) >= 3, 'in-building substitute mcarter absorbs multiple periods first');
  const classroomLoads = Object.entries(perTeacher)
    .filter(([email]) => !subEmails.includes(email))
    .map(([, count]) => count);
  const maxClassroomLoad = classroomLoads.length ? Math.max.apply(null, classroomLoads) : 0;
  assert.ok(maxClassroomLoad <= 2, 'classroom teacher load remains balanced (max ' + maxClassroomLoad + ')');

  const applied = env.call('applyAutoSchedulePlan', picked.map(p => ({ offerId: p.offerId, teacherEmail: p.assignedTeacher.email })));
  assert.ok(applied.ok, applied.message);
  const advisories = applied.data.slots.filter(s => s.optimizationAdvisory && s.optimizationAdvisory.severityRank >= 2);
  assert.strictEqual(advisories.length, 0, 'an applied auto-plan should never be flagged MEDIUM/HIGH non-optimal: ' +
    advisories.map(s => s.periodLabel + ' ' + s.optimizationAdvisory.summary).join(' | '));
  assert.ok(applied.data.slots.every(s => s.isOpen || !s.isDoubleBooked), 'no double-booked coverage after apply');
});

// ---------------------------------------------------------------------------- 4. Non-optimal coverage advisories
test('eval: advisories are severity-graded, explain why, and recommend a cleaner teacher', () => {
  const env = bootstrap();
  const t = today();
  env.call('createTeacherAbsenceDay', T('bsmith'), t, ['1', '5', '8']);
  assign(env, slotFor(env, 'Brian Smith', '1').offerId, T('adoe'));     // Alice teaches Biology P1 → double-booked
  assign(env, slotFor(env, 'Brian Smith', '5').offerId, T('cjones'));   // Clara: lunch + 6-period marathon
  assign(env, slotFor(env, 'Brian Smith', '8').offerId, T('dlee'));     // David: office duty, healthy pacing

  const d = env.call('getDashboardData');
  const p1 = d.slots.find(s => s.period === '1');
  const p5 = d.slots.find(s => s.period === '5');
  const p8 = d.slots.find(s => s.period === '8');

  assert.ok(p1.optimizationAdvisory, 'double-booked coverage is flagged');
  assert.strictEqual(p1.optimizationAdvisory.severity, 'HIGH');
  assert.ok(/double-booked/i.test(p1.optimizationAdvisory.issues[0]));
  assert.ok(p1.optimizationAdvisory.recommendedEmail !== T('adoe'));
  assert.ok(p1.optimizationAdvisory.scoreDelta > 20, 'recommended teacher is substantially better');
  assert.ok(Array.isArray(p1.optimizationAdvisory.whyBetter) && p1.optimizationAdvisory.whyBetter.length > 0, 'explains why the alternative is better');

  assert.ok(p5.optimizationAdvisory, 'marathon coverage is flagged even when only lunch-period teachers are free');
  assert.strictEqual(p5.optimizationAdvisory.severity, 'HIGH');
  assert.ok(p5.optimizationAdvisory.issues.some(i => /back-to-back marathon/i.test(i)));

  assert.ok(p8.optimizationAdvisory, 'p8 coverage has advisory because in-building substitute is free');
  assert.strictEqual(p8.optimizationAdvisory.severity, 'MEDIUM');
  assert.strictEqual(p8.optimizationAdvisory.isSubSwap, true);
  assert.ok(p8.optimizationAdvisory.scoreDelta > 0, 'available substitute scores strictly higher RL affinity than classroom teacher on Prep');
  assert.ok(['mcarter@school.edu', 'dbennett@school.edu', 'thayes@school.edu'].includes(p8.optimizationAdvisory.recommendedEmail), 'recommends free in-building substitute');
  assert.ok(p8.optimizationAdvisory.issues.some(i => /building substitute.*unassigned this period/i.test(i)), 'reason explains swapping to unassigned building substitute to preserve teacher Prep');

  // Recommendation must itself be clean.
  const ctx = env.ctx.loadContext_(ADMIN);
  const s1 = ctx.slots.find(s => s.offerId === p1.offerId);
  const open = Object.assign({}, s1, { isOpen: true, coveringEmail: 'OPEN', coveringName: 'Unassigned' });
  const simCtx = Object.assign({}, ctx, { slots: ctx.slots.map(s => s.offerId === s1.offerId ? open : s) });
  const recEv = env.ctx.evaluateTeacherForSlot_(simCtx, p1.optimizationAdvisory.recommendedEmail, open);
  assert.ok(!recEv.hardBlock && !recEv.dutyBlock && !recEv.isExempt && (recEv.isSub || recEv.projectedCount === 1), 'recommended teacher is free, fresh and not exempt');

  // Verify that once p8 is swapped to Miles Carter, optimizationAdvisory becomes null
  const swapped = env.call('swapCoverageSlot', p8.offerId, T('mcarter'), { acknowledgeWarnings: true });
  assert.ok(swapped.ok);
  const p8After = env.call('getDashboardData').slots.find(s => s.period === '8');
  assert.strictEqual(p8After.optimizationAdvisory, null, 'substitute coverage has no advisory');

  // Even if Miles Carter covers 3 classes that day, 0 advisories and 0 2nd/3rd class warnings
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['2', '3']);
  assign(env, slotFor(env, 'Alice Doe', '2').offerId, T('mcarter'));
  assign(env, slotFor(env, 'Alice Doe', '3').offerId, T('mcarter'));
  const d3 = env.call('getDashboardData');
  const mSlots = d3.slots.filter(s => s.coveringEmail === T('mcarter'));
  assert.strictEqual(mSlots.length, 3, 'Miles Carter covers 3 classes today');
  mSlots.forEach(s => {
    assert.strictEqual(s.optimizationAdvisory, null, '0 advisories for sub covering 3 classes');
    assert.ok(!s.warnings || s.warnings.length === 0, '0 warnings for sub covering 3 classes');
  });
});

test('eval: MEDIUM advisory for a 2nd same-day coverage when a fresh prep teacher is free; teachers never see advisories', () => {
  const env = bootstrap();
  const t = today();
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['4', '8']);
  assign(env, slotFor(env, 'Alice Doe', '4').offerId, T('hkim'));  // Hannah Kim P4 PREP
  assign(env, slotFor(env, 'Alice Doe', '8').offerId, T('hkim'));  // Hannah Kim P8 PREP → 2nd coverage today
  const d = env.call('getDashboardData');
  const flagged = d.slots.filter(s => s.optimizationAdvisory);
  assert.ok(flagged.length >= 1, '2nd same-day coverage is flagged');
  flagged.forEach(s => {
    assert.ok(['MEDIUM', 'HIGH'].includes(s.optimizationAdvisory.severity), 'severity at least MEDIUM: ' + s.optimizationAdvisory.severity);
    assert.ok(s.optimizationAdvisory.issues.some(i => /2nd class today/i.test(i)), 'explains the 2nd-coverage load');
    assert.notStrictEqual(s.optimizationAdvisory.recommendedEmail, T('hkim'));
  });

  const teacherView = env.as(T('hkim')).call('getDashboardData');
  assert.ok(teacherView.slots.every(s => !s.optimizationAdvisory), 'advisories are admin-only');
  assert.throws(() => env.call('silenceOptimizationAdvisory', flagged[0].offerId, 'nope'), /admin/i, 'teachers cannot silence advisories');
  env.as(ADMIN);
});

test('eval: silencing an advisory (optional reason) hides it, is audited in the ledger, and a swap to the recommendation leaves no advisory', () => {
  const env = bootstrap();
  const t = today();
  env.call('createTeacherAbsenceDay', T('bsmith'), t, ['1', '5']);
  assign(env, slotFor(env, 'Brian Smith', '1').offerId, T('adoe'));
  assign(env, slotFor(env, 'Brian Smith', '5').offerId, T('cjones'));
  let d = env.call('getDashboardData');
  const p1 = d.slots.find(s => s.period === '1');
  const p5 = d.slots.find(s => s.period === '5');
  assert.ok(p1.optimizationAdvisory && p5.optimizationAdvisory);

  const res = env.call('silenceOptimizationAdvisory', p1.offerId, 'Teacher requested this period');
  assert.ok(res.ok, res.message);
  const s1 = res.data.slots.find(s => s.offerId === p1.offerId);
  assert.strictEqual(s1.optimizationAdvisory, null, 'silenced advisory no longer shown');
  assert.ok(s1.silencedAdvisory && s1.silencedAdvisory.reason === 'Teacher requested this period', 'silence reason retained');
  assert.ok(res.data.slots.find(s => s.offerId === p5.offerId).optimizationAdvisory, 'other advisories unaffected');

  const res2 = env.call('silenceOptimizationAdvisory', p5.offerId, '');
  assert.ok(res2.ok, 'reason is optional');
  assert.strictEqual(res2.data.slots.find(s => s.offerId === p5.offerId).silencedAdvisory.reason, 'Dismissed by administrator');

  const ledger = env.call('getActivityLedger', 50);
  const silences = ledger.filter(e => e.action === 'SILENCE_ADVISORY');
  assert.strictEqual(silences.length, 2, 'both dismissals are audited');
  assert.ok(silences.some(e => /Teacher requested/.test(e.location)));

  // Silence rows must not disturb the materialized view (still 2 covered slots, no phantom OPEN rows).
  d = env.call('getDashboardData');
  assert.strictEqual(d.slots.length, 2);
  assert.ok(d.slots.every(s => !s.isOpen));

  // A fresh OPEN on a re-opened slot gets a new Offer_ID, so an old silence never hides a new problem.
  const env2 = bootstrap();
  env2.call('createTeacherAbsenceDay', T('bsmith'), t, ['1']);
  const o = slotFor(env2, 'Brian Smith', '1');
  assign(env2, o.offerId, T('adoe'));
  const adv = env2.call('getDashboardData').slots[0].optimizationAdvisory;
  const swapped = env2.call('swapCoverageSlot', o.offerId, adv.recommendedEmail, { acknowledgeWarnings: true });
  assert.ok(swapped.ok, swapped.message);
  const after = swapped.data.slots.find(s => s.period === '1' && !s.isOpen);
  assert.notStrictEqual(after.offerId, o.offerId, 'swap re-issues Offer_ID (RULE 3)');
  assert.strictEqual(after.optimizationAdvisory, null, 'following the recommendation clears the advisory');
});

// ---------------------------------------------------------------------------- 5. Substitute availability, admin self-claim, guest ACL
test('41. Substitute Availability (Days-in-Building), Admin Self-Claim & Guest Domain ACL', () => {
  const env = bootstrap();

  // 1. Seeded Substitutes (Miles Carter, Diana Bennett, Trevor Hayes)
  const ctx = env.ctx.loadContext_(ADMIN);
  const slotMon = { dateStr: '2026-10-12', period: '1', offerId: 'TEST_MON_1', absentTeacher: 'Alice Doe', isOpen: true, coveringEmail: 'OPEN', coveringName: 'Unassigned' };
  const dMonBennett = env.ctx.evaluateTeacherForSlot_(ctx, T('dbennett'), slotMon);
  assert.strictEqual(ctx.roster.byEmail[T('dbennett')].subSchedule.availableOnDate, true);
  assert.strictEqual(dMonBennett.isExempt, false);
  assert.strictEqual(dMonBennett.code, 'STATUS_AVAILABLE');

  const slotTue = { dateStr: '2026-10-13', period: '1', offerId: 'TEST_TUE_1', absentTeacher: 'Alice Doe', isOpen: true, coveringEmail: 'OPEN', coveringName: 'Unassigned' };
  const dTueBennett = env.ctx.evaluateTeacherForSlot_(ctx, T('dbennett'), slotTue);
  assert.strictEqual(dTueBennett.isExempt, true);
  assert.ok(dTueBennett.exemption && dTueBennett.exemption.label.includes('Sub Not In Building'));

  const dTueHayes = env.ctx.evaluateTeacherForSlot_(ctx, T('thayes'), slotTue);
  assert.strictEqual(dTueHayes.isExempt, false);
  assert.strictEqual(dTueHayes.code, 'STATUS_AVAILABLE');

  // 2. Adding a New Substitute via saveTeacherScheduleRow
  const saveRes = env.call('saveTeacherScheduleRow', {
    email: 'kpark@school.edu',
    name: 'Kevin Park',
    department: 'Substitute',
    role: 'SUB',
    subDays: ['WED', 'FRI'],
    subStart: '2026-10-01',
    subUntil: '2026-12-31',
    subNote: 'Retired Physics Sub',
    periods: { HR: '', 1: 'PREP', 2: 'PREP', 3: 'PREP', 4: 'LUNCH', 5: 'PREP', 6: 'PREP', 7: 'PREP', 8: 'PREP', 9: 'PREP' }
  });
  assert.ok(saveRes.ok);

  const updatedCtx = env.ctx.loadContext_(ADMIN);
  const slotWed = { dateStr: '2026-10-14', period: '1', offerId: 'TEST_WED_1', absentTeacher: 'Alice Doe', isOpen: true, coveringEmail: 'OPEN', coveringName: 'Unassigned' };
  const evWed = env.ctx.evaluateTeacherForSlot_(updatedCtx, 'kpark@school.edu', slotWed);
  assert.strictEqual(evWed.isExempt, false);
  assert.strictEqual(evWed.code, 'STATUS_AVAILABLE');

  const slotThu = { dateStr: '2026-10-15', period: '1', offerId: 'TEST_THU_1', absentTeacher: 'Alice Doe', isOpen: true, coveringEmail: 'OPEN', coveringName: 'Unassigned' };
  const evThu = env.ctx.evaluateTeacherForSlot_(updatedCtx, 'kpark@school.edu', slotThu);
  assert.strictEqual(evThu.isExempt, true);
  assert.ok(evThu.exemption && evThu.exemption.label.includes('Sub Not In Building'));

  // 3. Admin Self-Claim (claimCoverageSlot) & Pub/Sub Board Revision Token
  env.as('admin@school.edu');
  const revBefore = env.call('getBoardRevision').revision;
  const abs = env.call('createTeacherAbsenceDay', T('adoe'), today(), ['1']);
  const revAfter = env.call('getBoardRevision').revision;
  assert.notStrictEqual(revAfter, revBefore, 'Board revision token should advance after Event_Log mutation');
  const offerId = abs.data.slots[0].offerId;
  const claimRes = env.call('claimCoverageSlot', offerId, 'Portal Coordinator', { acknowledgeWarnings: true });
  assert.strictEqual(claimRes.ok, true);
  assert.strictEqual(claimRes.status, 'CLAIMED');

  // 4. Absent teacher viewing another teacher's slot during their unposted Lunch/Prep period is blocked as 'Absent Today'
  env.call('createCoverageSlot', 'Brian Smith', '4', 'Algebra I - Rm 204', today());
  const adoeDash = env.as(T('adoe')).call('getDashboardData');
  const bsmithP4 = adoeDash.slots.find(s => s.absentTeacher === 'Brian Smith' && s.period === '4');
  assert.ok(bsmithP4 && bsmithP4.myEval, 'Alice Doe should receive myEval for Brian Smith Period 4');
  assert.strictEqual(bsmithP4.myEval.hardBlock, true, 'Absent teacher must be hard-blocked even during their unposted Lunch period');
  assert.strictEqual(bsmithP4.myEval.code, 'STATUS_CONFLICT_BUSY');
  assert.strictEqual(bsmithP4.myEval.flags.length, 1);
  assert.strictEqual(bsmithP4.myEval.flags[0].label, 'Absent Today');

  // 5. Unauthenticated Guest Domain ACL Block
  env.as('admin@school.edu');
  env.call('savePortalSettings', { allowedDomains: 'school.edu' });
  const guestRole = (env.ctx.RBAC || env.ctx.__exports.RBAC).resolveRole('', null);
  assert.strictEqual(guestRole.permissions.size, 0);
});

test('eval: swap tip recommended teacher matches #1 starred candidate in getAssignmentCandidates and prevents double-booking', () => {
  const env = bootstrap();
  env.as('admin@school.edu');
  // Occupy available Wednesday substitutes (mcarter, dbennett) in Period 3 so classroom teachers are evaluated for s1 and s2
  const sub1 = env.call('createCoverageSlot', 'Brian Smith', '3', 'Geometry - Rm 204', today()).data.slots.find(s => s.absentTeacher === 'Brian Smith' && s.period === '3');
  const sub2 = env.call('createCoverageSlot', 'Clara Jones', '3', 'English 9 - Rm 112', today()).data.slots.find(s => s.absentTeacher === 'Clara Jones' && s.period === '3');
  env.call('assignCoverageSlot', sub1.offerId, T('mcarter'), {});
  env.call('assignCoverageSlot', sub2.offerId, T('dbennett'), {});

  // Create two Period 3 slots and assign non-optimal coverage (2nd class / Lunch / Duty)
  const s1 = env.call('createCoverageSlot', 'Kayla Washington', '3', 'Env Science - Rm 108', today()).data.slots.find(s => s.absentTeacher === 'Kayla Washington' && s.period === '3');
  const s2 = env.call('createCoverageSlot', 'Robert Kowalski', '3', 'Forensics - Rm 110', today()).data.slots.find(s => s.absentTeacher === 'Robert Kowalski' && s.period === '3');
  env.call('assignCoverageSlot', s1.offerId, T('dlee'), { acknowledgeWarnings: true });
  env.call('assignCoverageSlot', s2.offerId, T('mchen'), { acknowledgeWarnings: true });

  const dash = env.call('getDashboardData');
  const dashS1 = dash.slots.find(s => s.offerId === s1.offerId);
  const dashS2 = dash.slots.find(s => s.offerId === s2.offerId);
  assert.ok(dashS1 && dashS1.optimizationAdvisory, 'Slot 1 should have an optimization advisory');
  assert.ok(dashS2 && dashS2.optimizationAdvisory, 'Slot 2 should have an optimization advisory');
  assert.notStrictEqual(
    dashS1.optimizationAdvisory.recommendedEmail,
    dashS2.optimizationAdvisory.recommendedEmail,
    'Two covered slots in the same period must not recommend swapping to the exact same teacher simultaneously'
  );

  // Verify getAssignmentCandidates puts the Swap Tip's recommended teacher at #1 (topRecommended[0])
  const candRes = env.call('getAssignmentCandidates', dashS1.offerId);
  assert.ok(candRes.topRecommended.length > 0, 'Should return topRecommended candidates');
  assert.strictEqual(
    candRes.topRecommended[0].email,
    dashS1.optimizationAdvisory.recommendedEmail,
    'Starred #1 candidate in Swap Modal must match the Swap Tip recommended teacher'
  );

  // Verify double-booked teacher on Prep (mcarter covering sub1 in P3) gets low RL score and requires confirmation
  const busyInP3 = candRes.candidates.find(c => c.email === T('mcarter'));
  assert.ok(busyInP3 && busyInP3.evaluation.hardBlock, 'Teacher covering another P3 slot must be hard-blocked');
  assert.strictEqual(busyInP3.rl.matchBadge, 'DOUBLE-BOOK OVERRIDE');
  assert.ok(busyInP3.rl.rlScore < 65, 'Double-booked teacher must never get a BEST MATCH RL score (got ' + busyInP3.rl.rlScore + ')');

  const blockedSwap = env.call('swapCoverageSlot', dashS1.offerId, T('mcarter'), {});
  assert.strictEqual(blockedSwap.ok, false, 'swapCoverageSlot must block double-booking when unconfirmed');
  assert.strictEqual(blockedSwap.status, 'NEEDS_CONFIRMATION');
});




