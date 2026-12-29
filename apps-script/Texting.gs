/* =========================================================
   BRYC TEXTING (Twilio)
   The team texts a student's household from the RAM Workspace: the student
   and each parent/guardian, one text each, never a group thread. Replies come
   back from Twilio to this web app and show on the student's record.

   Only numbers whose family checked the optional texting box can be texted:
   on the Get more info form, the application, the household form, or a
   follow-up form (onboarding, income verification, transportation). Never
   numbers from a referral, and never after that number replies STOP. Each
   number that agrees gets one welcome text (sendOptInConfirmations).

   Setup (see apps-script/README.md#texting): add the Script Properties
   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_MESSAGING_SERVICE_SID, then
   run setupTexting once and paste the address it prints into Twilio.

   Lives in the same Apps Script project as Code.gs, Portal.gs, and Staff.gs.
   ========================================================= */

const TEXTING = {
  logSheet: 'SMS_LOG',
  optOutSheet: 'SMS_OPTOUTS',
  headers: {
    SMS_LOG: ['Time', 'Direction', 'BRYC ID', 'Household ID', 'Who', 'Phone', 'Message', 'Status', 'Twilio SID', 'Staff', 'Error'],
    // One row per phone number; the latest STOP or START wins.
    SMS_OPTOUTS: ['Phone', 'Status', 'Changed', 'Keyword']
  },
  api: 'https://api.twilio.com/2010-04-01/Accounts/',
  maxLength: 480,          // about three texts' worth
  maxPerDay: 400,          // a stop against runaway sending
  quietFrom: 20,           // no texts from 8 pm ...
  quietUntil: 8,           // ... until 8 am, Central time
  shown: 40,               // texts shown on a student's record
  threadShown: 200,        // texts shown in one Texts inbox conversation
  recentShown: 400,        // newest texts copied to Firebase for the live inbox
  // The site's public web app address (submitUrl in portal-config.js). Asking
  // Google for it from the editor gives a private test address Twilio can't open.
  webAppUrl: 'https://script.google.com/macros/s/AKfycbyM-d6orJlQzrAQN8W7AZiBWB-3oyFgSxtsmXZmKxkyiYVjz_nRrRL6UWq5ORJMpqYqzQ/exec',
  // Carrier opt-out and opt-in words. Twilio also blocks texts to anyone who
  // replied STOP; these keep RAM HQ in step with it.
  stopWords: ['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'revoke', 'optout'],
  startWords: ['start', 'unstop', 'yes'],
  // Sent once to each number that agrees to texts, by the background job.
  confirmation: 'BRYC: Thanks for signing up for updates from Baton Rouge Youth Coalition. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.',
  confirmationStaff: 'Automatic: opt-in confirmation',
  confirmationsPerRun: 50
};


/* =========================================================
   SETTINGS
   ========================================================= */

function textingSettings() {

  const props = PropertiesService.getScriptProperties();
  const get = k => cleanValue(props.getProperty(k));
  const s = { sid: get('TWILIO_ACCOUNT_SID'), token: get('TWILIO_AUTH_TOKEN'), service: get('TWILIO_MESSAGING_SERVICE_SID'), key: get('TWILIO_WEBHOOK_KEY') };
  s.ready = !!(s.sid && s.token && s.service);
  return s;
}


// Run once from the Apps Script editor after adding the three Twilio Script
// Properties. Makes the webhook key and prints the address to paste into
// Twilio (Messaging Service → Settings → incoming messages → Send a webhook).
function setupTexting() {

  const props = PropertiesService.getScriptProperties();
  let key = cleanValue(props.getProperty('TWILIO_WEBHOOK_KEY'));
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('TWILIO_WEBHOOK_KEY', key);
  }
  ensureTextingSheets(SpreadsheetApp.getActiveSpreadsheet());
  const settings = textingSettings();
  const url = TEXTING.webAppUrl + '?twilio=' + key;
  console.log((settings.ready ? 'Texting is ready.' : 'Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_MESSAGING_SERVICE_SID in Script Properties, then run this again.')
    + '\nIncoming messages webhook (keep it private):\n' + url);
  return url;
}


