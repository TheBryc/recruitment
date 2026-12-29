/* =========================================================
   FAST COPY IN FIREBASE
   The family portal and the RAM Workspace open from a copy of what they show,
   kept in Firestore (Firebase project bryc-recruitment), so they load in a
   fraction of a second. RAM HQ is still the record: every change happens here
   first, then this file updates the copy.

   Firestore holds:
     portal/{uid}              one family's (or student's) portal, without draft answers
     workspace/data            the RAM Workspace: students, follow-ups, schools, counts
     workspace/schools         each school's contacts and touchpoints
     workspaceStudents/{id}    one student's record, application, emails, and history
     staffAccess/{email}       who may read the workspace (from the TEAM tab)
     public/schools            school names for the application's school list
   firestore.rules lets an account read only its own portal doc, and only
   the active team read the workspace. Anyone can read the school names.
   Nothing in a browser can write.

   Writing uses the script owner's Google sign-in (oauthScopes must include
   https://www.googleapis.com/auth/datastore, and the owner must be an Owner or
   Editor on the Firebase project). If that's ever not possible, a service
   account key in the FIREBASE_SERVICE_ACCOUNT script property is used instead.
   ========================================================= */

const MIRROR = {
  projectId: 'bryc-recruitment',
  maxBytes: 1000000,    // Firestore's limit is 1 MiB per document
  hashHours: 6          // unchanged documents are rewritten at most this often
};


/* ---------- what to update ---------- */

// Everything: run by the 15-minute job and the "Check Firebase connection" menu.
// Only documents whose content changed are written. Returns how many were.
function syncEverything(ss, force) {

  return withMemo(() => {
    const entries = workspaceEntries(ss, true).concat(staffAccessEntries(ss), familyEntries(ss, null));
    return writeChanged(entries, force) + removeOldStaffAccess(ss) + removeStaleCopies(entries, force);
  });
}


// After a family's change: this account and everyone in its household (the
// parent/guardian and any students who started their own application).
function syncFamily(ss, user) {

  try {
    withMemo(() => {
      const household = findHousehold(ss, user);
      const ids = household ? [household['Household ID']] : readObjects(portalSheet(ss, PORTAL.draftsSheet))
        .filter(d => cleanValue(d['Student Account UID']) === user.uid).map(d => cleanValue(d['Household ID'])).filter(Boolean);
      writeChanged(familyEntries(ss, ids, [user.uid]));
    });
  } catch (err) { console.error('Firebase sync (family): ' + err.message); }
}


// After staff or a family change MASTER: the workspace, those students'
// records, and their households' portals.
function syncAfterMasterChange(ss, brycIds) {

  try {
    withMemo(() => {
      const master = readObjects(ss.getSheetByName(CONFIG.masterSheet));
      const ids = (brycIds || []).map(cleanValue).filter(Boolean);
      const households = master.filter(r => ids.includes(cleanValue(r['BRYC ID']))).map(r => cleanValue(r['Household ID'])).filter(Boolean);
      const students = ids.map(id => ({ path: 'workspaceStudents/' + id, json: JSON.stringify(studentDetail(ss, id)) })).filter(e => e.json !== 'null');
      writeChanged(workspaceEntries(ss, false).concat(students, households.length ? familyEntries(ss, households) : []));
    });
  } catch (err) { console.error('Firebase sync (MASTER): ' + err.message); }
}


// After a school contact or touchpoint, or a STAFF tab edit.
function syncWorkspace(ss) {

  try { withMemo(() => writeChanged(workspaceEntries(ss, false).concat(staffAccessEntries(ss))) + removeOldStaffAccess(ss)); }
  catch (err) { console.error('Firebase sync (workspace): ' + err.message); }
}


// A portal load already built this account's view; save it as their copy.
function saveFamilyCopy(state, user) {

  try {
    if (!state || (!state.household && !state.application)) return;
    writeChanged([{ path: 'portal/' + user.uid, json: JSON.stringify(familyCopy(state, user)) }]);
  } catch (err) { console.error('Firebase sync (load): ' + err.message); }
}


/* ---------- the documents ---------- */

// A portal view without draft answers (those always come from RAM HQ, so a
// copy can never overwrite newer answers) and without invitations (shown only
// once RAM HQ confirms the email).
function familyCopy(state, user) {

  const copy = JSON.parse(JSON.stringify(state));
  copy.invites = [];
  copy.account = { email: user.email, verified: isVerified({ uid: user.uid, email: user.email, verified: false }, state.household) };
  (copy.students || []).forEach(s => { delete s.answers; if (s.updated) s.updated = s.updated.slice(0, 10); });
  if (copy.application) { delete copy.application.answers; if (copy.application.updated) copy.application.updated = copy.application.updated.slice(0, 10); }
  copy.partial = true;
  return copy;
}


