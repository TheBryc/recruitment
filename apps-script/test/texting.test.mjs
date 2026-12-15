// Texting tests: consent, who can be texted, sending through Twilio, replies, and STOP.
// Usage (from apps-script/test): node --test texting.test.mjs
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {Sheet, createEnv, token} from './harness.mjs';

let sheets, ctx, props, twilio;
const SID = 'AC' + 'a'.repeat(32);
const KEY = 'k'.repeat(32);

beforeEach(() => {
  ({sheets, ctx, props, twilio} = createEnv());
  sheets.STAFF = new Sheet('STAFF', 90, ['Email', 'Name', 'Role', 'Active', 'Added']);
  sheets.STAFF.appendRow(['ana@thebryc.org', 'Ana Staff', 'Staff', true, '']);
});

const call = body => ctx.doPost({postData: {contents: JSON.stringify(body)}}).body;
const ana = (staffAction, extra = {}) => call(Object.assign({staffAction, idToken: token('uid-ana', 'ana@thebryc.org')}, extra));
const connect = () => Object.assign(props, {TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: 'secret-token', TWILIO_MESSAGING_SERVICE_SID: 'MG' + 'b'.repeat(32), TWILIO_WEBHOOK_KEY: KEY});
const col = header => sheets.MASTER.rows[0].indexOf(header) + 1;
const master = header => sheets.MASTER.cell(2, col(header));
const WELCOME = 'Automatic: opt-in confirmation';
// SMS_LOG rows; the automatic welcome texts only when asked for.
const log = (welcome = false) => { const s = sheets.SMS_LOG; return s ? s.rows.slice(1).map(r => Object.fromEntries(s.rows[0].map((h, i) => [h, r[i]])))
  .filter(r => welcome || r.Staff !== WELCOME) : []; };
const sentByStaff = () => twilio.sent.filter(m => !m.Body.startsWith('BRYC: Thanks for signing up'));
const setClock = iso => vm.runInContext(`PORTAL.clock = ${JSON.stringify(iso)}`, ctx);

// One family application through the portal, processed into MASTER as PY28-0001.
function applicant(fields = {}) {
  const casey = (action, extra = {}) => call(Object.assign({action, idToken: token('uid-casey', 'casey@example.com')}, extra));
  casey('saveHousehold', {fields: {'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt', 'Guardian Phone': '(225) 555-0123',
    'Guardian Email': 'casey@example.com', 'Street Address': '123 Main St', 'City': 'Baton Rouge', 'State': 'LA', 'ZIP Code': '70802'}});
  const {studentKey} = casey('saveDraft', {answers: {studentFirst: 'Jordan'}, fields: {'Student First Name': 'Jordan', 'Student Last Name': 'Sample'}});
  const out = casey('submitApplication', {studentKey, fields: Object.assign({'Program Year': '2027-2028', 'Student First Name': 'Jordan', 'Student Last Name': 'Sample',
    'Current Grade': '8th grade', 'Grade in Program Year': '9th grade', 'School': 'Thrive Academy', 'Student Phone': '225-555-0199', 'Guardian First Name': 'Casey',
    'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt', 'Guardian Phone': '(225) 555-0123', 'Guardian Email': 'casey@example.com',
    'Student Signature': 'Jordan Sample', 'Guardian Signature': 'Casey Sample'}, fields)});
  assert.equal(out.ok, true, out.error);
  ctx.processPending();
  return master('BRYC ID');
}

// Twilio forwarding a reply: the address key plus form fields.
function reply(from, body, sid = 'SM' + 'c'.repeat(32), extra = {}) {
  twilio.inbound.set(sid, {from: '+1' + from, body});
  return ctx.doPost({parameter: Object.assign({twilio: KEY, AccountSid: SID, MessageSid: sid, From: '+1' + from, Body: body}, extra),
    postData: {contents: 'From=...', type: 'application/x-www-form-urlencoded'}});
}

test('the texting box on the application gives consent; unchecked gives none', () => {
  applicant({'Text Consent': 'Yes'});
  assert.equal(master('Text Consent'), 'Yes');
  assert.ok(master('Text Consent Date'), 'records when');
  assert.ok(sheets.APPLICATIONS_RAW.rows[0].includes('Text Consent'), 'the raw tab gets the column');

  ({sheets, ctx, props, twilio} = createEnv());
  applicant();
  assert.equal(master('Text Consent'), '', 'no box, no consent');
});

