/**
 * School Coverage Portal — Bell Schedule Cycle & Lab Period Resolution (`BellCycle.gs`)
 */

const BELL_CYCLE_PROP_KEY_ = 'PORTAL_BELL_CYCLE_V1';
const BELL_CYCLE_MODES_ = Object.freeze({ MON_FRI: 'MON_FRI', A_B: 'A_B', A_B_C: 'A_B_C', DAY_1_6: 'DAY_1_6' });
const CYCLE_SEQUENCES_ = Object.freeze({ A_B: ['A', 'B'], A_B_C: ['A', 'B', 'C'], DAY_1_6: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'] });
const RULE_TOKEN_ALIASES_ = Object.freeze({
  MON: 'MON', M: 'MON', MONDAY: 'MON', TUE: 'TUE', TU: 'TUE', TUES: 'TUE', TUESDAY: 'TUE',
  WED: 'WED', W: 'WED', WEDNESDAY: 'WED', THU: 'THU', TH: 'THU', THUR: 'THU', THURS: 'THU', THURSDAY: 'THU',
  FRI: 'FRI', F: 'FRI', FRIDAY: 'FRI', A: 'A', 'DAY A': 'A', 'A DAY': 'A', B: 'B', 'DAY B': 'B', 'B DAY': 'B',
  C: 'C', 'DAY C': 'C', 'C DAY': 'C', D1: 'D1', 'DAY 1': 'D1', D2: 'D2', 'DAY 2': 'D2', D3: 'D3', 'DAY 3': 'D3',
  D4: 'D4', 'DAY 4': 'D4', D5: 'D5', 'DAY 5': 'D5', D6: 'D6', 'DAY 6': 'D6',
  DEFAULT: 'DEFAULT', OTHER: 'DEFAULT', ELSE: 'DEFAULT', REST: 'DEFAULT', ALL: 'DEFAULT'
});

function sanitizeBellCycleConfig_(cfg) {
  const validModes = [BELL_CYCLE_MODES_.MON_FRI, BELL_CYCLE_MODES_.A_B, BELL_CYCLE_MODES_.A_B_C, BELL_CYCLE_MODES_.DAY_1_6];
  const mode = (cfg && validModes.indexOf(cfg.mode) !== -1) ? cfg.mode : BELL_CYCLE_MODES_.MON_FRI;
  const anchorDate = (cfg && isValidDateStr_(cfg.anchorDate)) ? String(cfg.anchorDate) : todayStr_();
  const validCycles = ['A', 'B', 'C', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'];
  const anchorCycle = (cfg && validCycles.indexOf(String(cfg.anchorCycle).toUpperCase()) !== -1)
    ? String(cfg.anchorCycle).toUpperCase() : (mode === BELL_CYCLE_MODES_.DAY_1_6 ? 'D1' : 'A');

  const skipDates = [];
  if (cfg && Array.isArray(cfg.skipDates)) {
    const seen = new Set();
    cfg.skipDates.forEach(d => {
      const s = String(d || '').trim();
      if (isValidDateStr_(s) && !seen.has(s) && skipDates.length < 120) { seen.add(s); skipDates.push(s); }
    });
  }
  skipDates.sort();

  const dateOverrides = {};
  if (cfg && cfg.dateOverrides && typeof cfg.dateOverrides === 'object') {
    Object.keys(cfg.dateOverrides).forEach(d => {
      if (!isValidDateStr_(d)) return;
      const v = cfg.dateOverrides[d];
      if (v == null || v === '') return;
      const code = String(v).trim().toUpperCase();
      if (validCycles.indexOf(code) !== -1 && Object.keys(dateOverrides).length < 180) dateOverrides[d] = code;
    });
  }

  const mpNum = parseInt(cfg && cfg.maxPeriods, 10);
  const maxPeriods = String(isNaN(mpNum) ? 9 : Math.max(1, Math.min(16, mpNum)));
  const hdNum = parseInt(cfg && cfg.halfDayMaxPeriod, 10);
  const halfDayMaxPeriod = String(Math.max(1, Math.min(Math.max(1, Number(maxPeriods) - 1), isNaN(hdNum) ? 4 : hdNum)));
  const halfDayDismissalMode = (cfg && String(cfg.halfDayDismissalMode).toUpperCase() === 'SHORTENED_ALL')
    ? 'SHORTENED_ALL' : 'DISMISS_PM';
  const includeHomeroom = !(cfg && (cfg.includeHomeroom === false || String(cfg.includeHomeroom) === 'false'));

  const halfDayDates = [];
  if (cfg && Array.isArray(cfg.halfDayDates)) {
    const seenHalf = new Set();
    cfg.halfDayDates.forEach(d => {
      const s = String(d || '').trim();
      if (isValidDateStr_(s) && !seenHalf.has(s) && halfDayDates.length < 120) { seenHalf.add(s); halfDayDates.push(s); }
    });
  }
  halfDayDates.sort();

  return {
    mode: mode, anchorDate: anchorDate, anchorCycle: anchorCycle, skipDates: skipDates,
    dateOverrides: dateOverrides, maxPeriods: maxPeriods, includeHomeroom: includeHomeroom,
    halfDayMaxPeriod: halfDayMaxPeriod, halfDayDismissalMode: halfDayDismissalMode, halfDayDates: halfDayDates
  };
}

function getActivePeriodKeys_(optCfg) {
  const cfg = optCfg || getBellCycleConfig_();
  const hasOpt = !!(optCfg && typeof optCfg === 'object');
  const ps = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : null;
  const rawMax = (hasOpt && optCfg.maxPeriods !== undefined && optCfg.maxPeriods !== '')
    ? optCfg.maxPeriods : ((ps && ps.maxPeriods) || cfg.maxPeriods || '9');
  const maxP = Math.max(1, Math.min(16, parseInt(rawMax, 10) || 9));
  const incHr = (hasOpt && optCfg.includeHomeroom !== undefined)
    ? (optCfg.includeHomeroom !== false && String(optCfg.includeHomeroom) !== 'false')
    : (ps ? ps.includeHomeroom !== false : cfg.includeHomeroom !== false);
  const out = incHr ? ['HR'] : [];
  for (let i = 1; i <= maxP; i++) out.push(String(i));
  return out;
}

let _memoBellRaw_ = undefined;
let _memoBellCfg_ = null;
const _memoCellRules_ = {};

function clearBellCycleMemo_() {
  _memoBellRaw_ = undefined;
  _memoBellCfg_ = null;
  Object.keys(_memoCellRules_).forEach(k => delete _memoCellRules_[k]);
}

function getBellCycleConfig_() {
  if (_memoBellCfg_) return _memoBellCfg_;
  const raw = PropertiesService.getScriptProperties().getProperty(BELL_CYCLE_PROP_KEY_);
  if (raw === _memoBellRaw_ && _memoBellCfg_) return _memoBellCfg_;
  let parsed = null;
  if (raw) {
    try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
  }
  _memoBellRaw_ = raw;
  _memoBellCfg_ = sanitizeBellCycleConfig_(parsed || {});
  return _memoBellCfg_;
}

function saveBellCycleConfig_(patch) {
  const current = getBellCycleConfig_();
  const merged = Object.assign({}, current, patch || {});
  if (patch && patch.dateOverrides && typeof patch.dateOverrides === 'object') {
    const newOverrides = Object.assign({}, current.dateOverrides || {});
    Object.keys(patch.dateOverrides).forEach(d => {
      const v = patch.dateOverrides[d];
      if (v == null || v === '') delete newOverrides[d];
      else newOverrides[d] = v;
    });
    merged.dateOverrides = newOverrides;
  }
  if (patch && isValidDateStr_(patch.toggleHalfDayDate)) {
    const tDate = String(patch.toggleHalfDayDate).trim();
    const existing = Array.isArray(current.halfDayDates) ? current.halfDayDates.slice() : [];
    const idx = existing.indexOf(tDate);
    if (idx !== -1) {
      existing.splice(idx, 1);
    } else {
      existing.push(tDate);
    }
    merged.halfDayDates = existing;
  }
  const sanitized = sanitizeBellCycleConfig_(merged);
  const rawJson = JSON.stringify(sanitized);
  PropertiesService.getScriptProperties().setProperty(BELL_CYCLE_PROP_KEY_, rawJson);
  _memoBellRaw_ = rawJson;
  _memoBellCfg_ = sanitized;
  if (typeof publishBoardRevision_ === 'function') publishBoardRevision_();
  return sanitized;
}

function countSchoolDaysBetween_(startDateStr, endDateStr, skipSet) {
  if (startDateStr === endDateStr) return 0;
  if (!isValidDateStr_(startDateStr) || !isValidDateStr_(endDateStr)) return 0;
  const skip = skipSet instanceof Set ? skipSet : new Set(skipSet || []);
  const forward = startDateStr < endDateStr;
  let count = 0;
  const cur = new Date(startDateStr + 'T12:00:00Z');
  const targetTime = new Date(endDateStr + 'T12:00:00Z').getTime();

  while (forward ? cur.getTime() < targetTime : cur.getTime() > targetTime) {
    cur.setUTCDate(cur.getUTCDate() + (forward ? 1 : -1));
    const day = cur.getUTCDay();
    if (day === 0 || day === 6) continue;
    const iso = cur.toISOString().slice(0, 10);
    if (skip.has(iso)) continue;
    count += forward ? 1 : -1;
  }
  return count;
}

function resolveBellCycleForDate_(dateStr, optCfg) {
  const cfg = optCfg || getBellCycleConfig_();
  const d = isValidDateStr_(dateStr) ? String(dateStr) : todayStr_();
  const weekdayCode = typeof dateWeekdayCode_ === 'function'
    ? dateWeekdayCode_(d) : ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][new Date(d + 'T12:00:00Z').getUTCDay()];
  const shortDays = { MON: 'Mon', TUE: 'Tue', WED: 'Wed', THU: 'Thu', FRI: 'Fri', SAT: 'Sat', SUN: 'Sun' };
  const shortDay = shortDays[weekdayCode] || weekdayCode;
  const override = cfg.dateOverrides && cfg.dateOverrides[d] ? String(cfg.dateOverrides[d]).toUpperCase() : '';

  let cycleCode = '';
  if (override) {
    cycleCode = override;
  } else if (cfg.mode !== BELL_CYCLE_MODES_.MON_FRI && CYCLE_SEQUENCES_[cfg.mode]) {
    const seq = CYCLE_SEQUENCES_[cfg.mode];
    const anchorIdx = Math.max(0, seq.indexOf(cfg.anchorCycle));
    const delta = countSchoolDaysBetween_(cfg.anchorDate || d, d, new Set(cfg.skipDates || []));
    const idx = ((anchorIdx + delta) % seq.length + seq.length) % seq.length;
    cycleCode = seq[idx];
  } else {
    cycleCode = weekdayCode;
  }

  let cycleLabel = shortDay;
  if (cycleCode.startsWith('D') && cycleCode.length > 1) {
    cycleLabel = 'Day ' + cycleCode.slice(1);
  } else if (cycleCode === 'A' || cycleCode === 'B' || cycleCode === 'C') {
    cycleLabel = cycleCode + ' Day';
  }

  let badgeLabel = shortDay + ' (M–F)';
  if (cycleCode !== weekdayCode) {
    const prefix = (cycleCode.startsWith('D') && cycleCode.length > 1) ? ('Day ' + cycleCode.slice(1)) : (cycleCode + ' Day');
    badgeLabel = prefix + ' · ' + shortDay;
  }

  const hasOpt = !!(optCfg && typeof optCfg === 'object');
  const portalSettings = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : null;
  const rawMax = (hasOpt && optCfg.maxPeriods !== undefined && optCfg.maxPeriods !== '')
    ? optCfg.maxPeriods : ((portalSettings && portalSettings.maxPeriods) || cfg.maxPeriods || '9');
  const totalPeriods = Math.max(1, Math.min(16, parseInt(rawMax, 10) || 9));
  const includeHomeroom = (hasOpt && optCfg.includeHomeroom !== undefined)
    ? (optCfg.includeHomeroom !== false && String(optCfg.includeHomeroom) !== 'false')
    : (portalSettings ? portalSettings.includeHomeroom !== false : cfg.includeHomeroom !== false);
  const maxPStr = (hasOpt && optCfg.halfDayMaxPeriod !== undefined && optCfg.halfDayMaxPeriod !== '')
    ? optCfg.halfDayMaxPeriod : ((portalSettings && portalSettings.halfDayMaxPeriod) || cfg.halfDayMaxPeriod || '4');
  const maxP = Math.max(1, Math.min(Number(maxPStr) || 4, Math.max(1, totalPeriods - 1)));
  const dismissalMode = (hasOpt && optCfg.halfDayDismissalMode !== undefined && optCfg.halfDayDismissalMode !== '')
    ? (String(optCfg.halfDayDismissalMode).toUpperCase() === 'SHORTENED_ALL' ? 'SHORTENED_ALL' : 'DISMISS_PM')
    : ((portalSettings && portalSettings.halfDayDismissalMode) || cfg.halfDayDismissalMode || 'DISMISS_PM');
  const isHalfDay = Array.isArray(cfg.halfDayDates) && cfg.halfDayDates.indexOf(d) !== -1;
  const amStart = includeHomeroom ? 'HR' : 'P1';
  const halfDayLabel = isHalfDay ? (dismissalMode === 'SHORTENED_ALL' ? 'Half-Day (Shortened P1–P' + totalPeriods + ')' : 'Half-Day (' + amStart + '–P' + maxP + ')') : '';
  if (isHalfDay) {
    badgeLabel += ' · 🕒 ' + halfDayLabel;
  }

  return {
    dateStr: d, mode: cfg.mode, weekdayCode: weekdayCode, shortDay: shortDay,
    cycleCode: cycleCode, cycleLabel: cycleLabel, badgeLabel: badgeLabel, isOverride: !!override,
    isHalfDay: isHalfDay, maxPeriods: String(totalPeriods), includeHomeroom: includeHomeroom,
    activePeriods: getActivePeriodKeys_(optCfg), halfDayMaxPeriod: String(maxP),
    halfDayDismissalMode: dismissalMode, halfDayLabel: halfDayLabel,
    amRangeLabel: amStart + '–P' + maxP,
    pmRangeLabel: maxP >= totalPeriods ? 'None' : ('P' + (maxP + 1) + '–P' + totalPeriods)
  };
}

function isPeriodDismissedOnDate_(period, dateStr, optCfg) {
  const p = normPeriod_(period);
  const info = resolveBellCycleForDate_(dateStr, optCfg);
  if (p === 'HR') return !info.includeHomeroom;
  const pNum = parseInt(p, 10);
  if (isNaN(pNum)) return false;
  if (pNum > (parseInt(info.maxPeriods, 10) || 9)) return true;
  if (!info.isHalfDay || info.halfDayDismissalMode === 'SHORTENED_ALL') return false;
  return pNum > (parseInt(info.halfDayMaxPeriod, 10) || 4);
}

function evaluateTeacherHalfDayAbsence_(teacher, email, slot, sameDayOthers) {
  const isTeacherAbsentRow = s => s.absentEmail === email || (teacher && s.absentTeacher && s.absentTeacher.toLowerCase() === teacher.name.toLowerCase());
  const absentThisPeriod = isTeacherAbsentRow(slot) || sameDayOthers.some(s => s.period === slot.period && isTeacherAbsentRow(s));
  if (absentThisPeriod) {
    return { absent: true, message: 'Listed as absent during ' + periodLabel_(slot.period) + '.', shortLabel: 'Absent This Period' };
  }
  const myAbsentSlots = sameDayOthers.filter(isTeacherAbsentRow);
  if (!myAbsentSlots.length) return null;
  const info = resolveBellCycleForDate_(slot.dateStr);
  const cutoff = parseInt(info.halfDayMaxPeriod, 10) || 4;
  const isAmPeriod = p => { const n = normPeriod_(p); return n === 'HR' || (parseInt(n, 10) <= cutoff); };
  const allPostedAm = myAbsentSlots.every(s => isAmPeriod(s.period));
  const allPostedPm = myAbsentSlots.every(s => !isAmPeriod(s.period));
  if (teacher && teacher.periods && (allPostedAm || allPostedPm)) {
    let hasUnpostedSameHalfClass = false;
    let hasUnpostedOppositeClass = false;
    const maxP = parseInt(info.maxPeriods, 10) || 9;
    const scanKeys = info.includeHomeroom ? ['HR'] : [];
    for (let k = 1; k <= maxP; k++) scanKeys.push(String(k));
    for (let idx = 0; idx < scanKeys.length; idx++) {
      const pk = scanKeys[idx];
      if (isPeriodDismissedOnDate_(pk, slot.dateStr)) continue;
      const isAmK = isAmPeriod(pk);
      const inSameHalf = (allPostedAm && isAmK) || (allPostedPm && !isAmK);
      const val = resolveTeacherPeriodOnDate_(teacher, pk, slot.dateStr);
      if (classifyScheduleValue_(val) === 'CLASS' && !myAbsentSlots.some(s => normPeriod_(s.period) === pk)) {
        if (inSameHalf) hasUnpostedSameHalfClass = true;
        else hasUnpostedOppositeClass = true;
      }
    }
    if (!hasUnpostedSameHalfClass && hasUnpostedOppositeClass) {
      const targetIsAm = isAmPeriod(slot.period);
      if (allPostedAm && !targetIsAm) return null; // Only absent in AM; in building for PM!
      if (allPostedPm && targetIsAm) return null;  // Only absent in PM; in building for AM!
      const halfTag = allPostedAm ? ('AM Half-Day ' + info.amRangeLabel) : ('PM Half-Day ' + info.pmRangeLabel);
      return { absent: true, message: 'Listed as absent for ' + halfTag + ' (' + slot.dateStr + ') — unavailable during this half-day.', shortLabel: 'Absent (' + (allPostedAm ? 'AM' : 'PM') + ' Half-Day)' };
    }
  }
  return { absent: true, message: 'Listed as absent today (' + slot.dateStr + ') — unavailable for coverage.', shortLabel: 'Absent Today' };
}

function parsePeriodCellRules_(rawCell) {
  const raw = String(rawCell == null ? '' : rawCell).trim();
  if (!raw) return { rawValue: '', hasRules: false, hasLab: false, segments: [] };
  if (_memoCellRules_[raw]) return _memoCellRules_[raw];
  if (raw.indexOf(':') === -1) {
    const isLabFast = /\bLAB\b/i.test(raw);
    const resFast = {
      rawValue: raw, hasRules: false, hasLab: isLabFast,
      segments: [{ tokens: ['ALL'], label: 'Daily', value: raw, kind: classifyScheduleValue_(raw), isLab: isLabFast }]
    };
    _memoCellRules_[raw] = resFast;
    return resFast;
  }
  const parts = raw.split(/\s*(?:\/|;)\s*/).filter(Boolean);
  const parsedParts = [];
  let hasRules = false;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const m = part.match(/^([A-Za-z0-9,\s]+):\s*(.+)$/);
    if (m) {
      const rawTokens = m[1].split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
      const allAliases = rawTokens.length > 0 && rawTokens.every(t => Object.prototype.hasOwnProperty.call(RULE_TOKEN_ALIASES_, t));
      if (allAliases) {
        hasRules = true;
        const tokens = Array.from(new Set(rawTokens.map(t => RULE_TOKEN_ALIASES_[t])));
        parsedParts.push({ tokens: tokens, value: m[2].trim(), isExplicit: true });
        continue;
      }
    }
    parsedParts.push({ tokens: null, value: part.trim(), isExplicit: false });
  }

  if (!hasRules) {
    const isLab = /\bLAB\b/i.test(raw);
    const resPlain = {
      rawValue: raw, hasRules: false, hasLab: isLab,
      segments: [{ tokens: ['ALL'], label: 'Daily', value: raw, kind: classifyScheduleValue_(raw), isLab: isLab }]
    };
    _memoCellRules_[raw] = resPlain;
    return resPlain;
  }

  const segments = [];
  for (let j = 0; j < parsedParts.length; j++) {
    const p = parsedParts[j];
    const tokens = p.isExplicit ? p.tokens : ['DEFAULT'];
    const val = p.value;
    const isLab = /\bLAB\b/i.test(val);
    const kind = classifyScheduleValue_(val);
    const label = tokens.indexOf('DEFAULT') !== -1 ? 'Other Days' : (tokens.indexOf('ALL') !== -1 ? 'Daily' : tokens.join(', '));
    segments.push({ tokens: tokens, label: label, value: val, kind: kind, isLab: isLab });
  }

  if (!segments.some(s => s.tokens.indexOf('DEFAULT') !== -1)) {
    segments.push({ tokens: ['DEFAULT'], label: 'Other Days', value: 'PREP', kind: 'PREP', isLab: false });
  }

  const resRule = { rawValue: raw, hasRules: true, hasLab: segments.some(s => s.isLab), segments: segments };
  _memoCellRules_[raw] = resRule;
  return resRule;
}

function resolveTeacherPeriodMeta_(teacher, period, dateStr, optCfg) {
  const p = normPeriod_(period);
  const raw = (teacher && teacher.periods && teacher.periods[p]) ? String(teacher.periods[p]) : '';
  const parsed = parsePeriodCellRules_(raw);
  const cycleInfo = resolveBellCycleForDate_(dateStr, optCfg);
  if (!parsed.hasRules) {
    return {
      rawValue: raw, value: raw, kind: classifyScheduleValue_(raw),
      hasRules: false, isLab: parsed.hasLab, matchedToken: null, cycleInfo: cycleInfo, segments: parsed.segments
    };
  }

  const activeTokens = [cycleInfo.weekdayCode, cycleInfo.cycleCode];
  if (cycleInfo.mode === BELL_CYCLE_MODES_.MON_FRI && !cycleInfo.isOverride) {
    if (cycleInfo.weekdayCode === 'MON' || cycleInfo.weekdayCode === 'WED' || cycleInfo.weekdayCode === 'FRI') {
      activeTokens.push('A');
    } else if (cycleInfo.weekdayCode === 'TUE' || cycleInfo.weekdayCode === 'THU') {
      activeTokens.push('B');
    }
  }

  let chosen = null;
  let matchedToken = null;
  for (let i = 0; i < parsed.segments.length; i++) {
    const seg = parsed.segments[i];
    const match = (seg.tokens || []).find(tk => activeTokens.indexOf(tk) !== -1);
    if (match) { chosen = seg; matchedToken = match; break; }
  }

  if (!chosen) {
    chosen = parsed.segments.find(seg => (seg.tokens || []).indexOf('DEFAULT') !== -1) || parsed.segments[parsed.segments.length - 1];
    matchedToken = (chosen && chosen.tokens && chosen.tokens[0]) || 'DEFAULT';
  }

  return {
    rawValue: raw, value: chosen.value, kind: chosen.kind, hasRules: true,
    isLab: chosen.isLab, hasLab: parsed.hasLab, matchedToken: matchedToken, cycleInfo: cycleInfo, segments: parsed.segments
  };
}

function resolveTeacherPeriodOnDate_(teacher, period, dateStr, optCfg) {
  const p = normPeriod_(period);
  const raw = (teacher && teacher.periods && teacher.periods[p]) ? String(teacher.periods[p]) : '';
  if (!raw || raw.indexOf(':') === -1) return raw;
  return resolveTeacherPeriodMeta_(teacher, p, dateStr, optCfg).value;
}

function getBellCycleStatus(dateStr) {
  requireUser_();
  return {
    config: getBellCycleConfig_(),
    status: resolveBellCycleForDate_(dateStr)
  };
}

function setBellCycleConfig(configObj) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_SCHEDULE, ctx);
  const saved = saveBellCycleConfig_(configObj || {});
  if (typeof getPortalSettings_ === 'function' && typeof savePortalSettingsToProps_ === 'function') {
    const curPs = getPortalSettings_();
    savePortalSettingsToProps_(Object.assign({}, curPs, {
      bellCycleMode: saved.mode, bellAnchorDate: saved.anchorDate, bellAnchorCycle: saved.anchorCycle,
      maxPeriods: saved.maxPeriods, includeHomeroom: saved.includeHomeroom,
      halfDayMaxPeriod: saved.halfDayMaxPeriod, halfDayDismissalMode: saved.halfDayDismissalMode
    }));
  }
  appendEvent_(ctx, [
    new Date(), ctx.today, 'BELL_CYCLE_' + Utilities.getUuid().slice(0, 8),
    'Bell Schedule Cycle', 'SETTINGS', 'Mode=' + saved.mode + ', Anchor=' + saved.anchorDate + ':' + saved.anchorCycle,
    ACTIONS.SETTINGS_UPDATE, admin, actorName_(ctx, admin)
  ]);
  refreshSlots_(ctx);
  return respond_(
    ctx, true, 'BELL_CYCLE_UPDATED',
    'Updated bell schedule rotation settings (' + saved.mode + ').',
    {
      bellCycleConfig: saved,
      bellCycle: resolveBellCycleForDate_((configObj && configObj.targetDate) || ctx.today, saved)
    }
  );
}
