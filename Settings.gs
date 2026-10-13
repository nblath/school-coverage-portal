/**
 * School Coverage Portal — Portal Settings & Delayed / Dry-Run Email Queue (`Settings.gs`)
 *
 * Manages portal-wide notification settings (`PORTAL_SETTINGS_JSON`) and the debounced
 * delayed email queue (`PORTAL_EMAIL_QUEUE_JSON`) so rapid schedule adjustments never spam staff.
 */

const PORTAL_SETTINGS_KEY_ = 'PORTAL_SETTINGS_JSON';
const PORTAL_EMAIL_QUEUE_KEY_ = 'PORTAL_EMAIL_QUEUE_JSON';

const EMAIL_MODES = Object.freeze({
  DRY_RUN: 'DRY_RUN',
  DELAYED_QUEUE: 'DELAYED_QUEUE',
  IMMEDIATE: 'IMMEDIATE'
});

const DEFAULT_PORTAL_SETTINGS_ = Object.freeze({
  schoolName: '', halfDayMaxPeriod: '4', halfDayDismissalMode: 'DISMISS_PM', subMaxClasses: '7',
  maxPeriods: '9', includeHomeroom: true, bellCycleMode: 'MON_FRI', bellAnchorDate: '', bellAnchorCycle: 'A',
  emailMode: 'DRY_RUN', emailDelayMinutes: 3, senderDisplayName: 'School Coverage Portal',
  replyToEmail: '', fromAlias: '', allowedDomains: '',
  allowGuestBoardView: false, externalSignInMode: 'DISABLED', googleClientId: '',
  notifyOnClaim: true, notifyOnAssign: true, notifyOnReleaseRequest: true, notifyOnReleaseDecision: true,
  weekendWarningEnabled: true, colorPalettePreset: 'default',
  showLunchWarningChip: true, show2ClassesChip: true, show3ClassesChip: true,
  chipCustomizations: {}, scheduleChips: [], disabledChips: []
});

const EMAIL_QUEUE_MEMORY_ = [];

// Checks whether an ISO date string falls on Saturday or Sunday. Delegates to Config.gs isWeekendDateStr_ when available.
function checkIsWeekendDate_(dateStr) {
  if (typeof isWeekendDateStr_ === 'function') return isWeekendDateStr_(dateStr);
  if (!isValidDateStr_(dateStr)) return false;
  const parts = String(dateStr).split('-').map(Number);
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0));
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}

const VALID_SWATCH_COLORS_ = Object.freeze([
  'emerald', 'teal', 'sky', 'indigo', 'purple', 'amber', 'yellow', 'orange', 'rose', 'red', 'slate'
]);

function defaultRulesForBehavior_(behavior) {
  const b = String(behavior || '').toUpperCase();
  if (b === 'DUTY_OFFICE') return { selfClaim: 'ALLOW', autoSchedule: 'SECONDARY', isBreak: false };
  if (b === 'LUNCH') return { selfClaim: 'WARN', autoSchedule: 'AVOID', isBreak: true };
  if (b === 'DUTY_BLOCK' || b === 'CLASS') return { selfClaim: 'BLOCK', autoSchedule: 'EXCLUDE', isBreak: false };
  return { selfClaim: 'ALLOW', autoSchedule: 'PREFER', isBreak: true };
}

