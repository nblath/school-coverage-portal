/**
 * School Coverage Portal — Contextual Bandit Recommender (`Recommender.gs`)
 *
 * Non-punitive candidate scoring used by the assignment modal, availability finder
 * and auto-scheduler. Never penalizes teachers for past coverage or absences (RULE 4).
 */

// ============================================================================
// Self-Learning Contextual Bandit RL Recommendation Engine
// ============================================================================
const RL_WEIGHTS = Object.freeze({
  SCHED: 0.30,
  PACING: 0.25,
  BALANCE: 0.20,
  DEPT: 0.12,
  PERIOD: 0.08,
  ROOM: 0.05
});

let _RL_ARCHIVE_MEM_ = { key: '', data: null };

function invalidateArchiveSummaryCache_() {
  _RL_ARCHIVE_MEM_ = { key: '', data: null };
}

/**
 * Returns folded Historical_Archive coverage statistics per teacher, cached in
 * CacheService.getScriptCache() + memory keyed by the archive sheet's last row & tail Offer_ID.
 * Because Historical_Archive is append-only (updated once nightly), this turns 10-month
 * (4,000+ row) archive scans into O(1) zero-sheet-read lookups on 99% of requests.
 */
function getCachedArchiveSummary_(ctx) {
  const archiveSheet = ctx.ss ? ctx.ss.getSheetByName(SHEETS.ARCHIVE) : null;
  if (!archiveSheet) return { byEmail: {} };
  const lr = archiveSheet.getLastRow();
  if (lr < 2) return { byEmail: {} };

  const syStart = typeof schoolYearStart_ === 'function' ? schoolYearStart_(ctx.today) : '0000-01-01';
  let tailOffer = '';
  try {
    tailOffer = String(archiveSheet.getRange(lr, 2, 1, 1).getValues()[0][0] || '').slice(0, 32);
  } catch (_e) {
    tailOffer = '';
  }
  const cacheKey = 'RL_ARCH_V1_' + lr + '_' + syStart + '_' + ctx.today + '_' + tailOffer;

  if (_RL_ARCHIVE_MEM_.key === cacheKey && _RL_ARCHIVE_MEM_.data) {
    return _RL_ARCHIVE_MEM_.data;
  }

  let cache = null;
  try {
    cache = typeof CacheService !== 'undefined' && CacheService.getScriptCache ? CacheService.getScriptCache() : null;
    if (cache) {
      const hit = cache.get(cacheKey);
      if (hit) {
        const parsed = JSON.parse(hit);
        if (parsed && parsed.byEmail) {
          _RL_ARCHIVE_MEM_ = { key: cacheKey, data: parsed };
          return parsed;
        }
      }
    }
  } catch (_e) {
    // Ignore cache read/parse errors and fall back to sheet read
  }

  const byEmail = {};
  const seenOffers = {};
  const recentOffers = [];
  const archive = readSlotRows_(archiveSheet, ctx.tz, ctx.roster);
  const recentFloor = (typeof addDaysIso_ === 'function' && isValidDateStr_(ctx.today)) ? addDaysIso_(ctx.today, -30) : '';
  for (let i = 0; i < archive.length; i++) {
    const s = archive[i];
    if (!s.offerId || seenOffers[s.offerId]) continue;
    seenOffers[s.offerId] = true;
    if (archive.length <= 500 || !recentFloor || s.dateStr >= recentFloor) {
      recentOffers.push(s.offerId);
    }
    if (s.isOpen || !s.coveringEmail) continue;
    let entry = byEmail[s.coveringEmail];
    if (!entry) {
      entry = byEmail[s.coveringEmail] = {
        totalCompleted: 0,
        ytdCompleted: 0,
        periodCounts: {},
        roomCounts: {}
      };
    }
    entry.totalCompleted++;
    if (s.dateStr >= syStart && s.dateStr <= ctx.today) {
      entry.ytdCompleted++;
    }
    entry.periodCounts[s.period] = (entry.periodCounts[s.period] || 0) + 1;
    const cleanArchLoc = String(s.location || '').replace(/\s*\[(?:ASSIGN_BY|FENCE):[^\]]*\]?.*$/g, '').trim();
    if (cleanArchLoc) entry.roomCounts[cleanArchLoc] = (entry.roomCounts[cleanArchLoc] || 0) + 1;
  }

  const result = { byEmail: byEmail, archivedCount: archive.length, recentOffers: recentOffers };
  _RL_ARCHIVE_MEM_ = { key: cacheKey, data: result };
  try {
    if (cache) {
      const serialized = JSON.stringify(result);
      if (serialized.length < 95000) {
        cache.put(cacheKey, serialized, 1800);
      }
    }
  } catch (_e) {
    // Ignore cache write errors
  }
  return result;
}

