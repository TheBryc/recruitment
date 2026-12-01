// The fast copy in Firebase: what RAM HQ copies, when, and that nothing breaks
// when Firebase can't be reached. Firestore is faked in harness.mjs.
// Usage (from apps-script/test): node --test firebase.test.mjs
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {HEADERS, Sheet, createEnv, token} from './harness.mjs';

let sheets, ctx, mails, firestore, cache, doc;
beforeEach(() => {
  ({sheets, ctx, mails, firestore, cache, doc} = createEnv());
  sheets.STAFF = new Sheet('STAFF', 90, ['Email', 'Name', 'Role', 'Active', 'Added']);
  sheets.STAFF.appendRow(['forrest@thebryc.org', 'Forrest Middlebrook', 'Admin', true, '']);
  sheets.STAFF.appendRow(['ana@thebryc.org', 'Ana Staff', 'Staff', true, '']);
  sheets.STAFF.appendRow(['old@thebryc.org', 'Former Staff', 'Staff', false, '']);
});

const call = body => ctx.doPost({postData: {contents: JSON.stringify(body)}}).body;
const as = (uid, email, verified = true) => (action, extra = {}) => call(Object.assign({action, idToken: token(uid, email, verified)}, extra));
const staff = email => (staffAction, extra = {}) => call(Object.assign({staffAction, idToken: token('uid-' + email, email)}, extra));
const casey = as('uid-casey', 'casey@example.com'), admin = staff('forrest@thebryc.org');
const writes = () => firestore.commits.flat().length;
const edit = (sheet, row, col) => ({range: {getSheet: () => sheet, getRow: () => row, getLastRow: () => row, getColumn: () => col, getLastColumn: () => col}});
const setMaster = (header, value) => sheets.MASTER.set(2, HEADERS.MASTER.indexOf(header) + 1, value);

const household = {'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt', 'Guardian Phone': '2255550123',
  'Guardian Email': 'casey@example.com', 'Street Address': '123 Main St', 'City': 'Baton Rouge', 'State': 'LA', 'ZIP Code': '70802'};
const appFields = {'Program Year': '2027-2028', 'Student First Name': 'Jordan', 'Student Last Name': 'Sample', 'Current Grade': '8th grade',
  'Grade in Program Year': '9th grade', 'School': 'Thrive Academy', 'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample',
  'Guardian Relationship': 'Aunt', 'Guardian Phone': '2255550123', 'Guardian Email': 'casey@example.com',
  'Student Signature': 'Jordan Sample', 'Guardian Signature': 'Casey Sample'};

function applied() {
  casey('saveHousehold', {fields: household});
  const {studentKey} = casey('saveDraft', {answers: {studentFirst: 'Jordan', secret: 'draft answer'}, fields: {'Student First Name': 'Jordan', 'Student Last Name': 'Sample'}});
  return studentKey;
}
function submitted() {
  const studentKey = applied();
  casey('submitApplication', {studentKey, fields: appFields});
  ctx.processPending();
  return sheets.MASTER.cell(2, HEADERS.MASTER.indexOf('BRYC ID') + 1);
}

test('the 15-minute job copies the workspace, each student, staff access, and every family portal', () => {
  const id = submitted();
  const data = doc('workspace/data');
  assert.equal(data.students.length, 1); assert.equal(data.students[0].id, id);
  assert.equal(doc(`workspaceStudents/${id}`).record['BRYC ID'], id);
  assert.ok(doc('workspace/schools'));
  assert.deepEqual(Object.keys(doc('staffAccess/forrest@thebryc.org')).sort(), ['active', 'email', 'name', 'role']);
  assert.equal(doc('staffAccess/forrest@thebryc.org').active.booleanValue, true);
  assert.equal(doc('staffAccess/old@thebryc.org').active.booleanValue, false, 'unchecked Active');

  const portal = doc('portal/uid-casey');
  assert.equal(portal.students[0].status, 'Application received');
  assert.equal(portal.partial, true);
  assert.equal(portal.account.email, 'casey@example.com');
  assert.deepEqual(portal.invites, []);
  assert.equal(firestore.commits.flat()[0].update.fields.updated.timestampValue.length > 0, true);
});

test('draft answers are never copied, and saving answers to an existing draft writes nothing', () => {
  const studentKey = applied();
  const copy = doc('portal/uid-casey');
  assert.equal(copy.students.length, 1, 'a new application is copied right away');
  assert.equal(copy.students[0].answers, undefined);
  assert.doesNotMatch(firestore.docs.get('portal/uid-casey').json.stringValue, /draft answer/);
  const before = writes();
  casey('saveDraft', {studentKey, answers: {studentFirst: 'Jordan', secret: 'more'}, fields: {'Student First Name': 'Jordan'}});
  assert.equal(writes(), before);
});

