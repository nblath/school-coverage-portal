/**
 * School Coverage Portal — Portal Administrator Management (`AdminAccess.gs`)
 *
 * Lists, grants and revokes portal admin access (ADMIN_EMAILS property + roster Role column).
 */

// ============================================================================
// Admin List Management & Bootstrap Endpoints
// ============================================================================

function getAdminManagementData(optCtx) {
  const admin = (optCtx && optCtx.user) ? optCtx.user : requireAdmin_();
  const ctx = optCtx || loadContext_(admin);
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
    adminData: getAdminManagementData(ctx),
    staffData: getStaffAccessData(ctx)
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
    adminData: getAdminManagementData(ctx),
    staffData: getStaffAccessData(ctx)
  };
}

// ============================================================================
// External / Guest Sign-In Verification (Google ID Token & 6-Digit Email Code)
// ============================================================================

const SIGNIN_SEC_PROP_KEY_ = 'SIGNIN_SECURITY_STATE_V1';
const SIGNIN_COOLDOWN_MS_ = 15 * 60 * 1000; // 15-minute email cooldown & code expiration
const SIGNIN_MAX_CODE_TRIES_ = 5;           // Max failed attempts per 6-digit code
const SIGNIN_MAX_LIFETIME_TRIES_ = 10;      // Max lifetime attempts before admin reset required

function readSignInSecurityMap_() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty(SIGNIN_SEC_PROP_KEY_);
    const parsed = raw ? JSON.parse(raw) : {};
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (_e) {
    return {};
  }
}

function writeSignInSecurityMap_(map) {
  try {
    PropertiesService.getScriptProperties().setProperty(SIGNIN_SEC_PROP_KEY_, JSON.stringify(map || {}));
  } catch (_e) { /* ignore quota errors */ }
}

function getSignInAccountRec_(map, email) {
  const key = String(email || '').trim().toLowerCase();
  const cur = map[key] || {};
  return {
    lifetimeAttempts: Number(cur.lifetimeAttempts) || 0,
    lockedOut: Boolean(cur.lockedOut),
    lastEmailSentAt: Number(cur.lastEmailSentAt) || 0,
    code: String(cur.code || ''),
    codeExpiresAt: Number(cur.codeExpiresAt) || 0,
    codeAttempts: Number(cur.codeAttempts) || 0,
    codeSource: String(cur.codeSource || '')
  };
}

function checkNotLockedOut_(rec, email) {
  if (rec.lockedOut || rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_) {
    rec.lockedOut = true;
    throw new Error('Sign-in locked for "' + email + '" after ' + SIGNIN_MAX_LIFETIME_TRIES_ + ' lifetime attempts. Ask a portal administrator to reset your sign-in lockout or generate an in-person code.');
  }
}

function generateSixDigitCode_() {
  const hex = String(Utilities.getUuid()).replace(/[^0-9a-f]/gi, '').slice(0, 8);
  return String(100000 + (parseInt(hex, 16) % 900000));
}

