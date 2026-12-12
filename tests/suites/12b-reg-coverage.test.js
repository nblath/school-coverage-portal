/**
 * Suite: Coverage, RBAC Overrides, Fencing, Cross-Offer Races & Releases (`tests/suites/12b-reg-coverage.test.js`)
 * Covers BUG-17, 18, 35, 40, 54, 62, 63, 64, 67.
 */
const { test, assert, bootstrap, today, T } = require('../harness');

test('[BUG-17] hardBlock/exempt require override:true; dutyBlock distinguishes assign/swap vs admin self-claim', () => {
  const env = bootstrap();
  const t = today();
  env.call('setCoverageExemption', { email: T('dlee'), start: t, until: t, reason: 'Testing' });
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', '2', '4', '8']);
  const byP = p => env.call('getDashboardData').slots.find(s => s.period === p);

  // Non-admin stays BLOCKED on hardBlock (P2 Calc), dutyBlock (P8 DUTY_CAF), and exempt (P4) even with override:true
  env.as(T('fnguyen'));
  assert.strictEqual(env.call('claimCoverageSlot', byP('2').offerId, '', { acknowledgeWarnings: true, override: true }).status, 'BLOCKED');
  assert.strictEqual(env.call('claimCoverageSlot', byP('8').offerId, '', { acknowledgeWarnings: true, override: true }).status, 'BLOCKED');
  env.as(T('dlee'));
  assert.strictEqual(env.call('claimCoverageSlot', byP('4').offerId, '', { acknowledgeWarnings: true, override: true }).status, 'BLOCKED');

  // Admin assignCoverageSlot on hardBlock / exempt rejects acknowledgeWarnings without override:true
  env.as('admin@school.edu');
  assert.strictEqual(env.call('assignCoverageSlot', byP('2').offerId, T('fnguyen'), { acknowledgeWarnings: true }).status, 'NEEDS_CONFIRMATION');
  assert.strictEqual(env.call('assignCoverageSlot', byP('4').offerId, T('dlee'), { acknowledgeWarnings: true }).status, 'NEEDS_CONFIRMATION');
  assert.ok(env.call('assignCoverageSlot', byP('4').offerId, T('dlee'), { override: true }).ok);

  // swapCoverageSlot on hardBlock (egarcia P4=Span I) and exempt (dlee) requires override:true; dutyBlock accepts acknowledgeWarnings
  env.call('addPortalAdmin', T('fnguyen'));
  assert.strictEqual(env.call('swapCoverageSlot', byP('4').offerId, T('egarcia'), { acknowledgeWarnings: true }).status, 'NEEDS_CONFIRMATION');
  assert.ok(env.call('swapCoverageSlot', byP('4').offerId, T('hkim'), {}).ok); // P4 hkim=PREP -> clean
  assert.strictEqual(env.call('swapCoverageSlot', byP('4').offerId, T('dlee'), { acknowledgeWarnings: true }).status, 'NEEDS_CONFIRMATION');
  const p2Assign = env.call('assignCoverageSlot', byP('2').offerId, T('cjones'), {}); // P2 cjones=class -> busy
  assert.strictEqual(p2Assign.status, 'NEEDS_CONFIRMATION');
  assert.ok(env.call('assignCoverageSlot', byP('2').offerId, T('cjones'), { override: true }).ok);
  assert.strictEqual(env.call('swapCoverageSlot', byP('2').offerId, T('fnguyen'), { acknowledgeWarnings: true }).status, 'NEEDS_CONFIRMATION');
  assert.ok(env.call('swapCoverageSlot', byP('2').offerId, T('fnguyen'), { override: true }).ok);
  // Admin assign on dutyBlock accepts acknowledgeWarnings:true; swap on dutyBlock (P8 fnguyen DUTY_CAF) accepts acknowledgeWarnings:true
  const p8Res = env.call('assignCoverageSlot', byP('8').offerId, T('egarcia'), { override: true });
  assert.ok(p8Res.ok);
  assert.strictEqual(env.call('swapCoverageSlot', byP('8').offerId, T('fnguyen'), {}).status, 'NEEDS_CONFIRMATION');
  assert.ok(env.call('swapCoverageSlot', byP('8').offerId, T('fnguyen'), { acknowledgeWarnings: true }).ok);

  // Admin self-claim (fnguyen) on dutyBlock (P8) requires override:true (acknowledgeWarnings alone returns NEEDS_CONFIRMATION)
  env.call('releaseCoverageSlot', byP('8').offerId);
  env.as(T('fnguyen'));
  const selfDutyWarn = env.call('claimCoverageSlot', byP('8').offerId, '', { acknowledgeWarnings: true });
  assert.strictEqual(selfDutyWarn.status, 'NEEDS_CONFIRMATION');
  assert.ok(/DUTY OVERRIDE WARNING/.test(selfDutyWarn.message));
  const selfDutyOk = env.call('claimCoverageSlot', byP('8').offerId, '', { override: true });
  assert.ok(selfDutyOk.ok, selfDutyOk.message);
});