const DEFAULT_SCHEDULE_CHIPS_ = Object.freeze([
  { id: 'PREP', code: 'PREP', label: 'Prep', tag: 'PREP', color: 'emerald', behavior: 'PREP', selfClaim: 'ALLOW', autoSchedule: 'PREFER', isBreak: true, enabled: true },
  { id: 'DUTY_OFFICE', code: 'DUTY_OFFICE', label: 'Office Duty', tag: 'OFFICE', color: 'sky', behavior: 'DUTY_OFFICE', selfClaim: 'ALLOW', autoSchedule: 'SECONDARY', isBreak: false, enabled: true },
  { id: 'LUNCH', code: 'LUNCH', label: 'Lunch', tag: 'LUNCH', color: 'purple', behavior: 'LUNCH', selfClaim: 'WARN', autoSchedule: 'AVOID', isBreak: true, enabled: true },
  { id: 'DUTY_CAF', code: 'DUTY_CAF', label: 'Cafeteria Duty', tag: 'DUTY', color: 'orange', behavior: 'DUTY_BLOCK', selfClaim: 'BLOCK', autoSchedule: 'EXCLUDE', isBreak: false, enabled: true },
  { id: 'DUTY_HALL', code: 'DUTY_HALL', label: 'Hall Duty', tag: 'DUTY', color: 'rose', behavior: 'DUTY_BLOCK', selfClaim: 'BLOCK', autoSchedule: 'EXCLUDE', isBreak: false, enabled: true }
]);
const VALID_CHIP_BEHAVIORS_ = Object.freeze(['PREP', 'DUTY_OFFICE', 'LUNCH', 'DUTY_BLOCK', 'CLASS']);
const VALID_SELF_CLAIMS_ = Object.freeze(['ALLOW', 'WARN', 'BLOCK']);
const VALID_AUTO_SCHEDULES_ = Object.freeze(['PREFER', 'SECONDARY', 'AVOID', 'EXCLUDE']);

function sanitizeScheduleChips_(rawArr) {
  if (!Array.isArray(rawArr)) return [];
  return rawArr.slice(0, 25).map(it => {
    if (!it || typeof it !== 'object') return null;
    const code = cleanText_(it.code || it.id, 30).toUpperCase().replace(/[^A-Z0-9_ -]/g, '').trim();
    if (!code) return null;
    const id = cleanText_(it.id || code, 30).toUpperCase().replace(/[^A-Z0-9_-]/g, '') || code;
    const label = cleanText_(it.label || code, 40);
    const tag = cleanText_(it.tag !== undefined ? it.tag : label, 16).toUpperCase();
    const color = VALID_SWATCH_COLORS_.indexOf(String(it.color || '').toLowerCase()) !== -1 ? String(it.color).toLowerCase() : 'slate';
    const behavior = VALID_CHIP_BEHAVIORS_.indexOf(String(it.behavior || '').toUpperCase()) !== -1 ? String(it.behavior).toUpperCase() : 'PREP';
    const defRules = defaultRulesForBehavior_(behavior);
    const scRaw = String(it.selfClaim || '').toUpperCase();
    const selfClaim = VALID_SELF_CLAIMS_.indexOf(scRaw) !== -1 ? scRaw : defRules.selfClaim;
    const asRaw = String(it.autoSchedule || '').toUpperCase();
    const autoSchedule = VALID_AUTO_SCHEDULES_.indexOf(asRaw) !== -1 ? asRaw : defRules.autoSchedule;
    const isBreak = typeof it.isBreak === 'boolean' ? it.isBreak : defRules.isBreak;
    const enabled = it.enabled !== false;
    return {
      id: id, code: code, label: label, tag: tag, color: color, behavior: behavior,
      selfClaim: selfClaim, autoSchedule: autoSchedule, isBreak: isBreak, enabled: enabled
    };
  }).filter(Boolean);
}

function sanitizeDisabledChips_(rawArr) {
  if (!Array.isArray(rawArr)) return [];
  return rawArr.slice(0, 30).map(k => cleanText_(k, 40).toUpperCase()).filter(Boolean);
}

function sanitizeChipCustomizations_(rawMap) {
  if (!rawMap || typeof rawMap !== 'object') return {};
  const out = {};
  Object.keys(rawMap).slice(0, 25).forEach(key => {
    const cleanKey = cleanText_(key, 40).toUpperCase();
    const entry = rawMap[key];
    if (!cleanKey || !entry || typeof entry !== 'object') return;
    const label = cleanText_(entry.label, 40);
    const color = cleanText_(entry.color, 20).toLowerCase();
    const validColor = VALID_SWATCH_COLORS_.indexOf(color) !== -1 ? color : '';
    if (label || validColor) out[cleanKey] = { label: label, color: validColor };
  });
  return out;
}

