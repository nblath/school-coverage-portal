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
      return !ev.hardBlock && !ev.dutyBlock && !ev.isExempt;
    });
    return { slot: slot, cleanCount: cleanCandidates.length };
  }).sort((a, b) => a.cleanCount - b.cleanCount || compareSlots_(a.slot, b.slot));

  const rawAssignments = [];
  const subMax = typeof getSubMaxClasses_ === 'function' ? getSubMaxClasses_() : 7;

  const sortEvaluated = (a, b) => {
    const aHard = a.evaluation.hardBlock ? 1 : 0;
    const bHard = b.evaluation.hardBlock ? 1 : 0;
    if (aHard !== bHard) return aHard - bHard;
    const aEx = a.evaluation.isExempt ? 1 : 0;
    const bEx = b.evaluation.isExempt ? 1 : 0;
    if (aEx !== bEx) return aEx - bEx;
    const aDuty = a.evaluation.dutyBlock ? 1 : 0;
    const bDuty = b.evaluation.dutyBlock ? 1 : 0;
    if (aDuty !== bDuty) return aDuty - bDuty;
    const aLunch = a.evaluation.scheduleKind === 'LUNCH' ? 1 : 0;
    const bLunch = b.evaluation.scheduleKind === 'LUNCH' ? 1 : 0;
    if (aLunch !== bLunch) return aLunch - bLunch;
    const aSub = (a.evaluation.isSub && a.evaluation.projectedCount <= subMax && !(a.rl.pacing && a.rl.pacing.streakWithSlot >= 6)) ? 1 : 0;
    const bSub = (b.evaluation.isSub && b.evaluation.projectedCount <= subMax && !(b.rl.pacing && b.rl.pacing.streakWithSlot >= 6)) ? 1 : 0;
    if (aSub !== bSub) return bSub - aSub;
    if (a.evaluation.projectedCount !== b.evaluation.projectedCount) {
      return a.evaluation.projectedCount - b.evaluation.projectedCount;
    }
    const aLong = (a.rl.pacing && a.rl.pacing.createsLongStreak) ? 1 : 0;
    const bLong = (b.rl.pacing && b.rl.pacing.createsLongStreak) ? 1 : 0;
    if (aLong !== bLong) return aLong - bLong;
    return (b.rl.rlScore - a.rl.rlScore) || a.teacher.name.localeCompare(b.teacher.name);
  };

  slotPools.forEach(item => {
    const slot = item.slot;
    const simSlot = simSlots.find(s => s.offerId === slot.offerId);

    const allEvaluated = simCtx.roster.list.map(t => {
      const ev = evaluateTeacherForSlot_(simCtx, t.email, simSlot);
      const rl = scoreCandidateBandit_(simCtx, t.email, ev, simSlot);
      return { teacher: t, evaluation: ev, rl: rl };
    }).sort(sortEvaluated);

    // Never auto-pick double-booked or exempt teachers
    const candidates = allEvaluated.filter(c => !c.evaluation.hardBlock && !c.evaluation.isExempt);

    const toCandidateSummary = c => ({
      email: c.teacher.email, name: c.teacher.name, department: c.teacher.department,
      role: c.teacher.role || 'TEACHER', isSub: !!c.evaluation.isSub,
      rlScore: c.rl.rlScore, matchBadge: c.rl.matchBadge, reasons: c.rl.reasons, pacing: c.rl.pacing,
      scheduleValue: c.evaluation.scheduleValue || 'Free', scheduleKind: c.evaluation.scheduleKind,
      hardBlock: c.evaluation.hardBlock, dutyBlock: c.evaluation.dutyBlock,
      isExempt: c.evaluation.isExempt, exemption: c.evaluation.exemption || null, periods: c.teacher.periods
    });

    const allCandidates = allEvaluated.map(toCandidateSummary);
    const chosen = candidates[0] || null;
    const alternatives = candidates.map(toCandidateSummary);

    if (chosen) {
      simSlot.isOpen = false;
      simSlot.coveringEmail = chosen.teacher.email;
      simSlot.coveringName = chosen.teacher.name;

      const recObj = {
        email: chosen.teacher.email, name: chosen.teacher.name, department: chosen.teacher.department,
        role: chosen.teacher.role || 'TEACHER', isSub: !!chosen.evaluation.isSub,
        scheduleValue: chosen.evaluation.scheduleValue || 'Free',
        rlScore: chosen.rl.rlScore, matchBadge: chosen.rl.matchBadge, reasons: chosen.rl.reasons, pacing: chosen.rl.pacing
      };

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
        reasons: ['No teachers available without a hard class/absence conflict or active exemption.'],
        pacing: null,
        warnings: ['All non-exempt staff are teaching or already covering during this period.'],
        dutyOverride: false,
        alternatives: [],
        allCandidates: allCandidates,
        selected: false
      });
    }
  });

  // 2-Opt Pairwise Swap Pass across assigned slots on day
  for (let i = 0; i < rawAssignments.length; i++) {
    const aI = rawAssignments[i];
    if (aI.status !== 'ASSIGNED' || !aI.assignedTeacher) continue;
    for (let j = i + 1; j < rawAssignments.length; j++) {
      const aJ = rawAssignments[j];
      if (aJ.status !== 'ASSIGNED' || !aJ.assignedTeacher) continue;
      if (aI.period === aJ.period) continue;
      if (aI.assignedTeacher.email === aJ.assignedTeacher.email) continue;

      const slot_i = simSlots.find(s => s.offerId === aI.offerId);
      const slot_j = simSlots.find(s => s.offerId === aJ.offerId);
      if (!slot_i || !slot_j) continue;

      const tA = simCtx.roster.byEmail[aI.assignedTeacher.email];
      const tB = simCtx.roster.byEmail[aJ.assignedTeacher.email];
      if (!tA || !tB) continue;

      const tACoversJ = simSlots.some(s => s.offerId !== slot_i.offerId && s.offerId !== slot_j.offerId && s.dateStr === slot_j.dateStr && !s.isOpen && s.period === slot_j.period && s.coveringEmail === tA.email);
      const tBCoversI = simSlots.some(s => s.offerId !== slot_i.offerId && s.offerId !== slot_j.offerId && s.dateStr === slot_i.dateStr && !s.isOpen && s.period === slot_i.period && s.coveringEmail === tB.email);
      if (tACoversJ || tBCoversI) continue;

      // Temporarily swap in simSlots
      slot_i.coveringEmail = tB.email;
      slot_i.coveringName = tB.name;
      slot_j.coveringEmail = tA.email;
      slot_j.coveringName = tA.name;

      const evA_swapped = evaluateTeacherForSlot_(simCtx, tA.email, slot_j);
      const evB_swapped = evaluateTeacherForSlot_(simCtx, tB.email, slot_i);

      if (evA_swapped.hardBlock || evA_swapped.isExempt || evA_swapped.dutyBlock ||
          evB_swapped.hardBlock || evB_swapped.isExempt || evB_swapped.dutyBlock) {
        slot_i.coveringEmail = tA.email;
        slot_i.coveringName = tA.name;
        slot_j.coveringEmail = tB.email;
        slot_j.coveringName = tB.name;
        continue;
      }

      const rlA_swapped = scoreCandidateBandit_(simCtx, tA.email, evA_swapped, slot_j);
      const rlB_swapped = scoreCandidateBandit_(simCtx, tB.email, evB_swapped, slot_i);

      const currScoreA = aI.rlScore;
      const currScoreB = aJ.rlScore;
      const currLongA = !!(aI.pacing && aI.pacing.createsLongStreak);
      const currLongB = !!(aJ.pacing && aJ.pacing.createsLongStreak);
      const newLongA = !!(rlA_swapped.pacing && rlA_swapped.pacing.createsLongStreak);
      const newLongB = !!(rlB_swapped.pacing && rlB_swapped.pacing.createsLongStreak);
      const introducesLongStreak = (!currLongA && newLongA) || (!currLongB && newLongB);

      if ((rlA_swapped.rlScore + rlB_swapped.rlScore) > (currScoreA + currScoreB) + 2 && !introducesLongStreak) {
        const applySwapped_ = (item, teacher, ev, rl) => {
          const recObj = {
            email: teacher.email, name: teacher.name, department: teacher.department,
            scheduleValue: ev.scheduleValue || 'Free', rlScore: rl.rlScore,
            matchBadge: rl.matchBadge, reasons: rl.reasons, pacing: rl.pacing
          };
          item.assignedTeacher = recObj;
          item.recommended = recObj;
          item.rlScore = rl.rlScore;
          item.matchBadge = rl.matchBadge;
          item.reasons = rl.reasons;
          item.pacing = rl.pacing;
          item.warnings = ev.flags.map(f => f.message);
          item.dutyOverride = ev.dutyBlock;
        };
        applySwapped_(rawAssignments[i], tB, evB_swapped, rlB_swapped);
        applySwapped_(rawAssignments[j], tA, evA_swapped, rlA_swapped);
      } else {
        slot_i.coveringEmail = tA.email;
        slot_i.coveringName = tA.name;
        slot_j.coveringEmail = tB.email;
        slot_j.coveringName = tB.name;
      }
    }
  }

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
    const allowHardOrExemptOverride = !!(item.override === true && (opts.acknowledgeWarnings || item.acknowledgeWarnings));
    if ((ev.hardBlock || ev.isExempt) && !allowHardOrExemptOverride) {
      const reasonMsg = ev.isExempt
        ? ('Teacher is exempt from coverage: ' + (ev.exemption ? ev.exemption.label : 'Exempt'))
        : ('Conflict / double-booked: ' + (ev.busyReasons || 'Busy'));
      results.push({ offerId: offerId, ok: false, error: reasonMsg });
      return;
    }

    // Update simulated state so subsequent items in the same batch detect double-booking/load
    simSlot.isOpen = false;
    simSlot.coveringEmail = teacher.email;
    simSlot.coveringName = teacher.name;

    const claimLoc = cleanText_(slot.location + ' [ASSIGN_BY:' + admin + '|' + actorName_(ctx, admin) + ']', 180);
    claimEvents.push([now, slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, claimLoc, ACTIONS.CLAIM, teacher.email, teacher.name]);
    pendingClaims.push({ slot: slot, teacher: teacher });
  });

  if (pendingClaims.length === 0) {
    const errSummary = results.map(r => r.error).filter(Boolean).join('; ') || 'No valid assignments could be applied.';
    return respond_(ctx, false, 'BLOCKED', 'Auto-Schedule blocked: ' + errSummary, {
      successCount: 0,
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

  return respond_(ctx, successCount > 0, successCount > 0 ? 'PLAN_APPLIED' : 'CONFLICT',
    'Auto-Schedule applied: ' + successCount + ' of ' + assignments.length + ' coverage slot(s) assigned and confirmed.',
    { successCount: successCount, totalRequested: assignments.length, results: results });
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
  const allowLunchAlt = currEval.scheduleKind === 'LUNCH' || currEval.hardBlock || currEval.dutyBlock || currEval.isExempt;

  for (let i = 0; i < rosterList.length; i++) {
    const t = rosterList[i];
    const emLow = t.email.toLowerCase();
    if (emLow === covEmail || (excludeEmailsSet && excludeEmailsSet[emLow])) continue;
    const altEval = evaluateTeacherForSlot_(simCtx, t.email, openSimSlot);
    if (altEval.hardBlock || altEval.dutyBlock || altEval.isExempt || (altEval.scheduleKind === 'LUNCH' && !allowLunchAlt)) continue;
    const isGoodSub = altEval.isSub && altEval.projectedCount <= subMax && !(altEval.pacing && altEval.pacing.streakWithSlot >= 6);
    const isGoodTeacher = !altEval.isSub && altEval.projectedCount === 1 && !(altEval.pacing && altEval.pacing.createsLongStreak);
    if (!isGoodSub && !isGoodTeacher) continue;

    const altRl = scoreCandidateBandit_(simCtx, t.email, altEval, openSimSlot);
    const sameTier = !!altEval.isSub === (bestAlt ? !!bestAlt.eval.isSub : false);
    const tieBetter = bestAlt && sameTier && altRl.rlScore === bestAlt.rl.rlScore &&
      ((altEval.scheduleKind === 'PREP' && bestAlt.eval.scheduleKind !== 'PREP') ||
       (altEval.scheduleKind === bestAlt.eval.scheduleKind && t.name.localeCompare(bestAlt.teacher.name) < 0));
    if (!bestAlt || (altEval.isSub && !bestAlt.eval.isSub) || (sameTier && (altRl.rlScore > bestAlt.rl.rlScore || tieBetter))) {
      bestAlt = { teacher: t, eval: altEval, rl: altRl };
    }
  }

  if (!bestAlt) return null;

  const issues = [];
  if (currEval.hardBlock) issues.push('Current teacher is double-booked (' + (currEval.scheduleValue || 'teaching/covering') + ')');
  if (currEval.isExempt) issues.push('Current teacher has an active coverage exemption');
  if (currIsSub && currEval.projectedCount > subMax) issues.push('Current substitute is covering ' + currEval.projectedCount + ' periods today (exceeds substitute max of ' + subMax + ')');
  if (!currIsSub && currEval.projectedCount >= 3) issues.push('Current teacher is covering ' + currEval.projectedCount + ' classes today');
  if (currEval.pacing && currEval.pacing.streakWithSlot >= 5) issues.push('Creates a ' + currEval.pacing.streakWithSlot + '-period back-to-back marathon (' + currEval.pacing.streakRangeLabel + ') without a break');
  if (currEval.dutyBlock) issues.push('Current teacher is pulled from Cafeteria/Hall Duty');
  if (bestAlt.eval.scheduleKind !== 'LUNCH' && currEval.scheduleKind === 'LUNCH') issues.push("Covers during current teacher's scheduled Lunch");
  if (!currIsSub && currEval.projectedCount === 2) issues.push('Current teacher is covering a 2nd class today');
  if (!currIsSub && currEval.pacing && currEval.pacing.streakWithSlot === 4) issues.push('Creates a 4-period back-to-back streak (' + currEval.pacing.streakRangeLabel + ') without a break');
  if (!currIsSub && currEval.pacing && currEval.pacing.losesLastPrep) issues.push("Uses current teacher's only Prep period today");
  const subAvailableForTeacher = !currIsSub && bestAlt.eval.isSub && bestAlt.eval.scheduleKind !== 'LUNCH';
  if (subAvailableForTeacher) {
    const teacherBreakLabel = currEval.scheduleKind === 'LUNCH' ? 'Lunch' : (currEval.scheduleKind === 'PREP' ? 'Prep period' : 'schedule');
    issues.push('Building substitute ' + bestAlt.teacher.name + ' is unassigned this period — swap to preserve ' + (slot.coveringName || 'teacher') + "'s " + teacherBreakLabel);
  }

  const scoreDelta = bestAlt.rl.rlScore - currRl.rlScore;
  const lunchFixable = currEval.scheduleKind === 'LUNCH' && bestAlt.eval.scheduleKind !== 'LUNCH';

  let severity = null;
  if (currEval.hardBlock || currEval.isExempt || (currIsSub ? currEval.projectedCount > subMax : currEval.projectedCount >= 3) || (currEval.pacing && currEval.pacing.streakWithSlot >= 5)) {
    severity = 'HIGH';
  } else if (subAvailableForTeacher || ((currEval.dutyBlock || lunchFixable || (!currIsSub && currEval.projectedCount === 2) || (!currIsSub && currEval.pacing && (currEval.pacing.streakWithSlot === 4 || currEval.pacing.losesLastPrep))) && scoreDelta >= 8)) {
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