test('only changed documents are written', () => {
  submitted();
  const before = writes();
  assert.equal(ctx.syncEverything(ctx.SpreadsheetApp.getActiveSpreadsheet()), 0);
  ctx.processPending();
  assert.equal(writes(), before, 'nothing changed');
  // Every few hours everything is rewritten once (when the fingerprints expire).
  cache.delete('fs-hashes-since');
  assert.ok(ctx.syncEverything(ctx.SpreadsheetApp.getActiveSpreadsheet()) >= 5);
});

test('a family\'s change updates their copy right away', () => {
  casey('saveHousehold', {fields: household});
  assert.equal(doc('portal/uid-casey').household['Guardian First Name'], 'Casey');
  assert.deepEqual(doc('portal/uid-casey').students, []);
  casey('saveHousehold', {fields: Object.assign({}, household, {'Guardian First Name': 'Casie'})});
  assert.equal(doc('portal/uid-casey').household['Guardian First Name'], 'Casie');
  const studentKey = casey('saveDraft', {answers: {}, fields: {'Student First Name': 'Jordan'}}).studentKey;
  casey('submitApplication', {studentKey, fields: appFields});
  assert.equal(doc('portal/uid-casey').students[0].stage, 'received');
});

test('a portal load saves that account\'s copy', () => {
  casey('saveHousehold', {fields: household});
  firestore.docs.clear(); cache.clear();
  casey('load');
  assert.equal(doc('portal/uid-casey').household['Guardian Last Name'], 'Sample');
  as('uid-new', 'new@example.com')('load');
  assert.equal(doc('portal/uid-new'), null, 'an account with nothing saved has no copy');
});

test('staff changes and MASTER edits update the workspace, the student, and the family\'s portal', () => {
  const id = submitted();
  admin('updateStudent', {brycId: id, changes: {Decision: 'Admitted', 'Decision Released': true}});
  assert.equal(doc(`workspaceStudents/${id}`).record.Decision, 'Admitted');
  assert.equal(doc('workspace/data').students[0].decision, 'Admitted');
  assert.equal(doc('portal/uid-casey').students[0].stage, 'decision');

  // Editing MASTER directly does the same (after recalculating the status).
  setMaster('RAM Notes', 'Left a voicemail');
  ctx.onMasterChange(edit(sheets.MASTER, 2, HEADERS.MASTER.indexOf('RAM Notes') + 1));
  assert.equal(doc(`workspaceStudents/${id}`).record['RAM Notes'], 'Left a voicemail');
  setMaster('Decision Released', false);
  ctx.onMasterChange(edit(sheets.MASTER, 2, HEADERS.MASTER.indexOf('Decision Released') + 1));
  assert.equal(doc('portal/uid-casey').students[0].decision, '', 'the family no longer sees the decision');
});

test('follow-up forms update the copy of the workspace too', () => {
  const id = submitted();
  setMaster('Decision', 'Admitted'); setMaster('Decision Released', true);
  ctx.onMasterChange(edit(sheets.MASTER, 2, HEADERS.MASTER.indexOf('Decision Released') + 1));
  const studentKey = doc('portal/uid-casey').students[0].studentKey;
  const out = casey('submitTask', {studentKey, task: 'onboarding', fields: {'Enrollment Decision': 'Decline', 'Decline Reason': 'Other program'}});
  assert.equal(out.ok, true, out.error);
  assert.ok(doc(`workspaceStudents/${id}`), 'student copy refreshed');
});

test('STAFF tab edits change who can read the workspace; removed staff lose access', () => {
  ctx.syncEverything(ctx.SpreadsheetApp.getActiveSpreadsheet());
  assert.ok(firestore.docs.has('staffAccess/ana@thebryc.org'));
  sheets.STAFF.set(3, 4, false);
  ctx.onMasterChange(edit(sheets.STAFF, 3, 4));
  assert.equal(doc('staffAccess/ana@thebryc.org').active.booleanValue, false);
  sheets.STAFF.deleteRow(3);
  ctx.onMasterChange(edit(sheets.STAFF, 3, 1));
  assert.equal(firestore.docs.has('staffAccess/ana@thebryc.org'), false);
  // Wrong domain or no role never gets access, even if checked Active.
  sheets.STAFF.appendRow(['pal@gmail.com', 'Pal', 'Admin', true, '']);
  sheets.STAFF.appendRow(['norole@thebryc.org', 'No Role', '', true, '']);
  ctx.onMasterChange(edit(sheets.STAFF, 4, 1));
  assert.equal(doc('staffAccess/pal@gmail.com').active.booleanValue, false);
  assert.equal(doc('staffAccess/norole@thebryc.org').active.booleanValue, false);
});

