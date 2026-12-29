// RAM Workspace: the team's view of RAM HQ. firebase-integration.js signs the team in
// and passes in what RAM HQ returns, plus `api` for every later request
// (see apps-script/Staff.gs). Everything families typed is escaped before it's shown.
// Students and schools open from the Firebase copy first (`readCopy`), then
// refresh from RAM HQ.
(() => {
'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
let data = null, api = null, drawerReturn = null, current = null, readCopy = null, watchCopy = null, schoolCopy = null, editingGoals = false;
let plan = null, planView = 'week', planEditing = null, planLoading = false, planFresh = false, planFetch = null, editorShown = false, planSlide = null;   // the season plan (Planning.gs)

const PAGES = {
  overview: ['Recruitment Overview', 'Progress toward this year\'s goals, where every Fellow and prospective student stands, and what needs attention.'],
  prospects: ['Prospects & Referrals', 'Prospective students who were referred or asked for more information and haven\'t applied yet. Once they apply, they move to Applications.'],
  applications: ['Applications', 'Everyone who has applied. Review applications, update their status, and record decisions.'],
  fellows: ['Fellows', 'New Fellows who finished onboarding.'],
  followups: ['Follow-ups', 'Next steps for prospective students, Fellows, and schools.'],
  schools: ['School Partnerships', 'Contacts, visits, and follow-ups for every school.'],
  texts: ['Texts', 'Every text conversation with families, one per phone number. Replies from families show up here.'],
  planning: ['Season Plan', 'The PY28 recruitment plan: this week\'s tasks, the week-by-week plan, and the strategy. Edits here update the plan doc and slides.']
};
const FELLOW_STATUSES = ['Matriculating', 'RAM Complete'];

/* ---------- helpers ---------- */

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const fmt = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'}) : ''; };
const nameOf = s => [s.first, s.last].filter(Boolean).join(' ') || s.id;
const find = (q, ...fields) => !q || fields.join(' ').toLowerCase().includes(q.toLowerCase().trim());
const today = () => new Date().toLocaleDateString('en-CA');
const safeUrl = u => /^https:\/\/[^\s"'<>]+$/.test(String(u || '')) ? u : '';
function badge(text, kind = '') { return text ? `<span class="ws-badge ${kind}">${esc(text)}</span>` : ''; }
function statusKind(s) { return /Admitted|Matriculating|RAM Complete|Active/.test(s) ? 'green' : /Denied|Declined|Rescinded|Inactive/.test(s) ? 'gray' : /Applicant|Decision ready|Prospect\b/.test(s) ? 'pink' : ''; }
function feedback(text, error) { const f = $('#workspace-feedback'); f.textContent = text || ''; f.classList.toggle('error', !!error); }
function options(select, values, keepFirst = 1) {
  const keep = [...select.options].slice(0, keepFirst), was = select.value;
  select.replaceChildren(...keep, ...values.map(v => new Option(v, v)));
  if ([...select.options].some(o => o.value === was)) select.value = was;
}

/* ---------- navigation ---------- */

function navigate(page) {
  if (!PAGES[page]) return;
  $$('[data-staff-tab]').forEach(b => { b.classList.toggle('chosen', b.dataset.staffTab === page); b.setAttribute('aria-current', b.dataset.staffTab === page ? 'page' : 'false'); });
  $$('.staff-tab').forEach(t => t.classList.toggle('active', t.id === 'staff-' + page));
  $('#staff-heading').textContent = PAGES[page][0]; $('#staff-description').textContent = PAGES[page][1];
  $$('.ws-subnav').forEach(n => { n.hidden = n.id !== 'subnav-' + page; });
  feedback(''); window.scrollTo({top: 0, behavior: 'instant'});
  $('#staff').classList.toggle('texts-mode', page === 'texts');
  if (page === 'texts') openTexts();
  if (page === 'planning') openPlanning();
}

// Sidebar sub-menus: Overview by recruitment year, Applications and Fellows by
// grade, Follow-ups by progress. Each sets the same filter as the page's dropdown.
function renderSubnav() {
  if (!data) return;
  const grades = data.lists.grades || [];
  const items = (key, current, list) => list.map(([value, label]) => `<button class="ws-sub${value === current ? ' chosen' : ''}" data-sub="${key}" data-value="${esc(value)}" aria-current="${value === current}" type="button">${esc(label)}</button>`).join('');
  const fill = (page, html) => { const n = $('#subnav-' + page); if (n) n.innerHTML = html; };
  const years = [['recruit', data.funnel ? `${dashYear(data.funnel.programYear)} · Recruiting` : 'Recruiting']]
    .concat(data.inSession ? [['session', `${dashYear(data.inSession.programYear)} · In session`]] : []);
  fill('overview', items('year', funnelYear, years));
  const byGrade = [['all', 'All grades']].concat(grades.map(g => [g, g + ' grade']));
  fill('applications', items('app-grade', $('#application-grade').value, byGrade));
  fill('fellows', items('fellow-grade', $('#fellow-grade').value, byGrade));
  fill('followups', items('task-status', $('#task-status').value, [['open', 'Open'], ['Needs follow-up', 'Needs follow-up'], ['In progress', 'In progress'], ['Complete', 'Complete']]));
  fill('planning', items('plan-view', planView, [['week', 'This week'], ['weekly', 'Weekly plan'], ['strategy', 'Strategy'], ['slides', 'Slides']]));
}

function applySubnav(key, value) {
  if (key === 'year') { funnelYear = value; funnelGrade = ''; navigate('overview'); renderGoals(); }
  else if (key === 'app-grade') { $('#application-grade').value = value; navigate('applications'); renderApplications(); }
  else if (key === 'fellow-grade') { $('#fellow-grade').value = value; navigate('fellows'); renderFellows(); }
  else if (key === 'task-status') { $('#task-status').value = value; navigate('followups'); renderFollowUps(); }
  else if (key === 'plan-view') { planView = value; navigate('planning'); renderPlanning(); }
  renderSubnav();
}
$$('[data-staff-tab]').forEach(b => b.addEventListener('click', () => navigate(b.dataset.staffTab)));
$$('[data-jump]').forEach(b => b.addEventListener('click', () => navigate(b.dataset.jump)));

/* ---------- loading ---------- */

const clock = d => d.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});

// opts.copy: this is the Firebase copy and RAM HQ's answer is on its way.
function load(next, apiFn, opts = {}) {
  data = next; if (apiFn) api = apiFn;
  if (opts.readCopy) readCopy = opts.readCopy;
  if (opts.watchCopy) watchCopy = opts.watchCopy;
  if (!opts.copy) schoolCopy = null;   // re-read the schools' copy next time
  const me = data.me || {};
  $('#ws-me-name').textContent = me.name || '';
  $('#ws-me-role').textContent = me.role ? `${me.role}${me.role === 'Admin' ? ' · can set and release decisions' : ''}` : '';
  $('#ws-loaded').textContent = opts.copy ? `Copy from ${data.copiedAt ? clock(data.copiedAt) : 'Firebase'} · checking RAM HQ…` : 'Loaded ' + clock(new Date());
  const years = [...new Set(data.students.map(s => s.year).filter(Boolean))].sort();
  options($('#fellow-year'), years); options($('#application-year'), years);
  options($('#application-grade'), data.lists.grades || []); options($('#fellow-grade'), data.lists.grades || []);
  options($('#ws-bulk-status'), data.lists.applicationStatus); options($('#ws-bulk-decision'), data.lists.decision);
  $('#ws-bulk-admin').hidden = me.role !== 'Admin';   // decisions are Admin-only
  options($('#application-status'), data.lists.applicationStatus);
  options($('#application-decision'), data.lists.decision, 3);
  options($('#schools-status'), data.lists.partnershipStatuses, 2);
  renderAll();
  txWatch();
  if (!opts.copy) loadTexts(true);
  if (api && !planFresh && !planFetch) { if (!plan) plan = cachedPlan(); fetchPlan(); }   // ready before Planning opens
}

function reset(forget) {
  txReset();
  data = null; current = null; readCopy = null; watchCopy = null; schoolCopy = null; editingGoals = false; plan = null; planEditing = null; planFresh = false; closeDrawer();
  if (forget) try { localStorage.removeItem(PLAN_CACHE); } catch (e) { /* nothing kept */ }
  ['#ws-goals', '#workspace-metrics', '#workspace-pipeline', '#workspace-priority-list', '#workspace-recent', '#prospects-body', '#applications-body', '#fellows-body', '#workspace-tasks', '#schools-body']
    .forEach(s => { const n = $(s); if (n) n.replaceChildren(); });
}

async function refresh(quiet) {
  if (!api) return;
  const b = $('#ws-refresh'); b.disabled = true;
  try { load(await api('load')); if (!quiet) feedback('Up to date with RAM HQ.'); }
  catch (e) { feedback(e.message, true); }
  b.disabled = false;
}
$('#ws-refresh').addEventListener('click', () => refresh());

function renderAll() { if (!data) return; renderGoals(); renderOverview(); renderProspects(); renderApplications(); renderFellows(); renderFollowUps(); renderSchools(); renderSubnav(); }

// A name that opens the record. Every list and table uses these.
const studentLink = s => `<button class="ws-name" data-open-student="${esc(s.id)}" type="button">${esc(nameOf(s))}</button>`;
const schoolLink = name => `<button class="ws-name" data-open-school="${esc(name)}" type="button">${esc(name)}</button>`;

/* ---------- recruitment funnel ---------- */

// Like the recruitment funnel sheet: seats and returning Fellows for each grade
// and campus (set by Admins, saved on the GOALS tab) give the goal for new
// students; the pipeline counts come from MASTER (Staff.gs works out each
// student's grade for the recruitment year and their campus).
let funnelCampus = 'all', funnelGrade = '', funnelYear = 'recruit';   // 'recruit' (2027-2028) or 'session' (2026-2027)
const STAGES = [['prospects', 'Prospects this Year', 'Referred, asked for info, or applied'], ['applied', 'Applied', 'Submitted an application'],
  ['admitted', 'Admitted', 'Offered a spot'], ['onboarded', 'Onboarded', 'Finished onboarding']];
const sum = list => list.reduce((a, b) => a + (Number(b) || 0), 0);
const num = n => (Number(n) || 0).toLocaleString('en-US');
const pctOf = (n, goal) => goal ? Math.round(n / goal * 100) : null;
const dashYear = y => String(y || '').replace('-', '–');

function funnelRow(grade, campus) {
  const f = data.funnel, t = f.targets[grade] || {}, camps = campus === 'all' ? f.campuses : [campus];
  const seats = c => Number(t[c]?.capacity) || 0, back = c => Number(t[c]?.returning) || 0;
  const list = data.students.filter(s => s.recruitGrade === grade && (campus === 'all' || s.campus === campus));
  const r = {grade, capacity: Object.fromEntries(f.campuses.map(c => [c, seats(c)])), seats: sum(camps.map(seats)), returning: sum(camps.map(back)),
    goal: sum(camps.map(c => Math.max(0, seats(c) - back(c)))), prospects: list.length, open: list.filter(s => !s.applied).length, applied: list.filter(s => s.applied).length,
    admitted: list.filter(s => /^admitted$/i.test(s.decision)).length, onboarded: list.filter(s => FELLOW_STATUSES.includes(s.ramStatus)).length};
  r.needed = Math.max(0, r.goal - r.applied);
  return r;
}

function funnelTotal(rows) {
  const t = {grade: 'Total', capacity: {}};
  data.funnel.campuses.forEach(c => { t.capacity[c] = sum(rows.map(r => r.capacity[c])); });
  ['seats', 'returning', 'goal', 'prospects', 'open', 'applied', 'admitted', 'onboarded', 'needed'].forEach(k => { t[k] = sum(rows.map(r => r[k])); });
  return t;
}

// The goals section can be hidden; each person's choice is remembered in their browser.
let funnelCollapsed = (() => { try { return localStorage.getItem('bryc-ws-funnel-collapsed') === '1'; } catch (e) { return false; } })();
function setFunnelCollapsed(on) {
  funnelCollapsed = on;
  try { localStorage.setItem('bryc-ws-funnel-collapsed', on ? '1' : '0'); } catch (e) { /* private window: just this visit */ }
}
const funnelBody = html => `<div class="ws-funnel-body" id="ws-funnel-body"${funnelCollapsed ? ' hidden' : ''}>${html}</div>`;

function funnelHead(editing, summary) {
  const session = funnelYear === 'session', f = session ? data.inSession : data.funnel;
  const admin = data.me?.role === 'Admin', hasGoals = Object.keys(f.targets).length > 0;
  const button = admin && !editing ? `<button class="ws-tool-button" id="ws-edit-goals" type="button">${hasGoals ? (session ? 'Edit seats' : 'Edit goals') : (session ? 'Set seats' : 'Set goals')}</button>` : '';
  const kicker = session ? `${f.year.toUpperCase()} · ${dashYear(f.programYear)} IN SESSION` : `${f.year.toUpperCase()} RECRUITMENT FUNNEL · ${dashYear(f.programYear)}`;
  const title = editing ? (session ? 'Seats' : 'Seats and Returning Fellows') : (session ? 'Fellows Now' : 'Progress to Goal');
  const toggle = editing ? '' : `<button class="ws-tool-button" id="ws-funnel-toggle" type="button" aria-expanded="${!funnelCollapsed}" aria-controls="ws-funnel-body">${funnelCollapsed ? 'Show' : 'Hide'}<span class="ws-chevron${funnelCollapsed ? '' : ' up'}" aria-hidden="true"></span></button>`;
  const brief = funnelCollapsed && summary ? `<p class="ws-funnel-summary">${esc(summary)}</p>` : '';
  return `<div class="workspace-panel-head ws-funnel-head"><div><div class="workspace-subtitle">${esc(kicker)}</div><h3>${title}</h3>${brief}</div><div class="ws-head-actions">${button}${toggle}</div></div>`;
}

// One row of filters above the graph: the year, then the campus.
function funnelFilters(campuses) {
  const list = ['all'].concat(campuses).map(c => `<button type="button" data-funnel-campus="${esc(c)}" aria-pressed="${c === funnelCampus}">${c === 'all' ? 'All campuses' : esc(c)}</button>`).join('');
  return `<div class="ws-funnel-filters">${yearPicker()}<div class="ws-seg" role="group" aria-label="Campus">${list}</div></div>`;
}

// Which recruitment year: 2027-2028 (recruiting) or 2026-2027 (in session,
// live from the Fellowship sheet).
function yearPicker() {
  const s = data.inSession, r = data.funnel;
  if (!s) return '';
  const option = (key, text) => `<option value="${key}"${funnelYear === key ? ' selected' : ''}>${esc(text)}</option>`;
  return `<label class="ws-year-pick"><span>Year</span><select id="ws-funnel-year" aria-label="Recruitment year">${option('recruit', `${dashYear(r.programYear)} · Recruiting`)}${option('session', `${dashYear(s.programYear)} · In session${s.fellows ? ` (${num(s.fellows.total)} Fellows)` : ''}`)}</select></label>`;
}

function renderGoals() {
  const f = data.funnel, box = $('#ws-goals');
  if (!f) { box.hidden = true; return; }
  box.hidden = false;
  if (editingGoals) { if (!$('#ws-goals-form')) renderGoalsEditor(); return; }   // don't wipe what they're typing
  if (funnelYear === 'session' && !data.inSession) funnelYear = 'recruit';
  if (funnelCampus !== 'all' && !f.campuses.includes(funnelCampus)) funnelCampus = 'all';
  if (funnelYear === 'session') return renderSession();
  const rows = f.grades.map(g => funnelRow(g, funnelCampus)), total = funnelTotal(rows);
  if (funnelGrade && !f.grades.includes(funnelGrade)) funnelGrade = '';
  const focus = funnelGrade ? rows.find(r => r.grade === funnelGrade) : total;
  const where = `${funnelGrade ? funnelGrade + ' grade' : 'All grades'} · ${funnelCampus === 'all' ? 'all campuses' : funnelCampus}`;

  const summary = total.goal ? `${num(total.onboarded)} of ${num(total.goal)} onboarded · ${num(total.needed)} apps needed` : `${num(total.prospects)} prospective students · ${num(total.applied)} applied`;
  box.innerHTML = funnelHead(false, summary) + funnelBody(
    funnelFilters(f.campuses)
    + `<div class="ws-funnel-top">${funnelChart(focus, where)}${funnelStats(focus)}</div>`
    + funnelTable(rows, total) + funnelNotes());
}

/* ---------- the year in session ---------- */

// Seats (GOALS tab) against the Fellows enrolled now (the Fellowship sheet's
// Master Fellow List, read live by Staff.gs), by grade and campus.
const gradeLabel = g => { const n = Number((String(g || '').match(/\d{1,2}/) || [])[0]); return n ? n + 'th' : ''; };

function sessionRow(grade, campus) {
  const s = data.inSession, t = s.targets[grade] || {}, counts = s.fellows?.counts?.[grade] || {};
  const camps = campus === 'all' ? s.campuses : [campus], seats = c => Number(t[c]?.capacity) || 0;
  const pick = k => sum((campus === 'all' ? Object.keys(counts) : [campus]).map(c => counts[c]?.[k]));
  const r = {grade, capacity: Object.fromEntries(s.campuses.map(c => [c, seats(c)])), seats: sum(camps.map(seats)), returning: pick('returning'), fresh: pick('new')};
  r.fellows = r.returning + r.fresh;
  r.goal = Math.max(0, r.seats - r.returning);
  r.open = r.seats - r.fellows;
  r.applied = data.students.filter(x => x.year === s.programYear && x.applied && gradeLabel(x.grade) === grade && (campus === 'all' || x.campus === campus)).length;
  return r;
}

function sessionTotal(rows) {
  const t = {grade: 'Total', capacity: {}};
  data.inSession.campuses.forEach(c => { t.capacity[c] = sum(rows.map(r => r.capacity[c])); });
  ['seats', 'returning', 'fresh', 'fellows', 'goal', 'applied'].forEach(k => { t[k] = sum(rows.map(r => r[k])); });
  // A grade over capacity doesn't free seats in another grade.
  t.open = sum(rows.map(r => Math.max(0, r.open))); t.over = sum(rows.map(r => r.seats ? Math.max(0, -r.open) : 0));
  return t;
}

function renderSession() {
  const s = data.inSession, box = $('#ws-goals');
  const rows = s.grades.map(g => sessionRow(g, funnelCampus)), total = sessionTotal(rows);
  const summary = `${num(total.fellows)} Fellow${total.fellows === 1 ? '' : 's'}${total.seats ? ` · ${num(total.open)} open seats` : ''}`;
  box.innerHTML = funnelHead(false, summary) + funnelBody(
    funnelFilters(s.campuses)
    + (s.fellows ? `<div class="ws-funnel-top">${sessionChart(rows)}${sessionStats(total)}</div>` : '')
    + sessionTable(rows, total) + sessionNotes());
}

// Seats filled: returning and new Fellows stacked against each grade's seats.
function sessionChart(rows) {
  const shown = rows.filter(r => r.seats || r.fellows);
  const max = Math.max(1, ...shown.map(r => Math.max(r.seats, r.fellows)));
  const at = n => (n / max * 100).toFixed(1) + '%';
  const where = funnelCampus === 'all' ? 'All campuses' : funnelCampus;
  const body = shown.map((r, i) => {
    const status = !r.seats ? 'No seats set' : r.open >= 0 ? `${num(r.open)} open` : `${num(-r.open)} over`;
    const said = `${r.grade} grade: ${r.fellows} Fellows (${r.returning} returning, ${r.fresh} new)${r.seats ? ` in ${r.seats} seats, ${status}` : ''}`;
    return `<div class="ws-seat-name" style="grid-row:${i + 1}"><strong>${esc(r.grade)}</strong></div>
      <div class="ws-seat-bar" style="grid-row:${i + 1}" tabindex="0" role="img" aria-label="${esc(said)}">
        ${r.seats ? `<span class="ws-seat-track" style="width:${at(r.seats)}"></span>` : ''}
        <i class="ret" style="width:${at(r.returning)}"></i><i class="new" style="left:${at(r.returning)};width:${at(r.fresh)}"></i>
        <span class="ws-stage-tip" aria-hidden="true">${num(r.returning)} returning · ${num(r.fresh)} new${r.seats ? ` · ${status}` : ''}</span></div>
      <div class="ws-stage-figure" style="grid-row:${i + 1}"><strong>${num(r.fellows)}${r.seats ? `<small> of ${num(r.seats)}</small>` : ''}</strong><span>${esc(status)}</span></div>`;
  }).join('');
  return `<div class="ws-funnel-chart"><div class="ws-funnel-chart-head"><div><strong>Seats Filled</strong><span>${esc(where)} · by grade</span></div>
    <div class="ws-legend" aria-hidden="true"><span><i class="ret"></i>Returning</span><span><i class="new"></i>New</span><span><i class="open"></i>Open seats</span></div></div>
    <div class="ws-seat-plot">${body || '<p class="ws-empty-line">No Fellows yet.</p>'}</div></div>`;
}

function sessionStats(t) {
  const full = t.seats ? Math.round(t.fellows / t.seats * 100) : null, met = pctOf(t.fresh, t.goal);
  return `<div class="ws-funnel-stats">
    <div class="ws-stat"><span>Open seats</span><strong>${t.seats ? num(t.open) : '–'}</strong><small>${t.seats ? `${num(t.fellows)} Fellow${t.fellows === 1 ? '' : 's'} in ${num(t.seats)} seats (${full}% full)${t.over ? `. ${num(t.over)} over capacity in some grades.` : ''}` : 'Set seats to see this'}</small></div>
    <div class="ws-stat"><span>New-Fellow goal</span><strong>${t.goal ? met + '%' : '–'}</strong><small>${num(t.fresh)} new Fellow${t.fresh === 1 ? '' : 's'}${t.goal ? ` of ${num(t.goal)} (seats minus returning)` : ''}</small>${t.goal ? `<i class="ws-stat-meter"><b style="width:${Math.min(100, met)}%"></b></i>` : ''}</div>
  </div>`;
}

function sessionTable(rows, total) {
  const s = data.inSession, all = funnelCampus === 'all';
  const capacity = all ? s.campuses.map(c => [c, r => r.capacity[c]]).concat([['Total', r => r.seats]]) : [['Seats', r => r.seats]];
  const open = r => !r.seats ? '<span class="ws-dash">–</span>' : r.open < 0 ? `<span class="ws-over">${num(-r.open)} over</span>` : num(r.open);
  const met = r => r.goal ? `<div class="ws-cell-meter"><span>${pctOf(r.fresh, r.goal)}%</span><i><b style="width:${Math.min(100, pctOf(r.fresh, r.goal))}%"></b></i></div>` : '<span class="ws-dash">–</span>';
  const cells = (r, isTotal) => capacity.map(([, get], i) => `<td class="${i === 0 ? 'g-start' : ''}">${num(get(r))}</td>`).join('')
    + `<td class="g-start">${num(r.returning)}</td><td>${num(r.fresh)}</td><td><strong>${num(r.fellows)}</strong></td>`
    + `<td class="g-start">${r.seats ? num(r.goal) : '<span class="ws-dash">–</span>'}</td><td class="ws-pct">${met(r)}</td>`
    + `<td class="g-start">${isTotal ? (r.seats ? num(r.open) + (r.over ? `<small class="ws-over"> +${num(r.over)} over</small>` : '') : '<span class="ws-dash">–</span>') : open(r)}</td><td class="g-start">${num(r.applied)}</td>`;
  return `<div class="workspace-table-wrap ws-funnel-wrap"><table class="workspace-table ws-funnel-table">
    <thead><tr class="ws-group-row"><th></th><th class="g-start" colspan="${capacity.length}">Capacity</th><th class="g-start" colspan="3">Fellows Now</th><th class="g-start" colspan="2">New-Fellow goal</th><th class="g-start">Seats</th><th class="g-start">Mid-year</th></tr>
    <tr><th>Grade</th>${capacity.map(([label], i) => `<th class="${i === 0 ? 'g-start' : ''}">${esc(label)}</th>`).join('')}<th class="g-start">Returning</th><th>New</th><th>Total</th><th class="g-start">Goal</th><th>Goal complete</th><th class="g-start">Open</th><th class="g-start">Applied</th></tr></thead>
    <tbody>${rows.map(r => `<tr><th scope="row">${esc(r.grade)}</th>${cells(r)}</tr>`).join('')}</tbody>
    <tfoot><tr class="ws-total"><th scope="row">Total</th>${cells(total, true)}</tr></tfoot></table></div>`;
}

function sessionNotes() {
  const s = data.inSession, admin = data.me?.role === 'Admin', notes = [];
  if (s.error) notes.push(`<p class="ws-note-warning">${esc(s.error)} Fellows Now can't be shown until it can be read.</p>`);
  else if (s.fellows) {
    const when = new Date(s.fellows.readAt);
    notes.push(`Fellows Now comes live from the ${s.year} BRYC Fellowship sheet (Master Fellow List)${isNaN(when) ? '' : ', read ' + fmt(s.fellows.readAt) + ' at ' + clock(when)}. Dismissed Fellows drop off the next time the workspace loads.`);
    const noCampus = sum(Object.values(s.fellows.counts).map(g => (g[''] ? g[''].returning + g[''].new : 0)));
    if (noCampus) notes.push(`${num(noCampus)} Fellow${noCampus === 1 ? ' has' : 's have'} no campus on the Master Fellow List, so ${noCampus === 1 ? 'they count' : 'they count'} only under All campuses.`);
  }
  notes.push('The new-Fellow goal is seats minus returning Fellows. Mid-year applied counts ' + dashYear(s.programYear) + ' applications that came through the new site.');
  if (Object.keys(s.targets).length) notes.push(`Seats set${s.updatedBy ? ' by ' + s.updatedBy : ''}${s.updated ? ' on ' + fmt(s.updated) : ''}.`);
  else notes.push(admin ? 'Set each grade\'s seats to see open seats and the new-Fellow goal.' : 'A RAM administrator can set each grade\'s seats.');
  return `<div class="ws-goals-note">${notes.map(n => n.startsWith('<p') ? n : `<p>${esc(n)}</p>`).join('')}</div>`;
}

// Where we are in the process: one bar per stage, on one scale, with the goal marked.
function funnelChart(r, where) {
  const max = Math.max(1, r.goal, ...STAGES.map(([k]) => r[k]));
  const at = n => (n / max * 100).toFixed(1) + '%';
  const rows = STAGES.map(([k, name, note], i) => {
    const n = r[k], share = pctOf(n, r.goal);
    const waiting = k === 'prospects' ? `${num(r.open)} haven't applied` : '';
    const said = `${name}: ${n}${r.goal ? `, ${share} percent of the goal of ${r.goal}` : ''}${waiting ? '. ' + waiting : ''}`;
    return `<div class="ws-stage-name r${i + 1}"><strong>${name}</strong><small>${note}</small></div>
      <div class="ws-stage-bar r${i + 1}" tabindex="0" role="img" aria-label="${esc(said)}"><i class="s${i + 1}" style="width:${at(n)}"></i><span class="ws-stage-tip" aria-hidden="true">${num(n)}${r.goal ? ` · ${share}% of goal` : ''}${waiting ? ' · ' + waiting : ''}</span></div>
      <div class="ws-stage-figure r${i + 1}"><strong>${num(n)}</strong>${waiting ? `<span>${waiting}</span>` : r.goal ? `<span>${share}% of goal</span>` : ''}</div>`;
  }).join('');
  const goal = r.goal ? `<div class="ws-goal-mark" aria-hidden="true"><i style="left:${at(r.goal)}"></i><span style="left:${at(r.goal)}">Goal ${num(r.goal)}</span></div>` : '';
  return `<div class="ws-funnel-chart"><div class="ws-funnel-chart-head"><div><strong>Where We Are</strong><span>${esc(where)}</span></div>${funnelGrade ? '<button class="workspace-text-button" id="ws-funnel-all" type="button">Show all grades</button>' : ''}</div>
    <div class="ws-funnel-plot${r.goal ? ' has-goal' : ''}">${rows}${goal}</div></div>`;
}

function funnelStats(r) {
  const done = pctOf(r.onboarded, r.goal);
  return `<div class="ws-funnel-stats">
    <div class="ws-stat"><span>Apps needed</span><strong>${r.goal ? num(r.needed) : '–'}</strong><small>${r.goal ? (r.needed ? `More applications to reach the goal of ${num(r.goal)}` : `Applications have reached the goal of ${num(r.goal)}`) : 'Set goals to see this'}</small><small class="ws-stat-pool">${num(r.open)} prospect${r.open === 1 ? ' hasn\'t' : 's haven\'t'} applied yet</small></div>
    <div class="ws-stat"><span>Onboarding complete</span><strong>${r.goal ? done + '%' : '–'}</strong><small>${r.goal ? `${num(r.onboarded)} of ${num(r.goal)} new Fellows` : `${num(r.onboarded)} onboarded so far`}</small>${r.goal ? `<i class="ws-stat-meter"><b style="width:${Math.min(100, done)}%"></b></i>` : ''}</div>
  </div>`;
}

function funnelTable(rows, total) {
  const f = data.funnel, all = funnelCampus === 'all';
  const capacity = all ? f.campuses.map(c => [c, r => r.capacity[c]]).concat([['Total', r => r.seats]]) : [['Seats', r => r.seats]];
  const pctCell = r => r.goal ? `<div class="ws-cell-meter"><span>${pctOf(r.onboarded, r.goal)}%</span><i><b style="width:${Math.min(100, pctOf(r.onboarded, r.goal))}%"></b></i></div>` : '<span class="ws-dash">–</span>';
  const cells = r => capacity.map(([, get], i) => `<td class="${i === 0 ? 'g-start' : ''}">${num(get(r))}</td>`).join('')
    + `<td class="g-start">${num(r.returning)}</td><td><strong>${num(r.goal)}</strong></td>`
    + `<td class="g-start">${num(r.prospects)}</td><td>${num(r.open)}</td><td>${num(r.applied)}</td><td>${num(r.admitted)}</td>`
    + `<td class="g-start">${num(r.onboarded)}</td><td>${r.goal ? num(r.needed) : '<span class="ws-dash">–</span>'}</td><td class="ws-pct">${pctCell(r)}</td>`;
  const body = rows.map(r => `<tr class="${r.grade === funnelGrade ? 'chosen' : ''}"><th scope="row"><button class="ws-grade" data-funnel-grade="${esc(r.grade)}" aria-pressed="${r.grade === funnelGrade}" type="button" title="Show ${esc(r.grade)} grade in the graph">${esc(r.grade)}</button></th>${cells(r)}</tr>`).join('');
  return `<div class="workspace-table-wrap ws-funnel-wrap"><table class="workspace-table ws-funnel-table">
    <thead><tr class="ws-group-row"><th></th><th class="g-start" colspan="${capacity.length}">Capacity</th><th class="g-start" colspan="2">Goal</th><th class="g-start" colspan="4">Pipeline</th><th class="g-start" colspan="3">Outcome</th></tr>
    <tr><th>Grade</th>${capacity.map(([label], i) => `<th class="${i === 0 ? 'g-start' : ''}">${esc(label)}</th>`).join('')}<th class="g-start">Returning</th><th>New Fellows</th><th class="g-start">Prospects this Year</th><th>Haven't applied</th><th>Applied</th><th>Admitted</th><th class="g-start">Onboarded</th><th>Apps needed</th><th>Onboarding complete</th></tr></thead>
    <tbody>${body}</tbody><tfoot><tr class="ws-total"><th scope="row">Total</th>${cells(total)}</tr></tfoot></table></div>`;
}

function funnelNotes() {
  const f = data.funnel, admin = data.me?.role === 'Admin', counted = data.students.filter(s => s.recruitGrade);
  const notes = ['Prospects this Year counts every prospective student who was referred, asked for more information, or applied, so it never goes down. Haven\'t applied is the part of that you can still get to apply. Referral and Get more info forms give the current grade, so those prospective students count in the grade they\'ll be in for ' + dashYear(f.programYear) + '. Click a grade to see it in the graph.'];
  const other = data.students.length - counted.length;
  if (other) notes.push(`${num(other)} prospective student${other === 1 ? ' isn\'t' : 's aren\'t'} counted: they applied for another school year, or won't be in 8th–12th grade in ${dashYear(f.programYear)}.`);
  const noCampus = counted.filter(s => !s.campus).length;
  if (noCampus) notes.push(`${num(noCampus)} prospective student${noCampus === 1 ? ' has' : 's have'} no campus yet, so they count only under All campuses. Set the BRYC Campus for their school on the Schools tab in RAM HQ, or on their record.`);
  if (Object.keys(f.targets).length) notes.push(`Seats and returning Fellows set${f.updatedBy ? ' by ' + f.updatedBy : ''}${f.updated ? ' on ' + fmt(f.updated) : ''}.`);
  else notes.push(admin ? 'Set each grade\'s seats and returning Fellows to see goals.' : 'A RAM administrator can set each grade\'s seats and returning Fellows.');
  return `<div class="ws-goals-note">${notes.map(n => `<p>${esc(n)}</p>`).join('')}</div>`;
}

// Admins: seats and returning Fellows for each grade and campus.
function renderGoalsEditor() {
  const session = funnelYear === 'session', f = session ? data.inSession : data.funnel, box = $('#ws-goals');
  const kinds = session ? [['capacity', 'Capacity (seats)']] : [['capacity', 'Capacity (seats)'], ['returning', 'Returning Fellows']];
  const liveReturning = (g, c) => Number(f.fellows?.counts?.[g]?.[c]?.returning) || 0;
  const value = (g, c, k) => Number(f.targets[g]?.[c]?.[k]) || '';
  const inputs = g => kinds.map(([k]) => f.campuses.map((c, i) => `<td class="${i === 0 ? 'g-start' : ''}"><input aria-label="${esc(`${g} grade ${c} ${k}`)}" data-grade="${esc(g)}" data-campus="${esc(c)}" data-kind="${k}" inputmode="numeric" maxlength="5" value="${value(g, c, k)}" placeholder="0"></td>`).join('')).join('');
  box.innerHTML = funnelHead(true) + `<form class="ws-goals-form" id="ws-goals-form" novalidate>
    <p class="ws-goals-help">${session ? `Enter the seats at each campus for ${esc(dashYear(f.programYear))}. Returning and new Fellows come live from the Fellowship sheet, so the goal for new Fellows updates on its own.` : 'For each grade, enter the seats at each campus and how many Fellows are returning. The goal for new Fellows is seats minus returning Fellows.'}</p>
    <div class="workspace-table-wrap ws-funnel-wrap"><table class="workspace-table ws-funnel-table ws-goals-edit">
      <thead><tr class="ws-group-row"><th></th>${kinds.map(([, label]) => `<th class="g-start" colspan="${f.campuses.length}">${label}</th>`).join('')}<th class="g-start">Goal</th></tr>
      <tr><th>Grade</th>${kinds.map(() => f.campuses.map((c, i) => `<th class="${i === 0 ? 'g-start' : ''}">${esc(c)}</th>`).join('')).join('')}<th class="g-start">New Fellows</th></tr></thead>
      <tbody>${f.grades.map(g => `<tr><th scope="row">${esc(g)}</th>${inputs(g)}<td class="g-start ws-goal-preview" data-goal="${esc(g)}"></td></tr>`).join('')}</tbody>
      <tfoot><tr class="ws-total"><th scope="row">Total</th>${kinds.map(([k]) => f.campuses.map((c, i) => `<td class="${i === 0 ? 'g-start' : ''}" data-total="${k}|${esc(c)}"></td>`).join('')).join('')}<td class="g-start" data-total="goal"></td></tr></tfoot>
    </table></div>
    <div class="ws-goals-actions"><button class="btn btn-primary" type="submit">Save goals</button><button class="btn btn-secondary" id="ws-goals-cancel" type="button">Cancel</button><p class="ws-form-msg" role="status"></p></div></form>`;
  const form = $('#ws-goals-form');
  const read = el => Number(String(el.value).replace(/,/g, '')) || 0;
  const update = () => {
    let all = 0;
    f.grades.forEach(g => {
      const back = c => session ? liveReturning(g, c) : read(form.querySelector(`[data-grade="${g}"][data-campus="${c}"][data-kind="returning"]`));
      const goal = sum(f.campuses.map(c => Math.max(0, read(form.querySelector(`[data-grade="${g}"][data-campus="${c}"][data-kind="capacity"]`)) - back(c))));
      form.querySelector(`[data-goal="${g}"]`).textContent = num(goal); all += goal;
    });
    kinds.forEach(([k]) => f.campuses.forEach(c => { form.querySelector(`[data-total="${k}|${c}"]`).textContent = num(sum([...form.querySelectorAll(`[data-campus="${c}"][data-kind="${k}"]`)].map(read))); }));
    form.querySelector('[data-total="goal"]').textContent = num(all);
    form.querySelector('.ws-form-msg').textContent = '';
  };
  form.addEventListener('input', update); update();
  form.addEventListener('submit', saveGoals);
  form.querySelector('input').focus();
}

async function saveGoals(e) {
  e.preventDefault();
  const form = e.target, msg = form.querySelector('.ws-form-msg'), b = form.querySelector('[type="submit"]');
  const targets = {};
  form.querySelectorAll('input[data-grade]').forEach(el => {
    const {grade, campus, kind} = el.dataset;
    ((targets[grade] = targets[grade] || {})[campus] = targets[grade][campus] || {})[kind] = el.value.trim();
  });
  b.disabled = true; msg.textContent = 'Saving to RAM HQ…';
  const year = funnelYear === 'session' ? data.inSession.year : undefined;
  try { const out = await api('saveGoals', {targets, year}); editingGoals = false; load(out); feedback(year ? 'Seats saved.' : 'Goals saved.'); }
  catch (err) { msg.textContent = err.message; b.disabled = false; }
}

/* ---------- overview ---------- */

function renderOverview() {
  const o = data.overview;
  const cards = [['Referrals', o.referrals, 'Prospective students someone referred'], ['Get more info', o.inquiries, 'Interest forms'], ['Applications', o.applications, 'Submitted applications'],
    ['Awaiting a decision', o.awaitingReview, 'Applied, no decision yet'], ['Decisions to release', o.toRelease, 'Decided, family not told yet'], ['Admitted', o.admitted, 'Offered a spot'],
    ['Fellows', o.fellows ?? o.onboarded, 'Finished onboarding'], ['Income verification', o.incomePending, 'Still waiting on families']];
  $('#workspace-metrics').innerHTML = cards.map(([t, v, n]) => `<div class="workspace-metric"><span>${esc(t)}</span><strong>${Number(v) || 0}</strong><small>${esc(n)}</small></div>`).join('');
  const total = Math.max(1, o.students);
  $('#workspace-pipeline').innerHTML = o.pipeline.length ? o.pipeline.map(p => `<button class="ws-pipeline" data-jump-status="${esc(p.status)}" type="button"><div><span>${esc(p.status)}</span><strong>${p.count}</strong></div><div class="ws-pipeline-track"><i style="width:${Math.round(p.count / total * 100)}%"></i></div></button>`).join('')
    : '<p class="ws-empty-line">No one in MASTER yet.</p>';
  $('#workspace-priority-list').innerHTML = followUpsSorted().filter(f => f.progress !== 'Complete').slice(0, 6).map(followRow).join('') || '<p class="ws-empty-line">Nothing waiting. Nice work.</p>';
  const recent = data.students.filter(s => s.lastActivity).sort((a, b) => (a.lastActivity < b.lastActivity ? 1 : -1)).slice(0, 6);
  $('#workspace-recent').innerHTML = recent.map(s => `<div class="ws-list-row"><div>${studentLink(s)}<small>${esc([s.school, s.grade].filter(Boolean).join(' · '))} · ${esc(fmt(s.lastActivity))}</small></div><div class="ws-row-end">${badge(s.ramStatus, statusKind(s.ramStatus))}<button class="workspace-row-button" data-open-student="${esc(s.id)}" type="button">Open →</button></div></div>`).join('')
    || '<p class="ws-empty-line">No activity yet.</p>';
}

// A pipeline status opens the tab with those students.
function jumpToStatus(status) {
  if (['Referred', 'Prospect'].includes(status)) {
    $('#prospect-search').value = ''; $('#prospect-kind').value = status; navigate('prospects'); renderProspects();
  } else if (FELLOW_STATUSES.includes(status)) {
    $('#fellow-search').value = ''; $('#fellow-year').value = 'all'; $('#fellow-status').value = status; navigate('fellows'); renderFellows();
  } else {
    const dec = $('#application-decision'), root = status.toLowerCase().slice(0, 6);
    ['#application-search'].forEach(sel => { $(sel).value = ''; }); $('#application-status').value = 'all'; $('#application-year').value = 'all';
    dec.value = status === 'Applicant' ? 'none' : ([...dec.options].find(o => o.value.toLowerCase().startsWith(root))?.value || 'all');
    navigate('applications'); renderApplications();
  }
}

/* ---------- prospects, applications, and Fellows ---------- */

function cameIn(s) {
  const [who, role] = String(s.referredBy || '').split(', ');
  return [s.referral && `Referred${who ? ' by ' + esc(who) + (role ? ` (${esc(role)})` : '') : ''}<small>${esc(fmt(s.referral))}</small>`,
    s.inquiry && `Get more info<small>${esc(fmt(s.inquiry))}</small>`].filter(Boolean).join('') || esc(s.source);
}

function renderProspects() {
  const q = $('#prospect-search').value, kind = $('#prospect-kind').value;
  const all = data.students.filter(s => !s.applied);
  const latest = s => [s.referral, s.inquiry].filter(Boolean).sort().pop() || '';
  const rows = all.filter(s => find(q, nameOf(s), s.id, s.school, s.guardian, s.referredBy) && (kind === 'all' || s.ramStatus === kind))
    .sort((a, b) => (latest(a) < latest(b) ? 1 : -1));
  $('#prospects-body').innerHTML = rows.map(s => `<tr><td>${studentLink(s)}<small>${esc(s.id)}</small></td><td>${esc(s.school)}<small>${esc(s.grade)}</small></td><td>${cameIn(s)}</td><td>${badge(s.ramStatus || 'Not set', statusKind(s.ramStatus))}</td><td>${esc(s.nextAction === 'No Action' ? '' : s.nextAction)}</td><td><button class="workspace-row-button" data-open-student="${esc(s.id)}" type="button">Open →</button></td></tr>`).join('')
    || '<tr><td class="ws-no-results" colspan="6">No prospects or referrals match.</td></tr>';
  // The list is only who hasn't applied; the year's total stays in the count.
  const year = data.students.filter(s => s.referral || s.inquiry), applied = year.filter(s => s.applied).length;
  $('#prospects-count').textContent = `${rows.length} of ${all.length} who haven't applied yet. ${num(year.length)} prospects and referrals this year in all; ${num(applied)} ${applied === 1 ? 'has' : 'have'} applied and moved to Applications.`;
}

// Applications checked for a bulk status update. Only rows on screen stay checked.
let picked = new Set();

function renderApplications() {
  const q = $('#application-search').value, status = $('#application-status').value, dec = $('#application-decision').value, year = $('#application-year').value, grade = $('#application-grade').value;
  const all = data.students.filter(s => s.applied);
  const rows = all.filter(s => find(q, nameOf(s), s.id, s.school) && (status === 'all' || s.appStatus === status) && (year === 'all' || s.year === year)
    && (grade === 'all' || gradeLabel(s.grade) === grade)
    && (dec === 'all' || (dec === 'none' && !s.decision) || (dec === 'unreleased' && s.decision && !s.released) || s.decision === dec))
    .sort((a, b) => (a.applied < b.applied ? 1 : -1));
  const shown = new Set(rows.map(s => s.id));
  picked = new Set([...picked].filter(id => shown.has(id)));
  $('#applications-body').innerHTML = rows.map(s => `<tr class="${picked.has(s.id) ? 'picked' : ''}"><td class="ws-pick-cell"><input class="ws-pick" data-pick="${esc(s.id)}" type="checkbox" ${picked.has(s.id) ? 'checked' : ''} aria-label="Select ${esc(nameOf(s))}"></td><td>${studentLink(s)}<small>${esc(s.id)}</small></td><td>${esc(gradeLabel(s.grade) || s.grade)}</td><td>${esc(s.school)}</td><td>${esc(fmt(s.applied))}</td><td>${badge(s.appStatus || 'Not set')}</td><td>${s.decision ? badge(s.decision, statusKind(s.decision)) + `<small>${s.released ? 'Released' : 'Not released'}</small>` : '<small>No decision yet</small>'}</td><td><button class="workspace-row-button" data-open-student="${esc(s.id)}" type="button">Review →</button></td></tr>`).join('')
    || '<tr><td class="ws-no-results" colspan="8">No applications match.</td></tr>';
  $('#applications-count').textContent = `${rows.length} of ${all.length} applications`;
  renderBulk(rows.length);
}

function renderBulk(shown) {
  const n = picked.size, all = $('#ws-pick-all');
  $('#ws-bulk').hidden = !n;
  $('#ws-bulk-count').textContent = `${n} selected`;
  all.checked = n > 0 && n === shown; all.indeterminate = n > 0 && n < shown;
}

// kind: 'status' (Application Status), 'decision' (set, not released), or 'release' (Admins).
async function applyBulk(kind) {
  const msg = $('#ws-bulk-msg'), ids = [...picked], n = ids.length, apps = `${n} application${n === 1 ? '' : 's'}`;
  const plural = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
  let changes, ask;
  if (kind === 'status') {
    const status = $('#ws-bulk-status').value;
    if (!status) { msg.textContent = 'Choose a status first.'; return; }
    changes = {'Application Status': status};
    ask = `Set the application status to "${status}" for ${apps}? Families are emailed the same way as when you change one at a time (for example, when an application moves to Under review).`;
  } else if (kind === 'decision') {
    const decision = $('#ws-bulk-decision').value;
    if (!decision) { msg.textContent = 'Choose a decision first.'; return; }
    changes = {Decision: decision};
    ask = `Set the decision to "${decision}" for ${apps}? Families won't see it until you release it.`;
  } else {
    const without = ids.filter(id => !data.students.find(s => s.id === id)?.decision).length;
    if (without === n) { msg.textContent = 'None of these has a decision yet. Set one first.'; return; }
    changes = {'Decision Released': true};
    ask = `Release decisions for ${plural(n - without, 'application')}? Each family gets an email that a decision is ready in their portal, and admitted families also get their next steps.${without ? ` ${plural(without, 'selected application')} with no decision yet will be skipped.` : ''}`;
  }
  if (!confirm(ask)) return;
  $$('#ws-bulk button').forEach(b => { b.disabled = true; }); msg.textContent = 'Saving to RAM HQ…';
  try {
    const out = await api('updateStudents', {brycIds: ids, changes});
    picked.clear(); $('#ws-bulk-status').value = ''; $('#ws-bulk-decision').value = ''; msg.textContent = '';
    load(out);
    const value = Object.values(changes)[0];
    feedback(kind === 'status' ? `Updated ${plural(out.updated, 'application')} to ${value}.${out.unchanged ? ` ${out.unchanged} already had that status.` : ''}`
      : kind === 'decision' ? `Set ${plural(out.updated, 'decision')} to ${value}. ${out.updated === 1 ? "It isn't" : "They aren't"} released to families yet.${out.unchanged ? ` ${out.unchanged} already had that decision.` : ''}`
      : `Released ${plural(out.updated, 'decision')}. Families are being emailed.${out.unchanged ? ` ${out.unchanged} ${out.unchanged === 1 ? 'was' : 'were'} already released.` : ''}${out.noDecision ? ` ${out.noDecision} had no decision yet.` : ''}`);
  } catch (err) { msg.textContent = err.message; }
  $$('#ws-bulk button').forEach(b => { b.disabled = false; });
}

function renderFellows() {
  const q = $('#fellow-search').value, status = $('#fellow-status').value, year = $('#fellow-year').value, grade = $('#fellow-grade').value;
  const all = data.students.filter(s => FELLOW_STATUSES.includes(s.ramStatus));
  const rows = all.filter(s => find(q, nameOf(s), s.id, s.school, s.guardian) && (status === 'all' || s.ramStatus === status) && (year === 'all' || s.year === year)
    && (grade === 'all' || gradeLabel(s.grade) === grade))
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const income = s => /^y/i.test(s.incomeRequired) ? esc(s.incomeStatus || 'Not started') : 'Not required';
  $('#fellows-body').innerHTML = rows.map(s => `<tr><td>${studentLink(s)}<small>${esc(s.id)}</small></td><td>${esc(gradeLabel(s.grade) || s.grade)}</td><td>${esc(s.school)}</td><td>${esc(s.year)}</td><td>${esc(fmt(s.onboarded) || 'Complete')}</td><td>${income(s)}</td><td>${badge(s.ramStatus, statusKind(s.ramStatus))}</td><td><button class="workspace-row-button" data-open-student="${esc(s.id)}" type="button">Open →</button></td></tr>`).join('')
    || `<tr><td class="ws-no-results" colspan="8">${all.length ? 'No Fellows match.' : 'No Fellows yet. Prospective students show here once they finish onboarding.'}</td></tr>`;
  $('#fellows-count').textContent = `${rows.length} of ${all.length} Fellows`;
}

/* ---------- follow-ups ---------- */

function followUpsSorted() {
  return data.followUps.slice().sort((a, b) => {
    const da = a.kind === 'school' ? a.due : a.since, db = b.kind === 'school' ? b.due : b.since;
    return (da || '9') < (db || '9') ? -1 : 1;
  });
}

// "Jordan Sample · Applicant · since Nov 30" with the name opening the record.
function followWho(f) {
  if (f.kind === 'school') return `${schoolLink(f.school)}${f.contact ? ' · ' + esc(f.contact) : ''} · due ${esc(fmt(f.due))}`;
  return `${studentLink({id: f.id, first: f.name})} · ${esc(f.status)}${f.since && f.progress !== 'Complete' ? ' · since ' + esc(fmt(f.since)) : ''}`;
}

function followRow(f) {
  const late = f.kind === 'school' && f.due && f.due.slice(0, 10) < today();
  const tag = (f.progress === 'In progress' ? badge('In progress') : '') + (f.kind === 'school' ? (late ? badge('Overdue', 'pink') : badge('School')) : f.custom ? badge('Typed by the team') : '');
  const open = f.kind === 'school' ? `data-open-school="${esc(f.school)}"` : `data-open-student="${esc(f.id)}"`;
  return `<div class="ws-list-row"><div><strong>${esc(f.action)}</strong><small class="ws-who">${followWho(f)}</small></div><div class="ws-row-end">${tag}<button class="workspace-row-button" ${open} type="button">Open →</button></div></div>`;
}

const PROGRESS = ['Needs follow-up', 'In progress', 'Complete'];
const progressKind = p => p === 'Complete' ? 'done' : p === 'In progress' ? 'doing' : 'todo';

function renderFollowUps() {
  const q = $('#task-search').value, kind = $('#task-kind').value, show = $('#task-status').value;
  const rows = followUpsSorted().filter(f => (kind === 'all' || f.kind === kind) && find(q, f.action, f.name, f.school, f.contact, f.status)
    && (show === 'all' || (show === 'open' ? f.progress !== 'Complete' : f.progress === show)));
  if (show === 'Complete') rows.sort((a, b) => ((a.updated || a.due || '') < (b.updated || b.due || '') ? 1 : -1));
  $('#workspace-tasks').innerHTML = rows.map(f => {
    const who = f.kind === 'school' ? f.school : f.name;
    const control = f.history
      ? `<span class="ws-progress-done">Complete${f.updated ? ' · ' + esc(fmt(f.updated)) : ''}</span>`
      : `<select class="ws-progress ${progressKind(f.progress)}" aria-label="${esc(`Follow-up progress: ${f.action}, ${who}`)}" data-kind="${f.kind}" ${f.kind === 'school' ? `data-row="${f.row}" data-school="${esc(f.school)}"` : `data-id="${esc(f.id)}"`}>${PROGRESS.map(p => `<option${p === f.progress ? ' selected' : ''}>${p}</option>`).join('')}</select>`;
    const open = f.kind === 'school' ? `data-open-school="${esc(f.school)}"` : `data-open-student="${esc(f.id)}"`;
    return `<div class="ws-task ${progressKind(f.progress)}"><div><strong>${esc(f.action)}</strong><small class="ws-who">${followWho(f)}${f.progress === 'Complete' && f.updated && !f.history ? ' · completed ' + esc(fmt(f.updated)) : ''}</small></div>${control}<button class="workspace-row-button" ${open} type="button">Open →</button></div>`;
  }).join('') || `<div class="workspace-empty"><h3>No follow-ups</h3><p>${show === 'Complete' ? 'Nothing has been completed yet.' : 'Nothing is waiting right now.'}</p></div>`;
  $('#tasks-count').textContent = `${rows.length} follow-up${rows.length === 1 ? '' : 's'}`;
}

async function setProgress(select) {
  const d = select.dataset, status = select.value;
  select.disabled = true;
  const payload = d.kind === 'school' ? {kind: 'school', row: d.row, school: d.school, status} : {kind: 'student', brycId: d.id, status};
  try { load(await api('setFollowUp', payload)); feedback(`Marked ${status.toLowerCase()}.`); }
  catch (err) { feedback(err.message, true); select.disabled = false; }
}

async function completeFollowUp(button, payload) {
  button.disabled = true;
  try { load(await api('completeFollowUp', payload)); feedback('Marked done.'); }
  catch (e) { feedback(e.message, true); button.disabled = false; }
}

/* ---------- schools ---------- */

function renderSchools() {
  const q = $('#schools-search').value, status = $('#schools-status').value, view = $('#schools-view').value;
  const rows = data.schools.filter(s => find(q, s.name, s.district, s.parish, s.primaryContact, s.lead) && (status === 'all' || s.status === status)
    && (view === 'all' || (view === 'followup' && s.nextFollowUp) || (view === 'nocontact' && !s.contacts)));
  $('#schools-body').innerHTML = rows.map(s => `<tr><td>${schoolLink(s.name)}<small>${esc(s.id)}</small></td><td>${esc(s.district)}<small>${esc(s.parish)}</small></td><td>${badge(s.status || 'Not set', statusKind(s.status))}</td><td>${esc(s.primaryContact) || '<small>None yet</small>'}</td><td>${esc(fmt(s.lastTouchpoint))}</td><td>${esc(fmt(s.nextFollowUp))}</td><td><button class="workspace-row-button" data-open-school="${esc(s.name)}" type="button">Open →</button></td></tr>`).join('')
    || '<tr><td class="ws-no-results" colspan="7">No schools match.</td></tr>';
  $('#schools-count').textContent = `${rows.length} of ${data.schools.length} schools`;
}

// A new school goes on the SCHOOLS tab and the application's school list.
function openAddSchool() {
  current = {kind: 'new-school'};
  const lists = data.lists, opts = (values, blank) => `<option value="">${esc(blank)}</option>${(values || []).map(v => `<option>${esc(v)}</option>`).join('')}`;
  const unique = key => [...new Set(data.schools.map(s => s[key]).filter(Boolean))].sort().map(v => `<option value="${esc(v)}">`).join('');
  openDrawer('NEW SCHOOL', `<h2>Add a school</h2><p class="ws-detail-muted">It's added to the SCHOOLS tab in RAM HQ and to the school list families see on the application.</p>
    <form class="ws-form" id="ws-school-form" novalidate>
      <label>School name<input name="School" maxlength="120" required autocomplete="off"></label>
      <div class="ws-form-grid"><label>District<input name="School District" list="ws-districts" maxlength="120"></label><label>Parish<input name="School Parish" list="ws-parishes" maxlength="60"></label></div>
      <datalist id="ws-districts">${unique('district')}</datalist><datalist id="ws-parishes">${unique('parish')}</datalist>
      <div class="ws-form-grid"><label>Partnership status<select name="Partnership Status">${opts(lists.partnershipStatuses, 'Not set')}</select></label><label>BRYC transportation route<select name="Transportation Route"><option value="">Not sure</option><option>Yes</option><option>No</option></select></label></div>
      <div class="ws-form-grid"><label>BRYC campus<select name="BRYC Campus">${opts(lists.campuses || ['Downtown', 'Airline'], 'Not set')}</select></label><label>Program day<select name="Program Day">${opts(lists.programDays || ['Monday', 'Tuesday', 'Wednesday', 'Thursday'], 'Not set')}</select></label></div>
      <label>Team lead<input name="Staff Lead" maxlength="80"></label>
      <div class="ws-form-grid"><label>Main phone<input name="Main Phone" type="tel" maxlength="30"></label><label>Website<input name="Website" maxlength="200" placeholder="school.org"></label></div>
      <label>Address<input name="Address" maxlength="200"></label>
      <label>Notes<textarea name="Notes" rows="2" maxlength="1000"></textarea></label>
      <button class="btn btn-primary" type="submit">Add school</button><p class="ws-form-msg" role="status"></p></form>`);
  const form = $('#ws-school-form');
  form.elements.School.focus();
  form.addEventListener('input', () => { form.querySelector('.ws-form-msg').textContent = ''; });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = form.querySelector('.ws-form-msg'), b = form.querySelector('[type="submit"]'), fields = {};
    [...form.elements].forEach(el => { if (el.name) fields[el.name] = el.value.trim(); });
    if (!fields.School) { msg.textContent = 'Please enter the school name.'; form.elements.School.focus(); return; }
    b.disabled = true; msg.textContent = 'Saving to RAM HQ…';
    try {
      const out = await api('addSchool', {school: fields});
      load(out); feedback(`${out.added} was added.`);
      openSchool(out.added);
    } catch (err) { msg.textContent = err.message; b.disabled = false; }
  });
}

