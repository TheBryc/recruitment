// Browser test for the RAM Workspace (staff side). See tests/e2e/README.md.
// Restart mock-exec.mjs first: it seeds two staff accounts and empty school tabs.
const {chromium} = require('playwright');
const fs = require('fs');
const D = __dirname, BASE = process.env.BASE || 'http://localhost:8766/', EXEC = 'http://localhost:8791/exec';
const admin = async a => (await fetch('http://localhost:8791/admin', {method: 'POST', body: JSON.stringify(a || {})})).json();
const fakes = {'firebase-app.js': 'fake-app.js', 'firebase-auth.js': 'fake-auth.js', 'firebase-firestore.js': 'fake-firestore.js', 'firebase-firestore-lite.js': 'fake-firestore.js'};
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const SHOTS = process.env.SHOTS || D;
const tok = (uid, email) => Buffer.from(JSON.stringify({uid, email, verified: true})).toString('base64');
const family = async (action, extra) => (await fetch(EXEC, {method: 'POST', body: JSON.stringify(Object.assign({action, idToken: tok('uid-casey', 'casey@example.com')}, extra))})).json();

(async () => {
  // A family applies, and the background job puts Jordan in MASTER.
  await family('saveHousehold', {fields: {'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt', 'Guardian Phone': '2255550123',
    'Guardian Email': 'casey@example.com', 'Street Address': '123 Main St', 'City': 'Baton Rouge', 'State': 'LA', 'ZIP Code': '70802'}});
  const {studentKey} = await family('saveDraft', {answers: {studentFirst: 'Jordan'}, fields: {'Student First Name': 'Jordan', 'Student Last Name': 'Sample'}});
  const sub = await family('submitApplication', {studentKey, fields: {'Program Year': '2027-2028', 'Student First Name': 'Jordan', 'Student Last Name': 'Sample',
    'Current Grade': '8th grade', 'Grade in Program Year': '9th grade', 'School': 'Thrive Academy', 'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample',
    'Guardian Relationship': 'Aunt', 'Guardian Phone': '2255550123', 'Guardian Email': 'casey@example.com', 'Student Signature': 'Jordan Sample',
    'Guardian Signature': 'Casey Sample', 'Short Response #1': 'I joined the debate team even though I was nervous. <b>bold?</b>'}});
  ok(sub.ok, 'test application submitted: ' + (sub.error || ''));
  await admin({op: 'process'});

  const browser = await chromium.launch();
  const ctx = await browser.newContext({viewport: {width: 1280, height: 900}});
  await ctx.route(/gstatic\.com\/firebasejs\/.*\/(firebase-[a-z-]+\.js)/, r => { const f = r.request().url().match(/(firebase-[a-z-]+\.js)/)[1];
    r.fulfill({contentType: 'text/javascript', headers: {'Access-Control-Allow-Origin': '*'}, body: fs.readFileSync(D + '/' + fakes[f])}); });
  await ctx.route(/portal-config\.js/, r => r.fulfill({contentType: 'text/javascript', body: `window.BRYC_PORTAL={submitUrl:'${EXEC}'};`}));
  await ctx.route(/typekit|use\.typekit|googletagmanager|thebryc\.org\//, r => r.abort());
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  const signIn = async email => {
    await page.evaluate(e => { window.__fakeGoogleEmail = e; }, email);
    await page.click('#auth-login');
    await page.waitForFunction(() => !document.querySelector('#staff-protected').hidden || /denied|approved|BRYC/.test(document.querySelector('#login-security-status').textContent), null, {timeout: 8000}).catch(() => {});
    await page.waitForTimeout(300);
  };
  const signOut = async () => { await page.click(await page.isVisible('#auth-logout') ? '#auth-logout' : '#login-logout'); await page.waitForTimeout(300); };

  // 1. Who gets in.
  await page.goto(BASE + '#staff'); await page.waitForTimeout(800);
  ok(await page.isVisible('#staff-login-screen') && !(await page.isVisible('#staff-protected')), 'signed out: sign-in screen only');
  await signIn('someone@gmail.com');
  ok((await page.textContent('#login-security-status')).includes('@thebryc.org'), 'a non-BRYC account is turned away');
  await signOut();
  await signIn('new@thebryc.org');
  ok((await page.textContent('#login-security-status')).includes('STAFF tab'), 'a BRYC account not on the STAFF tab is turned away: ' + await page.textContent('#login-security-status'));
  ok(!(await page.isVisible('#staff-protected')), 'and sees no records');
  await signOut();

  // 2. Staff: overview, students, an application, and updates.
  await signIn('ana@thebryc.org');
  ok(await page.isVisible('#staff-protected'), 'approved staff get in');
  ok((await page.textContent('#auth-status')).includes('Ana Staff · Staff'), 'shows who is signed in');
  const metric = async name => page.evaluate(n => [...document.querySelectorAll('.workspace-metric')].find(m => m.querySelector('span').textContent === n)?.querySelector('strong').textContent, name);
  ok(await metric('Applications') === '1' && await metric('Awaiting a decision') === '1', 'overview counts from RAM HQ');
  ok((await page.textContent('#workspace-priority-list')).includes('Review Application'), 'priorities show the next action');
  await page.screenshot({path: `${SHOTS}/w1-overview.png`, fullPage: true});
  await page.click('[data-staff-tab=students]');
  ok((await page.textContent('#students-body')).includes('Jordan Sample'), 'students table lists Jordan');
  await page.fill('#student-search', 'zzz'); ok((await page.textContent('#students-body')).includes('No students match'), 'search filters'); await page.fill('#student-search', '');
  await page.click('[data-staff-tab=applications]');
  await page.click('#applications-body [data-open-student]');
  await page.waitForSelector('#ws-student-form', {timeout: 8000});
  ok((await page.textContent('#workspace-detail-content')).includes('I joined the debate team'), 'the application answers show');
  ok(await page.evaluate(() => !document.querySelector('#workspace-detail-content b')), 'family text is shown as text, never as page code');
  ok(!(await page.$('#ws-decision')), 'staff (not Admin) see no decision controls');
  await page.selectOption('#ws-app-status', 'Under review');
  await page.fill('#ws-notes', 'Called Casey 12/1.');
  await page.click('#ws-save');
  await page.waitForFunction(() => document.querySelector('#ws-student-msg')?.textContent === 'Saved.', null, {timeout: 8000}).catch(() => {});
  ok(await page.textContent('#ws-student-msg') === 'Saved.', 'status and notes saved');
  ok(/Application Status: .+ → Under review/.test(await page.textContent('#workspace-detail-content')), 'the change shows in history');
  await page.screenshot({path: `${SHOTS}/w2-student.png`, fullPage: false});
  let s = await admin(); let M = s.sheets.MASTER; ok(M[1][M[0].indexOf('Application Status')] === 'Under review' && M[1][M[0].indexOf('RAM Notes')] === 'Called Casey 12/1.', 'MASTER updated');
  ok(s.sheets.STAFF_LOG && s.sheets.STAFF_LOG.length === 3, 'two changes logged in STAFF_LOG');
  await page.click('#workspace-detail-close');

  // 3. Schools: add a contact, log a visit with a follow-up, and mark it done.
  await page.click('[data-staff-tab=schools]');
  await page.fill('#schools-search', 'Thrive');
  await page.click('#schools-body [data-open-school]');
  await page.waitForSelector('#ws-contact-form', {state: 'attached', timeout: 8000});
  await page.click('.ws-add summary');
  await page.fill('#ws-contact-form [name="First Name"]', 'Pat'); await page.fill('#ws-contact-form [name="Last Name"]', 'Lee');
  await page.selectOption('#ws-contact-form [name=Title]', 'School Counselor'); await page.fill('#ws-contact-form [name=Email]', 'pat@thrive.org');
  await page.check('#ws-contact-form [name="Primary Contact"]');
  await page.click('#ws-contact-form [type=submit]');
  await page.waitForFunction(() => document.querySelector('.ws-contacts')?.textContent.includes('Pat Lee'), null, {timeout: 8000}).catch(() => {});
  ok((await page.textContent('.ws-contacts')).includes('Pat Lee'), 'contact added');
  const touch = '#ws-touch-form';
  if (!(await page.isVisible(touch))) await page.click(`${touch} >> xpath=ancestor::details/summary`);
  await page.selectOption(`${touch} [name=Type]`, 'School Visit'); await page.fill(`${touch} [name=Contact]`, 'Pat Lee');
  await page.fill(`${touch} [name=Summary]`, 'Lunch table visit, 14 interest cards.'); await page.fill(`${touch} [name="Next Step"]`, 'Send flyers');
  await page.fill(`${touch} [name="Follow-up Date"]`, '2026-12-08');
  await page.click(`${touch} [type=submit]`);
  await page.waitForFunction(() => document.querySelector('#workspace-detail-content')?.textContent.includes('14 interest cards'), null, {timeout: 8000}).catch(() => {});
  ok((await page.textContent('#workspace-detail-content')).includes('School Visit with Pat Lee'), 'touchpoint logged');
  await page.screenshot({path: `${SHOTS}/w3-school.png`, fullPage: false});
  await page.click('#workspace-detail-close');
  await page.waitForTimeout(1500); // the quiet refresh after saving
  await page.click('[data-staff-tab=followups]');
  ok((await page.textContent('#workspace-tasks')).includes('Send flyers'), 'the school follow-up shows in Follow-ups');
  await page.click('[data-done-school]');
  await page.waitForFunction(() => !document.querySelector('#workspace-tasks').textContent.includes('Send flyers'), null, {timeout: 8000}).catch(() => {});
  ok(!(await page.textContent('#workspace-tasks')).includes('Send flyers'), 'marked done');
  s = await admin(); ok(s.sheets.SCHOOL_CONTACTS[1][1] === 'Thrive Academy' && s.sheets.SCHOOL_TOUCHPOINTS[1][2] === 'Thrive Academy', 'contact and touchpoint written to RAM HQ');
  await signOut();

  // 4. Admin: set and release a decision; the family is emailed.
  await signIn('forrest@thebryc.org');
  await page.click('[data-staff-tab=applications]');
  await page.click('#applications-body [data-open-student]');
  await page.waitForSelector('#ws-decision', {timeout: 8000});
  await page.selectOption('#ws-decision', 'Admitted'); await page.check('#ws-released');
  const before = (await admin()).mails.length;
  await page.click('#ws-save');
  await page.waitForFunction(() => document.querySelector('#ws-student-msg')?.textContent === 'Saved.', null, {timeout: 8000}).catch(() => {});
  ok(await page.textContent('#ws-student-msg') === 'Saved.', 'Admin decision saved');
  s = await admin(); M = s.sheets.MASTER;
  ok(M[1][M[0].indexOf('Decision')] === 'Admitted' && M[1][M[0].indexOf('Current RAM Status')] === 'Admitted' && !!M[1][M[0].indexOf('Decision Date')], 'decision, status, and date in MASTER');
  ok(s.mails.slice(before).some(m => /decision/i.test(m.subject)), 'the family is emailed that a decision is ready');
  await page.click('#workspace-detail-close');

  // 5. Phone layout.
  await page.setViewportSize({width: 390, height: 844}); await page.click('[data-staff-tab=overview]'); await page.waitForTimeout(300);
  ok(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)), 'phone: no sideways scroll');
  await page.screenshot({path: `${SHOTS}/w4-phone.png`, fullPage: false});

  const real = errors.filter(e => !/ERR_FAILED|404|firebase-firestore/.test(e));
  ok(!real.length, 'no page errors: ' + real.join(' | '));
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})();
