/**
 * Suite: Custom Chips, Domain ACL, and Email-less Substitutes
 * (`tests/suites/09-custom-chips-and-domain-acl.test.js`)
 */
const crypto = require('crypto');
const { test, assert, bootstrap, today } = require('../harness');

test('substitutes without email: generates sub.slug@no-email.local, and IMMEDIATE assignment skips live email', () => {
  const env = bootstrap();

  // 1. saveTeacherScheduleRow for substitute without an email address succeeds and generates sub.slug@no-email.local
  const subPayload = {
    email: '',
    name: 'Jordan Sub',
    department: 'Substitute',
    role: 'SUB',
    subDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
    periods: {
      '1': 'PREP',
      '2': 'PREP',
      '3': 'PREP',
      '4': 'PREP',
      '5': 'LUNCH',
      '6': 'PREP',
      '7': 'PREP',
      '8': 'PREP',
      '9': 'PREP'
    }
  };

  const saveRes = env.call('saveTeacherScheduleRow', subPayload);
  assert.ok(saveRes.ok, saveRes.message);
  assert.ok(saveRes.scheduleData, 'Returns scheduleData');
  const jordan = saveRes.scheduleData.teachers.find(t => t.name === 'Jordan Sub');
  assert.ok(jordan, 'Jordan Sub is present in scheduleData');
  assert.strictEqual(jordan.email, 'sub.jordan.sub@no-email.local');
  assert.strictEqual(jordan.role, 'SUB');

  // Verify dashboard roster also contains Jordan Sub
  const dashData = env.call('getDashboardData');
  const subInRoster = dashData.roster.find(t => t.email === 'sub.jordan.sub@no-email.local');
  assert.ok(subInRoster, 'Substitute found in dashboard roster');
  assert.strictEqual(subInRoster.name, 'Jordan Sub');

  // 2. Open an absence slot
  const slotRes = env.call('createCoverageSlot', 'Alice Doe', '1', 'Biology - Rm 101', today());
  assert.ok(slotRes.ok, slotRes.message);
  const openSlot = slotRes.data.slots.find(s => s.isOpen && s.absentTeacher === 'Alice Doe' && s.period === '1');
  assert.ok(openSlot, 'Open slot created');

  // 3. Set portal email mode to IMMEDIATE
  const setRes = env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  assert.ok(setRes.ok, setRes.message);
  assert.strictEqual(setRes.settingsData.settings.emailMode, 'IMMEDIATE');

  // 4. Assign sub.jordan.sub@no-email.local to the open slot
  const emailsBefore = env.emails.length;
  const assignRes = env.call('assignCoverageSlot', openSlot.offerId, 'sub.jordan.sub@no-email.local', {});
  assert.ok(assignRes.ok, assignRes.message);

  // Does NOT send a Gmail message to @no-email.local
  assert.strictEqual(env.emails.length, emailsBefore, 'No live email was dispatched to @no-email.local');

  // Records SKIPPED_NO_EMAIL in recentNotifications
  const notifications = assignRes.data.recentNotifications || env.call('getDashboardData').recentNotifications;
  assert.ok(notifications && notifications.length > 0, 'Notifications recorded');
  const skippedItem = notifications.find(n => n.status === 'SKIPPED_NO_EMAIL' && n.to === 'sub.jordan.sub@no-email.local');
  assert.ok(skippedItem, 'Recorded SKIPPED_NO_EMAIL notification for no-email substitute');

  // 5. Verify Activity Ledger records admin assignment as ASSIGN by admin@school.edu (not self-CLAIM by the teacher)
  const ledger = env.call('getActivityLedger', 20);
  const assignEntry = ledger.find(e => e.offerId === openSlot.offerId && e.action === 'ASSIGN');
  assert.ok(assignEntry, 'Admin assignment is reported as ASSIGN in Activity Ledger');
  assert.strictEqual(assignEntry.actorEmail, 'admin@school.edu', 'Actor is the assigning administrator');
  assert.ok(/Assigned to Jordan Sub/.test(assignEntry.location), 'Location includes Assigned to <teacher> without raw @no-email.local');
});

