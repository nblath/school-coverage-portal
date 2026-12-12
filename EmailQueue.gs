/**
 * School Coverage Portal — Debounced Delayed Email Queue (`EmailQueue.gs`)
 *
 * Stores each queued notification in its own PropertiesService record (`EMQ_<id>`)
 * discovered via `getKeys()` to eliminate the 9KB single-property cap and RMW races,
 * claims items before sending, and isolates per-item MailApp failures.
 */

const EMQ_PROP_PREFIX_ = 'EMQ_';
const LEGACY_EMAIL_QUEUE_KEY_ = 'PORTAL_EMAIL_QUEUE_JSON';
const EMAIL_QUEUE_MEMORY_ = [];
let EMAIL_QUEUE_LOADED_ = false;

function clearEmailQueueMemo_() {
  EMAIL_QUEUE_LOADED_ = false;
  EMAIL_QUEUE_MEMORY_.length = 0;
}

function getQueueScriptProps_() {
  try {
    return (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties)
      ? PropertiesService.getScriptProperties()
      : null;
  } catch (_e) {
    return null;
  }
}

function deleteQueuePropSafe_(sp, key) {
  if (!sp || !key) return;
  if (typeof sp.deleteProperty === 'function') sp.deleteProperty(key);
  else if (typeof sp.setProperty === 'function') sp.setProperty(key, '');
}

function emqUtf8Bytes_(str) {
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

function fitEmailQueueItemToCap_(item) {
  const copy = Object.assign({}, item);
  copy.body = String(copy.body || '').slice(0, 7000);
  let serialized = JSON.stringify(copy);
  while ((emqUtf8Bytes_(copy.body) > 7000 || emqUtf8Bytes_(serialized) > 8500) && copy.body.length > 0) {
    const overBody = emqUtf8Bytes_(copy.body) - 6900;
    const overTotal = emqUtf8Bytes_(serialized) - 8200;
    const over = Math.max(overBody, overTotal, 256);
    let cut = Math.max(0, copy.body.length - Math.max(64, Math.ceil(over / 2)));
    if (cut > 0 && copy.body.charCodeAt(cut - 1) >= 0xd800 && copy.body.charCodeAt(cut - 1) <= 0xdbff) {
      cut--;
    }
    copy.body = cut > 0 ? (copy.body.slice(0, cut) + '\n...[truncated]') : '';
    serialized = JSON.stringify(copy);
    if (cut === 0) break;
  }
  return { item: copy, serialized: serialized };
}

function loadEmailQueue_(forceReload) {
  if (EMAIL_QUEUE_LOADED_ && !forceReload) {
    return EMAIL_QUEUE_MEMORY_;
  }
  const items = [];
  const seenIds = {};
  try {
    const sp = getQueueScriptProps_();
    if (sp) {
      const keys = typeof sp.getKeys === 'function' ? sp.getKeys() : [];
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (!k || k.indexOf(EMQ_PROP_PREFIX_) !== 0) continue;
        try {
          const raw = sp.getProperty(k);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          if (parsed && parsed.id && parsed.status === 'QUEUED' && !seenIds[parsed.id]) {
            seenIds[parsed.id] = true;
            items.push(parsed);
          }
        } catch (_e) { /* skip corrupt queue item */ }
      }
      const legacyRaw = typeof sp.getProperty === 'function' ? sp.getProperty(LEGACY_EMAIL_QUEUE_KEY_) : '';
      if (legacyRaw) {
        try {
          const legacyArr = JSON.parse(legacyRaw);
          if (Array.isArray(legacyArr)) {
            legacyArr.forEach(it => {
              if (it && it.id && it.status === 'QUEUED' && !seenIds[it.id]) {
                seenIds[it.id] = true;
                items.push(it);
              }
            });
          }
        } catch (_e) { /* ignore legacy parse error */ }
      }
    }
  } catch (_e) { /* ignore storage read error */ }

  items.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  EMAIL_QUEUE_MEMORY_.splice(0, EMAIL_QUEUE_MEMORY_.length, ...items);
  EMAIL_QUEUE_LOADED_ = true;
  return EMAIL_QUEUE_MEMORY_;
}

function removeLegacyQueueItemsByIds_(sp, idSet) {
  if (!sp || typeof sp.getProperty !== 'function' || typeof sp.setProperty !== 'function') return;
  try {
    const raw = sp.getProperty(LEGACY_EMAIL_QUEUE_KEY_);
    if (!raw) return;
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return;
    const kept = arr.filter(it => it && it.id && !idSet[it.id] && it.status === 'QUEUED');
    if (kept.length === 0) deleteQueuePropSafe_(sp, LEGACY_EMAIL_QUEUE_KEY_);
    else sp.setProperty(LEGACY_EMAIL_QUEUE_KEY_, JSON.stringify(kept));
  } catch (_e) { /* ignore */ }
}