test('[BUG-18][BUG-54] createTeacherAbsenceDay deduplicates periods; isValidDateStr_ & createCoverageSlot reject impossible dates', () => {
  const env = bootstrap();
  const t = today();

  // BUG-18: aliases '1', 'P1', 'p1', 'HR', 'Homeroom', '0' deduplicate to ['HR', '1']
  const abs = env.call('createTeacherAbsenceDay', T('adoe'), t, ['1', 'P1', 'p1', 'HR', 'Homeroom', '0']);
  assert.ok(abs.ok, abs.message);
  assert.strictEqual(abs.data.slots.length, 2);
  assert.deepStrictEqual(abs.postedPeriods, ['1', 'HR']);

  // BUG-54: UTC calendar round-trip validation
  assert.strictEqual(env.ctx.isValidDateStr_('2026-02-31'), false);
  assert.strictEqual(env.ctx.isValidDateStr_('2026-02-29'), false);
  assert.strictEqual(env.ctx.isValidDateStr_('2024-02-29'), true);
  assert.strictEqual(env.call('createCoverageSlot', 'Brian Smith', '3', 'Rm 204', '2026-02-31').status, 'INVALID');
  assert.strictEqual(env.call('createCoverageSlot', 'Brian Smith', '3', 'Rm 204', 'bad-date').status, 'INVALID');
  const blankFallback = env.call('createCoverageSlot', 'Brian Smith', '3', 'Rm 204', '');
  assert.ok(blankFallback.ok && blankFallback.data.slots.some(s => s.period === '3' && s.dateStr === t));
});

test('[BUG-35][BUG-67] confirmed vs alert queue suppression on release/swap, and updateCoverageSlotDetails email rekeying', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', { emailMode: 'DELAYED_QUEUE', emailDelayMinutes: 5 });
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['3']);
  let offerId = env.call('getDashboardData').slots[0].offerId;

  // 1. Teacher claims -> CONFIRMED queued; flush it so teacher was already notified, then teacher requests release (RELEASE_REQUEST queued)
  env.as(T('egarcia'));
  env.call('claimCoverageSlot', offerId, '', {});
  env.as('admin@school.edu');
  env.call('flushEmailQueueNow');
  env.emails.length = 0;

  env.as(T('egarcia'));
  env.call('requestSlotRelease', offerId, 'Doctor visit');
  assert.strictEqual(env.call('getDashboardData').portalSettings.emailMode, 'DELAYED_QUEUE');
  env.as('admin@school.edu');
  assert.strictEqual(env.call('getPortalSettingsData').queue.length, 1);

  // BUG-35: Approving release cancels RELEASE_REQUEST alert (confirmedRecipients: []) AND STILL sends release notice to egarcia!
  const appRes = env.call('approveSlotRelease', offerId);
  assert.ok(appRes.ok);
  const qAfterApprove = env.call('getPortalSettingsData');
  assert.ok(qAfterApprove.queue.some(q => q.to === T('egarcia') && q.type === 'UPDATE'), 'Release notice queued for egarcia');
  assert.ok(!qAfterApprove.queue.some(q => q.type === 'RELEASE_REQUEST'), 'RELEASE_REQUEST alert cancelled');

  // 2. When CONFIRMED IS still queued, releasing suppresses redundant release notice (anti-spam)
  env.call('clearEmailQueue');
  offerId = env.call('getDashboardData').slots[0].offerId;
  env.call('assignCoverageSlot', offerId, T('egarcia'), {});
  assert.strictEqual(env.call('getPortalSettingsData').queue.filter(q => q.type === 'CONFIRMED').length, 1);
  env.call('releaseCoverageSlot', offerId);
  assert.strictEqual(env.call('getPortalSettingsData').queue.length, 0, 'Both CONFIRMED cancelled and redundant UPDATE suppressed');

  // 3. BUG-67: updateCoverageSlotDetails rekeys queued CONFIRMED email to newOfferId + updated location
  offerId = env.call('getDashboardData').slots[0].offerId;
  env.call('assignCoverageSlot', offerId, T('egarcia'), {});
  const updRes = env.call('updateCoverageSlotDetails', offerId, 'Bio Lab 205', 'Updated room');
  assert.ok(updRes.ok && updRes.newOfferId);
  const qItem = env.call('getPortalSettingsData').queue.find(q => q.type === 'CONFIRMED');
  assert.strictEqual(qItem.offerId, updRes.newOfferId);
  assert.ok(qItem.subject.includes('Bio Lab 205') && qItem.body.includes('Bio Lab 205'));
});

