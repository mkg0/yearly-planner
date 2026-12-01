// Exercises the real pointer and keyboard paths and reports what happened.
// Usage: [BROWSER=firefox] node scripts/interact.mjs <outDir>   (needs the dev server running)
import { launch, browserName } from './launch.mjs';
import { mkdirSync } from 'node:fs';

const out = process.argv[2] ?? 'shots';
mkdirSync(out, { recursive: true });
const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const results = {};
const shot = async (name) => { await page.waitForTimeout(220); await page.screenshot({ path: `${out}/${name}.png` }); };
const state = () => page.evaluate(() => {
  const { store, ui, cam, editor } = window.__planner;
  const d = store.doc;
  return {
    goals: d.goals.map((g) => ({ id: g.id, title: g.title, notes: g.notes, start: g.start, end: g.end, y: g.y, parent: g.parent, snap: g.snap, done: g.done, tag: g.tag })),
    deps: d.deps.length, big: d.bigGoals.map((b) => b.title), markers: d.markers.map((m) => m.title), tags: d.tags.map((t) => t.name),
    items: d.items.map((i) => ({ id: i.id, kind: i.kind, text: i.text, month: i.month, y: i.y, color: i.color, size: i.size })), tool: ui.tool, canUndo: store.canUndo,
    selected: ui.selected, multi: [...ui.multi], editing: ui.editing, open: editor.isOpen, ppm: cam.ppm, x: cam.x, y: cam.y,
  };
});
const rectOf = (id) => page.evaluate(async (id) => {
  const { goalRect } = await import('/src/view/geometry.ts');
  const { store, cam } = window.__planner;
  return goalRect(cam, store.layout, store.index.goal.get(id));
}, id);
// centre of a hover button for a goal (the pointer must already be over the goal)
const stripButton = (id, name) => page.evaluate(async ([id, name]) => {
  const { stripFor, STRIP_BTN, STRIP_PAD } = await import('/src/view/geometry.ts');
  const { store, cam, renderer } = window.__planner;
  const found = stripFor(cam, store.layout, store.index.goal, renderer.markerFlags, { kind: 'goal', id });
  const i = found.strip.buttons.indexOf(name);
  return i < 0 ? null : { x: found.strip.x + STRIP_PAD + i * STRIP_BTN + STRIP_BTN / 2, y: found.strip.y + STRIP_PAD + STRIP_BTN / 2, buttons: found.strip.buttons };
}, [id, name]);
const press = async (id, name) => {
  const r = await rectOf(id);
  // aim at a part of the goal that is on screen (a year-long goal can start off the left edge)
  await page.mouse.move(Math.min(Math.max(r.x, 0) + 40, r.x + r.w - 4), r.y + r.h / 2);
  await page.waitForTimeout(40);
  const b = await stripButton(id, name);
  if (!b) return false;
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.waitForTimeout(40);
  await page.mouse.click(b.x, b.y);
  await page.waitForTimeout(60);
  return true;
};
const rowY = (world) => page.evaluate((w) => window.__planner.cam.wy(w), world);

await page.goto('http://127.0.0.1:5174/');
await page.waitForFunction(() => window.__planner);
await page.evaluate(() => indexedDB.deleteDatabase('yearly-planner'));
await page.reload();
await page.waitForFunction(() => window.__planner);
await page.waitForTimeout(300);
await shot('10-empty');

// 1. click in the main row: a goal appears with a text field in place (no card)
const y1 = await rowY(40);
await page.mouse.move(700, y1);
await shot('11-ghost');
await page.mouse.click(700, y1);
await page.waitForTimeout(120);
let s = await state();
results.typingInPlace = s.open && s.editing?.field === 'title' && !(await page.$('.card'));
await page.keyboard.type('Learn radars');
await shot('12-typing');
// a new loose goal is grey while it is being named, and takes its colour once the name is in
const creatingWhileTyping = await page.evaluate(() => window.__planner.ui.creating);
await page.keyboard.press('Enter');
s = await state();
results.greyUntilNamed = creatingWhileTyping === s.goals[0].id && (await page.evaluate(() => window.__planner.ui.creating)) === null;
results.created = s.goals.map((g) => g.title);
const a = s.goals[0];

// 2. a blank new goal disappears when dismissed
await page.mouse.click(1000, y1);
await page.waitForTimeout(80);
results.blankFieldOpen = (await state()).open;
await page.keyboard.press('Escape');
results.blankDiscarded = (await state()).goals.length === 1;

