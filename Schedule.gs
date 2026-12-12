/**
 * School Coverage Portal — Master Schedule, Conflict Engine & Availability (`Schedule.gs`)
 */

function findCustomScheduleChipRaw_(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (!s || typeof getPortalSettings_ !== 'function') return null;
  const cfg = getPortalSettings_();
  if (!cfg || !Array.isArray(cfg.scheduleChips) || !cfg.scheduleChips.length) return null;
  for (let i = 0; i < cfg.scheduleChips.length; i++) {
    const ch = cfg.scheduleChips[i];
    if (!ch || !ch.code) continue;
    const code = String(ch.code).toUpperCase();
    const lbl = String(ch.label || '').toUpperCase();
    if (s === code || s.startsWith(code + ' ') || s.startsWith(code + '-') || (lbl && s === lbl)) {
      return ch;
    }
  }
  return null;
}

function getCustomScheduleChip_(v) {
  const ch = findCustomScheduleChipRaw_(v);
  return (ch && ch.enabled !== false) ? ch : null;
}

// Classifies a Master_Schedule period cell (supports custom scheduleChips & fallback patterns).
function classifyScheduleValue_(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (!s) return 'FREE';
  const ch = getCustomScheduleChip_(v);
  if (ch) return ch.behavior || 'PREP';
  const rawCh = findCustomScheduleChipRaw_(v);
  if (rawCh && rawCh.enabled === false) return 'CLASS';
  if (s === 'PREP' || s.startsWith('PREP ') || s.startsWith('PREP-') || s.startsWith('PREP.') || s.endsWith('/ PREP') || s.endsWith('/PREP')) return 'PREP';
  if (s === 'LUNCH' || s.endsWith('/LUNCH') || s.endsWith('/ LUNCH')) return 'LUNCH';
  if (s === 'DUTY_OFFICE' || (s.startsWith('DUTY') && s.indexOf('OFFICE') !== -1)) return 'DUTY_OFFICE';
  if (s.startsWith('DUTY_CAF') || s.startsWith('DUTY_HALL') || s === 'DUTY' || s.startsWith('DUTY ') || s.startsWith('DUTY-')) return 'DUTY_BLOCK';
  return 'CLASS';
}

/**
 * Reads Master_Schedule tab and indexes teachers by email and name (plus abbreviated initial alias).
 */
function readRoster_(sheet) {
  const roster = { list: [], byEmail: {}, byName: {} };
  if (!sheet) return roster;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return roster;
  const colCount = Math.max(13, Math.min(24, sheet.getLastColumn() || 13));
  const values = sheet.getRange(2, 1, lastRow - 1, colCount).getValues();
  const parentSs = (sheet && typeof sheet.getParent === 'function') ? sheet.getParent() : (sheet && sheet.ss ? sheet.ss : null);
  const tz = getTimeZone_(parentSs);
  const today = todayStr_(tz);

  const fmtCellDate = v => {
    const s = typeof normDateCell_ === 'function' ? normDateCell_(v, tz) : (v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v == null ? '' : v).trim());
    return isValidDateStr_(s) ? s : '';
  };

  values.forEach(r => {
    const email = String(r[0]).trim().toLowerCase();
    if (!email || email.indexOf('@') === -1 || roster.byEmail[email]) return;
    const rawRole = String(r[13] || '').trim().toUpperCase();
    const exemptStart = fmtCellDate(r[14]);
    const exemptUntil = fmtCellDate(r[15]);
    const exemptReason = cleanText_(r[16], 200);
    const isSub = rawRole === 'SUB' || /^\[SUB_DAYS:/i.test(exemptReason);
    const t = {
      email: email, name: String(r[1]).trim() || email.split('@')[0], department: String(r[2]).trim() || 'No Department',
      homeroom: String(r[3]).trim(), role: rawRole === 'ADMIN' ? 'ADMIN' : (isSub ? 'SUB' : 'TEACHER'),
      periods: {}, exemptStart: exemptStart, exemptUntil: exemptUntil, exemptReason: exemptReason, exemption: null, subSchedule: null
    };
    t.periods.HR = t.homeroom;
    for (let i = 1; i <= 16; i++) {
      const rawP = i <= 9 ? r[3 + i] : r[17 + (i - 10)];
      if (i <= 9 || (rawP != null && String(rawP).trim() !== '')) t.periods[String(i)] = String(rawP || '').trim();
    }
    t.exemption = typeof buildExemptionObject_ === 'function' ? buildExemptionObject_(t, today) : null;
    t.subSchedule = typeof parseSubAvailability_ === 'function' ? parseSubAvailability_(t, today) : null;
    roster.list.push(t);
    roster.byEmail[email] = t;
    const nameKey = t.name.toLowerCase();
    if (!roster.byName[nameKey]) roster.byName[nameKey] = t;
    // Also index abbreviated initial alias (e.g. "Alice Doe" -> "a. doe") for backward compatibility
    const parts = t.name.split(/\s+/);
    if (parts.length > 1 && parts[0].length > 1 && !parts[0].endsWith('.')) {
      const abbr = (parts[0][0] + '. ' + parts.slice(1).join(' ')).toLowerCase();
      if (!roster.byName[abbr]) roster.byName[abbr] = t;
    }
  });
  roster.list.sort((a, b) => a.name.localeCompare(b.name));
  return roster;
}

