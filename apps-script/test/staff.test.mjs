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
  assert.equal(out.followUps.some(f => f.kind === 'school'), false);
  assert.equal(sheets.SCHOOL_TOUCHPOINTS.cell(follow.row, 10), true);
});

test('the tab can be named TEAM, and the role Team', () => {
  sheets.TEAM = new Sheet('TEAM', 94, ['Email', 'Name', 'Role', 'Active', 'Added']);
  sheets.TEAM.appendRow(['forrest@thebryc.org', 'Forrest Middlebrook', 'Admin', true, '']);
  sheets.TEAM.appendRow(['jo@thebryc.org', 'Jo Team', 'Team', true, '']);
  assert.equal(staff('jo@thebryc.org')('load').me.role, 'Team');
  assert.match(ana('load').error, /TEAM tab/, 'TEAM is used once it exists');
});

test('Admins set recruitment goals; the overview counts toward them', () => {
  const id = applicant();
  let goals = ana('load').goals;
  assert.equal(goals.year, 'PY28', 'from the sheet name "PY28 RAM HQ"');
  assert.deepEqual(goals.metrics.map(m => [m.label, m.count, m.goal]), [['Referrals', 0, null], ['Prospects', 0, null], ['Applications', 1, null], ['Fellows', 0, null]]);
  assert.match(ana('saveGoals', {goals: {applications: 100}}).error, /Only RAM administrators/);
  assert.match(admin('saveGoals', {goals: {applications: 'lots'}}).error, /whole number/);
  assert.match(admin('saveGoals', {goals: {applications: '-5'}}).error, /whole number/);
  const out = admin('saveGoals', {goals: {referrals: '300', prospects: '1,200', applications: 150, fellows: ''}});
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.goals.metrics.map(m => m.goal), [300, 1200, 150, null]);
  assert.equal(out.goals.updatedBy, 'Forrest Middlebrook');
  assert.deepEqual(sheets.GOALS.rows[1].slice(0, 5), ['PY28', 300, 1200, 150, '']);
  assert.equal(sheets.STAFF_LOG.rows.filter(r => r[2] === 'Set goal').length, 3);
  // Saving again updates the same row; one log line per change.
  admin('saveGoals', {goals: {referrals: 300, prospects: 1200, applications: 175}});
  assert.equal(sheets.GOALS.getLastRow(), 2);
  assert.equal(sheets.STAFF_LOG.rows.filter(r => r[2] === 'Set goal').length, 4);
  // A student who finishes onboarding counts as a Fellow.
  sheets.MASTER.set(2, HEADERS.MASTER.indexOf('Current RAM Status') + 1, 'RAM Complete');
  assert.equal(ana('load').goals.metrics.find(m => m.key === 'fellows').count, 1);
  assert.equal(ana('load').overview.fellows, 1);
  assert.ok(id);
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