test('the Get more info form can give consent, a referral never can', () => {
  const inquiry = call({form: 'inquiry', fields: {'Student First Name': 'Riley', 'Student Last Name': 'Lee', 'School': 'Thrive Academy', 'Current Grade': '8th grade',
    'How did you first hear about BRYC?': 'Letter from BRYC', 'Guardian Phone': '2255550144', 'Text Consent': 'Yes'}});
  assert.equal(inquiry.ok, true, inquiry.error);
  const referral = call({form: 'referral', fields: {'Referrer First Name': 'T', 'Referrer Last Name': 'Teacher', 'Referrer Email': 't@school.org',
    'Which best describes you?': 'Teacher', 'Student First Name': 'Sam', 'Student Last Name': 'Diaz', 'School': 'Thrive Academy', 'Current Grade': '9th grade',
    'Student Cell Phone': '2255550155', 'Text Consent': 'Yes'}});
  assert.equal(referral.ok, true, referral.error);
  ctx.processPending();
  const rows = sheets.MASTER.rows.slice(1);
  const riley = rows.find(r => r[col('Fellow First Name') - 1] === 'Riley'), sam = rows.find(r => r[col('Fellow First Name') - 1] === 'Sam');
  assert.equal(riley[col('Text Consent') - 1], 'Yes');
  assert.notEqual(sam[col('Text Consent') - 1], 'Yes', 'a referrer cannot opt a family in');
  assert.ok(!sheets.REFERRALS_RAW.rows[0].includes('Text Consent'));
});

test('a student record lists the household and who can be texted', () => {
  const id = applicant({'Text Consent': 'Yes'});
  let t = ana('student', {brycId: id}).student.texting;
  assert.equal(t.ready, false, 'not connected to Twilio yet');
  assert.deepEqual(t.recipients.map(r => [r.who, r.display, r.canText]),
    [['Jordan (student)', '(225) 555-0199', true], ['Casey Sample (aunt)', '(225) 555-0123', true]]);

  ({sheets, ctx, props, twilio} = createEnv());
  sheets.STAFF = new Sheet('STAFF', 90, ['Email', 'Name', 'Role', 'Active', 'Added']);
  sheets.STAFF.appendRow(['ana@thebryc.org', 'Ana Staff', 'Staff', true, '']);
  connect();
  const id2 = applicant();
  t = ana('student', {brycId: id2}).student.texting;
  assert.equal(t.ready, true);
  assert.ok(t.recipients.every(r => !r.canText && r.reason === 'No texting consent on file'));
});

test('staff text the people they pick, one text each, and it is logged', () => {
  connect();
  const id = applicant({'Text Consent': 'Yes'});
  const out = ana('sendText', {brycId: id, to: ['2255550123', '2255550199'], message: 'Hi! Your BRYC interview is Tuesday at 4.'});
  assert.equal(out.ok, true, out.error);
  assert.equal(out.sent, 2);
  assert.deepEqual(sentByStaff().map(m => m.To).sort(), ['+12255550123', '+12255550199']);
  assert.ok(sentByStaff().every(m => m.MessagingServiceSid === 'MG' + 'b'.repeat(32) && m.Body.startsWith('Hi!')));
  assert.deepEqual(log().map(r => [r.Direction, r.Phone, r.Staff, r.Status]),
    [['Sent', '2255550199', 'ana@thebryc.org', 'queued'], ['Sent', '2255550123', 'ana@thebryc.org', 'queued']]);
  assert.equal(out.student.texting.messages.length, 4, 'the record shows the conversation, welcome texts included');
});

