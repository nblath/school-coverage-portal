/**
 * School Coverage Portal — Master Schedule Editor & CSV/TSV Import (`RosterAdmin.gs`)
 *
 * Admin CRUD for Master_Schedule rows plus the guided import preview/merge wizard.
 * Writes reference data (roster rows) — not coverage state — so setValues() is allowed here.
 */

// ============================================================================
// Master Schedule UI Editor & Guided CSV/TSV Import & Merge Engine
// ============================================================================

function writeRosterRows_(ss, teacherList, prevRosterOpt) {
  const sheet = ensureSheet_(ss, SHEETS.ROSTER, HEADERS.Master_Schedule);
  const prevList = Array.isArray(prevRosterOpt) ? prevRosterOpt : readRoster_(sheet).list;
  sheet.getRange('O:P').setNumberFormat('@');
  const sorted = teacherList.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const ps = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : null;
  const cfgMaxP = ps ? (parseInt(ps.maxPeriods, 10) || 9) : 9;
  let maxP = Math.max(9, Math.min(16, cfgMaxP));
  sorted.forEach(t => {
    for (let i = 10; i <= 16; i++) {
      if (t && t.periods && String(t.periods[String(i)] || '').trim()) maxP = Math.max(maxP, i);
    }
  });
  const totalCols = 17 + (maxP - 9);
  if (sheet.getMaxColumns() < totalCols) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), totalCols - sheet.getMaxColumns());
  }
  const headers = HEADERS.Master_Schedule.slice();
  for (let p = 10; p <= maxP; p++) headers.push('P' + p);
  const headerRange = sheet.getRange(1, 1, 1, totalCols);
  const curHeaders = headerRange.getValues()[0].map(v => String(v).trim());
  if (curHeaders.join('|') !== headers.join('|')) {
    headerRange.setValues([headers]);
  }
  headerRange.setFontWeight('bold').setBackground('#f1f5f9');

  const lr = sheet.getLastRow();
  if (lr > 1) {
    sheet.getRange(2, 1, lr - 1, Math.max(totalCols, sheet.getLastColumn() || 17)).clearContent();
  }
  if (sorted.length > 0) {
    const rows = sorted.map(t => teacherToRow_(t, maxP));
    sheet.getRange(2, 1, rows.length, totalCols).setValues(rows);
  }
  syncAdminEmailsOnRosterSave_(prevList, sorted);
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
  const prevRaw = cleanText_(teacherObj.previousEmail, 120).toLowerCase();
  const rawName = cleanText_(teacherObj.name, 100);
  const rUp = String(teacherObj.role || '').trim().toUpperCase();
  const isSubReq = rUp === 'SUB';
  let email = rawEmail;
  if (isSubReq && (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    if (prevRaw && /@no-email\.local$/i.test(prevRaw)) {
      email = prevRaw;
    } else {
      if (!rawName) throw new Error('Please provide the substitute\'s full name.');
      const slug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') || 'substitute';
      email = 'sub.' + slug + '@no-email.local';
    }
  } else if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Please provide a valid school email address.');
  }
  const name = rawName || email.split('@')[0];
  const dept = cleanText_(teacherObj.department, 80) || 'General';

  const prevList = ctx.roster.list;
  const list = prevList.slice();
  let idx = list.findIndex(t => t.email === email);
  let upgradedFromNoEmail = false;

  if (prevRaw && prevRaw !== email) {
    if (!/@no-email\.local$/i.test(prevRaw)) {
      throw new Error('Only placeholder @no-email.local substitute accounts may change email via previousEmail.');
    }
    const prevIdx = list.findIndex(t => t.email === prevRaw);
    if (prevIdx === -1) {
      throw new Error('Original substitute record not found: ' + prevRaw);
    }
    if (idx !== -1) {
      throw new Error('A staff member with email "' + email + '" already exists in Master_Schedule.');
    }
    const hasActiveFutureSlot = (ctx.slots || []).some(s =>
      s.dateStr >= ctx.today && (s.coveringEmail === prevRaw || s.absentEmail === prevRaw)
    );
    if (hasActiveFutureSlot && teacherObj.forceEmailUpgrade !== true) {
      throw new Error(
        'Safety Block: ' + list[prevIdx].name + ' (' + prevRaw + ') has active coverage or absence slots on or after ' +
        ctx.today + '. Reassign or release those slots before upgrading their email address.'
      );
    }
    idx = prevIdx;
    upgradedFromNoEmail = true;
  }

  const existing = idx !== -1 ? list[idx] : null;
  const canManageAdmins = RBAC.hasPermission(admin, PERMISSIONS.MANAGE_ADMINS, ctx);
  const requestedRole = teacherObj.role !== undefined
    ? ((rUp === 'ADMIN' || rUp === 'SUB') ? rUp : 'TEACHER')
    : (existing ? (existing.role || 'TEACHER') : 'TEACHER');
  const oldRole = existing ? (existing.role || 'TEACHER') : 'TEACHER';
  const role = ((requestedRole === 'ADMIN' || oldRole === 'ADMIN') && requestedRole !== oldRole && !canManageAdmins) ? oldRole : requestedRole;
  const demoteCheck = validateRosterAdminDemotion_(ctx, admin, email, oldRole, role);

  const incomingPeriods = (teacherObj.periods && typeof teacherObj.periods === 'object') ? teacherObj.periods : {};
  const hasIncomingHr = teacherObj.homeroom !== undefined || Object.prototype.hasOwnProperty.call(incomingPeriods, 'HR');
  const hr = hasIncomingHr
    ? cleanText_(teacherObj.homeroom != null ? teacherObj.homeroom : incomingPeriods.HR, 60)
    : (existing ? (existing.homeroom || '') : '');
  const periods = { HR: hr };
  for (let i = 1; i <= 16; i++) {
    const pk = String(i);
    const hasKey = Object.prototype.hasOwnProperty.call(incomingPeriods, pk);
    const val = hasKey
      ? cleanText_(incomingPeriods[pk], 100)
      : (existing && existing.periods && existing.periods[pk] ? String(existing.periods[pk]) : '');
    if (i <= 9 || val) periods[pk] = val;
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

  const wasSub = Boolean(existing && (oldRole === 'SUB' || /^\[SUB_DAYS:/i.test(existing.exemptReason || '')));
  if (role === 'SUB' && (teacherObj.subDays !== undefined || teacherObj.subStart !== undefined || teacherObj.subUntil !== undefined || teacherObj.subNote !== undefined)) {
    exemptStart = cleanText_(teacherObj.subStart !== undefined ? teacherObj.subStart : teacherObj.exemptStart, 20);
    exemptUntil = cleanText_(teacherObj.subUntil !== undefined ? teacherObj.subUntil : teacherObj.exemptUntil, 20);
    exemptReason = typeof encodeSubReasonWithDays_ === 'function'
      ? encodeSubReasonWithDays_(teacherObj.subNote || 'Visiting Substitute', teacherObj.subDays)
      : cleanText_(teacherObj.exemptReason, 200);
  } else {
    const cleaned = applySubPromotionCleanup_(wasSub, role, existing, teacherObj, exemptStart, exemptUntil, exemptReason);
    exemptStart = cleaned.exemptStart;
    exemptUntil = cleaned.exemptUntil;
    exemptReason = cleaned.exemptReason;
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

  writeRosterRows_(ctx.ss, list, prevList);
  clearAdminCache_(email);
  if (upgradedFromNoEmail) clearAdminCache_(prevRaw);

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
    message: (isNew ? 'Added ' : 'Updated ') + name + ' (' + email + ') in Master_Schedule.' + (demoteCheck.warning || ''),
    scheduleData: getMasterScheduleData()
  };
}

/**
 * Restores Master_Schedule from the most recent automatic pre-mutation snapshot backup.
 */
function restoreRosterBackup() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_SCHEDULE, ctx);

  const parsed = loadRosterBackupPayload_();
  const prevList = ctx.roster.list.slice();
  writeRosterRows_(ctx.ss, parsed.teachers, prevList);
  prevList.concat(parsed.teachers).forEach(t => {
    if (t && t.email) clearAdminCache_(t.email);
  });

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

  const backupRes = saveRosterBackupSnapshot_(ctx, admin, 'Before deleting ' + existing.name);
  const remaining = ctx.roster.list.filter(t => t.email !== target);
  writeRosterRows_(ctx.ss, remaining, ctx.roster.list);
  clearAdminCache_(target);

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

  const backupNote = backupRes && backupRes.ok
    ? '(backup snapshot saved).'
    : '(warning: backup snapshot could not be saved: ' + ((backupRes && backupRes.error) || 'storage limit') + ').';
  return {
    ok: true,
    backupSaved: Boolean(backupRes && backupRes.ok),
    message: 'Removed ' + existing.name + ' (' + target + ') from Master_Schedule ' + backupNote,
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

  return buildScheduleImportDiff_(parsed, ctx.roster);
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
    const errText = (preview.errors && preview.errors.length) ? preview.errors.join(' ') : 'No valid teacher rows to import.';
    throw new Error(errText);
  }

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
    finalList = preview.parsedTeachers.map(inc => mergeImportedTeacherRow_(inc, ctx.roster.byEmail[inc.email], canManageAdmins));
    addedCount = preview.diffs.add.length;
    updatedCount = preview.diffs.update.length;
  } else {
    const map = {};
    ctx.roster.list.forEach(t => { map[t.email] = t; });
    preview.parsedTeachers.forEach(inc => {
      const existing = map[inc.email];
      if (!existing) {
        map[inc.email] = mergeImportedTeacherRow_(inc, null, canManageAdmins);
        addedCount++;
      } else if (mergeMode === 'MERGE_UPDATE') {
        const hasDiff = preview.diffs.update.some(u => u.email === inc.email);
        map[inc.email] = mergeImportedTeacherRow_(inc, existing, canManageAdmins);
        if (hasDiff) updatedCount++;
      }
    });
    finalList = Object.values(map);
  }

  const demoteWarn = validateBatchAdminDemotions_(ctx, admin, ctx.roster.list, finalList);
  const backupRes = saveRosterBackupSnapshot_(ctx, admin, 'Before ' + mergeMode + ' import');
  writeRosterRows_(ctx.ss, finalList, ctx.roster.list);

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

  const errors = preview.errors || [];
  const errNote = errors.length ? ('; ' + errors.length + ' invalid/duplicate row(s) skipped') : '';
  const backupNote = backupRes && backupRes.ok
    ? '; backup snapshot saved'
    : ('; warning: backup snapshot failed — ' + ((backupRes && backupRes.error) || 'storage limit'));
  return {
    ok: true,
    mode: mergeMode,
    addedCount: addedCount,
    updatedCount: updatedCount,
    totalRoster: finalList.length,
    errors: errors,
    errorCount: errors.length,
    backupSaved: Boolean(backupRes && backupRes.ok),
    message: 'Schedule merge complete (' + mergeMode + '): ' + addedCount + ' added, ' + updatedCount + ' updated (' +
      finalList.length + ' total teachers' + backupNote + errNote + ').' + (demoteWarn ? ' ' + demoteWarn : ''),
    scheduleData: getMasterScheduleData()
  };
}
