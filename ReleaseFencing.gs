/**
 * School Coverage Portal — Two-Phase Release Fencing & Race Rollback (`ReleaseFencing.gs`)
 *
 * Ensures concurrent RELEASE / SWAP / CANCEL / UPDATE_DETAILS / CROSS_OFFER_CLAIM flows
 * stay atomic without LockService (RULE 2) and never emit orphaned OPEN slots or
 * pre-commit notifications (RULE 1 / RULE 3).
 * Every helper ends with `_` and never calls .setValue() / .setValues().
 */

function buildFencedReleaseRow_(slot, actorEmail, actorName, tsMs) {
  const fenceId = Utilities.getUuid().slice(0, 8);
  const fenceTag = '[FENCE:' + fenceId + ']';
  const baseLoc = cleanText_(slot.location, 120);
  const fencedLoc = baseLoc ? (baseLoc + ' ' + fenceTag) : fenceTag;
  return {
    fenceTag: fenceTag,
    row: [
      new Date(tsMs || Date.now()),
      slot.dateStr,
      slot.offerId,
      slot.absentTeacher,
      slot.period,
      fencedLoc,
      ACTIONS.RELEASE,
      actorEmail,
      actorName
    ]
  };
}

function findReleaseFenceResult_(rawEvents, offerId, fenceTag) {
  const target = String(offerId || '').trim();
  const list = Array.isArray(rawEvents) ? rawEvents : [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (String(r[2] || '').trim() !== target) continue;
    if (String(r[6] || '').trim().toUpperCase() === ACTIONS.RELEASE) {
      return { won: String(r[5] || '').indexOf(fenceTag) !== -1, releaseIdx: i };
    }
  }
  return { won: false, releaseIdx: -1 };
}

function fencedReleaseOffer_(ctx, slot, actorEmail, actorName, optBaseMs) {
  const built = buildFencedReleaseRow_(slot, actorEmail, actorName, optBaseMs);
  appendEvent_(ctx, built.row);
  refreshSlots_(ctx);
  const rawEvents = ctx._rawEvents || [];
  const res = findReleaseFenceResult_(rawEvents, slot.offerId, built.fenceTag);
  return {
    won: res.won,
    releaseIdx: res.releaseIdx,
    fenceTag: built.fenceTag,
    rawEvents: rawEvents
  };
}

function parseAssignByTag_(rawLoc) {
  const s = String(rawLoc == null ? '' : rawLoc)
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .replace(/\s*\[FENCE:[^\]]+\]/g, '')
    .trim();
  const m = s.match(/^(.*?)\s*\[ASSIGN_BY:([^|\]]*)\|([^\]]*)\]$/);
  if (!m) return null;
  const em = m[2].trim();
  return {
    baseLocation: m[1].trim(),
    actorEmail: em,
    actorName: cleanText_(m[3], 120) || em
  };
}

function resolveAssignmentClaimLoc_(cleanLoc, assignBy) {
  if (assignBy && assignBy.actorEmail) {
    return typeof formatAssignedLocation_ === 'function'
      ? formatAssignedLocation_(cleanLoc, assignBy.actorEmail, assignBy.actorName)
      : cleanLoc;
  }
  return cleanLoc;
}

function inspectOfferStateBeforeRelease_(rawEvents, offerId, releaseIdx) {
  const target = String(offerId || '').trim();
  if (!Array.isArray(rawEvents) || releaseIdx < 0) {
    return { winningClaim: null, pendingRelease: null };
  }
  let winningClaim = null;
  let pendingRelease = null;
  const end = Math.min(releaseIdx, rawEvents.length);
  for (let i = 0; i < end; i++) {
    const r = rawEvents[i];
    if (String(r[2] || '').trim() !== target) continue;
    const act = String(r[6] || '').trim().toUpperCase();
    if (act === ACTIONS.CLAIM && !winningClaim) {
      const em = String(r[7] || '').trim().toLowerCase();
      if (em && em !== 'open') {
        winningClaim = {
          email: em,
          name: cleanText_(r[8], 120) || em,
          assignBy: parseAssignByTag_(r[5])
        };
      }
    } else if (act === ACTIONS.REQUEST_RELEASE) {
      const reqEm = String(r[7] || '').trim().toLowerCase();
      pendingRelease = {
        reason: cleanText_(r[5], 200),
        requesterEmail: reqEm,
        requesterName: cleanText_(r[8], 120) || reqEm
      };
    } else if (act === ACTIONS.DENY_RELEASE || act === ACTIONS.CANCEL_RELEASE || act === 'CANCEL_RELEASE_REQUEST') {
      pendingRelease = null;
    }
  }
  return { winningClaim: winningClaim, pendingRelease: pendingRelease };
}