test('server-side admin template stripping, releaseReason privacy, and archive compaction RBAC guard', () => {
  const env = bootstrap();

  // Configure sensitive admin settings
  env.call('savePortalSettings', {
    replyToEmail: 'principal@school.edu',
    allowedDomains: 'school.edu'
  });

  // Create and assign a slot to egarcia@school.edu, then request release with a confidential reason
  const createRes = env.call('createCoverageSlot', 'Alice Doe', '2', 'Biology - Rm 101', today());
  const slot = createRes.data.slots.find(s => s.period === '2' && s.absentTeacher === 'Alice Doe');
  env.call('assignCoverageSlot', slot.offerId, 'egarcia@school.edu', { acknowledgeWarnings: true, override: true });

  env.as('egarcia@school.edu');
  const reqRes = env.call('requestSlotRelease', slot.offerId, 'Confidential medical appointment');
  assert.ok(reqRes.ok);
  const ownSlotView = reqRes.data.slots.find(s => s.offerId === slot.offerId);
  assert.strictEqual(ownSlotView.releaseReason, 'Confidential medical appointment', 'Covering teacher sees own releaseReason');

  // Set a confidential coverage exemption reason on adoe@school.edu
  env.as('admin@school.edu');
  env.call('setCoverageExemption', { email: 'adoe@school.edu', start: today(), until: today(), reason: 'Confidential FMLA accommodation' });

  // Switch to another non-admin teacher (jrivera@school.edu)
  env.as('jrivera@school.edu');
  const peerDash = env.call('getDashboardData');
  assert.strictEqual(peerDash.isAdmin, false);
  assert.strictEqual(peerDash.isRealAdmin, false);
  assert.strictEqual(peerDash.emailQueueCount, 0);
  assert.strictEqual(peerDash.portalSettings.replyToEmail, '');
  assert.strictEqual(peerDash.portalSettings.allowedDomains, '');
  const peerSlotView = peerDash.slots.find(s => s.offerId === slot.offerId);
  assert.strictEqual(peerSlotView.pendingRelease, true);
  assert.strictEqual(peerSlotView.releaseReason, '', 'Other non-admin teachers must NOT see confidential releaseReason');
  const peerAdoeRoster = peerDash.roster.find(r => r.email === 'adoe@school.edu');
  assert.strictEqual(peerAdoeRoster.exemption.reason, '', 'Other non-admin teachers must NOT see confidential exemption.reason');
  assert.strictEqual(peerAdoeRoster.exemption.indefinite, false, '[BUG-60] start/until keys produce date-bounded exemption rather than indefinite');
  const peerMaster = env.call('getMasterScheduleData');
  const peerAdoeMaster = peerMaster.teachers.find(t => t.email === 'adoe@school.edu');
  assert.strictEqual(peerAdoeMaster.exemptReason, '', 'Other non-admin teachers must NOT see exemptReason in MasterSchedule');
  assert.strictEqual(peerAdoeMaster.exemption.reason, '', 'Other non-admin teachers must NOT see exemption.reason in MasterSchedule');

  // Verify server-side template & inline admin DOM stripping in include_() for non-admin user
  assert.strictEqual(env.call('include_', 'AnalyticsView'), '', 'AnalyticsView stripped for non-admin');
  assert.strictEqual(env.call('include_', 'SettingsView'), '', 'SettingsView stripped for non-admin');
  assert.strictEqual(env.call('include_', 'PermissionsView'), '', 'PermissionsView stripped for non-admin');
  assert.strictEqual(env.call('include_', 'LedgerView'), '', 'LedgerView stripped for non-admin');
  assert.strictEqual(env.call('include_', 'AssignModal'), '', 'AssignModal stripped for non-admin');
  assert.strictEqual(env.call('include_', 'ClientSettings'), '', 'ClientSettings stripped for non-admin');
  assert.strictEqual(env.call('include_', 'ClientPermissions'), '', 'ClientPermissions stripped for non-admin');
  const nonAdminBoardHtml = env.call('include_', 'BoardView');
  assert.ok(nonAdminBoardHtml.length > 0, 'BoardView included for non-admin');
  assert.ok(!nonAdminBoardHtml.includes('id="adminPanels"'), 'Inline #adminPanels stripped from BoardView for non-admin');
  assert.ok(!nonAdminBoardHtml.includes('id="bulkActionBar"'), 'Inline #bulkActionBar stripped from BoardView for non-admin');
  assert.ok(!nonAdminBoardHtml.includes('id="absenceCoverageNote"'), 'Inline #absenceCoverageNote stripped from BoardView for non-admin');
  const nonAdminNavHtml = env.call('include_', 'Nav');
  assert.ok(!nonAdminNavHtml.includes('id="tabBtnSettings"'), 'Admin tab buttons stripped from Nav for non-admin');
  const nonAdminHeaderHtml = env.call('include_', 'Header');
  assert.ok(!nonAdminHeaderHtml.includes('id="adminViewAsBox"'), '#adminViewAsBox stripped from Header for non-admin');
  const nonAdminSchedHtml = env.call('include_', 'ScheduleView');
  assert.ok(nonAdminSchedHtml.length > 0, 'ScheduleView included for non-admin');
  assert.ok(!nonAdminSchedHtml.includes('id="schedEditTh"'), 'Admin schedule edit column stripped from ScheduleView for non-admin');

  // Non-admin cannot bypass requireAdmin_ on midnightArchiveAndReset by passing { autoDaily: true }
  assert.throws(() => env.call('midnightArchiveAndReset', { autoDaily: true }), /Admin access required/i);

  // Switch back to admin@school.edu and verify admin templates, inline admin DOM, releaseReason, and exemption.reason are returned
  env.as('admin@school.edu');
  assert.ok(env.call('include_', 'AnalyticsView').length > 0, 'AnalyticsView included for admin');
  assert.ok(env.call('include_', 'SettingsView').length > 0, 'SettingsView included for admin');
  assert.ok(env.call('include_', 'BoardView').includes('id="adminPanels"'), '#adminPanels included in BoardView for admin');
  const adminDash = env.call('getDashboardData');
  assert.strictEqual(adminDash.isRealAdmin, true);
  const adminSlotView = adminDash.slots.find(s => s.offerId === slot.offerId);
  assert.strictEqual(adminSlotView.releaseReason, 'Confidential medical appointment', 'Admin sees releaseReason');
  const adminAdoeRoster = adminDash.roster.find(r => r.email === 'adoe@school.edu');
  assert.strictEqual(adminAdoeRoster.exemption.reason, 'Confidential FMLA accommodation', 'Admin sees exemption.reason');
});

