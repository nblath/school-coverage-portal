/**
 * School Coverage Portal — Event Log & Event Sourcing Store (`EventLog.gs`)
 *
 * Implements Append-Only Event Sourcing on Google Sheets:
 * - RULE 1: Never mutate state via setValue() on the active board. All state transitions
 *   (OPEN, CLAIM, RELEASE) MUST be appended to Event_Log.
 * - RULE 2: Never use LockService for slot claims. Rely on Sheet.appendRow() +
 *   SpreadsheetApp.flush() + read-back verification against Materialized_View.
 * - RULE 3: Always re-issue Offer_ID on release.
 */

function cleanText_(v, max) {
  return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max || 120);
}

/**
 * Fencing token, e.g. 2026-10-13_P1_ADoe_a8f2c1d3. Always fresh — never reused.
 */
function buildOfferId_(dateStr, period, absentTeacher) {
  const slug = String(absentTeacher).replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) || 'Teacher';
  const shortUuid = Utilities.getUuid().split('-')[0];
  return dateStr + '_P' + period + '_' + slug + '_' + shortUuid;
}

function sanitizeRow_(row) {
  return row.map((v, idx) => {
    if (v instanceof Date) return v;
    const s = sanitizeFormula_(v);
    if ((idx === 0 || idx === 1) && /^\d{4}-\d{2}-\d{2}$/.test(s)) return "'" + s;
    return s;
  });
}

function appendEvent_(ctx, row) {
  ctx.ss.getSheetByName(SHEETS.EVENT_LOG).appendRow(sanitizeRow_(row));
  if (typeof publishBoardRevision_ === 'function') publishBoardRevision_();
}

function appendEventsBatch_(ctx, rows) {
  if (!rows || !rows.length) return;
  const sheet = ctx.ss.getSheetByName(SHEETS.EVENT_LOG);
  rows.forEach(r => sheet.appendRow(sanitizeRow_(r)));
  if (typeof publishBoardRevision_ === 'function') publishBoardRevision_();
}

function actorName_(ctx, email) {
  const t = ctx.roster.byEmail[email];
  return t ? t.name : email;
}

function getRequiredSheet_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) {
    throw new Error(`Required sheet "${name}" not found. Run Coverage Admin > Initialize Workbook.`);
  }
  return sheet;
}

let _memoTimeZone_ = null;
let _memoLastAutoArchive_ = null;

function clearSheetProbesMemo_() {
  _memoTimeZone_ = null;
}

function getTimeZone_(ss) {
  if (_memoTimeZone_) return _memoTimeZone_;
  if (!ss) return 'America/New_York';
  try {
    _memoTimeZone_ = (ss.getSpreadsheetTimeZone ? ss.getSpreadsheetTimeZone() : null) || 'America/New_York';
  } catch (_e) {
    _memoTimeZone_ = 'America/New_York';
  }
  return _memoTimeZone_;
}

function repairDateColInSheet_(sheet, dateColIdx, offerColIdx, tz) {
  if (!sheet) return false;
  const lr = sheet.getLastRow();
  if (lr < 2) return false;
  const width = Math.max(dateColIdx, offerColIdx || dateColIdx);
  const raw = sheet.getRange(2, 1, lr - 1, width).getValues();
  let dirty = false;
  const colValues = raw.map(r => {
    const orig = r[dateColIdx - 1];
    const offer = offerColIdx ? r[offerColIdx - 1] : '';
    const norm = normDateCell_(orig, tz, offer);
    if (norm && !(typeof orig === 'string' && orig === norm)) dirty = true;
    return [norm ? "'" + norm : orig];
  });
  if (dirty) {
    try {
      sheet.getRange(1, dateColIdx, sheet.getMaxRows(), 1).setNumberFormat('@');
      sheet.getRange(2, dateColIdx, lr - 1, 1).setValues(colValues);
    } catch (_e) {
      // Ignore write error
    }
  }
  return dirty;
}

/**
 * Reads slot rows from Materialized_View or Historical_Archive.
 * Optional filterOpts ({ dateStr, minDateStr, maxDateStr }) skips non-matching rows early
 * before string sanitization or object allocation for O(matching) 10-month archive queries.
 */
