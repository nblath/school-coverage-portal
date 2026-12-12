/**
 * School Coverage Portal — Auto-Scheduler Helper Functions (`AutoSchedulerHelpers.gs`)
 *
 * Internal helpers extracted from AutoScheduler.gs to keep every module <= 500 lines.
 * Every function ends with `_` so nothing is exposed via google.script.run.
 * Zero load-time cross-file global references (safe under reverse-alphabetical .gs loading).
 */

function getEvalAutoScheduleRule_(ev) {
  if (!ev || !ev.scheduleValue) return '';
  const ch = typeof getCustomScheduleChip_ === 'function' ? getCustomScheduleChip_(ev.scheduleValue) : null;
  return ch && ch.autoSchedule ? String(ch.autoSchedule).toUpperCase() : '';
}

function sortAutoCandidates_(a, b, subMax) {
  const aHard = a.evaluation.hardBlock ? 1 : 0;
  const bHard = b.evaluation.hardBlock ? 1 : 0;
  if (aHard !== bHard) return aHard - bHard;
  const aEx = a.evaluation.isExempt ? 1 : 0;
  const bEx = b.evaluation.isExempt ? 1 : 0;
  if (aEx !== bEx) return aEx - bEx;
  const aRule = getEvalAutoScheduleRule_(a.evaluation);
  const bRule = getEvalAutoScheduleRule_(b.evaluation);
  const aExcl = aRule === 'EXCLUDE' ? 1 : 0;
  const bExcl = bRule === 'EXCLUDE' ? 1 : 0;
  if (aExcl !== bExcl) return aExcl - bExcl;
  const aDuty = a.evaluation.dutyBlock ? 1 : 0;
  const bDuty = b.evaluation.dutyBlock ? 1 : 0;
  if (aDuty !== bDuty) return aDuty - bDuty;
  const aAvoid = (a.evaluation.scheduleKind === 'LUNCH' || aRule === 'AVOID') ? 1 : 0;
  const bAvoid = (b.evaluation.scheduleKind === 'LUNCH' || bRule === 'AVOID') ? 1 : 0;
  if (aAvoid !== bAvoid) return aAvoid - bAvoid;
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
}

function toAutoCandidateSummary_(c) {
  return {
    email: c.teacher.email, name: c.teacher.name, department: c.teacher.department,
    role: c.teacher.role || 'TEACHER', isSub: !!c.evaluation.isSub,
    rlScore: c.rl.rlScore, matchBadge: c.rl.matchBadge, reasons: c.rl.reasons, pacing: c.rl.pacing,
    scheduleValue: c.evaluation.scheduleValue || 'Free', scheduleKind: c.evaluation.scheduleKind,
    hardBlock: c.evaluation.hardBlock, dutyBlock: c.evaluation.dutyBlock,
    isExempt: c.evaluation.isExempt, exemption: c.evaluation.exemption || null, periods: c.teacher.periods
  };
}

function buildAutoRecObj_(teacher, ev, rl) {
  return {
    email: teacher.email, name: teacher.name, department: teacher.department,
    role: teacher.role || 'TEACHER', isSub: !!ev.isSub,
    scheduleValue: ev.scheduleValue || 'Free',
    rlScore: rl.rlScore, matchBadge: rl.matchBadge, reasons: rl.reasons, pacing: rl.pacing
  };
}

function applyAutoAssignmentUpdate_(item, teacher, ev, rl) {
  const recObj = buildAutoRecObj_(teacher, ev, rl);
  item.assignedTeacher = recObj;
  item.recommended = recObj;
  item.rlScore = rl.rlScore;
  item.matchBadge = rl.matchBadge;
  item.reasons = rl.reasons;
  item.pacing = rl.pacing;
  item.warnings = ev.flags.map(f => f.message);
  item.dutyOverride = ev.dutyBlock;
}

function isSwapLandingBlocked_(ev) {
  const rule = getEvalAutoScheduleRule_(ev);
  return !!(ev.hardBlock || ev.isExempt || ev.dutyBlock || ev.scheduleKind === 'LUNCH' || rule === 'EXCLUDE' || rule === 'AVOID');
}

