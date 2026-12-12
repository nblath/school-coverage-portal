/**
 * School Coverage Portal — Flexible Master Schedule Parser & Import Template (`ScheduleImport.gs`)
 *
 * Supports CSV, TSV (direct copy-paste from Google Sheets / Excel), semicolon (;), and pipe (|)
 * delimiters, arbitrary column order via header alias matching, split First/Last Name columns,
 * "Last, First" name normalization, and automatic schedule cell normalization (Prep/Lunch/Duty).
 */

function detectImportDelimiter_(firstLine) {
  const line = String(firstLine || '');
  const counts = [
    { d: '\t', n: line.split('\t').length - 1 },
    { d: ',', n: line.split(',').length - 1 },
    { d: ';', n: line.split(';').length - 1 },
    { d: '|', n: line.split('|').length - 1 }
  ].sort((a, b) => b.n - a.n);
  return counts[0].n > 0 ? counts[0].d : ',';
}

/**
 * RFC4180 state-machine parser that handles multiline quoted cells and enforces a 1,500-row cap.
 */
function splitDelimitedRows_(text, delim) {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === delim && !inQuotes) {
      row.push(cur.trim());
      cur = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur.trim());
      cur = '';
      if (row.some(c => c.length > 0)) rows.push(row);
      row = [];
      if (rows.length > 1501) throw new Error('Import exceeds 1,500 row limit.');
    } else {
      cur += ch;
    }
  }
  if (inQuotes) {
    throw new Error('Malformed CSV/TSV: unclosed quote (") detected.');
  }
  row.push(cur.trim());
  if (row.some(c => c.length > 0)) rows.push(row);
  if (rows.length > 1501) throw new Error('Import exceeds 1,500 row limit.');
  return rows;
}

/**
 * Normalizes common school schedule synonyms into canonical portal codes while preserving course/room text.
 */
function normalizeImportedPeriodCell_(rawVal, isHomeroom) {
  const cleaned = cleanText_(rawVal, 100);
  if (!cleaned) return '';
  const upper = cleaned.toUpperCase().replace(/\s+/g, ' ').trim();
  if (isHomeroom) {
    if (upper === '-' || upper === '—' || upper === 'NONE' || upper === 'N/A' || upper === 'FREE') return '';
    return cleaned;
  }
  if (['PREP', 'PREP PERIOD', 'PLANNING', 'PLANNING PERIOD', 'PLAN', 'PLAN PERIOD', 'CONFERENCE', 'CONFERENCE PERIOD', 'FREE', 'FREE PERIOD', 'OPEN', 'UNASSIGNED', '-', '—', 'N/A'].indexOf(upper) !== -1) {
    return 'PREP';
  }
  if (['LUNCH', 'LUNCH PERIOD', 'STAFF LUNCH', 'FACULTY LUNCH', 'TEACHER LUNCH'].indexOf(upper) !== -1) {
    return 'LUNCH';
  }
  if (['DUTY_CAF', 'CAFETERIA DUTY', 'CAFE DUTY', 'CAF DUTY', 'LUNCH DUTY', 'CAFETERIA'].indexOf(upper) !== -1) {
    return 'DUTY_CAF';
  }
  if (['DUTY_HALL', 'HALL DUTY', 'HALLWAY DUTY', 'BATHROOM DUTY', 'RESTROOM DUTY', 'CORRIDOR DUTY'].indexOf(upper) !== -1) {
    return 'DUTY_HALL';
  }
  if (['DUTY_OFFICE', 'OFFICE DUTY', 'MAIN OFFICE DUTY', 'FRONT DESK DUTY', 'ATTENDANCE DUTY', 'ADMIN DUTY'].indexOf(upper) !== -1) {
    return 'DUTY_OFFICE';
  }
  return cleaned;
}

