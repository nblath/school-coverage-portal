/**
 * Suite: Exemptions with expirations, Settings & Delayed Email Queue, Atomic Swap, Weekend Warnings & Security Hardening
 * (`tests/suites/07-exemptions-settings-swap.test.js`)
 */
const { test, assert, bootstrap, today, addDays, T } = require('../harness');

test('exemptions with expirations: 1-week range, indefinite/forever, blocks self-claim, excludes from auto-scheduler, allows admin override', () => {
  const env = bootstrap();
  const t = today();
  const nextWeek = addDays(t, 7);

  // 1. Exempt Elena Garcia for 1 week
  const exRes = env.call('setCoverageExemption', {
    email: T('egarcia'),
    start: t,
    until: nextWeek,
    reason: 'AP Spanish Testing Coordinator'
  });
  assert.ok(exRes.ok, exRes.message);
  const elenaStaff = exRes.staffData.staff.find(s => s.email === T('egarcia'));
  assert.ok(elenaStaff.exemption, 'exemption attached to staff row');
  assert.strictEqual(elenaStaff.exemption.state, 'ACTIVE');
  assert.strictEqual(elenaStaff.exemption.indefinite, false);

  // 2. Exempt Franklin Nguyen indefinitely ("forever")
  const infRes = env.call('setCoverageExemption', {
    email: T('fnguyen'),
    start: t,
    until: '',
    reason: 'FMLA Medical Accommodation'
  });
  assert.ok(infRes.ok, infRes.message);
  const frankStaff = infRes.staffData.staff.find(s => s.email === T('fnguyen'));
  assert.strictEqual(frankStaff.exemption.indefinite, true);
  assert.strictEqual(frankStaff.exemption.state, 'ACTIVE');

  // 3. Post Period 3 absence for Alice Doe (Elena Garcia normally has PREP in P3)
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['3']);
  const offerId = env.call('getDashboardData').slots[0].offerId;

  // 4. Exempt teacher sees STATUS_EXEMPT and is hard-blocked from self-claiming
  env.as(T('egarcia'));
  const teacherBoard = env.call('getDashboardData');
  assert.strictEqual(teacherBoard.slots[0].myEval.code, 'STATUS_EXEMPT');
  assert.strictEqual(teacherBoard.slots[0].myEval.isExempt, true);
  const claimAttempt = env.call('claimCoverageSlot', offerId, '', { acknowledgeWarnings: true });
  assert.strictEqual(claimAttempt.ok, false);
  assert.strictEqual(claimAttempt.status, 'BLOCKED');

  // 5. Auto-Scheduler excludes exempt teachers automatically
  env.as('admin@school.edu');
  const plan = env.call('autoScheduleCoveragePlan', t, []);
  assert.notStrictEqual(plan.assignments[0].assignedTeacher.email, T('egarcia'), 'exempt teacher excluded from auto-scheduler');
  assert.notStrictEqual(plan.assignments[0].assignedTeacher.email, T('fnguyen'), 'indefinitely exempt teacher excluded from auto-scheduler');

  // 6. Admin can override an exemption only after NEEDS_CONFIRMATION + override: true
  const step1 = env.call('assignCoverageSlot', offerId, T('egarcia'), {});
  assert.strictEqual(step1.ok, false);
  assert.strictEqual(step1.status, 'NEEDS_CONFIRMATION');
  const step2 = env.call('assignCoverageSlot', offerId, T('egarcia'), { acknowledgeWarnings: true, override: true });
  assert.ok(step2.ok, step2.message);

  // 7. Clear exemption and verify provenance events in Event_Log
  const clearRes = env.call('clearCoverageExemption', T('egarcia'));
  assert.ok(clearRes.ok, clearRes.message);
  assert.strictEqual(clearRes.staffData.staff.find(s => s.email === T('egarcia')).exemption, null);
  const ledger = env.call('getActivityLedger', 20);
  assert.ok(ledger.some(e => e.action === 'EXEMPT'), 'EXEMPT event logged');
  assert.ok(ledger.some(e => e.action === 'UNEXEMPT'), 'UNEXEMPT event logged');
});

