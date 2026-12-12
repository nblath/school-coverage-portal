/**
 * School Coverage Portal — Portal Administrator Management (`AdminAccess.gs`)
 *
 * Lists, grants and revokes portal admin access (ADMIN_EMAILS property + roster Role column).
 */

// ============================================================================
// Admin List Management & Bootstrap Endpoints
// ============================================================================

function getAdminManagementData() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  return getAdminManagementData_(ctx);
}

function getAdminManagementData_(ctx) {
  const admin = (ctx && ctx.user) ? ctx.user : requireAdmin_();
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_ADMINS, ctx);

  const meta = collectAdminAccessMeta_(ctx, admin);
  const admins = meta.allAdminEmails.map(em => {
    const t = ctx.roster.byEmail[em];
    const adm = evaluateAdminStatusForEmail_(em, meta);
    return {
      email: em,
      name: t ? t.name : em.split('@')[0],
      department: t ? t.department : 'Administration',
      sources: adm.sources,
      adminSources: adm.sources,
      isOwner: adm.isOwner,
      isEditor: adm.isEditor,
      isCurrentUser: adm.isCurrentUser,
      removable: adm.canRevokeAdmin,
      canRemove: adm.canRevokeAdmin,
      canRevokeAdmin: adm.canRevokeAdmin,
      revokeBlockedReason: adm.revokeBlockedReason
    };
  });

  return {
    currentUser: admin,
    owner: meta.ownerEmail,
    admins: admins,
    rosterTeachers: ctx.roster.list.map(t => ({ email: t.email, name: t.name, department: t.department, role: t.role, exemption: t.exemption || null }))
  };
}

function addPortalAdmin(targetEmail) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_ADMINS, ctx);
  const email = cleanText_(targetEmail, 120).toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Please enter a valid email address.');

  const props = new Set(getAdminEmailsFromProps_());
  props.add(email);
  saveAdminEmailsToProps_(Array.from(props));

  const t = ctx.roster.byEmail[email];
  if (t && t.role !== 'ADMIN') { t.role = 'ADMIN'; writeRosterRows_(ctx.ss, ctx.roster.list); }
  clearAdminCache_(email);
  appendEvent_(ctx, [new Date(), ctx.today, 'RBAC_' + Utilities.getUuid().slice(0, 8), t ? t.name : email, 'RBAC', 'Granted Portal Administrator access to ' + (t ? t.name + ' (' + email + ')' : email), ACTIONS.GRANT_ADMIN, admin, actorName_(ctx, admin)]);

  return {
    ok: true,
    message: 'Granted administrator privileges to ' + (t ? t.name + ' (' + email + ')' : email) + '.',
    adminData: getAdminManagementData_(ctx),
    staffData: getStaffAccessData_(ctx)
  };
}

function removePortalAdmin(targetEmail) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.MANAGE_ADMINS, ctx);
  const email = cleanText_(targetEmail, 120).toLowerCase();
  if (!email) throw new Error('Email is required.');
  if (email === admin) throw new Error('You cannot remove your own administrator access.');

  const meta = collectAdminAccessMeta_(ctx, admin);
  if (email === meta.ownerEmail) throw new Error('The Spreadsheet Owner cannot be removed.');

  const adm = evaluateAdminStatusForEmail_(email, meta);
  if (adm.isEditor && !adm.hasPortalGrant) throw new Error(email + ' has admin access via Google Drive Spreadsheet Editor permissions — remove Drive edit access on the spreadsheet to revoke.');
  if (meta.allAdminEmails.length <= 1 && adm.isAdmin) throw new Error('Cannot remove the last portal administrator.');

  const props = getAdminEmailsFromProps_().filter(e => e !== email);
  saveAdminEmailsToProps_(props);

  const t = ctx.roster.byEmail[email];
  if (t && t.role === 'ADMIN') { t.role = 'TEACHER'; writeRosterRows_(ctx.ss, ctx.roster.list); }
  clearAdminCache_(email);
  appendEvent_(ctx, [new Date(), ctx.today, 'RBAC_' + Utilities.getUuid().slice(0, 8), t ? t.name : email, 'RBAC', 'Revoked Portal Administrator access from ' + (t ? t.name + ' (' + email + ')' : email), ACTIONS.REVOKE_ADMIN, admin, actorName_(ctx, admin)]);

  const editorNote = adm.isEditor ? ' Note: ' + email + ' is still a Google Drive Spreadsheet Editor — remove Drive edit access to revoke admin access completely.' : '';
  return {
    ok: true,
    message: 'Removed portal administrator role from ' + email + '.' + editorNote,
    adminData: getAdminManagementData_(ctx),
    staffData: getStaffAccessData_(ctx)
  };
}

