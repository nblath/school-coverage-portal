/**
 * Regression suite for UI Board interactive flows (`BUG-12, 20, 21, 46, 47, 58, 74`).
 * Executes real extracted <script> blocks from Client*.html inside Node `vm` with a lightweight DOM + RPC mock.
 */
const { test, assert } = require('../harness');
const { createUiRuntime, baseState } = require('./15a-reg-uiboard.test.js');

test('[BUG-12] confirmAssignStep2 sends acknowledgeWarnings=false for clean candidates and retries on conflict', () => {
  let step = 0;
  const rt = createUiRuntime({
    rpcs: {
      getAssignmentCandidates: () => ({
        candidates: [
          { email: 'clean@school.edu', name: 'Clean Teacher', department: 'Math', evaluation: { flags: [], hasWarnings: false, hardBlock: false, dutyBlock: false, isExempt: false, scheduleValue: 'PREP' } },
          { email: 'warn@school.edu', name: 'Lunch Teacher', department: 'Art', evaluation: { flags: [{ code: 'STATUS_WARNING_LUNCH', label: 'Lunch', message: 'Lunch period' }], hasWarnings: true, hardBlock: false, dutyBlock: false, isExempt: false } }
        ],
        topRecommended: []
      }),
      assignCoverageSlot(offerId, email, opts) {
        step++;
        if (step === 1 && !opts.acknowledgeWarnings) {
          return { status: 'NEEDS_CONFIRMATION', isDoubleBooked: true, evaluation: { hardBlock: true, flags: [{ code: 'STATUS_CONFLICT_BUSY', label: 'Busy', message: 'Concurrent assignment' }] } };
        }
        return { ok: true, data: baseState() };
      }
    }
  });
  rt.call('applyState', baseState());
  rt.call('handleAssign', 'O1');
  rt.call('selectCandidateForReview', 'clean@school.edu');
  rt.call('confirmAssignStep2');

  const calls = rt.rpcCalls.filter(c => c.fn === 'assignCoverageSlot');
  assert.strictEqual(calls.length, 1, 'paused for confirmation modal when stale conflict detected');
  assert.strictEqual(calls[0].args[2].acknowledgeWarnings, false, 'clean candidate must NOT send acknowledgeWarnings=true');
  assert.strictEqual(calls[0].args[2].override, false);

  const confirmBtn = rt.doc.getElementById('modalFooter').querySelectorAll('button')[1];
  rt.click(confirmBtn);
  const callsAfter = rt.rpcCalls.filter(c => c.fn === 'assignCoverageSlot');
  assert.strictEqual(callsAfter.length, 2);
  assert.strictEqual(callsAfter[1].args[2].override, true);

  rt.call('handleAssign', 'O1');
  rt.call('selectCandidateForReview', 'warn@school.edu');
  rt.call('confirmAssignStep2');
  const warnCall = rt.rpcCalls.filter(c => c.fn === 'assignCoverageSlot').pop();
  assert.strictEqual(warnCall.args[2].acknowledgeWarnings, true, 'warned candidate sends acknowledgeWarnings=true');
  assert.strictEqual(warnCall.args[2].override, false);
});

test('[BUG-20] handleClaim sends acknowledgeWarnings=false when clean and carries override on dutyBlock retry', () => {
  let first = true;
  const rt = createUiRuntime({
    rpcs: {
      claimCoverageSlot(offerId, _note, opts) {
        if (first && !opts.acknowledgeWarnings) {
          first = false;
          return { status: 'NEEDS_CONFIRMATION', evaluation: { dutyBlock: true, flags: [{ code: 'STATUS_CONFLICT_DUTY', label: 'Caf Duty', message: 'On Cafeteria Duty' }] } };
        }
        return { ok: true, message: 'Claimed', data: baseState() };
      }
    }
  });
  rt.call('applyState', baseState({
    slots: [{ offerId: 'O1', dateStr: '2026-10-15', period: '5', periodLabel: 'Period 5', absentTeacher: 'Alice Doe', location: 'Bio', isOpen: true, myEval: { hasWarnings: false, flags: [] } }]
  }));
  rt.call('handleClaim', 'O1');
  const calls1 = rt.rpcCalls.filter(c => c.fn === 'claimCoverageSlot');
  assert.strictEqual(calls1.length, 1);
  assert.strictEqual(calls1[0].args[2].acknowledgeWarnings, false, 'clean slot sends acknowledgeWarnings=false');

  const okBtn = rt.doc.getElementById('modalFooter').querySelectorAll('button')[1];
  rt.click(okBtn);
  const calls2 = rt.rpcCalls.filter(c => c.fn === 'claimCoverageSlot');
  assert.strictEqual(calls2.length, 2);
  assert.strictEqual(calls2[1].args[2].acknowledgeWarnings, true);
  assert.strictEqual(calls2[1].args[2].override, true, 'admin dutyBlock retry carries override=true');
});

