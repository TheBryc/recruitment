// firestore.rules, run against the Firestore emulator.
// Usage (from /tests): npm test
import {test, before, after, beforeEach} from 'node:test';
import {readFileSync} from 'node:fs';
import {initializeTestEnvironment, assertSucceeds, assertFails} from '@firebase/rules-unit-testing';
import {doc, getDoc, setDoc, deleteDoc, collection, getDocs} from 'firebase/firestore';

const google = {sign_in_provider: 'google.com'}, password = {sign_in_provider: 'password'};
const ADMIN = {uid: 'g-forrest', email: 'forrest@thebryc.org', firebase: google};
const STAFF = {uid: 'g-ana', email: 'Ana@TheBRYC.org', firebase: google};       // capitals in the sign-in email
const INACTIVE = {uid: 'g-old', email: 'old@thebryc.org', firebase: google};
const UNLISTED = {uid: 'g-new', email: 'new@thebryc.org', firebase: google};
const OUTSIDER = {uid: 'g-pal', email: 'pal@gmail.com', firebase: google};
const LOOKALIKE = {uid: 'g-fake', email: 'forrest@thebryc.org.evil.com', firebase: google};
const FAMILY = {uid: 'uid-casey', email: 'casey@example.com', firebase: password};
// A family-style email/password account using a staff address.
const PASSWORD_STAFF = {uid: 'pw-forrest', email: 'forrest@thebryc.org', firebase: password};

let env;
const as = (u, verified = true) => env.authenticatedContext(u.uid, {email: u.email, email_verified: verified, firebase: u.firebase}).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const copy = data => ({json: JSON.stringify(data), updated: new Date()});