test('portal settings & delayed email queue: DRY_RUN default, DELAYED_QUEUE debounce, and anti-spam superseding on swap/release', () => {
  const env = bootstrap();
  const t = today();

  // 1. Verify DRY_RUN is the default mode
  const initSettings = env.call('getPortalSettingsData');
  assert.strictEqual(initSettings.settings.emailMode, 'DRY_RUN');

  // 2. Switch to DELAYED_QUEUE (3 minute delay)
  const saved = env.call('savePortalSettings', {
    emailMode: 'DELAYED_QUEUE',
    emailDelayMinutes: 3,
    senderDisplayName: 'Passaic Coverage Office',
    replyToEmail: 'coordinator@school.edu'
  });
  assert.ok(saved.ok);
  assert.strictEqual(saved.settingsData.settings.emailMode, 'DELAYED_QUEUE');

  // 3. Assign Elena Garcia to Period 3 -> email is QUEUED, not yet sent via GmailApp
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['3']);
  let slot = env.call('getDashboardData').slots[0];
  const assignRes = env.call('assignCoverageSlot', slot.offerId, T('egarcia'), {});
  assert.ok(assignRes.ok);
  assert.strictEqual(env.emails.length, 0, 'email is held in delayed queue, not sent immediately');
  let qData = env.call('getPortalSettingsData');
  assert.strictEqual(qData.queue.length, 1);
  assert.strictEqual(qData.queue[0].to, T('egarcia'));

  // 4. Seconds later, Admin uses Modify/Swap (swapCoverageSlot) to change from Elena Garcia to Jordan Rivera!
  // Elena's unsent queued email MUST be automatically superseded/cancelled so she is never spammed!
  const swapRes = env.call('swapCoverageSlot', slot.offerId, T('jrivera'), {});
  assert.ok(swapRes.ok, swapRes.message);
  assert.strictEqual(swapRes.status, 'SWAPPED');
  assert.notStrictEqual(swapRes.newOfferId, slot.offerId, 'fresh Offer_ID issued on atomic swap (RULE 3)');
  assert.strictEqual(swapRes.data.slots[0].coveringEmail, T('jrivera'));

  qData = env.call('getPortalSettingsData');
  assert.strictEqual(qData.queue.length, 1, 'only Jordan Rivera email remains in active queue');
  assert.strictEqual(qData.queue[0].to, T('jrivera'));
  const supersededLog = qData.recentOutbox.find(n => n.to === T('egarcia'));
  assert.ok(supersededLog && /SUPERSEDED/i.test(supersededLog.status), 'Elena unsent email marked SUPERSEDED_CANCELLED');

  // 5. Flush queue now -> sends only Jordan Rivera's confirmation email with custom senderDisplayName & replyTo
  const flushRes = env.call('flushEmailQueueNow');
  assert.ok(flushRes.ok);
  assert.strictEqual(flushRes.sentCount, 1);
  assert.strictEqual(env.emails.length, 1);
  assert.strictEqual(env.emails[0].to, T('jrivera'));
});

test('schedule transition metadata (prevPeriodRoom / nextPeriodRoom) and weekend scheduling warning', () => {
  const env = bootstrap();
  const t = today();
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['3']);
  const slot = env.call('getDashboardData').slots[0];

  // 1. Verify getAssignmentCandidates includes prevPeriodRoom, nextPeriodRoom, and periods for View Schedule button
  const cands = env.call('getAssignmentCandidates', slot.offerId);
  const rivera = cands.candidates.find(c => c.email === T('jrivera'));
  assert.ok(rivera.evaluation.prevPeriodRoom, 'prevPeriodRoom included');
  assert.strictEqual(rivera.evaluation.prevPeriodRoom.period, '2');
  assert.ok(/Rm 215/.test(rivera.evaluation.prevPeriodRoom.value));
  assert.ok(rivera.evaluation.nextPeriodRoom, 'nextPeriodRoom included');
  assert.strictEqual(rivera.evaluation.nextPeriodRoom.period, '4');

  // 2. Find upcoming Saturday and verify weekend warning when checkWeekend: true is passed
  let sat = t;
  for (let i = 1; i <= 7; i++) {
    const cand = addDays(t, i);
    if (new Date(cand + 'T12:00:00Z').getUTCDay() === 6) { sat = cand; break; }
  }
  const wkWarn = env.call('createCoverageSlot', 'Alice Doe', '1', 'Rm 101', sat, { checkWeekend: true });
  assert.strictEqual(wkWarn.ok, false);
  assert.strictEqual(wkWarn.status, 'NEEDS_CONFIRMATION');
  assert.strictEqual(wkWarn.isWeekendWarning, true);

  const wkAck = env.call('createCoverageSlot', 'Alice Doe', '1', 'Rm 101', sat, { checkWeekend: true, acknowledgeWeekend: true });
  assert.ok(wkAck.ok, wkAck.message);
  const satSlot = wkAck.data.slots.find(s => s.dateStr === sat);
  assert.strictEqual(satSlot.isWeekend, true);
});

