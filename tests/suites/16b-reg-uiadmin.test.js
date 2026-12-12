/**
 * Regression suite for UI Admin Settings, Permissions, Roster Save, Analytics & Ledger (`BUG-10, 44, 65, 71, 73, 74, 77`).
 * Executes real extracted <script> blocks inside Node `vm` via the shared harness in 16a-reg-uiadmin.test.js.
 */
const { test, assert } = require('../harness');
const { createAdminUiRuntime, adminState } = require('./16a-reg-uiadmin.test.js');

test('[BUG-10] health-archive mutates HISTORICAL_CACHE in place without TypeError', () => {
  const rt = createAdminUiRuntime({ rpcs: { adminRunArchiveNow: () => ({ ok: true, message: 'Archived 2 days' }) } });
  rt.call('applyState', adminState());
  rt.eval('HISTORICAL_CACHE["2026-10-01"] = [{ offerId: "H1" }];');
  rt.eval('window.__origAskConfirm = askConfirm; askConfirm = () => Promise.resolve(true);');
  try {
    const btn = rt.doc.querySelector('[data-action="health-archive"]');
    rt.click(btn);
  } finally {
    rt.eval('askConfirm = window.__origAskConfirm;');
  }
  assert.strictEqual(rt.eval('Object.keys(HISTORICAL_CACHE).length'), 0, 'HISTORICAL_CACHE cleared cleanly');
  assert.ok(rt.rpcCalls.some(c => c.fn === 'adminRunArchiveNow'));
});

test('[BUG-44] ClientPermissions isolates SUB schedules with Edit Sub Days and guards exemption drawer/clear', () => {
  const subRow = { email: 'sub.jordan@no-email.local', name: 'Jordan Sub', department: 'Substitute', role: 'SUB', rosterRole: 'SUB', isAdmin: false, adminSources: [], exemption: { isSubOffDay: true, state: 'ACTIVE', label: 'Sub Not In Building', reason: 'Substitute scheduled Mon/Wed' } };
  const tRow = { email: 'adoe@school.edu', name: 'Alice Doe', department: 'Science', role: 'TEACHER', rosterRole: 'TEACHER', isAdmin: false, adminSources: [], exemption: null };
  const rt = createAdminUiRuntime({
    rpcs: { getStaffAccessData: () => ({ ok: true, today: '2026-10-15', staff: [subRow, tRow], nonRosterAdmins: [], counts: { totalStaff: 2, admins: 0, exemptActive: 0, exemptUpcoming: 0 } }) }
  });
  rt.call('applyState', adminState());
  rt.eval('STAFF_ACCESS_DATA = null;');
  rt.call('loadPermissionsTab', false);

  const permHtml = rt.doc.getElementById('permissionsRoot').innerHTML;
  assert.ok(permHtml.includes('Edit Sub Days') && permHtml.includes('data-action="open-edit-teacher" data-email="sub.jordan@no-email.local"'), 'SUB row offers Edit Sub Days button');
  assert.ok(!permHtml.includes('data-action="perm-clear-exempt" data-email="sub.jordan@no-email.local"'), 'SUB row never offers Clear Exemption');
  const exemptOpts = Array.from(rt.doc.getElementById('exemptTeacherSelect').options).map(o => o.value);
  assert.ok(!exemptOpts.includes('sub.jordan@no-email.local'), 'SUB excluded from #exemptTeacherSelect');

  rt.call('openExemptDrawer', 'sub.jordan@no-email.local');
  assert.ok(rt.doc.getElementById('exemptDrawerCard').classList.contains('hidden'), 'Exemption drawer refuses SUB row');
  rt.doc.getElementById('exemptTeacherSelect').innerHTML += '<option value="sub.jordan@no-email.local">Sub</option>';
  rt.doc.getElementById('exemptTeacherSelect').value = 'sub.jordan@no-email.local';
  rt.doc.getElementById('exemptReasonInput').value = 'Test';
  rt.call('saveCoverageExemptionAction');
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'setCoverageExemption').length, 0, 'setCoverageExemption RPC never called for SUB');
  rt.call('clearCoverageExemptionAction', 'sub.jordan@no-email.local');
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'clearCoverageExemption').length, 0, 'clearCoverageExemption RPC never called for SUB');
});