// ============================================================================
// External / Guest Sign-In Verification (Google ID Token & 6-Digit Email Code)
// ============================================================================

const SIGNIN_SEC_PROP_KEY_ = 'SIGNIN_SECURITY_STATE_V1';
const SIGNIN_SEC_PREFIX_ = 'SIGNIN_SEC:';
const SIGNIN_COOLDOWN_MS_ = 15 * 60 * 1000;
const SIGNIN_MAX_CODE_TRIES_ = 5;
const SIGNIN_MAX_LIFETIME_TRIES_ = 10;

function normalizeSignInRec_(cur) {
  const c = (cur && typeof cur === 'object') ? cur : {};
  return {
    lifetimeAttempts: Number(c.lifetimeAttempts) || 0,
    lockedOut: Boolean(c.lockedOut),
    lastEmailSentAt: Number(c.lastEmailSentAt) || 0,
    code: String(c.code || ''),
    codeExpiresAt: Number(c.codeExpiresAt) || 0,
    codeAttempts: Number(c.codeAttempts) || 0,
    codeSource: String(c.codeSource || '')
  };
}

function readSignInAccountRec_(email) {
  const keyEmail = String(email || '').trim().toLowerCase();
  if (!keyEmail) return normalizeSignInRec_({});
  try {
    const sp = PropertiesService.getScriptProperties();
    const raw = sp ? sp.getProperty(SIGNIN_SEC_PREFIX_ + keyEmail) : '';
    if (raw) return normalizeSignInRec_(JSON.parse(raw));
    const legacyRaw = sp ? sp.getProperty(SIGNIN_SEC_PROP_KEY_) : '';
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      if (legacy && legacy[keyEmail]) return normalizeSignInRec_(legacy[keyEmail]);
    }
  } catch (_e) { /* ignore parse errors */ }
  return normalizeSignInRec_({});
}

function writeSignInAccountRec_(email, rec) {
  const keyEmail = String(email || '').trim().toLowerCase();
  if (!keyEmail) return;
  const sp = PropertiesService.getScriptProperties();
  if (!sp) return;
  const propKey = SIGNIN_SEC_PREFIX_ + keyEmail;
  if (!rec) {
    if (typeof deleteScriptPropSafe_ === 'function') deleteScriptPropSafe_(sp, propKey);
    else if (typeof sp.deleteProperty === 'function') sp.deleteProperty(propKey);
    try {
      const legRaw = sp.getProperty(SIGNIN_SEC_PROP_KEY_);
      if (legRaw) {
        const leg = JSON.parse(legRaw);
        if (leg && leg[keyEmail]) { delete leg[keyEmail]; sp.setProperty(SIGNIN_SEC_PROP_KEY_, JSON.stringify(leg)); }
      }
    } catch (_e) { /* ignore */ }
    return;
  }
  sp.setProperty(propKey, JSON.stringify(rec));
}

function readAllSignInRecords_() {
  const map = {};
  try {
    const sp = PropertiesService.getScriptProperties();
    if (!sp) return map;
    const legacyRaw = sp.getProperty(SIGNIN_SEC_PROP_KEY_);
    if (legacyRaw) {
      const leg = JSON.parse(legacyRaw);
      if (leg && typeof leg === 'object') {
        Object.keys(leg).forEach(k => { map[k.toLowerCase()] = normalizeSignInRec_(leg[k]); });
      }
    }
    const keys = typeof sp.getKeys === 'function' ? sp.getKeys() : [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!k || k.indexOf(SIGNIN_SEC_PREFIX_) !== 0) continue;
      const email = k.slice(SIGNIN_SEC_PREFIX_.length).trim().toLowerCase();
      if (!email) continue;
      try {
        const raw = sp.getProperty(k);
        if (raw) map[email] = normalizeSignInRec_(JSON.parse(raw));
      } catch (_e) { /* ignore corrupt entry */ }
    }
  } catch (_e) { /* ignore */ }
  return map;
}

function checkNotLockedOut_(rec, email, verifyOnly) {
  const locked = verifyOnly ? Boolean(rec.lockedOut) : (Boolean(rec.lockedOut) || rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_);
  if (locked) {
    rec.lockedOut = true;
    throw new Error('Sign-in locked for "' + email + '" after ' + SIGNIN_MAX_LIFETIME_TRIES_ + ' lifetime attempts. Ask a portal administrator to reset your sign-in lockout or generate an in-person code.');
  }
}