function cancelOfferEmailsAndMaybeNotify_(offerId, reason, coveringEmail, coveringName, slot, actorEmail, noticeText) {
  const covLower = String(coveringEmail || '').trim().toLowerCase();
  const actorLower = String(actorEmail || '').trim().toLowerCase();
  let suppressed = false;
  if (typeof cancelQueuedEmailsForOfferDetailed_ === 'function') {
    const det = cancelQueuedEmailsForOfferDetailed_(offerId, reason);
    const list = (det && Array.isArray(det.confirmedRecipients)) ? det.confirmedRecipients : [];
    suppressed = !!covLower && list.some(r => String(r || '').trim().toLowerCase() === covLower);
  } else if (typeof cancelQueuedEmailsForOffer_ === 'function') {
    suppressed = cancelQueuedEmailsForOffer_(offerId, reason) > 0;
  }
  if (covLower && covLower !== actorLower && !suppressed && typeof sendReleaseNoticeEmail_ === 'function') {
    sendReleaseNoticeEmail_(covLower, coveringName || covLower, slot, actorEmail, noticeText);
  }
  return suppressed;
}

function findEarliestClaimRowIdx_(rawEvents, offerId) {
  const target = String(offerId || '').trim();
  const list = Array.isArray(rawEvents) ? rawEvents : [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (String(r[2] || '').trim() !== target) continue;
    if (String(r[6] || '').trim().toUpperCase() === ACTIONS.CLAIM) return i;
  }
  return Number.MAX_SAFE_INTEGER;
}

function resolveCrossOfferPeriodConflict_(ctx, slot, email, actorEmail, opts) {
  if (opts && opts.override) return { conflict: false };
  const targetEmail = String(email || '').trim().toLowerCase();
  const samePeriod = (ctx.slots || []).filter(s =>
    !s.isOpen && s.coveringEmail === targetEmail && s.dateStr === slot.dateStr && s.period === slot.period
  );
  if (samePeriod.length <= 1) return { conflict: false };

  const rawEvents = ctx._rawEvents || [];
  let winner = null;
  let winnerIdx = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < samePeriod.length; i++) {
    const s = samePeriod[i];
    const idx = findEarliestClaimRowIdx_(rawEvents, s.offerId);
    if (!winner || idx < winnerIdx || (idx === winnerIdx && s.offerId.localeCompare(winner.offerId) < 0)) {
      winner = s;
      winnerIdx = idx;
    }
  }
  if (!winner || winner.offerId === slot.offerId) return { conflict: false };

  const actor = actorName_(ctx, actorEmail);
  const fence = fencedReleaseOffer_(ctx, slot, actorEmail, actor);
  if (fence.won) {
    const reopenId = buildOfferId_(slot.dateStr, slot.period, slot.absentTeacher);
    const nowMs = Date.now();
    const rows = [[new Date(nowMs), slot.dateStr, reopenId, slot.absentTeacher, slot.period, slot.location, ACTIONS.OPEN, actorEmail, 'Conflict Rollback Re-open']];
    if (slot.coverageNote) {
      rows.push([new Date(nowMs + 1), slot.dateStr, reopenId, slot.absentTeacher, slot.period, slot.coverageNote, ACTIONS.SLOT_NOTE, actorEmail, actor]);
    }
    appendEventsBatch_(ctx, rows);
    refreshSlots_(ctx);
  }
  return { conflict: true, winnerSlot: winner };
}

function acquireArchiveLease_() {
  try {
    if (typeof CacheService === 'undefined' || !CacheService || typeof CacheService.getScriptCache !== 'function') return '';
    const cache = CacheService.getScriptCache();
    if (!cache) return '';
    if (cache.get('ARCHIVE_COMPACTION_LEASE_V1')) return null;
    const token = Utilities.getUuid();
    cache.put('ARCHIVE_COMPACTION_LEASE_V1', token, 120);
    return token;
  } catch (_e) {
    return '';
  }
}

