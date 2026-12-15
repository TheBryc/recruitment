/* =========================================================
   BRYC RAM WORKSPACE (TEAM)
   The team workspace on the admissions site reads and updates RAM HQ
   through these requests. The team signs in with their @thebryc.org Google
   account; every request carries that sign-in token, which is checked with
   Google, and the account must be listed as Active on the TEAM tab (named
   STAFF before; either name works).

   Lives in the same Apps Script project as Code.gs and Portal.gs.
   ========================================================= */

const STAFF = {
  sheet: 'TEAM',
  oldSheet: 'STAFF',      // the tab's earlier name
  logSheet: 'STAFF_LOG',
  goalsSheet: 'GOALS',
  domain: 'thebryc.org',
  headers: {
    TEAM: ['Email', 'Name', 'Role', 'Active', 'Added'],
    STAFF_LOG: ['Time', 'Staff', 'Action', 'Record', 'Field', 'Old Value', 'New Value'],
    // One row per grade for each recruitment year. Goal = capacity - returning Fellows.
    GOALS: ['Recruitment Year', 'Grade', 'Downtown Capacity', 'Airline Capacity', 'Downtown Returning', 'Airline Returning', 'Updated', 'Updated By']
  },

  // The recruitment funnel on the overview: seats and returning Fellows by
  // grade and campus (GOALS tab), against students in the pipeline.
  // Fellows start in 8th grade. LISTS can still list 7th for intake forms; a
  // current 7th grader counts as an 8th grader for the next school year.
  grades: ['8th', '9th', '10th', '11th', '12th'],
  firstGrade: 8,
  fellowStatuses: ['Matriculating', 'RAM Complete'],
  maxSeats: 5000,
  maxBulk: 500,      // applications updated at once

  // Each follow-up's progress. Students keep theirs in MASTER (Follow-up Status,
  // Follow-up For = the next action it's about, Follow-up Updated); school
  // follow-ups in SCHOOL_TOUCHPOINTS (Follow-up Status, with Follow-up Done
  // checked when complete).
  followUpStatuses: ['Needs follow-up', 'In progress', 'Complete'],

  // The school year in session, read live from the Fellowship sheet (Fellows
  // who are dismissed come off the Master Fellow List). Each summer, point this
  // at the new year's Fellowship sheet.
  inSession: {
    year: 'PY27', programYear: '2026-2027',
    spreadsheetId: '1i-nOeT4XPL6GUFI2mBJON4ZzPz9ytzXgDLHIDhFYK90',   // PY27 BRYC Fellowship
    sheet: 'Master Fellow List',
    cacheSeconds: 120
  },

  // MASTER columns staff can change from the workspace. Decisions are Admin-only
  // because setting and releasing them emails the family.
  editable: ['Application Status', 'Next Action', 'RAM Notes', 'BRYC Campus'],
  adminOnly: ['Decision', 'Decision Released'],

  contactsSheet: 'SCHOOL_CONTACTS',
  touchpointsSheet: 'SCHOOL_TOUCHPOINTS',
  contactTitles: ['Principal', 'Assistant Principal', 'School Counselor', 'College & Career Counselor', 'Teacher', 'Front Office', 'District Staff', 'Other'],
  contactMethods: ['Email', 'Phone', 'Text'],
  touchpointTypes: ['Email', 'Call', 'Text', 'Meeting', 'School Visit', 'Presentation', 'Lunch Visit', 'College Fair', 'Event', 'Other'],
  partnershipStatuses: ['Prospect', 'Active', 'Paused', 'Inactive'],
  campuses: ['Downtown', 'Airline'],
  programDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday'],
  // How a family agreed to texts when staff record it (Twilio calls these
  // paper and verbal opt-in). Keep proof: the sheet, or a note of the call.
  consentSources: ['Paper sign-up sheet', 'In person (verbal)', 'Phone call (verbal)', 'Other (explain in the note)'],
  // "How did you first hear about BRYC?" choices, the same as Get more info.
  heardAbout: ['BRYC representative (school presentation, lunch visit, college fair)', 'Letter from BRYC', 'Student in BRYC', 'BRYC Alumni',
    'Someone from your school (teacher, counselor)', 'Family, friends, colleagues', 'Advertisement (billboard, yard sign, poster, social media)'],
  // Fields staff can fill in when adding a prospect by hand. None are required
  // except the student's first name.
  prospectFields: ['Student First Name', 'Student Last Name', 'School', 'Current Grade', 'Student Phone', 'Student Email',
    'Guardian First Name', 'Guardian Last Name', 'Guardian Relationship', 'Guardian Phone', 'Guardian Email', 'How did you first hear about BRYC?'],
  maxNote: 2000
};


/* =========================================================
   REQUESTS
   ========================================================= */

function handleStaff(payload) {

  try {

    const user = verifyUser(payload.idToken);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const staff = requireStaff(ss, user);
    const actions = { load: staffLoad, student: staffStudent, updateStudent: staffUpdateStudent, school: staffSchool,
      addContact: staffAddContact, logTouchpoint: staffLogTouchpoint, completeFollowUp: staffCompleteFollowUp,
      addSchool: staffAddSchool, saveGoals: staffSaveGoals, updateStudents: staffUpdateStudents, setFollowUp: staffSetFollowUp,
      sendText: staffSendText, texts: staffTexts, textThread: staffTextThread, textPhone: staffTextPhone,
      addProspect: staffAddProspect, setTextConsent: staffSetTextConsent };
    const action = actions[payload.staffAction];
    if (!action) throw new PortalError('Unknown request.');

    return jsonResponse(Object.assign({ ok: true }, action(ss, staff, payload)));

  } catch (err) {

    if (err instanceof PortalError) return jsonResponse({ ok: false, error: err.message });
    console.error(err);
    return jsonResponse({ ok: false, error: 'Something went wrong on our end. Please try again.' });

  }
}


// A verified @thebryc.org Google account listed as Active on the TEAM tab.
function requireStaff(ss, user) {

  const denied = `Your account has not been approved for the RAM Workspace. Ask a RAM administrator to add you to the ${staffSheet(ss).getName()} tab in RAM HQ.`;
  if (!user.verified || !user.email.endsWith('@' + STAFF.domain)) throw new PortalError('Please sign in with your BRYC (@thebryc.org) Google account.');

  const row = readObjects(staffSheet(ss)).find(r => cleanValue(r.Email).toLowerCase() === user.email);
  if (!row || !isTrue(row.Active)) throw new PortalError(denied);
  const role = teamRole(row.Role);
  if (!role) throw new PortalError(denied);

  return { email: user.email, name: cleanValue(row.Name) || user.email, role: role, admin: role === 'Admin' };
}