function sanitizeAllowedDomains_(rawVal) {
  return String(rawVal || '').toLowerCase().split(/[\s,;]+/)
    .map(s => String(s || '').trim().toLowerCase().replace(/^@+/, '').replace(/[^a-z0-9.-]/g, '').replace(/\.{2,}/g, '.').replace(/^[.-]+|[.-]+$/g, ''))
    .filter(d => d && d.length >= 4 && d.indexOf('.') !== -1 && !/^\d+$/.test(d.replace(/\./g, '')))
    .slice(0, 15).join(', ');
}

function normalizePortalSettings_(raw, base) {
  const src = Object.assign({}, DEFAULT_PORTAL_SETTINGS_, base || {}, raw || {});
  const mode = String(src.emailMode || 'DRY_RUN').trim().toUpperCase();
  const validMode = (mode === EMAIL_MODES.IMMEDIATE || mode === EMAIL_MODES.DELAYED_QUEUE || mode === EMAIL_MODES.DRY_RUN) ? mode : EMAIL_MODES.DRY_RUN;
  const delayNum = parseInt(src.emailDelayMinutes, 10);
  const delayMins = isNaN(delayNum) ? DEFAULT_PORTAL_SETTINGS_.emailDelayMinutes : Math.max(1, Math.min(30, delayNum));
  const presetRaw = cleanText_(src.colorPalettePreset, 30).toLowerCase();
  const colorPalettePreset = ['default', 'colorblind_safe', 'soft_pastel', 'bold_vivid'].indexOf(presetRaw) !== -1 ? presetRaw : 'default';
  const mpNum = parseInt(src.maxPeriods, 10);
  const maxPeriods = String(isNaN(mpNum) ? 9 : Math.max(1, Math.min(16, mpNum)));
  const includeHomeroom = src.includeHomeroom !== false && String(src.includeHomeroom) !== 'false';
  const bellCycleMode = ['MON_FRI', 'A_B', 'A_B_C', 'DAY_1_6'].indexOf(String(src.bellCycleMode || '').toUpperCase()) !== -1 ? String(src.bellCycleMode).toUpperCase() : 'MON_FRI';
  const bellAnchorDate = isValidDateStr_(src.bellAnchorDate) ? String(src.bellAnchorDate) : '';
  const bellAnchorCycle = ['A', 'B', 'C', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'].indexOf(String(src.bellAnchorCycle || '').toUpperCase()) !== -1 ? String(src.bellAnchorCycle).toUpperCase() : 'A';
  const hdNum = parseInt(src.halfDayMaxPeriod, 10);
  const halfDayMaxPeriod = String(Math.max(1, Math.min(Math.max(1, Number(maxPeriods) - 1), isNaN(hdNum) ? 4 : hdNum)));
  const smNum = parseInt(src.subMaxClasses, 10);
  const subMaxClasses = String(Math.max(1, Math.min(Number(maxPeriods) || 9, isNaN(smNum) ? Math.min(7, Number(maxPeriods) || 9) : smNum)));
  const allowGuestBoardView = Boolean(src.allowGuestBoardView === true || String(src.allowGuestBoardView) === 'true');
  const extRaw = String(src.externalSignInMode || 'DISABLED').trim().toUpperCase();
  const externalSignInMode = ['DISABLED', 'ROSTER_ONLY', 'ALLOW_ALL'].indexOf(extRaw) !== -1 ? extRaw : 'DISABLED';
  const googleClientId = cleanText_(src.googleClientId, 160).replace(/[^a-zA-Z0-9._-]/g, '');

  return {
    schoolName: cleanText_(src.schoolName, 80), maxPeriods: maxPeriods, includeHomeroom: includeHomeroom,
    bellCycleMode: bellCycleMode, bellAnchorDate: bellAnchorDate, bellAnchorCycle: bellAnchorCycle,
    halfDayMaxPeriod: halfDayMaxPeriod, subMaxClasses: subMaxClasses,
    halfDayDismissalMode: String(src.halfDayDismissalMode || '').toUpperCase() === 'SHORTENED_ALL' ? 'SHORTENED_ALL' : 'DISMISS_PM',
    emailMode: validMode, emailDelayMinutes: delayMins,
    senderDisplayName: cleanText_(src.senderDisplayName, 80) || DEFAULT_PORTAL_SETTINGS_.senderDisplayName,
    replyToEmail: cleanText_(src.replyToEmail, 120).toLowerCase(),
    fromAlias: cleanText_(src.fromAlias, 120).toLowerCase(),
    allowedDomains: sanitizeAllowedDomains_(src.allowedDomains),
    allowGuestBoardView: allowGuestBoardView, externalSignInMode: externalSignInMode, googleClientId: googleClientId,
    notifyOnClaim: src.notifyOnClaim !== false, notifyOnAssign: src.notifyOnAssign !== false,
    notifyOnReleaseRequest: src.notifyOnReleaseRequest !== false, notifyOnReleaseDecision: src.notifyOnReleaseDecision !== false,
    weekendWarningEnabled: src.weekendWarningEnabled !== false, colorPalettePreset: colorPalettePreset,
    showLunchWarningChip: src.showLunchWarningChip !== false, show2ClassesChip: src.show2ClassesChip !== false, show3ClassesChip: src.show3ClassesChip !== false,
    chipCustomizations: sanitizeChipCustomizations_(src.chipCustomizations),
    scheduleChips: sanitizeScheduleChips_(src.scheduleChips),
    disabledChips: sanitizeDisabledChips_(src.disabledChips)
  };
}

function getSubMaxClasses_() {
  const ps = getPortalSettings_();
  return Math.max(1, Math.min(16, parseInt((ps && ps.subMaxClasses) || '7', 10) || 7));
}

let PORTAL_SETTINGS_MEMO_ = null; // Request-scoped; cleared by loadContext_ and on save.
let EMAIL_QUEUE_LOADED_ = false;
function clearPortalSettingsMemo_() {
  PORTAL_SETTINGS_MEMO_ = null;
  EMAIL_QUEUE_LOADED_ = false;
  if (typeof clearBellCycleMemo_ === 'function') clearBellCycleMemo_();
  if (typeof clearSheetProbesMemo_ === 'function') clearSheetProbesMemo_();
}

function getPortalSettings_() {
  if (PORTAL_SETTINGS_MEMO_) return PORTAL_SETTINGS_MEMO_;
  let result = null;
  try {
    if (typeof PropertiesService !== 'undefined') {
      const ps = PropertiesService.getScriptProperties ? PropertiesService.getScriptProperties() : null;
      const dp = PropertiesService.getDocumentProperties ? PropertiesService.getDocumentProperties() : null;
      const json = (ps && ps.getProperty(PORTAL_SETTINGS_KEY_)) || (dp && dp.getProperty(PORTAL_SETTINGS_KEY_));
      if (json) result = normalizePortalSettings_(JSON.parse(json), DEFAULT_PORTAL_SETTINGS_);
    }
  } catch (_e) { /* Fall back to defaults */ }
  PORTAL_SETTINGS_MEMO_ = result || normalizePortalSettings_({}, DEFAULT_PORTAL_SETTINGS_);
  return PORTAL_SETTINGS_MEMO_;
}

function savePortalSettingsToProps_(settings) {
  const clean = normalizePortalSettings_(settings, DEFAULT_PORTAL_SETTINGS_);
  const serialized = JSON.stringify(clean);
  try {
    if (typeof PropertiesService !== 'undefined') {
      const ps = PropertiesService.getScriptProperties ? PropertiesService.getScriptProperties() : null;
      const dp = PropertiesService.getDocumentProperties ? PropertiesService.getDocumentProperties() : null;
      if (ps && ps.setProperty) ps.setProperty(PORTAL_SETTINGS_KEY_, serialized);
      if (dp && dp.setProperty) dp.setProperty(PORTAL_SETTINGS_KEY_, serialized);
    }
  } catch (_e) { /* Ignore storage error */ }
  PORTAL_SETTINGS_MEMO_ = clean;
  return clean;
}

function getAvailableGmailAliases_() {
  // Intentionally avoids full-mailbox scope; MailApp.sendEmail uses send-only script.send_mail scope.
  return [];
}

function loadEmailQueue_() {
  if (EMAIL_QUEUE_LOADED_ || EMAIL_QUEUE_MEMORY_.length > 0) {
    return EMAIL_QUEUE_MEMORY_;
  }
  EMAIL_QUEUE_LOADED_ = true;
  try {
    let raw = null;
    if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties) {
      raw = PropertiesService.getScriptProperties().getProperty(PORTAL_EMAIL_QUEUE_KEY_);
    }
    if (!raw && typeof CacheService !== 'undefined' && CacheService.getScriptCache) {
      const cache = CacheService.getScriptCache();
      raw = cache ? cache.get(PORTAL_EMAIL_QUEUE_KEY_) : null;
    }
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        EMAIL_QUEUE_MEMORY_.splice(0, EMAIL_QUEUE_MEMORY_.length, ...parsed);
      }
    }
  } catch (_e) {
    // Ignore parse error
  }
  return EMAIL_QUEUE_MEMORY_;
}

