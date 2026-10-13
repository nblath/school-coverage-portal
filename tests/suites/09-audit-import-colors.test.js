/**
 * Suite: Administrative Provenance Audit Log, Flexible Schedule Import & Template, and Chip/Color Customizations
 * (`tests/suites/09-audit-import-colors.test.js`)
 */
const { test, assert, bootstrap, T } = require('../harness');

test('activity ledger logs GRANT_ADMIN, REVOKE_ADMIN, ROSTER_EDIT, ROSTER_DELETE, ROSTER_IMPORT, ROSTER_RESTORE, and SETTINGS_UPDATE', () => {
  const env = bootstrap();

  // 1. Grant and revoke admin access via AdminAccess endpoints
  const grantRes = env.call('addPortalAdmin', T('bsmith'));
  assert.ok(grantRes.ok);
  const revokeRes = env.call('removePortalAdmin', T('bsmith'));
  assert.ok(revokeRes.ok);

  // 2. Edit a teacher schedule row (including promoting role to ADMIN)
  const saveRes = env.call('saveTeacherScheduleRow', {
    email: 'newteacher@school.edu',
    name: 'Nora Zimmerman',
    department: 'Music',
    homeroom: 'HR - Rm 305',
    role: 'ADMIN',
    periods: { 1: 'Choir - Rm 305', 2: 'PREP', 3: 'Band - Rm 305', 4: 'LUNCH', 5: 'PREP', 6: 'DUTY_OFFICE', 7: 'Orchestra - Rm 305', 8: 'PREP', 9: 'Choir - Rm 305' }
  });
  assert.ok(saveRes.ok);

  // 3. Delete the newly added teacher row
  const delRes = env.call('deleteTeacherScheduleRow', 'newteacher@school.edu');
  assert.ok(delRes.ok);

  // 4. Restore roster backup created before delete
  const restoreRes = env.call('restoreRosterBackup');
  assert.ok(restoreRes.ok);

  // 5. Update portal settings with custom color palette & chip customizations
  const setRes = env.call('savePortalSettings', {
    colorPalettePreset: 'colorblind_safe',
    showLunchWarningChip: false,
    chipCustomizations: {
      STATUS_OPEN: { label: 'Sub Needed', color: 'rose' },
      SCHED_PREP: { label: 'PLAN', color: 'sky' }
    }
  });
  assert.ok(setRes.ok);
  assert.strictEqual(setRes.settings.colorPalettePreset, 'colorblind_safe');
  assert.strictEqual(setRes.settings.showLunchWarningChip, false);
  assert.strictEqual(setRes.settings.chipCustomizations.STATUS_OPEN.label, 'Sub Needed');
  assert.strictEqual(setRes.settings.chipCustomizations.STATUS_OPEN.color, 'rose');

  // Verify all provenance actions appear in getActivityLedger
  const ledger = env.call('getActivityLedger', 50);
  const actionsLogged = new Set(ledger.map(e => e.action));
  assert.ok(actionsLogged.has('GRANT_ADMIN'), 'GRANT_ADMIN logged in Event_Log');
  assert.ok(actionsLogged.has('REVOKE_ADMIN'), 'REVOKE_ADMIN logged in Event_Log');
  assert.ok(actionsLogged.has('ROSTER_EDIT'), 'ROSTER_EDIT logged in Event_Log');
  assert.ok(actionsLogged.has('ROSTER_DELETE'), 'ROSTER_DELETE logged in Event_Log');
  assert.ok(actionsLogged.has('ROSTER_RESTORE'), 'ROSTER_RESTORE logged in Event_Log');
  assert.ok(actionsLogged.has('SETTINGS_UPDATE'), 'SETTINGS_UPDATE logged in Event_Log');

  // Verify human-readable scope labels on administrative ledger entries
  const grantEvent = ledger.find(e => e.action === 'GRANT_ADMIN');
  assert.strictEqual(grantEvent.periodLabel, 'Admin Role');
  const rosterEvent = ledger.find(e => e.action === 'ROSTER_EDIT');
  assert.strictEqual(rosterEvent.periodLabel, 'Master Schedule');
  const settingsEvent = ledger.find(e => e.action === 'SETTINGS_UPDATE');
  assert.strictEqual(settingsEvent.periodLabel, 'Settings');
});

