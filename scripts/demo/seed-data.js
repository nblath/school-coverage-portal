/**
 * Standalone Demo — Seed roster (25 anonymous staff), demo state & initDemoData() (`scripts/demo/seed-data.js`)
 *
 * Browser code emitted verbatim into the standalone demo <script> (template-literal escaped: \` and \${ are literal).
 */

const SEED_DATA_JS = `    const INITIAL_DEMO_ROSTER = [
      { email: 'jrivera@school.edu', name: 'Jordan Rivera', department: 'Computer Science', homeroom: 'Rm 215', role: 'TEACHER', periods: { HR:'Rm 215', '1':'Cybersecurity - Rm 215', '2':'AP CS Principles - Rm 215', '3':'Prep Period', '4':'AP CS A - Rm 215', '5':'Lunch', '6':'Web Dev - Rm 215', '7':'Duty - Main Office', '8':'PREP', '9':'AP CS A - Rm 215' } },
      { email: 'mchen@school.edu', name: 'Marcus Chen', department: 'Math', homeroom: 'Rm 202', role: 'TEACHER', periods: { HR:'Rm 202', '1':'Geometry H - Rm 202', '2':'Geometry H - Rm 202', '3':'Duty - Hall', '4':'Pre-Calculus - Rm 202', '5':'Lunch', '6':'PREP', '7':'Pre-Calculus - Rm 202', '8':'Geometry - Rm 202', '9':'Prep Period' } },
      { email: 'soconnor@school.edu', name: 'Sean O\\'Connor', department: 'Math', homeroom: 'Rm 206', role: 'TEACHER', periods: { HR:'Rm 206', '1':'Algebra II - Rm 206', '2':'PREP', '3':'Algebra II H - Rm 206', '4':'Algebra II H - Rm 206', '5':'Lunch', '6':'Statistics - Rm 206', '7':'Prep Period', '8':'Duty - Cafe', '9':'Algebra II - Rm 206' } },
      { email: 'kwashington@school.edu', name: 'Kayla Washington', department: 'Science', homeroom: 'Rm 108', role: 'TEACHER', periods: { HR:'Rm 108', '1':'Biology H - Rm 108', '2':'Biology H - Rm 108', '3':'Env Science - Rm 108', '4':'PREP', '5':'Biology H - Rm 108', '6':'Duty - Hall', '7':'Lunch', '8':'PREP', '9':'Env Science - Rm 108' } },
      { email: 'rkowalski@school.edu', name: 'Robert Kowalski', department: 'Science', homeroom: 'Rm 110', role: 'TEACHER', periods: { HR:'Rm 110', '1':'AP Biology - Rm 110', '2':'Forensics - Rm 110', '3':'Forensics - Rm 110', '4':'Lunch', '5':'AP Biology - Rm 110', '6':'THU: AP Bio Lab - Rm 110 / PREP', '7':'Prep Period', '8':'Forensics - Rm 110', '9':'Duty - Cafe' } },
      { email: 'lmorales@school.edu', name: 'Lucia Morales', department: 'English', homeroom: 'Rm 114', role: 'TEACHER', periods: { HR:'Rm 114', '1':'English 10 H - Rm 114', '2':'AP Eng Lang - Rm 114', '3':'English 10 - Rm 114', '4':'Duty - Cafe', '5':'Prep Period', '6':'Lunch', '7':'AP Eng Lang - Rm 114', '8':'PREP', '9':'Journalism - Rm 114' } },
      { email: 'tbrooks@school.edu', name: 'Thomas Brooks', department: 'History', homeroom: 'Rm 222', role: 'TEACHER', periods: { HR:'Rm 222', '1':'US History I H - Rm 222', '2':'AP US History - Rm 222', '3':'Prep Period', '4':'PREP', '5':'US History I - Rm 222', '6':'Duty - Cafe', '7':'Lunch', '8':'AP US History - Rm 222', '9':'US History I - Rm 222' } },
      { email: 'vvasquez@school.edu', name: 'Valeria Vasquez', department: 'History', homeroom: 'Rm 224', role: 'TEACHER', periods: { HR:'Rm 224', '1':'Sociology - Rm 224', '2':'World History H - Rm 224', '3':'Prep Period', '4':'Duty - Hall', '5':'Lunch', '6':'PREP', '7':'Economics - Rm 224', '8':'World History - Rm 224', '9':'Sociology - Rm 224' } },
      { email: 'nsterling@school.edu', name: 'Nathan Sterling', department: 'Science', homeroom: 'Rm 103', role: 'TEACHER', periods: { HR:'Rm 103', '1':'Chemistry H - Rm 103', '2':'TUE: Chem H Lab - Rm 103 / PREP', '3':'Chemistry H - Rm 103', '4':'Organic Chem - Rm 103', '5':'Lunch', '6':'Chemistry - Rm 103', '7':'Duty - Office', '8':'PREP', '9':'Chemistry - Rm 103' } },
      { email: 'plindqvist@school.edu', name: 'Petra Lindqvist', department: 'Engineering', homeroom: 'Rm 305', role: 'TEACHER', periods: { HR:'Rm 305', '1':'Robotics - Rm 305', '2':'Robotics - Rm 305', '3':'Intro to Eng - Rm 305', '4':'Prep Period', '5':'Lunch', '6':'A: PREP / B: Robotics Lab - Rm 305', '7':'CAD Design - Rm 305', '8':'Intro to Eng - Rm 305', '9':'Duty - Office' } },
      { email: 'halmansoor@school.edu', name: 'Hassan Al-Mansoor', department: 'World Languages', homeroom: 'Rm 132', role: 'TEACHER', periods: { HR:'Rm 132', '1':'French I - Rm 132', '2':'French II - Rm 132', '3':'Prep Period', '4':'French III H - Rm 132', '5':'French I - Rm 132', '6':'Lunch', '7':'Duty - Cafe', '8':'French II - Rm 132', '9':'PREP' } },
      { email: 'evance@school.edu', name: 'Evelyn Vance', department: 'Engineering', homeroom: 'Rm 308', role: 'TEACHER', periods: { HR:'Rm 308', '1':'Principles of Eng - Rm 308', '2':'Aerospace Eng - Rm 308', '3':'Prep Period', '4':'Duty - Cafe', '5':'Lunch', '6':'Principles of Eng - Rm 308', '7':'PREP', '8':'Civil Eng - Rm 308', '9':'Aerospace Eng - Rm 308' } },
      { email: 'adoe@school.edu', name: 'Alice Doe', department: 'Science', homeroom: 'Rm 101', role: 'TEACHER', periods: { HR:'Rm 101', '1':'Biology - Rm 101', '2':'Biology - Rm 101', '3':'PREP', '4':'LUNCH', '5':'Chemistry - Rm 101', '6':'DUTY_HALL', '7':'Biology - Rm 101', '8':'Chemistry - Rm 101', '9':'PREP' } },
      { email: 'bsmith@school.edu', name: 'Brian Smith', department: 'Math', homeroom: 'Rm 204', role: 'TEACHER', periods: { HR:'Rm 204', '1':'Algebra I - Rm 204', '2':'PREP', '3':'Geometry - Rm 204', '4':'Algebra I - Rm 204', '5':'LUNCH', '6':'Geometry - Rm 204', '7':'DUTY_CAF', '8':'Algebra II - Rm 204', '9':'PREP' } },
      { email: 'cjones@school.edu', name: 'Clara Jones', department: 'English', homeroom: 'Rm 112', role: 'TEACHER', periods: { HR:'Rm 112', '1':'PREP', '2':'English 9 - Rm 112', '3':'English 9 - Rm 112', '4':'DUTY_CAF', '5':'LUNCH', '6':'English 10 - Rm 112', '8':'PREP', '7':'English 10 - Rm 112', '9':'Creative Writing - Rm 112' } },
      { email: 'dlee@school.edu', name: 'David Lee', department: 'History', homeroom: '', role: 'TEACHER', periods: { HR:'', '1':'US History - Rm 220', '2':'US History - Rm 220', '3':'LUNCH', '4':'PREP', '5':'World History - Rm 220', '6':'World History - Rm 220', '7':'PREP', '8':'DUTY_OFFICE', '9':'Civics - Rm 220' } },
      { email: 'egarcia@school.edu', name: 'Elena Garcia', department: 'World Languages', homeroom: 'Rm 130', role: 'TEACHER', periods: { HR:'Rm 130', '1':'Spanish I - Rm 130', '2':'Spanish II - Rm 130', '3':'PREP', '4':'Spanish I - Rm 130', '5':'LUNCH', '6':'PREP', '7':'Spanish III - Rm 130', '8':'Spanish II - Rm 130', '9':'DUTY_HALL' } },
      { email: 'fnguyen@school.edu', name: 'Franklin Nguyen', department: 'Math', homeroom: '', role: 'TEACHER', periods: { HR:'', '1':'PREP', '2':'Calculus - Rm 210', '3':'Statistics - Rm 210', '4':'LUNCH', '5':'PREP', '6':'Calculus - Rm 210', '7':'Statistics - Rm 210', '8':'DUTY_CAF', '9':'PREP' } },
      { email: 'gpatel@school.edu', name: 'Grace Patel', department: 'Science', homeroom: 'Rm 105', role: 'TEACHER', periods: { HR:'Rm 105', '1':'Physics - Rm 105', '2':'PREP', '3':'Physics - Rm 105', '4':'LUNCH', '5':'Earth Science - Rm 105', '6':'PREP', '7':'DUTY_HALL', '8':'Physics - Rm 105', '9':'Earth Science - Rm 105' } },
      { email: 'hkim@school.edu', name: 'Hannah Kim', department: 'Arts', homeroom: '', role: 'TEACHER', periods: { HR:'', '1':'Art I - Rm 300', '2':'Art I - Rm 300', '3':'DUTY_OFFICE', '4':'PREP', '5':'LUNCH', '6':'Ceramics - Rm 300', '7':'Ceramics - Rm 300', '8':'PREP', '9':'Art II - Rm 300' } },
      { email: 'aokafor@school.edu', name: 'Amara Okafor', department: 'English', homeroom: 'Rm 116', role: 'TEACHER', periods: { HR:'Rm 116', '1':'AP Eng Lit - Rm 116', '2':'PREP', '3':'English 11 - Rm 116', '4':'English 11 H - Rm 116', '5':'LUNCH', '6':'PREP', '7':'Public Speaking - Rm 116', '8':'DUTY_OFFICE', '9':'English 11 - Rm 116' } },
      { email: 'cbell@school.edu', name: 'Cameron Bell', department: 'Arts', homeroom: 'Rm 302', role: 'TEACHER', periods: { HR:'Rm 302', '1':'Digital Media - Rm 302', '2':'Photography - Rm 302', '3':'PREP', '4':'LUNCH', '5':'Graphic Design - Rm 302', '6':'Photography - Rm 302', '7':'DUTY_HALL', '8':'PREP', '9':'Digital Media - Rm 302' } },
      { email: 'mcarter@school.edu', name: 'Miles Carter', department: 'Substitute', homeroom: '', role: 'SUB', exemptStart: '', exemptUntil: '', exemptReason: '[SUB_DAYS:MON,TUE,WED,THU,FRI] Full-Time Building Substitute', periods: { HR:'', '1':'PREP', '2':'PREP', '3':'PREP', '4':'PREP', '5':'LUNCH', '6':'PREP', '7':'PREP', '8':'PREP', '9':'PREP' } },
      { email: 'dbennett@school.edu', name: 'Diana Bennett', department: 'Substitute', homeroom: '', role: 'SUB', exemptStart: '', exemptUntil: '', exemptReason: '[SUB_DAYS:MON,WED,FRI] Visiting STEM Substitute (M/W/F)', periods: { HR:'', '1':'PREP', '2':'PREP', '3':'PREP', '4':'LUNCH', '5':'PREP', '6':'PREP', '7':'PREP', '8':'PREP', '9':'PREP' } },
      { email: 'thayes@school.edu', name: 'Trevor Hayes', department: 'Substitute', homeroom: '', role: 'SUB', exemptStart: '', exemptUntil: '', exemptReason: '[SUB_DAYS:TUE,THU] Visiting Humanities Substitute (Tu/Th)', periods: { HR:'', '1':'PREP', '2':'PREP', '3':'PREP', '4':'PREP', '5':'PREP', '6':'LUNCH', '7':'PREP', '8':'PREP', '9':'PREP' } }
    ];

    let DEMO_ROSTER = JSON.parse(JSON.stringify(INITIAL_DEMO_ROSTER));
    let demoUser = 'admin@school.edu';
    let demoAdmins = new Set(['admin@school.edu', 'owner@school.edu']);
    let demoEventLog = [];
    let demoLedger = demoEventLog;
    let demoArchive = [];
    let demoNotifications = [];

    const formatDemoIsoDate = d => [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0')
    ].join('-');
    const getTodayStr = () => formatDemoIsoDate(new Date());

    window.syncDemoUserSelect = function(roster) {
      const sel = document.getElementById('demoUserSelect');
      if (!sel) return;
      const list = Array.isArray(roster) && roster.length ? roster : DEMO_ROSTER;
      const prev = demoUser !== undefined ? demoUser : (sel.value || 'admin@school.edu');
      const sorted = list.slice().sort((a, b) => a.name.localeCompare(b.name));
      sel.innerHTML = '<option value="admin@school.edu">Admin (admin@school.edu) — Full Coordinator Access</option>' +
        '<option value="">👤 Guest / External Visitor (Not Signed In)</option>' +
        sorted.map(t => {
          const safeEmail = String(t.email || '').replace(/"/g, '&quot;');
          const safeName = String(t.name || '').replace(/</g, '&lt;');
          const safeDept = String(t.department || '').replace(/</g, '&lt;');
          return '<option value="' + safeEmail + '">' + safeName + ' — ' + safeDept + ' (' + safeEmail + ')</option>';
        }).join('');
      if (Array.from(sel.options).some(o => o.value === prev)) sel.value = prev;
    };

    function classifyDemoSchedule(raw) {
      const s = String(raw || '').trim();
      if (!s) return 'FREE';
      const u = s.toUpperCase();
      if (u === 'PREP' || u.startsWith('PREP ') || u.includes('PREP PERIOD')) return 'PREP';
      if (u === 'LUNCH' || u.startsWith('LUNCH ') || u.endsWith('/LUNCH')) return 'LUNCH';
      if (u === 'DUTY_OFFICE' || (u.includes('DUTY') && u.includes('OFFICE'))) return 'DUTY_OFFICE';
      if (u === 'DUTY_CAF' || u === 'DUTY_HALL' || u.startsWith('DUTY_') || u.startsWith('DUTY ') || u.startsWith('DUTY-')) return 'DUTY_BLOCK';
      return 'CLASS';
    }

    function addDemoEmail(to, subject, body, kind) {
      demoNotifications.unshift({
        id: 'MSG_' + Math.random().toString(36).slice(2, 8),
        timestamp: new Date().toLocaleTimeString(),
        to: to,
        subject: subject,
        body: body,
        kind: kind || 'INFO'
      });
    }

    function initDemoData() {
      DEMO_ROSTER = JSON.parse(JSON.stringify(INITIAL_DEMO_ROSTER));
      demoAdmins = new Set(['admin@school.edu', 'owner@school.edu']);
      const today = getTodayStr();
      const shiftSeedDate = delta => {
        const p = today.split('-').map(Number);
        return formatDemoIsoDate(new Date(p[0], p[1] - 1, p[2] + delta));
      };
      const past = daysAgo => shiftSeedDate(-daysAgo);
      const future = daysAhead => shiftSeedDate(daysAhead);
      const tomorrow = future(1);

      demoArchive = [
        { dateStr: past(1), offerId: 'ARCH_1', absentTeacher: 'Kayla Washington', period: '3', location: 'Env Science - Rm 108', coveringEmail: 'jrivera@school.edu', coveringName: 'Jordan Rivera', isOpen: false },
        { dateStr: past(1), offerId: 'ARCH_2', absentTeacher: 'Robert Kowalski', period: '3', location: 'Forensics - Rm 110', coveringEmail: 'egarcia@school.edu', coveringName: 'Elena Garcia', isOpen: false },
        { dateStr: past(2), offerId: 'ARCH_3', absentTeacher: 'Thomas Brooks', period: '3', location: 'US History I H - Rm 222', coveringEmail: 'jrivera@school.edu', coveringName: 'Jordan Rivera', isOpen: false },
        { dateStr: past(2), offerId: 'ARCH_4', absentTeacher: 'Alice Doe', period: '1', location: 'Biology - Rm 101', coveringEmail: 'fnguyen@school.edu', coveringName: 'Franklin Nguyen', isOpen: false },
        { dateStr: past(3), offerId: 'ARCH_5', absentTeacher: 'David Lee', period: '5', location: 'World History - Rm 220', coveringEmail: 'plindqvist@school.edu', coveringName: 'Petra Lindqvist', isOpen: false },
        { dateStr: past(3), offerId: 'ARCH_6', absentTeacher: 'Nathan Sterling', period: '6', location: 'Chemistry - Rm 103', coveringEmail: 'lmorales@school.edu', coveringName: 'Lucia Morales', isOpen: false },
        { dateStr: past(4), offerId: 'ARCH_7', absentTeacher: 'Elena Garcia', period: '3', location: 'Spanish I - Rm 130', coveringEmail: 'tbrooks@school.edu', coveringName: 'Thomas Brooks', isOpen: false },
        { dateStr: past(5), offerId: 'ARCH_8', absentTeacher: 'Hannah Kim', period: '7', location: 'Ceramics - Rm 300', coveringEmail: 'evance@school.edu', coveringName: 'Evelyn Vance', isOpen: false },
        { dateStr: past(6), offerId: 'ARCH_9', absentTeacher: 'Franklin Nguyen', period: '6', location: 'Calculus - Rm 210', coveringEmail: 'mchen@school.edu', coveringName: 'Marcus Chen', isOpen: false }
      ];

      const p1Id = \`\${today}_P1_AliceDoe_a1\`;
      const p3WashId = \`\${today}_P3_KaylaWashington_c3\`;
      const tomP3Id = \`\${tomorrow}_P3_RobertKowalski_t1\`;

      demoEventLog = [
        { timestamp: new Date(Date.now() - 3600000 * 3), dateStr: today, offerId: \`\${today}_PHR_KaylaWashington_h0\`, absentTeacher: 'Kayla Washington', period: 'HR', location: 'Homeroom - Rm 108', action: 'OPEN', actorEmail: 'admin@school.edu', actorName: 'Admin' },
        { timestamp: new Date(Date.now() - 3600000 * 3), dateStr: today, offerId: \`\${today}_P1_KaylaWashington_a1\`, absentTeacher: 'Kayla Washington', period: '1', location: 'Biology H - Rm 108', action: 'OPEN', actorEmail: 'admin@school.edu', actorName: 'Admin' },
        { timestamp: new Date(Date.now() - 3600000 * 3), dateStr: today, offerId: \`\${today}_P2_KaylaWashington_b2\`, absentTeacher: 'Kayla Washington', period: '2', location: 'Biology H - Rm 108', action: 'OPEN', actorEmail: 'admin@school.edu', actorName: 'Admin' },
        { timestamp: new Date(Date.now() - 3600000 * 3), dateStr: today, offerId: p3WashId, absentTeacher: 'Kayla Washington', period: '3', location: 'Env Science - Rm 108', action: 'OPEN', actorEmail: 'admin@school.edu', actorName: 'Admin' },
        { timestamp: new Date(Date.now() - 3600000 * 2.5), dateStr: today, offerId: p3WashId, absentTeacher: 'Kayla Washington', period: '3', location: 'Env Science - Rm 108', action: 'CLAIM', actorEmail: 'jrivera@school.edu', actorName: 'Jordan Rivera' },
        { timestamp: new Date(Date.now() - 3600000 * 2.2), dateStr: today, offerId: \`\${today}_P5_KaylaWashington_e5\`, absentTeacher: 'Kayla Washington', period: '5', location: 'Biology H - Rm 108', action: 'OPEN', actorEmail: 'admin@school.edu', actorName: 'Admin' },
        { timestamp: new Date(Date.now() - 3600000 * 2), dateStr: today, offerId: p1Id, absentTeacher: 'Alice Doe', period: '1', location: 'Biology - Rm 101', action: 'OPEN', actorEmail: 'admin@school.edu', actorName: 'Admin' },
        { timestamp: new Date(Date.now() - 3600000 * 1.8), dateStr: today, offerId: p1Id, absentTeacher: 'Alice Doe', period: '1', location: 'Biology - Rm 101', action: 'CLAIM', actorEmail: 'egarcia@school.edu', actorName: 'Elena Garcia' },
        { timestamp: new Date(Date.now() - 3600000 * 0.5), dateStr: today, offerId: p1Id, absentTeacher: 'Alice Doe', period: '1', location: 'Biology - Rm 101 — REASON: IEP parent conference scheduled in guidance office', action: 'REQUEST_RELEASE', actorEmail: 'egarcia@school.edu', actorName: 'Elena Garcia' },
        { timestamp: new Date(Date.now() - 3600000 * 1), dateStr: tomorrow, offerId: tomP3Id, absentTeacher: 'Robert Kowalski', period: '3', location: 'Forensics - Rm 110', action: 'OPEN', actorEmail: 'admin@school.edu', actorName: 'Admin' },
        { timestamp: new Date(Date.now() - 3600000 * 0.8), dateStr: tomorrow, offerId: tomP3Id, absentTeacher: 'Robert Kowalski', period: '3', location: 'Forensics - Rm 110', action: 'CLAIM', actorEmail: 'jrivera@school.edu', actorName: 'Jordan Rivera' }
      ];

      demoNotifications = [];
      addDemoEmail('jrivera@school.edu', \`Coverage Confirmed: Period 3 (\${today})\`, \`Hi Jordan Rivera,\\n\\nYou are confirmed to cover for Kayla Washington on \${today}, Period 3 in Env Science - Rm 108.\\n\\nThank you!\\nSchool Coverage Portal\`, 'CONFIRMATION');
      addDemoEmail('egarcia@school.edu', \`Coverage Confirmed: Period 1 (\${today})\`, \`Hi Elena Garcia,\\n\\nYou are confirmed to cover for Alice Doe on \${today}, Period 1 in Biology - Rm 101 (Assigned by admin@school.edu).\\n\\nThank you!\\nSchool Coverage Portal\`, 'CONFIRMATION');
      addDemoEmail('admin@school.edu', \`[Action Required] Coverage Release Request: Period 1 (\${today})\`, \`Elena Garcia requested to be released from Period 1 (Biology - Rm 101) on \${today}.\\n\\nReason: IEP parent conference scheduled in guidance office\`, 'RELEASE_REQUEST');
      window.syncDemoUserSelect(DEMO_ROSTER);
    }

    initDemoData();`;

module.exports = { SEED_DATA_JS };