function generateSixDigitCode_() {
  const limit = Math.floor(0x100000000 / 900000) * 900000;
  for (let i = 0; i < 32; i++) {
    const hex = String(Utilities.getUuid()).replace(/[^0-9a-f]/gi, '').slice(0, 8);
    const n = parseInt(hex, 16);
    if (n >= 0 && n < limit) {
      return String(100000 + (n % 900000));
    }
  }
  const bytes = (typeof Utilities !== 'undefined' && typeof Utilities.computeDigest === 'function' && Utilities.DigestAlgorithm)
    ? Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(Utilities.getUuid()))
    : null;
  if (bytes && bytes.length >= 4) {
    const val = (((bytes[0] & 0xff) << 24) | ((bytes[1] & 0xff) << 16) | ((bytes[2] & 0xff) << 8) | (bytes[3] & 0xff)) >>> 0;
    return String(100000 + (val % 900000));
  }
  return '100000';
}

function clearSignInOtpCache_(email) {
  try {
    const cache = CacheService.getScriptCache();
    if (!cache || typeof cache.remove !== 'function') return;
    const tk = typeof getSessionTempKey_ === 'function' ? getSessionTempKey_() : '';
    if (tk) cache.remove('SIGNIN_OTP:' + tk + ':' + email);
    cache.remove('SIGNIN_OTP:' + email);
  } catch (_e) { /* ignore */ }
}

function getSignInSecuritySummaryForAdmin_() {
  const map = readAllSignInRecords_();
  const now = Date.now();
  return Object.keys(map).sort().map(email => {
    const r = map[email];
    const activeCode = Boolean(r.code && r.codeExpiresAt > now && r.codeAttempts < SIGNIN_MAX_CODE_TRIES_);
    const cooldownRemSec = r.lastEmailSentAt ? Math.max(0, Math.ceil(((r.lastEmailSentAt + SIGNIN_COOLDOWN_MS_) - now) / 1000)) : 0;
    return {
      email: email,
      lifetimeAttempts: r.lifetimeAttempts,
      maxLifetimeAttempts: SIGNIN_MAX_LIFETIME_TRIES_,
      lockedOut: r.lockedOut || r.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_,
      hasActiveCode: activeCode,
      codeSource: activeCode ? r.codeSource : '',
      codeExpiresInMin: activeCode ? Math.max(1, Math.ceil((r.codeExpiresAt - now) / 60000)) : 0,
      codeTriesRemaining: activeCode ? Math.max(0, SIGNIN_MAX_CODE_TRIES_ - r.codeAttempts) : 0,
      cooldownRemainingSec: cooldownRemSec
    };
  });
}

function validateExternalSignInTarget_(rawEmail, allowWhenDisabled) {
  const mode = getExternalSignInMode_();
  if (mode === 'DISABLED' && !allowWhenDisabled) {
    throw new Error('External / guest sign-in is disabled in Portal Settings.');
  }
  const email = String(rawEmail || '').trim().toLowerCase();
  if (!email || email.indexOf('@') === -1 || email.indexOf('.') === -1 || email.length > 200) {
    throw new Error('Please enter a valid email address.');
  }
  const adminFlag = isAdmin_(email);
  const ctx = loadContext_('');
  const inRoster = Boolean(ctx.roster && ctx.roster.byEmail && ctx.roster.byEmail[email]);
  if (!isEmailDomainAllowed_(email) && !adminFlag && !inRoster) {
    const allowed = getAllowedDomainsList_().map(d => '@' + d).join(', ');
    throw new Error('Access denied: This portal is restricted to ' + allowed + ' accounts (' + email + ' is not permitted).');
  }
  if (mode === 'ROSTER_ONLY' && !inRoster && !adminFlag && !allowWhenDisabled) {
    throw new Error('Sign-in restricted: "' + email + '" is not on the Master_Schedule roster (only listed Teachers, Substitutes, and Admins may sign in).');
  }
  return { ok: true, email: email, isAdmin: adminFlag, inRoster: inRoster, mode: mode };
}