function hasArchiveLease_() {
  try {
    if (typeof CacheService === 'undefined' || !CacheService || typeof CacheService.getScriptCache !== 'function') return false;
    const cache = CacheService.getScriptCache();
    return Boolean(cache && cache.get('ARCHIVE_COMPACTION_LEASE_V1'));
  } catch (_e) {
    return false;
  }
}

function releaseArchiveLease_(token) {
  if (!token) return;
  try {
    if (typeof CacheService === 'undefined' || !CacheService || typeof CacheService.getScriptCache !== 'function') return;
    const cache = CacheService.getScriptCache();
    if (!cache || cache.get('ARCHIVE_COMPACTION_LEASE_V1') !== token) return;
    if (typeof cache.remove === 'function') cache.remove('ARCHIVE_COMPACTION_LEASE_V1');
    else if (typeof cache.put === 'function') cache.put('ARCHIVE_COMPACTION_LEASE_V1', '', 1);
  } catch (_e) {
    // Ignore cache release error
  }
}

function verifyRunSliceMatches_(logSheet, startRow, expectedRows, canPruneRow) {
  const count = expectedRows.length;
  const curLr = logSheet.getLastRow();
  if (curLr < startRow + count - 1) return false;
  const curSlice = logSheet.getRange(startRow, 1, count, 9).getValues();
  for (let k = 0; k < count; k++) {
    const expOid = String(expectedRows[k][2] || '').trim();
    const expAct = String(expectedRows[k][6] || '').trim().toUpperCase();
    const curOid = String(curSlice[k][2] || '').trim();
    const curAct = String(curSlice[k][6] || '').trim().toUpperCase();
    if (curOid !== expOid || curAct !== expAct || !canPruneRow(curSlice[k])) return false;
  }
  return true;
}

function deleteVerifiedLogRuns_(logSheet, logData, canPruneRow) {
  let removed = 0;
  const prunableFlags = logData.map(canPruneRow);
  const prunableSigs = new Set();
  for (let i = 0; i < logData.length; i++) {
    if (prunableFlags[i]) {
      prunableSigs.add(String(logData[i][2] || '').trim() + '|' + String(logData[i][6] || '').trim().toUpperCase());
    }
  }
  if (typeof logSheet.deleteRows === 'function') {
    let runEnd = -1;
    let shiftDetected = false;
    for (let i = logData.length - 1; i >= 0; i--) {
      if (prunableFlags[i]) {
        if (runEnd === -1) runEnd = i;
      } else if (runEnd !== -1) {
        const startIdx = i + 1;
        const count = runEnd - startIdx + 1;
        if (verifyRunSliceMatches_(logSheet, startIdx + 2, logData.slice(startIdx, runEnd + 1), canPruneRow)) {
          logSheet.deleteRows(startIdx + 2, count);
          removed += count;
        } else {
          shiftDetected = true;
          break;
        }
        runEnd = -1;
      }
    }
    if (!shiftDetected && runEnd !== -1) {
      const count = runEnd + 1;
      if (verifyRunSliceMatches_(logSheet, 2, logData.slice(0, runEnd + 1), canPruneRow)) {
        logSheet.deleteRows(2, count);
        removed += count;
      } else {
        shiftDetected = true;
      }
    }
    if (shiftDetected) {
      const curLr = logSheet.getLastRow();
      for (let r = curLr; r >= 2; r--) {
        const curRow = logSheet.getRange(r, 1, 1, 9).getValues()[0];
        const sig = String(curRow[2] || '').trim() + '|' + String(curRow[6] || '').trim().toUpperCase();
        if (prunableSigs.has(sig) && canPruneRow(curRow)) {
          logSheet.deleteRows(r, 1);
          removed++;
        }
      }
    }
    return removed;
  }
  if (typeof logSheet.deleteRow === 'function') {
    for (let i = logData.length - 1; i >= 0; i--) {
      if (!prunableFlags[i]) continue;
      if (verifyRunSliceMatches_(logSheet, i + 2, [logData[i]], canPruneRow)) {
        logSheet.deleteRow(i + 2);
        removed++;
      }
    }
    return removed;
  }
  return -1;
}