function runTwoOptSwapPass_(simCtx, simSlots, rawAssignments) {
  for (let i = 0; i < rawAssignments.length; i++) {
    const aI = rawAssignments[i];
    if (aI.status !== 'ASSIGNED' || !aI.assignedTeacher) continue;
    for (let j = i + 1; j < rawAssignments.length; j++) {
      const aJ = rawAssignments[j];
      if (aJ.status !== 'ASSIGNED' || !aJ.assignedTeacher) continue;
      if (aI.period === aJ.period || aI.assignedTeacher.email === aJ.assignedTeacher.email) continue;

      const slot_i = simSlots.find(s => s.offerId === aI.offerId);
      const slot_j = simSlots.find(s => s.offerId === aJ.offerId);
      if (!slot_i || !slot_j) continue;

      const tA = simCtx.roster.byEmail[aI.assignedTeacher.email];
      const tB = simCtx.roster.byEmail[aJ.assignedTeacher.email];
      if (!tA || !tB) continue;

      const tACoversJ = simSlots.some(s => s.offerId !== slot_i.offerId && s.offerId !== slot_j.offerId && s.dateStr === slot_j.dateStr && !s.isOpen && s.period === slot_j.period && s.coveringEmail === tA.email);
      const tBCoversI = simSlots.some(s => s.offerId !== slot_i.offerId && s.offerId !== slot_j.offerId && s.dateStr === slot_i.dateStr && !s.isOpen && s.period === slot_i.period && s.coveringEmail === tB.email);
      if (tACoversJ || tBCoversI) continue;

      const evA_curr = evaluateTeacherForSlot_(simCtx, tA.email, slot_i);
      const evB_curr = evaluateTeacherForSlot_(simCtx, tB.email, slot_j);
      const rlA_curr = scoreCandidateBandit_(simCtx, tA.email, evA_curr, slot_i);
      const rlB_curr = scoreCandidateBandit_(simCtx, tB.email, evB_curr, slot_j);

      slot_i.coveringEmail = tB.email;
      slot_i.coveringName = tB.name;
      slot_j.coveringEmail = tA.email;
      slot_j.coveringName = tA.name;

      const evA_swapped = evaluateTeacherForSlot_(simCtx, tA.email, slot_j);
      const evB_swapped = evaluateTeacherForSlot_(simCtx, tB.email, slot_i);
      if (isSwapLandingBlocked_(evA_swapped) || isSwapLandingBlocked_(evB_swapped)) {
        slot_i.coveringEmail = tA.email;
        slot_i.coveringName = tA.name;
        slot_j.coveringEmail = tB.email;
        slot_j.coveringName = tB.name;
        continue;
      }

      const rlA_swapped = scoreCandidateBandit_(simCtx, tA.email, evA_swapped, slot_j);
      const rlB_swapped = scoreCandidateBandit_(simCtx, tB.email, evB_swapped, slot_i);

      const currLongA = !!(evA_curr.pacing && evA_curr.pacing.createsLongStreak);
      const currLongB = !!(evB_curr.pacing && evB_curr.pacing.createsLongStreak);
      const newLongA = !!(rlA_swapped.pacing && rlA_swapped.pacing.createsLongStreak);
      const newLongB = !!(rlB_swapped.pacing && rlB_swapped.pacing.createsLongStreak);
      let introducesLongStreak = (!currLongA && newLongA) || (!currLongB && newLongB);

      if (!introducesLongStreak) {
        for (let k = 0; k < rawAssignments.length; k++) {
          if (k === i || k === j) continue;
          const sib = rawAssignments[k];
          if (sib.status !== 'ASSIGNED' || !sib.assignedTeacher) continue;
          const sibEm = sib.assignedTeacher.email;
          if (sibEm !== tA.email && sibEm !== tB.email) continue;
          if (sib.pacing && sib.pacing.createsLongStreak) continue;
          const slot_k = simSlots.find(s => s.offerId === sib.offerId);
          if (!slot_k) continue;
          const evK = evaluateTeacherForSlot_(simCtx, sibEm, slot_k);
          if (evK.pacing && evK.pacing.createsLongStreak) {
            introducesLongStreak = true;
            break;
          }
        }
      }

      if ((rlA_swapped.rlScore + rlB_swapped.rlScore) > (rlA_curr.rlScore + rlB_curr.rlScore) + 2 && !introducesLongStreak) {
        applyAutoAssignmentUpdate_(rawAssignments[i], tB, evB_swapped, rlB_swapped);
        applyAutoAssignmentUpdate_(rawAssignments[j], tA, evA_swapped, rlA_swapped);
        for (let k = 0; k < rawAssignments.length; k++) {
          if (k === i || k === j) continue;
          const sib = rawAssignments[k];
          if (sib.status !== 'ASSIGNED' || !sib.assignedTeacher) continue;
          const sibEm = sib.assignedTeacher.email;
          if (sibEm !== tA.email && sibEm !== tB.email) continue;
          const slot_k = simSlots.find(s => s.offerId === sib.offerId);
          const tK = simCtx.roster.byEmail[sibEm];
          if (!slot_k || !tK) continue;
          const evK = evaluateTeacherForSlot_(simCtx, tK.email, slot_k);
          const rlK = scoreCandidateBandit_(simCtx, tK.email, evK, slot_k);
          applyAutoAssignmentUpdate_(sib, tK, evK, rlK);
        }
      } else {
        slot_i.coveringEmail = tA.email;
        slot_i.coveringName = tA.name;
        slot_j.coveringEmail = tB.email;
        slot_j.coveringName = tB.name;
      }
    }
  }
}

function isBetterOptimalityAlt_(alt, best) {
  if (!best) return true;
  const altRule = getEvalAutoScheduleRule_(alt.eval);
  const bestRule = getEvalAutoScheduleRule_(best.eval);
  const altIsAvoid = alt.eval.scheduleKind === 'LUNCH' || altRule === 'AVOID';
  const bestIsAvoid = best.eval.scheduleKind === 'LUNCH' || bestRule === 'AVOID';
  if (altIsAvoid !== bestIsAvoid) return !altIsAvoid;
  const altIsSub = !!alt.eval.isSub;
  const bestIsSub = !!best.eval.isSub;
  if (altIsSub !== bestIsSub) return altIsSub;
  if (alt.rl.rlScore !== best.rl.rlScore) return alt.rl.rlScore > best.rl.rlScore;
  if (alt.eval.scheduleKind === 'PREP' && best.eval.scheduleKind !== 'PREP') return true;
  if (alt.eval.scheduleKind !== 'PREP' && best.eval.scheduleKind === 'PREP') return false;
  return alt.teacher.name.localeCompare(best.teacher.name) < 0;
}
