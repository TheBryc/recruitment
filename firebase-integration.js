// RAM Workspace sign-in. Staff sign in with their @thebryc.org Google account
// (Firebase Auth, the default app; families use a separate 'family' app). RAM HQ
// then checks the sign-in with Google and the STAFF tab on every request
// (apps-script/Staff.gs), so nothing loads for an account that isn't approved.
//
// To open instantly, the workspace first shows the copy RAM HQ keeps in
// Firebase (apps-script/Firebase.gs; firestore.rules lets only active STAFF read
// it), then refreshes from RAM HQ in the background.
import { firebaseConfig } from './firebase-config.js';

const SUBMIT_URL = (window.BRYC_PORTAL || {}).submitUrl || '';
const loginScreen = document.getElementById('staff-login-screen');
const workspace = document.getElementById('staff-protected');
const status = document.getElementById('login-security-status');
const staffStatus = document.getElementById('auth-status');
const loginButton = document.getElementById('auth-login');
const logoutButtons = [document.getElementById('auth-logout'), document.getElementById('login-logout')];
let currentAuth = null, signOutFn = null, lastCheck = 0, F = null, db = null, fbApp = null;

function message(text, kind = '') { status.textContent = text; status.className = kind; }
// forget: also clear what this computer keeps for the next visit (signed out).
function lock(text, kind = '', forget = false) {
  window.BRYCWorkspace?.reset(forget);
  workspace.hidden = true; loginScreen.hidden = false;
  message(text, kind);
}
function unlock(me) {
  workspace.hidden = false; loginScreen.hidden = true;
  staffStatus.textContent = `${me.name} · ${me.role} · ${me.email}`;
}

// A document from the Firebase copy: {data, updated}, or null if it isn't
// there, can't be read, or takes too long (then RAM HQ answers instead).
async function readCopy(path) {
  if (!db) return null;
  try {
    const snap = await Promise.race([F.getDoc(F.doc(db, path)), new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 4000))]);
    if (!snap.exists()) return null;
    const d = snap.data(), when = d.updated;
    return {data: typeof d.json === 'string' ? JSON.parse(d.json) : d,
      updated: typeof when?.toDate === 'function' ? when.toDate() : when ? new Date(when) : null};
  } catch (e) { console.warn('RAM Workspace: Firebase copy unavailable for ' + path, e?.code || e?.message || e); return null; }
}

// Follows one document of the copy and passes along every change as it happens
// (new texts). Reading once uses Firebase's small library; following needs the
// full one, so it loads only now. onStop runs if it can't follow (the workspace
// then checks RAM HQ on a timer instead). Returns a function that stops it.
function watchCopy(path, onData, onStop) {
  let off = null, stopped = false;
  const fail = e => { if (stopped) return; stopped = true; console.warn('RAM Workspace: live updates unavailable for ' + path, e?.code || e?.message || e); onStop(); };
  import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js').then(S => {
    if (stopped) return;
    off = S.onSnapshot(S.doc(S.getFirestore(fbApp), path), snap => {
      if (stopped || snap.metadata?.fromCache || !snap.exists()) return;
      let next; try { next = JSON.parse(snap.data().json); } catch (e) { return; }
      onData(next);
    }, fail);
  }).catch(fail);
  return () => { stopped = true; if (off) off(); };
}

// Approved staff see the copy right away. Anyone else waits for RAM HQ, which
// gives the real answer (and the reason, if they're not approved).
async function openFromCopy(user) {
  const access = await readCopy('staffAccess/' + user.email.toLowerCase());
  if (!access?.data.active) return null;
  const copy = await readCopy('workspace/data');
  if (!copy) return null;
  const me = {email: access.data.email, name: access.data.name, role: access.data.role};
  return Object.assign({me}, copy.data, {copiedAt: copy.updated});
}
logoutButtons.forEach(button => button?.addEventListener('click', async () => {
  if (currentAuth && signOutFn) await signOutFn(currentAuth);
  lock('Signed out. Sign in with your BRYC Google account.', '', true);
}));