// Everything the workspace shows when it opens.
function staffLoad(ss, staff) {

  const data = workspaceData(ss);
  // Keep the Firebase copy current with what this load just read.
  try {
    writeChanged([{ path: 'workspace/data', json: JSON.stringify(data) }, { path: 'workspace/schools', json: JSON.stringify(schoolDetails(ss)) }]
      .concat(staffAccessEntries(ss)));
  } catch (err) { console.error('Firebase sync (staff load): ' + err.message); }
  return Object.assign({ me: { email: staff.email, name: staff.name, role: staff.role } }, data);
}


// The whole workspace (also copied to Firebase as workspace/data).
function workspaceData(ss) {

  const context = summaryContext(ss);
  const students = masterRows(ss).map(r => studentSummary(r, context));
  const lists = staffLists(ss);
  return {
    lists: lists,
    overview: overviewCounts(students, lists),
    funnel: funnelTargets(ss, lists),
    inSession: inSessionFunnel(ss, lists),
    students: students,
    followUps: followUps(ss, students),
    schools: schoolRows(ss)
  };
}


// One student: their MASTER record, application answers, and history.
function staffStudent(ss, staff, payload) {

  const student = studentDetail(ss, cleanValue(payload.brycId));
  if (!student) throw new PortalError('We could not find that Fellow or prospective student.');
  return { student: student };
}


// Also copied to Firebase as workspaceStudents/{BRYC ID}.
function studentDetail(ss, id) {

  if (isBlank(id)) return null;
  const master = readObjects(ss.getSheetByName(CONFIG.masterSheet));
  const i = master.findIndex(r => cleanValue(r['BRYC ID']) === id);
  if (i < 0) return null;
  const values = master[i];
  const md = displayTable(ss, CONFIG.masterSheet), display = {};
  md.headers.forEach((h, c) => { if (h) display[h] = (md.rows[i] || [])[c] || ''; });

  const byId = sheetName => {
    const t = displayTable(ss, sheetName), idCol = t.headers.indexOf('BRYC ID');
    if (idCol < 0) return [];
    return t.rows.filter(r => cleanValue(r[idCol]) === id)
      .map(r => { const o = {}; t.headers.forEach((h, c) => { if (h && cleanValue(r[c])) o[h] = r[c]; }); return o; });
  };
  const latest = rows => rows.length ? rows[rows.length - 1] : null;

  // Emails for this student, plus household emails sent before they had a BRYC ID
  // (like "We received ..."), which are logged by household only.
  const household = cleanValue(values['Household ID']);
  const emails = readObjects(ss.getSheetByName(PORTAL.emailLogSheet))
    .filter(r => cleanValue(r['BRYC ID']) === id || (household && isBlank(r['BRYC ID']) && cleanValue(r['Household ID']) === household))
    .slice(-10).reverse().map(r => ({ sentAt: isoDate(r['Sent At']), type: cleanValue(r.Type), subject: cleanValue(r.Subject), result: cleanValue(r.Result) }));
  const history = readObjects(ss.getSheetByName(STAFF.logSheet)).filter(r => cleanValue(r.Record) === id)
    .slice(-15).reverse().map(r => ({ time: isoDate(r.Time), staff: cleanValue(r.Staff), field: cleanValue(r.Field), from: cleanValue(r['Old Value']), to: cleanValue(r['New Value']) }));

  return Object.assign(studentSummary(values, summaryContext(ss)), {
    record: display,
    application: latest(byId(CONFIG.forms.application.sheet)),
    inquiry: latest(byId(CONFIG.forms.inquiry.sheet)),
    referral: latest(byId(CONFIG.forms.referral.sheet)),
    emails: emails,
    history: history,
    texting: textingView(ss, values)   // Texting.gs
  });
}


// Changes a student's status, next action, notes, or (Admins) decision. Works
// like editing MASTER by hand: Decision Date fills in, status and next action
// recalculate, and the same family emails go out.
function staffUpdateStudent(ss, staff, payload) {

  const id = cleanValue(payload.brycId);
  const changes = Object.assign({}, payload.changes || {});
  const allowed = STAFF.editable.concat(staff.admin ? STAFF.adminOnly : []);
  const blocked = Object.keys(changes).filter(k => !allowed.includes(k));
  if (blocked.some(k => STAFF.adminOnly.includes(k))) throw new PortalError('Only RAM administrators can set or release decisions.');
  if (blocked.length) throw new PortalError('That field cannot be changed here.');
  if (!Object.keys(changes).length) throw new PortalError('Nothing to save.');

  const lists = staffLists(ss);
  const clean = {};
  Object.entries(changes).forEach(([field, value]) => {
    if (field === 'Decision Released') { clean[field] = value === true || normalizeText(value) === 'true'; return; }
    const text = cleanValue(value);
    if (field === 'Application Status' && text && !lists.applicationStatus.includes(text)) throw new PortalError('Please choose an application status from the list.');
    if (field === 'Decision' && text && !lists.decision.includes(text)) throw new PortalError('Please choose a decision from the list.');
    if (field === 'Next Action' && text.length > 200) throw new PortalError('Please keep the next action under 200 characters.');
    if (field === 'RAM Notes' && text.length > STAFF.maxNote) throw new PortalError(`Please keep notes under ${STAFF.maxNote} characters.`);
    if (field === 'BRYC Campus' && text && !campusName(text)) throw new PortalError('Please choose a campus from the list.');
    clean[field] = /^[=+\-@]/.test(text) ? "'" + text : text;
  });

  withLock(() => {
    const master = ss.getSheetByName(CONFIG.masterSheet);
    if ('BRYC Campus' in clean) ensureHeader(master, 'BRYC Campus');
    const found = findMasterRecord(ss, id);
    if (!found) throw new PortalError('We could not find that Fellow or prospective student.');
    const headers = getHeaderMap(master), row = found.row;
    const before = field => getMasterValue(master, row, headers, field);

    const decision = 'Decision' in clean ? clean.Decision : cleanValue(before('Decision'));
    if (clean['Decision Released'] === true && !decision) throw new PortalError('Set a decision before releasing it.');

    const changed = Object.keys(clean).filter(f => String(cleanValue(before(f))).toLowerCase() !== String(clean[f]).toLowerCase());
    const now = new Date();
    changed.forEach(field => {
      logStaffChange(ss, staff, 'Update student', id, field, before(field), clean[field], now);
      setMasterValue(master, row, headers, field, clean[field]);
    });
    if (!changed.length) return;

    if (decision && isBlank(before('Decision Date'))) setMasterValue(master, row, headers, 'Decision Date', now);
    recalculateOperationalFields(master, row);
    if (changed.some(f => EMAIL_COLUMNS.includes(f))) sendStatusEmails(ss, [row]);
  });

  syncAfterMasterChange(ss, [id]);
  return staffStudent(ss, staff, { brycId: id });
}