/* ---------- detail drawer ---------- */

function openDrawer(kind, html) {
  if ($('#workspace-detail').hidden) drawerReturn = document.activeElement;
  $('#workspace-detail-kind').textContent = kind;
  $('#workspace-detail-content').innerHTML = html;
  $('#workspace-detail-backdrop').hidden = false; $('#workspace-detail').hidden = false;
  document.body.classList.add('ws-drawer-open');
  $('#workspace-detail-close').focus();
}
function closeDrawer() {
  document.body.classList.remove('ws-drawer-open');
  const d = $('#workspace-detail'); if (!d || d.hidden) return;
  d.hidden = true; $('#workspace-detail-backdrop').hidden = true; $('#workspace-detail-content').replaceChildren();
  current = null; drawerReturn?.focus?.();
}
$('#workspace-detail-close').addEventListener('click', closeDrawer);
$('#workspace-detail-backdrop').addEventListener('click', closeDrawer);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#workspace-detail').hidden) closeDrawer(); });

const dl = rows => `<dl class="ws-detail-list">${rows.filter(r => r[1]).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
const contactLinks = (email, phone) => [email && `<a href="mailto:${esc(email)}">${esc(email)}</a>`, phone && `<a href="tel:${esc(String(phone).replace(/[^\d+]/g, ''))}">${esc(phone)}</a>`].filter(Boolean).join('<br>');

// Application columns shown elsewhere, or not useful to read.
const SKIP_APP = ['Timestamp', 'BRYC ID', 'Household ID', 'Student Key', 'Program Year', 'Student First Name', 'Student Last Name', 'School', 'Grade in Program Year'];
const LONG_APP = /Short Response|Need Circumstances|Self-Reported Grades/;

async function openStudent(id) {
  const summary = data.students.find(s => s.id === id);
  current = {kind: 'student', id};
  openDrawer(whoIs(summary).toUpperCase(), `<h2>${esc(summary ? nameOf(summary) : id)}</h2><p class="ws-detail-muted">Loading from RAM HQ…</p>`);
  const fresh = api('student', {brycId: id});
  fresh.catch(() => {});
  let shown = null;
  const copy = readCopy ? await Promise.race([readCopy('workspaceStudents/' + id), fresh.then(() => null, () => null)]) : null;
  if (copy && current?.id === id) { shown = JSON.stringify(copy.data); renderStudent(copy.data); }
  try {
    const out = await fresh;
    // Re-draw only if RAM HQ differs and nobody has started editing.
    if (current?.id === id && JSON.stringify(out.student) !== shown && !$('#ws-student-form')?.dataset.touched && !$('#ws-text-form')?.dataset.touched) renderStudent(out.student);
  } catch (e) {
    if (current?.id !== id) return;
    if (shown) feedback(e.message, true);
    else $('#workspace-detail-content').innerHTML = `<h2>${esc(id)}</h2><p class="ws-detail-warning">${esc(e.message)}</p>`;
  }
}

// Fellows have finished onboarding; everyone before that is a prospective student.
const whoIs = s => s && FELLOW_STATUSES.includes(s.ramStatus) ? 'Fellow' : 'Prospective student';

function renderStudent(s) {
  const r = s.record || {}, admin = data.me.role === 'Admin', lists = data.lists, a = s.application;
  $('#workspace-detail-kind').textContent = whoIs(s).toUpperCase();
  const select = (id, values, value, blank) => `<select id="${id}"><option value="">${esc(blank)}</option>${values.map(v => `<option ${v === value ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
  const appRows = a ? Object.entries(a).filter(([k]) => !SKIP_APP.includes(k)) : [];
  const fileLink = v => { const u = safeUrl(String(v).replace(/^UPLOAD FAILED: ask family to resend\. /, '')); return u ? `<a href="${esc(u)}" rel="noopener" target="_blank">Open file ↗</a>${/^UPLOAD FAILED/.test(v) ? ' <span class="ws-badge pink">Upload failed</span>' : ''}` : esc(v); };

  $('#workspace-detail-content').innerHTML = `
    <h2>${esc(nameOf(s))}</h2>
    <p class="ws-detail-muted">${esc([s.id, s.year && s.year + ' school year', s.grade, s.school, s.campus && s.campus + ' campus'].filter(Boolean).join(' · '))}</p>
    <div class="ws-badges">${badge(s.ramStatus, statusKind(s.ramStatus))}${s.appStatus ? badge(s.appStatus) : ''}${s.decision ? badge(s.decision + (s.released ? ' · released' : ' · not released'), statusKind(s.decision)) : ''}</div>

    <form class="ws-form" id="ws-student-form">
      <h3>Update</h3>
      <label class="ws-detail-field">Application status${select('ws-app-status', lists.applicationStatus, s.appStatus, 'Not set')}</label>
      <label class="ws-detail-field">Next action<input id="ws-next-action" list="ws-actions" maxlength="200" value="${esc(s.nextAction === 'No Action' ? '' : s.nextAction)}" placeholder="Leave blank for the automatic next step"><datalist id="ws-actions">${lists.nextAction.map(v => `<option value="${esc(v)}">`).join('')}</datalist></label>
      <label class="ws-detail-field">RAM notes<textarea id="ws-notes" maxlength="2000" rows="3">${esc(s.notes)}</textarea></label>
      <label class="ws-detail-field">BRYC campus<select id="ws-campus"><option value="">${s.campusFrom === 'school' ? `From their school (${esc(s.campus)})` : 'Not set'}</option>${(data.funnel?.campuses || lists.campuses || []).map(c => `<option ${s.campusFrom === 'student' && s.campus === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      ${admin ? `<label class="ws-detail-field">Decision${select('ws-decision', lists.decision, s.decision, 'No decision yet')}</label>
      <label class="ws-check"><input id="ws-released" type="checkbox" ${s.released ? 'checked' : ''}> Decision released to the family</label>
      <p class="ws-detail-warning">Releasing a decision emails the family that it's ready in their portal. Admitted families also get their next steps.</p>`
        : `<p class="ws-detail-muted">Decision: ${esc(s.decision || 'none yet')}${s.decision ? (s.released ? ' (released)' : ' (not released)') : ''}. Only RAM administrators can set or release decisions.</p>`}
      <button class="btn btn-primary" id="ws-save" type="submit">Save changes</button>
      <p class="ws-form-msg" id="ws-student-msg" role="status"></p>
    </form>

    <h3>Contact</h3>
    ${dl([[whoIs(s), contactLinks(r['Student Email'], r['Student Phone'])], ['Parent/guardian', esc([s.guardian, r['Guardian Relationship'] && `(${r['Guardian Relationship']})`].filter(Boolean).join(' '))],
      ['Guardian contact', contactLinks(r['Guardian Email'], r['Guardian Phone Number'])], ['Second guardian', esc([r['Guardian 2 Name'], r['Guardian 2 Relationship'] && `(${r['Guardian 2 Relationship']})`].filter(Boolean).join(' '))],
      ['Second guardian contact', contactLinks(r['Guardian 2 Email'], r['Guardian 2 Phone'])], ['Home address', esc(r['Home Address'])], ['Home language', esc(r['Home Language'])]])}

    <h3>Timeline</h3>
    ${dl([['Recruitment source', esc(s.source)], ['Referred by', esc(r['Referred By'])], ['Referral', esc(fmt(s.referral))], ['Inquiry', esc(fmt(s.inquiry))], ['Applied', esc(fmt(s.applied))],
      ['Decision date', esc(r['Decision Date'])], ['Onboarding', esc([s.onboarding, r['Onboarding Date']].filter(Boolean).join(' · '))],
      ['Income verification', esc([s.incomeRequired === 'Yes' ? 'Required' : s.incomeRequired, s.incomeStatus].filter(Boolean).join(' · '))], ['Household income', esc(r['Household Income Range'])],
      ['Household', esc(s.householdId)]])}

    <h3>Application</h3>
    ${a ? `<div class="ws-answers">${appRows.map(([k, v]) => LONG_APP.test(k) ? `<div class="ws-answer"><strong>${esc(k)}</strong><p>${esc(v)}</p></div>`
      : `<div class="ws-answer ws-answer-short"><strong>${esc(k)}</strong><span>${/Academic Record|ACT Report/.test(k) ? fileLink(v) : esc(v)}</span></div>`).join('')}</div>`
      : '<p class="ws-detail-muted">No application yet.</p>'}

    ${textsSection(s)}

    <h3>Emails sent</h3>
    ${s.emails.length ? `<ul class="ws-history">${s.emails.map(e => `<li><strong>${esc(e.subject)}</strong><small>${esc(fmt(e.sentAt))} · ${esc(e.result)}</small></li>`).join('')}</ul>` : '<p class="ws-detail-muted">None yet.</p>'}

    <h3>Changes from the workspace</h3>
    ${s.history.length ? `<ul class="ws-history">${s.history.map(h => `<li><strong>${esc(h.field)}: ${esc(h.from || 'blank')} → ${esc(h.to || 'blank')}</strong><small>${esc(h.staff)} · ${esc(fmt(h.time))}</small></li>`).join('')}</ul>` : '<p class="ws-detail-muted">None yet.</p>'}`;

  const form = $('#ws-student-form');
  form.addEventListener('input', () => { form.dataset.touched = '1'; });
  form.addEventListener('submit', e => { e.preventDefault(); saveStudent(s); });
  wireTexts(s);
}

/* ---------- texts (Twilio, through RAM HQ) ---------- */

const when = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? `${fmt(iso)}, ${clock(d)}` : ''; };

function textsSection(s) {
  const t = s.texting;
  if (!t) return '';
  const phones = t.recipients.filter(r => r.phone);
  const links = phones.length ? `<p class="tx-open-links">Open in Texts: ${phones.map(r => `<button class="workspace-text-button" data-tx-open="${esc(r.phone)}" type="button">${esc(r.who.split(',')[0])}</button>`).join(' · ')}</p>` : '';
  const thread = (t.messages.length ? `<div class="tx-thread tx-thread-compact">${bubbles(t.messages.map(m => Object.assign({}, m, {label: m.who})))}</div>`
    : '<p class="ws-detail-muted">No texts yet.</p>') + links;
  if (!t.ready) return `<h3>Texts</h3><p class="ws-detail-muted">Texting isn't connected yet. A RAM administrator needs to add the Twilio settings to RAM HQ.</p>${thread}`;
  if (!t.recipients.length) return `<h3>Texts</h3><p class="ws-detail-muted">No phone numbers on file for this household.</p>${thread}`;
  const anyone = t.recipients.some(r => r.canText);
  return `<h3>Texts</h3>
    <form class="ws-form" id="ws-text-form">
      <fieldset class="ws-text-to"><legend>Send to (one text each)</legend>
      ${t.recipients.map(r => `<label class="ws-check"><input type="checkbox" value="${esc(r.phone)}" ${r.canText ? 'checked' : 'disabled'}> ${esc(r.who)} · ${esc(r.display)}${r.canText ? '' : ' ' + badge(r.reason, 'gray')}</label>`).join('')}
      </fieldset>
      ${anyone ? `<label class="ws-detail-field">Message<textarea id="ws-text-body" maxlength="${t.maxLength}" rows="3" placeholder="Hi! This is BRYC Admissions…"></textarea></label>
      <p class="ws-detail-muted" id="ws-text-count">0 / ${t.maxLength}</p>
      ${t.quiet ? '<p class="ws-detail-warning">Texts can only go out between 8 am and 8 pm Central time.</p>' : ''}
      <button class="btn btn-primary" id="ws-text-send" type="submit" ${t.quiet ? 'disabled' : ''}>Send text</button>
      <p class="ws-form-msg" id="ws-text-msg" role="status"></p>`
      : '<p class="ws-detail-muted">No one in this household can be texted. Families agree to texts by checking the texting box on the Get more info form, the application, or a form in their portal. Referred families need to fill out one of those first.</p>'}
    </form>
    ${thread}`;
}

function wireTexts(s) {
  const compact = $('#workspace-detail-content .tx-thread-compact'); if (compact) compact.scrollTop = compact.scrollHeight;
  const form = $('#ws-text-form'), body = $('#ws-text-body');
  if (!form || !body) return;
  body.addEventListener('input', () => { form.dataset.touched = '1'; $('#ws-text-count').textContent = `${body.value.length} / ${s.texting.maxLength}`; });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#ws-text-msg'), b = $('#ws-text-send');
    const to = [...form.querySelectorAll('.ws-text-to input:checked')].map(i => i.value);
    const message = body.value.trim();
    if (!to.length) { msg.textContent = 'Choose at least one person to text.'; return; }
    if (!message) { msg.textContent = 'Please write a message.'; return; }
    if (!confirm(`Send this text to ${to.length === 1 ? '1 person' : to.length + ' people'}?\n\n${message}`)) return;
    b.disabled = true; body.readOnly = true; msg.textContent = 'Sending…';
    // Show it in the thread right away.
    let box = $('#workspace-detail-content .tx-thread-compact');
    const made = !box; if (made) { box = document.createElement('div'); box.className = 'tx-thread tx-thread-compact'; form.after(box); }
    const wait = document.createElement('div'); wait.style.display = 'contents';
    wait.innerHTML = bubbles([{direction: 'Sent', message, status: 'Sending…', sending: true}]);
    box.append(wait); box.scrollTop = box.scrollHeight;
    try {
      const out = await api('sendText', {brycId: s.id, to, message});
      renderStudent(out.student);
      $('#ws-text-msg').textContent = out.failed.length ? `Sent ${out.sent}. Not sent: ${out.failed.join('; ')}` : `Sent ${out.sent === 1 ? '1 text' : out.sent + ' texts'}.`;
    } catch (err) { (made ? box : wait).remove(); msg.textContent = err.message; b.disabled = false; body.readOnly = false; }
  });
}

