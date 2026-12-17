// Planning tests: reading the plan from the doc and deck, editing it on the
// site, and writing each edit back into the doc and the slides.
// The doc and deck are small stand-ins with the real files' layout and made-up words.
// Usage (from apps-script/test): node --test planning.test.mjs
import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {Sheet, createEnv, token} from './harness.mjs';

let sheets, ctx, props, doc, deck;

/* ---------- a stand-in Google Doc ---------- */
const H = {TITLE: 'TITLE', HEADING1: 'HEADING1', HEADING2: 'HEADING2', HEADING3: 'HEADING3', NORMAL: 'NORMAL'};
function para(text, heading = 'NORMAL', bullet = false) {
  let value = text; const styled = [];
  const p = {
    getType: () => bullet ? 'LIST_ITEM' : 'PARAGRAPH', asParagraph: () => p, asListItem: () => p,
    getText: () => value, getHeading: () => heading,
    editAsText: () => ({ getText: () => value, getAttributes: () => ({BOLD: true, LINK_URL: null}),
      setText: t => { value = t; }, setAttributes: (a, b, attrs) => styled.push([a, b, attrs]) }),
    styled
  };
  return p;
}
function table(rows) {
  const cells = rows.map(r => r.map(t => { const p = para(t); return { getText: () => p.getText(), getNumChildren: () => 1, getChild: () => p, p }; }));
  return { getType: () => 'TABLE', asTable() { return this; }, getNumRows: () => cells.length,
    getRow: r => ({ getNumCells: () => cells[r].length, getCell: c => cells[r][c] }), getCell: (r, c) => cells[r][c], cells };
}
const grid = (head, n, fill) => [head].concat(Array.from({length: n}, (_, r) => head.map((h, c) => fill(r + 1, c))));
function makeDoc() {
  const kids = [
    para('Season plan', H.HEADING1),
    para('Book visits in January. Visit February through April.'),
    para('Targets', H.HEADING2),
    table(grid(['Measure', 'Last year', 'Target'], 4, (r, c) => c === 0 ? 'Measure ' + r : c === 1 ? String(10 * r) : String(20 * r))),
    para('Last year we visited 3 schools.'),
    para('Roles', H.HEADING2),
    table(grid(['', 'Avery', 'Blake', 'Casey'], 3, (r, c) => c === 0 ? 'Row ' + r : r === 2 ? String(c + 1) : `Area ${r}-${c}`)),
    para('Marcus is BRYC staff. Each of us owns a cohort.'),
    para('School visits', H.HEADING2),
    table(grid(['Visit', 'When', 'Target'], 4, (r, c) => `Visit ${r}-${c}`)),
    para('Send the school leader an invite.', H.NORMAL, true),
    para('Ask for the next date before leaving.', H.NORMAL, true),
    para('Enter cards by Friday.', H.NORMAL, true),
    para('Contact card data', H.HEADING2),
    para('Check each card.', H.NORMAL, true), para('Enter exactly what is written.', H.NORMAL, true),
    para('Phone numbers need 10 digits.', H.NORMAL, true), para('Scan every card.', H.NORMAL, true),
    para('If a record looks wrong, fix it.', H.NORMAL, true),
    para('RAM HQ site', H.HEADING2),
    para('Every school touchpoint goes in the site.'),
    para('Month by month', H.HEADING2),
    table(grid(['Month', 'Focus', 'Checkpoint'], 7, (r, c) => `Month ${r}-${c}`)),
    para('Weekly check-in', H.HEADING2),
    table(grid(['Measure', 'Target'], 7, (r, c) => `Check ${r}-${c}`)),
    para('If we are 15% behind, add visits.'),
    para('Weekly action plan', H.HEADING1),
    para('January', H.HEADING2),
    table([['Week', 'Avery', 'Blake', 'Casey'], ['Jan 4 · Kickoff', 'Email schools.', 'Order cards.', 'Training.'], ['Jan 11', 'Calls.', 'Calls.', 'Lunch dates.']]),
    para('Checkpoint, Jan 29: 40 visits booked.')
  ];
  return { kids, getBody: () => ({ getNumChildren: () => kids.length, getChild: i => kids[i], getTables: () => kids.filter(k => k.getType() === 'TABLE') }) };
}

