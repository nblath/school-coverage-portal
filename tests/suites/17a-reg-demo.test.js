/**
 * Suite: Standalone Demo Parity Regressions (`tests/suites/17a-reg-demo.test.js`)
 * Covers BUG-14, BUG-15, BUG-16, BUG-27, BUG-48, BUG-49, BUG-75 by executing the
 * demo engine scripts inside a Node vm sandbox with a minimal DOM/window stub.
 */
const fs = require('fs');
const path = require('path');
const { test, assert, vm, ROOT } = require('../harness');
const { extractScripts } = require('../../scripts/demo/templates');
const { SEED_DATA_JS } = require('../../scripts/demo/seed-data');
const { ENGINE_CORE_JS, ENGINE_EVALUATE_JS } = require('../../scripts/demo/engine-core');
const { ENGINE_EXTRAS_JS } = require('../../scripts/demo/engine-extras');
const { MOCK_GAS_RUNTIME_JS } = require('../../scripts/demo/mock-gas-runtime');
const { ENGINE_DASHBOARD_JS } = require('../../scripts/demo/engine-dashboard');
const { ENGINE_ADVISORY_JS } = require('../../scripts/demo/engine-advisory');
const { ENGINE_PARITY_JS } = require('../../scripts/demo/engine-parity');

function bootDemoVm() {
  const rbacJs = extractScripts(fs.readFileSync(path.join(ROOT, 'RbacClient.html'), 'utf8'))[0];
  const stubEl = () => ({
    value: 'admin@school.edu', options: [], innerHTML: '',
    classList: { toggle() {}, add() {}, remove() {}, contains: () => true },
    setAttribute() {}, addEventListener() {}
  });
  const ctx = {
    console, Date, Math, JSON, Object, Array, Set, Map, RegExp, Error, Number, String, Boolean,
    parseInt, parseFloat, isNaN,
    atob: s => {
      const str = String(s || '');
      if (str.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(str)) throw new Error('InvalidCharacterError: bad base64 string');
      return Buffer.from(str, 'base64').toString('binary');
    },
    btoa: s => Buffer.from(String(s || ''), 'binary').toString('base64'),
    setTimeout: fn => { fn(); return 1; },
    clearTimeout: () => {},
    document: { getElementById: () => stubEl(), querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    refreshBoard: () => {}
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const full = [
    rbacJs, SEED_DATA_JS, ENGINE_EXTRAS_JS, ENGINE_CORE_JS,
    MOCK_GAS_RUNTIME_JS, ENGINE_EVALUATE_JS, ENGINE_DASHBOARD_JS,
    ENGINE_ADVISORY_JS, ENGINE_PARITY_JS
  ].join('\n\n');
  vm.runInContext(full, ctx, { filename: 'demo-engine-bundle.js' });
  return ctx;
}

function evalVm(ctx, code) {
  return vm.runInContext(code, ctx);
}

function rpc(ctx, fn, ...args) {
  let out, err;
  ctx.window.google.script.run
    .withSuccessHandler(r => { out = r; })
    .withFailureHandler(e => { err = e; })[fn](...args);
  if (err) throw err;
  return out === undefined ? null : JSON.parse(JSON.stringify(out));
}

function asUser(ctx, email) {
  evalVm(ctx, `demoUser = ${JSON.stringify(email)};`);
}

function nextWeekdayIso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
  while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

test('[BUG-14] demo mutations preserve bellCycle and bellCycleConfig across returned STATE', () => {
  const ctx = bootDemoVm();
  const today = evalVm(ctx, 'getTodayStr()');
  const tomorrow = rpc(ctx, 'getDashboardData').dates.find(d => d > today) || today;
  const bellRes = rpc(ctx, 'setBellCycleConfig', { mode: 'A_B', anchorDate: today, anchorCycle: 'A', toggleHalfDayDate: tomorrow });
  assert.ok(bellRes.ok && bellRes.data.bellCycleConfig.mode === 'A_B');

  const cRes = rpc(ctx, 'createCoverageSlot', 'Alice Doe', '8', 'Biology - Rm 101', today, { acknowledgeWeekend: true });
  assert.ok(cRes.ok && cRes.data.bellCycle && cRes.data.bellCycleConfig);
  assert.strictEqual(cRes.data.bellCycleConfig.mode, 'A_B');
  const slot = cRes.data.slots.find(s => s.isOpen && s.absentTeacher === 'Alice Doe' && s.period === '8');

  asUser(ctx, 'jrivera@school.edu');
  const clRes = rpc(ctx, 'claimCoverageSlot', slot.offerId, '', { acknowledgeWarnings: true });
  assert.ok(clRes.ok && clRes.data.bellCycleConfig && clRes.data.bellCycleConfig.halfDayDates.includes(tomorrow));

  const reqRes = rpc(ctx, 'requestSlotRelease', slot.offerId, 'Meeting');
  assert.ok(reqRes.ok && reqRes.data.bellCycle && reqRes.data.bellCycleConfig.mode === 'A_B');

  asUser(ctx, 'admin@school.edu');
  const denRes = rpc(ctx, 'denySlotRelease', slot.offerId, 'No sub');
  assert.ok(denRes.ok && denRes.data.bellCycleConfig.mode === 'A_B');

  const upRes = rpc(ctx, 'updateCoverageSlotDetails', slot.offerId, 'Biology - Rm 102', 'Bring key');
  assert.ok(upRes.ok && upRes.data.bellCycleConfig.mode === 'A_B');
  const updatedId = upRes.newOfferId;

  const relRes = rpc(ctx, 'releaseCoverageSlot', updatedId);
  assert.ok(relRes.ok && relRes.data.bellCycle && relRes.data.bellCycleConfig.mode === 'A_B');
  const reopened = relRes.data.slots.find(s => s.isOpen && s.absentTeacher === 'Alice Doe' && s.period === '8');

  const bulkCancelRes = rpc(ctx, 'bulkCancelNeeds', [reopened.offerId]);
  assert.ok(bulkCancelRes.ok && bulkCancelRes.data.bellCycleConfig.mode === 'A_B');
});

test('[BUG-15] demo enforces GUEST VIEW_BOARD-only permissions, guards Schedule/Finder, and checks allowedDomains', () => {
  const ctx = bootDemoVm();
  const today = evalVm(ctx, 'getTodayStr()');
  rpc(ctx, 'savePortalSettings', { allowGuestBoardView: true, externalSignInMode: 'ALLOW_ALL' });

  asUser(ctx, 'student@school.edu');
  const guestDash = rpc(ctx, 'getDashboardData');
  assert.strictEqual(guestDash.role, 'GUEST');
  assert.deepStrictEqual(guestDash.permissions, ['view_board']);
  assert.throws(() => rpc(ctx, 'getMasterScheduleData'), /Access denied/i);
  assert.throws(() => rpc(ctx, 'getStaffAvailabilityByPeriod', '1', today), /Access denied/i);
  assert.throws(() => rpc(ctx, 'syncGoogleSigningKeys', { keys: [{ kid: 'k1' }] }), /Admin access required/i);

  asUser(ctx, 'admin@school.edu');
  const syncRes = rpc(ctx, 'syncGoogleSigningKeys', { keys: [{ kid: 'k1' }] });
  assert.ok(syncRes.ok && syncRes.count === 1);
  const demoSettingsAfterSync = rpc(ctx, 'getPortalSettingsData');
  assert.ok(demoSettingsAfterSync.googleSigningKeys && demoSettingsAfterSync.googleSigningKeys.configured && demoSettingsAfterSync.googleSigningKeys.count === 1);
  rpc(ctx, 'savePortalSettings', { allowedDomains: '@school.edu', externalSignInMode: 'ALLOW_ALL' });
  rpc(ctx, 'addPortalAdmin', 'it-director@gmail.com');

  asUser(ctx, 'outsider@gmail.com');
  assert.throws(() => rpc(ctx, 'getDashboardData'), /restricted|denied/i);
  assert.throws(() => rpc(ctx, 'requestEmailSignIn', 'outsider@gmail.com'), /restricted|denied/i);

  const unpaddedPayload = Buffer.from('{"email":"bsmith@school.edu"}').toString('base64url');
  assert.notStrictEqual(unpaddedPayload.length % 4, 0, 'Test payload must require base64 padding');
  const jwt = `eyJhbGciOiJSUzI1NiJ9.${unpaddedPayload}.${'a'.repeat(32)}`;
  const gsiRes = rpc(ctx, 'verifyGoogleIdToken', jwt);
  assert.strictEqual(gsiRes.email, 'bsmith@school.edu');

  asUser(ctx, 'it-director@gmail.com');
  const admDash = rpc(ctx, 'getDashboardData');
  assert.strictEqual(admDash.isAdmin, true);
  assert.strictEqual(admDash.guestBoardBlocked, false);
});

test('[BUG-16] demo saveTeacherScheduleRow preserves exemptions, clears [SUB_DAYS:] on promotion, and deletes demoted admins', () => {
  const ctx = bootDemoVm();
  const today = evalVm(ctx, 'getTodayStr()');
  rpc(ctx, 'setCoverageExemption', { email: 'adoe@school.edu', start: today, indefinite: true, reason: 'Dept Chair' });

  const editRes = rpc(ctx, 'saveTeacherScheduleRow', { email: 'adoe@school.edu', department: 'STEM' });
  assert.ok(editRes.ok);
  const adoe = editRes.scheduleData.teachers.find(t => t.email === 'adoe@school.edu');
  assert.strictEqual(adoe.department, 'STEM');
  assert.ok(adoe.exemption && adoe.exemption.reason === 'Dept Chair', 'Non-SUB edit must preserve exemption');

  const promoRes = rpc(ctx, 'saveTeacherScheduleRow', { email: 'dbennett@school.edu', role: 'TEACHER' });
  assert.ok(promoRes.ok);
  const db = promoRes.scheduleData.teachers.find(t => t.email === 'dbennett@school.edu');
  assert.strictEqual(db.role, 'TEACHER');
  assert.strictEqual(db.subSchedule, null);
  assert.strictEqual(db.exemption, null);

  rpc(ctx, 'saveTeacherScheduleRow', { email: 'jrivera@school.edu', role: 'ADMIN' });
  assert.strictEqual(evalVm(ctx, "demoIsAdminEmail('jrivera@school.edu')"), true);
  rpc(ctx, 'saveTeacherScheduleRow', { email: 'jrivera@school.edu', role: 'TEACHER' });
  assert.strictEqual(evalVm(ctx, "demoIsAdminEmail('jrivera@school.edu')"), false);
  assert.strictEqual(evalVm(ctx, "demoAdmins.has('jrivera@school.edu')"), false);
});

test('[BUG-27] demo routes mail via DELAYED_QUEUE, carries SLOT_NOTE, guards missing slots, and syncs outbox on flush/cancel/clear', () => {
  const ctx = bootDemoVm();
  const today = evalVm(ctx, 'getTodayStr()');
  rpc(ctx, 'savePortalSettings', { emailMode: 'DELAYED_QUEUE', emailDelayMinutes: 5 });

  const cRes = rpc(ctx, 'createCoverageSlot', 'Alice Doe', '6', 'Bio - Rm 101', today, { acknowledgeWeekend: true, coverageNote: 'Quiz on desk' });
  const slot = cRes.data.slots.find(s => s.isOpen && s.absentTeacher === 'Alice Doe' && s.period === '6');
  assert.strictEqual(slot.coverageNote, 'Quiz on desk');

  asUser(ctx, 'mchen@school.edu');
  const clRes = rpc(ctx, 'claimCoverageSlot', slot.offerId, '', { acknowledgeWarnings: true });
  assert.ok(clRes.ok);
  assert.ok(evalVm(ctx, `demoEmailQueue.some(q => q.offerId === ${JSON.stringify(slot.offerId)} && q.status === 'QUEUED')`));

  asUser(ctx, 'admin@school.edu');
  const swRes = rpc(ctx, 'swapCoverageSlot', slot.offerId, 'egarcia@school.edu', { acknowledgeWarnings: true });
  assert.ok(swRes.ok);
  const swappedSlot = swRes.data.slots.find(s => s.offerId === swRes.newOfferId);
  assert.strictEqual(swappedSlot.coverageNote, 'Quiz on desk', 'SLOT_NOTE preserved across swap');

  const relRes = rpc(ctx, 'releaseCoverageSlot', swRes.newOfferId);
  assert.ok(relRes.ok);
  const reSlot = relRes.data.slots.find(s => s.isOpen && s.absentTeacher === 'Alice Doe' && s.period === '6');
  assert.strictEqual(reSlot.coverageNote, 'Quiz on desk', 'SLOT_NOTE preserved across release');

  const flushRes = rpc(ctx, 'flushEmailQueueNow');
  assert.ok(flushRes.ok);
  assert.ok(evalVm(ctx, "!demoNotifications.some(n => String(n.status).includes('QUEUED'))"), 'demoNotifications synced on flush');

  asUser(ctx, 'mchen@school.edu');
  rpc(ctx, 'claimCoverageSlot', reSlot.offerId, '', { acknowledgeWarnings: true });
  rpc(ctx, 'requestSlotRelease', reSlot.offerId, 'Sick');
  asUser(ctx, 'admin@school.edu');
  const appRes = rpc(ctx, 'approveSlotRelease', reSlot.offerId);
  assert.ok(appRes.ok);
  const appRe = appRes.data.slots.find(s => s.isOpen && s.absentTeacher === 'Alice Doe' && s.period === '6');
  assert.strictEqual(appRe.coverageNote, 'Quiz on desk', 'SLOT_NOTE preserved across approveSlotRelease');

  rpc(ctx, 'sendTestPortalEmail', 'adoe@school.edu');
  const q1 = evalVm(ctx, "demoEmailQueue.find(q => q.status === 'QUEUED')?.id || ''");
  assert.ok(q1, 'Test email queued');
  rpc(ctx, 'cancelQueuedEmail', q1);
  assert.strictEqual(evalVm(ctx, `demoNotifications.find(n => n.id === ${JSON.stringify(q1)})?.status`), 'CANCELLED');
  rpc(ctx, 'sendTestPortalEmail', 'bsmith@school.edu');
  rpc(ctx, 'clearEmailQueue');
  assert.ok(evalVm(ctx, "!demoNotifications.some(n => String(n.status).includes('QUEUED'))"), 'demoNotifications synced on clear');

  const clMissing = rpc(ctx, 'claimCoverageSlot', 'NO_SUCH_OFFER');
  assert.strictEqual(clMissing.ok, false);
  assert.strictEqual(clMissing.status, 'EXPIRED');

  const pastAbs = rpc(ctx, 'createTeacherAbsenceDay', 'adoe@school.edu', '2020-01-01', ['1']);
  assert.strictEqual(pastAbs.ok, false);
  assert.strictEqual(pastAbs.status, 'INVALID');

  const dedupAbs = rpc(ctx, 'createTeacherAbsenceDay', 'bsmith@school.edu', today, ['7', 'P7'], {}, { acknowledgeWeekend: true });
  assert.ok(dedupAbs.ok);
  assert.strictEqual(dedupAbs.data.slots.filter(s => s.absentTeacher === 'Brian Smith' && s.period === '7').length, 1);
});

test('[BUG-48] demo autoScheduleCoveragePlan retains hardBlock flags in allCandidates and applyAutoSchedulePlan prevents double-booking', () => {
  const ctx = bootDemoVm();
  const today = evalVm(ctx, 'getTodayStr()');
  rpc(ctx, 'createCoverageSlot', 'Brian Smith', '1', 'Algebra - Rm 204', today, { acknowledgeWeekend: true });

  const plan = rpc(ctx, 'autoScheduleCoveragePlan', today);
  const p1Item = plan.assignments.find(a => a.period === '1' && a.absentTeacher === 'Brian Smith');
  assert.ok(p1Item);
  assert.strictEqual(p1Item.allCandidates.length, evalVm(ctx, 'DEMO_ROSTER.length'));
  const blocked = p1Item.allCandidates.find(c => c.hardBlock === true);
  assert.ok(blocked, 'allCandidates includes hardBlock candidates with top-level hardBlock flag');

  const p1Slots = rpc(ctx, 'getDashboardData').slots.filter(s => s.dateStr === today && s.isOpen && s.period === '1');
  assert.ok(p1Slots.length >= 2);
  const applyRes = rpc(ctx, 'applyAutoSchedulePlan', [
    { offerId: p1Slots[0].offerId, teacherEmail: 'fnguyen@school.edu', override: false },
    { offerId: p1Slots[1].offerId, teacherEmail: 'fnguyen@school.edu', override: false }
  ]);
  assert.strictEqual(applyRes.assignedCount, 1);
  assert.strictEqual(applyRes.results[1].ok, false);
});

test('[BUG-49] demo schedule import handles semicolon/quoted CSVs, REPLACE_ALL guard, exemption preservation, and restoreRosterBackup', () => {
  const ctx = bootDemoVm();
  const today = evalVm(ctx, 'getTodayStr()');
  rpc(ctx, 'setCoverageExemption', { email: 'adoe@school.edu', start: today, indefinite: true, reason: 'Medical' });

  const csv = [
    'Email;Name;Department;Homeroom;P1;P10',
    'adoe@school.edu;"Doe, Alice";Biology;Rm 101;AP Bio;AP Lab'
  ].join('\n');
  const prev = rpc(ctx, 'previewScheduleImport', csv);
  assert.strictEqual(prev.totalIncoming, 1);
  assert.strictEqual(prev.updated[0].name, 'Alice Doe');
  assert.ok(prev.updated[0].diffs.some(d => d.field === 'P10'));

  assert.throws(() => rpc(ctx, 'applyScheduleImport', csv, 'REPLACE_ALL'), /Safety Block/i);

  const mergeRes = rpc(ctx, 'applyScheduleImport', csv, 'MERGE_UPDATE');
  assert.ok(mergeRes.ok);
  const adoe = mergeRes.scheduleData.teachers.find(t => t.email === 'adoe@school.edu');
  assert.strictEqual(adoe.periods['10'], 'AP Lab');
  assert.ok(adoe.exemption && adoe.exemption.reason === 'Medical');

  const repRes = rpc(ctx, 'applyScheduleImport', csv, 'REPLACE_ALL', { confirmReplaceAll: true });
  assert.strictEqual(repRes.scheduleData.teachers.length, 1);
  const restRes = rpc(ctx, 'restoreRosterBackup');
  assert.ok(restRes.ok);
  assert.strictEqual(restRes.restoredCount, 25);
});

test('[BUG-75] demo supports maxPeriods > 9, AM/PM half-day awareness, custom chips, sub streak 5, and analytics date bounds', () => {
  const ctx = bootDemoVm();
  const today = evalVm(ctx, 'getTodayStr()');
  const targetDay = nextWeekdayIso(today);
  rpc(ctx, 'savePortalSettings', {
    maxPeriods: '12',
    scheduleChips: [{ id: 'PLC', code: 'PLC', label: 'PLC', tag: 'PLC', color: 'indigo', behavior: 'PREP', selfClaim: 'BLOCK', autoSchedule: 'EXCLUDE', isBreak: false, enabled: true }]
  });
  rpc(ctx, 'saveTeacherScheduleRow', {
    email: 'adoe@school.edu',
    periods: { HR: 'Rm 101', '1': 'Bio', '2': 'Bio', '3': 'PREP', '4': 'LUNCH', '5': 'Chem', '6': 'PREP', '7': 'Bio', '8': 'Chem', '9': 'PREP', '10': 'PREP', '11': 'AP Bio 11', '12': 'PLC' }
  });

  const absForm = rpc(ctx, 'getTeacherScheduleForAbsence', 'adoe@school.edu', targetDay);
  assert.strictEqual(absForm.periods.find(p => p.period === '11').value, 'AP Bio 11');
  const trans = evalVm(ctx, `demoGetTransitionPeriods(demoGetContext().roster.byEmail['adoe@school.edu'], '11', ${JSON.stringify(targetDay)})`);
  assert.strictEqual(trans.nextPeriodRoom.period, '12');

  const pacingSub = evalVm(ctx, `demoAnalyzePacing(demoGetContext(), { role: 'SUB', periods: { '1': 'C', '2': 'C', '3': 'C', '4': 'PREP', '5': 'LUNCH', '6': 'PREP', '7': 'PREP', '8': 'PREP', '9': 'PREP' } }, 'sub@school.edu', { dateStr: ${JSON.stringify(targetDay)}, period: '4' }, [])`);
  assert.strictEqual(pacingSub.createsLongStreak, false, '4-period streak for SUB must not warn');

  rpc(ctx, 'createTeacherAbsenceDay', 'adoe@school.edu', targetDay, ['HR', '1', '2']);
  const evP3 = evalVm(ctx, `demoEvaluateTeacher(demoGetContext(), 'adoe@school.edu', { dateStr: ${JSON.stringify(targetDay)}, offerId: 'X1', period: '3', absentTeacher: 'Brian Smith', location: 'Rm 204' })`);
  const evP6 = evalVm(ctx, `demoEvaluateTeacher(demoGetContext(), 'adoe@school.edu', { dateStr: ${JSON.stringify(targetDay)}, offerId: 'X2', period: '6', absentTeacher: 'Brian Smith', location: 'Rm 204' })`);
  const evP12 = evalVm(ctx, `demoEvaluateTeacher(demoGetContext(), 'adoe@school.edu', { dateStr: ${JSON.stringify(targetDay)}, offerId: 'X3', period: '12', absentTeacher: 'Brian Smith', location: 'Rm 204' })`);
  assert.strictEqual(evP3.hardBlock, true, 'Absent during AM prep');
  assert.strictEqual(evP6.hardBlock, false, 'Available during PM prep when absent only AM');
  assert.strictEqual(evP12.dutyBlock, true, 'Custom chip selfClaim BLOCK enforces dutyBlock');

  const ana = rpc(ctx, 'getAdminAnalytics');
  const hasFuture = evalVm(ctx, `demoGetContext().slots.some(s => s.dateStr > getTodayStr())`);
  const activeUpToToday = evalVm(ctx, `demoArchive.length + demoGetContext().slots.filter(s => s.dateStr <= getTodayStr()).length`);
  assert.ok(hasFuture, 'Seeded future slot exists');
  assert.strictEqual(ana.summary.totalNeeds, activeUpToToday, 'Analytics must exclude future slots');
});
