import '@fontsource-variable/nunito';
// the app's name is set in a hand-drawn face; this file carries its bounce and informality controls
import '@fontsource-variable/shantell-sans/full.css';
import './style.css';

import { Store } from './model/store';
import { backupDue, clearDoc, exportBackup, loadDoc, noteEdit, readBackup, requestPersistence, saveDoc, validateDoc } from './model/persist';
import { loadPlan, savePlan, serverMode, signOut } from './model/remote';
import { exampleDoc, stressDoc } from './model/example';
import { nowMonthFloat } from './model/time';
import { Camera } from './view/camera';
import { Renderer } from './view/renderer';
import { createUiState } from './view/ui-state';
import { BAR_INSIDE_TITLE_MIN, TEXT_LINE, TEXT_SIZE, barRect, barTitleH, barTitleX, goalParts, goalRect, stripFor } from './view/geometry';
import { C, DONE, FREE_SWATCHES, FRESH, SWATCHES, freeSwatch } from './view/theme';
import type { Goal } from './model/types';
import { clearTextCache } from './view/text';
import { Controller } from './input/controller';
import { Editor } from './ui/editor';
import { Palette, type Command } from './ui/palette';
import { Controls, Toasts, MOD } from './ui/controls';
import { CURSOR, cursorCss } from './ui/cursors';
import { Toolbar } from './ui/toolbar';
import { Lock } from './ui/lock';

const canvas = document.getElementById('board') as HTMLCanvasElement;
const overlay = document.getElementById('overlay') as HTMLElement;

const store = new Store();
const cam = new Camera();
const ui = createUiState();
const renderer = new Renderer(canvas, cam, store, ui);
const toasts = new Toasts(overlay);

// ───────────────────────── frame loop ─────────────────────────
// Nothing is drawn unless something changed; `frame()` asks for one redraw.

let scheduled = false;
let lastTime = 0;

function frame() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(loop);
}

function loop(time: number) {
  scheduled = false;
  if (meter && lastTime) meter.gap(time - lastTime);
  const dt = lastTime ? Math.min(50, time - lastTime) : 16;
  lastTime = time;
  const moving = cam.tick(dt);
  const autoScrolling = controller.tick(dt);
  if (moving) controller.refreshHover();
  renderer.draw();
  meter?.drew(renderer.lastFrameMs);
  editor.reposition();
  if (moving || autoScrolling) frame();
  else lastTime = 0;
}

// Add ?fps to the address to see how long frames take in this browser.
const meter = new URLSearchParams(location.search).has('fps') ? createMeter() : null;

function createMeter() {
  const el = document.createElement('div');
  el.className = 'meter';
  overlay.append(el);
  const draws: number[] = [];
  const gaps: number[] = [];
  const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
  let shown = 0;
  return {
    gap(ms: number) {
      // Gaps only mean something while frames follow each other (during movement).
      if (ms < 100) gaps.push(ms);
      if (gaps.length > 60) gaps.shift();
    },
    drew(ms: number) {
      draws.push(ms);
      if (draws.length > 60) draws.shift();
      const now = performance.now();
      if (now - shown < 250) return;
      shown = now;
      const fps = gaps.length ? Math.round(1000 / avg(gaps)) : 0;
      el.textContent = `draw ${avg(draws).toFixed(1)} ms` + (fps ? `, ${fps} fps while moving` : '') + `, ${store.doc.goals.length} goals`;
    },
  };
}

// ───────────────────────── pieces ─────────────────────────

/** Text colour used on a goal, which depends on its label or its big goal. */
function inkOf(g: Goal): string {
  const idx = store.index;
  const tag = g.tag ? idx.tag.get(g.tag) : undefined;
  const parent = g.parent ? idx.big.get(g.parent) : undefined;
  if (g.done) return DONE.ink;
  if (tag) return SWATCHES[tag.color].ink;
  if (parent) return SWATCHES[parent.color].ink;
  return g.id === ui.creating ? FRESH.ink : freeSwatch(g.id).ink;
}

