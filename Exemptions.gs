/**
 * School Coverage Portal — Coverage Exemptions (`Exemptions.gs`)
 *
 * Date-ranged or indefinite coverage exemptions stored on Master_Schedule (cols O:Q)
 * with audit provenance appended to Event_Log (ACTIONS.EXEMPT / ACTIONS.UNEXEMPT).
 */

const WEEKDAY_CODES_ = Object.freeze(['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']);
const WEEKDAY_ORDER_ = Object.freeze(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
const WEEKDAY_NAMES_ = Object.freeze({
  SUN: 'Sundays', MON: 'Mondays', TUE: 'Tuesdays', WED: 'Wednesdays',
  THU: 'Thursdays', FRI: 'Fridays', SAT: 'Saturdays'
});
const WEEKDAY_SHORT_ = Object.freeze({
  SUN: 'Sun', MON: 'Mon', TUE: 'Tue', WED: 'Wed', THU: 'Thu', FRI: 'Fri', SAT: 'Sat'
});

function normalizeExemptDays_(input) {
  if (!input) return [];
  const rawList = Array.isArray(input) ? input : String(input).split(/[\s,|/]+/);
  const mapToken = tok => {
    const s = String(tok || '').trim().toUpperCase();
    if (!s) return '';
    if (s === '0' || s.indexOf('SUN') === 0) return 'SUN';
    if (s === '1' || s.indexOf('MON') === 0) return 'MON';
    if (s === '2' || s.indexOf('TUE') === 0) return 'TUE';
    if (s === '3' || s.indexOf('WED') === 0) return 'WED';
    if (s === '4' || s.indexOf('THU') === 0) return 'THU';
    if (s === '5' || s.indexOf('FRI') === 0) return 'FRI';
    if (s === '6' || s.indexOf('SAT') === 0) return 'SAT';
    return '';
  };
  const set = new Set(rawList.map(mapToken).filter(Boolean));
  const ordered = WEEKDAY_ORDER_.filter(code => set.has(code));
  if (ordered.length >= 7) return [];
  return ordered;
}

function parseExemptReasonAndDays_(rawReason, explicitDays) {
  let str = String(rawReason || '').trim();
  let parsedDays = [];
  const m = str.match(/^\[DAYS:([A-Z0-9,\s]+)\]\s*(.*)$/i);
  if (m) {
    parsedDays = normalizeExemptDays_(m[1]);
    str = m[2] || '';
  }
  const finalDays = (explicitDays !== undefined && explicitDays !== null)
    ? normalizeExemptDays_(explicitDays)
    : parsedDays;
  return {
    daysOfWeek: finalDays,
    reason: cleanText_(str, 200)
  };
}

function encodeExemptReasonWithDays_(reason, daysOfWeek) {
  const parsed = parseExemptReasonAndDays_(reason, daysOfWeek);
  const days = parsed.daysOfWeek;
  const clean = parsed.reason;
  if (!days.length) return clean;
  return cleanText_('[DAYS:' + days.join(',') + '] ' + clean, 200);
}

function formatExemptDaysLabel_(daysOfWeek) {
  if (!daysOfWeek || !daysOfWeek.length) return '';
  if (daysOfWeek.length === 1) {
    return (WEEKDAY_NAMES_[daysOfWeek[0]] || daysOfWeek[0]) + ' only';
  }
  return daysOfWeek.map(d => WEEKDAY_SHORT_[d] || d).join(', ') + ' only';
}

function encodeSubReasonWithDays_(note, daysOfWeek) {
  const days = normalizeExemptDays_(daysOfWeek);
  const finalDays = days.length ? days : ['MON', 'TUE', 'WED', 'THU', 'FRI'];
  const cleanNote = cleanText_(String(note || '').replace(/^\[SUB_DAYS:[^\]]*\]\s*/i, ''), 150) || 'Visiting Substitute';
  return cleanText_('[SUB_DAYS:' + finalDays.join(',') + '] ' + cleanNote, 200);
}

