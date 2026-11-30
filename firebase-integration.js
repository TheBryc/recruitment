// RAM Workspace sign-in. Staff sign in with their @thebryc.org Google account
// (Firebase Auth, the default app; families use a separate 'family' app). RAM HQ
// then checks the sign-in with Google and the STAFF tab on every request
// (apps-script/Staff.gs), so nothing loads for an account that isn't approved.
import { firebaseConfig } from './firebase-config.js';

const SUBMIT_URL = (window.BRYC_PORTAL || {}).submitUrl || '';
const loginScreen = document.getElementById('staff-login-screen');
const workspace = document.getElementById('staff-protected');
const status = document.getElementById('login-security-status');
const staffStatus = document.getElementById('auth-status');
const loginButton = document.getElementById('auth-login');
const logoutButtons = [document.getElementById('auth-logout'), document.getElementById('login-logout')];
let currentAuth = null, signOutFn = null, lastCheck = 0;

function message(text, kind = '') { status.textContent = text; status.className = kind; }
function lock(text, kind = '') {
  window.BRYCWorkspace?.reset();
  workspace.hidden = true; loginScreen.hidden = false;
  message(text, kind);
}
function unlock(me) {
  workspace.hidden = false; loginScreen.hidden = true;
  staffStatus.textContent = `${me.name} · ${me.role} · ${me.email}`;
}
logoutButtons.forEach(button => button?.addEventListener('click', async () => {
  if (currentAuth && signOutFn) await signOutFn(currentAuth);
  lock('Signed out. Sign in with your BRYC Google account.');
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
    const [{initializeApp, getApps, getApp}, authSdk] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js')
    ]);
    const app = getApps().some(a => a.name === '[DEFAULT]') ? getApp() : initializeApp(firebaseConfig);
    const auth = authSdk.getAuth(app);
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
      if (!user) { loginButton.hidden = false; logoutButtons[1].hidden = true; lock('Sign in with your BRYC Google account.'); return; }
      loginButton.hidden = true; logoutButtons[1].hidden = false;
      if (!user.emailVerified || !user.email?.toLowerCase().endsWith('@thebryc.org')) {
        lock('Access denied: please sign in with your BRYC (@thebryc.org) Google account.', 'error');
        return;
      }
      lock('Signed in. Loading RAM HQ…');
      try {
        const data = await staffApi('load');
        if (attempt !== lastCheck) return;
        unlock(data.me);
        window.BRYCWorkspace?.load(data, staffApi);
      } catch (err) {
        if (attempt !== lastCheck) return;
        lock(err.message, 'error');
      }
    });
  } catch (e) { lock('Google sign-in could not load. Check your connection and refresh the page.', 'error'); }
}