function getQueuedEmails_() {
  const queue = loadEmailQueue_(true);
  return queue.filter(item => item && item.status === 'QUEUED');
}

function enqueueDelayedEmail_(opts) {
  const nowMs = Date.now();
  const delayMins = Math.max(1, Math.min(30, Number(opts.delayMinutes) || 3));
  const flushMs = nowMs + delayMins * 60000;
  const id = EMQ_PROP_PREFIX_ + Utilities.getUuid().slice(0, 8);
  const rawItem = {
    id: id,
    offerId: String(opts.offerId || ''),
    to: String(opts.to || ''),
    subject: String(opts.subject || ''),
    body: String(opts.body || ''),
    type: String(opts.type || 'INFO'),
    replyTo: String(opts.replyTo || ''),
    createdAt: nowMs,
    createdAtFormatted: Utilities.formatDate(new Date(nowMs), 'America/New_York', 'h:mm:ss a'),
    scheduledFlushAt: flushMs,
    scheduledFlushFormatted: Utilities.formatDate(new Date(flushMs), 'America/New_York', 'h:mm:ss a'),
    status: 'QUEUED'
  };
  const fitted = fitEmailQueueItemToCap_(rawItem);
  const sp = getQueueScriptProps_();
  if (sp && typeof sp.setProperty === 'function') {
    sp.setProperty(id, fitted.serialized);
  }
  loadEmailQueue_(true);
  return fitted.item;
}

function claimQueueItemForProcessing_(sp, item) {
  if (!item || !item.id) return false;
  if (!sp || typeof sp.getProperty !== 'function') return true;
  const rawCur = sp.getProperty(item.id);
  if (rawCur) {
    try {
      const parsed = JSON.parse(rawCur);
      if (!parsed || parsed.status !== 'QUEUED') return false;
    } catch (_e) {
      return false;
    }
    deleteQueuePropSafe_(sp, item.id);
    return true;
  }
  // Check legacy blob if not stored as individual EMQ_ key
  const legRaw = sp.getProperty(LEGACY_EMAIL_QUEUE_KEY_);
  if (!legRaw) return false;
  try {
    const leg = JSON.parse(legRaw);
    if (Array.isArray(leg) && leg.some(it => it && it.id === item.id && it.status === 'QUEUED')) {
      const removed = {};
      removed[item.id] = true;
      removeLegacyQueueItemsByIds_(sp, removed);
      return true;
    }
  } catch (_e) { /* ignore */ }
  return false;
}

// Anti-spam superseding: cancels queued emails for an offer if slot was modified before send window.
function cancelQueuedEmailsForOfferDetailed_(offerId, reason) {
  if (!offerId) return { total: 0, confirmedRecipients: [] };
  const target = String(offerId).trim();
  const queue = loadEmailQueue_(true);
  const sp = getQueueScriptProps_();
  let total = 0;
  const confirmedSet = {};
  const cancelledIds = {};

  queue.forEach(item => {
    if (item && item.status === 'QUEUED' && item.offerId === target) {
      if (!claimQueueItemForProcessing_(sp, item)) return;
      item.status = 'SUPERSEDED_CANCELLED';
      item.supersededReason = reason || 'Slot changed before send window';
      total++;
      cancelledIds[item.id] = true;
      if (String(item.type || '').toUpperCase() === 'CONFIRMED') {
        String(item.to || '').split(',').forEach(addr => {
          const clean = addr.trim().toLowerCase();
          if (clean) confirmedSet[clean] = true;
        });
      }
      if (typeof updateOutboxStatusByQueueId_ === 'function') {
        updateOutboxStatusByQueueId_(item.id, 'SUPERSEDED_CANCELLED');
      }
    }
  });

  if (total > 0) {
    removeLegacyQueueItemsByIds_(sp, cancelledIds);
    loadEmailQueue_(true);
  }
  return { total: total, confirmedRecipients: Object.keys(confirmedSet) };
}

function cancelQueuedEmailsForOffer_(offerId, reason) {
  return cancelQueuedEmailsForOfferDetailed_(offerId, reason).total;
}

