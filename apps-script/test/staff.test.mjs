// Staff workspace tests: who gets in, what loads, and every change staff can make.
// Usage (from apps-script/test): node --test staff.test.mjs
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {HEADERS, Sheet, createEnv, token} from './harness.mjs';

let sheets, ctx, mails;
const CONTACT_HEADERS = ['Contact ID', 'School', 'First Name', 'Last Name', 'Title', 'Email', 'Phone', 'Preferred Contact Method', 'Primary Contact', 'Status', 'Notes', 'Added', 'Updated'];
const TOUCH_HEADERS = ['Touchpoint ID', 'Date', 'School', 'Contact', 'Type', 'Staff', 'Summary', 'Next Step', 'Follow-up Date', 'Follow-up Done'];

beforeEach(() => {
  ({sheets, ctx, mails} = createEnv());
  sheets.STAFF = new Sheet('STAFF', 90, ['Email', 'Name', 'Role', 'Active', 'Added']);
  sheets.STAFF.appendRow(['forrest@thebryc.org', 'Forrest Middlebrook', 'Admin', true, '']);
  sheets.STAFF.appendRow(['ana@thebryc.org', 'Ana Staff', 'Staff', true, '']);
  sheets.STAFF.appendRow(['old@thebryc.org', 'Former Staff', 'Staff', false, '']);
  sheets.SCHOOLS = new Sheet('SCHOOLS', 91, ['School', 'School District', 'School Parish', 'Notes', 'Transportation Route (From PY27)', 'School ID', 'Partnership Status',
    'BRYC Campus', 'Program Day', 'Staff Lead', 'Main Phone', 'Address', 'Website', 'Primary Contact', '# Contacts', 'Last Touchpoint', 'Next Follow-up']);
  sheets.SCHOOLS.appendRow(['Thrive Academy', 'Thrive Academy', 'East Baton Rouge', '', 'Yes', 'SCH-087', 'Active', 'Downtown', 'Tuesday', 'Ana', '(225) 367-6855', '2585 Brightside Drive', '', '', 0, '', '']);
  sheets.SCHOOLS.appendRow(['Brusly High School', 'WBR', 'West Baton Rouge', '', 'No', 'SCH-089', 'Prospect', '', '', '', '', '', '', '', 0, '', '']);
  // Like RAM HQ: checkbox columns hold FALSE far below the last real row.
  sheets.SCHOOL_CONTACTS = new Sheet('SCHOOL_CONTACTS', 92, CONTACT_HEADERS);
  sheets.SCHOOL_TOUCHPOINTS = new Sheet('SCHOOL_TOUCHPOINTS', 93, TOUCH_HEADERS);
  for (let r = 4; r <= 30; r++) { sheets.SCHOOL_CONTACTS.set(r, 9, false); sheets.SCHOOL_TOUCHPOINTS.set(r, 10, false); }
});

const call = body => ctx.doPost({postData: {contents: JSON.stringify(body)}}).body;
const staff = (email, verified = true) => (staffAction, extra = {}) => call(Object.assign({staffAction, idToken: token('uid-' + email, email, verified)}, extra));
const admin = staff('forrest@thebryc.org'), ana = staff('ana@thebryc.org');
const master = header => sheets.MASTER.cell(2, HEADERS.MASTER.indexOf(header) + 1);
// Dates made inside the scripts' sandbox aren't this file's Date.
const isDate = v => Object.prototype.toString.call(v) === '[object Date]';