// 3. dragging across months makes a longer goal
const y2 = await rowY(110);
await page.mouse.move(960, y2);
await page.mouse.down();
await page.mouse.move(960 + 130 * 3, y2, { steps: 8 });
await shot('13-drag-create');
await page.mouse.up();
await page.waitForTimeout(80);
await page.keyboard.type('Rocket course');
await page.keyboard.press('Enter');
s = await state();
const b = s.goals.find((g) => g.title === 'Rocket course');
results.dragCreatedMonths = b ? b.end - b.start + 1 : 0;

// 4. link a -> b by dragging the handle
let ra = await rectOf(a.id);
let rb = await rectOf(b.id);
await page.mouse.move(ra.x + ra.w / 2, ra.y + ra.h / 2);
await page.waitForTimeout(60);
await page.mouse.move(ra.x + ra.w + 15, ra.y + ra.h / 2);
await page.mouse.down();
await page.mouse.move(rb.x + 20, rb.y + rb.h / 2, { steps: 8 });
await page.mouse.up();
s = await state();
results.linked = s.deps === 1;
await page.keyboard.press('Escape');

// 5. drag a later: b is pushed, with a ghost preview while dragging
ra = await rectOf(a.id);
await page.mouse.move(ra.x + ra.w / 2, ra.y + ra.h / 2);
await page.mouse.down();
await page.mouse.move(ra.x + ra.w / 2 + 130 * 4, ra.y + ra.h / 2, { steps: 12 });
results.ghostsWhileDragging = await page.evaluate(() => window.__planner.ui.pushGhosts?.size ?? 0);
await shot('14-push-preview');
await page.mouse.up();
s = await state();
const a2 = s.goals.find((g) => g.id === a.id);
const b2 = s.goals.find((g) => g.id === b.id);
results.pushed = { aMovedBy: a2.start - a.start, bMovedBy: b2.start - b.start, orderValid: b2.start >= a2.end };
await page.keyboard.press('Meta+z');
s = await state();
results.undoRestores = s.goals.find((g) => g.id === b.id).start === b.start;
await page.keyboard.press('Escape');

// 6. hover buttons: done, precision, label
results.doneButton = (await press(b.id, 'done')) && (await state()).goals.find((g) => g.id === b.id).done;
// just finished, it celebrates; a few seconds on it has settled into its tick
const partying = (id) => page.evaluate((id) => (window.__planner.ui.celebrating.get(id) ?? 0) > performance.now(), id);
const partyAtFirst = await partying(b.id);
await shot('15a-just-done');
await page.waitForTimeout(2800);
results.doneCelebratesThenSettles = partyAtFirst && !(await partying(b.id)) && (await page.evaluate(() => window.__planner.ui.celebrating.size)) === 0;
await shot('15b-done-settled');
await press(b.id, 'done');
await shot('15-hover-buttons');
results.precisionButton = (await press(a.id, 'snap')) && (await state()).goals.find((g) => g.id === a.id).snap === 3;
await press(a.id, 'snap');
await press(a.id, 'snap');
results.precisionCyclesBack = (await state()).goals.find((g) => g.id === a.id).snap === 1;
await press(b.id, 'label');
await page.waitForTimeout(80);
await page.keyboard.type('study');
await page.keyboard.press('Enter');
await shot('16-label-row');
await page.keyboard.press('Escape');
s = await state();
results.label = { tags: s.tags, onGoal: !!s.goals.find((g) => g.id === b.id).tag };

// 7. notes: the button zooms in until the goal shows its notes, then typing happens on the goal
const hadNotesButton = await press(b.id, 'notes');
await page.waitForTimeout(1400);
s = await state();
results.notesField = hadNotesButton && s.editing?.field === 'notes' && s.ppm >= 300;
await page.keyboard.type('Ask the tutor about the radar module. Bring last year notes.');
await shot('17-notes-typing');
await page.keyboard.press('Escape');
await page.mouse.move(40, 800);
await shot('18-zoomed-in-details');
s = await state();
results.notesSaved = s.goals.find((g) => g.id === b.id).notes.startsWith('Ask the tutor');
results.noNotesButtonWhenVisible = !(await stripButton(b.id, 'notes'));