test('[BUG-40] concurrent cross-offer claim/swap tie-break rolls back later claim and skips email', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  env.call('createCoverageSlot', 'Alice Doe', '1', 'Bio Rm 101', t, { coverageNote: 'Bring handouts' });
  env.call('createCoverageSlot', 'Brian Smith', '1', 'Alg Rm 204', t, { coverageNote: 'Quiz packet' });
  const slots = env.call('getDashboardData').slots;
  const offerA = slots.find(s => s.absentTeacher === 'Alice Doe').offerId;
  const offerB = slots.find(s => s.absentTeacher === 'Brian Smith').offerId;

  // Case 1: While fnguyen claims offerB, an earlier CLAIM for fnguyen on offerA lands right before offerB's CLAIM
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'CLAIM' && row[2] === offerB && row[7] === T('fnguyen')) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, offerA, 'Alice Doe', '1', 'Bio Rm 101', 'CLAIM', T('fnguyen'), 'Franklin Nguyen']);
    }
  };
  env.as(T('fnguyen'));
  const raceLose = env.call('claimCoverageSlot', offerB, '', {});
  assert.strictEqual(raceLose.ok, false);
  assert.strictEqual(raceLose.status, 'CONFLICT');
  assert.strictEqual(env.emails.length, 0, 'Loser of cross-offer tie-break gets no confirmation email');

  // offerA remains claimed by fnguyen; offerB was rolled back & re-opened with a fresh Offer_ID preserving its note
  env.as('admin@school.edu');
  const after = env.call('getDashboardData').slots;
  const slotA = after.find(s => s.offerId === offerA);
  const slotBReopened = after.find(s => s.absentTeacher === 'Brian Smith' && s.period === '1');
  assert.strictEqual(slotA.coveringEmail, T('fnguyen'));
  assert.ok(slotBReopened && slotBReopened.isOpen && slotBReopened.offerId !== offerB);
  assert.strictEqual(slotBReopened.coverageNote, 'Quiz packet', 'Coverage note preserved on cross-offer rollback');

  // Case 2: Swap into cross-offer conflict (swap slotBReopened -> cjones after assigning gpatel, while cjones gets offerA? No, assign slotBReopened to gpatel, release offerA, then swap slotBReopened -> fnguyen vs new claim)
  env.call('releaseCoverageSlot', offerA);
  const freshA = env.call('getDashboardData').slots.find(s => s.absentTeacher === 'Alice Doe').offerId;
  env.call('assignCoverageSlot', slotBReopened.offerId, T('gpatel'), { override: true });
  env.emails.length = 0;
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'CLAIM' && row[7] === T('cjones')) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, freshA, 'Alice Doe', '1', 'Bio Rm 101', 'CLAIM', T('cjones'), 'Clara Jones']);
    }
  };
  const swapRace = env.call('swapCoverageSlot', slotBReopened.offerId, T('cjones'), {});
  assert.strictEqual(swapRace.ok, false);
  assert.strictEqual(swapRace.status, 'CONFLICT');
  assert.ok(!env.emails.some(e => e.to === T('cjones')), 'Conflicting swap target gets no confirmation email');
  assert.ok(env.emails.some(e => e.to === T('gpatel')), 'Previous coverer still notified of release when old offerId released');
});

