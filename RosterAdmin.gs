/**
 * School Coverage Portal — Master Schedule Editor & CSV/TSV Import (`RosterAdmin.gs`)
 *
 * Admin CRUD for Master_Schedule rows plus the guided import preview/merge wizard.
 * Writes reference data (roster rows) — not coverage state — so setValues() is allowed here.
 */

// ============================================================================
// Master Schedule UI Editor & Guided CSV/TSV Import & Merge Engine
// ============================================================================

function teacherToRow_(t, maxPeriodsOpt) {
  const email = sanitizeFormula_(cleanText_(t.email, 120).toLowerCase());
  const name = sanitizeFormula_(cleanText_(t.name, 100));
  const dept = sanitizeFormula_(cleanText_(t.department || 'General', 80));
  const hr = sanitizeFormula_(cleanText_(t.homeroom || (t.periods && t.periods.HR) || '', 60));
  const rUp = String(t.role || 'TEACHER').trim().toUpperCase();
  const role = (rUp === 'ADMIN' || rUp === 'SUB') ? rUp : 'TEACHER';
  const exemptStart = sanitizeFormula_(cleanText_(t.exemptStart || '', 20));
  const exemptUntil = sanitizeFormula_(cleanText_(t.exemptUntil || '', 20));
  const exemptReason = sanitizeFormula_(cleanText_(t.exemptReason || '', 200));
  const row = [email, name, dept, hr];
  for (let i = 1; i <= 9; i++) {
    const val = (t.periods && t.periods[String(i)]) || '';
    row.push(sanitizeFormula_(cleanText_(val, 100)));
  }
  row.push(role, exemptStart, exemptUntil, exemptReason);
  const maxP = Number(maxPeriodsOpt) || 9;
  for (let i = 10; i <= maxP; i++) {
    const val = (t.periods && t.periods[String(i)]) || '';
    row.push(sanitizeFormula_(cleanText_(val, 100)));
  }
  return row;
}

function writeRosterRows_(ss, teacherList) {
  const sheet = ensureSheet_(ss, SHEETS.ROSTER, HEADERS.Master_Schedule);
  sheet.getRange('O:P').setNumberFormat('@');
  const sorted = teacherList.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  let maxP = 9;
  sorted.forEach(t => {
    for (let i = 10; i <= 16; i++) {
      if (t && t.periods && String(t.periods[String(i)] || '').trim()) maxP = Math.max(maxP, i);
    }
  });
  const totalCols = 17 + (maxP - 9);
  const lr = sheet.getLastRow();
  if (lr > 1) {
    sheet.getRange(2, 1, lr - 1, Math.max(totalCols, sheet.getLastColumn() || 17)).clearContent();
  }
  if (sorted.length > 0) {
    const rows = sorted.map(t => teacherToRow_(t, maxP));
    sheet.getRange(2, 1, rows.length, totalCols).setValues(rows);
  }
  // Sync ADMIN role teachers with ADMIN_EMAILS property
  const propSet = new Set(getAdminEmailsFromProps_());
  sorted.forEach(t => {
    const em = String(t.email || '').trim().toLowerCase();
    if (!em) return;
    if (String(t.role || '').toUpperCase() === 'ADMIN') propSet.add(em);
  });
  saveAdminEmailsToProps_(Array.from(propSet));
  SpreadsheetApp.flush();
  if (typeof publishBoardRevision_ === 'function') publishBoardRevision_();
}

/**
 * Creates or updates a single teacher's schedule row in Master_Schedule from the web UI.
 */