function normalizeImportedName_(rawName, firstName, lastName, emailFallback) {
  const first = cleanText_(firstName, 60);
  const last = cleanText_(lastName, 60);
  if (first || last) {
    return cleanText_((first + ' ' + last).trim(), 100);
  }
  let full = cleanText_(rawName, 100);
  if (full && full.indexOf(',') !== -1) {
    const parts = full.split(',').map(s => s.trim()).filter(Boolean);
    if (parts.length === 2) {
      full = parts[1] + ' ' + parts[0];
    }
  }
  return full || (emailFallback ? String(emailFallback).split('@')[0] : '');
}

/**
 * Inspects row 0 to determine if it is a header row and returns a column index map.
 */
function mapScheduleHeaderColumns_(headerCells) {
  if (!headerCells || !headerCells.length) return null;
  const emailCellRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (headerCells.some(c => emailCellRe.test(String(c || '').trim()))) return null;
  const norm = headerCells.map(h =>
    String(h || '').replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s\-./]+/g, '_')
  );

  const emailAliases = ['teacher_email', 'email', 'e_mail', 'staff_email', 'user_email', 'work_email', 'email_address', 'faculty_email'];
  const nameAliases = ['teacher_name', 'name', 'full_name', 'teacher', 'staff_name', 'faculty_name', 'instructor', 'employee_name'];
  const firstAliases = ['first_name', 'firstname', 'first', 'given_name'];
  const lastAliases = ['last_name', 'lastname', 'last', 'surname', 'family_name'];
  const deptAliases = ['department', 'dept', 'subject', 'subject_area', 'division', 'team', 'faculty_department'];
  const hrAliases = ['homeroom', 'hr', 'advisory', 'home_room', 'p0', 'period_0', 'per_0'];
  const roleAliases = ['role', 'portal_role', 'user_role', 'access', 'is_admin', 'admin'];

  const hasKnownHeader = norm.some(h =>
    emailAliases.indexOf(h) !== -1 ||
    nameAliases.indexOf(h) !== -1 ||
    firstAliases.indexOf(h) !== -1 ||
    deptAliases.indexOf(h) !== -1
  );
  if (!hasKnownHeader) return null;

  const findIdx = list => norm.findIndex(h => list.indexOf(h) !== -1);
  const periods = {};
  for (let p = 1; p <= 16; p++) {
    const k = String(p);
    const explicitAliases = ['p' + k, 'period_' + k, 'per_' + k, 'pd_' + k, 'block_' + k];
    let idx = findIdx(explicitAliases);
    if (idx === -1) idx = findIdx([k]);
    if (idx !== -1) periods[k] = idx;
  }

  return {
    email: findIdx(emailAliases),
    name: findIdx(nameAliases),
    firstName: findIdx(firstAliases),
    lastName: findIdx(lastAliases),
    department: findIdx(deptAliases),
    homeroom: findIdx(hrAliases),
    periods: periods,
    role: findIdx(roleAliases),
    exemptStart: findIdx(['exempt_start', 'exemption_start']),
    exemptUntil: findIdx(['exempt_until', 'exempt_end', 'exemption_until', 'exemption_end']),
    exemptReason: findIdx(['exempt_reason', 'exemption_reason'])
  };
}

/**
 * Parses CSV, TSV, semicolon, or pipe-delimited text into normalized teacher objects.
 */