test('[BUG-62] two-phase release fencing prevents duplicate OPENs, preserves concurrent claim on details update, and strips [FENCE:]', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  env.call('createTeacherAbsenceDay', T('adoe'), t, ['3', '5']);
  let slots = env.call('getDashboardData').slots;
  const s3 = slots.find(s => s.period === '3');
  const s5 = slots.find(s => s.period === '5');

  // 1. Concurrent RELEASE beats releaseCoverageSlot -> CONFLICT, zero duplicate OPENs, zero emails
  env.call('assignCoverageSlot', s3.offerId, T('egarcia'), {});
  env.emails.length = 0;
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'RELEASE' && row[2] === s3.offerId) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, s3.offerId, 'Alice Doe', '3', 'PREP', 'RELEASE', 'admin@school.edu', 'Concurrent']);
    }
  };
  const relLose = env.call('releaseCoverageSlot', s3.offerId);
  assert.strictEqual(relLose.ok, false);
  assert.strictEqual(relLose.status, 'CONFLICT');
  assert.strictEqual(env.emails.length, 0, 'Fence loser sends no release email');
  assert.strictEqual(env.call('getDashboardData').slots.filter(s => s.period === '3').length, 0, 'No orphaned OPEN emitted');

  // 2. Same fencing on swapCoverageSlot, cancelCoverageSlot, bulkReleaseSlots, bulkCancelNeeds
  env.call('assignCoverageSlot', s5.offerId, T('fnguyen'), {});
  const s5b = env.call('createCoverageSlot', 'Brian Smith', '2', 'Rm 204', t).data.slots.find(s => s.period === '2');
  env.call('assignCoverageSlot', s5b.offerId, T('egarcia'), { override: true });
  env.emails.length = 0;
  // Let s5 lose fence while s5b wins fence in bulkReleaseSlots
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'RELEASE' && row[2] === s5.offerId) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, s5.offerId, 'Alice Doe', '5', 'Chem', 'RELEASE', 'admin@school.edu', 'Peer']);
    }
  };
  const bulkRel = env.call('bulkReleaseSlots', [s5.offerId, s5b.offerId]);
  assert.ok(bulkRel.ok && bulkRel.releasedCount === 1, 'Only fence winner re-opened');
  assert.strictEqual(env.emails.length, 1);
  assert.strictEqual(env.emails[0].to, T('egarcia'));

  // swapCoverageSlot, approveSlotRelease, cancelCoverageSlot, updateCoverageSlotDetails lose fence cleanly
  const s2Reopened = env.call('getDashboardData').slots.find(s => s.period === '2');
  env.call('assignCoverageSlot', s2Reopened.offerId, T('gpatel'), {});
  env.emails.length = 0;
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'RELEASE' && row[2] === s2Reopened.offerId) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, s2Reopened.offerId, 'Brian Smith', '2', 'Rm 204', 'RELEASE', 'admin@school.edu', 'Peer']);
    }
  };
  assert.strictEqual(env.call('swapCoverageSlot', s2Reopened.offerId, T('aokafor'), {}).status, 'CONFLICT');
  assert.strictEqual(env.emails.length, 0, 'swapCoverageSlot fence loser sends 0 emails');

  const sApp = env.call('createCoverageSlot', 'Brian Smith', '9', 'Rm 204', t).data.slots.find(s => s.period === '9');
  env.call('assignCoverageSlot', sApp.offerId, T('egarcia'), { override: true });
  env.as(T('egarcia'));
  env.call('requestSlotRelease', sApp.offerId, 'Meeting');
  env.as('admin@school.edu');
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'RELEASE' && row[2] === sApp.offerId) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, sApp.offerId, 'Brian Smith', '9', 'Rm 204', 'RELEASE', 'admin@school.edu', 'Peer']);
    }
  };
  assert.strictEqual(env.call('approveSlotRelease', sApp.offerId).status, 'CONFLICT');

  const sCancel = env.call('createCoverageSlot', 'Brian Smith', '9', 'Rm 204', t).data.slots.find(s => s.period === '9');
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'RELEASE' && row[2] === sCancel.offerId) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, sCancel.offerId, 'Brian Smith', '9', 'Rm 204', 'RELEASE', 'admin@school.edu', 'Peer']);
    }
  };
  assert.strictEqual(env.call('cancelCoverageSlot', sCancel.offerId).status, 'CONFLICT');

  // bulkCancelNeeds: 1 loses fence, 1 wins fence -> cancelledCount === 1
  const b1 = env.call('createCoverageSlot', 'Alice Doe', '9', 'Rm 101', t).data.slots.find(s => s.absentTeacher === 'Alice Doe' && s.period === '9');
  const b2 = env.call('createCoverageSlot', 'Clara Jones', '8', 'Rm 112', t).data.slots.find(s => s.absentTeacher === 'Clara Jones' && s.period === '8');
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'RELEASE' && row[2] === b1.offerId) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, b1.offerId, 'Alice Doe', '9', 'Rm 101', 'RELEASE', 'admin@school.edu', 'Peer']);
    }
  };
  const bulkCancel = env.call('bulkCancelNeeds', [b1.offerId, b2.offerId]);
  assert.ok(bulkCancel.ok && bulkCancel.cancelledCount === 1, 'bulkCancelNeeds cancels only fence winner');

  // 3. updateCoverageSlotDetails: fence loser returns CONFLICT without newOfferId; fence winner preserves concurrent CLAIM + REQUEST_RELEASE
  const sUpdLose = env.call('createCoverageSlot', 'Clara Jones', '8', 'Rm 112', t).data.slots.find(s => s.absentTeacher === 'Clara Jones' && s.period === '8');
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'RELEASE' && row[2] === sUpdLose.offerId) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, sUpdLose.offerId, 'Clara Jones', '8', 'Rm 112', 'RELEASE', 'admin@school.edu', 'Peer']);
    }
  };
  const updLose = env.call('updateCoverageSlotDetails', sUpdLose.offerId, 'Rm 888', 'Lost');
  assert.strictEqual(updLose.status, 'CONFLICT');
  assert.strictEqual(updLose.newOfferId, undefined);

  const sOpen = env.call('createCoverageSlot', 'Alice Doe', '9', 'Rm 101', t).data.slots.find(s => s.period === '9');
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'RELEASE' && row[2] === sOpen.offerId) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, sOpen.offerId, 'Alice Doe', '9', 'Rm 101', 'CLAIM', T('fnguyen'), 'Franklin Nguyen']);
      sheet.appendRow([new Date(), t, sOpen.offerId, 'Alice Doe', '9', 'Need sub', 'REQUEST_RELEASE', T('fnguyen'), 'Franklin Nguyen']);
    }
  };
  const updWin = env.call('updateCoverageSlotDetails', sOpen.offerId, 'Rm 999', 'Moved');
  assert.ok(updWin.ok && updWin.newOfferId);
  const movedSlot = env.call('getDashboardData').slots.find(s => s.offerId === updWin.newOfferId);
  assert.strictEqual(movedSlot.coveringEmail, T('fnguyen'), 'Concurrent CLAIM carried onto newOfferId');
  assert.strictEqual(movedSlot.pendingRelease, true, 'Concurrent REQUEST_RELEASE carried onto newOfferId');
  const ledger = env.call('getActivityLedger', 30);
  assert.ok(ledger.every(e => !/\[FENCE:/.test(e.location)), '[FENCE:...] stripped in Activity Ledger');
});