function saveTeacherScheduleRow(teacherObj) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_SCHEDULE, ctx);

  if (!teacherObj || typeof teacherObj !== 'object') {
    throw new Error('Invalid teacher schedule payload.');
  }
  const rawEmail = cleanText_(teacherObj.email, 120).toLowerCase();
  const rawName = cleanText_(teacherObj.name, 100);
  const rUp = String(teacherObj.role || '').trim().toUpperCase();
  const isSubReq = rUp === 'SUB';
  let email = rawEmail;
  if (isSubReq && (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    if (!rawName) throw new Error('Please provide the substitute\'s full name.');
    const slug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') || 'substitute';
    email = 'sub.' + slug + '@no-email.local';
  } else if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Please provide a valid school email address.');
  }
  const name = rawName || email.split('@')[0];
  const dept = cleanText_(teacherObj.department, 80) || 'General';
  const hr = cleanText_(teacherObj.homeroom != null ? teacherObj.homeroom : (teacherObj.periods && teacherObj.periods.HR), 60);

  const list = ctx.roster.list.slice();
  const idx = list.findIndex(t => t.email === email);
  const existing = idx !== -1 ? list[idx] : null;

  const canManageAdmins = RBAC.hasPermission(admin, PERMISSIONS.MANAGE_ADMINS, ctx);
  const requestedRole = teacherObj.role !== undefined
    ? ((rUp === 'ADMIN' || rUp === 'SUB') ? rUp : 'TEACHER')
    : (existing ? (existing.role || 'TEACHER') : 'TEACHER');
  const oldRole = existing ? (existing.role || 'TEACHER') : 'TEACHER';
  const role = ((requestedRole === 'ADMIN' || oldRole === 'ADMIN') && requestedRole !== oldRole && !canManageAdmins) ? oldRole : requestedRole;

  const periods = { HR: hr };
  for (let i = 1; i <= 16; i++) {
    const val = cleanText_(teacherObj.periods && teacherObj.periods[String(i)], 100);
    if (i <= 9 || val) periods[String(i)] = val;
  }

  let exemptStart = teacherObj.exemptStart !== undefined
    ? cleanText_(teacherObj.exemptStart, 20)
    : (existing ? (existing.exemptStart || '') : '');
  let exemptUntil = teacherObj.exemptUntil !== undefined
    ? cleanText_(teacherObj.exemptUntil, 20)
    : (existing ? (existing.exemptUntil || '') : '');
  let exemptReason = teacherObj.exemptReason !== undefined
    ? cleanText_(teacherObj.exemptReason, 200)
    : (existing ? (existing.exemptReason || '') : '');

  if (role === 'SUB' && (teacherObj.subDays !== undefined || teacherObj.subStart !== undefined || teacherObj.subUntil !== undefined || teacherObj.subNote !== undefined)) {
    exemptStart = cleanText_(teacherObj.subStart !== undefined ? teacherObj.subStart : teacherObj.exemptStart, 20);
    exemptUntil = cleanText_(teacherObj.subUntil !== undefined ? teacherObj.subUntil : teacherObj.exemptUntil, 20);
    exemptReason = typeof encodeSubReasonWithDays_ === 'function'
      ? encodeSubReasonWithDays_(teacherObj.subNote || 'Visiting Substitute', teacherObj.subDays)
      : cleanText_(teacherObj.exemptReason, 200);
  }

  const updated = {
    email: email,
    name: name,
    department: dept,
    homeroom: hr,
    role: role,
    periods: periods,
    exemptStart: exemptStart,
    exemptUntil: exemptUntil,
    exemptReason: exemptReason
  };
  const isNew = idx === -1;
  if (isNew) list.push(updated);
  else list[idx] = updated;

  writeRosterRows_(ctx.ss, list);
  clearAdminCache_(email);

  appendEvent_(ctx, [
    new Date(),
    ctx.today,
    'ROSTER_' + Utilities.getUuid().slice(0, 8),
    name,
    'ROSTER',
    (isNew ? 'Added teacher to Master_Schedule (' : 'Updated schedule in Master_Schedule (') + dept + ', ' + email + ')',
    ACTIONS.ROSTER_EDIT,
    admin,
    actorName_(ctx, admin)
  ]);

  if ((role === 'ADMIN') !== (oldRole === 'ADMIN')) {
    appendEvent_(ctx, [
      new Date(),
      ctx.today,
      'RBAC_' + Utilities.getUuid().slice(0, 8),
      name,
      'RBAC',
      (role === 'ADMIN'
        ? 'Granted Portal Administrator role via Master_Schedule (' + email + ')'
        : 'Revoked Portal Administrator role via Master_Schedule (' + email + ')'),
      role === 'ADMIN' ? ACTIONS.GRANT_ADMIN : ACTIONS.REVOKE_ADMIN,
      admin,
      actorName_(ctx, admin)
    ]);
  }

  return {
    ok: true,
    isNew: isNew,
    message: (isNew ? 'Added ' : 'Updated ') + name + ' (' + email + ') in Master_Schedule.',
    scheduleData: getMasterScheduleData()
  };
}

