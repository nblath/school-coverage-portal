/**
 * School Coverage Portal — Internal Workspace Email Notifications (`Notifications.gs`)
 *
 * All mail goes through MailApp.sendEmail() (send-only `script.send_mail` scope) from the internal
 * domain; respects Portal Settings (`DRY_RUN` default, `DELAYED_QUEUE` debounced queue, or `IMMEDIATE`).
 */

// In-memory / CacheService notification log for UI visibility
const RECENT_EMAILS_MEMORY_ = [];

function hydrateRecentEmails_() {
  try {
    const cache = CacheService.getScriptCache();
    const raw = cache ? cache.get('RECENT_EMAILS') : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        RECENT_EMAILS_MEMORY_.splice(0, RECENT_EMAILS_MEMORY_.length, ...parsed);
      }
    }
  } catch (_e) {
    // Ignore cache read/parse errors
  }
  return RECENT_EMAILS_MEMORY_;
}

function syncRecentEmailsCache_() {
  try {
    const cache = CacheService.getScriptCache();
    if (cache) {
      const compact = RECENT_EMAILS_MEMORY_.slice(0, 20).map(it => (
        it && typeof it.body === 'string' && it.body.length > 1500
          ? Object.assign({}, it, { body: it.body.slice(0, 1500) + '\n...[truncated]' })
          : it
      ));
      cache.put('RECENT_EMAILS', JSON.stringify(compact), 21600);
    }
  } catch (_e) {
    // Ignore cache limits
  }
}

function recordNotification_(to, subject, body, type, meta) {
  hydrateRecentEmails_();
  const m = meta || {};
  const item = {
    id: 'OUT_' + Utilities.getUuid().slice(0, 8),
    queueId: m.queueId || '',
    offerId: m.offerId || '',
    to: to,
    subject: subject,
    body: body,
    type: type || 'INFO',
    status: m.status || 'SENT',
    replyTo: m.replyTo || '',
    error: m.error || '',
    timestamp: Utilities.formatDate(new Date(), 'America/New_York', 'h:mm:ss a')
  };
  RECENT_EMAILS_MEMORY_.unshift(item);
  if (RECENT_EMAILS_MEMORY_.length > 35) RECENT_EMAILS_MEMORY_.pop();
  syncRecentEmailsCache_();
  return item;
}

function updateOutboxItemByQueueId_(queueId, patch) {
  if (!queueId || !patch || typeof patch !== 'object') return;
  hydrateRecentEmails_();
  let updated = false;
  RECENT_EMAILS_MEMORY_.forEach(item => {
    if (item && item.queueId === queueId) {
      Object.assign(item, patch);
      updated = true;
    }
  });
  if (updated) syncRecentEmailsCache_();
}

function updateOutboxStatusByQueueId_(queueId, newStatus, optError) {
  const patch = { status: newStatus };
  if (optError) patch.error = String(optError);
  updateOutboxItemByQueueId_(queueId, patch);
}

function getRecentNotifications_(userEmail, isAdmin) {
  hydrateRecentEmails_();
  const list = RECENT_EMAILS_MEMORY_.slice();
  if (isAdmin) return list.slice(0, 20);
  const target = String(userEmail || '').trim().toLowerCase();
  return list.filter(n => {
    const recipients = String(n.to || '').toLowerCase().split(',').map(s => s.trim());
    return recipients.indexOf(target) !== -1;
  }).slice(0, 10);
}

function sendViaGmailTransport_(to, subject, body, settings, replyTo) {
  const cfg = settings || (typeof getPortalSettings_ === 'function' ? getPortalSettings_() : {});
  let senderName = cleanText_(cfg.senderDisplayName, 80) || 'School Coverage Portal';
  if (cfg.schoolName && senderName === 'School Coverage Portal') {
    senderName = cfg.schoolName + ' Coverage Portal';
  }
  const mailOpts = {
    name: senderName
  };
  const rawReplyTo = cleanText_(replyTo || cfg.replyToEmail, 120).toLowerCase();
  if (rawReplyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawReplyTo) && !/@no-email\.local$/i.test(rawReplyTo)) {
    mailOpts.replyTo = rawReplyTo;
  }
  MailApp.sendEmail(to, subject, body, mailOpts);
}