test('sending is refused when it should be', () => {
  const id = applicant({'Text Consent': 'Yes'});
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi'}).error, /not set up/);
  connect();
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: ''}).error, /write a message/);
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: 'x'.repeat(481)}).error, /under 480/);
  assert.match(ana('sendText', {brycId: id, to: ['5045550000'], message: 'Hi'}).error, /Choose at least one/, 'only numbers on the record');
  setClock('2027-03-01T20:30:00-06:00');
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi'}).error, /8 am and 8 pm/);
  setClock('2027-03-01T07:59:00-06:00');
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi'}).error, /8 am and 8 pm/);
  assert.equal(twilio.sent.length, 0);
  assert.match(call({staffAction: 'sendText', idToken: token('uid-x', 'x@gmail.com'), brycId: id, to: ['2255550123'], message: 'Hi'}).error, /@thebryc\.org/);
});

test('numbers without consent are refused', () => {
  connect();
  const id = applicant();
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi'}).error, /no texting consent/);
  assert.equal(twilio.sent.length, 0);
});

test('a reply is logged on the right student, once', () => {
  connect();
  const id = applicant({'Text Consent': 'Yes'});
  const res = reply('2255550123', 'Thanks, we will be there!');
  assert.equal(res.type, 'xml'); assert.equal(res.body, '<Response></Response>');
  reply('2255550123', 'Thanks, we will be there!');   // Twilio retry
  assert.deepEqual(log().map(r => [r.Direction, r['BRYC ID'], r.Who, r.Message]), [['Received', id, 'Casey Sample', 'Thanks, we will be there!']]);
  assert.equal(ana('student', {brycId: id}).student.texting.messages.at(-1).direction, 'Received', 'after the welcome texts');
});

test('forged or unverifiable replies are ignored', () => {
  connect();
  applicant({'Text Consent': 'Yes'});
  reply('2255550123', 'hi', 'SM' + 'd'.repeat(32), {twilio: 'wrong-key'});
  reply('2255550123', 'hi', 'SM' + 'e'.repeat(32), {AccountSid: 'AC' + 'f'.repeat(32)});
  // Not a real message at Twilio:
  ctx.doPost({parameter: {twilio: KEY, AccountSid: SID, MessageSid: 'SM' + '9'.repeat(32), From: '+12255550123', Body: 'STOP'}, postData: {contents: ''}});
  assert.equal(log().length, 0);
  // The text is read back from Twilio, not taken from the request.
  twilio.inbound.set('SM' + '1'.repeat(32), {from: '+12255550123', body: 'See you then'});
  ctx.doPost({parameter: {twilio: KEY, AccountSid: SID, MessageSid: 'SM' + '1'.repeat(32), From: '+12255550199', Body: 'STOP'}, postData: {contents: ''}});
  assert.deepEqual(log().map(r => [r.Phone, r.Message, r.Status]), [['2255550123', 'See you then', 'Received']]);
});

test('STOP blocks texts to that number; START lets them back in', () => {
  connect();
  const id = applicant({'Text Consent': 'Yes'});
  reply('2255550123', 'Stop', 'SM' + '2'.repeat(32));
  let t = ana('student', {brycId: id}).student.texting;
  assert.deepEqual(t.recipients.map(r => [r.display, r.canText, r.reason]), [['(225) 555-0199', true, ''], ['(225) 555-0123', false, 'Replied STOP']]);
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi'}).error, /replied stop/i);
  assert.equal(ana('sendText', {brycId: id, to: ['2255550199'], message: 'Hi'}).sent, 1, 'the student can still be texted');

  reply('2255550123', 'START', 'SM' + '3'.repeat(32));
  t = ana('student', {brycId: id}).student.texting;
  assert.ok(t.recipients.every(r => r.canText));
  assert.deepEqual(log().filter(r => r.Direction === 'Received').map(r => r.Status), ['Opted out (STOP)', 'Opted back in']);
});

test('Twilio refusing an opted-out number marks it opted out', () => {
  connect();
  const id = applicant({'Text Consent': 'Yes'});
  twilio.fail = {to: '+12255550123', body: {code: 21610, message: 'Attempt to send to unsubscribed recipient'}};
  const out = ana('sendText', {brycId: id, to: ['2255550123', '2255550199'], message: 'Hi'});
  assert.equal(out.sent, 1);
  assert.match(out.failed[0], /Casey Sample.*unsubscribed.*21610/);
  assert.equal(out.student.texting.recipients.find(r => r.phone === '2255550123').reason, 'Replied STOP');
});