// One family-submitted application, processed into MASTER as PY28-0001.
function applicant() {
  const casey = (action, extra = {}) => call(Object.assign({action, idToken: token('uid-casey', 'casey@example.com')}, extra));
  casey('saveHousehold', {fields: {'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt', 'Guardian Phone': '2255550123',
    'Guardian Email': 'casey@example.com', 'Street Address': '123 Main St', 'City': 'Baton Rouge', 'State': 'LA', 'ZIP Code': '70802'}});
  const {studentKey} = casey('saveDraft', {answers: {studentFirst: 'Jordan'}, fields: {'Student First Name': 'Jordan', 'Student Last Name': 'Sample'}});
  casey('submitApplication', {studentKey, fields: {'Program Year': '2027-2028', 'Student First Name': 'Jordan', 'Student Last Name': 'Sample', 'Current Grade': '8th grade',
    'Grade in Program Year': '9th grade', 'School': 'Thrive Academy', 'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt',
    'Guardian Phone': '2255550123', 'Guardian Email': 'casey@example.com', 'Student Signature': 'Jordan Sample', 'Guardian Signature': 'Casey Sample',
    'Short Response #1': 'I joined the debate team.'}});
  ctx.processPending();
  return master('BRYC ID');
}

test('only approved, active @thebryc.org accounts get in', () => {
  assert.match(staff('someone@gmail.com')('load').error, /@thebryc\.org/);
  assert.match(staff('forrest@thebryc.org', false)('load').error, /@thebryc\.org/, 'an unverified account');
  assert.match(staff('new@thebryc.org')('load').error, /not been approved.*STAFF tab/);
  assert.match(staff('old@thebryc.org')('load').error, /not been approved/, 'inactive');
  assert.equal(ana('load').me.role, 'Team', 'the role "Staff" shows as Team');
  assert.equal(admin('load').me.role, 'Admin');
  assert.match(call({staffAction: 'load', idToken: 'junk'}).error, /sign in again/i);
});

test('load: overview, students, follow-ups, schools, and lists from RAM HQ', () => {
  const id = applicant();
  const out = ana('load');
  assert.equal(out.overview.applications, 1); assert.equal(out.overview.awaitingReview, 1);
  const s = out.students.find(x => x.id === id);
  assert.equal(s.first, 'Jordan'); assert.equal(s.school, 'Thrive Academy'); assert.equal(s.nextAction, 'Review Application');
  assert.ok(out.followUps.some(f => f.id === id && f.action === 'Review Application' && !f.custom));
  assert.equal(out.schools.find(x => x.name === 'Thrive Academy').route, true, 'reads the (From PY27) route column');
  assert.deepEqual([...out.lists.decision].slice(0, 2), ['Admitted', 'Waitlisted - Capacity']);
});

test('a student opens with their application answers', () => {
  const id = applicant();
  const {student} = ana('student', {brycId: id});
  assert.equal(student.application['Short Response #1'], 'I joined the debate team.');
  assert.equal(student.record['Fellow First Name'], 'Jordan');
  assert.ok(student.emails.some(e => /received/i.test(e.subject)));
  assert.match(ana('student', {brycId: 'PY28-9999'}).error, /could not find/);
});

test('staff update status, next action, and notes; only Admins set or release decisions', () => {
  const id = applicant();
  const out = ana('updateStudent', {brycId: id, changes: {'Application Status': 'Under review', 'RAM Notes': 'Called Casey 12/1.'}});
  assert.equal(out.ok, true, out.error);
  assert.equal(master('Application Status'), 'Under review'); assert.equal(master('RAM Notes'), 'Called Casey 12/1.');
  assert.equal(out.student.history.length, 2, 'both changes logged');
  assert.equal(sheets.STAFF_LOG.cell(2, 2), 'ana@thebryc.org');
  assert.match(ana('updateStudent', {brycId: id, changes: {Decision: 'Admitted'}}).error, /Only RAM administrators/);
  assert.match(ana('updateStudent', {brycId: id, changes: {'Application Status': 'Lost'}}).error, /from the list/);
  assert.match(ana('updateStudent', {brycId: id, changes: {'Fellow First Name': 'X'}}).error, /cannot be changed/);
});