function getSignInSecuritySummaryForAdmin_() {
  const map = readSignInSecurityMap_();
  const now = Date.now();
  return Object.keys(map).sort().map(email => {
    const r = getSignInAccountRec_(map, email);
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

function decodeBase64UrlJson_(b64Url) {
  const clean = String(b64Url || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
  if (typeof Utilities !== 'undefined' && typeof Utilities.base64Decode === 'function' && typeof Utilities.newBlob === 'function') {
    const bytes = Utilities.base64Decode(pad);
    return JSON.parse(Utilities.newBlob(bytes).getDataAsString());
  }
  throw new Error('Base64 decoder unavailable.');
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
  const raw = String(idToken || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[2].length < 32) {
    throw new Error('Invalid Google ID token format.');
  }
  let header = null;
  let payload = null;
  try {
    header = decodeBase64UrlJson_(parts[0]);
    payload = decodeBase64UrlJson_(parts[1]);
  } catch (_e) {
    throw new Error('Could not decode Google ID token.');
  }
  if (!header || header.alg !== 'RS256' || !payload) {
    throw new Error('Unsupported Google ID token algorithm.');
  }
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new Error('Invalid ID token issuer.');
  }
  const ps = typeof getPortalSettings_ === 'function' ? getPortalSettings_() : null;
  const expectedClientId = ps && ps.googleClientId ? String(ps.googleClientId).trim() : '';
  if (expectedClientId && payload.aud !== expectedClientId) {
    throw new Error('ID token Client ID (aud) does not match configured Google Client ID.');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || Number(payload.exp) <= nowSec) {
    throw new Error('Google ID token has expired. Please sign in again.');
  }
  if (payload.email_verified !== true && String(payload.email_verified) !== 'true') {
    throw new Error('Google account email is not verified.');
  }
  const expectedNonce = getOrCreateGoogleSignInNonce_(false);
  if (payload.nonce && expectedNonce && String(payload.nonce) !== String(expectedNonce)) {
    throw new Error('Sign-in session nonce mismatch. Please refresh and try again.');
  }
  getOrCreateGoogleSignInNonce_(true);
  const check = validateExternalSignInTarget_(payload.email);
  const gMap = readSignInSecurityMap_();
  if (gMap[check.email]) {
    const gRec = getSignInAccountRec_(gMap, check.email);
    gRec.lifetimeAttempts = 0;
    gRec.lockedOut = false;
    if (gRec.lastEmailSentAt) gRec.lastEmailSentAt = Math.min(gRec.lastEmailSentAt, Date.now() - (SIGNIN_COOLDOWN_MS_ - 5 * 60 * 1000));
    gMap[check.email] = gRec;
    writeSignInSecurityMap_(gMap);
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
  const map = readSignInSecurityMap_();
  const rec = getSignInAccountRec_(map, check.email);
  checkNotLockedOut_(rec, check.email);

  const now = Date.now();
  if (rec.lastEmailSentAt && (now - rec.lastEmailSentAt) < SIGNIN_COOLDOWN_MS_) {
    const waitMin = Math.max(1, Math.ceil((SIGNIN_COOLDOWN_MS_ - (now - rec.lastEmailSentAt)) / 60000));
    throw new Error('Please wait ' + waitMin + ' minute(s) before requesting another verification email for ' + check.email + ' (limit: 1 email per 15 minutes · lowered to 5m after sign-in), or enter your existing code / ask an admin for an in-person code.');
  }

  rec.lifetimeAttempts += 1;
  if (rec.lifetimeAttempts > SIGNIN_MAX_LIFETIME_TRIES_) {
    rec.lockedOut = true;
    map[check.email] = rec;
    writeSignInSecurityMap_(map);
    checkNotLockedOut_(rec, check.email);
  }

  const code = generateSixDigitCode_();
  rec.lastEmailSentAt = now;
  rec.code = code;
  rec.codeExpiresAt = now + SIGNIN_COOLDOWN_MS_;
  rec.codeAttempts = 0;
  rec.codeSource = 'EMAIL';
  if (rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_) rec.lockedOut = false; // Allow verifying the 10th requested code
  map[check.email] = rec;
  writeSignInSecurityMap_(map);

  const cache = CacheService.getScriptCache();
  if (cache) {
    cache.put('SIGNIN_OTP:' + getSessionTempKey_() + ':' + check.email, code, 900);
    cache.put('SIGNIN_OTP:' + check.email, code, 900);
  }
  try {
    MailApp.sendEmail(
      check.email,
      'School Coverage Portal — Verification Code (' + code + ')',
      'Your School Coverage Portal 6-digit verification code is: ' + code + '\n\nEnter this code in the portal within 15 minutes to verify your email.'
    );
  } catch (err) {
    throw new Error('Could not send verification email to ' + check.email + ': ' + (err && err.message ? err.message : String(err)));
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
  const map = readSignInSecurityMap_();
  const rec = getSignInAccountRec_(map, emailNorm);
  const isAdminCode = rec.codeSource === 'ADMIN' && Boolean(rec.code);
  const check = validateExternalSignInTarget_(rawEmail, isAdminCode);
  checkNotLockedOut_(rec, check.email);

  const code = String(rawCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) {
    throw new Error('Please enter a valid 6-digit numeric verification code.');
  }
  const now = Date.now();
  const cache = CacheService.getScriptCache();
  const otpKeySession = 'SIGNIN_OTP:' + getSessionTempKey_() + ':' + check.email;
  const otpKeyGlobal = 'SIGNIN_OTP:' + check.email;
  const cachedCode = cache ? (cache.get(otpKeySession) || cache.get(otpKeyGlobal)) : null;

  const hasValidRecCode = Boolean(rec.code && rec.codeExpiresAt > now && rec.codeAttempts < SIGNIN_MAX_CODE_TRIES_);
  const expected = hasValidRecCode ? rec.code : ( (!rec.code && cachedCode) ? String(cachedCode) : null );

  if (!expected) {
    if (rec.code && rec.codeExpiresAt <= now) {
      rec.code = '';
      map[check.email] = rec;
      writeSignInSecurityMap_(map);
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
      if (cache && cache.remove) { cache.remove(otpKeySession); cache.remove(otpKeyGlobal); }
    }
    if (rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_) {
      rec.lockedOut = true;
    }
    map[check.email] = rec;
    writeSignInSecurityMap_(map);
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
  map[check.email] = rec;
  writeSignInSecurityMap_(map);
  if (cache && cache.remove) { cache.remove(otpKeySession); cache.remove(otpKeyGlobal); }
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
  const map = readSignInSecurityMap_();
  const rec = getSignInAccountRec_(map, email);
  const code = generateSixDigitCode_();
  const now = Date.now();
  rec.lockedOut = false;
  if (rec.lifetimeAttempts >= SIGNIN_MAX_LIFETIME_TRIES_) rec.lifetimeAttempts = 0;
  rec.code = code;
  rec.codeExpiresAt = now + SIGNIN_COOLDOWN_MS_;
  rec.codeAttempts = 0;
  rec.codeSource = 'ADMIN';
  map[email] = rec;
  writeSignInSecurityMap_(map);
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
  const map = readSignInSecurityMap_();
  delete map[email];
  writeSignInSecurityMap_(map);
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