test('setupTexting prints the private webhook address', () => {
  connect(); delete props.TWILIO_WEBHOOK_KEY;
  const url = ctx.setupTexting();
  assert.match(url, /^https:\/\/script\.google\.com\/macros\/s\/web-app\/exec\?twilio=[0-9a-f]{32}$/);
  assert.equal(url.split('=')[1], props.TWILIO_WEBHOOK_KEY);
  assert.ok(sheets.SMS_LOG && sheets.SMS_OPTOUTS);
});

// The household form and follow-up forms in the family portal.
const casey = (action, extra = {}) => call(Object.assign({action, idToken: token('uid-casey', 'casey@example.com')}, extra));
const household = (consent) => casey('saveHousehold', {fields: Object.assign({'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt',
  'Guardian Phone': '(225) 555-0123', 'Guardian Email': 'casey@example.com', 'Street Address': '123 Main St', 'City': 'Baton Rouge', 'State': 'LA', 'ZIP Code': '70802'},
  consent ? {'Text Consent': 'Yes'} : {})});
const hhCell = h => sheets.HOUSEHOLDS.cell(2, sheets.HOUSEHOLDS.rows[0].indexOf(h) + 1);

test('the household form: checking agrees for every student; unchecking takes it back', () => {
  const id = applicant();                       // applied without the box
  assert.equal(ana('student', {brycId: id}).student.texting.recipients.some(r => r.canText), false);
  assert.equal(household(true).ok, true);
  assert.equal(hhCell('Text Consent'), 'Yes'); assert.ok(hhCell('Text Consent Date'));
  assert.equal(master('Text Consent'), 'Yes', 'MASTER follows the household');
  assert.ok(ana('student', {brycId: id}).student.texting.recipients.every(r => r.canText));
  assert.equal(household(false).ok, true);       // saved again with the box unchecked
  assert.equal(hhCell('Text Consent'), 'No');
  assert.equal(master('Text Consent'), 'No');
  assert.ok(ana('student', {brycId: id}).student.texting.recipients.every(r => !r.canText));
});

test('a follow-up form with the box checked agrees for the household', () => {
  const id = applicant();
  ana('updateStudent', {brycId: id, changes: {}});
  const staffAdmin = (staffAction, extra = {}) => call(Object.assign({staffAction, idToken: token('uid-f', 'forrest@thebryc.org')}, extra));
  sheets.STAFF.appendRow(['forrest@thebryc.org', 'Forrest', 'Admin', true, '']);
  assert.equal(staffAdmin('updateStudent', {brycId: id, changes: {Decision: 'Admitted', 'Decision Released': true}}).ok, true);
  const student = casey('load').state.students[0];
  const task = (student.tasks || []).find(t => t.open !== false && !t.done);
  assert.ok(task, 'an open follow-up form');
  const fields = task.key === 'onboarding' ? {'Accepts Admission': 'No', 'Decline Reason': 'Other plans', 'Text Consent': 'Yes'} : {'Text Consent': 'Yes'};
  casey('submitTask', {studentKey: student.studentKey, task: task.key, fields});
  assert.equal(master('Text Consent'), 'Yes', 'task: ' + task.key);
});

test('each number that agrees gets one welcome text, outside quiet hours', () => {
  connect();
  setClock('2027-03-01T21:00:00-06:00');
  applicant({'Text Consent': 'Yes'});
  assert.equal(log(true).length, 0, 'nothing at 9 pm');
  setClock('2027-03-02T09:00:00-06:00');
  ctx.processPending();
  assert.deepEqual(log(true).map(r => [r.Phone, r.Staff]).sort(), [['2255550123', WELCOME], ['2255550199', WELCOME]]);
  assert.ok(twilio.sent.every(m => m.Body === 'BRYC: Thanks for signing up for updates from Baton Rouge Youth Coalition. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.'));
  ctx.processPending();
  assert.equal(log(true).length, 2, 'only once per number');
});