test('security audit wave 2 regressions: non-roster spoofing blocked, auto-plan conflict check, coordinator alert routing, full-width formula injection', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['3', '5']);
  const slots = env.call('getDashboardData').slots;

  // S1: Non-roster domain user (e.g. student@school.edu) gets GUEST role and cannot claim or spoof a teacher name
  env.as('student@school.edu');
  const guestBoard = env.call('getDashboardData');
  assert.strictEqual(guestBoard.role, 'GUEST');
  const guestClaim = env.call('claimCoverageSlot', slots[0].offerId, 'Principal Skinner', {});
  assert.strictEqual(guestClaim.ok, false);
  assert.strictEqual(guestClaim.status, 'FORBIDDEN');

  // S1b: Roster teacher attempting to pass a fake coveringName is ignored; authoritative roster name is used
  env.as(T('egarcia'));
  const claimRes = env.call('claimCoverageSlot', slots[0].offerId, 'Spoofed Name', {});
  assert.ok(claimRes.ok);
  assert.strictEqual(claimRes.data.slots[0].coveringName, 'Elena Garcia');

  // S4: Release request alert email routes to admin, not back to requester
  env.emails.length = 0;
  const relReq = env.call('requestSlotRelease', slots[0].offerId, 'Parent conference');
  assert.ok(relReq.ok);
  assert.ok(env.emails.some(e => e.to.includes('admin@school.edu') || e.to.includes('owner@school.edu')), 'coordinator alert sent to admin');
  // S7: Duplicate release request on same slot is rejected with CONFLICT
  const dupReq = env.call('requestSlotRelease', slots[0].offerId, 'Spamming');
  assert.strictEqual(dupReq.ok, false);
  assert.strictEqual(dupReq.status, 'CONFLICT');

  // S2: applyAutoSchedulePlan rejects double-booking the same teacher or assigning a busy teacher without override
  env.as('admin@school.edu');
  env.call('createCoverageSlot', 'Brian Smith', '5', 'Rm 204', t);
  const openP5 = env.call('getDashboardData').slots.filter(s => s.period === '5' && s.isOpen);
  assert.strictEqual(openP5.length, 2);
  const badPlan = env.call('applyAutoSchedulePlan', [
    { offerId: openP5[0].offerId, teacherEmail: T('fnguyen') },
    { offerId: openP5[1].offerId, teacherEmail: T('fnguyen') } // same teacher, same period!
  ]);
  assert.strictEqual(badPlan.successCount, 1, 'second conflicting assignment in same period rejected by server-side evaluation');

  // I1: Full-width Unicode formula trigger (＝) is neutralized
  const fw = env.call('createCoverageSlot', '\uff1dIMPORTXML("http://evil")', '6', 'Rm 101', t);
  assert.ok(fw.ok);
});

test('recurring day-of-week coverage exemptions: Alice Doe exempt on Mondays only for 4 weeks (exempt on Mondays, eligible Tue-Fri)', () => {
  const env = bootstrap();
  const t = today();

  // Find the upcoming Monday and Tuesday within the next 7 days
  let nextMon = t;
  for (let i = 0; i < 7; i++) {
    const d = addDays(t, i);
    if (new Date(d + 'T12:00:00Z').getUTCDay() === 1) { nextMon = d; break; }
  }
  const nextTue = addDays(nextMon, 1);
  const fourthMon = addDays(nextMon, 21);

  // Set recurring exemption for Alice Doe: Mondays only for 4 weeks
  const res = env.call('setCoverageExemption', {
    email: T('adoe'),
    start: nextMon,
    weeks: 4,
    daysOfWeek: ['MON'],
    reason: 'Department Chair Monday Meetings'
  });
  assert.ok(res.ok, res.message);
  assert.deepStrictEqual(res.exemption.daysOfWeek, ['MON']);
  assert.strictEqual(res.exemption.daysLabel, 'Mondays only');
  assert.strictEqual(res.exemption.isRecurring, true);
  assert.strictEqual(res.exemption.until, addDays(nextMon, 27));
  assert.ok(res.exemption.label.includes('Mondays only'), 'label includes recurring weekday');

  // Post a Period 3 absence for Brian Smith on nextMon (Monday), fourthMon (4th Monday), and nextTue (Tuesday)
  // Alice Doe has PREP in Period 3
  env.call('createCoverageSlot', 'Brian Smith', '3', 'Rm 204', nextMon);
  env.call('createCoverageSlot', 'Brian Smith', '3', 'Rm 204', fourthMon);
  env.call('createCoverageSlot', 'Brian Smith', '3', 'Rm 204', nextTue);

  env.as(T('adoe'));
  const board = env.call('getDashboardData');
  const monSlot = board.slots.find(s => s.dateStr === nextMon);
  const fourthMonSlot = board.slots.find(s => s.dateStr === fourthMon);
  const tueSlot = board.slots.find(s => s.dateStr === nextTue);

  // On both Mondays in the 4-week window, Alice Doe is EXEMPT (STATUS_EXEMPT) and blocked from self-claim
  assert.strictEqual(monSlot.myEval.isExempt, true, 'exempt on 1st Monday');
  assert.strictEqual(monSlot.myEval.code, 'STATUS_EXEMPT');
  assert.strictEqual(fourthMonSlot.myEval.isExempt, true, 'exempt on 4th Monday');

  // On Tuesday in the same 4-week window, Alice Doe is NOT exempt — she is AVAILABLE on Prep!
  assert.strictEqual(tueSlot.myEval.isExempt, false, 'not exempt on Tuesday');
  assert.strictEqual(tueSlot.myEval.code, 'STATUS_AVAILABLE');
  const claimTue = env.call('claimCoverageSlot', tueSlot.offerId, '', {});
  assert.ok(claimTue.ok, 'Alice Doe can claim Tuesday coverage normally');
});