// Text is typed in place: these say where each field sits on the canvas.
const editor = new Editor(overlay, store, cam, ui, {
  titleBox(sel, text) {
    const lay = store.layout;
    const idx = store.index;
    // A thing too small to type inside gets a small floating field instead.
    const floating = (x: number, cy: number, w: number, placeholder: string) => ({
      x, y: cy - 15, w, h: 30, size: 13.5, lineH: 30, weight: 650, color: C.ink, placeholder, float: true, wrap: false,
    });
    if (sel.kind === 'item') {
      const it = store.view.items.find((o) => o.id === sel.id);
      const r = renderer.itemRects.get(sel.id);
      if (!it || !r) return null;
      if (it.kind === 'note') {
        // the words on a note are sized to the note, the same way as on the canvas
        const placeholder = 'Write a note';
        const fit = renderer.fitNote(text || placeholder, r.w);
        const block = fit.lines.length * fit.lineH;
        const pad = r.w * 0.1;
        return { x: r.x + pad, y: r.y + r.h / 2 - block / 2, w: r.w - pad * 2, h: block, size: fit.size, lineH: fit.lineH, weight: 700, color: FREE_SWATCHES[it.color % FREE_SWATCHES.length].ink, placeholder, float: false, wrap: true, align: 'center' as const };
      }
      const size = TEXT_SIZE * cam.sy;
      const placeholder = 'Text';
      const w = Math.max(renderer.textItemWidth(text || placeholder, size) + 40, 90);
      const lineH = size * TEXT_LINE;
      const block = Math.max(1, text.split('\n').length) * lineH;
      const cx = r.x + r.w / 2;
      return { x: cx - w / 2, y: r.y + r.h / 2 - block / 2, w, h: block, size, lineH, weight: 700, color: C.ink, placeholder, float: false, wrap: false, align: 'center' as const };
    }
    if (sel.kind === 'goal') {
      const g = idx.goal.get(sel.id);
      const r = g && goalRect(cam, lay, g);
      if (!g || !r) return null;
      const p = goalParts(r);
      const placeholder = 'Name this goal';
      if (!p.inside || p.titleW < 60) return floating(r.x, r.y + r.h / 2, 200, placeholder);
      // Sized by the same rule the canvas draws with, for the text as it is right now.
      const area = p.titleArea;
      const fit = renderer.fitGoalTitle(text || placeholder, area.w, area.h, r.h);
      const block = fit.lines.length * fit.lineH;
      return { x: area.x, y: p.titleCy - block / 2, w: area.w, h: block, size: fit.size, lineH: fit.lineH, weight: 650, color: inkOf(g), placeholder, float: false, wrap: true };
    }
    if (sel.kind === 'big') {
      const band = lay.byId.get(sel.id);
      const big = idx.big.get(sel.id);
      if (!band || !big) return null;
      const r = barRect(cam, band);
      const th = barTitleH(cam, band);
      const cy = r.y + th / 2;
      const placeholder = 'Name this big goal';
      const x = barTitleX(r) + 17;
      const w = r.x + r.w - x - 10;
      if (r.w < BAR_INSIDE_TITLE_MIN || w < 110) return floating(Math.max(r.x, 6), cy, 220, placeholder);
      const fit = renderer.fitBarTitle(text || placeholder, w, th - 8);
      const block = fit.lines.length * fit.lineH;
      return { x, y: cy - block / 2, w, h: block, size: fit.size, lineH: fit.lineH, weight: 800, color: SWATCHES[big.color].ink, placeholder, float: false, wrap: true };
    }
    const flag = renderer.markerFlags.get(sel.id);
    if (!flag) return null;
    return { x: flag.x + 8, y: flag.y + flag.h / 2 - 8, w: Math.max(100, flag.w - 14), h: 16, size: 11, lineH: 16, weight: 600, color: '#FFFFFF', placeholder: 'Name this marker', float: false, wrap: false, dark: true };
  },
  notesBox(id) {
    const g = store.index.goal.get(id);
    const r = g && goalRect(cam, store.layout, g);
    const area = r && goalParts(r).notes;
    return g && area ? { ...area, color: inkOf(g) } : null;
  },
  rowAnchor(sel) {
    const found = stripFor(cam, store.layout, store.index.goal, renderer.drawn, sel);
    return found ? { x: found.strip.x, y: found.strip.y } : null;
  },
  dismissed() {
    controller.select(null);
    canvas.focus({ preventScroll: true });
    controller.refreshHover();
  },
  frame,
});

const controller = new Controller(canvas, cam, store, ui, renderer, editor, toasts, frame);

const fileInput = document.createElement('input');
fileInput.type = 'file';
fileInput.accept = 'application/json,.json';
fileInput.hidden = true;
document.body.append(fileInput);

async function restoreFrom(file: File) {
  try {
    const doc = await readBackup(file);
    editor.close();
    store.update((d) => Object.assign(d, doc));
    controller.zoomToFit();
    toasts.show('Restored your plan from the backup file.', { label: 'Undo', run: () => controller.undo() });
  } catch (err) {
    toasts.show(err instanceof Error ? err.message : 'This file could not be read as a backup.');
  }
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) void restoreFrom(file);
});