// Every account that has a portal: parents/guardians (HOUSEHOLDS) and students
// with their own application (PORTAL_DRAFTS). Pass household IDs and/or uids
// to copy only those accounts; pass neither to copy them all.
function familyEntries(ss, householdIds, uids) {

  const all = !householdIds && !uids;
  const wanted = (householdId, uid) => all || (householdIds || []).includes(householdId) || (uids || []).includes(uid);
  const accounts = {};
  readObjects(portalSheet(ss, PORTAL.householdsSheet)).forEach(h => {
    const uid = cleanValue(h['Account UID']);
    if (uid && wanted(cleanValue(h['Household ID']), uid)) accounts[uid] = cleanValue(h['Account Email']).toLowerCase();
  });
  readObjects(portalSheet(ss, PORTAL.draftsSheet)).forEach(d => {
    const uid = cleanValue(d['Student Account UID']);
    if (uid && wanted(cleanValue(d['Household ID']), uid)) accounts[uid] = cleanValue(d['Student Account Email']).toLowerCase();
  });

  return Object.keys(accounts).map(uid => {
    const user = { uid: uid, email: accounts[uid], verified: false };
    return { path: 'portal/' + uid, json: JSON.stringify(familyCopy(portalState(ss, user), user)) };
  });
}


function workspaceEntries(ss, withStudents) {

  const data = workspaceData(ss);
  const entries = [
    { path: 'workspace/data', json: JSON.stringify(data) },
    { path: 'workspace/schools', json: JSON.stringify(schoolDetails(ss)) },
    { path: 'public/schools', json: JSON.stringify(data.schools.map(s => s.name).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))) }
  ];
  textsEntries(ss).forEach(e => entries.push(e));   // the Texts inbox (Texting.gs)
  if (withStudents) data.students.forEach(s => entries.push({ path: 'workspaceStudents/' + s.id, json: JSON.stringify(studentDetail(ss, s.id)) }));
  return entries;
}


// One document per TEAM row. The security rules read `active`.
function staffAccessEntries(ss) {

  return readObjects(staffSheet(ss)).filter(r => !isBlank(r.Email)).map(r => {
    const role = teamRole(r.Role);
    return { path: 'staffAccess/' + cleanValue(r.Email).toLowerCase(), fields: {
      email: { stringValue: cleanValue(r.Email).toLowerCase() }, name: { stringValue: cleanValue(r.Name) },
      role: { stringValue: role }, active: { booleanValue: isTrue(r.Active) && !!role && cleanValue(r.Email).toLowerCase().endsWith('@' + STAFF.domain) }
    } };
  });
}


// Someone deleted from the TEAM tab loses access in Firebase too.
function removeOldStaffAccess(ss) {

  const listed = readObjects(staffSheet(ss)).map(r => cleanValue(r.Email).toLowerCase()).filter(Boolean);
  return deleteDocs(listDocs('staffAccess').filter(path => !listed.includes(path.split('/')[1])));
}


// Once a day: copies of households, student accounts, or students that are no
// longer in RAM HQ (deleted rows, drafts cleared after July 31) are deleted.
function removeStaleCopies(entries, force) {

  const props = PropertiesService.getScriptProperties(), today = portalToday();
  if (!force && props.getProperty('FIREBASE_CLEANED_ON') === today) return 0;
  const keep = {};
  entries.forEach(e => { keep[e.path] = true; });
  const removed = deleteDocs(listDocs('portal').concat(listDocs('workspaceStudents')).filter(path => !keep[path]));
  props.setProperty('FIREBASE_CLEANED_ON', today);
  return removed;
}


// Paths of every document in a collection (names only).
function listDocs(collection) {

  const paths = [];
  let page = '';
  do {
    const res = firestoreRequest('get', `/documents/${collection}?pageSize=300&mask.fieldPaths=updated${page ? '&pageToken=' + encodeURIComponent(page) : ''}`);
    ((res && res.documents) || []).forEach(d => paths.push(collection + '/' + decodeURIComponent(d.name.split('/').pop())));
    page = (res && res.nextPageToken) || '';
  } while (page);
  return paths;
}


function deleteDocs(paths) {

  if (!paths.length) return 0;
  firestoreCommit(paths.map(path => ({ delete: docName(path) })));
  // Forget their fingerprints, so the same content is written again if it comes back.
  const known = readFingerprints();
  paths.forEach(path => { delete known[path]; });
  saveFingerprints(known);
  return paths.length;
}


/* ---------- writing ---------- */

// Writes only what changed since the last write. Fingerprints of what was
// written are kept in the script cache; every few hours they're dropped so
// everything is rewritten once, which repairs any copy that fell out of step.
function writeChanged(entries, force) {

  if (!entries.length) return 0;
  const known = force ? {} : readFingerprints();
  const changed = entries.filter(e => {
    const text = e.json || JSON.stringify(e.fields);
    if (utf8Length(text) > MIRROR.maxBytes) { console.error(`Firebase: ${e.path} is too large to copy (${utf8Length(text)} bytes).`); return false; }
    e.hash = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text)).slice(0, 16);
    return known[e.path] !== e.hash;
  });
  if (!changed.length) return 0;

  const now = new Date().toISOString();
  firestoreCommit(changed.map(e => ({ update: { name: docName(e.path),
    fields: e.fields || { json: { stringValue: e.json }, updated: { timestampValue: now } } } })));
  const after = readFingerprints();   // re-read: another request may have saved some meanwhile
  changed.forEach(e => { after[e.path] = e.hash; });
  saveFingerprints(after);
  return changed.length;
}


