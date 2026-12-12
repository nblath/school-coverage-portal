/* eslint-disable no-console */
/**
 * Full-Stack HTTP E2E Test Suite (`tests/e2e-http.js`)
 *
 * Spawns `demo-server.js` on an ephemeral 127.0.0.1 TCP port and exercises
 * `/`, `/api/user`, `/api/call` across Admin, Teacher, Substitute, and Guest/OTP
 * personas, including BUG-01/03/05/61 security gates and full coverage lifecycle.
 */
const http = require('http');
const net = require('net');
const path = require('path');
const assert = require('assert');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && addr.port;
      srv.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

function httpRequest(port, method, urlPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const data = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
    const headers = data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {};
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: raw }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitForServer(port, child, stderrBuf) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`demo-server.js exited early (${child.exitCode}): ${stderrBuf.join('')}`);
    }
    try {
      const res = await httpRequest(port, 'GET', '/');
      if (res.status === 200) return res;
    } catch (_e) {
      // Server not listening yet
    }
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error('Timed out waiting for demo-server.js HTTP 200');
}

async function setUser(port, email) {
  const res = await httpRequest(port, 'POST', '/api/user', { user: email });
  assert.strictEqual(res.status, 200, 'POST /api/user returned HTTP 200');
  const parsed = JSON.parse(res.body);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.user, String(email || '').trim().toLowerCase());
  return parsed;
}

async function rpcCall(port, fn, ...args) {
  const res = await httpRequest(port, 'POST', '/api/call', { fn, args });
  assert.strictEqual(res.status, 200, `POST /api/call (${fn}) returned HTTP 200`);
  return JSON.parse(res.body);
}

async function rpcOk(port, fn, ...args) {
  const res = await rpcCall(port, fn, ...args);
  assert.ok(!res.error, `Expected ${fn} to succeed, got error: ${res.error}`);
  assert.strictEqual(res.ok, true);
  return res.data;
}

function nextWeekdayAfter(isoDate, minOffsetDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + (minOffsetDays || 2), 12, 0, 0));
  while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dt.toISOString().slice(0, 10);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_e) { /* ignore */ }
      resolve();
    }, 3000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGTERM'); } catch (_e) { clearTimeout(timer); resolve(); }
  });
}