test('[BUG-21] postTeacherAbsence keeps confirmation banner while manual Reset still announces reset', () => {
  const rt = createUiRuntime({
    rpcs: {
      createTeacherAbsenceDay: () => ({ ok: true, message: 'Posted 1 period(s) for Alice Doe.', data: baseState() })
    }
  });
  rt.call('applyState', baseState());
  rt.eval('ABSENCE = { teacherEmail: "adoe@school.edu", dateStr: "2026-10-15", periods: [] };');
  rt.doc.getElementById('absencePeriods').innerHTML = '<input type="checkbox" class="absence-check" data-period="1" checked />';
  rt.call('postTeacherAbsence');
  assert.strictEqual(rt.doc.getElementById('statusText').textContent, 'Posted 1 period(s) for Alice Doe.');

  rt.call('cancelAbsenceForm');
  assert.strictEqual(rt.doc.getElementById('statusText').textContent, 'Absence reporting form reset.');
});

test('[BUG-46] Mutation actions are not busySafe and ignore double-clicks while RPC is in flight', () => {
  const pendingSlot = { __pending: true };
  const pendingOtp = { __pending: true };
  const rt = createUiRuntime({
    rpcs: {
      createCoverageSlot: () => pendingSlot,
      verifyEmailSignIn: () => pendingOtp
    }
  });
  rt.call('applyState', baseState());
  const busySafe = ['quick-add', 'post-absence', 'send-ext-signin-code', 'verify-ext-signin-code', 'signout-external-session']
    .filter(a => rt.eval(`BUSY_SAFE_ACTIONS.has("${a}")`));
  assert.deepStrictEqual(busySafe, [], 'mutation actions must not be busySafe');

  rt.doc.getElementById('absentInput').value = 'Alice Doe';
  rt.doc.getElementById('locationInput').value = 'Bio - Rm 101';
  rt.doc.getElementById('quickDate').value = '2026-10-15';
  const qBtn = rt.doc.createElement('button'); qBtn.setAttribute('data-action', 'quick-add'); rt.doc.body.appendChild(qBtn);
  rt.click(qBtn);
  rt.click(qBtn);
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'createCoverageSlot').length, 1, 'second click blocked while busy');
  pendingSlot.resolve({ ok: true, data: baseState() });
  rt.eval('void 0');

  rt.call('openExternalSignInModal');
  rt.doc.getElementById('extSignInEmailInput').value = 'sub@gmail.com';
  rt.doc.getElementById('extSignInCodeInput').value = '123456';
  const vBtn = rt.doc.getElementById('extVerifyCodeBtn');
  rt.click(vBtn);
  rt.click(vBtn);
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'verifyEmailSignIn').length, 1, 'OTP verify double-click blocked');
  pendingOtp.resolve({ ok: true, data: baseState() });
  rt.eval('void 0');
});

test('[BUG-47] AutoScheduleModal sends override=false on clean rows and confirms before overriding live conflicts', () => {
  const cleanPlan = {
    dateStr: '2026-10-15',
    totalSlots: 2,
    assignedCount: 2,
    assignments: [
      { offerId: 'O1', period: '2', periodLabel: 'Period 2', absentTeacher: 'Alice Doe', location: 'Rm 1', rlScore: 95, matchBadge: 'BEST', assignedTeacher: { email: 't1@school.edu', name: 'Teacher One', department: 'Math' }, allCandidates: [{ email: 't1@school.edu', name: 'Teacher One', department: 'Math', rlScore: 95, scheduleValue: 'PREP', hardBlock: false, dutyBlock: false, isExempt: false }] },
      { offerId: 'O2', period: '2', periodLabel: 'Period 2', absentTeacher: 'Bob Smith', location: 'Rm 2', rlScore: 90, matchBadge: 'GOOD', assignedTeacher: { email: 't2@school.edu', name: 'Teacher Two', department: 'ELA' }, allCandidates: [{ email: 't2@school.edu', name: 'Teacher Two', department: 'ELA', rlScore: 90, scheduleValue: 'PREP', hardBlock: false, dutyBlock: false, isExempt: false }, { email: 't1@school.edu', name: 'Teacher One', department: 'Math', rlScore: 70, scheduleValue: 'PREP', hardBlock: false, dutyBlock: false, isExempt: false }] }
    ]
  };
  const rt = createUiRuntime({
    rpcs: {
      autoScheduleCoveragePlan: () => cleanPlan,
      applyAutoSchedulePlan: () => ({ ok: true, message: 'Applied', results: [] })
    }
  });
  rt.call('applyState', baseState({
    slots: [
      { offerId: 'O1', dateStr: '2026-10-15', period: '2', periodLabel: 'Period 2', absentTeacher: 'Alice Doe', location: 'Rm 1', isOpen: true },
      { offerId: 'O2', dateStr: '2026-10-15', period: '2', periodLabel: 'Period 2', absentTeacher: 'Bob Smith', location: 'Rm 2', isOpen: true }
    ]
  }));
  rt.call('openAutoScheduleModal', false);
  rt.call('confirmAutoSchedulePlan');
  const cleanCall = rt.rpcCalls.filter(c => c.fn === 'applyAutoSchedulePlan')[0];
  assert.ok(cleanCall, 'clean plan applied without modal confirm');
  assert.strictEqual(cleanCall.args[0].every(a => a.override === false), true, 'clean rows send override=false');

  // Reopen and create a live same-period double-book (t1@school.edu in both O1 and O2 for Period 2)
  rt.call('openAutoScheduleModal', false);
  const selO2 = rt.doc.querySelector('.auto-plan-select[data-offer="O2"]');
  selO2.value = 't1@school.edu';
  rt.change(selO2);
  rt.call('confirmAutoSchedulePlan');
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'applyAutoSchedulePlan').length, 1, 'blocked behind askConfirm');
  assert.strictEqual(rt.doc.getElementById('autoScheduleModal').classList.contains('hidden'), false, 'modal stays open while confirming');
  rt.click(rt.doc.getElementById('modalFooter').querySelectorAll('button')[0]); // Cancel
  assert.strictEqual(rt.doc.getElementById('autoScheduleModal').classList.contains('hidden'), false, 'cancel keeps modal open');

  rt.call('confirmAutoSchedulePlan');
  rt.click(rt.doc.getElementById('modalFooter').querySelectorAll('button')[1]); // Confirm Override
  const ovCall = rt.rpcCalls.filter(c => c.fn === 'applyAutoSchedulePlan')[1];
  assert.ok(ovCall, 'confirmed override submits applyAutoSchedulePlan');
  assert.strictEqual(ovCall.args[0].every(a => a.override === true), true, 'conflicted rows marked override=true');
});