test('[BUG-65] ClientSettings disables dead fromAlias and validates replyToEmail before saving', () => {
  const rt = createAdminUiRuntime({
    rpcs: {
      getPortalSettingsData: () => ({ ok: true, deployingUserEmail: 'coord@school.edu', availableAliases: [], queue: [], recentOutbox: [], settings: { emailMode: 'DRY_RUN', replyToEmail: 'good@school.edu', fromAlias: 'old-alias@school.edu' } })
    }
  });
  rt.call('applyState', adminState());
  rt.call('loadSettingsTab', false);

  const aliasSel = rt.doc.getElementById('settingsFromAlias');
  assert.strictEqual(aliasSel.disabled, true, '#settingsFromAlias disabled when availableAliases empty');
  assert.strictEqual(aliasSel.value, '');
  assert.ok(aliasSel.innerHTML.includes('aliases unavailable under minimal send_mail scope'));

  const replyInp = rt.doc.getElementById('settingsReplyTo');
  replyInp.value = 'not-an-email';
  rt.call('savePortalSettingsAction');
  assert.strictEqual(replyInp.getAttribute('aria-invalid'), 'true');
  assert.strictEqual(rt.doc.activeElement, replyInp);
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'savePortalSettings').length, 0, 'Invalid replyToEmail blocked RPC');

  replyInp.value = 'valid@school.edu';
  rt.input(replyInp);
  assert.strictEqual(replyInp.getAttribute('aria-invalid'), 'false');
  rt.call('savePortalSettingsAction');
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'savePortalSettings').length, 1);
});

test('[BUG-71] 4B omits redundant SCHED_* cards and hidden schedule chips render unbadged in Master Schedule', () => {
  const rt = createAdminUiRuntime({
    rpcs: {
      getPortalSettingsData: () => ({ ok: true, deployingUserEmail: 'admin@school.edu', availableAliases: [], queue: [], recentOutbox: [], settings: { emailMode: 'DRY_RUN', disabledChips: ['SCHED_LUNCH'], scheduleChips: [{ id: 'LUNCH', code: 'LUNCH', label: 'Lunch', tag: 'LUNCH', color: 'purple', behavior: 'LUNCH', enabled: false }] } })
    }
  });
  rt.call('applyState', adminState({
    portalSettings: { maxPeriods: '9', includeHomeroom: true, disabledChips: [], scheduleChips: [{ id: 'LUNCH', code: 'LUNCH', label: 'Lunch', tag: 'LUNCH', color: 'purple', behavior: 'LUNCH', enabled: true }] }
  }));
  const visibleLunchCell = rt.call('renderMatrixCell', 'LUNCH', 'LUNCH', { periods: { '4': 'LUNCH' } }, '4', '2026-10-15');
  assert.ok(visibleLunchCell.includes('uppercase tracking-wider') && visibleLunchCell.includes('bg-purple-'), 'Visible LUNCH chip shows badge & purple styling');

  rt.call('applyState', adminState({
    portalSettings: { maxPeriods: '9', includeHomeroom: true, disabledChips: ['SCHED_LUNCH'], scheduleChips: [{ id: 'LUNCH', code: 'LUNCH', label: 'Lunch', tag: 'LUNCH', color: 'purple', behavior: 'LUNCH', enabled: false }] }
  }));
  rt.call('loadSettingsTab', false);
  const gridHtml = rt.doc.getElementById('settingsChipCustomizerGrid').innerHTML;
  assert.ok(!gridHtml.includes('SCHED_PREP') && !gridHtml.includes('SCHED_LUNCH'), '4B grid excludes redundant SCHED_* cards');

  const lunchCell = rt.call('renderMatrixCell', 'LUNCH', 'LUNCH', { periods: { '4': 'LUNCH' } }, '4', '2026-10-15');
  assert.ok(!lunchCell.includes('uppercase tracking-wider'), 'Hidden LUNCH chip renders without LUNCH badge');
  assert.ok(!lunchCell.includes('bg-purple-') && lunchCell.includes('bg-white'), 'Hidden LUNCH chip drops purple highlight for plain cell styling');
});

