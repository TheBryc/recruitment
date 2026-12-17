/* =========================================================
   PLANNING (RAM Workspace → Planning)

   The season plan lives in two Google files: the strategy doc (with the
   weekly action plan) and the slide deck. The team edits the plan only on
   the site; every save is written into the doc and, where the same words
   are on a slide, into the deck too. Nobody needs to open either file.

   RAM HQ keeps the plan on the PLAN tab, one row per piece of text (a
   paragraph, a bullet, a table cell, or text that's only on a slide), and
   which weekly tasks are done on PLAN_DONE.

   Setup: add Script Properties PLAN_DOC_ID and PLAN_DECK_ID (the long ID in
   each file's link), then run setupPlanning() once from the Apps Script editor. It reads
   the doc and the deck into PLAN. If someone edits the doc or deck by hand
   afterward, run reimportPlanning() to read them again (this replaces PLAN).
   ========================================================= */

const PLANNING = {
  // The files' IDs (from their links) are Script Properties: PLAN_DOC_ID and PLAN_DECK_ID.
  sheet: 'PLAN',
  doneSheet: 'PLAN_DONE',
  headers: ['Key', 'Part', 'Section', 'Kind', 'Label', 'Text', 'Doc Ref', 'Slides', 'Order', 'Updated', 'Updated By'],
  doneHeaders: ['Key', 'Done', 'By', 'At'],
  maxLength: 1200,

  // Where the doc's words are also on a slide. A doc table cell is
  // {t, r, c} (tables counted from the top of the doc, rows and columns from 0);
  // a paragraph or bullet is matched by how it starts. `tpl` is how the slide
  // wraps the doc's text ("PY27: {}"). When the slide's words differ from the
  // doc, the site shows a second, shorter "On the slide" field.
  links: [
    { starts: 'Book visits in January', slide: { id: 'p1_i14' } },
    // Targets (slide 2)
    { t: 0, r: 1, c: 0, slide: { id: 'p2_i12' } }, { t: 0, r: 1, c: 1, slide: { id: 'p2_i13', tpl: 'PY27: {}' } }, { t: 0, r: 1, c: 2, slide: { id: 'p2_i11' } },
    { t: 0, r: 2, c: 0, slide: { id: 'p2_i17' } }, { t: 0, r: 2, c: 1, slide: { id: 'p2_i18', tpl: 'PY27: {}' } }, { t: 0, r: 2, c: 2, slide: { id: 'p2_i16' } },
    { t: 0, r: 3, c: 0, slide: { id: 'p2_i22' } }, { t: 0, r: 3, c: 1, slide: { id: 'p2_i23', tpl: 'PY27: {}' } }, { t: 0, r: 3, c: 2, slide: { id: 'p2_i21' } },
    { t: 0, r: 4, c: 0, slide: { id: 'p2_i27' } }, { t: 0, r: 4, c: 1, slide: { id: 'p2_i28', tpl: 'PY27: {}' } }, { t: 0, r: 4, c: 2, slide: { id: 'p2_i26' } },
    { starts: 'Last year we visited', slide: { id: 'p2_i29' } },
    // Roles (slide 4)
    { t: 1, r: 1, c: 1, slide: { id: 'p4_i15' } }, { t: 1, r: 1, c: 2, slide: { id: 'p4_i23' } }, { t: 1, r: 1, c: 3, slide: { id: 'p4_i31' } },
    { t: 1, r: 2, c: 1, slide: { id: 'p4_i16', tpl: '{} visits a week' } }, { t: 1, r: 2, c: 2, slide: { id: 'p4_i24', tpl: '{} visits a week' } },
    { t: 1, r: 2, c: 3, slide: { id: 'p4_i32', tpl: '{} visits a week' } },
    { starts: 'Marcus is BRYC', slide: { id: 'p4_i33' } },
    // School visits (slide 5)
    { starts: 'Send the school leader', slide: { id: 'p5_i12' } }, { starts: 'Ask for the next date', slide: { id: 'p5_i15' } },
    { starts: 'Enter cards by Friday', slide: { id: 'p5_i18' } },
    // Contact card data (slide 6)
    { starts: 'Check each card', slide: { id: 'p6_i11' } }, { starts: 'Enter exactly what is written', slide: { id: 'p6_i13' } },
    { starts: 'Phone numbers need', slide: { id: 'p6_i15' } }, { starts: 'Scan every card', slide: { id: 'p6_i17' } },
    { starts: 'If a record looks wrong', slide: { id: 'p6_i19' } },
    // RAM HQ site (slide 7)
    { starts: 'Every school touchpoint', slide: { id: 'p7_i9' } },
    // Weekly check-in (slide 9)
    { starts: 'If we are 15%', slide: { id: 'p9_i10' } }
  ],
  // Whole doc tables that match a slide table cell for cell: [doc table, slide table, rows].
  tableLinks: [[2, 'p5_i9', 4], [3, 'p8_i9', 7], [4, 'p9_i9', 7]],

  // Words that are only on the slides, shown in the matching section on the site.
  slideOnly: [
    ['Key dates', 'Jan 4', [{ id: 'p3_i10' }, { id: 'p1_i16' }]], ['Key dates', 'Jan 4: what happens', [{ id: 'p3_i11' }]],
    ['Key dates', 'Feb 1', [{ id: 'p3_i13' }, { id: 'p1_i19' }]], ['Key dates', 'Feb 1: what happens', [{ id: 'p3_i14' }]],
    ['Key dates', 'Feb 8–12', [{ id: 'p3_i16' }]], ['Key dates', 'Feb 8–12: what happens', [{ id: 'p3_i17' }]],
    ['Key dates', 'Mar 29–Apr 2', [{ id: 'p3_i19' }]], ['Key dates', 'Mar 29–Apr 2: what happens', [{ id: 'p3_i20' }]],
    ['Key dates', 'Apr 30', [{ id: 'p3_i22' }, { id: 'p1_i22' }]], ['Key dates', 'Apr 30: what happens', [{ id: 'p3_i23' }]],
    ['Key dates', 'May 1', [{ id: 'p3_i25' }]], ['Key dates', 'May 1: what happens', [{ id: 'p3_i26' }]],
    ['Key dates', 'Jun 15', [{ id: 'p3_i28' }, { id: 'p1_i25' }]], ['Key dates', 'Jun 15: what happens', [{ id: 'p3_i29' }]],
    ['Key dates', 'Note', [{ id: 'p3_i30' }]],
    ['Key dates', 'Cover: Jan 4 label', [{ id: 'p1_i17' }]], ['Key dates', 'Cover: Feb 1 label', [{ id: 'p1_i20' }]],
    ['Key dates', 'Cover: Apr 30 label', [{ id: 'p1_i23' }]], ['Key dates', 'Cover: Jun 15 label', [{ id: 'p1_i26' }]],
    ['Roles', 'Forrest: title', [{ id: 'p4_i10' }]], ['Roles', 'Forrest: role summary', [{ id: 'p4_i12' }]],
    ['Roles', 'Marcus: title', [{ id: 'p4_i18' }]], ['Roles', 'Marcus: role summary', [{ id: 'p4_i20' }]],
    ['Roles', 'Ambrose: title', [{ id: 'p4_i26' }]], ['Roles', 'Ambrose: role summary', [{ id: 'p4_i28' }]],
    ['Contact card data', 'Slide lead-in', [{ id: 'p6_i9' }]],
    ['RAM HQ site', 'Checklist heading', [{ id: 'p7_i10' }]],
    ['RAM HQ site', 'Checklist 1', [{ id: 'p7_i12' }]], ['RAM HQ site', 'Checklist 2', [{ id: 'p7_i14' }]],
    ['RAM HQ site', 'Checklist 3', [{ id: 'p7_i16' }]], ['RAM HQ site', 'Checklist 4', [{ id: 'p7_i18' }]],
    ['RAM HQ site', 'Checklist 5', [{ id: 'p7_i20' }]]
  ]
};


