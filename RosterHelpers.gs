/**
 * School Coverage Portal — Roster Serialization, Chunked Backup & RBAC Diff Helpers (`RosterHelpers.gs`)
 *
 * Extracted helpers to keep RosterAdmin.gs <= 500 lines. Never calls Range.setValue/setValues directly.
 */

const ROSTER_BACKUP_PROP_KEY_ = 'ROSTER_BACKUP_JSON';
const ROSTER_BACKUP_META_KEY_ = 'ROSTER_BACKUP_META_V1';
const ROSTER_BACKUP_CHUNK_PREFIX_ = 'ROSTER_BACKUP_JSON_';
const ROSTER_BACKUP_CHUNK_MAX_BYTES_ = 8000;
const ROSTER_BACKUP_MAX_CHUNKS_ = 45;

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

function utf8ByteLength_(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

function chunkStringByUtf8Bytes_(str, maxBytes) {
  const limit = maxBytes || ROSTER_BACKUP_CHUNK_MAX_BYTES_;
  const chunks = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    let step = 1;
    let charLen = 1;
    if (c < 0x80) step = 1;
    else if (c < 0x800) step = 2;
    else if (c >= 0xd800 && c <= 0xdbff) { step = 4; charLen = 2; }
    else step = 3;

    if (bytes + step > limit && i > start) {
      chunks.push(str.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += step;
    if (charLen === 2) i++;
  }
  if (start < str.length || chunks.length === 0) {
    chunks.push(str.slice(start));
  }
  return chunks;
}

function deleteBackupPropSafe_(sp, key) {
  if (!sp || !key) return;
  if (typeof sp.deleteProperty === 'function') sp.deleteProperty(key);
  else if (typeof sp.setProperty === 'function') sp.setProperty(key, '');
}

function saveRosterBackupSnapshot_(ctx, actor, reason) {
  try {
    if (!ctx || !ctx.roster || !Array.isArray(ctx.roster.list) || !ctx.roster.list.length) {
      return { ok: false, error: 'Empty roster' };
    }
    const sp = PropertiesService.getScriptProperties();
    if (!sp) return { ok: false, error: 'ScriptProperties unavailable' };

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

    const serialized = JSON.stringify(payload);
    const chunks = chunkStringByUtf8Bytes_(serialized, ROSTER_BACKUP_CHUNK_MAX_BYTES_);
    if (chunks.length > ROSTER_BACKUP_MAX_CHUNKS_) {
      return { ok: false, error: 'Backup snapshot exceeds PropertiesService storage quota (' + chunks.length + ' chunks).' };
    }

    for (let i = 0; i < chunks.length; i++) {
      sp.setProperty(ROSTER_BACKUP_CHUNK_PREFIX_ + i, chunks[i]);
    }
    const meta = {
      count: chunks.length,
      timestamp: payload.timestamp,
      actor: payload.actor,
      reason: payload.reason,
      teacherCount: payload.teacherCount
    };
    sp.setProperty(ROSTER_BACKUP_META_KEY_, JSON.stringify(meta));

    // Delete stale chunks from larger previous backups and legacy single-blob key
    deleteBackupPropSafe_(sp, ROSTER_BACKUP_PROP_KEY_);
    if (typeof sp.getKeys === 'function') {
      sp.getKeys().forEach(k => {
        if (k.indexOf(ROSTER_BACKUP_CHUNK_PREFIX_) === 0) {
          const idx = parseInt(k.slice(ROSTER_BACKUP_CHUNK_PREFIX_.length), 10);
          if (isNaN(idx) || idx >= chunks.length) deleteBackupPropSafe_(sp, k);
        }
      });
    }
    return { ok: true, meta: meta };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function getRosterBackupMeta_() {
  try {
    const sp = PropertiesService.getScriptProperties();
    if (!sp) return null;
    const metaRaw = sp.getProperty(ROSTER_BACKUP_META_KEY_);
    if (metaRaw) {
      const meta = JSON.parse(metaRaw);
      const count = Number(meta && meta.count) || 0;
      if (count >= 1 && Number(meta.teacherCount) > 0) {
        for (let i = 0; i < count; i++) {
          if (!sp.getProperty(ROSTER_BACKUP_CHUNK_PREFIX_ + i)) return null;
        }
        return {
          timestamp: meta.timestamp || '',
          actor: meta.actor || '',
          reason: meta.reason || '',
          teacherCount: Number(meta.teacherCount) || 0
        };
      }
    }
    const raw = sp.getProperty(ROSTER_BACKUP_PROP_KEY_);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.teachers) || !parsed.teachers.length) return null;
    return { timestamp: parsed.timestamp || '', actor: parsed.actor || '', reason: parsed.reason || '', teacherCount: parsed.teachers.length };
  } catch (_e) {
    return null;
  }
}

function loadRosterBackupPayload_() {
  const sp = PropertiesService.getScriptProperties();
  if (!sp) throw new Error('ScriptProperties unavailable.');
  const metaRaw = sp.getProperty(ROSTER_BACKUP_META_KEY_);
  if (metaRaw) {
    let meta = null;
    try { meta = JSON.parse(metaRaw); } catch (_e) { throw new Error('Stored Master_Schedule backup metadata is invalid.'); }
    const count = Number(meta && meta.count) || 0;
    if (count >= 1) {
      const parts = [];
      for (let i = 0; i < count; i++) {
        const chunk = sp.getProperty(ROSTER_BACKUP_CHUNK_PREFIX_ + i);
        if (!chunk) throw new Error('Stored Master_Schedule backup snapshot is incomplete (missing chunk ' + i + ').');
        parts.push(chunk);
      }
      let parsed = null;
      try { parsed = JSON.parse(parts.join('')); } catch (_e) { throw new Error('Stored Master_Schedule backup snapshot is invalid.'); }
      if (!parsed || !Array.isArray(parsed.teachers) || !parsed.teachers.length) {
        throw new Error('Stored Master_Schedule backup snapshot is empty.');
      }
      return parsed;
    }
  }
  const raw = sp.getProperty(ROSTER_BACKUP_PROP_KEY_);
  if (!raw) throw new Error('No Master_Schedule backup snapshot is available to restore.');
  let parsedLegacy = null;
  try { parsedLegacy = JSON.parse(raw); } catch (_e) { throw new Error('Stored Master_Schedule backup snapshot is invalid.'); }
  if (!parsedLegacy || !Array.isArray(parsedLegacy.teachers) || !parsedLegacy.teachers.length) {
    throw new Error('Stored Master_Schedule backup snapshot is empty.');
  }
  return parsedLegacy;
}

function validateRosterAdminDemotion_(ctx, actingAdmin, targetEmail, oldRole, newRole) {
  if (oldRole !== 'ADMIN' || newRole === 'ADMIN') return { warning: '' };
  const cleanTarget = String(targetEmail || '').trim().toLowerCase();
  const cleanActor = String(actingAdmin || '').trim().toLowerCase();
  if (cleanTarget === cleanActor) {
    throw new Error('You cannot remove your own administrator access.');
  }
  const meta = collectAdminAccessMeta_(ctx, cleanActor);
  if (meta.ownerEmail && cleanTarget === meta.ownerEmail) {
    throw new Error('The Spreadsheet Owner (' + cleanTarget + ') cannot be demoted from administrator.');
  }
  const adm = evaluateAdminStatusForEmail_(cleanTarget, meta);
  if (!adm.isEditor && meta.allAdminEmails.length <= 1 && adm.isAdmin) {
    throw new Error('Cannot demote the last portal administrator.');
  }
  const warning = adm.isEditor
    ? (' Note: ' + cleanTarget + ' is still a Google Drive Spreadsheet Editor — remove Drive edit access to revoke admin access completely.')
    : '';
  return { warning: warning };
}

function validateBatchAdminDemotions_(ctx, actingAdmin, oldList, newList) {
  const oldAdminMap = {};
  (oldList || []).forEach(t => {
    const em = String(t.email || '').trim().toLowerCase();
    if (em && String(t.role || '').toUpperCase() === 'ADMIN') oldAdminMap[em] = true;
  });
  const warnings = [];
  const meta = collectAdminAccessMeta_(ctx, actingAdmin);
  const propSet = new Set(getAdminEmailsFromProps_());
  let remainingRosterAdminCount = 0;

  (newList || []).forEach(t => {
    const em = String(t.email || '').trim().toLowerCase();
    if (!em) return;
    const newRole = String(t.role || 'TEACHER').toUpperCase();
    if (newRole === 'ADMIN') {
      remainingRosterAdminCount++;
      propSet.add(em);
    } else if (oldAdminMap[em]) {
      const check = validateRosterAdminDemotion_(ctx, actingAdmin, em, 'ADMIN', newRole);
      if (check.warning) warnings.push(check.warning.trim());
      propSet.delete(em);
    }
  });

  const nonRosterAdminsExist = Boolean(meta.ownerEmail || (meta.editorEmails && meta.editorEmails.length) || propSet.size > 0);
  if (remainingRosterAdminCount === 0 && !nonRosterAdminsExist) {
    throw new Error('Cannot demote or remove the last portal administrator.');
  }
  return warnings.join(' ');
}

function syncAdminEmailsOnRosterSave_(prevList, newList) {
  const oldAdminSet = {};
  (prevList || []).forEach(t => {
    const em = String(t.email || '').trim().toLowerCase();
    if (em && String(t.role || '').toUpperCase() === 'ADMIN') oldAdminSet[em] = true;
  });
  const newRoleMap = {};
  (newList || []).forEach(t => {
    const em = String(t.email || '').trim().toLowerCase();
    if (em) newRoleMap[em] = String(t.role || 'TEACHER').trim().toUpperCase();
  });

  const propSet = new Set(getAdminEmailsFromProps_());
  Object.keys(newRoleMap).forEach(em => {
    const r = newRoleMap[em];
    if (r === 'ADMIN') {
      propSet.add(em);
      if (!oldAdminSet[em]) clearAdminCache_(em);
    } else if (oldAdminSet[em]) {
      propSet.delete(em);
      clearAdminCache_(em);
    }
  });
  saveAdminEmailsToProps_(Array.from(propSet));
}

function applySubPromotionCleanup_(wasSub, newRole, existing, teacherObj, exemptStart, exemptUntil, exemptReason) {
  if (!wasSub || newRole === 'SUB') {
    return { exemptStart: exemptStart, exemptUntil: exemptUntil, exemptReason: exemptReason };
  }
  const hasExplicitReason = teacherObj && teacherObj.exemptReason !== undefined &&
    !/^\[SUB_DAYS:/i.test(String(teacherObj.exemptReason || '').trim()) &&
    String(teacherObj.exemptReason || '').trim() !== '';
  const nextReason = hasExplicitReason ? cleanText_(teacherObj.exemptReason, 200) : '';
  const nextStart = hasExplicitReason && teacherObj.exemptStart !== undefined ? cleanText_(teacherObj.exemptStart, 20) : '';
  const nextUntil = hasExplicitReason && teacherObj.exemptUntil !== undefined ? cleanText_(teacherObj.exemptUntil, 20) : '';
  return { exemptStart: nextStart, exemptUntil: nextUntil, exemptReason: nextReason };
}

function buildScheduleImportDiff_(parsed, roster) {
  const toAdd = [];
  const toUpdate = [];
  const unchanged = [];
  const incomingEmails = new Set();
  const pushChange = (arr, field, oldVal, newVal) => {
    arr.push({ field: field, oldVal: oldVal, newVal: newVal, before: oldVal, after: newVal });
  };

  parsed.teachers.forEach(inc => {
    incomingEmails.add(inc.email);
    const cur = roster.byEmail[inc.email];
    if (!cur) {
      toAdd.push(inc);
      return;
    }
    const mapped = Array.isArray(inc._mappedPeriodKeys) ? inc._mappedPeriodKeys : null;
    const changes = [];
    if (cur.name !== inc.name) pushChange(changes, 'Name', cur.name, inc.name);
    if (cur.department !== inc.department) pushChange(changes, 'Department', cur.department, inc.department);
    if ((!mapped || mapped.indexOf('HR') !== -1) && (cur.homeroom || '') !== (inc.homeroom || '')) {
      pushChange(changes, 'Homeroom', cur.homeroom || '—', inc.homeroom || '—');
    }
    for (let p = 1; p <= 16; p++) {
      const pk = String(p);
      if (mapped && mapped.indexOf(pk) === -1) continue;
      const oldP = (cur.periods && cur.periods[pk]) || '';
      const newP = (inc.periods && inc.periods[pk]) || '';
      if (oldP !== newP) pushChange(changes, 'P' + pk, oldP || 'Free', newP || 'Free');
    }
    if (inc._hasRoleCol !== false && (cur.role || 'TEACHER') !== (inc.role || 'TEACHER')) {
      pushChange(changes, 'Role', cur.role || 'TEACHER', inc.role || 'TEACHER');
    }
    if (changes.length > 0) {
      toUpdate.push({ email: inc.email, name: inc.name, department: inc.department, changes: changes, diffs: changes, teacher: inc, incoming: inc });
    } else {
      unchanged.push({ email: inc.email, name: inc.name, department: inc.department });
    }
  });

  const removedIfReplace = roster.list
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
    existingTotal: roster.list.length,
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

function mergeImportedTeacherRow_(inc, existing, canManageAdmins) {
  const copy = Object.assign({}, inc);
  const mapped = Array.isArray(inc._mappedPeriodKeys) ? inc._mappedPeriodKeys : null;
  const hasRoleCol = inc._hasRoleCol !== false;
  delete copy._hasExemptionCols;
  delete copy._hasRoleCol;
  delete copy._mappedPeriodKeys;

  const oldRole = existing ? (existing.role || 'TEACHER') : 'TEACHER';
  if (existing && !hasRoleCol) {
    copy.role = oldRole;
  } else if (copy.role !== oldRole && !canManageAdmins) {
    copy.role = oldRole;
  }
  if (existing && mapped) {
    copy.periods = Object.assign({}, inc.periods || {});
    if (mapped.indexOf('HR') === -1) {
      copy.homeroom = existing.homeroom || '';
      copy.periods.HR = (existing.periods && existing.periods.HR) || existing.homeroom || '';
    }
    for (let p = 1; p <= 16; p++) {
      const pk = String(p);
      if (mapped.indexOf(pk) === -1 && existing.periods && existing.periods[pk]) {
        copy.periods[pk] = existing.periods[pk];
      }
    }
  }
  if (existing && !inc._hasExemptionCols) {
    if (oldRole === 'SUB' && copy.role !== 'SUB') {
      const cleaned = applySubPromotionCleanup_(true, copy.role, existing, null, existing.exemptStart || '', existing.exemptUntil || '', existing.exemptReason || '');
      copy.exemptStart = cleaned.exemptStart;
      copy.exemptUntil = cleaned.exemptUntil;
      copy.exemptReason = cleaned.exemptReason;
    } else {
      copy.exemptStart = existing.exemptStart || '';
      copy.exemptUntil = existing.exemptUntil || '';
      copy.exemptReason = existing.exemptReason || '';
    }
  }
  if (copy.role !== oldRole) clearAdminCache_(copy.email);
  return copy;
}