test('an Admin decision works like editing MASTER: date, status, next action, and the family email', () => {
  const id = applicant();
  assert.match(admin('updateStudent', {brycId: id, changes: {'Decision Released': true}}).error, /Set a decision before releasing/);
  const before = mails.length;
  const out = admin('updateStudent', {brycId: id, changes: {Decision: 'Admitted', 'Decision Released': true}});
  assert.equal(out.ok, true, out.error);
  assert.ok(isDate(master('Decision Date')), 'Decision Date filled in');
  assert.equal(master('Current RAM Status'), 'Admitted'); assert.equal(master('Next Action'), 'Follow Up on Onboarding');
  assert.ok(mails.slice(before).some(m => /decision/i.test(m.subject)), 'the decision email goes to the family');
  assert.equal(out.student.released, true);
});

test('follow-ups: a typed next action can be completed; automatic ones clear with the status', () => {
  const id = applicant();
  assert.match(ana('completeFollowUp', {kind: 'student', brycId: id}).error, /clears on its own/);
  ana('updateStudent', {brycId: id, changes: {'Next Action': 'Call Casey about transportation'}});
  const typed = ana('load').followUps.find(f => f.id === id);
  assert.equal(typed.action, 'Call Casey about transportation'); assert.equal(typed.custom, true);
  const out = ana('completeFollowUp', {kind: 'student', brycId: id});
  assert.equal(out.ok, true, out.error);
  assert.equal(master('Next Action'), 'Review Application', 'back to the automatic next step');
});

test('schools: add contacts (one primary), log touchpoints, and complete school follow-ups', () => {
  let out = ana('addContact', {contact: {School: 'Thrive Academy', 'First Name': 'Pat', 'Last Name': 'Lee', Title: 'School Counselor', Email: 'pat@thrive.org', 'Primary Contact': true}});
  assert.equal(out.ok, true, out.error);
  assert.equal(sheets.SCHOOL_CONTACTS.cell(2, 2), 'Thrive Academy', 'written to the first empty row, not after the checkboxes');
  assert.equal(sheets.SCHOOL_CONTACTS.cell(2, 1), 'CON-0001');
  out = ana('addContact', {contact: {School: 'Thrive Academy', 'First Name': 'Sam', 'Last Name': 'Diaz', Phone: '2255550111', 'Primary Contact': true}});
  assert.deepEqual(out.school.contacts.map(c => [c.first, c.primary]), [['Pat', false], ['Sam', true]], 'only one primary contact');
  assert.match(ana('addContact', {contact: {School: 'Nowhere High', 'First Name': 'A', 'Last Name': 'B', Email: 'a@b.org'}}).error, /choose a school/);
  assert.match(ana('addContact', {contact: {School: 'Thrive Academy', 'First Name': 'A', 'Last Name': 'B'}}).error, /email or phone/);

  out = ana('logTouchpoint', {touchpoint: {School: 'Thrive Academy', Date: '2026-12-01', Contact: 'Pat Lee', Type: 'School Visit', Summary: 'Lunch table visit.',
    'Next Step': 'Send flyers', 'Follow-up Date': '2026-12-08'}});
  assert.equal(out.ok, true, out.error);
  const t = out.school.touchpoints[0];
  assert.equal(t.id, 'TP-0001'); assert.equal(t.staff, 'Ana Staff'); assert.equal(t.date.slice(0, 10), '2026-12-01');
  assert.ok(isDate(sheets.SCHOOL_TOUCHPOINTS.cell(2, 2)), 'dates are real dates for the SCHOOLS formulas');
  assert.match(ana('logTouchpoint', {touchpoint: {School: 'Thrive Academy', Type: 'Carrier pigeon', Summary: 'x'}}).error, /type from the list/);

  const follow = ana('load').followUps.find(f => f.kind === 'school');
  assert.equal(follow.school, 'Thrive Academy'); assert.equal(follow.action, 'Send flyers');
  assert.match(ana('completeFollowUp', {kind: 'school', row: follow.row, school: 'Brusly High School'}).error, /could not find/, 'row and school must match');
  out = ana('completeFollowUp', {kind: 'school', row: follow.row, school: 'Thrive Academy'});
  assert.equal(out.followUps.find(f => f.kind === 'school').progress, 'Complete', 'listed as complete, not removed');
  assert.equal(sheets.SCHOOL_TOUCHPOINTS.cell(follow.row, 10), true);
});