function readSlotRows_(sheet, tz, roster, filterOpts) {
  if (!sheet) return [];
  const lr = sheet.getLastRow();
  if (lr < 2) return [];
  const raw = sheet.getRange(2, 1, lr - 1, 7).getValues();
  const out = [];
  const exactDate = filterOpts && filterOpts.dateStr ? String(filterOpts.dateStr) : '';
  const minDate = filterOpts && filterOpts.minDateStr ? String(filterOpts.minDateStr) : '';
  const maxDate = filterOpts && filterOpts.maxDateStr ? String(filterOpts.maxDateStr) : '';

  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    const rawOffer = String(r[1] || '').trim();
    if (!rawOffer) continue;
    const dStr = normDateCell_(r[0], tz, rawOffer);
    if (exactDate && dStr !== exactDate) continue;
    if (minDate && dStr < minDate) continue;
    if (maxDate && dStr > maxDate) continue;

    const rawCover = String(r[5] || '').trim();
    const isOpen = !rawCover || rawCover.toUpperCase() === 'OPEN';
    const period = normPeriod_(r[3]);

    const absentTeacher = cleanText_(r[2], 120);
    const location = cleanText_(r[4], 120);
    const coveringName = isOpen ? '' : (cleanText_(r[6], 120) || rawCover);

    out.push({
      dateStr: dStr, offerId: rawOffer, absentTeacher: absentTeacher,
      absentEmail: (roster && roster.byName[absentTeacher.toLowerCase()] ? roster.byName[absentTeacher.toLowerCase()].email : ''),
      period: period, periodLabel: periodLabel_(period), location: location,
      coveringEmail: isOpen ? '' : rawCover.toLowerCase(), coveringName: coveringName, isOpen: isOpen
    });
  }
  return out;
}

/**
 * Single-pass Event_Log reader: computes pendingReleases, silencedAdvisories, and folded active slots
 * in ONE sheet read (eliminating 2-3 redundant Event_Log reads per request and providing an instant
 * fallback if Materialized_View had a stale formula).
 */