function ensureTextingSheets(ss) {

  return {
    log: portalSheetWith(ss, TEXTING.logSheet, TEXTING.headers.SMS_LOG),
    optOuts: portalSheetWith(ss, TEXTING.optOutSheet, TEXTING.headers.SMS_OPTOUTS)
  };
}


function textingNow() {

  return PORTAL.clock ? new Date(PORTAL.clock) : new Date();
}


function isQuietHours(now) {

  const hour = Number(Utilities.formatDate(now || textingNow(), PORTAL.timeZone, 'H'));
  return hour >= TEXTING.quietFrom || hour < TEXTING.quietUntil;
}


// A 10-digit US number, or '' if it can't be texted.
function textablePhone(value) {

  const digits = String(value || '').replace(/\D/g, '');
  const ten = digits.length === 11 && digits[0] === '1' ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? ten : '';
}


function displayPhone(ten) {

  return ten ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : '';
}


/* =========================================================
   WHO CAN BE TEXTED
   ========================================================= */

// Phone numbers that replied STOP (and haven't replied START since).
function optedOutPhones(ss) {

  const out = new Set();
  readObjects(ss.getSheetByName(TEXTING.optOutSheet)).forEach(r => {
    const phone = textablePhone(r.Phone);
    if (phone && cleanValue(r.Status) === 'Opted out') out.add(phone);
  });
  return out;
}


// Everyone in the student's household with a phone number: each student, the
// parent/guardian, and a second parent/guardian. A number shared by two
// people (a student who listed a parent's cell) is listed once.
function householdRecipients(ss, values) {

  const household = cleanValue(values['Household ID']);
  const id = cleanValue(values['BRYC ID']);
  const records = household
    ? masterRows(ss).filter(r => cleanValue(r['Household ID']) === household || cleanValue(r['BRYC ID']) === id)
    : [values];
  // This student first.
  records.sort((a, b) => (cleanValue(b['BRYC ID']) === id) - (cleanValue(a['BRYC ID']) === id));

  const optedOut = optedOutPhones(ss);
  const agreed = householdsAgreed(ss);
  const byPhone = new Map();
  const add = (raw, who, record) => {
    const phone = textablePhone(raw);
    if (!cleanValue(raw) || normalizeText(raw) === 'none') return;
    const key = phone || 'invalid:' + cleanValue(raw);
    const consent = hasTextConsent(record, agreed);
    const found = byPhone.get(key);
    if (found) {
      if (!found.who.includes(who)) found.who.push(who);
      found.consent = found.consent || consent;
      return;
    }
    byPhone.set(key, { phone: phone, raw: cleanValue(raw), who: [who], consent: consent, brycId: cleanValue(record['BRYC ID']) });
  };

  records.forEach(r => {
    const first = cleanValue(r['Fellow First Name']) || 'Student';
    add(r['Student Phone'], `${first} (student)`, r);
    const guardian = [r['Guardian First Name'], r['Guardian Last Name']].map(cleanValue).filter(Boolean).join(' ');
    const rel = cleanValue(r['Guardian Relationship']);
    add(r['Guardian Phone Number'], (guardian || 'Parent/guardian') + (rel ? ` (${rel.toLowerCase()})` : ' (parent/guardian)'), r);
    const second = cleanValue(r['Guardian 2 Name']);
    const rel2 = cleanValue(r['Guardian 2 Relationship']);
    add(r['Guardian 2 Phone'], (second || 'Second parent/guardian') + (rel2 ? ` (${rel2.toLowerCase()})` : ' (parent/guardian)'), r);
  });

  return [...byPhone.values()].map(p => {
    const reason = !p.phone ? 'Not a valid US cell number'
      : optedOut.has(p.phone) ? 'Replied STOP'
      : !p.consent ? 'No texting consent on file' : '';
    return { phone: p.phone, display: p.phone ? displayPhone(p.phone) : p.raw, who: p.who.join(', '), brycId: p.brycId, canText: !reason, reason: reason };
  });
}