function dispatchPortalEmail_(opts) {
  if (typeof flushDueEmails_ === 'function') {
    flushDueEmails_(false);
  }
  const settings = typeof getPortalSettings_ === 'function'
    ? getPortalSettings_()
    : { emailMode: 'DRY_RUN', emailDelayMinutes: 3, senderDisplayName: 'School Coverage Portal', replyToEmail: '' };

  const rawTo = String(opts.to || '').trim();
  const validRecipients = rawTo.split(',').map(s => s.trim()).filter(r => r && r.indexOf('@') !== -1 && !/@no-email\.local$/i.test(r));
  const to = validRecipients.join(', ');
  const subject = cleanText_(opts.subject, 180);
  const body = String(opts.body || '');
  const type = opts.type || 'INFO';
  const offerId = String(opts.offerId || '');
  const replyTo = cleanText_(opts.replyTo || settings.replyToEmail, 120);

  if (!to) {
    recordNotification_(rawTo || 'no-email-sub', subject, body, type, { status: 'SKIPPED_NO_EMAIL', offerId: offerId, replyTo: replyTo });
    return { sent: false, queued: false, skippedNoEmail: true, status: 'SKIPPED_NO_EMAIL' };
  }

  if (settings.emailMode === 'DRY_RUN') {
    recordNotification_(to, subject, body, type, {
      status: 'DRY_RUN',
      offerId: offerId,
      replyTo: replyTo
    });
    return { sent: false, queued: false, dryRun: true, status: 'DRY_RUN' };
  }

  if (settings.emailMode === 'DELAYED_QUEUE' && typeof enqueueDelayedEmail_ === 'function') {
    const queued = enqueueDelayedEmail_({
      offerId: offerId,
      to: to,
      subject: subject,
      body: body,
      type: type,
      replyTo: replyTo,
      delayMinutes: settings.emailDelayMinutes
    });
    recordNotification_(to, subject, body, type, {
      status: 'QUEUED',
      queueId: queued.id,
      offerId: offerId,
      replyTo: replyTo
    });
    return { sent: false, queued: true, dryRun: false, status: 'QUEUED', queueId: queued.id };
  }

  try {
    sendViaGmailTransport_(to, subject, body, settings, replyTo);
  } catch (err) {
    recordNotification_(to, subject, body, type, {
      status: 'FAILED',
      offerId: offerId,
      replyTo: replyTo,
      error: err && err.message ? err.message : String(err)
    });
    throw err;
  }
  recordNotification_(to, subject, body, type, {
    status: 'SENT',
    offerId: offerId,
    replyTo: replyTo
  });
  return { sent: true, queued: false, dryRun: false, status: 'SENT' };
}

/**
 * Internal Workspace Email Notifications (private to backend — trailing underscore)
 */
