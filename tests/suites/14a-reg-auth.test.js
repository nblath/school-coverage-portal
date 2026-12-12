/**
 * Suite: Auth, Session Security, OTP, Harness Fidelity & RBAC Regressions (`tests/suites/14a-reg-auth.test.js`)
 */
const crypto = require('crypto');
const { test, assert, makeEnv, bootstrap, today, vm, T } = require('../harness');

function makeRsaSigner(kid) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = Object.assign(publicKey.export({ format: 'jwk' }), { kid: kid, alg: 'RS256', use: 'sig' });
  const b64u = inp => Buffer.from(typeof inp === 'string' ? inp : JSON.stringify(inp)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const signJwt = (headerOv, payloadObj) => {
    const hdr = Object.assign({ alg: 'RS256', kid: kid, typ: 'JWT' }, headerOv || {});
    const input = b64u(hdr) + '.' + b64u(payloadObj);
    const sig = crypto.sign('sha256', Buffer.from(input), privateKey).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return input + '.' + sig;
  };
  return { jwk, signJwt, b64u };
}

test('[BUG-01] optCtx auth bypass is blocked on getAdminManagementData and getStaffAccessData', () => {
  const env = bootstrap();
  const spoofCtx = { user: 'admin@school.edu', roster: { list: [], byEmail: {} }, slots: [] };

  env.as(T('egarcia'));
  assert.throws(() => env.call('getAdminManagementData', spoofCtx), /Admin access required/);
  assert.throws(() => env.call('getStaffAccessData', spoofCtx), /Admin access required/);

  env.as('');
  assert.throws(() => env.call('getAdminManagementData', spoofCtx), /Admin access required|Authentication required/);
  assert.throws(() => env.call('getStaffAccessData', spoofCtx), /Admin access required|Authentication required/);

  env.as('admin@school.edu');
  const adm = env.call('getAdminManagementData');
  const staff = env.call('getStaffAccessData');
  assert.ok(adm.admins.length >= 1 && staff.staff.length === 25);
});

test('[BUG-13] harness enforces 9,216B property cap, 100KB cache cap, 24h/strict formatDate, mail options, template eval, signed digest/base64, and freshExecution()', () => {
  const env = makeEnv();
  const sp = env.ctx.PropertiesService.getScriptProperties();
  assert.throws(() => sp.setProperty('BIG', 'a'.repeat(9217)), /9216/);
  assert.throws(() => sp.setProperty('UTF8_BIG', '\u00e9'.repeat(4609)), /9216/);
  sp.setProperty('OK', 'hello');
  assert.ok(sp.getKeys().includes('OK'));
  assert.strictEqual(sp.getProperties().OK, 'hello');
  sp.deleteProperty('OK');
  assert.strictEqual(sp.getProperty('OK'), null);

  const cache = env.ctx.CacheService.getScriptCache();
  assert.throws(() => cache.put('BIG_CACHE', 'b'.repeat(102401)), /102400/);

  const d = new Date('2026-10-14T04:05:06Z'); // 00:05:06 EDT
  assert.strictEqual(env.ctx.Utilities.formatDate(d, 'America/New_York', 'yyyy-MM-dd HH:mm:ss'), '2026-10-14 00:05:06');
  assert.throws(() => env.ctx.Utilities.formatDate(d, 'America/New_York', 'MM/dd/yyyy'), /Unsupported/);

  env.ctx.MailApp.sendEmail('a@school.edu', 'Subj', 'Body', { name: 'Portal', replyTo: 'r@school.edu' });
  assert.strictEqual(env.emails[0].options.name, 'Portal');
  assert.strictEqual(env.emails[0].options.replyTo, 'r@school.edu');

  const digest = env.ctx.Utilities.computeDigest(env.ctx.Utilities.DigestAlgorithm.SHA_256, 'abc');
  assert.strictEqual(digest.length, 32);
  assert.ok(digest.some(b => b < 0), 'SHA-256 digest returns signed Int8 values like GAS');

  const decoded = env.ctx.Utilities.base64DecodeWebSafe('____');
  assert.ok(decoded.every(b => b === -1), 'base64DecodeWebSafe returns signed Int8 values');

  env.call('setupWorkbook');
  const html = env.ctx.HtmlService.createTemplateFromFile('Index').evaluate().getContent();
  assert.ok(html.includes('School Coverage Portal') && !html.includes('include_('));

  vm.runInContext('RECENT_EMAILS_MEMORY_.push({ id: "MEM_ONLY" });', env.ctx);
  env.freshExecution();
  assert.strictEqual(vm.runInContext('RECENT_EMAILS_MEMORY_.length', env.ctx), 0, 'freshExecution resets isolate globals while keeping ss/props/cache');
});