/* ---------- a stand-in Google Slides deck ---------- */
function makeDeck(doc) {
  const shapes = {}, tables = {};
  const range = t => { let v = t; return { asString: () => v + '\n', setText: x => { v = x; }, get value() { return v; } }; };
  const shape = (id, text) => { shapes[id] = range(text); };
  shape('p1_i14', 'Book visits in January.');           // shorter than the doc
  [[1, 'p2_i12', 'p2_i13', 'p2_i11'], [2, 'p2_i17', 'p2_i18', 'p2_i16'], [3, 'p2_i22', 'p2_i23', 'p2_i21'], [4, 'p2_i27', 'p2_i28', 'p2_i26']]
    .forEach(([r, a, b, c]) => { shape(a, 'Measure ' + r); shape(b, 'PY27: ' + 10 * r); shape(c, String(20 * r)); });
  shape('p2_i26', '80%');                                // differs from the doc's "80"
  shape('p2_i29', 'Last year we visited 3 schools.');
  ['p4_i15', 'p4_i23', 'p4_i31'].forEach((id, i) => shape(id, `Area 1-${i + 1}`));
  ['p4_i16', 'p4_i24', 'p4_i32'].forEach((id, i) => shape(id, `${i + 2} visits a week`));
  shape('p4_i33', 'Each of us owns a cohort.');
  shape('p5_i12', 'Send an invite.'); shape('p5_i15', 'Ask for the next date.'); shape('p5_i18', 'Cards by Friday.');
  ['p6_i11', 'p6_i13', 'p6_i15', 'p6_i17', 'p6_i19'].forEach(id => shape(id, 'Slide rule ' + id));
  shape('p7_i9', 'Every school touchpoint goes in the site.');
  shape('p9_i10', 'If we are 15% behind, add visits.');
  // Slide-only words
  ['p3_i10', 'p1_i16'].forEach(id => shape(id, 'Jan 4')); shape('p3_i11', 'Outreach starts');
  ['p3_i13', 'p3_i14', 'p3_i16', 'p3_i17', 'p3_i19', 'p3_i20', 'p3_i22', 'p3_i23', 'p3_i25', 'p3_i26', 'p3_i28', 'p3_i29', 'p3_i30',
    'p1_i17', 'p1_i19', 'p1_i20', 'p1_i22', 'p1_i23', 'p1_i25', 'p1_i26', 'p4_i10', 'p4_i12', 'p4_i18', 'p4_i20', 'p4_i26', 'p4_i28',
    'p6_i9', 'p7_i10', 'p7_i12', 'p7_i14', 'p7_i16', 'p7_i18', 'p7_i20'].forEach(id => { if (!shapes[id]) shape(id, 'Slide ' + id); });
  // Tables that match the doc cell for cell
  const kids = doc.getBody().getTables();
  [['p5_i9', 2], ['p8_i9', 3], ['p9_i9', 4]].forEach(([id, t]) => { tables[id] = kids[t].cells.map(row => row.map(c => range(c.getText()))); });
  tables.p8_i9[1][1].setText('Short month focus');         // the slide's shorter words
  return { shapes, tables, getPageElementById: id => (shapes[id] || tables[id]) ? {
    asShape: () => ({ getText: () => shapes[id] }), asTable: () => ({ getCell: (r, c) => ({ getText: () => tables[id][r][c] }) }) } : null };
}

beforeEach(() => {
  ({sheets, ctx, props} = createEnv());
  sheets.STAFF = new Sheet('STAFF', 90, ['Email', 'Name', 'Role', 'Active', 'Added']);
  sheets.STAFF.appendRow(['ana@thebryc.org', 'Ana Staff', 'Staff', true, '']);
  doc = makeDoc(); deck = makeDeck(doc);
  ctx.DocumentApp = { ElementType: {PARAGRAPH: 'PARAGRAPH', LIST_ITEM: 'LIST_ITEM', TABLE: 'TABLE'}, ParagraphHeading: H, openById: id => { assert.equal(id, 'doc-1'); return doc; } };
  ctx.SlidesApp = { openById: id => { assert.equal(id, 'deck-1'); return deck; } };
  Object.assign(props, {PLAN_DOC_ID: 'doc-1', PLAN_DECK_ID: 'deck-1'});
});