function staffSchool(ss, staff, payload) {

  const name = cleanValue(payload.school);
  const school = schoolRows(ss).find(s => s.name === name);
  if (!school) throw new PortalError('We could not find that school.');
  return { school: Object.assign({}, school, schoolDetails(ss)[name] || { contacts: [], touchpoints: [] }) };
}


// Every school's contacts and touchpoints, by school name (also copied to
// Firebase as workspace/schools).
function schoolDetails(ss) {

  const out = {};
  const forSchool = name => out[name] || (out[name] = { contacts: [], touchpoints: [] });
  readObjects(ss.getSheetByName(STAFF.contactsSheet)).filter(r => !isBlank(r.School)).forEach(r => forSchool(cleanValue(r.School)).contacts.push({
    id: cleanValue(r['Contact ID']), first: cleanValue(r['First Name']), last: cleanValue(r['Last Name']), title: cleanValue(r.Title),
    email: cleanValue(r.Email), phone: cleanValue(r.Phone), method: cleanValue(r['Preferred Contact Method']),
    primary: isTrue(r['Primary Contact']), status: cleanValue(r.Status) || 'Active', notes: cleanValue(r.Notes) }));
  readRows(ss.getSheetByName(STAFF.touchpointsSheet)).filter(t => !isBlank(t.values.School))
    .forEach(t => forSchool(cleanValue(t.values.School)).touchpoints.push(touchpointView(t)));
  Object.values(out).forEach(d => d.touchpoints.sort((a, b) => (a.date < b.date ? 1 : -1)));
  return out;
}


function staffAddContact(ss, staff, payload) {

  const f = cleanPortalFields(payload.contact, ['School', 'First Name', 'Last Name', 'Title', 'Email', 'Phone', 'Preferred Contact Method', 'Notes']);
  if (!schoolRows(ss).some(s => s.name === f.School)) throw new PortalError('Please choose a school from the list.');
  if (isBlank(f['First Name']) || isBlank(f['Last Name'])) throw new PortalError("Please enter the contact's first and last name.");
  if (isBlank(f.Email) && isBlank(f.Phone)) throw new PortalError('Please add an email or phone number.');
  const primary = payload.contact && payload.contact['Primary Contact'] === true;

  withLock(() => {
    const sheet = ss.getSheetByName(STAFF.contactsSheet);
    if (primary) {
      // One primary contact per school.
      readRows(sheet).filter(r => cleanValue(r.values.School) === f.School && isTrue(r.values['Primary Contact']))
        .forEach(r => writeRow(sheet, r.row, { 'Primary Contact': false, Updated: new Date() }));
    }
    const now = new Date();
    writeFirstEmpty(sheet, 'School', Object.assign({}, f, {
      'Contact ID': nextSequenceId(sheet, 'Contact ID', 'CON-'), 'Primary Contact': primary, Status: 'Active', Added: now, Updated: now
    }));
    logStaffChange(ss, staff, 'Add contact', f.School, 'Contact', '', `${f['First Name']} ${f['Last Name']}`, now);
  });

  syncWorkspace(ss);
  return staffSchool(ss, staff, { school: f.School });
}


function staffLogTouchpoint(ss, staff, payload) {

  const f = cleanPortalFields(payload.touchpoint, ['School', 'Date', 'Contact', 'Type', 'Summary', 'Next Step', 'Follow-up Date']);
  if (!schoolRows(ss).some(s => s.name === f.School)) throw new PortalError('Please choose a school from the list.');
  if (!STAFF.touchpointTypes.includes(f.Type)) throw new PortalError('Please choose a type from the list.');
  if (isBlank(f.Summary)) throw new PortalError('Please add a short summary.');
  const date = parseDay(f.Date) || parseDay(portalToday());
  const due = f['Follow-up Date'] ? parseDay(f['Follow-up Date']) : '';
  if (f['Follow-up Date'] && !due) throw new PortalError('Please enter the follow-up date as a date.');

  withLock(() => {
    const sheet = ss.getSheetByName(STAFF.touchpointsSheet);
    writeFirstEmpty(sheet, 'School', Object.assign({}, f, {
      'Touchpoint ID': nextSequenceId(sheet, 'Touchpoint ID', 'TP-'), Date: date, 'Follow-up Date': due,
      'Follow-up Done': false, Staff: staff.name
    }));
    logStaffChange(ss, staff, 'Log touchpoint', f.School, f.Type, '', f.Summary, new Date());
  });

  syncWorkspace(ss);
  return staffSchool(ss, staff, { school: f.School });
}


