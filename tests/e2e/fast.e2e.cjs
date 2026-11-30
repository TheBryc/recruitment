// Browser test for opening from the Firebase copy. RAM HQ (mock-exec.mjs) is
// made slow, like an Apps Script cold start, and the test checks that families
// and staff see their portal or workspace before RAM HQ answers, that drafts
// still open with every saved answer, and that everything still works with no
// copy at all. See tests/e2e/README.md. Restart mock-exec.mjs first.
const {chromium} = require('playwright');
const fs = require('fs');
const D = __dirname, BASE = process.env.BASE || 'http://localhost:8766/', EXEC = 'http://localhost:8791/exec';
const admin = async a => (await fetch('http://localhost:8791/admin', {method: 'POST', body: JSON.stringify(a || {})})).json();
const fakes = {'firebase-app.js': 'fake-app.js', 'firebase-auth.js': 'fake-auth.js', 'firebase-firestore.js': 'fake-firestore.js', 'firebase-firestore-lite.js': 'fake-firestore.js'};
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const SHOTS = process.env.SHOTS || D, SLOW = 3000;
const tok = (uid, email) => Buffer.from(JSON.stringify({uid, email, verified: true})).toString('base64');
const as = (uid, email) => async (action, extra) => (await fetch(EXEC, {method: 'POST', body: JSON.stringify(Object.assign({action, idToken: tok(uid, email)}, extra))})).json();
const casey = as('uid-casey', 'casey@example.com'), dana = as('uid-dana', 'dana@example.com');
const household = (first, email) => ({fields: {'Guardian First Name': first, 'Guardian Last Name': 'Sample', 'Guardian Relationship': 'Aunt', 'Guardian Phone': '2255550123',
  'Guardian Email': email, 'Street Address': '123 Main St', 'City': 'Baton Rouge', 'State': 'LA', 'ZIP Code': '70802'}});
const accounts = {
  'casey@example.com': {uid: 'uid-casey', email: 'casey@example.com', password: 'password1', verified: true},
  'dana@example.com': {uid: 'uid-dana', email: 'dana@example.com', password: 'password1', verified: true},
  'newfamily@example.com': {uid: 'uid-newfamily', email: 'newfamily@example.com', password: 'password1', verified: true}
};

