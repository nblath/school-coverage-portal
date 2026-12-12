/**
 * Suite: Outbox, Email Queue, Settings, Roster Admin & Schedule Import Regressions (`tests/suites/14b-reg-roster-mail.test.js`)
 */
const { test, assert, bootstrap, today, vm, T } = require('../harness');

test('[BUG-04] outbox history hydrates across fresh executions and logs SENT only after MailApp succeeds', () => {
  const env = bootstrap();
  env.call('savePortalSettings', { emailMode: 'DELAYED_QUEUE', emailDelayMinutes: 3 });
  env.call('sendTestPortalEmail', T('egarcia'));

  // Fresh isolate: outbox memory is empty -> must hydrate from CacheService on next write & status update
  env.freshExecution();
  env.call('sendTestPortalEmail', T('bsmith'));
  const flushRes = env.call('flushEmailQueueNow');
  assert.strictEqual(flushRes.sentCount, 2);

  env.freshExecution();
  const outbox = env.call('getPortalSettingsData').recentOutbox;
  assert.strictEqual(outbox.length, 2, 'Both outbox items preserved across fresh executions');
  assert.ok(outbox.every(it => it.status === 'SENT'), 'Both items updated from QUEUED to SENT across isolates');

  // IMMEDIATE mode failure logs FAILED instead of SENT and rethrows
  env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  env.ctx.MailApp.sendEmail = () => { throw new Error('SMTP rejected'); };
  assert.throws(() => env.call('sendTestPortalEmail', T('fnguyen')), /SMTP rejected/);
  const latest = env.call('getPortalSettingsData').recentOutbox[0];
  assert.strictEqual(latest.status, 'FAILED', 'Failed IMMEDIATE send recorded as FAILED, not SENT');
});

test('[BUG-30] per-item flushDueEmails_ failure isolation prevents bricking loadContext_ or re-sending SENT items', () => {
  const env = bootstrap();
  env.call('savePortalSettings', { emailMode: 'DELAYED_QUEUE', emailDelayMinutes: 1 });
  env.call('sendTestPortalEmail', T('egarcia'));
  env.call('sendTestPortalEmail', 'broken@school.edu');
  env.call('sendTestPortalEmail', T('bsmith'));

  env.now = new Date('2026-10-14T14:00:00Z').getTime() + 2 * 60000;
  env.ctx.MailApp.sendEmail = (to, subj, body, opts) => {
    if (to === 'broken@school.edu') throw new Error('Bad mailbox');
    env.emails.push({ to, subj, body, options: opts });
  };

  // Must not throw on loadContext_ / getDashboardData / getPortalSettingsData
  const dash = env.call('getDashboardData');
  assert.ok(dash.slots !== undefined);
  assert.strictEqual(env.emails.length, 2, 'Good items #1 and #3 still sent despite item #2 failure');

  const settingsData = env.call('getPortalSettingsData');
  assert.strictEqual(settingsData.queue.length, 0, 'Failed item removed from active queue so it cannot re-brick');
  assert.ok(settingsData.recentOutbox.some(n => n.to === 'broken@school.edu' && n.status === 'FAILED'));

  // Subsequent flush does not re-send already-sent items
  env.call('flushEmailQueueNow');
  assert.strictEqual(env.emails.length, 2);
});

