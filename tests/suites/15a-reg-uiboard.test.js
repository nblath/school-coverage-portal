/**
 * Regression suite for UI Board core, theme, board & init fixes (`BUG-10, 11, 22, 23, 71, 78, 79, 80, 82`).
 * Executes real extracted <script> blocks from Client*.html inside Node `vm` with a lightweight DOM + RPC mock.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test, assert } = require('../harness');
const { extractScripts } = require('../../scripts/demo/templates');

const ROOT = path.join(__dirname, '../..');
const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'col', 'meta', 'link']);
const dec = s => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

function parseAttrs(str, el) {
  const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(str))) el.setAttribute(m[1].toLowerCase(), m[2] !== undefined ? dec(m[2]) : (m[3] !== undefined ? dec(m[3]) : (m[4] !== undefined ? dec(m[4]) : '')));
}

function walkEl(root, fn) { fn(root); root.children.forEach(c => walkEl(c, fn)); }

function matchOne(el, sel) {
  let s = sel.trim();
  if (!s) return false;
  if (s.endsWith(':checked')) { if (!el.checked) return false; s = s.slice(0, -8); }
  if (s.endsWith(':not([disabled])')) { if (el.disabled) return false; s = s.slice(0, -16); }
  const parts = s.match(/(?:^[A-Za-z0-9_-]+)|#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]/g) || [];
  return parts.length > 0 && parts.every(p => {
    if (p[0] === '#') return el.id === p.slice(1);
    if (p[0] === '.') return el.classList.contains(p.slice(1));
    if (p[0] === '[') {
      const m = p.slice(1, -1).match(/^([^\s=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?$/);
      if (!m || !el.hasAttribute(m[1])) return false;
      const exp = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
      return exp === undefined || el.getAttribute(m[1]) === exp;
    }
    return el.tagName === p.toUpperCase();
  });
}

function serEl(e) {
  const tag = e.tagName.toLowerCase();
  const at = Object.keys(e._attrs).map(k => ` ${k}="${String(e._attrs[k]).replace(/"/g, '&quot;')}"`).join('');
  return VOID_TAGS.has(tag) ? `<${tag}${at} />` : `<${tag}${at}>${e._text}${e.children.map(serEl).join('')}</${tag}>`;
}

function makeEl(tag, ownerDoc) {
  const attrs = Object.create(null), styleMap = Object.create(null), dataset = Object.create(null), listeners = Object.create(null);
  const el = {
    tagName: String(tag || 'div').toUpperCase(), ownerDocument: ownerDoc, parentElement: null, children: [], _attrs: attrs,
    style: { setProperty(k, v) { styleMap[k] = String(v); }, getPropertyValue(k) { return styleMap[k] || ''; } },
    dataset, _text: '', _value: '', _checked: false, _rawHtml: null, disabled: false, readOnly: false, options: [],
    classList: {
      _s() { return new Set(String(attrs.class || '').split(/\s+/).filter(Boolean)); },
      add(...c) { const s = this._s(); c.forEach(x => x && s.add(x)); attrs.class = Array.from(s).join(' '); },
      remove(...c) { const s = this._s(); c.forEach(x => s.delete(x)); attrs.class = Array.from(s).join(' '); },
      toggle(c, f) { const s = this._s(); const n = f === undefined ? !s.has(c) : !!f; if (n) s.add(c); else s.delete(c); attrs.class = Array.from(s).join(' '); return n; },
      contains(c) { return this._s().has(c); }
    },
    get className() { return attrs.class || ''; }, set className(v) { attrs.class = String(v || ''); },
    get id() { return attrs.id || ''; }, set id(v) { attrs.id = String(v || ''); },
    get type() { return attrs.type || ''; }, set type(v) { attrs.type = String(v || ''); },
    get checked() { return el._checked; }, set checked(v) { el._checked = !!v; },
    get firstChild() { return el.children[0] || null; },
    get value() {
      if (el.tagName === 'SELECT') {
        if (el._value && el.options.some(o => o.value === el._value)) return el._value;
        const sel = el.options.find(o => o.hasAttribute('selected')) || el.options[0];
        return sel ? sel.value : el._value;
      }
      return el._value;
    },
    set value(v) { const s = v == null ? '' : String(v); el._value = (el.tagName === 'SELECT' && el.options.length) ? (el.options.some(o => o.value === s) ? s : '') : s; },
    get textContent() { return el.children.length ? el._text + el.children.map(c => c.textContent).join('') : el._text; },
    set textContent(v) { el._rawHtml = null; el.children = []; el._text = v == null ? '' : String(v); },
    get innerHTML() { return el._rawHtml != null ? el._rawHtml : el.children.map(serEl).join(''); },
    set innerHTML(html) {
      const raw = String(html || '');
      el._rawHtml = raw; el.children = []; el.options = []; el._text = '';
      const stack = [el], tokRe = /<!--[\s\S]*?-->|<\/([A-Za-z0-9_-]+)\s*>|<([A-Za-z0-9_-]+)([^>]*?)(\/?)>|([^<]+)/g;
      let m;
      while ((m = tokRe.exec(raw))) {
        const cur = stack[stack.length - 1];
        if (m[1]) { for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === m[1].toUpperCase()) { stack.length = i; break; } }
        else if (m[2]) {
          const t = m[2].toLowerCase(), ch = makeEl(t, ownerDoc);
          parseAttrs(m[3] || '', ch); cur.appendChild(ch);
          if (!m[4] && !VOID_TAGS.has(t)) stack.push(ch);
        } else if (m[5]) { if (cur === el) el._text += dec(m[5]); else cur._text += dec(m[5]); }
      }
      el._rawHtml = raw;
      if (el.tagName === 'SELECT') { el.options = el.querySelectorAll('option'); const s = el.options.find(o => o.hasAttribute('selected')) || el.options[0]; el._value = s ? s.value : ''; }
    },
    setAttribute(k, v) {
      const key = String(k).toLowerCase(), val = String(v == null ? '' : v);
      attrs[key] = val;
      if (key === 'value') el._value = val;
      if (key === 'checked') el._checked = true;
      if (key === 'disabled') el.disabled = true;
      if (key.startsWith('data-')) dataset[key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = val;
    },
    getAttribute(k) { const key = String(k).toLowerCase(); return Object.prototype.hasOwnProperty.call(attrs, key) ? attrs[key] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, String(k).toLowerCase()); },
    removeAttribute(k) { const key = String(k).toLowerCase(); delete attrs[key]; if (key.startsWith('data-')) delete dataset[key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())]; },
    toggleAttribute(k, f) { const n = f === undefined ? !el.hasAttribute(k) : !!f; if (n) el.setAttribute(k, ''); else el.removeAttribute(k); return n; },
    appendChild(c) { el._rawHtml = null; c.parentElement = el; el.children.push(c); if (el.tagName === 'SELECT' && c.tagName === 'OPTION') el.options.push(c); return c; },
    insertBefore(c, r) { el._rawHtml = null; c.parentElement = el; const i = r ? el.children.indexOf(r) : -1; if (i === -1) el.children.push(c); else el.children.splice(i, 0, c); return c; },
    remove() { if (el.parentElement) { el.parentElement._rawHtml = null; const i = el.parentElement.children.indexOf(el); if (i !== -1) el.parentElement.children.splice(i, 1); el.parentElement = null; } },
    focus() { ownerDoc.activeElement = el; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatchEvent(ev) { (listeners[ev.type || ev] || []).forEach(fn => fn(ev)); },
    contains(o) { let c = o; while (c) { if (c === el) return true; c = c.parentElement; } return false; },
    getBoundingClientRect() { return { top: 10, left: 10, right: 100, bottom: 30, width: 90, height: 20 }; },
    matches(sel) { return String(sel).split(',').some(p => matchOne(el, p)); },
    closest(sel) { let c = el; while (c) { if (c.matches(sel)) return c; c = c.parentElement; } return null; },
    querySelectorAll(sel) { const out = []; walkEl(el, n => { if (n !== el && n.matches(sel)) out.push(n); }); return out; },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; }
  };
  return el;
}

const BOARD_EL_SPECS = [
  ['userDisplay', 'p'], ['headerPortalTitle', 'h1'], ['headerSchoolMonogram', 'div'], ['headerEmailModeBadge', 'button'],
  ['emailCountBadge', 'span'], ['headerSignInBtn', 'button'], ['headerSignOutBtn', 'button'], ['notOnRosterNote', 'span'],
  ['exitViewAsBtn', 'button'], ['viewAsBanner', 'div'], ['viewAsBannerTarget', 'strong'], ['adminViewAsBox', 'div'],
  ['adminViewAsSelect', 'select'], ['refreshSpinner', 'span'], ['refreshStatusSr', 'span'], ['statusBanner', 'div'],
  ['statusText', 'span'], ['boardTitle', 'h2'], ['dateChips', 'div'], ['boardCounts', 'p'], ['boardBody', 'tbody'],
  ['boardDate', 'input'], ['finderDate', 'input'], ['quickDate', 'input'], ['absenceDate', 'input'],
  ['absenceTeacher', 'select'], ['periodInput', 'select'], ['absentInput', 'input'], ['locationInput', 'input'],
  ['quickNoteInput', 'input'], ['quickAddScheduleHint', 'span'], ['rosterNames', 'datalist'],
  ['absencePeriods', 'div'], ['postAbsenceBtn', 'button'], ['absenceCoverageNote', 'input'],
  ['boardWeekendBadge', 'span'], ['quickWeekendBadge', 'span'], ['absenceWeekendBadge', 'span'],
  ['alertsWidget', 'div'], ['mySummary', 'div'], ['bulkActionBar', 'div'], ['bulkSelectedCount', 'span'],
  ['boardSelectAll', 'input'], ['boardSelectAllTh', 'th'], ['boardSchedCheckTh', 'th'], ['autoScheduleAllBtn', 'button'],
  ['bulkAutoScheduleBtn', 'button'], ['bulkReleaseBtn', 'button'], ['bulkCancelBtn', 'button'],
  ['notifBellBtn', 'button'], ['notifBellCount', 'span'], ['notifCenterPanel', 'div'], ['notifCenterAlerts', 'div'], ['notifCenterLog', 'div'],
  ['tabViewBoard', 'div', { role: 'tabpanel' }],
  ['tabViewSchedule', 'div', { role: 'tabpanel', class: 'hidden', 'aria-hidden': 'true', 'data-permission': 'view_master_schedule' }],
  ['tabViewAnalytics', 'div', { role: 'tabpanel', class: 'hidden', 'aria-hidden': 'true', 'data-permission': 'view_admin_analytics' }],
  ['tabViewLedger', 'div', { role: 'tabpanel', class: 'hidden', 'aria-hidden': 'true', 'data-permission': 'view_activity_ledger' }],
  ['tabViewPermissions', 'div', { role: 'tabpanel', class: 'hidden', 'aria-hidden': 'true', 'data-permission': 'manage_admins' }],
  ['tabViewSettings', 'div', { role: 'tabpanel', class: 'hidden', 'aria-hidden': 'true', 'data-permission': 'system_maintenance' }],
  ['modal', 'div', { class: 'hidden' }], ['modalTitle', 'h2'], ['modalBody', 'div'], ['modalFooter', 'div'],
  ['assignModal', 'div', { class: 'hidden' }], ['assignModalTitleText', 'span'], ['assignSlotDetail', 'p'],
  ['assignSwapBanner', 'div', { class: 'hidden' }], ['assignStep1', 'div'], ['assignStep2', 'div', { class: 'hidden' }],
  ['assignFooterStep1', 'div'], ['assignFooterStep2', 'div', { class: 'hidden' }], ['assignSearch', 'input'],
  ['assignRecommendations', 'div'], ['assignList', 'div'], ['assignConfirmSaveBtn', 'button'],
  ['autoScheduleModal', 'div', { class: 'hidden' }], ['autoScheduleLiveBanner', 'div', { class: 'hidden' }],
  ['autoScheduleBody', 'div'], ['autoScheduleSummaryNote', 'span'], ['confirmAutoScheduleBtn', 'button']
];

function createFakeDom() {
  const docListeners = Object.create(null);
  const doc = {
    activeElement: null, visibilityState: 'visible', title: '',
    createElement: tag => makeEl(tag, doc),
    getElementById(id) { let hit = null; walkEl(doc.documentElement, n => { if (!hit && n.id === id) hit = n; }); return hit; },
    querySelectorAll(sel) { const out = []; walkEl(doc.documentElement, n => { if (n.matches(sel)) out.push(n); }); return out; },
    querySelector(sel) { return doc.querySelectorAll(sel)[0] || null; },
    addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); },
    dispatch(evName, evObj) {
      const e = Object.assign({ type: evName, preventDefault() {}, stopPropagation() {} }, evObj || {});
      (docListeners[evName] || []).forEach(fn => fn(e));
      return e;
    }
  };
  doc.documentElement = makeEl('html', doc); doc.head = makeEl('head', doc); doc.body = makeEl('body', doc);
  doc.documentElement.appendChild(doc.head); doc.documentElement.appendChild(doc.body);
  const wrap = makeEl('div', doc); wrap.className = 'max-w-7xl'; doc.body.appendChild(wrap);
  BOARD_EL_SPECS.forEach(([id, tag, ex]) => {
    const el = makeEl(tag, doc); el.id = id;
    if (ex) Object.keys(ex).forEach(k => el.setAttribute(k, ex[k]));
    wrap.appendChild(el);
  });
  ['board', 'schedule', 'analytics', 'ledger', 'permissions', 'settings'].forEach(t => {
    const b = makeEl('button', doc); b.id = 'tabBtn' + t[0].toUpperCase() + t.slice(1);
    b.setAttribute('role', 'tab'); b.setAttribute('data-tab', t); b.setAttribute('data-action', 'switch-tab'); b.className = 'tab-btn';
    b.setAttribute('aria-selected', t === 'board' ? 'true' : 'false'); wrap.appendChild(b);
  });
  return doc;
}

function createUiRuntime(opts) {
  const o = opts || {};
  const doc = createFakeDom();
  if (o.stripAdminDom) ['tabViewAnalytics', 'tabViewLedger', 'tabViewPermissions', 'tabViewSettings'].forEach(id => { const e = doc.getElementById(id); if (e) e.remove(); });
  const rpcCalls = [], rpcHandlers = Object.assign({}, o.rpcs || {}), winListeners = Object.create(null), store = Object.create(null);

  const googleStub = {
    script: {
      get run() {
        const st = { ok: null, fail: null };
        let proxy;
        const runner = { withSuccessHandler(fn) { st.ok = fn; return proxy; }, withFailureHandler(fn) { st.fail = fn; return proxy; } };
        proxy = new Proxy(runner, {
          get(target, prop) {
            if (prop in target) return target[prop];
            return (...args) => {
              rpcCalls.push({ fn: String(prop), args });
              const h = rpcHandlers[prop];
              if (!h) { if (st.ok) st.ok({ ok: true }); return; }
              try {
                const res = typeof h === 'function' ? h(...args) : h;
                if (res && res.__pending) { res.resolve = v => stateWrap(st.ok, v); res.reject = e => stateWrap(st.fail, e); return; }
                if (st.ok) st.ok(res);
              } catch (err) { if (st.fail) st.fail(err); }
            };
          }
        });
        return proxy;
      }
    }
  };
  function stateWrap(cb, val) { if (cb) cb(val); }

  class FakeDOMParser {
    parseFromString(html) {
      const parsed = createFakeDom();
      const wrap = parsed.querySelector('.max-w-7xl');
      const m = String(html).match(/<div class="max-w-7xl">([\s\S]*?)<\/div>\s*$/);
      if (m) {
        const frag = makeEl('div', parsed); frag.innerHTML = m[1];
        frag.children.slice().forEach(ch => { const old = ch.id && parsed.getElementById(ch.id); if (old) old.remove(); wrap.appendChild(ch); });
      }
      return parsed;
    }
  }

  const win = { location: { href: '' }, innerWidth: 1280, addEventListener(ev, fn) { (winListeners[ev] = winListeners[ev] || []).push(fn); }, matchMedia: () => ({ matches: false, addEventListener() {} }), DOMParser: FakeDOMParser };
  const sandbox = {
    window: win, document: doc, google: googleStub, DOMParser: FakeDOMParser,
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    togglePrintMenu() {},
    CSS: { escape: s => String(s).replace(/["\\]/g, '\\$&') }
  };
  win.window = win; win.document = doc;
  const ctx = vm.createContext(sandbox, { microtaskMode: 'afterEvaluate' });
  (o.modules || ['RbacClient', 'ClientCore', 'ClientTheme', 'ClientBoard', 'ClientBoardWidgets', 'ClientActions', 'ClientAssign', 'ClientAutoSchedule', 'ClientAbsence', 'ClientInit']).forEach(name => {
    extractScripts(fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8')).forEach(code => vm.runInContext(code, ctx, { filename: name + '.html' }));
  });
  Object.keys(win).forEach(k => { if (!(k in sandbox)) sandbox[k] = win[k]; });
  return {
    ctx, doc, win, rpcCalls, rpcHandlers,
    eval: code => vm.runInContext(code, ctx),
    call: (fn, ...args) => { sandbox.__vmArgs = args; return vm.runInContext(`${fn}(...__vmArgs)`, ctx); },
    click: el => { sandbox.__vmEl = el; return vm.runInContext('document.dispatch("click", { target: __vmEl })', ctx); },
    change: el => { sandbox.__vmEl = el; return vm.runInContext('document.dispatch("change", { target: __vmEl })', ctx); }
  };
}

function baseState(extra) {
  return Object.assign({
    today: '2026-10-15', currentUser: 'admin@school.edu', currentUserName: 'Admin User', role: 'ADMIN', isAdmin: true, isRealAdmin: true, inRoster: true,
    permissions: ['view_board', 'claim_coverage', 'assign_coverage', 'report_absence', 'view_admin_analytics', 'system_maintenance', 'view_master_schedule', 'manage_admins'],
    dates: ['2026-10-15', '2026-10-16'],
    slots: [{ offerId: 'O1', dateStr: '2026-10-15', period: '5', periodLabel: 'Period 5', absentTeacher: 'Alice Doe', location: 'Bio - Rm 101', isOpen: true }],
    roster: [
      { email: 'admin@school.edu', name: 'Admin User', department: 'Admin', role: 'ADMIN', periods: { HR: 'HR 100', '1': 'PREP', '5': 'PREP' } },
      { email: 'adoe@school.edu', name: 'Alice Doe', department: 'Science', role: 'TEACHER', periods: { HR: 'HR 101', '1': 'Bio 1', '5': 'Bio 5 - Rm 205' } }
    ],
    portalSettings: { emailMode: 'DRY_RUN', maxPeriods: '9', includeHomeroom: true }, recentNotifications: [], pendingReleases: []
  }, extra || {});
}

test('[BUG-10] HISTORICAL_CACHE uses let so clearing/reassigning archive cache succeeds', () => {
  const rt = createUiRuntime({ modules: ['RbacClient', 'ClientCore'] });
  rt.eval("HISTORICAL_CACHE['2026-10-14'] = [{ offerId: 'X' }]; HISTORICAL_CACHE = {};");
  assert.deepStrictEqual(JSON.parse(rt.eval('JSON.stringify(HISTORICAL_CACHE)')), {});
});

test('[BUG-11] renderAdminInputs preserves selected #periodInput across silent board refreshes', () => {
  const rt = createUiRuntime();
  rt.eval('window.getClientActivePeriods = () => ["HR", "1", "2", "5", "6"];');
  rt.call('applyState', baseState());
  const pEl = rt.doc.getElementById('periodInput');
  pEl.value = '5';
  assert.strictEqual(pEl.value, '5');
  rt.call('applyState', baseState());
  assert.strictEqual(pEl.value, '5', '#periodInput stayed on Period 5 instead of resetting to HR');
});

test('[BUG-22] applyState and hydrateAdminUi resync #headerEmailModeBadge after DOM swap', () => {
  const rt = createUiRuntime({ stripAdminDom: true });
  const adminHtml = '<div class="max-w-7xl">' + rt.doc.querySelector('.max-w-7xl').innerHTML + '<div id="tabViewSettings"></div></div>';
  assert.strictEqual(rt.call('window.hydrateAdminUi', adminHtml), true);
  rt.call('applyState', baseState({ portalSettings: { emailMode: 'DELAYED_QUEUE', emailDelayMinutes: 5 }, emailQueueCount: 3 }));
  const badge = rt.doc.getElementById('headerEmailModeBadge');
  assert.strictEqual(badge.dataset.emailMode, 'DELAYED_QUEUE');
  assert.ok(badge.innerHTML.includes('Delayed Queue (3)'));
});

test('[BUG-23] ensureAdminUiHydrated failure unblocks board rendering and avoids recursion', () => {
  let failBundle = true;
  let rt;
  rt = createUiRuntime({
    stripAdminDom: true,
    rpcs: {
      getAdminUiBundle() {
        if (failBundle) throw new Error('Bundle RPC down');
        return { adminHtml: '<div class="max-w-7xl">' + rt.doc.querySelector('.max-w-7xl').innerHTML + '<div id="tabViewSettings"></div></div>' };
      }
    }
  });
  rt.call('applyState', baseState());
  assert.strictEqual(rt.ctx.window.__adminUiHydrateFailed, true);
  assert.ok(rt.doc.getElementById('userDisplay').textContent.includes('admin@school.edu'));
  assert.ok(rt.doc.getElementById('boardBody').innerHTML.includes('Alice Doe'));
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'getAdminUiBundle').length, 1);
  failBundle = false;
  rt.rpcHandlers.getDashboardData = () => baseState();
  rt.call('refreshBoard', false);
  assert.strictEqual(rt.ctx.window.__adminUiHydrateFailed, false);
});

test('[BUG-71] ClientTheme honors DISABLED_CHIPS_SET and SCHED_* overrides when scheduleChips is present', () => {
  const rt = createUiRuntime({ modules: ['RbacClient', 'ClientCore', 'ClientTheme'] });
  rt.call('applyPortalChipCustomizations', {
    scheduleChips: [
      { id: 'PREP', code: 'PREP', label: 'Prep', tag: 'PREP', color: 'emerald', behavior: 'PREP', enabled: true, builtin: true },
      { id: 'LUNCH', code: 'LUNCH', label: 'Lunch', tag: 'LUNCH', color: 'purple', behavior: 'LUNCH', enabled: true, builtin: true }
    ],
    disabledChips: ['SCHED_PREP'],
    chipCustomizations: { SCHED_LUNCH: { color: 'sky', label: 'MIDDAY' } }
  });
  const active = JSON.parse(rt.eval('JSON.stringify(ACTIVE_SCHEDULE_CHIPS)'));
  const lunchMeta = JSON.parse(rt.eval('JSON.stringify(SCHEDULE_CELL_META.LUNCH)'));
  assert.strictEqual(active.find(c => c.id === 'PREP').enabled, false);
  assert.strictEqual(lunchMeta.color, 'sky');
  assert.strictEqual(lunchMeta.label, 'MIDDAY');
});

test('[BUG-78] openModal resolves superseded modalResolver and cancelled clicks clear __activeActionBtn', () => {
  const rt = createUiRuntime();
  rt.call('applyState', baseState({
    slots: [{ offerId: 'O1', dateStr: '2026-10-15', period: '5', periodLabel: 'Period 5', absentTeacher: 'Alice Doe', location: 'Bio', isOpen: true, myEval: { hasWarnings: true, flags: [{ code: 'STATUS_WARNING_LUNCH', label: 'Lunch', message: 'Lunch' }] } }]
  }));
  const triggerBtn = rt.doc.createElement('button'); rt.doc.body.appendChild(triggerBtn); triggerBtn.focus();
  rt.eval('window.__res1 = null; openModal({ title: "M1", body: "", buttons: [{ label: "OK", value: true }] }).then(v => { window.__res1 = v; });');
  rt.eval('window.__res2 = null; openModal({ title: "M2", body: "", buttons: [{ label: "OK", value: true }] }).then(v => { window.__res2 = v; });');
  rt.call('closeModal', true);
  assert.strictEqual(rt.ctx.window.__res1, false);
  assert.strictEqual(rt.ctx.window.__res2, true);
  assert.strictEqual(rt.doc.activeElement, triggerBtn);

  const claimBtn = rt.doc.createElement('button');
  claimBtn.setAttribute('data-action', 'claim'); claimBtn.setAttribute('data-offer', 'O1');
  rt.doc.body.appendChild(claimBtn);
  rt.click(claimBtn);
  rt.call('closeModal', false);
  assert.strictEqual(rt.ctx.window.__activeActionBtn, null, 'cancelled askConfirm cleared __activeActionBtn');
});

test('[BUG-79] switchTab removes aria-hidden on active panel and sets aria-hidden=true on inactive panels', () => {
  const rt = createUiRuntime();
  rt.call('applyState', baseState());
  rt.call('switchTab', 'analytics');
  const board = rt.doc.getElementById('tabViewBoard'), analytics = rt.doc.getElementById('tabViewAnalytics');
  assert.strictEqual(analytics.classList.contains('hidden'), false);
  assert.strictEqual(analytics.hasAttribute('aria-hidden'), false);
  assert.strictEqual(board.classList.contains('hidden'), true);
  assert.strictEqual(board.getAttribute('aria-hidden'), 'true');
  rt.call('switchTab', 'board');
  assert.strictEqual(board.hasAttribute('aria-hidden'), false);
  assert.strictEqual(analytics.getAttribute('aria-hidden'), 'true');
});

test('[BUG-80] setGlobalDate and view-as switch roll back state and DOM on RPC failure', () => {
  let failDash = false, failHist = false;
  const rt = createUiRuntime({
    rpcs: {
      getDashboardData() { if (failDash) throw new Error('Network fail'); return baseState(); },
      getHistoricalCoverage() { if (failHist) throw new Error('Hist fail'); return { slots: [] }; }
    }
  });
  rt.call('applyState', baseState());
  failDash = true;
  rt.call('setGlobalDate', '2026-10-16');
  assert.strictEqual(rt.eval('selectedDate'), '2026-10-15');
  assert.strictEqual(rt.doc.getElementById('boardDate').value, '2026-10-15');
  failDash = false; failHist = true;
  rt.call('setGlobalDate', '2026-10-14');
  assert.strictEqual(rt.eval('selectedDate'), '2026-10-15');

  failDash = true;
  const sel = rt.doc.getElementById('adminViewAsSelect');
  sel.innerHTML = '<option value="">Admin</option><option value="adoe@school.edu">Alice</option>';
  sel.value = 'adoe@school.edu';
  rt.change(sel);
  assert.strictEqual(rt.eval('viewAsEmail'), '');
  assert.strictEqual(sel.value, '');

  failDash = false;
  sel.value = 'adoe@school.edu';
  rt.change(sel);
  assert.strictEqual(rt.eval('viewAsEmail'), 'adoe@school.edu');
  failDash = true;
  const exitBtn = rt.doc.getElementById('exitViewAsBtn');
  exitBtn.setAttribute('data-action', 'exit-view-as');
  rt.click(exitBtn);
  assert.strictEqual(rt.eval('viewAsEmail'), 'adoe@school.edu', 'exit-view-as failure rolls back viewAsEmail');
});

test('[BUG-82] getAdminUiBundle is read-only and checkRemoteBoardRevision skips unauthenticated polling', () => {
  const rt = createUiRuntime({ rpcs: { getAdminUiBundle: () => ({ ok: true }) } });
  let pubCalls = 0;
  rt.ctx.window.publishBoardMutation = () => { pubCalls++; };
  rt.eval('run("getAdminUiBundle")');
  assert.strictEqual(pubCalls, 0);
  rt.eval('STATE = { currentUser: "" };');
  rt.call('checkRemoteBoardRevision', true);
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'getBoardRevision').length, 0);
  rt.eval('STATE = { currentUser: "t@school.edu" };');
  rt.call('checkRemoteBoardRevision', true);
  assert.strictEqual(rt.rpcCalls.filter(c => c.fn === 'getBoardRevision').length, 1);
});

module.exports = { createUiRuntime, baseState };
