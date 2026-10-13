/**
 * School Coverage Portal — Coverage Posting, Claims, Assignment & Swap (`Coverage.gs`)
 *
 * All state transitions are appended to Event_Log (RULE 1); claims and swaps use
 * appendRow + flush + read-back verification, never LockService (RULE 2) and always
 * issue fresh Offer_IDs on release/swap (RULE 3).
 */

/**
 * Admin Action: Opens a new single-period coverage slot
 */
function createCoverageSlot(absentTeacher, period, location, dateStr, options) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.QUICK_ADD_SLOT, ctx);

  const opts = options || {};
  const p = normPeriod_(period);
  const day = isValidDateStr_(dateStr) ? String(dateStr) : ctx.today;
  let absent = cleanText_(absentTeacher, 80);
  let loc = cleanText_(location, 120);

  if (!absent) return respond_(ctx, false, 'INVALID', 'Please enter an Absent Teacher.');
  if (PERIODS.indexOf(p) === -1) return respond_(ctx, false, 'INVALID', 'Invalid period: ' + period);
  if (day < ctx.today) return respond_(ctx, false, 'INVALID', 'Cannot post coverage for a past date.');

  const rosterTeacher = ctx.roster.byEmail[absent.toLowerCase()] || ctx.roster.byName[absent.toLowerCase()];
  if (rosterTeacher) {
    absent = rosterTeacher.name;
    if (!loc && rosterTeacher.periods) {
      const schedVal = rosterTeacher.periods[p] || '';
      loc = p === 'HR' ? (schedVal ? 'Homeroom - ' + schedVal : 'Homeroom') : (schedVal || (periodLabel_(p) + ' (' + absent + ')'));
    }
  }
  if (!loc) return respond_(ctx, false, 'INVALID', 'Please enter both Absent Teacher and Location.');

  const settings = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : { weekendWarningEnabled: true };
  const shouldCheckWeekend = opts.checkWeekend === true || (day !== ctx.today && opts.checkWeekend !== false);
  if (shouldCheckWeekend && !opts.acknowledgeWeekend && settings.weekendWarningEnabled !== false && checkIsWeekendDate_(day)) {
    return respond_(
      ctx,
      false,
      'NEEDS_CONFIRMATION',
      fmtDate_(day) + ' (' + day + ') falls on a weekend. Are you sure you want to post coverage for a weekend date?',
      { reason: 'WEEKEND', isWeekendWarning: true, dateStr: day }
    );
  }

  const offerId = buildOfferId_(day, p, absent);
  const actor = actorName_(ctx, admin);
  const covNote = cleanText_(opts.coverageNote, 300);
  const rows = [[new Date(), day, offerId, absent, p, loc, ACTIONS.OPEN, admin, actor]];
  if (covNote) rows.push([new Date(), day, offerId, absent, p, covNote, ACTIONS.SLOT_NOTE, admin, actor]);
  appendEventsBatch_(ctx, rows);
  refreshSlots_(ctx);
  return respond_(ctx, true, 'OPENED', 'Added ' + periodLabel_(p) + ' coverage need for ' + absent + ' on ' + day + '.');
}

/**
 * Admin Action: Full-day absence batch entry.
 */