test('[BUG-63] formatAssignedLocation_ truncates location before [ASSIGN_BY:...] so Activity Ledger preserves ASSIGN attribution', () => {
  const env = bootstrap();
  const t = today();
  const longLoc = 'Advanced Placement Environmental Science Laboratory Wing B Room 204 '.repeat(2).trim();
  const formatted = env.ctx.formatAssignedLocation_(longLoc, 'very.long.coordinator.admin@school.edu', 'Coordinator Administrator');
  assert.ok(formatted.length <= 180, 'Total length <= 180 chars');
  assert.ok(/\[ASSIGN_BY:very\.long\.coordinator\.admin@school\.edu\|Coordinator Administrator\]$/.test(formatted));

  env.call('createCoverageSlot', 'Alice Doe', '3', longLoc.slice(0, 120), t);
  const offerId = env.call('getDashboardData').slots[0].offerId;
  env.call('assignCoverageSlot', offerId, T('egarcia'), {});
  const ledger = env.call('getActivityLedger', 10);
  const entry = ledger.find(e => e.offerId === offerId);
  assert.ok(entry && entry.action === 'ASSIGN', 'Long location did not truncate [ASSIGN_BY:] tag into CLAIM');
  assert.strictEqual(entry.actorEmail, 'admin@school.edu');
});