(async () => {
  // Casey: one submitted application and one draft with saved answers. Dana: another family.
  await casey('saveHousehold', household('Casey', 'casey@example.com'));
  const first = await casey('saveDraft', {answers: {studentFirst: 'Jordan'}, fields: {'Student First Name': 'Jordan', 'Student Last Name': 'Sample'}});
  await casey('submitApplication', {studentKey: first.studentKey, fields: {'Program Year': '2027-2028', 'Student First Name': 'Jordan', 'Student Last Name': 'Sample',
    'Current Grade': '8th grade', 'Grade in Program Year': '9th grade', 'School': 'Thrive Academy', 'Guardian First Name': 'Casey', 'Guardian Last Name': 'Sample',
    'Guardian Relationship': 'Aunt', 'Guardian Phone': '2255550123', 'Guardian Email': 'casey@example.com', 'Student Signature': 'Jordan Sample', 'Guardian Signature': 'Casey Sample'}});
  await casey('saveDraft', {answers: {studentFirst: 'Avery', studentLast: 'Sample', comfort: 'I started a book club at school.'}, fields: {'Student First Name': 'Avery', 'Student Last Name': 'Sample'}});
  await dana('saveHousehold', household('Dana', 'dana@example.com'));
  await admin({op: 'process'});
  const docs = (await admin({op: 'firestore'})).docs;
  ok(docs.includes('portal/uid-casey') && docs.includes('workspace/data') && docs.some(d => d.startsWith('workspaceStudents/')) && docs.includes('staffAccess/ana@thebryc.org'),
    'RAM HQ wrote the copy: ' + docs.join(', '));
  await admin({op: 'delay', value: SLOW});

  const browser = await chromium.launch();
  const context = async () => {
    const ctx = await browser.newContext({viewport: {width: 1280, height: 900}});
    await ctx.route(/gstatic\.com\/firebasejs\/.*\/(firebase-[a-z-]+\.js)/, r => { const f = r.request().url().match(/(firebase-[a-z-]+\.js)/)[1];
      r.fulfill({contentType: 'text/javascript', headers: {'Access-Control-Allow-Origin': '*'}, body: fs.readFileSync(D + '/' + fakes[f])}); });
    await ctx.route(/firestore\.googleapis\.com/, async r => { const res = await fetch('http://localhost:8791/rest' + decodeURIComponent(new URL(r.request().url()).pathname).split('/documents')[1]);
      r.fulfill({status: res.status, contentType: 'application/json', headers: {'Access-Control-Allow-Origin': '*'}, body: await res.text()}); });
    await ctx.route(/portal-config\.js/, r => r.fulfill({contentType: 'text/javascript', body: `window.BRYC_PORTAL={submitUrl:'${EXEC}'};`}));
    await ctx.route(/typekit|use\.typekit|googletagmanager|thebryc\.org\//, r => r.abort());
    await ctx.addInitScript(a => { if (!localStorage.getItem('fake-accounts')) localStorage.setItem('fake-accounts', a); }, JSON.stringify(accounts));
    const page = await ctx.newPage(); page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|404/.test(m.text())) page.errors.push(m.text()); });
    return page;
  };
  const familySignIn = async (page, email, offline) => {
    await page.goto(BASE + '#account'); await page.waitForTimeout(600);
    if (offline) await page.evaluate(() => { window.__firestoreOff = true; });
    await page.click('#account .tab[data-tab=signin]');
    await page.fill('#signin-form [name=email]', email); await page.fill('#signin-form [name=password]', 'password1');
    const t0 = Date.now();
    await page.click('#signin-form button[type=submit]');
    await page.waitForFunction(() => !document.querySelector('#portal-body').hidden && document.querySelector('.student-card, #household-form'), null, {timeout: SLOW + 5000});
    return Date.now() - t0;
  };

  // 1. A returning family: the portal shows before RAM HQ answers.
  let page = await context();
  const fast = await familySignIn(page, 'casey@example.com');
  ok(fast < SLOW - 1000, `portal shows from the copy in ${fast} ms (RAM HQ takes ${SLOW} ms)`);
  ok((await page.textContent('#student-list')).includes('Jordan') && (await page.textContent('#student-list')).includes('Avery'), 'both students listed');
  ok((await page.textContent('#student-list')).includes('Application received'), 'Jordan\'s status shows');
  ok(await page.evaluate(() => window.__firestoreReads.every(p => p === 'portal/uid-casey')), 'read only this account\'s copy: ' + await page.evaluate(() => window.__firestoreReads.join()));
  // Signed-in families never see the team sign-in.
  ok(await page.isHidden('#footer-team'), 'no Team sign-in link while a family is signed in');
  await page.evaluate(() => { location.hash = '#staff'; }); await page.waitForTimeout(400);
  ok(await page.evaluate(() => document.querySelector('.view.active')?.id) === 'portal', 'and #staff sends them back to their portal');
  await page.screenshot({path: `${SHOTS}/f1-portal-from-copy.png`, fullPage: true});
  // Opening the draft right away waits for RAM HQ, then has every saved answer.
  const label = await page.evaluate(() => { const b = [...document.querySelectorAll('.student-card')].find(c => c.textContent.includes('Avery')).querySelector('button');
    b.click(); return b.textContent; });
  ok(label === 'Opening…', 'the button says Opening… while RAM HQ answers: ' + label);
  await page.waitForFunction(() => document.querySelector('.view.active')?.id === 'apply', null, {timeout: SLOW + 5000});
  ok(await page.evaluate(() => document.querySelector('#application-demo [name=comfort]')?.value) === 'I started a book club at school.', 'the draft opens with its saved answers');
  ok(await page.evaluate(() => document.querySelector('#application-demo [name=studentFirst]').value) === 'Avery', 'and the right student');
  ok(!page.errors.length, 'no page errors: ' + page.errors.join(' | '));
  await page.context().close();

  // 2. Same family with Firebase unreachable: everything still loads from RAM HQ.
  page = await context();
  const slow = await familySignIn(page, 'casey@example.com', true);
  ok(slow >= SLOW - 200, `without the copy it waits for RAM HQ (${slow} ms)`);
  ok((await page.textContent('#student-list')).includes('Avery'), 'and shows the same portal');
  ok(!page.errors.length, 'no page errors: ' + page.errors.join(' | '));
  await page.context().close();
  console.log(`TIMING sign-in to portal: ${fast} ms from the copy vs ${slow} ms from RAM HQ (RAM HQ slowed to ${SLOW} ms)`);

  // 3. A new account has no copy: RAM HQ answers as before.
  page = await context();
  await familySignIn(page, 'newfamily@example.com');
  await page.waitForFunction(() => document.querySelector('#role-card') && !document.querySelector('#role-card').hidden, null, {timeout: SLOW + 5000}).catch(() => {});
  ok(await page.isVisible('#role-card'), 'a new account is asked who they are, as before');
  ok(!page.errors.length, 'no page errors: ' + page.errors.join(' | '));
  await page.context().close();

  // 4. Clicking Apply before RAM HQ answers opens the draft once it does.
  page = await context();
  await page.goto(BASE + '#apply'); await page.waitForTimeout(600);
  await page.click('#account .tab[data-tab=signin]');
  await page.fill('#signin-form [name=email]', 'dana@example.com'); await page.fill('#signin-form [name=password]', 'password1');
  await page.click('#signin-form button[type=submit]');
  await page.waitForFunction(() => !document.querySelector('#portal-body').hidden, null, {timeout: SLOW + 5000});
  ok(await page.evaluate(() => document.querySelector('.view.active')?.id) === 'portal', 'Dana (no students yet) sees the portal from the copy first');
  await page.waitForFunction(() => document.querySelector('.view.active')?.id === 'apply', null, {timeout: SLOW + 5000}).catch(() => {});
  ok(await page.evaluate(() => document.querySelector('.view.active')?.id) === 'apply', 'then the new application opens, as they asked');
  ok(await page.inputValue('#application-demo [name=guardianFirst]') === 'Dana', 'prefilled from the household');
  ok(!page.errors.length, 'no page errors: ' + page.errors.join(' | '));
  await page.context().close();

  // 5. Staff: the workspace shows from the copy, then refreshes from RAM HQ.
  page = await context();
  await page.goto(BASE + '#staff'); await page.waitForTimeout(600);
  await page.evaluate(() => { window.__fakeGoogleEmail = 'ana@thebryc.org'; });
  let t0 = Date.now();
  await page.click('#auth-login');
  await page.waitForFunction(() => !document.querySelector('#staff-protected').hidden, null, {timeout: SLOW + 5000});
  const staffFast = Date.now() - t0;
  ok(staffFast < SLOW - 1000, `workspace shows from the copy in ${staffFast} ms`);
  ok((await page.textContent('#ws-loaded')).includes('checking RAM HQ'), 'it says it is checking RAM HQ: ' + await page.textContent('#ws-loaded'));
  ok((await page.textContent('#auth-status')).includes('Ana Staff · Team'), 'who is signed in, from TEAM');
  await page.screenshot({path: `${SHOTS}/f2-workspace-from-copy.png`, fullPage: true});
  await page.waitForFunction(() => /^Loaded /.test(document.querySelector('#ws-loaded').textContent), null, {timeout: SLOW + 5000});
  ok(true, 'then "Loaded" once RAM HQ answers');
  // A student opens from the copy too.
  await page.click('[data-staff-tab=applications]');
  t0 = Date.now();
  await page.click('#applications-body [data-open-student]');
  await page.waitForSelector('#ws-student-form', {timeout: SLOW + 5000});
  const drawer = Date.now() - t0;
  ok(drawer < SLOW - 1000, `a student's record opens from the copy in ${drawer} ms`);
  ok((await page.textContent('#workspace-detail-content')).includes('Jordan'), 'Jordan\'s record');
  await page.screenshot({path: `${SHOTS}/f3-student-from-copy.png`, fullPage: true});
  // Typing before RAM HQ answers isn't wiped by the refresh.
  await page.fill('#ws-notes', 'Typed right away');
  await page.waitForTimeout(SLOW + 500);
  ok(await page.inputValue('#ws-notes') === 'Typed right away', 'notes typed before RAM HQ answered are kept');
  ok(!page.errors.length, 'no page errors: ' + page.errors.join(' | '));
  console.log(`TIMING staff sign-in to workspace: ${staffFast} ms; student record: ${drawer} ms (RAM HQ slowed to ${SLOW} ms)`);
  await page.context().close();

  // 6. An account not on the STAFF tab still gets RAM HQ's answer, and no copy.
  page = await context();
  await page.goto(BASE + '#staff'); await page.waitForTimeout(600);
  await page.evaluate(() => { window.__fakeGoogleEmail = 'new@thebryc.org'; });
  await page.click('#auth-login');
  await page.waitForFunction(() => /approved/.test(document.querySelector('#login-security-status').textContent), null, {timeout: SLOW + 5000}).catch(() => {});
  ok((await page.textContent('#login-security-status')).includes('TEAM tab'), 'unapproved: RAM HQ\'s message');
  ok(!(await page.isVisible('#staff-protected')), 'and no workspace');
  ok(await page.evaluate(() => (window.__firestoreReads || []).every(p => p.startsWith('staffAccess/'))), 'only checked its own access');
  ok(!page.errors.length, 'no page errors: ' + page.errors.join(' | '));
  await page.context().close();

  await browser.close();
  await admin({op: 'delay', value: 0});
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})();
