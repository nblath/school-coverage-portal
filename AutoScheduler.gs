/**
 * School Coverage Portal — Global RL Auto-Scheduler (`AutoScheduler.gs`)
 *
 * Previews an optimal multi-slot plan and commits approved plans as a single batch of
 * appended CLAIM events, verified after one flush (RULE 1 / RULE 2).
 */

// ============================================================================
// Global RL Auto-Scheduler ("Find Coverage for All" Optimal Assignment Solver)
// ============================================================================

/**
 * Generates an optimal multi-slot coverage plan across all open slots on `dateStr` (or subset `offerIds`).
 * Uses Minimum Remaining Values (MRV) ordering + Contextual Bandit scoring with dynamic simulated state
 * so subsequent slots see each teacher's updated daily coverage count and consecutive back-to-back streak!
 */
function autoScheduleCoveragePlan(dateStr, offerIds) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.ASSIGN_COVERAGE, ctx);

  const day = isValidDateStr_(dateStr) ? String(dateStr) : ctx.today;
  let targetSlots = ctx.slots.filter(s => s.dateStr === day && s.isOpen);

  if (Array.isArray(offerIds) && offerIds.length > 0) {
    const idSet = new Set(offerIds.map(String));
    targetSlots = targetSlots.filter(s => idSet.has(s.offerId));
  }

  if (targetSlots.length === 0) {
    return {
      ok: true,
      dateStr: day,
      totalSlots: 0,
      totalOpen: 0,
      assignedCount: 0,
      proposedCount: 0,
      unassignedCount: 0,
      avgRlScore: 0,
      teachersUsed: 0,
      assignments: [],
      plan: [],
      summary: 'No open coverage needs to schedule on ' + day + '.'
    };
  }

  // Clone slots into simulated context so each tentative assignment updates pacing & daily load
  const simSlots = ctx.slots.map(s => Object.assign({}, s));
  const simCtx = Object.assign({}, ctx, { slots: simSlots });
  buildRecommenderProfile_(simCtx);

  // Order open slots by Most Constrained First (MRV)
  const slotPools = targetSlots.map(slot => {
    const cleanCandidates = simCtx.roster.list.filter(t => {
      const ev = evaluateTeacherForSlot_(simCtx, t.email, slot);
      return !ev.hardBlock && !ev.dutyBlock && !ev.isExempt && getEvalAutoScheduleRule_(ev) !== 'EXCLUDE';
    });
    return { slot: slot, cleanCount: cleanCandidates.length };
  }).sort((a, b) => a.cleanCount - b.cleanCount || compareSlots_(a.slot, b.slot));

  const rawAssignments = [];
  const subMax = typeof getSubMaxClasses_ === 'function' ? getSubMaxClasses_() : 7;

  slotPools.forEach(item => {
    const slot = item.slot;
    const simSlot = simSlots.find(s => s.offerId === slot.offerId);

    const allEvaluated = simCtx.roster.list.map(t => {
      const ev = evaluateTeacherForSlot_(simCtx, t.email, simSlot);
      const rl = scoreCandidateBandit_(simCtx, t.email, ev, simSlot);
      return { teacher: t, evaluation: ev, rl: rl };
    }).sort((a, b) => sortAutoCandidates_(a, b, subMax));

    // Never auto-pick double-booked, exempt, or EXCLUDE-rule teachers
    const candidates = allEvaluated.filter(c =>
      !c.evaluation.hardBlock && !c.evaluation.isExempt && getEvalAutoScheduleRule_(c.evaluation) !== 'EXCLUDE'
    );

    const allCandidates = allEvaluated.map(toAutoCandidateSummary_);
    const chosen = candidates[0] || null;
    const alternatives = candidates.map(toAutoCandidateSummary_);

    if (chosen) {
      simSlot.isOpen = false;
      simSlot.coveringEmail = chosen.teacher.email;
      simSlot.coveringName = chosen.teacher.name;

      const recObj = buildAutoRecObj_(chosen.teacher, chosen.evaluation, chosen.rl);
      rawAssignments.push({
        offerId: slot.offerId,
        dateStr: slot.dateStr,
        period: slot.period,
        periodLabel: periodLabel_(slot.period),
        absentTeacher: slot.absentTeacher,
        location: slot.location,
        status: 'ASSIGNED',
        assignedTeacher: recObj,
        recommended: recObj,
        rlScore: chosen.rl.rlScore,
        matchBadge: chosen.rl.matchBadge,
        reasons: chosen.rl.reasons,
        pacing: chosen.rl.pacing,
        warnings: chosen.evaluation.flags.map(f => f.message),
        dutyOverride: chosen.evaluation.dutyBlock,
        alternatives: alternatives,
        allCandidates: allCandidates,
        selected: true
      });
    } else {
      rawAssignments.push({
        offerId: slot.offerId,
        dateStr: slot.dateStr,
        period: slot.period,
        periodLabel: periodLabel_(slot.period),
        absentTeacher: slot.absentTeacher,
        location: slot.location,
        status: 'NO_CANDIDATE',
        assignedTeacher: null,
        recommended: null,
        rlScore: 0,
        matchBadge: 'NO CANDIDATE',
        reasons: ['No teachers available without a hard class/absence conflict, exclusion rule, or active exemption.'],
        pacing: null,
        warnings: ['All non-exempt staff are teaching, excluded, or already covering during this period.'],
        dutyOverride: false,
        alternatives: [],
        allCandidates: allCandidates,
        selected: false
      });
    }
  });

  // 2-Opt Pairwise Swap Pass across assigned slots on day
  runTwoOptSwapPass_(simCtx, simSlots, rawAssignments);

  // Sort assignments back into chronological bell-schedule order for clean UI display
  const assignments = rawAssignments.sort((a, b) => periodRank_(a.period) - periodRank_(b.period) || a.absentTeacher.localeCompare(b.absentTeacher));
  const assigned = assignments.filter(a => a.status === 'ASSIGNED');
  const avgScore = assigned.length
    ? Math.round(assigned.reduce((sum, a) => sum + a.rlScore, 0) / assigned.length)
    : 0;
  const uniqueTeachers = new Set(assigned.map(a => a.assignedTeacher.email)).size;

  return {
    ok: true,
    dateStr: day,
    totalSlots: targetSlots.length,
    totalOpen: targetSlots.length,
    assignedCount: assigned.length,
    proposedCount: assigned.length,
    unassignedCount: targetSlots.length - assigned.length,
    avgRlScore: avgScore,
    teachersUsed: uniqueTeachers,
    assignments: assignments,
    plan: assignments,
    summary: 'Optimal RL plan ready: ' + assigned.length + ' of ' + targetSlots.length +
      ' open slots matched across ' + uniqueTeachers + ' staff member(s) (Avg Affinity: ' + avgScore + '%).'
  };
}