function adjacentPeriodInfo_(teacher, periodKey, dateStr) {
  if (!teacher || !periodKey) return null;
  const val = typeof resolveTeacherPeriodOnDate_ === 'function' ? resolveTeacherPeriodOnDate_(teacher, periodKey, dateStr) : (teacher.periods[periodKey] || '');
  const kind = classifyScheduleValue_(val);
  return { period: periodKey, label: periodKey === 'HR' ? 'HR' : 'P' + periodKey, value: val || 'Free', kind: kind };
}

/**
 * Evaluates whether `email` can cover `slot`, against Materialized_View (ctx.slots)
 * and Master_Schedule (ctx.roster). Returns all flags plus the highest-severity code.
 */
function evaluateTeacherForSlot_(ctx, email, slot) {
  email = String(email || '').trim().toLowerCase();
  const flags = [];
  const add = (code, message, labelOpt) => {
    const f = { code: code, message: message };
    if (labelOpt) f.label = labelOpt;
    flags.push(f);
  };
  const teacher = ctx.roster.byEmail[email] || null;
  const label = periodLabel_(slot.period);
  const sameDayOthers = ctx.slots.filter(s => s.dateStr === slot.dateStr && s.offerId !== slot.offerId);

  // RED — absent during this period or absent on this date (e.g. during unposted Prep/Lunch periods)
  const absInfo = typeof evaluateTeacherHalfDayAbsence_ === 'function'
    ? evaluateTeacherHalfDayAbsence_(teacher, email, slot, sameDayOthers)
    : null;
  const absentToday = !!(absInfo && absInfo.absent);
  if (absInfo && absInfo.absent) add(STATUS.CONFLICT_BUSY, absInfo.message, absInfo.shortLabel);

  // RED — already covering another class this exact period
  const dup = sameDayOthers.find(s => !s.isOpen && s.period === slot.period && s.coveringEmail === email);
  if (dup) add(STATUS.CONFLICT_BUSY, 'Already covering ' + dup.absentTeacher + "'s " + label + ' (' + dup.location + ').', 'Already Covering (' + dup.absentTeacher + ')');

  // EXEMPT — active date-ranged or indefinite coverage exemption
  const activeExemption = (teacher && typeof isTeacherExemptOnDate_ === 'function')
    ? isTeacherExemptOnDate_(teacher, slot.dateStr)
    : null;
  const canSeeExReason = !!(ctx && (ctx.isAdmin || ctx.user === email));
  if (activeExemption) {
    add(STATUS.EXEMPT, 'Coverage Exemption (' + activeExemption.label + ')' + (canSeeExReason && activeExemption.reason ? ': ' + activeExemption.reason : ''), 'Exempt');
  }

  // Master_Schedule checks (skipped when teacher is already absent today)
  let scheduleValue = '';
  let scheduleKind = 'UNKNOWN';
  if (teacher) {
    scheduleValue = typeof resolveTeacherPeriodOnDate_ === 'function' ? resolveTeacherPeriodOnDate_(teacher, slot.period, slot.dateStr) : (teacher.periods[slot.period] || '');
    scheduleKind = classifyScheduleValue_(scheduleValue);
    if (!absentToday) {
      const customChip = typeof getCustomScheduleChip_ === 'function' ? getCustomScheduleChip_(scheduleValue) : null;
      const claimRule = customChip && customChip.selfClaim ? customChip.selfClaim : null;
      if (scheduleKind === 'CLASS' && claimRule !== 'ALLOW' && claimRule !== 'WARN') {
        const classMsg = slot.period === 'HR' ? 'Has their own homeroom (' + scheduleValue + ').' : 'Teaching their own class during ' + label + ': ' + scheduleValue + '.';
        const classLbl = slot.period === 'HR' ? 'Has Homeroom (' + scheduleValue + ')' : 'Teaching: ' + scheduleValue;
        add(STATUS.CONFLICT_BUSY, classMsg, classLbl);
      } else if (claimRule === 'BLOCK' || (scheduleKind === 'DUTY_BLOCK' && claimRule !== 'ALLOW' && claimRule !== 'WARN')) {
        const upperVal = scheduleValue.toUpperCase();
        const duty = customChip && customChip.label ? customChip.label : ((upperVal.indexOf('CAF') !== -1) ? 'Cafeteria Duty' : 'Hall Duty');
        add(STATUS.CONFLICT_DUTY, 'Scheduled for ' + duty.toLowerCase() + ' (' + scheduleValue + ') during ' + label + '.', duty);
      } else if (claimRule === 'WARN' || (scheduleKind === 'LUNCH' && claimRule !== 'ALLOW')) {
        const lunchLbl = (customChip && customChip.label && scheduleKind !== 'LUNCH') ? customChip.label : 'Scheduled Lunch';
        add(STATUS.WARNING_LUNCH, customChip && customChip.label && scheduleKind !== 'LUNCH' ? (label + ' is scheduled for ' + customChip.label + ' (' + scheduleValue + ').') : (label + " is this teacher's lunch period."), lunchLbl);
      }
    }
  }

  // Daily load warnings (substitutes use configurable subMaxClasses; regular teachers warn at 2 and 3+)
  const isSub = !!(teacher && (teacher.role === 'SUB' || (teacher.subSchedule && teacher.subSchedule.isSub)));
  const otherCovers = sameDayOthers.filter(s => !s.isOpen && s.coveringEmail === email).length;
  const projected = otherCovers + 1;
  const subMax = typeof getSubMaxClasses_ === 'function' ? getSubMaxClasses_() : 7;
  if (isSub) {
    if (projected > subMax) add(STATUS.WARN_3_CLASSES, 'Would be covering ' + projected + ' periods on ' + slot.dateStr + ' (exceeds substitute daily max of ' + subMax + ').', 'Exceeds Sub Max (' + projected + '/' + subMax + ')');
  } else if (projected >= 3) {
    add(STATUS.WARN_3_CLASSES, 'Would be covering ' + projected + ' classes on ' + slot.dateStr + '.');
  } else if (projected === 2) {
    add(STATUS.WARN_2_CLASSES, 'Would be covering 2 classes on ' + slot.dateStr + '.');
  }

  const codes = flags.map(f => f.code);
  const code = STATUS_PRIORITY.find(c => codes.indexOf(c) !== -1) || STATUS.AVAILABLE;
  const hardBlock = codes.indexOf(STATUS.CONFLICT_BUSY) !== -1;
  const dutyBlock = codes.indexOf(STATUS.CONFLICT_DUTY) !== -1;
  const isExempt = !!activeExemption;
  const busyReasons = flags.filter(f => f.code === STATUS.CONFLICT_BUSY).map(f => f.message).join(' ');

  let note = 'Available';
  if (!teacher) note = 'Not in Master_Schedule — schedule unknown';
  else if (isExempt) note = activeExemption.label + (canSeeExReason && activeExemption.reason ? ' (' + activeExemption.reason + ')' : '');
  else if (dutyBlock) note = (flags.find(f => f.code === STATUS.CONFLICT_DUTY) || {}).label || 'Duty conflict';
  else if (scheduleKind === 'PREP') note = 'Available (Prep)';
  else if (scheduleKind === 'DUTY_OFFICE') note = 'Available (Office duty)';
  else if (scheduleKind === 'FREE') note = 'Available (Free)';

  const pacing = analyzeDailyPacing_(ctx, teacher, email, slot, sameDayOthers);
  const activeP = typeof getActivePeriodKeys_ === 'function' ? getActivePeriodKeys_() : PERIODS;
  const pIdx = activeP.indexOf(normPeriod_(slot.period));
  const prevKey = pIdx > 0 ? activeP[pIdx - 1] : null;
  const nextKey = (pIdx !== -1 && pIdx < activeP.length - 1) ? activeP[pIdx + 1] : null;

  return {
    code: code,
    flags: flags,
    hardBlock: hardBlock,
    dutyBlock: dutyBlock,
    isExempt: isExempt,
    isSub: isSub,
    exemption: activeExemption ? (canSeeExReason ? activeExemption : Object.assign({}, activeExemption, { reason: '' })) : null,
    blocking: hardBlock || dutyBlock || isExempt,
    overridable: isExempt ? true : (!hardBlock && dutyBlock),
    adminOverridable: hardBlock || dutyBlock || isExempt,
    isDoubleBooked: hardBlock,
    busyReasons: busyReasons,
    hasWarnings: codes.some(c => WARNING_CODES.indexOf(c) !== -1),
    projectedCount: projected,
    scheduleValue: scheduleValue,
    scheduleKind: scheduleKind,
    periods: teacher ? teacher.periods : {},
    prevPeriodRoom: adjacentPeriodInfo_(teacher, prevKey, slot.dateStr),
    nextPeriodRoom: adjacentPeriodInfo_(teacher, nextKey, slot.dateStr),
    inRoster: !!teacher,
    note: note,
    pacing: pacing
  };
}