// What a student's record shows under Texts (also copied to Firebase with the record).
function textingView(ss, values) {

  const settings = textingSettings();
  const recipients = householdRecipients(ss, values);
  const phones = new Set(recipients.map(r => r.phone).filter(Boolean));
  const household = cleanValue(values['Household ID']);
  const id = cleanValue(values['BRYC ID']);
  const names = staffNames(ss);
  const messages = readObjects(ss.getSheetByName(TEXTING.logSheet))
    .filter(r => phones.has(textablePhone(r.Phone)) || cleanValue(r['BRYC ID']).split(', ').includes(id) || (household && cleanValue(r['Household ID']) === household))
    .slice(-TEXTING.shown)
    .map(r => Object.assign(textMessageView(r, names), { phone: displayPhone(textablePhone(r.Phone)) }));

  return { ready: settings.ready, quiet: isQuietHours(), maxLength: TEXTING.maxLength, recipients: recipients, messages: messages };
}


/* =========================================================
   CONSENT
   ========================================================= */

// Household IDs whose account holder checked the texting box on the household form.
function householdsAgreed(ss) {

  const ids = new Set();
  readObjects(ss.getSheetByName(PORTAL.householdsSheet)).forEach(h => {
    if (normalizeText(h['Text Consent']) === 'yes' && cleanValue(h['Household ID'])) ids.add(cleanValue(h['Household ID']));
  });
  return ids;
}


function hasTextConsent(record, agreed) {

  return normalizeText(record['Text Consent']) === 'yes' || (agreed && agreed.has(cleanValue(record['Household ID'])));
}


// Records a family's answer on MASTER for every student in the household (and
// the BRYC IDs given). yes = they checked the box; false = they unchecked it
// on the household form.
function markTextConsent(ss, householdId, ids, yes) {

  const master = ss.getSheetByName(CONFIG.masterSheet);
  if (!master || master.getLastRow() < 2) return;
  ensureHeaders(master, ['Text Consent', 'Text Consent Date']);
  const headerMap = getHeaderMap(master);
  const household = cleanValue(householdId), wanted = (ids || []).map(cleanValue).filter(Boolean);
  const now = new Date();
  readRows(master).forEach(r => {
    const id = cleanValue(r.values['BRYC ID']);
    if (!id || !((household && cleanValue(r.values['Household ID']) === household) || wanted.includes(id))) return;
    const was = normalizeText(r.values['Text Consent']) === 'yes';
    setMasterValue(master, r.row, headerMap, 'Text Consent', yes ? 'Yes' : 'No');
    if (yes && !was) setMasterValue(master, r.row, headerMap, 'Text Consent Date', now);
  });
  if (typeof READ_MEMO !== 'undefined' && READ_MEMO) delete READ_MEMO[master.getName()];
}


// The background job (processPending) sends the welcome text to each number
// that has agreed to texts and hasn't had one, outside quiet hours.
function sendOptInConfirmations(ss) {

  const settings = textingSettings();
  if (!settings.ready || isQuietHours()) return 0;

  const sheets = ensureTextingSheets(ss);
  const done = new Set(readObjects(sheets.log).filter(r => cleanValue(r.Staff) === TEXTING.confirmationStaff).map(r => textablePhone(r.Phone)));
  const optedOut = optedOutPhones(ss);
  const agreed = householdsAgreed(ss);
  const queue = new Map();
  masterRows(ss).filter(r => hasTextConsent(r, agreed)).forEach(r => {
    const first = cleanValue(r['Fellow First Name']) || 'Student';
    [[r['Student Phone'], `${first} (student)`],
     [r['Guardian Phone Number'], [r['Guardian First Name'], r['Guardian Last Name']].map(cleanValue).filter(Boolean).join(' ') || 'Parent/guardian'],
     [r['Guardian 2 Phone'], cleanValue(r['Guardian 2 Name']) || 'Second parent/guardian']].forEach(([raw, who]) => {
      const phone = textablePhone(raw);
      if (phone && !done.has(phone) && !optedOut.has(phone) && !queue.has(phone)) queue.set(phone, { who: who, record: r });
    });
  });

  let sent = 0;
  [...queue.entries()].slice(0, TEXTING.confirmationsPerRun).forEach(([phone, q]) => {
    const res = twilioFetch(settings, 'Messages.json', { To: '+1' + phone, MessagingServiceSid: settings.service, Body: TEXTING.confirmation });
    const ok = res.code >= 200 && res.code < 300;
    if (!ok && res.body && Number(res.body.code) === 21610) setOptOut(ss, phone, 'Opted out', 'STOP (from Twilio)');
    appendByHeader(sheets.log, { Time: new Date(), Direction: 'Sent', 'BRYC ID': cleanValue(q.record['BRYC ID']), 'Household ID': cleanValue(q.record['Household ID']),
      Who: q.who, Phone: phone, Message: TEXTING.confirmation, Status: ok ? cleanValue(res.body.status) || 'queued' : 'Failed',
      'Twilio SID': ok ? cleanValue(res.body.sid) : '', Staff: TEXTING.confirmationStaff, Error: ok ? '' : twilioError(res.body) });
    if (ok) sent++;
  });
  return sent;
}