test('flexible schedule import: supports TSV, semicolon, pipe, arbitrary header order, First+Last name split, "Last, First", headerless Name-first, and duty/prep synonym normalization', () => {
  const env = bootstrap();

  // 1. Downloadable CSV template endpoint returns valid template that parses cleanly
  const tplRes = env.call('getScheduleImportTemplateCsv');
  assert.ok(tplRes.ok);
  assert.ok(tplRes.csv.includes('Teacher_Email,Teacher_Name,Department,Homeroom,P1,P2,P3,P4,P5,P6,P7,P8,P9,Role'));
  const tplPreview = env.call('previewScheduleImport', tplRes.csv);
  assert.strictEqual(tplPreview.totalIncoming, 2);
  assert.strictEqual(tplPreview.formatInfo.hasHeader, true);

  // 2. Reordered columns + split First_Name & Last_Name + semicolon delimiter + synonym normalization
  const semicolonReordered = [
    'Dept;Last_Name;First_Name;Staff_Email;Advisory;Period 1;Period 2;Period 3;Period 4;Period 5;Period 6;Period 7;Period 8;Period 9;Is_Admin',
    'Fine Arts;Rivera;Mateo;mrivera@school.edu;Adv 110;Studio Art - Rm 110;Planning Period;AP Art - Rm 110;Cafeteria Duty;Lunch;Conference;Hall Duty;Office Duty;Ceramics - Rm 110;YES'
  ].join('\n');

  const semiPreview = env.call('previewScheduleImport', semicolonReordered);
  assert.strictEqual(semiPreview.totalIncoming, 1);
  assert.strictEqual(semiPreview.formatInfo.delimiter, ';');
  assert.strictEqual(semiPreview.formatInfo.hasHeader, true);
  const parsedMateo = semiPreview.added[0];
  assert.strictEqual(parsedMateo.email, 'mrivera@school.edu');
  assert.strictEqual(parsedMateo.name, 'Mateo Rivera');
  assert.strictEqual(parsedMateo.department, 'Fine Arts');
  assert.strictEqual(parsedMateo.homeroom, 'Adv 110');
  assert.strictEqual(parsedMateo.role, 'ADMIN');
  assert.strictEqual(parsedMateo.periods['2'], 'PREP', 'Planning Period normalized to PREP');
  assert.strictEqual(parsedMateo.periods['4'], 'DUTY_CAF', 'Cafeteria Duty normalized to DUTY_CAF');
  assert.strictEqual(parsedMateo.periods['5'], 'LUNCH', 'Lunch normalized to LUNCH');
  assert.strictEqual(parsedMateo.periods['6'], 'PREP', 'Conference normalized to PREP');
  assert.strictEqual(parsedMateo.periods['7'], 'DUTY_HALL', 'Hall Duty normalized to DUTY_HALL');
  assert.strictEqual(parsedMateo.periods['8'], 'DUTY_OFFICE', 'Office Duty normalized to DUTY_OFFICE');

  // 3. Pipe-delimited with "Last, First" name format and Block 1..9 headers
  const pipeSchedule = [
    'Name|Email|Subject|HR|Block 1|Block 2|Block 3|Block 4|Block 5|Block 6|Block 7|Block 8|Block 9',
    '"Kowalski, Robert"|rkowalski@school.edu|History|HR 210|US History - Rm 210|Prep|World History - Rm 210|Lunch|Bathroom Duty|Free|Admin Duty|Civics - Rm 210|Prep'
  ].join('\n');

  const pipePreview = env.call('previewScheduleImport', pipeSchedule);
  assert.strictEqual(pipePreview.totalIncoming, 1);
  assert.strictEqual(pipePreview.formatInfo.delimiter, '|');
  const updatedRob = pipePreview.updated[0].incoming;
  assert.strictEqual(updatedRob.name, 'Robert Kowalski', '"Kowalski, Robert" normalized to "Robert Kowalski"');
  assert.strictEqual(updatedRob.periods['2'], 'PREP');
  assert.strictEqual(updatedRob.periods['5'], 'DUTY_HALL', 'Bathroom Duty normalized to DUTY_HALL');
  assert.strictEqual(updatedRob.periods['6'], 'PREP', 'Free normalized to PREP');
  assert.strictEqual(updatedRob.periods['7'], 'DUTY_OFFICE', 'Admin Duty normalized to DUTY_OFFICE');

  // 4. Headerless TSV where Name is in column 0 and Email is in column 1
  const headerlessTsv = [
    'Alice Doe\tadoe@school.edu\tScience\tHR - Rm 101\tBiology - Rm 101\tPrep\tBiology - Rm 101\tLunch\tChemistry - Rm 102\tCaf Duty\tBiology - Rm 101\tPrep\tBiology - Rm 101\tTEACHER'
  ].join('\n');

  const tsvPreview = env.call('previewScheduleImport', headerlessTsv);
  assert.strictEqual(tsvPreview.totalIncoming, 1);
  assert.strictEqual(tsvPreview.formatInfo.hasHeader, false);
  const tsvRow = (tsvPreview.updated[0] && tsvPreview.updated[0].incoming) || tsvPreview.unchanged[0];
  assert.strictEqual(tsvRow.email, 'adoe@school.edu');
  assert.strictEqual(tsvRow.name, 'Alice Doe');

  // 5. Apply import logs ROSTER_IMPORT to Event_Log
  const applyRes = env.call('applyScheduleImport', semicolonReordered, 'MERGE_UPDATE');
  assert.ok(applyRes.ok);
  assert.strictEqual(applyRes.addedCount, 1);
  const ledger = env.call('getActivityLedger', 10);
  assert.strictEqual(ledger[0].action, 'ROSTER_IMPORT');
});

