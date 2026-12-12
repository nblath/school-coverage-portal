/**
 * School Coverage Portal — Staff & Permissions Management (`StaffAccess.gs`)
 *
 * Backs the admin-only "Permissions" tab (PermissionsView.html / ClientPermissions.html),
 * combining portal admin role sources, grant/revoke guards, and coverage exemptions.
 */

function collectAdminAccessMeta_(ctx, currentAdmin) {
  let ownerEmail = '';
  let editorEmails = [];
  try {
    if (ctx.ss.getOwner()) ownerEmail = (ctx.ss.getOwner().getEmail() || '').trim().toLowerCase();
    editorEmails = ctx.ss.getEditors().map(u => (u.getEmail() || '').trim().toLowerCase()).filter(Boolean);
  } catch (_e) {
    // Ignore Drive permission read errors
  }

  const propEmails = getAdminEmailsFromProps_();
  const rosterAdmins = ctx.roster.list.filter(t => t.role === 'ADMIN').map(t => t.email);
  const allAdminEmails = Array.from(new Set([ownerEmail].concat(editorEmails, propEmails, rosterAdmins).filter(Boolean)));

  return {
    admin: currentAdmin,
    ownerEmail: ownerEmail,
    editorEmails: editorEmails,
    propEmails: propEmails,
    rosterAdmins: rosterAdmins,
    allAdminEmails: allAdminEmails
  };
}

function evaluateAdminStatusForEmail_(email, meta) {
  const em = String(email || '').trim().toLowerCase();
  const sources = [];
  if (em && em === meta.ownerEmail) sources.push('Sheet Owner');
  if (em && meta.editorEmails.indexOf(em) !== -1) sources.push('Spreadsheet Editor');
  if (em && meta.propEmails.indexOf(em) !== -1) sources.push('Admin Config');
  if (em && meta.rosterAdmins.indexOf(em) !== -1) sources.push('Master_Schedule Role');

  const isAdmin = sources.length > 0;
  const isOwner = Boolean(em && em === meta.ownerEmail);
  const isEditor = Boolean(em && meta.editorEmails.indexOf(em) !== -1);
  const isCurrentUser = Boolean(em && em === meta.admin);
  const hasPortalGrant = Boolean(em && (meta.propEmails.indexOf(em) !== -1 || meta.rosterAdmins.indexOf(em) !== -1));

  let canRevokeAdmin = false;
  let revokeBlockedReason = '';

  if (isAdmin) {
    if (isOwner) {
      revokeBlockedReason = 'Spreadsheet Owner cannot be removed';
    } else if (isCurrentUser) {
      revokeBlockedReason = 'You cannot remove your own admin access';
    } else if (isEditor && !hasPortalGrant) {
      revokeBlockedReason = 'Spreadsheet Editor — remove Drive edit access to revoke';
    } else if (meta.allAdminEmails.length <= 1) {
      revokeBlockedReason = 'Last administrator cannot be removed';
    } else {
      canRevokeAdmin = true;
      if (isEditor) {
        revokeBlockedReason = 'Spreadsheet Editor — remove Drive edit access to revoke completely';
      }
    }
  }

  return {
    isAdmin: isAdmin,
    sources: sources,
    isOwner: isOwner,
    isEditor: isEditor,
    isCurrentUser: isCurrentUser,
    hasPortalGrant: hasPortalGrant,
    canGrantAdmin: !isAdmin,
    canRevokeAdmin: canRevokeAdmin,
    revokeBlockedReason: revokeBlockedReason
  };
}

/**
 * Returns combined staff access, admin role sources, and coverage exemption status for all roster teachers.
 */
function getStaffAccessData() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  return getStaffAccessData_(ctx);
}