test('[BUG-34] DELAYED_QUEUE scales past 15+ items (>9KB total), truncates >7KB bodies, and reloads after freshExecution()', () => {
  const env = bootstrap();
  env.call('savePortalSettings', { emailMode: 'DELAYED_QUEUE', emailDelayMinutes: 5 });

  for (let i = 0; i < 20; i++) {
    env.ctx.enqueueDelayedEmail_({
      offerId: 'OFF_' + i,
      to: 'teacher' + i + '@school.edu',
      subject: 'Coverage #' + i,
      body: 'B'.repeat(900),
      type: 'CONFIRMED',
      delayMinutes: 5
    });
  }
  const hugeItem = env.ctx.enqueueDelayedEmail_({
    offerId: 'OFF_HUGE',
    to: 'huge@school.edu',
    subject: 'Huge body',
    body: 'X'.repeat(12000),
    type: 'CONFIRMED',
    delayMinutes: 5
  });
  assert.ok(hugeItem.body.length <= 7020, 'Queued email body truncated under ~7KB cap');

  const mbItem = env.ctx.enqueueDelayedEmail_({
    offerId: 'OFF_UTF8',
    to: 'utf8@school.edu',
    subject: 'Multi-byte UTF-8 body',
    body: '\u2014'.repeat(4000),
    type: 'CONFIRMED',
    delayMinutes: 5
  });
  assert.ok(Buffer.byteLength(JSON.stringify(mbItem), 'utf8') <= 8500, 'Multi-byte UTF-8 body trimmed by UTF-8 bytes under 9,216B cap');

  env.freshExecution();
  const q = env.call('getPortalSettingsData').queue;
  assert.strictEqual(q.length, 22, 'All 22 queued items (>18KB total) persisted and reloaded across freshExecution()');

  // Verify loadEmailQueue_ does not short-circuit on stale EMAIL_QUEUE_MEMORY_
  vm.runInContext('EMAIL_QUEUE_MEMORY_.push({ id: "STALE_ONLY", status: "QUEUED" });', env.ctx);
  const reloaded = env.call('loadEmailQueue_', true);
  assert.ok(!reloaded.some(x => x.id === 'STALE_ONLY'));
});

test('[BUG-35][BUG-67] cancelQueuedEmailsForOfferDetailed_ tracks CONFIRMED recipients only and rekeyQueuedEmailsForOffer_ updates queued location', () => {
  const env = bootstrap();
  env.call('savePortalSettings', { emailMode: 'DELAYED_QUEUE', emailDelayMinutes: 5 });

  // 1. Release request alert queued -> confirmedRecipients must be []
  env.ctx.enqueueDelayedEmail_({ offerId: 'O1', to: 'admin@school.edu', subject: '[Release Requested] P1 - Alice Doe (2026-10-14)', body: '- Location: Rm 101', type: 'RELEASE_REQUEST', delayMinutes: 5 });
  const det1 = env.call('cancelQueuedEmailsForOfferDetailed_', 'O1', 'Approved');
  assert.strictEqual(det1.total, 1);
  assert.deepStrictEqual(det1.confirmedRecipients, []);

  // 2. Confirmed email queued -> rekey updates offerId + location in subject & body + outbox
  const qItem = env.call('enqueueDelayedEmail_', {
    offerId: 'O2',
    to: 'egarcia@school.edu',
    subject: '[Coverage Confirmed] Period 3 - Rm 101 (2026-10-14)',
    body: 'Hi Elena,\n- Location / Course: Rm 101\nDone.',
    type: 'CONFIRMED',
    delayMinutes: 5
  });
  env.call('recordNotification_', 'egarcia@school.edu', qItem.subject, qItem.body, 'CONFIRMED', { status: 'QUEUED', queueId: qItem.id, offerId: 'O2' });

  const rekeyed = env.call('rekeyQueuedEmailsForOffer_', 'O2', 'O2_NEW', 'Bio Lab 205');
  assert.strictEqual(rekeyed, 1);
  const qAfter = env.call('getPortalSettingsData').queue.find(x => x.id === qItem.id);
  assert.strictEqual(qAfter.offerId, 'O2_NEW');
  assert.ok(qAfter.subject.includes('Bio Lab 205') && qAfter.body.includes('- Location / Course: Bio Lab 205'));

  // Cancelling new Offer_ID reports confirmedRecipients
  const det2 = env.call('cancelQueuedEmailsForOfferDetailed_', 'O2_NEW', 'Swapped');
  assert.strictEqual(det2.total, 1);
  assert.deepStrictEqual(det2.confirmedRecipients, ['egarcia@school.edu']);
});

test('[BUG-65] savePortalSettings validates replyToEmail and sendTestPortalEmail handles skippedNoEmail', () => {
  const env = bootstrap();
  assert.throws(() => env.call('savePortalSettings', { replyToEmail: 'not-an-email' }), /Invalid Reply-To/);

  env.props.PORTAL_SETTINGS_JSON = JSON.stringify({ replyToEmail: 'bad-stored-value', emailMode: 'DRY_RUN' });
  env.freshExecution();
  const sData = env.call('getPortalSettingsData');
  assert.strictEqual(sData.settings.replyToEmail, '', 'Corrupt stored replyToEmail normalized to blank');

  const testSub = env.call('sendTestPortalEmail', 'sub.mcarter@no-email.local');
  assert.strictEqual(testSub.ok, false);
  assert.strictEqual(testSub.outcome.skippedNoEmail, true);
  assert.ok(/Skipped/i.test(testSub.message));
});