/**
 * Analyzes a teacher's full 9-period bell schedule + same-day coverages to evaluate:
 * - How many consecutive active periods (teaching/duty/coverage) in a row they would have
 *   without a Prep, Free, or Lunch break if they cover `slot` (`streakWithSlot`, `streakRangeLabel`).
 * - How many untouched Prep/Free and Lunch periods remain in their day (`remainingPreps`, `remainingLunches`).
 */
function analyzeDailyPacing_(ctx, teacher, email, slot, sameDayOthers) {
  if (!teacher || !slot || slot.period === 'HR') {
    return {
      streakWithSlot: 1,
      streakRangeLabel: slot ? periodLabel_(slot.period) : 'P1',
      maxConsecutiveActive: 1,
      remainingPreps: 1,
      remainingLunches: 1,
      createsLongStreak: false,
      losesLastPrep: false
    };
  }

  const coveredPeriods = {};
  (sameDayOthers || []).forEach(s => {
    if (!s.isOpen && s.coveringEmail === email && s.period !== 'HR') coveredPeriods[String(s.period)] = true;
  });
  coveredPeriods[String(slot.period)] = true;

  let remainingPreps = 0;
  let remainingLunches = 0;
  const states = {};
  const numbered = (typeof getActivePeriodKeys_ === 'function')
    ? getActivePeriodKeys_().filter(k => k !== 'HR')
    : ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  numbered.forEach(pk => {
    const schedVal = typeof resolveTeacherPeriodOnDate_ === 'function' ? resolveTeacherPeriodOnDate_(teacher, pk, slot.dateStr) : ((teacher.periods && teacher.periods[pk]) || '');
    const kind = classifyScheduleValue_(schedVal);
    const isCovered = !!coveredPeriods[pk];
    const ch = getCustomScheduleChip_(schedVal);
    const isBreak = (ch && typeof ch.isBreak === 'boolean')
      ? ch.isBreak
      : (kind !== 'CLASS' && kind !== 'DUTY_BLOCK' && kind !== 'DUTY_OFFICE');

    if (isCovered || !isBreak) {
      states[pk] = (kind === 'DUTY_OFFICE' && !isCovered) ? 'LIGHT_DUTY' : 'ACTIVE';
    } else {
      states[pk] = 'BREAK';
      if (kind === 'LUNCH') remainingLunches++;
      else remainingPreps++;
    }
  });

  // Compute contiguous runs of ACTIVE periods across configured numbered periods
  let maxConsecutiveActive = 0;
  let streakWithSlot = 1;
  let streakStart = Number(slot.period) || 1;
  let streakEnd = streakStart;

  let runStart = null;
  numbered.forEach(pk => {
    const p = Number(pk);
    const isActive = states[pk] === 'ACTIVE';
    if (isActive) {
      if (runStart === null) runStart = p;
      const runLen = p - runStart + 1;
      if (runLen > maxConsecutiveActive) maxConsecutiveActive = runLen;
      const targetP = Number(slot.period);
      if (targetP >= runStart && targetP <= p) {
        streakWithSlot = runLen;
        streakStart = runStart;
        streakEnd = p;
      }
    } else {
      runStart = null;
    }
  });

  const streakRangeLabel = streakStart === streakEnd
    ? 'P' + streakStart
    : 'P' + streakStart + '–P' + streakEnd;

  const isSub = !!(teacher && (teacher.role === 'SUB' || (teacher.subSchedule && teacher.subSchedule.isSub)));
  return {
    streakWithSlot: streakWithSlot,
    streakRangeLabel: streakRangeLabel,
    maxConsecutiveActive: maxConsecutiveActive,
    remainingPreps: remainingPreps,
    remainingLunches: remainingLunches,
    createsLongStreak: isSub ? streakWithSlot >= 5 : streakWithSlot >= 4,
    losesLastPrep: isSub ? false : remainingPreps === 0
  };
}

