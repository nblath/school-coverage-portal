/**
 * Standalone Demo — Mock google.script.run RPC runtime (`scripts/demo/mock-gas-runtime.js`)
 *
 * Polyfills window.google.script.run so the real Client*.html scripts run unmodified against the in-browser engine.
 * Browser code emitted verbatim into the standalone demo <script> (template-literal escaped: \` and \${ are literal).
 */

const MOCK_GAS_RUNTIME_JS = `    window.google = {
      script: {
        run: {
          withSuccessHandler(success) {
            return {
              withFailureHandler(failure) {
                const call = async (fn, ...args) => {
                  try {
                    const ctx = demoGetContext(fn === 'getDashboardData' ? args[0] : '');
                    let res;
                    if (fn === 'getDashboardData') {
                      res = buildDemoDashboard(ctx);
                    } else if (fn === 'updateCoverageSlotDetails') {
                      res = demoUpdateCoverageSlotDetails(ctx, ...args);
                    } else if (fn === 'getBoardRevision') {
                      res = { ok: true, revision: [demoEventLog.length, DEMO_ROSTER.length, demoPortalSettings.maxPeriods, demoBellCycleConfig.mode, (demoBellCycleConfig.halfDayDates || []).length].join('_') };
                    } else if (fn === 'getMasterScheduleData') {
                      res = demoBuildScheduleResponse(args[0]);
                    } else if (fn === 'getStaffAvailabilityByPeriod') {
                      const [period, dateStr] = args;
                      const day = dateStr || ctx.today;
                      const dummySlot = { dateStr: day, offerId: 'dummy', period: period, absentTeacher: '', location: '' };
                      const availablePrep = [], availableDuty = [], availableOffice = [], availableLunch = [], busyTeaching = [], absentOrCovering = [], exempt = [];
                      DEMO_ROSTER.forEach(t => {
                        const ev = demoEvaluateTeacher(ctx, t.email, dummySlot);
                        const rl = demoScoreCandidateRL(ctx, t.email, ev, dummySlot);
                        const item = { email: t.email, name: t.name, department: t.department, role: t.role || 'TEACHER', subSchedule: typeof demoParseSubAvailability === 'function' ? demoParseSubAvailability(t, day) : null, scheduleValue: ev.scheduleValue, scheduleKind: ev.scheduleKind, evaluation: ev, rl };
                        if (ev.isExempt) exempt.push(item);
                        else if (ev.flags.some(f => f.code === 'STATUS_CONFLICT_BUSY')) {
                          if (ev.flags.some(f => /^Absent|^Already Covering/i.test(f.label || ''))) absentOrCovering.push(item);
                          else if (ev.scheduleKind === 'CLASS') busyTeaching.push(item);
                          else absentOrCovering.push(item);
                        } else if (ev.scheduleKind === 'DUTY_BLOCK') availableDuty.push(item);
                        else if (ev.scheduleKind === 'LUNCH') availableLunch.push(item);
                        else if (ev.scheduleKind === 'DUTY_OFFICE') availableOffice.push(item);
                        else availablePrep.push(item);
                      });
                      const sortByRl = (a, b) => (b.rl.rlScore - a.rl.rlScore) || a.name.localeCompare(b.name);
                      availablePrep.sort(sortByRl); availableOffice.sort(sortByRl); exempt.sort(sortByRl);
                      const openSlots = ctx.slots.filter(s => s.dateStr === day && String(s.period) === String(period) && s.isOpen);
                      res = { period, periodLabel: period === 'HR' ? 'Homeroom' : 'Period ' + period, dateStr: day, bellCycle: demoResolveBellCycleForDate(day), openSlots, availablePrep, availableDuty, availableOffice, availableLunch, busyTeaching, absentOrCovering, exempt };
                    } else if (fn === 'getTeacherScheduleForAbsence') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [teacherEmail, dateStr] = args;
                      const teacher = ctx.roster.byEmail[teacherEmail];
                      const day = dateStr || ctx.today;
                      const incHr = (typeof demoPortalSettings !== 'undefined' && demoPortalSettings.includeHomeroom !== undefined) ? (demoPortalSettings.includeHomeroom !== false) : (typeof demoBellCycleConfig !== 'undefined' ? demoBellCycleConfig.includeHomeroom !== false : true);
                      const maxP = Number((typeof demoPortalSettings !== 'undefined' && demoPortalSettings.maxPeriods) || (typeof demoBellCycleConfig !== 'undefined' && demoBellCycleConfig.maxPeriods) || 9);
                      const activeP = ['HR', '1', '2', '3', '4', '5', '6', '7', '8', '9'].filter(p => (p === 'HR' ? incHr : Number(p) <= maxP));
                      const periods = activeP.map(p => {
                        const val = demoResolveTeacherPeriodOnDate(teacher, p, day), kind = classifyDemoSchedule(val), posted = ctx.slots.some(s => s.dateStr === day && s.period === p && s.absentTeacher === teacher.name), dis = typeof demoIsPeriodDismissedOnDate === 'function' && demoIsPeriodDismissedOnDate(p, day);
                        return { period: p, label: p === 'HR' ? 'Homeroom' : 'Period ' + p, value: p === 'HR' && val ? 'Homeroom - ' + val : val, kind, defaultSelected: !dis && (kind === 'CLASS' || (p === 'HR' && !!val)) && !posted, alreadyPosted: posted, isDismissedHalfDay: !!dis };
                      });
                      res = { teacherName: teacher.name, teacherEmail: teacher.email, department: teacher.department, dateStr: day, periods };
                    } else if (fn === 'createTeacherAbsenceDay') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [absentEmail, dateStr, selectedPeriods, locationNotes, opts = {}] = args;
                      const teacher = ctx.roster.byEmail[absentEmail];
                      let count = 0;
                      selectedPeriods.forEach(p => {
                        const exists = ctx.slots.some(s => s.dateStr === dateStr && s.period === p && s.absentTeacher === teacher.name);
                        if (!exists) {
                          const val = demoResolveTeacherPeriodOnDate(teacher, p, dateStr);
                          const loc = (locationNotes && locationNotes[p]) || (p === 'HR' && val ? 'Homeroom - ' + val : val || \`Period \${p} (\${teacher.name})\`);
                          const offerId = \`\${dateStr}_P\${p}_\${teacher.name.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
                          demoEventLog.push({ timestamp: new Date(), dateStr, offerId, absentTeacher: teacher.name, period: p, location: loc, action: 'OPEN', actorEmail: ctx.user, actorName: 'Admin' });
                          const note = (opts && opts.coverageNotes && opts.coverageNotes[p]) || (opts && opts.coverageNote) || '';
                          if (note) demoEventLog.push({ timestamp: new Date(), dateStr, offerId, absentTeacher: teacher.name, period: p, location: String(note).trim(), action: 'SLOT_NOTE', actorEmail: ctx.user, actorName: 'Admin' });
                          count++;
                        }
                      });
                      res = { ok: true, message: \`Posted \${count} period(s) for \${teacher.name}.\`, data: buildDemoDashboard(demoGetContext()) };
                    } else if (fn === 'createCoverageSlot') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      let [absent, p, loc, d, opts = {}] = args;
                      const day = d || ctx.today;
                      const teacherObj = ctx.roster.byEmail[String(absent || '').toLowerCase()] || ctx.roster.byName[String(absent || '').toLowerCase()];
                      if (teacherObj) { absent = teacherObj.name; if (!loc) loc = teacherObj.periods[p] || ''; }
                      const offerId = \`\${day}_P\${p}_\${absent.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
                      demoEventLog.push({ timestamp: new Date(), dateStr: day, offerId, absentTeacher: absent, period: p, location: loc, action: 'OPEN', actorEmail: ctx.user, actorName: 'Admin' });
                      if (opts && opts.coverageNote) demoEventLog.push({ timestamp: new Date(), dateStr: day, offerId, absentTeacher: absent, period: p, location: String(opts.coverageNote).trim(), action: 'SLOT_NOTE', actorEmail: ctx.user, actorName: 'Admin' });
                      res = { ok: true, message: \`Added Period \${p} coverage for \${absent}.\`, data: buildDashboardClient(demoGetContext()) };
                    } else if (fn === 'claimCoverageSlot') {
                      const [offerId, coveringName, opts = {}] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId), me = ctx.roster.byEmail[ctx.user], name = me ? me.name : (coveringName || 'Portal Admin'), ev = demoEvaluateTeacher(ctx, ctx.user, slot);
                      if (!me && !ctx.isAdmin) {
                        res = { ok: false, status: 'FORBIDDEN', message: 'Only teachers listed on the Master Schedule roster may claim coverage slots.' };
                      } else if (ev.hardBlock) {
                        res = { ok: false, status: 'BLOCKED', message: 'Blocked: ' + ev.flags.map(f => f.message).join(' '), evaluation: ev };
                      } else if (ev.dutyBlock && !ctx.isAdmin) {
                        res = { ok: false, status: 'BLOCKED', message: 'Blocked: Scheduled for cafeteria/hall duty.', evaluation: ev };
                      } else if (ev.flags.length && !opts.acknowledgeWarnings) {
                        res = { ok: false, status: 'NEEDS_CONFIRMATION', message: 'Please confirm warnings.', evaluation: ev };
                      } else {
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'CLAIM', actorEmail: ctx.user, actorName: name });
                        addDemoEmail(ctx.user, \`Coverage Confirmed: \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} (\${slot.dateStr})\`, \`Hi \${name},\\n\\nYou are confirmed to cover for \${slot.absentTeacher} on \${slot.dateStr}, \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} in \${slot.location}.\`, 'CONFIRMATION');
                        res = { ok: true, status: 'CLAIMED', message: \`Confirmed: You are covering \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} on \${slot.dateStr}.\`, data: buildDashboardClient(demoGetContext()), evaluation: ev };
                      }
                    } else if (fn === 'assignCoverageSlot') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId, teacherEmail, opts = {}] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId), teacher = ctx.roster.byEmail[teacherEmail], ev = demoEvaluateTeacher(ctx, teacherEmail, slot);
                      if (((ev.hardBlock || ev.isExempt) && !opts.override) || ((ev.flags.length || ev.dutyBlock) && !opts.acknowledgeWarnings)) {
                        res = { ok: false, status: 'NEEDS_CONFIRMATION', message: (ev.hardBlock ? 'DOUBLE-BOOK WARNING: ' : 'Please confirm: ') + ev.flags.map(f => f.message).join(' '), evaluation: ev, isDoubleBooked: ev.hardBlock };
                      } else {
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'CLAIM', actorEmail: teacherEmail, actorName: teacher.name, assignedByEmail: ctx.realUser || ctx.user, assignedByName: 'Admin' });
                        addDemoEmail(teacherEmail, \`Coverage Confirmed: \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} (\${slot.dateStr})\`, \`Hi \${teacher.name},\\n\\nYou are confirmed to cover for \${slot.absentTeacher} on \${slot.dateStr} in \${slot.location} (Assigned by Admin).\`, 'CONFIRMATION');
                        res = { ok: true, status: 'CLAIMED', message: \`Assigned\${ev.hardBlock ? ' (DOUBLE-BOOKED OVERRIDE)' : ''}: \${teacher.name} is covering \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} on \${slot.dateStr}.\`, data: buildDemoDashboard(demoGetContext()), evaluation: ev, isDoubleBooked: ev.hardBlock };
                      }
                    } else if (fn === 'getAssignmentCandidates') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId);
                      const evalCtx = demoGetContext();
                      const cs = evalCtx.slots.find(s => s.offerId === offerId);
                      if (slot && !slot.isOpen && cs) { cs.isOpen = true; cs.coveringEmail = ''; cs.coveringName = ''; }
                      const evalSlot = cs || slot;
                      const sevMap = { STATUS_AVAILABLE: 0, STATUS_WARN_2_CLASSES: 1, STATUS_WARNING_LUNCH: 2, STATUS_WARN_3_CLASSES: 3, STATUS_CONFLICT_DUTY: 4, STATUS_EXEMPT: 5, STATUS_CONFLICT_BUSY: 6 };
                      const kRank = { PREP: 0, FREE: 1, DUTY_OFFICE: 2 };
                      const candidates = DEMO_ROSTER.map(t => {
                        const evaluation = demoEvaluateTeacher(evalCtx, t.email, evalSlot);
                        const rl = demoScoreCandidateRL(evalCtx, t.email, evaluation, evalSlot);
                        return { email: t.email, name: t.name, department: t.department, isCurrentCoverer: !slot.isOpen && t.email === slot.coveringEmail, evaluation, rl };
                      }).sort((a, b) => {
                        const aS = sevMap[a.evaluation.code] ?? 5, bS = sevMap[b.evaluation.code] ?? 5;
                        if (aS !== bS) return aS - bS;
                        if (aS === 0 && !!a.evaluation.isSub !== !!b.evaluation.isSub) return a.evaluation.isSub ? -1 : 1;
                        const aSt = (!a.evaluation.isSub && a.evaluation.pacing && a.evaluation.pacing.createsLongStreak) ? 1 : 0;
                        const bSt = (!b.evaluation.isSub && b.evaluation.pacing && b.evaluation.pacing.createsLongStreak) ? 1 : 0;
                        return (aSt - bSt) || ((kRank[a.evaluation.scheduleKind] ?? 3) - (kRank[b.evaluation.scheduleKind] ?? 3)) || (a.evaluation.projectedCount - b.evaluation.projectedCount) || (b.rl.rlScore - a.rl.rlScore) || a.name.localeCompare(b.name);
                      });
                      const eligibleTop = candidates.filter(c => !c.evaluation.hardBlock && !c.evaluation.dutyBlock && !c.evaluation.isExempt && !c.isCurrentCoverer);
                      if (!slot.isOpen && typeof demoEvaluateSlotOptimality === 'function') {
                        const adv = demoEvaluateSlotOptimality(ctx, slot);
                        const advIdx = adv && adv.recommendedEmail ? eligibleTop.findIndex(c => c.email.toLowerCase() === adv.recommendedEmail.toLowerCase()) : -1;
                        if (advIdx > 0) eligibleTop.unshift(eligibleTop.splice(advIdx, 1)[0]);
                      }
                      const topRecommended = eligibleTop.slice(0, 3);
                      res = { slot: { ...slot, periodLabel: slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period, isSwap: !slot.isOpen, currentCoveringEmail: slot.coveringEmail || '', currentCoveringName: slot.coveringName || '' }, isSwap: !slot.isOpen, currentCoveringEmail: slot.coveringEmail || '', currentCoveringName: slot.coveringName || '', topRecommended, candidates };
                    } else if (fn === 'requestSlotRelease') {
                      const [offerId, reason] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId);
                      if (!slot || slot.coveringEmail !== ctx.user) throw new Error('Only the covering teacher may request a release.');
                      if (!reason || !String(reason).trim()) {
                        res = { ok: false, status: 'INVALID', message: 'Please provide a reason for requesting out of this coverage.', data: buildDashboardClient(ctx) };
                      } else {
                        const me = ctx.roster.byEmail[ctx.user]; const actorName = me ? me.name : ctx.user;
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: \`\${slot.location} — REASON: \${reason.trim()}\`, action: 'REQUEST_RELEASE', actorEmail: ctx.user, actorName });
                        addDemoEmail('admin@school.edu', \`[Action Required] Coverage Release Request: Period \${slot.period} (\${slot.dateStr})\`, \`\${actorName} requested to be released from Period \${slot.period} (\${slot.location}).\\n\\nReason: \${reason.trim()}\`, 'RELEASE_REQUEST');
                        res = { ok: true, status: 'RELEASE_REQUESTED', message: 'Release request submitted for administrator approval.', data: buildDashboardClient(demoGetContext()) };
                      }
                    } else if (fn === 'cancelSlotReleaseRequest') {
                      const [offerId] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId);
                      if (!slot || (slot.coveringEmail !== ctx.user && !ctx.isAdmin)) throw new Error('Not authorized to cancel this release request.');
                      const me = ctx.roster.byEmail[ctx.user]; const actorName = me ? me.name : ctx.user;
                      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'CANCEL_RELEASE', actorEmail: ctx.user, actorName });
                      res = { ok: true, status: 'CANCELLED_REQUEST', message: \`Withdrew release request for \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period}. You remain scheduled to cover.\`, data: buildDashboardClient(demoGetContext()) };
                    } else if (fn === 'approveSlotRelease') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId);
                      const prevCoverEmail = slot.coveringEmail, prevCoverName = slot.coveringName;
                      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin Approved Release' });
                      const newOffer = \`\${slot.dateStr}_P\${slot.period}_\${slot.absentTeacher.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
                      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'OPEN', actorEmail: ctx.user, actorName: 'System Re-open' });
                      if (prevCoverEmail) addDemoEmail(prevCoverEmail, \`Release Request Approved: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${prevCoverName},\\n\\nYour request to be released from Period \${slot.period} (\${slot.location}) on \${slot.dateStr} has been APPROVED. The slot has been re-opened.\`, 'RELEASE');
                      res = { ok: true, status: 'RELEASED', message: \`Approved release for \${prevCoverName} and re-opened slot with a fresh Offer_ID.\`, data: buildDashboardClient(demoGetContext()) };
                    } else if (fn === 'denySlotRelease') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId, adminNote] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId);
                      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location + (adminNote ? ' — NOTE: ' + adminNote : ''), action: 'DENY_RELEASE', actorEmail: ctx.user, actorName: 'Admin Denied Release' });
                      if (slot.coveringEmail) addDemoEmail(slot.coveringEmail, \`Release Request Update: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${slot.coveringName},\\n\\nYour release request for Period \${slot.period} could not be approved.\${adminNote ? '\\nNote: ' + adminNote : ''}\`, 'RELEASE_DENIED');
                      res = { ok: true, status: 'DENIED', message: \`Denied release request for \${slot.coveringName}.\`, data: buildDashboardClient(demoGetContext()) };
                    } else if (fn === 'releaseCoverageSlot') {
                      if (!ctx.isAdmin) {
                        res = { ok: false, status: 'FORBIDDEN', message: 'Teachers cannot directly remove coverage. Please use "Request Release".', data: buildDashboardClient(ctx) };
                      } else {
                        const [offerId] = args;
                        const slot = ctx.slots.find(s => s.offerId === offerId);
                        if (typeof demoSupersedeQueuedEmails === 'function') demoSupersedeQueuedEmails(slot.offerId);
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin' });
                        const newOffer = \`\${slot.dateStr}_P\${slot.period}_\${slot.absentTeacher.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'OPEN', actorEmail: ctx.user, actorName: 'System Re-open' });
                        res = { ok: true, status: 'RELEASED', message: \`Released \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} (\${slot.absentTeacher}) and re-opened for others.\`, data: buildDashboardClient(demoGetContext()) };
                      }
                    } else if (fn === 'cancelCoverageNeed' || fn === 'cancelCoverageSlot') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId);
                      if (typeof demoSupersedeQueuedEmails === 'function') demoSupersedeQueuedEmails(slot.offerId);
                      demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin Cancel' });
                      res = { ok: true, status: 'CANCELLED', message: \`Removed \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} coverage need for \${slot.absentTeacher}.\`, data: buildDashboardClient(demoGetContext()) };
                    } else if (fn === 'bulkReleaseSlots') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerIds] = args;
                      let releasedCount = 0;
                      (offerIds || []).forEach(id => {
                        const slot = ctx.slots.find(s => s.offerId === id && !s.isOpen);
                        if (slot) {
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin Bulk Release' });
                          const newOffer = \`\${slot.dateStr}_P\${slot.period}_\${slot.absentTeacher.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'OPEN', actorEmail: ctx.user, actorName: 'System Re-open' });
                          releasedCount++;
                        }
                      });
                      res = { ok: true, releasedCount, message: \`Released and re-opened \${releasedCount} covered slot(s).\`, data: buildDashboardClient(demoGetContext()) };
                    } else if (fn === 'bulkCancelNeeds') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerIds] = args;
                      let cancelledCount = 0;
                      (offerIds || []).forEach(id => {
                        const slot = ctx.slots.find(s => s.offerId === id);
                        if (slot) {
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin Bulk Cancel' });
                          cancelledCount++;
                        }
                      });
                      res = { ok: true, cancelledCount, message: \`Removed \${cancelledCount} coverage slot(s).\`, data: buildDashboardClient(demoGetContext()) };
                    } else if (fn === 'autoScheduleCoveragePlan') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [dateStr, offerIds] = args;
                      const day = dateStr || ctx.today;
                      const filterSet = Array.isArray(offerIds) && offerIds.length ? new Set(offerIds) : null;
                      const simCtx = demoGetContext();
                      simCtx.slots = JSON.parse(JSON.stringify(simCtx.slots));
                      const openSlots = simCtx.slots.filter(s => s.dateStr === day && s.isOpen && (!filterSet || filterSet.has(s.offerId)));
                      const plan = [], subMax = Math.max(1, Math.min(16, parseInt((typeof demoPortalSettings !== 'undefined' && demoPortalSettings.subMaxClasses) || '7', 10) || 7));
                      openSlots.forEach(slot => {
                        const scored = DEMO_ROSTER.map(t => {
                          const ev = demoEvaluateTeacher(simCtx, t.email, slot);
                          const rl = demoScoreCandidateRL(simCtx, t.email, ev, slot);
                          return { email: t.email, name: t.name, department: t.department, role: t.role || 'TEACHER', scheduleValue: ev.scheduleValue, evaluation: ev, rl };
                        }).sort((a, b) => (a.evaluation.hardBlock ? 1 : 0) - (b.evaluation.hardBlock ? 1 : 0) || (a.evaluation.dutyBlock ? 1 : 0) - (b.evaluation.dutyBlock ? 1 : 0) || (b.rl.rlScore - a.rl.rlScore) || a.name.localeCompare(b.name));
                        const best = scored.find(c => !c.evaluation.hardBlock && !c.evaluation.dutyBlock && !c.evaluation.isExempt && (c.evaluation.isSub ? c.evaluation.projectedCount <= subMax : (c.evaluation.projectedCount === 1 && !(c.evaluation.pacing && c.evaluation.pacing.createsLongStreak)))) || scored.find(c => !c.evaluation.hardBlock && !c.evaluation.dutyBlock && !c.evaluation.isExempt);
                        if (best) {
                          slot.isOpen = false; slot.coveringEmail = best.email; slot.coveringName = best.name;
                        }
                        const mapCand = c => ({
                          email: c.email, name: c.name, department: c.department, role: c.role || 'TEACHER', isSub: !!c.evaluation.isSub,
                          scheduleValue: c.scheduleValue, scheduleKind: c.evaluation.scheduleKind, rlScore: c.rl.rlScore, matchBadge: c.rl.matchBadge,
                          reasons: c.rl.reasons, pacing: c.rl.pacing, evaluation: c.evaluation
                        });
                        plan.push({
                          offerId: slot.offerId, dateStr: slot.dateStr, period: slot.period,
                          periodLabel: slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period,
                          absentTeacher: slot.absentTeacher, location: slot.location,
                          recommended: best ? mapCand(best) : null,
                          alternatives: scored.filter(c => !c.evaluation.hardBlock && !c.evaluation.isExempt && (!best || c.email !== best.email)).slice(0, 6).map(mapCand),
                          allCandidates: scored.filter(c => !c.evaluation.hardBlock).map(mapCand)
                        });
                      });
                      const proposedCount = plan.filter(p => p.recommended).length;
                      res = { ok: true, dateStr: day, totalOpen: openSlots.length, proposedCount, unfilledCount: openSlots.length - proposedCount, assignments: plan, plan };
                    } else if (fn === 'applyAutoSchedulePlan') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [assignments] = args;
                      let assignedCount = 0;
                      (assignments || []).forEach(item => {
                        const slot = ctx.slots.find(s => s.offerId === item.offerId && s.isOpen);
                        const teacher = ctx.roster.byEmail[item.teacherEmail];
                        if (slot && teacher) {
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'CLAIM', actorEmail: teacher.email, actorName: teacher.name, assignedByEmail: ctx.realUser || ctx.user, assignedByName: 'Admin' });
                          addDemoEmail(teacher.email, \`Coverage Confirmed: \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} (\${slot.dateStr})\`, \`Hi \${teacher.name},\\n\\nYou are confirmed to cover for \${slot.absentTeacher} on \${slot.dateStr} in \${slot.location} (Assigned via Smart RL Auto-Scheduler).\`, 'CONFIRMATION');
                          assignedCount++;
                        }
                      });
                      res = { ok: true, assignedCount, message: \`Auto-scheduled \${assignedCount} coverage assignment(s).\`, data: buildDemoDashboard(demoGetContext()) };
                    } else if (fn === 'saveTeacherScheduleRow') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [tObj] = args;
                      let email = String(tObj.email || '').trim().toLowerCase();
                      const role = ['ADMIN', 'SUB'].includes(String(tObj.role || '').toUpperCase()) ? String(tObj.role).toUpperCase() : 'TEACHER';
                      if (role === 'SUB' && (!email || !email.includes('@'))) {
                        const slug = String(tObj.name || 'sub').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') || 'sub';
                        email = 'sub.' + slug + '@no-email.local';
                      }
                      const existingIdx = DEMO_ROSTER.findIndex(r => r.email.toLowerCase() === email);
                      const rowData = {
                        email, name: tObj.name || email.split('@')[0], department: tObj.department || 'General',
                        homeroom: tObj.homeroom || (tObj.periods && tObj.periods.HR) || '', role,
                        periods: { ...(tObj.periods || {}), HR: tObj.homeroom || (tObj.periods && tObj.periods.HR) || '' }
                      };
                      if (rowData.role === 'SUB') {
                        rowData.exemptStart = tObj.subStart || '';
                        rowData.exemptUntil = tObj.subUntil || '';
                        const days = (Array.isArray(tObj.subDays) && tObj.subDays.length ? tObj.subDays : ['MON', 'TUE', 'WED', 'THU', 'FRI']).join(',');
                        rowData.exemptReason = '[SUB_DAYS:' + days + '] ' + (tObj.subNote || 'Visiting Substitute');
                        rowData.subSchedule = typeof demoParseSubAvailability === 'function' ? demoParseSubAvailability(rowData, ctx.today) : null;
                      }
                      if (rowData.role === 'ADMIN') demoAdmins.add(email);
                      if (existingIdx !== -1) DEMO_ROSTER[existingIdx] = rowData;
                      else DEMO_ROSTER.push(rowData);
                      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'ROSTER_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: rowData.name, period: 'ROSTER', location: \`\${existingIdx !== -1 ? 'Updated' : 'Added'} schedule (\${rowData.department})\`, action: 'ROSTER_EDIT', actorEmail: ctx.realUser, actorName: 'Admin' });
                      window.syncDemoUserSelect(DEMO_ROSTER);
                      res = { ok: true, status: existingIdx !== -1 ? 'UPDATED' : 'ADDED', message: \`\${existingIdx !== -1 ? 'Updated' : 'Added'} schedule for \${rowData.name} (\${email}).\`, scheduleData: demoBuildScheduleResponse() };
                    } else if (fn === 'deleteTeacherScheduleRow') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [email] = args;
                      const clean = String(email || '').trim().toLowerCase();
                      const removed = DEMO_ROSTER.find(r => r.email.toLowerCase() === clean);
                      DEMO_ROSTER = DEMO_ROSTER.filter(r => r.email.toLowerCase() !== clean);
                      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'ROSTER_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: removed ? removed.name : clean, period: 'ROSTER', location: \`Removed \${clean} from Master_Schedule\`, action: 'ROSTER_DELETE', actorEmail: ctx.realUser, actorName: 'Admin' });
                      window.syncDemoUserSelect(DEMO_ROSTER);
                      res = { ok: true, status: 'DELETED', message: \`Removed \${clean} from Master_Schedule.\`, scheduleData: demoBuildScheduleResponse() };
                    } else if (fn === 'previewScheduleImport') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [rawInput] = args;
                      const incoming = demoParseScheduleCsv(rawInput);
                      const added = [], updated = [], unchanged = [];
                      const seenInImport = new Set();
                      incoming.forEach(inc => {
                        if (inc && inc.email) seenInImport.add(inc.email.toLowerCase().trim());
                        const cur = ctx.roster.byEmail[inc.email];
                        if (!cur) {
                          added.push(inc);
                        } else {
                          const diffs = [];
                          if (cur.name !== inc.name) diffs.push({ field: 'Name', before: cur.name, after: inc.name });
                          if (cur.department !== inc.department) diffs.push({ field: 'Department', before: cur.department, after: inc.department });
                          if ((cur.homeroom || '') !== (inc.homeroom || '')) diffs.push({ field: 'Homeroom', before: cur.homeroom || '', after: inc.homeroom || '' });
                          for (let i = 1; i <= 9; i++) {
                            const pk = String(i);
                            if ((cur.periods[pk] || '') !== (inc.periods[pk] || '')) {
                              diffs.push({ field: 'P' + pk, before: cur.periods[pk] || '', after: inc.periods[pk] || '' });
                            }
                          }
                          if (diffs.length) updated.push({ email: inc.email, name: inc.name, department: inc.department, diffs, incoming: inc });
                          else unchanged.push({ email: inc.email, name: inc.name, department: inc.department });
                        }
                      });
                      const removedIfReplace = DEMO_ROSTER
                        .filter(t => !seenInImport.has((t.email || '').toLowerCase().trim()))
                        .map(t => ({ email: t.email, name: t.name, department: t.department }));
                      const removedIfReplaceCount = removedIfReplace.length;
                      res = {
                        ok: true, totalIncoming: incoming.length, existingTotal: DEMO_ROSTER.length,
                        addedCount: added.length, updatedCount: updated.length, unchangedCount: unchanged.length,
                        removedIfReplaceCount, removedIfReplace, added, updated, unchanged,
                        formatInfo: { delimiterLabel: 'CSV / TSV', hasHeader: true, rawRowCount: incoming.length }
                      };
                    } else if (fn === 'applyScheduleImport') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [rawInput, mode] = args;
                      const mergeMode = String(mode || 'MERGE_UPDATE').toUpperCase();
                      const incoming = demoParseScheduleCsv(rawInput);
                      let addedCount = 0, updatedCount = 0, skippedCount = 0;
                      if (mergeMode === 'REPLACE_ALL') {
                        DEMO_ROSTER = incoming;
                        addedCount = incoming.length;
                      } else {
                        incoming.forEach(inc => {
                          const idx = DEMO_ROSTER.findIndex(r => r.email.toLowerCase() === inc.email);
                          if (idx !== -1) {
                            if (mergeMode === 'ADD_ONLY') skippedCount++;
                            else { DEMO_ROSTER[idx] = inc; updatedCount++; }
                          } else {
                            DEMO_ROSTER.push(inc);
                            addedCount++;
                          }
                        });
                      }
                      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'IMPORT_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: 'Master Schedule Import (' + mergeMode + ')', period: 'ROSTER', location: \`\${addedCount} added, \${updatedCount} updated, \${skippedCount} skipped\`, action: 'ROSTER_IMPORT', actorEmail: ctx.realUser, actorName: 'Admin' });
                      window.syncDemoUserSelect(DEMO_ROSTER);
                      res = { ok: true, mode: mergeMode, addedCount, updatedCount, skippedCount, message: \`Import complete (\${mergeMode}): \${addedCount} added, \${updatedCount} updated, \${skippedCount} skipped.\`, scheduleData: demoBuildScheduleResponse() };
                    } else if (fn === 'getAdminManagementData') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      const adminsMap = {};
                      const addEntry = (em, src) => {
                        const clean = em.toLowerCase();
                        if (!adminsMap[clean]) {
                          const t = ctx.roster.byEmail[clean];
                          adminsMap[clean] = { email: clean, name: t ? t.name : (clean === 'admin@school.edu' ? 'Portal Coordinator' : clean), sources: [], removable: clean !== ctx.realUser && clean !== 'owner@school.edu' };
                        }
                        if (!adminsMap[clean].sources.includes(src)) adminsMap[clean].sources.push(src);
                      };
                      addEntry('admin@school.edu', 'Spreadsheet Owner / Bootstrap');
                      demoAdmins.forEach(em => addEntry(em, 'Admin Access List'));
                      DEMO_ROSTER.forEach(t => { if (t.role === 'ADMIN') addEntry(t.email, 'Master_Schedule (Role=ADMIN)'); });
                      res = { currentUser: ctx.realUser, admins: Object.values(adminsMap), bootstrapNote: 'Admins are determined via: (1) Spreadsheet Owner & Editors, (2) ADMIN_EMAILS property, and (3) Column N (Role = ADMIN) in Master_Schedule.' };
                    } else if (fn === 'addPortalAdmin') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      const [targetEmail] = args;
                      const clean = String(targetEmail || '').trim().toLowerCase();
                      demoAdmins.add(clean);
                      const t = DEMO_ROSTER.find(r => r.email.toLowerCase() === clean);
                      if (t) t.role = 'ADMIN';
                      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'RBAC_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: t ? t.name : clean, period: 'RBAC', location: \`Granted portal ADMIN privileges to \${clean}\`, action: 'GRANT_ADMIN', actorEmail: ctx.realUser, actorName: 'Admin' });
                      res = { ok: true, message: \`Granted Administrator privileges to \${clean}.\`, staffData: demoGetStaffAccessData(demoGetContext()) };
                    } else if (fn === 'removePortalAdmin') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      const [targetEmail] = args;
                      const clean = String(targetEmail || '').trim().toLowerCase();
                      demoAdmins.delete(clean);
                      const t = DEMO_ROSTER.find(r => r.email.toLowerCase() === clean);
                      if (t) t.role = 'TEACHER';
                      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'RBAC_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: t ? t.name : clean, period: 'RBAC', location: \`Revoked portal ADMIN privileges from \${clean}\`, action: 'REVOKE_ADMIN', actorEmail: ctx.realUser, actorName: 'Admin' });
                      res = { ok: true, message: \`Removed \${clean} from the portal admin list.\`, staffData: demoGetStaffAccessData(demoGetContext()) };
                    } else if (fn === 'getAdminAnalytics') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      res = demoComputeAnalytics(ctx);
                    } else if (fn === 'getActivityLedger') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const fmtPLabel = p => p === 'HR' ? 'Homeroom' : (p === 'ALL' ? 'All Periods' : (p === 'RBAC' ? 'Permissions' : (p === 'ROSTER' ? 'Master Schedule' : (p === 'SETTINGS' ? 'Settings' : 'Period ' + p))));
                      res = [...demoEventLog].reverse().map(e => {
                        const isAssigned = e.action === 'CLAIM' && e.assignedByEmail;
                        const toSuffix = e.actorEmail && !/@no-email\.local$/i.test(e.actorEmail) ? \` (\${e.actorEmail})\` : '';
                        return {
                          timestamp: e.timestamp.toLocaleTimeString(), dateStr: e.dateStr, offerId: e.offerId,
                          absentTeacher: e.absentTeacher, period: e.period, periodLabel: fmtPLabel(e.period),
                          location: isAssigned ? \`\${e.location ? e.location + ' — ' : ''}Assigned to \${e.actorName || e.actorEmail}\${toSuffix}\` : e.location,
                          action: isAssigned ? 'ASSIGN' : e.action,
                          actorEmail: isAssigned ? e.assignedByEmail : e.actorEmail,
                          actorName: isAssigned ? (e.assignedByName || 'Admin') : e.actorName
                        };
                      });
                    } else if (fn === 'getSystemHealthStatus') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      res = {
                        ok: true, version: '1.0.0', installedSchemaVersion: '1.0.0', updateRepo: 'nblath/school-coverage-portal', timezone: 'America/New_York', today: ctx.today, triggerInstalled: true, teacherCount: DEMO_ROSTER.length,
                        sheets: {
                          'Materialized_View': { exists: true, rows: ctx.slots.length + 1, cols: 7, hidden: false },
                          'Stats_View': { exists: true, rows: DEMO_ROSTER.length + 1, cols: 3, hidden: false },
                          'Master_Schedule': { exists: true, rows: DEMO_ROSTER.length + 1, cols: 14, hidden: false },
                          'Historical_Archive': { exists: true, rows: demoArchive.length + 1, cols: 7, hidden: false },
                          'Event_Log': { exists: true, rows: demoEventLog.length + 1, cols: 9, hidden: true }
                        }
                      };
                    } else if (fn === 'adminRepairWorkbook') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      res = { ok: true, message: 'Workbook repaired: 5 tabs validated, formulas verified, triggers active.' };
                    } else if (fn === 'adminRunArchiveNow') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      res = typeof demoRunArchiveNow === 'function' ? demoRunArchiveNow(ctx) : { ok: true, message: 'Compaction finished: archived past records, compacted ledger.' };
                    } else if (fn === 'getCoverageExportData') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const all = [...demoArchive, ...ctx.slots];
                      res = all.map(s => ({
                        date: s.dateStr, period: s.period, periodLabel: s.period === 'HR' ? 'Homeroom' : 'Period ' + s.period,
                        absentTeacher: s.absentTeacher, location: s.location, status: s.isOpen ? 'OPEN' : 'COVERED',
                        coveringTeacher: s.isOpen ? '' : s.coveringName, coveringEmail: s.isOpen ? '' : s.coveringEmail,
                        department: s.isOpen ? '' : (ctx.roster.byEmail[s.coveringEmail]?.department || '')
                      }));
                    } else if (fn === 'getHistoricalCoverage') {
                      const [targetDate] = args;
                      res = demoArchive.filter(s => !targetDate || s.dateStr === targetDate).map(s => ({
                        ...s, isArchived: true,
                        periodLabel: s.period === 'HR' ? 'Homeroom' : 'Period ' + s.period
                      }));
                    } else if (fn === 'getBellCycleStatus') {
                      const [dateStr] = args;
                      res = { config: demoBellCycleConfig, status: demoResolveBellCycleForDate(dateStr || ctx.today) };
                    } else if (fn === 'setBellCycleConfig') {
                      if (!ctx.isAdmin && !ctx.isRealAdmin) throw new Error('Admin access required.');
                      const [cfgObj] = args;
                      demoBellCycleConfig = { ...demoBellCycleConfig, ...(cfgObj || {}), dateOverrides: { ...(demoBellCycleConfig.dateOverrides || {}), ...((cfgObj && cfgObj.dateOverrides) || {}) } };
                      if (cfgObj && Array.isArray(cfgObj.skipDates)) demoBellCycleConfig.skipDates = cfgObj.skipDates.slice();
                      if (cfgObj && cfgObj.toggleHalfDayDate) {
                        const tDate = String(cfgObj.toggleHalfDayDate).trim(), existing = Array.isArray(demoBellCycleConfig.halfDayDates) ? demoBellCycleConfig.halfDayDates.slice() : [], idx = existing.indexOf(tDate);
                        if (idx !== -1) existing.splice(idx, 1); else existing.push(tDate);
                        demoBellCycleConfig.halfDayDates = existing.sort();
                      }
                      if (typeof demoPortalSettings !== 'undefined') {
                        demoPortalSettings = { ...demoPortalSettings, bellCycleMode: demoBellCycleConfig.mode, bellAnchorDate: demoBellCycleConfig.anchorDate, bellAnchorCycle: demoBellCycleConfig.anchorCycle, maxPeriods: String(demoBellCycleConfig.maxPeriods || '9'), includeHomeroom: demoBellCycleConfig.includeHomeroom !== false, halfDayMaxPeriod: demoBellCycleConfig.halfDayMaxPeriod, halfDayDismissalMode: demoBellCycleConfig.halfDayDismissalMode };
                      }
                      const evt = { timestamp: new Date(), dateStr: ctx.today, offerId: 'BELL_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: 'Bell Schedule Cycle', period: 'SETTINGS', location: \`Mode=\${demoBellCycleConfig.mode}, Anchor=\${demoBellCycleConfig.anchorDate}:\${demoBellCycleConfig.anchorCycle}\`, action: 'SETTINGS_UPDATE', actorEmail: ctx.realUser, actorName: 'Admin' };
                      demoEventLog.push(evt);
                      if (typeof demoLedger !== 'undefined' && Array.isArray(demoLedger) && demoLedger !== demoEventLog) demoLedger.push(evt);
                      res = { ok: true, status: 'BELL_CYCLE_UPDATED', message: 'Updated bell schedule rotation settings.', data: buildDemoDashboard(ctx) };
                    } else if (typeof DEMO_EXTRA_RPC === 'object' && DEMO_EXTRA_RPC[fn]) {
                      res = DEMO_EXTRA_RPC[fn](ctx, ...args);
                    }
                    setTimeout(() => (success || console.log)(res), fn === 'getBoardRevision' ? 20 : 140);
                  } catch (err) {
                    setTimeout(() => (failure || console.error)(err), 40);
                  }
                };
                return new Proxy({}, { get: (target, prop) => (...args) => call(prop, ...args) });
              }
            };
          }
        }
      }
    };`;

module.exports = { MOCK_GAS_RUNTIME_JS };