async function runTests(port) {
  // 1. HTML boot & 404 check
  const home = await httpRequest(port, 'GET', '/');
  assert.strictEqual(home.status, 200);
  assert.ok(home.body.includes('School Coverage Portal'), 'GET / renders portal HTML');
  assert.ok(home.body.includes('id="demoUserSelect"'), 'GET / injects demo role switcher');
  assert.ok(home.body.includes('window.google'), 'GET / injects google.script.run bridge');

  const notFound = await httpRequest(port, 'GET', '/nonexistent-e2e-route');
  assert.strictEqual(notFound.status, 404);

  // 2. Admin initial dashboard
  await setUser(port, 'admin@school.edu');
  const adminDash = await rpcOk(port, 'getDashboardData');
  assert.strictEqual(adminDash.isAdmin, true);
  assert.strictEqual(adminDash.roster.length, 25);

  // 3. Negative Security Checks: BUG-01, BUG-03
  await setUser(port, 'egarcia@school.edu');
  const spoofCtx = { user: 'admin@school.edu', roster: { list: [], byEmail: {} }, slots: [] };

  const b1Admin = await rpcCall(port, 'getAdminManagementData', spoofCtx);
  assert.ok(b1Admin.error && /Admin access required/i.test(b1Admin.error), '[BUG-01] getAdminManagementData blocked for teacher with spoofed optCtx');

  const b1Staff = await rpcCall(port, 'getStaffAccessData', spoofCtx);
  assert.ok(b1Staff.error && /Admin access required/i.test(b1Staff.error), '[BUG-01] getStaffAccessData blocked for teacher with spoofed optCtx');

  const b1PrivA = await rpcCall(port, 'getAdminManagementData_', spoofCtx);
  assert.ok(b1PrivA.error && /Disallowed/i.test(b1PrivA.error), 'Private _ helper blocked via /api/call');

  const b1PrivB = await rpcCall(port, 'getStaffAccessData_', spoofCtx);
  assert.ok(b1PrivB.error && /Disallowed/i.test(b1PrivB.error), 'Private _ helper blocked via /api/call');

  const b3Archive = await rpcCall(port, 'midnightArchiveAndReset', { triggerUid: '1' });
  assert.ok(b3Archive.error && /Admin access required/i.test(b3Archive.error), '[BUG-03] midnightArchiveAndReset blocked for teacher even with triggerUid');

  // Verify admin succeeds on BUG-01 / BUG-03 endpoints
  await setUser(port, 'admin@school.edu');
  const realAdminData = await rpcOk(port, 'getAdminManagementData');
  assert.ok(Array.isArray(realAdminData.admins) && realAdminData.admins.length >= 1);
  const realStaffData = await rpcOk(port, 'getStaffAccessData');
  assert.strictEqual(realStaffData.staff.length, 25);
  const archMsg = await rpcOk(port, 'midnightArchiveAndReset');
  assert.ok(/Nightly archive completed/.test(archMsg));

  // 4. BUG-05 & BUG-61: allowedDomains, Guest anonymous boot, external @gmail.com roster sub OTP sign-in, forged JWT rejection
  await rpcOk(port, 'savePortalSettings', {
    allowedDomains: 'school.edu',
    externalSignInMode: 'ROSTER_ONLY',
    allowGuestBoardView: false
  });
  const extSubEmail = 'ext.sub.http@gmail.com';
  await rpcOk(port, 'saveTeacherScheduleRow', {
    email: extSubEmail,
    name: 'External Sub HTTP',
    department: 'Substitute',
    role: 'SUB',
    subDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
    periods: { '1': 'PREP', '2': 'PREP', '3': 'PREP', '4': 'PREP', '5': 'LUNCH' }
  });

  await setUser(port, '');
  const anonDash = await rpcOk(port, 'getDashboardData');
  assert.strictEqual(anonDash.currentUser, '', '[BUG-05] empty user does not throw when allowedDomains is set');
  assert.strictEqual(anonDash.guestBoardBlocked, true);
  assert.strictEqual(anonDash.slots.length, 0);

  const outsiderOtp = await rpcCall(port, 'requestEmailSignIn', 'outsider@gmail.com');
  assert.ok(outsiderOtp.error && /Access denied|not permitted/i.test(outsiderOtp.error), 'Non-roster outsider blocked under allowedDomains');

  const subOtpReq = await rpcOk(port, 'requestEmailSignIn', extSubEmail);
  assert.strictEqual(subOtpReq.status, 'CODE_SENT', '[BUG-05] roster @gmail.com substitute can request OTP under allowedDomains=school.edu');

  // BUG-61: unsigned / forged JWT rejected
  const unsignedJwt = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') + '.' +
    Buffer.from(JSON.stringify({ email: 'admin@school.edu', email_verified: true })).toString('base64url') + '.';
  const forgedRes1 = await rpcCall(port, 'verifyGoogleIdToken', unsignedJwt);
  assert.ok(forgedRes1.error, '[BUG-61] unsigned alg:none JWT rejected');

  const forgedJwt = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fake', typ: 'JWT' })).toString('base64url') + '.' +
    Buffer.from(JSON.stringify({ email: 'admin@school.edu', email_verified: true })).toString('base64url') + '.forgedsignature';
  const forgedRes2 = await rpcCall(port, 'verifyGoogleIdToken', forgedJwt);
  assert.ok(forgedRes2.error, '[BUG-61] forged RS256 JWT rejected');

  // Complete OTP sign-in for external @gmail.com roster sub using admin-generated code
  await setUser(port, 'admin@school.edu');
  const genCode = await rpcOk(port, 'adminGenerateSignInCode', extSubEmail);
  assert.ok(/^\d{6}$/.test(genCode.code));

  await setUser(port, '');
  const verifiedSub = await rpcOk(port, 'verifyEmailSignIn', extSubEmail, genCode.code);
  assert.strictEqual(verifiedSub.status, 'SIGNED_IN');
  assert.strictEqual(verifiedSub.data.currentUser, extSubEmail);
  assert.strictEqual(verifiedSub.data.inRoster, true);
  assert.strictEqual(verifiedSub.data.guestBoardBlocked, false);

  const signedOut = await rpcOk(port, 'signOutPortalSession');
  assert.strictEqual(signedOut.status, 'SIGNED_OUT');
  assert.strictEqual(signedOut.data.currentUser, '');

  // Restore open domain settings for lifecycle tests
  await setUser(port, 'admin@school.edu');
  await rpcOk(port, 'savePortalSettings', {
    allowedDomains: '',
    externalSignInMode: 'DISABLED',
    allowGuestBoardView: false
  });

  // 5. Full Lifecycle: createTeacherAbsenceDay -> claimCoverageSlot -> requestSlotRelease -> approveSlotRelease -> assignCoverageSlot -> getActivityLedger
  const targetDay = nextWeekdayAfter(adminDash.today, 3);
  const absRes = await rpcOk(port, 'createTeacherAbsenceDay', 'adoe@school.edu', targetDay, ['1', '2'], {}, {
    coverageNote: 'HTTP E2E sub folder on desk'
  });
  assert.strictEqual(absRes.ok, true);
  assert.ok(absRes.postedPeriods.includes('1') && absRes.postedPeriods.includes('2'));

  const slotP1 = absRes.data.slots.find(s => s.dateStr === targetDay && s.absentTeacher === 'Alice Doe' && s.period === '1');
  assert.ok(slotP1 && slotP1.isOpen, 'Created open Period 1 slot');
  assert.strictEqual(slotP1.coverageNote, 'HTTP E2E sub folder on desk');

  // Teacher claims slot (fnguyen has PREP Period 1)
  await setUser(port, 'fnguyen@school.edu');
  const fDashBefore = await rpcOk(port, 'getDashboardData');
  const slotBeforeClaim = fDashBefore.slots.find(s => s.offerId === slotP1.offerId);
  assert.strictEqual(slotBeforeClaim.coverageNote, '', 'Private note hidden before teacher claims');

  const claimRes = await rpcOk(port, 'claimCoverageSlot', slotP1.offerId, '', { acknowledgeWarnings: false });
  assert.strictEqual(claimRes.ok, true);
  assert.strictEqual(claimRes.status, 'CLAIMED');
  const claimedSlot = claimRes.data.slots.find(s => s.offerId === slotP1.offerId);
  assert.strictEqual(claimedSlot.coveringEmail, 'fnguyen@school.edu');
  assert.strictEqual(claimedSlot.isMine, true);
  assert.strictEqual(claimedSlot.coverageNote, 'HTTP E2E sub folder on desk');

  // Teacher requests release
  const reqRelRes = await rpcOk(port, 'requestSlotRelease', slotP1.offerId, 'Department chair emergency meeting');
  assert.strictEqual(reqRelRes.ok, true);
  assert.strictEqual(reqRelRes.status, 'RELEASE_REQUESTED');
  const reqSlot = reqRelRes.data.slots.find(s => s.offerId === slotP1.offerId);
  assert.strictEqual(reqSlot.pendingRelease, true);

  // Other teacher cannot see private note or release reason
  await setUser(port, 'cjones@school.edu');
  const cDash = await rpcOk(port, 'getDashboardData');
  const slotOther = cDash.slots.find(s => s.offerId === slotP1.offerId);
  assert.strictEqual(slotOther.coverageNote, '');
  assert.strictEqual(slotOther.releaseReason, '');

  // Admin approves release -> re-opened with fresh Offer_ID
  await setUser(port, 'admin@school.edu');
  const approveRes = await rpcOk(port, 'approveSlotRelease', slotP1.offerId);
  assert.strictEqual(approveRes.ok, true);
  assert.strictEqual(approveRes.status, 'RELEASED');
  assert.strictEqual(approveRes.data.slots.some(s => s.offerId === slotP1.offerId), false, 'Old Offer_ID retired on release');
  const reopened = approveRes.data.slots.find(s => s.dateStr === targetDay && s.absentTeacher === 'Alice Doe' && s.period === '1');
  assert.ok(reopened && reopened.isOpen && reopened.offerId !== slotP1.offerId, 'Fresh Offer_ID issued');
  assert.strictEqual(reopened.coverageNote, 'HTTP E2E sub folder on desk', 'Private coverage note preserved across release');

  // Admin assigns reopened slot to Clara Jones (PREP Period 1)
  const assignRes = await rpcOk(port, 'assignCoverageSlot', reopened.offerId, 'cjones@school.edu', { acknowledgeWarnings: false });
  assert.strictEqual(assignRes.ok, true);
  assert.strictEqual(assignRes.status, 'CLAIMED');
  const assigned = assignRes.data.slots.find(s => s.offerId === reopened.offerId);
  assert.strictEqual(assigned.coveringEmail, 'cjones@school.edu');

  // Verify Activity Ledger provenance
  const ledger = await rpcOk(port, 'getActivityLedger', 80);
  assert.ok(Array.isArray(ledger) && ledger.length > 0);
  assert.ok(ledger.some(e => e.offerId === slotP1.offerId && e.action === 'OPEN'), 'Ledger has OPEN');
  assert.ok(ledger.some(e => e.offerId === slotP1.offerId && e.action === 'CLAIM' && e.actorEmail === 'fnguyen@school.edu'), 'Ledger has CLAIM');
  assert.ok(ledger.some(e => e.offerId === slotP1.offerId && e.action === 'REQUEST_RELEASE' && e.actorEmail === 'fnguyen@school.edu'), 'Ledger has REQUEST_RELEASE');
  assert.ok(ledger.some(e => e.offerId === slotP1.offerId && e.action === 'RELEASE'), 'Ledger has RELEASE');
  assert.ok(ledger.some(e => e.offerId === reopened.offerId && e.action === 'ASSIGN' && e.actorEmail === 'admin@school.edu'), 'Ledger has ASSIGN provenance');
}

async function main() {
  const port = await getFreePort();
  const stderrBuf = [];
  const child = spawn(process.execPath, ['demo-server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(port), HOST: '127.0.0.1' }),
    stdio: ['ignore', 'ignore', 'pipe']
  });
  child.stderr.on('data', chunk => stderrBuf.push(chunk.toString()));

  try {
    await waitForServer(port, child, stderrBuf);
    await runTests(port);
    console.log(`e2e-http: PASSED on http://127.0.0.1:${port}`);
  } finally {
    await stopChild(child);
  }
}

main().catch(err => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
