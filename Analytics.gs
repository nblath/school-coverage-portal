/**
 * School Coverage Portal — Objective Analytics & System Diagnostics (`Analytics.gs`)
 *
 * Strictly Objective Analytics:
 * - RULE 4: Keep analytics strictly objective. Total periods covered YTD, department load,
 *   period frequency, and last coverage date.
 * - NEVER deduct points or penalize teachers for being absent.
 * - NEVER include gamified rewards, tiers, badges, or leaderboards.
 */

function schoolYearStart_(today) {
  const parts = today.split('-').map(Number);
  const startYear = parts[1] >= SCHOOL_YEAR_START_MONTH ? parts[0] : parts[0] - 1;
  return startYear + '-' + ('0' + SCHOOL_YEAR_START_MONTH).slice(-2) + '-01';
}

function shiftDate_(dateStr, days) {
  const parts = dateStr.split('-').map(Number);
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}

function periodRank_(p) {
  const norm = normPeriod_(p);
  if (norm === 'HR') return 0;
  const n = parseInt(norm, 10);
  return isNaN(n) ? 99 : n;
}

/**
 * Pure aggregation over archived + active slots. Only counts coverages actually performed.
 */
function buildAnalytics_(archiveSlots, activeSlots, roster, today) {
  const start = schoolYearStart_(today);
  const last30Start = shiftDate_(today, -29);
  const seen = {};
  const records = [];
  archiveSlots.concat(activeSlots).forEach(s => {
    if (!s.offerId || seen[s.offerId]) return;
    seen[s.offerId] = true;
    if (!s.dateStr || s.dateStr < start || s.dateStr > today) return;
    records.push(s);
  });

  const teachers = {};
  roster.list.forEach(t => {
    teachers[t.email] = {
      email: t.email,
      name: t.name,
      department: t.department,
      inRoster: true,
      total: 0,
      last30: 0,
      periodCounts: {},
      lastCoverageDate: ''
    };
  });

  const periodTotals = {};
  PERIODS.forEach(p => {
    periodTotals[p] = { period: p, label: periodLabel_(p), needs: 0, filled: 0 };
  });

  let filled = 0;
  records.forEach(r => {
    if (!periodTotals[r.period]) {
      periodTotals[r.period] = { period: r.period, label: periodLabel_(r.period), needs: 0, filled: 0 };
    }
    periodTotals[r.period].needs++;
    if (r.isOpen) return;
    filled++;
    periodTotals[r.period].filled++;
    let t = teachers[r.coveringEmail];
    if (!t) {
      t = teachers[r.coveringEmail] = {
        email: r.coveringEmail,
        name: r.coveringName || r.coveringEmail,
        department: 'Not in roster',
        inRoster: false,
        total: 0,
        last30: 0,
        periodCounts: {},
        lastCoverageDate: ''
      };
    }
    t.total++;
    if (r.dateStr >= last30Start) t.last30++;
    t.periodCounts[r.period] = (t.periodCounts[r.period] || 0) + 1;
    if (r.dateStr > t.lastCoverageDate) t.lastCoverageDate = r.dateStr;
  });

  const teacherList = Object.keys(teachers).map(k => {
    const t = teachers[k];
    let best = '';
    let bestCount = 0;
    Object.keys(t.periodCounts).forEach(p => {
      const c = t.periodCounts[p];
      if (c > bestCount || (c === bestCount && periodRank_(p) < periodRank_(best))) {
        best = p;
        bestCount = c;
      }
    });
    t.mostFrequentPeriod = best;
    t.mostFrequentPeriodLabel = periodLabel_(best);
    t.mostFrequentPeriodCount = bestCount;
    return t;
  });

  const deptMap = {};
  teacherList.forEach(t => {
    const d = deptMap[t.department] || (deptMap[t.department] = {
      department: t.department,
      total: 0,
      last30: 0,
      teacherCount: 0
    });
    d.total += t.total;
    d.last30 += t.last30;
    d.teacherCount++;
  });

  const departments = Object.values(deptMap).map(d => ({
    department: d.department,
    teacherCount: d.teacherCount,
    total: d.total,
    last30: d.last30,
    avgPerTeacher: d.teacherCount ? Math.round((d.total / d.teacherCount) * 10) / 10 : 0
  })).sort((a, b) => b.total - a.total || a.department.localeCompare(b.department));

  return {
    today: today,
    schoolYearStart: start,
    summary: {
      totalNeeds: records.length,
      filled: filled,
      unfilled: records.length - filled,
      fillRate: records.length ? Math.round((filled / records.length) * 100) : 0
    },
    teachers: teacherList,
    departments: departments,
    periodTotals: Object.values(periodTotals).sort((a, b) => periodRank_(a.period) - periodRank_(b.period))
  };
}

/**
 * Returns objective YTD admin analytics. Guarded by VIEW_ADMIN_ANALYTICS permission.
 */
function getAdminAnalytics() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.VIEW_ADMIN_ANALYTICS, ctx);
  const syStart = schoolYearStart_(ctx.today);
  const archive = readSlotRows_(ctx.ss.getSheetByName(SHEETS.ARCHIVE), ctx.tz, ctx.roster, {
    minDateStr: syStart,
    maxDateStr: ctx.today
  });
  return buildAnalytics_(archive, ctx.slots, ctx.roster, ctx.today);
}

/**
 * Reads historical coverage records for past dates from Historical_Archive.
 * Accessible to all teachers and admins (VIEW_BOARD permission).
 */
