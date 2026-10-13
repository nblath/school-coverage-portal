/**
 * School Coverage Portal — Release Requests, Releases & Cancellations (`Releases.gs`)
 *
 * Released slots always re-open under a fresh Offer_ID (RULE 3).
 */

/**
 * Teacher Action: Submits a request to be released from a claimed coverage slot with a reason.
 * Requires Admin approval before the slot is released.
 */
function requestSlotRelease(offerId, reason) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot) return respond_(ctx, false, 'EXPIRED', 'This coverage request is no longer active.');
  if (slot.isOpen) return respond_(ctx, false, 'INVALID', 'This slot is not claimed.');
  if (slot.coveringEmail !== user) {
    return respond_(ctx, false, 'FORBIDDEN', 'You can only request release for your own assigned coverage.');
  }
  if (ctx.pendingReleases && ctx.pendingReleases[slot.offerId]) {
    return respond_(ctx, false, 'CONFLICT', 'A release request is already pending for this slot.');
  }

  const cleanReason = cleanText_(reason, 200);
  if (!cleanReason) {
    return respond_(ctx, false, 'INVALID', 'Please provide a reason for requesting out of this coverage.');
  }

  const actor = actorName_(ctx, user);
  appendEvent_(ctx, [
    new Date(), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period,
    cleanReason, ACTIONS.REQUEST_RELEASE, user, actor
  ]);

  sendReleaseRequestAlertEmail_(slot, user, actor, cleanReason);
  refreshSlots_(ctx);
  return respond_(ctx, true, 'RELEASE_REQUESTED',
    'Release request submitted for ' + periodLabel_(slot.period) + ' (' + slot.absentTeacher + '). Waiting for administrator approval.');
}

/**
 * Teacher Action: Cancels their own pending release request so they remain assigned to cover the slot.
 */
function cancelSlotReleaseRequest(offerId) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot) return respond_(ctx, false, 'EXPIRED', 'This coverage request is no longer active.');
  if (slot.isOpen) return respond_(ctx, false, 'INVALID', 'This slot is not claimed.');
  if (slot.coveringEmail !== user) {
    return respond_(ctx, false, 'FORBIDDEN', 'You can only cancel release requests for your own assigned coverage.');
  }

  const pendingReq = (ctx.pendingReleases || {})[slot.offerId];
  if (!pendingReq) {
    return respond_(ctx, false, 'INVALID', 'No active release request was found for this slot.');
  }

  const actor = actorName_(ctx, user);
  appendEvent_(ctx, [
    new Date(), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period,
    'Release request cancelled by ' + actor, ACTIONS.CANCEL_RELEASE, user, actor
  ]);

  refreshSlots_(ctx);
  return respond_(ctx, true, 'RELEASE_REQUEST_CANCELLED',
    'Cancelled release request for ' + periodLabel_(slot.period) + ' (' + slot.absentTeacher + '). You remain scheduled to cover.');
}

/**
 * Admin Action: Approves a teacher's release request (or directly releases a slot)
 * and re-opens it with a fresh Offer_ID (RULE 3).
 */
function approveSlotRelease(offerId) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.APPROVE_RELEASE, ctx);
  return releaseCoverageSlot(offerId);
}

/**
 * Admin Action: Denies a teacher's release request; the teacher remains assigned.
 */
function denySlotRelease(offerId, adminNote) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.RELEASE_ANY, ctx);

  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot || slot.isOpen) return respond_(ctx, false, 'INVALID', 'This slot is not an active claimed coverage.');

  const note = cleanText_(adminNote, 200) || 'Coverage request could not be released due to staffing needs.';
  appendEvent_(ctx, [
    new Date(), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period,
    note, ACTIONS.DENY_RELEASE, admin, actorName_(ctx, admin)
  ]);

  sendReleaseNoticeEmail_(slot.coveringEmail, slot.coveringName, slot, admin, 'kept active (release request denied: ' + note + ')');
  refreshSlots_(ctx);
  return respond_(ctx, true, 'RELEASE_DENIED',
    'Release request denied for ' + slot.coveringName + ' (' + periodLabel_(slot.period) + '). Teacher remains assigned.');
}

