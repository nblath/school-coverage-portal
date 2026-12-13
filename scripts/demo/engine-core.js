/**
 * Standalone Demo — Client-side engine: materialized view, context, pacing, RL scoring & conflict evaluation (`scripts/demo/engine-core.js`)
 *
 * Mirrors the server-side Event Sourcing + CQRS behaviour in-browser for the GitHub Pages demo.
 * Browser code emitted verbatim into the standalone demo <script> (template-literal escaped: \` and \${ are literal).
 */

const ENGINE_CORE_JS = `    let demoBellCycleConfig = { mode: 'MON_FRI', anchorDate: typeof getTodayStr === 'function' ? getTodayStr() : new Date().toISOString().split('T')[0], anchorCycle: 'A', maxPeriods: '9', includeHomeroom: true, bellCycleMode: 'MON_FRI', bellAnchorDate: typeof getTodayStr === 'function' ? getTodayStr() : new Date().toISOString().split('T')[0], bellAnchorCycle: 'A', skipDates: [], dateOverrides: {}, halfDayMaxPeriod: '4', halfDayDismissalMode: 'DISMISS_PM', halfDayDates: [] };

    function demoResolveBellCycleForDate(dateStr, optCfg) {
      const cfg = optCfg || demoBellCycleConfig;
      const d = (dateStr && String(dateStr).match(/^\\d{4}-\\d{2}-\\d{2}$/)) ? String(dateStr) : (typeof getTodayStr === 'function' ? getTodayStr() : new Date().toISOString().split('T')[0]);
      const weekdayCode = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][new Date(d + 'T12:00:00Z').getUTCDay()] || 'MON', shortDays = { MON: 'Mon', TUE: 'Tue', WED: 'Wed', THU: 'Thu', FRI: 'Fri', SAT: 'Sat', SUN: 'Sun' }, shortDay = shortDays[weekdayCode] || weekdayCode, override = (cfg.dateOverrides && cfg.dateOverrides[d]) ? String(cfg.dateOverrides[d]).toUpperCase() : '';
      let cycleCode = override;
      if (!cycleCode && cfg.mode && cfg.mode !== 'MON_FRI') {
        const seqs = { A_B: ['A', 'B'], A_B_C: ['A', 'B', 'C'], DAY_1_6: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'] };
        const seq = seqs[cfg.mode];
        if (seq) {
          const anchorIdx = Math.max(0, seq.indexOf(cfg.anchorCycle || 'A'));
          const skip = new Set(cfg.skipDates || []);
          let delta = 0, anchor = cfg.anchorDate || d;
          if (anchor !== d) {
            const forward = anchor < d, cur = new Date(anchor + 'T12:00:00Z'), target = new Date(d + 'T12:00:00Z').getTime();
            while (forward ? cur.getTime() < target : cur.getTime() > target) {
              cur.setUTCDate(cur.getUTCDate() + (forward ? 1 : -1));
              const day = cur.getUTCDay(), iso = cur.toISOString().split('T')[0];
              if (day !== 0 && day !== 6 && !skip.has(iso)) delta += forward ? 1 : -1;
            }
          }
          cycleCode = seq[((anchorIdx + delta) % seq.length + seq.length) % seq.length];
        }
      }
      if (!cycleCode) cycleCode = weekdayCode;
      const cycleLabel = (cycleCode.startsWith('D') && cycleCode.length > 1) ? ('Day ' + cycleCode.slice(1)) : (['A', 'B', 'C'].includes(cycleCode) ? (cycleCode + ' Day') : shortDay);
      let badgeLabel = (cycleCode !== weekdayCode) ? (((cycleCode.startsWith('D') && cycleCode.length > 1) ? ('Day ' + cycleCode.slice(1)) : (cycleCode + ' Day')) + ' · ' + shortDay) : (shortDay + ' (M–F)');
      const maxPeriods = String((typeof demoPortalSettings !== 'undefined' && demoPortalSettings.maxPeriods) || cfg.maxPeriods || '9');
      const totalPeriods = Math.max(1, Math.min(16, parseInt(maxPeriods, 10) || 9));
      const includeHomeroom = (typeof demoPortalSettings !== 'undefined' && demoPortalSettings.includeHomeroom !== undefined) ? (demoPortalSettings.includeHomeroom !== false) : (cfg.includeHomeroom !== false);
      const maxP = Math.max(1, Math.min(Number((typeof demoPortalSettings !== 'undefined' && demoPortalSettings.halfDayMaxPeriod) || cfg.halfDayMaxPeriod || '4') || 4, Math.max(1, totalPeriods - 1)));
      const dismissalMode = (typeof demoPortalSettings !== 'undefined' && demoPortalSettings.halfDayDismissalMode) || cfg.halfDayDismissalMode || 'DISMISS_PM';
      const isHalfDay = Array.isArray(cfg.halfDayDates) && cfg.halfDayDates.includes(d);
      const amStart = includeHomeroom ? 'HR' : 'P1';
      const halfDayLabel = isHalfDay ? (dismissalMode === 'SHORTENED_ALL' ? ('Half-Day (Shortened P1–P' + totalPeriods + ')') : ('Half-Day (' + amStart + '–P' + maxP + ')')) : '';
      if (isHalfDay) badgeLabel += ' · 🕒 ' + halfDayLabel;
      const activeP = typeof demoGetActivePeriodKeys === 'function' ? demoGetActivePeriodKeys(cfg) : (includeHomeroom ? ['HR'] : []).concat(Array.from({ length: totalPeriods }, (_, i) => String(i + 1)));
      return { dateStr: d, mode: cfg.mode || 'MON_FRI', weekdayCode, shortDay, cycleCode, cycleLabel, badgeLabel, isOverride: !!override, isHalfDay, maxPeriods: String(totalPeriods), includeHomeroom, activePeriods: activeP, halfDayMaxPeriod: String(maxP), halfDayDismissalMode: dismissalMode, halfDayLabel, amRangeLabel: amStart + '–P' + maxP, pmRangeLabel: totalPeriods <= 1 ? 'None' : ('P' + (maxP + 1) + '–P' + totalPeriods) };
    }

    const DEMO_RULE_TOKEN_ALIASES = { MON: 'MON', M: 'MON', MONDAY: 'MON', TUE: 'TUE', TU: 'TUE', TUES: 'TUE', TUESDAY: 'TUE', WED: 'WED', W: 'WED', WEDNESDAY: 'WED', THU: 'THU', TH: 'THU', THUR: 'THU', THURS: 'THU', THURSDAY: 'THU', FRI: 'FRI', F: 'FRI', FRIDAY: 'FRI', A: 'A', 'DAY A': 'A', 'A DAY': 'A', B: 'B', 'DAY B': 'B', 'B DAY': 'B', C: 'C', 'DAY C': 'C', 'C DAY': 'C', D1: 'D1', 'DAY 1': 'D1', D2: 'D2', 'DAY 2': 'D2', D3: 'D3', 'DAY 3': 'D3', D4: 'D4', 'DAY 4': 'D4', D5: 'D5', 'DAY 5': 'D5', D6: 'D6', 'DAY 6': 'D6', DEFAULT: 'DEFAULT', OTHER: 'DEFAULT', ELSE: 'DEFAULT', REST: 'DEFAULT', ALL: 'DEFAULT' };

    function demoParsePeriodCellRules(rawCell) {
      const raw = String(rawCell == null ? '' : rawCell).trim();
      if (!raw) return { rawValue: '', hasRules: false, hasLab: false, segments: [] };
      const parts = raw.split(/\\s*(?:\\/|;)\\s*/).filter(Boolean), parsedParts = [];
      let hasRules = false;
      for (let i = 0; i < parts.length; i++) {
        const m = parts[i].match(/^([A-Za-z0-9,\\s]+):\\s*(.+)$/);
        if (m) {
          const rawTokens = m[1].split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
          if (rawTokens.length > 0 && rawTokens.every(t => Object.prototype.hasOwnProperty.call(DEMO_RULE_TOKEN_ALIASES, t))) {
            hasRules = true;
            parsedParts.push({ tokens: Array.from(new Set(rawTokens.map(t => DEMO_RULE_TOKEN_ALIASES[t]))), value: m[2].trim(), isExplicit: true });
            continue;
          }
        }
        parsedParts.push({ tokens: null, value: parts[i].trim(), isExplicit: false });
      }
      if (!hasRules) {
        const isLab = /\\bLAB\\b/i.test(raw);
        return { rawValue: raw, hasRules: false, hasLab: isLab, segments: [{ tokens: ['ALL'], label: 'Daily', value: raw, kind: classifyDemoSchedule(raw), isLab }] };
      }
      const segments = parsedParts.map(p => {
        const tokens = p.isExplicit ? p.tokens : ['DEFAULT'], val = p.value, isLab = /\\bLAB\\b/i.test(val);
        return { tokens, label: tokens.includes('DEFAULT') ? 'Other Days' : (tokens.includes('ALL') ? 'Daily' : tokens.join(', ')), value: val, kind: classifyDemoSchedule(val), isLab };
      });
      if (!segments.some(s => s.tokens.includes('DEFAULT'))) segments.push({ tokens: ['DEFAULT'], label: 'Other Days', value: 'PREP', kind: 'PREP', isLab: false });
      return { rawValue: raw, hasRules: true, hasLab: segments.some(s => s.isLab), segments };
    }

    function demoResolveTeacherPeriodOnDate(teacher, period, dateStr) {
      const pk = String(period == null ? '' : period).trim(), raw = (teacher && teacher.periods && teacher.periods[pk]) ? String(teacher.periods[pk]) : '';
      const parsed = demoParsePeriodCellRules(raw);
      if (!parsed.hasRules) return raw;
      const cycleInfo = demoResolveBellCycleForDate(dateStr);
      const activeTokens = [cycleInfo.weekdayCode, cycleInfo.cycleCode];
      if (cycleInfo.mode === 'MON_FRI' && !cycleInfo.isOverride) {
        if (['MON', 'WED', 'FRI'].includes(cycleInfo.weekdayCode)) activeTokens.push('A');
        else if (['TUE', 'THU'].includes(cycleInfo.weekdayCode)) activeTokens.push('B');
      }
      const chosen = parsed.segments.find(seg => (seg.tokens || []).some(tk => activeTokens.includes(tk))) || parsed.segments.find(seg => (seg.tokens || []).includes('DEFAULT')) || parsed.segments[parsed.segments.length - 1];
      return chosen ? chosen.value : raw;
    }

    function demoAdjacentPeriodInfo(teacher, periodKey, dateStr) {
      if (!teacher || !periodKey) return null;
      const val = demoResolveTeacherPeriodOnDate(teacher, periodKey, dateStr);
      return { period: periodKey, label: periodKey === 'HR' ? 'HR' : 'P' + periodKey, value: val || 'Free', kind: classifyDemoSchedule(val) };
    }

    function buildDemoDashboard(ctx) {
      const d = typeof buildDashboardClient === 'function' ? buildDashboardClient(ctx) : {};
      d.bellCycle = demoResolveBellCycleForDate(ctx.today);
      d.bellCycleConfig = demoBellCycleConfig;
      return d;
    }

    function demoComputeMaterializedView() {
      const released = new Set(demoEventLog.filter(e => e.action === 'RELEASE').map(e => e.offerId));
      const noteMap = {};
      demoEventLog.forEach(e => {
        if (e.action === 'SLOT_NOTE' && e.offerId) {
          if (e.location) noteMap[e.offerId] = e.location; else delete noteMap[e.offerId];
        } else if (e.action === 'RELEASE' && e.offerId) {
          delete noteMap[e.offerId];
        }
      });
      const openEvents = demoEventLog.filter(e => e.action === 'OPEN' && !released.has(e.offerId));
      const pOrd = p => (String(p) === 'HR' ? 0 : (Number(p) || 99));
      return openEvents.map(op => {
        const claim = demoEventLog.find(e => e.action === 'CLAIM' && e.offerId === op.offerId);
        const isOpen = !claim;
        return {
          dateStr: op.dateStr, offerId: op.offerId, absentTeacher: op.absentTeacher, period: op.period,
          location: op.location, coveringEmail: isOpen ? '' : claim.actorEmail, coveringName: isOpen ? '' : claim.actorName,
          isOpen: isOpen, coverageNote: noteMap[op.offerId] || ''
        };
      }).sort((a, b) => a.dateStr.localeCompare(b.dateStr) || (pOrd(a.period) - pOrd(b.period)) || a.absentTeacher.localeCompare(b.absentTeacher));
    }

    function demoComputePendingReleases() {
      const pending = {};
      demoEventLog.forEach(e => {
        if (e.action === 'REQUEST_RELEASE') {
          let reason = e.location || '';
          const idx = reason.indexOf('— REASON:');
          if (idx !== -1) reason = reason.slice(idx + 9).trim();
          pending[e.offerId] = {
            offerId: e.offerId, dateStr: e.dateStr, absentTeacher: e.absentTeacher, period: e.period,
            periodLabel: e.period === 'HR' ? 'Homeroom' : 'Period ' + e.period,
            reason: reason || 'Schedule conflict', requesterEmail: e.actorEmail, requesterName: e.actorName,
            requestedAt: e.timestamp.toLocaleTimeString()
          };
        } else if (e.action === 'RELEASE' || e.action === 'DENY_RELEASE' || e.action === 'CANCEL_RELEASE') {
          delete pending[e.offerId];
        }
      });
      return pending;
    }

    function demoIsAdminEmail(email) {
      if (!email) return false;
      const clean = email.toLowerCase();
      if (demoAdmins.has(clean)) return true;
      const t = DEMO_ROSTER.find(r => r.email.toLowerCase() === clean);
      return !!(t && t.role === 'ADMIN');
    }

    function demoGetContext(viewAsEmail) {
      const rosterMap = {}, byName = {};
      DEMO_ROSTER.forEach(t => {
        rosterMap[t.email.toLowerCase()] = t;
        byName[t.name.toLowerCase()] = t;
        const parts = t.name.trim().split(/\\s+/);
        if (parts.length >= 2) byName[(parts[0][0] + '. ' + parts.slice(1).join(' ')).toLowerCase()] = t;
      });
      const slots = demoComputeMaterializedView(), pendingReleases = demoComputePendingReleases();
      const realUser = String(demoUser || '').trim().toLowerCase(), isRealAdmin = demoIsAdminEmail(realUser);
      const cleanViewAs = (isRealAdmin && viewAsEmail) ? String(viewAsEmail).trim().toLowerCase() : '';
      const effectiveUser = cleanViewAs || realUser, isViewingAs = !!(cleanViewAs && cleanViewAs !== realUser);
      const isAdmin = isViewingAs ? false : isRealAdmin;
      const inRoster = !!(effectiveUser && rosterMap[effectiveUser]);
      const domainOk = typeof demoIsEmailDomainAllowed === 'function' ? demoIsEmailDomainAllowed(effectiveUser) : true;
      const allowGuest = typeof demoPortalSettings !== 'undefined' && demoPortalSettings.allowGuestBoardView === true;
      const role = isAdmin ? 'ADMIN' : (inRoster ? 'TEACHER' : 'GUEST');
      const permissions = isAdmin ? Object.values(PERMISSIONS) : (role === 'TEACHER' ? [
        PERMISSIONS.VIEW_BOARD, PERMISSIONS.CLAIM_COVERAGE, PERMISSIONS.REQUEST_RELEASE,
        PERMISSIONS.VIEW_MASTER_SCHEDULE, PERMISSIONS.VIEW_AVAILABILITY_FINDER
      ] : (domainOk && allowGuest ? [PERMISSIONS.VIEW_BOARD] : []));
      return {
        user: effectiveUser, realUser, isRealAdmin, isViewingAs, isAdmin, role, permissions, today: getTodayStr(),
        roster: { list: DEMO_ROSTER, byEmail: rosterMap, byName }, slots, pendingReleases
      };
    }

    function demoAnalyzePacing(ctx, teacher, email, slot, sameDayOthers) {
      const fmtP = k => (String(k) === 'HR' ? 'HR' : 'P' + k);
      if (!teacher || !slot || slot.period === 'HR') {
        return { streakWithSlot: 1, streakRangeLabel: slot ? fmtP(slot.period) : 'P1', maxConsecutiveActive: 1, remainingPreps: 1, remainingLunches: 1, createsLongStreak: false, losesLastPrep: false };
      }
      const covered = {};
      (sameDayOthers || []).forEach(s => { if (!s.isOpen && s.coveringEmail === email && s.period !== 'HR') covered[String(s.period)] = true; });
      covered[String(slot.period)] = true;

      let remainingPreps = 0, remainingLunches = 0;
      const states = {};
      const numbered = (typeof demoGetActivePeriodKeys === 'function' ? demoGetActivePeriodKeys() : ['1', '2', '3', '4', '5', '6', '7', '8', '9']).filter(k => k !== 'HR');
      numbered.forEach(pk => {
        const schedVal = demoResolveTeacherPeriodOnDate(teacher, pk, slot ? slot.dateStr : '');
        const kind = classifyDemoSchedule(schedVal);
        const ch = typeof demoFindCustomScheduleChip === 'function' ? demoFindCustomScheduleChip(schedVal) : null;
        const isBreak = (ch && typeof ch.isBreak === 'boolean') ? ch.isBreak : (kind !== 'CLASS' && kind !== 'DUTY_BLOCK' && kind !== 'DUTY_OFFICE');
        if (covered[pk] || !isBreak) states[pk] = (kind === 'DUTY_OFFICE' && !covered[pk]) ? 'LIGHT_DUTY' : 'ACTIVE';
        else { states[pk] = 'BREAK'; if (kind === 'LUNCH') remainingLunches++; else remainingPreps++; }
      });

      let maxConsecutiveActive = 0, streakWithSlot = 1, streakStart = Number(slot.period) || 1, streakEnd = streakStart, runStart = null;
      numbered.forEach(pk => {
        const p = Number(pk);
        if (states[pk] === 'ACTIVE') {
          if (runStart === null) runStart = p;
          const runLen = p - runStart + 1;
          if (runLen > maxConsecutiveActive) maxConsecutiveActive = runLen;
          const targetP = Number(slot.period);
          if (targetP >= runStart && targetP <= p) { streakWithSlot = runLen; streakStart = runStart; streakEnd = p; }
        } else runStart = null;
      });
      const isSub = !!(teacher && (teacher.role === 'SUB' || (teacher.subSchedule && teacher.subSchedule.isSub)));
      return {
        streakWithSlot, streakRangeLabel: streakStart === streakEnd ? fmtP(streakStart) : fmtP(streakStart) + '–' + fmtP(streakEnd),
        maxConsecutiveActive, remainingPreps, remainingLunches,
        createsLongStreak: isSub ? streakWithSlot >= 5 : streakWithSlot >= 4,
        losesLastPrep: isSub ? false : remainingPreps === 0
      };
    }
    const demoAnalyzeDailyPacing = demoAnalyzePacing;

    function demoScoreCandidateRL(ctx, email, ev, slot) {
      const teacher = ctx.roster.byEmail[email];
      const sameDay = ctx.slots.filter(s => s.dateStr === slot.dateStr && s.offerId !== slot.offerId);
      const pacing = ev.pacing || demoAnalyzePacing(ctx, teacher, email, slot, sameDay);
      const reasons = [];
      const customChip = typeof demoFindCustomScheduleChip === 'function' ? demoFindCustomScheduleChip(ev.scheduleValue) : null;

      let sSched = 0;
      if (ev.hardBlock) { sSched = -1.2; reasons.push('Double-booked / unavailable'); }
      else if (ev.isExempt) { sSched = -1.1; reasons.push('Active Coverage Exemption'); }
      else if (customChip && customChip.autoSchedule) {
        if (customChip.autoSchedule === 'PREFER') { sSched = 1.0; reasons.push(\`Available on \${customChip.label || ev.scheduleValue}\`); }
        else if (customChip.autoSchedule === 'SECONDARY') { sSched = 0.85; reasons.push(\`Available on \${customChip.label || ev.scheduleValue}\`); }
        else if (customChip.autoSchedule === 'AVOID') { sSched = -0.35; reasons.push(\`Avoid auto-schedule: \${customChip.label || ev.scheduleValue}\`); }
        else if (customChip.autoSchedule === 'EXCLUDE') { sSched = -0.95; reasons.push(\`Excluded from auto-schedule: \${customChip.label || ev.scheduleValue}\`); }
      } else if (ev.scheduleKind === 'PREP' || ev.scheduleKind === 'FREE') { sSched = 1.0; reasons.push(\`Available on Prep (\${ev.scheduleValue || 'PREP'})\`); }
      else if (ev.scheduleKind === 'DUTY_OFFICE') { sSched = 0.85; reasons.push(\`Available on Office Duty (\${ev.scheduleValue})\`); }
      else if (ev.scheduleKind === 'LUNCH') { sSched = -0.35; reasons.push('Conflicts with scheduled Lunch'); }
      else if (ev.scheduleKind === 'DUTY_BLOCK') { sSched = -0.45; reasons.push('Scheduled for Cafeteria/Hall Duty'); }

      const isSub = !!(ev.isSub || (teacher && (teacher.role === 'SUB' || (teacher.subSchedule && teacher.subSchedule.isSub))));
      let sPacing = 0;
      if (!ev.hardBlock && slot.period !== 'HR') {
        if (isSub && pacing.streakWithSlot <= 4 && pacing.remainingLunches >= 1) { sPacing = 1.0; reasons.push('Substitute Pacing: Full-day schedule with Lunch break preserved'); }
        else if (pacing.streakWithSlot <= 2 && pacing.remainingPreps >= 1 && pacing.remainingLunches >= 1) { sPacing = 1.0; reasons.push(\`Healthy Pacing: Only \${pacing.streakWithSlot} in a row (\${pacing.streakRangeLabel}); keeps Prep & Lunch break\`); }
        else if (pacing.streakWithSlot <= 2 && (pacing.remainingPreps >= 1 || pacing.remainingLunches >= 1)) { sPacing = 0.75; reasons.push(\`Good Pacing: Only \${pacing.streakWithSlot} in a row (\${pacing.streakRangeLabel}) with break preserved\`); }
        else if (pacing.streakWithSlot === 3 && (pacing.remainingPreps >= 1 || pacing.remainingLunches >= 1)) { sPacing = 0.25; reasons.push(\`Manageable Pacing: 3 periods in a row (\${pacing.streakRangeLabel}), break preserved\`); }
        else if (pacing.streakWithSlot >= 4) { sPacing = pacing.streakWithSlot >= 5 ? -1.0 : -0.75; reasons.push(\`Back-to-Back Streak: Creates \${pacing.streakWithSlot} consecutive active periods (\${pacing.streakRangeLabel}) without a break/lunch/prep\`); }
        if (!isSub && pacing.losesLastPrep && ev.scheduleKind === 'PREP') { sPacing -= 0.35; reasons.push("Break Impact: Uses teacher's only Prep period today"); }
      }

      const pastCompleted = demoArchive.filter(a => a.coveringEmail === email);
      const activeClaims = demoEventLog.filter(e => e.action === 'CLAIM' && e.actorEmail === email);
      const totalDone = pastCompleted.length + activeClaims.length;
      const totalAllStaff = demoArchive.length + demoEventLog.filter(e => e.action === 'CLAIM').length;
      const avgCoverages = DEMO_ROSTER.length ? (totalAllStaff / DEMO_ROSTER.length) : 0;

      let sBalance = 0.65;
      const subMax = Math.max(1, Math.min(16, parseInt((typeof demoPortalSettings !== 'undefined' && demoPortalSettings.subMaxClasses) || '7', 10) || 7));
      if (isSub) {
        if (ev.projectedCount <= subMax) { sBalance = 1.75; reasons.push('Substitute Priority: Unassigned this period (' + ev.projectedCount + '/' + subMax + ' period(s) covered today)'); }
        else { sBalance = -0.35; reasons.push('Substitute Overload: Covered ' + ev.projectedCount + ' periods today (exceeds max of ' + subMax + ')'); }
      } else if (ev.projectedCount === 1) {
        if (totalDone <= Math.ceil(avgCoverages)) {
          const rotationBoost = avgCoverages > 0 ? Math.min(0.35, ((avgCoverages - totalDone + 1) / (avgCoverages + 1)) * 0.35) : 0.25;
          sBalance += rotationBoost;
          reasons.push(\`Fair Rotation Bonus: Fresh today (0 other coverages) & balanced YTD load (\${totalDone} covered)\`);
        } else reasons.push(\`Fresh Today: 0 other coverages today (\${totalDone} YTD completed)\`);
      } else if (ev.projectedCount === 2) { sBalance = -0.45; reasons.push(\`Daily Balance: Would be 2nd coverage on \${slot.dateStr}\`); }
      else if (ev.projectedCount >= 3) { sBalance = -0.95; reasons.push(\`Daily Balance: Would be \${ev.projectedCount} coverages on \${slot.dateStr}\`); }

      let sDept = isSub ? 0.85 : 0;
      const absentObj = slot.absentTeacher ? ctx.roster.byName[slot.absentTeacher.toLowerCase()] : null;
      if (absentObj && teacher && absentObj.department === teacher.department) { sDept = 1.0; reasons.push(\`Same Department (\${teacher.department}) — curriculum match\`); }

      const periodHits = pastCompleted.filter(a => a.period === slot.period).length + activeClaims.filter(a => a.period === slot.period).length;
      const sPeriod = Math.min(1.0, periodHits / 2);
      if (periodHits > 0) reasons.push(\`Period Affinity: Covered \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} \${periodHits}x previously\`);

      let sRoom = 0;
      if (slot.location && teacher) {
        const roomMatch = String(slot.location).match(/([A-Z]\\d{2,3}[a-z]?|Rm\\s*\\d+|Room\\s*\\d+)/i);
        const roomToken = roomMatch ? roomMatch[0].toUpperCase() : String(slot.location).toUpperCase();
        if (Object.values(teacher.periods).some(v => String(v).toUpperCase().includes(roomToken))) { sRoom = 1.0; reasons.push(\`Room Familiarity: Teaches in or previously covered \${roomToken}\`); }
      }

      const z = (0.30 * sSched) + (0.25 * sPacing) + (0.20 * sBalance) + (0.12 * sDept) + (0.08 * sPeriod) + (0.05 * sRoom);
      const rlScore = Math.max(1, Math.min(99, Math.round((1 / (1 + Math.exp(-3.0 * z))) * 100)));
      let matchBadge = 'BALANCED LOAD';
      if (isSub && !ev.hardBlock && !ev.isExempt && !ev.dutyBlock && ev.scheduleKind !== 'LUNCH') matchBadge = 'DEDICATED SUB';
      else if (ev.hardBlock) matchBadge = 'DOUBLE-BOOK OVERRIDE';
      else if (ev.isExempt) matchBadge = 'EXEMPT OVERRIDE';
      else if (ev.dutyBlock) matchBadge = 'DUTY OVERRIDE';
      else if (pacing.createsLongStreak) matchBadge = 'BACK-TO-BACK STREAK';
      else if (rlScore >= 80) matchBadge = 'BEST MATCH';
      else if (rlScore >= 68) matchBadge = 'HIGH AFFINITY';

      return { rlScore, score: rlScore, confidence: totalDone >= 2 ? 'HIGH' : 'MEDIUM', matchBadge, reasons, pacing };
    }

    function demoBuildScheduleResponse(dateStrOpt) {
      const day = dateStrOpt || (typeof getTodayStr === 'function' ? getTodayStr() : new Date().toISOString().split('T')[0]);
      const departments = {}, allKeys = typeof DEMO_PERIODS !== 'undefined' ? DEMO_PERIODS : ['HR', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
      const teachers = DEMO_ROSTER.map(t => {
        departments[t.department] = true;
        const periodKinds = {}, resolvedPeriods = {};
        allKeys.forEach(p => {
          const rVal = demoResolveTeacherPeriodOnDate(t, p, day);
          resolvedPeriods[p] = rVal;
          periodKinds[p] = classifyDemoSchedule(rVal);
        });
        return {
          email: t.email, name: t.name, department: t.department, homeroom: t.homeroom, role: t.role || 'TEACHER',
          periods: t.periods, resolvedPeriods, periodKinds,
          subSchedule: typeof demoParseSubAvailability === 'function' ? demoParseSubAvailability(t, day) : null,
          exemption: typeof demoBuildExemption === 'function' ? demoBuildExemption(t, day) : null
        };
      });
      const activeP = typeof demoGetActivePeriodKeys === 'function' ? demoGetActivePeriodKeys() : allKeys.slice(0, 10);
      return {
        dateStr: day, bellCycle: demoResolveBellCycleForDate(day), bellCycleConfig: demoBellCycleConfig,
        periods: activeP, teachers, departments: Object.keys(departments).sort(),
        rosterBackupMeta: typeof demoGetRosterBackupMeta === 'function' ? demoGetRosterBackupMeta() : null
      };
    }`;