function getHistoricalCoverage(dateStr) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  RBAC.requirePermission(user, PERMISSIONS.VIEW_BOARD, ctx);

  const day = isValidDateStr_(dateStr) ? String(dateStr) : ctx.today;
  const archiveSheet = ctx.ss.getSheetByName(SHEETS.ARCHIVE);
  const archiveSlots = readSlotRows_(archiveSheet, ctx.tz, ctx.roster, { dateStr: day });
  const seen = {};
  const matching = [];
  archiveSlots.forEach(s => {
    if (!s.offerId || seen[s.offerId]) return;
    seen[s.offerId] = true;
    matching.push({
      dateStr: s.dateStr,
      offerId: s.offerId,
      absentTeacher: s.absentTeacher,
      period: s.period,
      periodLabel: periodLabel_(s.period),
      location: s.location,
      coveringEmail: s.coveringEmail,
      coveringName: s.coveringName,
      isOpen: s.isOpen,
      isArchived: true
    });
  });

  return {
    dateStr: day,
    slots: matching
  };
}

/**
 * Admin Action: exports flat records for CSV download. Guarded by EXPORT_PAYROLL_CSV.
 */
function getCoverageExportData(startDate, endDate) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.EXPORT_PAYROLL_CSV, ctx);

  const start = isValidDateStr_(startDate) ? String(startDate) : schoolYearStart_(ctx.today);
  const end = isValidDateStr_(endDate) ? String(endDate) : ctx.today;
  const archive = readSlotRows_(ctx.ss.getSheetByName(SHEETS.ARCHIVE), ctx.tz, ctx.roster, {
    minDateStr: start,
    maxDateStr: end
  });
  const seen = {};
  const records = [];

  archive.concat(ctx.slots).forEach(s => {
    if (!s.offerId || seen[s.offerId]) return;
    seen[s.offerId] = true;
    if (s.dateStr >= start && s.dateStr <= end) {
      records.push({
        date: s.dateStr,
        period: s.period,
        periodLabel: periodLabel_(s.period),
        absentTeacher: s.absentTeacher,
        location: s.location,
        status: s.isOpen ? 'OPEN' : 'COVERED',
        coveringTeacher: s.isOpen ? '' : s.coveringName,
        coveringEmail: s.isOpen ? '' : s.coveringEmail,
        department: s.isOpen ? '' : (ctx.roster.byEmail[s.coveringEmail]?.department || '')
      });
    }
  });

  return records.sort((a, b) => a.date.localeCompare(b.date) || periodRank_(a.period) - periodRank_(b.period));
}

/**
 * Admin Diagnostic: Returns health status of tabs, formulas, and triggers. Guarded by SYSTEM_MAINTENANCE.
 */
function getSystemHealthStatus() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);
  const ss = ctx.ss;

  const sheetsInfo = {};
  [SHEETS.VIEW, SHEETS.STATS, SHEETS.ROSTER, SHEETS.ARCHIVE, SHEETS.EVENT_LOG].forEach(name => {
    const sh = ss.getSheetByName(name);
    sheetsInfo[name] = sh ? {
      exists: true,
      rows: sh.getLastRow(),
      cols: sh.getLastColumn(),
      hidden: sh.isSheetHidden()
    } : { exists: false, rows: 0, cols: 0, hidden: false };
  });

  let autoArchiveActive = true;
  try {
    const props = PropertiesService.getScriptProperties();
    if (props && props.getProperty('AUTO_ARCHIVE_ENABLED') === 'false') autoArchiveActive = false;
  } catch (_e) {
    autoArchiveActive = true;
  }
  const eventLogRowCount = Math.max(0, (sheetsInfo[SHEETS.EVENT_LOG] ? sheetsInfo[SHEETS.EVENT_LOG].rows : 1) - 1);
  const archivedSlotCount = Math.max(0, (sheetsInfo[SHEETS.ARCHIVE] ? sheetsInfo[SHEETS.ARCHIVE].rows : 1) - 1);
  const rosterBackupMeta = typeof getRosterBackupMeta_ === 'function' ? getRosterBackupMeta_() : null;

  return {
    ok: Object.values(sheetsInfo).every(s => s.exists),
    version: typeof PORTAL_VERSION !== 'undefined' ? PORTAL_VERSION : '1.1.0',
    installedSchemaVersion: (typeof getInstalledSchemaVersion_ === 'function' && getInstalledSchemaVersion_()) || (typeof PORTAL_VERSION !== 'undefined' ? PORTAL_VERSION : '1.1.0'),
    updateRepo: typeof DEFAULT_UPDATE_REPO !== 'undefined' ? DEFAULT_UPDATE_REPO : 'nblath/school-coverage-portal',
    timezone: ctx.tz,
    today: ctx.today,
    sheets: sheetsInfo,
    triggerInstalled: autoArchiveActive,
    teacherCount: ctx.roster.list.length,
    activeSlotCount: ctx.slots.length,
    eventLogRowCount: eventLogRowCount,
    archivedSlotCount: archivedSlotCount,
    compactionRecommended: eventLogRowCount > 250,
    hasRosterBackup: Boolean(rosterBackupMeta),
    rosterBackupMeta: rosterBackupMeta,
    currentUser: admin
  };
}

/**
 * Admin Action: re-runs setupWorkbook() safely from the web app. Guarded by SYSTEM_MAINTENANCE.
 */
function adminRepairWorkbook() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);
  const msg = setupWorkbook();
  return { ok: true, message: msg };
}

/**
 * Admin Action: triggers midnightArchiveAndReset() on demand from the web app. Guarded by SYSTEM_MAINTENANCE.
 */
function adminRunArchiveNow() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);
  const msg = midnightArchiveAndReset();
  return { ok: true, message: msg || 'Nightly archive completed successfully.' };
}