function createTeacherAbsenceDay(absentEmail, dateStr, selectedPeriods, locationNotes, options) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.REPORT_ABSENCE, ctx);

  const opts = options || {};
  const key = String(absentEmail || '').trim().toLowerCase();
  const teacher = ctx.roster.byEmail[key] || ctx.roster.byName[key];
  if (!teacher) return respond_(ctx, false, 'INVALID', 'Absent teacher must be in Master_Schedule.');
  if (!isValidDateStr_(dateStr)) return respond_(ctx, false, 'INVALID', 'Invalid date: ' + dateStr);
  if (dateStr < ctx.today) return respond_(ctx, false, 'INVALID', 'Cannot post an absence for a past date.');

  const requested = (selectedPeriods || []).map(normPeriod_).filter(p => PERIODS.indexOf(p) !== -1);
  if (!requested.length) return respond_(ctx, false, 'INVALID', 'Select at least one period to post for coverage.');

  const settings = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : { weekendWarningEnabled: true };
  const shouldCheckWeekend = opts.checkWeekend === true || (dateStr !== ctx.today && opts.checkWeekend !== false);
  if (shouldCheckWeekend && !opts.acknowledgeWeekend && settings.weekendWarningEnabled !== false && checkIsWeekendDate_(dateStr)) {
    return respond_(
      ctx,
      false,
      'NEEDS_CONFIRMATION',
      fmtDate_(dateStr) + ' (' + dateStr + ') falls on a weekend. Are you sure you want to post coverage for a weekend date?',
      { reason: 'WEEKEND', isWeekendWarning: true, dateStr: dateStr }
    );
  }

  const notes = locationNotes || {};
  const covNotesMap = (opts.coverageNotes && typeof opts.coverageNotes === 'object') ? opts.coverageNotes : {};
  const sharedCovNote = cleanText_(opts.coverageNote, 300);
  const existingToday = ctx.slots.filter(s => s.dateStr === dateStr && (s.absentEmail === teacher.email || s.absentTeacher.toLowerCase() === teacher.name.toLowerCase()));
  const posted = [];
  const skipped = [];
  const toAppend = [];
  const now = new Date();
  const actor = actorName_(ctx, admin);

  requested.forEach(p => {
    const exists = existingToday.some(s => s.period === p);
    if (exists) { skipped.push(p); return; }
    const raw = typeof resolveTeacherPeriodOnDate_ === 'function' ? resolveTeacherPeriodOnDate_(teacher, p, dateStr) : (teacher.periods[p] || '');
    let defaultLoc = raw;
    if (p === 'HR') defaultLoc = raw ? 'Homeroom - ' + raw : 'Homeroom';
    else if (!raw || classifyScheduleValue_(raw) !== 'CLASS') {
      defaultLoc = raw ? raw + ' (' + teacher.name + ')' : periodLabel_(p) + ' (' + teacher.name + ')';
    }
    const customLoc = notes[p] ? cleanText_(notes[p], 120) : '';
    const location = customLoc || defaultLoc;
    const offerId = buildOfferId_(dateStr, p, teacher.name);
    toAppend.push([now, dateStr, offerId, teacher.name, p, location, ACTIONS.OPEN, admin, actor]);
    const pNote = cleanText_(covNotesMap[p] !== undefined ? covNotesMap[p] : sharedCovNote, 300);
    if (pNote) toAppend.push([now, dateStr, offerId, teacher.name, p, pNote, ACTIONS.SLOT_NOTE, admin, actor]);
    posted.push(p);
  });

  if (toAppend.length) appendEventsBatch_(ctx, toAppend);
  refreshSlots_(ctx);
  const fmt = list => list.map(p => (p === 'HR' ? 'HR' : 'P' + p)).join(', ');
  let msg = 'Posted ' + posted.length + ' period(s) for ' + teacher.name + ' on ' + dateStr + (posted.length ? ' (' + fmt(posted) + ').' : '.');
  if (skipped.length) msg += ' Skipped already-posted: ' + fmt(skipped) + '.';
  return respond_(ctx, true, 'BATCH_OPENED', msg, { postedPeriods: posted, skippedPeriods: skipped });
}

/**
 * Teacher Self-Claim Action.
 * Enforces Master_Schedule roster membership and uses authoritative roster name (Fix S1).
 */
