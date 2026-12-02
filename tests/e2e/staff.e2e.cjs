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
  // A referral and a Get more info form: the Prospects & Referrals tab.
  const form = async body => (await fetch(EXEC, {method: 'POST', body: JSON.stringify(body)})).json();
  await form({form: 'referral', fields: {'Referrer First Name': 'Pat', 'Referrer Last Name': 'Counselor', 'Referrer Email': 'pat@school.org', 'Which best describes you?': 'School counselor',
    'Student First Name': 'Riley', 'Student Last Name': 'Lane', 'School': 'Thrive Academy', 'School Not Listed': 'No', 'Current Grade': '8th',
    'Has Guardian Contact': 'Yes', 'Guardian First Name': 'Dana', 'Guardian Last Name': 'Lane', 'Guardian Relationship': 'Mother', 'Guardian Phone': '(225) 555-0199'}});
  await form({form: 'inquiry', fields: {'Submitted By': 'Parent or guardian', 'Student First Name': 'Sam', 'Student Last Name': 'Tate', 'School': 'Brusly High School',
    'Current Grade': '8th grade', 'Guardian First Name': 'Lou', 'Guardian Last Name': 'Tate', 'Guardian Relationship': 'Father', 'Guardian Phone': '225-555-0177',
    'How did you first hear about BRYC?': 'A friend'}});
  await admin({op: 'process'});
  // Jordan's MASTER row (the referral and Get more info form came in too).
  const jordan = sheets => sheets.MASTER.find(r => r[sheets.MASTER[0].indexOf('Fellow First Name')] === 'Jordan');
  const jordanId = (s0 => jordan(s0.sheets)[s0.sheets.MASTER[0].indexOf('BRYC ID')])(await admin());

  const browser = await chromium.launch();
  const ctx = await browser.newContext({viewport: {width: 1280, height: 900}});
  await ctx.route(/gstatic\.com\/firebasejs\/.*\/(firebase-[a-z-]+\.js)/, r => { const f = r.request().url().match(/(firebase-[a-z-]+\.js)/)[1];
    r.fulfill({contentType: 'text/javascript', headers: {'Access-Control-Allow-Origin': '*'}, body: fs.readFileSync(D + '/' + fakes[f])}); });
  await ctx.route(/firestore\.googleapis\.com/, async r => { const res = await fetch('http://localhost:8791/rest' + decodeURIComponent(new URL(r.request().url()).pathname).split('/documents')[1]);
    r.fulfill({status: res.status, contentType: 'application/json', headers: {'Access-Control-Allow-Origin': '*'}, body: await res.text()}); });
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
  ok((await page.textContent('#login-security-status')).includes('TEAM tab'), 'a BRYC account not on the TEAM tab is turned away: ' + await page.textContent('#login-security-status'));
  ok(!(await page.isVisible('#staff-protected')), 'and sees no records');
  await signOut();

  // 2. Staff: overview, students, an application, and updates.
  await signIn('ana@thebryc.org');
  ok(await page.isVisible('#staff-protected'), 'approved staff get in');
  ok((await page.textContent('#auth-status')).includes('Ana Staff · Team'), 'shows who is signed in, with the role Team');
  ok(await page.textContent('#staff-heading') === 'Recruitment Overview', 'heading is capitalized');
  ok(await page.isVisible('#ws-goals') && !(await page.$('#ws-edit-goals')), 'goals show; only Admins can edit them');
  ok((await page.textContent('#ws-goals')).includes('PY28 RECRUITMENT FUNNEL · 2027–2028'), 'the funnel is for PY28 (2027–2028)');
  const metric = async name => page.evaluate(n => [...document.querySelectorAll('.workspace-metric')].find(m => m.querySelector('span').textContent === n)?.querySelector('strong').textContent, name);
  ok(await metric('Applications') === '1' && await metric('Awaiting a decision') === '1', 'overview counts from RAM HQ');
  ok((await page.textContent('#workspace-priority-list')).includes('Review Application'), 'priorities show the next action');
  await page.screenshot({path: `${SHOTS}/w1-overview.png`, fullPage: true});
  // Pipeline statuses open the matching tab.
  await page.click('[data-jump-status="Referred"]');
  ok(await page.textContent('#staff-heading') === 'Prospects & Referrals' && await page.inputValue('#prospect-kind') === 'Referred', 'clicking Referred opens Prospects & Referrals, filtered');
  ok((await page.textContent('#prospects-body')).includes('Riley Lane') && !(await page.textContent('#prospects-body')).includes('Sam Tate'), 'only the referred student');
  ok((await page.textContent('#prospects-body')).includes('Referred by Pat Counselor (School counselor)'), 'shows who referred them');
  await page.selectOption('#prospect-kind', 'all');
  ok((await page.textContent('#prospects-body')).includes('Sam Tate') && !(await page.textContent('#prospects-body')).includes('Jordan Sample'), 'prospects and referrals, but not applicants');
  ok((await page.textContent('#prospects-count')).includes('2 of 2 who haven\'t applied yet. 2 prospects and referrals this year in all; 0 have applied'), 'the year\'s total stays in the count: ' + await page.textContent('#prospects-count'));
  await page.fill('#prospect-search', 'zzz'); ok((await page.textContent('#prospects-body')).includes('No prospects or referrals match'), 'search filters'); await page.fill('#prospect-search', '');
  await page.screenshot({path: `${SHOTS}/w5-prospects.png`, fullPage: false});
  // Clicking a name opens the record.
  await page.click('#prospects-body .ws-name:text("Riley Lane")');
  await page.waitForFunction(() => document.querySelector('#workspace-detail-content h2')?.textContent === 'Riley Lane', null, {timeout: 8000}).catch(() => {});
  ok(await page.isVisible('#workspace-detail') && await page.textContent('#workspace-detail-content h2') === 'Riley Lane', 'clicking a student\'s name opens their record');
  ok(await page.textContent('#workspace-detail-kind') === 'PROSPECTIVE STUDENT', 'not a Fellow yet: a prospective student');
  await page.click('#workspace-detail-close');
  await page.click('[data-staff-tab=fellows]');
  ok((await page.textContent('#fellows-body')).includes('No Fellows yet'), 'no Fellows before anyone finishes onboarding');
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
  let s = await admin(); let M = s.sheets.MASTER, J = jordan(s.sheets); ok(J[M[0].indexOf('Application Status')] === 'Under review' && J[M[0].indexOf('RAM Notes')] === 'Called Casey 12/1.', 'MASTER updated');
  ok(s.sheets.STAFF_LOG && s.sheets.STAFF_LOG.length === 3, 'two changes logged in STAFF_LOG');
  await page.click('#workspace-detail-close');

  // 3. Schools: add a contact, log a visit with a follow-up, and mark it done.
  await page.click('[data-staff-tab=schools]');
  await page.fill('#schools-search', 'Thrive');
  await page.click('#schools-body .ws-name');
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
  ok(await page.inputValue('#workspace-tasks .ws-progress[data-kind="school"]') === 'Needs follow-up', 'a new follow-up needs follow-up');
  await page.selectOption('#workspace-tasks .ws-progress[data-kind="school"]', 'In progress');
  await page.waitForFunction(() => document.querySelector('#workspace-tasks .ws-progress[data-kind="school"]')?.value === 'In progress' && !document.querySelector('#workspace-tasks .ws-progress[data-kind="school"]').disabled, null, {timeout: 8000}).catch(() => {});
  ok(await page.inputValue('#workspace-tasks .ws-progress[data-kind="school"]') === 'In progress', 'marked in progress');
  await page.click('.ws-sub[data-value="In progress"]');
  ok(await page.inputValue('#task-status') === 'In progress' && (await page.textContent('#workspace-tasks')).includes('Send flyers') && !(await page.textContent('#workspace-tasks')).includes('Review Application'), 'the sidebar shows only follow-ups in progress');
  await page.screenshot({path: `${SHOTS}/w12-followups.png`, fullPage: false});
  await page.selectOption('#workspace-tasks .ws-progress[data-kind="school"]', 'Complete');
  await page.waitForFunction(() => !document.querySelector('#workspace-tasks').textContent.includes('Send flyers'), null, {timeout: 8000}).catch(() => {});
  ok(!(await page.textContent('#workspace-tasks')).includes('Send flyers'), 'complete: off the in-progress list');
  await page.click('.ws-sub[data-value="Complete"]');
  ok((await page.textContent('#workspace-tasks')).includes('Send flyers'), 'and on the complete list');
  await page.click('.ws-sub[data-value="open"]');
  s = await admin(); ok(s.sheets.SCHOOL_CONTACTS[1][1] === 'Thrive Academy' && s.sheets.SCHOOL_TOUCHPOINTS[1][2] === 'Thrive Academy', 'contact and touchpoint written to RAM HQ');

  // Add a school; it opens, and families see it on the forms' school list.
  await page.click('[data-staff-tab=schools]');
  await page.click('#ws-add-school');
  await page.waitForSelector('#ws-school-form');
  await page.click('#ws-school-form [type=submit]');
  ok((await page.textContent('#ws-school-form .ws-form-msg')).includes('school name'), 'the name is required');
  await page.fill('#ws-school-form [name=School]', 'thrive academy'); await page.click('#ws-school-form [type=submit]');
  await page.waitForFunction(() => /already/.test(document.querySelector('#ws-school-form .ws-form-msg').textContent), null, {timeout: 8000}).catch(() => {});
  ok((await page.textContent('#ws-school-form .ws-form-msg')).includes('Thrive Academy is already on the list'), 'no duplicates');
  await page.fill('#ws-school-form [name=School]', 'Central Middle School');
  await page.fill('#ws-school-form [name="School District"]', 'Central Community School System'); await page.fill('#ws-school-form [name="School Parish"]', 'East Baton Rouge');
  await page.selectOption('#ws-school-form [name="Partnership Status"]', 'Prospect'); await page.selectOption('#ws-school-form [name="Transportation Route"]', 'No');
  await page.fill('#ws-school-form [name=Website]', 'centralmiddle.org');
  await page.screenshot({path: `${SHOTS}/w6-add-school.png`, fullPage: false});
  await page.click('#ws-school-form [type=submit]');
  await page.waitForFunction(() => document.querySelector('#workspace-detail-content h2')?.textContent === 'Central Middle School' && document.querySelector('#ws-contact-form'), null, {timeout: 8000}).catch(() => {});
  ok(await page.textContent('#workspace-detail-content h2') === 'Central Middle School', 'the new school opens');
  ok((await page.textContent('#workspace-feedback')).includes('Central Middle School was added'), 'confirmation');
  await page.click('#workspace-detail-close');
  await page.fill('#schools-search', 'Central');
  ok((await page.textContent('#schools-body')).includes('Central Middle School'), 'in the schools table');
  s = await admin(); const SC = s.sheets.SCHOOLS, added = SC.find(r => r[0] === 'Central Middle School');
  ok(added && /^SCH-\d+$/.test(added[SC[0].indexOf('School ID')]) && added[SC[0].indexOf('Website')] === 'https://centralmiddle.org', 'written to SCHOOLS with an ID: ' + (added || []).slice(0, 7));
  const pub = await ctx.newPage();
  await pub.goto(BASE + '#inquire'); await pub.waitForTimeout(800);
  await pub.fill('[data-school-control="inquiry"] .school-search', 'Central Mid');
  ok((await pub.textContent('[data-school-control="inquiry"] .school-suggestions')).includes('Central Middle School'), 'families see the new school on the forms');
  await pub.close();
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
  s = await admin(); M = s.sheets.MASTER; J = jordan(s.sheets);
  ok(J[M[0].indexOf('Decision')] === 'Admitted' && J[M[0].indexOf('Current RAM Status')] === 'Admitted' && !!J[M[0].indexOf('Decision Date')], 'decision, status, and date in MASTER');
  ok(s.mails.slice(before).some(m => /decision/i.test(m.subject)), 'the family is emailed that a decision is ready');
  await page.click('#workspace-detail-close');

  // Recruitment funnel: the Admin sets seats and returning Fellows by grade and campus.
  await page.click('[data-staff-tab=overview]');
  // Jordan (applied, Thrive = Downtown), Riley (referred, Thrive), Sam (Get more info, Brusly = no campus): all 9th graders in 2027-2028.
  const funnelRow = grade => page.$$eval('.ws-funnel-table tbody tr, .ws-funnel-table tfoot tr', (rows, g) => {
    const r = rows.find(x => x.querySelector('th').textContent.trim() === g);
    return r ? [...r.querySelectorAll('td')].map(td => td.textContent.trim()).join(' ') : '';
  }, grade);
  ok(await funnelRow('9th') === '0 0 0 0 0 3 2 1 1 0 – –', 'before goals, the pipeline counts show: ' + await funnelRow('9th'));
  ok((await page.textContent('#ws-edit-goals')) === 'Set goals', 'Admins can set goals');
  await page.click('#ws-edit-goals');
  const cell = (g, c, k) => `#ws-goals-form [data-grade="${g}"][data-campus="${c}"][data-kind="${k}"]`;
  await page.fill(cell('9th', 'Downtown', 'capacity'), '50'); await page.fill(cell('9th', 'Downtown', 'returning'), '10');
  await page.fill(cell('9th', 'Airline', 'capacity'), '50'); await page.fill(cell('9th', 'Airline', 'returning'), 'x');
  await page.fill(cell('8th', 'Downtown', 'capacity'), '25');
  await page.click('#ws-goals-form [type=submit]');
  await page.waitForFunction(() => /whole number/.test(document.querySelector('#ws-goals-form .ws-form-msg')?.textContent || ''), null, {timeout: 8000}).catch(() => {});
  ok((await page.textContent('#ws-goals-form .ws-form-msg')).includes('9th grade Airline returning as a whole number'), 'numbers only: ' + await page.textContent('#ws-goals-form .ws-form-msg'));
  await page.fill(cell('9th', 'Airline', 'returning'), '23');
  ok(await page.textContent('#ws-goals-form [data-goal="9th"]') === '67' && await page.textContent('#ws-goals-form [data-total="goal"]') === '92', 'the goal updates as you type (seats minus returning)');
  await page.screenshot({path: `${SHOTS}/w9-goals-edit.png`, fullPage: false});
  await page.click('#ws-goals-form [type=submit]');
  await page.waitForSelector('.ws-funnel-stats', {timeout: 8000});
  ok(await funnelRow('9th') === '50 50 100 33 67 3 2 1 1 0 66 0%', '9th grade: seats, returning, goal, pipeline, apps needed, onboarding: ' + await funnelRow('9th'));
  ok(await funnelRow('Total') === '75 50 125 33 92 3 2 1 1 0 91 0%', 'totals: ' + await funnelRow('Total'));
  ok((await page.textContent('.ws-funnel-stats')).includes('91') && (await page.textContent('.ws-funnel-stats')).includes('0 of 92 new Fellows'), 'apps needed and onboarding complete');
  ok((await page.textContent('.ws-funnel-stats')).includes('2 prospects haven\'t applied yet'), 'next to apps needed: how many could still apply');
  ok((await page.textContent('.ws-stage-figure.r1')).includes('2 haven\'t applied'), 'the graph says how many prospects haven\'t applied');
  ok((await page.textContent('.ws-goals-note')).includes('1 prospective student has no campus yet'), 'Sam has no campus yet');
  ok((await page.textContent('.ws-goals-note')).includes('set by Forrest Middlebrook'), 'who set them');
  ok(await page.textContent('#ws-goals h3') === 'Progress to Goal' && await page.textContent('.ws-funnel-chart-head strong') === 'Where We Are', 'headings in title case');
  ok((await page.textContent('.ws-funnel-table thead')).includes('Prospects this Year') && (await page.textContent('.ws-funnel-table thead')).includes('New Fellows'), 'column names');
  // The goals section hides and shows, with a one-line summary while hidden.
  await page.click('#ws-funnel-toggle');
  ok(await page.isHidden('#ws-funnel-body') && await page.getAttribute('#ws-funnel-toggle', 'aria-expanded') === 'false', 'the goals section hides');
  ok(await page.textContent('.ws-funnel-summary') === '0 of 92 onboarded · 91 apps needed', 'summary while hidden: ' + await page.textContent('.ws-funnel-summary'));
  ok(await page.evaluate(() => localStorage.getItem('bryc-ws-funnel-collapsed')) === '1', 'remembered in this browser');
  await page.screenshot({path: `${SHOTS}/w11-goals-hidden.png`, fullPage: false});
  await page.click('#ws-funnel-toggle');
  ok(await page.isVisible('#ws-funnel-body') && !(await page.$('.ws-funnel-summary')), 'and shows again');
  s = await admin(); const GH = s.sheets.GOALS[0], g9 = s.sheets.GOALS.find(r => r[GH.indexOf('Grade')] === '9th');
  ok(g9 && [g9[GH.indexOf('Downtown Capacity')], g9[GH.indexOf('Airline Capacity')], g9[GH.indexOf('Downtown Returning')], g9[GH.indexOf('Airline Returning')]].join() === '50,50,10,23', 'saved on the GOALS tab');
  // Campus goals.
  await page.click('[data-funnel-campus="Downtown"]');
  ok(await funnelRow('9th') === '50 10 40 2 1 1 1 0 39 0%', 'Downtown: 9th grade goal 40, Jordan and Riley (Riley hasn\'t applied): ' + await funnelRow('9th'));
  await page.click('[data-funnel-campus="Airline"]');
  ok((await funnelRow('Total')).startsWith('50 23 27 '), 'Airline: its own seats, returning, and goal: ' + await funnelRow('Total'));
  await page.click('[data-funnel-campus="all"]');
  // A grade in the graph.
  await page.click('.ws-grade[data-funnel-grade="9th"]');
  ok((await page.textContent('.ws-funnel-chart-head')).includes('9th grade · all campuses'), 'clicking a grade shows it in the graph');
  ok(await page.textContent('.ws-goal-mark span') === 'Goal 67', 'the graph marks the goal');
  await page.hover('.ws-stage-bar:nth-of-type(2)'); await page.waitForTimeout(200);
  await page.screenshot({path: `${SHOTS}/w7-goals.png`, fullPage: false});
  await page.click('#ws-funnel-all');
  // Giving Sam a campus moves him into that campus's numbers.
  await page.click('[data-staff-tab=prospects]');
  await page.click('#prospects-body .ws-name:text("Sam Tate")');
  await page.waitForSelector('#ws-campus', {timeout: 8000});
  await page.selectOption('#ws-campus', 'Airline'); await page.click('#ws-save');
  await page.waitForFunction(() => document.querySelector('#ws-student-msg')?.textContent === 'Saved.', null, {timeout: 8000}).catch(() => {});
  ok((await page.textContent('#workspace-detail-content .ws-detail-muted')).includes('Airline campus'), 'Sam\'s campus saved');
  await page.click('#workspace-detail-close'); await page.waitForTimeout(1200);
  await page.click('[data-staff-tab=overview]'); await page.click('[data-funnel-campus="Airline"]');
  ok((await funnelRow('9th')).startsWith('50 23 27 1 1 0'), 'Airline: Sam counts now: ' + await funnelRow('9th'));
  await page.click('[data-funnel-campus="all"]');

  // 2026-2027, in session: Fellows live from the Fellowship sheet.
  ok(await page.inputValue('#ws-funnel-year') === 'recruit', 'the recruitment year dropdown starts on 2027–2028');
  await page.selectOption('#ws-funnel-year', 'session');
  ok((await page.textContent('#ws-goals .workspace-subtitle')) === 'PY27 · 2026–2027 IN SESSION', 'switches to 2026–2027');
  ok((await page.textContent('#ws-funnel-year option[value="session"]')) === '2026–2027 · In session (5 Fellows)', 'the dropdown shows Fellows now: ' + await page.textContent('#ws-funnel-year option[value="session"]'));
  ok(await page.inputValue('#ws-funnel-year') === 'session', 'and stays on 2026–2027');
  ok(await funnelRow('9th') === '0 0 0 1 2 3 – – – 0', 'before seats: returning, new, and total Fellows: ' + await funnelRow('9th'));
  ok(await page.textContent('#ws-edit-goals') === 'Set seats', 'Admins set seats for the year in session');
  await page.click('#ws-edit-goals');
  ok(!(await page.$('#ws-goals-form [data-kind="returning"]')), 'only seats: returning Fellows are live');
  await page.fill(cell('9th', 'Downtown', 'capacity'), '50'); await page.fill(cell('9th', 'Airline', 'capacity'), '50');
  await page.fill(cell('12th', 'Downtown', 'capacity'), '120');
  ok(await page.textContent('#ws-goals-form [data-goal="9th"]') === '99', 'goal preview subtracts live returning Fellows');
  await page.click('#ws-goals-form [type=submit]');
  await page.waitForSelector('.ws-seat-plot', {timeout: 8000});
  ok(await funnelRow('9th') === '50 50 100 1 2 3 99 2% 97 0', '9th grade: seats, Fellows now, goal, open seats: ' + await funnelRow('9th'));
  ok(await funnelRow('10th') === '0 0 0 1 0 1 – – – 0', 'a grade without seats: ' + await funnelRow('10th'));
  ok(await funnelRow('Total') === '170 50 220 3 2 5 218 1% 216 0', 'totals (a grade with no seats isn\'t "over"): ' + await funnelRow('Total'));
  ok((await page.textContent('.ws-funnel-stats')).includes('216') && (await page.textContent('.ws-funnel-stats')).includes('5 Fellows in 220 seats'), 'open seats tile');
  ok((await page.textContent('.ws-goals-note')).includes('1 Fellow has no campus'), 'Fay has no campus');
  s = await admin(); const GH2 = s.sheets.GOALS[0];
  ok(s.sheets.GOALS.some(r => r[GH2.indexOf('Recruitment Year')] === 'PY27' && r[GH2.indexOf('Grade')] === '9th' && r[GH2.indexOf('Downtown Capacity')] === 50), 'seats saved for PY27 on the GOALS tab');
  await page.click('[data-funnel-campus="Downtown"]');
  ok(await funnelRow('9th') === '50 1 1 2 49 2% 48 0', 'Downtown 9th grade: ' + await funnelRow('9th'));
  await page.click('[data-funnel-campus="all"]');
  await page.hover('.ws-seat-bar'); await page.waitForTimeout(200);
  await page.screenshot({path: `${SHOTS}/w10-in-session.png`, fullPage: false});
  // A dismissal shows up on the next load.
  await admin({op: 'dismiss', first: 'Ava'});
  await page.click('#ws-refresh');
  await page.waitForFunction(() => /^Loaded/.test(document.querySelector('#ws-loaded').textContent), null, {timeout: 8000}).catch(() => {});
  await page.waitForTimeout(500);
  ok(await funnelRow('9th') === '50 50 100 1 1 2 99 1% 98 0', 'after a dismissal, 9th grade has one fewer Fellow: ' + await funnelRow('9th'));
  await page.selectOption('#ws-funnel-year', 'recruit');
  ok((await page.textContent('#ws-goals .workspace-subtitle')).includes('RECRUITMENT FUNNEL · 2027–2028'), 'back to 2027–2028');

  // A student who finishes onboarding moves to Fellows and counts as onboarded.
  await admin({op: 'set', brycId: jordanId, header: 'Onboarding Status', value: 'Complete'});
  await admin({op: 'set', brycId: jordanId, header: 'Current RAM Status', value: 'RAM Complete'});
  await page.click('#ws-refresh');
  await page.waitForFunction(() => /^Loaded/.test(document.querySelector('#ws-loaded').textContent), null, {timeout: 8000}).catch(() => {});
  await page.waitForTimeout(500);
  ok((await funnelRow('9th')).endsWith('1 66 1%'), 'Jordan counts as onboarded: ' + await funnelRow('9th'));
  await page.click('[data-staff-tab=fellows]');
  ok((await page.textContent('#fellows-body')).includes('Jordan Sample'), 'Jordan is on the Fellows tab');
  await page.click('#fellows-body .ws-name');
  await page.waitForFunction(() => document.querySelector('#workspace-detail-kind')?.textContent === 'FELLOW', null, {timeout: 8000}).catch(() => {});
  ok(await page.textContent('#workspace-detail-kind') === 'FELLOW', 'after onboarding, the record says Fellow');
  await page.click('#workspace-detail-close');
  await page.click('[data-staff-tab=applications]');
  ok((await page.textContent('#applications-body')).includes('Jordan Sample'), 'and still on Applications (everyone who applied)');
  // Applications by grade, from the sidebar or the Grade filter.
  await page.click('.ws-sub[data-sub="app-grade"][data-value="10th"]');
  ok(await page.inputValue('#application-grade') === '10th' && (await page.textContent('#applications-body')).includes('No applications match'), 'sidebar: 10th grade applications (none)');
  await page.selectOption('#application-grade', '9th');
  ok((await page.textContent('#applications-body')).includes('Jordan Sample') && await page.getAttribute('.ws-sub[data-sub="app-grade"][data-value="9th"]', 'aria-current') === 'true', 'Grade filter and sidebar agree');
  await page.selectOption('#application-grade', 'all');
  // Fellows by grade.
  await page.click('[data-staff-tab=fellows]');
  await page.selectOption('#fellow-grade', '9th');
  ok((await page.textContent('#fellows-body')).includes('Jordan Sample'), 'Fellows: 9th grade');
  await page.selectOption('#fellow-grade', '12th');
  ok((await page.textContent('#fellows-body')).includes('No Fellows match'), 'Fellows: 12th grade (none)');
  await page.selectOption('#fellow-grade', 'all');
  // Overview years from the sidebar.
  await page.click('[data-staff-tab=overview]');
  await page.click('.ws-sub[data-sub="year"][data-value="session"]');
  ok(await page.inputValue('#ws-funnel-year') === 'session' && (await page.textContent('#ws-goals .workspace-subtitle')).includes('IN SESSION'), 'sidebar: 2026–2027');
  await page.click('.ws-sub[data-sub="year"][data-value="recruit"]');
  // Update many applications' status at once.
  await admin({op: 'apply', count: 3});
  await page.click('#ws-refresh');
  await page.waitForFunction(() => /^Loaded/.test(document.querySelector('#ws-loaded').textContent), null, {timeout: 8000}).catch(() => {});
  await page.click('[data-staff-tab=applications]');
  ok(await page.isHidden('#ws-bulk'), 'no bulk bar until something is checked');
  await page.selectOption('#application-status', 'Submitted');
  const shownRows = await page.$$eval('#applications-body .ws-pick', b => b.length);
  await page.check('#ws-pick-all');
  ok(await page.isVisible('#ws-bulk') && (await page.textContent('#ws-bulk-count')) === `${shownRows} selected`, 'select all shown: ' + shownRows);
  await page.selectOption('#ws-bulk-status', 'Under review');
  await page.screenshot({path: `${SHOTS}/w13-bulk.png`, fullPage: false});
  const mailsBefore = (await admin()).mails.length;
  await page.click('#ws-bulk-apply');
  await page.waitForFunction(() => /Updated/.test(document.querySelector('#workspace-feedback').textContent), null, {timeout: 15000}).catch(() => {});
  ok((await page.textContent('#workspace-feedback')).includes(`Updated ${shownRows} applications to Under review`), 'bulk update: ' + await page.textContent('#workspace-feedback'));
  s = await admin(); M = s.sheets.MASTER;
  ok(M.slice(1).filter(r => r[M[0].indexOf('Application Status')] === 'Under review').length >= shownRows, 'MASTER updated');
  ok(s.mails.length - mailsBefore === shownRows, 'each family told the application is under review: ' + (s.mails.length - mailsBefore));
  ok(await page.isHidden('#ws-bulk'), 'selection cleared after saving');
  // After review: set a decision for them, then release.
  await page.selectOption('#application-status', 'all'); await page.selectOption('#application-decision', 'none');
  const undecided = await page.$$eval('#applications-body .ws-pick', b => b.length);
  await page.check('#ws-pick-all');
  ok(await page.isVisible('#ws-bulk-admin'), 'Admins see decision actions');
  await page.selectOption('#ws-bulk-decision', 'Waitlisted - Capacity');
  await page.screenshot({path: `${SHOTS}/w14-bulk-decision.png`, fullPage: false});
  let mailsNow = (await admin()).mails.length;
  await page.click('#ws-bulk-decide');
  await page.waitForFunction(() => /Set \d+ decision/.test(document.querySelector('#workspace-feedback').textContent), null, {timeout: 15000}).catch(() => {});
  ok((await page.textContent('#workspace-feedback')).includes(`Set ${undecided} decisions to Waitlisted - Capacity. They aren't released to families yet.`), 'bulk decision: ' + await page.textContent('#workspace-feedback'));
  s = await admin(); M = s.sheets.MASTER;
  ok(M.slice(1).filter(r => r[M[0].indexOf('Decision')] === 'Waitlisted - Capacity' && r[M[0].indexOf('Current RAM Status')] === 'Waitlisted').length === undecided, 'MASTER: decision and status');
  ok(s.mails.length === mailsNow, 'not released: no emails yet');
  await page.selectOption('#application-decision', 'unreleased');
  await page.check('#ws-pick-all');
  mailsNow = s.mails.length;
  await page.click('#ws-bulk-release');
  await page.waitForFunction(() => /Released/.test(document.querySelector('#workspace-feedback').textContent), null, {timeout: 15000}).catch(() => {});
  ok((await page.textContent('#workspace-feedback')).includes(`Released ${undecided} decisions.`), 'bulk release: ' + await page.textContent('#workspace-feedback'));
  s = await admin();
  ok(s.mails.slice(mailsNow).filter(m => /decision is ready/.test(m.subject)).length === undecided, 'each family told a decision is ready');
  await page.selectOption('#application-decision', 'all');
  await page.screenshot({path: `${SHOTS}/w8-applications.png`, fullPage: false});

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