test('the tab can be named TEAM, and the role Team', () => {
  sheets.TEAM = new Sheet('TEAM', 94, ['Email', 'Name', 'Role', 'Active', 'Added']);
  sheets.TEAM.appendRow(['forrest@thebryc.org', 'Forrest Middlebrook', 'Admin', true, '']);
  sheets.TEAM.appendRow(['jo@thebryc.org', 'Jo Team', 'Team', true, '']);
  assert.equal(staff('jo@thebryc.org')('load').me.role, 'Team');
  assert.match(ana('load').error, /TEAM tab/, 'TEAM is used once it exists');
});

// A MASTER row from {header: value}.
const addMaster = fields => sheets.MASTER.appendRow(HEADERS.MASTER.map(h => h in fields ? fields[h] : ''));

test('funnel: each student\'s grade for the recruitment year (2027-2028) and campus', () => {
  addMaster({'BRYC ID': 'PY28-0101', 'Fellow First Name': 'App', 'Program Year': '2027-2028', Grade: '9th grade', School: 'Thrive Academy', 'Application Date': '2026-11-02'});
  addMaster({'BRYC ID': 'PY28-0102', 'Fellow First Name': 'Ref', Grade: '8th', School: 'Brusly High School', 'Referral Date': '2026-10-15'});
  addMaster({'BRYC ID': 'PY28-0103', 'Fellow First Name': 'Summer', Grade: '9th grade', 'Inquiry Date': '2027-08-20'});
  addMaster({'BRYC ID': 'PY28-0104', 'Fellow First Name': 'Late', 'Program Year': '2026-2027', Grade: '10th', 'Application Date': '2026-10-01'});
  addMaster({'BRYC ID': 'PY28-0105', 'Fellow First Name': 'Senior', Grade: '12th', 'Referral Date': '2026-11-01'});
  addMaster({'BRYC ID': 'PY28-0106', 'Fellow First Name': 'Seventh', Grade: '7th', 'Inquiry Date': '2027-03-01', School: 'thrive academy'});
  addMaster({'BRYC ID': 'PY28-0107', 'Fellow First Name': 'Sixth', Grade: '6th', 'Inquiry Date': '2027-03-01'});
  const by = id => ana('load').students.find(s => s.id === id);
  assert.equal(by('PY28-0101').recruitGrade, '9th', 'applications use the grade for their school year');
  assert.equal(by('PY28-0102').recruitGrade, '9th', 'a referral this fall: current 8th grader is a 9th grader next year');
  assert.equal(by('PY28-0103').recruitGrade, '9th', 'a form from August 2027 is already in the recruitment year');
  assert.equal(by('PY28-0104').recruitGrade, '', 'applied for another school year');
  assert.equal(by('PY28-0105').recruitGrade, '', 'a current senior has graduated by then');
  assert.equal(by('PY28-0106').recruitGrade, '8th', 'a current 7th grader joins as an 8th grader');
  assert.equal(by('PY28-0107').recruitGrade, '', 'a current 6th grader is too young for 2027-2028 (Fellows start in 8th)');
  // Campus: the school's BRYC Campus, unless the student has their own.
  assert.equal(by('PY28-0101').campus, 'Downtown'); assert.equal(by('PY28-0101').campusFrom, 'school');
  assert.equal(by('PY28-0106').campus, 'Downtown', 'school names match regardless of capitals');
  assert.equal(by('PY28-0102').campus, '', 'Brusly has no campus yet');
  assert.match(ana('updateStudent', {brycId: 'PY28-0102', changes: {'BRYC Campus': 'Uptown'}}).error, /campus from the list/);
  assert.equal(ana('updateStudent', {brycId: 'PY28-0102', changes: {'BRYC Campus': 'Airline'}}).ok, true);
  assert.ok(sheets.MASTER.rows[0].includes('BRYC Campus'), 'MASTER gets the column the first time');
  assert.equal(by('PY28-0102').campus, 'Airline'); assert.equal(by('PY28-0102').campusFrom, 'student');
  ana('updateStudent', {brycId: 'PY28-0101', changes: {'BRYC Campus': 'Airline'}});
  assert.equal(by('PY28-0101').campus, 'Airline', 'a student can differ from their school');
  ana('updateStudent', {brycId: 'PY28-0101', changes: {'BRYC Campus': ''}});
  assert.equal(by('PY28-0101').campus, 'Downtown', 'cleared: back to the school\'s campus');
});