// 8. delete button on a throwaway goal
await page.evaluate(() => { const p = window.__planner; p.cam.stop(); p.cam.ppm = 130; p.cam.x = p.store.doc.goals[0].start - 3; p.cam.y = -170; p.frame(); });
await page.waitForTimeout(100);
const y3 = await rowY(190);
await page.mouse.click(400, y3);
// a long name shrinks and wraps while it is typed, to the same size the canvas then draws it at
const typed = [];
const fieldNow = () => page.evaluate(() => { const f = document.querySelector('textarea.inline.title'); const cs = getComputedStyle(f); const lh = parseFloat(cs.lineHeight); const inner = f.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom); /* overflow = the browser wrapped onto a line the fitting did not allow for */ return { size: parseFloat(cs.fontSize), lines: Math.round(inner / lh), overflow: f.scrollHeight > f.clientHeight + lh * 0.6 || f.scrollWidth > f.clientWidth + 1 }; });
for (const chunk of ['Throw', 'away goal', ' with a rather', ' long name']) {
  await page.keyboard.type(chunk);
  typed.push(await fieldNow());
}
await page.keyboard.press('Enter');
s = await state();
const t = s.goals.find((g) => g.title.startsWith('Throwaway'));
const drawn = await page.evaluate(async (id) => {
  const { goalRect, goalParts } = await import('/src/view/geometry.ts');
  const { store, cam, renderer } = window.__planner;
  const g = store.index.goal.get(id);
  const r = goalRect(cam, store.layout, g);
  const a = goalParts(r).titleArea;
  const fit = renderer.fitGoalTitle(g.title, a.w, a.h, r.h);
  return { size: fit.size, lines: fit.lines.length };
}, t.id);
const last = typed[typed.length - 1];
results.typingFits = { sizes: typed.map((v) => v.size), lines: typed.map((v) => v.lines), drawn };
results.typingMatchesDrawing = typed[0].size > last.size && last.lines > 1 && !typed.some((v) => v.overflow) && Math.abs(last.size - drawn.size) < 0.01 && last.lines === drawn.lines;
results.deleteButton = !!t && (await press(t.id, 'delete')) && !(await state()).goals.some((g) => g.title.startsWith('Throwaway'));

// 9. open canvas: a drag draws a selection box (it does not move the view), and the group moves together
const before = await state();
ra = await rectOf(a.id);
rb = await rectOf(b.id);
const headTop = await page.evaluate(async () => { const { headerRect } = await import('/src/view/geometry.ts'); const p = window.__planner; return headerRect(p.cam, p.store.layout).y; });
await page.mouse.move(ra.x - 40, headTop - 40);
await page.mouse.down();
await page.mouse.move(rb.x + rb.w + 30, Math.max(ra.y + ra.h, rb.y + rb.h) + 14, { steps: 8 });
await shot('19-selection-box');
await page.mouse.up();
let after = await state();
results.boxSelects = after.multi.length === 2 && after.x === before.x && after.y === before.y && after.goals.length === before.goals.length;
if (!results.boxSelects) results.boxDebug = { multi: after.multi.length, dx: after.x - before.x, dy: after.y - before.y, goals: [before.goals.length, after.goals.length], ra, rb, headTop, sel: after.selected };
ra = await rectOf(a.id);
await page.mouse.move(ra.x + ra.w / 2, ra.y + ra.h / 2);
await page.mouse.down();
await page.mouse.move(ra.x + ra.w / 2 + 130, ra.y + ra.h / 2, { steps: 6 });
await page.mouse.up();
after = await state();
const moved = (id) => after.goals.find((g) => g.id === id).start - before.goals.find((g) => g.id === id).start;
results.groupMoves = moved(a.id) === 1 && moved(b.id) === 1;
await shot('20-group-moved');
await page.keyboard.press('Delete');
results.groupDeletes = (await state()).goals.length === before.goals.length - 2;
await page.keyboard.press('Meta+z');
await page.keyboard.press('Meta+z');
after = await state();
results.undoBringsBack = after.goals.length === before.goals.length && moved(a.id) === 0;
await page.keyboard.press('Escape');

// the header is part of the canvas: scrolling down carries it off the screen, with no limit
for (let i = 0; i < 12; i++) await page.dispatchEvent('#board', 'wheel', { deltaX: 0, deltaY: 400, clientX: 720, clientY: 400, bubbles: true, cancelable: true });
await page.waitForTimeout(80);
after = await state();
const headNow = await page.evaluate(async () => { const { headerRect } = await import('/src/view/geometry.ts'); const p = window.__planner; return headerRect(p.cam, p.store.layout).y; });
results.headerScrollsAway = after.y > 3000 && headNow < -1000;
await shot('21-open-canvas');
await page.evaluate(() => { const p = window.__planner; p.cam.stop(); p.cam.y = -170; p.frame(); });
await page.waitForTimeout(80);