function backup() {
  exportBackup(store.doc);
  controls.setBackupDue(false);
  toasts.show('Backup file downloaded. Keep it somewhere safe.');
}

const commands: Command[] = [
  { label: 'Jump to today', hint: 'T', run: () => controller.jumpToToday() },
  { label: 'Zoom to fit the whole plan', hint: 'F', run: () => controller.zoomToFit() },
  { label: 'Add a big goal', hint: 'B', run: () => controller.addBigGoal() },
  { label: 'Download a backup file', run: backup },
  { label: 'Restore from a backup file', run: () => fileInput.click() },
  {
    label: 'Lock this device',
    when: () => serverMode(),
    run: async () => {
      editor.close();
      await signOut();
      location.reload();
    },
  },
  { label: 'Undo', hint: `${MOD}Z`, run: () => controller.undo(), when: () => store.canUndo },
  { label: 'Redo', hint: `⇧${MOD}Z`, run: () => controller.redo(), when: () => store.canRedo },
  {
    label: 'Load the example plan',
    when: () => !store.doc.goals.length && !store.doc.bigGoals.length,
    run: () => {
      store.update((d) => Object.assign(d, exampleDoc()));
      controller.zoomToFit();
    },
  },
  {
    label: 'Make the scroll wheel zoom',
    when: () => controller.wheelMode !== 'zoom',
    run: () => {
      controller.setWheelMode('zoom');
      toasts.show('Scrolling now zooms. Hold Shift to move sideways.');
    },
  },
  {
    label: 'Make the scroll wheel move the canvas',
    when: () => controller.wheelMode !== 'pan',
    run: () => {
      controller.setWheelMode('pan');
      toasts.show(`Scrolling now moves the canvas. Pinch or hold ${MOD === '⌘' ? '⌘' : 'Ctrl'} to zoom.`);
    },
  },
];

const palette = new Palette(
  overlay,
  store,
  {
    goal: (id) => controller.flyToGoal(id),
    big: (id) => controller.flyToBig(id),
    marker: (id) => controller.flyToMarker(id),
    item: (id) => controller.flyToItem(id),
  },
  commands,
  () => canvas.focus({ preventScroll: true }),
);

const controls = new Controls(overlay, {
  today: () => controller.jumpToToday(),
  zoomIn: () => controller.zoomBy(1.6),
  zoomOut: () => controller.zoomBy(1 / 1.6),
  search: () => palette.toggle(),
  backup,
});

const toolbar = new Toolbar(overlay, {
  menu: () => {
    editor.close();
    palette.toggle();
  },
  tool: (tool, emoji) => controller.setTool(tool, emoji),
  undo: () => controller.undo(),
  redo: () => controller.redo(),
});
controller.onTool = (tool) => toolbar.setTool(tool);

window.addEventListener(
  'keydown',
  (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (lock.visible) return;
      editor.close();
      palette.toggle();
    }
  },
  true,
);

// Dropping a backup file on the canvas restores it.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (file) void restoreFrom(file);
});

// ───────────────────────── saving ─────────────────────────
// Two ways of keeping the plan. Served by server.js, it lives in a file on the server and this
// browser keeps no copy: the server shows it only to devices that have given the PIN. Opened any
// other way (the development server, or the built files on their own), it lives in this browser.

const params = new URLSearchParams(location.search);
const stress = Number(params.get('stress')) || 0;
const remote = serverMode() && !stress;
const lock = new Lock(overlay);
const isEmpty = () => !store.doc.goals.length && !store.doc.bigGoals.length && !store.doc.markers.length && !store.doc.items.length;

let dirty = false;
let saveTimer = 0;
let askedToPersist = false;

// ---- in this browser ----

function flushLocal() {
  saveDoc(store.doc).catch(() => {
    toasts.show('Could not save to this browser’s storage. Download a backup file to keep your changes.', {
      label: 'Download',
      run: backup,
    });
  });
}

// ---- on the server ----

/** Which state of the server's file this page last saw; sent with every save. */
let version = '';
let sending = false;
let retryTimer = 0;

