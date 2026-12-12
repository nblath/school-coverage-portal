/**
 * School Coverage Portal — Role-Based Access Control (`Rbac.gs`)
 */

const PERMISSIONS = Object.freeze({
  VIEW_BOARD: 'view_board',
  CLAIM_COVERAGE: 'claim_coverage',
  REQUEST_RELEASE: 'request_release',
  RELEASE_OWN: 'release_own',
  APPROVE_RELEASE: 'approve_release',
  VIEW_MASTER_SCHEDULE: 'view_master_schedule',
  VIEW_AVAILABILITY_FINDER: 'view_availability_finder',
  ASSIGN_COVERAGE: 'assign_coverage',
  RELEASE_ANY: 'release_any',
  CANCEL_NEED: 'cancel_need',
  REPORT_ABSENCE: 'report_absence',
  POST_ABSENCE: 'report_absence',
  QUICK_ADD_SLOT: 'quick_add_slot',
  VIEW_ADMIN_ANALYTICS: 'view_admin_analytics',
  VIEW_ACTIVITY_LEDGER: 'view_activity_ledger',
  EXPORT_PAYROLL_CSV: 'export_payroll_csv',
  SYSTEM_MAINTENANCE: 'system_maintenance',
  MANAGE_SCHEDULE: 'manage_schedule',
  MANAGE_ADMINS: 'manage_admins',
  MANAGE_EXEMPTIONS: 'manage_exemptions'
});

const ROLES = Object.freeze({
  ADMIN: 'ADMIN',
  TEACHER: 'TEACHER',
  GUEST: 'GUEST'
});

/**
 * Class representing an authenticated user's role and permission set.
 */
class RbacRole {
  constructor(name, permissions = []) {
    this.name = name;
    this.permissions = new Set(permissions);
  }

  can(permission) {
    if (!permission) return false;
    return this.permissions.has(permission);
  }

  require(permission, message) {
    if (!this.can(permission)) {
      throw new Error(message || `Access denied: permission "${permission}" required for role "${this.name}".`);
    }
  }

  isAdmin() {
    return this.name === ROLES.ADMIN;
  }

  isTeacher() {
    return this.name === ROLES.TEACHER;
  }

  isGuest() {
    return this.name === ROLES.GUEST;
  }

  toJSON() {
    return {
      name: this.name,
      permissions: Array.from(this.permissions),
      isAdmin: this.isAdmin(),
      isTeacher: this.isTeacher()
    };
  }
}

/**
 * Server-side RBAC Manager
 */
const RBAC = {
  getPermissionsForRole: function(roleName) {
    switch (roleName) {
      case ROLES.ADMIN:
        return Object.values(PERMISSIONS);
      case ROLES.TEACHER:
        return [
          PERMISSIONS.VIEW_BOARD,
          PERMISSIONS.CLAIM_COVERAGE,
          PERMISSIONS.REQUEST_RELEASE,
          PERMISSIONS.VIEW_MASTER_SCHEDULE,
          PERMISSIONS.VIEW_AVAILABILITY_FINDER
        ];
      case ROLES.GUEST:
      default:
        return isGuestBoardViewAllowed_() ? [PERMISSIONS.VIEW_BOARD] : [];
    }
  },

  resolveRole: function(email, ctx) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) {
      if (!isEmailDomainAllowed_('')) return new RbacRole(ROLES.GUEST, []);
      return new RbacRole(ROLES.GUEST, this.getPermissionsForRole(ROLES.GUEST));
    }
    if (isAdmin_(cleanEmail)) {
      return new RbacRole(ROLES.ADMIN, this.getPermissionsForRole(ROLES.ADMIN));
    }
    const domainAllowed = isEmailDomainAllowed_(cleanEmail);
    if (ctx && ctx.roster && ctx.roster.byEmail) {
      const hasRoster = Array.isArray(ctx.roster.list)
        ? ctx.roster.list.length > 0
        : Object.keys(ctx.roster.byEmail).length > 0;
      if (hasRoster && ctx.roster.byEmail[cleanEmail]) {
        return new RbacRole(ROLES.TEACHER, this.getPermissionsForRole(ROLES.TEACHER));
      }
      if (!domainAllowed || hasRoster) {
        return new RbacRole(ROLES.GUEST, domainAllowed ? this.getPermissionsForRole(ROLES.GUEST) : []);
      }
      return new RbacRole(ROLES.TEACHER, this.getPermissionsForRole(ROLES.TEACHER));
    }
    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const schedSheet = ss ? ss.getSheetByName(SHEETS.ROSTER) : null;
      if (schedSheet && schedSheet.getLastRow() >= 2) {
        const roster = readRoster_(schedSheet);
        if (roster.list.length > 0 && roster.byEmail[cleanEmail]) {
          return new RbacRole(ROLES.TEACHER, this.getPermissionsForRole(ROLES.TEACHER));
        }
        if (!domainAllowed || roster.list.length > 0) {
          return new RbacRole(ROLES.GUEST, domainAllowed ? this.getPermissionsForRole(ROLES.GUEST) : []);
        }
      }
    } catch (_e) {
      // Ignore if sheet is not accessible
    }
    if (!domainAllowed) {
      return new RbacRole(ROLES.GUEST, []);
    }
    return new RbacRole(ROLES.TEACHER, this.getPermissionsForRole(ROLES.TEACHER));
  },

  hasPermission: function(email, permission, ctx) {
    const role = this.resolveRole(email, ctx);
    return role.can(permission);
  },

  requirePermission: function(email, permission, ctx, customMessage) {
    const role = this.resolveRole(email, ctx);
    role.require(permission, customMessage);
    return role;
  }
};

