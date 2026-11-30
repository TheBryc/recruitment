// Mock Apps Script web app: runs Code.gs + Portal.gs from the test harness.
import http from 'node:http';
import {createEnv, HEADERS, Sheet} from '../../apps-script/test/harness.mjs';
const env = createEnv();
// Staff workspace: two approved accounts and the school contact/touchpoint tabs.
env.sheets.STAFF = new Sheet('STAFF', 80, ['Email', 'Name', 'Role', 'Active', 'Added']);
env.sheets.STAFF.appendRow(['forrest@thebryc.org', 'Forrest Middlebrook', 'Admin', true, '']);
env.sheets.STAFF.appendRow(['ana@thebryc.org', 'Ana Staff', 'Staff', true, '']);
env.sheets.SCHOOL_CONTACTS = new Sheet('SCHOOL_CONTACTS', 81, ['Contact ID', 'School', 'First Name', 'Last Name', 'Title', 'Email', 'Phone', 'Preferred Contact Method', 'Primary Contact', 'Status', 'Notes', 'Added', 'Updated']);
env.sheets.SCHOOL_TOUCHPOINTS = new Sheet('SCHOOL_TOUCHPOINTS', 82, ['Touchpoint ID', 'Date', 'School', 'Contact', 'Type', 'Staff', 'Summary', 'Next Step', 'Follow-up Date', 'Follow-up Done']);
for (const s of [['Thrive Academy', 'Thrive Academy', 'East Baton Rouge', '', 'Yes'], ['Brusly High School', 'West Baton Rouge Parish School System', 'West Baton Rouge', '', 'No']]) env.sheets.SCHOOLS.appendRow(s);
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
      if (req.url.startsWith('/firestore?')) { const [code, out] = readCopy(req.url); return setTimeout(() => send(res, code, out), 60); }
      if (req.url === '/admin') { // {op, row?, header?, value?}
        const a = JSON.parse(body || '{}');
        if (a.op === 'process') env.ctx.processPending();
        if (a.op === 'set') env.sheets.MASTER.set(a.row, HEADERS.MASTER.indexOf(a.header) + 1, a.value);
        if (a.op === 'enable') require_enable(a.task);
        if (a.op === 'clock') vm.runInContext(`PORTAL.clock = ${JSON.stringify(a.value)}`, env.ctx);
        if (a.op === 'school') env.sheets.SCHOOLS.appendRow(a.row);
        if (a.op === 'delay') execDelay = a.value;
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