const ROSTER_BACKUP_PROP_KEY_ = 'ROSTER_BACKUP_JSON';

function saveRosterBackupSnapshot_(ctx, actor, reason) {
  try {
    if (!ctx || !ctx.roster || !Array.isArray(ctx.roster.list) || !ctx.roster.list.length) return;
    const payload = {
      timestamp: Utilities.formatDate(new Date(), ctx.tz || 'America/New_York', 'yyyy-MM-dd HH:mm:ss'),
      actor: String(actor || ''),
      reason: String(reason || 'Roster modification'),
      teacherCount: ctx.roster.list.length,
      teachers: ctx.roster.list.map(t => ({
        email: t.email, name: t.name, department: t.department, homeroom: t.homeroom || '',
        role: t.role || 'TEACHER', periods: t.periods || {},
        exemptStart: t.exemptStart || '', exemptUntil: t.exemptUntil || '', exemptReason: t.exemptReason || ''
      }))
    };
    PropertiesService.getScriptProperties().setProperty(ROSTER_BACKUP_PROP_KEY_, JSON.stringify(payload));
  } catch (_e) {
    // Non-fatal if ScriptProperties quota exceeded
  }
}

function getRosterBackupMeta_() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty(ROSTER_BACKUP_PROP_KEY_);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.teachers) || !parsed.teachers.length) return null;
    return { timestamp: parsed.timestamp || '', actor: parsed.actor || '', reason: parsed.reason || '', teacherCount: parsed.teachers.length };
  } catch (_e) {
    return null;
  }
}

/**
 * Restores Master_Schedule from the most recent automatic pre-mutation snapshot backup.
 */
function restoreRosterBackup() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_SCHEDULE, ctx);

  const raw = PropertiesService.getScriptProperties().getProperty(ROSTER_BACKUP_PROP_KEY_);
  if (!raw) throw new Error('No Master_Schedule backup snapshot is available to restore.');
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch (_e) { throw new Error('Stored Master_Schedule backup snapshot is invalid.'); }
  if (!parsed || !Array.isArray(parsed.teachers) || !parsed.teachers.length) {
    throw new Error('Stored Master_Schedule backup snapshot is empty.');
  }

  writeRosterRows_(ctx.ss, parsed.teachers);
  appendEvent_(ctx, [
    new Date(),
    ctx.today,
    'RESTORE_' + Utilities.getUuid().slice(0, 8),
    'Master_Schedule',
    'ROSTER',
    'Restored ' + parsed.teachers.length + ' teachers from automatic backup (' + (parsed.timestamp || 'snapshot') + ')',
    ACTIONS.ROSTER_RESTORE,
    admin,
    actorName_(ctx, admin)
  ]);

  return {
    ok: true,
    restoredCount: parsed.teachers.length,
    message: 'Restored ' + parsed.teachers.length + ' teachers from automatic backup (' + (parsed.timestamp || 'recent') + ').',
    scheduleData: getMasterScheduleData()
  };
}

/**
 * Removes a teacher row from Master_Schedule.
 * Guards against accidentally deleting a teacher with active coverage/absence slots today.
 */
function deleteTeacherScheduleRow(email, options) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_SCHEDULE, ctx);

  const target = cleanText_(email, 120).toLowerCase();
  if (!target) throw new Error('Teacher email is required.');
  const existing = ctx.roster.byEmail[target];
  if (!existing) throw new Error('Teacher not found in Master_Schedule: ' + target);

  const hasActiveSlotToday = (ctx.slots || []).some(s =>
    s.dateStr === ctx.today &&
    (s.coveringEmail === target || s.absentEmail === target || s.absentTeacher.toLowerCase() === existing.name.toLowerCase())
  );
  if (hasActiveSlotToday && !(options && options.forceActiveDay === true)) {
    throw new Error(
      'Safety Block: ' + existing.name + ' has active coverage or absence slots scheduled today (' + ctx.today + '). ' +
      'Reassign or release their slots first before removing them from Master_Schedule.'
    );
  }

  saveRosterBackupSnapshot_(ctx, admin, 'Before deleting ' + existing.name);
  const remaining = ctx.roster.list.filter(t => t.email !== target);
  writeRosterRows_(ctx.ss, remaining);

  appendEvent_(ctx, [
    new Date(),
    ctx.today,
    'ROSTER_' + Utilities.getUuid().slice(0, 8),
    existing.name,
    'ROSTER',
    'Removed ' + existing.name + ' (' + target + ') from Master_Schedule',
    ACTIONS.ROSTER_DELETE,
    admin,
    actorName_(ctx, admin)
  ]);

  return {
    ok: true,
    message: 'Removed ' + existing.name + ' (' + target + ') from Master_Schedule (backup snapshot saved).',
    scheduleData: getMasterScheduleData()
  };
}

