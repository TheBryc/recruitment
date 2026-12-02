// The year in session (2026-2027): Fellows read live from the Fellowship
// sheet, and seats set on the GOALS tab.
// Usage (from apps-script/test): node --test fellows.test.mjs
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {Sheet, createEnv, token} from './harness.mjs';

const FELLOWSHIP = '1i-nOeT4XPL6GUFI2mBJON4ZzPz9ytzXgDLHIDhFYK90';
let sheets, ctx, cache, books, fellows;
beforeEach(() => {
  ({sheets, ctx, cache, books} = createEnv());
  sheets.STAFF = new Sheet('STAFF', 90, ['Email', 'Name', 'Role', 'Active', 'Added']);
  sheets.STAFF.appendRow(['forrest@thebryc.org', 'Forrest Middlebrook', 'Admin', true, '']);
  sheets.STAFF.appendRow(['ana@thebryc.org', 'Ana Staff', 'Staff', true, '']);
  // Like the PY27 BRYC Fellowship sheet's Master Fellow List (only the columns used here, out of order on purpose).
  fellows = new Sheet('Master Fellow List', 1, ['Fellow First Name', 'Fellow Last Name', 'Attendance', 'Grade', 'Fellowship Status', 'Fellow Type', 'Campus']);
  [['Ava', 'One', '', '9th', 'Onboarded', 'New', 'Downtown'], ['Ben', 'Two', '', '9th', 'EOY Survey', 'Returning', 'Downtown'],
   ['Cal', 'Three', '', '9th', 'Onboarded', 'New', 'Airline'], ['Dee', 'Four', '', '12th ', 'Onboarded + Intake', 'New', 'Downtown'],
   ['Eve', 'Five', '', '12th', 'EOY Survey/Onboarding', 'Returning', 'downtown'], ['Fay', 'Six', '', '10th', 'Onboarded', 'Returning', '']]
    .forEach(r => fellows.appendRow(r));
  books[FELLOWSHIP] = {'Master Fellow List': fellows};
});

const call = body => ctx.doPost({postData: {contents: JSON.stringify(body)}}).body;
const staff = email => (staffAction, extra = {}) => call(Object.assign({staffAction, idToken: token('uid-' + email, email)}, extra));
const admin = staff('forrest@thebryc.org'), ana = staff('ana@thebryc.org');

test('Fellows now: by grade, campus, and new or returning, from the Master Fellow List', () => {
  const s = ana('load').inSession;
  assert.equal(s.year, 'PY27'); assert.equal(s.programYear, '2026-2027'); assert.equal(s.error, '');
  assert.deepEqual({...s.fellows.counts['9th'].Downtown}, {returning: 1, new: 1});
  assert.deepEqual({...s.fellows.counts['9th'].Airline}, {returning: 0, new: 1});
  assert.deepEqual({...s.fellows.counts['12th'].Downtown}, {returning: 1, new: 1}, 'a grade with a stray space, and campus capitals');
  assert.deepEqual({...s.fellows.counts['10th']['']}, {returning: 1, new: 0}, 'no campus yet');
  assert.equal(s.fellows.total, 6);
  assert.ok(s.fellows.readAt);
});

test('a dismissed Fellow drops off once the short cache runs out', () => {
  assert.equal(ana('load').inSession.fellows.total, 6);
  fellows.deleteRow(2);   // Ava is dismissed (moved off the Master Fellow List)
  assert.equal(ana('load').inSession.fellows.total, 6, 'still the read from a moment ago');
  [...cache.keys()].filter(k => k.startsWith('fellows-now:')).forEach(k => cache.delete(k));
  const s = ana('load').inSession;
  assert.equal(s.fellows.total, 5);
  assert.deepEqual({...s.fellows.counts['9th'].Downtown}, {returning: 1, new: 0});
});

test('if the Fellowship sheet can\'t be read, the workspace still loads and says why', () => {
  delete books[FELLOWSHIP];
  const out = ana('load');
  assert.equal(out.ok, true);
  assert.equal(out.inSession.fellows, null);
  assert.match(out.inSession.error, /Could not read the Fellowship sheet/);
  assert.equal(out.funnel.year, 'PY28', 'the recruitment funnel is unaffected');
});

test('Admins set seats for the year in session; returning Fellows stay live', () => {
  assert.match(ana('saveGoals', {year: 'PY27', targets: {}}).error, /Only RAM administrators/);
  const out = admin('saveGoals', {year: 'PY27', targets: {'9th': {Downtown: {capacity: 50, returning: 99}, Airline: {capacity: 50}}, '12th': {Downtown: {capacity: 120}}}});
  assert.equal(out.ok, true, out.error);
  assert.deepEqual({...out.inSession.targets['9th'].Downtown}, {capacity: 50, returning: 0}, 'returning is never saved for the year in session');
  assert.equal(out.inSession.targets['12th'].Downtown.capacity, 120);
  assert.deepEqual({...out.funnel.targets}, {}, 'the 2027-2028 goals are separate');
  const H = sheets.GOALS.rows[0];
  assert.ok(sheets.GOALS.rows.slice(1).every(r => r[H.indexOf('Recruitment Year')] === 'PY27'));
  assert.equal(sheets.GOALS.rows.find(r => r[H.indexOf('Grade')] === '9th')[H.indexOf('Downtown Returning')], '', 'not written');
  // Saving PY28 afterward keeps both years.
  admin('saveGoals', {targets: {'9th': {Downtown: {capacity: 60, returning: 20}}}});
  const both = ana('load');
  assert.equal(both.funnel.targets['9th'].Downtown.capacity, 60);
  assert.equal(both.inSession.targets['9th'].Downtown.capacity, 50);
});
