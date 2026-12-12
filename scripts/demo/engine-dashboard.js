/**
 * Standalone Demo — Dashboard payload, analytics & persona switch/reset helpers (`scripts/demo/engine-dashboard.js`)
 *
 * Browser code emitted verbatim into the standalone demo <script> (template-literal escaped: \` and \${ are literal).
 */

const ENGINE_DASHBOARD_JS = `    function buildDashboardClient(ctx) {
      const pendingMap = ctx.pendingReleases || {};
      const noteMap = {};
      if (typeof demoEventLog !== 'undefined' && Array.isArray(demoEventLog)) {
        demoEventLog.forEach(e => {
          if (e.action === 'SLOT_NOTE' && e.offerId) {
            if (e.location) noteMap[e.offerId] = e.location; else delete noteMap[e.offerId];
          } else if (e.action === 'RELEASE' && e.offerId) {
            delete noteMap[e.offerId];
          }
        });
      }
      const slots = ctx.slots.map(s => {
        s.coverageNote = noteMap[s.offerId] || s.coverageNote || '';
        const pendingReq = pendingMap[s.offerId] || null;
        const isMine = !s.isOpen && s.coveringEmail === ctx.user;
        const out = {
          dateStr: s.dateStr, offerId: s.offerId, absentTeacher: s.absentTeacher,
          period: s.period, periodLabel: s.period === 'HR' ? 'Homeroom' : 'Period ' + s.period,
          location: s.location, coveringEmail: s.coveringEmail, coveringName: s.coveringName,
          isOpen: s.isOpen, isMine: isMine,
          coverageNote: (ctx.isAdmin || isMine) ? (s.coverageNote || '') : '',
          isWeekend: typeof demoIsWeekend === 'function' ? demoIsWeekend(s.dateStr) : false,
          pendingRelease: !s.isOpen && !!pendingReq,
          releaseReason: (!s.isOpen && pendingReq && (ctx.isAdmin || isMine)) ? pendingReq.reason : '',
          releaseRequestedAt: (!s.isOpen && pendingReq && (ctx.isAdmin || isMine)) ? pendingReq.requestedAt : ''
        };
        if (s.isOpen) {
          out.status = 'STATUS_OPEN';
          out.myEval = demoEvaluateTeacher(ctx, ctx.user, s);
          out.canAssign = ctx.isAdmin;
          out.canCancel = ctx.isAdmin;
        } else {
          out.canRelease = ctx.isAdmin;
          out.canAssign = ctx.isAdmin;
          out.canModify = ctx.isAdmin;
          out.canCancel = ctx.isAdmin;
          out.canRequestRelease = out.isMine && !out.pendingRelease;
          out.canCancelReleaseRequest = (out.isMine || ctx.isAdmin) && out.pendingRelease;
          if (ctx.isAdmin || out.isMine) {
            out.coverEval = demoEvaluateTeacher(ctx, s.coveringEmail, s);
            out.isDoubleBooked = !!(out.coverEval && out.coverEval.isDoubleBooked);
          }
          out.status = out.pendingRelease
            ? 'STATUS_RELEASE_REQUESTED'
            : (out.isDoubleBooked ? 'STATUS_DOUBLE_BOOKED' : 'STATUS_COVERED');
        }
        return out;
      });
      if (typeof demoAttachAdvisories === 'function') demoAttachAdvisories(ctx, slots);

      const dateSet = { [ctx.today]: true };
      slots.forEach(s => { dateSet[s.dateStr] = true; });
      const me = ctx.roster.byEmail[ctx.user];

      const pendingList = Object.values(pendingMap).filter(pr => {
        const activeSlot = slots.find(s => s.offerId === pr.offerId && !s.isOpen);
        if (!activeSlot) return false;
        pr.location = activeSlot.location;
        pr.coveringName = activeSlot.coveringName;
        pr.coveringEmail = activeSlot.coveringEmail;
        return ctx.isAdmin || pr.requesterEmail === ctx.user;
      });

      const visibleEmails = ctx.isAdmin
        ? demoNotifications
        : demoNotifications.filter(n => n.to === ctx.user);
      const allowGuestBoard = typeof demoPortalSettings !== 'undefined' && !!demoPortalSettings.allowGuestBoardView;
      const domainOk = typeof demoIsEmailDomainAllowed === 'function' ? demoIsEmailDomainAllowed(ctx.user) : true;
      const canViewBoard = ctx.isAdmin || ctx.role === 'TEACHER' || (domainOk && allowGuestBoard);
      const allPeriods = typeof DEMO_PERIODS !== 'undefined' ? DEMO_PERIODS : ['HR', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'];
      const rawPs = typeof demoPortalSettings !== 'undefined' ? { ...demoPortalSettings } : { emailMode: 'DRY_RUN' };

      return {
        version: '1.1.0',
        currentUser: ctx.user,
        realUser: ctx.realUser,
        currentUserName: me ? me.name : '',
        inRoster: !!me,
        isAdmin: ctx.isAdmin,
        isRealAdmin: ctx.isRealAdmin,
        isViewingAs: ctx.isViewingAs,
        isLinkedSession: Boolean(typeof demoLinkedSession !== 'undefined' && demoLinkedSession && ctx.user),
        role: ctx.role,
        permissions: canViewBoard ? ctx.permissions : [],
        guestBoardBlocked: !canViewBoard,
        today: ctx.today,
        dates: canViewBoard ? Object.keys(dateSet).sort() : [ctx.today],
        periods: allPeriods,
        slots: canViewBoard ? slots : [],
        pendingReleases: canViewBoard ? pendingList : [],
        recentNotifications: canViewBoard ? visibleEmails : [],
        portalSettings: typeof demoFilterPortalSettingsForClient === 'function' ? demoFilterPortalSettingsForClient(rawPs, ctx.isAdmin) : rawPs,
        bellCycle: typeof demoResolveBellCycleForDate === 'function' ? demoResolveBellCycleForDate(ctx.today) : null,
        bellCycleConfig: typeof demoBellCycleConfig !== 'undefined' ? demoBellCycleConfig : null,
        boardRevision: String(demoEventLog.length) + '_' + String(DEMO_ROSTER.length),
        emailQueueCount: (ctx.isAdmin && typeof demoEmailQueue !== 'undefined') ? demoEmailQueue.filter(q => q.status === 'QUEUED').length : 0,
        roster: canViewBoard ? ctx.roster.list.map(t => {
          const pKinds = {};
          allPeriods.forEach(p => { pKinds[p] = classifyDemoSchedule((t.periods && t.periods[p]) || ''); });
          const ex = typeof demoBuildExemption === 'function' ? demoBuildExemption(t, ctx.today) : null;
          const canSeeEx = ctx.isAdmin || String(t.email || '').toLowerCase() === ctx.user;
          return {
            email: t.email, name: t.name, department: t.department, homeroom: t.homeroom || '', periods: t.periods || {}, periodKinds: pKinds, role: t.role || 'TEACHER',
            subSchedule: typeof demoParseSubAvailability === 'function' ? demoParseSubAvailability(t, ctx.today) : null,
            exemption: ex ? (canSeeEx ? ex : Object.assign({}, ex, { reason: '' })) : null
          };
        }) : [],
        generatedAt: new Date().toLocaleTimeString()
      };
    }

    function demoComputeAnalytics(ctx) {
      const today = ctx.today;
      const tParts = today.split('-').map(Number);
      const syStart = (tParts[1] >= 8 ? tParts[0] : tParts[0] - 1) + '-08-01';
      const last30Start = new Date(Date.UTC(tParts[0], tParts[1] - 1, tParts[2] - 29)).toISOString().slice(0, 10);
      const seen = {}, all = [];
      demoArchive.concat(ctx.slots).forEach(s => {
        if (!s || !s.offerId || seen[s.offerId]) return;
        seen[s.offerId] = true;
        if (!s.dateStr || s.dateStr < syStart || s.dateStr > today) return;
        all.push(s);
      });
      let filled = 0;
      const teachers = {};
      DEMO_ROSTER.forEach(t => { teachers[t.email] = { email: t.email, name: t.name, department: t.department, inRoster: true, total: 0, last30: 0, periodCounts: {}, lastCoverageDate: '' }; });
      const periods = {};
      const allPeriods = typeof DEMO_PERIODS !== 'undefined' ? DEMO_PERIODS : ['HR', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'];
      allPeriods.forEach(p => { periods[p] = { period: p, label: p === 'HR' ? 'Homeroom' : 'Period ' + p, needs: 0, filled: 0 }; });

      all.forEach(s => {
        if (!periods[s.period]) periods[s.period] = { period: s.period, label: s.period === 'HR' ? 'Homeroom' : 'Period ' + s.period, needs: 0, filled: 0 };
        periods[s.period].needs++;
        if (!s.isOpen) {
          filled++;
          periods[s.period].filled++;
          let t = teachers[s.coveringEmail];
          if (!t && s.coveringEmail) {
            t = teachers[s.coveringEmail] = { email: s.coveringEmail, name: s.coveringName || s.coveringEmail, department: 'Not in roster', inRoster: false, total: 0, last30: 0, periodCounts: {}, lastCoverageDate: '' };
          }
          if (t) {
            t.total++;
            if (s.dateStr >= last30Start) t.last30++;
            t.periodCounts[s.period] = (t.periodCounts[s.period] || 0) + 1;
            if (!t.lastCoverageDate || s.dateStr > t.lastCoverageDate) t.lastCoverageDate = s.dateStr;
          }
        }
      });

      const pRank = p => (p === 'HR' ? 0 : (parseInt(p, 10) || 99));
      const teacherList = Object.values(teachers).map(t => {
        let best = '', bestC = 0;
        Object.entries(t.periodCounts).forEach(([p, c]) => { if (c > bestC || (c === bestC && pRank(p) < pRank(best))) { best = p; bestC = c; } });
        t.mostFrequentPeriod = best;
        t.mostFrequentPeriodLabel = best === 'HR' ? 'Homeroom' : best ? 'Period ' + best : '';
        t.mostFrequentPeriodCount = bestC;
        return t;
      });

      const deptMap = {};
      teacherList.forEach(t => {
        const d = deptMap[t.department] || (deptMap[t.department] = { department: t.department, total: 0, last30: 0, teacherCount: 0 });
        d.total += t.total; d.last30 += t.last30; d.teacherCount++;
      });
      const departments = Object.values(deptMap).map(d => ({ ...d, avgPerTeacher: d.teacherCount ? Math.round((d.total / d.teacherCount) * 10) / 10 : 0 })).sort((a, b) => (b.total - a.total) || a.department.localeCompare(b.department));

      return {
        today, schoolYearStart: syStart,
        summary: { totalNeeds: all.length, filled, unfilled: all.length - filled, fillRate: all.length ? Math.round((filled / all.length) * 100) : 0 },
        teachers: teacherList, departments,
        periodTotals: Object.values(periods).sort((a, b) => pRank(a.period) - pRank(b.period))
      };
    }

    let demoSignInSecurityMap = {};
    let demoLinkedSession = false;

    function demoSwitchUser(email) {
      demoUser = email;
      demoLinkedSession = false;
      if (typeof viewAsEmail !== 'undefined') viewAsEmail = '';
      refreshBoard();
    }

    function demoResetData() {
      demoSignInSecurityMap = {};
      demoLinkedSession = false;
      initDemoData();
      if (typeof viewAsEmail !== 'undefined') viewAsEmail = '';
      refreshBoard();
    }

    function demoGetSignInRec_(email) {
      const k = String(email || '').trim().toLowerCase();
      if (!demoSignInSecurityMap[k]) {
        demoSignInSecurityMap[k] = { lifetimeAttempts: 0, lockedOut: false, lastEmailSentAt: 0, code: '', codeExpiresAt: 0, codeAttempts: 0, codeSource: '' };
      }
      return demoSignInSecurityMap[k];
    }

    function demoGetSignInSecuritySummary() {
      const now = Date.now();
      return Object.keys(demoSignInSecurityMap).sort().map(email => {
        const r = demoGetSignInRec_(email);
        const activeCode = Boolean(r.code && r.codeExpiresAt > now && r.codeAttempts < 5);
        const cooldownRemSec = r.lastEmailSentAt ? Math.max(0, Math.ceil(((r.lastEmailSentAt + 900000) - now) / 1000)) : 0;
        return {
          email, lifetimeAttempts: r.lifetimeAttempts, maxLifetimeAttempts: 10,
          lockedOut: r.lockedOut || r.lifetimeAttempts >= 10, hasActiveCode: activeCode,
          codeSource: activeCode ? r.codeSource : '',
          codeExpiresInMin: activeCode ? Math.max(1, Math.ceil((r.codeExpiresAt - now) / 60000)) : 0,
          codeTriesRemaining: activeCode ? Math.max(0, 5 - r.codeAttempts) : 0,
          cooldownRemainingSec: cooldownRemSec
        };
      });
    }

    function demoRequestEmailSignIn(ctx, rawEmail) {
      const mode = (demoPortalSettings && demoPortalSettings.externalSignInMode) || 'DISABLED';
      if (mode === 'DISABLED') throw new Error('External / guest sign-in is disabled in Portal Settings.');
      const email = String(rawEmail || '').trim().toLowerCase();
      if (!email || !email.includes('@')) throw new Error('Please enter a valid email address.');
      const inRoster = Boolean(ctx.roster && ctx.roster.byEmail && ctx.roster.byEmail[email]);
      const isAdmin = demoIsAdminEmail(email);
      if (typeof demoIsEmailDomainAllowed === 'function' && !demoIsEmailDomainAllowed(email) && !isAdmin && !inRoster) {
        throw new Error('Access denied: This portal is restricted to allowed domains (' + email + ' is not permitted).');
      }
      if (mode === 'ROSTER_ONLY' && !inRoster && !isAdmin) {
        throw new Error('Sign-in restricted: "' + email + '" is not on the Master_Schedule roster.');
      }
      const rec = demoGetSignInRec_(email);
      if (rec.lockedOut || rec.lifetimeAttempts >= 10) {
        rec.lockedOut = true;
        throw new Error('Sign-in locked for "' + email + '" after 10 lifetime attempts. Ask a portal administrator to reset your lockout or generate an in-person code.');
      }
      const now = Date.now();
      if (rec.lastEmailSentAt && (now - rec.lastEmailSentAt) < 900000) {
        const waitMin = Math.max(1, Math.ceil((900000 - (now - rec.lastEmailSentAt)) / 60000));
        throw new Error('Please wait ' + waitMin + ' minute(s) before requesting another verification email for ' + email + ' (limit: 1 email per 15 minutes).');
      }
      rec.lifetimeAttempts += 1;
      const code = String(100000 + Math.floor(Math.random() * 900000));
      rec.lastEmailSentAt = now;
      rec.code = code;
      rec.codeExpiresAt = now + 900000;
      rec.codeAttempts = 0;
      rec.codeSource = 'EMAIL';
      addDemoEmail(email, 'School Coverage Portal — Verification Code (' + code + ')', 'Your 6-digit verification code is: ' + code, 'AUTH');
      return { ok: true, status: 'CODE_SENT', email, code, message: 'Sent 6-digit code to ' + email + ' (Demo preview code: ' + code + ' · 15m cooldown).' };
    }

    function demoVerifyEmailSignIn(ctx, rawEmail, rawCode) {
      const email = String(rawEmail || '').trim().toLowerCase();
      const code = String(rawCode || '').replace(/\\s+/g, '');
      const rec = demoGetSignInRec_(email);
      const isAdminCode = rec.codeSource === 'ADMIN' && Boolean(rec.code);
      const mode = (demoPortalSettings && demoPortalSettings.externalSignInMode) || 'DISABLED';
      if (mode === 'DISABLED' && !isAdminCode) throw new Error('External / guest sign-in is disabled in Portal Settings.');
      const inRoster = Boolean(ctx.roster && ctx.roster.byEmail && ctx.roster.byEmail[email]);
      const isAdmin = demoIsAdminEmail(email);
      if (typeof demoIsEmailDomainAllowed === 'function' && !demoIsEmailDomainAllowed(email) && !isAdmin && !inRoster) {
        throw new Error('Access denied: This portal is restricted to allowed domains (' + email + ' is not permitted).');
      }
      if (rec.lockedOut) {
        throw new Error('Sign-in locked for "' + email + '" after 10 lifetime attempts. Ask a portal administrator to reset your account.');
      }
      const now = Date.now();
      if (!rec.code || rec.codeExpiresAt <= now || rec.codeAttempts >= 5) {
        throw new Error('No active verification code found for ' + email + '. Request a code or ask an admin to generate one.');
      }
      if (rec.code !== code) {
        rec.codeAttempts += 1;
        rec.lifetimeAttempts += 1;
        const left = Math.max(0, 5 - rec.codeAttempts);
        if (rec.codeAttempts >= 5) { rec.code = ''; rec.codeExpiresAt = 0; }
        if (rec.lifetimeAttempts >= 10) rec.lockedOut = true;
        if (rec.lockedOut) throw new Error('Incorrect code. Account "' + email + '" is now locked after 10 lifetime attempts — an administrator must reset your account.');
        if (left === 0) throw new Error('Incorrect code. Maximum tries (5) reached for this code — it has been invalidated.');
        throw new Error('Incorrect 6-digit verification code (' + left + ' attempt(s) remaining on this code).');
      }
      rec.lifetimeAttempts = 0;
      rec.lockedOut = false;
      if (rec.lastEmailSentAt) rec.lastEmailSentAt = Math.min(rec.lastEmailSentAt, now - 600000);
      rec.code = '';
      rec.codeExpiresAt = 0;
      rec.codeAttempts = 0;
      demoUser = email;
      demoLinkedSession = true;
      window.syncDemoUserSelect(DEMO_ROSTER);
      return { ok: true, status: 'SIGNED_IN', email, isAdmin: demoIsAdminEmail(email), message: 'Verified and signed in as ' + email + '.', data: buildDemoDashboard(demoGetContext()) };
    }

    function demoSignOutPortalSession() {
      demoUser = '';
      demoLinkedSession = false;
      window.syncDemoUserSelect(DEMO_ROSTER);
      return { ok: true, status: 'SIGNED_OUT', message: 'Signed out of linked session.', data: buildDemoDashboard(demoGetContext()) };
    }

    function demoAdminGenerateSignInCode(ctx, targetEmail) {
      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
      const email = String(targetEmail || '').trim().toLowerCase();
      if (!email || !email.includes('@')) throw new Error('Please enter a valid staff or guest email address.');
      const rec = demoGetSignInRec_(email);
      const code = String(100000 + Math.floor(Math.random() * 900000));
      rec.lockedOut = false;
      if (rec.lifetimeAttempts >= 10) rec.lifetimeAttempts = 0;
      rec.code = code;
      rec.codeExpiresAt = Date.now() + 900000;
      rec.codeAttempts = 0;
      rec.codeSource = 'ADMIN';
      return { ok: true, status: 'CODE_GENERATED', email, code, expiresInMinutes: 15, maxTries: 5, message: 'Generated in-person sign-in code ' + code + ' for ' + email + ' (valid 15m, max 5 tries, no email sent).', settingsData: DEMO_EXTRA_RPC.getPortalSettingsData(ctx) };
    }

    function demoAdminResetSignInLockout(ctx, targetEmail) {
      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
      const email = String(targetEmail || '').trim().toLowerCase();
      delete demoSignInSecurityMap[email];
      return { ok: true, status: 'LOCKOUT_RESET', email, message: 'Reset sign-in attempts, 15m cooldown, and lockout status for ' + email + '.', settingsData: DEMO_EXTRA_RPC.getPortalSettingsData(ctx) };
    }

    function demoUpdateCoverageSlotDetails(ctx, offerId, newLocation, newCoverageNote) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      const slot = ctx.slots.find(s => s.offerId === offerId);
      if (!slot) return { ok: false, status: 'EXPIRED', message: 'This coverage slot is no longer active.', data: buildDemoDashboard(demoGetContext()) };
      const cleanLoc = (newLocation !== undefined && newLocation !== null ? String(newLocation).trim() : slot.location);
      if (!cleanLoc) return { ok: false, status: 'INVALID', message: 'Please provide a valid Course / Room location.', data: buildDemoDashboard(demoGetContext()) };
      const cleanNote = (newCoverageNote !== undefined && newCoverageNote !== null ? String(newCoverageNote).trim() : (slot.coverageNote || ''));
      if (cleanLoc === slot.location) {
        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: cleanNote, action: 'SLOT_NOTE', actorEmail: ctx.user, actorName: 'Admin' });
        return { ok: true, status: 'UPDATED', message: \`Updated coverage note for \${slot.absentTeacher}.\`, data: buildDemoDashboard(demoGetContext()) };
      }
      const newOffer = \`\${slot.dateStr}_P\${slot.period}_\${slot.absentTeacher.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
      if (typeof demoEmailQueue !== 'undefined') {
        demoEmailQueue.forEach(q => { if (q.offerId === slot.offerId && q.status === 'QUEUED') q.offerId = newOffer; });
      }
      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin' });
      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: cleanLoc, action: 'OPEN', actorEmail: ctx.user, actorName: 'Admin' });
      if (!slot.isOpen && slot.coveringEmail) {
        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: cleanLoc, action: 'CLAIM', actorEmail: slot.coveringEmail, actorName: slot.coveringName || slot.coveringEmail });
      }
      if (cleanNote) {
        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: cleanNote, action: 'SLOT_NOTE', actorEmail: ctx.user, actorName: 'Admin' });
      }
      return { ok: true, status: 'UPDATED', newOfferId: newOffer, message: \`Updated coverage details for \${slot.absentTeacher}.\`, data: buildDemoDashboard(demoGetContext()) };
    }

    function demoRunArchiveNow(ctx) {
      const archivedIds = new Set(demoArchive.map(a => a.offerId));
      const pastSlots = (ctx.slots || []).filter(s => s.dateStr < ctx.today && !archivedIds.has(s.offerId));
      pastSlots.forEach(s => {
        demoArchive.push({
          dateStr: s.dateStr, offerId: s.offerId, absentTeacher: s.absentTeacher, period: s.period,
          location: s.location, coveringEmail: s.isOpen ? 'OPEN' : s.coveringEmail,
          coveringName: s.isOpen ? 'Unassigned' : s.coveringName, isOpen: !!s.isOpen, isArchived: true
        });
        archivedIds.add(s.offerId);
      });
      const beforeLen = demoEventLog.length;
      demoEventLog = demoEventLog.filter(e => !e.dateStr || e.dateStr >= ctx.today);
      const removed = beforeLen - demoEventLog.length;
      return { ok: true, message: \`Nightly archive completed: archived \${pastSlots.length} past slot(s), compacted \${removed} event row(s).\` };
    }`;

module.exports = { ENGINE_DASHBOARD_JS };