function readEventLogState_(logSheet, tz, roster) {
  const pendingByOfferId = {}, silencedMap = {}, slotNotesMap = {}, openEvents = [], releasedSet = {}, firstClaimByOffer = {};
  let hasSerialDate = false;

  if (!logSheet) return { pendingReleases: pendingByOfferId, silencedAdvisories: silencedMap, foldedSlots: [], rawEvents: [], slotNotes: slotNotesMap };
  const lr = logSheet.getLastRow();
  if (lr < 2) return { pendingReleases: pendingByOfferId, silencedAdvisories: silencedMap, foldedSlots: [], rawEvents: [], slotNotes: slotNotesMap };

  const data = logSheet.getRange(2, 1, lr - 1, 9).getValues();
  for (let i = 0; i < data.length; i++) {
    const r = data[i];
    if (r[1] instanceof Date || /^\d{5}(?:\.\d+)?$/.test(String(r[1] == null ? '' : r[1]).trim())) {
      hasSerialDate = true;
    }
    const offerId = String(r[2] || '').trim();
    if (!offerId) continue;
    const action = String(r[6] || '').trim().toUpperCase();

    if (action === ACTIONS.OPEN) {
      openEvents.push(r);
    } else if (action === ACTIONS.RELEASE) {
      releasedSet[offerId] = true;
      delete pendingByOfferId[offerId];
      delete slotNotesMap[offerId];
      delete silencedMap[offerId];
    } else if (!releasedSet[offerId]) {
      if (action === ACTIONS.SLOT_NOTE || action === 'SLOT_NOTE') {
        const noteText = cleanText_(r[5], 300);
        if (noteText) slotNotesMap[offerId] = noteText; else delete slotNotesMap[offerId];
      } else if (action === ACTIONS.CLAIM) {
        if (!firstClaimByOffer[offerId]) {
          firstClaimByOffer[offerId] = { email: String(r[7] || '').trim(), name: String(r[8] || '').trim() };
        }
      } else if (action === 'REQUEST_RELEASE') {
        const ts = (r[0] instanceof Date) ? Utilities.formatDate(r[0], tz, 'yyyy-MM-dd HH:mm:ss') : String(r[0] || '');
        pendingByOfferId[offerId] = {
          offerId: offerId, dateStr: normDateCell_(r[1], tz, offerId),
          absentTeacher: cleanText_(r[3], 120), period: normPeriod_(r[4]), periodLabel: periodLabel_(r[4]),
          reason: cleanText_(r[5], 200), requestedAt: ts,
          requesterEmail: String(r[7] || '').trim().toLowerCase(), requesterName: cleanText_(r[8], 120)
        };
      } else if (action === 'DENY_RELEASE' || action === 'CANCEL_RELEASE' || action === 'CANCEL_RELEASE_REQUEST') {
        delete pendingByOfferId[offerId];
      } else if (action === ACTIONS.SILENCE_ADVISORY) {
        const tsStr = (r[0] instanceof Date) ? Utilities.formatDate(r[0], tz, 'yyyy-MM-dd HH:mm:ss') : String(r[0] || '');
        silencedMap[offerId] = {
          offerId: offerId, reason: cleanText_(r[5], 200),
          actorEmail: String(r[7] || '').trim().toLowerCase(), actorName: cleanText_(r[8], 120), silencedAt: tsStr
        };
      }
    }
  }

  if (hasSerialDate) repairDateColInSheet_(logSheet, 2, 3, tz);

  const foldedSlots = [];
  for (let i = 0; i < openEvents.length; i++) {
    const r = openEvents[i];
    const offerId = String(r[2] || '').trim();
    if (releasedSet[offerId]) continue;
    const dStr = normDateCell_(r[1], tz, offerId);
    const claim = firstClaimByOffer[offerId] || null;
    const rawCover = claim ? claim.email : 'OPEN';
    const isOpen = !rawCover || rawCover.toUpperCase() === 'OPEN';
    const period = normPeriod_(r[4]);
    const absentTeacher = cleanText_(r[3], 120);
    const location = cleanText_(r[5], 120);
    const coveringName = isOpen ? '' : (cleanText_(claim ? claim.name : '', 120) || rawCover);

    foldedSlots.push({
      dateStr: dStr, offerId: offerId, absentTeacher: absentTeacher,
      absentEmail: (roster && roster.byName[absentTeacher.toLowerCase()] ? roster.byName[absentTeacher.toLowerCase()].email : ''),
      period: period, periodLabel: periodLabel_(period), location: location,
      coveringEmail: isOpen ? '' : rawCover.toLowerCase(), coveringName: coveringName, isOpen: isOpen,
      coverageNote: slotNotesMap[offerId] || ''
    });
  }

  return { pendingReleases: pendingByOfferId, silencedAdvisories: silencedMap, foldedSlots: foldedSlots, hasSerialDate: hasSerialDate, rawEvents: data, slotNotes: slotNotesMap };
}

function slotsInSync_(viewSlots, foldedSlots) {
  if (viewSlots.length !== foldedSlots.length) return false;
  const byOffer = {};
  for (let i = 0; i < viewSlots.length; i++) {
    byOffer[viewSlots[i].offerId] = viewSlots[i];
  }
  for (let i = 0; i < foldedSlots.length; i++) {
    const f = foldedSlots[i];
    const v = byOffer[f.offerId];
    if (!v || v.isOpen !== f.isOpen || v.coveringEmail !== f.coveringEmail || v.dateStr !== f.dateStr) return false;
  }
  return true;
}

