/**
 * School Coverage Portal — Coverage Board Payload Builder (`Dashboard.gs`)
 *
 * Builds the user-scoped dashboard payload returned by every board mutation (respond_).
 */

/**
 * Builds user-scoped client payload for the Coverage Board
 */
function buildDashboard_(ctx) {
  if (!ctx._emailsFlushed && typeof flushDueEmails_ === 'function') {
    flushDueEmails_(false);
  }
  const user = ctx.user;
  const me = ctx.roster.byEmail[user];
  const role = ctx.role || RBAC.resolveRole(user, ctx);
  const canAssign = role.can(PERMISSIONS.ASSIGN_COVERAGE);
  const canCancel = role.can(PERMISSIONS.CANCEL_NEED);
  const canReleaseAny = role.can(PERMISSIONS.RELEASE_ANY);
  const pendingMap = ctx.pendingReleases || {};

  const slots = ctx.slots.map(s => {
    const pendingReq = pendingMap[s.offerId] || null;
    const isWeekend = typeof checkIsWeekendDate_ === 'function'
      ? checkIsWeekendDate_(s.dateStr)
      : (typeof isWeekendDateStr_ === 'function' ? isWeekendDateStr_(s.dateStr) : false);
    const isMine = !s.isOpen && !!user && s.coveringEmail === user;
    const canSeeNote = role.isAdmin() || isMine;
    const out = {
      dateStr: s.dateStr,
      isWeekend: isWeekend,
      offerId: s.offerId,
      absentTeacher: s.absentTeacher,
      period: s.period,
      periodLabel: periodLabel_(s.period),
      location: s.location,
      coveringEmail: s.coveringEmail,
      coveringName: s.coveringName,
      isOpen: s.isOpen,
      isMine: isMine,
      coverageNote: canSeeNote ? (s.coverageNote || '') : '',
      pendingRelease: !s.isOpen && !!pendingReq,
      releaseReason: (!s.isOpen && pendingReq && (role.isAdmin() || isMine)) ? pendingReq.reason : '',
      releaseRequestedAt: (!s.isOpen && pendingReq && (role.isAdmin() || isMine)) ? pendingReq.requestedAt : '',
      silencedAdvisory: null,
      optimizationAdvisory: null
    };
    if (s.isOpen) {
      out.status = STATUS.OPEN;
      out.myEval = user ? evaluateTeacherForSlot_(ctx, user, s) : null;
      out.canAssign = canAssign;
      out.canCancel = canCancel;
    } else {
      out.canRelease = canReleaseAny;
      out.canModify = canAssign;
      out.canCancel = canCancel;
      out.canRequestRelease = out.isMine && !out.pendingRelease;
      out.canCancelReleaseRequest = (out.isMine || role.isAdmin()) && out.pendingRelease;
      if (role.isAdmin() || out.isMine) {
        out.coverEval = evaluateTeacherForSlot_(ctx, s.coveringEmail, s);
        out.isDoubleBooked = !!(out.coverEval && out.coverEval.isDoubleBooked);
      }
      if (role.isAdmin()) {
        const silenced = (ctx.silencedAdvisories && ctx.silencedAdvisories[s.offerId]) || null;
        out.silencedAdvisory = silenced;
        if (!ctx._advisedInPeriod) ctx._advisedInPeriod = {};
        const pKey = s.dateStr + '|' + s.period;
        if (!ctx._advisedInPeriod[pKey]) ctx._advisedInPeriod[pKey] = {};
        out.optimizationAdvisory = (!silenced && s.dateStr >= ctx.today && typeof evaluateSlotOptimality_ === 'function')
          ? evaluateSlotOptimality_(ctx, s, ctx._advisedInPeriod[pKey])
          : null;
        if (out.optimizationAdvisory && out.optimizationAdvisory.recommendedEmail) {
          ctx._advisedInPeriod[pKey][out.optimizationAdvisory.recommendedEmail.toLowerCase()] = true;
        }
      }
      out.status = out.pendingRelease
        ? STATUS.RELEASE_REQUESTED
        : (out.isDoubleBooked ? STATUS.DOUBLE_BOOKED : STATUS.COVERED);
    }
    return out;
  });

  const dateSet = {};
  dateSet[ctx.today] = true;
  slots.forEach(s => { if (s.dateStr) dateSet[s.dateStr] = true; });

  const pendingList = Object.values(pendingMap).filter(pr => {
    const activeSlot = slots.find(s => s.offerId === pr.offerId && !s.isOpen);
    if (!activeSlot) return false;
    pr.location = activeSlot.location;
    pr.coveringName = activeSlot.coveringName;
    pr.coveringEmail = activeSlot.coveringEmail;
    return role.isAdmin() || pr.requesterEmail === user;
  });

  const canViewBoard = role.can(PERMISSIONS.VIEW_BOARD);
  const extMode = typeof getExternalSignInMode_ === 'function' ? getExternalSignInMode_() : 'DISABLED';

  return {
    version: typeof PORTAL_VERSION !== 'undefined' ? PORTAL_VERSION : '1.0.0',
    currentUser: user,
    realUser: user,
    currentUserName: me ? me.name : '',
    inRoster: !!me,
    isAdmin: role.isAdmin(),
    isRealAdmin: role.isAdmin(),
    isViewingAs: false,
    isLinkedSession: typeof isCurrentSessionLinked_ === 'function' ? isCurrentSessionLinked_() : false,
    guestBoardBlocked: !canViewBoard,
    googleSignInNonce: (!user && extMode !== 'DISABLED' && typeof getOrCreateGoogleSignInNonce_ === 'function') ? getOrCreateGoogleSignInNonce_(false) : '',
    role: role.name,
    permissions: Array.from(role.permissions),
    today: ctx.today,
    dates: canViewBoard ? Object.keys(dateSet).sort() : [ctx.today],
    periods: PERIODS,
    slots: canViewBoard ? slots : [],
    pendingReleases: canViewBoard ? pendingList : [],
    recentNotifications: canViewBoard ? getRecentNotifications_(user, role.isAdmin()) : [],
    portalSettings: filterPortalSettingsForClient_(typeof getPortalSettings_ === 'function' ? getPortalSettings_() : null, role.isAdmin()),
    bellCycle: typeof resolveBellCycleForDate_ === 'function' ? resolveBellCycleForDate_(ctx.today) : null,
    bellCycleConfig: typeof getBellCycleConfig_ === 'function' ? getBellCycleConfig_() : null,
    emailQueueCount: (role.isAdmin() && typeof getQueuedEmails_ === 'function') ? getQueuedEmails_().length : 0,
    roster: canViewBoard ? ctx.roster.list.map(t => {
      const periodKinds = {};
      PERIODS.forEach(p => { periodKinds[p] = classifyScheduleValue_(t.periods[p]); });
      const canSeeEx = role.isAdmin() || t.email === user;
      return {
        email: t.email,
        name: t.name,
        department: t.department,
        homeroom: t.homeroom,
        role: t.role || 'TEACHER',
        subSchedule: t.subSchedule || null,
        exemption: t.exemption ? (canSeeEx ? t.exemption : Object.assign({}, t.exemption, { reason: '' })) : null,
        periods: t.periods,
        periodKinds: periodKinds
      };
    }) : [],
    boardRevision: typeof getBoardRevision_ === 'function' ? getBoardRevision_() : '',
    generatedAt: Utilities.formatDate(new Date(), ctx.tz, 'h:mm:ss a')
  };
}