async function saveStudent(s) {
  const msg = $('#ws-student-msg'), b = $('#ws-save');
  const changes = {};
  const status = $('#ws-app-status').value, next = $('#ws-next-action').value.trim(), notes = $('#ws-notes').value.trim();
  if (status !== s.appStatus) changes['Application Status'] = status;
  if (next !== (s.nextAction === 'No Action' ? '' : s.nextAction)) changes['Next Action'] = next;
  if (notes !== s.notes) changes['RAM Notes'] = notes;
  const campus = $('#ws-campus').value;
  if (campus !== (s.campusFrom === 'student' ? s.campus : '')) changes['BRYC Campus'] = campus;
  if (data.me.role === 'Admin') {
    const decision = $('#ws-decision').value, released = $('#ws-released').checked;
    if (decision !== s.decision) changes.Decision = decision;
    if (released !== s.released) changes['Decision Released'] = released;
    if (released && !s.released && !confirm(`Release ${decision || 'this'} decision to ${nameOf(s)}'s family? They'll get an email that it's ready in their portal.`)) return;
  }
  if (!Object.keys(changes).length) { msg.textContent = 'No changes to save.'; return; }
  b.disabled = true; msg.textContent = 'Saving to RAM HQ…';
  try {
    const out = await api('updateStudent', {brycId: s.id, changes});
    renderStudent(out.student);
    $('#ws-student-msg').textContent = 'Saved.';
    refresh(true);
  } catch (e) { msg.textContent = e.message; b.disabled = false; }
}