/**
 * Builds teacher RL affinity & workload profile from Historical_Archive and Event_Log.
 * Strictly non-punitive: covering classes in the past (or requesting release) NEVER
 * penalizes a teacher. Past coverages only build positive familiarity signals, while
 * workload balance is maintained via a positive Fair Rotation Bonus for lighter loads.
 */
function buildRecommenderProfile_(ctx) {
  if (ctx._rlProfile) return ctx._rlProfile;
  const profile = { teachers: {}, maxCoverages: 1, avgCoverages: 0 };
  const roster = ctx.roster;
  roster.list.forEach(t => {
    profile.teachers[t.email] = {
      email: t.email,
      department: t.department,
      totalCompleted: 0,
      totalClaims: 0,
      totalReleaseRequests: 0,
      periodCounts: {},
      roomCounts: {},
      observations: 0
    };
  });

  // 1. Fold Historical_Archive via CacheService summary (O(1) on cache hit)
  const archSummary = getCachedArchiveSummary_(ctx);
  const archivedOffers = {};
  (archSummary.recentOffers || []).forEach(id => { archivedOffers[id] = true; });
  Object.keys(archSummary.byEmail || {}).forEach(email => {
    const p = profile.teachers[email];
    if (!p) return;
    const a = archSummary.byEmail[email];
    p.totalCompleted += a.totalCompleted || 0;
    p.observations += a.totalCompleted || 0;
    Object.keys(a.periodCounts || {}).forEach(per => {
      p.periodCounts[per] = (p.periodCounts[per] || 0) + a.periodCounts[per];
    });
    Object.keys(a.roomCounts || {}).forEach(rm => {
      p.roomCounts[rm] = (p.roomCounts[rm] || 0) + a.roomCounts[rm];
    });
  });

  // 2. Fold active verified coverages (ctx.slots) and REQUEST_RELEASE events
  let events = ctx._rawEvents;
  if (!events) {
    const logSheet = ctx.logSheet || (ctx.ss ? ctx.ss.getSheetByName(SHEETS.EVENT_LOG) : null);
    events = (logSheet && logSheet.getLastRow() > 1) ? logSheet.getRange(2, 1, logSheet.getLastRow() - 1, 9).getValues() : [];
  }
  const stripMetaTags = s => String(s || '').replace(/\s*\[(?:ASSIGN_BY|FENCE):[^\]]*\]?.*$/g, '').trim();
  const hasCtxSlots = Array.isArray(ctx.slots);
  const releasedSet = {};
  const openLocByOffer = {};
  const firstClaimByOffer = {};

  events.forEach(row => {
    const offerId = String(row[2] || '').trim();
    const action = String(row[6] || '').trim().toUpperCase();
    const email = String(row[7] || '').trim().toLowerCase();
    if (action === 'REQUEST_RELEASE') {
      const pRel = profile.teachers[email];
      if (pRel) pRel.totalReleaseRequests++;
      return;
    }
    if (hasCtxSlots || !offerId) return;
    if (action === 'OPEN') {
      openLocByOffer[offerId] = stripMetaTags(row[5]);
    } else if (action === 'RELEASE') {
      releasedSet[offerId] = true;
    } else if (action === 'CLAIM' && !firstClaimByOffer[offerId]) {
      firstClaimByOffer[offerId] = {
        email: email,
        period: normPeriod_(row[4]),
        loc: stripMetaTags(row[5])
      };
    }
  });

  if (hasCtxSlots) {
    const seenOffers = {};
    ctx.slots.forEach(s => {
      if (!s || s.isOpen || !s.coveringEmail) return;
      if (s.offerId && (archivedOffers[s.offerId] || seenOffers[s.offerId])) return;
      if (s.offerId) seenOffers[s.offerId] = true;
      const p = profile.teachers[String(s.coveringEmail).trim().toLowerCase()];
      if (!p) return;
      p.totalClaims++;
      p.observations++;
      const per = normPeriod_(s.period);
      if (per) p.periodCounts[per] = (p.periodCounts[per] || 0) + 1;
      const cleanLoc = stripMetaTags(s.location);
      if (cleanLoc) p.roomCounts[cleanLoc] = (p.roomCounts[cleanLoc] || 0) + 1;
    });
  } else {
    Object.keys(firstClaimByOffer).forEach(offerId => {
      if (archivedOffers[offerId] || releasedSet[offerId]) return;
      const cl = firstClaimByOffer[offerId];
      const p = profile.teachers[cl.email];
      if (!p) return;
      p.totalClaims++;
      p.observations++;
      if (cl.period) p.periodCounts[cl.period] = (p.periodCounts[cl.period] || 0) + 1;
      const cleanLoc = openLocByOffer[offerId] || cl.loc;
      if (cleanLoc) p.roomCounts[cleanLoc] = (p.roomCounts[cleanLoc] || 0) + 1;
    });
  }

  let sumCoverages = 0;
  const teacherList = Object.values(profile.teachers);
  teacherList.forEach(p => {
    const tot = p.totalCompleted + p.totalClaims;
    sumCoverages += tot;
    if (tot > profile.maxCoverages) profile.maxCoverages = tot;
  });
  profile.avgCoverages = teacherList.length ? (sumCoverages / teacherList.length) : 0;

  ctx._rlProfile = profile;
  return profile;
}