function claimCoverageSlot(offerId, coveringName, options) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  const me = ctx.roster.byEmail[user];
  if (!me && !ctx.isAdmin) {
    return respond_(ctx, false, 'FORBIDDEN', 'Only teachers listed on the Master Schedule roster (or Portal Administrators) may claim coverage slots.');
  }
  RBAC.requirePermission(user, PERMISSIONS.CLAIM_COVERAGE, ctx);

  const opts = options || {};
  const name = me ? me.name : (cleanText_(coveringName, 80) || actorName_(ctx, user));

  return attemptClaim_(ctx, String(offerId), user, name, {
    acknowledgeWarnings: !!opts.acknowledgeWarnings,
    override: false,
    isAdmin: ctx.isAdmin,
    actor: user
  });
}

/**
 * Admin Action: assigns an open slot to a roster teacher.
 */
function assignCoverageSlot(offerId, teacherEmail, options) {
  const admin = requireAdmin_();
  const opts = options || {};
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.ASSIGN_COVERAGE, ctx);

  const email = String(teacherEmail || '').trim().toLowerCase();
  const teacher = ctx.roster.byEmail[email];
  if (!teacher) return respond_(ctx, false, 'INVALID', 'That teacher is not in Master_Schedule.');
  return attemptClaim_(ctx, String(offerId), email, teacher.name, {
    acknowledgeWarnings: !!opts.acknowledgeWarnings,
    override: !!opts.override,
    isAdmin: true,
    isAssignment: true,
    actor: admin
  });
}

/**
 * Admin Action: Swaps/modifies a covered slot from the current teacher to a replacement teacher
 * using an atomic Event-Sourced Swap (RELEASE old Offer_ID -> OPEN fresh Offer_ID -> CLAIM fresh Offer_ID).
 */