function flagMessages_(evaluation, codes) {
  return evaluation.flags
    .filter(f => !codes || codes.indexOf(f.code) !== -1)
    .map(f => f.message)
    .join(' ');
}

/**
 * Returns full staff matrix and department index.
 * Accessible to any authenticated teacher or admin.
 */
function getMasterScheduleData(dateStrOpt) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  RBAC.requirePermission(user, PERMISSIONS.VIEW_MASTER_SCHEDULE, ctx);
  const day = isValidDateStr_(dateStrOpt) ? String(dateStrOpt) : ctx.today;

  const departments = {};
  const teachers = ctx.roster.list.map(t => {
    departments[t.department] = true;
    const periodKinds = {};
    const resolvedPeriods = {};
    const periodMeta = {};
    PERIODS.forEach(p => {
      if (typeof resolveTeacherPeriodMeta_ === 'function') {
        const meta = resolveTeacherPeriodMeta_(t, p, day);
        resolvedPeriods[p] = meta.value;
        periodMeta[p] = meta;
      } else {
        resolvedPeriods[p] = t.periods[p] || '';
      }
      periodKinds[p] = classifyScheduleValue_(resolvedPeriods[p]);
    });
    return {
      email: t.email,
      name: t.name,
      department: t.department,
      homeroom: t.homeroom,
      role: t.role || 'TEACHER',
      isAdmin: t.role === 'ADMIN' || isAdmin_(t.email),
      periods: t.periods,
      resolvedPeriods: resolvedPeriods,
      periodMeta: periodMeta,
      periodKinds: periodKinds,
      exemptStart: t.exemptStart || '',
      exemptUntil: t.exemptUntil || '',
      exemptReason: (ctx.isAdmin || t.email === user) ? (t.exemptReason || '') : '',
      exemption: t.exemption ? ((ctx.isAdmin || t.email === user) ? t.exemption : Object.assign({}, t.exemption, { reason: '' })) : null,
      subSchedule: t.subSchedule || null
    };
  });

  return {
    dateStr: day,
    periods: typeof getActivePeriodKeys_ === 'function' ? getActivePeriodKeys_() : PERIODS,
    teachers: teachers, departments: Object.keys(departments).sort(),
    bellCycle: typeof resolveBellCycleForDate_ === 'function' ? resolveBellCycleForDate_(day) : null,
    bellCycleConfig: typeof getBellCycleConfig_ === 'function' ? getBellCycleConfig_() : null,
    rosterBackupMeta: (ctx.isAdmin && typeof getRosterBackupMeta_ === 'function') ? getRosterBackupMeta_() : null
  };
}