const call = body => ctx.doPost({postData: {contents: JSON.stringify(body)}}).body;
const ana = (staffAction, extra = {}) => call(Object.assign({staffAction, idToken: token('uid-ana', 'ana@thebryc.org')}, extra));
const item = (plan, pred) => plan.items.find(pred);
const docCell = (t, r, c) => doc.getBody().getTables()[t].cells[r][c].getText();

test('setup reads the doc and deck into PLAN, once', () => {
  assert.equal(ana('plan').plan.ready, false, 'nothing until setup');
  ctx.setupPlanning();
  const {plan} = ana('plan');
  assert.equal(plan.ready, true);
  const target = item(plan, x => x.table === 0 && x.row === 1 && x.col === 2);
  assert.equal(target.text, '20', 'numbers stay text');
  assert.equal(target.section, 'Targets');
  assert.deepEqual(target.slides, [{id: 'p2_i11', follows: true, text: ''}], 'the slide shows the same number');
  assert.equal(plan.deckId, 'deck-1', 'the workspace can show the deck');
  const pct = item(plan, x => x.table === 0 && x.row === 4 && x.col === 2);
  assert.deepEqual(pct.slides, [{id: 'p2_i26', follows: false, text: '80%'}], 'the slide has its own words');
  assert.deepEqual(item(plan, x => x.table === 0 && x.row === 1 && x.col === 1).slides, [{id: 'p2_i13', follows: true, text: ''}], 'PY27: {} wraps the doc');
  const week = item(plan, x => x.part === 'weekly' && x.kind === 'cell' && x.text === 'Email schools.');
  assert.equal(week.section, 'January');
  const keyDate = item(plan, x => x.kind === 'slide' && x.label === 'Jan 4');
  assert.equal(keyDate.section, 'Key dates'); assert.equal(keyDate.inDoc, false);
  assert.ok(plan.items.findIndex(x => x.section === 'Key dates') > plan.items.findLastIndex(x => x.section === 'Targets'), 'Key dates come after Targets');
  // Running setup again leaves PLAN alone.
  ana('savePlan', {key: target.key, text: '25'});
  ctx.setupPlanning();
  assert.equal(item(ana('plan').plan, x => x.key === target.key).text, '25');
});

test('an edit is saved and written into the doc and the matching slide', () => {
  ctx.setupPlanning();
  const target = item(ana('plan').plan, x => x.table === 0 && x.row === 1 && x.col === 2);
  const out = ana('savePlan', {key: target.key, text: '1,200', base: '20'});
  assert.equal(out.ok, true, out.error); assert.deepEqual(out.warnings, []);
  assert.equal(docCell(0, 1, 2), '1,200');
  assert.equal(deck.shapes.p2_i11.value, '1,200');
  const saved = item(out.plan, x => x.key === target.key);
  assert.equal(saved.text, '1,200'); assert.equal(saved.updatedBy, 'Ana Staff');
  // A wrapped slide follows the doc: "PY27: {}".
  const py27 = item(out.plan, x => x.table === 0 && x.row === 2 && x.col === 1);
  ana('savePlan', {key: py27.key, text: '708'});
  assert.equal(deck.shapes.p2_i18.value, 'PY27: 708');
  assert.equal(docCell(0, 2, 1), '708');
});

test('a slide with its own words gets the words given for it', () => {
  ctx.setupPlanning();
  const pct = item(ana('plan').plan, x => x.table === 0 && x.row === 4 && x.col === 2);
  ana('savePlan', {key: pct.key, text: '100% of goal', slides: ['100%']});
  assert.equal(docCell(0, 4, 2), '100% of goal');
  assert.equal(deck.shapes.p2_i26.value, '100%');
  const bullet = item(ana('plan').plan, x => x.text === 'Enter cards by Friday.');
  assert.equal(bullet.kind, 'bullet');
  const out = ana('savePlan', {key: bullet.key, text: 'Enter cards by Friday of the visit week.', slides: ['Enter every card by Friday.']});
  assert.equal(doc.kids.find(k => k.getType() === 'LIST_ITEM' && /visit week/.test(k.getText())).getText(), 'Enter cards by Friday of the visit week.');
  assert.equal(deck.shapes.p5_i18.value, 'Enter every card by Friday.');
  assert.ok(doc.kids.find(k => k.getType() === 'LIST_ITEM' && /visit week/.test(k.getText())).styled.length, 'the look of the bullet is kept');
  assert.deepEqual(item(out.plan, x => x.key === bullet.key).slides, [{id: 'p5_i18', follows: false, text: 'Enter every card by Friday.'}]);
  // A matching slide table cell
  const month = item(ana('plan').plan, x => x.table === 3 && x.row === 2 && x.col === 2);
  ana('savePlan', {key: month.key, text: 'Feb 26: 30 visits'});
  assert.equal(deck.tables.p8_i9[2][2].value, 'Feb 26: 30 visits');
});