function swapCoverageSlot(offerId, newTeacherEmail, options) {
  const admin = requireAdmin_();
  const opts = options || {};
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.ASSIGN_COVERAGE, ctx);

  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot) return respond_(ctx, false, 'EXPIRED', 'This coverage request is no longer active.');
  if (slot.isOpen) {
    return assignCoverageSlot(offerId, newTeacherEmail, options);
  }

  const email = String(newTeacherEmail || '').trim().toLowerCase();
  const newTeacher = ctx.roster.byEmail[email];
  if (!newTeacher) return respond_(ctx, false, 'INVALID', 'That teacher is not in Master_Schedule.');
  if (slot.coveringEmail === email) {
    return respond_(ctx, false, 'INVALID', 'That teacher is already covering this period.');
  }

  // Evaluate replacement teacher against a simulated context where this slot is open
  const simSlot = Object.assign({}, slot, { isOpen: true, coveringEmail: '', coveringName: '' });
  const simCtx = Object.assign({}, ctx, {
    slots: ctx.slots.map(s => (s.offerId === slot.offerId ? simSlot : s))
  });
  const evaluation = evaluateTeacherForSlot_(simCtx, email, simSlot);
  const exemptCode = STATUS.EXEMPT || 'STATUS_EXEMPT';
  const isExempt = !!(evaluation.isExempt || (evaluation.exemption && evaluation.exemption.state === 'ACTIVE') ||
    evaluation.code === exemptCode || evaluation.flags.some(f => f.code === exemptCode));

  if ((evaluation.hardBlock || isExempt) && !opts.override && !opts.acknowledgeWarnings) {
    return respond_(ctx, false, 'NEEDS_CONFIRMATION',
      (evaluation.hardBlock ? 'DOUBLE-BOOK WARNING: ' : 'EXEMPTION OVERRIDE WARNING: ') +
        flagMessages_(evaluation, [STATUS.CONFLICT_BUSY, exemptCode]),
      { evaluation: evaluation, isDoubleBooked: evaluation.hardBlock });
  }

  const activeWarningCodes = [STATUS.CONFLICT_BUSY, exemptCode, STATUS.CONFLICT_DUTY, ...WARNING_CODES];
  const hasActiveWarning = evaluation.flags.some(f => activeWarningCodes.indexOf(f.code) !== -1);
  if (hasActiveWarning && !opts.acknowledgeWarnings) {
    return respond_(ctx, false, 'NEEDS_CONFIRMATION',
      (evaluation.hardBlock ? 'DOUBLE-BOOK WARNING: ' : 'Please confirm before swapping to ' + newTeacher.name + ': ') +
        flagMessages_(evaluation, activeWarningCodes),
      { evaluation: evaluation, isDoubleBooked: evaluation.hardBlock });
  }

  const baseMs = Date.now();
  const actor = actorName_(ctx, admin);
  const oldCoveringEmail = slot.coveringEmail;
  const oldCoveringName = slot.coveringName || oldCoveringEmail;

  // 1. RELEASE old Offer_ID
  const releaseRow = [new Date(baseMs), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, slot.location, ACTIONS.RELEASE, admin, actor];

  // 2. Supersede any unsent queued confirmation email for the old Offer_ID, or notify previous teacher
  const superseded = typeof cancelQueuedEmailsForOffer_ === 'function'
    ? cancelQueuedEmailsForOffer_(slot.offerId, 'Swapped to ' + newTeacher.name)
    : 0;
  if (superseded === 0 && oldCoveringEmail && oldCoveringEmail !== admin) {
    sendReleaseNoticeEmail_(oldCoveringEmail, oldCoveringName, slot, admin, 'reassigned to ' + newTeacher.name);
  }

  // 3. OPEN fresh Offer_ID (RULE 3) and 4. CLAIM for replacement teacher
  const newOfferId = buildOfferId_(slot.dateStr, slot.period, slot.absentTeacher);
  const swapLoc = cleanText_(slot.location + ' [ASSIGN_BY:' + admin + '|' + actor + ']', 180);
  const openRow = [new Date(baseMs + 1), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.location, ACTIONS.OPEN, admin, 'Swap Re-open'];
  const claimRow = [new Date(baseMs + 2), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, swapLoc, ACTIONS.CLAIM, newTeacher.email, newTeacher.name];

  const batchRows = [releaseRow, openRow, claimRow];
  if (slot.coverageNote) {
    batchRows.push([new Date(baseMs + 3), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.coverageNote, ACTIONS.SLOT_NOTE, admin, actor]);
  }
  appendEventsBatch_(ctx, batchRows);

  // 5. Flush and verify
  refreshSlots_(ctx);
  const verified = ctx.slots.find(s => s.offerId === newOfferId);
  if (verified && !verified.isOpen && verified.coveringEmail === newTeacher.email) {
    sendCoverageConfirmationEmail_(newTeacher.email, newTeacher.name, verified, admin !== newTeacher.email ? admin : '');
  }

  return respond_(
    ctx,
    true,
    'SWAPPED',
    'Swapped ' + periodLabel_(slot.period) + ' coverage from ' + oldCoveringName + ' to ' + newTeacher.name + '.',
    {
      newOfferId: newOfferId,
      previousTeacher: oldCoveringName,
      evaluation: evaluation,
      isDoubleBooked: evaluation.hardBlock
    }
  );
}

/**
 * Shared claim path: validate -> appendRow(CLAIM) -> flush -> read back -> confirm winner.
 * NEVER uses LockService (RULE 2).
 */