/**
 * Pre-fills the absence form for an administrator.
 * Pre-checks Homeroom + teaching classes, unchecks PREP/LUNCH/DUTY.
 * Marks any periods that have already been posted on dateStr.
 */
function getTeacherScheduleForAbsence(teacherEmail, dateStr) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.REPORT_ABSENCE, ctx);

  const key = String(teacherEmail || '').trim().toLowerCase();
  const teacher = ctx.roster.byEmail[key] || ctx.roster.byName[key];
  if (!teacher) throw new Error('Teacher not found in Master_Schedule: ' + teacherEmail);

  const day = isValidDateStr_(dateStr) ? String(dateStr) : ctx.today;
  const postedOffers = ctx.slots.filter(s => s.dateStr === day && (s.absentEmail === teacher.email || s.absentTeacher.toLowerCase() === teacher.name.toLowerCase()));
  const activeKeys = typeof getActivePeriodKeys_ === 'function' ? getActivePeriodKeys_() : PERIODS;

  const periods = activeKeys.map(p => {
    const dismissed = typeof isPeriodDismissedOnDate_ === 'function' && isPeriodDismissedOnDate_(p, day);
    const meta = typeof resolveTeacherPeriodMeta_ === 'function'
      ? resolveTeacherPeriodMeta_(teacher, p, day)
      : { value: teacher.periods[p] || '', rawValue: teacher.periods[p] || '', hasRules: false, isLab: false, matchedToken: null };
    const val = meta.value, kind = classifyScheduleValue_(val), already = postedOffers.some(s => s.period === p);
    const displayVal = (p === 'HR' && val) ? ('Homeroom - ' + val) : val;

    return {
      period: p, label: periodLabel_(p), value: displayVal, rawValue: meta.rawValue,
      hasRules: meta.hasRules, isLab: meta.isLab, matchedToken: meta.matchedToken,
      kind: kind, defaultSelected: !dismissed && (kind === 'CLASS' || (p === 'HR' && !!val)) && !already,
      alreadyPosted: already, isDismissedHalfDay: !!dismissed
    };
  });

  return {
    teacherName: teacher.name, teacherEmail: teacher.email, department: teacher.department,
    dateStr: day, bellCycle: typeof resolveBellCycleForDate_ === 'function' ? resolveBellCycleForDate_(day) : null,
    periods: periods
  };
}