before(async () => {
  env = await initializeTestEnvironment({projectId: 'bryc-rules-test', firestore: {rules: readFileSync('../firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080}});
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    // What Firebase.gs writes.
    await setDoc(doc(db, 'staffAccess', 'forrest@thebryc.org'), {email: 'forrest@thebryc.org', name: 'Forrest', role: 'Admin', active: true});
    await setDoc(doc(db, 'staffAccess', 'ana@thebryc.org'), {email: 'ana@thebryc.org', name: 'Ana', role: 'Staff', active: true});
    await setDoc(doc(db, 'staffAccess', 'old@thebryc.org'), {email: 'old@thebryc.org', name: 'Old', role: 'Staff', active: false});
    await setDoc(doc(db, 'staffAccess', 'pal@gmail.com'), {email: 'pal@gmail.com', name: 'Pal', role: 'Admin', active: false});
    await setDoc(doc(db, 'workspace', 'data'), copy({students: []}));
    await setDoc(doc(db, 'workspace', 'schools'), copy({}));
    await setDoc(doc(db, 'workspaceStudents', 'PY28-0001'), copy({id: 'PY28-0001'}));
    await setDoc(doc(db, 'portal', 'uid-casey'), copy({household: {}}));
    await setDoc(doc(db, 'portal', 'uid-dana'), copy({household: {}}));
    await setDoc(doc(db, 'public', 'schools'), copy(['Thrive Academy']));
    await setDoc(doc(db, 'public', 'other'), copy({}));
  });
});

// ---- Families ----
test('a family reads its own portal copy', () => assertSucceeds(getDoc(doc(as(FAMILY), 'portal', 'uid-casey'))));
test('an unconfirmed family email still reads its own copy (RAM HQ shows it the same)', () =>
  assertSucceeds(getDoc(doc(as(FAMILY, false), 'portal', 'uid-casey'))));
test('a family cannot read another family\'s copy', () => assertFails(getDoc(doc(as(FAMILY), 'portal', 'uid-dana'))));
test('nobody can list portal copies, staff included', async () => {
  await assertFails(getDocs(collection(as(FAMILY), 'portal')));
  await assertFails(getDocs(collection(as(ADMIN), 'portal')));
});
test('staff cannot read a family\'s portal copy directly', () => assertFails(getDoc(doc(as(ADMIN), 'portal', 'uid-casey'))));
test('signed out: nothing', async () => {
  await assertFails(getDoc(doc(anon(), 'portal', 'uid-casey')));
  await assertFails(getDoc(doc(anon(), 'workspace', 'data')));
  await assertFails(getDoc(doc(anon(), 'staffAccess', 'forrest@thebryc.org')));
});
test('families cannot read the workspace', async () => {
  await assertFails(getDoc(doc(as(FAMILY), 'workspace', 'data')));
  await assertFails(getDoc(doc(as(FAMILY), 'workspaceStudents', 'PY28-0001')));
});

// ---- Staff ----
test('active staff read the workspace, schools, and students', async () => {
  for (const u of [ADMIN, STAFF]) {
    await assertSucceeds(getDoc(doc(as(u), 'workspace', 'data')));
    await assertSucceeds(getDoc(doc(as(u), 'workspace', 'schools')));
    await assertSucceeds(getDoc(doc(as(u), 'workspaceStudents', 'PY28-0001')));
  }
});
test('staff can check their own access, not anyone else\'s', async () => {
  await assertSucceeds(getDoc(doc(as(ADMIN), 'staffAccess', 'forrest@thebryc.org')));
  await assertSucceeds(getDoc(doc(as(STAFF), 'staffAccess', 'ana@thebryc.org')));
  await assertSucceeds(getDoc(doc(as(UNLISTED), 'staffAccess', 'new@thebryc.org')), 'a missing doc reads as "not approved"');
  await assertFails(getDoc(doc(as(ADMIN), 'staffAccess', 'ana@thebryc.org')));
  await assertFails(getDocs(collection(as(ADMIN), 'staffAccess')));
});
test('inactive or unlisted @thebryc.org accounts cannot read the workspace', async () => {
  for (const u of [INACTIVE, UNLISTED]) {
    await assertFails(getDoc(doc(as(u), 'workspace', 'data')));
    await assertFails(getDoc(doc(as(u), 'workspaceStudents', 'PY28-0001')));
  }
});
test('an unconfirmed email, another domain, or a look-alike domain gets nothing', async () => {
  await assertFails(getDoc(doc(as(ADMIN, false), 'workspace', 'data')));
  await assertFails(getDoc(doc(as(OUTSIDER), 'workspace', 'data')));
  await assertFails(getDoc(doc(as(OUTSIDER), 'staffAccess', 'pal@gmail.com')));
  await assertFails(getDoc(doc(as(LOOKALIKE), 'workspace', 'data')));
});
test('a password account using a staff email (even confirmed) is not staff', async () => {
  await assertFails(getDoc(doc(as(PASSWORD_STAFF), 'workspace', 'data')));
  await assertFails(getDoc(doc(as(PASSWORD_STAFF), 'staffAccess', 'forrest@thebryc.org')));
});

// ---- Writes ----
test('no browser can write, change, or delete anything', async () => {
  await assertFails(setDoc(doc(as(FAMILY), 'portal', 'uid-casey'), copy({household: {hacked: true}})));
  await assertFails(deleteDoc(doc(as(FAMILY), 'portal', 'uid-casey')));
  await assertFails(setDoc(doc(as(ADMIN), 'workspace', 'data'), copy({})));
  await assertFails(setDoc(doc(as(ADMIN), 'workspaceStudents', 'PY28-0001'), copy({})));
  await assertFails(setDoc(doc(as(UNLISTED), 'staffAccess', 'new@thebryc.org'), {active: true}));
  await assertFails(setDoc(doc(as(ADMIN), 'staffAccess', 'forrest@thebryc.org'), {active: true, role: 'Admin'}));
  await assertFails(setDoc(doc(as(FAMILY), 'anything', 'else'), {x: 1}));
});
test('anyone can read the school names, and nothing else under public', async () => {
  await assertSucceeds(getDoc(doc(anon(), 'public', 'schools')));
  await assertSucceeds(getDoc(doc(as(FAMILY), 'public', 'schools')));
  await assertFails(getDoc(doc(anon(), 'public', 'other')));
  await assertFails(getDocs(collection(anon(), 'public')));
  await assertFails(setDoc(doc(as(ADMIN), 'public', 'schools'), copy(['Fake School'])));
});
test('other collections are closed', async () => {
  await assertFails(getDoc(doc(as(ADMIN), 'ramSandbox', 'g-forrest')));
  await assertFails(getDoc(doc(as(FAMILY), 'households', 'HH-0001')));
});