// Spread over a few cache entries, since one holds at most 100 KB.
const FINGERPRINT_KEYS = ['fs-hashes-0', 'fs-hashes-1', 'fs-hashes-2', 'fs-hashes-3', 'fs-hashes-4', 'fs-hashes-5', 'fs-hashes-6', 'fs-hashes-7'];

function readFingerprints() {

  const cache = CacheService.getScriptCache();
  if (!cache.get('fs-hashes-since')) return {};
  const parts = cache.getAll(FINGERPRINT_KEYS) || {};
  return FINGERPRINT_KEYS.reduce((all, key) => Object.assign(all, parts[key] ? JSON.parse(parts[key]) : {}), {});
}


function saveFingerprints(map) {

  const cache = CacheService.getScriptCache(), seconds = MIRROR.hashHours * 3600;
  const buckets = FINGERPRINT_KEYS.map(() => ({}));
  Object.keys(map).forEach(path => {
    let n = 0;
    for (let i = 0; i < path.length; i++) n = (n * 31 + path.charCodeAt(i)) % 1000003;
    buckets[n % buckets.length][path] = map[path];
  });
  const values = {};
  FINGERPRINT_KEYS.forEach((key, i) => { values[key] = JSON.stringify(buckets[i]); });
  cache.putAll(values, seconds + 600);
  if (!cache.get('fs-hashes-since')) cache.put('fs-hashes-since', new Date().toISOString(), seconds);
}


function utf8Length(text) {

  return unescape(encodeURIComponent(text)).length;
}


function firestoreCommit(writes) {

  for (let i = 0; i < writes.length; i += 400) firestoreRequest('post', '/documents:commit', { writes: writes.slice(i, i + 400) });
}


function firestoreRequest(method, path, body) {

  const url = `https://firestore.googleapis.com/v1/projects/${MIRROR.projectId}/databases/(default)${path}`;
  const res = UrlFetchApp.fetch(url, {
    method: method, contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + firestoreToken(), 'x-goog-user-project': MIRROR.projectId },
    payload: body ? JSON.stringify(body) : undefined
  });
  const code = res.getResponseCode();
  const out = res.getContentText() ? JSON.parse(res.getContentText()) : {};
  if (code >= 300) throw new Error(`Firestore ${code}: ${(out.error && out.error.message) || res.getContentText().slice(0, 300)}`);
  return out;
}


function docName(path) {

  return `projects/${MIRROR.projectId}/databases/(default)/documents/${path}`;
}


// The script owner's token, or a service account's if one is set up.
function firestoreToken() {

  const key = PropertiesService.getScriptProperties().getProperty('FIREBASE_SERVICE_ACCOUNT');
  if (!key) return ScriptApp.getOAuthToken();

  const cache = CacheService.getScriptCache();
  const cached = cache.get('fs-sa-token');
  if (cached) return cached;
  const sa = JSON.parse(key), now = Math.floor(Date.now() / 1000);
  const enc = o => Utilities.base64EncodeWebSafe(JSON.stringify(o)).replace(/=+$/, '');
  const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const jwt = unsigned + '.' + Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(unsigned, sa.private_key)).replace(/=+$/, '');
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt } });
  const out = JSON.parse(res.getContentText());
  if (!out.access_token) throw new Error('Service account sign-in failed: ' + (out.error_description || out.error || res.getResponseCode()));
  cache.put('fs-sa-token', out.access_token, 3000);
  return out.access_token;
}


/* ---------- RAM HQ menu ---------- */

function checkFirebaseConnection() {

  const ui = SpreadsheetApp.getUi();
  try {
    const written = syncEverything(SpreadsheetApp.getActiveSpreadsheet(), true);
    ui.alert('Firebase is connected', `RAM HQ copied ${written} record${written === 1 ? '' : 's'} to Firebase. The portal and the RAM Workspace will now load from it.`, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Could not reach Firebase', err.message + '\n\nCheck that:\n• Firestore is turned on in the bryc-recruitment Firebase project (Build → Firestore Database).\n'
      + '• appsscript.json lists https://www.googleapis.com/auth/datastore under oauthScopes, and you approved it.\n'
      + '• Your account is an Owner or Editor of the bryc-recruitment project.\n\nThe portal and workspace keep working without it, just slower.', ui.ButtonSet.OK);
  }
}


/* ---------- reading each tab once ---------- */

// While syncing, each tab is read once and reused, so copying every household
// costs about as much as loading one.
let READ_MEMO = null;

function withMemo(fn) {

  if (READ_MEMO) return fn();
  READ_MEMO = {};
  try { return fn(); } finally { READ_MEMO = null; }
}