test('[BUG-73] bell mode sync, DUTY_OFFICE ALLOW default, error banner on ok:false, clipboard error split, and jump-to-subtab', () => {
  let clipFail = true, testEmailRes = { ok: false, message: 'Skipped test email: placeholder', outcome: { skippedNoEmail: true } };
  const rt = createAdminUiRuntime({
    fetch: () => ({ ok: true, status: 200, text: () => 'bundle-contents' }),
    clipboardWrite: () => { if (clipFail) throw new Error('NotAllowedError'); },
    rpcs: {
      setBellCycleConfig: p => ({ ok: true, bellCycleConfig: { mode: p.mode, dateOverrides: p.dateOverrides || {} }, data: adminState({ bellCycleConfig: { mode: p.mode, dateOverrides: p.dateOverrides || {} } }) }),
      sendTestPortalEmail: () => testEmailRes,
      getPortalSettingsData: () => ({ ok: true, deployingUserEmail: 'admin@school.edu', availableAliases: [], queue: [], recentOutbox: [], settings: { emailMode: 'DRY_RUN', bellCycleMode: 'MON_FRI' } })
    }
  });
  rt.call('applyState', adminState());
  rt.call('loadSettingsTab', false);

  // 1. flip-date-bell-cycle syncs #settingsBellCycleMode
  rt.click(rt.doc.getElementById('boardFlipCycleBtn'));
  assert.strictEqual(rt.doc.getElementById('settingsBellCycleMode').value, 'A_B', 'flip-date-bell-cycle syncs settingsBellCycleMode');

  // 2. DUTY_OFFICE selfClaim defaults to ALLOW
  assert.strictEqual(rt.call('resolveChipRules', { behavior: 'DUTY_OFFICE' }).selfClaim, 'ALLOW');
  rt.call('applySchedChipBehaviorPreset', 'DUTY_OFFICE');
  assert.strictEqual(rt.doc.getElementById('newSchedChipSelfClaim').value, 'ALLOW');

  // 3. #settingsBellCycleMode filters #settingsBellAnchorCycle options and coerces value
  const modeSel = rt.doc.getElementById('settingsBellCycleMode'), cycSel = rt.doc.getElementById('settingsBellAnchorCycle');
  modeSel.value = 'DAY_1_6'; rt.change(modeSel);
  assert.strictEqual(cycSel.value, 'D1', 'DAY_1_6 coerces anchor cycle to D1');
  assert.strictEqual(cycSel.options.find(o => o.value === 'A').hidden, true);
  assert.strictEqual(cycSel.options.find(o => o.value === 'D1').hidden, false);

  // 4. applySettingsAction shows error banner on res.ok === false, warn on ok:true + skippedNoEmail
  rt.call('applySettingsAction', 'sendTestPortalEmail', 'sub.x@no-email.local', 'Default');
  assert.ok(rt.doc.getElementById('statusBanner').className.includes('bg-red-100'), 'ok:false shows error tone');
  testEmailRes = { ok: true, message: 'Skipped email', outcome: { skippedNoEmail: true } };
  rt.call('applySettingsAction', 'sendTestPortalEmail', 'sub.x@no-email.local', 'Default');
  assert.ok(rt.doc.getElementById('statusBanner').className.includes('bg-amber-100'), 'ok:true + skippedNoEmail shows warn tone');

  // 5. copyReleaseBundleFile separates fetch vs clipboard errors
  rt.call('copyReleaseBundleFile', 'dist/Code.bundle.gs');
  assert.ok(rt.doc.getElementById('settingsUpdateCheckStatus').textContent.includes('Clipboard copy blocked'), 'Reports clipboard failure separately from GitHub fetch');

  // 6. jump-to-email-settings scrolls to requested subtab panel
  const accessBtn = rt.doc.querySelector('[data-action="jump-to-email-settings"][data-subtab="access"]');
  rt.click(accessBtn);
  rt.flushTimers();
  assert.strictEqual(rt.doc.lastScrolledEl.id, 'settingsSubpanel_access');
});