function parseSubAvailability_(teacher, refDateStr) {
  if (!teacher) return null;
  const rawReason = String(teacher.exemptReason || '').trim();
  const isSubRole = String(teacher.role || '').trim().toUpperCase() === 'SUB';
  const m = rawReason.match(/^\[SUB_DAYS:([A-Z0-9,\s]*)\]\s*(.*)$/i);
  if (!isSubRole && !m) return null;

  const parsedDays = m
    ? normalizeExemptDays_(m[1])
    : (Array.isArray(teacher.subDays) && teacher.subDays.length ? normalizeExemptDays_(teacher.subDays) : []);
  const daysOfWeek = parsedDays.length ? parsedDays : ['MON', 'TUE', 'WED', 'THU', 'FRI'];
  const note = cleanText_(m ? m[2] : rawReason, 150) || 'Building Substitute';
  const ref = isValidDateStr_(refDateStr) ? String(refDateStr) : todayStr_();
  const start = isValidDateStr_(teacher.exemptStart) ? String(teacher.exemptStart) : '';
  const until = isValidDateStr_(teacher.exemptUntil) ? String(teacher.exemptUntil) : '';
  const refDayCode = dateWeekdayCode_(ref);
  const inDateWindow = (!start || ref >= start) && (!until || ref <= until);
  const matchesWeekday = daysOfWeek.indexOf(refDayCode) !== -1;
  const availableOnDate = inDateWindow && matchesWeekday;
  const isAllWeekdays = daysOfWeek.length === 5 && ['MON', 'TUE', 'WED', 'THU', 'FRI'].every(d => daysOfWeek.indexOf(d) !== -1);
  const daysLabel = isAllWeekdays ? 'Mon–Fri' : daysOfWeek.map(d => WEEKDAY_SHORT_[d] || d).join(', ');

  return {
    isSub: true,
    daysOfWeek: daysOfWeek,
    daysLabel: daysLabel,
    startDate: start,
    untilDate: until,
    note: note,
    availableOnDate: availableOnDate
  };
}

function dateWeekdayCode_(dateStr) {
  if (!isValidDateStr_(dateStr)) return '';
  const idx = new Date(dateStr + 'T12:00:00Z').getUTCDay();
  return WEEKDAY_CODES_[idx] || '';
}

function addDaysIso_(dateStr, days) {
  const parts = String(dateStr).split('-').map(Number);
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + (Number(days) || 0)));
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}

/**
 * Builds a normalized Exemption object for a teacher relative to `refDateStr`,
 * or returns `null` if the teacher has no exemption configured.
 */