test('[BUG-06][BUG-74] SUB promotion clears [SUB_DAYS:...] and previousEmail safely upgrades @no-email.local sub', () => {
  const env = bootstrap();

  // BUG-06: Promote Miles Carter (SUB) -> TEACHER -> role stays TEACHER and subSchedule cleared
  const promRes = env.call('saveTeacherScheduleRow', {
    email: T('mcarter'), name: 'Miles Carter', department: 'Science', role: 'TEACHER',
    periods: { HR: '', '1': 'PREP', '2': 'PREP', '3': 'PREP', '4': 'LUNCH', '5': 'PREP', '6': 'PREP', '7': 'PREP', '8': 'PREP', '9': 'PREP' }
  });
  assert.ok(promRes.ok);
  const carter = promRes.scheduleData.teachers.find(t => t.email === T('mcarter'));
  assert.strictEqual(carter.role, 'TEACHER');
  assert.strictEqual(carter.exemptReason, '');
  assert.strictEqual(carter.subSchedule, null);

  // BUG-74: Create email-less sub and upgrade via previousEmail
  env.call('saveTeacherScheduleRow', { email: '', name: 'Sam Guest', department: 'Substitute', role: 'SUB', periods: { '1': 'PREP' } });
  const placeholder = 'sub.sam.guest@no-email.local';
  const countBefore = env.call('getMasterScheduleData').teachers.length;

  // Reject upgrading to already-existing email or from non-placeholder email
  assert.throws(() => env.call('saveTeacherScheduleRow', { previousEmail: placeholder, email: T('adoe'), name: 'Sam Guest', role: 'SUB', periods: {} }), /already exists/);
  assert.throws(() => env.call('saveTeacherScheduleRow', { previousEmail: T('adoe'), email: 'x@school.edu', name: 'Alice Doe', role: 'TEACHER', periods: {} }), /@no-email\.local/);

  // Block upgrade if placeholder has active today/future slot
  env.call('createCoverageSlot', 'Alice Doe', '1', 'Rm 101', today());
  const offId = env.call('getDashboardData').slots[0].offerId;
  env.call('assignCoverageSlot', offId, placeholder, {});
  assert.throws(() => env.call('saveTeacherScheduleRow', { previousEmail: placeholder, email: 'sam.guest@school.edu', name: 'Sam Guest', role: 'SUB', periods: {} }), /Safety Block/);
  env.call('releaseCoverageSlot', offId);

  // Clean upgrade replaces row without duplicating
  const upgRes = env.call('saveTeacherScheduleRow', {
    previousEmail: placeholder, email: 'sam.guest@school.edu', name: 'Sam Guest', department: 'Substitute', role: 'SUB', periods: { '1': 'PREP' }
  });
  assert.ok(upgRes.ok);
  assert.strictEqual(upgRes.scheduleData.teachers.length, countBefore, 'No duplicate row created');
  assert.ok(!upgRes.scheduleData.teachers.some(t => t.email === placeholder));
  assert.ok(upgRes.scheduleData.teachers.some(t => t.email === 'sam.guest@school.edu'));
});