function attemptClaim_(ctx, offerId, email, name, opts) {
  const slot = ctx.slots.find(s => s.offerId === offerId);
  if (!slot) return respond_(ctx, false, 'EXPIRED', 'This coverage request is no longer active.');
  if (!slot.isOpen) return respond_(ctx, false, 'CONFLICT', 'Already covered by ' + slot.coveringName + '.');

  const evaluation = evaluateTeacherForSlot_(ctx, email, slot);
  const who = email === ctx.user ? 'You' : name;
  const exemptCode = STATUS.EXEMPT || 'STATUS_EXEMPT';
  const isExempt = !!(evaluation.isExempt || (evaluation.exemption && evaluation.exemption.state === 'ACTIVE') ||
    evaluation.code === exemptCode || evaluation.flags.some(f => f.code === exemptCode));

  // Regular teachers cannot self-claim into double-booking, active exemption, or away from hall/cafeteria duties.
  if (!opts.isAdmin) {
    if (evaluation.hardBlock) {
      return respond_(ctx, false, 'BLOCKED',
        'You cannot claim this slot: ' + flagMessages_(evaluation, [STATUS.CONFLICT_BUSY]), { evaluation: evaluation });
    }
    if (isExempt) {
      return respond_(ctx, false, 'BLOCKED',
        'You cannot claim this slot: ' + (flagMessages_(evaluation, [exemptCode]) || 'You have an active coverage exemption on this date.'),
        { evaluation: evaluation });
    }
    if (evaluation.dutyBlock) {
      return respond_(ctx, false, 'BLOCKED',
        'You cannot claim this slot: ' + flagMessages_(evaluation, [STATUS.CONFLICT_DUTY]), { evaluation: evaluation });
    }
  }

  // For administrators, if hardBlock (double-book) or active exemption is present and neither override nor acknowledgeWarnings is set
  if (opts.isAdmin && (evaluation.hardBlock || isExempt) && !opts.override && !opts.acknowledgeWarnings) {
    return respond_(ctx, false, 'NEEDS_CONFIRMATION',
      (evaluation.hardBlock ? 'DOUBLE-BOOK WARNING: ' : 'EXEMPTION OVERRIDE WARNING: ') +
        flagMessages_(evaluation, [STATUS.CONFLICT_BUSY, exemptCode]),
      { evaluation: evaluation, isDoubleBooked: evaluation.hardBlock });
  }

  const activeWarningCodes = opts.isAdmin
    ? [STATUS.CONFLICT_BUSY, exemptCode, STATUS.CONFLICT_DUTY, ...WARNING_CODES]
    : WARNING_CODES;
  const hasActiveWarning = evaluation.flags.some(f => activeWarningCodes.indexOf(f.code) !== -1);

  if (hasActiveWarning && !opts.acknowledgeWarnings) {
    const promptPrefix = !opts.isAdmin
      ? ('Please confirm before claiming ' + periodLabel_(slot.period) + ' (' + slot.absentTeacher + '): ')
      : (evaluation.hardBlock ? 'DOUBLE-BOOK WARNING: ' : 'Please confirm: ');
    return respond_(ctx, false, 'NEEDS_CONFIRMATION',
      promptPrefix + flagMessages_(evaluation, activeWarningCodes),
      { evaluation: evaluation, isDoubleBooked: evaluation.hardBlock });
  }

  // 1. Atomic append of the CLAIM event (tags admin assignment provenance when opts.isAssignment is true).
  const claimLoc = opts.isAssignment
    ? cleanText_(slot.location + ' [ASSIGN_BY:' + (opts.actor || ctx.user) + '|' + actorName_(ctx, opts.actor || ctx.user) + ']', 180)
    : slot.location;
  appendEvent_(ctx, [new Date(), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, claimLoc, ACTIONS.CLAIM, email, name]);
  if (opts.override || evaluation.hardBlock) {
    console.log('Admin override by ' + opts.actor + ' for ' + email + ' on ' + slot.offerId);
  }

  // 2. Force recalculation and 3. read back the first-write-wins result.
  refreshSlots_(ctx);
  const verified = ctx.slots.find(s => s.offerId === slot.offerId);

  if (verified && !verified.isOpen && verified.coveringEmail === email) {
    sendCoverageConfirmationEmail_(email, name, verified, opts.actor !== email ? opts.actor : '');
    let msg;
    if (!opts.isAdmin) {
      msg = "You're confirmed to cover " + periodLabel_(verified.period) + ' for ' + verified.absentTeacher +
        ' (' + verified.location + ') on ' + verified.dateStr + '.';
    } else if (evaluation.hardBlock) {
      msg = 'Assigned (DOUBLE-BOOKED OVERRIDE): ' + name + ' to cover ' + periodLabel_(verified.period) +
        ' (' + verified.absentTeacher + ' — ' + verified.location + ') on ' + verified.dateStr + '.';
    } else {
      msg = 'Assigned ' + name + ' to cover ' + periodLabel_(verified.period) + ' (' + verified.absentTeacher + ').';
    }
    return respond_(ctx, true, 'CLAIMED', msg, { evaluation: evaluation, isDoubleBooked: evaluation.hardBlock });
  }
  if (!verified) {
    return respond_(ctx, false, 'EXPIRED', 'This request was cancelled or released while the claim was being made.');
  }
  if (verified.isOpen) {
    return respond_(ctx, false, 'UNVERIFIED', 'The claim was recorded but could not be verified yet. Refresh in a moment.');
  }
  return respond_(ctx, false, 'CONFLICT',
    'Already taken: ' + (verified.coveringName || 'another teacher') + ' claimed this slot just before ' + (who === 'You' ? 'you' : name) + '.');
}