test('[BUG-29] missing tempKey refuses linking & returns empty nonce; real session keys enforce 30-day TTL and avoid shared ANON_WEB', () => {
  const env = bootstrap();
  env.call('savePortalSettings', { externalSignInMode: 'ALLOW_ALL' });
  const signer = makeRsaSigner('k1');
  env.call('syncGoogleSigningKeys', { keys: [signer.jwk] });
  env.call('savePortalSettings', { googleClientId: 'cid.apps.googleusercontent.com' });

  // 1. Empty temporary session key -> empty nonce, refuses linking, and visitor B cannot inherit visitor A
  env.as('');
  env.tempKey = '';
  const anonDash = env.call('getDashboardData');
  assert.strictEqual(anonDash.googleSignInNonce, '');
  assert.throws(() => env.ctx.saveLinkedUserEmailForTempKey_('admin@school.edu', 'ADMIN'), /session key unavailable/i);
  assert.strictEqual(env.props.LINKED_USER_SESSIONS_V1, undefined);

  // 2. Real tempKey stores per-key LINKED_SESSION:TK_... and enforces 30-day TTL on read
  env.tempKey = 'user-tk-1';
  env.as('admin@school.edu');
  const gen = env.call('adminGenerateSignInCode', 'sub.external@gmail.com');
  env.as('');
  const vRes = env.call('verifyEmailSignIn', 'sub.external@gmail.com', gen.code);
  assert.strictEqual(vRes.data.currentUser, 'sub.external@gmail.com');
  assert.ok(env.props['LINKED_SESSION:TK_user-tk-1'], 'Stored in per-session property');

  // Different tempKey / empty tempKey does not inherit session
  env.tempKey = '';
  assert.strictEqual(env.call('getDashboardData').currentUser, '');
  env.tempKey = 'user-tk-2';
  assert.strictEqual(env.call('getDashboardData').currentUser, '');

  // Advance clock 31 days -> session expires on read
  env.tempKey = 'user-tk-1';
  env.now = new Date('2026-10-14T14:00:00Z').getTime() + 31 * 86400000;
  const expiredDash = env.call('getDashboardData');
  assert.strictEqual(expiredDash.currentUser, '', '30-day session TTL enforced on read');
  assert.strictEqual(env.props['LINKED_SESSION:TK_user-tk-1'], undefined, 'Expired session property deleted');
});

