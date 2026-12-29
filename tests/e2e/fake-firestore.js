// Fake Firestore (the lite SDK's getDoc). Reads the copy that the mock RAM HQ
// (mock-exec.mjs) writes through Firebase.gs; mock-exec applies the same
// access rules as firestore.rules. window.__firestoreReads lists every read.
import {getAuth} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

const BASE = 'http://localhost:8791';
export function getFirestore(app) { return {app}; }
export function doc(db, ...parts) { return {db, path: parts.join('/')}; }
export async function getDoc(ref) {
  (window.__firestoreReads = window.__firestoreReads || []).push(ref.path);
  if (window.__firestoreOff) throw Object.assign(new Error('Failed to get document because the client is offline.'), {code: 'unavailable'});
  const u = getAuth(ref.db.app).currentUser;
  const token = u ? await u.getIdToken() : '';
  const res = await fetch(`${BASE}/firestore?path=${encodeURIComponent(ref.path)}&token=${encodeURIComponent(token)}`);
  const out = await res.json();
  if (res.status === 403) throw Object.assign(new Error('Missing or insufficient permissions.'), {code: 'permission-denied'});
  return {exists: () => out.exists, data: () => out.data};
}
// The full SDK's onSnapshot, by asking again every quarter second.
export function onSnapshot(ref, next, fail) {
  let last = null, off = false;
  (async function check() {
    if (off) return;
    try {
      const snap = await getDoc(ref), now = snap.exists() ? snap.data().json : '';
      if (!off && now !== last) { last = now; next(Object.assign(snap, {metadata: {fromCache: false}})); }
    } catch (e) { if (!off) fail(e); return; }
    setTimeout(check, 250);
  })();
  return () => { off = true; };
}