/* =========================================================
   SENDING (RAM Workspace → Twilio)
   ========================================================= */

// payload: { brycId, to: ['2255550123', ...], message }
function staffSendText(ss, staff, payload) {

  const settings = textingSettings();
  if (!settings.ready) throw new PortalError('Texting is not set up yet. A RAM administrator needs to connect Twilio (see the RAM HQ script README).');

  const message = checkMessage(payload.message);

  const record = findMasterRecord(ss, cleanValue(payload.brycId));
  if (!record) throw new PortalError('We could not find that Fellow or prospective student.');

  const recipients = householdRecipients(ss, record.values);
  const wanted = [...new Set((Array.isArray(payload.to) ? payload.to : []).map(textablePhone).filter(Boolean))];
  const chosen = recipients.filter(r => r.phone && wanted.includes(r.phone));
  if (!chosen.length) throw new PortalError('Choose at least one person to text.');
  const blocked = chosen.filter(r => !r.canText);
  if (blocked.length) throw new PortalError(`${blocked.map(r => r.who).join(', ')} can't be texted: ${blocked[0].reason.toLowerCase()}.`);

  const sheets = ensureTextingSheets(ss);
  checkDailyLimit(sheets, chosen.length);

  const household = cleanValue(record.values['Household ID']);
  const results = chosen.map(r => sendAndLog(ss, settings, sheets,
    { phone: r.phone, who: r.who, brycId: r.brycId || record.values['BRYC ID'], household: household }, message, staff.email));

  pushTexts(ss);

  const failed = results.filter(r => !r.ok);
  return {
    sent: results.length - failed.length,
    failed: failed.map(f => `${f.who}: ${f.error}`),
    student: studentDetail(ss, cleanValue(record.values['BRYC ID']))
  };
}


function checkMessage(value) {

  const message = cleanValue(value);
  if (!message) throw new PortalError('Please write a message.');
  if (message.length > TEXTING.maxLength) throw new PortalError(`Please keep texts under ${TEXTING.maxLength} characters.`);
  if (isQuietHours()) throw new PortalError('Texts can only go out between 8 am and 8 pm Central time.');
  return message;
}


function checkDailyLimit(sheets, adding) {

  const today = Utilities.formatDate(textingNow(), PORTAL.timeZone, 'yyyy-MM-dd');
  const sentToday = readObjects(sheets.log).filter(r => cleanValue(r.Direction) === 'Sent' && r.Time
    && Utilities.formatDate(new Date(r.Time), PORTAL.timeZone, 'yyyy-MM-dd') === today).length;
  if (sentToday + adding > TEXTING.maxPerDay) throw new PortalError(`RAM HQ sends at most ${TEXTING.maxPerDay} texts a day. Please try again tomorrow.`);
}