const ENGINE_EVALUATE_JS = `    function demoEvaluateTeacher(ctx, email, slot) {
      const flags = [], busyReasons = [], teacher = ctx.roster.byEmail[email];
      const sameDay = ctx.slots.filter(s => s.dateStr === slot.dateStr && s.offerId !== slot.offerId);
      const activeExemption = typeof demoBuildExemption === 'function' ? demoBuildExemption(teacher, slot.dateStr) : null;
      const isExempt = !!(activeExemption && activeExemption.state === 'ACTIVE' && activeExemption.activeOnDate !== false);
      if (isExempt) flags.push({ code: 'STATUS_EXEMPT', label: 'Exempt', message: \`Coverage Exemption (\${activeExemption.label}): \${activeExemption.reason}\` });

      const absInfo = typeof demoEvaluateTeacherHalfDayAbsence === 'function' ? demoEvaluateTeacherHalfDayAbsence(teacher, email, slot, sameDay) : null;
      const absentToday = !!(absInfo && absInfo.absent);
      if (absInfo && absInfo.absent) {
        flags.push({ code: 'STATUS_CONFLICT_BUSY', label: absInfo.shortLabel, message: absInfo.message });
        busyReasons.push(absInfo.message);
      }
      const dup = sameDay.find(s => !s.isOpen && s.period === slot.period && s.coveringEmail === email);
      if (dup) {
        const msg = \`Already covering \${dup.absentTeacher}'s Period \${dup.period} (\${dup.location}).\`;
        flags.push({ code: 'STATUS_CONFLICT_BUSY', label: \`Already Covering (\${dup.absentTeacher})\`, message: msg });
        busyReasons.push(msg);
      }
      let scheduleValue = '', scheduleKind = 'FREE';
      if (teacher) {
        scheduleValue = demoResolveTeacherPeriodOnDate(teacher, slot.period, slot.dateStr);
        scheduleKind = classifyDemoSchedule(scheduleValue);
        if (!absentToday) {
          const customChip = typeof demoFindCustomScheduleChip === 'function' ? demoFindCustomScheduleChip(scheduleValue) : null;
          const claimRule = customChip && customChip.selfClaim ? customChip.selfClaim : null;
          if (scheduleKind === 'CLASS' && claimRule !== 'ALLOW' && claimRule !== 'WARN') {
            const msg = \`Teaching their own class: \${scheduleValue}\`;
            flags.push({ code: 'STATUS_CONFLICT_BUSY', label: slot.period === 'HR' ? \`Has Homeroom (\${scheduleValue})\` : \`Teaching: \${scheduleValue}\`, message: msg });
            busyReasons.push(msg);
          } else if (claimRule === 'BLOCK' || (scheduleKind === 'DUTY_BLOCK' && claimRule !== 'ALLOW' && claimRule !== 'WARN')) {
            const dutyLbl = (customChip && customChip.label) || (String(scheduleValue).toUpperCase().includes('CAF') ? 'Cafeteria Duty' : 'Hall Duty');
            flags.push({ code: 'STATUS_CONFLICT_DUTY', label: dutyLbl, message: \`Scheduled for \${dutyLbl.toLowerCase()} (\${scheduleValue}).\` });
          } else if (claimRule === 'WARN' || (scheduleKind === 'LUNCH' && claimRule !== 'ALLOW')) {
            flags.push({ code: 'STATUS_WARNING_LUNCH', label: (customChip && customChip.label && scheduleKind !== 'LUNCH') ? customChip.label : 'Scheduled Lunch', message: "This is the teacher's scheduled lunch period." });
          }
        }
      }
      const isSub = !!(teacher && (teacher.role === 'SUB' || (teacher.subSchedule && teacher.subSchedule.isSub)));
      const projected = sameDay.filter(s => !s.isOpen && s.coveringEmail === email).length + 1;
      const subMax = Math.max(1, Math.min(16, parseInt((typeof demoPortalSettings !== 'undefined' && demoPortalSettings.subMaxClasses) || '7', 10) || 7));
      if (isSub) {
        if (projected > subMax) flags.push({ code: 'STATUS_WARN_3_CLASSES', label: \`Exceeds Sub Max (\${projected}/\${subMax})\`, message: \`Would be covering \${projected} periods today (exceeds substitute daily max of \${subMax}).\` });
      } else if (projected >= 3) flags.push({ code: 'STATUS_WARN_3_CLASSES', message: \`Would be covering \${projected} classes today.\` });
      else if (projected === 2) flags.push({ code: 'STATUS_WARN_2_CLASSES', message: 'Would be covering 2 classes today.' });

      const codes = flags.map(f => f.code);
      const prio = ['STATUS_CONFLICT_BUSY', 'STATUS_EXEMPT', 'STATUS_CONFLICT_DUTY', 'STATUS_WARN_3_CLASSES', 'STATUS_WARNING_LUNCH', 'STATUS_WARN_2_CLASSES'];
      const code = prio.find(c => codes.includes(c)) || 'STATUS_AVAILABLE';
      const hardBlock = codes.includes('STATUS_CONFLICT_BUSY'), dutyBlock = codes.includes('STATUS_CONFLICT_DUTY');
      const pacing = demoAnalyzePacing(ctx, teacher, email, slot, sameDay);
      const transitions = typeof demoGetTransitionPeriods === 'function' ? demoGetTransitionPeriods(teacher, slot.period, slot.dateStr) : { prevPeriodRoom: null, nextPeriodRoom: null };
      const note = !teacher ? 'Not in roster' : isExempt ? \`Exempt (\${activeExemption.reason})\` : dutyBlock ? 'Scheduled Duty' : scheduleKind === 'PREP' ? 'Available (Prep)' : scheduleKind === 'DUTY_OFFICE' ? 'Available (Office duty)' : 'Available';
      return {
        code, flags, hardBlock, dutyBlock, isExempt, isSub, exemption: isExempt ? activeExemption : null,
        blocking: hardBlock || dutyBlock || isExempt, overridable: isExempt ? true : (!hardBlock && dutyBlock),
        adminOverridable: hardBlock || dutyBlock || isExempt, isDoubleBooked: hardBlock, busyReasons,
        hasWarnings: codes.some(c => ['STATUS_EXEMPT', 'STATUS_WARN_3_CLASSES', 'STATUS_WARNING_LUNCH', 'STATUS_WARN_2_CLASSES'].includes(c)),
        projectedCount: projected, scheduleValue, scheduleKind, prevPeriodRoom: transitions.prevPeriodRoom, nextPeriodRoom: transitions.nextPeriodRoom,
        periods: teacher ? teacher.periods : {}, inRoster: !!teacher, note, pacing
      };
    }`;

module.exports = { ENGINE_CORE_JS, ENGINE_EVALUATE_JS };
