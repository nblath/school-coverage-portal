/**
 * Suite: Coverage posting, claims (first-write-wins), conflict engine & admin assignment (`tests/suites/02-coverage.test.js`)
 */
const { test, assert, bootstrap, today, T } = require('../harness');

test('non-admins cannot post coverage', () => {
  const env = bootstrap();
  env.as(T('bsmith'));
  assert.throws(() => env.call('createCoverageSlot', 'Alice Doe', '1', 'Rm 101', today()), /Admin access required/);
});

test('full-day absence: defaults, batch posting, duplicate skipping', () => {
  const env = bootstrap();
  const sched = env.call('getTeacherScheduleForAbsence', T('adoe'), today());
  const selected = sched.periods.filter(p => p.defaultSelected).map(p => p.period);
  assert.deepStrictEqual(selected, ['HR', '1', '2', '5', '7', '8'], 'classes + homeroom only; PREP/LUNCH/DUTY unchecked');
  const res = env.call('createTeacherAbsenceDay', T('adoe'), today(), selected);
  assert.ok(res.ok, res.message);
  assert.strictEqual(res.data.slots.length, 6);
  assert.ok(res.data.slots.every(s => s.isOpen && s.absentTeacher === 'Alice Doe'));
  assert.strictEqual(res.data.slots[0].period, 'HR');
  const again = env.call('createTeacherAbsenceDay', T('adoe'), today(), ['1', '3']);
  assert.ok(/Skipped already-posted: P1/.test(again.message), again.message);
  assert.strictEqual(again.data.slots.length, 7);
});

test('claim succeeds, respects default DRY_RUN mode and IMMEDIATE email mode, and verifies via flush read-back', () => {
  const env = bootstrap();
  env.call('createTeacherAbsenceDay', T('adoe'), today(), ['3', '5']);
  const env2 = env.as(T('egarcia')); // P3 = PREP
  const board = env2.call('getDashboardData');
  const slot = board.slots[0];
  assert.strictEqual(slot.myEval.code, 'STATUS_AVAILABLE');
  assert.strictEqual(slot.myEval.note, 'Available (Prep)');
  const flushesBefore = env.flushes;
  const res = env.call('claimCoverageSlot', slot.offerId, '', {});
  assert.ok(res.ok, res.message);
  assert.ok(/You're confirmed to cover/i.test(res.message), 'self-directed wording used for teacher claim');
  assert.ok(env.flushes > flushesBefore, 'flush() must be called');
  assert.strictEqual(res.data.slots[0].coveringName, 'Elena Garcia');
  // By default emailMode is DRY_RUN: logged to recentNotifications, 0 live emails sent
  assert.strictEqual(env.emails.length, 0, 'default DRY_RUN mode does not send live email');
  assert.strictEqual(res.data.recentNotifications[0].status, 'DRY_RUN');

  // Switch to IMMEDIATE mode and verify live GmailApp.sendEmail delivery
  env.as('admin@school.edu');
  env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  env.as(T('fnguyen')); // P5 = PREP
  const slotP5 = env.call('getDashboardData').slots.find(s => s.period === '5');
  const res2 = env.call('claimCoverageSlot', slotP5.offerId, '', {});
  assert.ok(res2.ok, res2.message);
  assert.strictEqual(env.emails.length, 1);
  assert.strictEqual(env.emails[0].to, T('fnguyen'));
});

test('lost race: an earlier concurrent CLAIM wins (first-write-wins)', () => {
  const env = bootstrap();
  env.call('createTeacherAbsenceDay', T('adoe'), today(), ['3']);
  const offerId = env.call('getDashboardData').slots[0].offerId;
  // Simulate another teacher's appendRow landing a few ms before ours.
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'CLAIM' && row[7] === T('egarcia')) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), row[1], row[2], row[3], row[4], row[5], 'CLAIM', T('dlee'), 'David Lee']);
    }
  };
  env.as(T('egarcia'));
  const res = env.call('claimCoverageSlot', offerId, '', {});
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 'CONFLICT');
  assert.ok(/David Lee claimed this slot just before you/.test(res.message), res.message);
  assert.strictEqual(env.emails.length, 0, 'loser gets no confirmation email');
});