// Sends one text and logs it. to: { phone, who, brycId, household }.
function sendAndLog(ss, settings, sheets, to, message, staffEmail) {

  const res = twilioFetch(settings, 'Messages.json', { To: '+1' + to.phone, MessagingServiceSid: settings.service, Body: message });
  const ok = res.code >= 200 && res.code < 300;
  const error = ok ? '' : twilioError(res.body);
  // Twilio refuses numbers that replied STOP (21610): remember that here too.
  if (!ok && res.body && Number(res.body.code) === 21610) setOptOut(ss, to.phone, 'Opted out', 'STOP (from Twilio)');
  appendByHeader(sheets.log, { Time: new Date(), Direction: 'Sent', 'BRYC ID': cleanValue(to.brycId), 'Household ID': cleanValue(to.household),
    Who: to.who, Phone: to.phone, Message: message, Status: ok ? cleanValue(res.body.status) || 'queued' : 'Failed',
    'Twilio SID': ok ? cleanValue(res.body.sid) : '', Staff: staffEmail, Error: error });
  return { who: to.who, ok: ok, error: error };
}


function twilioFetch(settings, path, form) {

  const options = {
    method: form ? 'post' : 'get',
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(settings.sid + ':' + settings.token) },
    muteHttpExceptions: true
  };
  if (form) options.payload = form;   // sent as form fields, as Twilio expects
  try {
    const res = UrlFetchApp.fetch(TEXTING.api + encodeURIComponent(settings.sid) + '/' + path, options);
    let body = {};
    try { body = JSON.parse(res.getContentText()); } catch (err) { body = {}; }
    return { code: res.getResponseCode(), body: body };
  } catch (err) {
    console.error('Twilio: ' + err.message);
    return { code: 0, body: { message: 'Could not reach Twilio' } };
  }
}


function twilioError(body) {

  const code = body && body.code ? ` (Twilio ${body.code})` : '';
  return cleanValue((body && body.message) || 'Twilio did not send it') + code;
}


/* =========================================================
   REPLIES (Twilio → this web app)
   ========================================================= */

// Twilio forwards each incoming text here. The address carries a private key,
// and the message is then read back from Twilio with BRYC's own credentials,
// so a forged request can't put words in a family's mouth.
function handleTwilioInbound(params) {

  const settings = textingSettings();
  const reply = () => ContentService.createTextOutput('<Response></Response>').setMimeType(ContentService.MimeType.XML);

  if (!settings.ready || !settings.key || !sameSecret(cleanValue(params.twilio), settings.key)) return reply();
  if (cleanValue(params.AccountSid) !== settings.sid) return reply();
  const sid = cleanValue(params.MessageSid || params.SmsSid);
  if (!/^(SM|MM)[0-9a-f]{32}$/i.test(sid)) return reply();

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ensureTextingSheets(ss);
  // Twilio retries if we're slow; log each message once.
  if (readObjects(sheets.log).some(r => cleanValue(r['Twilio SID']) === sid)) return reply();

  const checked = twilioFetch(settings, 'Messages/' + sid + '.json');
  if (checked.code !== 200 || cleanValue(checked.body.direction) !== 'inbound') return reply();

  const phone = textablePhone(checked.body.from);
  const message = cleanValue(checked.body.body).slice(0, CONFIG.maxValueLength);
  const word = normalizeText(message).replace(/[^a-z]/g, '');

  let status = 'Received';
  if (phone && TEXTING.stopWords.includes(word)) { setOptOut(ss, phone, 'Opted out', message); status = 'Opted out (STOP)'; }
  else if (phone && TEXTING.startWords.includes(word) && optedOutPhones(ss).has(phone)) { setOptOut(ss, phone, 'Opted in', message); status = 'Opted back in'; }

  const match = whoHasPhone(ss, phone);
  appendByHeader(sheets.log, { Time: new Date(), Direction: 'Received', 'BRYC ID': match.ids.join(', '), 'Household ID': match.household,
    Who: match.who, Phone: phone || cleanValue(checked.body.from), Message: message.replace(/^[=+\-@]/, "'$&"), Status: status, 'Twilio SID': sid, Staff: '', Error: '' });
  pushTexts(ss);

  return reply();
}


function sameSecret(a, b) {

  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}