test('36. Custom Schedule & Status Chip CRUD: add, edit, and remove/disable legend & chip options', () => {
  const env = bootstrap();

  const customChips = [
    { id: 'PLC_MEETING', code: 'PLC', label: 'PLC Meeting', tag: 'PLC', color: 'indigo', behavior: 'DUTY_BLOCK', enabled: true },
    { id: 'PEER_MENTOR', code: 'MENTOR', label: 'Peer Mentoring', tag: 'MENTOR', color: 'teal', behavior: 'DUTY_OFFICE', enabled: true },
    { id: 'PREP', code: 'PREP', label: 'Planning Period', tag: 'PLAN', color: 'sky', behavior: 'PREP', enabled: true },
    { id: 'DUTY_HALL', code: 'DUTY_HALL', label: 'Hall Duty', tag: 'DUTY', color: 'orange', behavior: 'DUTY_BLOCK', enabled: false }
  ];
  const disabledChips = ['STATUS_WARN_2_CLASSES', 'SCHED_DUTY_HALL'];

  const saveRes = env.call('savePortalSettings', {
    scheduleChips: customChips,
    disabledChips: disabledChips
  });
  assert.ok(saveRes.ok);

  const settingsData = env.call('getPortalSettingsData');
  assert.ok(settingsData.ok);
  assert.deepStrictEqual(settingsData.settings.disabledChips, disabledChips);

  const chips = settingsData.settings.scheduleChips;
  assert.strictEqual(chips.length, 4);

  const plc = chips.find(c => c.id === 'PLC_MEETING');
  assert.ok(plc);
  assert.strictEqual(plc.code, 'PLC');
  assert.strictEqual(plc.label, 'PLC Meeting');
  assert.strictEqual(plc.tag, 'PLC');
  assert.strictEqual(plc.color, 'indigo');
  assert.strictEqual(plc.behavior, 'DUTY_BLOCK');
  assert.strictEqual(plc.enabled, true);

  const mentor = chips.find(c => c.id === 'PEER_MENTOR');
  assert.ok(mentor);
  assert.strictEqual(mentor.code, 'MENTOR');
  assert.strictEqual(mentor.label, 'Peer Mentoring');
  assert.strictEqual(mentor.tag, 'MENTOR');
  assert.strictEqual(mentor.color, 'teal');
  assert.strictEqual(mentor.behavior, 'DUTY_OFFICE');
  assert.strictEqual(mentor.enabled, true);

  const prep = chips.find(c => c.id === 'PREP');
  assert.ok(prep);
  assert.strictEqual(prep.code, 'PREP');
  assert.strictEqual(prep.label, 'Planning Period');
  assert.strictEqual(prep.tag, 'PLAN');
  assert.strictEqual(prep.color, 'sky');
  assert.strictEqual(prep.behavior, 'PREP');
  assert.strictEqual(prep.enabled, true);

  const hall = chips.find(c => c.id === 'DUTY_HALL');
  assert.ok(hall);
  assert.strictEqual(hall.code, 'DUTY_HALL');
  assert.strictEqual(hall.label, 'Hall Duty');
  assert.strictEqual(hall.tag, 'DUTY');
  assert.strictEqual(hall.color, 'orange');
  assert.strictEqual(hall.behavior, 'DUTY_BLOCK');
  assert.strictEqual(hall.enabled, false);

  assert.strictEqual(env.call('classifyScheduleValue_', 'PLC - Room 200'), 'DUTY_BLOCK');
  assert.strictEqual(env.call('classifyScheduleValue_', 'MENTOR'), 'DUTY_OFFICE');
  assert.strictEqual(env.call('classifyScheduleValue_', 'Planning Period'), 'PREP');
  assert.strictEqual(env.call('classifyScheduleValue_', 'DUTY_HALL'), 'CLASS');
});

test('37. Optional Allowed Email Domains ACL restricts non-matching domains while protecting verified admins', () => {
  const env = bootstrap();

  const saveRes = env.call('savePortalSettings', {
    allowedDomains: '@school.edu, district.org'
  });
  assert.ok(saveRes.ok);
  assert.strictEqual(saveRes.settingsData.settings.allowedDomains, 'school.edu, district.org');

  // Allowed primary domain user succeeds
  env.as('alice.doe@school.edu');
  const dashAllowed = env.call('getDashboardData');
  assert.strictEqual(dashAllowed.currentUser, 'alice.doe@school.edu');

  // Allowed subdomain user succeeds
  assert.strictEqual(env.call('isEmailDomainAllowed_', 'teacher@highschool.district.org'), true);
  assert.strictEqual(env.call('isEmailDomainAllowed_', 'outsider@gmail.com'), false);

  // Non-matching domain user is blocked by requireUser_
  env.as('outsider@gmail.com');
  assert.throws(() => {
    env.call('getDashboardData');
  }, /restricted to @school\.edu, @district\.org/);

  // Verified admin is never locked out even if their email is on another domain
  env.as('admin@school.edu');
  env.call('addPortalAdmin', 'it-director@gmail.com');
  env.as('it-director@gmail.com');
  const adminDash = env.call('getDashboardData');
  assert.strictEqual(adminDash.isAdmin, true);
});

