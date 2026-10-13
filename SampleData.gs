/**
 * School Coverage Portal — Demo Sample Roster (`SampleData.gs`)
 *
 * Admin-only menu action that seeds Master_Schedule with an anonymous 25-staff roster (22 classroom teachers + 3 substitutes).
 */

function insertSampleRoster() {
  requireAdmin_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ensureSheet_(ss, SHEETS.ROSTER, HEADERS.Master_Schedule);
  if (sheet.getLastRow() > 1) {
    notify_('Master_Schedule already has data — sample roster not inserted.');
    return;
  }
  const domain = (currentUserEmail_().split('@')[1]) || 'school.edu';
  const rows = [
    // Anonymous Demo Faculty Roster (22 classroom teachers + 3 building/visiting substitutes)
    ['adoe', 'Alice Doe', 'Science', 'Rm 101', 'Biology - Rm 101', 'Biology - Rm 101', 'PREP', 'LUNCH', 'Chemistry - Rm 101', 'DUTY_HALL', 'Biology - Rm 101', 'Chemistry - Rm 101', 'PREP', 'TEACHER', '', '', ''],
    ['bsmith', 'Brian Smith', 'Math', 'Rm 204', 'Algebra I - Rm 204', 'PREP', 'Geometry - Rm 204', 'Algebra I - Rm 204', 'LUNCH', 'Geometry - Rm 204', 'DUTY_CAF', 'Algebra II - Rm 204', 'PREP', 'TEACHER', '', '', ''],
    ['cjones', 'Clara Jones', 'English', 'Rm 112', 'PREP', 'English 9 - Rm 112', 'English 9 - Rm 112', 'DUTY_CAF', 'LUNCH', 'English 10 - Rm 112', 'English 10 - Rm 112', 'PREP', 'Creative Writing - Rm 112', 'TEACHER', '', '', ''],
    ['dlee', 'David Lee', 'History', '', 'US History - Rm 220', 'US History - Rm 220', 'LUNCH', 'PREP', 'World History - Rm 220', 'World History - Rm 220', 'PREP', 'DUTY_OFFICE', 'Civics - Rm 220', 'TEACHER', '', '', ''],
    ['egarcia', 'Elena Garcia', 'World Languages', 'Rm 130', 'Spanish I - Rm 130', 'Spanish II - Rm 130', 'PREP', 'Spanish I - Rm 130', 'LUNCH', 'PREP', 'Spanish III - Rm 130', 'Spanish II - Rm 130', 'DUTY_HALL', 'TEACHER', '', '', ''],
    ['fnguyen', 'Franklin Nguyen', 'Math', '', 'PREP', 'Calculus - Rm 210', 'Statistics - Rm 210', 'LUNCH', 'PREP', 'Calculus - Rm 210', 'Statistics - Rm 210', 'DUTY_CAF', 'PREP', 'TEACHER', '', '', ''],
    ['gpatel', 'Grace Patel', 'Science', 'Rm 105', 'Physics - Rm 105', 'PREP', 'Physics - Rm 105', 'LUNCH', 'Earth Science - Rm 105', 'PREP', 'DUTY_HALL', 'Physics - Rm 105', 'Earth Science - Rm 105', 'TEACHER', '', '', ''],
    ['hkim', 'Hannah Kim', 'Arts', '', 'Art I - Rm 300', 'Art I - Rm 300', 'DUTY_OFFICE', 'PREP', 'LUNCH', 'Ceramics - Rm 300', 'Ceramics - Rm 300', 'PREP', 'Art II - Rm 300', 'TEACHER', '', '', ''],
    ['jrivera', 'Jordan Rivera', 'Computer Science', 'Rm 215', 'Cybersecurity - Rm 215', 'AP CS Principles - Rm 215', 'Prep Period', 'AP CS A - Rm 215', 'Lunch', 'Web Dev - Rm 215', 'Duty - Main Office', 'PREP', 'AP CS A - Rm 215', 'TEACHER', '', '', ''],
    ['mchen', 'Marcus Chen', 'Math', 'Rm 202', 'Geometry H - Rm 202', 'Geometry H - Rm 202', 'Duty - Hall', 'Pre-Calculus - Rm 202', 'Lunch', 'PREP', 'Pre-Calculus - Rm 202', 'Geometry - Rm 202', 'Prep Period', 'TEACHER', '', '', ''],
    ['soconnor', 'Sean O\'Connor', 'Math', 'Rm 206', 'Algebra II - Rm 206', 'PREP', 'Algebra II H - Rm 206', 'Algebra II H - Rm 206', 'Lunch', 'Statistics - Rm 206', 'Prep Period', 'Duty - Cafe', 'Algebra II - Rm 206', 'TEACHER', '', '', ''],
    ['kwashington', 'Kayla Washington', 'Science', 'Rm 108', 'Biology H - Rm 108', 'Biology H - Rm 108', 'Env Science - Rm 108', 'PREP', 'Biology H - Rm 108', 'Duty - Hall', 'Lunch', 'PREP', 'Env Science - Rm 108', 'TEACHER', '', '', ''],
    ['rkowalski', 'Robert Kowalski', 'Science', 'Rm 110', 'AP Biology - Rm 110', 'Forensics - Rm 110', 'Forensics - Rm 110', 'Lunch', 'AP Biology - Rm 110', 'THU: AP Bio Lab - Rm 110 / PREP', 'Prep Period', 'Forensics - Rm 110', 'Duty - Cafe', 'TEACHER', '', '', ''],
    ['lmorales', 'Lucia Morales', 'English', 'Rm 114', 'English 10 H - Rm 114', 'AP Eng Lang - Rm 114', 'English 10 - Rm 114', 'Duty - Cafe', 'Prep Period', 'Lunch', 'AP Eng Lang - Rm 114', 'PREP', 'Journalism - Rm 114', 'TEACHER', '', '', ''],
    ['tbrooks', 'Thomas Brooks', 'History', 'Rm 222', 'US History I H - Rm 222', 'AP US History - Rm 222', 'Prep Period', 'PREP', 'US History I - Rm 222', 'Duty - Cafe', 'Lunch', 'AP US History - Rm 222', 'US History I - Rm 222', 'TEACHER', '', '', ''],
    ['vvasquez', 'Valeria Vasquez', 'History', 'Rm 224', 'Sociology - Rm 224', 'World History H - Rm 224', 'Prep Period', 'Duty - Hall', 'Lunch', 'PREP', 'Economics - Rm 224', 'World History - Rm 224', 'Sociology - Rm 224', 'TEACHER', '', '', ''],
    ['nsterling', 'Nathan Sterling', 'Science', 'Rm 103', 'Chemistry H - Rm 103', 'TUE: Chem H Lab - Rm 103 / PREP', 'Chemistry H - Rm 103', 'Organic Chem - Rm 103', 'Lunch', 'Chemistry - Rm 103', 'Duty - Office', 'PREP', 'Chemistry - Rm 103', 'TEACHER', '', '', ''],
    ['plindqvist', 'Petra Lindqvist', 'Engineering', 'Rm 305', 'Robotics - Rm 305', 'Robotics - Rm 305', 'Intro to Eng - Rm 305', 'Prep Period', 'Lunch', 'A: PREP / B: Robotics Lab - Rm 305', 'CAD Design - Rm 305', 'Intro to Eng - Rm 305', 'Duty - Office', 'TEACHER', '', '', ''],
    ['halmansoor', 'Hassan Al-Mansoor', 'World Languages', 'Rm 132', 'French I - Rm 132', 'French II - Rm 132', 'Prep Period', 'French III H - Rm 132', 'French I - Rm 132', 'Lunch', 'Duty - Cafe', 'French II - Rm 132', 'PREP', 'TEACHER', '', '', ''],
    ['evance', 'Evelyn Vance', 'Engineering', 'Rm 308', 'Principles of Eng - Rm 308', 'Aerospace Eng - Rm 308', 'Prep Period', 'Duty - Cafe', 'Lunch', 'Principles of Eng - Rm 308', 'PREP', 'Civil Eng - Rm 308', 'Aerospace Eng - Rm 308', 'TEACHER', '', '', ''],
    ['aokafor', 'Amara Okafor', 'English', 'Rm 116', 'AP Eng Lit - Rm 116', 'PREP', 'English 11 - Rm 116', 'English 11 H - Rm 116', 'LUNCH', 'PREP', 'Public Speaking - Rm 116', 'DUTY_OFFICE', 'English 11 - Rm 116', 'TEACHER', '', '', ''],
    ['cbell', 'Cameron Bell', 'Arts', 'Rm 302', 'Digital Media - Rm 302', 'Photography - Rm 302', 'PREP', 'LUNCH', 'Graphic Design - Rm 302', 'Photography - Rm 302', 'DUTY_HALL', 'PREP', 'Digital Media - Rm 302', 'TEACHER', '', '', ''],
    // 3 Substitutes (role = 'SUB', department = 'Substitute')
    ['mcarter', 'Miles Carter', 'Substitute', '', 'PREP', 'PREP', 'PREP', 'PREP', 'LUNCH', 'PREP', 'PREP', 'PREP', 'PREP', 'SUB', '', '', '[SUB_DAYS:MON,TUE,WED,THU,FRI] Full-Time Building Substitute'],
    ['dbennett', 'Diana Bennett', 'Substitute', '', 'PREP', 'PREP', 'PREP', 'LUNCH', 'PREP', 'PREP', 'PREP', 'PREP', 'PREP', 'SUB', '', '', '[SUB_DAYS:MON,WED,FRI] Visiting STEM Substitute (M/W/F)'],
    ['thayes', 'Trevor Hayes', 'Substitute', '', 'PREP', 'PREP', 'PREP', 'PREP', 'PREP', 'LUNCH', 'PREP', 'PREP', 'PREP', 'SUB', '', '', '[SUB_DAYS:TUE,THU] Visiting Humanities Substitute (Tu/Th)']
  ].map(r => [r[0] + '@' + domain].concat(r.slice(1)));
  sheet.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  notify_('Inserted ' + rows.length + ' sample teachers into Master_Schedule (@' + domain + ').');
}