// Which students (and whose phone) a number belongs to.
function whoHasPhone(ss, phone) {

  const ids = [], who = [];
  let household = '';
  if (!phone) return { ids: ids, who: '', household: household };
  masterRows(ss).forEach(r => {
    const first = cleanValue(r['Fellow First Name']);
    const hits = [
      textablePhone(r['Student Phone']) === phone && `${first} (student)`,
      textablePhone(r['Guardian Phone Number']) === phone && ([r['Guardian First Name'], r['Guardian Last Name']].map(cleanValue).filter(Boolean).join(' ') || 'Parent/guardian'),
      textablePhone(r['Guardian 2 Phone']) === phone && (cleanValue(r['Guardian 2 Name']) || 'Second parent/guardian')
    ].filter(Boolean);
    if (!hits.length) return;
    ids.push(cleanValue(r['BRYC ID']));
    hits.forEach(h => { if (!who.includes(h)) who.push(h); });
    household = household || cleanValue(r['Household ID']);
  });
  return { ids: ids, who: who.join(', '), household: household };
}


function setOptOut(ss, phone, status, keyword) {

  const sheet = ensureTextingSheets(ss).optOuts;
  const rows = readRows(sheet);
  const found = rows.find(r => textablePhone(r.values.Phone) === phone);
  const fields = { Phone: phone, Status: status, Changed: new Date(), Keyword: cleanValue(keyword).slice(0, 40).replace(/^[=+\-@]/, "'$&") };
  if (found) writeRow(sheet, found.row, fields);
  else appendByHeader(sheet, fields);
  if (typeof READ_MEMO !== 'undefined' && READ_MEMO) delete READ_MEMO[sheet.getName()];
}


/* =========================================================
   TEXTS INBOX (RAM Workspace → Texts)
   One conversation per phone number, like a texting app: everything sent to
   or received from that number, oldest first.
   ========================================================= */

// Every phone number on MASTER: who it belongs to, their students, and
// whether that family agreed to texts.
function phoneDirectory(ss) {

  const agreed = householdsAgreed(ss);
  const dir = new Map();
  masterRows(ss).forEach(r => {
    const id = cleanValue(r['BRYC ID']);
    const first = cleanValue(r['Fellow First Name']);
    const student = { id: id, name: [first, cleanValue(r['Fellow Last Name'])].filter(Boolean).join(' ') || id, school: cleanValue(r.School) };
    const consent = hasTextConsent(r, agreed);
    const guardian = [r['Guardian First Name'], r['Guardian Last Name']].map(cleanValue).filter(Boolean).join(' ');
    const rel = cleanValue(r['Guardian Relationship']);
    const rel2 = cleanValue(r['Guardian 2 Relationship']);
    [[r['Student Phone'], `${first || 'Student'} (student)`, first || 'Student'],
     [r['Guardian Phone Number'], (guardian || 'Parent/guardian') + (rel ? ` (${rel.toLowerCase()})` : ''), guardian || 'Parent/guardian'],
     [r['Guardian 2 Phone'], (cleanValue(r['Guardian 2 Name']) || 'Second parent/guardian') + (rel2 ? ` (${rel2.toLowerCase()})` : ''), cleanValue(r['Guardian 2 Name']) || 'Second parent/guardian']]
      .forEach(([raw, who, name]) => {
        const phone = textablePhone(raw);
        if (!phone) return;
        const d = dir.get(phone) || { phone: phone, who: [], name: name, students: [], household: '', consent: false };
        if (!d.who.includes(who)) d.who.push(who);
        if (!d.students.some(x => x.id === id)) d.students.push(student);
        d.household = d.household || cleanValue(r['Household ID']);
        d.consent = d.consent || consent;
        dir.set(phone, d);
      });
  });
  return dir;
}


function staffNames(ss) {

  const names = {};
  readObjects(staffSheet(ss)).forEach(r => {
    const email = cleanValue(r.Email).toLowerCase(), name = cleanValue(r.Name);
    if (!email) return;
    const parts = name.split(/\s+/).filter(Boolean);
    names[email] = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : name || email;
  });
  return names;
}


