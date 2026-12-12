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
                      if (ctx.realUser && typeof demoIsEmailDomainAllowed === 'function' && !demoIsEmailDomainAllowed(ctx.realUser) && !ctx.isRealAdmin && !ctx.roster.byEmail[ctx.realUser]) {
                        throw new Error('Access denied: This portal is restricted to allowed domains.');
                      }
                      res = buildDemoDashboard(ctx);
                    } else if (typeof DEMO_EXTRA_RPC === 'object' && DEMO_EXTRA_RPC[fn]) {
                      res = DEMO_EXTRA_RPC[fn](ctx, ...args);
                    } else if (fn === 'updateCoverageSlotDetails') {
                      res = demoUpdateCoverageSlotDetails(ctx, ...args);
                    } else if (fn === 'getBoardRevision') {
                      res = { ok: true, revision: [demoEventLog.length, DEMO_ROSTER.length, demoPortalSettings.maxPeriods, demoBellCycleConfig.mode, (demoBellCycleConfig.halfDayDates || []).length].join('_') };
                    } else if (fn === 'getMasterScheduleData') {
                      if (!ctx.permissions.includes(PERMISSIONS.VIEW_MASTER_SCHEDULE)) throw new Error('Access denied: VIEW_MASTER_SCHEDULE permission required.');
                      res = demoBuildScheduleResponse(args[0]);
                    } else if (fn === 'getStaffAvailabilityByPeriod') {
                      if (!ctx.permissions.includes(PERMISSIONS.VIEW_AVAILABILITY_FINDER)) throw new Error('Access denied: VIEW_AVAILABILITY_FINDER permission required.');
                      const [period, dateStr] = args, day = dateStr || ctx.today;
                      const dummySlot = { dateStr: day, offerId: 'dummy', period: period, absentTeacher: '', location: '' };
                      const availablePrep = [], availableDuty = [], availableOffice = [], availableLunch = [], busyTeaching = [], absentOrCovering = [], exempt = [];
                      DEMO_ROSTER.forEach(t => {
                        const ev = demoEvaluateTeacher(ctx, t.email, dummySlot), rl = demoScoreCandidateRL(ctx, t.email, ev, dummySlot);
                        const item = { email: t.email, name: t.name, department: t.department, role: t.role || 'TEACHER', subSchedule: typeof demoParseSubAvailability === 'function' ? demoParseSubAvailability(t, day) : null, scheduleValue: ev.scheduleValue, scheduleKind: ev.scheduleKind, evaluation: ev, rl };
                        if (ev.isExempt) exempt.push(item);
                        else if (ev.flags.some(f => f.code === 'STATUS_CONFLICT_BUSY')) {
                          if (ev.flags.some(f => /^Absent|^Already Covering/i.test(f.label || ''))) absentOrCovering.push(item);
                          else if (ev.scheduleKind === 'CLASS') busyTeaching.push(item);
                          else absentOrCovering.push(item);
                        } else if (ev.dutyBlock || ev.scheduleKind === 'DUTY_BLOCK') availableDuty.push(item);
                        else if (ev.scheduleKind === 'LUNCH') availableLunch.push(item);
                        else if (ev.scheduleKind === 'DUTY_OFFICE') availableOffice.push(item);
                        else availablePrep.push(item);
                      });
                      const sortByRl = (a, b) => (b.rl.rlScore - a.rl.rlScore) || a.name.localeCompare(b.name);
                      [availablePrep, availableOffice, availableDuty, availableLunch, busyTeaching, exempt].forEach(l => l.sort(sortByRl));
                      const openSlots = ctx.slots.filter(s => s.dateStr === day && String(s.period) === String(period) && s.isOpen);
                      res = { period, periodLabel: period === 'HR' ? 'Homeroom' : 'Period ' + period, dateStr: day, bellCycle: demoResolveBellCycleForDate(day), openSlots, availablePrep, availableDuty, availableOffice, availableLunch, busyTeaching, absentOrCovering, exempt };
                    } else if (fn === 'getTeacherScheduleForAbsence') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [teacherEmail, dateStr] = args, key = String(teacherEmail || '').trim().toLowerCase();
                      const teacher = ctx.roster.byEmail[key] || ctx.roster.byName[key];
                      if (!teacher) throw new Error('Teacher not found in Master_Schedule: ' + teacherEmail);
                      const day = dateStr || ctx.today;
                      const activeP = typeof demoGetActivePeriodKeys === 'function' ? demoGetActivePeriodKeys() : ['HR', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
                      const periods = activeP.map(p => {
                        const val = demoResolveTeacherPeriodOnDate(teacher, p, day), kind = classifyDemoSchedule(val), posted = ctx.slots.some(s => s.dateStr === day && s.period === p && s.absentTeacher === teacher.name), dis = typeof demoIsPeriodDismissedOnDate === 'function' && demoIsPeriodDismissedOnDate(p, day);
                        return { period: p, label: p === 'HR' ? 'Homeroom' : 'Period ' + p, value: p === 'HR' && val ? 'Homeroom - ' + val : val, kind, defaultSelected: !dis && (kind === 'CLASS' || (p === 'HR' && !!val)) && !posted, alreadyPosted: posted, isDismissedHalfDay: !!dis };
                      });
                      res = { teacherName: teacher.name, teacherEmail: teacher.email, department: teacher.department, dateStr: day, bellCycle: demoResolveBellCycleForDate(day), periods };
                    } else if (fn === 'createTeacherAbsenceDay') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [absentEmail, dateStr, selectedPeriods, locationNotes, opts = {}] = args;
                      const key = String(absentEmail || '').trim().toLowerCase(), teacher = ctx.roster.byEmail[key] || ctx.roster.byName[key];
                      if (!teacher) res = { ok: false, status: 'INVALID', message: 'Absent teacher must be in Master_Schedule.', data: buildDemoDashboard(ctx) };
                      else if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(String(dateStr || ''))) res = { ok: false, status: 'INVALID', message: 'Invalid date: ' + dateStr, data: buildDemoDashboard(ctx) };
                      else if (dateStr < ctx.today) res = { ok: false, status: 'INVALID', message: 'Cannot post an absence for a past date.', data: buildDemoDashboard(ctx) };
                      else if ((opts.checkWeekend === true || (dateStr !== ctx.today && opts.checkWeekend !== false)) && !opts.acknowledgeWeekend && demoPortalSettings.weekendWarningEnabled !== false && typeof demoIsWeekend === 'function' && demoIsWeekend(dateStr)) {
                        res = { ok: false, status: 'NEEDS_CONFIRMATION', reason: 'WEEKEND', isWeekendWarning: true, dateStr, message: dateStr + ' falls on a weekend. Are you sure you want to post coverage for a weekend date?', data: buildDemoDashboard(ctx) };
                      } else {
                        const normP = p => { const s = String(p || '').trim().toUpperCase(); return (s === 'HR' || s === 'HOMEROOM' || s === '0') ? 'HR' : (s.match(/\\d+/) ? s.match(/\\d+/)[0] : s); };
                        const uniq = Array.from(new Set((selectedPeriods || []).map(normP).filter(Boolean)));
                        let count = 0;
                        uniq.forEach(p => {
                          if (!ctx.slots.some(s => s.dateStr === dateStr && s.period === p && s.absentTeacher === teacher.name)) {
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
                      }
                    } else if (fn === 'createCoverageSlot') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      let [absent, p, loc, d, opts = {}] = args;
                      const day = d ? String(d).trim() : ctx.today;
                      const pNorm = String(p || '').trim().toUpperCase();
                      const pKey = (pNorm === 'HR' || pNorm === 'HOMEROOM' || pNorm === '0') ? 'HR' : (pNorm.match(/\\d+/) ? pNorm.match(/\\d+/)[0] : pNorm);
                      if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(day) || day < ctx.today) {
                        res = { ok: false, status: 'INVALID', message: day < ctx.today ? 'Cannot post coverage for a past date.' : ('Invalid date: ' + day), data: buildDemoDashboard(ctx) };
                      } else if ((opts.checkWeekend === true || (day !== ctx.today && opts.checkWeekend !== false)) && !opts.acknowledgeWeekend && demoPortalSettings.weekendWarningEnabled !== false && typeof demoIsWeekend === 'function' && demoIsWeekend(day)) {
                        res = { ok: false, status: 'NEEDS_CONFIRMATION', reason: 'WEEKEND', isWeekendWarning: true, dateStr: day, message: day + ' falls on a weekend. Are you sure you want to post coverage for a weekend date?', data: buildDemoDashboard(ctx) };
                      } else {
                        const tKey = String(absent || '').trim().toLowerCase(), teacherObj = ctx.roster.byEmail[tKey] || ctx.roster.byName[tKey];
                        if (teacherObj) { absent = teacherObj.name; if (!loc) { const v = demoResolveTeacherPeriodOnDate(teacherObj, pKey, day); loc = pKey === 'HR' ? (v ? 'Homeroom - ' + v : 'Homeroom') : (v || \`Period \${pKey} (\${absent})\`); } }
                        if (!String(absent || '').trim() || !String(loc || '').trim()) {
                          res = { ok: false, status: 'INVALID', message: 'Please enter both Absent Teacher and Location.', data: buildDemoDashboard(ctx) };
                        } else {
                          const offerId = \`\${day}_P\${pKey}_\${String(absent).replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
                          demoEventLog.push({ timestamp: new Date(), dateStr: day, offerId, absentTeacher: absent, period: pKey, location: loc, action: 'OPEN', actorEmail: ctx.user, actorName: 'Admin' });
                          if (opts && opts.coverageNote) demoEventLog.push({ timestamp: new Date(), dateStr: day, offerId, absentTeacher: absent, period: pKey, location: String(opts.coverageNote).trim(), action: 'SLOT_NOTE', actorEmail: ctx.user, actorName: 'Admin' });
                          res = { ok: true, message: \`Added \${pKey === 'HR' ? 'Homeroom' : 'Period ' + pKey} coverage for \${absent}.\`, data: buildDemoDashboard(demoGetContext()) };
                        }
                      }
                    } else if (fn === 'claimCoverageSlot') {
                      const [offerId, coveringName, opts = {}] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId), me = ctx.roster.byEmail[ctx.user];
                      if (!me && !ctx.isAdmin) res = { ok: false, status: 'FORBIDDEN', message: 'Only teachers listed on the Master Schedule roster may claim coverage slots.', data: buildDemoDashboard(ctx) };
                      else if (!slot) res = { ok: false, status: 'EXPIRED', message: 'This coverage request is no longer active.', data: buildDemoDashboard(ctx) };
                      else if (!slot.isOpen) res = { ok: false, status: 'CONFLICT', message: 'Already covered by ' + slot.coveringName + '.', data: buildDemoDashboard(ctx) };
                      else {
                        const name = me ? me.name : (coveringName || 'Portal Admin'), ev = demoEvaluateTeacher(ctx, ctx.user, slot);
                        if (ev.hardBlock && !ctx.isAdmin) res = { ok: false, status: 'BLOCKED', message: 'Blocked: ' + ev.flags.map(f => f.message).join(' '), evaluation: ev };
                        else if (ev.isExempt && !ctx.isAdmin) res = { ok: false, status: 'BLOCKED', message: 'Blocked: Active coverage exemption.', evaluation: ev };
                        else if (ev.dutyBlock && !ctx.isAdmin) res = { ok: false, status: 'BLOCKED', message: 'Blocked: Scheduled for cafeteria/hall duty.', evaluation: ev };
                        else if (ctx.isAdmin && (ev.hardBlock || ev.isExempt) && !opts.override && !opts.acknowledgeWarnings) res = { ok: false, status: 'NEEDS_CONFIRMATION', message: 'DOUBLE-BOOK / EXEMPTION WARNING: ' + ev.flags.map(f => f.message).join(' '), evaluation: ev, isDoubleBooked: ev.hardBlock };
                        else if (ev.flags.length && !opts.acknowledgeWarnings) res = { ok: false, status: 'NEEDS_CONFIRMATION', message: 'Please confirm warnings.', evaluation: ev, isDoubleBooked: ev.hardBlock };
                        else {
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'CLAIM', actorEmail: ctx.user, actorName: name });
                          if (demoPortalSettings.notifyOnClaim !== false) {
                            demoQueueOrRecordEmail(ctx.user, \`Coverage Confirmed: \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} (\${slot.dateStr})\`, \`Hi \${name},\\n\\nYou are confirmed to cover for \${slot.absentTeacher} on \${slot.dateStr}, \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} in \${slot.location}.\`, 'CONFIRMATION', slot.offerId);
                          }
                          res = { ok: true, status: 'CLAIMED', message: \`Confirmed: You are covering \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} on \${slot.dateStr}.\`, data: buildDemoDashboard(demoGetContext()), evaluation: ev };
                        }
                      }
                    } else if (fn === 'assignCoverageSlot') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId, teacherEmail, opts = {}] = args;
                      const slot = ctx.slots.find(s => s.offerId === offerId), email = String(teacherEmail || '').trim().toLowerCase(), teacher = ctx.roster.byEmail[email];
                      if (!slot) res = { ok: false, status: 'EXPIRED', message: 'This coverage request is no longer active.', data: buildDemoDashboard(ctx) };
                      else if (!slot.isOpen) res = { ok: false, status: 'CONFLICT', message: 'Already covered by ' + slot.coveringName + '.', data: buildDemoDashboard(ctx) };
                      else if (!teacher) res = { ok: false, status: 'INVALID', message: 'That teacher is not in Master_Schedule.', data: buildDemoDashboard(ctx) };
                      else {
                        const ev = demoEvaluateTeacher(ctx, email, slot);
                        if (((ev.hardBlock || ev.isExempt) && !opts.override && !opts.acknowledgeWarnings) || ((ev.flags.length || ev.dutyBlock) && !opts.acknowledgeWarnings)) {
                          res = { ok: false, status: 'NEEDS_CONFIRMATION', message: (ev.hardBlock ? 'DOUBLE-BOOK WARNING: ' : 'Please confirm: ') + ev.flags.map(f => f.message).join(' '), evaluation: ev, isDoubleBooked: ev.hardBlock };
                        } else {
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'CLAIM', actorEmail: email, actorName: teacher.name, assignedByEmail: ctx.realUser || ctx.user, assignedByName: 'Admin' });
                          if (demoPortalSettings.notifyOnAssign !== false) {
                            demoQueueOrRecordEmail(email, \`Coverage Confirmed: \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} (\${slot.dateStr})\`, \`Hi \${teacher.name},\\n\\nYou are confirmed to cover for \${slot.absentTeacher} on \${slot.dateStr} in \${slot.location} (Assigned by Admin).\`, 'CONFIRMATION', slot.offerId);
                          }
                          res = { ok: true, status: 'CLAIMED', message: \`Assigned\${ev.hardBlock ? ' (DOUBLE-BOOKED OVERRIDE)' : ''}: \${teacher.name} is covering \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} on \${slot.dateStr}.\`, data: buildDemoDashboard(demoGetContext()), evaluation: ev, isDoubleBooked: ev.hardBlock };
                        }
                      }
                    } else if (fn === 'getAssignmentCandidates') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId] = args, slot = ctx.slots.find(s => s.offerId === offerId);
                      if (!slot) throw new Error('This coverage request is no longer active.');
                      const evalCtx = demoGetContext(), cs = evalCtx.slots.find(s => s.offerId === offerId);
                      if (!slot.isOpen && cs) { cs.isOpen = true; cs.coveringEmail = ''; cs.coveringName = ''; }
                      const evalSlot = cs || slot;
                      const sevMap = { STATUS_AVAILABLE: 0, STATUS_WARN_2_CLASSES: 1, STATUS_WARNING_LUNCH: 2, STATUS_WARN_3_CLASSES: 3, STATUS_CONFLICT_DUTY: 4, STATUS_EXEMPT: 5, STATUS_CONFLICT_BUSY: 6 };
                      const kRank = { PREP: 0, FREE: 1, DUTY_OFFICE: 2 };
                      const candidates = DEMO_ROSTER.map(t => {
                        const evaluation = demoEvaluateTeacher(evalCtx, t.email, evalSlot), rl = demoScoreCandidateRL(evalCtx, t.email, evaluation, evalSlot);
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
                      res = { slot: { ...slot, periodLabel: slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period, isSwap: !slot.isOpen, currentCoveringEmail: slot.coveringEmail || '', currentCoveringName: slot.coveringName || '' }, isSwap: !slot.isOpen, currentCoveringEmail: slot.coveringEmail || '', currentCoveringName: slot.coveringName || '', topRecommended: eligibleTop.slice(0, 3), candidates };
                    } else if (fn === 'requestSlotRelease') {
                      const [offerId, reason] = args, slot = ctx.slots.find(s => s.offerId === offerId);
                      if (!slot) res = { ok: false, status: 'EXPIRED', message: 'This coverage request is no longer active.', data: buildDemoDashboard(ctx) };
                      else if (slot.isOpen) res = { ok: false, status: 'INVALID', message: 'This slot is not claimed.', data: buildDemoDashboard(ctx) };
                      else if (slot.coveringEmail !== ctx.user) throw new Error('Only the covering teacher may request a release.');
                      else if (ctx.pendingReleases && ctx.pendingReleases[slot.offerId]) res = { ok: false, status: 'CONFLICT', message: 'A release request is already pending for this slot.', data: buildDemoDashboard(ctx) };
                      else if (!reason || !String(reason).trim()) res = { ok: false, status: 'INVALID', message: 'Please provide a reason for requesting out of this coverage.', data: buildDemoDashboard(ctx) };
                      else {
                        const me = ctx.roster.byEmail[ctx.user], actorName = me ? me.name : ctx.user;
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: \`\${slot.location} — REASON: \${reason.trim()}\`, action: 'REQUEST_RELEASE', actorEmail: ctx.user, actorName });
                        if (demoPortalSettings.notifyOnReleaseRequest !== false) {
                          demoQueueOrRecordEmail('admin@school.edu', \`[Action Required] Coverage Release Request: Period \${slot.period} (\${slot.dateStr})\`, \`\${actorName} requested to be released from Period \${slot.period} (\${slot.location}).\\n\\nReason: \${reason.trim()}\`, 'RELEASE_REQUEST', slot.offerId);
                        }
                        res = { ok: true, status: 'RELEASE_REQUESTED', message: 'Release request submitted for administrator approval.', data: buildDemoDashboard(demoGetContext()) };
                      }
                    } else if (fn === 'cancelSlotReleaseRequest') {
                      const [offerId] = args, slot = ctx.slots.find(s => s.offerId === offerId);
                      if (!slot) res = { ok: false, status: 'EXPIRED', message: 'This coverage request is no longer active.', data: buildDemoDashboard(ctx) };
                      else if (slot.isOpen) res = { ok: false, status: 'INVALID', message: 'This slot is not claimed.', data: buildDemoDashboard(ctx) };
                      else if (slot.coveringEmail !== ctx.user && !ctx.isAdmin) throw new Error('Not authorized to cancel this release request.');
                      else if (!(ctx.pendingReleases && ctx.pendingReleases[slot.offerId])) res = { ok: false, status: 'INVALID', message: 'No active release request found for this slot.', data: buildDemoDashboard(ctx) };
                      else {
                        const me = ctx.roster.byEmail[ctx.user], actorName = me ? me.name : ctx.user;
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'CANCEL_RELEASE', actorEmail: ctx.user, actorName });
                        res = { ok: true, status: 'CANCELLED_REQUEST', message: \`Withdrew release request for \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period}. You remain scheduled to cover.\`, data: buildDemoDashboard(demoGetContext()) };
                      }
                    } else if (fn === 'approveSlotRelease' || fn === 'releaseCoverageSlot') {
                      if (!ctx.isAdmin) {
                        if (fn === 'approveSlotRelease') throw new Error('Admin access required.');
                        res = { ok: false, status: 'FORBIDDEN', message: 'Teachers cannot directly remove coverage. Please use "Request Release".', data: buildDemoDashboard(ctx) };
                      } else {
                        const [offerId] = args, slot = ctx.slots.find(s => s.offerId === offerId);
                        if (!slot) res = { ok: false, status: 'EXPIRED', message: 'This coverage request is no longer active.', data: buildDemoDashboard(ctx) };
                        else if (slot.isOpen) res = { ok: false, status: 'INVALID', message: 'This slot is not claimed — nothing to release.', data: buildDemoDashboard(ctx) };
                        else {
                          const prevCoverEmail = slot.coveringEmail, prevCoverName = slot.coveringName;
                          const sup = typeof demoSupersedeQueuedEmailsDetailed === 'function' ? demoSupersedeQueuedEmailsDetailed(slot.offerId) : { confirmedRecipients: [] };
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: fn === 'approveSlotRelease' ? 'Admin Approved Release' : 'Admin' });
                          const newOffer = \`\${slot.dateStr}_P\${slot.period}_\${slot.absentTeacher.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'OPEN', actorEmail: ctx.user, actorName: 'System Re-open' });
                          if (slot.coverageNote) demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.coverageNote, action: 'SLOT_NOTE', actorEmail: ctx.user, actorName: 'Admin' });
                          if (prevCoverEmail && prevCoverEmail !== ctx.user && !sup.confirmedRecipients.includes(prevCoverEmail.toLowerCase()) && demoPortalSettings.notifyOnReleaseDecision !== false) {
                            demoQueueOrRecordEmail(prevCoverEmail, \`Release Request Approved: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${prevCoverName},\\n\\nYour coverage for \${slot.absentTeacher} (Period \${slot.period}) has been released and re-opened.\`, 'RELEASE', newOffer);
                          }
                          res = { ok: true, status: 'RELEASED', message: \`Released \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} (\${slot.absentTeacher}) and re-opened with a fresh Offer_ID.\`, data: buildDemoDashboard(demoGetContext()) };
                        }
                      }
                    } else if (fn === 'denySlotRelease') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId, adminNote] = args, slot = ctx.slots.find(s => s.offerId === offerId);
                      if (!slot || slot.isOpen) res = { ok: false, status: 'INVALID', message: 'This slot is not an active claimed coverage.', data: buildDemoDashboard(ctx) };
                      else {
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location + (adminNote ? ' — NOTE: ' + adminNote : ''), action: 'DENY_RELEASE', actorEmail: ctx.user, actorName: 'Admin Denied Release' });
                        if (slot.coveringEmail && demoPortalSettings.notifyOnReleaseDecision !== false) {
                          demoQueueOrRecordEmail(slot.coveringEmail, \`Release Request Update: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${slot.coveringName},\\n\\nYour release request for Period \${slot.period} could not be approved.\${adminNote ? '\\nNote: ' + adminNote : ''}\`, 'RELEASE_DENIED', slot.offerId);
                        }
                        res = { ok: true, status: 'DENIED', message: \`Denied release request for \${slot.coveringName}.\`, data: buildDemoDashboard(demoGetContext()) };
                      }
                    } else if (fn === 'cancelCoverageNeed' || fn === 'cancelCoverageSlot') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerId] = args, slot = ctx.slots.find(s => s.offerId === offerId);
                      if (!slot) res = { ok: false, status: 'EXPIRED', message: 'This coverage request is no longer active.', data: buildDemoDashboard(ctx) };
                      else {
                        const sup = typeof demoSupersedeQueuedEmailsDetailed === 'function' ? demoSupersedeQueuedEmailsDetailed(slot.offerId) : { confirmedRecipients: [] };
                        demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin Cancel' });
                        if (!slot.isOpen && slot.coveringEmail && slot.coveringEmail !== ctx.user && !sup.confirmedRecipients.includes(slot.coveringEmail.toLowerCase()) && demoPortalSettings.notifyOnReleaseDecision !== false) {
                          demoQueueOrRecordEmail(slot.coveringEmail, \`Coverage Cancelled: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${slot.coveringName},\\n\\nCoverage for \${slot.absentTeacher} (Period \${slot.period}) has been cancelled.\`, 'RELEASE', slot.offerId);
                        }
                        res = { ok: true, status: 'CANCELLED', message: \`Removed \${slot.period === 'HR' ? 'Homeroom' : 'Period ' + slot.period} coverage need for \${slot.absentTeacher}.\`, data: buildDemoDashboard(demoGetContext()) };
                      }
                    } else if (fn === 'bulkReleaseSlots') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerIds] = args;
                      let releasedCount = 0;
                      (offerIds || []).forEach(id => {
                        const slot = ctx.slots.find(s => s.offerId === id && !s.isOpen);
                        if (slot) {
                          const sup = typeof demoSupersedeQueuedEmailsDetailed === 'function' ? demoSupersedeQueuedEmailsDetailed(slot.offerId) : { confirmedRecipients: [] };
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin Bulk Release' });
                          const newOffer = \`\${slot.dateStr}_P\${slot.period}_\${slot.absentTeacher.replace(/[^a-zA-Z0-9]/g, '')}_\${Math.random().toString(36).slice(2, 6)}\`;
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'OPEN', actorEmail: ctx.user, actorName: 'System Re-open' });
                          if (slot.coverageNote) demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: newOffer, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.coverageNote, action: 'SLOT_NOTE', actorEmail: ctx.user, actorName: 'Admin' });
                          if (slot.coveringEmail && slot.coveringEmail !== ctx.user && !sup.confirmedRecipients.includes(slot.coveringEmail.toLowerCase()) && demoPortalSettings.notifyOnReleaseDecision !== false) {
                            demoQueueOrRecordEmail(slot.coveringEmail, \`Coverage Released: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${slot.coveringName},\\n\\nYour coverage for \${slot.absentTeacher} was released and re-opened.\`, 'RELEASE', newOffer);
                          }
                          releasedCount++;
                        }
                      });
                      res = { ok: true, releasedCount, message: \`Released and re-opened \${releasedCount} covered slot(s).\`, data: buildDemoDashboard(demoGetContext()) };
                    } else if (fn === 'bulkCancelNeeds') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      const [offerIds] = args;
                      let cancelledCount = 0;
                      (offerIds || []).forEach(id => {
                        const slot = ctx.slots.find(s => s.offerId === id);
                        if (slot) {
                          const sup = typeof demoSupersedeQueuedEmailsDetailed === 'function' ? demoSupersedeQueuedEmailsDetailed(slot.offerId) : { confirmedRecipients: [] };
                          demoEventLog.push({ timestamp: new Date(), dateStr: slot.dateStr, offerId: slot.offerId, absentTeacher: slot.absentTeacher, period: slot.period, location: slot.location, action: 'RELEASE', actorEmail: ctx.user, actorName: 'Admin Bulk Cancel' });
                          if (!slot.isOpen && slot.coveringEmail && slot.coveringEmail !== ctx.user && !sup.confirmedRecipients.includes(slot.coveringEmail.toLowerCase()) && demoPortalSettings.notifyOnReleaseDecision !== false) {
                            demoQueueOrRecordEmail(slot.coveringEmail, \`Coverage Cancelled: Period \${slot.period} (\${slot.dateStr})\`, \`Hi \${slot.coveringName},\\n\\nCoverage for \${slot.absentTeacher} was cancelled.\`, 'RELEASE', slot.offerId);
                          }
                          cancelledCount++;
                        }
                      });
                      res = { ok: true, cancelledCount, message: \`Removed \${cancelledCount} coverage slot(s).\`, data: buildDemoDashboard(demoGetContext()) };
                    } else if (fn === 'getAdminManagementData') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      const adminsMap = {};
                      const addEntry = (em, src) => {
                        const clean = em.toLowerCase();
                        if (!adminsMap[clean]) {
                          const t = ctx.roster.byEmail[clean];
                          const rem = clean !== ctx.realUser && clean !== 'owner@school.edu';
                          adminsMap[clean] = { email: clean, name: t ? t.name : (clean === 'admin@school.edu' ? 'Portal Coordinator' : clean), sources: [], removable: rem, canRemove: rem, canRevokeAdmin: rem };
                        }
                        if (!adminsMap[clean].sources.includes(src)) adminsMap[clean].sources.push(src);
                      };
                      addEntry('admin@school.edu', 'Spreadsheet Owner / Bootstrap');
                      demoAdmins.forEach(em => addEntry(em, 'Admin Access List'));
                      DEMO_ROSTER.forEach(t => { if (t.role === 'ADMIN') addEntry(t.email, 'Master_Schedule (Role=ADMIN)'); });
                      res = { currentUser: ctx.realUser, owner: 'owner@school.edu', admins: Object.values(adminsMap), rosterTeachers: DEMO_ROSTER.map(t => ({ email: t.email, name: t.name, department: t.department, role: t.role })) };
                    } else if (fn === 'addPortalAdmin') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      const clean = String(args[0] || '').trim().toLowerCase();
                      if (!clean || !clean.includes('@')) throw new Error('Please enter a valid email address.');
                      demoAdmins.add(clean);
                      const t = DEMO_ROSTER.find(r => r.email.toLowerCase() === clean);
                      if (t) t.role = 'ADMIN';
                      demoEventLog.push({ timestamp: new Date(), dateStr: ctx.today, offerId: 'RBAC_' + Math.random().toString(36).slice(2, 7).toUpperCase(), absentTeacher: t ? t.name : clean, period: 'RBAC', location: \`Granted portal ADMIN privileges to \${clean}\`, action: 'GRANT_ADMIN', actorEmail: ctx.realUser, actorName: 'Admin' });
                      res = { ok: true, message: \`Granted Administrator privileges to \${clean}.\`, staffData: demoGetStaffAccessData(demoGetContext()) };
                    } else if (fn === 'removePortalAdmin') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      const clean = String(args[0] || '').trim().toLowerCase();
                      if (clean === ctx.realUser || clean === 'owner@school.edu') throw new Error('Cannot remove your own or owner admin access.');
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
                        const toSuffix = e.actorEmail && !/@no-email\\.local$/i.test(e.actorEmail) ? \` (\${e.actorEmail})\` : '';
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
                      const backupMeta = typeof demoGetRosterBackupMeta === 'function' ? demoGetRosterBackupMeta() : null;
                      res = {
                        ok: true, version: '1.1.0', installedSchemaVersion: '1.1.0', updateRepo: 'nblath/school-coverage-portal', timezone: 'America/New_York', today: ctx.today, triggerInstalled: true, teacherCount: DEMO_ROSTER.length,
                        activeSlotCount: ctx.slots.length, eventLogRowCount: demoEventLog.length, archivedSlotCount: demoArchive.length, compactionRecommended: demoEventLog.length > 250,
                        hasRosterBackup: Boolean(backupMeta), rosterBackupMeta: backupMeta, currentUser: ctx.realUser,
                        sheets: {
                          'Materialized_View': { exists: true, rows: ctx.slots.length + 1, cols: 7, hidden: false },
                          'Stats_View': { exists: true, rows: DEMO_ROSTER.length + 1, cols: 3, hidden: false },
                          'Master_Schedule': { exists: true, rows: DEMO_ROSTER.length + 1, cols: 17, hidden: false },
                          'Historical_Archive': { exists: true, rows: demoArchive.length + 1, cols: 7, hidden: false },
                          'Event_Log': { exists: true, rows: demoEventLog.length + 1, cols: 9, hidden: true }
                        }
                      };
                    } else if (fn === 'adminRepairWorkbook') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      res = { ok: true, message: 'Workbook repaired: 5 tabs validated, formulas verified, triggers active.' };
                    } else if (fn === 'adminRunArchiveNow') {
                      if (!ctx.isRealAdmin) throw new Error('Admin access required.');
                      res = typeof demoRunArchiveNow === 'function' ? demoRunArchiveNow(ctx) : { ok: true, message: 'Compaction finished.' };
                    } else if (fn === 'getCoverageExportData') {
                      if (!ctx.isAdmin) throw new Error('Admin access required.');
                      res = [...demoArchive, ...ctx.slots].map(s => ({
                        date: s.dateStr, period: s.period, periodLabel: s.period === 'HR' ? 'Homeroom' : 'Period ' + s.period,
                        absentTeacher: s.absentTeacher, location: s.location, status: s.isOpen ? 'OPEN' : 'COVERED',
                        coveringTeacher: s.isOpen ? '' : s.coveringName, coveringEmail: s.isOpen ? '' : s.coveringEmail,
                        department: s.isOpen ? '' : (ctx.roster.byEmail[s.coveringEmail]?.department || '')
                      }));
                    } else if (fn === 'getHistoricalCoverage') {
                      if (!ctx.permissions.includes(PERMISSIONS.VIEW_BOARD)) throw new Error('Access denied.');
                      const day = args[0] || ctx.today, seenIds = new Set();
                      const slots = demoArchive.filter(s => (!args[0] || s.dateStr === day) && !seenIds.has(s.offerId) && seenIds.add(s.offerId)).map(s => ({ ...s, isArchived: true, periodLabel: s.period === 'HR' ? 'Homeroom' : 'Period ' + s.period }));
                      res = { dateStr: day, slots };
                    } else if (fn === 'getBellCycleStatus') {
                      res = { config: demoBellCycleConfig, status: demoResolveBellCycleForDate(args[0] || ctx.today) };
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
                      res = { ok: true, status: 'BELL_CYCLE_UPDATED', message: 'Updated bell schedule rotation settings.', data: buildDemoDashboard(demoGetContext()) };
                    } else {
                      throw new Error('Unknown demo RPC: ' + fn);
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
