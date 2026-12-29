// In-memory stand-ins for the Apps Script services Code.gs and Portal.gs use,
// set up with PY28 RAM HQ's real headers.
import {readFileSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import vm from 'node:vm';

export const HEADERS = {
  REFERRALS_RAW: ['Timestamp', 'Referrer First Name', 'Referrer Last Name', 'Referrer Email', 'Referrer Phone', 'Which best describes you?', 'Student First Name', 'Student Last Name', 'Student Gender Identity', 'School', 'School Not Listed', 'Current Grade', 'Student Cell Phone', 'Student Email', 'Anything Else We Should Know', 'Has Guardian Contact', 'Guardian First Name', 'Guardian Last Name', 'Guardian Relationship', 'Guardian Phone', 'Guardian Email', 'BRYC ID'],
  INQUIRIES_RAW: ['Timestamp', 'Submitted By', 'Student First Name', 'Student Last Name', 'Student Gender Identity', 'School', 'School Not Listed', 'Current Grade', 'Student Phone', 'Student Email', 'Guardian First Name', 'Guardian Last Name', 'Guardian Relationship', 'Guardian Phone', 'Guardian Email', 'How did you first hear about BRYC?', 'BRYC ID'],
  APPLICATIONS_RAW: ['Timestamp', 'Program Year', 'Student First Name', 'Student Last Name', 'Student Gender Identity', 'Student Email', 'Student Phone', 'Current Grade', 'Grade in Program Year', 'School', 'School Not Listed', 'BRYC Relative', 'Relative Names', 'Academic Record', 'ACT Taken', 'ACT Report', 'Self-Reported Grades', 'Short Response #1', 'Short Response #2', 'Short Response #3', 'Activities Outside Class', 'How did you first hear about BRYC?', 'Student Certification', 'Student Signature', 'Guardian First Name', 'Guardian Last Name', 'Guardian Relationship', 'Guardian Email', 'Guardian Phone', 'Street Address', 'Apartment or Unit', 'City', 'State', 'ZIP Code', 'Parish or County', 'Household Members', 'Home Language', 'Need Circumstances', 'Policy Acknowledgment', 'Guardian Signature', 'BRYC ID', 'Household Income Range', 'Household ID', 'Student Key', 'Second Guardian', 'Guardian 2 First Name', 'Guardian 2 Last Name', 'Guardian 2 Relationship', 'Guardian 2 Phone', 'Guardian 2 Email', 'Guardian 2 Different Address', 'Guardian 2 Street Address', 'Guardian 2 Apartment or Unit', 'Guardian 2 City', 'Guardian 2 State', 'Guardian 2 ZIP Code'],
  ID_REGISTRY: ['BRYC ID', 'First Name', 'Last Name', 'Student Email', 'Student Phone', 'Guardian Email', 'Guardian Phone', 'School', 'First Entry Source', 'Date Created'],
  MASTER: ['BRYC ID', 'Fellow First Name', 'Fellow Last Name', 'Gender', 'Program Year', 'Grade', 'School', 'Student Email', 'Student Phone', 'Guardian First Name', 'Guardian Last Name', 'Guardian Relationship', 'Guardian Phone Number', 'Guardian Email', 'Home Address', 'Home Language', 'Relative in BRYC', 'Recruitment Source', 'Referred By', 'Referral Date', 'Inquiry Date', 'Application Date', 'Application Status', 'Decision', 'Decision Date', 'Onboarding Status', 'Onboarding Date', 'Income Verification Required', 'Income Verification Status', 'Current RAM Status', 'Next Action', 'Last Activity', 'RAM Notes', 'Match Status', 'Application Link', 'Onboarding Link', 'Income Verification Link', 'Data Authority Rank', 'Household Income Range', 'Household ID', 'Decision Released', 'Family Notified', 'Income Request Sent'],
  HOUSEHOLDS: ['Household ID', 'Account UID', 'Account Email', 'Account Holder', 'Guardian First Name', 'Guardian Last Name', 'Guardian Relationship', 'Guardian Phone', 'Guardian Email', 'Street Address', 'Apartment or Unit', 'City', 'State', 'ZIP Code', 'Parish or County', 'Created', 'Updated', 'Second Guardian', 'Guardian 2 First Name', 'Guardian 2 Last Name', 'Guardian 2 Relationship', 'Guardian 2 Phone', 'Guardian 2 Email', 'Guardian 2 Different Address', 'Guardian 2 Street Address', 'Guardian 2 Apartment or Unit', 'Guardian 2 City', 'Guardian 2 State', 'Guardian 2 ZIP Code'],
  PORTAL_DRAFTS: ['Student Key', 'Household ID', 'Student First Name', 'Student Last Name', 'Program Year', 'Draft', 'Created', 'Updated', 'Submitted At', 'BRYC ID'],
  EMAIL_LOG: ['Sent At', 'Type', 'To', 'Subject', 'BRYC ID', 'Household ID', 'Result'],
  INCOME_RAW: ['Timestamp', 'BRYC ID', 'Household ID', 'Student Key', 'Guardian First Name', 'Guardian Last Name', 'Guardian Email', 'Guardian Phone', 'Document Type', 'Filed Separately', 'Document 1', 'Document 2', 'Notes', 'Verified AGI', 'Verification Result', 'Verified By', 'Verified Date', 'Document Deleted Date'],
  ONBOARDING_RAW: ['Timestamp', 'BRYC ID', 'Household ID', 'Student Key', 'Accepts Admission', 'Decline Reason', 'Student Preferred First Name', 'Guardian Signature'],
  TRANSPORTATION_RAW: ['Timestamp', 'BRYC ID', 'Household ID', 'Student Key', 'Needs BRYC Transportation', 'Guardian Signature'],
  SCHOOLS: ['School', 'School District', 'School Parish', 'Notes', 'Transportation Route']
};

// LISTS columns the portal reads for family-facing wording.
const LISTS = [
  ['Application Status', 'Family Sees (Status)', 'Decision', 'Family Sees (Decision)'],
  ['In progress', 'Application started', 'Admitted', 'Admitted'],
  ['Submitted', 'Application received', 'Waitlisted - Capacity', 'Waitlisted'],
  ['Under review', 'Under review', 'Denied', 'Not admitted'],
  ['Decision ready', 'Under review', 'Declined', 'Declined']
];

export class Sheet {
  constructor(name, id, headers) { this.name = name; this.id = id; this.rows = headers ? [headers.slice()] : []; this.formulas = {}; }
  getName() { return this.name; }
  getSheetId() { return this.id; }
  getLastRow() { let n = 0; this.rows.forEach((r, i) => { if (r.some(v => v !== '' && v !== undefined && v !== null)) n = i + 1; }); return n; }
  getLastColumn() { return Math.max(0, ...this.rows.map(r => { let n = 0; r.forEach((v, i) => { if (v !== '' && v !== undefined && v !== null) n = i + 1; }); return n; })); }
  cell(r, c) { return (this.rows[r - 1] || [])[c - 1] ?? ''; }
  set(r, c, v) { while (this.rows.length < r) this.rows.push([]); const row = this.rows[r - 1]; while (row.length < c) row.push(''); row[c - 1] = v; }
  getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
  appendRow(values) { const r = this.getLastRow() + 1; values.forEach((v, i) => this.set(r, i + 1, v)); }
  deleteRow(r) { this.rows.splice(r - 1, 1); }
}

export class Range {
  constructor(s, r, c, nr, nc) { Object.assign(this, {s, r, c, nr, nc}); }
  grid(fn) { return Array.from({length: this.nr}, (_, i) => Array.from({length: this.nc}, (_, j) => fn(this.s.cell(this.r + i, this.c + j)))); }
  getValues() { return this.grid(v => v); }
  getDisplayValues() { return this.grid(v => v instanceof Date ? v.toISOString() : String(v ?? '')); }
  getValue() { return this.s.cell(this.r, this.c); }
  setValue(v) { this.s.set(this.r, this.c, v); return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.s.set(this.r + i, this.c + j, ''); return this; }
  setValues(vals) { vals.forEach((row, i) => row.forEach((v, j) => this.s.set(this.r + i, this.c + j, v))); return this; }
  // Formulas are kept apart from values. copyTo moves row-relative references ($A2 -> $A95).
  getFormula() { return this.s.formulas[this.r + ',' + this.c] || ''; }
  copyTo(dest) {
    const f = this.getFormula(), shift = dest.r - this.r;
    if (f) dest.s.formulas[dest.r + ',' + dest.c] = f.replace(/(\$?[A-Z]{1,3})(\d+)/g, (m, col, row) => col + (Number(row) + shift));
    else dest.setValue(this.getValue());
  }
  getSheet() { return this.s; }
  getRow() { return this.r; }
  getLastRow() { return this.r + this.nr - 1; }
  getColumn() { return this.c; }
  getLastColumn() { return this.c + this.nc - 1; }
  createTextFinder(text) {
    const range = this; let exact = false;
    return { matchEntireCell(x) { exact = x; return this; }, findNext() {
      for (let i = 0; i < range.nr; i++) for (let j = 0; j < range.nc; j++) {
        const v = String(range.s.cell(range.r + i, range.c + j));
        if (exact ? v === text : v.includes(text)) return new Range(range.s, range.r + i, range.c + j, 1, 1);
      } return null; } };
  }
}

// Sign-in tokens in tests are base64 JSON: {uid, email, verified}.
export const token = (uid, email, verified = true) => Buffer.from(JSON.stringify({uid, email, verified})).toString('base64');

export function createEnv() {
  const sheets = {}; let id = 1;
  for (const [name, headers] of Object.entries(HEADERS)) sheets[name] = new Sheet(name, id++, headers);
  sheets.LISTS = new Sheet('LISTS', id++); LISTS.forEach(r => sheets.LISTS.appendRow(r));
  const savedFiles = [], mails = [], cache = new Map(), props = {}, trashed = [], triggers = [];
  // Other spreadsheets the scripts open by ID (the Fellowship sheet): id -> {name: Sheet}.
  const books = {};
  // A stand-in for Firestore: document path -> fields, plus every commit made.
  const firestore = {docs: new Map(), commits: [], down: false};
  const docPath = name => name.split('/documents/')[1];
  // A stand-in for Twilio: texts sent, and incoming messages it can confirm by SID.
  const twilio = {sent: [], inbound: new Map(), fail: null, calls: [], groups: new Map(), number: '+12254166964'};
  const twilioFetch = (url, opts) => {
    const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
    twilio.calls.push({url, opts});
    if (opts.headers.Authorization !== 'Basic ' + Buffer.from('AC' + 'a'.repeat(32) + ':secret-token').toString('base64')) return reply(401, {code: 20003, message: 'Authenticate'});
    // Group texts: Twilio Conversations.
    if (url.startsWith('https://messaging.twilio.com/')) return reply(200, {phone_numbers: [{phone_number: twilio.number}]});
    const conv = url.match(/^https:\/\/conversations\.twilio\.com\/v1\/Conversations(?:\/(CH\w+))?(?:\/(\w+))?(\?.*)?$/);
    if (conv) {
      const [, id, part] = conv, p = opts.payload;
      if (!id) { const sid = 'CH' + String(twilio.groups.size + 1).padStart(32, '0'); twilio.groups.set(sid, {state: 'active', people: [], messages: [], service: p.MessagingServiceSid}); return reply(201, {sid}); }
      const g = twilio.groups.get(id);
      if (!g) return reply(404, {code: 20404, message: 'Not found'});
      if (!part) { if (opts.method === 'post') g.state = p.State; return reply(200, {sid: id, state: g.state}); }
      if (part === 'Participants') { if (twilio.fail && twilio.fail.to === p['MessagingBinding.Address']) return reply(400, twilio.fail.body); g.people.push(p); return reply(201, {sid: 'MB1'}); }
      if (part === 'Messages' && opts.method === 'post') {
        if (g.state === 'closed') return reply(400, {code: 50440, message: 'Conversation is closed'});
        const m = {sid: 'IM' + id.slice(-4) + g.messages.length, author: p.Author, body: p.Body, date_created: new Date().toISOString()}; g.messages.push(m); return reply(201, m);
      }
      return reply(200, {messages: g.messages.slice().reverse()});
    }
    const get = url.match(/\/Messages\/((?:SM|MM)[0-9a-f]+)\.json$/i);
    if (get) { const m = twilio.inbound.get(get[1]); return m ? reply(200, Object.assign({sid: get[1], direction: 'inbound'}, m)) : reply(404, {code: 20404, message: 'Not found'}); }
    if (url.endsWith('/Messages.json') && opts.method === 'post') {
      const p = opts.payload;
      if (twilio.fail && twilio.fail.to === p.To) return reply(400, twilio.fail.body);
      const sid = 'SM' + String(twilio.sent.length + 1).padStart(32, '0');
      twilio.sent.push(Object.assign({sid}, p));
      return reply(201, {sid, status: 'queued', to: p.To, body: p.Body});
    }
    return reply(404, {code: 20404, message: 'Not found'});
  };
  const firestoreFetch = (url, opts) => {
    const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
    if (firestore.down) return reply(403, {error: {message: 'Cloud Firestore API has not been used in project bryc-recruitment'}});
    if (!/^Bearer \S+/.test(opts.headers.Authorization)) return reply(401, {error: {message: 'no token'}});
    const path = url.split('/databases/(default)')[1];
    if (path === '/documents:commit') {
      const {writes} = JSON.parse(opts.payload);
      firestore.commits.push(writes);
      writes.forEach(w => { if (w.delete) firestore.docs.delete(docPath(w.delete)); else firestore.docs.set(docPath(w.update.name), w.update.fields); });
      return reply(200, {writeResults: writes.map(() => ({}))});
    }
    const list = path.match(/^\/documents\/([^/?]+)\?/);
    if (list) return reply(200, {documents: [...firestore.docs.keys()].filter(k => k.startsWith(list[1] + '/'))
      .map(k => ({name: 'projects/bryc-recruitment/databases/(default)/documents/' + k}))});
    return reply(404, {error: {message: 'not found'}});
  };
  const ctx = {
    console: {error() {}, warn() {}, log() {}},
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getName: () => 'PY28 RAM HQ', getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet(n, id++)), getUrl: () => 'https://sheet' }), flush() {},
      openById: key => { if (!books[key]) throw new Error('You do not have access to the requested document.'); return { getSheetByName: n => books[key][n] || null }; } },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }), getUserLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: k => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: k => cache.delete(k),
      getAll: keys => Object.fromEntries(keys.filter(k => cache.has(k)).map(k => [k, cache.get(k)])),
      putAll: values => Object.entries(values).forEach(([k, v]) => cache.set(k, v)) }) },
    ScriptApp: { getOAuthToken: () => 'owner-token', getProjectTriggers: () => [...triggers],
      deleteTrigger: t => { triggers.splice(triggers.indexOf(t), 1); },
      newTrigger: fn => ({ timeBased: () => ({ after: ms => ({ create: () => { triggers.push({ getHandlerFunction: () => fn, ms }); } }) }) }), getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/editor-only/dev' }) },
    ContentService: { MimeType: {JSON: 'json', XML: 'xml'}, createTextOutput: t => ({ setMimeType: type => ({ body: type === 'json' ? JSON.parse(t) : t, type }) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : ({INCOME_FOLDER_ID: 'income-folder', UPLOAD_FOLDER_ID: 'folder123'})[k]) ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    Utilities: {
      base64Decode: d => Buffer.from(d, 'base64'), newBlob: (bytes, type, name) => ({bytes, type, name}),
      DigestAlgorithm: {SHA_256: 'sha256'}, computeDigest: (alg, s) => [...createHash(alg).update(s).digest()],
      base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url'), getUuid: () => randomUUID(), sleep: ms => { twilio.slept = (twilio.slept || 0) + ms; if (twilio.onSleep) twilio.onSleep(); },
      base64Encode: s => Buffer.from(s).toString('base64'),
      formatDate: (date, tz, fmt) => {
        if (fmt === 'H') return String(Number(new Intl.DateTimeFormat('en-US', {timeZone: tz, hour: 'numeric', hourCycle: 'h23'}).format(date)));
        if (fmt !== 'yyyy-MM-dd') throw new Error('harness formatDate only knows yyyy-MM-dd and H');
        return new Intl.DateTimeFormat('en-CA', {timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit'}).format(date); }
    },
    DriveApp: { getFolderById: folder => ({ createFile: blob => { savedFiles.push(Object.assign({folder}, blob)); return { getUrl: () => 'https://drive/' + blob.name, getSize: () => blob.bytes.length }; } }),
      getFileById: id => ({ setTrashed: v => { if (v) trashed.push(id); } }) },
    UrlFetchApp: { fetch: (url, opts) => {
      if (url.startsWith('https://firestore.googleapis.com/')) return firestoreFetch(url, opts);
      if (/^https:\/\/(api|conversations|messaging)\.twilio\.com\//.test(url)) return twilioFetch(url, opts);
      let user = null;
      try { user = JSON.parse(Buffer.from(JSON.parse(opts.payload).idToken, 'base64').toString()); } catch (e) { user = null; }
      const ok = user && user.uid;
      return { getResponseCode: () => ok ? 200 : 400,
        getContentText: () => JSON.stringify(ok ? {users: [{localId: user.uid, email: user.email, emailVerified: user.verified}]} : {error: {message: 'INVALID_ID_TOKEN'}}) };
    } },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: m => mails.push(m) }
  };
  vm.createContext(ctx);
  for (const file of ['../Code.gs', '../Portal.gs', '../Staff.gs', '../Firebase.gs', '../Texting.gs', '../Planning.gs']) vm.runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
  // Tests run on March 1, 2027 unless they set another day with PORTAL.clock.
  vm.runInContext("PORTAL.clock = '2027-03-01T12:00:00-06:00'", ctx);
  return {triggers, sheets, ctx, savedFiles, mails, props, trashed, firestore, cache, books, twilio,
    // A Firestore document's copied JSON (or fields, for staffAccess).
    doc: path => { const f = firestore.docs.get(path); return !f ? null : f.json ? JSON.parse(f.json.stringValue) : f; }};
}