async function openSchool(name) {
  current = {kind: 'school', id: name};
  openDrawer('SCHOOL', `<h2>${esc(name)}</h2><p class="ws-detail-muted">Loading from RAM HQ…</p>`);
  const fresh = api('school', {school: name});
  fresh.catch(() => {});
  let shown = null;
  if (readCopy && !schoolCopy) schoolCopy = readCopy('workspace/schools');
  const copy = schoolCopy ? await Promise.race([schoolCopy, fresh.then(() => null, () => null)]) : null, row = data.schools.find(s => s.name === name);
  if (copy && row && current?.id === name) {
    const school = Object.assign({}, row, copy.data[name] || {contacts: [], touchpoints: []});
    shown = JSON.stringify(school); renderSchool(school);
  }
  try {
    const out = await fresh;
    const typing = [...$$('#workspace-detail-content .ws-form')].some(f => f.dataset.touched);
    if (current?.id === name && JSON.stringify(out.school) !== shown && !typing) renderSchool(out.school);
  } catch (e) {
    if (current?.id !== name) return;
    if (shown) feedback(e.message, true);
    else $('#workspace-detail-content').innerHTML = `<h2>${esc(name)}</h2><p class="ws-detail-warning">${esc(e.message)}</p>`;
  }
}

function renderSchool(s) {
  const lists = data.lists, site = safeUrl(s.website);
  const opts = (values, blank) => `${blank ? `<option value="">${esc(blank)}</option>` : ''}${values.map(v => `<option>${esc(v)}</option>`).join('')}`;
  $('#workspace-detail-content').innerHTML = `
    <h2>${esc(s.name)}</h2>
    <p class="ws-detail-muted">${esc([s.id, s.district, s.parish].filter(Boolean).join(' · '))}</p>
    <div class="ws-badges">${badge(s.status || 'Partnership not set', statusKind(s.status))}${s.route ? badge('BRYC route', 'green') : ''}</div>
    ${dl([['Campus / day', esc([s.campus, s.day].filter(Boolean).join(' · '))], ['Team lead', esc(s.lead)], ['Main phone', contactLinks('', s.phone)], ['Address', esc(s.address)],
      ['Website', site ? `<a href="${esc(site)}" rel="noopener" target="_blank">${esc(site.replace(/^https:\/\/(www\.)?/, ''))} ↗</a>` : '']])}

    <h3>Contacts</h3>
    ${s.contacts.length ? `<ul class="ws-contacts">${s.contacts.map(c => `<li class="${c.status === 'Left the school' ? 'left' : ''}"><div><strong>${esc(c.first)} ${esc(c.last)}</strong>${c.primary ? badge('Primary', 'pink') : ''}${c.status === 'Left the school' ? badge('Left the school', 'gray') : ''}<small>${esc([c.title, c.method && 'prefers ' + c.method.toLowerCase()].filter(Boolean).join(' · '))}</small></div><div class="ws-contact-links">${contactLinks(c.email, c.phone)}</div>${c.notes ? `<p>${esc(c.notes)}</p>` : ''}</li>`).join('')}</ul>` : '<p class="ws-detail-muted">No contacts yet.</p>'}
    <details class="ws-add"><summary>+ Add a contact</summary><form class="ws-form" id="ws-contact-form">
      <div class="ws-form-grid"><label>First name<input name="First Name" maxlength="80" required></label><label>Last name<input name="Last Name" maxlength="80" required></label></div>
      <label>Title<select name="Title">${opts(lists.contactTitles, 'Choose one')}</select></label>
      <div class="ws-form-grid"><label>Email<input name="Email" type="email" maxlength="254"></label><label>Phone<input name="Phone" type="tel" maxlength="30"></label></div>
      <label>Preferred contact method<select name="Preferred Contact Method">${opts(lists.contactMethods, 'Choose one')}</select></label>
      <label class="ws-check"><input name="Primary Contact" type="checkbox"> Primary contact for this school</label>
      <label>Notes<textarea name="Notes" rows="2" maxlength="1000"></textarea></label>
      <button class="btn btn-primary" type="submit">Add contact</button><p class="ws-form-msg" role="status"></p></form></details>

    <h3>Touchpoints</h3>
    <details class="ws-add" ${s.touchpoints.length ? '' : 'open'}><summary>+ Log a touchpoint</summary><form class="ws-form" id="ws-touch-form">
      <div class="ws-form-grid"><label>Date<input name="Date" type="date" value="${today()}" required></label><label>Type<select name="Type" required>${opts(lists.touchpointTypes, 'Choose one')}</select></label></div>
      <label>Contact<input name="Contact" list="ws-contact-names" maxlength="120" placeholder="Who you spoke with"><datalist id="ws-contact-names">${s.contacts.map(c => `<option value="${esc(c.first + ' ' + c.last)}">`).join('')}</datalist></label>
      <label>Summary<textarea name="Summary" rows="2" maxlength="1000" required></textarea></label>
      <div class="ws-form-grid"><label>Next step<input name="Next Step" maxlength="200"></label><label>Follow-up date<input name="Follow-up Date" type="date"></label></div>
      <button class="btn btn-primary" type="submit">Log touchpoint</button><p class="ws-form-msg" role="status"></p></form></details>
    ${s.touchpoints.length ? `<ul class="ws-history">${s.touchpoints.map(t => `<li><strong>${esc(t.type)}${t.contact ? ' with ' + esc(t.contact) : ''}</strong><small>${esc(fmt(t.date))}${t.staff ? ' · ' + esc(t.staff) : ''}</small><p>${esc(t.summary)}</p>${t.nextStep || t.followUp ? `<small>Next: ${esc(t.nextStep || 'Follow up')}${t.followUp ? ' by ' + esc(fmt(t.followUp)) : ''}${t.done ? ' · done' : ''}</small>` : ''}</li>`).join('')}</ul>` : ''}`;

  const send = (formId, action, key, extra = {}) => $(formId).addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.target, msg = form.querySelector('.ws-form-msg'), b = form.querySelector('[type="submit"]');
    const fields = Object.assign({School: s.name}, extra);
    [...form.elements].forEach(el => { if (!el.name) return; fields[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim(); });
    b.disabled = true; msg.textContent = 'Saving to RAM HQ…';
    try { const out = await api(action, {[key]: fields}); renderSchool(out.school); feedback(action === 'addContact' ? 'Contact added.' : 'Touchpoint logged.'); refresh(true); }
    catch (err) { msg.textContent = err.message; b.disabled = false; }
  });
  send('#ws-contact-form', 'addContact', 'contact');
  send('#ws-touch-form', 'logTouchpoint', 'touchpoint');
  $$('#workspace-detail-content .ws-form').forEach(f => f.addEventListener('input', () => { f.dataset.touched = '1'; }));
}