test('Admins set seats and returning Fellows by grade and campus', () => {
  // An older GOALS tab is upgraded, and its rows are ignored.
  sheets.GOALS = new Sheet('GOALS', 95, ['Recruitment Year', 'Referrals', 'Prospects', 'Applications', 'Fellows', 'Updated', 'Updated By']);
  sheets.GOALS.appendRow(['PY28', 300, 200, 150, 100, '', '']);
  let f = ana('load').funnel;
  assert.equal(f.year, 'PY28'); assert.equal(f.programYear, '2027-2028');
  assert.deepEqual([...f.grades], ['8th', '9th', '10th', '11th', '12th'], 'no 7th grade: Fellows start in 8th');
  assert.deepEqual([...f.campuses], ['Downtown', 'Airline']);
  assert.deepEqual({...f.targets}, {});
  const targets = {'9th': {Downtown: {capacity: 50, returning: '10'}, Airline: {capacity: '50', returning: 23}}, '8th': {Downtown: {capacity: '25'}}};
  assert.match(ana('saveGoals', {targets}).error, /Only RAM administrators/);
  assert.match(admin('saveGoals', {targets: {'10th': {Airline: {capacity: 'many'}}}}).error, /10th grade Airline capacity as a whole number/);
  assert.match(admin('saveGoals', {targets: {'10th': {Airline: {returning: -2}}}}).error, /whole number/);
  const out = admin('saveGoals', {targets});
  assert.equal(out.ok, true, out.error);
  f = out.funnel;
  assert.deepEqual({...f.targets['9th'].Downtown}, {capacity: 50, returning: 10});
  assert.deepEqual({...f.targets['9th'].Airline}, {capacity: 50, returning: 23});
  assert.deepEqual({...f.targets['8th'].Airline}, {capacity: 0, returning: 0});
  assert.equal(f.updatedBy, 'Forrest Middlebrook');
  const H = sheets.GOALS.rows[0], rowFor = g => sheets.GOALS.rows.find(r => r[H.indexOf('Grade')] === g);
  assert.ok(H.includes('Grade') && H.includes('Airline Returning'), 'columns added to the older tab');
  assert.equal(rowFor('9th')[H.indexOf('Downtown Capacity')], 50);
  assert.equal(rowFor('10th'), undefined, 'grades left blank get no row');
  const logged = () => sheets.STAFF_LOG.rows.filter(r => r[2] === 'Set goal').length;
  assert.equal(logged(), 5, 'one line per number that changed');
  admin('saveGoals', {targets});
  assert.equal(logged(), 5, 'saving the same numbers changes nothing');
  assert.equal(sheets.GOALS.rows.slice(1).filter(r => r[H.indexOf('Grade')]).length, 2);
  admin('saveGoals', {targets: Object.assign({}, targets, {'9th': {Downtown: {capacity: 60, returning: 10}, Airline: {capacity: 50, returning: 23}}})});
  assert.equal(rowFor('9th')[H.indexOf('Downtown Capacity')], 60);
  assert.equal(logged(), 6);
});