function isGuestBoardViewAllowed_() {
  if (typeof getPortalSettings_ !== 'function') return false;
  const cfg = getPortalSettings_();
  return Boolean(cfg && cfg.allowGuestBoardView === true);
}

function getExternalSignInMode_() {
  if (typeof getPortalSettings_ !== 'function') return 'DISABLED';
  const cfg = getPortalSettings_();
  const mode = String((cfg && cfg.externalSignInMode) || 'DISABLED').trim().toUpperCase();
  return ['DISABLED', 'ROSTER_ONLY', 'ALLOW_ALL'].indexOf(mode) !== -1 ? mode : 'DISABLED';
}

function getAllowedDomainsList_() {
  if (typeof getPortalSettings_ !== 'function') return [];
  const cfg = getPortalSettings_();
  const raw = (cfg && cfg.allowedDomains) ? String(cfg.allowedDomains) : '';
  if (!raw.trim()) return [];
  return raw.toLowerCase().split(/[\s,;]+/).map(d => d.replace(/^@+/, '').trim()).filter(Boolean);
}

function isEmailDomainAllowed_(email) {
  const allowed = getAllowedDomainsList_();
  if (!allowed.length) return true;
  const clean = String(email || '').trim().toLowerCase();
  const atIdx = clean.lastIndexOf('@');
  if (atIdx === -1) return false;
  const domain = clean.slice(atIdx + 1);
  return allowed.some(d => domain === d || domain.endsWith('.' + d));
}

const LINKED_SESSION_PREFIX_ = 'LINKED_SESSION:';
const LINKED_SESSION_TTL_MS_ = 30 * 86400000;

function getSessionTempKey_() {
  try {
    if (typeof Session !== 'undefined' && typeof Session.getTemporaryActiveUserKey === 'function') {
      const tk = String(Session.getTemporaryActiveUserKey() || '').trim();
      if (tk) return 'TK_' + tk;
    }
  } catch (_e) {
    // Ignore
  }
  return '';
}

function isEmailOnRoster_(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return false;
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const schedSheet = ss ? ss.getSheetByName(SHEETS.ROSTER) : null;
    if (schedSheet && schedSheet.getLastRow() >= 2) {
      const roster = readRoster_(schedSheet);
      return Boolean(roster && roster.byEmail && roster.byEmail[clean]);
    }
  } catch (_e) { /* Ignore */ }
  return false;
}

function deleteScriptPropSafe_(sp, key) {
  if (!sp) return;
  if (typeof sp.deleteProperty === 'function') sp.deleteProperty(key);
  else if (typeof sp.setProperty === 'function') sp.setProperty(key, '');
}

function pruneExpiredLinkedSessions_(sp, nowMs) {
  try {
    if (!sp || typeof sp.getKeys !== 'function') return;
    const keys = sp.getKeys();
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!k || k.indexOf(LINKED_SESSION_PREFIX_) !== 0) continue;
      try {
        const raw = sp.getProperty(k);
        const parsed = raw ? JSON.parse(raw) : null;
        if (!parsed || !parsed.email || !parsed.ts || (nowMs - Number(parsed.ts)) > LINKED_SESSION_TTL_MS_) {
          deleteScriptPropSafe_(sp, k);
        }
      } catch (_e) {
        deleteScriptPropSafe_(sp, k);
      }
    }
  } catch (_e) { /* Ignore */ }
}