/* ---------- Texts inbox (one conversation per phone number) ---------- */

let tx = null, txFilter = 'all', txPhone = '', txThread = null, txPicking = false, txTimer = null, txLoading = null;
let txPickGroup = false, txGroup = null;   // starting a group text: the student chosen, who's in it, and the message
let txStop = null, txLive = false, txLoadedAt = 0;   // following new texts through Firebase
let txPending = [], txQueue = Promise.resolve();     // texts on their way out, shown before RAM HQ answers

function txReset() { tx = null; txPhone = ''; txThread = null; txPicking = false; txGroup = null; clearInterval(txTimer); txTimer = null; if (txStop) txStop(); txStop = null; txLive = false; txPending = []; const l = $('#tx-list'); if (l) l.replaceChildren(); renderTxMain(); txBadge(); }

const initials = name => String(name || '?').replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '#';
const avatar = c => `<span class="tx-avatar${c.group ? ' tx-avatar-group' : ''}" aria-hidden="true">${c.group ? '👥' : esc(initials(c.name))}</span>`;
const dayKey = iso => new Date(iso).toLocaleDateString('en-CA');
const dayLabel = iso => { const d = new Date(iso), t = new Date(), y = new Date(); y.setDate(t.getDate() - 1);
  return d.toDateString() === t.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString('en-US', {weekday: 'long', month: 'short', day: 'numeric', year: 'numeric'}); };
const shortWhen = iso => { const d = iso ? new Date(iso) : null; if (!d || isNaN(d)) return '';
  return d.toDateString() === new Date().toDateString() ? clock(d) : d.toLocaleDateString('en-US', {month: 'short', day: 'numeric'}); };