function parseScheduleImportText_(rawText) {
  const rawStr = String(rawText || '').replace(/^\uFEFF/, '');
  if (rawStr.length > 500000) throw new Error('Import text exceeds 500KB limit.');
  const text = rawStr.trim();
  if (!text) return { teachers: [], errors: ['Paste CSV/TSV content or upload a file first.'], formatInfo: null };

  const firstNewline = text.indexOf('\n');
  const firstLine = firstNewline === -1 ? text : text.slice(0, firstNewline);
  const delim = detectImportDelimiter_(firstLine);
  const delimLabel = delim === '\t' ? 'TSV (Tab-Separated)' : (delim === ';' ? 'Semicolon CSV' : (delim === '|' ? 'Pipe-Delimited' : 'CSV (Comma-Separated)'));

  let rows;
  try {
    rows = splitDelimitedRows_(text, delim);
  } catch (err) {
    return {
      teachers: [],
      errors: [err && err.message ? err.message : String(err)],
      formatInfo: { delimiter: delim, delimiterLabel: delimLabel, hasHeader: false, hasHeaderRow: false }
    };
  }
  if (rows.length === 0) return { teachers: [], errors: ['No rows found in input.'], formatInfo: null };

  const headerMap = mapScheduleHeaderColumns_(rows[0]);
  const startIdx = headerMap ? 1 : 0;
  if (rows.length - startIdx > 1500) throw new Error('Import exceeds 1,500 row limit.');

  let mappedIndices = null;
  if (headerMap) {
    mappedIndices = new Set();
    ['email', 'name', 'firstName', 'lastName', 'department', 'homeroom', 'role', 'exemptStart', 'exemptUntil', 'exemptReason'].forEach(k => {
      if (headerMap[k] !== undefined && headerMap[k] !== -1) mappedIndices.add(headerMap[k]);
    });
    Object.keys(headerMap.periods || {}).forEach(pk => mappedIndices.add(headerMap.periods[pk]));
  }

  const teachers = [];
  const errors = [];
  const seen = {};
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  for (let r = startIdx; r < rows.length; r++) {
    const cols = rows[r];
    if (!cols || cols.every(c => !c)) continue;

    let eIdx = 0;
    let email = '';
    let name = '';
    let department = '';
    let homeroom = '';
    const periods = { HR: '' };
    let rawRole = '';
    let hasRoleCol = false;
    let exemptStart = '';
    let exemptUntil = '';
    let exemptReason = '';
    let hasExemptionCols = false;
    let mappedPeriodKeys = [];

    if (headerMap) {
      eIdx = headerMap.email !== -1 ? headerMap.email : 0;
      email = cleanText_(cols[eIdx], 120).toLowerCase();
      const canFallbackCol1 = eIdx !== 1 && mappedIndices && !mappedIndices.has(1);
      const rawName = headerMap.name !== -1 ? cols[headerMap.name] : (canFallbackCol1 ? cols[1] : '');
      const fName = headerMap.firstName !== -1 ? cols[headerMap.firstName] : '';
      const lName = headerMap.lastName !== -1 ? cols[headerMap.lastName] : '';
      name = normalizeImportedName_(rawName, fName, lName, email);
      department = cleanText_(headerMap.department !== -1 ? cols[headerMap.department] : 'General', 80) || 'General';
      homeroom = normalizeImportedPeriodCell_(headerMap.homeroom !== -1 ? cols[headerMap.homeroom] : '', true);
      periods.HR = homeroom;
      if (headerMap.homeroom !== -1) mappedPeriodKeys.push('HR');
      for (let p = 1; p <= 16; p++) {
        const pk = String(p);
        const pIdx = headerMap.periods[pk] !== undefined ? headerMap.periods[pk] : -1;
        if (pIdx !== -1) {
          periods[pk] = normalizeImportedPeriodCell_(cols[pIdx], false);
          mappedPeriodKeys.push(pk);
        } else if (p <= 9) {
          periods[pk] = '';
        }
      }
      hasRoleCol = headerMap.role !== -1;
      rawRole = hasRoleCol ? cleanText_(cols[headerMap.role], 20).toUpperCase() : 'TEACHER';
      if (headerMap.exemptStart !== -1 || headerMap.exemptUntil !== -1 || headerMap.exemptReason !== -1) {
        exemptStart = headerMap.exemptStart !== -1 ? cleanText_(cols[headerMap.exemptStart], 20) : '';
        exemptUntil = headerMap.exemptUntil !== -1 ? cleanText_(cols[headerMap.exemptUntil], 20) : '';
        exemptReason = headerMap.exemptReason !== -1 ? cleanText_(cols[headerMap.exemptReason], 200) : '';
        hasExemptionCols = true;
      }
    } else {
      // Headerless positional fallback: also tolerates Name in col 0 and Email in col 1
      let nIdx = 1;
      if (!emailRegex.test(String(cols[0] || '').trim()) && emailRegex.test(String(cols[1] || '').trim())) {
        eIdx = 1;
        nIdx = 0;
      }
      email = cleanText_(cols[eIdx], 120).toLowerCase();
      name = normalizeImportedName_(cols[nIdx], '', '', email);
      department = cleanText_(cols[2], 80) || 'General';
      homeroom = normalizeImportedPeriodCell_(cols[3], true);
      periods.HR = homeroom;
      mappedPeriodKeys = ['HR'];
      for (let p = 1; p <= 9; p++) {
        const pk = String(p);
        periods[pk] = normalizeImportedPeriodCell_(cols[3 + p], false);
        mappedPeriodKeys.push(pk);
      }
      for (let p = 10; p <= 16; p++) {
        const colPos = 17 + (p - 10);
        if (cols.length > colPos) {
          const pk = String(p);
          periods[pk] = normalizeImportedPeriodCell_(cols[colPos], false);
          mappedPeriodKeys.push(pk);
        }
      }
      hasRoleCol = cols.length > 13 && String(cols[13] || '').trim() !== '';
      rawRole = hasRoleCol ? cleanText_(cols[13], 20).toUpperCase() : '';
      if (cols.length > 14) {
        exemptStart = cleanText_(cols[14], 20);
        exemptUntil = cleanText_(cols[15], 20);
        exemptReason = cleanText_(cols[16], 200);
        hasExemptionCols = true;
      }
    }

    if (!email || !emailRegex.test(email)) {
      const badEmail = (eIdx >= 0 && eIdx < cols.length && cols[eIdx] !== undefined) ? cols[eIdx] : (cols[0] || '');
      errors.push('Row ' + (r + 1) + ': Invalid or missing email "' + badEmail + '".');
      continue;
    }
    if (seen[email]) {
      errors.push('Row ' + (r + 1) + ': Duplicate email "' + email + '" in import.');
      continue;
    }
    seen[email] = true;

    let parsedRole = 'TEACHER';
    if (rawRole === 'SUB' || rawRole === 'SUBSTITUTE') parsedRole = 'SUB';
    else if (['ADMIN', 'TRUE', 'YES', '1', 'COORDINATOR'].indexOf(rawRole) !== -1) parsedRole = 'ADMIN';

    const item = {
      email: email,
      name: name,
      department: department,
      homeroom: homeroom,
      role: parsedRole,
      periods: periods,
      _hasRoleCol: hasRoleCol,
      _mappedPeriodKeys: mappedPeriodKeys
    };
    if (hasExemptionCols) {
      item.exemptStart = exemptStart;
      item.exemptUntil = exemptUntil;
      item.exemptReason = exemptReason;
      item._hasExemptionCols = true;
    }
    teachers.push(item);
  }

  return {
    teachers: teachers,
    errors: errors,
    formatInfo: {
      delimiter: delim,
      delimiterLabel: delimLabel,
      hasHeader: !!headerMap,
      hasHeaderRow: !!headerMap
    }
  };
}

/**
 * Returns a downloadable Master_Schedule CSV template (with optional example rows).
 */
function getScheduleImportTemplateCsv() {
  requireAdmin_();
  const csv = [
    'Teacher_Email,Teacher_Name,Department,Homeroom,P1,P2,P3,P4,P5,P6,P7,P8,P9,Role',
    'adoe@school.edu,Alice Doe,Science,HR - Rm 101,AP Biology - Rm 101,Biology - Rm 101,PREP,LUNCH,Honors Bio - Rm 101,DUTY_HALL,Biology - Rm 101,PREP,Biology - Rm 101,TEACHER',
    'bsmith@school.edu,Brian Smith,Mathematics,HR - Rm 204,PREP,Algebra I - Rm 204,Geometry - Rm 204,LUNCH,AP Calculus - Rm 204,PREP,DUTY_OFFICE,Algebra I - Rm 204,Geometry - Rm 204,TEACHER'
  ].join('\n');
  return {
    ok: true,
    filename: 'master_schedule_import_template.csv',
    csv: csv
  };
}