test('[BUG-33] expired/reset OTP cannot resurrect via cache, 10th code verifies cleanly, MailApp error rolls back, and security state scales past 9KB', () => {
  const env = bootstrap();
  env.call('savePortalSettings', { externalSignInMode: 'ALLOW_ALL' });
  const target = 'sub.retry@gmail.com';
  const baseMs = new Date('2026-10-14T14:00:00Z').getTime();
  env.now = baseMs;

  // 1. Expired OTP is cleared from cache and cannot resurrect
  env.as('');
  env.tempKey = 'tk-otp-exp';
  env.call('requestEmailSignIn', target);
  const otp1 = env.cache['SIGNIN_OTP:' + target];
  assert.ok(otp1);
  env.now = baseMs + 16 * 60 * 1000; // 16m -> expired
  assert.throws(() => env.call('verifyEmailSignIn', target, otp1), /expired/i);
  assert.strictEqual(env.cache['SIGNIN_OTP:' + target], undefined, 'Expired OTP removed from cache');
  assert.throws(() => env.call('verifyEmailSignIn', target, otp1), /No active verification code/i, 'Expired OTP never resurrects');

  // 2. adminResetSignInLockout also clears OTP cache so old code cannot resurrect
  env.now = baseMs + 40 * 60 * 1000;
  env.call('requestEmailSignIn', target);
  const otp2 = env.cache['SIGNIN_OTP:' + target];
  env.as('admin@school.edu');
  env.call('adminResetSignInLockout', target);
  env.as('');
  assert.throws(() => env.call('verifyEmailSignIn', target, otp2), /No active verification code/i, 'Reset OTP never resurrects');

  // 3. MailApp failure on requestEmailSignIn does not burn cooldown or attempts
  const origSend = env.ctx.MailApp.sendEmail;
  env.ctx.MailApp.sendEmail = () => { throw new Error('SMTP temp fail'); };
  assert.throws(() => env.call('requestEmailSignIn', target), /Could not send verification email/);
  env.ctx.MailApp.sendEmail = origSend;
  const afterFail = env.call('requestEmailSignIn', target);
  assert.ok(afterFail.ok, 'No cooldown burned when MailApp failed');

  // 4. 10th-attempt deadlock fix: reach 9 lifetime attempts, request 10th code, verify 10th code succeeds!
  env.as('admin@school.edu');
  env.call('adminResetSignInLockout', target);
  env.as('');
  let tCursor = baseMs + 60 * 60 * 1000;
  env.now = tCursor;
  // Request 1 (attempts=1), fail 5 times (attempts=6)
  env.call('requestEmailSignIn', target);
  for (let i = 0; i < 5; i++) assert.throws(() => env.call('verifyEmailSignIn', target, '000000'), /attempt|Maximum tries/i);
  // Cooldown passes -> Request 2 (attempts=7), fail 2 times (attempts=9)
  tCursor += 16 * 60 * 1000;
  env.now = tCursor;
  env.call('requestEmailSignIn', target);
  for (let i = 0; i < 2; i++) assert.throws(() => env.call('verifyEmailSignIn', target, '000000'), /attempt/i);
  // Cooldown passes -> Request 3 (10th lifetime attempt) -> verifying correct 10th code MUST succeed!
  tCursor += 16 * 60 * 1000;
  env.now = tCursor;
  env.call('requestEmailSignIn', target);
  const otp10 = env.cache['SIGNIN_OTP:' + target];
  const verify10 = env.call('verifyEmailSignIn', target, otp10);
  assert.ok(verify10.ok && verify10.data.currentUser === target, '10th lifetime attempt code verifies without deadlock');

  // 5. Scale past 9KB across 75 distinct emails
  for (let i = 0; i < 75; i++) {
    env.call('requestEmailSignIn', 'scale.guest' + i + '@gmail.com');
  }
  env.as('admin@school.edu');
  assert.ok(env.call('getPortalSettingsData').signInAccounts.length >= 75);
});

test('[BUG-51] getAdminManagementData exposes removable, OTP generation uses rejection sampling, and release alert uses owner/editor fallback', () => {
  const env = bootstrap();
  env.call('addPortalAdmin', T('bsmith'));
  const admData = env.call('getAdminManagementData');
  const bsmithAdm = admData.admins.find(a => a.email === T('bsmith'));
  const ownerAdm = admData.admins.find(a => a.email === 'owner@school.edu');
  assert.strictEqual(bsmithAdm.removable, true);
  assert.strictEqual(ownerAdm.removable, false);

  for (let i = 0; i < 15; i++) {
    const code = env.ctx.generateSixDigitCode_();
    assert.ok(/^\d{6}$/.test(code) && Number(code) >= 100000 && Number(code) <= 999999);
  }

  // Clear ADMIN_EMAILS property and verify sendReleaseRequestAlertEmail_ falls back to owner/editors
  env.call('savePortalSettings', { emailMode: 'IMMEDIATE' });
  delete env.props.ADMIN_EMAILS;
  delete env.docProps.ADMIN_EMAILS;
  env.call('createCoverageSlot', 'Alice Doe', '3', 'Rm 101', today());
  const offerId = env.call('getDashboardData').slots[0].offerId;
  env.as(T('egarcia'));
  const claimRes = env.call('claimCoverageSlot', offerId, '', {});
  assert.ok(claimRes.ok, claimRes.message);
  env.emails.length = 0;
  const relRes = env.call('requestSlotRelease', offerId, 'Family emergency');
  assert.ok(relRes.ok, relRes.message);
  assert.ok(env.emails.some(e => e.to.includes('owner@school.edu')), 'Falls back to Spreadsheet owner when ADMIN_EMAILS is empty');
});