function getLinkedUserEmailByTempKey_() {
  const tk = getSessionTempKey_();
  if (!tk) return '';
  const mode = getExternalSignInMode_();
  const now = Date.now();
  const propKey = LINKED_SESSION_PREFIX_ + tk;
  try {
    const sp = PropertiesService.getScriptProperties();
    const raw = sp ? sp.getProperty(propKey) : '';
    if (raw) {
      const entry = JSON.parse(raw);
      if (!entry || !entry.email || !entry.ts || (now - Number(entry.ts)) > LINKED_SESSION_TTL_MS_) {
        deleteScriptPropSafe_(sp, propKey);
        const cache = CacheService.getScriptCache();
        if (cache && cache.remove) cache.remove('LINKED_EMAIL:' + tk);
        return '';
      }
      if (mode === 'DISABLED' && entry.source !== 'ADMIN') return '';
      return String(entry.email).trim().toLowerCase();
    }
    const legacyRaw = sp ? sp.getProperty('LINKED_USER_SESSIONS_V1') : '';
    if (legacyRaw) {
      const map = JSON.parse(legacyRaw);
      const entry = (map && tk !== 'ANON_WEB') ? map[tk] : null;
      if (entry && entry.email && entry.ts && (now - Number(entry.ts)) <= LINKED_SESSION_TTL_MS_) {
        if (mode === 'DISABLED' && entry.source !== 'ADMIN') return '';
        return String(entry.email).trim().toLowerCase();
      }
    }
    return '';
  } catch (_e) {
    return '';
  }
}

function isCurrentSessionLinked_() {
  return Boolean(getLinkedUserEmailByTempKey_());
}

function saveLinkedUserEmailForTempKey_(email, optSource) {
  const clean = String(email || '').trim().toLowerCase();
  const tk = getSessionTempKey_();
  if (!tk) {
    if (clean) {
      throw new Error('Temporary session key unavailable. Cannot link external sign-in without a per-session temporary key.');
    }
    return;
  }
  const propKey = LINKED_SESSION_PREFIX_ + tk;
  const now = Date.now();
  const sp = PropertiesService.getScriptProperties();
  if (sp) {
    if (clean && typeof sp.setProperty === 'function') {
      sp.setProperty(propKey, JSON.stringify({ email: clean, ts: now, source: optSource || 'SELF' }));
    } else {
      deleteScriptPropSafe_(sp, propKey);
    }
    pruneExpiredLinkedSessions_(sp, now);
  }
  try {
    const cache = CacheService.getScriptCache();
    if (cache) {
      if (clean) cache.put('LINKED_EMAIL:' + tk, clean, 21600);
      else if (cache.remove) cache.remove('LINKED_EMAIL:' + tk);
    }
  } catch (_e) {
    // Ignore cache error
  }
}

function getOrCreateGoogleSignInNonce_(rotate) {
  const tk = getSessionTempKey_();
  if (!tk) return '';
  const key = 'GIS_NONCE:' + tk;
  try {
    const cache = CacheService.getScriptCache();
    if (!rotate && cache) {
      const existing = cache.get(key);
      if (existing) return String(existing);
    }
    const fresh = String(Utilities.getUuid()).replace(/-/g, '');
    if (cache) cache.put(key, fresh, 900);
    return fresh;
  } catch (_e) {
    return '';
  }
}

/**
 * Current user resolution
 */