test('slot location override (without mutating Master_Schedule) and strict RBAC/covering-teacher gating on coverageNote', () => {
  const env = bootstrap();

  // 1. Posting with a private coverageNote & custom location
  env.as('admin@school.edu');
  const createRes = env.call('createCoverageSlot', 'Alice Doe', '5', 'Biology - Rm 101', today(), {
    coverageNote: 'Sub folder is in top desk drawer; students take Quiz 4.'
  });
  assert.ok(createRes.ok, createRes.message);
  const adminSlot = createRes.data.slots.find(s => s.period === '5' && s.absentTeacher === 'Alice Doe');
  assert.ok(adminSlot, 'Created slot found in admin dashboard');
  assert.strictEqual(adminSlot.location, 'Biology - Rm 101');
  assert.strictEqual(adminSlot.coverageNote, 'Sub folder is in top desk drawer; students take Quiz 4.', 'Admin sees coverageNote');

  // Switch to non-admin teacher egarcia@school.edu while the slot is still OPEN
  env.as('egarcia@school.edu');
  const egarciaOpenDash = env.call('getDashboardData');
  const openSlotForEgarcia = egarciaOpenDash.slots.find(s => s.offerId === adminSlot.offerId);
  assert.ok(openSlotForEgarcia, 'Open slot visible to egarcia');
  assert.strictEqual(openSlotForEgarcia.coverageNote, '', 'Non-admin cannot see notes on open slots');

  // 2. Assigning the slot & verifying ONLY Admin and Assigned Covering Teacher receive coverageNote
  env.as('admin@school.edu');
  const assignRes = env.call('assignCoverageSlot', adminSlot.offerId, 'egarcia@school.edu', { acknowledgeWarnings: true });
  assert.ok(assignRes.ok, assignRes.message);

  // Switch to egarcia@school.edu (the assigned covering teacher, isMine === true)
  env.as('egarcia@school.edu');
  const egarciaCoverDash = env.call('getDashboardData');
  const egarciaSlot = egarciaCoverDash.slots.find(s => s.offerId === adminSlot.offerId);
  assert.ok(egarciaSlot, 'Covered slot found for egarcia');
  assert.strictEqual(egarciaSlot.isMine, true);
  assert.strictEqual(egarciaSlot.coverageNote, 'Sub folder is in top desk drawer; students take Quiz 4.', 'Covering teacher sees coverageNote');

  // Switch to a different non-admin teacher jrivera@school.edu (isMine === false)
  env.as('jrivera@school.edu');
  const jriveraDash = env.call('getDashboardData');
  const jriveraSlot = jriveraDash.slots.find(s => s.offerId === adminSlot.offerId);
  assert.ok(jriveraSlot, 'Slot visible to peer teacher');
  assert.strictEqual(jriveraSlot.isMine, false);
  assert.strictEqual(jriveraSlot.coverageNote, '', 'Other non-admin teachers cannot see coverageNote');

  // Also verify that if a non-admin (jrivera@school.edu) attempts to call updateCoverageSlotDetails, it throws /Admin access required/i
  assert.throws(() => env.call('updateCoverageSlotDetails', adminSlot.offerId, 'Biology - Relocated to Library Rm 204', 'Updated note'), /Admin access required/i);

  // 3. Modifying the coverage slot's location & note via updateCoverageSlotDetails without changing Master_Schedule
  env.as('admin@school.edu');
  const updateRes = env.call('updateCoverageSlotDetails', adminSlot.offerId, 'Biology - Relocated to Library Rm 204', 'Updated note: Report to Library Rm 204 instead of Rm 101.');
  assert.ok(updateRes.ok, updateRes.message);
  const updatedSlot = updateRes.data.slots.find(s => s.period === '5' && s.absentTeacher === 'Alice Doe');
  assert.ok(updatedSlot, 'Updated slot found in admin dashboard');
  assert.notStrictEqual(updatedSlot.offerId, adminSlot.offerId, 'Slot has fresh Offer_ID');
  assert.strictEqual(updatedSlot.coveringEmail, 'egarcia@school.edu', 'Still covered by egarcia');
  assert.strictEqual(updatedSlot.location, 'Biology - Relocated to Library Rm 204');
  assert.strictEqual(updatedSlot.coverageNote, 'Updated note: Report to Library Rm 204 instead of Rm 101.');

  // Verify getMasterScheduleData() for Alice Doe (adoe@school.edu) STILL has her permanent Master_Schedule Period 5 unchanged
  const masterSched = env.call('getMasterScheduleData', 'adoe@school.edu');
  const aliceMaster = masterSched.teachers.find(t => t.email === 'adoe@school.edu');
  assert.ok(aliceMaster, 'Alice Doe in master schedule');
  assert.strictEqual(aliceMaster.periods['5'], 'Chemistry - Rm 101', 'Permanent Master_Schedule Period 5 is unchanged');
  assert.notStrictEqual(aliceMaster.periods['5'], 'Biology - Relocated to Library Rm 204', 'Master Schedule not modified by slot update');

  // Verify egarcia@school.edu sees the updated location and coverageNote
  env.as('egarcia@school.edu');
  const egarciaFinalDash = env.call('getDashboardData');
  const egarciaFinalSlot = egarciaFinalDash.slots.find(s => s.offerId === updatedSlot.offerId);
  assert.ok(egarciaFinalSlot, 'Covering teacher sees updated slot');
  assert.strictEqual(egarciaFinalSlot.location, 'Biology - Relocated to Library Rm 204');
  assert.strictEqual(egarciaFinalSlot.coverageNote, 'Updated note: Report to Library Rm 204 instead of Rm 101.');

  // Verify jrivera@school.edu sees the updated location and coverageNote === ''
  env.as('jrivera@school.edu');
  const jriveraFinalDash = env.call('getDashboardData');
  const jriveraFinalSlot = jriveraFinalDash.slots.find(s => s.offerId === updatedSlot.offerId);
  assert.ok(jriveraFinalSlot, 'Other teacher sees updated slot');
  assert.strictEqual(jriveraFinalSlot.location, 'Biology - Relocated to Library Rm 204');
  assert.strictEqual(jriveraFinalSlot.coverageNote, '', 'Other teacher cannot see coverageNote');
});