// 10. a big goal from the search bar, a sub-goal inside its bar, a marker from the header
await page.keyboard.press('Meta+k');
await page.keyboard.type('add a big');
await page.keyboard.press('Enter');
await page.waitForTimeout(500);
await page.keyboard.type('Build a rocket');
await page.keyboard.press('Enter');
const bar = await page.evaluate(async () => {
  const { barRect } = await import('/src/view/geometry.ts');
  const { cam, store } = window.__planner;
  const band = store.layout.bands[1];
  return { ...barRect(cam, band), laneY: cam.wy(band.contentTop + 30) };
});
// beside the bar is open canvas: a click there adds nothing
await page.mouse.click(bar.x + bar.w + 120, bar.laneY);
await page.keyboard.press('Escape');
const countBefore = (await state()).goals.length;
await page.mouse.click(bar.x + bar.w / 2, bar.laneY);
await page.keyboard.type('Sub goal');
await page.keyboard.press('Enter');
const headerY = (await page.evaluate(() => window.__planner.cam.wy(0))) - 28;
await page.mouse.click(900, headerY);
await page.keyboard.type('Move abroad');
await page.keyboard.press('Enter');
s = await state();
results.bigAndMarker = { big: s.big, onlyInsideBar: s.goals.length === countBefore + 1, subGoalParented: !!s.goals.find((g) => g.title === 'Sub goal')?.parent, markers: s.markers };
await page.mouse.move(40, 800);
await shot('23-with-big-goal');

// the big-goal tool: pick it, then drag across the months the bar should cover
await page.keyboard.press('Escape');
const bigsBefore = (await state()).big.length;
await page.click('.tools button[aria-label^="Big goal"]');
await page.mouse.move(300, 730);
await page.mouse.down();
await page.mouse.move(300 + 130 * 4, 730, { steps: 8 });
const outlineMonths = await page.evaluate(() => { const g = window.__planner.ui.bigGhost; return g ? g.end - g.start + 1 : 0; });
await shot('23b-drawing-big');
await page.mouse.up();
await page.waitForTimeout(600);
await page.keyboard.type('Learn Spanish');
await page.keyboard.press('Enter');
s = await state();
results.bigTool = { outlineMonths, bigs: s.big, toolBack: s.tool };
results.bigToolDraws = outlineMonths === 5 && s.big.length === bigsBefore + 1 && s.big.includes('Learn Spanish') && s.tool === 'select';

// dragging a goal down onto the open canvas under the rows starts a new big goal around it
await page.keyboard.press('Escape');
await page.evaluate(() => { const p = window.__planner; p.cam.stop(); p.cam.y = -60; p.frame(); });
await page.waitForTimeout(80);
ra = await rectOf(a.id);
const underRows = (await page.evaluate(() => { const p = window.__planner; return p.cam.wy(p.store.layout.rowsBottom); })) + 70;
const rowBefore = (await state()).goals.map((g) => ({ id: g.id, parent: g.parent, y: g.y }));
await page.mouse.move(ra.x + ra.w / 2, ra.y + ra.h / 2);
await page.mouse.down();
await page.mouse.move(ra.x + ra.w / 2 + 10, underRows, { steps: 10 });
const previewBigs = await page.evaluate(() => window.__planner.store.view.bigGoals.length);
await shot('23c-dragging-out');
await page.mouse.up();
await page.waitForTimeout(120);
await page.keyboard.type('Radar skills');
await page.keyboard.press('Enter');
s = await state();
results.dragOut = { previewBigs, bigs: s.big, parented: !!s.goals.find((g) => g.id === a.id).parent, underRows: Math.round(underRows) };
results.dragOutMakesBig = previewBigs === bigsBefore + 2 && s.big.length === bigsBefore + 2 && s.big.includes('Radar skills') && results.dragOut.parented;
// the goal joined to it by an arrow comes along, the two keeping their places relative to each other
{
  const was = (id) => rowBefore.find((g) => g.id === id);
  const now = (id) => s.goals.find((g) => g.id === id);
  results.linkedFollow = { sameRowBefore: was(a.id).parent === was(b.id).parent, aParent: now(a.id).parent, bParent: now(b.id).parent, offsetBefore: was(b.id).y - was(a.id).y, offsetAfter: now(b.id).y - now(a.id).y };
  const f = results.linkedFollow;
  results.linkedGoalsComeAlong = f.sameRowBefore && !!f.aParent && f.aParent === f.bParent && f.offsetBefore === f.offsetAfter;
}
await page.evaluate(() => { const p = window.__planner; p.cam.stop(); p.cam.y = -170; p.frame(); });
await page.waitForTimeout(80);
await page.mouse.move(40, 800);