async function flushRemote(keepalive = false) {
  if (sending) return;                 // the save in flight will be followed by another (see below)
  sending = true;
  window.clearTimeout(retryTimer);
  dirty = false;
  const answer = await savePlan(store.doc, version, keepalive);
  sending = false;
  if (answer.kind === 'saved') {
    version = answer.version;
    if (dirty) void flushRemote();     // something changed while that save was on its way
    return;
  }
  dirty = true;
  if (answer.kind === 'locked') {
    // this device is no longer signed in: ask for the PIN, then send what is waiting
    const again = await loadPlan();
    if (again.kind === 'locked') lock.show(again.gate, () => void flushRemote());
    return;
  }
  if (answer.kind === 'changed') {
    // saved from somewhere else in the meantime: that version wins, rather than being written over
    dirty = false;
    await openRemote();
    toasts.show('The plan was changed on another device. Showing the newest version; your last change here was not saved.');
    return;
  }
  toasts.show('Not saved: the server cannot be reached. Your changes are still here and will be sent when it answers.', {
    label: 'Try now',
    run: () => void flushRemote(),
  });
  retryTimer = window.setTimeout(() => void flushRemote(), 5000);
}

/** Fetch the plan from the server, showing the lock screen first if this device has not given the PIN. */
async function openRemote() {
  const got = await loadPlan();
  if (got.kind === 'offline') {
    toasts.show('The server cannot be reached.', { label: 'Try again', run: () => void openRemote() });
    return;
  }
  if (got.kind === 'locked') {
    lock.show(got.gate, () => void openRemote());
    return;
  }
  lock.hide();
  version = got.version;
  if (got.broken) toasts.show('The plan file on the server could not be read. The latest backup is in the server’s backups folder.');
  if (got.plan) {
    try {
      store.load(validateDoc(got.plan));
    } catch {
      toasts.show('The plan file on the server is not a plan. The latest backup is in the server’s backups folder.');
    }
  } else if (!got.broken) {
    // Nothing on the server yet. A plan made earlier in this browser moves there, and leaves the browser.
    const here = await loadDoc().catch(() => null);
    const worthMoving = here && (here.goals.length || here.bigGoals.length || here.markers.length || here.items.length);
    if (here && worthMoving) {
      store.load(here);
      const moved = await savePlan(here, version);
      if (moved.kind === 'saved') {
        version = moved.version;
        await clearDoc().catch(() => {});
        toasts.show('The plan that was kept in this browser is now on the server.');
      }
    }
  }
  controls.setEmpty(isEmpty());
  frame();
}

function flushSave(keepalive = false) {
  if (!dirty) return;
  window.clearTimeout(saveTimer);
  if (remote) void flushRemote(keepalive);
  else {
    dirty = false;
    flushLocal();
  }
}

store.subscribe((committed) => {
  toolbar.setHistory(store.canUndo, store.canRedo);
  if (committed) {
    controller.reconcile();
    controls.setEmpty(isEmpty());
    if (!stress) {
      dirty = true;
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(flushSave, remote ? 600 : 250);
      if (!remote) {
        noteEdit();
        controls.setBackupDue(backupDue());
        if (!askedToPersist) {
          askedToPersist = true;
          requestPersistence();
        }
      }
    }
  }
  frame();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushSave(true);
});
window.addEventListener('pagehide', () => flushSave(true));

// ───────────────────────── start ─────────────────────────

function resize() {
  renderer.resize(window.innerWidth, window.innerHeight);
  frame();
}
window.addEventListener('resize', resize);
resize();

// Open with today in the middle of the screen.
cam.x = nowMonthFloat() - cam.width / 2 / cam.ppm;

async function start() {
  if (remote) return openRemote();
  if (stress) {
    store.load(stressDoc(stress, Math.floor(nowMonthFloat())));
  } else {
    try {
      const saved = await loadDoc();
      if (saved) store.load(saved);
    } catch {
      toasts.show('Your saved plan could not be opened. Restore it from a backup file.', {
        label: 'Restore',
        run: () => fileInput.click(),
      });
    }
  }
  controls.setEmpty(isEmpty());
  controls.setBackupDue(!stress && backupDue());
  frame();
}
void start();

// The canvas draws text itself, so it has to redraw once the font arrives.
document.fonts
  .load('700 13px "Nunito Variable"')
  .then(() => {
    clearTextCache();
    frame();
  })
  .catch(() => {});

// The app's own arrow everywhere, not just over the canvas.
document.documentElement.style.setProperty('--cursor', CURSOR.arrow);
canvas.style.cursor = cursorCss('default');
canvas.focus({ preventScroll: true });

// Handy in the browser console, and used by the automated checks.
(window as unknown as Record<string, unknown>).__planner = { store, cam, ui, renderer, controller, editor, palette, toolbar, frame };