/**
 * Step 2 of Guided Import/Merge Wizard:
 * Compares CSV/TSV input against current Master_Schedule and returns cell-by-cell diffs.
 */
function previewScheduleImport(rawInput) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_SCHEDULE, ctx);

  const parsed = typeof rawInput === 'string'
    ? parseScheduleImportText_(rawInput)
    : { teachers: Array.isArray(rawInput) ? rawInput : [], errors: [], formatInfo: null };

  const toAdd = [];
  const toUpdate = [];
  const unchanged = [];
  const incomingEmails = new Set();

  const pushChange = (arr, field, oldVal, newVal) => {
    arr.push({ field: field, oldVal: oldVal, newVal: newVal, before: oldVal, after: newVal });
  };

  parsed.teachers.forEach(inc => {
    incomingEmails.add(inc.email);
    const cur = ctx.roster.byEmail[inc.email];
    if (!cur) {
      toAdd.push(inc);
      return;
    }
    const changes = [];
    if (cur.name !== inc.name) pushChange(changes, 'Name', cur.name, inc.name);
    if (cur.department !== inc.department) pushChange(changes, 'Department', cur.department, inc.department);
    if ((cur.homeroom || '') !== (inc.homeroom || '')) pushChange(changes, 'Homeroom', cur.homeroom || '—', inc.homeroom || '—');
    for (let p = 1; p <= 9; p++) {
      const pk = String(p);
      const oldP = (cur.periods && cur.periods[pk]) || '';
      const newP = (inc.periods && inc.periods[pk]) || '';
      if (oldP !== newP) pushChange(changes, 'P' + pk, oldP || 'Free', newP || 'Free');
    }
    if ((cur.role || 'TEACHER') !== (inc.role || 'TEACHER')) {
      pushChange(changes, 'Role', cur.role || 'TEACHER', inc.role || 'TEACHER');
    }

    if (changes.length > 0) {
      toUpdate.push({ email: inc.email, name: inc.name, department: inc.department, changes: changes, diffs: changes, teacher: inc, incoming: inc });
    } else {
      unchanged.push({ email: inc.email, name: inc.name, department: inc.department });
    }
  });

  const removedIfReplace = ctx.roster.list
    .filter(t => !incomingEmails.has(t.email))
    .map(t => ({ email: t.email, name: t.name, department: t.department }));

  return {
    ok: parsed.errors.length === 0 || parsed.teachers.length > 0,
    formatInfo: parsed.formatInfo || null,
    totalIncoming: parsed.teachers.length,
    addedCount: toAdd.length,
    updatedCount: toUpdate.length,
    unchangedCount: unchanged.length,
    removedIfReplaceCount: removedIfReplace.length,
    removedIfReplace: removedIfReplace,
    existingTotal: ctx.roster.list.length,
    added: toAdd,
    updated: toUpdate,
    unchanged: unchanged,
    errors: parsed.errors,
    summary: {
      totalParsed: parsed.teachers.length,
      toAdd: toAdd.length,
      toUpdate: toUpdate.length,
      unchanged: unchanged.length,
      removedIfReplace: removedIfReplace.length,
      errorCount: parsed.errors.length
    },
    diffs: { add: toAdd, update: toUpdate, unchanged: unchanged, errors: parsed.errors },
    parsedTeachers: parsed.teachers
  };
}