function saveEmailQueue_(queue) {
  const active = (queue || []).slice(0, 50);
  EMAIL_QUEUE_MEMORY_.splice(0, EMAIL_QUEUE_MEMORY_.length, ...active);
  const serialized = JSON.stringify(active);
  try {
    if (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties && PropertiesService.getScriptProperties().setProperty) {
      PropertiesService.getScriptProperties().setProperty(PORTAL_EMAIL_QUEUE_KEY_, serialized);
    }
    if (typeof CacheService !== 'undefined' && CacheService.getScriptCache) {
      const cache = CacheService.getScriptCache();
      if (cache && cache.put) cache.put(PORTAL_EMAIL_QUEUE_KEY_, serialized, 21600);
    }
  } catch (_e) {
    // Ignore storage limits
  }
}

function getQueuedEmails_() {
  const queue = loadEmailQueue_();
  return queue.filter(item => item && item.status === 'QUEUED');
}

function enqueueDelayedEmail_(opts) {
  const queue = loadEmailQueue_();
  const nowMs = Date.now();
  const delayMins = Math.max(1, Math.min(30, Number(opts.delayMinutes) || 3));
  const flushMs = nowMs + delayMins * 60000;
  const item = {
    id: 'EMQ_' + Utilities.getUuid().slice(0, 8), offerId: String(opts.offerId || ''),
    to: String(opts.to || ''), subject: String(opts.subject || ''), body: String(opts.body || ''),
    type: String(opts.type || 'INFO'), replyTo: String(opts.replyTo || ''),
    createdAt: nowMs, createdAtFormatted: Utilities.formatDate(new Date(nowMs), 'America/New_York', 'h:mm:ss a'),
    scheduledFlushAt: flushMs, scheduledFlushFormatted: Utilities.formatDate(new Date(flushMs), 'America/New_York', 'h:mm:ss a'),
    status: 'QUEUED'
  };
  queue.push(item);
  saveEmailQueue_(queue);
  return item;
}