test('no welcome text without consent or after STOP', () => {
  connect();
  applicant();
  assert.equal(log(true).length, 0);
  ({sheets, ctx, props, twilio} = createEnv());
  sheets.STAFF = new Sheet('STAFF', 90, ['Email', 'Name', 'Role', 'Active', 'Added']);
  connect();
  sheets.SMS_OPTOUTS = new Sheet('SMS_OPTOUTS', 95, ['Phone', 'Status', 'Changed', 'Keyword']);
  sheets.SMS_OPTOUTS.appendRow(['2255550123', 'Opted out', '', 'STOP']);
  applicant({'Text Consent': 'Yes'});
  assert.deepEqual(log(true).map(r => r.Phone), ['2255550199'], 'only the student, not the number that replied STOP');
});

test('the Texts inbox lists one conversation per number, newest first, replies flagged', () => {
  connect();
  const id = applicant({'Text Consent': 'Yes'});
  const sent = ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi Casey, this is BRYC.'});
  assert.equal(sent.ok, true, sent.error);
  reply('2255550123', 'Thanks! What time is the interview?');
  const out = ana('texts');
  assert.equal(out.ok, true, out.error);
  assert.equal(out.texting.ready, true);
  const casey = out.conversations.find(c => c.phone === '2255550123');
  assert.equal(casey.name, 'Casey Sample');
  assert.equal(casey.preview, 'Thanks! What time is the interview?');
  assert.equal(casey.needsReply, true, 'last message is from the family');
  assert.deepEqual(casey.students.map(s => s.id), [id]);
  assert.equal(casey.canText, true);
  assert.equal(out.conversations[0].phone, '2255550123', 'newest first');
  assert.ok(out.contacts.some(c => c.phone === '2255550199'), 'everyone with consent can be started');
});

test('a conversation thread shows every text for that number, with staff names', () => {
  connect();
  const id = applicant({'Text Consent': 'Yes'});
  ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi Casey!'});
  reply('2255550123', 'Hello!');
  const out = ana('textThread', {phone: '(225) 555-0123'});
  assert.equal(out.ok, true, out.error);
  const mine = out.messages.filter(m => !m.automatic);
  assert.deepEqual(mine.map(m => [m.direction, m.message]), [['Sent', 'Hi Casey!'], ['Received', 'Hello!']]);
  assert.equal(mine[0].staff, 'Ana S.');
  assert.ok(out.messages.some(m => m.automatic && m.staff === 'Automatic welcome text'), 'the welcome text is labeled');
  assert.equal(out.conversation.display, '(225) 555-0123');
});

test('texting a number from the inbox follows the same rules', () => {
  connect();
  applicant({'Text Consent': 'Yes'});
  const out = ana('textPhone', {phone: '2255550123', message: 'Interview is Tuesday at 4.'});
  assert.equal(out.ok, true, out.error);
  assert.equal(out.sent, 1);
  assert.equal(out.messages[out.messages.length - 1].message, 'Interview is Tuesday at 4.');
  assert.equal(log().pop().Staff, 'ana@thebryc.org');
  assert.match(ana('textPhone', {phone: '2255550888', message: 'Hi'}).error, /not on master/i, 'a stranger number is refused');
  reply('2255550123', 'STOP', 'SM' + 'd'.repeat(32));
  assert.match(ana('textPhone', {phone: '2255550123', message: 'Hi'}).error, /replied stop/i);
  setClock('2027-03-01T21:00:00-06:00');
  assert.match(ana('textPhone', {phone: '2255550199', message: 'Hi'}).error, /8 am and 8 pm/);
});

test('no consent, no texting from the inbox', () => {
  connect();
  applicant();
  assert.match(ana('textPhone', {phone: '2255550123', message: 'Hi'}).error, /no texting consent/i);
  assert.ok(!ana('texts').contacts.length, 'nobody to start a conversation with');
});

test('reactions and STOP do not count as needing a reply', () => {
  connect();
  const id = applicant({'Text Consent': 'Yes'});
  ana('sendText', {brycId: id, to: ['2255550123', '2255550199'], message: 'Hi!'});
  reply('2255550123', 'Loved “Hi!”');
  reply('2255550199', 'Can we talk tomorrow?', 'SM' + 'e'.repeat(32));
  const out = ana('texts');
  assert.equal(out.conversations.find(c => c.phone === '2255550123').needsReply, false);
  assert.equal(out.conversations.find(c => c.phone === '2255550199').needsReply, true);
});