/* =========================================================
   SETUP (run from the Apps Script editor)
   ========================================================= */

function setupPlanning() {

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(PLANNING.sheet);
  if (sheet && sheet.getLastRow() > 1) {
    console.log('PLAN already has the plan. To read the doc and deck again (replacing PLAN), run reimportPlanning().');
    return;
  }
  const out = importPlan(ss, 'Setup');
  console.log(`Read ${out.items} pieces of the plan (${out.linked} also on a slide, ${out.slideOnly} only on a slide).`);
  if (out.problems.length) console.log('Check these:\n' + out.problems.join('\n'));
}


function reimportPlanning() {

  const out = importPlan(SpreadsheetApp.getActiveSpreadsheet(), 'Reimport');
  console.log(`Read ${out.items} pieces of the plan again.`);
  if (out.problems.length) console.log('Check these:\n' + out.problems.join('\n'));
}


// Reads the doc (and the slides that match it) into PLAN.
function importPlan(ss, by) {

  const body = DocumentApp.openById(planFile('PLAN_DOC_ID')).getBody();
  const deck = SlidesApp.openById(planFile('PLAN_DECK_ID'));
  const items = [], problems = [];
  let part = 'strategy', section = 'Overview', table = -1;

  for (let i = 0; i < body.getNumChildren(); i++) {
    const el = body.getChild(i), type = el.getType();
    if (type === DocumentApp.ElementType.PARAGRAPH || type === DocumentApp.ElementType.LIST_ITEM) {
      const p = textElement(el);
      const text = cleanValue(p.getText());
      if (!text) continue;
      const heading = type === DocumentApp.ElementType.PARAGRAPH ? p.getHeading() : null;
      if (heading === DocumentApp.ParagraphHeading.HEADING1 || heading === DocumentApp.ParagraphHeading.TITLE) {
        if (/weekly action plan/i.test(text)) part = 'weekly';
        section = 'Overview';
        continue;
      }
      if (heading === DocumentApp.ParagraphHeading.HEADING2 || heading === DocumentApp.ParagraphHeading.HEADING3) { section = text; continue; }
      items.push({ part, section, kind: type === DocumentApp.ElementType.LIST_ITEM ? 'bullet' : 'para', text, doc: { p: true }, slides: [] });
    } else if (type === DocumentApp.ElementType.TABLE) {
      table++;
      const t = el.asTable();
      for (let r = 0; r < t.getNumRows(); r++) {
        const row = t.getRow(r);
        for (let c = 0; c < row.getNumCells(); c++) {
          items.push({ part, section, kind: r === 0 ? 'th' : 'cell', text: cleanValue(row.getCell(c).getText()), doc: { t: table, r, c }, slides: [] });
        }
      }
    }
  }

  const cell = (t, r, c) => items.find(x => x.doc.t === t && x.doc.r === r && x.doc.c === c);
  const link = (item, ref, where) => {
    if (!item) { problems.push(`Not found in the doc: ${where}`); return; }
    const onSlide = readSlide(deck, ref);
    if (onSlide === null) { problems.push(`Not found in the deck: ${ref.id}`); return; }
    const follows = onSlide === wrapForSlide(ref, item.text);
    item.slides.push(Object.assign({}, ref, { follows, text: follows ? '' : onSlide }));
  };
  PLANNING.links.forEach(l => {
    const item = l.starts ? items.find(x => x.doc.p && x.text.indexOf(l.starts) === 0) : cell(l.t, l.r, l.c);
    link(item, l.slide, l.starts || `table ${l.t + 1}, row ${l.r + 1}, column ${l.c + 1}`);
  });
  PLANNING.tableLinks.forEach(([t, id, rows]) => {
    for (let r = 1; r <= rows; r++) {
      for (let c = 0; c < 3; c++) {
        const item = cell(t, r, c);
        if (item) link(item, { id, row: r, col: c }, `table ${t + 1}, row ${r + 1}`);
      }
    }
  });

  // Slide-only words go right after their section's last piece.
  PLANNING.slideOnly.forEach(([sectionName, label, refs]) => {
    const text = readSlide(deck, refs[0]);
    if (text === null) { problems.push(`Not found in the deck: ${refs[0].id}`); return; }
    const slides = refs.map((ref, i) => {
      const other = i ? readSlide(deck, ref) : text;
      return Object.assign({}, ref, { follows: other === text, text: other === text ? '' : (other || '') });
    });
    const item = { part: 'strategy', section: sectionName, kind: 'slide', label, text, doc: null, slides };
    let at = -1;
    items.forEach((x, i) => { if (x.part === 'strategy' && x.section === sectionName) at = i; });
    if (at < 0) {   // a section the doc doesn't have (Key dates): after Targets
      items.forEach((x, i) => { if (x.part === 'strategy' && (x.section === 'Targets' || x.section === sectionName)) at = i; });
    }
    items.splice(at < 0 ? items.length : at + 1, 0, item);
  });

  const now = new Date();
  const rows = items.map((x, i) => [
    planKey(x, i), x.part, x.section, x.kind, x.label || '', planText(x.text), x.doc ? JSON.stringify(x.doc) : '',
    JSON.stringify(x.slides), i + 1, now, by
  ]);

  withLock(() => {
    const sheet = portalSheetWith(ss, PLANNING.sheet, PLANNING.headers);
    if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).clearContent();
    if (rows.length) sheet.getRange(2, 1, rows.length, PLANNING.headers.length).setValues(rows);
  });

  return { items: items.length, linked: items.filter(x => x.doc && x.slides.length).length, slideOnly: items.filter(x => !x.doc).length, problems };
}