test('[BUG-61] verifyGoogleIdToken enforces RS256 JWKS verification, googleClientId, nonce, and claims', () => {
  const env = bootstrap();
  const signerA = makeRsaSigner('key-a');
  const signerB = makeRsaSigner('key-b');
  const nowSec = Math.floor(env.ctx.Date.now() / 1000);

  // Non-admin cannot sync JWKS; private key fields rejected
  env.as(T('egarcia'));
  assert.throws(() => env.call('syncGoogleSigningKeys', { keys: [signerA.jwk] }), /Admin access required/);
  env.as('admin@school.edu');
  assert.throws(() => env.call('syncGoogleSigningKeys', { keys: [Object.assign({ d: 'secret' }, signerA.jwk)] }), /private field/i);

  env.call('savePortalSettings', { externalSignInMode: 'ALLOW_ALL', googleClientId: '' });
  env.as('');
  env.tempKey = 'tk-jwt';
  assert.throws(() => env.call('verifyGoogleIdToken', 'a.b.c'), /not configured/i, 'Empty googleClientId fails closed');

  env.as('admin@school.edu');
  env.call('savePortalSettings', { googleClientId: 'cid.apps.googleusercontent.com' });
  const baseClaims = { iss: 'https://accounts.google.com', aud: 'cid.apps.googleusercontent.com', email: 'sub.external@gmail.com', email_verified: true, iat: nowSec, exp: nowSec + 3600 };

  // Fail closed before JWKS synced
  env.as('');
  const n0 = env.call('getDashboardData').googleSignInNonce;
  assert.throws(() => env.call('verifyGoogleIdToken', signerA.signJwt(null, Object.assign({ nonce: n0 }, baseClaims))), /not configured|sync/i);

  // Sync signerA
  env.as('admin@school.edu');
  env.call('syncGoogleSigningKeys', { keys: [signerA.jwk] });
  const settingsMeta = env.call('getPortalSettingsData').googleSigningKeys;
  assert.strictEqual(settingsMeta.configured, true);
  assert.deepStrictEqual(settingsMeta.kids, ['key-a']);

  env.as('');
  const nonce = env.call('getDashboardData').googleSignInNonce;

  // Negative cases
  const goodJwt = signerA.signJwt(null, Object.assign({ nonce }, baseClaims));
  const jwtParts = goodJwt.split('.');
  const tamperedJwt = jwtParts[0] + '.' + signerA.b64u(Object.assign({}, baseClaims, { nonce, email: 'owner@school.edu' })) + '.' + jwtParts[2];
  assert.throws(() => env.call('verifyGoogleIdToken', tamperedJwt), /signature/i, 'Tampered payload rejected');
  assert.throws(() => env.call('verifyGoogleIdToken', signerB.signJwt({ kid: 'key-a' }, Object.assign({ nonce }, baseClaims))), /signature/i, 'Wrong private key rejected');
  assert.throws(() => env.call('verifyGoogleIdToken', signerB.signJwt({ kid: 'key-b' }, Object.assign({ nonce }, baseClaims))), /kid/i, 'Unknown kid rejected');
  assert.throws(() => env.call('verifyGoogleIdToken', signerA.signJwt({ alg: 'none' }, Object.assign({ nonce }, baseClaims))), /algorithm/i, 'alg:none rejected');
  assert.throws(() => env.call('verifyGoogleIdToken', signerA.signJwt(null, baseClaims)), /nonce/i, 'Missing nonce rejected');
  assert.throws(() => env.call('verifyGoogleIdToken', signerA.signJwt(null, Object.assign({ nonce: 'wrong' }, baseClaims))), /nonce/i, 'Wrong nonce rejected');
  assert.throws(() => env.call('verifyGoogleIdToken', signerA.signJwt(null, Object.assign({}, baseClaims, { nonce, aud: 'other.apps.googleusercontent.com' }))), /aud/i, 'Wrong aud rejected');
  assert.throws(() => env.call('verifyGoogleIdToken', signerA.signJwt(null, Object.assign({}, baseClaims, { nonce, exp: nowSec - 10 }))), /expired/i, 'Expired token rejected');
  assert.throws(() => env.call('verifyGoogleIdToken', signerA.signJwt(null, Object.assign({}, baseClaims, { nonce, email_verified: false }))), /verified/i, 'Unverified email rejected');

  // Positive case + nonce rotation (replay rejected)
  const okRes = env.call('verifyGoogleIdToken', goodJwt);
  assert.strictEqual(okRes.data.currentUser, 'sub.external@gmail.com');
  env.call('signOutPortalSession');
  assert.throws(() => env.call('verifyGoogleIdToken', goodJwt), /nonce/i, 'Replayed token rejected after nonce rotation');
});