test('someone removed from STAFF and added back gets access again', () => {
  ctx.syncEverything(ctx.SpreadsheetApp.getActiveSpreadsheet());
  const row = sheets.STAFF.rows[2].slice();
  sheets.STAFF.deleteRow(3);
  ctx.onMasterChange(edit(sheets.STAFF, 3, 1));
  assert.equal(firestore.docs.has('staffAccess/ana@thebryc.org'), false);
  sheets.STAFF.appendRow(row);
  ctx.onMasterChange(edit(sheets.STAFF, 4, 1));
  assert.equal(doc('staffAccess/ana@thebryc.org').active.booleanValue, true);
});

test('once a day, copies of deleted households and students are removed', () => {
  const id = submitted();
  const dana = as('uid-dana', 'dana@example.com');
  dana('saveHousehold', {fields: Object.assign({}, household, {'Guardian First Name': 'Dana', 'Guardian Email': 'dana@example.com'})});
  assert.ok(firestore.docs.has('portal/uid-dana'));
  sheets.HOUSEHOLDS.deleteRow(3);   // Dana's household, removed by staff
  ctx.processPending();
  assert.equal(firestore.docs.has('portal/uid-dana'), true, 'already cleaned today');
  vm.runInContext("PORTAL.clock = '2027-03-02T12:00:00-06:00'", ctx);
  ctx.processPending();
  assert.equal(firestore.docs.has('portal/uid-dana'), false);
  assert.ok(firestore.docs.has('portal/uid-casey') && firestore.docs.has(`workspaceStudents/${id}`), 'everything still in RAM HQ stays');
  sheets.MASTER.deleteRow(2);
  ctx.syncEverything(ctx.SpreadsheetApp.getActiveSpreadsheet(), true);
  assert.equal(firestore.docs.has(`workspaceStudents/${id}`), false, 'a student deleted from MASTER');
  // If Dana signs up again, her copy is written again.
  dana('saveHousehold', {fields: Object.assign({}, household, {'Guardian First Name': 'Dana', 'Guardian Email': 'dana@example.com'})});
  assert.ok(firestore.docs.has('portal/uid-dana'));
});

test('school contacts and touchpoints update the copy', () => {
  sheets.SCHOOLS = new Sheet('SCHOOLS', 91, ['School', 'School District', 'School Parish', 'Notes', 'Transportation Route (From PY27)', 'School ID', 'Partnership Status']);
  sheets.SCHOOLS.appendRow(['Thrive Academy', 'Thrive Academy', 'East Baton Rouge', '', 'Yes', 'SCH-087', 'Active']);
  sheets.SCHOOL_CONTACTS = new Sheet('SCHOOL_CONTACTS', 92, ['Contact ID', 'School', 'First Name', 'Last Name', 'Title', 'Email', 'Phone', 'Preferred Contact Method', 'Primary Contact', 'Status', 'Notes', 'Added', 'Updated']);
  sheets.SCHOOL_TOUCHPOINTS = new Sheet('SCHOOL_TOUCHPOINTS', 93, ['Touchpoint ID', 'Date', 'School', 'Contact', 'Type', 'Staff', 'Summary', 'Next Step', 'Follow-up Date', 'Follow-up Done']);
  const out = admin('addContact', {contact: {School: 'Thrive Academy', 'First Name': 'Pat', 'Last Name': 'Lee', Email: 'pat@thrive.org'}});
  assert.equal(out.ok, true, out.error);
  assert.equal(doc('workspace/schools')['Thrive Academy'].contacts[0].first, 'Pat');
  admin('logTouchpoint', {touchpoint: {School: 'Thrive Academy', Type: 'Email', Summary: 'Sent the flyer', Date: '2027-02-20'}});
  assert.equal(doc('workspace/schools')['Thrive Academy'].touchpoints[0].summary, 'Sent the flyer');
});