test('[BUG-36][BUG-66] ScheduleImport parses P1..P16, preserves omitted Role/periods, handles @ headers, bare digits, dept-fallback, unclosed quotes, and surfaces errors', () => {
  const env = bootstrap();
  // Grant ADMIN to Elena first, then import CSV omitting Role column -> Elena MUST stay ADMIN
  env.call('addPortalAdmin', T('egarcia'));
  const partialCsv = [
    '"Email (@school.edu)",Department,P10,P11,1,2',
    T('egarcia') + ',World Languages,Seminar 10,Lab 11,Spanish I,PREP',
    'newsub@school.edu,Substitute,PREP,PREP,PREP,PREP'
  ].join('\n');
  const prev1 = env.call('previewScheduleImport', partialCsv);
  assert.strictEqual(prev1.formatInfo.hasHeader, true, 'Header with @school.edu recognized');
  const elenaDiff = prev1.updated.find(u => u.email === T('egarcia'));
  assert.ok(!elenaDiff.changes.some(c => c.field === 'Role'), 'No phantom Role diff when Role column omitted');
  assert.ok(elenaDiff.changes.some(c => c.field === 'P10' && c.newVal === 'Seminar 10'));
  const newSub = prev1.added.find(a => a.email === 'newsub@school.edu');
  assert.strictEqual(newSub.name, 'newsub', 'Department col 1 not used as teacher name');
  assert.strictEqual(newSub.periods['1'], 'PREP');

  const app1 = env.call('applyScheduleImport', partialCsv, 'MERGE_UPDATE');
  assert.ok(app1.ok);
  const elenaAfter = app1.scheduleData.teachers.find(t => t.email === T('egarcia'));
  assert.strictEqual(elenaAfter.role, 'ADMIN', 'Existing ADMIN preserved when Role col omitted');
  assert.strictEqual(elenaAfter.periods['10'], 'Seminar 10');

  // SUB role preserved + P1 prioritized over bare digit '1' + partial errors surfaced + unclosed quote caught
  const mixedCsv = [
    'Row,Name,Email,Dept,P1,1,Role',
    '1,Miles Carter,' + T('mcarter') + ',Substitute,PREP,IGNORE_BARE,SUB',
    '2,Bad Teacher,not-an-email,Science,Bio,IGNORE,TEACHER'
  ].join('\n');
  const prev2 = env.call('previewScheduleImport', mixedCsv);
  assert.strictEqual(prev2.errors.length, 1);
  assert.ok(prev2.errors[0].includes('not-an-email'), 'Reports invalid email cell cols[eIdx], not Name');
  const app2 = env.call('applyScheduleImport', mixedCsv, 'MERGE_UPDATE');
  assert.strictEqual(app2.errorCount, 1);
  assert.strictEqual(app2.scheduleData.teachers.find(t => t.email === T('mcarter')).role, 'SUB');
  assert.strictEqual(app2.scheduleData.teachers.find(t => t.email === T('mcarter')).periods['1'], 'PREP');

  const unclosedCsv = 'Email,Name\n"broken@school.edu,Broken';
  const prevBad = env.call('previewScheduleImport', unclosedCsv);
  assert.ok(prevBad.errors.some(e => /unclosed quote/i.test(e)));
  assert.throws(() => env.call('applyScheduleImport', unclosedCsv, 'MERGE_UPDATE'), /unclosed quote/i);
});

