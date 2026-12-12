/**
 * Standalone Demo — Non-optimal coverage advisories & silencing (`scripts/demo/engine-advisory.js`)
 *
 * Mirrors `evaluateSlotOptimality_` / `silenceOptimizationAdvisory` in AutoScheduler.gs.
 * Browser code emitted verbatim into the standalone demo <script> (template-literal escaped).
 * Silences are event-sourced from `demoEventLog` (SILENCE_ADVISORY rows), so demo reset clears them.
 */

const ENGINE_ADVISORY_JS = `    function demoSilencedAdvisories() {
      const map = {};
      demoEventLog.forEach(e => {
        if (e.action !== 'SILENCE_ADVISORY') return;
        map[e.offerId] = { offerId: e.offerId, reason: e.location || '', actorEmail: e.actorEmail, actorName: e.actorName, silencedAt: new Date(e.timestamp).toLocaleString() };
      });
      return map;
    }

    function demoEvaluateSlotOptimality(ctx, slot, excludeEmailsSet) {
      if (!slot || slot.isOpen || !slot.coveringEmail) return null;
      const openSim = Object.assign({}, slot, { isOpen: true, coveringEmail: 'OPEN', coveringName: 'Unassigned' });
      const simCtx = Object.assign({}, ctx, { slots: ctx.slots.map(s => s.offerId === slot.offerId ? openSim : s) });
      const cur = demoEvaluateTeacher(simCtx, slot.coveringEmail, openSim);
      const curRl = demoScoreCandidateRL(simCtx, slot.coveringEmail, cur, openSim);

      const currIsSub = !!cur.isSub;
      const subMax = Math.max(1, Math.min(16, parseInt((typeof demoPortalSettings !== 'undefined' && demoPortalSettings.subMaxClasses) || '7', 10) || 7));
      const allowLunchAlt = cur.scheduleKind === 'LUNCH' || cur.hardBlock || cur.dutyBlock || cur.isExempt;
      let best = null;
      ctx.roster.list.forEach(t => {
        const emLow = t.email.toLowerCase();
        if (emLow === slot.coveringEmail.toLowerCase() || (excludeEmailsSet && excludeEmailsSet[emLow])) return;
        const ev = demoEvaluateTeacher(simCtx, t.email, openSim);
        if (ev.hardBlock || ev.dutyBlock || ev.isExempt) return;
        if (ev.isSub ? ev.projectedCount > subMax : ev.projectedCount !== 1) return;
        if ((!ev.isSub && ev.pacing && ev.pacing.createsLongStreak) || (ev.scheduleKind === 'LUNCH' && !allowLunchAlt)) return;
        const rl = demoScoreCandidateRL(simCtx, t.email, ev, openSim);
        const betterSub = (ev.isSub && ev.scheduleKind !== 'LUNCH') && !(best && best.ev.isSub && best.ev.scheduleKind !== 'LUNCH');
        const sameSubTier = (!!(ev.isSub && ev.scheduleKind !== 'LUNCH')) === (!!(best && best.ev.isSub && best.ev.scheduleKind !== 'LUNCH'));
        const tieBetter = best && sameSubTier && rl.rlScore === best.rl.rlScore &&
          ((ev.scheduleKind === 'PREP' && best.ev.scheduleKind !== 'PREP') ||
           (ev.scheduleKind === best.ev.scheduleKind && t.name.localeCompare(best.teacher.name) < 0));
        if (!best || betterSub || (sameSubTier && (rl.rlScore > best.rl.rlScore || tieBetter))) best = { teacher: t, ev, rl };
      });
      if (!best) return null;

      const p = cur.pacing || {};
      const issues = [];
      if (cur.hardBlock) issues.push('Current teacher is double-booked (' + (cur.scheduleValue || 'teaching/covering') + ')');
      if (cur.isExempt) issues.push('Current teacher has an active coverage exemption');
      if (currIsSub && cur.projectedCount > subMax) issues.push('Current substitute is covering ' + cur.projectedCount + ' periods today (exceeds substitute max of ' + subMax + ')');
      if (!currIsSub && cur.projectedCount >= 3) issues.push('Current teacher is covering ' + cur.projectedCount + ' classes today');
      if (!currIsSub && p.streakWithSlot >= 5) issues.push('Creates a ' + p.streakWithSlot + '-period back-to-back marathon (' + p.streakRangeLabel + ') without a break');
      if (cur.dutyBlock) issues.push('Current teacher is pulled from Cafeteria/Hall Duty');
      const lunchFixable = cur.scheduleKind === 'LUNCH' && best.ev.scheduleKind !== 'LUNCH';
      if (lunchFixable) issues.push("Covers during current teacher's scheduled Lunch");
      if (!currIsSub && cur.projectedCount === 2) issues.push('Current teacher is covering a 2nd class today');
      if (!currIsSub && p.streakWithSlot === 4) issues.push('Creates a 4-period back-to-back streak (' + p.streakRangeLabel + ') without a break');
      if (!currIsSub && p.losesLastPrep) issues.push("Uses current teacher's only Prep period today");
      const subAvailableSwap = !currIsSub && best.ev.isSub && best.ev.scheduleKind !== 'LUNCH';
      if (subAvailableSwap) {
        const teacherBreakLabel = cur.scheduleKind === 'LUNCH' ? 'Lunch' : (cur.scheduleKind === 'PREP' ? 'Prep period' : 'schedule');
        issues.push('Building substitute ' + best.teacher.name + ' is unassigned this period — swap to preserve ' + (slot.coveringName || 'teacher') + "'s " + teacherBreakLabel);
      }

      const delta = best.rl.rlScore - curRl.rlScore;
      let severity = null;
      if (cur.hardBlock || cur.isExempt || (currIsSub ? cur.projectedCount > subMax : (cur.projectedCount >= 3 || p.streakWithSlot >= 5))) severity = 'HIGH';
      else if (subAvailableSwap || ((cur.dutyBlock || lunchFixable || (!currIsSub && (cur.projectedCount === 2 || p.streakWithSlot === 4 || p.losesLastPrep))) && delta >= 8)) severity = 'MEDIUM';
      else if (delta >= 18) severity = 'LOW';
      else return null;
      if (severity === 'LOW' && !issues.length) issues.push('Stronger department/pacing match available (+' + delta + '% RL affinity)');

      return {
        offerId: slot.offerId, severity, severityRank: severity === 'HIGH' ? 3 : (severity === 'MEDIUM' ? 2 : 1),
        isSubSwap: !!subAvailableSwap,
        currentEmail: slot.coveringEmail, currentName: slot.coveringName, currentScore: curRl.rlScore,
        recommendedEmail: best.teacher.email, recommendedName: best.teacher.name, recommendedDept: best.teacher.department,
        recommendedScore: best.rl.rlScore, scoreDelta: delta, issues,
        whyBetter: (best.rl.reasons || []).slice(0, 3),
        summary: subAvailableSwap
          ? ('Building substitute ' + best.teacher.name + ' is unassigned this period — swap to free up ' + (slot.coveringName || 'teacher') + '.')
          : (issues[0] + ' — ' + best.teacher.name + ' is available (' + (best.ev.scheduleValue || 'Prep') + ', ' + best.rl.rlScore + '% vs ' + curRl.rlScore + '%).')
      };
    }

    function demoAttachAdvisories(ctx, slots) {
      if (!ctx.isAdmin) return slots;
      const silenced = demoSilencedAdvisories();
      const advisedInPeriod = {};
      slots.forEach(out => {
        if (out.isOpen || out.dateStr < ctx.today) return;
        if (silenced[out.offerId]) { out.silencedAdvisory = silenced[out.offerId]; return; }
        const src = ctx.slots.find(s => s.offerId === out.offerId);
        const pKey = out.dateStr + '|' + out.period;
        if (!advisedInPeriod[pKey]) advisedInPeriod[pKey] = {};
        out.optimizationAdvisory = src ? demoEvaluateSlotOptimality(ctx, src, advisedInPeriod[pKey]) : null;
        if (out.optimizationAdvisory && out.optimizationAdvisory.recommendedEmail) {
          advisedInPeriod[pKey][out.optimizationAdvisory.recommendedEmail.toLowerCase()] = true;
        }
      });
      return slots;
    }

    DEMO_EXTRA_RPC.silenceOptimizationAdvisory = function (ctx, offerId, reason) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      const slot = ctx.slots.find(s => s.offerId === String(offerId || ''));
      if (!slot) return { ok: false, status: 'NOT_FOUND', message: 'Coverage slot not found.', data: buildDemoDashboard(ctx) };
      const clean = String(reason || '').replace(/[\\r\\n\\t]+/g, ' ').trim().slice(0, 180) || 'Dismissed by administrator';
      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: clean, action: 'SILENCE_ADVISORY', actorEmail: ctx.realUser || ctx.user, actorName: 'Admin' });
      const label = slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period;
      return { ok: true, status: 'SILENCED', message: 'Optimization advisory silenced for ' + label + '.', data: buildDemoDashboard(demoGetContext()) };
    };

    DEMO_EXTRA_RPC.autoScheduleCoveragePlan = function(ctx, dateStr, offerIds) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      const day = dateStr || ctx.today;
      const filterSet = Array.isArray(offerIds) && offerIds.length ? new Set(offerIds) : null;
      const simCtx = demoGetContext();
      simCtx.slots = JSON.parse(JSON.stringify(simCtx.slots));
      const openSlots = simCtx.slots.filter(s => s.dateStr === day && s.isOpen && (!filterSet || filterSet.has(s.offerId)));
      const subMax = Math.max(1, Math.min(16, parseInt((typeof demoPortalSettings !== 'undefined' && demoPortalSettings.subMaxClasses) || '7', 10) || 7));
      const chipRule = ev => {
        const ch = demoFindCustomScheduleChip(ev.scheduleValue);
        if (ch && ch.autoSchedule) return ch.autoSchedule;
        return ev.scheduleKind === 'LUNCH' ? 'AVOID' : (ev.dutyBlock ? 'EXCLUDE' : 'PREFER');
      };
      const sortEv = (a, b) => {
        const dA = (a.evaluation.hardBlock || a.evaluation.isExempt || a.evaluation.dutyBlock || chipRule(a.evaluation) === 'EXCLUDE') ? 1 : 0;
        const dB = (b.evaluation.hardBlock || b.evaluation.isExempt || b.evaluation.dutyBlock || chipRule(b.evaluation) === 'EXCLUDE') ? 1 : 0;
        if (dA !== dB) return dA - dB;
        const avA = (a.evaluation.scheduleKind === 'LUNCH' || chipRule(a.evaluation) === 'AVOID') ? 1 : 0;
        const avB = (b.evaluation.scheduleKind === 'LUNCH' || chipRule(b.evaluation) === 'AVOID') ? 1 : 0;
        if (avA !== avB) return avA - avB;
        const sA = (a.evaluation.isSub && a.evaluation.projectedCount <= subMax) ? 1 : 0;
        const sB = (b.evaluation.isSub && b.evaluation.projectedCount <= subMax) ? 1 : 0;
        if (sA !== sB) return sB - sA;
        if (a.evaluation.projectedCount !== b.evaluation.projectedCount) return a.evaluation.projectedCount - b.evaluation.projectedCount;
        const lA = (a.rl.pacing && a.rl.pacing.createsLongStreak) ? 1 : 0, lB = (b.rl.pacing && b.rl.pacing.createsLongStreak) ? 1 : 0;
        return (lA - lB) || (b.rl.rlScore - a.rl.rlScore) || a.name.localeCompare(b.name);
      };
      const plan = openSlots.map(slot => {
        const scored = DEMO_ROSTER.map(t => {
          const ev = demoEvaluateTeacher(simCtx, t.email, slot);
          return { email: t.email, name: t.name, department: t.department, role: t.role || 'TEACHER', scheduleValue: ev.scheduleValue, evaluation: ev, rl: demoScoreCandidateRL(simCtx, t.email, ev, slot) };
        }).sort(sortEv);
        const eligible = scored.filter(c => !c.evaluation.hardBlock && !c.evaluation.isExempt && chipRule(c.evaluation) !== 'EXCLUDE');
        const best = eligible.find(c => !c.evaluation.dutyBlock && (c.evaluation.isSub ? c.evaluation.projectedCount <= subMax : (c.evaluation.projectedCount === 1 && !(c.evaluation.pacing && c.evaluation.pacing.createsLongStreak)))) || eligible[0] || null;
        if (best) { slot.isOpen = false; slot.coveringEmail = best.email; slot.coveringName = best.name; }
        const mapCand = c => ({
          email: c.email, name: c.name, department: c.department, role: c.role || 'TEACHER', isSub: !!c.evaluation.isSub,
          scheduleValue: c.scheduleValue, scheduleKind: c.evaluation.scheduleKind, rlScore: c.rl.rlScore, matchBadge: c.rl.matchBadge,
          reasons: c.rl.reasons, pacing: c.rl.pacing, hardBlock: !!c.evaluation.hardBlock, dutyBlock: !!c.evaluation.dutyBlock,
          isExempt: !!c.evaluation.isExempt, exemption: c.evaluation.exemption || null, periods: c.evaluation.periods || {}, evaluation: c.evaluation
        });
        const rec = best ? mapCand(best) : null;
        return {
          offerId: slot.offerId, dateStr: slot.dateStr, period: slot.period, periodLabel: slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period,
          absentTeacher: slot.absentTeacher, location: slot.location, status: rec ? 'ASSIGNED' : 'NO_CANDIDATE', selected: !!rec,
          assignedTeacher: rec, recommended: rec, rlScore: rec ? rec.rlScore : 0, matchBadge: rec ? rec.matchBadge : 'NO CANDIDATE',
          alternatives: eligible.filter(c => !best || c.email !== best.email).slice(0, 6).map(mapCand),
          allCandidates: scored.map(mapCand)
        };
      });
      const assigned = plan.filter(p => p.recommended);
      const avgRlScore = assigned.length ? Math.round(assigned.reduce((s, a) => s + a.rlScore, 0) / assigned.length) : 0;
      const teachersUsed = new Set(assigned.map(a => a.recommended.email)).size;
      return { ok: true, dateStr: day, totalSlots: openSlots.length, totalOpen: openSlots.length, assignedCount: assigned.length, proposedCount: assigned.length, unassignedCount: openSlots.length - assigned.length, avgRlScore, teachersUsed, assignments: plan, plan };
    };

    DEMO_EXTRA_RPC.applyAutoSchedulePlan = function(ctx, assignments, options) {
      if (!ctx.isAdmin) throw new Error('Admin access required.');
      const opts = options || {}, simCtx = demoGetContext();
      simCtx.slots = JSON.parse(JSON.stringify(simCtx.slots));
      const results = [];
      let assignedCount = 0;
      (assignments || []).forEach(item => {
        const offerId = String(item && item.offerId || '');
        const simSlot = simCtx.slots.find(s => s.offerId === offerId && s.isOpen);
        const email = String((item && (item.teacherEmail || (item.assignedTeacher && item.assignedTeacher.email))) || '').trim().toLowerCase();
        const teacher = simCtx.roster.byEmail[email];
        if (!simSlot || !teacher) { results.push({ offerId, ok: false, error: !simSlot ? 'Slot is no longer open' : 'Teacher not found' }); return; }
        const ev = demoEvaluateTeacher(simCtx, teacher.email, simSlot);
        const allowHard = !!(item.override === true && (opts.acknowledgeWarnings || item.acknowledgeWarnings));
        const allowDuty = !!(item.override === true || opts.acknowledgeWarnings || item.acknowledgeWarnings);
        if (((ev.hardBlock || ev.isExempt) && !allowHard) || (ev.dutyBlock && !allowDuty)) {
          results.push({ offerId, ok: false, error: ev.isExempt ? 'Teacher is exempt' : (ev.hardBlock ? 'Conflict / double-booked' : 'Duty conflict requires confirmation') });
          return;
        }
        simSlot.isOpen = false; simSlot.coveringEmail = teacher.email; simSlot.coveringName = teacher.name;
        demoEventLog.push({ timestamp: new Date(), dateStr: simSlot.dateStr, offerId: simSlot.offerId, absentTeacher: simSlot.absentTeacher, period: simSlot.period, location: simSlot.location, action: 'CLAIM', actorEmail: teacher.email, actorName: teacher.name, assignedByEmail: ctx.realUser || ctx.user, assignedByName: 'Admin' });
        demoQueueOrRecordEmail(teacher.email, \`Coverage Confirmed: \${simSlot.period === 'HR' ? 'Homeroom' : 'Period ' + simSlot.period} (\${simSlot.dateStr})\`, \`Hi \${teacher.name},\\n\\nYou are confirmed to cover for \${simSlot.absentTeacher} on \${simSlot.dateStr} in \${simSlot.location} (Assigned via Smart RL Auto-Scheduler).\`, 'CONFIRMATION', simSlot.offerId);
        results.push({ offerId, ok: true, teacherName: teacher.name });
        assignedCount++;
      });
      return { ok: assignedCount > 0, status: assignedCount > 0 ? 'PLAN_APPLIED' : 'CONFLICT', assignedCount, successCount: assignedCount, totalRequested: (assignments || []).length, results, message: \`Auto-scheduled \${assignedCount} of \${(assignments || []).length} coverage slot(s).\`, data: buildDemoDashboard(demoGetContext()) };
    };`;

module.exports = { ENGINE_ADVISORY_JS };