// A new school on the SCHOOLS tab. It shows in the workspace and in the
// application's school list right away.
function staffAddSchool(ss, staff, payload) {

  const f = cleanPortalFields(payload.school, ['School', 'School District', 'School Parish', 'Partnership Status', 'BRYC Campus',
    'Program Day', 'Staff Lead', 'Main Phone', 'Address', 'Website', 'Transportation Route', 'Notes']);
  const name = cleanValue(f.School).replace(/\s+/g, ' ');
  if (!name) throw new PortalError('Please enter the school name.');
  if (name.length > 120) throw new PortalError('Please shorten the school name.');
  const existing = schoolRows(ss).find(s => normalizeText(s.name) === normalizeText(name));
  if (existing) throw new PortalError(`${existing.name} is already on the list.`);
  [['Partnership Status', STAFF.partnershipStatuses, 'partnership status'], ['BRYC Campus', STAFF.campuses, 'campus'],
    ['Program Day', STAFF.programDays, 'program day'], ['Transportation Route', ['Yes', 'No'], 'transportation answer']]
    .forEach(([h, list, label]) => { if (f[h] && !list.includes(f[h])) throw new PortalError(`Please choose a ${label} from the list.`); });
  let site = cleanValue(f.Website).replace(/^http:\/\//i, 'https://');
  if (site && !/^https:\/\//i.test(site)) site = 'https://' + site;
  if (site && !/^https:\/\/[^\s"'<>.]+\.[^\s"'<>]+$/i.test(site)) throw new PortalError('Please check the website address.');

  withLock(() => {
    const sheet = ss.getSheetByName(PORTAL.schoolsSheet);
    const map = getHeaderMap(sheet);
    const routeHeader = map[normalizeHeader('Transportation Route')] ? 'Transportation Route' : 'Transportation Route (From PY27)';
    const fields = Object.assign({}, f, { School: name, Website: site, 'School ID': nextSequenceId(sheet, 'School ID', 'SCH-', 3) });
    delete fields['Transportation Route'];
    fields[routeHeader] = f['Transportation Route'] || '';
    const row = writeFirstEmpty(sheet, 'School', fields);
    copySummaryFormulas(sheet, row);
    logStaffChange(ss, staff, 'Add school', name, 'School', '', name, new Date());
  });

  SpreadsheetApp.flush();
  syncWorkspace(ss);
  return Object.assign(staffLoad(ss, staff), { added: name });
}


// The recruitment funnel's targets (Admins only): for each grade, seats and
// returning Fellows at each campus. Blank counts as 0.
function staffSaveGoals(ss, staff, payload) {

  if (!staff.admin) throw new PortalError('Only RAM administrators can change the goals.');
  const inSession = cleanValue(payload.year) === STAFF.inSession.year;
  const year = inSession ? STAFF.inSession.year : recruitmentYear(ss), grades = staffLists(ss).grades, input = payload.targets || {};
  const kinds = inSession ? ['Capacity'] : ['Capacity', 'Returning'];   // returning Fellows in session come from the Fellowship sheet
  const rows = grades.map(grade => {
    const fields = { 'Recruitment Year': year, Grade: grade };
    STAFF.campuses.forEach(campus => kinds.forEach(kind => {
      const raw = cleanValue(((input[grade] || {})[campus] || {})[kind.toLowerCase()]).replace(/,/g, '');
      const n = raw === '' ? 0 : Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > STAFF.maxSeats) {
        throw new PortalError(`Please enter ${grade} grade ${campus} ${kind.toLowerCase()} as a whole number.`);
      }
      fields[`${campus} ${kind}`] = n;
    }));
    return fields;
  });

  withLock(() => {
    const sheet = portalSheetWith(ss, STAFF.goalsSheet, STAFF.headers.GOALS);
    ensureColumns(sheet, STAFF.headers.GOALS);
    const existing = readRows(sheet);
    const now = new Date();
    rows.forEach(fields => {
      const found = existing.find(r => cleanValue(r.values['Recruitment Year']) === year && cleanValue(r.values.Grade) === fields.Grade);
      const before = found ? found.values : {};
      const changed = Object.keys(fields).filter(h => / (Capacity|Returning)$/.test(h) && Number(before[h] || 0) !== fields[h]);
      if (!changed.length) return;
      Object.assign(fields, { Updated: now, 'Updated By': staff.name });
      if (found) writeRow(sheet, found.row, fields); else appendByHeader(sheet, fields);
      changed.forEach(h => logStaffChange(ss, staff, 'Set goal', `${year} ${fields.Grade}`, h, before[h] || 0, fields[h], now));
    });
  });

  syncWorkspace(ss);
  return staffLoad(ss, staff);
}


// A follow-up staff typed into Next Action clears; a school follow-up is checked done.
// Next actions the script sets clear on their own when the student's status changes.
// Many applications at once: the team reviews them in batches. One change per
// request: the Application Status (anyone on the team), a Decision, or releasing
// decisions (Admins). Each works like changing one student: Decision Date fills
// in, status and next step recalculate, and families get the same emails.
function staffUpdateStudents(ss, staff, payload) {

  const changes = payload.changes || {}, fields = Object.keys(changes), field = fields[0];
  if (fields.length !== 1 || !['Application Status', 'Decision', 'Decision Released'].includes(field)) {
    throw new PortalError('Choose one thing to change: the application status, the decision, or releasing decisions.');
  }
  if (field !== 'Application Status' && !staff.admin) throw new PortalError('Only RAM administrators can set or release decisions.');
  let value = true;
  if (field === 'Decision Released') {
    if (changes[field] !== true && normalizeText(changes[field]) !== 'true') throw new PortalError('Decisions can be released here. To take one back, open the student.');
  } else {
    value = cleanValue(changes[field]);
    const list = field === 'Decision' ? staffLists(ss).decision : staffLists(ss).applicationStatus;
    if (!value || !list.includes(value)) throw new PortalError(`Please choose ${field === 'Decision' ? 'a decision' : 'an application status'} from the list.`);
  }
  const ids = [...new Set((payload.brycIds || []).map(cleanValue).filter(Boolean))];
  if (!ids.length) throw new PortalError('Choose at least one application.');
  if (ids.length > STAFF.maxBulk) throw new PortalError(`Please update ${STAFF.maxBulk} or fewer at a time.`);

  const changed = [];
  let found = 0, noDecision = 0;
  withLock(() => {
    const master = ss.getSheetByName(CONFIG.masterSheet);
    if (field === 'Decision Released') ensureHeader(master, field);
    const headers = getHeaderMap(master), col = headers[normalizeHeader(field)];
    const now = new Date(), rows = [];
    readObjects(master).forEach((r, i) => {
      const id = cleanValue(r['BRYC ID']), row = i + 2;
      if (!ids.includes(id)) return;
      found++;
      if (field === 'Decision Released') {
        if (isBlank(r.Decision)) { noDecision++; return; }
        if (isReleased(r[field])) return;
        master.getRange(row, col).setValue(true);
        rows.push(row);
        changed.push({ id: id, before: 'FALSE', after: 'TRUE' });
        return;
      }
      const before = cleanValue(r[field]);
      if (before.toLowerCase() === value.toLowerCase()) return;
      master.getRange(row, col).setValue(value);
      if (field === 'Decision') {
        if (isBlank(r['Decision Date'])) setMasterValue(master, row, headers, 'Decision Date', now);
        recalculateOperationalFields(master, row);
      }
      rows.push(row);
      changed.push({ id: id, before: before, after: value });
    });
    if (changed.length) {
      appendLog(ss, changed.map(c => ({ Time: now, Staff: staff.email, Action: 'Update students', Record: c.id, Field: field, 'Old Value': c.before, 'New Value': c.after })));
      if (EMAIL_COLUMNS.includes(field)) sendStatusEmails(ss, rows);
    }
  });

  if (changed.length) syncAfterMasterChange(ss, changed.map(c => c.id));
  return Object.assign(staffLoad(ss, staff), {
    updated: changed.length, unchanged: found - changed.length - noDecision, notFound: ids.length - found, noDecision: noDecision
  });
}


// A follow-up's progress: Needs follow-up, In progress, or Complete.
function staffSetFollowUp(ss, staff, payload) {

  const status = cleanValue(payload.status);
  if (!STAFF.followUpStatuses.includes(status)) throw new PortalError('Please choose a follow-up status from the list.');
  const now = new Date();

  if (payload.kind === 'school') {
    withLock(() => {
      const sheet = ss.getSheetByName(STAFF.touchpointsSheet);
      ensureColumns(sheet, ['Follow-up Status']);
      const t = readRows(sheet).find(r => r.row === Number(payload.row));
      if (!t || cleanValue(t.values.School) !== cleanValue(payload.school)) throw new PortalError('We could not find that follow-up. Refresh and try again.');
      const before = touchpointProgress(t.values);
      writeRow(sheet, t.row, { 'Follow-up Status': status, 'Follow-up Done': status === 'Complete' });
      logStaffChange(ss, staff, 'Follow-up', cleanValue(payload.school), 'Follow-up Status', before, status, now);
    });
    syncWorkspace(ss);
    return staffLoad(ss, staff);
  }

  const id = cleanValue(payload.brycId);
  withLock(() => {
    const master = ss.getSheetByName(CONFIG.masterSheet);
    ['Follow-up Status', 'Follow-up For', 'Follow-up Updated'].forEach(h => ensureHeader(master, h));
    const record = findMasterRecord(ss, id);
    if (!record) throw new PortalError('We could not find that Fellow or prospective student.');
    const action = cleanValue(record.values['Next Action']);
    if (!action || action === 'No Action') throw new PortalError('There is no next step to follow up on.');
    const headers = getHeaderMap(master);
    const before = studentProgress(record.values);
    setMasterValue(master, record.row, headers, 'Follow-up Status', status);
    setMasterValue(master, record.row, headers, 'Follow-up For', action);
    setMasterValue(master, record.row, headers, 'Follow-up Updated', now);
    logStaffChange(ss, staff, 'Follow-up', id, 'Follow-up Status', before, status, now);
    // A next step someone typed is done once it's complete, so the automatic one takes over.
    if (status === 'Complete' && !CONFIG.autoActions.includes(action)) {
      setMasterValue(master, record.row, headers, 'Next Action', '');
      recalculateOperationalFields(master, record.row);
    }
  });
  syncAfterMasterChange(ss, [id]);
  return staffLoad(ss, staff);
}


function staffCompleteFollowUp(ss, staff, payload) {

  if (payload.kind === 'school') {
    withLock(() => {
      const sheet = ss.getSheetByName(STAFF.touchpointsSheet);
      const t = readRows(sheet).find(r => r.row === Number(payload.row));
      if (!t || cleanValue(t.values.School) !== cleanValue(payload.school)) throw new PortalError('We could not find that follow-up. Refresh and try again.');
      writeRow(sheet, t.row, { 'Follow-up Done': true });
      logStaffChange(ss, staff, 'Complete follow-up', cleanValue(payload.school), 'Follow-up Done', 'FALSE', 'TRUE', new Date());
    });
    syncWorkspace(ss);
    return staffLoad(ss, staff);
  }

  const id = cleanValue(payload.brycId);
  const found = findMasterRecord(ss, id);
  if (!found) throw new PortalError('We could not find that Fellow or prospective student.');
  const action = cleanValue(found.values['Next Action']);
  if (CONFIG.autoActions.includes(action)) throw new PortalError("This next step clears on its own when their status changes.");
  staffUpdateStudent(ss, staff, { brycId: id, changes: { 'Next Action': '' } });
  return staffLoad(ss, staff);
}


/* =========================================================
   WHAT THE WORKSPACE SHOWS
   ========================================================= */

// `context` is summaryContext(ss): each school's campus and the recruitment year.
function studentSummary(r, context) {

  const own = campusName(r['BRYC Campus']), fromSchool = context.schoolCampus[normalizeText(r.School)] || '';
  return {
    id: cleanValue(r['BRYC ID']),
    first: cleanValue(r['Fellow First Name']), last: cleanValue(r['Fellow Last Name']),
    year: cleanValue(r['Program Year']), grade: cleanValue(r.Grade), school: cleanValue(r.School),
    // The funnel: the grade they'd be in for the recruitment year, and their campus.
    recruitGrade: recruitGrade(r, context), campus: own || fromSchool, campusFrom: own ? 'student' : fromSchool ? 'school' : '',
    source: cleanValue(r['Recruitment Source']), addedBy: cleanValue(r['Added By']),
    guardian: [r['Guardian First Name'], r['Guardian Last Name']].map(cleanValue).filter(Boolean).join(' '),
    guardianPhone: cleanValue(r['Guardian Phone Number']), guardianEmail: cleanValue(r['Guardian Email']),
    referral: isoDate(r['Referral Date']), inquiry: isoDate(r['Inquiry Date']), applied: isoDate(r['Application Date']),
    referredBy: cleanValue(r['Referred By']), onboarded: isoDate(r['Onboarding Date']),
    appStatus: cleanValue(r['Application Status']), decision: cleanValue(r.Decision), released: isReleased(r['Decision Released']),
    onboarding: cleanValue(r['Onboarding Status']),
    incomeRequired: cleanValue(r['Income Verification Required']), incomeStatus: cleanValue(r['Income Verification Status']),
    ramStatus: cleanValue(r['Current RAM Status']), nextAction: cleanValue(r['Next Action']),
    followUp: { status: cleanValue(r['Follow-up Status']), about: cleanValue(r['Follow-up For']), updated: isoDate(r['Follow-up Updated']) },
    lastActivity: isoDate(r['Last Activity']), notes: cleanValue(r['RAM Notes']), householdId: cleanValue(r['Household ID'])
  };
}


function overviewCounts(students, lists) {

  const count = fn => students.filter(fn).length;
  // LISTS order first, then any status MASTER has that LISTS doesn't.
  const statuses = lists.ramStatus.concat([...new Set(students.map(s => s.ramStatus).filter(s => s && !lists.ramStatus.includes(s)))]);
  const pipeline = statuses.map(status => ({ status: status, count: count(s => s.ramStatus === status) })).filter(p => p.count);
  return {
    students: students.length,
    referrals: count(s => s.referral),
    inquiries: count(s => s.inquiry),
    applications: count(s => s.applied),
    awaitingReview: count(s => s.applied && !s.decision),
    toRelease: count(s => s.decision && !s.released),
    admitted: count(s => isAdmitted(s.decision)),
    onboarded: count(s => /complete/i.test(s.onboarding)),
    fellows: count(s => STAFF.fellowStatuses.includes(s.ramStatus)),
    incomePending: count(s => normalizeText(s.incomeRequired) === 'yes' && !/verified|complete|not required/i.test(s.incomeStatus)),
    pipeline: pipeline
  };
}


// Seats and returning Fellows for each grade and campus this recruitment year
// (GOALS tab). The workspace counts students against them (ram-workspace.js).
function funnelTargets(ss, lists, forYear) {

  const year = forYear || recruitmentYear(ss), targets = {};
  let updated = '', updatedBy = '';
  readObjects(ss.getSheetByName(STAFF.goalsSheet)).filter(r => cleanValue(r['Recruitment Year']) === year && cleanValue(r.Grade)).forEach(r => {
    const grade = cleanValue(r.Grade);
    targets[grade] = {};
    STAFF.campuses.forEach(c => {
      targets[grade][c] = { capacity: Number(r[c + ' Capacity']) || 0, returning: Number(r[c + ' Returning']) || 0 };
    });
    const when = isoDate(r.Updated);
    if (when > updated) { updated = when; updatedBy = cleanValue(r['Updated By']); }
  });
  return { year: year, programYear: recruitmentProgramYear(ss), campuses: STAFF.campuses, grades: lists.grades,
    targets: targets, updated: updated, updatedBy: updatedBy };
}


// The year in session: seats (GOALS tab) and the Fellows enrolled now, by grade
// and campus, read live from the Fellowship sheet's Master Fellow List.
function inSessionFunnel(ss, lists) {

  const cfg = STAFF.inSession;
  const out = Object.assign(funnelTargets(ss, lists, cfg.year), { programYear: cfg.programYear, fellows: null, error: '' });
  try { out.fellows = fellowsNow(); }
  catch (err) {
    console.error('Fellowship sheet: ' + err.message);
    out.error = 'Could not read the Fellowship sheet (' + err.message + ').';
  }
  return out;
}


// {counts: {grade: {campus: {returning, new}}}, total, readAt}. Cached for a
// couple of minutes so a burst of syncs reads the sheet once.
function fellowsNow() {

  const cfg = STAFF.inSession, cache = CacheService.getScriptCache(), key = 'fellows-now:' + cfg.spreadsheetId;
  const cached = cache.get(key);
  if (cached) return JSON.parse(cached);
  const sheet = SpreadsheetApp.openById(cfg.spreadsheetId).getSheetByName(cfg.sheet);
  if (!sheet) throw new Error(`no "${cfg.sheet}" tab`);
  const counts = {};
  let total = 0;
  readObjects(sheet).forEach(r => {
    const n = Number((cleanValue(r.Grade).match(/\d{1,2}/) || [])[0]);
    if (!n || isBlank(r['Fellow First Name']) && isBlank(r['Fellow Last Name'])) return;
    const grade = n + 'th', campus = campusName(r.Campus), kind = normalizeText(r['Fellow Type']) === 'returning' ? 'returning' : 'new';
    const slot = ((counts[grade] = counts[grade] || {})[campus] = counts[grade][campus] || { returning: 0, new: 0 });
    slot[kind]++;
    total++;
  });
  const result = { counts: counts, total: total, readAt: new Date().toISOString() };
  cache.put(key, JSON.stringify(result), cfg.cacheSeconds);
  return result;
}


// What studentSummary needs from other tabs, read once.
function summaryContext(ss) {

  if (READ_MEMO && READ_MEMO.summaryContext) return READ_MEMO.summaryContext;
  const schoolCampus = {};
  schoolRows(ss).forEach(s => { const c = campusName(s.campus); if (c) schoolCampus[normalizeText(s.name)] = c; });
  const programYear = recruitmentProgramYear(ss);
  const context = { schoolCampus: schoolCampus, programYear: programYear, startYear: Number(programYear.slice(0, 4)) };
  if (READ_MEMO) READ_MEMO.summaryContext = context;
  return context;
}


// The grade a student would be in during the recruitment year (2027-2028 for
// PY28), or '' if they don't count toward it. Applications record the grade for
// their school year. Referral and Get more info forms record the current grade,
// so it moves ahead one grade for each school year until the recruitment year.
function recruitGrade(r, context) {

  const n = Number((cleanValue(r.Grade).match(/\d{1,2}/) || [])[0]);
  if (!n) return '';
  const programYear = cleanValue(r['Program Year']);
  let grade = n;
  if (programYear) {
    if (programYear.replace(/[–—]/g, '-') !== context.programYear) return '';
  } else {
    const first = [isoDate(r['Referral Date']), isoDate(r['Inquiry Date'])].filter(Boolean).sort()[0];
    // School years start in August.
    const schoolYear = first ? Number(first.slice(0, 4)) - (Number(first.slice(5, 7)) >= 8 ? 0 : 1) : context.startYear - 1;
    grade = n + Math.max(0, context.startYear - schoolYear);
  }
  return grade >= STAFF.firstGrade && grade <= 12 ? grade + 'th' : '';
}


// "downtown" -> "Downtown"; anything else -> ''.
function campusName(value) {

  const v = normalizeText(value);
  return STAFF.campuses.find(c => c.toLowerCase() === v) || '';
}


// PY28 RAM HQ -> 2027-2028. Without a PY in the sheet name, the latest application year.
function recruitmentProgramYear(ss) {

  const m = String(ss.getName()).match(/\bPY\s?(\d{2})\b/i);
  if (m) { const start = 2000 + Number(m[1]) - 1; return start + '-' + (start + 1); }
  return PORTAL.applicationWindows.map(w => w.year).sort().pop();
}


function recruitmentYear(ss) {

  const m = String(ss.getName()).match(/\bPY\s?(\d{2})\b/i);
  return m ? 'PY' + m[1] : 'This year';
}


// `progress` is Needs follow-up, In progress, or Complete. A student's progress
// is about one next step: when the next step changes, the new one needs
// follow-up, and the one just completed stays listed as Complete.
function followUps(ss, students) {

  const list = [];
  students.forEach(s => {
    const name = [s.first, s.last].filter(Boolean).join(' '), f = s.followUp || {};
    const base = { kind: 'student', id: s.id, name: name, status: s.ramStatus };
    if (s.nextAction && s.nextAction !== 'No Action') {
      list.push(Object.assign({}, base, { action: s.nextAction, since: s.lastActivity, custom: !CONFIG.autoActions.includes(s.nextAction),
        progress: f.about === s.nextAction && STAFF.followUpStatuses.includes(f.status) ? f.status : 'Needs follow-up',
        updated: f.about === s.nextAction ? f.updated : '' }));
    }
    if (f.status === 'Complete' && f.about && f.about !== s.nextAction) {
      list.push(Object.assign({}, base, { action: f.about, progress: 'Complete', updated: f.updated, history: true }));
    }
  });

  readRows(ss.getSheetByName(STAFF.touchpointsSheet))
    .filter(t => !isBlank(t.values.School) && !isBlank(t.values['Follow-up Date']))
    .forEach(t => {
      const v = touchpointView(t);
      list.push({ kind: 'school', row: t.row, school: v.school, action: v.nextStep || 'Follow up', contact: v.contact, due: v.followUp, progress: touchpointProgress(t.values) });
    });

  return list;
}


function studentProgress(values) {

  const status = cleanValue(values['Follow-up Status']);
  return cleanValue(values['Follow-up For']) === cleanValue(values['Next Action']) && STAFF.followUpStatuses.includes(status) ? status : 'Needs follow-up';
}


function touchpointProgress(values) {

  if (isTrue(values['Follow-up Done'])) return 'Complete';
  return cleanValue(values['Follow-up Status']) === 'In progress' ? 'In progress' : 'Needs follow-up';
}


// Several STAFF_LOG rows in one write.
function appendLog(ss, entries) {

  const log = portalSheetWith(ss, STAFF.logSheet, STAFF.headers.STAFF_LOG);
  const headers = log.getRange(1, 1, 1, log.getLastColumn()).getDisplayValues()[0];
  const rows = entries.map(e => headers.map(h => (h in e ? (e[h] instanceof Date ? e[h] : cleanValue(e[h])) : '')));
  log.getRange(log.getLastRow() + 1, 1, rows.length, headers.length).setValues(rows);
}


function schoolRows(ss) {

  return readObjects(ss.getSheetByName(PORTAL.schoolsSheet)).filter(r => !isBlank(r.School)).map(r => ({
    id: cleanValue(r['School ID']), name: cleanValue(r.School), district: cleanValue(r['School District']), parish: cleanValue(r['School Parish']),
    status: cleanValue(r['Partnership Status']), campus: cleanValue(r['BRYC Campus']), day: cleanValue(r['Program Day']), lead: cleanValue(r['Staff Lead']),
    phone: cleanValue(r['Main Phone']), address: cleanValue(r.Address), website: cleanValue(r.Website), route: /^y/i.test(cleanValue(r['Transportation Route'] || r['Transportation Route (From PY27)'])),
    primaryContact: cleanValue(r['Primary Contact']), contacts: Number(r['# Contacts']) || 0,
    lastTouchpoint: isoDate(r['Last Touchpoint']), nextFollowUp: isoDate(r['Next Follow-up'])
  }));
}


function touchpointView(t) {

  const v = t.values;
  return { row: t.row, id: cleanValue(v['Touchpoint ID']), date: isoDate(v.Date), school: cleanValue(v.School), contact: cleanValue(v.Contact),
    type: cleanValue(v.Type), staff: cleanValue(v.Staff), summary: cleanValue(v.Summary), nextStep: cleanValue(v['Next Step']),
    followUp: isoDate(v['Follow-up Date']), done: isTrue(v['Follow-up Done']) };
}


// Dropdown choices, from the LISTS tab so staff and the sheet always agree.
function staffLists(ss) {

  const rows = readObjects(ss.getSheetByName(PORTAL.listsSheet));
  const column = h => rows.map(r => cleanValue(r[h])).filter(Boolean);
  return {
    applicationStatus: column('Application Status'),
    decision: column('Decision'),
    ramStatus: column('Current RAM Status (automatic)'),
    nextAction: column('Next Action'),
    contactTitles: STAFF.contactTitles, contactMethods: STAFF.contactMethods,
    touchpointTypes: STAFF.touchpointTypes, partnershipStatuses: STAFF.partnershipStatuses,
    campuses: STAFF.campuses, programDays: STAFF.programDays,
    consentSources: STAFF.consentSources, heardAbout: STAFF.heardAbout,
    grades: column('Grade').length ? column('Grade').filter(g => Number((g.match(/\d{1,2}/) || [])[0]) >= STAFF.firstGrade) : STAFF.grades
  };
}


/* =========================================================
   HELPERS
   ========================================================= */

// The TEAM tab (or STAFF, its earlier name).
function staffSheet(ss) {

  return ss.getSheetByName(STAFF.sheet) || ss.getSheetByName(STAFF.oldSheet) || portalSheetWith(ss, STAFF.sheet, STAFF.headers.TEAM);
}


// Admin, or Team (also accepts Staff, the earlier name).
function teamRole(value) {

  const v = normalizeText(value);
  return v === 'admin' ? 'Admin' : ['team', 'team member', 'staff'].includes(v) ? 'Team' : '';
}


// SCHOOLS fills Primary Contact, # Contacts, Last Touchpoint, and Next Follow-up
// with formulas. A new school gets the same formulas as the school above it.
function copySummaryFormulas(sheet, row) {

  const map = getHeaderMap(sheet);
  ['Primary Contact', '# Contacts', 'Last Touchpoint', 'Next Follow-up'].forEach(h => {
    const col = map[normalizeHeader(h)];
    if (!col) return;
    for (let r = row - 1; r >= Math.max(2, row - 5); r--) {
      const source = sheet.getRange(r, col);
      if (source.getFormula()) { source.copyTo(sheet.getRange(row, col)); return; }
    }
  });
}


function logStaffChange(ss, staff, action, record, field, from, to, when) {

  const log = portalSheetWith(ss, STAFF.logSheet, STAFF.headers.STAFF_LOG);
  appendByHeader(log, { Time: when || new Date(), Staff: staff.email, Action: action, Record: record, Field: field,
    'Old Value': cleanValue(from instanceof Date ? isoDate(from) : from), 'New Value': cleanValue(to) });
}


function portalSheetWith(ss, name, headers) {

  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return sheet;
}


function masterRows(ss) {

  return readObjects(ss.getSheetByName(CONFIG.masterSheet)).filter(r => !isBlank(r['BRYC ID']));
}


// The MASTER row for a BRYC ID, with values and what the sheet displays.
function findMasterRecord(ss, id) {

  if (isBlank(id)) return null;
  const master = ss.getSheetByName(CONFIG.masterSheet);
  const found = findRow(master, 'BRYC ID', id);
  if (!found) return null;
  const width = master.getLastColumn();
  const headers = master.getRange(1, 1, 1, width).getDisplayValues()[0];
  const shown = master.getRange(found.row, 1, 1, width).getDisplayValues()[0];
  const display = {};
  headers.forEach((h, i) => { if (h) display[h] = shown[i]; });
  return { row: found.row, values: found.values, display: display };
}


// A tab's displayed values (dates as the sheet shows them), read once while syncing.
function displayTable(ss, name) {

  const key = 'display:' + name;
  if (READ_MEMO && READ_MEMO[key]) return READ_MEMO[key];
  const sheet = ss.getSheetByName(name);
  let table = { headers: [], rows: [] };
  if (sheet && sheet.getLastRow() >= 1 && sheet.getLastColumn() >= 1) {
    const all = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getDisplayValues();
    table = { headers: all[0], rows: all.slice(1) };
  }
  if (READ_MEMO) READ_MEMO[key] = table;
  return table;
}


// Rows with their sheet row numbers.
function readRows(sheet) {

  return readObjects(sheet).map((values, i) => ({ row: i + 2, values: values }));
}


// School tabs keep checkboxes far down the sheet, so a new row goes in the
// first row whose key column is empty, not after the last checkbox.
function writeFirstEmpty(sheet, keyHeader, fields) {

  const rows = readObjects(sheet);
  const i = rows.findIndex(r => isBlank(r[keyHeader]));
  const row = i < 0 ? Math.max(sheet.getLastRow(), 1) + 1 : i + 2;
  writeRow(sheet, row, fields);
  return row;
}


function nextSequenceId(sheet, header, prefix, digits) {

  let highest = 0;
  readObjects(sheet).forEach(r => {
    const m = cleanValue(r[header]).match(new RegExp('^' + prefix + '(\\d+)$'));
    if (m) highest = Math.max(highest, Number(m[1]));
  });
  return prefix + String(highest + 1).padStart(digits || 4, '0');
}


// "2026-12-03" as a date at noon, so time zones never move it a day.
function parseDay(value) {

  const m = cleanValue(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return isNaN(d.getTime()) ? null : d;
}


function isTrue(value) {

  return value === true || ['true', 'yes', '1'].includes(normalizeText(value));
}


/* =========================================================
   MANUAL ENTRY AND STAFF-RECORDED TEXTING CONSENT
   ========================================================= */

// Checks what staff said about texting consent. Returns null when they didn't
// check the box, or { how, note } when they did.
function consentFromStaff(raw) {

  const c = raw || {};
  if (!isTrue(c.agreed)) return null;
  const how = cleanValue(c.how);
  if (!STAFF.consentSources.includes(how)) throw new PortalError('Please choose how the family agreed to texts.');
  const note = cleanValue(c.note).slice(0, 300);
  if (how.startsWith('Other') && !note) throw new PortalError('Please add a note about how the family agreed to texts.');
  return { how: how, note: note };
}


// A prospect a team member adds by hand (from a school visit, a call, a
// sign-up sheet). Saved to INQUIRIES_RAW like a Get more info form, marked
// Entered By, and processed right away. No thank-you email goes out.
// payload: { fields: {...}, notes, consent: { agreed, how, note } }
function staffAddProspect(ss, staff, payload) {

  const input = payload.fields || {};
  const fields = {};
  STAFF.prospectFields.forEach(h => {
    let v = cleanValue(input[h]).slice(0, CONFIG.maxValueLength);
    if (/^[=+\-@]/.test(v)) v = "'" + v;
    if (v) fields[h] = v;
  });
  if (!fields['Student First Name']) throw new PortalError("Please enter at least the student's first name.");
  ['Student Phone', 'Guardian Phone'].forEach(h => {
    if (fields[h] && !textablePhone(fields[h])) throw new PortalError(`${h} doesn't look like a 10-digit US number.`);
  });

  const consent = consentFromStaff(payload.consent);
  if (consent && !fields['Student Phone'] && !fields['Guardian Phone']) throw new PortalError('Add a phone number to record that the family agreed to texts.');

  const sheet = ss.getSheetByName(CONFIG.forms.inquiry.sheet);
  const extra = ['Entered By', 'Submitted By', 'Text Consent', 'Text Consent Source', 'Thank-You Sent'];
  ensureHeaders(sheet, STAFF.prospectFields.concat(extra));
  Object.assign(fields, {
    Timestamp: new Date(), 'Entered By': staff.email, 'Submitted By': 'BRYC team (manual entry)',
    'How did you first hear about BRYC?': fields['How did you first hear about BRYC?'] || 'BRYC team (manual entry)',
    // Entered by hand, so there is no family to thank by email.
    'Thank-You Sent': 'Not sent (manual entry)'
  });
  if (consent) Object.assign(fields, { 'Text Consent': 'Yes', 'Text Consent Source': consent.how + (consent.note ? ': ' + consent.note : '') });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let id;
  try {
    appendByHeader(sheet, fields);
    const row = sheet.getLastRow();
    processResponseRow(ss, sheet, row);
    id = cleanValue(getResponseObject(sheet, row)['BRYC ID']);
  } finally {
    lock.releaseLock();
  }
  if (typeof READ_MEMO !== 'undefined' && READ_MEMO) Object.keys(READ_MEMO).forEach(k => delete READ_MEMO[k]);

  const notes = cleanValue(payload.notes).slice(0, STAFF.maxNote);
  const master = ss.getSheetByName(CONFIG.masterSheet);
  ensureHeaders(master, ['Added By']);
  const found = id ? findRow(master, 'BRYC ID', id) : null;
  if (found) {
    const map = getHeaderMap(master);
    // Who added them by hand, unless the student was already on MASTER.
    setMasterIfBlank(master, found.row, map, 'Added By', staff.email);
    if (notes) {
      const was = cleanValue(getMasterValue(master, found.row, map, 'RAM Notes'));
      setMasterValue(master, found.row, map, 'RAM Notes', (was ? was + '\n' + notes : notes).replace(/^[=+\-@]/, "'$&"));
    }
  }
  logStaffChange(ss, staff, 'Added prospect', id, 'Manual entry', '', [fields['Student First Name'], fields['Student Last Name']].filter(Boolean).join(' '));
  if (consent) logStaffChange(ss, staff, 'Recorded texting consent', id, 'Text Consent', '', 'Yes: ' + fields['Text Consent Source']);

  return { brycId: id, student: studentDetail(ss, id) };
}


// Records (or removes) a household's texting consent from a student's record.
// payload: { brycId, consent: { agreed, how, note } }
function staffSetTextConsent(ss, staff, payload) {

  const id = cleanValue(payload.brycId);
  const record = findMasterRecord(ss, id);
  if (!record) throw new PortalError('We could not find that Fellow or prospective student.');
  const consent = consentFromStaff(payload.consent);
  const household = cleanValue(record.values['Household ID']);

  markTextConsent(ss, household, [id], !!consent);
  // Taking consent back also clears the household form's yes, which covers every student in it.
  const homes = !consent && household ? ss.getSheetByName(PORTAL.householdsSheet) : null;
  if (homes) readRows(homes).filter(r => cleanValue(r.values['Household ID']) === household && normalizeText(r.values['Text Consent']) === 'yes')
    .forEach(r => writeRow(homes, r.row, { 'Text Consent': 'No' }));
  const master = ss.getSheetByName(CONFIG.masterSheet);
  ensureHeaders(master, ['Text Consent Source', 'Text Consent Recorded By']);
  const map = getHeaderMap(master);
  const source = consent ? consent.how + (consent.note ? ': ' + consent.note : '') : '';
  readRows(master).forEach(r => {
    const rid = cleanValue(r.values['BRYC ID']);
    if (!rid || !(rid === id || (household && cleanValue(r.values['Household ID']) === household))) return;
    setMasterValue(master, r.row, map, 'Text Consent Source', source ? source.replace(/^[=+\-@]/, "'$&") : 'Removed by staff');
    setMasterValue(master, r.row, map, 'Text Consent Recorded By', staff.email);
  });
  if (typeof READ_MEMO !== 'undefined' && READ_MEMO) Object.keys(READ_MEMO).forEach(k => delete READ_MEMO[k]);
  logStaffChange(ss, staff, consent ? 'Recorded texting consent' : 'Removed texting consent', id, 'Text Consent',
    cleanValue(record.values['Text Consent']), consent ? 'Yes: ' + source : 'No');

  return { student: studentDetail(ss, id) };
}