test('staff can add a prospect with only a first name; nothing else is required', () => {
  const out = ana('addProspect', {fields: {'Student First Name': 'Riley'}});
  assert.equal(out.ok, true, out.error);
  assert.match(out.brycId, /^PY/);
  assert.equal(out.student.first, 'Riley');
  const raw = sheets.INQUIRIES_RAW.rows;
  assert.equal(raw[raw.length - 1][raw[0].indexOf('Entered By')], 'ana@thebryc.org');
  assert.notEqual(master('Text Consent'), 'Yes', 'no consent unless staff record it');
  assert.match(ana('addProspect', {fields: {'Student Last Name': 'Only'}}).error, /first name/);
});

test('a manual prospect with recorded consent can be texted; consent needs how and a phone', () => {
  connect();
  const bad = ana('addProspect', {fields: {'Student First Name': 'Sam'}, consent: {agreed: true, how: 'Paper sign-up sheet'}});
  assert.match(bad.error, /phone number/);
  assert.match(ana('addProspect', {fields: {'Student First Name': 'Sam', 'Guardian Phone': '2255550177'}, consent: {agreed: true}}).error, /how the family agreed/);
  const out = ana('addProspect', {fields: {'Student First Name': 'Sam', 'Student Last Name': 'Tate', School: 'Thrive Academy', 'Guardian First Name': 'Lou', 'Guardian Phone': '2255550177'},
    notes: 'Met at the Thrive lunch visit.', consent: {agreed: true, how: 'Paper sign-up sheet', note: 'Thrive lunch visit 12/15'}});
  assert.equal(out.ok, true, out.error);
  assert.equal(out.student.texting.consent.agreed, true);
  assert.equal(out.student.texting.consent.source, 'Paper sign-up sheet: Thrive lunch visit 12/15');
  assert.equal(out.student.texting.consent.by, 'Ana S.');
  assert.equal(master('RAM Notes'), 'Met at the Thrive lunch visit.');
  assert.equal(master('Added By'), 'ana@thebryc.org');
  const sent = ana('textPhone', {phone: '2255550177', message: 'Hi Lou, this is BRYC.'});
  assert.equal(sent.ok, true, sent.error);
  assert.equal(sent.sent, 1);
});

test('staff can record and remove texting consent on a record', () => {
  connect();
  const id = applicant();   // applied without checking the box
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi'}).error, /no texting consent/i);
  const on = ana('setTextConsent', {brycId: id, consent: {agreed: true, how: 'Phone call (verbal)', note: 'Called 12/15'}});
  assert.equal(on.ok, true, on.error);
  assert.equal(master('Text Consent'), 'Yes');
  assert.equal(master('Text Consent Recorded By'), 'ana@thebryc.org');
  assert.equal(ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi'}).ok, true);
  const off = ana('setTextConsent', {brycId: id, consent: {agreed: false}});
  assert.equal(off.ok, true, off.error);
  assert.equal(master('Text Consent'), 'No');
  assert.match(ana('sendText', {brycId: id, to: ['2255550123'], message: 'Hi'}).error, /no texting consent/i);
  assert.match(ana('setTextConsent', {brycId: id, consent: {agreed: true, how: 'Other (explain in the note)'}}).error, /note/);
});

test('the online forms record where consent came from', () => {
  applicant({'Text Consent': 'Yes'});
  assert.equal(master('Text Consent Source'), 'Application checkbox');
  assert.equal(master('Text Consent Recorded By'), 'Family (online form)');
});

test('removing consent also clears a household-form yes', () => {
  connect();
  const id = applicant();
  call({action: 'saveHousehold', idToken: token('uid-casey', 'casey@example.com'), fields: {'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt',
    'Guardian Phone': '(225) 555-0123', 'Guardian Email': 'casey@example.com', 'Street Address': '123 Main St', 'City': 'Baton Rouge', 'State': 'LA', 'ZIP Code': '70802', 'Text Consent': 'Yes'}});
  assert.equal(ana('student', {brycId: id}).student.texting.consent.agreed, true);
  ana('setTextConsent', {brycId: id, consent: {agreed: false}});
  assert.equal(ana('student', {brycId: id}).student.texting.consent.agreed, false);
});