function verifyGoogleIdToken(idToken) {
  const mode = getExternalSignInMode_();
  if (mode === 'DISABLED') {
    throw new Error('External / guest sign-in is disabled in Portal Settings.');
  }
  const ps = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : null;
  const expectedClientId = ps && ps.googleClientId ? String(ps.googleClientId).trim() : '';
  const expectedNonce = getOrCreateGoogleSignInNonce_(false);
  const verified = verifyGoogleIdTokenCrypto_(idToken, expectedClientId, expectedNonce);
  const payload = verified.payload;

  getOrCreateGoogleSignInNonce_(true);
  const check = validateExternalSignInTarget_(payload.email);
  const gRec = readSignInAccountRec_(check.email);
  if (gRec.lifetimeAttempts || gRec.lockedOut || gRec.lastEmailSentAt || gRec.code) {
    gRec.lifetimeAttempts = 0;
    gRec.lockedOut = false;
    if (gRec.lastEmailSentAt) gRec.lastEmailSentAt = Math.min(gRec.lastEmailSentAt, Date.now() - (SIGNIN_COOLDOWN_MS_ - 5 * 60 * 1000));
    writeSignInAccountRec_(check.email, gRec);
  }
  saveLinkedUserEmailForTempKey_(check.email, 'GOOGLE');
  return {
    ok: true,
    status: 'SIGNED_IN',
    email: check.email,
    isAdmin: check.isAdmin,
    adminHtml: (check.isAdmin && typeof getFullUnstrippedPortalHtml_ === 'function') ? getFullUnstrippedPortalHtml_() : '',
    message: 'Signed in with Google as ' + check.email + '.',
    data: getDashboardData()
  };
}

function requestEmailSignIn(rawEmail) {
  const check = validateExternalSignInTarget_(rawEmail, false);
  const rec = readSignInAccountRec_(check.email);
  if (!rec.lockedOut && rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_) {
    rec.lockedOut = true;
    writeSignInAccountRec_(check.email, rec);
  }
  checkNotLockedOut_(rec, check.email, false);

  const now = Date.now();
  if (rec.lastEmailSentAt && (now - rec.lastEmailSentAt) < SIGNIN_COOLDOWN_MS_) {
    const waitMin = Math.max(1, Math.ceil((SIGNIN_COOLDOWN_MS_ - (now - rec.lastEmailSentAt)) / 60000));
    throw new Error('Please wait ' + waitMin + ' minute(s) before requesting another verification email for ' + check.email + ' (limit: 1 email per 15 minutes · lowered to 5m after sign-in), or enter your existing code / ask an admin for an in-person code.');
  }

  const code = generateSixDigitCode_();
  try {
    MailApp.sendEmail(
      check.email,
      'School Coverage Portal — Verification Code (' + code + ')',
      'Your School Coverage Portal 6-digit verification code is: ' + code + '\n\nEnter this code in the portal within 15 minutes to verify your email.'
    );
  } catch (err) {
    throw new Error('Could not send verification email to ' + check.email + ': ' + (err && err.message ? err.message : String(err)));
  }

  rec.lifetimeAttempts += 1;
  rec.lastEmailSentAt = now;
  rec.code = code;
  rec.codeExpiresAt = now + SIGNIN_COOLDOWN_MS_;
  rec.codeAttempts = 0;
  rec.codeSource = 'EMAIL';
  if (rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_) rec.lockedOut = false;
  writeSignInAccountRec_(check.email, rec);

  const cache = CacheService.getScriptCache();
  if (cache) {
    const tk = getSessionTempKey_();
    if (tk) cache.put('SIGNIN_OTP:' + tk + ':' + check.email, code, 900);
    cache.put('SIGNIN_OTP:' + check.email, code, 900);
  }
  return {
    ok: true,
    status: 'CODE_SENT',
    email: check.email,
    expiresInMinutes: 15,
    lifetimeRemaining: Math.max(0, SIGNIN_MAX_LIFETIME_TRIES_ - rec.lifetimeAttempts),
    message: 'Sent a 6-digit verification code to ' + check.email + ' (valid for 15m · 1 email per 15m cooldown).'
  };
}