// Re-keys queued emails when updateCoverageSlotDetails issues a fresh Offer_ID and/or updates location.
function rekeyQueuedEmailsForOffer_(oldOfferId, newOfferId, newLocation) {
  if (!oldOfferId || !newOfferId) return 0;
  const oldId = String(oldOfferId).trim();
  const newId = String(newOfferId).trim();
  const newLoc = cleanText_(newLocation, 120);
  const queue = loadEmailQueue_(true);
  const sp = getQueueScriptProps_();
  let rekeyed = 0;

  queue.forEach(item => {
    if (!item || item.status !== 'QUEUED' || item.offerId !== oldId) return;
    item.offerId = newId;
    if (newLoc) {
      item.subject = String(item.subject || '').replace(
        /^(\[(?:Coverage Confirmed|Coverage Update)\]\s+[^-]+ - ).*?(\s+\(\d{4}-\d{2}-\d{2}\))$/,
        (_, p1, p2) => p1 + newLoc + p2
      );
      item.body = String(item.body || '')
        .replace(/^(- Location \/ Course:\s*).*$/m, (_, p1) => p1 + newLoc)
        .replace(/^(- Location:\s*).*$/m, (_, p1) => p1 + newLoc);
    }
    const fitted = fitEmailQueueItemToCap_(item);
    if (sp && typeof sp.setProperty === 'function') {
      sp.setProperty(item.id, fitted.serialized);
    }
    if (typeof updateOutboxItemByQueueId_ === 'function') {
      updateOutboxItemByQueueId_(item.id, {
        offerId: newId,
        subject: fitted.item.subject,
        body: fitted.item.body
      });
    }
    rekeyed++;
  });

  if (rekeyed > 0) {
    loadEmailQueue_(true);
  }
  return rekeyed;
}

// Flushes queued emails whose scheduledFlushAt <= Date.now() (or all if forceAll is true).
function flushDueEmails_(forceAll) {
  const queue = loadEmailQueue_(true);
  if (!queue.length) return { sentCount: 0, failedCount: 0 };

  const nowMs = Date.now();
  const settings = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : {};
  const sp = getQueueScriptProps_();
  const processedIds = {};
  let sentCount = 0;
  let failedCount = 0;

  queue.forEach(item => {
    if (!item || item.status !== 'QUEUED') return;
    if (forceAll || nowMs >= Number(item.scheduledFlushAt || 0)) {
      if (!claimQueueItemForProcessing_(sp, item)) return;
      processedIds[item.id] = true;
      try {
        if (typeof sendViaGmailTransport_ === 'function') {
          sendViaGmailTransport_(item.to, item.subject, item.body, settings, item.replyTo);
        }
        item.status = 'SENT';
        sentCount++;
        if (typeof updateOutboxStatusByQueueId_ === 'function') {
          updateOutboxStatusByQueueId_(item.id, 'SENT');
        }
      } catch (err) {
        item.status = 'FAILED';
        item.error = err && err.message ? err.message : String(err);
        failedCount++;
        if (typeof updateOutboxStatusByQueueId_ === 'function') {
          updateOutboxStatusByQueueId_(item.id, 'FAILED', item.error);
        }
      }
    }
  });

  if (sentCount > 0 || failedCount > 0) {
    removeLegacyQueueItemsByIds_(sp, processedIds);
    loadEmailQueue_(true);
  }
  return { sentCount: sentCount, failedCount: failedCount };
}

function cancelQueuedEmailById_(queueId) {
  const targetId = String(queueId || '').trim();
  const queue = loadEmailQueue_(true);
  const sp = getQueueScriptProps_();
  let found = false;
  queue.forEach(item => {
    if (item && item.status === 'QUEUED' && item.id === targetId) {
      if (claimQueueItemForProcessing_(sp, item)) {
        found = true;
        if (typeof updateOutboxStatusByQueueId_ === 'function') {
          updateOutboxStatusByQueueId_(item.id, 'CANCELLED');
        }
      }
    }
  });
  if (found) loadEmailQueue_(true);
  return found;
}

function clearAllQueuedEmails_() {
  const queue = loadEmailQueue_(true);
  const sp = getQueueScriptProps_();
  let clearedCount = 0;
  queue.forEach(item => {
    if (item && item.status === 'QUEUED') {
      if (claimQueueItemForProcessing_(sp, item)) {
        clearedCount++;
        if (typeof updateOutboxStatusByQueueId_ === 'function') {
          updateOutboxStatusByQueueId_(item.id, 'CANCELLED');
        }
      }
    }
  });
  if (sp) deleteQueuePropSafe_(sp, LEGACY_EMAIL_QUEUE_KEY_);
  loadEmailQueue_(true);
  return clearedCount;
}