test('[BUG-74] saveTeacherRow keeps modal open on failure, preserves high periods, sends previousEmail, and syncs previews', () => {
  let failSave = true;
  const rt = createAdminUiRuntime({
    rpcs: {
      saveTeacherScheduleRow: () => (failSave ? { ok: false, message: 'Duplicate email blocked' } : { ok: true, message: 'Saved', scheduleData: { teachers: [], departments: [] } })
    }
  });
  rt.call('applyState', adminState({
    portalSettings: { maxPeriods: '6', includeHomeroom: true },
    roster: [
      { email: 'sub.jordan@no-email.local', name: 'Jordan Sub', department: 'Substitute', role: 'SUB', subSchedule: { isSub: true, daysOfWeek: ['MON'], daysLabel: 'Mon' }, periods: { '1': 'PREP', '9': 'Robotics - 305', '10': 'AP Lab - 110' } }
    ]
  }));
  rt.eval('MASTER_SCHEDULE = { periods: ["HR","1","2","3","4","5","6"], departments: ["Substitute"], teachers: STATE.roster };');
  rt.call('openTeacherModal', 'sub.jordan@no-email.local');
  rt.doc.getElementById('editTeacherEmail').value = 'jordan.new@school.edu';

  rt.call('saveTeacherRow');
  assert.ok(!rt.doc.getElementById('teacherModal').classList.contains('hidden'), 'Modal stays open when save fails');

  failSave = false;
  rt.call('saveTeacherRow');
  assert.ok(rt.doc.getElementById('teacherModal').classList.contains('hidden'), 'Modal closes after save succeeds');
  const savedCall = rt.rpcCalls.filter(c => c.fn === 'saveTeacherScheduleRow')[1];
  assert.strictEqual(savedCall.args[0].previousEmail, 'sub.jordan@no-email.local', 'Sends previousEmail for @no-email.local upgrade');
  assert.strictEqual(savedCall.args[0].periods['9'], 'Robotics - 305', 'Preserves P9 when maxPeriods=6');
  assert.strictEqual(savedCall.args[0].periods['10'], 'AP Lab - 110', 'Preserves P10 when maxPeriods=6');

  rt.call('openTeacherModal', null, true);
  const p1 = rt.doc.getElementById('editPeriod1'), prev1 = rt.doc.getElementById('editPeriodPreview1');
  p1.value = 'THU: Lab / PREP';
  rt.input(p1);
  assert.ok(prev1.textContent.includes('THU: Lab'), 'Preview populated before fill');
  rt.click(rt.doc.querySelector('[data-action="sub-fill-all-prep"]'));
  assert.strictEqual(prev1.textContent, '', 'sub-fill-all-prep refreshes period previews');

  p1.value = 'THU: Lab / PREP';
  rt.input(p1);
  assert.ok(prev1.textContent.includes('THU: Lab'));
  rt.click(rt.doc.querySelector('[data-action="quick-fill-period"][data-val="PREP"]'));
  assert.strictEqual(prev1.textContent, '', 'quick-fill-period refreshes period previews');
});