test('words only on a slide are edited on the slide, including the cover', () => {
  ctx.setupPlanning();
  const jan = item(ana('plan').plan, x => x.kind === 'slide' && x.label === 'Jan 4');
  ana('savePlan', {key: jan.key, text: 'Jan 5'});
  assert.equal(deck.shapes.p3_i10.value, 'Jan 5'); assert.equal(deck.shapes.p1_i16.value, 'Jan 5', 'the cover date follows');
});

test('a weekly task edit lands in the right cell, and tasks can be checked off', () => {
  ctx.setupPlanning();
  const task = item(ana('plan').plan, x => x.part === 'weekly' && x.text === 'Order cards.');
  ana('savePlan', {key: task.key, text: 'Order flyers and cards.'});
  const weekly = doc.getBody().getTables()[5];
  assert.equal(weekly.cells[1][2].getText(), 'Order flyers and cards.');
  assert.equal(weekly.cells[2][2].getText(), 'Calls.', 'the identical cell next week is untouched');
  let out = ana('planDone', {key: task.key, done: true});
  assert.deepEqual(Object.keys(out.plan.done), [task.key]); assert.equal(out.plan.done[task.key].by, 'Ana Staff');
  out = ana('planDone', {key: task.key, done: false});
  assert.deepEqual(out.plan.done, {});
  const target = item(out.plan, x => x.part === 'strategy' && x.kind === 'cell');
  assert.match(ana('planDone', {key: target.key, done: true}).error, /Only weekly tasks/);
});

test('refusals: empty, too long, headings, someone else just changed it, non-staff', () => {
  ctx.setupPlanning();
  const plan = ana('plan').plan;
  const target = item(plan, x => x.table === 0 && x.row === 1 && x.col === 2);
  assert.match(ana('savePlan', {key: target.key, text: '  '}).error, /enter the text/);
  assert.match(ana('savePlan', {key: target.key, text: 'x'.repeat(1300)}).error, /under 1200/);
  assert.match(ana('savePlan', {key: item(plan, x => x.kind === 'th').key, text: 'X'}).error, /headings/);
  ana('savePlan', {key: target.key, text: '30', base: '20'});
  assert.match(ana('savePlan', {key: target.key, text: '40', base: '20'}).error, /Ana Staff just changed this/);
  assert.match(ana('savePlan', {key: 'nope', text: 'x'}).error, /no longer there/);
  const stranger = call({staffAction: 'plan', idToken: token('uid-x', 'x@example.com')});
  assert.equal(stranger.ok, false);
});

test('a doc or slide changed by hand is left alone, with a warning', () => {
  ctx.setupPlanning();
  const target = item(ana('plan').plan, x => x.table === 0 && x.row === 1 && x.col === 2);
  doc.getBody().getTables()[0].cells[1][2].p.editAsText().setText('99');
  deck.shapes.p2_i11.setText('99');
  const out = ana('savePlan', {key: target.key, text: '50'});
  assert.equal(out.ok, true);
  assert.equal(out.warnings.length, 2);
  assert.equal(docCell(0, 1, 2), '99'); assert.equal(deck.shapes.p2_i11.value, '99');
  assert.equal(item(out.plan, x => x.key === target.key).text, '50', 'saved on the site');
});

test('setup without the file IDs explains what to add', () => {
  delete props.PLAN_DOC_ID;
  assert.throws(() => ctx.setupPlanning(), /PLAN_DOC_ID/);
});
