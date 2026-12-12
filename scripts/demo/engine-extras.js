/**
 * Standalone Demo — Exemptions, Staff Access, Settings, Delayed Email Queue & Swap RPCs (`scripts/demo/engine-extras.js`)
 *
 * Browser code emitted verbatim into the standalone demo <script> (template-literal escaped: \` and \${ are literal).
 */

const ENGINE_EXTRAS_JS = `    let demoPortalSettings = {
      emailMode: 'DRY_RUN',
      emailDelayMinutes: 3,
      senderDisplayName: 'School Coverage Portal',
      schoolName: '',
      halfDayMaxPeriod: '4',
      halfDayDismissalMode: 'DISMISS_PM',
      subMaxClasses: '7',
      maxPeriods: '9',
      includeHomeroom: true,
      bellCycleMode: 'MON_FRI',
      bellAnchorDate: typeof getTodayStr === 'function' ? getTodayStr() : new Date().toISOString().split('T')[0],
      bellAnchorCycle: 'A',
      replyToEmail: 'coverage-office@school.edu',
      fromAlias: '',
      allowedDomains: '',
      allowGuestBoardView: false,
      externalSignInMode: 'DISABLED',
      googleClientId: '',
      notifyOnClaim: true,
      notifyOnAssign: true,
      notifyOnReleaseRequest: true,
      notifyOnReleaseDecision: true,
      weekendWarningEnabled: true,
      colorPalettePreset: 'default',
      showLunchWarningChip: true,
      show2ClassesChip: true,
      show3ClassesChip: true,
      chipCustomizations: {},
      scheduleChips: [],
      disabledChips: []
    };
    let demoEmailQueue = [];

    function demoIsPeriodDismissedOnDate(period, dateStr) {
      const p = String(period == null ? '' : period).trim().toUpperCase();
      const info = typeof demoResolveBellCycleForDate === 'function' ? demoResolveBellCycleForDate(dateStr) : null;
      if (p === 'HR') return !!(info && !info.includeHomeroom);
      const pNum = parseInt(p, 10);
      if (isNaN(pNum)) return false;
      if (info && pNum > (parseInt(info.maxPeriods, 10) || 9)) return true;
      if (!info || !info.isHalfDay || info.halfDayDismissalMode === 'SHORTENED_ALL') return false;
      return pNum > (parseInt(info.halfDayMaxPeriod, 10) || 4);
    }

    if (typeof classifyDemoSchedule === 'function') {
      const _origClassifyDemoSchedule = classifyDemoSchedule;
      classifyDemoSchedule = function(raw) {
        const s = String(raw || '').trim().toUpperCase();
        if (!s) return 'FREE';
        if (demoPortalSettings && Array.isArray(demoPortalSettings.scheduleChips) && demoPortalSettings.scheduleChips.length) {
          for (let i = 0; i < demoPortalSettings.scheduleChips.length; i++) {
            const ch = demoPortalSettings.scheduleChips[i];
            if (!ch || !ch.code) continue;
            const code = String(ch.code).toUpperCase();
            const lbl = String(ch.label || '').toUpperCase();
            if (s === code || s.startsWith(code + ' ') || s.startsWith(code + '-') || (lbl && s === lbl)) {
              return ch.enabled === false ? 'CLASS' : (ch.behavior || 'PREP');
            }
          }
        }
        return _origClassifyDemoSchedule(raw);
      };
    }

    function demoIsWeekend(dateStr) {
      if (!dateStr) return false;
      const d = new Date(dateStr + 'T12:00:00Z');
      if (isNaN(d.getTime())) return false;
      const day = d.getUTCDay();
      return day === 0 || day === 6;
    }

    const DEMO_WEEKDAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    const DEMO_WEEKDAY_NAMES = { SUN: 'Sundays', MON: 'Mondays', TUE: 'Tuesdays', WED: 'Wednesdays', THU: 'Thursdays', FRI: 'Fridays', SAT: 'Saturdays' };
    const DEMO_WEEKDAY_SHORT = { SUN: 'Sun', MON: 'Mon', TUE: 'Tue', WED: 'Wed', THU: 'Thu', FRI: 'Fri', SAT: 'Sat' };

    function demoParseSubAvailability(t, refDateStr) {
      if (!t || (String(t.role || '').toUpperCase() !== 'SUB' && !/^\\[SUB_DAYS:/i.test(String(t.exemptReason || '')))) return null;
      const m = String(t.exemptReason || '').match(/^\\[SUB_DAYS:([A-Z0-9,\\s]*)\\]\\s*(.*)$/i);
      let daysOfWeek = m && m[1] ? m[1].split(',').map(s => s.trim().toUpperCase()).filter(Boolean) : [];
      if (!daysOfWeek.length) daysOfWeek = ['MON', 'TUE', 'WED', 'THU', 'FRI'];
      const note = m && m[2] ? m[2].trim() : String(t.exemptReason || '').trim();
      const startDate = t.exemptStart || '';
      const untilDate = t.exemptUntil || '';
      const ref = refDateStr || getTodayStr();
      const refDayCode = DEMO_WEEKDAY_CODES[new Date(ref + 'T12:00:00Z').getUTCDay()] || '';
      const inDateWindow = (!startDate || ref >= startDate) && (!untilDate || ref <= untilDate);
      const matchesWeekday = daysOfWeek.includes(refDayCode);
      const availableOnDate = inDateWindow && matchesWeekday;
      const daysLabel = (daysOfWeek.length === 5 && ['MON', 'TUE', 'WED', 'THU', 'FRI'].every(d => daysOfWeek.includes(d)))
        ? 'Mon–Fri'
        : daysOfWeek.map(d => DEMO_WEEKDAY_SHORT[d] || d).join(', ');
      return { isSub: true, daysOfWeek, daysLabel, startDate, untilDate, note, availableOnDate };
    }

    function demoBuildExemption(t, refDateStr) {
      const subAvail = demoParseSubAvailability(t, refDateStr);
      if (subAvail) {
        if (subAvail.availableOnDate) return null;
        return {
          email: t.email,
          name: t.name,
          start: subAvail.startDate || (refDateStr || getTodayStr()),
          until: subAvail.untilDate || '',
          indefinite: !subAvail.untilDate,
          daysOfWeek: subAvail.daysOfWeek,
          daysLabel: 'In: ' + subAvail.daysLabel,
          isRecurring: true,
          isSubOffDay: true,
          activeOnDate: true,
          reason: 'Substitute scheduled in building on ' + subAvail.daysLabel + (subAvail.note ? ' (' + subAvail.note + ')' : ''),
          state: 'ACTIVE',
          label: 'Sub Not In Building (In: ' + subAvail.daysLabel + ')'
        };
      }
      if (!t || (!t.exemptStart && !t.exemptUntil && !t.exemptReason)) return null;
      const ref = refDateStr || getTodayStr();
      const start = t.exemptStart || ref;
      const until = t.exemptUntil || '';
      const indefinite = !until;
      let state = 'ACTIVE';
      if (start > ref) state = 'UPCOMING';
      else if (until && until < ref) state = 'EXPIRED';
      let rawReason = String(t.exemptReason || 'Administrative exemption');
      let daysOfWeek = Array.isArray(t.exemptDays) ? t.exemptDays.slice() : [];
      const m = rawReason.match(/^\\[DAYS:([A-Z,\\s]+)\\]\\s*(.*)$/i);
      if (m) {
        if (!daysOfWeek.length) daysOfWeek = m[1].split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
        rawReason = m[2] || rawReason;
      }
      const refDayCode = DEMO_WEEKDAY_CODES[new Date(ref + 'T12:00:00Z').getUTCDay()] || '';
      const matchesWeekday = daysOfWeek.length === 0 || daysOfWeek.includes(refDayCode);
      const activeOnDate = state === 'ACTIVE' && matchesWeekday;
      const daysLabel = !daysOfWeek.length ? '' : (daysOfWeek.length === 1 ? \`\${DEMO_WEEKDAY_NAMES[daysOfWeek[0]] || daysOfWeek[0]} only\` : \`\${daysOfWeek.map(d => DEMO_WEEKDAY_SHORT[d] || d).join(', ')} only\`);
      const baseLabel = indefinite ? \`Indefinite (since \${start})\` : \`\${start} → \${until}\`;
      const label = daysLabel ? \`\${baseLabel} (\${daysLabel})\` : baseLabel;
      return { email: t.email, name: t.name, start, until, indefinite, daysOfWeek, daysLabel, isRecurring: daysOfWeek.length > 0, activeOnDate, reason: rawReason, state, label };
    }

    function demoGetTransitionPeriods(teacher, period, dateStrOpt) {
      const pOrder = typeof demoGetActivePeriodKeys === 'function' ? demoGetActivePeriodKeys() : ['HR', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
      const idx = pOrder.indexOf(String(period));
      const makeInfo = (pk) => {
        if (!pk || !teacher) return null;
        if (typeof demoAdjacentPeriodInfo === 'function') return demoAdjacentPeriodInfo(teacher, pk, dateStrOpt);
        const val = typeof demoResolveTeacherPeriodOnDate === 'function' ? demoResolveTeacherPeriodOnDate(teacher, pk, dateStrOpt) : ((teacher.periods && teacher.periods[pk]) || '');
        return { period: pk, label: pk === 'HR' ? 'Homeroom' : 'P' + pk, value: val || 'FREE', kind: classifyDemoSchedule(val) };
      };
      return {
        prevPeriodRoom: idx > 0 ? makeInfo(pOrder[idx - 1]) : null,
        nextPeriodRoom: (idx !== -1 && idx < pOrder.length - 1) ? makeInfo(pOrder[idx + 1]) : null
      };
    }

    function demoSupersedeQueuedEmails(offerId) {
      if (typeof demoSupersedeQueuedEmailsDetailed === 'function') return demoSupersedeQueuedEmailsDetailed(offerId).total;
      if (!offerId) return 0;
      let count = 0;
      demoEmailQueue.forEach(q => { if (q.offerId === offerId && q.status === 'QUEUED') { q.status = 'SUPERSEDED_CANCELLED'; count++; } });
      demoNotifications.forEach(n => { if (n.offerId === offerId && String(n.status).includes('QUEUED')) n.status = 'SUPERSEDED_CANCELLED'; });
      return count;
    }

    function demoQueueOrRecordEmail(to, subject, body, type, offerId) {
      const cleanTo = String(to || '').trim();
      const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      if (!cleanTo || /@no-email\\.local$/i.test(cleanTo)) {
        const skipped = { id: 'MSG_' + Math.random().toString(36).slice(2, 8).toUpperCase(), offerId: offerId || '', timestamp: ts, to: cleanTo, subject, body, type: type || 'NOTIFICATION', status: 'SKIPPED_NO_EMAIL', skippedNoEmail: true };
        demoNotifications.unshift(skipped);
        return skipped;
      }
      const mode = demoPortalSettings.emailMode || 'DRY_RUN';
      if (mode === 'DELAYED_QUEUE') {
        const delayMs = (Number(demoPortalSettings.emailDelayMinutes) || 3) * 60000;
        const item = {
          id: 'EMQ_' + Math.random().toString(36).slice(2, 8).toUpperCase(), offerId: offerId || '',
          to: cleanTo, subject, body, type: type || 'NOTIFICATION', createdAt: ts,
          scheduledFlushAt: new Date(Date.now() + delayMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), status: 'QUEUED'
        };
        demoEmailQueue.unshift(item);
        demoNotifications.unshift({ id: item.id, offerId: item.offerId, timestamp: ts, to: cleanTo, subject, body, type: item.type, status: \`QUEUED (\${demoPortalSettings.emailDelayMinutes}m delay)\` });
        return item;
      }
      const statusLabel = mode === 'DRY_RUN' ? 'DRY_RUN (Not Sent)' : 'SENT (Live Gmail)';
      const entry = { id: 'MSG_' + Math.random().toString(36).slice(2, 8).toUpperCase(), offerId: offerId || '', timestamp: ts, to: cleanTo, subject, body, type: type || 'NOTIFICATION', status: statusLabel };
      demoNotifications.unshift(entry);
      return entry;
    }

    function demoGetStaffAccessData(ctx) {
      const staff = DEMO_ROSTER.map(t => {
        const clean = t.email.toLowerCase();
        const sources = [];
        if (clean === 'owner@school.edu') sources.push('Sheet Owner');
        if (demoAdmins.has(clean)) sources.push('Admin Config');
        if (t.role === 'ADMIN') sources.push('Master_Schedule Role');
        const isAdmin = sources.length > 0;
        const ex = demoBuildExemption(t, ctx.today);
        const ytdCoverages = demoArchive.filter(a => a.coveringEmail === clean).length +
          demoEventLog.filter(e => e.action === 'CLAIM' && e.actorEmail === clean).length;
        return {
          email: t.email,
          name: t.name,
          department: t.department,
          homeroom: t.homeroom || '',
          role: isAdmin ? 'ADMIN' : (String(t.role || '').toUpperCase() === 'SUB' ? 'SUB' : 'TEACHER'),
          isAdmin,
          adminSources: sources,
          canGrantAdmin: !isAdmin,
          canRevokeAdmin: isAdmin && clean !== ctx.realUser && clean !== 'owner@school.edu',
          revokeBlockedReason: clean === ctx.realUser ? 'Cannot remove your own admin access' : '',
          exemption: ex,
          ytdCoverages
        };
      });
      const nonRosterAdmins = [];
      demoAdmins.forEach(em => {
        if (!DEMO_ROSTER.some(r => r.email.toLowerCase() === em)) {
          nonRosterAdmins.push({
            email: em,
            name: em === 'admin@school.edu' ? 'Portal Coordinator' : em,
            sources: em === 'admin@school.edu' ? ['Sheet Owner', 'Admin Config'] : ['Admin Config'],
            canRevokeAdmin: em !== ctx.realUser && em !== 'admin@school.edu'
          });
        }
      });
      return {
        ok: true,
        today: ctx.today,
        currentUser: ctx.realUser,
        owner: 'admin@school.edu',
        staff,
        nonRosterAdmins,
        counts: {
          totalStaff: staff.length,
          admins: staff.filter(s => s.isAdmin).length + nonRosterAdmins.length,
          exemptActive: staff.filter(s => s.exemption && s.exemption.state === 'ACTIVE').length,
          exemptUpcoming: staff.filter(s => s.exemption && s.exemption.state === 'UPCOMING').length
        }
      };
    }

    const DEMO_EXTRA_RPC = {
      getStaffAccessData(ctx) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        return demoGetStaffAccessData(ctx);
      },
      setCoverageExemption(ctx, payload) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        const email = String(payload && payload.email || '').trim().toLowerCase();
        const t = DEMO_ROSTER.find(r => r.email.toLowerCase() === email);
        if (!t) throw new Error('Teacher not found in roster.');
        if (String(t.role || '').toUpperCase() === 'SUB' || /^\\[SUB_DAYS:/i.test(String(t.exemptReason || ''))) {
          throw new Error('Substitutes use Days-in-Building availability in Edit Staff instead of Teacher Exemptions.');
        }
        const reason = String(payload.reason || '').trim();
        if (!reason) throw new Error('Exemption reason is required.');
        const days = Array.isArray(payload.daysOfWeek) ? payload.daysOfWeek.map(d => String(d).trim().toUpperCase()).filter(Boolean) : [];
        t.exemptStart = String(payload.start || ctx.today).trim();
        t.exemptUntil = payload.indefinite ? '' : String(payload.until || '').trim();
        t.exemptDays = days;
        t.exemptReason = days.length ? \`[DAYS:\${days.join(',')}] \${reason}\` : reason;
        const ex = demoBuildExemption(t, ctx.today);
        const daysTag = ex && ex.daysLabel ? \` (\${ex.daysLabel})\` : '';
        demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'EXEMPT_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: t.name, period: 'ALL', location: \`\${t.exemptStart} to \${t.exemptUntil || 'FOREVER'}\${daysTag} — \${reason}\`, action: 'EXEMPT', actorEmail: ctx.realUser, actorName: 'Admin' });
        return { ok: true, message: \`Coverage exemption saved for \${t.name} (\${ex ? ex.label : 'Active'}).\`, exemption: ex, staffData: demoGetStaffAccessData(demoGetContext()) };
      },
      clearCoverageExemption(ctx, email) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        const clean = String(email || '').trim().toLowerCase();
        const t = DEMO_ROSTER.find(r => r.email.toLowerCase() === clean);
        if (!t) throw new Error('Teacher not found in roster.');
        if (String(t.role || '').toUpperCase() === 'SUB' || /^\\[SUB_DAYS:/i.test(String(t.exemptReason || ''))) {
          throw new Error('Substitutes use Days-in-Building availability in Edit Staff instead of Teacher Exemptions.');
        }
        t.exemptStart = ''; t.exemptUntil = ''; t.exemptDays = []; t.exemptReason = '';
        demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'UNEXEMPT_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: t.name, period: 'ALL', location: 'Exemption cleared', action: 'UNEXEMPT', actorEmail: ctx.realUser, actorName: 'Admin' });
        return { ok: true, message: \`Cleared coverage exemption for \${t.name}.\`, staffData: demoGetStaffAccessData(demoGetContext()) };
      },
      swapCoverageSlot(ctx, offerId, newTeacherEmail, opts = {}) {
        if (!ctx.isAdmin) throw new Error('Admin access required.');
        const slot = ctx.slots.find(s => s.offerId === offerId);
        if (!slot) return { ok: false, status: 'NOT_FOUND', message: 'Slot not found.', data: buildDemoDashboard(ctx) };
        if (slot.isOpen && DEMO_EXTRA_RPC.assignCoverageSlot) return DEMO_EXTRA_RPC.assignCoverageSlot(ctx, offerId, newTeacherEmail, opts);
        const teacher = ctx.roster.byEmail[String(newTeacherEmail || '').toLowerCase()];
        if (!teacher) throw new Error('Replacement teacher not found in roster.');
        const simCtx = demoGetContext();
        const simSlot = simCtx.slots.find(s => s.offerId === offerId);
        if (simSlot) { simSlot.isOpen = true; simSlot.coveringEmail = ''; simSlot.coveringName = ''; }
        const ev = demoEvaluateTeacher(simCtx, teacher.email, simSlot || slot);
        if (((ev.hardBlock || ev.isExempt) && opts.override !== true) || ((ev.dutyBlock || ev.flags.length) && !opts.acknowledgeWarnings)) {
          return {
            ok: false, status: 'NEEDS_CONFIRMATION',
            message: (ev.hardBlock ? 'DOUBLE-BOOK WARNING: ' : 'Please confirm warnings before swapping coverage: ') + ev.flags.map(f => f.message).join(' '),
            evaluation: ev, isDoubleBooked: ev.hardBlock
          };
        }
        const prevEmail = String(slot.coveringEmail || '').toLowerCase(), prevName = slot.coveringName;
        const sup = typeof demoSupersedeQueuedEmailsDetailed === 'function' ? demoSupersedeQueuedEmailsDetailed(slot.offerId) : { total: demoSupersedeQueuedEmails(slot.offerId), confirmedRecipients: [] };
        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin Swap' });
        const newOfferId = \`\${slot.dateStr}_P\${slot.period}_\${slot.absentTeacher.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOfferId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'OPEN', actorEmail: ctx.user, actorName: 'System Swap Re-open' });
        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOfferId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'CLAIM', actorEmail: teacher.email, actorName: teacher.name, assignedByEmail: ctx.realUser || ctx.user, assignedByName: 'Admin' });
        if (slot.coverageNote) demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOfferId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.coverageNote, action: 'SLOT_NOTE', actorEmail: ctx.user, actorName: 'Admin' });
        if (prevEmail && prevEmail !== ctx.user && !sup.confirmedRecipients.includes(prevEmail) && demoPortalSettings.notifyOnReleaseDecision !== false) {
          demoQueueOrRecordEmail(prevEmail, \`Coverage Released: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${prevName || prevEmail},\\n\\nYour coverage for \${slot.absentTeacher} (Period \${slot.period}) was reassigned to \${teacher.name}.\`, 'RELEASE', newOfferId);
        }
        if (demoPortalSettings.notifyOnAssign !== false) {
          demoQueueOrRecordEmail(teacher.email, \`Coverage Confirmed: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${teacher.name},\\n\\nYou have been assigned via coverage swap to cover \${slot.absentTeacher} in \${slot.location}.\`, 'CONFIRMATION', newOfferId);
        }
        return {
          ok: true, status: 'SWAPPED', newOfferId, previousTeacherName: prevName, newTeacherName: teacher.name,
          message: \`Swapped coverage for \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} (\${slot.absentTeacher}): replaced \${prevName || 'previous teacher'} with \${teacher.name}.\`,
          data: buildDemoDashboard(demoGetContext())
        };
      },
      getPortalSettingsData(ctx) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        const bellCfg = typeof demoBellCycleConfig !== 'undefined' ? demoBellCycleConfig : null;
        const settings = { ...demoPortalSettings };
        if (bellCfg) {
          settings.bellCycleMode = bellCfg.mode || settings.bellCycleMode || 'MON_FRI';
          settings.bellAnchorDate = bellCfg.anchorDate || settings.bellAnchorDate || '';
          settings.bellAnchorCycle = bellCfg.anchorCycle || settings.bellAnchorCycle || 'A';
          settings.maxPeriods = String(settings.maxPeriods || bellCfg.maxPeriods || '9');
          settings.includeHomeroom = settings.includeHomeroom !== false && bellCfg.includeHomeroom !== false;
        }
        return {
          ok: true, settings, bellCycleConfig: bellCfg, deployingUserEmail: 'admin@school.edu', availableAliases: [],
          oauthScopes: ['https://www.googleapis.com/auth/spreadsheets.currentonly', 'https://www.googleapis.com/auth/script.send_mail', 'https://www.googleapis.com/auth/userinfo.email'],
          queue: demoEmailQueue.filter(q => q.status === 'QUEUED'), recentOutbox: demoNotifications.slice(0, 30),
          signInAccounts: typeof demoGetSignInSecuritySummary === 'function' ? demoGetSignInSecuritySummary() : [],
          googleSigningKeys: (typeof demoGoogleSigningKeys !== 'undefined' && demoGoogleSigningKeys) ? demoGoogleSigningKeys : { configured: false, count: 0, kids: [], syncedAt: 0, syncedAtFormatted: '', syncedBy: '' }
        };
      },
      savePortalSettings(ctx, partial) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        const merged = {
          ...demoPortalSettings, ...(partial || {}),
          scheduleChips: Array.isArray(partial && partial.scheduleChips) ? partial.scheduleChips : (demoPortalSettings.scheduleChips || []),
          disabledChips: Array.isArray(partial && partial.disabledChips) ? partial.disabledChips : (demoPortalSettings.disabledChips || [])
        };
        if (typeof demoSanitizeAllowedDomains === 'function') merged.allowedDomains = demoSanitizeAllowedDomains(merged.allowedDomains);
        demoPortalSettings = merged;
        if (typeof demoBellCycleConfig !== 'undefined') {
          demoBellCycleConfig = {
            ...demoBellCycleConfig,
            mode: demoPortalSettings.bellCycleMode || demoBellCycleConfig.mode,
            anchorDate: demoPortalSettings.bellAnchorDate || demoBellCycleConfig.anchorDate,
            anchorCycle: demoPortalSettings.bellAnchorCycle || demoBellCycleConfig.anchorCycle,
            maxPeriods: String(demoPortalSettings.maxPeriods || '9'),
            includeHomeroom: demoPortalSettings.includeHomeroom !== false,
            halfDayMaxPeriod: demoPortalSettings.halfDayMaxPeriod,
            halfDayDismissalMode: demoPortalSettings.halfDayDismissalMode
          };
        }
        demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'SET_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: 'Portal Settings', period: 'SETTINGS', location: \`Email: \${demoPortalSettings.emailMode} | Palette: \${demoPortalSettings.colorPalettePreset || 'default'}\`, action: 'SETTINGS_UPDATE', actorEmail: ctx.realUser, actorName: 'Admin' });
        return { ok: true, message: \`Portal settings saved (Email Mode: \${demoPortalSettings.emailMode}, Palette: \${demoPortalSettings.colorPalettePreset || 'default'}).\`, settingsData: DEMO_EXTRA_RPC.getPortalSettingsData(ctx) };
      },
      getScheduleImportTemplateCsv(ctx) {
        if (!ctx.isAdmin) throw new Error('Admin access required.');
        const csv = [
          'Teacher_Email,Teacher_Name,Department,Homeroom,P1,P2,P3,P4,P5,P6,P7,P8,P9,Role',
          'adoe@school.edu,Alice Doe,Science,HR - Rm 101,Biology - Rm 101,PREP,Biology - Rm 101,LUNCH,Chemistry - Rm 102,DUTY_HALL,Biology - Rm 101,PREP,Biology - Rm 101,TEACHER',
          'bsmith@school.edu,Brian Smith,Mathematics,HR - Rm 204,PREP,Algebra I - Rm 204,Geometry - Rm 204,LUNCH,Algebra II - Rm 204,PREP,DUTY_OFFICE,Algebra I - Rm 204,Geometry - Rm 204,TEACHER'
        ].join('\\n');
        return { ok: true, filename: 'master_schedule_import_template.csv', csv };
      },
      flushEmailQueueNow(ctx) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        let flushedCount = 0;
        demoEmailQueue.forEach(q => {
          if (q.status === 'QUEUED') {
            q.status = 'SENT'; flushedCount++;
            demoNotifications.forEach(n => { if (n.id === q.id) n.status = 'SENT (Live Gmail)'; });
          }
        });
        return { ok: true, flushedCount, message: \`Flushed \${flushedCount} queued email(s).\`, settingsData: DEMO_EXTRA_RPC.getPortalSettingsData(ctx) };
      },
      cancelQueuedEmail(ctx, queueId) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        const item = demoEmailQueue.find(q => q.id === queueId && q.status === 'QUEUED');
        if (!item) return { ok: false, message: 'Queued email not found or already sent.', settingsData: DEMO_EXTRA_RPC.getPortalSettingsData(ctx) };
        item.status = 'CANCELLED_BY_ADMIN';
        demoNotifications.forEach(n => { if (n.id === item.id) n.status = 'CANCELLED'; });
        return { ok: true, message: \`Cancelled queued email \${queueId}.\`, settingsData: DEMO_EXTRA_RPC.getPortalSettingsData(ctx) };
      },
      clearEmailQueue(ctx) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        let cancelledCount = 0;
        demoEmailQueue.forEach(q => {
          if (q.status === 'QUEUED') {
            q.status = 'CANCELLED_BY_ADMIN'; cancelledCount++;
            demoNotifications.forEach(n => { if (n.id === q.id) n.status = 'CANCELLED'; });
          }
        });
        return { ok: true, cancelledCount, message: \`Cleared \${cancelledCount} pending email(s) from the queue.\`, settingsData: DEMO_EXTRA_RPC.getPortalSettingsData(ctx) };
      },
      sendTestPortalEmail(ctx, recipientEmail) {
        if (!ctx.isRealAdmin) throw new Error('Admin access required.');
        const to = recipientEmail || ctx.realUser;
        const out = demoQueueOrRecordEmail(to, '[Test] School Coverage Portal Email Configuration', 'This is a test notification from the School Coverage Portal.', 'TEST', '');
        const msg = out && out.skippedNoEmail ? \`Skipped sending test email to \${to} (no email on file).\` : \`Test email processed for \${to} (Mode: \${demoPortalSettings.emailMode}).\`;
        return { ok: !(out && out.skippedNoEmail), message: msg, outcome: out, settingsData: DEMO_EXTRA_RPC.getPortalSettingsData(ctx) };
      },
      requestEmailSignIn: (ctx, email) => demoRequestEmailSignIn(ctx, email),
      verifyEmailSignIn: (ctx, email, code) => demoVerifyEmailSignIn(ctx, email, code),
      signOutPortalSession: () => demoSignOutPortalSession(),
      adminGenerateSignInCode: (ctx, email) => demoAdminGenerateSignInCode(ctx, email),
      adminResetSignInLockout: (ctx, email) => demoAdminResetSignInLockout(ctx, email)
    };`;

module.exports = { ENGINE_EXTRAS_JS };
