// Mock Apps Script web app: runs Code.gs + Portal.gs from the test harness.
import http from 'node:http';
import {createEnv, HEADERS, Sheet} from '../../apps-script/test/harness.mjs';
const env = createEnv();
// Team workspace: two approved accounts (Ana's role still says Staff, the old
// name) and the school contact/touchpoint tabs.
env.sheets.TEAM = new Sheet('TEAM', 80, ['Email', 'Name', 'Role', 'Active', 'Added']);
env.sheets.TEAM.appendRow(['forrest@thebryc.org', 'Forrest Middlebrook', 'Admin', true, '']);
env.sheets.TEAM.appendRow(['ana@thebryc.org', 'Ana Staff', 'Staff', true, '']);
env.sheets.SCHOOL_CONTACTS = new Sheet('SCHOOL_CONTACTS', 81, ['Contact ID', 'School', 'First Name', 'Last Name', 'Title', 'Email', 'Phone', 'Preferred Contact Method', 'Primary Contact', 'Status', 'Notes', 'Added', 'Updated']);
env.sheets.SCHOOL_TOUCHPOINTS = new Sheet('SCHOOL_TOUCHPOINTS', 82, ['Touchpoint ID', 'Date', 'School', 'Contact', 'Type', 'Staff', 'Summary', 'Next Step', 'Follow-up Date', 'Follow-up Done']);
// SCHOOLS with RAM HQ's columns.
env.sheets.SCHOOLS = new Sheet('SCHOOLS', 83, ['School', 'School District', 'School Parish', 'Notes', 'Transportation Route (From PY27)', 'School ID', 'Partnership Status',
  'BRYC Campus', 'Program Day', 'Staff Lead', 'Main Phone', 'Address', 'Website', 'Primary Contact', '# Contacts', 'Last Touchpoint', 'Next Follow-up']);
for (const s of [['Thrive Academy', 'Thrive Academy', 'East Baton Rouge', '', 'Yes', 'SCH-087', 'Active', 'Downtown'], ['Brusly High School', 'West Baton Rouge Parish School System', 'West Baton Rouge', '', 'No', 'SCH-089']]) env.sheets.SCHOOLS.appendRow(s);
// The PY27 BRYC Fellowship sheet's Master Fellow List (2026-2027 in session).
const fellowList = new Sheet('Master Fellow List', 84, ['Fellow First Name', 'Fellow Last Name', 'Grade', 'Fellow Type', 'Campus']);
[['Ava', 'One', '9th', 'New', 'Downtown'], ['Ben', 'Two', '9th', 'Returning', 'Downtown'], ['Cal', 'Three', '9th', 'New', 'Airline'],
 ['Eve', 'Five', '12th', 'Returning', 'Downtown'], ['Fay', 'Six', '10th', 'Returning', '']].forEach(r => fellowList.appendRow(r));
