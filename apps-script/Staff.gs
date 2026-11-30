/* =========================================================
   BRYC RAM WORKSPACE (STAFF)
   The staff workspace on the admissions site reads and updates RAM HQ
   through these requests. Staff sign in with their @thebryc.org Google
   account; every request carries that sign-in token, which is checked with
   Google, and the account must be listed as Active on the STAFF tab.

   Lives in the same Apps Script project as Code.gs and Portal.gs.
   ========================================================= */

const STAFF = {
  sheet: 'STAFF',
  logSheet: 'STAFF_LOG',
  domain: 'thebryc.org',
  headers: {
    STAFF: ['Email', 'Name', 'Role', 'Active', 'Added'],
    STAFF_LOG: ['Time', 'Staff', 'Action', 'Record', 'Field', 'Old Value', 'New Value']
  },

  // MASTER columns staff can change from the workspace. Decisions are Admin-only
  // because setting and releasing them emails the family.
  editable: ['Application Status', 'Next Action', 'RAM Notes'],
  adminOnly: ['Decision', 'Decision Released'],

  contactsSheet: 'SCHOOL_CONTACTS',
  touchpointsSheet: 'SCHOOL_TOUCHPOINTS',
  contactTitles: ['Principal', 'Assistant Principal', 'School Counselor', 'College & Career Counselor', 'Teacher', 'Front Office', 'District Staff', 'Other'],
  contactMethods: ['Email', 'Phone', 'Text'],
  touchpointTypes: ['Email', 'Call', 'Text', 'Meeting', 'School Visit', 'Presentation', 'Lunch Visit', 'College Fair', 'Event', 'Other'],
  partnershipStatuses: ['Prospect', 'Active', 'Paused', 'Inactive'],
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
      addContact: staffAddContact, logTouchpoint: staffLogTouchpoint, completeFollowUp: staffCompleteFollowUp };
    const action = actions[payload.staffAction];
    if (!action) throw new PortalError('Unknown request.');

    return jsonResponse(Object.assign({ ok: true }, action(ss, staff, payload)));

  } catch (err) {

    if (err instanceof PortalError) return jsonResponse({ ok: false, error: err.message });
    console.error(err);
    return jsonResponse({ ok: false, error: 'Something went wrong on our end. Please try again.' });

  }
}


// A verified @thebryc.org Google account listed as Active on the STAFF tab.
function requireStaff(ss, user) {

  const denied = 'Your account has not been approved for the RAM Workspace. Ask a RAM administrator to add you to the STAFF tab in RAM HQ.';
  if (!user.verified || !user.email.endsWith('@' + STAFF.domain)) throw new PortalError('Please sign in with your BRYC (@thebryc.org) Google account.');

  const row = readObjects(staffSheet(ss)).find(r => cleanValue(r.Email).toLowerCase() === user.email);
  if (!row || !isTrue(row.Active)) throw new PortalError(denied);
  const role = normalizeText(row.Role) === 'admin' ? 'Admin' : normalizeText(row.Role) === 'staff' ? 'Staff' : '';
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

  const students = masterRows(ss).map(studentSummary);
  const lists = staffLists(ss);
  return {
    lists: lists,
    overview: overviewCounts(students, lists),
    students: students,
    followUps: followUps(ss, students),
    schools: schoolRows(ss)
  };
}


// One student: their MASTER record, application answers, and history.
function staffStudent(ss, staff, payload) {

  const student = studentDetail(ss, cleanValue(payload.brycId));
  if (!student) throw new PortalError('We could not find that student.');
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

  return Object.assign(studentSummary(values), {
    record: display,
    application: latest(byId(CONFIG.forms.application.sheet)),
    inquiry: latest(byId(CONFIG.forms.inquiry.sheet)),
    referral: latest(byId(CONFIG.forms.referral.sheet)),
    emails: emails,
    history: history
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
    clean[field] = /^[=+\-@]/.test(text) ? "'" + text : text;
  });

  withLock(() => {
    const master = ss.getSheetByName(CONFIG.masterSheet);
    const found = findMasterRecord(ss, id);
    if (!found) throw new PortalError('We could not find that student.');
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


// A follow-up staff typed into Next Action clears; a school follow-up is checked done.
// Next actions the script sets clear on their own when the student's status changes.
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
  if (!found) throw new PortalError('We could not find that student.');
  const action = cleanValue(found.values['Next Action']);
  if (CONFIG.autoActions.includes(action)) throw new PortalError("This next step clears on its own when the student's status changes.");
  staffUpdateStudent(ss, staff, { brycId: id, changes: { 'Next Action': '' } });
  return staffLoad(ss, staff);
}


/* =========================================================
   WHAT THE WORKSPACE SHOWS
   ========================================================= */

function studentSummary(r) {

  return {
    id: cleanValue(r['BRYC ID']),
    first: cleanValue(r['Fellow First Name']), last: cleanValue(r['Fellow Last Name']),
    year: cleanValue(r['Program Year']), grade: cleanValue(r.Grade), school: cleanValue(r.School),
    source: cleanValue(r['Recruitment Source']),
    guardian: [r['Guardian First Name'], r['Guardian Last Name']].map(cleanValue).filter(Boolean).join(' '),
    guardianPhone: cleanValue(r['Guardian Phone Number']), guardianEmail: cleanValue(r['Guardian Email']),
    referral: isoDate(r['Referral Date']), inquiry: isoDate(r['Inquiry Date']), applied: isoDate(r['Application Date']),
    appStatus: cleanValue(r['Application Status']), decision: cleanValue(r.Decision), released: isReleased(r['Decision Released']),
    onboarding: cleanValue(r['Onboarding Status']),
    incomeRequired: cleanValue(r['Income Verification Required']), incomeStatus: cleanValue(r['Income Verification Status']),
    ramStatus: cleanValue(r['Current RAM Status']), nextAction: cleanValue(r['Next Action']),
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
    incomePending: count(s => normalizeText(s.incomeRequired) === 'yes' && !/verified|complete|not required/i.test(s.incomeStatus)),
    pipeline: pipeline
  };
}


function followUps(ss, students) {

  const list = students.filter(s => s.nextAction && s.nextAction !== 'No Action').map(s => ({
    kind: 'student', id: s.id, name: [s.first, s.last].filter(Boolean).join(' '), action: s.nextAction,
    status: s.ramStatus, since: s.lastActivity, custom: !CONFIG.autoActions.includes(s.nextAction)
  }));

  readRows(ss.getSheetByName(STAFF.touchpointsSheet))
    .filter(t => !isBlank(t.values.School) && !isBlank(t.values['Follow-up Date']) && !isTrue(t.values['Follow-up Done']))
    .forEach(t => { const v = touchpointView(t); list.push({ kind: 'school', row: t.row, school: v.school, action: v.nextStep || 'Follow up', contact: v.contact, due: v.followUp }); });

  return list;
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
    touchpointTypes: STAFF.touchpointTypes, partnershipStatuses: STAFF.partnershipStatuses
  };
}


/* =========================================================
   HELPERS
   ========================================================= */

function staffSheet(ss) {

  return portalSheetWith(ss, STAFF.sheet, STAFF.headers.STAFF);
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


function nextSequenceId(sheet, header, prefix) {

  let highest = 0;
  readObjects(sheet).forEach(r => {
    const m = cleanValue(r[header]).match(new RegExp('^' + prefix + '(\\d+)$'));
    if (m) highest = Math.max(highest, Number(m[1]));
  });
  return prefix + String(highest + 1).padStart(4, '0');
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