// the pointer is a crosshair only where a click would add a goal
const cursorAt = async (x, y) => { await page.mouse.move(x, y); await page.waitForTimeout(40); return page.evaluate(() => document.getElementById('board').style.cursor); };
const rowMid = await rowY(200);
const idleCursor = await cursorAt(300, rowMid);
ra = await rectOf(a.id);
await page.mouse.click(ra.x + ra.w / 2, ra.y + ra.h / 2);
const selectedCursor = await cursorAt(300, rowMid);
await shot('25-selected-no-fade');
await page.mouse.click(300, rowMid);
s = await state();
results.cursor = { idle: idleCursor, whileSelected: selectedCursor, clickOnlyDeselected: s.selected === null && s.goals.length === countBefore + 1 };
// the drawn pointers are data URLs that fall back to the named system ones
results.cursor = { idle: idleCursor.split(', ').pop(), whileSelected: selectedCursor.split(', ').pop(), drawn: idleCursor.startsWith('url('), clickOnlyDeselected: results.cursor.clickOnlyDeselected };
results.cursorCorrect = results.cursor.idle === 'crosshair' && results.cursor.whileSelected === 'default' && results.cursor.drawn && results.cursor.clickOnlyDeselected;

// the toolbar: a note, a line of text and an emoji placed on the open canvas
await page.keyboard.press('Escape');
const spotY = 690;
await page.click('.tools button[aria-label^="Sticky note"]');
results.noteToolArmed = (await state()).tool === 'note';
await page.mouse.click(520, spotY);
await page.waitForTimeout(80);
// Enter starts a new line in a note or in text; Escape finishes
await page.keyboard.type('Remember to book');
await page.keyboard.press('Enter');
await page.keyboard.type('the venue early');
await shot('26-note-typing');
await page.keyboard.press('Escape');
await page.click('.tools button[aria-label^="Text"]');
await page.mouse.click(800, spotY);
await page.keyboard.type('Ideas');
await page.keyboard.press('Enter');
await page.keyboard.type('for later');
await page.keyboard.press('Escape');
await page.click('.tools button[aria-label^="Emoji"]');
await shot('27-emoji-tray');
await page.click('.tray button:nth-child(4)');
await page.mouse.click(1010, spotY);
s = await state();
const placed = s.items.find((i) => i.kind === 'note');
results.canvasItems = { kinds: s.items.map((i) => i.kind).sort().join(','), note: placed?.text, text: s.items.find((i) => i.kind === 'text')?.text, emoji: s.items.find((i) => i.kind === 'emoji')?.text, toolBackToSelect: s.tool === 'select' };
results.canvasItemsPlaced = results.canvasItems.kinds === 'emoji,note,text' && !!results.canvasItems.emoji && s.tool === 'select';
results.enterMakesNewLine = placed?.text === 'Remember to book\nthe venue early' && results.canvasItems.text === 'Ideas\nfor later';
await page.keyboard.press('Escape');