function filterPortalSettingsForClient_(raw, isAdmin) {
  if (isAdmin || !raw) return raw;
  const filtered = Object.assign({}, raw);
  filtered.replyToEmail = '';
  filtered.fromAlias = '';
  filtered.allowedDomains = '';
  return filtered;
}

function respond_(ctx, ok, status, message, extra) {
  const res = { ok: ok, status: status, message: message, data: buildDashboard_(ctx) };
  if (extra) Object.keys(extra).forEach(k => { res[k] = extra[k]; });
  return res;
}

/**
 * Reads the pre-computed Materialized_View (+ roster) and returns board state.
 * Admins may optionally pass `viewAsEmail` to preview the board from a teacher's perspective.
 */
function getDashboardData(viewAsEmail) {
  const realUser = currentUserEmail_();
  if (typeof isEmailDomainAllowed_ === 'function' && !isEmailDomainAllowed_(realUser) && !isAdmin_(realUser) && !(typeof isEmailOnRoster_ === 'function' && isEmailOnRoster_(realUser))) {
    const allowed = typeof getAllowedDomainsList_ === 'function' ? getAllowedDomainsList_().map(d => '@' + d).join(', ') : '';
    throw new Error('Access denied: This portal is restricted to ' + allowed + ' accounts (' + (realUser || 'anonymous') + ' is not permitted).');
  }
  if (viewAsEmail && isAdmin_(realUser)) {
    const target = String(viewAsEmail).trim().toLowerCase();
    if (target && target !== realUser) {
      const ctx = loadContext_(target);
      const data = buildDashboard_(ctx);
      data.viewingAs = target;
      data.isViewingAs = true;
      data.realAdminUser = realUser;
      data.realUser = realUser;
      data.isRealAdmin = true;
      return data;
    }
  }
  const data = buildDashboard_(loadContext_(realUser));
  data.realUser = realUser;
  data.isRealAdmin = data.isAdmin;
  data.isViewingAs = false;
  return data;
}
