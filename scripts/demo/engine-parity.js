/**
 * Standalone Demo — Production Parity Helpers & Extracted RPCs (`scripts/demo/engine-parity.js`)
 *
 * Houses full-parity RFC4180 schedule import/backup, BellCycle half-day & custom chip helpers,
 * domain ACL filtering, and conflict-validated auto-scheduler / roster CRUD RPCs.
 * Browser code emitted verbatim into the standalone demo <script> (template-literal escaped).
 */

const ENGINE_PARITY_JS = `    const DEMO_PERIODS = ['HR', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'];
    let demoRosterBackup = null;

    function demoGetActivePeriodKeys(optCfg) {
      const cfg = optCfg || (typeof demoBellCycleConfig !== 'undefined' ? demoBellCycleConfig : {});
      const ps = typeof demoPortalSettings !== 'undefined' ? demoPortalSettings : null;
      const maxRaw = (ps && ps.maxPeriods) || cfg.maxPeriods || '9';
      const maxP = Math.max(1, Math.min(16, parseInt(maxRaw, 10) || 9));
      const incHr = ps ? ps.includeHomeroom !== false : cfg.includeHomeroom !== false;
      const out = incHr ? ['HR'] : [];
      for (let i = 1; i <= maxP; i++) out.push(String(i));
      return out;
    }

    function demoSanitizeAllowedDomains(rawVal) {
      return String(rawVal || '').toLowerCase().split(/[\\s,;]+/)
        .map(s => String(s || '').trim().toLowerCase().replace(/^@+/, '').replace(/[^a-z0-9.-]/g, '').replace(/\\.{2,}/g, '.').replace(/^[.-]+|[.-]+$/g, ''))
        .filter(d => d && d.length >= 4 && d.includes('.') && !/^\\d+$/.test(d.replace(/\\./g, '')))
        .slice(0, 15).join(', ');
    }

    function demoIsEmailDomainAllowed(email) {
      const raw = (typeof demoPortalSettings !== 'undefined' && demoPortalSettings.allowedDomains) ? String(demoPortalSettings.allowedDomains) : '';
      const allowed = demoSanitizeAllowedDomains(raw).split(/\\s*,\\s*/).filter(Boolean);
      if (!allowed.length) return true;
      const clean = String(email || '').trim().toLowerCase();
      const atIdx = clean.lastIndexOf('@');
      if (atIdx === -1) return false;
      const domain = clean.slice(atIdx + 1);
      return allowed.some(d => domain === d || domain.endsWith('.' + d));
    }

    function demoFilterPortalSettingsForClient(raw, isAdmin) {
      if (isAdmin || !raw) return raw;
      return Object.assign({}, raw, { replyToEmail: '', fromAlias: '', allowedDomains: '' });
    }

    function demoFindCustomScheduleChip(rawVal) {
      const s = String(rawVal == null ? '' : rawVal).trim().toUpperCase();
      if (!s || typeof demoPortalSettings === 'undefined' || !Array.isArray(demoPortalSettings.scheduleChips)) return null;
      for (let i = 0; i < demoPortalSettings.scheduleChips.length; i++) {
        const ch = demoPortalSettings.scheduleChips[i];
        if (!ch || !ch.code || ch.enabled === false) continue;
        const code = String(ch.code).toUpperCase();
        const lbl = String(ch.label || '').toUpperCase();
        if (s === code || s.startsWith(code + ' ') || s.startsWith(code + '-') || (lbl && s === lbl)) return ch;
      }
      return null;
    }

    function demoEvaluateTeacherHalfDayAbsence(teacher, email, slot, sameDayOthers) {
      const isAbsentRow = s => s.absentEmail === email || (teacher && s.absentTeacher && s.absentTeacher.toLowerCase() === teacher.name.toLowerCase());
      const absentThis = isAbsentRow(slot) || (sameDayOthers || []).some(s => s.period === slot.period && isAbsentRow(s));
      if (absentThis) {
        const lbl = slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period;
        return { absent: true, message: 'Listed as absent during ' + lbl + '.', shortLabel: 'Absent This Period' };
      }
      const myAbsent = (sameDayOthers || []).filter(isAbsentRow);
      if (!myAbsent.length) return null;
      const info = demoResolveBellCycleForDate(slot.dateStr);
      const cutoff = parseInt(info.halfDayMaxPeriod, 10) || 4;
      const normP = p => { const s = String(p || '').trim().toUpperCase(); return (s === 'HR' || s === 'HOMEROOM' || s === '0') ? 'HR' : (s.match(/\\d+/) ? s.match(/\\d+/)[0] : s); };
      const isAm = p => { const n = normP(p); return n === 'HR' || (parseInt(n, 10) <= cutoff); };
      const allAm = myAbsent.every(s => isAm(s.period));
      const allPm = myAbsent.every(s => !isAm(s.period));
      if (teacher && teacher.periods && (allAm || allPm)) {
        let unpostedSame = false, unpostedOpp = false;
        const keys = (info.includeHomeroom && !(typeof demoIsPeriodDismissedOnDate === 'function' && demoIsPeriodDismissedOnDate('HR', slot.dateStr))) ? ['HR'] : [];
        for (let k = 1; k <= (parseInt(info.maxPeriods, 10) || 9); k++) keys.push(String(k));
        keys.forEach(pk => {
          if (typeof demoIsPeriodDismissedOnDate === 'function' && demoIsPeriodDismissedOnDate(pk, slot.dateStr)) return;
          const inSame = (allAm && isAm(pk)) || (allPm && !isAm(pk));
          const val = demoResolveTeacherPeriodOnDate(teacher, pk, slot.dateStr);
          if (classifyDemoSchedule(val) === 'CLASS' && !myAbsent.some(s => normP(s.period) === pk)) {
            if (inSame) unpostedSame = true; else unpostedOpp = true;
          }
        });
        if (!unpostedSame && unpostedOpp) {
          const targetAm = isAm(slot.period);
          if ((allAm && !targetAm) || (allPm && targetAm)) return null;
          const tag = allAm ? ('AM Half-Day ' + info.amRangeLabel) : ('PM Half-Day ' + info.pmRangeLabel);
          return { absent: true, message: 'Listed as absent for ' + tag + ' (' + slot.dateStr + ') — unavailable during this half-day.', shortLabel: 'Absent (' + (allAm ? 'AM' : 'PM') + ' Half-Day)' };
        }
      }
      return { absent: true, message: 'Listed as absent today (' + slot.dateStr + ') — unavailable for coverage.', shortLabel: 'Absent Today' };
    }

    function demoSupersedeQueuedEmailsDetailed(offerId) {
      if (!offerId) return { total: 0, confirmedRecipients: [] };
      let total = 0;
      const confirmedSet = new Set();
      demoEmailQueue.forEach(q => {
        if (q.offerId === offerId && q.status === 'QUEUED') {
          q.status = 'SUPERSEDED_CANCELLED';
          total++;
          if (q.type === 'CONFIRMATION' || q.type === 'CONFIRMED') {
            String(q.to || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean).forEach(e => confirmedSet.add(e));
          }
        }
      });
      demoNotifications.forEach(n => {
        if (n.offerId === offerId && String(n.status).includes('QUEUED')) n.status = 'SUPERSEDED_CANCELLED';
      });
      return { total, confirmedRecipients: Array.from(confirmedSet) };
    }

    function demoSaveRosterBackup(reason, actor) {
      if (!Array.isArray(DEMO_ROSTER) || !DEMO_ROSTER.length) return;
      demoRosterBackup = {
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        actor: String(actor || ''),
        reason: String(reason || 'Roster modification'),
        teacherCount: DEMO_ROSTER.length,
        teachers: JSON.parse(JSON.stringify(DEMO_ROSTER))
      };
    }

    function demoGetRosterBackupMeta() {
      if (!demoRosterBackup || !Array.isArray(demoRosterBackup.teachers) || !demoRosterBackup.teachers.length) return null;
      return { timestamp: demoRosterBackup.timestamp, actor: demoRosterBackup.actor, reason: demoRosterBackup.reason, teacherCount: demoRosterBackup.teacherCount };
    }

    function demoParseScheduleImport(rawText) {
      const text = String(rawText || '').replace(/^\\uFEFF/, '').trim();
      if (!text) return { teachers: [], errors: ['Paste CSV/TSV content or upload a file first.'], formatInfo: null };
      const firstLine = text.split(/\\r?\\n/)[0] || '';
      const delim = [{ d: '\\t', n: firstLine.split('\\t').length - 1 }, { d: ',', n: firstLine.split(',').length - 1 }, { d: ';', n: firstLine.split(';').length - 1 }, { d: '|', n: firstLine.split('|').length - 1 }].sort((a, b) => b.n - a.n)[0];
      const sep = delim.n > 0 ? delim.d : ',';
      const delimLabel = sep === '\\t' ? 'TSV (Tab-Separated)' : (sep === ';' ? 'Semicolon CSV' : (sep === '|' ? 'Pipe-Delimited' : 'CSV (Comma-Separated)'));

      const rows = [];
      let row = [], cur = '', inQ = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"') {
          if (inQ && text[i + 1] === '"') { cur += '"'; i++; } else inQ = !inQ;
        } else if (ch === sep && !inQ) {
          row.push(cur.trim()); cur = '';
        } else if ((ch === '\\n' || ch === '\\r') && !inQ) {
          if (ch === '\\r' && text[i + 1] === '\\n') i++;
          row.push(cur.trim()); cur = '';
          if (row.some(Boolean)) rows.push(row);
          row = [];
        } else cur += ch;
      }
      if (inQ) return { teachers: [], errors: ['Unclosed quote (") detected in CSV/TSV import.'], formatInfo: { delimiter: sep, delimiterLabel: delimLabel, hasHeader: false } };
      row.push(cur.trim());
      if (row.some(Boolean)) rows.push(row);

      const emailRe = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
      const normHdr = s => String(s || '').replace(/^\\uFEFF/, '').trim().toLowerCase().replace(/[\\s\\-./]+/g, '_');
      const eAliases = ['teacher_email', 'email', 'e_mail', 'staff_email', 'user_email', 'work_email', 'email_address', 'faculty_email'];
      const nAliases = ['teacher_name', 'name', 'full_name', 'teacher', 'staff_name', 'faculty_name', 'instructor', 'employee_name'];
      const fAliases = ['first_name', 'firstname', 'first', 'given_name'], lAliases = ['last_name', 'lastname', 'last', 'surname', 'family_name'];
      const dAliases = ['department', 'dept', 'subject', 'subject_area', 'division', 'team', 'faculty_department'];
      const hAliases = ['homeroom', 'hr', 'advisory', 'home_room', 'p0', 'period_0', 'per_0'];
      const rAliases = ['role', 'portal_role', 'user_role', 'access', 'is_admin', 'admin'];

      let hMap = null;
      if (rows.length && !rows[0].some(c => emailRe.test(String(c || '').trim()))) {
        const nh = rows[0].map(normHdr);
        if (nh.some(h => eAliases.includes(h) || nAliases.includes(h) || fAliases.includes(h) || dAliases.includes(h))) {
          const find = list => nh.findIndex(h => list.includes(h));
          const pMap = {};
          for (let p = 1; p <= 16; p++) {
            const k = String(p);
            const idx = find(['p' + k, 'period_' + k, 'per_' + k, 'pd_' + k, 'block_' + k]);
            if (idx !== -1) pMap[k] = idx;
            else { const bIdx = find([k]); if (bIdx !== -1) pMap[k] = bIdx; }
          }
          hMap = {
            email: find(eAliases), name: find(nAliases), firstName: find(fAliases), lastName: find(lAliases),
            department: find(dAliases), homeroom: find(hAliases), periods: pMap, role: find(rAliases),
            exemptStart: find(['exempt_start', 'exemption_start']),
            exemptUntil: find(['exempt_until', 'exempt_end', 'exemption_until', 'exemption_end']),
            exemptReason: find(['exempt_reason', 'exemption_reason'])
          };
        }
      }

      const normCell = (v, isHr) => {
        const c = String(v || '').trim();
        if (!c) return '';
        const u = c.toUpperCase().replace(/\\s+/g, ' ').trim();
        if (isHr) return ['-', '—', 'NONE', 'N/A', 'FREE'].includes(u) ? '' : c;
        if (['PREP', 'PREP PERIOD', 'PLANNING', 'PLANNING PERIOD', 'PLAN', 'PLAN PERIOD', 'CONFERENCE', 'CONFERENCE PERIOD', 'FREE', 'FREE PERIOD', 'OPEN', 'UNASSIGNED', '-', '—', 'N/A'].includes(u)) return 'PREP';
        if (['LUNCH', 'LUNCH PERIOD', 'STAFF LUNCH', 'FACULTY LUNCH', 'TEACHER LUNCH'].includes(u)) return 'LUNCH';
        if (['DUTY_CAF', 'CAFETERIA DUTY', 'CAFE DUTY', 'CAF DUTY', 'LUNCH DUTY', 'CAFETERIA'].includes(u)) return 'DUTY_CAF';
        if (['DUTY_HALL', 'HALL DUTY', 'HALLWAY DUTY', 'BATHROOM DUTY', 'RESTROOM DUTY', 'CORRIDOR DUTY'].includes(u)) return 'DUTY_HALL';
        if (['DUTY_OFFICE', 'OFFICE DUTY', 'MAIN OFFICE DUTY', 'FRONT DESK DUTY', 'ATTENDANCE DUTY', 'ADMIN DUTY'].includes(u)) return 'DUTY_OFFICE';
        return c;
      };
      const normName = (raw, f, l, em) => {
        if (String(f || '').trim() || String(l || '').trim()) return (String(f || '').trim() + ' ' + String(l || '').trim()).trim();
        let full = String(raw || '').trim();
        if (full.includes(',')) { const pts = full.split(',').map(s => s.trim()).filter(Boolean); if (pts.length === 2) full = pts[1] + ' ' + pts[0]; }
        return full || (em ? em.split('@')[0] : '');
      };

      const teachers = [], errors = [], seen = {};
      const start = hMap ? 1 : 0;
      for (let r = start; r < rows.length; r++) {
        const cols = rows[r];
        if (!cols || cols.every(c => !c)) continue;
        let email = '', name = '', department = 'General', homeroom = '', rawRole = '', _hasRoleCol = false, _hasExemptionCols = false;
        let exemptStart = '', exemptUntil = '', exemptReason = '';
        const periods = { HR: '' }, _mappedPeriods = ['HR'];
        if (hMap) {
          const eIdx = hMap.email !== -1 ? hMap.email : 0;
          email = String(cols[eIdx] || '').trim().toLowerCase();
          const mappedSet = new Set([eIdx, hMap.department, hMap.homeroom, hMap.role, ...Object.values(hMap.periods)].filter(x => x !== -1));
          const fallbackName = (!mappedSet.has(1) && cols[1]) ? cols[1] : '';
          name = normName(hMap.name !== -1 ? cols[hMap.name] : fallbackName, hMap.firstName !== -1 ? cols[hMap.firstName] : '', hMap.lastName !== -1 ? cols[hMap.lastName] : '', email);
          department = (hMap.department !== -1 ? String(cols[hMap.department] || '').trim() : '') || 'General';
          homeroom = normCell(hMap.homeroom !== -1 ? cols[hMap.homeroom] : '', true);
          periods.HR = homeroom;
          for (let p = 1; p <= 16; p++) {
            const pk = String(p), pIdx = hMap.periods[pk] !== undefined ? hMap.periods[pk] : -1;
            if (pIdx !== -1) { periods[pk] = normCell(cols[pIdx], false); _mappedPeriods.push(pk); }
            else if (p <= 9) periods[pk] = '';
          }
          _hasRoleCol = hMap.role !== -1;
          rawRole = _hasRoleCol ? String(cols[hMap.role] || '').trim().toUpperCase() : '';
          if (hMap.exemptStart !== -1 || hMap.exemptUntil !== -1 || hMap.exemptReason !== -1) {
            _hasExemptionCols = true;
            exemptStart = hMap.exemptStart !== -1 ? String(cols[hMap.exemptStart] || '').trim() : '';
            exemptUntil = hMap.exemptUntil !== -1 ? String(cols[hMap.exemptUntil] || '').trim() : '';
            exemptReason = hMap.exemptReason !== -1 ? String(cols[hMap.exemptReason] || '').trim() : '';
          }
          if (!email || !emailRe.test(email)) { errors.push('Row ' + (r + 1) + ': Invalid or missing email "' + (cols[eIdx] || '') + '".'); continue; }
        } else {
          let eIdx = 0, nIdx = 1;
          if (!emailRe.test(String(cols[0] || '').trim()) && emailRe.test(String(cols[1] || '').trim())) { eIdx = 1; nIdx = 0; }
          email = String(cols[eIdx] || '').trim().toLowerCase();
          name = normName(cols[nIdx], '', '', email);
          department = String(cols[2] || '').trim() || 'General';
          homeroom = normCell(cols[3], true); periods.HR = homeroom;
          for (let p = 1; p <= 9; p++) { periods[String(p)] = normCell(cols[3 + p], false); _mappedPeriods.push(String(p)); }
          _hasRoleCol = cols.length > 13;
          rawRole = _hasRoleCol ? String(cols[13] || '').trim().toUpperCase() : '';
          if (cols.length > 14) { _hasExemptionCols = true; exemptStart = String(cols[14] || '').trim(); exemptUntil = String(cols[15] || '').trim(); exemptReason = String(cols[16] || '').trim(); }
          if (cols.length > 17) for (let p = 10; p <= 16 && (7 + p) < cols.length; p++) { periods[String(p)] = normCell(cols[7 + p], false); _mappedPeriods.push(String(p)); }
          if (!email || !emailRe.test(email)) { errors.push('Row ' + (r + 1) + ': Invalid or missing email "' + (cols[eIdx] || '') + '".'); continue; }
        }
        if (seen[email]) { errors.push('Row ' + (r + 1) + ': Duplicate email "' + email + '" in import.'); continue; }
        seen[email] = true;
        const isAdm = ['ADMIN', 'TRUE', 'YES', '1', 'COORDINATOR'].includes(rawRole);
        const role = isAdm ? 'ADMIN' : (rawRole === 'SUB' || rawRole === 'SUBSTITUTE' ? 'SUB' : 'TEACHER');
        teachers.push({ email, name, department, homeroom, role, periods, exemptStart, exemptUntil, exemptReason, _hasRoleCol, _hasExemptionCols, _mappedPeriods });
      }
      return { teachers, errors, formatInfo: { delimiter: sep, delimiterLabel: delimLabel, hasHeader: !!hMap, hasHeaderRow: !!hMap } };
    }

    function demoParseScheduleCsv(rawInput) { return demoParseScheduleImport(rawInput).teachers; }

    DEMO_EXTRA_RPC.saveTeacherScheduleRow = function(ctx, tObj) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      let email = String(tObj.email || '').trim().toLowerCase();
      const prevEmail = String(tObj.previousEmail || '').trim().toLowerCase();
      const rUp = String(tObj.role || '').toUpperCase();
      if (rUp === 'SUB' && (!email || !email.includes('@'))) {
        const slug = String(tObj.name || 'sub').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\\.+|\\.+$/g, '') || 'sub';
        email = 'sub.' + slug + '@no-email.local';
      }
      if (!email || !email.includes('@')) throw new Error('Please provide a valid school email address.');
      let existingIdx = DEMO_ROSTER.findIndex(r => r.email.toLowerCase() === email);
      if (existingIdx === -1 && prevEmail && /@no-email\\.local$/i.test(prevEmail)) {
        existingIdx = DEMO_ROSTER.findIndex(r => r.email.toLowerCase() === prevEmail);
      } else if (existingIdx !== -1 && prevEmail && prevEmail !== email && /@no-email\\.local$/i.test(prevEmail)) {
        throw new Error('A roster entry already exists for ' + email);
      }
      const existing = existingIdx !== -1 ? DEMO_ROSTER[existingIdx] : null;
      const oldRole = existing ? (existing.role || 'TEACHER') : 'TEACHER';
      const role = tObj.role !== undefined ? (['ADMIN', 'SUB'].includes(rUp) ? rUp : 'TEACHER') : oldRole;
      if (oldRole === 'ADMIN' && role !== 'ADMIN') {
        if (email === ctx.realUser || email === 'owner@school.edu') throw new Error('Cannot remove your own or owner admin access.');
        demoAdmins.delete(email);
      } else if (role === 'ADMIN') {
        demoAdmins.add(email);
      }
      const hr = tObj.homeroom !== undefined ? String(tObj.homeroom || '') : ((tObj.periods && tObj.periods.HR !== undefined) ? String(tObj.periods.HR || '') : (existing ? existing.homeroom : ''));
      const periods = { HR: hr };
      for (let i = 1; i <= 16; i++) {
        const k = String(i);
        if (tObj.periods && Object.prototype.hasOwnProperty.call(tObj.periods, k)) periods[k] = String(tObj.periods[k] || '').trim();
        else if (existing && existing.periods && existing.periods[k] !== undefined) periods[k] = existing.periods[k];
        else if (i <= 9) periods[k] = '';
      }
      let exemptStart = tObj.exemptStart !== undefined ? String(tObj.exemptStart || '') : (existing ? (existing.exemptStart || '') : '');
      let exemptUntil = tObj.exemptUntil !== undefined ? String(tObj.exemptUntil || '') : (existing ? (existing.exemptUntil || '') : '');
      let exemptReason = tObj.exemptReason !== undefined ? String(tObj.exemptReason || '') : (existing ? (existing.exemptReason || '') : '');
      let exemptDays = Array.isArray(tObj.exemptDays) ? tObj.exemptDays.slice() : (existing && Array.isArray(existing.exemptDays) ? existing.exemptDays.slice() : []);
      if (oldRole === 'SUB' && role !== 'SUB') {
        if (/^\\[SUB_DAYS:/i.test(exemptReason)) { exemptStart = ''; exemptUntil = ''; exemptReason = ''; exemptDays = []; }
      }
      if (role === 'SUB' && (tObj.subDays !== undefined || tObj.subStart !== undefined || tObj.subUntil !== undefined || tObj.subNote !== undefined)) {
        exemptStart = tObj.subStart !== undefined ? String(tObj.subStart || '') : '';
        exemptUntil = tObj.subUntil !== undefined ? String(tObj.subUntil || '') : '';
        const days = (Array.isArray(tObj.subDays) && tObj.subDays.length ? tObj.subDays : ['MON', 'TUE', 'WED', 'THU', 'FRI']).join(',');
        exemptReason = '[SUB_DAYS:' + days + '] ' + (tObj.subNote || 'Visiting Substitute');
      }
      if (prevEmail && prevEmail !== email && /@no-email\\.local$/i.test(prevEmail) && !tObj.forceActiveDay) {
        const hasPrevActive = (ctx.slots || []).some(s => s.dateStr >= ctx.today && (s.coveringEmail === prevEmail || (existing && s.absentTeacher.toLowerCase() === existing.name.toLowerCase())));
        if (hasPrevActive) throw new Error('Safety Block: ' + prevEmail + ' has active today/future slots. Release or pass forceActiveDay before replacing email.');
      }
      const rowData = { email, name: tObj.name || (existing ? existing.name : email.split('@')[0]), department: tObj.department || (existing ? existing.department : 'General'), homeroom: hr, role, periods, exemptStart, exemptUntil, exemptDays, exemptReason };
      rowData.subSchedule = role === 'SUB' && typeof demoParseSubAvailability === 'function' ? demoParseSubAvailability(rowData, ctx.today) : null;
      rowData.exemption = typeof demoBuildExemption === 'function' ? demoBuildExemption(rowData, ctx.today) : null;
      if (existingIdx !== -1) DEMO_ROSTER[existingIdx] = rowData; else DEMO_ROSTER.push(rowData);
      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'ROSTER_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: rowData.name, period: 'ROSTER', location: \`\${existingIdx !== -1 ? 'Updated' : 'Added'} schedule (\${rowData.department})\`, action: 'ROSTER_EDIT', actorEmail: ctx.realUser, actorName: 'Admin' });
      window.syncDemoUserSelect(DEMO_ROSTER);
      return { ok: true, status: existingIdx !== -1 ? 'UPDATED' : 'ADDED', message: \`\${existingIdx !== -1 ? 'Updated' : 'Added'} schedule for \${rowData.name} (\${email}).\`, scheduleData: demoBuildScheduleResponse() };
    };

    DEMO_EXTRA_RPC.deleteTeacherScheduleRow = function(ctx, email, options) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      const clean = String(email || '').trim().toLowerCase();
      const removed = DEMO_ROSTER.find(r => r.email.toLowerCase() === clean);
      if (!removed) throw new Error('Teacher not found in Master_Schedule: ' + clean);
      const hasActive = (ctx.slots || []).some(s => s.dateStr === ctx.today && (s.coveringEmail === clean || s.absentTeacher.toLowerCase() === removed.name.toLowerCase()));
      if (hasActive && !(options && options.forceActiveDay === true)) throw new Error('Safety Block: ' + removed.name + ' has active slots today (' + ctx.today + ').');
      demoSaveRosterBackup('Before deleting ' + removed.name, ctx.realUser);
      DEMO_ROSTER = DEMO_ROSTER.filter(r => r.email.toLowerCase() !== clean);
      demoAdmins.delete(clean);
      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'ROSTER_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: removed.name, period: 'ROSTER', location: \`Removed \${clean} from Master_Schedule\`, action: 'ROSTER_DELETE', actorEmail: ctx.realUser, actorName: 'Admin' });
      window.syncDemoUserSelect(DEMO_ROSTER);
      return { ok: true, status: 'DELETED', message: \`Removed \${clean} from Master_Schedule (backup snapshot saved).\`, scheduleData: demoBuildScheduleResponse() };
    };

    DEMO_EXTRA_RPC.previewScheduleImport = function(ctx, rawInput) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      const parsed = typeof rawInput === 'string' ? demoParseScheduleImport(rawInput) : { teachers: Array.isArray(rawInput) ? rawInput : [], errors: [], formatInfo: null };
      const added = [], updated = [], unchanged = [], seen = new Set();
      parsed.teachers.forEach(inc => {
        seen.add(inc.email.toLowerCase());
        const cur = ctx.roster.byEmail[inc.email];
        if (!cur) { added.push(inc); return; }
        const diffs = [];
        if (cur.name !== inc.name) diffs.push({ field: 'Name', before: cur.name, after: inc.name });
        if (cur.department !== inc.department) diffs.push({ field: 'Department', before: cur.department, after: inc.department });
        if ((cur.homeroom || '') !== (inc.homeroom || '')) diffs.push({ field: 'Homeroom', before: cur.homeroom || '', after: inc.homeroom || '' });
        for (let i = 1; i <= 16; i++) {
          const pk = String(i);
          if ((inc._mappedPeriods && inc._mappedPeriods.includes(pk)) && (cur.periods[pk] || '') !== (inc.periods[pk] || '')) diffs.push({ field: 'P' + pk, before: cur.periods[pk] || '', after: inc.periods[pk] || '' });
        }
        if (inc._hasRoleCol && (cur.role || 'TEACHER') !== (inc.role || 'TEACHER')) diffs.push({ field: 'Role', before: cur.role || 'TEACHER', after: inc.role || 'TEACHER' });
        if (diffs.length) updated.push({ email: inc.email, name: inc.name, department: inc.department, diffs, changes: diffs, incoming: inc });
        else unchanged.push({ email: inc.email, name: inc.name, department: inc.department });
      });
      const removedIfReplace = DEMO_ROSTER.filter(t => !seen.has(t.email.toLowerCase())).map(t => ({ email: t.email, name: t.name, department: t.department }));
      return {
        ok: parsed.errors.length === 0 || parsed.teachers.length > 0, formatInfo: parsed.formatInfo,
        totalIncoming: parsed.teachers.length, existingTotal: DEMO_ROSTER.length,
        addedCount: added.length, updatedCount: updated.length, unchangedCount: unchanged.length,
        removedIfReplaceCount: removedIfReplace.length, removedIfReplace, added, updated, unchanged,
        errors: parsed.errors, diffs: { add: added, update: updated, unchanged, errors: parsed.errors }, parsedTeachers: parsed.teachers
      };
    };

    DEMO_EXTRA_RPC.applyScheduleImport = function(ctx, rawInput, mode, options) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      const mergeMode = String(mode || 'MERGE_UPDATE').toUpperCase();
      const prev = DEMO_EXTRA_RPC.previewScheduleImport(ctx, rawInput);
      if (!prev.parsedTeachers || !prev.parsedTeachers.length) throw new Error('No valid teacher rows to import.');
      const mergeInc = (inc, cur) => {
        const out = JSON.parse(JSON.stringify(inc));
        const oldRole = cur ? (cur.role || 'TEACHER') : 'TEACHER';
        if (!inc._hasRoleCol && cur) out.role = oldRole;
        if (cur && !inc._hasExemptionCols) { out.exemptStart = cur.exemptStart || ''; out.exemptUntil = cur.exemptUntil || ''; out.exemptReason = cur.exemptReason || ''; out.exemptDays = cur.exemptDays || []; }
        if (cur) for (let p = 10; p <= 16; p++) { const pk = String(p); if (!(inc._mappedPeriods && inc._mappedPeriods.includes(pk)) && cur.periods && cur.periods[pk] !== undefined) out.periods[pk] = cur.periods[pk]; }
        if (oldRole === 'ADMIN' && out.role !== 'ADMIN') demoAdmins.delete(out.email); else if (out.role === 'ADMIN') demoAdmins.add(out.email);
        delete out._hasRoleCol; delete out._hasExemptionCols; delete out._mappedPeriods;
        return out;
      };
      let addedCount = 0, updatedCount = 0, skippedCount = 0;
      if (mergeMode === 'REPLACE_ALL') {
        const activeRem = (prev.removedIfReplace || []).filter(rem => (ctx.slots || []).some(s => s.dateStr === ctx.today && (s.coveringEmail === rem.email || s.absentTeacher.toLowerCase() === rem.name.toLowerCase())));
        if (activeRem.length && !(options && options.confirmReplaceAll === true)) throw new Error('Safety Block: REPLACE_ALL would remove ' + activeRem.map(t => t.name).join(', ') + ' who have active slots today.');
        demoSaveRosterBackup('Before REPLACE_ALL import', ctx.realUser);
        DEMO_ROSTER = prev.parsedTeachers.map(inc => mergeInc(inc, ctx.roster.byEmail[inc.email]));
        addedCount = prev.addedCount; updatedCount = prev.updatedCount;
      } else {
        demoSaveRosterBackup('Before ' + mergeMode + ' import', ctx.realUser);
        prev.parsedTeachers.forEach(inc => {
          const idx = DEMO_ROSTER.findIndex(r => r.email.toLowerCase() === inc.email);
          if (idx !== -1) {
            if (mergeMode === 'ADD_ONLY') skippedCount++;
            else { DEMO_ROSTER[idx] = mergeInc(inc, DEMO_ROSTER[idx]); updatedCount++; }
          } else { DEMO_ROSTER.push(mergeInc(inc, null)); addedCount++; }
        });
      }
      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'IMPORT_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: 'Master Schedule Import (' + mergeMode + ')', period: 'ROSTER', location: \`\${addedCount} added, \${updatedCount} updated, \${skippedCount} skipped\`, action: 'ROSTER_IMPORT', actorEmail: ctx.realUser, actorName: 'Admin' });
      window.syncDemoUserSelect(DEMO_ROSTER);
      return { ok: true, mode: mergeMode, addedCount, updatedCount, skippedCount, errors: prev.errors, message: \`Import complete (\${mergeMode}): \${addedCount} added, \${updatedCount} updated, \${skippedCount} skipped.\`, scheduleData: demoBuildScheduleResponse() };
    };

    DEMO_EXTRA_RPC.restoreRosterBackup = function(ctx) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      if (!demoRosterBackup || !Array.isArray(demoRosterBackup.teachers) || !demoRosterBackup.teachers.length) throw new Error('No Master_Schedule backup snapshot is available to restore.');
      DEMO_ROSTER = JSON.parse(JSON.stringify(demoRosterBackup.teachers));
      demoAdmins = new Set(['admin@school.edu', 'owner@school.edu']);
      DEMO_ROSTER.forEach(t => { if (t.role === 'ADMIN') demoAdmins.add(t.email.toLowerCase()); });
      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'RESTORE_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: 'Master_Schedule', period: 'ROSTER', location: 'Restored ' + DEMO_ROSTER.length + ' teachers from backup', action: 'ROSTER_RESTORE', actorEmail: ctx.realUser, actorName: 'Admin' });
      window.syncDemoUserSelect(DEMO_ROSTER);
      return { ok: true, restoredCount: DEMO_ROSTER.length, message: 'Restored ' + DEMO_ROSTER.length + ' teachers from automatic backup.', scheduleData: demoBuildScheduleResponse() };
    };

    DEMO_EXTRA_RPC.getAdminUiBundle = function(ctx) {
      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
      return { ok: true, adminHtml: '' };
    };

    let demoGoogleSigningKeys = { configured: false, count: 0, kids: [], syncedAt: 0, syncedAtFormatted: '', syncedBy: '' };
    DEMO_EXTRA_RPC.syncGoogleSigningKeys = function(ctx, jwks) {
      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
      const parsed = typeof jwks === 'string' ? JSON.parse(jwks) : jwks;
      const keys = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.keys) ? parsed.keys : []);
      if (!keys.length) throw new Error('JWKS must include at least one RSA public key.');
      const now = Date.now(), fmt = new Date(now).toLocaleTimeString(), kids = keys.map(k => k && k.kid).filter(Boolean);
      demoGoogleSigningKeys = { configured: true, count: keys.length, kids, syncedAt: now, syncedAtFormatted: fmt, syncedBy: ctx.realUser || 'admin@school.edu' };
      return { ok: true, count: keys.length, kids, syncedAt: now, syncedAtFormatted: fmt, message: 'Synced ' + keys.length + ' Google RSA public signing key(s).' };
    };

    DEMO_EXTRA_RPC.verifyGoogleIdToken = function(ctx, idToken) {
      const mode = (typeof demoPortalSettings !== 'undefined' && demoPortalSettings.externalSignInMode) || 'DISABLED';
      if (mode === 'DISABLED') throw new Error('External / guest sign-in is disabled in Portal Settings.');
      const parts = String(idToken || '').trim().split('.');
      if (parts.length !== 3 || parts[2].length < 32) throw new Error('Invalid Google ID token format.');
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64.length % 4 ? b64 + '='.repeat(4 - (b64.length % 4)) : b64;
      const p = JSON.parse(atob(padded));
      const email = String(p && p.email || '').trim().toLowerCase();
      const inRoster = Boolean(ctx.roster && ctx.roster.byEmail && ctx.roster.byEmail[email]);
      if (!email || (!demoIsEmailDomainAllowed(email) && !demoIsAdminEmail(email) && !inRoster)) throw new Error('Access denied by domain ACL.');
      if (mode === 'ROSTER_ONLY' && !inRoster && !demoIsAdminEmail(email)) throw new Error('Sign-in restricted to Master_Schedule roster.');
      demoUser = email; demoLinkedSession = true;
      window.syncDemoUserSelect(DEMO_ROSTER);
      return { ok: true, status: 'SIGNED_IN', email, isAdmin: demoIsAdminEmail(email), data: buildDemoDashboard(demoGetContext()) };
    };`;

module.exports = { ENGINE_PARITY_JS };