test('adding a school: validated, numbered, formulas copied, and in the list right away', () => {
  // Like RAM HQ: summary columns are formulas on each school's row.
  const H = sheets.SCHOOLS.rows[0], col = h => H.indexOf(h) + 1;
  sheets.SCHOOLS.formulas[`3,${col('# Contacts')}`] = '=IF($A3="","",COUNTIFS(SCHOOL_CONTACTS!$B$2:$B,$A3))';
  assert.match(ana('addSchool', {school: {School: ''}}).error, /school name/);
  assert.match(ana('addSchool', {school: {School: 'thrive academy'}}).error, /Thrive Academy is already on the list/);
  assert.match(ana('addSchool', {school: {School: 'New School', 'Partnership Status': 'Friendly'}}).error, /partnership status/);
  assert.match(ana('addSchool', {school: {School: 'New School', Website: 'not a site'}}).error, /website/);
  const out = ana('addSchool', {school: {School: '  Central   Middle School ', 'School District': 'Central Community School System', 'School Parish': 'East Baton Rouge',
    'Partnership Status': 'Prospect', 'BRYC Campus': 'Downtown', 'Program Day': 'Tuesday', 'Main Phone': '(225) 555-0100',
    Website: 'centralmiddle.org', 'Transportation Route': 'No', Notes: 'Met the counselor at a fair.'}});
  assert.equal(out.ok, true, out.error);
  assert.equal(out.added, 'Central Middle School');
  const s = out.schools.find(x => x.name === 'Central Middle School');
  assert.equal(s.id, 'SCH-090', 'next after SCH-089');
  assert.equal(s.website, 'https://centralmiddle.org');
  assert.equal(s.status, 'Prospect'); assert.equal(s.campus, 'Downtown'); assert.equal(s.route, false);
  assert.equal(sheets.SCHOOLS.cell(4, col('Transportation Route (From PY27)')), 'No');
  assert.equal(sheets.SCHOOLS.formulas[`4,${col('# Contacts')}`], '=IF($A4="","",COUNTIFS(SCHOOL_CONTACTS!$B$2:$B,$A4))', 'formula copied to the new row');
  assert.equal(sheets.STAFF_LOG.rows.at(-1)[2], 'Add school');
  // The new school takes contacts like any other.
  assert.equal(ana('addContact', {contact: {School: 'Central Middle School', 'First Name': 'Lee', 'Last Name': 'Park', Email: 'lee@central.org'}}).ok, true);
});

test('update many applications\' status at once, with the same family emails', () => {
  const id = applicant();
  addMaster({'BRYC ID': 'PY28-0201', 'Fellow First Name': 'Two', 'Program Year': '2027-2028', Grade: '9th', 'Application Date': '2026-11-02', 'Application Status': 'Submitted'});
  addMaster({'BRYC ID': 'PY28-0202', 'Fellow First Name': 'Three', 'Program Year': '2027-2028', Grade: '10th', 'Application Date': '2026-11-03', 'Application Status': 'Under review'});
  assert.match(ana('updateStudents', {brycIds: [id], changes: {Decision: 'Admitted'}}).error, /Only RAM administrators/, 'decisions are Admin-only');
  assert.match(ana('updateStudents', {brycIds: [id], changes: {'Application Status': 'Lost'}}).error, /from the list/);
  assert.match(ana('updateStudents', {brycIds: [], changes: {'Application Status': 'Under review'}}).error, /at least one/);
  const before = mails.length;
  const out = ana('updateStudents', {brycIds: [id, 'PY28-0201', 'PY28-0202', 'PY28-9999'], changes: {'Application Status': 'Under review'}});
  assert.equal(out.ok, true, out.error);
  assert.deepEqual([out.updated, out.unchanged, out.notFound], [2, 1, 1]);
  const status = row => sheets.MASTER.cell(row, HEADERS.MASTER.indexOf('Application Status') + 1);
  assert.deepEqual([status(2), status(3), status(4)], ['Under review', 'Under review', 'Under review']);
  assert.equal(sheets.STAFF_LOG.rows.filter(r => r[2] === 'Update students').length, 2, 'each change logged');
  assert.equal(mails.length, before + 1, 'Jordan\'s family is told the application is under review (the others have no household)');
  assert.match(mails.at(-1).subject, /under review/);
  assert.equal(out.students.find(s => s.id === id).appStatus, 'Under review', 'the workspace reloads with the change');
});