/**
 * Step 3 of Guided Import/Merge Wizard:
 * Applies the previewed import using the selected merge strategy:
 * - 'MERGE_UPDATE' (default): Adds new teachers & updates existing teachers.
 * - 'ADD_ONLY': Adds new teachers only; leaves existing teachers untouched.
 * - 'REPLACE_ALL': Replaces entire Master_Schedule with imported rows (guarded against active-day wipes).
 */
function applyScheduleImport(rawInputOrTeachers, mode, options) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_SCHEDULE, ctx);

  const canManageAdmins = RBAC.hasPermission(admin, PERMISSIONS.MANAGE_ADMINS, ctx);
  const mergeMode = String(mode || 'MERGE_UPDATE').toUpperCase();
  const preview = previewScheduleImport(rawInputOrTeachers);
  if (!preview.parsedTeachers || preview.parsedTeachers.length === 0) {
    throw new Error('No valid teacher rows to import.');
  }

  const mergeWithExisting = (inc, existing) => {
    const copy = Object.assign({}, inc);
    delete copy._hasExemptionCols;
    const oldRole = existing ? (existing.role || 'TEACHER') : 'TEACHER';
    if (copy.role !== oldRole && !canManageAdmins) copy.role = oldRole;
    if (existing && !inc._hasExemptionCols) {
      copy.exemptStart = existing.exemptStart || '';
      copy.exemptUntil = existing.exemptUntil || '';
      copy.exemptReason = existing.exemptReason || '';
    }
    if (copy.role !== oldRole) clearAdminCache_(copy.email);
    return copy;
  };

  let finalList = [];
  let addedCount = 0;
  let updatedCount = 0;

  if (mergeMode === 'REPLACE_ALL') {
    const removed = preview.removedIfReplace || [];
    const activeDayAffected = removed.filter(rem =>
      (ctx.slots || []).some(s =>
        s.dateStr === ctx.today &&
        (s.coveringEmail === rem.email || s.absentEmail === rem.email || s.absentTeacher.toLowerCase() === rem.name.toLowerCase())
      )
    );
    if (activeDayAffected.length > 0 && !(options && options.confirmReplaceAll === true)) {
      throw new Error(
        'Safety Block: REPLACE_ALL would remove ' + removed.length + ' existing teacher(s), including ' +
        activeDayAffected.map(t => t.name).join(', ') + ' who have active coverage/absence slots today (' + ctx.today + '). ' +
        'Use MERGE_UPDATE instead, or explicitly confirm full replacement.'
      );
    }
    finalList = preview.parsedTeachers.map(inc => mergeWithExisting(inc, ctx.roster.byEmail[inc.email]));
    addedCount = preview.diffs.add.length;
    updatedCount = preview.diffs.update.length;
  } else {
    const map = {};
    ctx.roster.list.forEach(t => { map[t.email] = t; });
    preview.parsedTeachers.forEach(inc => {
      const existing = map[inc.email];
      if (!existing) {
        map[inc.email] = mergeWithExisting(inc, null);
        addedCount++;
      } else if (mergeMode === 'MERGE_UPDATE') {
        const hasDiff = preview.diffs.update.some(u => u.email === inc.email);
        map[inc.email] = mergeWithExisting(inc, existing);
        if (hasDiff) updatedCount++;
      }
    });
    finalList = Object.values(map);
  }

  saveRosterBackupSnapshot_(ctx, admin, 'Before ' + mergeMode + ' import');
  writeRosterRows_(ctx.ss, finalList);

  appendEvent_(ctx, [
    new Date(),
    ctx.today,
    'IMPORT_' + Utilities.getUuid().slice(0, 8),
    mergeMode,
    'ROSTER',
    'Schedule import (' + mergeMode + '): +' + addedCount + ' added, ' + updatedCount + ' updated (' + finalList.length + ' total)',
    ACTIONS.ROSTER_IMPORT,
    admin,
    actorName_(ctx, admin)
  ]);

  return {
    ok: true,
    mode: mergeMode,
    addedCount: addedCount,
    updatedCount: updatedCount,
    totalRoster: finalList.length,
    message: 'Schedule merge complete (' + mergeMode + '): ' + addedCount + ' added, ' + updatedCount + ' updated (' + finalList.length + ' total teachers; backup snapshot saved).',
    scheduleData: getMasterScheduleData()
  };
}
