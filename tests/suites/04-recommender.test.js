/**
 * Suite: Contextual bandit recommender, global auto-scheduler & bulk actions (`tests/suites/04-recommender.test.js`)
 */
const { test, assert, bootstrap, today, addDays, T } = require('../harness');

test('contextual bandit RL recommendation engine: non-punitive, balances load, and minimizes back-to-back streaks without a break', () => {
  const env = bootstrap();
  const t = today();
  const arch = env.ss.getSheetByName('Historical_Archive');

  // 1. Baseline check on Period 3 for Alice Doe (before any historical coverages)
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['3']);
  const offerIdP3 = env.call('getDashboardData').slots[0].offerId;
  const baseCands = env.call('getAssignmentCandidates', offerIdP3);
  const garciaBefore = baseCands.candidates.find(c => c.email === T('egarcia'));

  // Seed historical coverages for Elena Garcia in Period 3 AND a release request in Event_Log
  arch.appendRow([addDays(t, -3), 'RL_1', 'Alice Doe', '3', 'Biology - Rm 101', T('egarcia'), 'Elena Garcia']);
  arch.appendRow([addDays(t, -2), 'RL_2', 'Alice Doe', '3', 'Biology - Rm 101', T('egarcia'), 'Elena Garcia']);
  const log = env.ss.getSheetByName('Event_Log');
  log.appendRow([new Date(), addDays(t, -1), 'RL_REQ', 'Alice Doe', '3', 'Biology - Rm 101 — REASON: IEP', 'REQUEST_RELEASE', T('egarcia'), 'Elena Garcia']);

  const cands = env.call('getAssignmentCandidates', offerIdP3);
  assert.ok(Array.isArray(cands.topRecommended), 'topRecommended list returned');
  assert.ok(cands.topRecommended.length >= 1, 'at least 1 top recommendation');

  const garciaAfter = cands.candidates.find(c => c.email === T('egarcia'));
  assert.ok(garciaAfter.rl && typeof garciaAfter.rl.score === 'number', 'RL score attached to candidate');
  assert.ok(garciaAfter.rl.reasons.some(r => /Period Affinity.*Period 3/i.test(r)), 'RL explains Period 3 affinity');
  assert.ok(!garciaAfter.rl.reasons.some(r => /Penalty/i.test(r)), 'RL never attaches a penalty for past coverages or release requests');
  assert.ok(garciaAfter.rl.score >= garciaBefore.rl.score, 'Covering classes in the past boosts affinity and never punishes the teacher');

  // 2. Back-to-Back Streak & Break Preservation test on Period 3:
  // Inspect two teachers who are both on PREP during Period 3:
  // - Thomas Brooks (History): P1 Class, P2 Class, P3 Prep Period, P4 PREP -> covering P3 creates a 3-period run (P1–P3) followed immediately by P4 PREP & P7 Lunch!
  // - Jordan Rivera (CS): P1 Class, P2 Class, P3 Prep Period, P4 Class, P5 Lunch -> covering P3 bridges P1–P2 and P4 into a 4-period back-to-back streak (P1–P4) without a break!
  const brooksP3 = cands.candidates.find(c => c.email === T('tbrooks'));
  const riveraP3 = cands.candidates.find(c => c.email === T('jrivera'));
  assert.strictEqual(brooksP3.rl.pacing.streakWithSlot, 3, 'Thomas Brooks P3 creates 3-period run P1–P3 before P4 Prep');
  assert.strictEqual(brooksP3.rl.pacing.createsLongStreak, false, 'Thomas Brooks keeps healthy/manageable pacing');
  assert.strictEqual(riveraP3.rl.pacing.streakWithSlot, 4, 'Jordan Rivera P3 bridges P1-P2 and P4 into a 4-period back-to-back streak (P1–P4)');
  assert.strictEqual(riveraP3.rl.pacing.createsLongStreak, true, 'Jordan Rivera flagged for 4-period back-to-back streak');
  assert.ok(riveraP3.rl.reasons.some(r => /Back-to-Back Streak/i.test(r)), 'RL surfaces explicit back-to-back streak reason');
  assert.ok(brooksP3.rl.score > riveraP3.rl.score, 'Candidate with preserved break outranks candidate who would hit a 4-period back-to-back streak');
});