// Texts over 160 plain characters (70 with emoji or curly quotes) are split
// into segments, and Twilio bills each one.
function segments(text) {
  if (!text) return 0;
  const gsm = /^[A-Za-z0-9 \r\n@£$¥èéùìòÇØøÅå_ÆæßÉ!"#%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\\[~\]|€]*$/.test(text);
  const len = [...text].length;
  return gsm ? (len <= 160 ? 1 : Math.ceil(len / 153)) : (len <= 70 ? 1 : Math.ceil(len / 67));
}

// 8 am to 8 pm Central, worked out here so a page left open stays right.
function quietNow(t) {
  if (t.quietFrom === undefined) return !!t.quiet;
  const hour = Number(new Intl.DateTimeFormat('en-US', {timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23'}).format(new Date()));
  return hour >= t.quietFrom || hour < t.quietUntil;
}

// Chat bubbles, oldest first, with a line for each new day.
function bubbles(messages) {
  let day = '';
  return messages.map(m => {
    const out = m.direction !== 'Received', failed = /failed/i.test(m.status);
    const sep = m.time && dayKey(m.time) !== day ? `<div class="tx-day"><span>${esc(dayLabel(m.time))}</span></div>` : '';
    if (m.time) day = dayKey(m.time);
    const meta = out ? [m.label && m.label !== m.staff ? 'To ' + m.label : '', m.staff, segments(m.message) > 1 ? segments(m.message) + ' segments' : '', m.time && clock(new Date(m.time)), failed ? 'Not delivered' : m.status && !/queued|accepted|sent|delivered/i.test(m.status) ? m.status : '']
      : [m.label, m.time && clock(new Date(m.time)), /opt/i.test(m.status) ? m.status : ''];
    return `${sep}<div class="tx-msg ${out ? 'tx-out' : 'tx-in'}${m.automatic ? ' tx-auto' : ''}${m.sending ? ' tx-sending' : ''}${failed ? ' tx-failed' : ''}">
      <div class="tx-bubble">${esc(m.message)}</div>
      <div class="tx-meta">${esc(meta.filter(Boolean).join(' · '))}${failed && m.error ? `<span class="tx-error">${esc(m.error)}</span>` : ''}${m.key && failed ? `<span class="tx-retry"><button class="workspace-text-button" data-tx-retry="${esc(m.key)}" type="button">Try again</button> · <button class="workspace-text-button" data-tx-discard="${esc(m.key)}" type="button">Remove</button></span>` : ''}</div></div>`;
  }).join('');
}

async function loadTexts(quiet) {
  if (!api) return;
  if (txLoading) return txLoading;
  txLoading = (async () => {
    try { applyInbox(await api('texts')); txLoadedAt = Date.now(); }
    catch (e) { if (!quiet && !tx) $('#tx-list').innerHTML = `<p class="tx-empty">${esc(e.message)}</p>`; }
    txLoading = null;
  })();
  return txLoading;
}

// Follows the inbox copy in Firebase, so replies show up on any page within
// moments of RAM HQ getting them. Without it, the Texts page checks on a timer.
function txWatch() {
  if (txStop || !watchCopy) return;
  txStop = watchCopy('workspace/texts', next => { txLive = true; applyInbox(next); }, () => { txLive = false; txStop = null; });
}

// A new inbox, from Firebase or RAM HQ. `rev` keeps a slow, older answer from
// replacing a newer one.
function applyInbox(next) {
  if (!data || (tx && next.rev < tx.rev)) return;
  tx = next; renderTxList(); txBadge();
  const local = txPhone && threadFromInbox(txPhone);
  if (local) setThread(local);
}

// One conversation from the inbox's newest texts. `complete` means none are missing.
function threadFromInbox(phone) {
  if (!tx || !tx.recent) return null;
  const messages = tx.recent.filter(m => m.phone === phone);
  const c = tx.conversations.find(x => x.phone === phone);
  const person = c || tx.contacts.find(x => x.phone === phone);
  if (!person) return null;
  return {rev: tx.rev, texting: tx.texting, conversation: Object.assign({canText: true, reason: ''}, person), messages, complete: messages.length === (c ? c.count : 0)};
}

// Shows a conversation, adding to what's already there (each text has its place, `n`).
function setThread(next) {
  const was = txThread && txThread.conversation.phone === next.conversation.phone ? txThread : null;
  if (was && [...was.messages, ...next.messages].every(m => m.n !== undefined)) {
    const all = new Map([...was.messages, ...next.messages].map(m => [m.n, m]));
    const newest = next.rev < was.rev ? was : next;
    next = Object.assign({}, newest, {messages: [...all.values()].sort((a, b) => a.n - b.n)});
  }
  txThread = next;
  showThread();
}

// Redraws only the messages when it can, so typing is never interrupted.
function showThread() {
  const form = $('#tx-form'), th = $('#tx-thread');
  if (form && th && form.dataset.key === threadKey()) {
    const atEnd = th.scrollHeight - th.scrollTop - th.clientHeight < 80;
    th.innerHTML = threadHtml();
    if (atEnd) th.scrollTop = th.scrollHeight;
    return;
  }
  const old = form && form.dataset.key.split('|')[0] === txPhone ? $('#tx-body') : null;
  const draft = old && {value: old.value, focused: document.activeElement === old, from: old.selectionStart, to: old.selectionEnd};
  renderTxMain();
  const body = $('#tx-body');
  if (draft && body) { body.value = draft.value; txCount(); if (draft.focused) { body.focus(); body.setSelectionRange(draft.from, draft.to); } }
}

const threadBlocked = () => { const c = txThread.conversation;
  return !txThread.texting.ready ? 'Texting isn\'t connected yet. A RAM administrator needs to add the Twilio settings to RAM HQ.'
    : !c.canText ? `${c.name} can't be texted: ${c.reason.toLowerCase()}.` : ''; };
const threadKey = () => [txThread.conversation.phone, txThread.conversation.name, txThread.conversation.students.length, txThread.conversation.notice || '', threadBlocked(), quietNow(txThread.texting)].join('|');
const sameText = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const lastPlace = messages => messages.reduce((n, m) => Math.max(n, m.n ?? -1), -1);

// The conversation plus texts still on their way. Once RAM HQ's own record of a
// text arrives, it takes the place of the waiting one.
function threadHtml() {
  const claimed = new Set(), waiting = [];
  txPending.filter(p => p.phone === txPhone).forEach(p => {
    const m = txThread.messages.find(x => x.n > p.after && x.direction === 'Sent' && !claimed.has(x.n) && sameText(x.message, p.message));
    if (!m) waiting.push(p);
    else { claimed.add(m.n); if (p.failed) txPending = txPending.filter(x => x !== p); }
  });
  const shown = txThread.messages.concat(waiting.map(p => ({key: p.key, direction: 'Sent', time: p.time, message: p.message, staff: '', sending: !p.failed, status: p.failed ? 'Failed' : 'Sending…', error: p.error})));
  return shown.length ? bubbles(shown) : '<p class="tx-empty">No texts with this number yet.</p>';
}

function txBadge() {
  const n = tx ? tx.conversations.filter(c => c.needsReply).length : 0;
  const b = $('#tx-nav-count'); if (b) { b.textContent = n; b.hidden = !n; }
  const c = $('#tx-reply-count'); if (c) c.textContent = n ? n : '';
}

function openTexts() {
  if (!tx) { $('#tx-list').innerHTML = '<p class="tx-empty">Loading conversations from RAM HQ…</p>'; }
  loadTexts().then(() => { if (txPhone) loadThread(txPhone, true); });
  renderTxMain();
  clearInterval(txTimer);
  txWatch();
  // New texts arrive through Firebase. In case that stops working, also check
  // RAM HQ: every 45 seconds without Firebase, every 2 minutes with it.
  txTimer = setInterval(() => {
    if (!$('#staff-texts')?.classList.contains('active')) { clearInterval(txTimer); txTimer = null; return; }
    if (document.hidden) return;
    if (txLive && Date.now() - txLoadedAt < 120000) return;
    loadTexts(true).then(() => { if (txPhone && !tx?.recent) loadThread(txPhone, true); });
  }, 45000);
}

function renderTxList() {
  const list = $('#tx-list'); if (!list) return;
  if (!tx) return;
  if (!tx.texting.ready) $('#tx-setup').hidden = false;
  const q = ($('#tx-search')?.value || '').trim().toLowerCase();
  const rows = tx.conversations.filter(c => (txFilter !== 'reply' || c.needsReply)
    && (!q || [c.name, c.who, c.display, c.phone, c.preview, ...c.students.map(s => s.name + ' ' + s.id + ' ' + s.school)].join(' ').toLowerCase().includes(q)));
  list.innerHTML = rows.length ? rows.map(c => `<button class="tx-item${c.phone === txPhone ? ' chosen' : ''}${c.needsReply ? ' unread' : ''}" data-tx-open="${esc(c.phone)}" type="button">
      ${avatar(c)}
      <span class="tx-item-body"><span class="tx-item-top"><strong>${esc(c.name)}</strong><time>${esc(shortWhen(c.lastTime))}</time></span>
        <span class="tx-preview">${c.lastDirection === 'Sent' ? `<b>${esc(c.lastStaff === 'Automatic welcome text' ? 'Auto' : (c.lastStaff || 'BRYC').split(' ')[0])}:</b> ` : c.lastWho ? `<b>${esc(c.lastWho.split(' ')[0])}:</b> ` : ''}${esc(c.preview)}</span>
        <span class="tx-tags">${c.group ? '<span class="tx-tag tx-group-tag">Group</span>' : ''}${c.students.slice(0, 2).map(s => `<span class="tx-tag">${esc(s.name)}</span>`).join('')}${c.students.length > 2 ? `<span class="tx-tag">+${c.students.length - 2}</span>` : ''}${c.canText ? '' : `<span class="tx-tag gray">${esc(c.reason)}</span>`}</span></span>
      ${c.needsReply ? '<span class="tx-dot" aria-label="Needs a reply"></span>' : ''}</button>`).join('')
    : `<p class="tx-empty">${tx.conversations.length ? 'No conversations match.' : 'No texts yet. Start one with the pencil button.'}</p>`;
}

async function loadThread(phone, quiet) {
  txPhone = phone; txPicking = false; txGroup = null;
  $('#tx-app')?.classList.add('show-thread');
  renderTxList();
  if (!quiet || !txThread || txThread.conversation.phone !== phone) { txThread = null; renderTxMain(); }
  const local = threadFromInbox(phone);
  if (local) { setThread(local); if (txLive && local.complete) return; }
  try {
    const out = await api('textThread', {phone});
    if (txPhone !== phone) return;
    setThread(out);
  } catch (e) { if (!quiet && !txThread) $('#tx-main').innerHTML = `<p class="tx-empty">${esc(e.message)}</p>`; }
}

function renderTxMain() {
  const main = $('#tx-main'); if (!main) return;
  if (txPicking) return renderTxPicker();
  if (!txPhone) { main.innerHTML = `<div class="tx-blank"><div class="tx-blank-icon" aria-hidden="true">💬</div><p>Pick a conversation, or start a new one with the pencil button.</p></div>`; return; }
  if (!txThread) { main.innerHTML = '<p class="tx-empty">Loading the conversation…</p>'; return; }
  const c = txThread.conversation, t = txThread.texting, quiet = quietNow(t), blocked = threadBlocked();
  main.innerHTML = `<header class="tx-head">
      <button class="tx-back" id="tx-back" type="button" aria-label="Back to conversations">←</button>
      ${avatar(c)}
      <div class="tx-head-who"><strong>${esc(c.name)}</strong><span>${esc(c.display)}${c.who && c.who !== c.name ? ' · ' + esc(c.who) : ''}</span></div>
      <div class="tx-head-students">${c.students.map(s => `<button class="tx-tag tx-student" data-open-student="${esc(s.id)}" type="button">${esc(s.name)} ↗</button>`).join('')}</div>
    </header>
    ${c.notice ? `<p class="tx-notice">${esc(c.notice)}</p>` : ''}
    <div class="tx-thread" id="tx-thread">${threadHtml()}</div>
    <form class="tx-compose-form" id="tx-form" data-key="${esc(threadKey())}">
      ${blocked ? `<p class="tx-blocked">${esc(blocked)}</p>` : `
      <label class="sr-only" for="tx-body">Message</label>
      <textarea id="tx-body" maxlength="${t.maxLength}" rows="2" placeholder="${c.group ? 'Text everyone in the group…' : 'Type your message…'}"></textarea>
      <div class="tx-compose-bar"><span id="tx-count" class="tx-count">0 / ${t.maxLength}</span>
        ${quiet ? '<span class="tx-quiet">Texts can only go out between 8 am and 8 pm Central.</span>' : ''}
        <span class="tx-send-msg" id="tx-send-msg" role="status"></span>
        <button class="btn btn-primary tx-send" id="tx-send" type="submit" ${quiet ? 'disabled' : ''}>Send</button></div>`}
    </form>`;
  const th = $('#tx-thread'); th.scrollTop = th.scrollHeight;
}

function txCount() {
  const body = $('#tx-body'), n = body.value.length, seg = segments(body.value);
  $('#tx-count').textContent = `${n} / ${txThread.texting.maxLength}${seg > 1 ? ` · ${seg} segments` : ''}`;
}

// The text shows in the conversation at once; RAM HQ and Twilio finish behind it.
function txSend(e) {
  e.preventDefault();
  const body = $('#tx-body'), msg = $('#tx-send-msg');
  const message = body.value.trim();
  if (!message) { msg.textContent = 'Please write a message.'; return; }
  const p = {key: crypto.randomUUID(), phone: txPhone, message, time: new Date().toISOString(), after: Math.max(lastPlace(txThread.messages), (tx?.rev ?? 0) - 1)};
  txPending.push(p);
  body.value = ''; txCount(); msg.textContent = ''; body.focus();
  drawPending(true);
  queueSend(p);
}

function drawPending(toEnd) {
  if (!txThread || !$('#tx-thread')) return;
  showThread();
  if (toEnd) $('#tx-thread').scrollTop = $('#tx-thread').scrollHeight;
}

// One at a time, so texts go out in the order they were written.
function queueSend(p) { txQueue = txQueue.then(() => sendPending(p)); }

async function sendPending(p) {
  if (!txPending.includes(p)) return;
  try {
    // sendId lets RAM HQ recognize the same text if it's tried again.
    const out = await api('textPhone', {phone: p.phone, message: p.message, sendId: p.key});
    if (!txPending.includes(p) && !data) return;
    txPending = txPending.filter(x => x !== p);
    txPending.filter(x => x.phone === p.phone).forEach(x => { x.after = Math.max(x.after, lastPlace(out.messages)); });
    if (txPhone === p.phone) {
      setThread(out);
      if (out.failed.length) {
        const body = $('#tx-body'), msg = $('#tx-send-msg');
        if (msg) msg.textContent = 'Not sent: ' + out.failed.join('; ');
        if (body && !body.value) { body.value = p.message; txCount(); }
      }
    } else if (out.failed.length) feedback(`A text to ${out.conversation.name} was not sent: ${out.failed.join('; ')}`, true);
    if (!txLive) loadTexts(true);
  } catch (err) {
    if (!txPending.includes(p)) return;
    p.failed = true; p.error = err.message;
    if (txPhone === p.phone) drawPending();
    else feedback(`A text to ${displayName(p.phone)} was not sent: ${err.message} Open the conversation to try again.`, true);
  }
}

const displayName = phone => (tx && [...tx.conversations, ...tx.contacts].find(x => x.phone === phone)?.name) || phone;
window.addEventListener('beforeunload', e => { if (txPending.some(p => !p.failed)) e.preventDefault(); });

// One group per student: the student and parents/guardians on their record who
// agreed to texts and have their own numbers.
function groupChoices() {
  const by = new Map();
  (tx ? tx.contacts : []).forEach(p => p.students.forEach(s => {
    if (!by.has(s.id)) by.set(s.id, {id: s.id, name: s.name, school: s.school, people: []});
    by.get(s.id).people.push(p);
  }));
  return [...by.values()].filter(g => g.people.length > 1).sort((a, b) => a.name.localeCompare(b.name));
}

function renderTxGroupForm() {
  const g = txGroup, t = tx.texting, quiet = quietNow(t);
  $('#tx-main').innerHTML = `<header class="tx-head"><button class="tx-back tx-back-always" id="tx-group-back" type="button" aria-label="Choose a different student">←</button><div class="tx-head-who"><strong>New group text</strong><span>${esc(g.name)}${g.school ? ' · ' + esc(g.school) : ''}</span></div></header>
    <form class="tx-picker tx-group-form" id="tx-group-form">
      <fieldset class="ws-text-to"><legend>Who's in the group</legend>${g.people.map(p => `<label class="ws-check"><input type="checkbox" value="${esc(p.phone)}" checked> ${esc(p.who)} · ${esc(p.display)}</label>`).join('')}</fieldset>
      <p class="tx-group-warning"><strong>Everyone in the group sees each other's phone numbers and every reply.</strong> For anything private, text one person instead.</p>
      <label class="ws-detail-field">First message<textarea id="tx-group-body" maxlength="${t.maxLength}" rows="4" placeholder="Hi! This is BRYC Admissions…"></textarea></label>
      ${quiet ? '<p class="tx-quiet">Texts can only go out between 8 am and 8 pm Central.</p>' : ''}
      <div class="tx-compose-bar"><span class="tx-send-msg" id="tx-group-msg" role="status"></span><button class="btn btn-primary tx-send" id="tx-group-send" type="submit" ${quiet ? 'disabled' : ''}>Start group</button></div>
    </form>`;
  $('#tx-group-body').focus();
}

async function startGroup(e) {
  e.preventDefault();
  const g = txGroup, msg = $('#tx-group-msg'), b = $('#tx-group-send'), body = $('#tx-group-body');
  const to = [...$('#tx-group-form').querySelectorAll('.ws-text-to input:checked')].map(i => i.value), message = body.value.trim();
  if (to.length < 2) { msg.textContent = 'Choose at least two people, or text one person instead.'; return; }
  if (!message) { msg.textContent = 'Please write a message.'; return; }
  const fields = [...$('#tx-group-form').querySelectorAll('input,textarea')];
  b.disabled = true; fields.forEach(f => { f.disabled = true; }); msg.textContent = 'Starting the group…';
  try {
    const out = await api('startGroup', {brycId: g.id, to, message, sendId: g.sendId});
    if (!data) return;
    if (txGroup === g) {   // still on this screen
      txGroup = null; txPicking = false; txPhone = out.conversation.phone; txThread = null;
      setThread(out); renderTxList();
      if (out.failed.length && $('#tx-send-msg')) $('#tx-send-msg').textContent = 'Not sent: ' + out.failed.join('; ');
    } else if (out.failed.length) feedback(`The group text to ${out.conversation.name} was not sent: ${out.failed.join('; ')}`, true);
    if (!txLive) loadTexts(true);
  } catch (err) {
    if (txGroup !== g) { feedback(`The group text for ${g.name} was not sent: ${err.message}`, true); return; }
    msg.textContent = err.message; b.disabled = false; fields.forEach(f => { f.disabled = false; });
  }
}

function renderTxPicker() {
  if (txGroup) return renderTxGroupForm();
  const main = $('#tx-main'), canGroup = !!tx?.texting.groups;
  if (!canGroup) txPickGroup = false;
  const people = tx ? tx.contacts : [];
  main.innerHTML = `<header class="tx-head"><button class="tx-back" id="tx-back" type="button" aria-label="Back to conversations">←</button><div class="tx-head-who"><strong>New text</strong><span>Students and parents/guardians who agreed to texts</span></div></header>
    <div class="tx-picker">${canGroup ? `<div class="tx-filters tx-pick-kind" role="group" aria-label="Kind of text"><button class="${txPickGroup ? '' : 'chosen'}" data-tx-kind="one" aria-pressed="${!txPickGroup}" type="button">One person</button><button class="${txPickGroup ? 'chosen' : ''}" data-tx-kind="group" aria-pressed="${txPickGroup}" type="button">Start a group text</button></div>` : ''}
    <label class="workspace-search-label">${txPickGroup ? 'Which student\'s family?' : 'Who do you want to text?'}<input id="tx-pick-search" type="search" placeholder="Student, parent/guardian, school, or phone number"/></label>
    <div class="tx-pick-list" id="tx-pick-list"></div></div>`;
  const draw = () => {
    const q = $('#tx-pick-search').value.trim().toLowerCase();
    if (txPickGroup) {
      const all = groupChoices(), found = all.filter(g => !q || [g.name, g.id, g.school, ...g.people.map(p => p.who + ' ' + p.display + ' ' + p.phone)].join(' ').toLowerCase().includes(q)).slice(0, 60);
      $('#tx-pick-list').innerHTML = found.length ? found.map(g => `<button class="tx-item" data-tx-group="${esc(g.id)}" type="button"><span class="tx-avatar tx-avatar-group" aria-hidden="true">👥</span>
        <span class="tx-item-body"><span class="tx-item-top"><strong>${esc(g.name)}</strong><time>${g.people.length} people</time></span><span class="tx-preview">${esc(g.people.map(p => p.name).join(', '))}</span></span></button>`).join('')
        : `<p class="tx-empty">${all.length ? 'No one matches.' : 'No family has two people with different numbers who agreed to texts yet.'}</p>`;
      return;
    }
    const rows = people.filter(p => !q || [p.name, p.who, p.display, p.phone, ...p.students.map(s => s.name + ' ' + s.school)].join(' ').toLowerCase().includes(q)).slice(0, 60);
    $('#tx-pick-list').innerHTML = rows.length ? rows.map(p => `<button class="tx-item" data-tx-open="${esc(p.phone)}" type="button"><span class="tx-avatar" aria-hidden="true">${esc(initials(p.name))}</span>
      <span class="tx-item-body"><span class="tx-item-top"><strong>${esc(p.who)}</strong><time>${esc(p.display)}</time></span><span class="tx-tags">${p.students.map(s => `<span class="tx-tag">${esc(s.name)}${s.school ? ' · ' + esc(s.school) : ''}</span>`).join('')}</span></span></button>`).join('')
      : `<p class="tx-empty">${people.length ? 'No one matches.' : 'No one has agreed to texts yet.'}</p>`;
  };
  $('#tx-pick-search').addEventListener('input', draw); draw(); $('#tx-pick-search').focus();
}

document.addEventListener('click', e => {
  const t = e.target.closest('[data-tx-open],[data-tx-filter],[data-tx-retry],[data-tx-discard],[data-tx-kind],[data-tx-group],#tx-group-back,#tx-new,#tx-back');
  if (!t || !t.closest('#staff') || !api) return;
  if (t.dataset.txOpen) { if (!$('#staff-texts').classList.contains('active')) { closeDrawer(); navigate('texts'); } loadThread(t.dataset.txOpen); }
  else if (t.dataset.txKind) { txPickGroup = t.dataset.txKind === 'group'; renderTxMain(); }
  else if (t.dataset.txGroup) { const g = groupChoices().find(x => x.id === t.dataset.txGroup); if (g) { txGroup = Object.assign(g, {sendId: crypto.randomUUID()}); renderTxMain(); } }
  else if (t.id === 'tx-group-back') { txGroup = null; renderTxMain(); }
  else if (t.dataset.txRetry) { const p = txPending.find(x => x.key === t.dataset.txRetry); if (p) { p.failed = false; p.error = ''; drawPending(true); queueSend(p); } }
  else if (t.dataset.txDiscard) { txPending = txPending.filter(x => x.key !== t.dataset.txDiscard); drawPending(); }
  else if (t.dataset.txFilter) { txFilter = t.dataset.txFilter; $$('[data-tx-filter]').forEach(b => b.classList.toggle('chosen', b === t)); renderTxList(); }
  else if (t.id === 'tx-new') { txPicking = true; txPickGroup = false; txGroup = null; txPhone = ''; renderTxList(); $('#tx-app').classList.add('show-thread'); renderTxMain(); }
  else if (t.id === 'tx-back') { txPicking = false; txGroup = null; txPhone = ''; txThread = null; $('#tx-app').classList.remove('show-thread'); renderTxList(); renderTxMain(); }
});
document.addEventListener('input', e => { if (e.target.id === 'tx-body') txCount(); else if (e.target.id === 'tx-search') renderTxList(); });
document.addEventListener('submit', e => { if (e.target.id === 'tx-form') txSend(e); else if (e.target.id === 'tx-group-form') startGroup(e); });
document.addEventListener('keydown', e => { if (e.target.id === 'tx-body' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('#tx-form').requestSubmit(); } });

/* ---------- events ---------- */

document.addEventListener('change', e => {
  if (!data || !e.target.closest('#staff')) return;
  const t = e.target;
  if (t.id === 'ws-funnel-year') { funnelYear = t.value; funnelGrade = ''; renderGoals(); renderSubnav(); $('#ws-funnel-year')?.focus(); }
  else if (t.classList.contains('ws-progress')) setProgress(t);
  else if (t.classList.contains('ws-pick')) {
    if (t.checked) picked.add(t.dataset.pick); else picked.delete(t.dataset.pick);
    t.closest('tr').classList.toggle('picked', t.checked);
    renderBulk($$('#applications-body .ws-pick').length);
  } else if (t.id === 'ws-pick-all') {
    $$('#applications-body .ws-pick').forEach(box => { box.checked = t.checked; box.closest('tr').classList.toggle('picked', t.checked); if (t.checked) picked.add(box.dataset.pick); else picked.delete(box.dataset.pick); });
    renderBulk($$('#applications-body .ws-pick').length);
  }
});

document.addEventListener('click', e => {
  const t = e.target.closest('[data-open-student],[data-open-school],[data-done-student],[data-done-school],[data-jump-status],[data-funnel-campus],[data-funnel-grade],[data-sub],#ws-bulk-apply,#ws-bulk-decide,#ws-bulk-release,#ws-bulk-clear,#ws-funnel-all,#ws-funnel-toggle,#ws-add-school,#ws-edit-goals,#ws-goals-cancel');
  if (!t || !t.closest('#staff') || !data) return;
  if (t.dataset.sub) applySubnav(t.dataset.sub, t.dataset.value);
  else if (t.id === 'ws-bulk-apply') applyBulk('status');
  else if (t.id === 'ws-bulk-decide') applyBulk('decision');
  else if (t.id === 'ws-bulk-release') applyBulk('release');
  else if (t.id === 'ws-bulk-clear') { picked.clear(); renderApplications(); }
  else if (t.dataset.funnelCampus) { funnelCampus = t.dataset.funnelCampus; renderGoals(); }
  else if (t.dataset.funnelGrade) { funnelGrade = funnelGrade === t.dataset.funnelGrade ? '' : t.dataset.funnelGrade; renderGoals(); }
  else if (t.id === 'ws-funnel-all') { funnelGrade = ''; renderGoals(); }
  else if (t.id === 'ws-add-school') openAddSchool();
  else if (t.id === 'ws-edit-goals') { editingGoals = true; setFunnelCollapsed(false); renderGoals(); }
  else if (t.id === 'ws-funnel-toggle') { setFunnelCollapsed(!funnelCollapsed); renderGoals(); $('#ws-funnel-toggle')?.focus(); }
  else if (t.id === 'ws-goals-cancel') { editingGoals = false; renderGoals(); }
  else if (t.dataset.jumpStatus) jumpToStatus(t.dataset.jumpStatus);
  else if (t.dataset.openStudent) openStudent(t.dataset.openStudent);
  else if (t.dataset.openSchool) openSchool(t.dataset.openSchool);
  else if (t.dataset.doneStudent) completeFollowUp(t, {kind: 'student', brycId: t.dataset.doneStudent});
  else if (t.dataset.doneSchool) completeFollowUp(t, {kind: 'school', row: t.dataset.doneSchool, school: t.dataset.school});
});
[['#prospect-search', renderProspects], ['#prospect-kind', renderProspects], ['#fellow-search', renderFellows], ['#fellow-status', renderFellows], ['#fellow-year', renderFellows], ['#fellow-grade', renderFellows],
  ['#application-search', renderApplications], ['#application-status', renderApplications], ['#application-decision', renderApplications], ['#application-year', renderApplications], ['#application-grade', renderApplications],
  ['#task-search', renderFollowUps], ['#task-kind', renderFollowUps], ['#task-status', renderFollowUps], ['#schools-search', renderSchools], ['#schools-status', renderSchools], ['#schools-view', renderSchools]]
  .forEach(([s, fn]) => $(s)?.addEventListener('input', () => { if (data) { fn(); renderSubnav(); } }));


/* ---------- season plan ---------- */

// The plan lives on RAM HQ's PLAN tab (Planning.gs), read from the strategy doc and
// slide deck. Every save here is written back into both, so nobody opens them.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Fast: the last copy on this computer shows at once, and the fresh one is
// fetched in the background (it starts at sign-in, before Planning is opened).
const PLAN_CACHE = 'bryc-ws-plan';
function cachedPlan() { try { const c = JSON.parse(localStorage.getItem(PLAN_CACHE) || 'null'); return c?.items ? c : null; } catch (e) { return null; } }
function keepPlan(next) { plan = next; try { localStorage.setItem(PLAN_CACHE, JSON.stringify(next)); } catch (e) { /* full or private: just this visit */ } }

function openPlanning(force) {
  if (!plan) plan = cachedPlan();
  renderPlanning();
  if (api && (force || !planFresh)) fetchPlan(force);
}

function fetchPlan(loud) {
  if (planFetch) return planFetch;
  planLoading = true; planStatus(); if (!plan) renderPlanning();
  planFetch = (async () => {
    try {
      const fresh = (await api('plan')).plan, same = plan && JSON.stringify(fresh) === JSON.stringify(plan);
      keepPlan(fresh); planFresh = true;
      if (!same && !planEditing) renderPlanning();
      if (loud) feedback('The season plan is up to date.');
    } catch (e) { if (loud || !plan) feedback(e.message, true); }
    planLoading = false; planFetch = null; planStatus(); if (!plan) renderPlanning();
  })();
  return planFetch;
}

function planStatus() {
  const b = $('[data-plan-reload]'); if (!b) return;
  b.disabled = planLoading; b.textContent = planLoading ? 'Updating…' : 'Reload plan';
}

// "Jan 4 · Kickoff" or "Dec 16–18" → that Monday, in this recruitment season.
function weekStart(label) {
  const m = String(label).match(/^([A-Z][a-z]{2})\w*\.? (\d{1,2})/);
  const month = m ? MONTHS.indexOf(m[1]) : -1;
  if (month < 0) return null;
  const now = new Date(), season = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
  return new Date(month >= 6 ? season : season + 1, month, Number(m[2]));
}
const dayStart = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// The weekly action plan as months → weeks → each person's task.
function planWeeks() {
  const items = plan.items.filter(x => x.part === 'weekly'), months = [];
  [...new Set(items.filter(x => x.table !== null).map(x => x.section))].forEach(section => {
    const cells = items.filter(x => x.section === section && x.table !== null);
    const head = cells.filter(x => x.row === 0).sort((a, b) => a.col - b.col);
    const people = head.slice(1).map(h => h.text);
    const rows = [...new Set(cells.filter(x => x.row > 0).map(x => x.row))].sort((a, b) => a - b).map(r => {
      const row = cells.filter(x => x.row === r).sort((a, b) => a.col - b.col);
      return {label: row[0], start: weekStart(row[0]?.text), tasks: row.slice(1).map((cell, i) => ({person: people[i] || '', cell}))};
    });
    const checkpoint = items.find(x => x.section === section && x.table === null && /^checkpoint/i.test(x.text));
    months.push({section, people, rows, checkpoint});
  });
  return months;
}

function currentWeek(months) {
  const all = months.flatMap(m => m.rows.map(r => Object.assign({month: m}, r))).filter(r => r.start).sort((a, b) => a.start - b.start);
  const today = dayStart(new Date());
  let i = all.findIndex((r, j) => r.start <= today && (!all[j + 1] || all[j + 1].start > today));
  const upcoming = i < 0 && all.length && all[0].start > today;
  if (i < 0) i = upcoming ? 0 : all.length - 1;
  return {week: all[i], next: all[i + 1], upcoming, ended: !upcoming && all[i] && today - all[i].start > 13 * 864e5};
}

// The first checkpoint on or after today: "Checkpoint, Jan 29: 40+ visits booked."
function nextCheckpoint(months) {
  const today = dayStart(new Date());
  return months.map(m => m.checkpoint).filter(Boolean).map(c => ({c, d: weekStart(c.text.replace(/^checkpoint,?\s*/i, ''))}))
    .find(x => x.d && x.d >= today)?.c || null;
}

const isMe = name => { const me = String(data?.me?.name || '').split(/\s+/)[0].toLowerCase(); return !!me && String(name).toLowerCase().startsWith(me); };
const edited = x => x.updatedBy && x.updatedBy !== 'Setup' && x.updatedBy !== 'Reimport' ? ` title="Last edited by ${esc(x.updatedBy)}${x.updated ? ' · ' + esc(fmt(x.updated)) : ''}"` : '';

// A piece of the plan: its words (click to edit) or, while editing, the form.
function planText(x, tag = 'span') {
  if (planEditing === x.key && !editorShown) { editorShown = true; return planEditor(x); }
  if (planEditing === x.key) return `<${tag} class="plan-text">${esc(x.text)}</${tag}>`;
  if (x.kind === 'th') return `<${tag} class="plan-text">${esc(x.text)}</${tag}>`;
  return `<${tag} class="plan-text plan-editable" data-plan-edit="${esc(x.key)}" role="button" tabindex="0"${edited(x)}>${esc(x.text) || '<em class="plan-empty">Add text</em>'}<span class="plan-pencil" aria-hidden="true"></span><span class="sr-only"> (edit)</span></${tag}>`;
}

function planEditor(x) {
  const own = x.slides.map((s, i) => s.follows ? '' : `<label>On the slide<small>The slide has a shorter version.</small><textarea data-plan-slide="${i}" rows="${Math.min(5, Math.ceil(s.text.length / 70) + 1)}">${esc(s.text)}</textarea></label>`).join('');
  const where = [x.inDoc ? 'the plan doc' : '', x.slides.length ? (x.slides.length > 1 ? 'the slides' : 'the slide') : ''].filter(Boolean).join(' and ');
  const label = x.inDoc ? 'In the plan' : (x.label || 'On the slide');
  return `<form class="plan-editor" data-plan-form="${esc(x.key)}">
    <label>${esc(label)}<textarea data-plan-main rows="${Math.min(6, Math.ceil(x.text.length / 70) + 1)}" maxlength="1200">${esc(x.text)}</textarea></label>${own}
    <div class="plan-editor-foot"><span>${where ? 'Updates ' + esc(where) + '.' : ''}</span><span><button class="ws-tool-button" data-plan-cancel type="button">Cancel</button><button class="btn btn-primary plan-save" type="submit">Save</button></span></div></form>`;
}

function renderPlanning() {
  const box = $('#plan-body'); if (!box) return;
  renderSubnav();
  if (!plan) { box.innerHTML = planLoading ? `<div class="plan-skeleton" aria-label="Loading the season plan"><span></span><span></span><span></span></div>` : `<div class="panel workspace-panel plan-empty-state">The season plan hasn't loaded yet.</div>`; return; }
  if (!plan.ready) { box.innerHTML = `<div class="panel workspace-panel plan-empty-state"><h3>The season plan isn't set up yet</h3><p>In RAM HQ's Apps Script, add the Script Properties PLAN_DOC_ID and PLAN_DECK_ID, then run <code>setupPlanning</code>.</p></div>`; return; }
  const months = planWeeks();
  editorShown = false;
  if (planView === 'slides') renderSlides(box);
  else {
    box.innerHTML = planView === 'weekly' ? planWeekly(months) : planView === 'strategy' ? planStrategy() : planThisWeek(months);
    box.insertAdjacentHTML('beforeend', planRail(box));
  }
  updateRail();
  const form = box.querySelector('[data-plan-form] textarea'); if (form) { form.focus(); form.setSelectionRange(form.value.length, form.value.length); }
}

const noTask = t => /^no tasks?\.?$/i.test(t.cell.text.trim());

function taskCard(t, big) {
  const done = plan.done[t.cell.key];
  if (noTask(t)) return `<article class="plan-task off"><header><strong>${esc(t.person)}</strong></header>${planText(t.cell, 'p')}<span class="plan-off">Nothing this week</span></article>`;
  return `<article class="plan-task${done ? ' done' : ''}${isMe(t.person) ? ' mine' : ''}">
    <header><strong>${esc(t.person)}</strong>${isMe(t.person) ? '<span class="ws-badge pink">You</span>' : ''}</header>
    ${planText(t.cell, 'p')}
    <label class="plan-check"><input type="checkbox" data-plan-done="${esc(t.cell.key)}"${done ? ' checked' : ''}/> ${done ? `Done${done.by ? ' · ' + esc(done.by.split(' ')[0]) : ''}` : 'Mark done'}</label>
  </article>`;
}

function planThisWeek(months) {
  const {week, next, upcoming, ended} = currentWeek(months), cp = nextCheckpoint(months);
  if (!week) return `<div class="panel workspace-panel plan-empty-state">The weekly plan has no weeks yet.</div>`;
  const kicker = upcoming ? 'Coming up' : ended ? 'Last week of the plan' : 'This week';
  const nextList = next ? `<section class="panel workspace-panel plan-next" id="plan-sec-next" data-rail="Next week"><div class="workspace-subtitle">NEXT WEEK · ${esc(next.month.section.split(':')[0].toUpperCase())}</div><h3>${esc(next.label.text)}</h3>
    <ul>${next.tasks.map(t => `<li><strong>${esc(t.person)}</strong><span>${esc(t.cell.text)}</span></li>`).join('')}</ul></section>` : '';
  return `<section class="panel workspace-panel plan-week" id="plan-sec-week" data-rail="${esc(kicker)}">
      <div class="workspace-panel-head"><div><div class="workspace-subtitle">${esc(kicker.toUpperCase())} · ${esc(week.month.section.split(':')[0].toUpperCase())}</div><h3>${planText(week.label)}</h3></div></div>
      <div class="plan-tasks">${week.tasks.map(t => taskCard(t, true)).join('')}</div>
    </section>
    ${cp ? `<section class="plan-checkpoint" id="plan-sec-cp" data-rail="Next checkpoint"><span class="plan-flag" aria-hidden="true"></span><div><div class="workspace-subtitle">NEXT CHECKPOINT</div>${planText(cp, 'p')}</div></section>` : ''}
    ${nextList}`;
}

function planWeekly(months) {
  const {week} = currentWeek(months);
  return months.map((m, i) => `<section class="panel workspace-panel plan-month" id="plan-sec-m${i}" data-rail="${esc(m.section.split(':')[0])}">
    <div class="workspace-panel-head"><div><div class="workspace-subtitle">WEEKLY PLAN</div><h3>${esc(m.section)}</h3></div></div>
    <div class="workspace-table-wrap"><table class="workspace-table plan-grid"><thead><tr><th>Week</th>${m.people.map(p => `<th>${esc(p)}</th>`).join('')}</tr></thead>
    <tbody>${m.rows.map(r => `<tr class="${week && week.label.key === r.label.key ? 'plan-now' : ''}"><th scope="row">${planText(r.label)}${week && week.label.key === r.label.key ? '<span class="ws-badge pink">This week</span>' : ''}</th>
      ${r.tasks.map(t => { const done = plan.done[t.cell.key]; if (noTask(t)) return `<td><div class="plan-cell plan-off">${planText(t.cell)}</div></td>`; return `<td class="${done ? 'done' : ''}"><div class="plan-cell"><input type="checkbox" aria-label="${esc(t.person)}: done" data-plan-done="${esc(t.cell.key)}"${done ? ' checked' : ''}/>${planText(t.cell)}</div></td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
    ${m.checkpoint ? `<div class="plan-checkpoint inline"><span class="plan-flag" aria-hidden="true"></span>${planText(m.checkpoint, 'p')}</div>` : ''}
  </section>`).join('') + planIntro('weekly');
}

function planIntro(part) {
  const intro = plan.items.filter(x => x.part === part && x.section === 'Overview' && x.table === null);
  return intro.length ? `<section class="panel workspace-panel plan-section plan-note">${intro.map(x => planText(x, 'p')).join('')}</section>` : '';
}

// Strategy: each section of the doc, laid out for what it holds. Tables become
// number tiles (targets), person cards (roles), cards (visit types), a month
// timeline, or a scorecard; dates only on the slides become a timeline.
const pad2 = n => String(n).padStart(2, '0');

function planStrategy() {
  const items = plan.items.filter(x => x.part === 'strategy');
  let n = 0;
  return `<div class="plan-doc">${[...new Set(items.map(x => x.section))].map((name, i) => {
    const list = items.filter(x => x.section === name);
    if (name === 'Overview') return planHero(list, i);
    return `<section class="plan-sec" id="plan-sec-${i}" data-rail="${esc(name)}"><header class="plan-sec-head"><span class="plan-sec-num">${pad2(++n)}</span><h3>${esc(name)}</h3></header>${sectionBody(name, list)}</section>`;
  }).join('')}</div>`;
}

function planHero(list, i) {
  const [lead, ...rest] = list.filter(x => x.kind !== 'slide' && x.table === null);
  return `<section class="plan-hero" id="plan-sec-${i}" data-rail="The season"><div class="plan-hero-kicker">The season</div>
    ${lead ? `<div class="plan-lead">${planText(lead, 'p')}</div>` : ''}${rest.map(x => planText(x, 'p')).join('')}${slideOnlyBlock(list.filter(x => x.kind === 'slide'), new Set())}</section>`;
}

function sectionBody(name, list) {
  const slides = list.filter(x => x.kind === 'slide'), used = new Set();
  let html = '', bullets = [];
  const quote = slides.find(x => /lead-in$/i.test(x.label));
  if (quote) { used.add(quote.key); html += `<blockquote class="plan-quote">${planText(quote, 'p')}</blockquote>`; }
  const flush = () => { if (bullets.length) { html += `<ul class="plan-bullets${/open decision/i.test(name) ? ' open' : ''}">${bullets.join('')}</ul>`; bullets = []; } };
  const drawn = new Set();
  list.filter(x => x.kind !== 'slide').forEach(x => {
    if (x.table !== null) {
      if (drawn.has(x.table)) return;
      flush(); drawn.add(x.table);
      html += planTable(list.filter(c => c.table === x.table), slides, used);
    } else if (x.kind === 'bullet') bullets.push(`<li>${planText(x)}</li>`);
    else { flush(); html += `<div class="plan-para${/:$/.test(x.text) ? ' plan-label' : ''}">${planText(x, 'p')}</div>`; }
  });
  flush();
  return html + slideOnlyBlock(slides.filter(x => !used.has(x.key)), used);
}

function planTable(cells, slides, used) {
  const at = (r, c) => cells.find(k => k.row === r && k.col === c);
  const t = (r, c, tag) => { const k = at(r, c); return k ? planText(k, tag) : ''; };
  const width = Math.max(...cells.map(c => c.col)) + 1;
  const head = Array.from({length: width}, (_, c) => at(0, c)?.text || '');
  const rows = [...new Set(cells.map(c => c.row))].filter(r => r > 0).sort((a, b) => a - b);

  // Roles: a blank corner and a name over each column → one card per person.
  if (!head[0] && width > 1) {
    return `<div class="plan-people">${head.slice(1).map((who, i) => {
      const c = i + 1, title = slides.find(x => x.label === who + ': title'), summary = slides.find(x => x.label === who + ': role summary');
      [title, summary].forEach(x => x && used.add(x.key));
      return `<article class="plan-person"><header><span class="plan-avatar" aria-hidden="true">${esc(who.charAt(0))}</span><div><strong>${esc(who)}</strong>${title ? `<div class="plan-person-title">${planText(title)}</div>` : ''}</div></header>
        ${summary ? `<div class="plan-person-summary">${planText(summary, 'p')}</div>` : ''}
        <dl>${rows.map(r => `<div><dt>${t(r, 0)}</dt><dd>${t(r, c)}</dd></div>`).join('')}</dl></article>`;
    }).join('')}</div>`;
  }
  // Targets: measure, last year, this year → number tiles.
  if (width === 3 && /target/i.test(head[2]) && /py\s?\d|last/i.test(head[1])) {
    return `<div class="plan-stats">${rows.map(r => `<div class="plan-stat"><div class="plan-stat-label">${t(r, 0)}</div><div class="plan-stat-value">${t(r, 2)}</div>
      <div class="plan-stat-sub"><span class="plan-field-label">${esc(head[1])}</span>${t(r, 1)}</div></div>`).join('')}</div>`;
  }
  // Month by month: a timeline with this month marked.
  if (width === 3 && /^month/i.test(head[0])) {
    const now = MONTHS[new Date().getMonth()];
    return `<div class="plan-months"><div class="plan-month-row plan-month-head">${head.map(h => `<span>${esc(h)}</span>`).join('')}</div>${rows.map(r => {
      const isNow = new RegExp('\\b' + now + '\\b', 'i').test(at(r, 0)?.text || '');
      return `<div class="plan-month-row${isNow ? ' now' : ''}"><div class="plan-month-name">${t(r, 0)}${isNow ? '<span class="ws-badge pink">Now</span>' : ''}</div><div>${t(r, 1)}</div><div class="plan-month-check"><span class="plan-flag" aria-hidden="true"></span>${t(r, 2)}</div></div>`;
    }).join('')}</div>`;
  }
  // Visit types (name, when, target) → cards.
  if (width === 3 && /target/i.test(head[2])) {
    return `<div class="plan-cards">${rows.map(r => `<article class="plan-card"><div class="plan-card-title">${t(r, 0)}</div>
      <div class="plan-card-field"><span class="plan-field-label">${esc(head[1])}</span>${t(r, 1)}</div><div class="plan-card-field goal"><span class="plan-field-label">${esc(head[2])}</span>${t(r, 2)}</div></article>`).join('')}</div>`;
  }
  // Measure and target → a scorecard.
  if (width === 2) {
    return `<ul class="plan-score"><li class="plan-score-head"><span>${esc(head[0])}</span><span>${esc(head[1])}</span></li>${rows.map(r => `<li><div>${t(r, 0)}</div><div class="plan-score-target">${t(r, 1)}</div></li>`).join('')}</ul>`;
  }
  return `<div class="workspace-table-wrap"><table class="workspace-table plan-grid"><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map(r => `<tr>${head.map((_, c) => c === 0 ? `<th scope="row">${t(r, c)}</th>` : `<td>${t(r, c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

// Words that are only on the slides: dates become a timeline, a checklist a
// checklist, a note a callout, and the cover slide's labels sit tucked away.
function slideOnlyBlock(items, used) {
  if (!items.length) return '';
  const parts = [], take = x => { used.add(x.key); return x; };
  const today = dayStart(new Date());
  let nextShown = false;
  const dates = items.filter(x => /: what happens$/.test(x.label)).map(what => {
    const date = items.find(x => x.label === what.label.replace(/: what happens$/, ''));
    take(what); if (date) take(date);
    const d = weekStart(date?.text || ''), past = d && d < today, next = !past && !nextShown && (nextShown = true);
    return `<li class="${past ? 'past' : ''}${next ? ' next' : ''}"><div class="plan-tl-date">${date ? planText(date) : ''}</div><div class="plan-tl-what">${planText(what)}${next ? '<span class="ws-badge pink">Next</span>' : ''}</div></li>`;
  });
  if (dates.length) parts.push(`<ol class="plan-timeline">${dates.join('')}</ol>`);
  const people = items.filter(x => /: title$/.test(x.label)).map(title => {
    const who = title.label.replace(/: title$/, ''), summary = items.find(x => x.label === who + ': role summary');
    take(title); if (summary) take(summary);
    return `<article class="plan-person"><header><span class="plan-avatar" aria-hidden="true">${esc(who.charAt(0))}</span><div><strong>${esc(who)}</strong><div class="plan-person-title">${planText(title)}</div></div></header>${summary ? `<div class="plan-person-summary">${planText(summary, 'p')}</div>` : ''}</article>`;
  });
  if (people.length) parts.push(`<div class="plan-people">${people.join('')}</div>`);
  const checks = items.filter(x => /^checklist \d/i.test(x.label)), checkHead = items.find(x => /^checklist heading/i.test(x.label));
  if (checks.length) {
    checks.forEach(take); if (checkHead) take(checkHead);
    parts.push(`<div class="plan-checklist">${checkHead ? `<div class="plan-checklist-head">${planText(checkHead)}</div>` : ''}<ul>${checks.map(x => `<li>${planText(x)}</li>`).join('')}</ul></div>`);
  }
  items.filter(x => /^note$/i.test(x.label)).forEach(x => { take(x); parts.push(`<div class="plan-callout"><span class="plan-callout-icon" aria-hidden="true">!</span>${planText(x, 'p')}</div>`); });
  const cover = items.filter(x => /^cover: /i.test(x.label)), rest = items.filter(x => !used.has(x.key) && !cover.includes(x));
  if (rest.length) parts.push(`<dl class="plan-dl">${rest.map(x => `<div><dt>${esc(x.label)}</dt><dd>${planText(x)}</dd></div>`).join('')}</dl>`);
  if (cover.length) {
    const open = cover.some(x => x.key === planEditing) ? ' open' : '';
    parts.push(`<details class="plan-more"${open}><summary>Cover slide wording</summary><dl class="plan-dl">${cover.map(x => `<div><dt>${esc(x.label.replace(/^cover: /i, '').replace(/ label$/i, ''))}</dt><dd>${planText(x)}</dd></div>`).join('')}</dl></details>`);
  }
  return parts.join('');
}

// The dot rail: one dot per section of the view; the pink one is where you are.
function planRail(box) {
  const secs = [...box.querySelectorAll('[data-rail]')];
  if (secs.length < 2) return '';
  return `<nav class="section-rail plan-rail" aria-label="Sections of the plan"><ol>${secs.map(sec => `<li><button type="button" data-rail-to="${esc(sec.id)}"><span class="rail-label">${esc(sec.dataset.rail)}</span></button></li>`).join('')}</ol></nav>`;
}

function updateRail() {
  const rail = $('#plan-body .plan-rail'); if (!rail || !rail.getClientRects().length) return;
  const dots = [...rail.querySelectorAll('[data-rail-to]')], line = window.innerHeight * 0.32;
  const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
  let on = 0;
  dots.forEach((d, i) => { const sec = document.getElementById(d.dataset.railTo); if (sec && sec.getBoundingClientRect().top <= line) on = i; });
  if (atEnd) on = dots.length - 1;
  dots.forEach((d, i) => { if (i === on) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current'); });
}
let railTick = false;
window.addEventListener('scroll', () => { if (railTick) return; railTick = true; requestAnimationFrame(() => { railTick = false; updateRail(); }); }, {passive: true});

/* ---------- the slide deck, next to its words ---------- */

// Every slide's text boxes are named for their slide ("p2_i11" is on slide p2),
// so each slide gets the plan's words that sit on it, in the order they appear.
function slidePages() {
  const pages = new Map(), num = v => Number(String(v).replace(/\D/g, '')) || 0;
  plan.items.forEach(x => x.slides.forEach((sl, i) => {
    const page = String(sl.id || '').split('_')[0]; if (!page) return;
    if (!pages.has(page)) pages.set(page, []);
    pages.get(page).push({x, sl, box: num(String(sl.id).split('_')[1])});
  }));
  return [...pages].sort((a, b) => num(a[0]) - num(b[0])).map(([id, words], n) => {
    words.sort((a, b) => a.box - b.box || (a.x.row ?? 0) - (b.x.row ?? 0) || (a.x.col ?? 0) - (b.x.col ?? 0));
    const count = {};
    words.forEach(w => { if (w.x.section !== 'Overview') count[w.x.section] = (count[w.x.section] || 0) + 1; });
    const top = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
    return {id, words, name: n === 0 ? 'Overview' : top ? top.split(':')[0] : `Slide ${n + 1}`};
  });
}

const cellAt = (t, r, c) => plan.items.find(k => k.table === t && k.row === r && k.col === c);
function wordLabel(x) {
  if (x.label) return x.label.replace(/^cover: /i, '').replace(/ label$/i, ' label');
  if (x.table !== null) return [x.col > 0 ? cellAt(x.table, x.row, 0)?.text : '', cellAt(x.table, 0, x.col)?.text].filter(Boolean).join(' · ') || x.section;
  return x.kind === 'bullet' ? 'Bullet' : 'Text';
}

function slideWord({x, sl}) {
  const shown = sl.follows ? x.text : sl.text;
  let body;
  if (planEditing === x.key && !editorShown) { editorShown = true; body = planEditor(x); }
  else body = `<span class="plan-text plan-editable" data-plan-edit="${esc(x.key)}" role="button" tabindex="0"${edited(x)}>${esc(shown)}<span class="plan-pencil" aria-hidden="true"></span><span class="sr-only"> (edit)</span></span>`;
  return `<li><div class="plan-word-label">${esc(wordLabel(x))}${x.inDoc ? '<span class="plan-word-tag">Also in the doc</span>' : ''}</div>${body}</li>`;
}

const deckUrl = (page, mode) => `https://docs.google.com/presentation/d/${encodeURIComponent(plan.deckId)}/${mode === 'edit' ? 'edit#slide=id.' + encodeURIComponent(page) : 'embed?start=false&loop=false&rm=minimal&slide=id.' + encodeURIComponent(page)}`;

// The viewer stays put while the words beside it change, so editing never reloads it.
function renderSlides(box) {
  if (!plan.deckId) { box.innerHTML = `<div class="panel workspace-panel plan-empty-state"><h3>One more step for the Slides view</h3><p>Paste the latest <code>Planning.gs</code> into RAM HQ's Apps Script and deploy a new version.</p></div>`; return; }
  const pages = slidePages();
  if (!pages.length) { box.innerHTML = `<div class="panel workspace-panel plan-empty-state">None of the plan's words are on a slide yet.</div>`; return; }
  if (!pages.some(p => p.id === planSlide)) planSlide = pages[0].id;
  const at = pages.findIndex(p => p.id === planSlide), page = pages[at];
  let shell = box.querySelector('.plan-slides');
  if (!shell || shell.dataset.deck !== plan.deckId) {
    box.innerHTML = `<div class="plan-slides" data-deck="${esc(plan.deckId)}">
      <nav class="plan-slide-strip" aria-label="Slides" data-slide-strip></nav>
      <div class="plan-slide-main">
        <div class="plan-slide-stage">
          <div class="plan-slide-frame"><iframe class="plan-deck-frame" title="Season plan slides" allowfullscreen></iframe></div>
          <div class="plan-slide-bar">
            <button class="ws-tool-button" data-slide-step="-1" type="button" aria-label="Previous slide">←</button><span data-slide-count></span><button class="ws-tool-button" data-slide-step="1" type="button" aria-label="Next slide">→</button>
            <span class="plan-slide-bar-end"><button class="ws-tool-button" data-slide-full type="button">Full screen</button><a class="ws-tool-button" data-slide-open target="_blank" rel="noopener">Open in Google Slides ↗</a></span>
          </div>
          <p class="plan-slide-help">The slide shows here when you're signed in to your BRYC Google account in this browser and can view the deck. If it doesn't load (Safari often blocks it), use Open in Google Slides. Layout, colors, and new slides are changed in Google Slides.</p>
        </div>
        <aside class="plan-slide-words" data-slide-words aria-live="polite"></aside>
      </div></div>`;
    shell = box.querySelector('.plan-slides');
  }
  const frame = shell.querySelector('iframe');
  if (frame.dataset.page !== page.id) { frame.dataset.page = page.id; frame.src = deckUrl(page.id); }
  shell.querySelector('[data-slide-strip]').innerHTML = pages.map((p, n) => `<button type="button" data-slide-go="${esc(p.id)}"${p.id === page.id ? ' aria-current="true"' : ''}><span>${n + 1}</span>${esc(p.name)}</button>`).join('');
  shell.querySelector('[data-slide-count]').textContent = `Slide ${at + 1} of ${pages.length}`;
  shell.querySelector('[data-slide-step="-1"]').disabled = at === 0;
  shell.querySelector('[data-slide-step="1"]').disabled = at === pages.length - 1;
  shell.querySelector('[data-slide-open]').href = deckUrl(page.id, 'edit');
  shell.querySelector('[data-slide-words]').innerHTML = `<div class="plan-slide-words-head"><div class="workspace-subtitle">WORDS ON THIS SLIDE</div><h3>${esc(page.name)}</h3><p>Click a line to change it. The slide reloads after you save.</p></div><ol>${page.words.map(slideWord).join('')}</ol>`;
  shell.querySelector('[data-slide-strip] [aria-current]')?.scrollIntoView({block: 'nearest', inline: 'nearest'});
}

function goToSlide(to) {
  const pages = slidePages(), at = pages.findIndex(p => p.id === planSlide);
  const next = typeof to === 'number' ? pages[Math.min(pages.length - 1, Math.max(0, at + to))] : pages.find(p => p.id === to);
  if (!next || next.id === planSlide) return;
  planSlide = next.id; planEditing = null; renderPlanning();
}

// After a save, Google needs a moment to redraw the slide.
function reloadSlide() {
  const f = $('.plan-deck-frame'); if (!f || planView !== 'slides') return;
  setTimeout(() => { if (f.isConnected) f.src = deckUrl(f.dataset.page) + '&t=' + Date.now(); }, 1500);
}

document.addEventListener('keydown', e => {
  if (planView !== 'slides' || !$('.plan-slides')?.getClientRects().length || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest('input,textarea,select,[contenteditable]')) return;
  if (e.key === 'ArrowLeft') goToSlide(-1); else if (e.key === 'ArrowRight') goToSlide(1);
});

function planItem(key) { return plan?.items.find(x => x.key === key); }

async function savePlanEdit(form) {
  const x = planItem(form.dataset.planForm); if (!x) return;
  const text = form.querySelector('[data-plan-main]').value.trim();
  const slides = x.slides.map((s, i) => s.follows ? null : (form.querySelector(`[data-plan-slide="${i}"]`)?.value.trim() ?? s.text));
  if (text === x.text && slides.every((v, i) => v === null || v === x.slides[i].text)) { planEditing = null; renderPlanning(); return; }
  const b = form.querySelector('.plan-save'); b.disabled = true; b.textContent = 'Saving…';
  try {
    const out = await api('savePlan', {key: x.key, text, slides, base: x.text});
    keepPlan(out.plan); planEditing = null; renderPlanning(); reloadSlide();
    const both = x.inDoc && x.slides.length;
    feedback(out.warnings?.length ? out.warnings.join(' ') : `Saved. ${both ? 'The plan doc and slides are' : x.inDoc ? 'The plan doc is' : 'The slides are'} updated.`, !!out.warnings?.length);
  } catch (e) { b.disabled = false; b.textContent = 'Save'; feedback(e.message, true); }
}

const planBox = $('#staff-planning');
if (planBox) {
  planBox.addEventListener('click', e => {
    const edit = e.target.closest('[data-plan-edit]');
    if (edit && !e.target.closest('input') && !e.target.closest('[data-plan-form]')) { planEditing = edit.dataset.planEdit; renderPlanning(); return; }
    if (e.target.closest('[data-plan-cancel]')) { planEditing = null; renderPlanning(); return; }
    if (e.target.closest('[data-plan-reload]')) openPlanning(true);
    const go = e.target.closest('[data-slide-go],[data-slide-step]');
    if (go) { goToSlide(go.dataset.slideGo || Number(go.dataset.slideStep)); return; }
    if (e.target.closest('[data-slide-full]')) { $('.plan-deck-frame')?.requestFullscreen?.(); return; }
    const to = e.target.closest('[data-rail-to]');
    if (to) { const sec = document.getElementById(to.dataset.railTo); if (sec) window.scrollTo({top: sec.getBoundingClientRect().top + window.scrollY - ($('.topbar')?.offsetHeight || 0) - 16, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'}); }
  });
  planBox.addEventListener('keydown', e => {
    const edit = e.target.closest('[data-plan-edit]');
    if (edit && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); planEditing = edit.dataset.planEdit; renderPlanning(); }
    if (e.key === 'Escape' && e.target.closest('[data-plan-form]')) { planEditing = null; renderPlanning(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target.closest('[data-plan-form]')) { e.preventDefault(); savePlanEdit(e.target.closest('[data-plan-form]')); }
  });
  planBox.addEventListener('submit', e => { const f = e.target.closest('[data-plan-form]'); if (f) { e.preventDefault(); savePlanEdit(f); } });
  planBox.addEventListener('change', async e => {
    const box = e.target.closest('[data-plan-done]'); if (!box) return;
    box.disabled = true;
    try { keepPlan((await api('planDone', {key: box.dataset.planDone, done: box.checked})).plan); renderPlanning(); }
    catch (err) { box.checked = !box.checked; box.disabled = false; feedback(err.message, true); }
  });
}

window.BRYCWorkspace = {load, reset, feedback, navigate};
})();