test('[BUG-37][BUG-38][BUG-39] admin transition diffing, chunked >9KB roster backup, and trimmed P10..P16 preservation/expansion', () => {
  const env = bootstrap();

  // BUG-37: Demote granted admin removes from ADMIN_EMAILS & clears cache, while leaving owner/non-transitioned admins intact
  env.call('saveTeacherScheduleRow', { email: 'admin@school.edu', name: 'Portal Admin', role: 'ADMIN', periods: {} });
  env.call('saveTeacherScheduleRow', { email: 'owner@school.edu', name: 'Sheet Owner', role: 'ADMIN', periods: {} });
  env.call('addPortalAdmin', T('egarcia'));
  assert.ok(env.props.ADMIN_EMAILS.includes(T('egarcia')));
  assert.throws(() => env.call('saveTeacherScheduleRow', { email: 'admin@school.edu', name: 'Portal Admin', role: 'TEACHER', periods: {} }), /own administrator/);
  assert.throws(() => env.call('saveTeacherScheduleRow', { email: 'owner@school.edu', name: 'Sheet Owner', role: 'TEACHER', periods: {} }), /Owner/);

  env.call('saveTeacherScheduleRow', {
    email: T('egarcia'), name: 'Elena Garcia', department: 'World Languages', role: 'TEACHER',
    periods: { '1': 'Spanish I - Rm 130', '2': 'Spanish II - Rm 130', '3': 'PREP' }
  });
  assert.ok(!env.props.ADMIN_EMAILS.includes(T('egarcia')), 'Demoted teacher removed from ADMIN_EMAILS');
  assert.ok(env.props.ADMIN_EMAILS.includes('admin@school.edu'), 'Bootstrap admin remains in ADMIN_EMAILS');
  env.as(T('egarcia'));
  assert.strictEqual(env.call('getDashboardData').isAdmin, false);
  env.as('admin@school.edu');
  env.call('deleteTeacherScheduleRow', 'admin@school.edu', { forceActiveDay: true });
  env.call('deleteTeacherScheduleRow', 'owner@school.edu', { forceActiveDay: true });

  // BUG-39: Preserve omitted periods when maxPeriods lowered, and expand trimmed sheet columns for P10..P12
  env.call('savePortalSettings', { maxPeriods: '12' });
  env.ss.getSheetByName('Master_Schedule').maxCols = 17; // simulate trimmed 17-col sheet
  env.call('saveTeacherScheduleRow', {
    email: T('adoe'), name: 'Alice Doe', department: 'Science', role: 'TEACHER',
    periods: { HR: 'Rm 101', '1': 'Bio', '8': 'AP Bio', '12': 'Sci Seminar' }
  });
  const schedSheet = env.ss.getSheetByName('Master_Schedule');
  assert.ok(schedSheet.getMaxColumns() >= 20, 'Sheet expanded for P10..P12');
  assert.strictEqual(schedSheet.getRange(1, 20, 1, 1).getValues()[0][0], 'P12');

  // Lower maxPeriods to 7 and save omitting '8' and '12' -> preserved; explicit '' clears
  env.call('savePortalSettings', { maxPeriods: '7' });
  const afterLower = env.call('saveTeacherScheduleRow', {
    email: T('adoe'), name: 'Alice Doe', department: 'Science', role: 'TEACHER',
    periods: { HR: 'Rm 101', '1': 'Bio', '8': '' }
  });
  const adoeAfter = afterLower.scheduleData.teachers.find(t => t.email === T('adoe'));
  assert.strictEqual(adoeAfter.periods['8'], '', 'Explicit empty string clears P8');
  assert.strictEqual(adoeAfter.periods['12'], 'Sci Seminar', 'Omitted P12 preserved');

  // BUG-38: Chunked backup >9KB across 25+ staff, clears admin cache on restore, and surfaces storage failure
  const delRes = env.call('deleteTeacherScheduleRow', T('bsmith'));
  assert.ok(delRes.backupSaved && env.props.ROSTER_BACKUP_META_V1 && env.props.ROSTER_BACKUP_JSON_0 && env.props.ROSTER_BACKUP_JSON_1);
  env.cache['isAdmin:' + T('bsmith')] = '1'; // stale cached admin bit
  const restRes = env.call('restoreRosterBackup');
  assert.strictEqual(restRes.restoredCount, 25);
  assert.strictEqual(env.cache['isAdmin:' + T('bsmith')], '0', 'restoreRosterBackup invalidated stale 1 bit and recomputed 0');

  const origSetProp = env.ctx.PropertiesService.getScriptProperties;
  env.ctx.PropertiesService.getScriptProperties = () => ({
    getProperty: k => env.props[k] || null,
    getKeys: () => Object.keys(env.props),
    setProperty: (k, v) => {
      if (k.startsWith('ROSTER_BACKUP_')) throw new Error('Simulated storage full');
      env.props[k] = v;
    },
    deleteProperty: k => { delete env.props[k]; }
  });
  const failBackupRes = env.call('deleteTeacherScheduleRow', T('cjones'));
  assert.strictEqual(failBackupRes.backupSaved, false);
  assert.ok(/warning: backup snapshot/i.test(failBackupRes.message), 'Failure surfaced instead of claiming saved');
  env.ctx.PropertiesService.getScriptProperties = origSetProp;
});

test('[BUG-60] setCoverageExemption start/until payload creates bounded single-day exemption rather than indefinite', () => {
  const env = bootstrap();
  const t = today();
  const res = env.call('setCoverageExemption', { email: T('adoe'), start: t, until: t, reason: 'Single-day workshop' });
  assert.ok(res.ok && res.exemption);
  assert.strictEqual(res.exemption.indefinite, false);
  assert.strictEqual(res.exemption.start, t);
  assert.strictEqual(res.exemption.until, t);
});