test('guest board visibility (allowGuestBoardView default false) and 3-option externalSignInMode (DISABLED, ROSTER_ONLY, ALLOW_ALL)', () => {
  const env = bootstrap();
  env.as('admin@school.edu');
  env.call('createCoverageSlot', 'Alice Doe', '1', 'Biology - Rm 101', today());

  // Add an external @gmail.com substitute to Master_Schedule
  env.call('saveTeacherScheduleRow', {
    email: 'sub.external@gmail.com',
    name: 'Casey External Sub',
    department: 'Substitute',
    role: 'SUB',
    subDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
    periods: { '1': 'PREP', '2': 'PREP', '3': 'PREP', '4': 'PREP', '5': 'LUNCH', '6': 'PREP', '7': 'PREP', '8': 'PREP', '9': 'PREP' }
  });

  // 1. Default settings: allowGuestBoardView = false, externalSignInMode = 'DISABLED'
  const defSettings = env.call('getPortalSettingsData').settings;
  assert.strictEqual(defSettings.allowGuestBoardView, false, 'allowGuestBoardView defaults to false');
  assert.strictEqual(defSettings.externalSignInMode, 'DISABLED', 'externalSignInMode defaults to DISABLED');

  // Non-roster visitor (student@school.edu) is GUEST and blocked from viewing board by default
  env.as('student@school.edu');
  const guestBlockedDash = env.call('getDashboardData');
  assert.strictEqual(guestBlockedDash.role, 'GUEST');
  assert.strictEqual(guestBlockedDash.guestBoardBlocked, true, 'Guest board view blocked by default');
  assert.deepStrictEqual(guestBlockedDash.permissions, [], 'Guest has 0 permissions when allowGuestBoardView is false');
  assert.strictEqual(guestBlockedDash.slots.length, 0, 'Zero slots leaked to guest when board blocked');
  assert.strictEqual(guestBlockedDash.roster.length, 0, 'Zero roster entries leaked to guest when board blocked');

  // Toggle allowGuestBoardView = true -> Guest can now view board in read-only mode
  env.as('admin@school.edu');
  env.call('savePortalSettings', { allowGuestBoardView: true });
  env.as('student@school.edu');
  const guestAllowedDash = env.call('getDashboardData');
  assert.strictEqual(guestAllowedDash.guestBoardBlocked, false, 'Guest board view allowed when setting enabled');
  assert.deepStrictEqual(guestAllowedDash.permissions, ['view_board']);
  assert.ok(guestAllowedDash.slots.length >= 1, 'Guest sees read-only slots when allowGuestBoardView is true');

  // Reset allowGuestBoardView back to false
  env.as('admin@school.edu');
  env.call('savePortalSettings', { allowGuestBoardView: false });

  // 2. externalSignInMode = 'DISABLED' (default): rejects both requestEmailSignIn and verifyGoogleIdToken
  env.as('');
  env.tempKey = 'temp-session-key-1';
  assert.throws(() => env.call('requestEmailSignIn', 'sub.external@gmail.com'), /disabled/i);
  assert.throws(() => env.call('verifyGoogleIdToken', 'a.b.c'), /disabled/i);

  // 3. externalSignInMode = 'ROSTER_ONLY': allows roster substitute (sub.external@gmail.com), rejects stranger@gmail.com
  env.as('admin@school.edu');
  env.call('savePortalSettings', { externalSignInMode: 'ROSTER_ONLY', googleClientId: 'test-client-id.apps.googleusercontent.com' });

  env.as('');
  env.tempKey = 'temp-session-key-sub';
  // Unlisted email is rejected in ROSTER_ONLY mode
  assert.throws(() => env.call('requestEmailSignIn', 'stranger@gmail.com'), /not on the Master_Schedule roster/i);

  // Roster substitute can sign in via 6-digit OTP
  const reqSub = env.call('requestEmailSignIn', 'sub.external@gmail.com');
  assert.ok(reqSub.ok);
  const subCode = env.cache['SIGNIN_OTP:TK_temp-session-key-sub:sub.external@gmail.com'];
  assert.ok(subCode && subCode.length === 6, '6-digit OTP code stored in ScriptCache');
  const verifySub = env.call('verifyEmailSignIn', 'sub.external@gmail.com', subCode);
  assert.ok(verifySub.ok);
  assert.strictEqual(verifySub.data.currentUser, 'sub.external@gmail.com');
  assert.strictEqual(verifySub.data.inRoster, true);
  assert.strictEqual(verifySub.data.isLinkedSession, true);
  assert.strictEqual(verifySub.data.guestBoardBlocked, false, 'Verified roster substitute sees the board');
  assert.ok(verifySub.data.slots.length >= 1);

  // Verify successful sign-in resets lifetimeAttempts to 0 and lowers email cooldown from 15m (900s) down to <= 5m (300s)
  env.as('admin@school.edu');
  const secSummaryAfterLogin = env.call('getPortalSettingsData').signInAccounts.find(a => a.email === 'sub.external@gmail.com');
  assert.ok(secSummaryAfterLogin, 'Sign-in security record exists');
  assert.strictEqual(secSummaryAfterLogin.lifetimeAttempts, 0, 'Successful sign-in resets lifetimeAttempts to 0');
  assert.ok(secSummaryAfterLogin.cooldownRemainingSec > 0 && secSummaryAfterLogin.cooldownRemainingSec <= 300, 'Successful sign-in lowers email cooldown to 5m (<= 300s)');
  env.as('');

  // Sign out clears linked session
  const outRes = env.call('signOutPortalSession');
  assert.ok(outRes.ok);
  assert.strictEqual(outRes.data.currentUser, '');
  assert.strictEqual(outRes.data.guestBoardBlocked, true);

  // Also test Google Identity Services ("Sign in with Google" openid email) cryptographic ID token verification
  const b64u = inp => Buffer.from(typeof inp === 'string' ? inp : JSON.stringify(inp)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const nowSec = Math.floor(env.ctx.Date.now() / 1000);
  const fakeJwt = [
    b64u({ alg: 'RS256', kid: 'google-test-k1', typ: 'JWT' }),
    b64u({ iss: 'https://accounts.google.com', aud: 'test-client-id.apps.googleusercontent.com', email: 'sub.external@gmail.com', email_verified: true, iat: nowSec, exp: nowSec + 3600 }),
    'signature_bytes_at_least_32_chars_long_123456'
  ].join('.');
  assert.throws(() => env.call('verifyGoogleIdToken', fakeJwt), /signing keys|signature|kid/i, 'Unsigned/fake JWT must be rejected');

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pubJwk = Object.assign(publicKey.export({ format: 'jwk' }), { kid: 'google-test-k1', alg: 'RS256', use: 'sig' });
  env.as('admin@school.edu');
  const syncRes = env.call('syncGoogleSigningKeys', { keys: [pubJwk] });
  assert.ok(syncRes.ok && syncRes.kids.includes('google-test-k1'));
  env.as('');
  const gsiNonce = env.call('getDashboardData').googleSignInNonce;
  assert.ok(gsiNonce, 'Session nonce provided for Google Sign-In');
  const signingInput = b64u({ alg: 'RS256', kid: 'google-test-k1', typ: 'JWT' }) + '.' + b64u({
    iss: 'https://accounts.google.com',
    aud: 'test-client-id.apps.googleusercontent.com',
    email: 'sub.external@gmail.com',
    email_verified: true,
    nonce: gsiNonce,
    iat: nowSec,
    exp: nowSec + 3600
  });
  const sigB64 = crypto.sign('sha256', Buffer.from(signingInput), privateKey).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const gsiRes = env.call('verifyGoogleIdToken', signingInput + '.' + sigB64);
  assert.ok(gsiRes.ok);
  assert.strictEqual(gsiRes.data.currentUser, 'sub.external@gmail.com');
  assert.strictEqual(gsiRes.data.isLinkedSession, true);
  env.call('signOutPortalSession');

  // 4. externalSignInMode = 'ALLOW_ALL': allows non-roster visitor (stranger@gmail.com) to sign in as GUEST
  env.as('admin@school.edu');
  env.call('savePortalSettings', { externalSignInMode: 'ALLOW_ALL', allowGuestBoardView: true });
  env.as('');
  env.tempKey = 'temp-session-key-guest';
  const reqGuest = env.call('requestEmailSignIn', 'stranger@gmail.com');
  assert.ok(reqGuest.ok);
  const guestCode = env.cache['SIGNIN_OTP:TK_temp-session-key-guest:stranger@gmail.com'];
  const verifyGuest = env.call('verifyEmailSignIn', 'stranger@gmail.com', guestCode);
  assert.ok(verifyGuest.ok);
  assert.strictEqual(verifyGuest.data.currentUser, 'stranger@gmail.com');
  assert.strictEqual(verifyGuest.data.role, 'GUEST');
  assert.strictEqual(verifyGuest.data.guestBoardBlocked, false);

  // 5. Anti-spam 15m cooldown, 5-try per-code brute-force invalidation, 10-try lifetime lockout & Admin In-Person Code / Reset
  env.as('');
  env.tempKey = 'temp-session-ratelimit';
  const targetSub = 'sub.external@gmail.com';
  // Reset any prior state from step 3
  env.as('admin@school.edu');
  env.call('adminResetSignInLockout', targetSub);

  // Request 1st email code (lifetimeAttempts = 1)
  env.as('');
  const firstEmailReq = env.call('requestEmailSignIn', targetSub);
  assert.ok(firstEmailReq.ok);
  const firstCode = env.cache['SIGNIN_OTP:' + targetSub];

  // Immediate 2nd requestEmailSignIn within 15 minutes is blocked by anti-spam cooldown
  assert.throws(() => env.call('requestEmailSignIn', targetSub), /1 email per 15 minutes/i, '15-minute cooldown blocks spamming email codes');

  // 5 wrong verification attempts invalidate the active code (lifetimeAttempts becomes 1 + 5 = 6)
  const wrongCode = firstCode === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 4; i++) {
    assert.throws(() => env.call('verifyEmailSignIn', targetSub, wrongCode), /attempt\(s\) remaining on this code/i);
  }
  assert.throws(() => env.call('verifyEmailSignIn', targetSub, wrongCode), /Maximum tries \(5\) reached for this code/i);
  // Even the previously valid code is now invalidated after 5 failed tries
  assert.throws(() => env.call('verifyEmailSignIn', targetSub, firstCode), /No active verification code/i);

  // Admin generates an in-person code (without sending email; lifetimeAttempts is still 6 < 10)
  const mailCountBeforeAdminCode = env.emails.length;
  env.as('admin@school.edu');
  const gen1 = env.call('adminGenerateSignInCode', targetSub);
  assert.ok(gen1.ok && gen1.code && gen1.code.length === 6);
  assert.strictEqual(env.emails.length, mailCountBeforeAdminCode, 'adminGenerateSignInCode does NOT send an email');

  // 4 more wrong attempts reach the 10-try lifetime limit (6 + 4 = 10) and lock out the account
  env.as('');
  const wrongAdminCode = gen1.code === '000000' ? '222222' : '000000';
  for (let i = 1; i <= 3; i++) {
    assert.throws(() => env.call('verifyEmailSignIn', targetSub, wrongAdminCode), /attempt\(s\) remaining/i);
  }
  assert.throws(() => env.call('verifyEmailSignIn', targetSub, wrongAdminCode), /locked after 10 lifetime attempts/i);
  // Further attempts while locked out are rejected until an admin resets
  assert.throws(() => env.call('verifyEmailSignIn', targetSub, gen1.code), /locked/i);

  // Admin resets lockout via adminResetSignInLockout
  env.as('admin@school.edu');
  const resetRes = env.call('adminResetSignInLockout', targetSub);
  assert.ok(resetRes.ok);
  assert.strictEqual(resetRes.status, 'LOCKOUT_RESET');

  // Even when externalSignInMode is DISABLED, an Admin-generated in-person code allows the substitute to sign in!
  env.call('savePortalSettings', { externalSignInMode: 'DISABLED', allowGuestBoardView: false });
  const genInPerson = env.call('adminGenerateSignInCode', targetSub);
  assert.ok(genInPerson.ok);
  assert.strictEqual(env.emails.length, mailCountBeforeAdminCode, 'Still zero emails sent for in-person code');

  env.as('');
  const verifyInPerson = env.call('verifyEmailSignIn', targetSub, genInPerson.code);
  assert.ok(verifyInPerson.ok);
  assert.strictEqual(verifyInPerson.data.currentUser, targetSub);
  assert.strictEqual(verifyInPerson.data.inRoster, true);
  assert.strictEqual(verifyInPerson.data.guestBoardBlocked, false, 'Substitute signed in via in-person admin code can view board even when self-service externalSignInMode is DISABLED');
  assert.strictEqual(verifyInPerson.adminHtml, '', 'Non-admin sign-in does not return adminHtml bundle');
  assert.throws(() => env.call('getAdminUiBundle'), /Admin access required/i, 'Non-admin cannot fetch getAdminUiBundle');

  // 6. Admin signing in via verification code receives unstripped adminHtml bundle & 5m post-login cooldown
  env.as('admin@school.edu');
  env.call('savePortalSettings', { externalSignInMode: 'ROSTER_ONLY', allowGuestBoardView: true });
  env.call('adminResetSignInLockout', 'admin@school.edu');

  env.as('');
  env.tempKey = 'temp-session-admin-hydrate';
  const adminEmailReq = env.call('requestEmailSignIn', 'admin@school.edu');
  assert.ok(adminEmailReq.ok);
  const adminOtp = env.cache['SIGNIN_OTP:admin@school.edu'];
  // Before sign-in, cooldown is ~15m; after successful sign-in, lifetimeAttempts resets to 0 and cooldown clamps to <= 5m
  const adminVerify = env.call('verifyEmailSignIn', 'admin@school.edu', adminOtp);
  assert.ok(adminVerify.ok);
  assert.strictEqual(adminVerify.isAdmin, true);
  assert.strictEqual(adminVerify.data.isAdmin, true);
  assert.ok(adminVerify.adminHtml && adminVerify.adminHtml.includes('id="tabViewSettings"'), 'Admin sign-in returns full adminHtml including SettingsView');
  assert.ok(adminVerify.adminHtml.includes('window.loadAnalytics = loadAnalytics'), 'Admin sign-in returns adminHtml including ClientAnalytics script');
  assert.ok(adminVerify.adminHtml.includes('<!-- ADMIN_MODULE_START -->'), 'Admin sign-in adminHtml includes ADMIN_MODULE_START markers');
  assert.throws(() => env.call('requestEmailSignIn', 'admin@school.edu'), /wait [1-5] minute\(s\)/i, 'Post-login email cooldown is clamped to 5 minutes instead of 15 minutes');
  const bundleRes = env.call('getAdminUiBundle');
  assert.ok(bundleRes.ok && bundleRes.adminHtml && bundleRes.adminHtml.includes('id="tabViewSettings"'));
});