test('[BUG-64] post-RELEASE stale events ignored in EventLog; requestSlotRelease & denySlotRelease verify active slot before emailing', () => {
  const env = bootstrap();
  const t = today();
  env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  const offerId = env.call('createCoverageSlot', 'Alice Doe', '3', 'Rm 101', t).data.slots[0].offerId;
  env.as(T('egarcia'));
  env.call('claimCoverageSlot', offerId, '', {});

  // 1. Direct EventLog post-RELEASE stale REQUEST_RELEASE / SLOT_NOTE ignored by readEventLogState_
  const log = env.ss.getSheetByName('Event_Log');
  log.appendRow([new Date(), t, offerId, 'Alice Doe', '3', 'Rm 101', 'RELEASE', 'admin@school.edu', 'Admin']);
  log.appendRow([new Date(), t, offerId, 'Alice Doe', '3', 'Ghost reason', 'REQUEST_RELEASE', T('egarcia'), 'Elena Garcia']);
  log.appendRow([new Date(), t, offerId, 'Alice Doe', '3', 'Ghost note', 'SLOT_NOTE', 'admin@school.edu', 'Admin']);
  env.ss.recompute();
  env.as('admin@school.edu');
  const afterGhost = env.call('getDashboardData');
  assert.strictEqual(afterGhost.pendingReleases.length, 0, 'Post-RELEASE REQUEST_RELEASE ignored');

  // 2. Concurrent RELEASE right before requestSlotRelease appends -> EXPIRED, 0 alert emails
  const offer2 = env.call('createCoverageSlot', 'Alice Doe', '3', 'Rm 101', t).data.slots[0].offerId;
  env.as(T('egarcia'));
  env.call('claimCoverageSlot', offer2, '', {});
  env.emails.length = 0;
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'REQUEST_RELEASE' && row[2] === offer2) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, offer2, 'Alice Doe', '3', 'Rm 101', 'RELEASE', 'admin@school.edu', 'Admin']);
    }
  };
  const reqRace = env.call('requestSlotRelease', offer2, 'Family conflict');
  assert.strictEqual(reqRace.ok, false);
  assert.strictEqual(reqRace.status, 'EXPIRED');
  assert.strictEqual(env.emails.length, 0, 'No alert email sent on expired release request');

  // 3. denySlotRelease rejects missing pending request with INVALID, and returns EXPIRED with 0 emails on concurrent RELEASE
  env.as('admin@school.edu');
  const offer3 = env.call('createCoverageSlot', 'Alice Doe', '3', 'Rm 101', t).data.slots[0].offerId;
  env.as(T('egarcia'));
  env.call('claimCoverageSlot', offer3, '', {});
  env.as('admin@school.edu');
  assert.strictEqual(env.call('denySlotRelease', offer3, 'Denied').status, 'INVALID');
  env.as(T('egarcia'));
  env.call('requestSlotRelease', offer3, 'Meeting');
  env.as('admin@school.edu');
  env.emails.length = 0;
  env.ss.onAppend = (sheet, row) => {
    if (row[6] === 'DENY_RELEASE' && row[2] === offer3) {
      env.ss.onAppend = null;
      sheet.appendRow([new Date(), t, offer3, 'Alice Doe', '3', 'Rm 101', 'RELEASE', 'admin@school.edu', 'Admin']);
    }
  };
  const denyRace = env.call('denySlotRelease', offer3, 'Staffing shortage');
  assert.strictEqual(denyRace.ok, false);
  assert.strictEqual(denyRace.status, 'EXPIRED');
  assert.strictEqual(env.emails.length, 0, 'No denial email sent when slot already released concurrently');
});