// The same, plus which conversation it's in and its place in SMS_LOG (`n`), so
// the site can add new texts to a conversation without repeating any.
function inboxMessage(r, n, names) {

  return Object.assign(textMessageView(r, names), { n: n, phone: textablePhone(r.Phone) });
}


function textMessageView(r, names) {

  const staff = cleanValue(r.Staff);
  return { time: isoDate(r.Time), direction: cleanValue(r.Direction) === 'Received' ? 'Received' : 'Sent', who: cleanValue(r.Who),
    message: cleanValue(r.Message).replace(/^'(?=[=+\-@])/, ''), status: cleanValue(r.Status), error: cleanValue(r.Error),
    staff: staff === TEXTING.confirmationStaff ? 'Automatic welcome text' : names[staff.toLowerCase()] || staff, automatic: staff === TEXTING.confirmationStaff };
}


function conversationHeader(phone, entry, optedOut, fallbackWho) {

  const reason = !entry ? 'Not on MASTER' : optedOut.has(phone) ? 'Replied STOP' : !entry.consent ? 'No texting consent on file' : '';
  return { phone: phone, display: displayPhone(phone), name: entry ? entry.name : (fallbackWho || displayPhone(phone)),
    who: entry ? entry.who.join(', ') : fallbackWho || '', students: entry ? entry.students : [], canText: !reason, reason: reason };
}


// A family's last text still needs an answer, unless it was STOP/START or a
// phone reaction ("Loved “Hi Ms. Thomas…”").
function needsReply(m) {

  if (m.direction !== 'Received') return false;
  if (TEXTING.stopWords.concat(TEXTING.startWords).includes(normalizeText(m.message).replace(/[^a-z]/g, ''))) return false;
  return !/^(Loved|Liked|Disliked|Laughed at|Emphasized|Questioned|Reacted .{1,4} to) ["“]/.test(m.message);
}


function staffTexts(ss, staff) {

  const out = inboxData(ss);
  out.texting.quiet = isQuietHours();
  return out;
}


// The inbox: every conversation, newest first, everyone who can be texted (for
// starting a new conversation), and the newest texts. Also copied to Firebase
// as workspace/texts, which the site listens to for new replies. `rev` counts
// the texts logged, so the site can tell an older answer from a newer one.
function inboxData(ss) {

  const settings = textingSettings();
  const dir = phoneDirectory(ss);
  const optedOut = optedOutPhones(ss);
  const names = staffNames(ss);
  const threads = new Map();
  const logged = readObjects(ss.getSheetByName(TEXTING.logSheet));
  logged.forEach(r => {
    const phone = textablePhone(r.Phone);
    if (!phone) return;
    const t = threads.get(phone) || { count: 0, last: null };
    t.count++; t.last = r;
    threads.set(phone, t);
  });

  const conversations = [...threads.entries()].map(([phone, t]) => {
    const last = textMessageView(t.last, names);
    return Object.assign(conversationHeader(phone, dir.get(phone), optedOut, cleanValue(t.last.Who)), {
      count: t.count, lastTime: last.time, lastDirection: last.direction, preview: last.message.slice(0, 140),
      lastStaff: last.staff, needsReply: needsReply(last)
    });
  }).sort((a, b) => String(b.lastTime).localeCompare(String(a.lastTime)));

  const contacts = [...dir.values()].filter(d => d.consent && !optedOut.has(d.phone))
    .map(d => ({ phone: d.phone, display: displayPhone(d.phone), name: d.name, who: d.who.join(', '), students: d.students }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const recent = logged.map((r, n) => ({ r: r, n: n })).filter(x => textablePhone(x.r.Phone)).slice(-TEXTING.recentShown)
    .map(x => inboxMessage(x.r, x.n, names));

  return { rev: logged.length, texting: { ready: settings.ready, maxLength: TEXTING.maxLength, quietFrom: TEXTING.quietFrom, quietUntil: TEXTING.quietUntil },
    conversations: conversations, contacts: contacts, recent: recent };
}


// Sends the inbox to everyone who has the workspace open. If another text is
// logged while this one is being copied, it copies again, so the last copy
// written always has every text. A Firebase problem never stops a text.
function pushTexts(ss) {

  try {
    const log = ss.getSheetByName(TEXTING.logSheet);
    for (let i = 0; i < 3; i++) {
      const rows = log.getLastRow();
      withMemo(() => writeChanged(textsEntries(ss), true));
      if (log.getLastRow() === rows) return;
    }
  } catch (err) { console.error('Firebase sync (texts): ' + err.message); }
}


// Fewer texts are copied if they'd be too large for one Firestore document.
function textsEntries(ss) {

  try {
    const inbox = inboxData(ss);
    let json = JSON.stringify(inbox);
    while (utf8Length(json) > MIRROR.maxBytes && inbox.recent.length) {
      inbox.recent = inbox.recent.slice(Math.ceil(inbox.recent.length / 2));
      json = JSON.stringify(inbox);
    }
    return [{ path: 'workspace/texts', json: json }];
  } catch (err) {
    console.error('Firebase copy of texts: ' + err.message);
    return [];
  }
}


// One conversation: everything sent to or received from a phone number.
function staffTextThread(ss, staff, payload) {

  const phone = textablePhone(payload.phone);
  if (!phone) throw new PortalError('That is not a valid US phone number.');
  const names = staffNames(ss);
  const logged = readObjects(ss.getSheetByName(TEXTING.logSheet));
  const rows = logged.map((r, n) => ({ r: r, n: n })).filter(x => textablePhone(x.r.Phone) === phone);
  const last = rows.length ? rows[rows.length - 1].r : null;
  return {
    rev: logged.length,
    texting: { ready: textingSettings().ready, quiet: isQuietHours(), maxLength: TEXTING.maxLength, quietFrom: TEXTING.quietFrom, quietUntil: TEXTING.quietUntil },
    conversation: conversationHeader(phone, phoneDirectory(ss).get(phone), optedOutPhones(ss), last ? cleanValue(last.Who) : ''),
    messages: rows.slice(-TEXTING.threadShown).map(x => inboxMessage(x.r, x.n, names))
  };
}


// Texts one phone number from the inbox. Same rules as texting from a record:
// the number must be on MASTER with consent and must not have replied STOP.
// The site shows the text before this answers. `sendId` names that one text, so
// trying again after a lost connection can't send it twice.
function staffTextPhone(ss, staff, payload) {

  const settings = textingSettings();
  if (!settings.ready) throw new PortalError('Texting is not set up yet. A RAM administrator needs to connect Twilio (see the RAM HQ script README).');
  const message = checkMessage(payload.message);
  const phone = textablePhone(payload.phone);
  if (!phone) throw new PortalError('That is not a valid US phone number.');

  const sendId = cleanValue(payload.sendId).replace(/[^\w-]/g, '').slice(0, 60);
  const cache = CacheService.getScriptCache(), sendKey = sendId ? 'sms-send-' + sendId : '';
  const before = sendKey ? cache.get(sendKey) : null;
  if (before === 'sent') return Object.assign(staffTextThread(ss, staff, { phone: phone }), { sent: 1, failed: [] });
  if (before) throw new PortalError('This text may have already gone out. Check the conversation in a minute before trying again.');

  const entry = phoneDirectory(ss).get(phone);
  const header = conversationHeader(phone, entry, optedOutPhones(ss), '');
  if (!header.canText) throw new PortalError(`${header.name} can't be texted: ${header.reason.toLowerCase()}.`);

  const sheets = ensureTextingSheets(ss);
  checkDailyLimit(sheets, 1);
  if (sendKey) cache.put(sendKey, 'sending', 3600);
  const result = sendAndLog(ss, settings, sheets,
    { phone: phone, who: entry.who.join(', '), brycId: entry.students.map(x => x.id).join(', '), household: entry.household }, message, staff.email);
  if (sendKey) { if (result.ok) cache.put(sendKey, 'sent', 21600); else cache.remove(sendKey); }
  pushTexts(ss);
  return Object.assign(staffTextThread(ss, staff, { phone: phone }), { sent: result.ok ? 1 : 0, failed: result.ok ? [] : [result.error] });
}
