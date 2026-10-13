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
      if (!slot) return { ok: false, status: 'NOT_FOUND', message: 'Coverage slot not found.', data: buildDashboardClient(ctx) };
      const clean = String(reason || '').replace(/[\\r\\n\\t]+/g, ' ').trim().slice(0, 180) || 'Dismissed by administrator';
      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: clean, action: 'SILENCE_ADVISORY', actorEmail: ctx.realUser || ctx.user, actorName: 'Admin' });
      const label = slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period;
      return { ok: true, status: 'SILENCED', message: 'Optimization advisory silenced for ' + label + '.', data: buildDashboardClient(demoGetContext()) };
    };`;

module.exports = { ENGINE_ADVISORY_JS };