function buildExemptionObject_(teacher, refDateStr) {
  if (!teacher) return null;
  const subAvail = parseSubAvailability_(teacher, refDateStr);
  if (subAvail) {
    if (subAvail.availableOnDate) return null;
    const ref = isValidDateStr_(refDateStr) ? String(refDateStr) : todayStr_();
    return {
      email: teacher.email,
      name: teacher.name,
      start: subAvail.startDate || ref,
      until: subAvail.untilDate || '',
      indefinite: !subAvail.untilDate,
      daysOfWeek: subAvail.daysOfWeek,
      daysLabel: 'In: ' + subAvail.daysLabel,
      isRecurring: true,
      isSubOffDay: true,
      activeOnDate: true,
      reason: 'Substitute scheduled in building on ' + subAvail.daysLabel + (subAvail.note ? ' (' + subAvail.note + ')' : ''),
      state: 'ACTIVE',
      label: 'Sub Not In Building (In: ' + subAvail.daysLabel + ')'
    };
  }
  const rawStart = String(teacher.exemptStart || '').trim();
  const rawUntil = String(teacher.exemptUntil || '').trim();
  const parsed = parseExemptReasonAndDays_(teacher.exemptReason || '', teacher.exemptDays);
  const reason = parsed.reason;
  const daysOfWeek = parsed.daysOfWeek;

  if (!rawStart && !rawUntil && !reason) return null;

  const ref = isValidDateStr_(refDateStr) ? String(refDateStr) : todayStr_();
  const start = isValidDateStr_(rawStart) ? rawStart : ref;
  const until = isValidDateStr_(rawUntil) ? rawUntil : '';
  const indefinite = !until;

  let state = 'ACTIVE';
  if (ref < start) {
    state = 'UPCOMING';
  } else if (until && until < ref) {
    state = 'EXPIRED';
  }

  const refDayCode = dateWeekdayCode_(ref);
  const matchesWeekday = daysOfWeek.length === 0 || daysOfWeek.indexOf(refDayCode) !== -1;
  const activeOnDate = state === 'ACTIVE' && matchesWeekday;
  const daysLabel = formatExemptDaysLabel_(daysOfWeek);

  let label = 'Exempt indefinitely';
  if (state === 'UPCOMING') {
    label = until
      ? ('Exempt from ' + fmtDate_(start) + ' through ' + fmtDate_(until))
      : ('Exempt from ' + fmtDate_(start));
  } else if (state === 'EXPIRED') {
    label = 'Expired ' + fmtDate_(until);
  } else if (until) {
    label = 'Exempt through ' + fmtDate_(until);
  }
  if (daysLabel) {
    label += ' (' + daysLabel + ')';
  }

  return {
    email: teacher.email,
    name: teacher.name,
    start: start,
    until: until,
    indefinite: indefinite,
    daysOfWeek: daysOfWeek,
    daysLabel: daysLabel,
    isRecurring: daysOfWeek.length > 0,
    activeOnDate: activeOnDate,
    reason: reason,
    state: state,
    label: label
  };
}

/**
 * Returns the active Exemption object if `teacher` is exempt on `dateStr`
 * (including matching any recurring day-of-week filter), else `null`.
 */
function isTeacherExemptOnDate_(teacher, dateStr) {
  if (!teacher) return null;
  const d = isValidDateStr_(dateStr) ? String(dateStr) : todayStr_();
  const ex = buildExemptionObject_(teacher, d);
  if (!ex || ex.state !== 'ACTIVE' || !ex.activeOnDate) return null;
  return ex;
}

/**
 * Admin Action: Sets or updates a coverage exemption (date-ranged, recurring day-of-week, or indefinite).
 */