function sendCoverageConfirmationEmail_(email, coveringName, slot, assignedBy) {
  try {
    const settings = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : {};
    if (assignedBy && settings.notifyOnAssign === false) return;
    if (!assignedBy && settings.notifyOnClaim === false) return;

    const subject = '[Coverage Confirmed] ' + periodLabel_(slot.period) + ' - ' + slot.location + ' (' + slot.dateStr + ')';
    const bodyLines = [
      'Hi ' + coveringName + ',',
      '',
      assignedBy ? 'You have been assigned to cover the following class by ' + assignedBy + ':' : 'Thank you for covering the following class:',
      '- Date: ' + slot.dateStr,
      '- Period: ' + periodLabel_(slot.period),
      '- Absent Teacher: ' + slot.absentTeacher,
      '- Location / Course: ' + slot.location
    ];
    if (slot.coverageNote) {
      bodyLines.push('- Coverage Note: ' + slot.coverageNote);
    }
    bodyLines.push(
      '',
      'If you have an emergency conflict, please open the School Coverage Portal and submit a Release Request with your reason for administrator approval.'
    );
    const body = bodyLines.join('\n');

    const fallbackReply = (typeof getAdminEmailsFromProps_ === 'function' && getAdminEmailsFromProps_()[0]) || '';
    dispatchPortalEmail_({
      to: email,
      subject: subject,
      body: body,
      type: 'CONFIRMED',
      offerId: slot.offerId,
      replyTo: settings.replyToEmail || assignedBy || fallbackReply
    });
  } catch (e) {
    console.warn('Email skipped or failed: ' + e.message);
  }
}

function sendReleaseRequestAlertEmail_(slot, requesterEmail, requesterName, reason) {
  try {
    const settings = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : {};
    if (settings.notifyOnReleaseRequest === false) return;

    let adminRecipients = typeof getAdminEmailsFromProps_ === 'function' ? getAdminEmailsFromProps_() : [];
    if (!adminRecipients.length) {
      try {
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        if (ss) {
          const owner = ss.getOwner && ss.getOwner() ? String(ss.getOwner().getEmail() || '').trim().toLowerCase() : '';
          const editors = ss.getEditors ? ss.getEditors().map(u => String(u.getEmail() || '').trim().toLowerCase()).filter(Boolean) : [];
          adminRecipients = Array.from(new Set([owner].concat(editors).filter(Boolean)));
        }
      } catch (_e) { /* ignore */ }
    }
    const to = adminRecipients.join(',');

    const subject = '[Release Requested] ' + periodLabel_(slot.period) + ' - ' + slot.absentTeacher + ' (' + slot.dateStr + ')';
    const body = [
      'Coverage Coordinator Alert:',
      '',
      requesterName + ' (' + requesterEmail + ') has requested to be released from covering:',
      '- Date: ' + slot.dateStr,
      '- Period: ' + periodLabel_(slot.period),
      '- Absent Teacher: ' + slot.absentTeacher,
      '- Location: ' + slot.location,
      '- Reason Provided: "' + reason + '"',
      '',
      'Please review and Approve or Deny this request on the School Coverage Portal.'
    ].join('\n');

    dispatchPortalEmail_({
      to: to,
      subject: subject,
      body: body,
      type: 'RELEASE_REQUEST',
      offerId: slot.offerId,
      replyTo: requesterEmail
    });
  } catch (e) {
    console.warn('Email skipped or failed: ' + e.message);
  }
}

function sendReleaseNoticeEmail_(email, coveringName, slot, actorEmail, what) {
  try {
    const settings = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : {};
    if (settings.notifyOnReleaseDecision === false) return;

    const subject = '[Coverage Update] ' + periodLabel_(slot.period) + ' - ' + slot.location + ' (' + slot.dateStr + ')';
    const body = [
      'Hi ' + coveringName + ',',
      '',
      'Your coverage for ' + slot.absentTeacher + "'s " + periodLabel_(slot.period) + ' (' + slot.location + ') on ' + slot.dateStr +
        ' was ' + what + ' by ' + actorEmail + '.',
      '',
      'Check the School Coverage Portal for your current schedule.'
    ].join('\n');

    const fallbackReply = (typeof getAdminEmailsFromProps_ === 'function' && getAdminEmailsFromProps_()[0]) || '';
    dispatchPortalEmail_({
      to: email,
      subject: subject,
      body: body,
      type: 'UPDATE',
      offerId: slot.offerId,
      replyTo: settings.replyToEmail || actorEmail || fallbackReply
    });
  } catch (e) {
    console.warn('Email skipped or failed: ' + e.message);
  }
}