function syncSlotsAndLogState_(ctx) {
  let viewSlots = readSlotRows_(ctx.viewSheet, ctx.tz, ctx.roster);
  const logState = readEventLogState_(ctx.logSheet, ctx.tz, ctx.roster);
  ctx._rawEvents = logState.rawEvents || [];
  if (logState.hasSerialDate && ctx.viewSheet) {
    try {
      const vRows = Math.max(2, ctx.viewSheet.getLastRow());
      ctx.viewSheet.getRange(1, 1, vRows, 1).setNumberFormat('yyyy-mm-dd');
      ctx.viewSheet.getRange(1, 4, vRows, 1).setNumberFormat('@');
    } catch (_e) {
      // Ignore format error
    }
  }
  if (!slotsInSync_(viewSlots, logState.foldedSlots)) {
    if (ctx.viewSheet) {
      try {
        const a2 = ctx.viewSheet.getRange('A2');
        const f2 = ctx.viewSheet.getRange('F2');
        const intact = typeof getRangeFormulaSafe_ === 'function' && typeof hasFormulaErrorSafe_ === 'function' &&
          getRangeFormulaSafe_(a2) === FORMULAS.VIEW_A2 && getRangeFormulaSafe_(f2) === FORMULAS.VIEW_F2 &&
          !hasFormulaErrorSafe_(a2) && !hasFormulaErrorSafe_(f2);
        if (!intact) {
          const maxR = typeof ctx.viewSheet.getMaxRows === 'function' ? ctx.viewSheet.getMaxRows() : Math.max(2, ctx.viewSheet.getLastRow());
          if (maxR > 1) ctx.viewSheet.getRange(2, 1, maxR - 1, SLOT_HEADERS.length).clearContent();
          ctx.viewSheet.getRange('A:A').setNumberFormat('yyyy-mm-dd');
          ctx.viewSheet.getRange('D:D').setNumberFormat('@');
          a2.setFormula(FORMULAS.VIEW_A2);
          f2.setFormula(FORMULAS.VIEW_F2);
        }
      } catch (_e) {
        // Ignore formula repair error
      }
    }
    viewSlots = logState.foldedSlots;
  }
  const notesByOffer = logState.slotNotes || {};
  for (let i = 0; i < viewSlots.length; i++) {
    viewSlots[i].coverageNote = notesByOffer[viewSlots[i].offerId] || '';
  }
  ctx.slotNotes = notesByOffer;
  ctx.slots = viewSlots.sort(compareSlots_);
  ctx.pendingReleases = logState.pendingReleases;
  ctx.silencedAdvisories = logState.silencedAdvisories;
  return ctx.slots;
}

function ensureDailyAutoArchive_(ss, tz, today) {
  if (_memoLastAutoArchive_ === today) return;
  try {
    const props = PropertiesService.getScriptProperties();
    if (!props) return;
    const lastDate = props.getProperty('LAST_AUTO_ARCHIVE_DATE') || '';
    if (lastDate === today) {
      _memoLastAutoArchive_ = today;
      return;
    }
    if (typeof hasArchiveLease_ === 'function' && hasArchiveLease_()) return;
    if (lastDate && ss.getSheetByName(SHEETS.VIEW) && ss.getSheetByName(SHEETS.ARCHIVE)) {
      const res = runMidnightArchiveInternal_();
      if (res && res.indexOf('SKIPPED_LEASE') === 0) return;
    }
    if ((props.getProperty('LAST_AUTO_ARCHIVE_DATE') || '') !== today) {
      props.setProperty('LAST_AUTO_ARCHIVE_DATE', today);
    }
    _memoLastAutoArchive_ = today;
  } catch (_e) {
    // Non-fatal auto-compaction
  }
}

/**
 * Loads everything an API request needs in one pass.
 */
