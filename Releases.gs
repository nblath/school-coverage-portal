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
  refreshSlots_(ctx);

  const verified = ctx.slots.find(s => s.offerId === slot.offerId);
  const pending = verified && ctx.pendingReleases && ctx.pendingReleases[slot.offerId];
  if (!verified) {
    return respond_(ctx, false, 'EXPIRED', 'This coverage request was released or cancelled while your request was being submitted.');
  }
  if (verified.isOpen || verified.coveringEmail !== user || !pending) {
    return respond_(ctx, false, 'CONFLICT', 'This coverage slot changed concurrently; release request could not be applied.');
  }

  sendReleaseRequestAlertEmail_(verified, user, actor, cleanReason);
  return respond_(ctx, true, 'RELEASE_REQUESTED',
    'Release request submitted for ' + periodLabel_(verified.period) + ' (' + verified.absentTeacher + '). Waiting for administrator approval.');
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
  const verified = ctx.slots.find(s => s.offerId === slot.offerId);
  if (!verified || verified.isOpen) {
    return respond_(ctx, false, 'EXPIRED', 'This coverage slot was released or cancelled concurrently.');
  }
  return respond_(ctx, true, 'RELEASE_REQUEST_CANCELLED',
    'Cancelled release request for ' + periodLabel_(verified.period) + ' (' + verified.absentTeacher + '). You remain scheduled to cover.');
}

/**
 * Admin Action: Approves a teacher's release request (or directly releases a slot)
 * and re-opens it with a fresh Offer_ID (RULE 3).
 */
function approveSlotRelease(offerId) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.APPROVE_RELEASE, ctx);
  return releaseCoverageSlot_(ctx, admin, offerId);
}

/**
 * Admin Action: Denies a teacher's release request; the teacher remains assigned.
 */
function denySlotRelease(offerId, adminNote) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.APPROVE_RELEASE, ctx);

  const slot = ctx.slots.find(s => s.offerId === String(offerId));
  if (!slot) return respond_(ctx, false, 'EXPIRED', 'This coverage request is no longer active.');
  if (slot.isOpen) return respond_(ctx, false, 'INVALID', 'This slot is not an active claimed coverage.');
  if (!ctx.pendingReleases || !ctx.pendingReleases[slot.offerId]) {
    return respond_(ctx, false, 'INVALID', 'No active release request was found for this slot.');
  }

  const note = cleanText_(adminNote, 200) || 'Coverage request could not be released due to staffing needs.';
  appendEvent_(ctx, [
    new Date(), slot.dateStr, slot.offerId, slot.absentTeacher, slot.period,
    note, ACTIONS.DENY_RELEASE, admin, actorName_(ctx, admin)
  ]);
  refreshSlots_(ctx);

  const verified = ctx.slots.find(s => s.offerId === slot.offerId);
  if (!verified || verified.isOpen) {
    return respond_(ctx, false, 'EXPIRED', 'This coverage slot was released or cancelled concurrently before denial took effect.');
  }

  sendReleaseNoticeEmail_(verified.coveringEmail, verified.coveringName, verified, admin, 'kept active (release request denied: ' + note + ')');
  return respond_(ctx, true, 'RELEASE_DENIED',
    'Release request denied for ' + verified.coveringName + ' (' + periodLabel_(verified.period) + '). Teacher remains assigned.');
}

function releaseCoverageSlot_(ctx, user, offerId) {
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

  const actor = actorName_(ctx, user);
  const fence = fencedReleaseOffer_(ctx, slot, user, actor);
  if (!fence.won) {
    return respond_(ctx, false, 'CONFLICT', 'This coverage slot was already released, swapped, or cancelled concurrently.');
  }

  const baseMs = Date.now();
  const newOfferId = buildOfferId_(slot.dateStr, slot.period, slot.absentTeacher);
  const rows = [
    [new Date(baseMs), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.location, ACTIONS.OPEN, user, 'System Re-open']
  ];
  if (slot.coverageNote) {
    rows.push([new Date(baseMs + 1), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.coverageNote, ACTIONS.SLOT_NOTE, user, actor]);
  }
  appendEventsBatch_(ctx, rows);
  refreshSlots_(ctx);

  cancelOfferEmailsAndMaybeNotify_(
    slot.offerId, 'Slot released and re-opened', slot.coveringEmail, slot.coveringName, slot, user, 'released and re-opened for others'
  );
  return respond_(ctx, true, 'RELEASED', periodLabel_(slot.period) + ' (' + slot.absentTeacher + ') released and re-opened.');
}