function setCoverageExemption(payload) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  const perm = (typeof PERMISSIONS !== 'undefined' && PERMISSIONS.MANAGE_EXEMPTIONS)
    ? PERMISSIONS.MANAGE_EXEMPTIONS
    : PERMISSIONS.MANAGE_ADMINS;
  RBAC.requirePermission(admin, perm, ctx);

  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid coverage exemption payload.');
  }

  const email = cleanText_(payload.email, 120).toLowerCase();
  const t = ctx.roster.byEmail[email];
  if (!t) {
    throw new Error('Teacher not found in Master_Schedule: ' + (payload.email || ''));
  }
  if (t.role === 'SUB' || (t.subSchedule && t.subSchedule.isSub) || /^\[SUB_DAYS:/i.test(String(t.exemptReason || ''))) {
    throw new Error('Substitute days-in-building are managed in the Master Schedule editor, not coverage exemptions.');
  }

  const start = payload.start ? String(payload.start).trim() : ctx.today;
  if (!isValidDateStr_(start)) {
    throw new Error('Invalid exemption start date (expected yyyy-MM-dd).');
  }

  let until = payload.until ? String(payload.until).trim() : '';
  if (!until && !payload.indefinite && payload.weeks && Number(payload.weeks) > 0) {
    const weeks = Math.max(1, Math.min(52, Math.round(Number(payload.weeks))));
    until = addDaysIso_(start, weeks * 7 - 1);
  }
  if (until && !isValidDateStr_(until)) {
    throw new Error('Invalid exemption end date (expected yyyy-MM-dd or blank for indefinite).');
  }
  if (until && until < start) {
    throw new Error('Exemption end date cannot be earlier than start date.');
  }
  if (until && until < ctx.today) {
    throw new Error('Exemption end date cannot be in the past.');
  }

  const rawDays = payload.daysOfWeek !== undefined ? payload.daysOfWeek : (payload.repeatDays !== undefined ? payload.repeatDays : payload.days);
  const parsedReason = parseExemptReasonAndDays_(payload.reason, rawDays);
  const reason = parsedReason.reason;
  const daysOfWeek = parsedReason.daysOfWeek;
  if (!reason) {
    throw new Error('Please provide a reason for the coverage exemption.');
  }

  t.exemptStart = start;
  t.exemptUntil = until;
  t.exemptDays = daysOfWeek;
  t.exemptReason = encodeExemptReasonWithDays_(reason, daysOfWeek);
  t.exemption = buildExemptionObject_(t, ctx.today);

  writeRosterRows_(ctx.ss, ctx.roster.list);
  const rosterSheet = ctx.ss.getSheetByName(SHEETS.ROSTER);
  ctx.roster = readRoster_(rosterSheet);
  const daysTag = (t.exemption && t.exemption.daysLabel) ? ' (' + t.exemption.daysLabel + ')' : '';
  appendEvent_(ctx, [
    new Date(),
    ctx.today,
    'EXEMPT_' + Utilities.getUuid().slice(0, 8),
    t.name,
    'ALL',
    start + ' to ' + (until || 'FOREVER') + daysTag + ' — ' + reason,
    ACTIONS.EXEMPT,
    admin,
    actorName_(ctx, admin)
  ]);

  return {
    ok: true,
    message: 'Saved coverage exemption for ' + t.name + ' (' + (t.exemption ? t.exemption.label : 'Saved') + ').',
    exemption: t.exemption,
    staffData: typeof getStaffAccessData_ === 'function' ? getStaffAccessData_(ctx) : getStaffAccessData()
  };
}

/**
 * Admin Action: Clears an existing coverage exemption for a roster teacher.
 */
function clearCoverageExemption(email) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  const perm = (typeof PERMISSIONS !== 'undefined' && PERMISSIONS.MANAGE_EXEMPTIONS)
    ? PERMISSIONS.MANAGE_EXEMPTIONS
    : PERMISSIONS.MANAGE_ADMINS;
  RBAC.requirePermission(admin, perm, ctx);

  const target = cleanText_(email, 120).toLowerCase();
  const t = ctx.roster.byEmail[target];
  if (!t) {
    throw new Error('Teacher not found in Master_Schedule: ' + (email || ''));
  }
  if (t.role === 'SUB' || (t.subSchedule && t.subSchedule.isSub) || /^\[SUB_DAYS:/i.test(String(t.exemptReason || ''))) {
    throw new Error('Substitute days-in-building are managed in the Master Schedule editor, not coverage exemptions.');
  }

  t.exemptStart = '';
  t.exemptUntil = '';
  t.exemptDays = [];
  t.exemptReason = '';
  t.exemption = null;

  writeRosterRows_(ctx.ss, ctx.roster.list);
  const rosterSheet = ctx.ss.getSheetByName(SHEETS.ROSTER);
  ctx.roster = readRoster_(rosterSheet);
  appendEvent_(ctx, [
    new Date(),
    ctx.today,
    'EXEMPT_' + Utilities.getUuid().slice(0, 8),
    t.name,
    'ALL',
    'Exemption cleared',
    ACTIONS.UNEXEMPT,
    admin,
    actorName_(ctx, admin)
  ]);

  return {
    ok: true,
    message: 'Cleared coverage exemption for ' + t.name + '.',
    staffData: typeof getStaffAccessData_ === 'function' ? getStaffAccessData_(ctx) : getStaffAccessData()
  };
}
