/* =========================================================
   BRYC TEXTING (Twilio)
   The team texts a student's household from the RAM Workspace: the student
   and each parent/guardian, one text each, never a group thread. Replies come
   back from Twilio to this web app and show on the student's record.

   Only numbers given on the Get more info form or the application can be
   texted (both say that giving a number means agreeing to texts), never
   numbers from a referral, and never after that number replies STOP.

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
  // Carrier opt-out and opt-in words. Twilio also blocks texts to anyone who
  // replied STOP; these keep RAM HQ in step with it.
  stopWords: ['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'revoke', 'optout'],
  startWords: ['start', 'unstop', 'yes']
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
// Twilio (Messaging Service → Integration → Send a webhook).
function setupTexting() {

  const props = PropertiesService.getScriptProperties();
  let key = cleanValue(props.getProperty('TWILIO_WEBHOOK_KEY'));
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('TWILIO_WEBHOOK_KEY', key);
  }
  ensureTextingSheets(SpreadsheetApp.getActiveSpreadsheet());
  const settings = textingSettings();
  const url = ScriptApp.getService().getUrl() + '?twilio=' + key;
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
  const byPhone = new Map();
  const add = (raw, who, record) => {
    const phone = textablePhone(raw);
    if (!cleanValue(raw) || normalizeText(raw) === 'none') return;
    const key = phone || 'invalid:' + cleanValue(raw);
    const consent = normalizeText(record['Text Consent']) === 'yes';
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
  const messages = readObjects(ss.getSheetByName(TEXTING.logSheet))
    .filter(r => phones.has(textablePhone(r.Phone)) || cleanValue(r['BRYC ID']).split(', ').includes(id) || (household && cleanValue(r['Household ID']) === household))
    .slice(-TEXTING.shown)
    .map(r => ({ time: isoDate(r.Time), direction: cleanValue(r.Direction), who: cleanValue(r.Who), phone: displayPhone(textablePhone(r.Phone)),
      message: cleanValue(r.Message), status: cleanValue(r.Status), staff: cleanValue(r.Staff), error: cleanValue(r.Error) }));

  return { ready: settings.ready, quiet: isQuietHours(), maxLength: TEXTING.maxLength, recipients: recipients, messages: messages };
}


/* =========================================================
   SENDING (RAM Workspace → Twilio)
   ========================================================= */

// payload: { brycId, to: ['2255550123', ...], message }
function staffSendText(ss, staff, payload) {

  const settings = textingSettings();
  if (!settings.ready) throw new PortalError('Texting is not set up yet. A RAM administrator needs to connect Twilio (see the RAM HQ script README).');

  const message = cleanValue(payload.message);
  if (!message) throw new PortalError('Please write a message.');
  if (message.length > TEXTING.maxLength) throw new PortalError(`Please keep texts under ${TEXTING.maxLength} characters.`);
  if (isQuietHours()) throw new PortalError('Texts can only go out between 8 am and 8 pm Central time.');

  const record = findMasterRecord(ss, cleanValue(payload.brycId));
  if (!record) throw new PortalError('We could not find that Fellow or prospective student.');

  const recipients = householdRecipients(ss, record.values);
  const wanted = [...new Set((Array.isArray(payload.to) ? payload.to : []).map(textablePhone).filter(Boolean))];
  const chosen = recipients.filter(r => r.phone && wanted.includes(r.phone));
  if (!chosen.length) throw new PortalError('Choose at least one person to text.');
  const blocked = chosen.filter(r => !r.canText);
  if (blocked.length) throw new PortalError(`${blocked.map(r => r.who).join(', ')} can't be texted: ${blocked[0].reason.toLowerCase()}.`);

  const sheets = ensureTextingSheets(ss);
  const today = Utilities.formatDate(textingNow(), PORTAL.timeZone, 'yyyy-MM-dd');
  const sentToday = readObjects(sheets.log).filter(r => cleanValue(r.Direction) === 'Sent' && r.Time
    && Utilities.formatDate(new Date(r.Time), PORTAL.timeZone, 'yyyy-MM-dd') === today).length;
  if (sentToday + chosen.length > TEXTING.maxPerDay) throw new PortalError(`RAM HQ sends at most ${TEXTING.maxPerDay} texts a day. Please try again tomorrow.`);

  const household = cleanValue(record.values['Household ID']);
  const results = chosen.map(r => {
    const res = twilioFetch(settings, 'Messages.json', { To: '+1' + r.phone, MessagingServiceSid: settings.service, Body: message });
    const ok = res.code >= 200 && res.code < 300;
    const error = ok ? '' : twilioError(res.body);
    // Twilio refuses numbers that replied STOP (21610): remember that here too.
    if (!ok && res.body && Number(res.body.code) === 21610) setOptOut(ss, r.phone, 'Opted out', 'STOP (from Twilio)');
    appendByHeader(sheets.log, { Time: new Date(), Direction: 'Sent', 'BRYC ID': r.brycId || record.values['BRYC ID'], 'Household ID': household,
      Who: r.who, Phone: r.phone, Message: message, Status: ok ? cleanValue(res.body.status) || 'queued' : 'Failed',
      'Twilio SID': ok ? cleanValue(res.body.sid) : '', Staff: staff.email, Error: error });
    return { who: r.who, ok: ok, error: error };
  });

  const failed = results.filter(r => !r.ok);
  return {
    sent: results.length - failed.length,
    failed: failed.map(f => `${f.who}: ${f.error}`),
    student: studentDetail(ss, cleanValue(record.values['BRYC ID']))
  };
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