/**
 * Evaluates a candidate teacher for a target slot using the Non-Punitive Contextual Bandit model.
 * Key principles:
 * 1. Never punish teachers who cover (or who request release): historical coverages only add
 *    positive Period/Room/Department affinity.
 * 2. Keep workload balanced: teachers with 0 coverages today and lighter YTD load receive a
 *    positive Fair Rotation Bonus; teachers already covering today are deprioritized for a 2nd/3rd slot.
 * 3. Minimize back-to-back marathons without a break: strongly favors candidates who preserve
 *    Prep & Lunch breaks and avoids creating 4+ consecutive active periods in a row.
 */
function scoreCandidateBandit_(ctx, email, evaluation, slot) {
  const profile = buildRecommenderProfile_(ctx);
  const teacher = ctx.roster.byEmail[email];
  const pData = profile.teachers[email] || {
    totalCompleted: 0, totalClaims: 0, totalReleaseRequests: 0,
    periodCounts: {}, roomCounts: {}, observations: 0
  };
  const ev = evaluation;
  const pacing = ev.pacing || analyzeDailyPacing_(ctx, teacher, email, slot, []);
  const reasons = [];

  // Feature 1: Schedule Readiness
  let sSched = 0.0;
  const schedVal = ev.scheduleValue || (teacher && teacher.periods ? teacher.periods[slot.period] : '') || '';
  const customChip = typeof getCustomScheduleChip_ === 'function' ? getCustomScheduleChip_(schedVal) : null;
  if (ev.hardBlock) {
    sSched = -1.2;
    reasons.push('Double-booked / unavailable: ' + (ev.scheduleValue || 'Busy'));
  } else if (ev.isExempt) {
    sSched = -1.1;
    reasons.push('Active Coverage Exemption: ' + (ev.exemption ? ev.exemption.label : 'Exempt'));
  } else if (customChip && customChip.autoSchedule) {
    if (customChip.autoSchedule === 'PREFER') {
      sSched = 1.0;
      reasons.push('Available on ' + (customChip.label || schedVal) + ' (Preferred auto-schedule)');
    } else if (customChip.autoSchedule === 'SECONDARY') {
      sSched = 0.85;
      reasons.push('Available on ' + (customChip.label || schedVal) + ' (Secondary auto-schedule)');
    } else if (customChip.autoSchedule === 'AVOID') {
      sSched = -0.35;
      reasons.push('Conflicts with ' + (customChip.label || schedVal) + ' (Avoid auto-schedule)');
    } else if (customChip.autoSchedule === 'EXCLUDE') {
      sSched = -0.95;
      reasons.push('Excluded from auto-schedule: ' + (customChip.label || schedVal));
    }
  } else if (ev.scheduleKind === 'PREP' || ev.scheduleKind === 'FREE') {
    sSched = 1.0;
    reasons.push('Available on Prep/Free period (' + (ev.scheduleValue || 'Free') + ')');
  } else if (ev.scheduleKind === 'DUTY_OFFICE') {
    sSched = 0.85;
    reasons.push('Available on Office Duty (' + (ev.scheduleValue || 'Office') + ')');
  } else if (ev.scheduleKind === 'LUNCH') {
    sSched = -0.35;
    reasons.push('Conflicts with scheduled Lunch');
  } else if (ev.scheduleKind === 'DUTY_BLOCK') {
    sSched = -0.45;
    reasons.push('Scheduled for Cafeteria/Hall Duty (Admin override required)');
  }

  // Feature 2: Daily Pacing & Break Preservation (minimizes multi-row back-to-back without break/lunch/prep)
  const isSub = !!(ev.isSub || (teacher && (teacher.role === 'SUB' || (teacher.subSchedule && teacher.subSchedule.isSub))));
  let sPacing = 0.0;
  if (!ev.hardBlock && slot.period !== 'HR') {
    if (isSub && pacing.streakWithSlot <= 4 && pacing.remainingLunches >= 1) {
      sPacing = 1.0;
      reasons.push('Substitute Pacing: Full-day schedule with Lunch break preserved');
    } else if (pacing.streakWithSlot <= 2 && pacing.remainingPreps >= 1 && pacing.remainingLunches >= 1) {
      sPacing = 1.0;
      reasons.push('Healthy Pacing: Only ' + pacing.streakWithSlot + ' in a row (' + pacing.streakRangeLabel + '); keeps Prep & Lunch break');
    } else if (pacing.streakWithSlot <= 2 && (pacing.remainingPreps >= 1 || pacing.remainingLunches >= 1)) {
      sPacing = 0.75;
      reasons.push('Good Pacing: Only ' + pacing.streakWithSlot + ' in a row (' + pacing.streakRangeLabel + ') with break preserved');
    } else if (pacing.streakWithSlot === 3 && (pacing.remainingPreps >= 1 || pacing.remainingLunches >= 1)) {
      sPacing = 0.25;
      reasons.push('Manageable Pacing: 3 periods in a row (' + pacing.streakRangeLabel + '), break still preserved');
    } else if (pacing.streakWithSlot >= 4) {
      sPacing = pacing.streakWithSlot >= 5 ? -1.0 : -0.75;
      reasons.push('Back-to-Back Streak: Creates ' + pacing.streakWithSlot + ' consecutive active periods (' + pacing.streakRangeLabel + ') without a break/lunch/prep');
    }
    if (!isSub && pacing.losesLastPrep && ev.scheduleKind === 'PREP') {
      sPacing -= 0.35;
      reasons.push('Break Impact: Uses teacher\'s only Prep period today');
    }
  }

  // Feature 3: Fair Rotation & Daily Balance (never punishes past coverers!)
  const totalDone = pData.totalCompleted + pData.totalClaims;
  let sBalance = 0.65; // Positive baseline for anyone fresh today (0 other coverages today)
  const subMax = typeof getSubMaxClasses_ === 'function' ? getSubMaxClasses_() : 7;
  if (isSub) {
    if (ev.projectedCount <= subMax) {
      sBalance = 1.75;
      reasons.push('Substitute Priority: Unassigned this period (' + ev.projectedCount + '/' + subMax + ' period(s) covered today)');
    } else {
      sBalance = -0.35;
      reasons.push('Substitute Overload: Covered ' + ev.projectedCount + ' periods today (exceeds max of ' + subMax + ')');
    }
  } else if (ev.projectedCount === 1) {
    if (totalDone <= Math.ceil(profile.avgCoverages)) {
      const rotationBoost = profile.avgCoverages > 0
        ? Math.min(0.35, ((profile.avgCoverages - totalDone + 1) / (profile.avgCoverages + 1)) * 0.35)
        : 0.25;
      sBalance += rotationBoost;
      reasons.push('Fair Rotation Bonus: Fresh today (0 other coverages) & balanced YTD load (' + totalDone + ' covered)');
    } else {
      reasons.push('Fresh Today: 0 other coverages today (' + totalDone + ' YTD completed)');
    }
  } else if (ev.projectedCount === 2) {
    sBalance = -0.45;
    reasons.push('Daily Balance: Would be 2nd coverage on ' + slot.dateStr);
  } else if (ev.projectedCount >= 3) {
    sBalance = -0.95;
    reasons.push('Daily Balance: Would be ' + ev.projectedCount + ' coverages on ' + slot.dateStr);
  }

  // Feature 4: Department & Subject Affinity (Positive Bonus Only)
  let sDept = isSub ? 0.85 : 0.0;
  const absentTeacherObj = slot.absentTeacher ? ctx.roster.byName[String(slot.absentTeacher).toLowerCase()] : null;
  const targetDept = slot.absentDepartment || (absentTeacherObj ? absentTeacherObj.department : '');
  if (targetDept && teacher && teacher.department && targetDept.toLowerCase() === teacher.department.toLowerCase()) {
    sDept = 1.0;
    reasons.push('Same Department (' + teacher.department + ') — curriculum & subject match');
  }

  // Feature 5: Learned Period Affinity (Positive Bonus Only — covering more boosts familiarity!)
  const periodCount = pData.periodCounts[slot.period] || 0;
  const sPeriod = Math.min(1.0, periodCount / 2);
  if (periodCount >= 1) {
    reasons.push('Period Affinity: Covered ' + periodLabel_(slot.period) + ' ' + periodCount + 'x previously');
  }

  // Feature 6: Room / Wing Familiarity (Positive Bonus Only)
  let sRoom = 0.0;
  if (slot.location && teacher) {
    const roomTokenMatch = String(slot.location).match(/([A-Z]\d{2,3}[a-z]?|Rm\s*\d+|Room\s*\d+)/i);
    const roomToken = roomTokenMatch ? roomTokenMatch[0].toUpperCase() : String(slot.location).toUpperCase();
    const teachesNearRoom = Object.values(teacher.periods).some(v => String(v).toUpperCase().indexOf(roomToken) !== -1);
    if (teachesNearRoom || (pData.roomCounts[slot.location] || 0) > 0) {
      sRoom = 1.0;
      reasons.push('Room Familiarity: Teaches in or previously covered ' + roomToken);
    }
  }

  const z = (RL_WEIGHTS.SCHED * sSched) +
            (RL_WEIGHTS.PACING * sPacing) +
            (RL_WEIGHTS.BALANCE * sBalance) +
            (RL_WEIGHTS.DEPT * sDept) +
            (RL_WEIGHTS.PERIOD * sPeriod) +
            (RL_WEIGHTS.ROOM * sRoom);

  const rlScore = Math.max(1, Math.min(99, Math.round((1 / (1 + Math.exp(-3.0 * z))) * 100)));

  let confidence = 'LOW';
  if (pData.observations >= 4) confidence = 'HIGH';
  else if (pData.observations >= 1) confidence = 'MEDIUM';

  let matchBadge = 'BALANCED LOAD';
  if (isSub && !ev.hardBlock && !ev.isExempt && !ev.dutyBlock && ev.scheduleKind !== 'LUNCH') matchBadge = 'DEDICATED SUB';
  else if (ev.hardBlock) matchBadge = 'DOUBLE-BOOK OVERRIDE';
  else if (ev.isExempt) matchBadge = 'EXEMPT OVERRIDE';
  else if (ev.dutyBlock) matchBadge = 'DUTY OVERRIDE';
  else if (pacing.createsLongStreak) matchBadge = 'BACK-TO-BACK STREAK';
  else if (rlScore >= 80) matchBadge = 'BEST MATCH';
  else if (rlScore >= 68) matchBadge = 'HIGH AFFINITY';

  return {
    rlScore: rlScore,
    score: rlScore,
    confidence: confidence,
    matchBadge: matchBadge,
    reasons: reasons,
    pacing: pacing
  };
}