/**
 * Admin helper: returns candidate list for assignment or swap modal, ranked by schedule readiness + RL affinity score.
 * Supports both open slots and already-covered slots (for Modify / Swap).
 */
function getAssignmentCandidates(offerId) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.ASSIGN_COVERAGE, ctx);
  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot) throw new Error('This coverage request is no longer active.');

  const isSwap = !slot.isOpen;
  const evalSlot = isSwap ? Object.assign({}, slot, { isOpen: true, coveringEmail: '', coveringName: '' }) : slot;
  const evalCtx = isSwap
    ? Object.assign({}, ctx, { slots: ctx.slots.map(s => (s.offerId === slot.offerId ? evalSlot : s)) })
    : ctx;

  const exemptCode = STATUS.EXEMPT || 'STATUS_EXEMPT';
  const severity = {};
  severity[STATUS.AVAILABLE] = 0;
  severity[STATUS.WARN_2_CLASSES] = 1;
  severity[STATUS.WARNING_LUNCH] = 2;
  severity[STATUS.WARN_3_CLASSES] = 3;
  severity[STATUS.CONFLICT_DUTY] = 4;
  severity[exemptCode] = 5;
  severity[STATUS.CONFLICT_BUSY] = 6;
  const kindRank = { PREP: 0, FREE: 1, DUTY_OFFICE: 2 };

  const candidates = ctx.roster.list.map(t => {
    const ev = evaluateTeacherForSlot_(evalCtx, t.email, evalSlot);
    const rl = scoreCandidateBandit_(evalCtx, t.email, ev, evalSlot);
    const isCurrentCoverer = isSwap && t.email === slot.coveringEmail;
    return {
      email: t.email,
      name: t.name,
      department: t.department,
      isCurrentCoverer: isCurrentCoverer,
      evaluation: ev,
      rl: rl,
      _sort: [
        severity[ev.code] !== undefined ? severity[ev.code] : 5,
        (!ev.isSub && ev.pacing && ev.pacing.createsLongStreak) ? 1 : 0,
        kindRank[ev.scheduleKind] !== undefined ? kindRank[ev.scheduleKind] : 3,
        ev.projectedCount,
        -rl.rlScore
      ]
    };
  }).sort((a, b) => {
    const aSev = a._sort[0], bSev = b._sort[0];
    if (aSev !== bSev) return aSev - bSev;
    if (aSev === 0 && !!a.evaluation.isSub !== !!b.evaluation.isSub) {
      return a.evaluation.isSub ? -1 : 1;
    }
    for (let i = 1; i < a._sort.length; i++) if (a._sort[i] !== b._sort[i]) return a._sort[i] - b._sort[i];
    return a.name.localeCompare(b.name);
  });
  candidates.forEach(c => delete c._sort);

  const eligibleTop = candidates
    .filter(c => !c.evaluation.hardBlock && !c.evaluation.dutyBlock && !c.evaluation.isExempt &&
      c.evaluation.code !== exemptCode && !c.isCurrentCoverer);
  if (isSwap && typeof evaluateSlotOptimality_ === 'function') {
    const adv = evaluateSlotOptimality_(ctx, slot);
    if (adv && adv.recommendedEmail) {
      const advIdx = eligibleTop.findIndex(c => c.email.toLowerCase() === adv.recommendedEmail.toLowerCase());
      if (advIdx > 0) {
        const picked = eligibleTop.splice(advIdx, 1)[0];
        eligibleTop.unshift(picked);
      }
    }
  }
  const topRecommended = eligibleTop.slice(0, 3);


  return {
    slot: {
      offerId: slot.offerId,
      dateStr: slot.dateStr,
      period: slot.period,
      periodLabel: periodLabel_(slot.period),
      absentTeacher: slot.absentTeacher,
      location: slot.location,
      isOpen: slot.isOpen,
      coveringEmail: slot.coveringEmail || '',
      coveringName: slot.coveringName || ''
    },
    isSwap: isSwap,
    currentCoveringEmail: slot.coveringEmail || '',
    currentCoveringName: slot.coveringName || '',
    topRecommended: topRecommended,
    candidates: candidates
  };
}