/**
 * Categorized breakdown of all staff for a specific period on a specific date.
 * ("Who is on Prep / Free right now?")
 * Includes RL affinity scores and open slots for that period/date so admins can 1-click assign.
 * Guarded by VIEW_AVAILABILITY_FINDER permission.
 */
function getStaffAvailabilityByPeriod(period, dateStr) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  RBAC.requirePermission(user, PERMISSIONS.VIEW_AVAILABILITY_FINDER, ctx);

  const p = normPeriod_(period);
  const day = isValidDateStr_(dateStr) ? String(dateStr) : ctx.today;
  const openSlotsForPeriod = ctx.slots.filter(s => s.dateStr === day && s.period === p && s.isOpen);
  const referenceSlot = openSlotsForPeriod[0] || {
    dateStr: day, offerId: 'dummy', period: p, absentEmail: '', absentTeacher: '', location: ''
  };

  const availablePrep = [];
  const availableDuty = [];
  const availableOffice = [];
  const availableLunch = [];
  const busyTeaching = [];
  const absentOrCovering = [];
  const exempt = [];

  ctx.roster.list.forEach(t => {
    const ev = evaluateTeacherForSlot_(ctx, t.email, referenceSlot);
    const rl = scoreCandidateBandit_(ctx, t.email, ev, referenceSlot);
    const item = {
      email: t.email,
      name: t.name,
      department: t.department,
      role: t.role || 'TEACHER',
      subSchedule: typeof parseSubAvailability_ === 'function' ? parseSubAvailability_(t, day) : (t.subSchedule || null),
      scheduleValue: ev.scheduleValue,
      scheduleKind: ev.scheduleKind,
      evaluation: ev,
      rl: rl
    };
    if (ev.isExempt) {
      exempt.push(item);
    } else if (ev.flags.some(f => f.code === STATUS.CONFLICT_BUSY)) {
      if (ev.flags.some(f => /^Absent|^Already Covering/i.test(f.label || ''))) absentOrCovering.push(item);
      else if (ev.scheduleKind === 'CLASS') busyTeaching.push(item);
      else absentOrCovering.push(item);
    } else if (ev.dutyBlock || ev.scheduleKind === 'DUTY_BLOCK') {
      availableDuty.push(item);
    } else if (ev.scheduleKind === 'LUNCH') {
      availableLunch.push(item);
    } else if (ev.scheduleKind === 'PREP' || ev.scheduleKind === 'FREE') {
      availablePrep.push(item);
    } else if (ev.scheduleKind === 'DUTY_OFFICE') {
      availableOffice.push(item);
    } else {
      availablePrep.push(item);
    }
  });

  const sortByRl = (a, b) => (b.rl.rlScore - a.rl.rlScore) || a.name.localeCompare(b.name);
  [availablePrep, availableOffice, availableDuty, availableLunch, busyTeaching, exempt].forEach(list => list.sort(sortByRl));

  return {
    period: p,
    periodLabel: periodLabel_(p),
    dateStr: day,
    bellCycle: typeof resolveBellCycleForDate_ === 'function' ? resolveBellCycleForDate_(day) : null,
    openSlots: openSlotsForPeriod.map(s => ({
      offerId: s.offerId, absentTeacher: s.absentTeacher, location: s.location, periodLabel: s.periodLabel
    })),
    availablePrep: availablePrep,
    availableDuty: availableDuty,
    availableOffice: availableOffice,
    availableLunch: availableLunch,
    busyTeaching: busyTeaching,
    absentOrCovering: absentOrCovering,
    exempt: exempt
  };
}