test('global RL auto-scheduler (autoScheduleCoveragePlan + applyAutoSchedulePlan) and bulk actions', () => {
  const env = bootstrap();
  const t = today();
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', '2', '5']);
  env.call('createTeacherAbsenceDay', T('bsmith'), t, ['3']);

  // 1. Preview global optimal plan across all 4 open slots
  const plan = env.call('autoScheduleCoveragePlan', t, []);
  assert.ok(plan.ok);
  assert.strictEqual(plan.totalSlots, 4);
  assert.strictEqual(plan.assignedCount, 4);
  assert.strictEqual(plan.assignments.length, 4);
  assert.ok(plan.assignments.every(p => p.assignedTeacher && p.assignedTeacher.email), 'every slot gets a recommended teacher');

  // Verify that the global solver maxes out in-building substitutes first before using classroom teachers
  assert.ok(plan.assignments.every(p => ['mcarter@school.edu', 'dbennett@school.edu', 'thayes@school.edu'].includes(p.assignedTeacher.email)), 'global solver maxes out available in-building substitutes first before using classroom teachers');
  assert.ok(plan.assignments.every(p => p.warnings.length === 0), 'substitutes receive 0 2nd/3rd-class warnings when covering multiple periods');

  // 2. Apply the global auto-schedule plan
  const assignments = plan.assignments.map(p => ({ offerId: p.offerId, teacherEmail: p.assignedTeacher.email }));
  const applied = env.call('applyAutoSchedulePlan', assignments);
  assert.ok(applied.ok, applied.message);
  assert.strictEqual(applied.successCount, 4);
  assert.ok(applied.data.slots.every(s => !s.isOpen), 'all 4 slots are now covered');

  // 3. Bulk release 2 covered slots (re-issues fresh Offer_IDs per RULE 3)
  const firstTwoIds = applied.data.slots.slice(0, 2).map(s => s.offerId);
  const bulkRel = env.call('bulkReleaseSlots', firstTwoIds);
  assert.ok(bulkRel.ok, bulkRel.message);
  assert.strictEqual(bulkRel.releasedCount, 2);
  const openSlotsAfterRelease = bulkRel.data.slots.filter(s => s.isOpen);
  assert.strictEqual(openSlotsAfterRelease.length, 2);
  assert.ok(openSlotsAfterRelease.every(s => !firstTwoIds.includes(s.offerId)), 'fresh Offer_IDs issued on bulk release');

  // 4. Bulk cancel the 2 open needs
  const openIds = openSlotsAfterRelease.map(s => s.offerId);
  const bulkCancel = env.call('bulkCancelNeeds', openIds);
  assert.ok(bulkCancel.ok, bulkCancel.message);
  assert.strictEqual(bulkCancel.cancelledCount, 2);
  assert.strictEqual(bulkCancel.data.slots.length, 2, '2 canceled needs removed, 2 covered remain');
});

test('configurable subMaxClasses setting and archived open (Coverage Needed) slots', () => {
  const env = bootstrap();
  const t = today();

  // 1. Configure subMaxClasses to 3 in portal settings
  const saved = env.call('savePortalSettings', { subMaxClasses: '3' });
  assert.ok(saved.ok);
  assert.strictEqual(saved.settings.subMaxClasses, '3', 'subMaxClasses persists in portal settings');

  // 2. Create 4 absence slots on today (P1, P2, P3, P6)
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', '2', '6']);
  env.call('createTeacherAbsenceDay', T('bsmith'), t, ['3']);
  const slots = env.call('getDashboardData').slots;
  const p1 = slots.find(s => s.period === '1');
  const p2 = slots.find(s => s.period === '2');
  const p3 = slots.find(s => s.period === '3');
  const p6 = slots.find(s => s.period === '6');

  // Assign substitute Miles Carter (mcarter@school.edu) to P1, P2, P3 (up to subMaxClasses = 3)
  env.call('assignCoverageSlot', p1.offerId, T('mcarter'), false);
  env.call('assignCoverageSlot', p2.offerId, T('mcarter'), false);
  const thirdAssign = env.call('assignCoverageSlot', p3.offerId, T('mcarter'), false);
  assert.ok(thirdAssign.ok);
  const p3After = thirdAssign.data.slots.find(s => s.offerId === p3.offerId);
  assert.ok(!p3After.coverEval.flags.some(st => st.code === 'STATUS_WARN_2_CLASSES' || st.code === 'STATUS_WARN_3_CLASSES'),
    'substitute covering 3 classes within subMaxClasses=3 receives no 2nd/3+ class warnings');

  // Evaluate Miles Carter for a 4th class (P6) which exceeds subMaxClasses=3
  const candsP6 = env.call('getAssignmentCandidates', p6.offerId);
  const mcarterP6 = candsP6.candidates.find(c => c.email === T('mcarter'));
  assert.ok(mcarterP6.evaluation.flags.some(st => st.code === 'STATUS_WARN_3_CLASSES' && /Exceeds Sub Max/i.test(st.label)),
    'substitute exceeding subMaxClasses=3 receives STATUS_WARN_3_CLASSES (Exceeds Sub Max)');

  // Reset subMaxClasses back to 7
  env.call('savePortalSettings', { subMaxClasses: '7' });

  // 3. Past open ("Coverage Needed") slot archived via adminRunArchiveNow returns in getHistoricalCoverage with isOpen: true
  const pastDate = addDays(t, -2);
  const log = env.ss.getSheetByName('Event_Log');
  log.appendRow([new Date(), pastDate, pastDate + '_P4_Doe_open1', 'Alice Doe', '4', 'Biology - Rm 101', 'OPEN', T('admin'), 'Portal Admin']);
  const archRes = env.call('adminRunArchiveNow');
  assert.ok(archRes.ok);
  const hist = env.call('getHistoricalCoverage', pastDate);
  assert.ok(Array.isArray(hist.slots), 'getHistoricalCoverage returns slots array');
  const archivedOpen = (hist.slots || []).find(s => s.dateStr === pastDate && s.period === '4');
  assert.ok(archivedOpen, 'archived open slot returned by getHistoricalCoverage');
  assert.strictEqual(archivedOpen.isOpen, true, 'archived open slot preserves isOpen === true');
  assert.strictEqual(archivedOpen.isArchived, true, 'archived open slot includes isArchived === true');
});