// Anti-spam superseding: cancels queued emails for an offer if slot was modified before send window.
function cancelQueuedEmailsForOffer_(offerId, reason) {
  if (!offerId) return 0;
  const target = String(offerId).trim();
  const queue = loadEmailQueue_();
  let supersededCount = 0;
  const remaining = [];

  queue.forEach(item => {
    if (item && item.status === 'QUEUED' && item.offerId === target) {
      item.status = 'SUPERSEDED_CANCELLED';
      item.supersededReason = reason || 'Slot changed before send window';
      supersededCount++;
      if (typeof updateOutboxStatusByQueueId_ === 'function') updateOutboxStatusByQueueId_(item.id, 'SUPERSEDED_CANCELLED');
    } else if (item && item.status === 'QUEUED') {
      remaining.push(item);
    }
  });

  if (supersededCount > 0) {
    saveEmailQueue_(remaining);
  }
  return supersededCount;
}

// Flushes queued emails whose scheduledFlushAt <= Date.now() (or all if forceAll is true).
function flushDueEmails_(forceAll) {
  const queue = loadEmailQueue_();
  if (!queue.length) return { sentCount: 0 };

  const nowMs = Date.now();
  const settings = getPortalSettings_();
  const remaining = [];
  let sentCount = 0;

  queue.forEach(item => {
    if (!item || item.status !== 'QUEUED') return;
    if (forceAll || nowMs >= Number(item.scheduledFlushAt || 0)) {
      if (typeof sendViaGmailTransport_ === 'function') {
        sendViaGmailTransport_(item.to, item.subject, item.body, settings, item.replyTo);
      }
      item.status = 'SENT';
      sentCount++;
      if (typeof updateOutboxStatusByQueueId_ === 'function') {
        updateOutboxStatusByQueueId_(item.id, 'SENT');
      }
    } else {
      remaining.push(item);
    }
  });

  if (sentCount > 0 || remaining.length !== queue.length) {
    saveEmailQueue_(remaining);
  }
  return { sentCount: sentCount };
}