env.books['1i-nOeT4XPL6GUFI2mBJON4ZzPz9ytzXgDLHIDhFYK90'] = {'Master Fellow List': fellowList};
const send = (res, code, obj) => { res.writeHead(code, {'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*'}); res.end(JSON.stringify(obj)); };
// Apps Script takes a few seconds to answer; set with {op: 'delay', value: ms}.
let execDelay = 0;
// The same checks as firestore.rules, for the copy Firebase.gs wrote.
function canRead(path, t) {
  if (!t || !t.uid) return false;
  const [col, id, more] = path.split('/'), email = String(t.email || '').toLowerCase();
  if (more !== undefined) return false;
  const staff = t.provider === 'google.com' && t.verified === true && /.+@thebryc[.]org$/.test(email);
  if (col === 'portal') return t.uid === id;
  if (col === 'staffAccess') return staff && email === id;
  if (col === 'workspace' || col === 'workspaceStudents') return staff && env.firestore.docs.get('staffAccess/' + email)?.active?.booleanValue === true;
  return false;
}
function readCopy(url) {
  const q = new URL(url, 'http://x').searchParams, path = q.get('path');
  let t = null; try { t = JSON.parse(Buffer.from(q.get('token') || '', 'base64').toString()); } catch (e) { t = null; }
  if (!canRead(path, t)) return [403, {error: 'permission-denied'}];
  const f = env.firestore.docs.get(path);
  if (!f) return [200, {exists: false}];
  const data = f.json ? {json: f.json.stringValue, updated: f.updated.timestampValue}
    : Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.stringValue ?? v.booleanValue]));
  return [200, {exists: true, data}];
}
http.createServer((req, res) => {
  let body = ''; req.on('data', c => body += c); req.on('end', () => {
    try {
      if (req.url === '/exec' && req.method === 'POST') { const out = env.ctx.doPost({postData: {contents: body}}).body; return setTimeout(() => send(res, 200, out), execDelay); }
      // Firestore's REST shape, for the public school list (script.js reads it without the SDK).
      if (req.url.startsWith('/rest/')) {
        const f = env.firestore.docs.get(decodeURIComponent(req.url.slice(6)));
        return f && req.url.startsWith('/rest/public/') ? send(res, 200, {fields: {json: {stringValue: f.json.stringValue}}}) : send(res, 404, {error: {code: 404}});
      }
      if (req.url.startsWith('/firestore?')) { const [code, out] = readCopy(req.url); return setTimeout(() => send(res, code, out), 60); }
      if (req.url === '/admin') { // {op, row?, header?, value?}
        const a = JSON.parse(body || '{}');
        if (a.op === 'process') env.ctx.processPending();
        // A MASTER cell, by row number or by the student's BRYC ID.
        if (a.op === 'set') { const row = a.brycId ? env.sheets.MASTER.rows.findIndex(r => r[HEADERS.MASTER.indexOf('BRYC ID')] === a.brycId) + 1 : a.row;
          env.sheets.MASTER.set(row, HEADERS.MASTER.indexOf(a.header) + 1, a.value); }
        if (a.op === 'enable') require_enable(a.task);
        if (a.op === 'clock') vm.runInContext(`PORTAL.clock = ${JSON.stringify(a.value)}`, env.ctx);
        if (a.op === 'school') env.sheets.SCHOOLS.appendRow(a.row);
        if (a.op === 'delay') execDelay = a.value;
        // More families apply (for bulk updates): a.count submitted applications, processed.
        if (a.op === 'apply') for (let i = 0; i < a.count; i++) {
          const tok = Buffer.from(JSON.stringify({uid: 'uid-bulk' + i, email: `bulk${i}@example.com`, verified: true})).toString('base64');
          const call = body => env.ctx.doPost({postData: {contents: JSON.stringify(Object.assign({idToken: tok}, body))}}).body;
          call({action: 'saveHousehold', fields: {'Guardian First Name': 'Pat' + i, 'Guardian Last Name': 'Family', 'Guardian Relationship': 'Mother', 'Guardian Phone': '2255550100',
            'Guardian Email': `bulk${i}@example.com`, 'Street Address': '1 Main St', 'City': 'Baton Rouge', 'State': 'LA', 'ZIP Code': '70802'}});
          const {studentKey} = call({action: 'saveDraft', answers: {studentFirst: 'Kid' + i}, fields: {'Student First Name': 'Kid' + i, 'Student Last Name': 'Family'}});
          call({action: 'submitApplication', studentKey, fields: {'Program Year': '2027-2028', 'Student First Name': 'Kid' + i, 'Student Last Name': 'Family', 'Current Grade': '9th grade',
            'Grade in Program Year': '10th grade', 'School': 'Thrive Academy', 'Guardian First Name': 'Pat' + i, 'Guardian Last Name': 'Family', 'Guardian Relationship': 'Mother',
            'Guardian Phone': '2255550100', 'Guardian Email': `bulk${i}@example.com`, 'Student Signature': 'Kid Family', 'Guardian Signature': 'Pat Family'}});
          env.ctx.processPending();
        }
        // A Fellow is dismissed: off the Master Fellow List (and past the short cache).
        if (a.op === 'dismiss') { const i = fellowList.rows.findIndex(r => r[0] === a.first); if (i > 0) fellowList.deleteRow(i + 1);
          [...env.cache.keys()].filter(k => k.startsWith('fellows-now:')).forEach(k => env.cache.delete(k)); }
        // Texting: connect a made-up Twilio, a family's reply, and a number Twilio refuses.
        if (a.op === 'texting') Object.assign(env.props, {TWILIO_ACCOUNT_SID: 'AC' + 'a'.repeat(32), TWILIO_AUTH_TOKEN: 'secret-token', TWILIO_MESSAGING_SERVICE_SID: 'MG' + 'b'.repeat(32), TWILIO_WEBHOOK_KEY: 'k'.repeat(32)});
        if (a.op === 'reply') { const sid = 'SM' + String(env.twilio.inbound.size + 1).padStart(32, 'c'); env.twilio.inbound.set(sid, {from: '+1' + a.from, body: a.text});
          env.ctx.doPost({parameter: {twilio: env.props.TWILIO_WEBHOOK_KEY, AccountSid: env.props.TWILIO_ACCOUNT_SID, MessageSid: sid}}); }
        // A reply inside a group: Twilio records it there and forwards an MMS.
        if (a.op === 'groupReply') { const [id, g] = [...env.twilio.groups].at(-1), n = env.twilio.inbound.size + 1;
          g.messages.push({sid: 'IMr' + n, author: '+1' + a.from, body: a.text, date_created: new Date().toISOString()});
          const sid = 'MM' + String(n).padStart(32, 'd'); env.twilio.inbound.set(sid, {from: '+1' + a.from, body: a.text});
          env.ctx.doPost({parameter: {twilio: env.props.TWILIO_WEBHOOK_KEY, AccountSid: env.props.TWILIO_ACCOUNT_SID, MessageSid: sid}}); }
        if (a.op === 'refuse') env.twilio.fail = a.to ? {to: '+1' + a.to, body: {code: 30001, message: 'Queue overflow'}} : null;
        if (a.op === 'sync') env.ctx.syncEverything(env.ctx.SpreadsheetApp.getActiveSpreadsheet());
        if (a.op === 'firestore') return send(res, 200, {docs: [...env.firestore.docs.keys()]});
        return send(res, 200, {ok: true, sheets: Object.fromEntries(Object.entries(env.sheets).map(([k, s]) => [k, s.rows])), mails: env.mails, files: env.savedFiles.map(f => ({folder: f.folder, name: f.name}))});
      }
      send(res, 404, {});
    } catch (e) { send(res, 500, {error: String(e.stack)}); }
  });
}).listen(8791, () => console.log('mock exec on 8791'));
import vm from 'node:vm';
function require_enable(task) { vm.runInContext(`PORTAL.tasks.${task}.open = true`, env.ctx); }
// Start with onboarding closed; the test opens it when it gets there.
vm.runInContext('PORTAL.tasks.onboarding.open = false', env.ctx);