test('[BUG-58] assign-close uses noBusyDim so modal close stays clickable while candidates load', () => {
  const pending = { __pending: true };
  const rt = createUiRuntime({ rpcs: { getAssignmentCandidates: () => pending } });
  rt.call('applyState', baseState());
  const closeBtn = rt.doc.createElement('button'); closeBtn.setAttribute('data-action', 'assign-close');
  rt.doc.getElementById('assignModal').appendChild(closeBtn);
  rt.call('handleAssign', 'O1');
  assert.strictEqual(rt.eval('busy'), true);
  assert.strictEqual(closeBtn.hasAttribute('data-busy'), false, 'assign-close must not get data-busy');
  rt.click(closeBtn);
  assert.strictEqual(rt.doc.getElementById('assignModal').classList.contains('hidden'), true, 'modal closed while busy');
  pending.resolve({ candidates: [], topRecommended: [] });
  rt.eval('void 0');
});

test('[BUG-74] ClientAbsence does not register duplicate teacher modal actions or mark them busySafe', () => {
  const rt = createUiRuntime({ modules: ['RbacClient', 'ClientCore', 'ClientAbsence'] });
  ['open-edit-teacher', 'open-add-teacher', 'open-add-sub'].forEach(a => {
    assert.strictEqual(rt.eval(`Boolean(ACTION_HANDLERS["${a}"])`), false, `ClientAbsence must not register ${a}`);
    assert.strictEqual(rt.eval(`BUSY_SAFE_ACTIONS.has("${a}")`), false, `ClientAbsence must not mark ${a} busySafe`);
  });
});

test('[DEMO-UX] handleRequestRelease validates non-empty reason inline without closing modal', () => {
  const rt = createUiRuntime({
    rpcs: { requestSlotRelease: () => ({ ok: true, message: 'Requested', data: baseState() }) }
  });
  rt.call('applyState', baseState({
    slots: [{ offerId: 'O_REL', dateStr: '2026-10-15', period: '4', periodLabel: 'Period 4', absentTeacher: 'Alice Doe', location: 'Bio - Rm 101', isOpen: false, coveringEmail: 'teacher@school.edu', coveringName: 'Teacher User', isMine: true }]
  }));
  rt.call('handleRequestRelease', 'O_REL');
  const submitBtn = rt.doc.getElementById('modalFooter').querySelectorAll('button')[1];
  rt.click(submitBtn);
  assert.strictEqual(rt.doc.getElementById('modal').classList.contains('hidden'), false, 'Modal stays open on blank submit');
  const inp = rt.doc.getElementById('modalPromptInput');
  assert.strictEqual(inp.getAttribute('aria-invalid'), 'true');
  assert.strictEqual(rt.doc.getElementById('modalPromptError').classList.contains('hidden'), false);
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'requestSlotRelease').length, 0);

  inp.value = 'Parent conference';
  rt.doc.dispatch('input', { target: inp });
  assert.strictEqual(inp.getAttribute('aria-invalid'), 'false');
  assert.strictEqual(rt.doc.getElementById('modalPromptError').classList.contains('hidden'), true);

  rt.click(submitBtn);
  assert.strictEqual(rt.doc.getElementById('modal').classList.contains('hidden'), true, 'Modal closes once reason provided');
  const relCall = rt.rpcCalls.find(c => c.fn === 'requestSlotRelease');
  assert.ok(relCall && relCall.args[1] === 'Parent conference');
});