test('conflict engine: busy, duty, lunch, 2nd and 3rd class', () => {
  const env = bootstrap();
  env.call('createTeacherAbsenceDay', T('adoe'), today(), ['1', '2', '5', '7', '8']);
  env.call('createTeacherAbsenceDay', T('gpatel'), today(), ['1', '3']);
  const slotFor = (data, who, p) => data.slots.find(s => s.absentTeacher === who && s.period === p);

  // Franklin Nguyen: P1 PREP, P2 Calculus (class), P4 LUNCH, P5 PREP, P7 Statistics, P8 DUTY_CAF, P9 PREP
  env.as(T('fnguyen'));
  let d = env.call('getDashboardData');
  assert.strictEqual(slotFor(d, 'Alice Doe', '2').myEval.code, 'STATUS_CONFLICT_BUSY', 'teaching own class');
  assert.strictEqual(slotFor(d, 'Alice Doe', '8').myEval.code, 'STATUS_CONFLICT_DUTY', 'caf duty');
  assert.strictEqual(slotFor(d, 'Alice Doe', '8').myEval.overridable, true);

  // Claim P1 (Alice Doe), then Grace Patel's P1 is double-booked.
  let r = env.call('claimCoverageSlot', slotFor(d, 'Alice Doe', '1').offerId, '', {});
  assert.ok(r.ok, r.message);
  assert.strictEqual(slotFor(r.data, 'Grace Patel', '1').myEval.code, 'STATUS_CONFLICT_BUSY');
  const blocked = env.call('claimCoverageSlot', slotFor(r.data, 'Grace Patel', '1').offerId, '', { acknowledgeWarnings: true });
  assert.strictEqual(blocked.status, 'BLOCKED');

  // P5 would be the 2nd class -> needs confirmation, then succeeds.
  const p5 = slotFor(r.data, 'Alice Doe', '5');
  assert.strictEqual(p5.myEval.code, 'STATUS_WARN_2_CLASSES');
  r = env.call('claimCoverageSlot', p5.offerId, '', {});
  assert.strictEqual(r.status, 'NEEDS_CONFIRMATION');
  r = env.call('claimCoverageSlot', p5.offerId, '', { acknowledgeWarnings: true });
  assert.ok(r.ok, r.message);

  // Grace Patel P3 is now a 3rd class (Statistics is Franklin Nguyen's P3 class -> busy). Use a teacher free in P3 instead:
  // Elena Garcia: P3 PREP. Give David Lee 2 coverages first via admin assign, then check 3+ warning.
  env.as('admin@school.edu');
  env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  d = env.call('getDashboardData');
  const cands = env.call('getAssignmentCandidates', slotFor(d, 'Alice Doe', '7').offerId);
  assert.strictEqual(cands.candidates.length, 25);
  assert.strictEqual(cands.candidates[cands.candidates.length - 1].evaluation.code, 'STATUS_CONFLICT_BUSY', 'blocked teachers sorted last');
  // Elena Garcia P7 = Spanish III (busy). David Lee P7 = PREP; P8 = DUTY_OFFICE (available).
  r = env.call('assignCoverageSlot', slotFor(d, 'Alice Doe', '7').offerId, T('dlee'), {});
  assert.ok(r.ok, r.message);
  assert.strictEqual(env.emails[env.emails.length - 1].to, T('dlee'));
  r = env.call('assignCoverageSlot', slotFor(r.data, 'Alice Doe', '8').offerId, T('dlee'), {});
  assert.strictEqual(r.status, 'NEEDS_CONFIRMATION');
  r = env.call('assignCoverageSlot', slotFor(r.data, 'Alice Doe', '8').offerId, T('dlee'), { acknowledgeWarnings: true });
  assert.ok(r.ok, r.message);
  env.as(T('dlee'));
  d = env.call('getDashboardData');
  // David Lee P3 = LUNCH, and it would be the 3rd class.
  const ev = slotFor(d, 'Grace Patel', '3').myEval;
  assert.strictEqual(ev.code, 'STATUS_WARN_3_CLASSES');
  assert.ok(ev.flags.some(f => f.code === 'STATUS_WARNING_LUNCH'));
});

test('duty conflicts: teachers blocked, admins can assign with a confirmation warning', () => {
  const env = bootstrap();
  env.call('createTeacherAbsenceDay', T('adoe'), today(), ['8']);
  env.as(T('fnguyen'));
  const offerId = env.call('getDashboardData').slots[0].offerId;
  assert.strictEqual(env.call('claimCoverageSlot', offerId, '', { acknowledgeWarnings: true }).status, 'BLOCKED');
  env.as('admin@school.edu');
  assert.strictEqual(env.call('assignCoverageSlot', offerId, T('fnguyen'), {}).status, 'NEEDS_CONFIRMATION');
  const r = env.call('assignCoverageSlot', offerId, T('fnguyen'), { acknowledgeWarnings: true });
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.data.slots[0].coverEval.code, 'STATUS_CONFLICT_DUTY', 'duty flag stays visible on the board');
});

test('admin double-book override: warns first, then allows override and flags slot as DOUBLE_BOOKED', () => {
  const env = bootstrap();
  env.call('createTeacherAbsenceDay', T('adoe'), today(), ['2']);
  const offerId = env.call('getDashboardData').slots[0].offerId;

  // Franklin Nguyen teaches Calculus in Period 2 (STATUS_CONFLICT_BUSY)
  // Teacher self-claim is strictly blocked even with acknowledgeWarnings
  env.as(T('fnguyen'));
  assert.strictEqual(env.call('claimCoverageSlot', offerId, '', { acknowledgeWarnings: true, override: true }).status, 'BLOCKED');

  // Admin gets NEEDS_CONFIRMATION first when assigning a busy teacher
  env.as('admin@school.edu');
  const step1 = env.call('assignCoverageSlot', offerId, T('fnguyen'), {});
  assert.strictEqual(step1.ok, false);
  assert.strictEqual(step1.status, 'NEEDS_CONFIRMATION');
  assert.strictEqual(step1.evaluation.isDoubleBooked, true);

  // Admin confirms double-book override
  const step2 = env.call('assignCoverageSlot', offerId, T('fnguyen'), { acknowledgeWarnings: true, override: true });
  assert.ok(step2.ok, step2.message);
  const coveredSlot = step2.data.slots[0];
  assert.strictEqual(coveredSlot.isDoubleBooked, true);
  assert.strictEqual(coveredSlot.status, 'STATUS_DOUBLE_BOOKED');
});

test('admin cancel removes need without re-open', () => {
  const env = bootstrap();
  env.call('createCoverageSlot', 'Visiting Sub', '4', 'Gym', today());
  const id = env.call('getDashboardData').slots[0].offerId;
  const r = env.call('cancelCoverageSlot', id);
  assert.ok(r.ok);
  assert.strictEqual(r.data.slots.length, 0);
});