function planFile(name) {

  const id = cleanValue(PropertiesService.getScriptProperties().getProperty(name));
  if (!id) throw new PortalError(`Add the Script Property ${name} (the ID from the file's link), then run setupPlanning().`);
  return id;
}


// Stable keys: table cells by position, everything else by order.
function planKey(x, i) {

  if (x.doc && x.doc.t !== undefined) return `t${x.doc.t}-r${x.doc.r}-c${x.doc.c}`;
  if (!x.doc) return 'slide-' + x.slides[0].id + (x.slides[0].row !== undefined ? `-${x.slides[0].row}-${x.slides[0].col}` : '');
  return 'p' + (i + 1);
}


// Sheets turns "1,200", "60" and "100%" into numbers; a leading ' keeps them text.
function planText(text) { return "'" + String(text || ''); }
function readPlanText(value) { return String(value === null || value === undefined ? '' : value).replace(/^'/, ''); }


function wrapForSlide(ref, text) { return ref.tpl ? ref.tpl.replace('{}', text) : text; }


/* =========================================================
   READING AND WRITING THE DOC AND DECK
   ========================================================= */

function slideRange(deck, ref) {

  const el = deck.getPageElementById(ref.id);
  if (!el) return null;
  return ref.row !== undefined ? el.asTable().getCell(ref.row, ref.col).getText() : el.asShape().getText();
}


function readSlide(deck, ref) {

  try {
    const range = slideRange(deck, ref);
    return range ? cleanValue(range.asString()) : null;
  } catch (err) {
    return null;
  }
}


// Replaces a doc paragraph's words, keeping the look of its first letter.
function setDocText(paragraph, text) {

  const edit = paragraph.editAsText();
  const before = edit.getText().length ? edit.getAttributes(0) : null;
  edit.setText(text);
  if (before && text.length) {
    const keep = {};
    Object.keys(before).forEach(k => { if (before[k] !== null && before[k] !== undefined) keep[k] = before[k]; });
    edit.setAttributes(0, text.length - 1, keep);
  }
}


// Finds where an item is in the doc now. Null if it's been changed by hand.
function findInDoc(body, doc, was) {

  if (doc.t !== undefined) {
    const t = body.getTables()[doc.t];
    if (!t || doc.r >= t.getNumRows() || doc.c >= t.getRow(doc.r).getNumCells()) return null;
    const cell = t.getCell(doc.r, doc.c);
    if (cleanValue(cell.getText()) !== was) return null;
    return cell.getNumChildren() ? textElement(cell.getChild(0)) : null;
  }
  for (let i = 0; i < body.getNumChildren(); i++) {
    const el = body.getChild(i), type = el.getType();
    if ((type === DocumentApp.ElementType.PARAGRAPH || type === DocumentApp.ElementType.LIST_ITEM) && cleanValue(textElement(el).getText()) === was) return textElement(el);
  }
  return null;
}


// A doc element as the paragraph or bullet it is.
function textElement(el) {

  return el.getType() === DocumentApp.ElementType.LIST_ITEM ? el.asListItem() : el.asParagraph();
}


/* =========================================================
   THE WORKSPACE (Staff.gs routes these)
   ========================================================= */

function planItems(ss) {

  return readObjects(ss.getSheetByName(PLANNING.sheet)).filter(r => cleanValue(r.Key)).map(r => {
    let slides = [];
    try { slides = JSON.parse(cleanValue(r.Slides) || '[]'); } catch (e) { slides = []; }
    return {
      key: cleanValue(r.Key), part: cleanValue(r.Part), section: cleanValue(r.Section), kind: cleanValue(r.Kind),
      label: cleanValue(r.Label), text: readPlanText(r.Text).trim(), order: Number(r.Order) || 0,
      doc: cleanValue(r['Doc Ref']) ? JSON.parse(cleanValue(r['Doc Ref'])) : null,
      slides: slides.map(s => ({ id: String(s.id || ''), follows: !!s.follows, text: s.follows ? '' : String(s.text || '') })),
      updated: r.Updated instanceof Date ? r.Updated.toISOString() : cleanValue(r.Updated), updatedBy: cleanValue(r['Updated By'])
    };
  }).sort((a, b) => a.order - b.order);
}


function staffPlan(ss, staff) {

  const items = planItems(ss).map(x => ({ key: x.key, part: x.part, section: x.section, kind: x.kind, label: x.label, text: x.text,
    table: x.doc && x.doc.t !== undefined ? x.doc.t : null, row: x.doc ? x.doc.r : null, col: x.doc ? x.doc.c : null,
    inDoc: !!x.doc, slides: x.slides, updated: x.updated, updatedBy: x.updatedBy }));
  const done = {};
  readObjects(ss.getSheetByName(PLANNING.doneSheet)).forEach(r => {
    if (isTrue(r.Done)) done[cleanValue(r.Key)] = { by: cleanValue(r.By), at: r.At instanceof Date ? r.At.toISOString() : cleanValue(r.At) };
  });
  // The deck's ID lets the workspace show the slides next to their words.
  const deckId = PropertiesService.getScriptProperties().getProperty('PLAN_DECK_ID') || '';
  return { plan: { ready: items.length > 0, items, done, deckId } };
}


// Saves one piece of the plan, then writes it into the doc and the slides.
// payload: { key, text, slides: [text for each slide that has its own words], base }
function staffSavePlan(ss, staff, payload) {

  const key = cleanValue(payload.key);
  const text = cleanValue(payload.text).replace(/\s*\n\s*/g, ' ');
  if (!text) throw new PortalError('Please enter the text, or keep what was there.');
  if (text.length > PLANNING.maxLength) throw new PortalError(`Please keep this under ${PLANNING.maxLength} characters.`);

  const warnings = [];
  withLock(() => {
    const sheet = ss.getSheetByName(PLANNING.sheet);
    const found = sheet && findRow(sheet, 'Key', key);
    if (!found) throw new PortalError('That part of the plan is no longer there. Reload the plan.');
    const item = planItems(ss).find(x => x.key === key);
    if (item.kind === 'th') throw new PortalError('Table headings can\'t be changed here.');
    if (payload.base !== undefined && cleanValue(payload.base) !== item.text) {
      throw new PortalError(`${item.updatedBy || 'Someone'} just changed this. Reload the plan to see the latest, then try again.`);
    }

    let rawSlides = [];
    try { rawSlides = JSON.parse(cleanValue(found.values.Slides) || '[]'); } catch (e) { rawSlides = []; }
    const own = Array.isArray(payload.slides) ? payload.slides : [];
    const slides = rawSlides.map((s, i) => {
      if (s.follows) return Object.assign({}, s, { next: wrapForSlide(s, text), was: wrapForSlide(s, item.text) });
      const next = cleanValue(own[i] === undefined ? s.text : own[i]).replace(/\s*\n\s*/g, ' ');
      if (!next) throw new PortalError('Please fill in the words for the slide too.');
      if (next.length > PLANNING.maxLength) throw new PortalError(`Please keep the slide's words under ${PLANNING.maxLength} characters.`);
      return Object.assign({}, s, { next, was: cleanValue(s.text) });
    });

    // The doc
    if (item.doc && text !== item.text) {
      try {
        const body = DocumentApp.openById(planFile('PLAN_DOC_ID')).getBody();
        const at = findInDoc(body, item.doc, item.text);
        if (at) setDocText(at, text);
        else warnings.push('The doc was changed by hand here, so this edit was saved on the site but not in the doc.');
      } catch (err) {
        warnings.push('Saved on the site, but RAM HQ couldn\'t open the doc: ' + err.message);
      }
    }

    // The slides
    const changed = slides.filter(s => s.next !== s.was);
    if (changed.length) {
      try {
        const deck = SlidesApp.openById(planFile('PLAN_DECK_ID'));
        changed.forEach(s => {
          const range = slideRange(deck, s);
          if (range && cleanValue(range.asString()) === s.was) range.setText(s.next);
          else warnings.push('A slide was changed by hand here, so this edit was saved on the site but not on that slide.');
        });
      } catch (err) {
        warnings.push('Saved on the site, but RAM HQ couldn\'t open the deck: ' + err.message);
      }
    }

    const stored = slides.map(s => {
      const copy = Object.assign({}, s, { text: s.follows ? '' : s.next });
      delete copy.next; delete copy.was;
      return copy;
    });
    writeRow(sheet, found.row, { Text: planText(text), Slides: JSON.stringify(stored), Updated: new Date(), 'Updated By': staff.name });
    if (typeof READ_MEMO !== 'undefined' && READ_MEMO) delete READ_MEMO[sheet.getName()];
  });

  return Object.assign(staffPlan(ss, staff), { warnings });
}


// Checks off (or un-checks) one weekly task.
function staffPlanDone(ss, staff, payload) {

  const key = cleanValue(payload.key);
  const item = planItems(ss).find(x => x.key === key);
  if (!item || item.part !== 'weekly' || item.kind !== 'cell') throw new PortalError('Only weekly tasks can be checked off.');
  const done = !!payload.done;

  withLock(() => {
    const sheet = portalSheetWith(ss, PLANNING.doneSheet, PLANNING.doneHeaders);
    const found = findRow(sheet, 'Key', key);
    const fields = { Key: key, Done: done, By: staff.name, At: new Date() };
    if (found) writeRow(sheet, found.row, fields);
    else appendByHeader(sheet, fields);
    if (typeof READ_MEMO !== 'undefined' && READ_MEMO) delete READ_MEMO[sheet.getName()];
  });

  return staffPlan(ss, staff);
}