function loadContext_(user, optOpts) {
  if (typeof clearPortalSettingsMemo_ === 'function') clearPortalSettingsMemo_();
  const skipEmailFlush = Boolean(optOpts && optOpts.skipEmailFlush);
  if (!skipEmailFlush && typeof flushDueEmails_ === 'function') {
    flushDueEmails_(false);
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (typeof ensureSchemaVersion_ === 'function') ensureSchemaVersion_(ss, user);
  const tz = getTimeZone_(ss);
  const today = todayStr_(tz);
  ensureDailyAutoArchive_(ss, tz, today);
  const roster = readRoster_(ss.getSheetByName(SHEETS.ROSTER));
  const viewSheet = getRequiredSheet_(ss, SHEETS.VIEW);
  const logSheet = ss.getSheetByName(SHEETS.EVENT_LOG);
  const role = RBAC.resolveRole(user, { roster: roster });
  const ctx = {
    ss: ss, tz: tz, today: today, roster: roster, viewSheet: viewSheet, logSheet: logSheet,
    slots: [], pendingReleases: {}, silencedAdvisories: {}, user: user || '', role: role, isAdmin: role.isAdmin(),
    _emailsFlushed: true
  };
  syncSlotsAndLogState_(ctx);
  return ctx;
}

/**
 * Forces formula recalculation, then re-reads Materialized_View and pending releases.
 */
function refreshSlots_(ctx) {
  SpreadsheetApp.flush();
  return syncSlotsAndLogState_(ctx);
}

/**
 * Audit Log feed: returns the most recent chronological events from Event_Log.
 * Guarded by RBAC: requires VIEW_ACTIVITY_LEDGER permission.
 */
function getActivityLedger(limit) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  RBAC.requirePermission(user, PERMISSIONS.VIEW_ACTIVITY_LEDGER, ctx, 'Admin access required to view Activity Ledger.');

  const logSheet = ctx.ss.getSheetByName(SHEETS.EVENT_LOG);
  const lr = logSheet.getLastRow();
  if (lr < 2) return [];

  const maxRows = Math.max(1, Math.min(500, Number(limit) || 100));
  const startRow = Math.max(2, lr - maxRows + 1);
  const count = lr - startRow + 1;
  const values = logSheet.getRange(startRow, 1, count, 9).getValues();

  const events = [];
  for (let i = values.length - 1; i >= 0; i--) {
    const row = values[i];
    const ts = (row[0] instanceof Date) ? Utilities.formatDate(row[0], ctx.tz, 'yyyy-MM-dd HH:mm:ss') : String(row[0] || '');
    const rawLoc = String(row[5] == null ? '' : row[5]).replace(/[\r\n\t]+/g, ' ').trim().replace(/\s*\[FENCE:[^\]]+\]/g, '').trim();
    let loc = cleanText_(rawLoc, 160), act = String(row[6] || ''), actorEmail = String(row[7] || ''), actorName = cleanText_(row[8], 120);
    const m = act === 'CLAIM' && rawLoc.match(/^(.*?)\s*\[ASSIGN_BY:([^|\]]*)\|([^\]]*)\]$/);
    if (m) {
      const toSuffix = actorEmail && !/@no-email\.local$/i.test(actorEmail) ? ' (' + actorEmail + ')' : '';
      loc = cleanText_((m[1] ? m[1].trim() + ' — ' : '') + 'Assigned to ' + (actorName || actorEmail) + toSuffix, 160);
      act = 'ASSIGN';
      actorEmail = m[2].trim();
      actorName = cleanText_(m[3], 120) || actorEmail;
    }
    events.push({
      timestamp: ts, dateStr: normDateCell_(row[1], ctx.tz, row[2]), offerId: String(row[2] || ''),
      absentTeacher: cleanText_(row[3], 120), period: normPeriod_(row[4]), periodLabel: periodLabel_(row[4]),
      location: loc, action: act, actorEmail: actorEmail, actorName: actorName
    });
  }
  return events;
}

/**
 * Daily Compaction:
 * 1. Reads final state from Materialized_View for dates < today.
 * 2. Appends them to Historical_Archive.
 * 3. Removes compacted rows from Event_Log so daily rows stay small.
 */
function midnightArchiveAndReset(e) {
  const caller = currentUserEmail_();
  if (caller) {
    requireAdmin_();
  } else {
    let autoEnabled = Boolean(e && (e.triggerUid || e.authMode));
    if (!autoEnabled) {
      try { const p = PropertiesService.getScriptProperties(); autoEnabled = Boolean(p && p.getProperty('AUTO_ARCHIVE_ENABLED') === 'true'); } catch (_err) { autoEnabled = false; }
    }
    if (!autoEnabled) throw new Error('Admin access required to run archive compaction.');
  }
  return runMidnightArchiveInternal_();
}