test('follow-ups: needs follow-up, in progress, and complete', () => {
  const id = applicant();
  let f = ana('load').followUps.find(x => x.id === id);
  assert.equal(f.action, 'Review Application'); assert.equal(f.progress, 'Needs follow-up');
  assert.match(ana('setFollowUp', {kind: 'student', brycId: id, status: 'Waiting'}).error, /from the list/);
  let out = ana('setFollowUp', {kind: 'student', brycId: id, status: 'In progress'});
  assert.equal(out.ok, true, out.error);
  assert.equal(out.followUps.find(x => x.id === id).progress, 'In progress');
  assert.ok(sheets.MASTER.rows[0].includes('Follow-up Status'), 'MASTER gets the columns the first time');
  out = ana('setFollowUp', {kind: 'student', brycId: id, status: 'Complete'});
  assert.equal(out.followUps.find(x => x.id === id).progress, 'Complete', 'an automatic next step stays, marked complete');
  // A new next step needs follow-up; the completed one stays listed as Complete.
  admin('updateStudent', {brycId: id, changes: {Decision: 'Admitted'}});
  const items = ana('load').followUps.filter(x => x.id === id);
  assert.deepEqual(items.map(x => [x.action, x.progress]), [['Follow Up on Onboarding', 'Needs follow-up'], ['Review Application', 'Complete']]);
  assert.equal(items[1].history, true);
  // A typed next step is cleared once complete, so the automatic one returns.
  ana('updateStudent', {brycId: id, changes: {'Next Action': 'Call Casey'}});
  out = ana('setFollowUp', {kind: 'student', brycId: id, status: 'Complete'});
  assert.equal(master('Next Action'), 'Follow Up on Onboarding');
  assert.deepEqual(out.followUps.filter(x => x.id === id).map(x => [x.action, x.progress]), [['Follow Up on Onboarding', 'Needs follow-up'], ['Call Casey', 'Complete']]);
  assert.equal(sheets.STAFF_LOG.rows.filter(r => r[2] === 'Follow-up').length, 3);
});

test('school follow-ups: in progress, then complete (checks Follow-up Done)', () => {
  ana('logTouchpoint', {touchpoint: {School: 'Thrive Academy', Type: 'Call', Summary: 'Left a message', 'Next Step': 'Call back', 'Follow-up Date': '2027-03-05'}});
  let f = ana('load').followUps.find(x => x.kind === 'school');
  assert.equal(f.progress, 'Needs follow-up');
  assert.match(ana('setFollowUp', {kind: 'school', row: f.row, school: 'Brusly High School', status: 'Complete'}).error, /could not find/);
  let out = ana('setFollowUp', {kind: 'school', row: f.row, school: 'Thrive Academy', status: 'In progress'});
  assert.equal(out.followUps.find(x => x.kind === 'school').progress, 'In progress');
  const H = sheets.SCHOOL_TOUCHPOINTS.rows[0];
  assert.equal(sheets.SCHOOL_TOUCHPOINTS.cell(f.row, H.indexOf('Follow-up Done') + 1), false);
  out = ana('setFollowUp', {kind: 'school', row: f.row, school: 'Thrive Academy', status: 'Complete'});
  assert.equal(out.followUps.find(x => x.kind === 'school').progress, 'Complete');
  assert.equal(sheets.SCHOOL_TOUCHPOINTS.cell(f.row, H.indexOf('Follow-up Done') + 1), true, 'the sheet\'s Next Follow-up formula skips it');
  out = ana('setFollowUp', {kind: 'school', row: f.row, school: 'Thrive Academy', status: 'Needs follow-up'});
  assert.equal(sheets.SCHOOL_TOUCHPOINTS.cell(f.row, H.indexOf('Follow-up Done') + 1), false, 'reopened');
});

