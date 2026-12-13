/**
 * Regression suite for UI Admin Schedule, Roster, Print & Import (`BUG-06, 24, 25, 26, 45, 72`).
 * Executes real extracted <script> blocks and HTML partials in Node `vm` with a lightweight DOM + RPC mock.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test, assert, ROOT } = require('../harness');
const { discoverTemplates, extractScripts } = require('../../scripts/demo/templates');

const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'col', 'meta', 'link', 'source', 'track', 'wbr']);
const VIEW_TEMPLATES = ['Header', 'Nav', 'BoardView', 'ScheduleView', 'AnalyticsView', 'LedgerView', 'PermissionsView', 'SettingsView', 'AssignModal', 'EmailModal', 'HealthModal', 'AutoScheduleModal', 'TeacherEditModal', 'ImportScheduleModal', 'ModalGeneric'];
const ADMIN_TEMPLATES = new Set(['AnalyticsView', 'LedgerView', 'PermissionsView', 'SettingsView', 'AssignModal', 'EmailModal', 'HealthModal', 'AutoScheduleModal', 'TeacherEditModal', 'ImportScheduleModal']);
const dec = s => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

function parseAttrs(str, el) {
  const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(str))) el.setAttribute(m[1].toLowerCase(), m[2] !== undefined ? dec(m[2]) : (m[3] !== undefined ? dec(m[3]) : (m[4] !== undefined ? dec(m[4]) : '')));
}
function walkEl(root, fn) { fn(root); root.children.forEach(c => walkEl(c, fn)); }
function matchSimple(el, sel) {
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
function matchSel(el, sel) {
  const tokens = sel.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length || !matchSimple(el, tokens[tokens.length - 1])) return false;
  let cur = el.parentElement;
  for (let i = tokens.length - 2; i >= 0; i--) {
    while (cur && !matchSimple(cur, tokens[i])) cur = cur.parentElement;
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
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
    dataset: new Proxy(dataset, {
      set(target, prop, val) {
        const s = String(val == null ? '' : val);
        target[prop] = s;
        attrs['data-' + String(prop).replace(/([A-Z])/g, '-$1').toLowerCase()] = s;
        return true;
      }
    }), _text: '', _value: '', _checked: false, _rawHtml: null, disabled: false, readOnly: false, hidden: false, options: [], scrollCalls: 0,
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
      if (el.tagName === 'OPTION' && !('_value' in el._attrsExplicit || el.hasAttribute('value'))) return el.textContent.trim();
      return el._value;
    },
    set value(v) {
      const s = v == null ? '' : String(v);
      el._value = (el.tagName === 'SELECT' && el.options.length) ? (el.options.some(o => o.value === s) ? s : '') : s;
    },
    _attrsExplicit: attrs,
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
    removeChild(c) { el._rawHtml = null; const i = el.children.indexOf(c); if (i !== -1) { el.children.splice(i, 1); c.parentElement = null; } return c; },
    remove() { if (el.parentElement) { el.parentElement._rawHtml = null; const i = el.parentElement.children.indexOf(el); if (i !== -1) el.parentElement.children.splice(i, 1); el.parentElement = null; } },
    click() { ownerDoc.dispatch('click', { target: el }); },
    focus() { ownerDoc.activeElement = el; },
    scrollIntoView() { el.scrollCalls++; ownerDoc.lastScrolledEl = el; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatchEvent(ev) { (listeners[ev.type || ev] || []).forEach(fn => fn(ev)); },
    contains(o) { let c = o; while (c) { if (c === el) return true; c = c.parentElement; } return false; },
    getBoundingClientRect() { return { top: 10, left: 10, right: 100, bottom: 30, width: 90, height: 20 }; },
    matches(sel) { return String(sel).split(',').some(p => matchSel(el, p)); },
    closest(sel) { let c = el; while (c) { if (c.matches(sel)) return c; c = c.parentElement; } return null; },
    querySelectorAll(sel) { const out = []; walkEl(el, n => { if (n !== el && n.matches(sel)) out.push(n); }); return out; },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; }
  };
  return el;
}

function buildAdminDom(stripAdmin) {
  const docListeners = Object.create(null);
  const doc = {
    activeElement: null, lastScrolledEl: null, visibilityState: 'visible', readyState: 'complete', title: '',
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
  const htmlChunks = VIEW_TEMPLATES.filter(t => !stripAdmin || !ADMIN_TEMPLATES.has(t)).map(t => {
    let raw = fs.readFileSync(path.join(ROOT, t + '.html'), 'utf8');
    if (stripAdmin) raw = raw.replace(/<!--\s*ADMIN_ONLY_START\s*-->[\s\S]*?<!--\s*ADMIN_ONLY_END\s*-->/g, '');
    return raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  }).join('\n');
  wrap.innerHTML = htmlChunks;
  return doc;
}

function createAdminUiRuntime(opts) {
  const o = opts || {}, doc = buildAdminDom(Boolean(o.stripAdminDom));
  const rpcCalls = [], rpcHandlers = Object.assign({}, o.rpcs || {}), winListeners = Object.create(null), store = Object.create(null);
  const blobs = [], prints = [], clipboardWrites = [], timers = [];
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
              try { const res = typeof h === 'function' ? h(...args) : h; if (st.ok) st.ok(res); }
              catch (err) { if (st.fail) st.fail(err); }
            };
          }
        });
        return proxy;
      }
    }
  };
  class FakeBlob { constructor(parts) { this.text = (parts || []).join(''); blobs.push(this.text); } }
  const clipboard = { writeText: () => {} };
  const nav = { clipboard };
  const win = {
    location: { href: '' }, innerWidth: 1280, navigator: nav,
    addEventListener(ev, fn) { (winListeners[ev] = winListeners[ev] || []).push(fn); },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    print: () => prints.push(doc.body.getAttribute('data-print-mode') || '')
  };
  const sandbox = {
    window: win, document: doc, google: googleStub, navigator: nav, Blob: FakeBlob,
    URL: { createObjectURL: () => 'blob:mock-url' },
    fetch: () => {},
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: id => { if (id > 0 && timers[id - 1]) timers[id - 1] = null; },
    setInterval: () => 1, clearInterval() {},
    CSS: { escape: s => String(s).replace(/["\\]/g, '\\$&') }
  };
  win.window = win; win.document = doc;
  const ctx = vm.createContext(sandbox, { microtaskMode: 'afterEvaluate' });
  const VmPromise = vm.runInContext('Promise', ctx);
  const wrapVmAsync = fn => (...args) => {
    try {
      const out = fn(...args);
      return (out && typeof out.then === 'function') ? new VmPromise((res, rej) => out.then(res, rej)) : VmPromise.resolve(out);
    } catch (e) { return VmPromise.reject(e); }
  };
  sandbox.fetch = wrapVmAsync(o.fetch || (() => ({ ok: false, status: 404, text: () => VmPromise.resolve('') })));
  clipboard.writeText = wrapVmAsync(o.clipboardWrite || (txt => { clipboardWrites.push(txt); }));

  const mods = discoverTemplates(ROOT, 'Index').filter(n => !/Css$/.test(n) && !VIEW_TEMPLATES.includes(n));
  mods.forEach(name => {
    extractScripts(fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8')).forEach(code => vm.runInContext(code, ctx, { filename: name + '.html' }));
  });
  Object.keys(win).forEach(k => { if (!(k in sandbox)) sandbox[k] = win[k]; });
  return {
    ctx, doc, win, VmPromise, rpcCalls, rpcHandlers, blobs, prints, clipboardWrites,
    eval: c => vm.runInContext(c, ctx),
    call: (fn, ...args) => { sandbox.__vmArgs = args; return vm.runInContext(`${fn}(...__vmArgs)`, ctx); },
    click: el => { sandbox.__vmEl = el; return vm.runInContext('document.dispatch("click", { target: __vmEl })', ctx); },
    change: el => { sandbox.__vmEl = el; return vm.runInContext('document.dispatch("change", { target: __vmEl })', ctx); },
    input: el => { sandbox.__vmEl = el; return vm.runInContext('document.dispatch("input", { target: __vmEl })', ctx); },
    flushTimers: () => { const q = timers.splice(0); q.forEach(t => { if (t && t.fn) t.fn(); }); vm.runInContext('void 0', ctx); }
  };
}

function adminState(extra) {
  return Object.assign({
    today: '2026-10-15', currentUser: 'admin@school.edu', currentUserName: 'Admin User', role: 'ADMIN', isAdmin: true, isRealAdmin: true, inRoster: true,
    permissions: ['view_board', 'claim_coverage', 'assign_coverage', 'release_any', 'cancel_need', 'report_absence', 'view_admin_analytics', 'view_activity_ledger', 'system_maintenance', 'manage_schedule', 'manage_admins', 'manage_exemptions', 'view_master_schedule'],
    dates: ['2026-10-15'], portalSettings: { schoolName: 'Oak High', maxPeriods: '9', includeHomeroom: true, emailMode: 'DRY_RUN', bellCycleMode: 'MON_FRI' },
    bellCycle: { mode: 'MON_FRI', maxPeriods: '9', includeHomeroom: true, halfDayMaxPeriod: '4' },
    bellCycleConfig: { mode: 'MON_FRI', maxPeriods: '9', includeHomeroom: true, dateOverrides: {} },
    slots: [], roster: [
      { email: 'adoe@school.edu', name: 'Alice Doe', department: 'Science', homeroom: '101', role: 'TEACHER', periods: { HR: '101', '1': 'Bio - 101', '6': 'THU: AP Bio Lab - Rm 110 / PREP' } },
      { email: 'sub.jordan@no-email.local', name: 'Jordan Sub', department: 'Substitute', homeroom: '', role: 'SUB', subSchedule: { isSub: true, daysOfWeek: ['MON', 'WED', 'FRI'], daysLabel: 'Mon, Wed, Fri', note: 'Building Sub' }, periods: { '1': 'PREP', '5': 'LUNCH' } }
    ]
  }, extra || {});
}

test('[BUG-06] saveTeacherRow sends empty exempt fields when promoting SUB to TEACHER/ADMIN', () => {
  const rt = createAdminUiRuntime();
  const st = adminState();
  rt.call('applyState', st);
  rt.eval('MASTER_SCHEDULE = { periods: ["HR","1","2","3","4","5","6","7","8","9"], departments: ["Science","Substitute"], teachers: STATE.roster };');
  rt.call('openTeacherModal', 'sub.jordan@no-email.local');
  rt.doc.getElementById('editTeacherEmail').value = 'jordan@school.edu';
  rt.doc.getElementById('editTeacherRole').value = 'TEACHER';
  rt.call('saveTeacherRow');

  const call = rt.rpcCalls.find(c => c.fn === 'saveTeacherScheduleRow');
  assert.ok(call, 'saveTeacherScheduleRow RPC called');
  assert.strictEqual(call.args[0].role, 'TEACHER');
  assert.strictEqual(call.args[0].exemptStart, '');
  assert.strictEqual(call.args[0].exemptUntil, '');
  assert.strictEqual(call.args[0].exemptReason, '');

  rt.call('openTeacherModal', 'sub.jordan@no-email.local');
  rt.doc.getElementById('editTeacherEmail').value = 'jordan.admin@school.edu';
  rt.doc.getElementById('editTeacherRole').value = 'ADMIN';
  rt.call('saveTeacherRow');
  const adminCall = rt.rpcCalls.filter(c => c.fn === 'saveTeacherScheduleRow')[1];
  assert.strictEqual(adminCall.args[0].role, 'ADMIN');
  assert.strictEqual(adminCall.args[0].exemptReason, '');
});

test('[BUG-24] syncBellCycleUi inserts Period 10..12 headers for non-admins when #schedEditTh is absent', () => {
  const rt = createAdminUiRuntime({ stripAdminDom: true });
  assert.strictEqual(rt.doc.getElementById('schedEditTh'), null, '#schedEditTh stripped for non-admin');
  const teacherSt = adminState({
    role: 'TEACHER', isAdmin: false, isRealAdmin: false,
    permissions: ['view_board', 'view_master_schedule'],
    portalSettings: { maxPeriods: '12', includeHomeroom: true },
    bellCycle: { mode: 'MON_FRI', maxPeriods: '12', includeHomeroom: true },
    bellCycleConfig: { mode: 'MON_FRI', maxPeriods: '12', includeHomeroom: true, dateOverrides: {} }
  });
  rt.ctx.applyState(teacherSt);
  rt.ctx.syncBellCycleUi();
  const th12List = rt.doc.querySelectorAll('[data-period-col="12"]');
  assert.strictEqual(th12List.length, 1, 'Period 12 header inserted once without duplicates');
  assert.ok(th12List[0].textContent === 'Period 12' && !th12List[0].classList.contains('hidden'), 'Period 12 header visible without #schedEditTh');

  const rtAdmin = createAdminUiRuntime({ stripAdminDom: false });
  rtAdmin.ctx.applyState(adminState({ portalSettings: { maxPeriods: '11', includeHomeroom: true }, bellCycleConfig: { mode: 'MON_FRI', maxPeriods: '11', includeHomeroom: true } }));
  const rowChildren = rtAdmin.doc.getElementById('schedEditTh').parentElement.children;
  assert.strictEqual(rowChildren[rowChildren.length - 1].id, 'schedEditTh', 'Admin Actions column stays last');
  assert.strictEqual(rowChildren[rowChildren.length - 2].dataset.periodCol, '11', 'Period 11 inserted before #schedEditTh');
});

test('[BUG-25] exportMasterScheduleCsv exports P1..maxPeriods and reconstructs Exempt_Start/Until/Reason columns', () => {
  const rt = createAdminUiRuntime();
  const st = adminState({
    portalSettings: { maxPeriods: '11', includeHomeroom: true },
    roster: [
      { email: 'adoe@school.edu', name: 'Alice Doe', department: 'Science', homeroom: '101', role: 'TEACHER', exemption: { state: 'ACTIVE', start: '2026-10-10', until: '2026-10-20', daysOfWeek: ['MON'], reason: 'FMLA' }, periods: { HR: '101', '1': 'Bio', '11': 'AP Bio Lab' } },
      { email: 'sub.jordan@no-email.local', name: 'Jordan Sub', department: 'Substitute', role: 'SUB', subSchedule: { isSub: true, startDate: '2026-10-01', untilDate: '2026-11-01', daysOfWeek: ['MON', 'WED'], note: 'Math Sub' }, periods: { '1': 'PREP' } }
    ]
  });
  rt.ctx.applyState(st);
  rt.ctx.exportMasterScheduleCsv();
  assert.strictEqual(rt.blobs.length, 1);
  const lines = rt.blobs[0].split('\n');
  assert.strictEqual(lines[0], 'Teacher_Email,Teacher_Name,Department,Homeroom,P1,P2,P3,P4,P5,P6,P7,P8,P9,P10,P11,Role,Exempt_Start,Exempt_Until,Exempt_Reason');
  assert.ok(lines[1].includes('"AP Bio Lab"') && lines[1].includes('"2026-10-10","2026-10-20","[DAYS:MON] FMLA"'));
  assert.ok(lines[2].includes('"2026-10-01","2026-11-01","[SUB_DAYS:MON,WED] Math Sub"'));
});

test('[BUG-26] printSubSlips blocks anonymous guests and print views resolve lab & A/B period rules', () => {
  const rtGuest = createAdminUiRuntime();
  rtGuest.ctx.applyState(adminState({
    role: 'GUEST', isAdmin: false, isRealAdmin: false, currentUser: '', inRoster: false, permissions: ['view_board'],
    slots: [{ offerId: 'O1', dateStr: '2026-10-15', period: '6', periodLabel: 'Period 6', absentTeacher: 'Alice Doe', location: 'Rm 101', isOpen: false, coveringEmail: 'rkowalski@school.edu', coveringName: 'Robert Kowalski' }]
  }));
  rtGuest.ctx.printSubSlips();
  assert.strictEqual(rtGuest.prints.length, 0, 'Anonymous guest must not print faculty sub slips');
  assert.ok(/No covered assignments/i.test(rtGuest.doc.getElementById('statusText').textContent));

  const rtAdmin = createAdminUiRuntime();
  rtAdmin.ctx.applyState(adminState({
    today: '2026-10-15',
    bellCycleConfig: { mode: 'A_B', anchorDate: '2026-10-14', anchorCycle: 'A', maxPeriods: '9', includeHomeroom: true, dateOverrides: {} },
    roster: [
      { email: 'adoe@school.edu', name: 'Alice Doe', department: 'Science', role: 'TEACHER', periods: { '6': 'PREP' } },
      { email: 'plindqvist@school.edu', name: 'Petra Lindqvist', department: 'STEM', role: 'TEACHER', periods: { '5': 'A: PREP / B: Robotics Lab - Rm 305', '6': 'PREP', '7': 'THU: AP Bio Lab - Rm 110 / PREP' } }
    ],
    slots: [{ offerId: 'O2', dateStr: '2026-10-15', period: '6', periodLabel: 'Period 6', absentTeacher: 'Alice Doe', location: 'Rm 101', isOpen: false, coveringEmail: 'plindqvist@school.edu', coveringName: 'Petra Lindqvist' }]
  }));
  rtAdmin.ctx.printSubSlips();
  assert.strictEqual(rtAdmin.prints[0], 'slips');
  const slipText = rtAdmin.doc.getElementById('slipsContainer').textContent;
  assert.ok(slipText.includes('Robotics Lab - Rm 305'), 'Prev period resolved A/B B-day rule');
  assert.ok(slipText.includes('AP Bio Lab - Rm 110'), 'Next period resolved Thursday lab rule');

  rtAdmin.ctx.printMasterSheet();
  assert.strictEqual(rtAdmin.prints[1], 'master');
  const masterText = rtAdmin.doc.getElementById('printTableBody').textContent;
  assert.ok(masterText.includes('Robotics Lab - Rm 305') && masterText.includes('AP Bio Lab - Rm 110'), 'Master sheet also resolves transitions');

  rtAdmin.ctx.printMasterSheet(true);
  assert.strictEqual(rtAdmin.prints.length, 2, 'Preview mode opens toolbar without blocking synchronous window.print()');
  assert.strictEqual(rtAdmin.doc.body.getAttribute('data-print-preview'), '1');
  rtAdmin.ctx.closePrintPreview();
  assert.strictEqual(rtAdmin.doc.body.getAttribute('data-print-preview'), null);
});

test('[BUG-45] parseClientPeriodRules and resolveClientTeacherPeriod match BellCycle.gs aliases and PREP default', () => {
  const rt = createAdminUiRuntime();
  rt.ctx.applyState(adminState({ today: '2026-10-14', bellCycleConfig: { mode: 'MON_FRI', maxPeriods: '9', includeHomeroom: true, dateOverrides: {} } }));
  const parsed = rt.ctx.parseClientPeriodRules('THU: AP Bio Lab - Rm 110');
  assert.strictEqual(parsed.fallback, 'PREP', 'Rule without explicit fallback defaults to PREP');

  const wedRes = rt.ctx.resolveClientTeacherPeriod({ periods: { '6': 'THU: AP Bio Lab - Rm 110' } }, '6', '2026-10-14');
  assert.strictEqual(wedRes.value, 'PREP', 'Wed resolves missing fallback to PREP instead of Thursday lab');

  const abMonFri = rt.ctx.resolveClientTeacherPeriod({ periods: { '6': 'A: PREP / B: Robotics Lab - Rm 305' } }, '6', '2026-10-15');
  assert.strictEqual(abMonFri.value, 'Robotics Lab - Rm 305', 'MON_FRI Tu/Th maps to B Day');

  const aliasRes = rt.ctx.resolveClientTeacherPeriod({ periods: { '3': 'MONDAY: AP Chem Lab / REST: Study Hall' } }, '3', '2026-10-14');
  assert.strictEqual(aliasRes.value, 'Study Hall', 'MONDAY & REST aliases resolve accurately');
});

test('[BUG-72] openImportScheduleModal resets merge mode and renderImportPreview shows errors & blocks 0-row apply', () => {
  const rt = createAdminUiRuntime();
  rt.ctx.applyState(adminState());
  rt.doc.getElementById('importMergeMode').value = 'REPLACE_ALL';
  rt.ctx.openImportScheduleModal();
  assert.strictEqual(rt.doc.getElementById('importMergeMode').value, 'MERGE_UPDATE', 'Merge mode reset on open');

  rt.ctx.renderImportPreview({ totalIncoming: 0, addedCount: 0, updatedCount: 0, unchangedCount: 0, existingTotal: 2, added: [], updated: [], errors: ['Row 2: <img src=x onerror=alert(1)> invalid'] });
  const applyBtn = rt.doc.getElementById('applyImportScheduleBtn');
  assert.ok(applyBtn.classList.contains('hidden') && applyBtn.disabled, 'Apply hidden & disabled when totalIncoming=0');
  assert.ok(rt.doc.getElementById('importDiffContainer').innerHTML.includes('&lt;img src=x'), 'Errors escaped against XSS');

  rt.ctx.renderImportPreview({ totalIncoming: 1, addedCount: 1, updatedCount: 0, unchangedCount: 0, existingTotal: 2, added: [{ name: 'New', email: 'new@school.edu', department: 'Math' }], updated: [], errors: ['Row 3: skipped'] });
  assert.ok(!applyBtn.classList.contains('hidden') && !applyBtn.disabled, 'Apply visible & enabled when valid rows exist');
  assert.ok(rt.doc.getElementById('importDiffContainer').textContent.includes('Row 3: skipped'));

  rt.ctx.renderImportPreview(null);
  assert.ok(applyBtn.classList.contains('hidden') && applyBtn.disabled, 'Apply hidden & disabled on null preview');
});

module.exports = { createAdminUiRuntime, adminState };