function currentUserEmail_() {
  const linked = getLinkedUserEmailByTempKey_();
  try {
    const direct = (Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    if (direct) {
      if (linked && linked !== direct && !isAdmin_(direct)) return linked;
      return direct;
    }
  } catch (_e) {
    // Ignore
  }
  return linked;
}

function requireUser_() {
  const email = currentUserEmail_();
  if (!email) {
    throw new Error('Authentication required. Sign in with your school Google Workspace account.');
  }
  if (!isEmailDomainAllowed_(email) && !isAdmin_(email) && !isEmailOnRoster_(email)) {
    const allowed = getAllowedDomainsList_().map(d => '@' + d).join(', ');
    throw new Error('Access denied: This portal is restricted to ' + allowed + ' accounts (' + email + ' is not permitted).');
  }
  return email;
}

/**
 * Reads ADMIN_EMAILS from ScriptProperties or DocumentProperties.
 */
function getAdminEmailsFromProps_() {
  const out = new Set();
  try {
    if (typeof PropertiesService !== 'undefined') {
      if (PropertiesService.getScriptProperties) {
        const sp = PropertiesService.getScriptProperties().getProperty('ADMIN_EMAILS') || '';
        sp.toLowerCase().split(',').map(s => s.trim()).filter(Boolean).forEach(e => out.add(e));
      }
      if (PropertiesService.getDocumentProperties) {
        const dp = PropertiesService.getDocumentProperties().getProperty('ADMIN_EMAILS') || '';
        dp.toLowerCase().split(',').map(s => s.trim()).filter(Boolean).forEach(e => out.add(e));
      }
    }
  } catch (_e) {
    // Ignore property access errors
  }
  return Array.from(out);
}

function saveAdminEmailsToProps_(emails) {
  const csv = Array.from(new Set((emails || []).map(e => String(e || '').trim().toLowerCase()).filter(Boolean))).join(',');
  try {
    if (typeof PropertiesService !== 'undefined') {
      if (PropertiesService.getScriptProperties && PropertiesService.getScriptProperties().setProperty) {
        PropertiesService.getScriptProperties().setProperty('ADMIN_EMAILS', csv);
      }
      if (PropertiesService.getDocumentProperties && PropertiesService.getDocumentProperties().setProperty) {
        PropertiesService.getDocumentProperties().setProperty('ADMIN_EMAILS', csv);
      }
    }
  } catch (_e) {
    // Ignore
  }
}

function clearAdminCache_(email) {
  try {
    const cache = CacheService.getScriptCache();
    const key = 'isAdmin:' + String(email || '').trim().toLowerCase();
    if (cache && cache.remove) cache.remove(key);
    else if (cache && cache.put) cache.put(key, '', 1);
  } catch (_e) {
    // Ignore
  }
}

/**
 * Checks if user is an administrator (cached in ScriptCache).
 * Multi-tier resolution:
 * 1. Spreadsheet Owner & Drive Editors
 * 2. ScriptProperties / DocumentProperties ADMIN_EMAILS
 * 3. Master_Schedule Column N ('Role' === 'ADMIN')
 */
function isAdmin_(rawEmail) {
  const email = String(rawEmail || '').trim().toLowerCase();
  if (!email || email.length > 200) return false;
  const cache = CacheService.getScriptCache();
  const key = 'isAdmin:' + email;
  const hit = cache.get(key);
  if (hit === '1' || hit === '0') return hit === '1';

  let result = false;
  let ss = null;
  try {
    ss = SpreadsheetApp.getActiveSpreadsheet();
    const editors = ss.getEditors().map(u => u.getEmail().toLowerCase());
    const owner = ss.getOwner() ? ss.getOwner().getEmail().toLowerCase() : '';
    if (email === owner || editors.includes(email)) {
      result = true;
    }
  } catch (_e) {
    // If not accessible, check properties & Master_Schedule
  }

  if (!result) {
    const extra = getAdminEmailsFromProps_();
    if (extra.includes(email)) result = true;
  }

  if (!result && ss) {
    try {
      const schedSheet = ss.getSheetByName(SHEETS.ROSTER);
      if (schedSheet && schedSheet.getLastRow() >= 2 && schedSheet.getLastColumn() >= 14) {
        const rows = schedSheet.getRange(2, 1, schedSheet.getLastRow() - 1, 14).getValues();
        for (let i = 0; i < rows.length; i++) {
          const rowEmail = String(rows[i][0] || '').trim().toLowerCase();
          const rowRole = String(rows[i][13] || '').trim().toUpperCase();
          if (rowEmail === email && rowRole === 'ADMIN') {
            result = true;
            break;
          }
        }
      }
    } catch (_e) {
      // Ignore sheet read errors
    }
  }

  cache.put(key, result ? '1' : '0', 300); // 5 minute TTL
  return result;
}

/**
 * Bootstraps initial administrators on setupWorkbook():
 * Automatically enrolls the Spreadsheet Owner and the user running setupWorkbook() into ADMIN_EMAILS.
 */
function bootstrapAdmins_(ss) {
  const current = new Set(getAdminEmailsFromProps_());
  const activeUser = currentUserEmail_();
  if (activeUser) current.add(activeUser);
  try {
    if (ss && ss.getOwner()) {
      const ownerEmail = (ss.getOwner().getEmail() || '').trim().toLowerCase();
      if (ownerEmail) current.add(ownerEmail);
    }
  } catch (_e) {
    // Ignore
  }
  saveAdminEmailsToProps_(Array.from(current));
}

function requireAdmin_() {
  const email = requireUser_();
  if (!isAdmin_(email)) {
    throw new Error('Admin access required. Ask your coverage coordinator for edit access to the coverage spreadsheet.');
  }
  return email;
}

function requirePermission_(permission, ctx) {
  const email = requireUser_();
  RBAC.requirePermission(email, permission, ctx);
  return email;
}