// One request to RAM HQ, with a fresh sign-in token.
async function staffApi(action, payload = {}) {
  const user = currentAuth?.currentUser;
  if (!user) throw new Error('Please sign in again.');
  const idToken = await user.getIdToken();
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 45000);
  let out;
  try {
    const res = await fetch(SUBMIT_URL, {method: 'POST', body: JSON.stringify(Object.assign({staffAction: action, idToken}, payload)), signal: stop.signal});
    out = JSON.parse(await res.text());
  } catch (e) {
    throw new Error(e?.name === 'AbortError' ? 'RAM HQ is taking too long to respond. Please try again.' : "We couldn't reach RAM HQ. Check your connection and try again.");
  } finally { clearTimeout(timer); }
  if (!out.ok) throw new Error(out.error || 'Something went wrong. Please try again.');
  return out;
}

const validConfig = ['apiKey', 'authDomain', 'projectId', 'appId'].every(k => typeof firebaseConfig[k] === 'string' && firebaseConfig[k].trim());
if (!validConfig) {
  lock('SETUP NEEDED: Add the public Firebase web app configuration to firebase-config.js. Sign-in is disabled until then.');
} else if (!SUBMIT_URL) {
  lock('SETUP NEEDED: Add the RAM HQ web app URL to portal-config.js (submitUrl). The workspace reads RAM HQ through it.');
} else {
  try {
    const [{initializeApp, getApps, getApp}, authSdk, firestoreSdk] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-lite.js').catch(() => null)
    ]);
    const app = getApps().some(a => a.name === '[DEFAULT]') ? getApp() : initializeApp(firebaseConfig);
    fbApp = app;
    const auth = authSdk.getAuth(app);
    if (firestoreSdk) { F = firestoreSdk; db = F.getFirestore(app); }
    currentAuth = auth; signOutFn = authSdk.signOut;
    const provider = new authSdk.GoogleAuthProvider();
    provider.setCustomParameters({prompt: 'select_account', hd: 'thebryc.org'});
    loginButton.disabled = false;
    loginButton.addEventListener('click', async () => {
      loginButton.disabled = true;
      message('Opening Google sign-in…');
      try { await authSdk.signInWithPopup(auth, provider); }
      catch (e) { message(`Google sign-in could not complete (${e.code || 'error'}). If a pop-up was blocked, allow pop-ups for this site and try again.`, 'error'); }
      finally { loginButton.disabled = false; }
    });
    authSdk.onAuthStateChanged(auth, async user => {
      const attempt = ++lastCheck;
      if (!user) { loginButton.hidden = false; logoutButtons[1].hidden = true; lock('Sign in with your BRYC Google account.', '', true); return; }
      loginButton.hidden = true; logoutButtons[1].hidden = false;
      if (!user.emailVerified || !user.email?.toLowerCase().endsWith('@thebryc.org')) {
        lock('Access denied: please sign in with your BRYC (@thebryc.org) Google account.', 'error', true);
        return;
      }
      lock('Signed in. Loading RAM HQ…');
      const fresh = staffApi('load');
      fresh.catch(() => {});   // handled below
      // Whichever answers first; the copy is skipped if RAM HQ is already back.
      const copy = await Promise.race([openFromCopy(user), fresh.then(() => null, () => null)]);
      if (attempt !== lastCheck) return;
      if (copy) {
        unlock(copy.me);
        window.BRYCWorkspace?.load(copy, staffApi, {copy: true, readCopy, watchCopy});
      }
      try {
        const data = await fresh;
        if (attempt !== lastCheck) return;
        unlock(data.me);
        window.BRYCWorkspace?.load(data, staffApi, {readCopy, watchCopy});
      } catch (err) {
        if (attempt !== lastCheck) return;
        // Not approved (or no longer): RAM HQ has the final say.
        if (!copy || /approved|@thebryc\.org|sign in again/i.test(err.message)) { lock(err.message, 'error'); return; }
        window.BRYCWorkspace?.feedback(`Showing the copy from ${copy.copiedAt ? copy.copiedAt.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'}) : 'Firebase'}. ${err.message}`, true);
      }
    });
  } catch (e) { lock('Google sign-in could not load. Check your connection and refresh the page.', 'error'); }
}