/**
 * Admin Action (or legacy release): Releases a claimed slot and re-opens it with a fresh Offer_ID (RULE 3).
 * Note: Regular teachers must use `requestSlotRelease(offerId, reason)` for admin approval.
 */
function releaseCoverageSlot(offerId) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot) return respond_(ctx, false, 'EXPIRED', 'This coverage request is no longer active.');
  if (slot.isOpen) return respond_(ctx, false, 'INVALID', 'This slot is not claimed — nothing to release.');

  if (!ctx.role.can(PERMISSIONS.RELEASE_ANY) && !ctx.role.can(PERMISSIONS.RELEASE_OWN)) {
    return respond_(ctx, false, 'FORBIDDEN',
      'Teachers cannot directly remove coverage. Please use "Request Release" to submit a reason for administrator approval.');
  }
  if (slot.coveringEmail !== user && !ctx.role.can(PERMISSIONS.RELEASE_ANY)) {
    return respond_(ctx, false, 'FORBIDDEN', 'Only an administrator can release this slot.');
  }

  const baseMs = Date.now();
  const actor = actorName_(ctx, user);

  // 1. RELEASE the old fencing token and 2. Re-open under fresh Offer_ID (RULE 3)
  const newOfferId = buildOfferId_(slot.dateStr, slot.period, slot.absentTeacher);
  const rows = [
    [new Date(baseMs), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, slot.location, ACTIONS.RELEASE, user, actor],
    [new Date(baseMs + 1), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.location, ACTIONS.OPEN, user, 'System Re-open']
  ];
  if (slot.coverageNote) {
    rows.push([new Date(baseMs + 2), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.coverageNote, ACTIONS.SLOT_NOTE, user, actor]);
  }
  appendEventsBatch_(ctx, rows);

  const superseded = typeof cancelQueuedEmailsForOffer_ === 'function'
    ? cancelQueuedEmailsForOffer_(slot.offerId, 'Slot released and re-opened')
    : 0;
  if (superseded === 0 && slot.coveringEmail !== user) {
    sendReleaseNoticeEmail_(slot.coveringEmail, slot.coveringName, slot, user, 'released and re-opened for others');
  }
  refreshSlots_(ctx);
  return respond_(ctx, true, 'RELEASED', periodLabel_(slot.period) + ' (' + slot.absentTeacher + ') released and re-opened.');
}

/**
 * Admin Action: withdraws a coverage need entirely (RELEASE with no re-open).
 */
function cancelCoverageSlot(offerId) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.CANCEL_NEED, ctx);

  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot) return respond_(ctx, false, 'EXPIRED', 'This coverage request is no longer active.');

  appendEvent_(ctx, [new Date(), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, slot.location, ACTIONS.RELEASE, admin, actorName_(ctx, admin)]);
  const superseded = typeof cancelQueuedEmailsForOffer_ === 'function'
    ? cancelQueuedEmailsForOffer_(slot.offerId, 'Coverage need cancelled')
    : 0;
  if (!slot.isOpen && superseded === 0 && slot.coveringEmail !== admin) {
    sendReleaseNoticeEmail_(slot.coveringEmail, slot.coveringName, slot, admin, 'cancelled — coverage is no longer needed');
  }
  refreshSlots_(ctx);
  return respond_(ctx, true, 'CANCELLED', 'Removed ' + periodLabel_(slot.period) + ' coverage need for ' + slot.absentTeacher + '.');
}

// Alias for cancelCoverageSlot
function cancelCoverageNeed(offerId) {
  return cancelCoverageSlot(offerId);
}

/**
 * Admin Bulk Action: Releases multiple claimed slots and re-opens each with a fresh Offer_ID (RULE 3).
 */