/**
 * Admin Action: Commits an approved auto-schedule plan in a single atomic batch.
 * Re-evaluates each assignment server-side against a simulated context (accumulating batch),
 * appends CLAIM events to Event_Log, flushes once, verifies against Materialized_View, and sends/queues confirmation emails.
 */
function applyAutoSchedulePlan(assignments, options) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.ASSIGN_COVERAGE, ctx);

  if (!Array.isArray(assignments) || assignments.length === 0) {
    return respond_(ctx, false, 'INVALID', 'No assignments selected to apply.');
  }
  if (assignments.length > 50) {
    throw new Error('Cannot apply more than 50 auto-schedule assignments in a single batch.');
  }

  const opts = options || {};
  const simSlots = ctx.slots.map(s => Object.assign({}, s));
  const simCtx = Object.assign({}, ctx, { slots: simSlots });

  const now = new Date();
  const pendingClaims = [], claimEvents = [], results = [];

  assignments.forEach(item => {
    if (!item || typeof item !== 'object') return;
    const offerId = String(item.offerId || '');
    const slot = ctx.slots.find(s => s.offerId === offerId);
    const simSlot = simSlots.find(s => s.offerId === offerId);
    if (!slot || !slot.isOpen || !simSlot || !simSlot.isOpen) {
      results.push({ offerId: offerId, ok: false, error: 'Slot is no longer open' });
      return;
    }
    const email = String(item.teacherEmail || (item.assignedTeacher && item.assignedTeacher.email) || '').trim().toLowerCase();
    const teacher = ctx.roster.byEmail[email];
    if (!teacher) {
      results.push({ offerId: offerId, ok: false, error: 'Teacher not found in Master_Schedule' });
      return;
    }

    const ev = evaluateTeacherForSlot_(simCtx, teacher.email, simSlot);
    const allowOverride = !!(item.override === true && (opts.acknowledgeWarnings || item.acknowledgeWarnings));
    if ((ev.hardBlock || ev.isExempt || ev.dutyBlock) && !allowOverride) {
      const dutyMsg = (ev.flags.find(f => f.code === STATUS.CONFLICT_DUTY) || {}).message || 'Scheduled for Cafeteria/Hall Duty';
      const reasonMsg = ev.isExempt
        ? ('Teacher is exempt from coverage: ' + (ev.exemption ? ev.exemption.label : 'Exempt'))
        : (ev.hardBlock ? ('Conflict / double-booked: ' + (ev.busyReasons || 'Busy')) : dutyMsg);
      results.push({ offerId: offerId, ok: false, error: reasonMsg });
      return;
    }

    // Update simulated state so subsequent items in the same batch detect double-booking/load
    simSlot.isOpen = false;
    simSlot.coveringEmail = teacher.email;
    simSlot.coveringName = teacher.name;

    const adminName = actorName_(ctx, admin);
    const claimLoc = typeof formatAssignedLocation_ === 'function'
      ? formatAssignedLocation_(slot.location, admin, adminName)
      : (function () {
        const tag = ' [ASSIGN_BY:' + cleanText_(admin, 60) + '|' + cleanText_(adminName, 60) + ']';
        return cleanText_(slot.location, Math.max(10, 180 - tag.length)) + tag;
      })();
    claimEvents.push([now, slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, claimLoc, ACTIONS.CLAIM, teacher.email, teacher.name]);
    pendingClaims.push({ slot: slot, teacher: teacher });
  });

  if (pendingClaims.length === 0) {
    const errSummary = results.map(r => r.error).filter(Boolean).join('; ') || 'No valid assignments could be applied.';
    return respond_(ctx, false, 'BLOCKED', 'Auto-Schedule blocked: ' + errSummary, {
      successCount: 0,
      failedCount: results.length,
      totalRequested: assignments.length,
      results: results
    });
  }

  if (claimEvents.length) appendEventsBatch_(ctx, claimEvents);
  refreshSlots_(ctx);

  let successCount = 0;
  pendingClaims.forEach(claim => {
    const verified = ctx.slots.find(s => s.offerId === claim.slot.offerId);
    if (verified && !verified.isOpen && verified.coveringEmail === claim.teacher.email) {
      successCount++;
      const sendConfirmFn = (typeof globalThis !== 'undefined' && typeof globalThis.queueOrSendCoverageConfirmationEmail_ === 'function')
        ? globalThis.queueOrSendCoverageConfirmationEmail_
        : sendCoverageConfirmationEmail_;
      sendConfirmFn(claim.teacher.email, claim.teacher.name, verified, admin);
      results.push({ offerId: claim.slot.offerId, ok: true, teacherName: claim.teacher.name });
    } else {
      results.push({ offerId: claim.slot.offerId, ok: false, error: 'Claim lost race or could not be verified' });
    }
  });

  const failedResults = results.filter(r => !r.ok);
  const failedCount = failedResults.length;
  const status = successCount > 0 ? (failedCount > 0 ? 'PLAN_PARTIAL' : 'PLAN_APPLIED') : 'CONFLICT';
  let msg = 'Auto-Schedule applied: ' + successCount + ' of ' + assignments.length + ' coverage slot(s) assigned and confirmed.';
  if (failedCount > 0) {
    const errList = failedResults.map(r => r.error).filter(Boolean).slice(0, 3).join('; ');
    msg += ' (' + failedCount + ' skipped: ' + (errList || 'Conflict') + ')';
  }
  return respond_(ctx, successCount > 0, status, msg,
    { successCount: successCount, failedCount: failedCount, totalRequested: assignments.length, results: results });
}