function updateCoverageSlotDetails(offerId, newLocation, newCoverageNote) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.ASSIGN_COVERAGE, ctx);
  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot) return respond_(ctx, false, 'EXPIRED', 'This coverage slot is no longer active.');
  const cleanLoc = newLocation !== undefined && newLocation !== null ? cleanText_(newLocation, 120) : slot.location;
  if (!cleanLoc) return respond_(ctx, false, 'INVALID', 'Please provide a valid Course / Room location.');
  const cleanNote = newCoverageNote !== undefined && newCoverageNote !== null ? cleanText_(newCoverageNote, 300) : (slot.coverageNote || '');
  const actor = actorName_(ctx, admin);
  const baseMs = Date.now();
  if (cleanLoc === slot.location) {
    appendEvent_(ctx, [new Date(baseMs), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, cleanNote, ACTIONS.SLOT_NOTE, admin, actor]);
    refreshSlots_(ctx);
    return respond_(ctx, true, 'UPDATED', 'Updated coverage note for ' + slot.absentTeacher + ' (' + periodLabel_(slot.period) + ').', { offerId: slot.offerId });
  }
  const newOfferId = buildOfferId_(slot.dateStr, slot.period, slot.absentTeacher);
  const rows = [
    [new Date(baseMs), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, slot.location, ACTIONS.RELEASE, admin, actor],
    [new Date(baseMs + 1), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, cleanLoc, ACTIONS.OPEN, admin, actor]
  ];
  if (!slot.isOpen && slot.coveringEmail) {
    rows.push([new Date(baseMs + 2), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, cleanLoc, ACTIONS.CLAIM, slot.coveringEmail, slot.coveringName || slot.coveringEmail]);
    const pendingReq = ctx.pendingReleases && ctx.pendingReleases[slot.offerId];
    if (pendingReq) {
      rows.push([new Date(baseMs + 3), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, pendingReq.reason, ACTIONS.REQUEST_RELEASE, pendingReq.requesterEmail, pendingReq.requesterName]);
    }
  }
  if (cleanNote) {
    rows.push([new Date(baseMs + 4), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, cleanNote, ACTIONS.SLOT_NOTE, admin, actor]);
  }
  appendEventsBatch_(ctx, rows);
  refreshSlots_(ctx);
  return respond_(ctx, true, 'UPDATED', 'Updated coverage details for ' + slot.absentTeacher + ' (' + periodLabel_(slot.period) + ').', { newOfferId: newOfferId });
}