function bulkReleaseSlots(offerIds) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.RELEASE_ANY, ctx);

  if (!Array.isArray(offerIds) || offerIds.length === 0) {
    return respond_(ctx, false, 'INVALID', 'Select at least one claimed slot to release.');
  }
  if (offerIds.length > 50) {
    throw new Error('Batch size limit exceeded: maximum 50 slots per bulk release.');
  }

  const idSet = new Set(offerIds.map(String));
  const targetSlots = ctx.slots.filter(s => idSet.has(s.offerId) && !s.isOpen);
  if (targetSlots.length === 0) {
    return respond_(ctx, false, 'INVALID', 'None of the selected slots are currently claimed.');
  }

  const baseMs = Date.now();
  const actor = actorName_(ctx, admin);
  const eventsToAppend = [];

  targetSlots.forEach((slot, idx) => {
    eventsToAppend.push([new Date(baseMs + idx * 3), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, slot.location, ACTIONS.RELEASE, admin, actor]);
    const newOfferId = buildOfferId_(slot.dateStr, slot.period, slot.absentTeacher);
    eventsToAppend.push([new Date(baseMs + idx * 3 + 1), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.location, ACTIONS.OPEN, admin, 'Bulk Re-open']);
    if (slot.coverageNote) {
      eventsToAppend.push([new Date(baseMs + idx * 3 + 2), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.coverageNote, ACTIONS.SLOT_NOTE, admin, actor]);
    }
    const superseded = typeof cancelQueuedEmailsForOffer_ === 'function'
      ? cancelQueuedEmailsForOffer_(slot.offerId, 'Bulk released')
      : 0;
    if (superseded === 0 && slot.coveringEmail && slot.coveringEmail !== admin) {
      sendReleaseNoticeEmail_(slot.coveringEmail, slot.coveringName, slot, admin, 'released and re-opened for others');
    }
  });

  if (eventsToAppend.length) appendEventsBatch_(ctx, eventsToAppend);
  refreshSlots_(ctx);
  return respond_(ctx, true, 'BULK_RELEASED',
    'Released and re-opened ' + targetSlots.length + ' coverage slot(s).',
    { releasedCount: targetSlots.length });
}

/**
 * Admin Bulk Action: Permanently removes/cancels multiple coverage needs (RELEASE with no re-open).
 */
function bulkCancelNeeds(offerIds) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.CANCEL_NEED, ctx);

  if (!Array.isArray(offerIds) || offerIds.length === 0) {
    return respond_(ctx, false, 'INVALID', 'Select at least one slot to remove.');
  }
  if (offerIds.length > 50) {
    throw new Error('Batch size limit exceeded: maximum 50 slots per bulk cancel.');
  }

  const idSet = new Set(offerIds.map(String));
  const targetSlots = ctx.slots.filter(s => idSet.has(s.offerId));
  if (targetSlots.length === 0) {
    return respond_(ctx, false, 'INVALID', 'None of the selected slots were found.');
  }

  const now = new Date();
  const actor = actorName_(ctx, admin);
  const cancelEvents = [];

  targetSlots.forEach(slot => {
    cancelEvents.push([now, slot.dateStr, slot.offerId, slot.absentTeacher, slot.period, slot.location, ACTIONS.RELEASE, admin, actor]);
    const superseded = typeof cancelQueuedEmailsForOffer_ === 'function'
      ? cancelQueuedEmailsForOffer_(slot.offerId, 'Bulk cancelled')
      : 0;
    if (!slot.isOpen && superseded === 0 && slot.coveringEmail && slot.coveringEmail !== admin) {
      sendReleaseNoticeEmail_(slot.coveringEmail, slot.coveringName, slot, admin, 'cancelled — coverage is no longer needed');
    }
  });

  if (cancelEvents.length) appendEventsBatch_(ctx, cancelEvents);
  refreshSlots_(ctx);
  return respond_(ctx, true, 'BULK_CANCELLED',
    'Removed ' + targetSlots.length + ' coverage need(s).',
    { cancelledCount: targetSlots.length });
}