test('[BUG-77] dept filters rebuild dynamically, @no-email hidden in analytics, ledger splits actions & maps SLOT_NOTE, permissions renders SUB badge & resets drawer', () => {
  const rt = createAdminUiRuntime({
    rpcs: {
      getStaffAccessData: () => ({ ok: true, today: '2026-10-15', nonRosterAdmins: [], counts: { totalStaff: 3, admins: 0, exemptActive: 1, exemptUpcoming: 0 }, staff: [
        { email: 'adoe@school.edu', name: 'Alice Doe', department: 'Science', role: 'TEACHER', rosterRole: 'TEACHER', isAdmin: false, adminSources: [], exemption: { state: 'ACTIVE', start: '2026-10-15', until: '2026-10-20', reason: 'Medical' } },
        { email: 'bsmith@school.edu', name: 'Brian Smith', department: 'Math', role: 'TEACHER', rosterRole: 'TEACHER', isAdmin: false, adminSources: [], exemption: null },
        { email: 'sub.j@no-email.local', name: 'Jordan Sub', department: 'Substitute', role: 'SUB', rosterRole: 'SUB', isAdmin: false, adminSources: [], exemption: null }
      ] })
    }
  });
  rt.call('applyState', adminState());

  // 1. #schedDeptFilter & #statsDept rebuild on new departments and drop stale ones
  rt.eval('MASTER_SCHEDULE = { departments: ["Math", "History"], teachers: [{ email: "b@school.edu", name: "B", department: "Math", periods: {} }] }; renderMasterSchedule();');
  rt.doc.getElementById('schedDeptFilter').value = 'Math';
  rt.eval('MASTER_SCHEDULE = { departments: ["Math", "Music"], teachers: [{ email: "b@school.edu", name: "B", department: "Math", periods: {} }] }; renderMasterSchedule();');
  const schedDepts = Array.from(rt.doc.getElementById('schedDeptFilter').options).map(o => o.value);
  assert.ok(schedDepts.includes('Music') && !schedDepts.includes('History'));
  assert.strictEqual(rt.doc.getElementById('schedDeptFilter').value, 'Math');

  rt.eval('ANALYTICS = { today: "2026-10-15", schoolYearStart: "2026-08-01", summary: { totalNeeds: 1, filled: 1, unfilled: 0, fillRate: 100 }, periodTotals: [{ period: "1", label: "Period 1", needs: 1, filled: 1 }], departments: [{ department: "History", teacherCount: 1, total: 1, avgPerTeacher: 1, last30: 1 }], teachers: [{ name: "Sub", email: "sub.j@no-email.local", department: "History", inRoster: true, total: 1, last30: 1 }] }; renderAnalytics();');
  rt.eval('ANALYTICS = { today: "2026-10-15", schoolYearStart: "2026-08-01", summary: { totalNeeds: 1, filled: 1, unfilled: 0, fillRate: 100 }, periodTotals: [{ period: "1", label: "Period 1", needs: 1, filled: 1 }], departments: [{ department: "Music", teacherCount: 1, total: 1, avgPerTeacher: 1, last30: 1 }], teachers: [{ name: "Sub", email: "sub.j@no-email.local", department: "Music", inRoster: true, total: 1, last30: 1 }] }; renderAnalytics();');
  const statsDepts = Array.from(rt.doc.getElementById('statsDept').options).map(o => o.value);
  assert.ok(statsDepts.includes('Music') && !statsDepts.includes('History'));
  assert.ok(rt.doc.getElementById('statsTableBody').textContent.includes('No email on file'));

  // 2. ClientLedger: SLOT_NOTE metadata & refresh-ledger is NOT busySafe
  assert.strictEqual(rt.eval('LEDGER_ACTION_META.SLOT_NOTE.cat'), 'COVERAGE');
  assert.strictEqual(rt.eval('BUSY_SAFE_ACTIONS.has("refresh-ledger")'), false);
  assert.strictEqual(rt.eval('BUSY_SAFE_ACTIONS.has("filter-ledger")'), true);

  // 3. ClientPermissions: SUB badge + exemptTeacherSelect resets drawer for non-exempt teacher
  rt.call('loadPermissionsTab', false);
  assert.ok(rt.doc.getElementById('permissionsRoot').textContent.includes('SUB'), 'SUB role badge rendered');
  const sel = rt.doc.getElementById('exemptTeacherSelect');
  sel.value = 'adoe@school.edu'; rt.change(sel);
  assert.ok(rt.doc.getElementById('exemptDrawerTitle').textContent.includes('Edit Coverage Exemption'));
  sel.value = 'bsmith@school.edu'; rt.change(sel);
  assert.ok(rt.doc.getElementById('exemptDrawerTitle').textContent.includes('Set Coverage Exemption'));
  assert.strictEqual(rt.doc.getElementById('exemptReasonInput').value, '');
});