// Admin Endpoint: Returns portal settings, available Gmail aliases, pending email queue, and recent outbox.
function getPortalSettingsData() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);
  flushDueEmails_(false);

  const settings = getPortalSettings_();
  const bellCfg = typeof getBellCycleConfig_ === 'function' ? getBellCycleConfig_() : null;
  if (bellCfg) {
    settings.bellCycleMode = bellCfg.mode || settings.bellCycleMode || 'MON_FRI';
    settings.bellAnchorDate = bellCfg.anchorDate || settings.bellAnchorDate || '';
    settings.bellAnchorCycle = bellCfg.anchorCycle || settings.bellAnchorCycle || 'A';
    settings.maxPeriods = String(settings.maxPeriods || bellCfg.maxPeriods || '9');
    settings.includeHomeroom = settings.includeHomeroom !== false && bellCfg.includeHomeroom !== false;
  }

  return {
    ok: true,
    settings: settings,
    bellCycleConfig: bellCfg,
    availableAliases: getAvailableGmailAliases_(),
    deployingUserEmail: admin,
    queue: getQueuedEmails_(),
    recentOutbox: getRecentNotifications_(admin, true),
    signInAccounts: typeof getSignInSecuritySummaryForAdmin_ === 'function' ? getSignInSecuritySummaryForAdmin_() : []
  };
}

// Admin Endpoint: Updates portal settings (emailMode, emailDelayMinutes, senderDisplayName, etc.).
function savePortalSettings(partialSettings) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);

  const current = getPortalSettings_();
  const updated = savePortalSettingsToProps_(Object.assign({}, current, partialSettings || {}));
  if (typeof saveBellCycleConfig_ === 'function') {
    saveBellCycleConfig_({
      mode: updated.bellCycleMode,
      anchorDate: updated.bellAnchorDate || ctx.today,
      anchorCycle: updated.bellAnchorCycle,
      maxPeriods: updated.maxPeriods,
      includeHomeroom: updated.includeHomeroom,
      halfDayMaxPeriod: updated.halfDayMaxPeriod,
      halfDayDismissalMode: updated.halfDayDismissalMode
    });
  }

  appendEvent_(ctx, [
    new Date(), ctx.today, 'SET_' + Utilities.getUuid().slice(0, 8), 'Portal Settings', 'SETTINGS',
    'Email: ' + updated.emailMode + ' | Palette: ' + (updated.colorPalettePreset || 'default'),
    ACTIONS.SETTINGS_UPDATE, admin, actorName_(ctx, admin)
  ]);

  if (typeof publishBoardRevision_ === 'function') publishBoardRevision_();
  return {
    ok: true,
    message: 'Portal settings saved (Email Mode: ' + updated.emailMode + ', Palette: ' + (updated.colorPalettePreset || 'default') + ').',
    settings: updated,
    settingsData: getPortalSettingsData()
  };
}