test('the application\'s school list and the goals are in the copy, and follow tab edits', () => {
  sheets.SCHOOLS = new Sheet('SCHOOLS', 91, ['School', 'School District', 'School Parish', 'Notes', 'Transportation Route (From PY27)', 'School ID', 'Partnership Status']);
  sheets.SCHOOLS.appendRow(['Thrive Academy', '', '', '', 'Yes', 'SCH-087', 'Active']);
  sheets.SCHOOLS.appendRow(['baker High School', '', '', '', 'No', 'SCH-002', '']);
  ctx.syncEverything(ctx.SpreadsheetApp.getActiveSpreadsheet());
  assert.deepEqual([...doc('public/schools')], ['baker High School', 'Thrive Academy'], 'sorted, ignoring case');
  admin('addSchool', {school: {School: 'Central Middle School'}});
  assert.ok(doc('public/schools').includes('Central Middle School'), 'a school added in the workspace');
  sheets.SCHOOLS.appendRow(['Typed In School', '', '', '', '', 'SCH-099', '']);
  ctx.onMasterChange(edit(sheets.SCHOOLS, 5, 1));
  assert.ok(doc('public/schools').includes('Typed In School'), 'a school typed into SCHOOLS');

  admin('saveGoals', {targets: {'9th': {Downtown: {capacity: 50, returning: 10}}}});
  assert.equal(doc('workspace/data').funnel.targets['9th'].Downtown.capacity, 50);
  sheets.GOALS.set(2, 3, 60);   // Downtown Capacity, typed into the GOALS tab
  ctx.onMasterChange(edit(sheets.GOALS, 2, 3));
  assert.equal(doc('workspace/data').funnel.targets['9th'].Downtown.capacity, 60);
});

test('students with their own account: their copy, then the parent/guardian\'s once they accept', () => {
  const riley = as('uid-riley', 'riley@student.org');
  const answers = {studentFirst: 'Riley', studentLast: 'Lane', academicYear: '2027-2028', comfort: 'Debate', growth: 'Time', support: 'A mentor',
    studentCertification: 'yes', studentSignature: 'Riley Lane'};
  const names = {'Student First Name': 'Riley', 'Student Last Name': 'Lane', 'Program Year': '2027-2028'};
  riley('saveDraft', {role: 'student', answers, fields: names});
  assert.equal(doc('portal/uid-riley').role, 'student');
  assert.equal(doc('portal/uid-riley').application.answers, undefined);
  riley('inviteGuardian', {answers, fields: names, guardian: {'First Name': 'Dana', 'Last Name': 'Lane', Email: 'dana@example.com'}});
  assert.equal(doc('portal/uid-riley').application.status, 'invited');
  const link = mails.at(-1).htmlBody.match(/invite=([a-f0-9]+)/)[1];

  const dana = as('uid-dana', 'dana@example.com', false);
  dana('saveHousehold', {fields: Object.assign({}, household, {'Guardian First Name': 'Dana', 'Guardian Email': 'dana@example.com'})});
  assert.equal(doc('portal/uid-dana').account.verified, false);
  dana('acceptInvite', {token: link});
  assert.equal(doc('portal/uid-dana').students[0].firstName, 'Riley');
  assert.equal(doc('portal/uid-dana').account.verified, true, 'the invite link confirmed the email');
  assert.equal(doc('portal/uid-riley').application.status, 'guardian', 'the student\'s copy updates too');
});

test('if Firebase is down, families and staff still get everything from RAM HQ', () => {
  firestore.down = true;
  const id = submitted();
  assert.equal(casey('load').ok, true);
  assert.equal(admin('load').ok, true);
  assert.equal(admin('updateStudent', {brycId: id, changes: {'RAM Notes': 'ok'}}).ok, true);
  assert.equal(firestore.docs.size, 0);
  // Once it's back, the next run catches up.
  firestore.down = false;
  ctx.processPending();
  assert.equal(doc(`workspaceStudents/${id}`).record['RAM Notes'], 'ok');
});

test('a document too large for Firestore is skipped, not sent', () => {
  const big = {path: 'workspace/data', json: JSON.stringify({x: 'é'.repeat(600000)})};
  assert.equal(ctx.writeChanged([big]), 0);
  assert.equal(firestore.docs.size, 0);
});

test('Check Firebase connection reports success or what to fix', () => {
  const alerts = [];
  ctx.SpreadsheetApp.getUi = () => ({alert: (title, msg) => alerts.push({title, msg}), ButtonSet: {OK: 'OK'}});
  submitted();
  ctx.checkFirebaseConnection();
  assert.equal(alerts[0].title, 'Firebase is connected');
  assert.match(alerts[0].msg, /copied \d+ records/);
  firestore.down = true;
  ctx.checkFirebaseConnection();
  assert.equal(alerts[1].title, 'Could not reach Firebase');
  assert.match(alerts[1].msg, /datastore/);
});

test('without a service account key, the script owner\'s sign-in is used', () => {
  ctx.syncEverything(ctx.SpreadsheetApp.getActiveSpreadsheet());
  assert.ok(firestore.commits.length > 0);
  assert.equal(ctx.firestoreToken(), 'owner-token');
});