function verifyEmailSignIn(rawEmail, rawCode) {
  const emailNorm = String(rawEmail || '').trim().toLowerCase();
  const rec = readSignInAccountRec_(emailNorm);
  const isAdminCode = rec.codeSource === 'ADMIN' && Boolean(rec.code);
  const check = validateExternalSignInTarget_(rawEmail, isAdminCode);
  checkNotLockedOut_(rec, check.email, true);

  const code = String(rawCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) {
    throw new Error('Please enter a valid 6-digit numeric verification code.');
  }
  const now = Date.now();
  const hasValidRecCode = Boolean(rec.code && rec.codeExpiresAt > now && rec.codeAttempts < SIGNIN_MAX_CODE_TRIES_);
  const expected = hasValidRecCode ? rec.code : null;

  if (!expected) {
    clearSignInOtpCache_(check.email);
    if (rec.code && rec.codeExpiresAt <= now) {
      rec.code = '';
      rec.codeExpiresAt = 0;
      rec.codeAttempts = 0;
      writeSignInAccountRec_(check.email, rec);
      throw new Error('This verification code has expired (15-minute limit). Request a new code or ask an admin.');
    }
    throw new Error('No active verification code found for ' + check.email + '. Request a code or ask an admin to generate one.');
  }

  if (String(expected) !== code) {
    rec.codeAttempts += 1;
    rec.lifetimeAttempts += 1;
    const triesLeftOnCode = Math.max(0, SIGNIN_MAX_CODE_TRIES_ - rec.codeAttempts);
    if (rec.codeAttempts >= SIGNIN_MAX_CODE_TRIES_) {
      rec.code = '';
      rec.codeExpiresAt = 0;
      clearSignInOtpCache_(check.email);
    }
    if (rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_) {
      rec.lockedOut = true;
    }
    writeSignInAccountRec_(check.email, rec);
    if (rec.lockedOut) {
      throw new Error('Incorrect verification code. Account "' + check.email + '" is now locked after ' + SIGNIN_MAX_LIFETIME_TRIES_ + ' lifetime attempts — an administrator must reset your account.');
    }
    if (triesLeftOnCode === 0) {
      throw new Error('Incorrect code. Maximum tries (' + SIGNIN_MAX_CODE_TRIES_ + ') reached for this code — it has been invalidated.');
    }
    throw new Error('Incorrect 6-digit verification code (' + triesLeftOnCode + ' attempt(s) remaining on this code).');
  }

  const verifiedSource = rec.codeSource || 'EMAIL';
  rec.lifetimeAttempts = 0;
  rec.lockedOut = false;
  if (rec.lastEmailSentAt) {
    rec.lastEmailSentAt = Math.min(rec.lastEmailSentAt, now - (SIGNIN_COOLDOWN_MS_ - 5 * 60 * 1000));
  }
  rec.code = '';
  rec.codeExpiresAt = 0;
  rec.codeAttempts = 0;
  writeSignInAccountRec_(check.email, rec);
  clearSignInOtpCache_(check.email);
  saveLinkedUserEmailForTempKey_(check.email, verifiedSource);
  return {
    ok: true,
    status: 'SIGNED_IN',
    email: check.email,
    isAdmin: check.isAdmin,
    adminHtml: (check.isAdmin && typeof getFullUnstrippedPortalHtml_ === 'function') ? getFullUnstrippedPortalHtml_() : '',
    message: 'Verified and signed in as ' + check.email + '.',
    data: getDashboardData()
  };
}

function adminGenerateSignInCode(targetEmail) {
  requireAdmin_();
  const email = String(targetEmail || '').trim().toLowerCase();
  if (!email || email.indexOf('@') === -1 || email.indexOf('.') === -1 || email.length > 200) {
    throw new Error('Please enter a valid staff or guest email address.');
  }
  const rec = readSignInAccountRec_(email);
  const code = generateSixDigitCode_();
  const now = Date.now();
  rec.lockedOut = false;
  if (rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_) rec.lifetimeAttempts = 0;
  rec.code = code;
  rec.codeExpiresAt = now + SIGNIN_COOLDOWN_MS_;
  rec.codeAttempts = 0;
  rec.codeSource = 'ADMIN';
  writeSignInAccountRec_(email, rec);
  clearSignInOtpCache_(email);
  const cache = CacheService.getScriptCache();
  if (cache) cache.put('SIGNIN_OTP:' + email, code, 900);
  return {
    ok: true,
    status: 'CODE_GENERATED',
    email: email,
    code: code,
    expiresInMinutes: 15,
    maxTries: SIGNIN_MAX_CODE_TRIES_,
    message: 'Generated in-person sign-in code ' + code + ' for ' + email + ' (valid 15m, max ' + SIGNIN_MAX_CODE_TRIES_ + ' tries, no email sent).',
    settingsData: typeof getPortalSettingsData === 'function' ? getPortalSettingsData() : null
  };
}

function adminResetSignInLockout(targetEmail) {
  requireAdmin_();
  const email = String(targetEmail || '').trim().toLowerCase();
  if (!email || email.indexOf('@') === -1) {
    throw new Error('Please enter a valid email address to reset.');
  }
  writeSignInAccountRec_(email, null);
  clearSignInOtpCache_(email);
  return {
    ok: true,
    status: 'LOCKOUT_RESET',
    email: email,
    message: 'Reset sign-in attempts, 15m cooldown, and lockout status for ' + email + '.',
    settingsData: typeof getPortalSettingsData === 'function' ? getPortalSettingsData() : null
  };
}

function signOutPortalSession() {
  saveLinkedUserEmailForTempKey_('');
  return {
    ok: true,
    status: 'SIGNED_OUT',
    message: 'Signed out of linked session.',
    data: getDashboardData()
  };
}