// Admin Endpoint: Immediately sends all currently queued emails.
function flushEmailQueueNow() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);

  const res = flushDueEmails_(true);
  return {
    ok: true,
    sentCount: res.sentCount,
    message: res.sentCount > 0
      ? ('Sent ' + res.sentCount + ' queued email(s) immediately.')
      : 'No queued emails are waiting to be sent.',
    settingsData: getPortalSettingsData()
  };
}

// Admin Endpoint: Cancels a single queued email before it is sent.
function cancelQueuedEmail(queueId) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);

  const targetId = String(queueId || '').trim();
  const queue = loadEmailQueue_();
  let found = false;
  const remaining = [];

  queue.forEach(item => {
    if (item && item.status === 'QUEUED' && item.id === targetId) {
      item.status = 'CANCELLED';
      found = true;
      if (typeof updateOutboxStatusByQueueId_ === 'function') updateOutboxStatusByQueueId_(item.id, 'CANCELLED');
    } else if (item && item.status === 'QUEUED') {
      remaining.push(item);
    }
  });

  if (!found) return { ok: false, message: 'Queued email not found or already sent.', settingsData: getPortalSettingsData() };
  saveEmailQueue_(remaining);
  return { ok: true, message: 'Cancelled queued email (' + targetId + ').', settingsData: getPortalSettingsData() };
}

// Admin Endpoint: Clears all unsent emails from the delayed queue.
function clearEmailQueue() {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);

  const queue = loadEmailQueue_();
  let clearedCount = 0;
  queue.forEach(item => {
    if (item && item.status === 'QUEUED') {
      clearedCount++;
      if (typeof updateOutboxStatusByQueueId_ === 'function') updateOutboxStatusByQueueId_(item.id, 'CANCELLED');
    }
  });
  saveEmailQueue_([]);
  return { ok: true, clearedCount: clearedCount, message: 'Cleared ' + clearedCount + ' queued email(s).', settingsData: getPortalSettingsData() };
}

// Admin Endpoint: Dispatches a test notification using the current email delivery mode.
function sendTestPortalEmail(recipientEmail) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);

  const settings = getPortalSettings_();
  const to = cleanText_(recipientEmail, 120).toLowerCase() || admin;
  const subject = '[Test Notification] School Coverage Portal (' + settings.emailMode + ')';
  const body = [
    'This is a test notification from the School Coverage Portal.', '',
    '- Current Email Mode: ' + settings.emailMode,
    '- Sender Display Name: ' + settings.senderDisplayName,
    '- Reply-To: ' + (settings.replyToEmail || admin),
    '- Triggered By: ' + admin
  ].join('\n');

  const outcome = dispatchPortalEmail_({
    to: to, subject: subject, body: body, type: 'TEST', offerId: '', replyTo: settings.replyToEmail || admin
  });

  let msg = 'Test email sent to ' + to + '.';
  if (outcome.dryRun) msg = 'Dry-Run Mode active: Test email to ' + to + ' was logged to the Outbox without sending via Gmail.';
  else if (outcome.queued) msg = 'Delayed Queue Mode active: Test email to ' + to + ' queued for ' + settings.emailDelayMinutes + ' minute(s).';

  return { ok: true, message: msg, outcome: outcome, settingsData: getPortalSettingsData() };
}
