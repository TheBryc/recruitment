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
const log = () => { const s = sheets.SMS_LOG; return s ? s.rows.slice(1).map(r => Object.fromEntries(s.rows[0].map((h, i) => [h, r[i]]))) : []; };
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

test('the texting notice on the application gives consent; without it there is none', () => {
  applicant({'Text Consent': 'Yes'});
  assert.equal(master('Text Consent'), 'Yes');
  assert.ok(master('Text Consent Date'), 'records when');
  assert.ok(sheets.APPLICATIONS_RAW.rows[0].includes('Text Consent'), 'the raw tab gets the column');

  ({sheets, ctx, props, twilio} = createEnv());
  applicant();
  assert.equal(master('Text Consent'), '', 'no notice, no consent');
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
  assert.deepEqual(twilio.sent.map(m => m.To).sort(), ['+12255550123', '+12255550199']);
  assert.ok(twilio.sent.every(m => m.MessagingServiceSid === 'MG' + 'b'.repeat(32) && m.Body.startsWith('Hi!')));
  assert.deepEqual(log().map(r => [r.Direction, r.Phone, r.Staff, r.Status]),
    [['Sent', '2255550199', 'ana@thebryc.org', 'queued'], ['Sent', '2255550123', 'ana@thebryc.org', 'queued']]);
  assert.equal(out.student.texting.messages.length, 2, 'the record shows the conversation');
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
  assert.equal(ana('student', {brycId: id}).student.texting.messages[0].direction, 'Received');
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