/**
 * Admin Action (or legacy release): Releases a claimed slot and re-opens it with a fresh Offer_ID (RULE 3).
 * Note: Regular teachers must use `requestSlotRelease(offerId, reason)` for admin approval.
 */
function releaseCoverageSlot(offerId) {
  const user = requireUser_();
  const ctx = loadContext_(user);
  return releaseCoverageSlot_(ctx, user, offerId);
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

  const fence = fencedReleaseOffer_(ctx, slot, admin, actorName_(ctx, admin));
  if (!fence.won) {
    return respond_(ctx, false, 'CONFLICT', 'This coverage need was already removed or modified concurrently.');
  }
  const preRel = inspectOfferStateBeforeRelease_(fence.rawEvents, slot.offerId, fence.releaseIdx);
  const cov = preRel.winningClaim || (!slot.isOpen && slot.coveringEmail ? { email: slot.coveringEmail, name: slot.coveringName || slot.coveringEmail } : null);
  cancelOfferEmailsAndMaybeNotify_(
    slot.offerId, 'Coverage need cancelled', cov ? cov.email : '', cov ? cov.name : '', slot, admin, 'cancelled — coverage is no longer needed'
  );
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
  const fencedItems = targetSlots.map((slot, idx) => ({
    slot: slot,
    built: buildFencedReleaseRow_(slot, admin, actor, baseMs + idx)
  }));
  appendEventsBatch_(ctx, fencedItems.map(x => x.built.row));
  refreshSlots_(ctx);

  const rawEvents = ctx._rawEvents || [];
  const wonSlots = fencedItems
    .filter(x => findReleaseFenceResult_(rawEvents, x.slot.offerId, x.built.fenceTag).won)
    .map(x => x.slot);
  if (wonSlots.length === 0) {
    return respond_(ctx, false, 'CONFLICT', 'Selected coverage slots were already released or modified concurrently.');
  }

  const openRows = [];
  const p2Ms = Date.now();
  wonSlots.forEach((slot, idx) => {
    const newOfferId = buildOfferId_(slot.dateStr, slot.period, slot.absentTeacher);
    openRows.push([new Date(p2Ms + idx * 2), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.location, ACTIONS.OPEN, admin, 'Bulk Re-open']);
    if (slot.coverageNote) {
      openRows.push([new Date(p2Ms + idx * 2 + 1), slot.dateStr, newOfferId, slot.absentTeacher, slot.period, slot.coverageNote, ACTIONS.SLOT_NOTE, admin, actor]);
    }
  });
  appendEventsBatch_(ctx, openRows);
  refreshSlots_(ctx);

  wonSlots.forEach(slot => {
    cancelOfferEmailsAndMaybeNotify_(
      slot.offerId, 'Bulk released', slot.coveringEmail, slot.coveringName, slot, admin, 'released and re-opened for others'
    );
  });
  return respond_(ctx, true, 'BULK_RELEASED',
    'Released and re-opened ' + wonSlots.length + ' coverage slot(s).',
    { releasedCount: wonSlots.length });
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

  const baseMs = Date.now();
  const actor = actorName_(ctx, admin);
  const fencedItems = targetSlots.map((slot, idx) => ({
    slot: slot,
    built: buildFencedReleaseRow_(slot, admin, actor, baseMs + idx)
  }));
  appendEventsBatch_(ctx, fencedItems.map(x => x.built.row));
  refreshSlots_(ctx);

  const rawEvents = ctx._rawEvents || [];
  const wonItems = [];
  fencedItems.forEach(x => {
    const res = findReleaseFenceResult_(rawEvents, x.slot.offerId, x.built.fenceTag);
    if (res.won) wonItems.push({ slot: x.slot, fenceRes: res });
  });
  if (wonItems.length === 0) {
    return respond_(ctx, false, 'CONFLICT', 'Selected coverage needs were already removed concurrently.');
  }

  wonItems.forEach(item => {
    const slot = item.slot;
    const preRel = inspectOfferStateBeforeRelease_(rawEvents, slot.offerId, item.fenceRes.releaseIdx);
    const cov = preRel.winningClaim || (!slot.isOpen && slot.coveringEmail ? { email: slot.coveringEmail, name: slot.coveringName || slot.coveringEmail } : null);
    cancelOfferEmailsAndMaybeNotify_(
      slot.offerId, 'Bulk cancelled', cov ? cov.email : '', cov ? cov.name : '', slot, admin, 'cancelled — coverage is no longer needed'
    );
  });
  return respond_(ctx, true, 'BULK_CANCELLED',
    'Removed ' + wonItems.length + ' coverage need(s).',
    { cancelledCount: wonItems.length });
}