/**
 * Evaluates whether a currently covered slot has non-optimal coverage and finds
 * cleaner / higher-affinity alternatives on the roster.
 */
function evaluateSlotOptimality_(ctx, slot, excludeEmailsSet) {
  if (!slot || slot.isOpen || !slot.coveringEmail) return null;
  if (!ctx._rlProfile) ctx._rlProfile = buildRecommenderProfile_(ctx);
  const openSimSlot = Object.assign({}, slot, { isOpen: true, coveringEmail: 'OPEN', coveringName: 'Unassigned' });
  const simSlots = ctx.slots.map(s => s.offerId === slot.offerId ? openSimSlot : s);
  const simCtx = Object.assign({}, ctx, { slots: simSlots, _rlProfile: ctx._rlProfile });
  const currEval = evaluateTeacherForSlot_(simCtx, slot.coveringEmail, openSimSlot);
  const currRl = scoreCandidateBandit_(simCtx, slot.coveringEmail, currEval, openSimSlot);
  const currIsSub = !!currEval.isSub;
  const subMax = typeof getSubMaxClasses_ === 'function' ? getSubMaxClasses_() : 7;

  let bestAlt = null;
  const covEmail = String(slot.coveringEmail).toLowerCase();
  const rosterList = (simCtx.roster && simCtx.roster.list) ? simCtx.roster.list : [];
  const currRule = getEvalAutoScheduleRule_(currEval);
  const allowLunchAlt = currEval.scheduleKind === 'LUNCH' || currRule === 'AVOID' || currEval.hardBlock || currEval.dutyBlock || currEval.isExempt;

  for (let i = 0; i < rosterList.length; i++) {
    const t = rosterList[i];
    const emLow = t.email.toLowerCase();
    if (emLow === covEmail || (excludeEmailsSet && excludeEmailsSet[emLow])) continue;
    const altEval = evaluateTeacherForSlot_(simCtx, t.email, openSimSlot);
    const altRule = getEvalAutoScheduleRule_(altEval);
    if (altEval.hardBlock || altEval.dutyBlock || altEval.isExempt || altRule === 'EXCLUDE') continue;
    if ((altEval.scheduleKind === 'LUNCH' || altRule === 'AVOID') && !allowLunchAlt) continue;
    const isGoodSub = altEval.isSub && altEval.projectedCount <= subMax && !(altEval.pacing && altEval.pacing.streakWithSlot >= 6);
    const isGoodTeacher = !altEval.isSub && altEval.projectedCount === 1 && !(altEval.pacing && altEval.pacing.createsLongStreak);
    if (!isGoodSub && !isGoodTeacher) continue;

    const altRl = scoreCandidateBandit_(simCtx, t.email, altEval, openSimSlot);
    const cand = { teacher: t, eval: altEval, rl: altRl };
    if (isBetterOptimalityAlt_(cand, bestAlt)) {
      bestAlt = cand;
    }
  }

  if (!bestAlt) return null;

  const issues = [];
  const currLostPrep = !currIsSub && (currEval.scheduleKind === 'PREP' || currEval.scheduleKind === 'FREE') && !!(currEval.pacing && currEval.pacing.losesLastPrep);
  const bestIsAvoid = bestAlt.eval.scheduleKind === 'LUNCH' || getEvalAutoScheduleRule_(bestAlt.eval) === 'AVOID';
  if (currEval.hardBlock) issues.push('Current teacher is double-booked (' + (currEval.scheduleValue || 'teaching/covering') + ')');
  if (currEval.isExempt) issues.push('Current teacher has an active coverage exemption');
  if (currIsSub && currEval.projectedCount > subMax) issues.push('Current substitute is covering ' + currEval.projectedCount + ' periods today (exceeds substitute max of ' + subMax + ')');
  if (!currIsSub && currEval.projectedCount >= 3) issues.push('Current teacher is covering ' + currEval.projectedCount + ' classes today');
  if (currEval.pacing && currEval.pacing.streakWithSlot >= 5) issues.push('Creates a ' + currEval.pacing.streakWithSlot + '-period back-to-back marathon (' + currEval.pacing.streakRangeLabel + ') without a break');
  if (currEval.dutyBlock) issues.push('Current teacher is pulled from Cafeteria/Hall Duty');
  if (!bestIsAvoid && currEval.scheduleKind === 'LUNCH') issues.push("Covers during current teacher's scheduled Lunch");
  else if (!bestIsAvoid && currRule === 'AVOID') issues.push('Scheduled for ' + (currEval.scheduleValue || 'restricted period') + ' (Avoid auto-schedule)');
  if (!currIsSub && currEval.projectedCount === 2) issues.push('Current teacher is covering a 2nd class today');
  if (!currIsSub && currEval.pacing && currEval.pacing.streakWithSlot === 4) issues.push('Creates a 4-period back-to-back streak (' + currEval.pacing.streakRangeLabel + ') without a break');
  if (currLostPrep) issues.push("Uses current teacher's only Prep period today");
  const subAvailableForTeacher = !currIsSub && bestAlt.eval.isSub && !bestIsAvoid;
  if (subAvailableForTeacher) {
    const teacherBreakLabel = currEval.scheduleKind === 'LUNCH' ? 'Lunch' : (currEval.scheduleKind === 'PREP' ? 'Prep period' : 'schedule');
    issues.push('Building substitute ' + bestAlt.teacher.name + ' is unassigned this period — swap to preserve ' + (slot.coveringName || 'teacher') + "'s " + teacherBreakLabel);
  }

  const scoreDelta = bestAlt.rl.rlScore - currRl.rlScore;
  const lunchFixable = (currEval.scheduleKind === 'LUNCH' || currRule === 'AVOID') && !bestIsAvoid;

  let severity = null;
  if (currEval.hardBlock || currEval.isExempt || (currIsSub ? currEval.projectedCount > subMax : currEval.projectedCount >= 3) || (currEval.pacing && currEval.pacing.streakWithSlot >= 5)) {
    severity = 'HIGH';
  } else if (subAvailableForTeacher || ((currEval.dutyBlock || lunchFixable || (!currIsSub && currEval.projectedCount === 2) || (!currIsSub && currEval.pacing && currEval.pacing.streakWithSlot === 4) || currLostPrep) && scoreDelta >= 8)) {
    severity = 'MEDIUM';
  } else if (scoreDelta >= 18) {
    severity = 'LOW';
  } else {
    return null;
  }

  if (severity === 'LOW' && issues.length === 0) {
    issues.push('Stronger department/pacing match available (+' + scoreDelta + '% RL affinity)');
  }

  return {
    offerId: slot.offerId,
    severity: severity,
    severityRank: severity === 'HIGH' ? 3 : (severity === 'MEDIUM' ? 2 : 1),
    isSubSwap: !!subAvailableForTeacher,
    currentEmail: slot.coveringEmail,
    currentName: slot.coveringName,
    currentScore: currRl.rlScore,
    recommendedEmail: bestAlt.teacher.email,
    recommendedName: bestAlt.teacher.name,
    recommendedDept: bestAlt.teacher.department,
    recommendedScore: bestAlt.rl.rlScore,
    scoreDelta: scoreDelta,
    issues: issues,
    whyBetter: bestAlt.rl.reasons.slice(0, 3),
    summary: subAvailableForTeacher
      ? ('Building substitute ' + bestAlt.teacher.name + ' is unassigned this period — swap to free up ' + (slot.coveringName || 'teacher') + '.')
      : (issues[0] + ' — ' + bestAlt.teacher.name + ' is available (' + (bestAlt.eval.scheduleValue || 'Prep') + ', ' + bestAlt.rl.rlScore + '% vs ' + currRl.rlScore + '%).')
  };
}

/**
 * Public Admin Endpoint: Silences an optimization advisory for a coverage slot.
 */
function silenceOptimizationAdvisory(offerId, reason) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.ASSIGN_COVERAGE, ctx);

  const slot = ctx.slots.find(s => s.offerId === String(offerId || ''));
  if (!slot) {
    return respond_(ctx, false, 'NOT_FOUND', 'Coverage slot not found.');
  }

  const cleanReason = cleanText_(reason, 180) || 'Dismissed by administrator';
  appendEvent_(ctx, [new Date(), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, cleanReason, ACTIONS.SILENCE_ADVISORY, admin, actorName_(ctx, admin)]);
  refreshSlots_(ctx);

  return respond_(ctx, true, 'SILENCED', 'Optimization advisory silenced for ' + periodLabel_(slot.period) + '.');
}

