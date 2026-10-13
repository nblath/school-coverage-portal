/**
 * Suite: Master schedule, availability, history/ledger/export/health & roster import (`tests/suites/05-schedule.test.js`)
 */
const { test, assert, bootstrap, today, T } = require('../harness');

test('master schedule and availability endpoints work standalone (with 25-staff full-name anonymous roster)', () => {
  const env = bootstrap();
  const sched = env.call('getMasterScheduleData');
  assert.strictEqual(sched.teachers.length, 25, 'Should return all 25 staff');
  assert.ok(sched.departments.length >= 6);
  assert.ok(sched.teachers.some(t => t.name === 'Alice Doe' && t.homeroom === 'Rm 101'));
  assert.ok(sched.teachers.some(t => t.name === 'Jordan Rivera' && t.department === 'Computer Science'));

  const availP3 = env.call('getStaffAvailabilityByPeriod', '3', today());
  assert.ok(availP3.availablePrep.some(t => t.name === 'Elena Garcia'), 'Elena Garcia is on PREP P3');
  assert.ok(availP3.availableLunch.some(t => t.name === 'David Lee'), 'David Lee has lunch P3');
  assert.ok(availP3.availableOffice.some(t => t.name === 'Hannah Kim'), 'Hannah Kim has office duty P3');
  // Jordan Rivera has 'Prep Period' in P3 and 'Duty - Main Office' in P7; Marcus Chen has 'Duty - Hall' in P3
  assert.ok(availP3.availablePrep.some(t => t.email === T('jrivera')), 'Jordan Rivera Prep Period recognized as PREP');
  assert.ok(availP3.availableDuty.some(t => t.email === T('mchen')), 'Marcus Chen Duty - Hall recognized as DUTY_BLOCK');
  const availP7 = env.call('getStaffAvailabilityByPeriod', '7', today());
  assert.ok(availP7.availableOffice.some(t => t.email === T('jrivera')), 'Jordan Rivera Duty - Main Office recognized as DUTY_OFFICE');
  assert.strictEqual(availP3.availablePrep.length + availP3.availableDuty.length + availP3.availableOffice.length + availP3.availableLunch.length + availP3.busyTeaching.length + availP3.absentOrCovering.length + (availP3.exempt ? availP3.exempt.length : 0), 25, 'All 25 roster staff must be accounted for in period availability breakdown');
});

test('historical coverage, activity ledger, export, and system health endpoints', () => {
  const env = bootstrap();
  env.call('createTeacherAbsenceDay', T('adoe'), today(), ['1']);
  const offerId = env.call('getDashboardData').slots[0].offerId;
  env.as(T('fnguyen')); // Franklin Nguyen is on PREP in P1
  const claimRes = env.call('claimCoverageSlot', offerId, '', {});
  assert.ok(claimRes.ok, claimRes.message);

  env.as('admin@school.edu');
  const ledger = env.call('getActivityLedger', 10);
  assert.ok(ledger.length >= 2);
  assert.strictEqual(ledger[0].action, 'CLAIM');
  assert.strictEqual(ledger[0].actorEmail, T('fnguyen'));

  const health = env.call('getSystemHealthStatus');
  assert.strictEqual(health.ok, true);
  assert.strictEqual(health.teacherCount, 25, 'Should detect 25 seeded roster staff');
  assert.strictEqual(health.triggerInstalled, true);

  const exportData = env.call('getCoverageExportData', today(), today());
  assert.ok(exportData.length >= 1);
  assert.strictEqual(exportData[0].coveringTeacher, 'Franklin Nguyen');
});

test('master schedule CRUD + guided CSV/TSV import & merge preview/apply', () => {
  const env = bootstrap();

  // 1. Add a new teacher row via saveTeacherScheduleRow
  const saveRes = env.call('saveTeacherScheduleRow', {
    email: 'znew@school.edu',
    name: 'Zoe Newman',
    department: 'Fine Arts',
    homeroom: 'Rm 120',
    role: 'TEACHER',
    periods: { '1': 'Studio Art - Rm 120', '2': 'PREP', '3': 'AP Art - Rm 120', '4': 'LUNCH', '5': 'Ceramics - Rm 120', '6': 'PREP', '7': 'Art I - Rm 120', '8': 'DUTY_OFFICE', '9': 'PREP' }
  });
  assert.ok(saveRes.ok, saveRes.message);
  assert.strictEqual(saveRes.scheduleData.teachers.length, 26, 'Should now have 26 staff in Master_Schedule');

  // 2. Delete the added teacher via deleteTeacherScheduleRow
  const delRes = env.call('deleteTeacherScheduleRow', 'znew@school.edu');
  assert.ok(delRes.ok, delRes.message);
  assert.strictEqual(delRes.scheduleData.teachers.length, 25, 'Should return all 25 staff');

  // 3. Guided CSV import preview (1 modified teacher + 1 brand new teacher)
  const csvText = [
    'Teacher_Email,Teacher_Name,Department,Homeroom,P1,P2,P3,P4,P5,P6,P7,P8,P9,Role',
    'adoe@school.edu,Alice Doe,Science,Rm 101,Honors Bio - Rm 101,Biology - Rm 101,PREP,LUNCH,AP Bio - Rm 101,DUTY_HALL,Biology - Rm 101,AP Bio - Rm 101,PREP,ADMIN',
    'kpark@school.edu,Kevin Park,Music,Band Rm,Concert Band,PREP,Jazz Lab,LUNCH,Orchestra,PREP,Music Theory,DUTY_HALL,PREP,TEACHER'
  ].join('\n');

  const preview = env.call('previewScheduleImport', csvText);
  assert.ok(preview.ok);
  assert.strictEqual(preview.summary.toAdd, 1);
  assert.strictEqual(preview.summary.toUpdate, 1);
  assert.strictEqual(preview.diffs.update[0].email, 'adoe@school.edu');
  assert.ok(preview.diffs.update[0].changes.some(d => d.field === 'P1' && d.newVal === 'Honors Bio - Rm 101'));

  // 4. Apply merge
  const applyRes = env.call('applyScheduleImport', csvText, 'MERGE_UPDATE');
  assert.ok(applyRes.ok, applyRes.message);
  assert.strictEqual(applyRes.scheduleData.teachers.length, 26, 'After adding 1 via merge, total should be 26');
  const aliceAfter = applyRes.scheduleData.teachers.find(t => t.email === 'adoe@school.edu');
  assert.strictEqual(aliceAfter.periods['1'], 'Honors Bio - Rm 101');
  assert.strictEqual(aliceAfter.role, 'ADMIN');
});