function runMidnightArchiveInternal_() {
  const leaseToken = typeof acquireArchiveLease_ === 'function' ? acquireArchiveLease_() : '';
  if (leaseToken === null) return 'SKIPPED_LEASE: Archive compaction already in progress.';
  try {
    SpreadsheetApp.flush();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tz = getTimeZone_(ss);
    const today = todayStr_(tz);
    const roster = readRoster_(ss.getSheetByName(SHEETS.ROSTER));
    const viewSheet = ss.getSheetByName(SHEETS.VIEW);
    const archiveSheet = ss.getSheetByName(SHEETS.ARCHIVE);
    const logSheet = ss.getSheetByName(SHEETS.EVENT_LOG);

    const activeSlots = readSlotRows_(viewSheet, tz, roster);
    let existingArchived = readSlotRows_(archiveSheet, tz, roster);
    const archivedOfferIds = new Set(existingArchived.map(s => s.offerId));
    let pastSlots = activeSlots.filter(s => s.dateStr < today && !archivedOfferIds.has(s.offerId));

    if (pastSlots.length > 0 && archiveSheet) {
      existingArchived = readSlotRows_(archiveSheet, tz, roster);
      existingArchived.forEach(s => archivedOfferIds.add(s.offerId));
      const seenPast = new Set();
      pastSlots = pastSlots.filter(s => !archivedOfferIds.has(s.offerId) && !seenPast.has(s.offerId) && seenPast.add(s.offerId));
      if (pastSlots.length > 0) {
        pastSlots.forEach(s => {
          archiveSheet.appendRow(sanitizeRow_([
            s.dateStr, s.offerId, s.absentTeacher, s.period, s.location,
            s.isOpen ? 'OPEN' : s.coveringEmail, s.isOpen ? 'Unassigned' : s.coveringName
          ]));
          archivedOfferIds.add(s.offerId);
        });
        if (typeof invalidateArchiveSummaryCache_ === 'function') invalidateArchiveSummaryCache_();
      }
    }

    let removedEvents = 0;
    const lr = logSheet ? logSheet.getLastRow() : 0;
    if (lr > 1) {
      const logData = logSheet.getRange(2, 1, lr - 1, 9).getValues();
      const releasedOfferIds = new Set();
      for (let i = 0; i < logData.length; i++) {
        if (String(logData[i][6] || '').trim().toUpperCase() === 'RELEASE') {
          releasedOfferIds.add(String(logData[i][2] || '').trim());
        }
      }
      const auditActions = [
        'EXEMPT', 'UNEXEMPT', 'GRANT_ADMIN', 'REVOKE_ADMIN', 'ROSTER_EDIT',
        'ROSTER_DELETE', 'ROSTER_IMPORT', 'ROSTER_RESTORE', 'SETTINGS_UPDATE', 'SYSTEM_UPGRADE'
      ];
      const canPruneRow = row => {
        const offerId = String(row[2] || '').trim();
        const dStr = normDateCell_(row[1], tz, offerId);
        if (!dStr || dStr >= today) return false;
        const act = String(row[6] || '').trim().toUpperCase();
        if (auditActions.indexOf(act) !== -1) return true;
        return archivedOfferIds.has(offerId) || releasedOfferIds.has(offerId);
      };
      removedEvents = typeof deleteVerifiedLogRuns_ === 'function' ? deleteVerifiedLogRuns_(logSheet, logData, canPruneRow) : -1;
      if (removedEvents < 0) {
        const curLr = logSheet.getLastRow();
        const freshData = curLr > 1 ? logSheet.getRange(2, 1, curLr - 1, 9).getValues() : [];
        const keepEvents = freshData.filter(row => !canPruneRow(row)).map(sanitizeRow_);
        removedEvents = freshData.length - keepEvents.length;
        if (curLr > 1) logSheet.getRange(2, 1, curLr - 1, 9).clearContent();
        if (keepEvents.length > 0) logSheet.getRange(2, 1, keepEvents.length, 9).setValues(keepEvents);
      }
    }

    SpreadsheetApp.flush();
    return 'Nightly archive completed: archived ' + pastSlots.length + ' past slot(s), compacted ' + removedEvents + ' event row(s).';
  } finally {
    if (leaseToken && typeof releaseArchiveLease_ === 'function') releaseArchiveLease_(leaseToken);
  }
}