test('grades come from the LISTS Grade column, without 7th (Fellows start in 8th)', () => {
  const L = sheets.LISTS, col = L.rows[0].length + 1;
  ['Grade', '7th', '8th', '9th', '10th', '11th', '12th'].forEach((g, i) => L.set(i + 1, col, g));
  const out = ana('load');
  assert.deepEqual([...out.lists.grades], ['8th', '9th', '10th', '11th', '12th']);
  assert.deepEqual([...out.funnel.grades], ['8th', '9th', '10th', '11th', '12th']);
  assert.deepEqual([...out.inSession.grades], ['8th', '9th', '10th', '11th', '12th']);
});

test('Admins set and release decisions for many applications at once', () => {
  const id = applicant();
  addMaster({'BRYC ID': 'PY28-0301', 'Fellow First Name': 'Ann', 'Program Year': '2027-2028', Grade: '9th', 'Application Date': '2026-11-02', 'Application Status': 'Decision ready'});
  addMaster({'BRYC ID': 'PY28-0302', 'Fellow First Name': 'Bo', 'Program Year': '2027-2028', Grade: '10th', 'Application Date': '2026-11-03', 'Application Status': 'Decision ready'});
  assert.match(ana('updateStudents', {brycIds: [id], changes: {Decision: 'Admitted'}}).error, /Only RAM administrators/);
  assert.match(ana('updateStudents', {brycIds: [id], changes: {'Decision Released': true}}).error, /Only RAM administrators/);
  assert.match(admin('updateStudents', {brycIds: [id], changes: {Decision: 'Maybe'}}).error, /a decision from the list/);
  assert.match(admin('updateStudents', {brycIds: [id], changes: {Decision: 'Admitted', 'Application Status': 'Under review'}}).error, /one thing/);
  assert.match(admin('updateStudents', {brycIds: [id], changes: {'Decision Released': false}}).error, /open the student/);

  // Set: Decision Date fills in, status recalculates, nothing is emailed yet.
  const before = mails.length;
  let out = admin('updateStudents', {brycIds: [id, 'PY28-0301'], changes: {Decision: 'Admitted'}});
  assert.equal(out.ok, true, out.error);
  assert.equal(out.updated, 2);
  const cell = (row, h) => sheets.MASTER.cell(row, HEADERS.MASTER.indexOf(h) + 1);
  assert.equal(cell(2, 'Decision'), 'Admitted'); assert.equal(cell(3, 'Decision'), 'Admitted');
  assert.ok(isDate(cell(3, 'Decision Date')), 'Decision Date filled in');
  assert.equal(cell(3, 'Current RAM Status'), 'Admitted', 'status recalculated');
  assert.equal(mails.length, before, 'not released: no emails');
  assert.equal(out.students.find(s => s.id === id).decision, 'Admitted');

  // Release: only those with a decision; each family is told once.
  out = admin('updateStudents', {brycIds: [id, 'PY28-0301', 'PY28-0302'], changes: {'Decision Released': true}});
  assert.deepEqual([out.updated, out.noDecision, out.unchanged], [2, 1, 0]);
  assert.equal(cell(2, 'Decision Released'), true); assert.equal(cell(4, 'Decision Released'), '', 'no decision: not released');
  assert.equal(mails.filter(m => /decision is ready/.test(m.subject)).length, 1, 'Jordan\'s family (the others have no household)');
  out = admin('updateStudents', {brycIds: [id], changes: {'Decision Released': true}});
  assert.deepEqual([out.updated, out.unchanged], [0, 1], 'already released');
  assert.equal(sheets.STAFF_LOG.rows.filter(r => r[2] === 'Update students').length, 4);
});