// a selected note can be resized from a corner; the opposite corner stays put
const noteRect = () => page.evaluate((id) => window.__planner.renderer.itemRects.get(id), placed.id);
await page.mouse.click(520, spotY);
await page.waitForTimeout(60);
const r0 = await noteRect();
await page.mouse.move(r0.x + r0.w + 3, r0.y + r0.h + 3);
await page.waitForTimeout(40);
const cornerCursor = await page.evaluate(() => document.getElementById('board').style.cursor);
await page.mouse.down();
await page.mouse.move(r0.x + r0.w + 43, r0.y + r0.h + 43, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(60);
const r1 = await noteRect();
s = await state();
const note = s.items.find((i) => i.id === placed.id);
results.noteResize = { cursor: cornerCursor, before: Math.round(r0.w), after: Math.round(r1.w), size: Math.round(note.size), cornerDrift: Math.round(Math.abs(r1.x - r0.x) + Math.abs(r1.y - r0.y)) };
results.noteResizes = cornerCursor === 'nwse-resize' && r1.w > r0.w + 25 && Math.abs(r1.w - r1.h) < 1 && results.noteResize.cornerDrift <= 1 && note.size > 150;
await shot('27b-note-resized');

// a note can be dragged, and the toolbar's undo puts it back
await page.keyboard.press('Escape');
await page.mouse.move(520, spotY);
await page.mouse.down();
await page.mouse.move(640, spotY + 40, { steps: 6 });
await page.mouse.up();
const movedNote = (await state()).items.find((i) => i.id === note.id);
await page.click('.tools button[aria-label="Undo"]');
const backNote = (await state()).items.find((i) => i.id === note.id);
results.noteMovesAndUndoes = movedNote.month > note.month && movedNote.y > note.y && backNote.month === note.month && backNote.y === note.y;
await page.keyboard.press('Escape');
await page.mouse.move(40, 800);
await shot('28-canvas-items');

// 10b. dragged up or down, a goal sticks to the top or bottom edge of a goal in the same months, and can still go over it
const stick = await page.evaluate(async () => {
  const { GOAL_H } = await import('/src/model/layout.ts');
  const p = window.__planner;
  const m = Math.floor(p.cam.monthAt(700));
  const base = { title: '', notes: '', snap: 1, parent: null, tag: null, done: false };
  p.store.update((d) => { d.goals.push({ ...base, id: 'stickA', start: m, end: m + 1, y: 120 }, { ...base, id: 'stickB', start: m + 1, end: m + 2, y: 200 }); });
  p.frame();
  return { GOAL_H, sy: p.cam.sy };
});
const previewY = () => page.evaluate(() => window.__planner.store.view.goals.find((g) => g.id === 'stickB').y);
const rs = await rectOf('stickB');
const sx = rs.x + rs.w / 2;
const sy0 = rs.y + rs.h / 2;
const up = (world) => page.mouse.move(sx, sy0 - world * stick.sy, { steps: 3 });
await page.mouse.move(sx, sy0);
await page.mouse.down();
await up(20);
const freeY = await previewY();
await up(42); // 4 short of touching
const nearBelow = await previewY();
await up(50); // 4 past the edge
const justPast = await previewY();
await shot('29-stuck-to-edge');
await up(64); // well past: goes over the other goal
const over = await previewY();
await up(118); // its bottom now near the other goal's top
const nearAbove = await previewY();
await page.mouse.up();
results.stick = { freeY, nearBelow, justPast, over, nearAbove, dropped: (await state()).goals.find((g) => g.id === 'stickB').y };
results.sticksToEdges = freeY === 180 && nearBelow === 120 + stick.GOAL_H && justPast === 120 + stick.GOAL_H && over === 136 && nearAbove === 120 - stick.GOAL_H && results.stick.dropped === nearAbove;
await page.keyboard.press('Escape');
await page.evaluate(() => { const p = window.__planner; p.store.update((d) => { d.goals = d.goals.filter((g) => !g.id.startsWith('stick')); }); p.frame(); });

// 11. search and fly, pinch zoom, reload
await page.keyboard.press('Meta+k');
await page.keyboard.type('rocket c');
await page.keyboard.press('Enter');
await page.waitForTimeout(900);
results.flewTo = (await state()).selected?.id === b.id;
await page.keyboard.press('Escape');
const z0 = await state();
const anchor = await page.evaluate(() => window.__planner.cam.monthAt(720));
for (let i = 0; i < 10; i++) await page.dispatchEvent('#board', 'wheel', { deltaY: 8, ctrlKey: true, clientX: 720, clientY: 400, bubbles: true, cancelable: true });
await page.waitForTimeout(100);
const z1 = await state();
results.pinch = { zoomedOut: z1.ppm < z0.ppm, anchorDrift: Math.abs((await page.evaluate(() => window.__planner.cam.monthAt(720))) - anchor) };
await page.waitForTimeout(500);
await page.reload();
await page.waitForFunction(() => window.__planner);
await page.waitForTimeout(400);
s = await state();
results.persisted = { goals: s.goals.length, deps: s.deps, big: s.big.length, markers: s.markers.length, tags: s.tags.length, items: s.items.length };
await shot('24-reloaded');

console.log(JSON.stringify({ browser: browserName, results, errors }, null, 2));
await browser.close();