function getStaffAccessData_(ctx) {
  const admin = (ctx && ctx.user) ? ctx.user : requireAdmin_();
  const perm = (typeof PERMISSIONS !== 'undefined' && PERMISSIONS.MANAGE_EXEMPTIONS)
    ? PERMISSIONS.MANAGE_EXEMPTIONS
    : PERMISSIONS.MANAGE_ADMINS;
  RBAC.requirePermission(admin, perm, ctx);

  const meta = collectAdminAccessMeta_(ctx, admin);

  const ytdByEmail = {};
  const syStart = typeof schoolYearStart_ === 'function' ? schoolYearStart_(ctx.today) : '0000-01-01';
  if (typeof getCachedArchiveSummary_ === 'function') {
    const archSummary = getCachedArchiveSummary_(ctx);
    Object.keys(archSummary.byEmail || {}).forEach(em => {
      ytdByEmail[em] = archSummary.byEmail[em].ytdCompleted || 0;
    });
    (ctx.slots || []).forEach(s => {
      if (!s.isOpen && s.coveringEmail && s.dateStr >= syStart && s.dateStr <= ctx.today) {
        ytdByEmail[s.coveringEmail] = (ytdByEmail[s.coveringEmail] || 0) + 1;
      }
    });
  } else if (typeof buildAnalytics_ === 'function') {
    const archiveSheet = ctx.ss ? ctx.ss.getSheetByName(SHEETS.ARCHIVE) : null;
    const archive = archiveSheet ? readSlotRows_(archiveSheet, ctx.tz, ctx.roster) : [];
    const analytics = buildAnalytics_(archive, ctx.slots, ctx.roster, ctx.today);
    if (analytics && Array.isArray(analytics.teachers)) {
      analytics.teachers.forEach(t => { ytdByEmail[t.email] = t.total || 0; });
    }
  }

  const staff = ctx.roster.list.map(t => {
    const adm = evaluateAdminStatusForEmail_(t.email, meta);
    const ex = typeof buildExemptionObject_ === 'function' ? buildExemptionObject_(t, ctx.today) : null;
    return {
      email: t.email,
      name: t.name,
      department: t.department,
      homeroom: t.homeroom || '',
      role: adm.isAdmin ? 'ADMIN' : (t.role || 'TEACHER'),
      rosterRole: t.role || 'TEACHER',
      isAdmin: adm.isAdmin,
      sources: adm.sources,
      adminSources: adm.sources,
      isOwner: adm.isOwner,
      isEditor: adm.isEditor,
      isCurrentUser: adm.isCurrentUser,
      canGrantAdmin: adm.canGrantAdmin,
      canRevokeAdmin: adm.canRevokeAdmin,
      canRemove: adm.canRevokeAdmin,
      revokeBlockedReason: adm.revokeBlockedReason,
      exemptStart: t.exemptStart || '',
      exemptUntil: t.exemptUntil || '',
      exemptReason: t.exemptReason || '',
      exemption: ex,
      coverageYtd: ytdByEmail[t.email] || 0
    };
  });

  const nonRosterAdmins = meta.allAdminEmails
    .filter(em => !ctx.roster.byEmail[em])
    .map(em => {
      const adm = evaluateAdminStatusForEmail_(em, meta);
      return {
        email: em,
        name: em.split('@')[0],
        department: 'Administration',
        role: 'ADMIN',
        isAdmin: true,
        sources: adm.sources,
        adminSources: adm.sources,
        isOwner: adm.isOwner,
        isEditor: adm.isEditor,
        isCurrentUser: adm.isCurrentUser,
        canGrantAdmin: false,
        canRevokeAdmin: adm.canRevokeAdmin,
        canRemove: adm.canRevokeAdmin,
        revokeBlockedReason: adm.revokeBlockedReason
      };
    });

  return {
    ok: true,
    today: ctx.today,
    currentUser: admin,
    owner: meta.ownerEmail,
    staff: staff,
    nonRosterAdmins: nonRosterAdmins,
    counts: {
      totalStaff: staff.length,
      admins: meta.allAdminEmails.length,
      rosterAdmins: staff.filter(s => s.isAdmin).length,
      exemptActive: staff.filter(s => s.exemption && s.exemption.state === 'ACTIVE').length,
      exemptUpcoming: staff.filter(s => s.exemption && s.exemption.state === 'UPCOMING').length,
      exemptExpired: staff.filter(s => s.exemption && s.exemption.state === 'EXPIRED').length
    }
  };
}
