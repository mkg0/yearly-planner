import type { BigGoal, Doc, Goal, Id, Item, Snap } from '../model/types';
import { uid, type Store } from '../model/store';
import { GOAL_H, Y_SNAP, bandAtWorldY, snapY, stickY, type BandId } from '../model/layout';
import { applyPush, minStart, pushPreview, requiredStart, setGoalSnap, spansOf, wouldCycle, linkedInRow } from '../model/deps';
import { nowMonthFloat, snapFloor, snapRound } from '../model/time';
import { PPM_MIN, syFor, type Camera } from '../view/camera';
import { depVisibility, noteCorners, type Renderer } from '../view/renderer';
import type { Ghost, Hit, Selection, StripButton, Tool, UiState } from '../view/ui-state';
import { cursorCss } from '../ui/cursors';
import {
  BAR_INSIDE_TITLE_MIN,
  NOTE_MAX,
  NOTE_MIN,
  NOTE_SIZE,
  barRect,
  barTitleH,
  barTitleX,
  curvePoint,
  goalParts,
  goalRect,
  headerRect,
  inRect,
  inStripZone,
  linkHandle,
  stripButtonAt,
  stripFor,
} from '../view/geometry';

export interface EditorApi {
  readonly isOpen: boolean;
  /** Type a name in place. */
  open(sel: Selection, isNew?: boolean): void;
  openNotes(id: Id): void;
  openLabel(id: Id): void;
  openColor(id: Id): void;
  openNoteColor(id: Id): void;
  close(): void;
}

export interface ToastApi {
  show(message: string, action?: { label: string; run: () => void }): void;
  hide(): void;
}

type Drag =
  | { mode: 'pan'; lastX: number; lastY: number; lastT: number; vx: number; vy: number; click: Hit | null; hadFocus: boolean }
  | { mode: 'create'; band: BandId; anchor: number; snap: Snap; y: number; hadFocus: boolean }
  /** `newBig` is set while the goal is held over the open canvas under the rows, where dropping it starts a new big goal. */
  | { mode: 'goal'; id: Id; offM: number; offY: number; band: BandId; wasSelected: boolean; newBig?: boolean }
  | { mode: 'resize'; id: Id; side: 'l' | 'r' }
  | { mode: 'link'; from: Id }
  | { mode: 'big'; id: Id; offM: number; origStart: number; lastDelta: number; wasSelected: boolean }
  | { mode: 'marker'; id: Id; wasSelected: boolean }
  /** A note, text or emoji being moved. */
  | { mode: 'item'; id: Id; offM: number; offY: number; wasSelected: boolean }
  /** A note being resized from a corner; the opposite corner (fixM, fixY) stays put. */
  | { mode: 'noteSize'; id: Id; fixM: number; fixY: number; dx: number; dy: number }
  /** Several selected goals moved together. */
  | { mode: 'group'; ids: Set<Id>; anchor: Id; offM: number; startWy: number; lastDelta: number }
  /** A selection box, anchored in canvas coordinates so it survives scrolling. */
  | { mode: 'marquee'; month: number; wy: number; base: Set<Id> }
  | { mode: 'press'; hit: Hit }
  /** A tool is armed: the release puts its note, text or emoji down. */
  | { mode: 'place' }
  /** The big-goal tool: dragging sets the months the new bar will cover. */
  | { mode: 'bigDraw'; anchor: number; snap: Snap };

const WHEEL_KEY = 'yearly-planner:wheel';
export type WheelMode = 'auto' | 'zoom' | 'pan';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** New goals take the granularity the header is currently showing. */
export function creationSnap(ppm: number): Snap {
  return ppm >= 31 ? 1 : ppm >= 9 ? 3 : 12;
}

const SNAP_NAME: Record<number, string> = { 1: 'month', 3: 'quarter', 12: 'year' };
const NEXT_SNAP: Record<number, Snap> = { 1: 3, 3: 12, 12: 1 };

/** Stand-in id for the big goal shown while a goal is dragged out to start one. */
const NEW_BIG = '~new-big';

/** Zoom at which a goal is tall enough to show and edit its notes. */
const NOTES_PPM = 380;
/** How close, in screen pixels, a dragged goal's edge must come to another goal's edge to stick to it. */
const STICK_PX = 7;
/** How long a goal just marked done shows its party emoji before the tick takes over. */
const CELEBRATE_MS = 2600;

export class Controller {
  private drag: Drag | null = null;
  private started = false;
  private downX = 0;
  private downY = 0;
  private space = false;
  private px = -1;
  private py = -1;
  private inside = false;
  wheelMode: WheelMode = 'auto';
  /** The emoji the emoji tool will place. */
  private emoji = '⭐';
  /** Told whenever the active tool changes, so the toolbar can show it. */
  onTool: (tool: Tool) => void = () => {};
  private snapMemo: { id: Id; origin: { start: number; end: number; snap: Snap }; now: { start: number; end: number; snap: Snap } } | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private cam: Camera,
    private store: Store,
    private ui: UiState,
    private renderer: Renderer,
    private editor: EditorApi,
    private toast: ToastApi,
    private frame: () => void,
  ) {
    try {
      const saved = localStorage.getItem(WHEEL_KEY);
      if (saved === 'zoom' || saved === 'pan') this.wheelMode = saved;
    } catch {
      /* default */
    }
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onCancel);
    // If the button is released where we never hear about it (another window,
    // a system dialog), abandon the drag instead of leaving it half-applied.
    canvas.addEventListener('lostpointercapture', () => {
      if (this.drag) this.onCancel();
    });
    canvas.addEventListener('pointerleave', () => {
      this.inside = false;
      if (!this.drag) this.clearHover();
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', () => {
      this.space = false;
    });
    // Keep the browser's own page zoom out of the way when pinching anywhere.
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey) e.preventDefault();
      },
      { passive: false },
    );
  }

  setWheelMode(mode: WheelMode) {
    this.wheelMode = mode;
    try {
      localStorage.setItem(WHEEL_KEY, mode);
    } catch {
      /* not remembered */
    }
  }

  // ───────────────────────── selection ─────────────────────────

  select(sel: Selection | null) {
    this.ui.selected = sel;
    this.ui.multi = new Set();
    if (sel) this.ui.ghost = null;
    this.syncStrip(this.ui.hover);
    this.frame();
  }

  /** Select several goals at once. One goal becomes an ordinary selection. */
  private selectMany(ids: Set<Id>) {
    if (ids.size <= 1) {
      const [only] = ids;
      this.select(only ? { kind: 'goal', id: only } : null);
      return;
    }
    this.ui.selected = null;
    this.ui.multi = ids;
    this.syncStrip(this.ui.hover);
    this.frame();
  }

  /** Drop references to things that no longer exist (after undo, delete, import). */
  reconcile() {
    const doc = this.store.doc;
    const idx = this.store.indexOf(doc);
    const alive = (sel: Selection | null) =>
      !!sel &&
      (sel.kind === 'goal'
        ? idx.goal.has(sel.id)
        : sel.kind === 'big'
          ? idx.big.has(sel.id)
          : sel.kind === 'dep'
            ? doc.deps.some((d) => d.id === sel.id)
            : sel.kind === 'item'
              ? doc.items.some((i) => i.id === sel.id)
              : doc.markers.some((m) => m.id === sel.id));
    const sel = this.ui.selected;
    if (sel && !alive(sel)) this.ui.selected = null;
    if (this.ui.multi.size) this.ui.multi = new Set([...this.ui.multi].filter((id) => idx.goal.has(id)));
    if (!alive(this.ui.stripTarget)) this.ui.stripTarget = alive(this.ui.selected) && this.ui.selected?.kind !== 'dep' ? this.ui.selected : null;
    const hover = this.ui.hover;
    if (hover && 'id' in hover && !alive({ kind: hover.kind, id: hover.id } as Selection)) this.ui.hover = null;
  }

  /** Decide which thing the hover buttons belong to. */
  private syncStrip(hit: Hit | null) {
    const { ui } = this;
    let target: Selection | null = null;
    // With several goals selected the buttons would be ambiguous, so they stay away.
    if (ui.multi.size > 1) target = null;
    else if (hit?.kind === 'strip') target = hit.target;
    else if (hit?.kind === 'goal' || hit?.kind === 'big' || hit?.kind === 'marker' || hit?.kind === 'item') target = { kind: hit.kind, id: hit.id };
    // The buttons stay while the pointer is on its way to them, even if it
    // briefly leaves the goal at an angle.
    else if (hit && this.inside && ui.stripTarget && this.nearStrip(ui.stripTarget)) target = ui.stripTarget;
    else if (ui.selected && ui.selected.kind !== 'dep') target = ui.selected;
    ui.stripTarget = target;
    ui.stripHot = hit?.kind === 'strip' ? hit.button : null;
  }

  /** Is the pointer inside the box around a thing and its hover buttons? */
  private nearStrip(sel: Selection): boolean {
    const found = stripFor(this.cam, this.store.layout, this.store.index.goal, this.renderer.drawn, sel);
    if (!found) return false;
    const { strip: s, anchor: a } = found;
    const pad = 8;
    const x0 = Math.min(s.x, a.x) - pad;
    const x1 = Math.max(s.x + s.w, a.x + a.w) + pad;
    const y0 = Math.min(s.y, a.y) - pad;
    const y1 = Math.max(s.y + s.h, a.y + a.h) + pad;
    return this.px >= x0 && this.px <= x1 && this.py >= y0 && this.py <= y1;
  }

  // ───────────────────────── hit testing ─────────────────────────

  private goalAt(x: number, y: number, except?: Id): Id | null {
    const doc = this.store.view;
    const lay = this.store.layout;
    for (let i = doc.goals.length - 1; i >= 0; i--) {
      const g = doc.goals[i];
      if (g.id === except) continue;
      const r = goalRect(this.cam, lay, g);
      if (!r) continue;
      const pad = r.w < 12 ? (12 - r.w) / 2 : 0;
      if (x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y && y <= r.y + r.h) return g.id;
    }
    return null;
  }

  hitTest(x: number, y: number): Hit {
    const { cam, ui } = this;
    const doc = this.store.view;
    const lay = this.store.layout;
    const idx = this.store.index;

    const head = headerRect(cam, lay);
    if (y >= head.y && y < head.y + head.h) return { kind: 'header', month: Math.floor(cam.monthAt(x)) };

    // the hover buttons, and the sliver between them and what they belong to
    if (ui.stripTarget && !ui.stripHidden) {
      const found = stripFor(cam, lay, idx.goal, this.renderer.drawn, ui.stripTarget);
      if (found && inStripZone(found.strip, found.anchor, x, y)) {
        return { kind: 'strip', target: ui.stripTarget, button: stripButtonAt(found.strip, x, y) };
      }
    }

    // the corner handles of a selected note
    if (ui.selected?.kind === 'item' && this.renderer.itemKinds.get(ui.selected.id) === 'note') {
      const r = this.renderer.itemRects.get(ui.selected.id);
      if (r) {
        const corners = noteCorners(r);
        for (let c = 0; c < 4; c++) {
          if (Math.abs(x - corners[c][0]) <= 8 && Math.abs(y - corners[c][1]) <= 8) return { kind: 'item', id: ui.selected.id, corner: c };
        }
      }
    }

    // notes, text and emoji sit on top of everything else (the last drawn is on top)
    for (let i = doc.items.length - 1; i >= 0; i--) {
      const r = this.renderer.itemRects.get(doc.items[i].id);
      if (r && inRect(r, x, y, 2)) return { kind: 'item', id: doc.items[i].id };
    }

    for (const [id, r] of this.renderer.markerFlags) {
      if (inRect(r, x, y, 2)) return { kind: 'marker', id };
    }

    const selId = ui.selected?.kind === 'goal' ? ui.selected.id : null;
    const hovId = ui.hover?.kind === 'goal' ? ui.hover.id : null;
    const active = [selId, hovId].filter((v, i, a): v is Id => !!v && a.indexOf(v) === i);

    // the visible link handle wins over whatever is underneath it
    for (const id of active) {
      const g = idx.goal.get(id);
      const r = g && goalRect(cam, lay, g);
      if (!r) continue;
      const h = linkHandle(r);
      if (Math.hypot(x - h.x, y - h.y) <= 8) return { kind: 'goal', id, part: 'link' };
    }

    // A short arrow between neighbours lies over the edges of both goals, so
    // it is looked for before them; otherwise it could never be picked.
    const faint = depVisibility(cam.ppm) < 0.06;
    if (!faint) {
      for (let i = doc.deps.length - 1; i >= 0; i--) {
        const c = this.renderer.depCurveFor(lay, idx, doc.deps[i].from, doc.deps[i].to);
        if (c?.bare && (c.tx - c.ux * 5 - x) ** 2 + (c.ty - c.uy * 5 - y) ** 2 < 36) return { kind: 'dep', id: doc.deps[i].id };
      }
    }

    // resize grips of the selected goal reach a little outside it
    if (selId) {
      const g = idx.goal.get(selId);
      const r = g && goalRect(cam, lay, g);
      if (r && y >= r.y && y <= r.y + r.h) {
        const edge = r.w >= 36 ? 7 : r.w >= 18 ? 4 : 0;
        if (x >= r.x - 7 && x <= r.x + edge) return { kind: 'goal', id: selId, part: 'l' };
        if (x >= r.x + r.w - edge && x <= r.x + r.w + 5) return { kind: 'goal', id: selId, part: 'r' };
      }
    }

    const gid = this.goalAt(x, y);
    if (gid) {
      const r = goalRect(cam, lay, idx.goal.get(gid)!)!;
      const edge = r.w >= 36 ? 7 : r.w >= 18 ? 4 : 0;
      if (edge && x <= r.x + edge) return { kind: 'goal', id: gid, part: 'l' };
      if (edge && x >= r.x + r.w - edge) return { kind: 'goal', id: gid, part: 'r' };
      const tick = goalParts(r).tick;
      if (tick && Math.hypot(x - tick.cx, y - tick.cy) <= tick.r + 3.5) return { kind: 'goal', id: gid, part: 'tick' };
      return { kind: 'goal', id: gid, part: 'body' };
    }

    // the strip between a goal and its link handle keeps the handle reachable
    for (const id of active) {
      const g = idx.goal.get(id);
      const r = g && goalRect(cam, lay, g);
      if (!r) continue;
      if (x > r.x + r.w && x <= r.x + r.w + 25 && Math.abs(y - (r.y + r.h / 2)) <= Math.max(10, r.h / 2)) {
        return { kind: 'goal', id, part: 'link' };
      }
    }

    // dependency arrows (only the ones currently drawn)
    for (let i = doc.deps.length - 1; i >= 0; i--) {
      const d = doc.deps[i];
      if (faint) break;
      const c = this.renderer.depCurveFor(lay, idx, d.from, d.to);
      if (!c) continue;
      if (x < Math.min(c.x0, c.tx) - 120 || x > Math.max(c.x0, c.tx) + 120) continue;
      if (y < Math.min(c.y0, c.ty) - 8 || y > Math.max(c.y0, c.ty) + 8) continue;
      for (let s = 0; s <= 24; s++) {
        const p = curvePoint(c, s / 24);
        if ((p.x - x) ** 2 + (p.y - y) ** 2 < 36) return { kind: 'dep', id: d.id };
      }
    }

    // big-goal title strips
    for (const band of lay.bands) {
      if (band.kind !== 'big') continue;
      const r = barRect(cam, band);
      const th = barTitleH(cam, band);
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + th) {
        if (r.w >= BAR_INSIDE_TITLE_MIN) {
          const tx = barTitleX(r);
          if (x >= tx - 7 && x <= tx + 15) return { kind: 'big', id: band.id, part: 'chevron' };
        }
        return { kind: 'big', id: band.id, part: 'title' };
      }
    }

    // A click or drag adds a goal in the main row, or inside a big goal's bar.
    // Everywhere else is open canvas.
    const band = bandAtWorldY(lay, cam.worldYAt(y));
    if (!band || band.collapsed) return { kind: 'empty', band: null };
    if (band.kind === 'big') {
      const r = barRect(cam, band);
      if (x < r.x || x > r.x + r.w) return { kind: 'empty', band: null };
    }
    return { kind: 'empty', band: band.id };
  }

  private ghostAt(x: number, y: number): Ghost | null {
    const { cam } = this;
    const lay = this.store.layout;
    const snap = creationSnap(cam.ppm);
    const start = snapFloor(Math.floor(cam.monthAt(x)), snap);
    const wy = cam.worldYAt(y);
    const band = bandAtWorldY(lay, wy);
    if (!band || band.collapsed) return null;
    return { band: band.id, start, end: start + snap - 1, y: snapY(wy - band.contentTop - GOAL_H / 2) };
  }

  private clearHover() {
    this.ui.hover = null;
    this.syncStrip(null);
    this.canvas.style.cursor = cursorCss('default');
    this.canvas.title = '';
    this.frame();
  }

  /** Recompute what is under the pointer (it moved, or the canvas moved under it). */
  refreshHover() {
    if (this.drag) return;
    const { ui } = this;
    if (!this.inside) {
      this.syncStrip(null);
      return;
    }
    const hit = this.hitTest(this.px, this.py);
    const before = JSON.stringify([ui.hover, ui.stripTarget, ui.stripHot]);
    ui.hover = hit;
    this.syncStrip(hit);
    if (before !== JSON.stringify([ui.hover, ui.stripTarget, ui.stripHot])) this.frame();

    let cursor = 'default';
    let tip = '';
    if (this.space) cursor = 'grab';
    // with a tool picked, a click anywhere places that thing
    else if (ui.tool !== 'select') cursor = 'crosshair';
    else if (hit.kind === 'item' && hit.corner !== undefined) cursor = hit.corner % 2 === 0 ? 'nwse-resize' : 'nesw-resize';
    else if (hit.kind === 'goal') {
      cursor = hit.part === 'l' || hit.part === 'r' ? 'ew-resize' : hit.part === 'link' ? 'crosshair' : hit.part === 'tick' ? 'pointer' : 'default';
      if (hit.part === 'link') tip = 'Drag onto another goal that must come after this one';
      else if (hit.part === 'body' && ui.selected?.kind === 'goal' && ui.selected.id === hit.id) cursor = 'text';
    } else if (hit.kind === 'strip') {
      cursor = hit.button ? 'pointer' : 'default';
      tip = hit.button ? this.stripTip(hit.target, hit.button) : '';
    } else if (hit.kind === 'big') cursor = hit.part === 'chevron' ? 'pointer' : 'default';
    else if (hit.kind === 'dep' || hit.kind === 'marker') cursor = 'pointer';
    else if (hit.kind === 'header') cursor = 'grab';
    // A crosshair means "a click here adds a goal". With something selected a
    // click only deselects, so the pointer stays an ordinary arrow.
    else if (hit.kind === 'empty' && hit.band !== null && !ui.selected && !ui.multi.size && !this.editor.isOpen && !ui.stripTarget) cursor = 'crosshair';
    this.canvas.style.cursor = cursorCss(cursor);
    if (this.canvas.title !== tip) this.canvas.title = tip;
  }

  private stripTip(target: Selection, button: StripButton): string {
    const g = target.kind === 'goal' ? this.store.index.goal.get(target.id) : undefined;
    switch (button) {
      case 'done':
        return g?.done ? 'Mark as not done' : 'Mark as done';
      case 'label':
        return 'Label and colour';
      case 'snap':
        return g ? `Pinned to a ${SNAP_NAME[g.snap]}. Click to pin to a ${SNAP_NAME[NEXT_SNAP[g.snap]]}` : '';
      case 'notes':
        return 'Zoom in to read and write notes';
      case 'color':
        return 'Colour';
      case 'delete':
        return 'Delete';
    }
  }

  // ───────────────────────── wheel / pinch ─────────────────────────

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    // Read deltaMode first: Firefox then reports mouse wheels in lines, which
    // is how we tell a wheel from a trackpad.
    const mode = e.deltaMode;
    let dx = e.deltaX;
    let dy = e.deltaY;
    if (mode === 1) {
      dx *= 32;
      dy *= 32;
    } else if (mode === 2) {
      dx *= this.cam.width;
      dy *= this.cam.height;
    }
    const isWheel = mode !== 0;

    if (e.ctrlKey || e.metaKey) {
      if (isWheel) this.cam.zoomToward(x, y, Math.exp(-dy * 0.0025));
      else {
        this.cam.stop();
        this.cam.zoomAt(x, y, Math.exp(-clamp(dy, -60, 60) * 0.011));
      }
    } else if (this.wheelMode === 'zoom' || (this.wheelMode === 'auto' && isWheel)) {
      if (e.shiftKey) {
        this.cam.stop();
        this.cam.panBy(-(dx || dy), 0);
      } else this.cam.zoomToward(x, y, Math.exp(-dy * 0.0025));
    } else {
      this.cam.stop();
      if (e.shiftKey && dx === 0) this.cam.panBy(-dy, 0);
      else this.cam.panBy(-dx, -dy);
    }
    this.px = x;
    this.py = y;
    this.inside = true;
    this.refreshHover();
    this.frame();
  };

  // ───────────────────────── pointer ─────────────────────────

  private pos(e: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onDown = (e: PointerEvent) => {
    const { x, y } = this.pos(e);
    this.px = x;
    this.py = y;
    this.inside = true;
    // Find what was pressed before closing a text field: closing can change what is there.
    const hit = e.button === 0 && !this.space ? this.hitTest(x, y) : null;
    const hadFocus = !!this.ui.selected || this.ui.multi.size > 0 || this.editor.isOpen;
    this.editor.close();
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(e.pointerId);
    this.cam.stop();
    this.downX = x;
    this.downY = y;
    this.started = false;

    if (e.button === 1 || e.button === 2 || this.space) {
      this.drag = { mode: 'pan', lastX: x, lastY: y, lastT: e.timeStamp, vx: 0, vy: 0, click: null, hadFocus };
      this.canvas.style.cursor = cursorCss('grabbing');
      return;
    }
    if (!hit) return;

    if (this.ui.tool !== 'select') {
      // Placed when the button is released: the press itself moves keyboard
      // focus to the canvas, which would close a text field opened this early.
      this.select(null);
      if (this.ui.tool === 'big') {
        const snap = creationSnap(this.cam.ppm);
        this.drag = { mode: 'bigDraw', anchor: snapFloor(Math.floor(this.cam.monthAt(x)), snap), snap };
      } else this.drag = { mode: 'place' };
      return;
    }

    const doc = this.store.doc;
    const lay = this.store.layoutOf(doc);
    const idx = this.store.indexOf(doc);

    if (hit.kind === 'item') {
      const it = doc.items.find((o) => o.id === hit.id);
      if (!it) return;
      const r = this.renderer.itemRects.get(hit.id);
      if (hit.corner !== undefined && r) {
        // the corner opposite the one grabbed stays where it is
        const c = hit.corner;
        const right = c === 1 || c === 2;
        const bottom = c >= 2;
        this.drag = {
          mode: 'noteSize',
          id: hit.id,
          fixM: this.cam.monthAt(right ? r.x : r.x + r.w),
          fixY: this.cam.worldYAt(bottom ? r.y : r.y + r.h),
          dx: right ? 1 : -1,
          dy: bottom ? 1 : -1,
        };
        return;
      }
      const wasSelected = this.ui.selected?.kind === 'item' && this.ui.selected.id === hit.id;
      this.select({ kind: 'item', id: hit.id });
      this.drag = { mode: 'item', id: hit.id, offM: this.cam.monthAt(x) - it.month, offY: this.cam.worldYAt(y) - it.y, wasSelected };
      return;
    }

    if (hit.kind === 'strip') {
      this.drag = { mode: 'press', hit };
      return;
    }

    if (hit.kind === 'goal') {
      const g = idx.goal.get(hit.id);
      if (!g) return;
      const wasSelected = this.ui.selected?.kind === 'goal' && this.ui.selected.id === hit.id;
      if (hit.part === 'link') {
        this.drag = { mode: 'link', from: hit.id };
        return;
      }
      if (hit.part === 'tick') {
        this.drag = { mode: 'press', hit };
        return;
      }
      if (e.shiftKey) {
        // Shift-click adds a goal to the selection, or takes it out again.
        const ids = new Set(this.ui.multi);
        if (this.ui.selected?.kind === 'goal') ids.add(this.ui.selected.id);
        if (ids.has(hit.id)) ids.delete(hit.id);
        else ids.add(hit.id);
        this.selectMany(ids);
        this.drag = { mode: 'press', hit };
        return;
      }
      if (this.ui.multi.size > 1 && this.ui.multi.has(hit.id)) {
        this.drag = { mode: 'group', ids: new Set(this.ui.multi), anchor: hit.id, offM: this.cam.monthAt(x) - g.start, startWy: this.cam.worldYAt(y), lastDelta: 0 };
        return;
      }
      this.select({ kind: 'goal', id: hit.id });
      if (hit.part === 'l' || hit.part === 'r') {
        this.drag = { mode: 'resize', id: hit.id, side: hit.part };
        return;
      }
      const band = lay.byId.get(g.parent ?? 'free')!;
      this.drag = {
        mode: 'goal',
        id: hit.id,
        offM: this.cam.monthAt(x) - g.start,
        offY: this.cam.worldYAt(y) - (band.contentTop + g.y),
        band: band.id,
        wasSelected,
      };
      return;
    }

    if (hit.kind === 'big') {
      const band = lay.byId.get(hit.id);
      if (!band) return;
      if (hit.part === 'chevron') {
        this.drag = { mode: 'press', hit };
        return;
      }
      const wasSelected = this.ui.selected?.kind === 'big' && this.ui.selected.id === hit.id;
      this.select({ kind: 'big', id: hit.id });
      this.drag = {
        mode: 'big',
        id: hit.id,
        offM: this.cam.monthAt(x) - band.start,
        origStart: band.start,
        lastDelta: 0,
        wasSelected,
      };
      return;
    }

    if (hit.kind === 'marker') {
      const wasSelected = this.ui.selected?.kind === 'marker' && this.ui.selected.id === hit.id;
      this.select({ kind: 'marker', id: hit.id });
      this.drag = { mode: 'marker', id: hit.id, wasSelected };
      return;
    }

    if (hit.kind === 'dep') {
      this.select({ kind: 'dep', id: hit.id });
      this.drag = { mode: 'press', hit };
      return;
    }

    if (hadFocus && !(hit.kind === 'empty' && hit.band === null && e.shiftKey)) this.select(null);

    // Inside a row: a click adds a goal, a drag stretches one across months.
    if (hit.kind === 'empty' && hit.band !== null) {
      const ghost = this.ghostAt(x, y);
      if (ghost) {
        const snap = creationSnap(this.cam.ppm);
        this.drag = { mode: 'create', band: ghost.band, anchor: ghost.start, snap, y: ghost.y, hadFocus };
        return;
      }
    }

    // On the open canvas a drag draws a selection box.
    if (hit.kind === 'empty') {
      this.drag = { mode: 'marquee', month: this.cam.monthAt(x), wy: this.cam.worldYAt(y), base: e.shiftKey ? new Set(this.ui.multi) : new Set() };
      return;
    }

    // The header: drag to move around, click to add a marker.
    this.drag = { mode: 'pan', lastX: x, lastY: y, lastT: e.timeStamp, vx: 0, vy: 0, click: hit, hadFocus };
  };

  private onMove = (e: PointerEvent) => {
    const { x, y } = this.pos(e);
    this.px = x;
    this.py = y;
    this.inside = true;
    const d = this.drag;
    if (!d) {
      this.refreshHover();
      return;
    }
    if (!this.started) {
      if (Math.hypot(x - this.downX, y - this.downY) < 4) return;
      this.started = true;
      this.ui.ghost = null;
      this.canvas.title = '';
      if (d.mode === 'pan') this.canvas.style.cursor = cursorCss('grabbing');
      else if (d.mode !== 'press' && d.mode !== 'marquee' && d.mode !== 'place' && d.mode !== 'bigDraw') this.ui.dragging = true;
    }
    if (d.mode === 'pan') {
      const dt = Math.max(1, e.timeStamp - d.lastT);
      const dx = x - d.lastX;
      const dy = y - d.lastY;
      this.cam.panBy(dx, dy);
      // smoothed velocity, for the glide after release
      d.vx = d.vx * 0.6 + (dx / dt) * 0.4;
      d.vy = d.vy * 0.6 + (dy / dt) * 0.4;
      d.lastX = x;
      d.lastY = y;
      d.lastT = e.timeStamp;
      this.frame();
      return;
    }
    this.applyDrag(x, y);
  };

  private applyDrag(x: number, y: number) {
    const d = this.drag;
    if (!d) return;
    if (d.mode === 'goal') this.dragGoal(d, x, y);
    else if (d.mode === 'resize') this.dragResize(d, x);
    else if (d.mode === 'big') this.dragBig(d, x, y);
    else if (d.mode === 'marker') this.dragMarker(d, x);
    else if (d.mode === 'link') this.dragLink(d, x, y);
    else if (d.mode === 'create') this.dragCreate(d, x);
    else if (d.mode === 'group') this.dragGroup(d, x, y);
    else if (d.mode === 'item') this.dragItem(d, x, y);
    else if (d.mode === 'noteSize') this.dragNoteSize(d, x, y);
    else if (d.mode === 'bigDraw') this.dragBigDraw(d, x);
    else if (d.mode === 'marquee') this.dragMarquee(d, x, y);
    this.frame();
  }

  private onUp = (e: PointerEvent) => {
    const d = this.drag;
    this.drag = null;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    const { ui } = this;
    const started = this.started;
    this.started = false;
    ui.dragging = false;
    ui.blockedBy = null;
    if (!d) return;

    switch (d.mode) {
      case 'pan': {
        if (started) {
          // Only glide if the pointer was still moving when it let go.
          if (e.timeStamp - d.lastT < 60 && Math.hypot(d.vx, d.vy) > 0.25) this.cam.fling(d.vx, d.vy);
        } else if (d.click?.kind === 'header' && !d.hadFocus) this.createMarker(d.click.month);
        break;
      }
      case 'create': {
        const ghost = ui.ghost;
        ui.ghost = null;
        if (started && ghost) this.createAt(ghost);
        else if (!started && !d.hadFocus) {
          const at = this.ghostAt(this.px, this.py);
          if (at) this.createAt(at);
        }
        break;
      }
      case 'item': {
        const preview = this.store.preview;
        if (started && preview) {
          const moved = preview.items.find((o) => o.id === d.id)!;
          this.store.update((doc) => {
            const it = doc.items.find((o) => o.id === d.id);
            if (it) {
              it.month = moved.month;
              it.y = moved.y;
            }
          });
        } else {
          this.store.setPreview(null);
          const it = this.store.doc.items.find((o) => o.id === d.id);
          // a second click on a note or a line of text edits its words
          if (!started && d.wasSelected && it && it.kind !== 'emoji') this.editor.open({ kind: 'item', id: d.id });
        }
        break;
      }
      case 'place': {
        this.placeItem(this.px, this.py);
        break;
      }
      case 'bigDraw': {
        // a drag sets the months; a plain click makes one of the usual length there
        const drawn = started ? ui.bigGhost : null;
        ui.bigGhost = null;
        const len = d.snap === 1 ? 3 : d.snap === 3 ? 6 : 12;
        this.setTool('select');
        this.addBigGoal(drawn?.start ?? d.anchor, drawn?.end ?? d.anchor + len - 1);
        break;
      }
      case 'noteSize': {
        const preview = this.store.preview;
        const sized = started ? preview?.items.find((o) => o.id === d.id) : undefined;
        if (sized) {
          this.store.update((doc) => {
            const it = doc.items.find((o) => o.id === d.id);
            if (it) {
              it.size = sized.size;
              it.month = sized.month;
              it.y = sized.y;
            }
          });
        } else this.store.setPreview(null);
        break;
      }
      case 'marquee': {
        ui.marquee = null;
        if (started) this.selectMany(new Set(ui.multi));
        break;
      }
      case 'group': {
        const preview = this.store.preview;
        ui.pushGhosts = null;
        if (started && preview) {
          const moved = this.store.indexOf(preview).goal;
          this.store.update((doc) => {
            for (const g of doc.goals) {
              const to = d.ids.has(g.id) ? moved.get(g.id) : undefined;
              if (to) {
                g.start = to.start;
                g.end = to.end;
                g.y = to.y;
              }
            }
            applyPush(doc, [...d.ids]);
          });
        } else {
          this.store.setPreview(null);
          // A plain click on one of several selected goals picks just that one.
          if (!started) this.select({ kind: 'goal', id: d.anchor });
        }
        break;
      }
      case 'press': {
        if (started) break;
        if (d.hit.kind === 'goal' && d.hit.part === 'tick') this.toggleDone(d.hit.id);
        else if (d.hit.kind === 'big') this.toggleCollapsed(d.hit.id);
        else if (d.hit.kind === 'strip' && d.hit.button) this.pressStrip(d.hit.target, d.hit.button);
        break;
      }
      case 'goal':
      case 'resize': {
        const preview = this.store.preview;
        ui.pushGhosts = null;
        if (started && preview && d.mode === 'goal' && d.newBig) {
          // dropped on the open canvas under the rows: a new big goal forms around it
          // and the goals joined to it by arrows
          const moved = this.store.indexOf(preview).goal.get(d.id)!;
          const inside = new Map(preview.goals.filter((o) => o.parent === NEW_BIG).map((o) => [o.id, o]));
          const id = uid();
          this.store.update((doc) => {
            doc.bigGoals.push({ id, title: '', notes: '', color: (3 + doc.bigGoals.length) % 8, start: moved.start, end: moved.end, collapsed: false });
            for (const g of doc.goals) {
              const to = inside.get(g.id);
              if (!to) continue;
              g.start = to.start;
              g.end = to.end;
              g.y = to.y;
              g.parent = id;
            }
            applyPush(doc, [d.id]);
          });
          this.select({ kind: 'big', id });
          this.editor.open({ kind: 'big', id });
        } else if (started && preview) {
          const moved = this.store.indexOf(preview).goal.get(d.id)!;
          const before = this.store.indexOf(this.store.doc).goal.get(d.id)!;
          if (moved.start !== before.start || moved.end !== before.end || moved.y !== before.y || moved.parent !== before.parent) {
            this.store.update((doc) => {
              const g = doc.goals.find((o) => o.id === d.id)!;
              g.start = moved.start;
              g.end = moved.end;
              g.y = moved.y;
              g.parent = moved.parent;
              applyPush(doc, [d.id]);
            });
          } else this.store.setPreview(null);
        } else {
          this.store.setPreview(null);
          if (!started && d.mode === 'goal' && d.wasSelected) this.editGoalAt(d.id, this.px, this.py);
        }
        break;
      }
      case 'big': {
        const preview = this.store.preview;
        ui.pushGhosts = null;
        if (started && preview) {
          this.store.update((doc) => {
            doc.goals = structuredClone(preview.goals);
            doc.bigGoals = structuredClone(preview.bigGoals);
            applyPush(doc, doc.goals.filter((g) => g.parent === d.id).map((g) => g.id));
          });
        } else {
          this.store.setPreview(null);
          if (!started && d.wasSelected) this.editor.open({ kind: 'big', id: d.id });
        }
        break;
      }
      case 'marker': {
        const preview = this.store.preview;
        if (started && preview) {
          const month = preview.markers.find((m) => m.id === d.id)!.month;
          this.store.update((doc) => {
            doc.markers.find((m) => m.id === d.id)!.month = month;
          });
        } else {
          this.store.setPreview(null);
          if (!started && d.wasSelected) this.editor.open({ kind: 'marker', id: d.id });
        }
        break;
      }
      case 'link': {
        const link = ui.link;
        ui.link = null;
        ui.pushGhosts = null;
        if (link?.target && !link.invalid) {
          const from = d.from;
          const to = link.target;
          let pushed = 0;
          this.store.update((doc) => {
            doc.deps.push({ id: uid(), from, to });
            pushed = applyPush(doc, [from]);
          });
          this.select({ kind: 'goal', id: from });
          if (pushed) this.toast.show(pushed === 1 ? 'Moved 1 goal later to keep the order.' : `Moved ${pushed} goals later to keep the order.`);
        } else if (!started) {
          this.select({ kind: 'goal', id: d.from });
        }
        break;
      }
    }
    this.refreshHover();
    this.frame();
  };

  private onCancel = () => {
    this.drag = null;
    this.started = false;
    this.ui.dragging = false;
    this.ui.link = null;
    this.ui.ghost = null;
    this.ui.bigGhost = null;
    this.ui.marquee = null;
    this.ui.pushGhosts = null;
    this.ui.blockedBy = null;
    this.store.setPreview(null);
    this.frame();
  };

  /** Second click on a selected goal: type into whatever is under the pointer. */
  private editGoalAt(id: Id, x: number, y: number) {
    const g = this.store.index.goal.get(id);
    const r = g && goalRect(this.cam, this.store.layout, g);
    if (!r) return;
    const chip = this.renderer.labelChips.get(id);
    const notes = goalParts(r).notes;
    if (chip && inRect(chip, x, y, 2)) this.editor.openLabel(id);
    else if (notes && y >= notes.y - 4) this.editor.openNotes(id);
    else this.editor.open({ kind: 'goal', id });
  }

  private pressStrip(target: Selection, button: StripButton) {
    if (button === 'delete') {
      this.select(target);
      this.deleteSelection();
      return;
    }
    if (target.kind === 'item') {
      if (button === 'color') {
        this.select(target);
        this.editor.openNoteColor(target.id);
      }
      return;
    }
    if (target.kind === 'big') {
      if (button === 'color') {
        this.select(target);
        this.editor.openColor(target.id);
      }
      return;
    }
    if (target.kind !== 'goal') return;
    const id = target.id;
    if (button === 'done') this.toggleDone(id);
    else if (button === 'snap') this.cycleSnap(id); else if (button === 'label') {
      this.select(target);
      this.editor.openLabel(id);
    } else if (button === 'notes') this.showNotes(id);
  }

  /**
   * Step a goal's precision month → quarter → year → month. Going coarser
   * widens its dates, so the dates it started with are remembered: coming back
   * round restores them instead of leaving the goal a year long.
   */
  private cycleSnap(id: Id) {
    const g = this.store.index.goal.get(id);
    if (!g) return;
    const same = (a: { start: number; end: number; snap: Snap }) => a.start === g.start && a.end === g.end && a.snap === g.snap;
    const memo = this.snapMemo?.id === id && same(this.snapMemo.now) ? this.snapMemo : null;
    const origin = memo?.origin ?? { start: g.start, end: g.end, snap: g.snap };
    const next = NEXT_SNAP[g.snap];
    this.store.update((doc) => {
      if (next === origin.snap) {
        const o = doc.goals.find((v) => v.id === id)!;
        o.start = origin.start;
        o.end = origin.end;
      }
      setGoalSnap(doc, id, next);
    });
    const after = this.store.index.goal.get(id)!;
    this.snapMemo = { id, origin, now: { start: after.start, end: after.end, snap: after.snap } };
  }

  /** Zoom in until the goal is tall enough to show its notes, then start typing there. */
  showNotes(id: Id) {
    const doc = this.store.doc;
    const g = this.store.indexOf(doc).goal.get(id);
    const band = g && this.store.layoutOf(doc).byId.get(g.parent ?? 'free');
    if (!g || !band) return;
    this.select({ kind: 'goal', id });
    const span = g.end - g.start + 1;
    this.cam.flyTo({ month: g.start + Math.min(span, 2.4) / 2, worldY: band.contentTop + g.y + GOAL_H / 2, ppm: Math.max(this.cam.ppm, NOTES_PPM) });
    this.cam.onArrive = () => this.editor.openNotes(id);
    this.frame();
  }

  // ───────────────────────── drags ─────────────────────────

  /** Dependencies that stop goal `id` from starting at `start`. */
  private blockers(doc: Doc, id: Id, snap: Snap, start: number, ignore?: Set<Id>): Set<Id> | null {
    const spans = spansOf(doc);
    const out = new Set<Id>();
    for (const dep of doc.deps) {
      if (dep.to !== id || ignore?.has(dep.from)) continue;
      const a = spans.get(dep.from);
      if (a && start < requiredStart(a.end, snap)) out.add(dep.id);
    }
    return out.size ? out : null;
  }

  private dragCreate(d: Extract<Drag, { mode: 'create' }>, x: number) {
    const here = snapFloor(Math.floor(this.cam.monthAt(x)), d.snap);
    const start = Math.min(d.anchor, here);
    const end = Math.max(d.anchor, here) + d.snap - 1;
    this.ui.ghost = { band: d.band, start, end, y: d.y, stretching: true };
  }

  /** Goals in `ids` that would start before something outside the set that they depend on. */
  private outsideBlockers(candidate: Doc, ids: Set<Id>): Set<Id> | null {
    let out: Set<Id> | null = null;
    for (const g of candidate.goals) {
      if (!ids.has(g.id)) continue;
      const b = this.blockers(candidate, g.id, g.snap, g.start, ids);
      if (b) out = new Set([...(out ?? []), ...b]);
    }
    return out;
  }

  /** Resize a note: it stays square, with the corner opposite the pointer held in place. */
  private dragNoteSize(d: Extract<Drag, { mode: 'noteSize' }>, x: number, y: number) {
    const { cam } = this;
    const doc = this.store.doc;
    const fx = cam.mx(d.fixM);
    const fy = cam.wy(d.fixY);
    const want = Math.max((x - fx) * d.dx, (y - fy) * d.dy) / cam.sy;
    const size = Math.min(NOTE_MAX, Math.max(NOTE_MIN, want));
    const px = size * cam.sy;
    const month = cam.monthAt(fx + (d.dx * px) / 2);
    const wy = cam.worldYAt(fy + (d.dy * px) / 2);
    this.store.setPreview({ ...doc, items: doc.items.map((o) => (o.id === d.id ? { ...o, size, month, y: wy } : o)) });
  }

  private dragItem(d: Extract<Drag, { mode: 'item' }>, x: number, y: number) {
    const doc = this.store.doc;
    const month = this.cam.monthAt(x) - d.offM;
    const wy = this.cam.worldYAt(y) - d.offY;
    this.store.setPreview({ ...doc, items: doc.items.map((o) => (o.id === d.id ? { ...o, month, y: wy } : o)) });
  }

  private dragMarquee(d: Extract<Drag, { mode: 'marquee' }>, x: number, y: number) {
    const { cam, ui } = this;
    const ax = cam.mx(d.month);
    const ay = cam.wy(d.wy);
    const box = { x: Math.min(ax, x), y: Math.min(ay, y), w: Math.abs(x - ax), h: Math.abs(y - ay) };
    ui.marquee = box;
    const doc = this.store.doc;
    const lay = this.store.layoutOf(doc);
    const ids = new Set(d.base);
    for (const g of doc.goals) {
      const r = goalRect(cam, lay, g);
      if (r && r.x < box.x + box.w && r.x + r.w > box.x && r.y < box.y + box.h && r.y + r.h > box.y) ids.add(g.id);
    }
    ui.selected = null;
    ui.multi = ids;
  }

  private dragGroup(d: Extract<Drag, { mode: 'group' }>, x: number, y: number) {
    const { cam, ui } = this;
    const doc = this.store.doc;
    const anchor = this.store.indexOf(doc).goal.get(d.anchor);
    if (!anchor) return;
    const step = doc.goals.reduce((s, g) => (d.ids.has(g.id) ? Math.max(s, g.snap) : s), 1);
    let delta = snapRound(cam.monthAt(x) - d.offM - anchor.start, step);
    const dy = Math.round((cam.worldYAt(y) - d.startWy) / Y_SNAP) * Y_SNAP;
    const shifted = (by: number): Doc => ({
      ...doc,
      goals: doc.goals.map((g) => (d.ids.has(g.id) ? { ...g, start: g.start + by, end: g.end + by, y: Math.max(0, g.y + dy) } : g)),
    });
    let preview = shifted(delta);
    const blocked = this.outsideBlockers(preview, d.ids);
    if (blocked) {
      delta = d.lastDelta;
      preview = shifted(delta);
    }
    d.lastDelta = delta;
    ui.blockedBy = blocked;
    const ghosts = pushPreview(preview, [...d.ids]);
    for (const id of d.ids) ghosts.delete(id);
    ui.pushGhosts = ghosts;
    this.store.setPreview(preview);
  }

  private dragGoal(d: Extract<Drag, { mode: 'goal' }>, x: number, y: number) {
    const { cam, ui } = this;
    const doc = this.store.doc;
    const lay = this.store.layoutOf(doc);
    const g = this.store.indexOf(doc).goal.get(d.id);
    if (!g) return;
    const wy = cam.worldYAt(y);
    // Over the free canvas or a folded bar the goal stays in the row it was last in.
    const over = bandAtWorldY(lay, wy);
    const band = over && !over.collapsed ? over : lay.byId.get(d.band)!;
    d.band = band.id;

    const len = g.end - g.start;
    const wanted = snapRound(cam.monthAt(x) - d.offM, g.snap);
    const min = minStart(spansOf(doc), doc.deps, g.id, g.snap);
    const start = Math.max(wanted, min);
    ui.blockedBy = wanted < min ? this.blockers(doc, g.id, g.snap, wanted) : null;

    // Held over the open canvas below the rows, the goal is shown inside a
    // new big goal at the bottom of the stack: that is what dropping it makes.
    d.newBig = over === null && wy > lay.rowsBottom;
    if (d.newBig) {
      // Goals joined to it by arrows come along, keeping their places relative to each other.
      const group = linkedInRow(doc, g.id);
      let top = g.y;
      for (const o of doc.goals) if (group.has(o.id) && o.y < top) top = o.y;
      const goals = doc.goals.map((o) => {
        if (!group.has(o.id)) return o;
        const span = o.id === g.id ? { start, end: start + len } : null;
        return { ...o, ...span, y: 8 + o.y - top, parent: NEW_BIG };
      });
      const preview: Doc = {
        ...doc,
        goals,
        bigGoals: [...doc.bigGoals, { id: NEW_BIG, title: '', notes: '', color: (3 + doc.bigGoals.length) % 8, start, end: start + len, collapsed: false }],
      };
      ui.pushGhosts = pushPreview(preview, [g.id]);
      this.store.setPreview(preview);
      return;
    }

    // Passing the top or bottom edge of another goal in the same months, it
    // sticks to that edge; a little further and it moves on over the goal.
    const parent = band.id === 'free' ? null : band.id;
    const neighbours = doc.goals.filter((o) => o.id !== g.id && o.parent === parent);
    const reach = Math.min(10, STICK_PX / cam.sy);
    const moved: Goal = {
      ...g,
      start,
      end: start + len,
      y: stickY(wy - d.offY - band.contentTop, start, start + len, neighbours, reach),
      parent,
    };
    const preview: Doc = { ...doc, goals: doc.goals.map((o) => (o.id === g.id ? moved : o)) };
    ui.pushGhosts = pushPreview(preview, [g.id]);
    this.store.setPreview(preview);
  }

  private dragBigDraw(d: Extract<Drag, { mode: 'bigDraw' }>, x: number) {
    const here = snapFloor(Math.floor(this.cam.monthAt(x)), d.snap);
    this.ui.bigGhost = { start: Math.min(d.anchor, here), end: Math.max(d.anchor, here) + d.snap - 1 };
  }

  private dragResize(d: Extract<Drag, { mode: 'resize' }>, x: number) {
    const { cam, ui } = this;
    const doc = this.store.doc;
    const g = this.store.indexOf(doc).goal.get(d.id);
    if (!g) return;
    const m = cam.monthAt(x);
    let start = g.start;
    let end = g.end;
    if (d.side === 'r') {
      end = Math.max(snapRound(m, g.snap) - 1, g.start + g.snap - 1);
      ui.blockedBy = null;
    } else {
      const wanted = Math.min(snapRound(m, g.snap), g.end - g.snap + 1);
      const min = minStart(spansOf(doc), doc.deps, g.id, g.snap);
      start = Math.max(wanted, min);
      ui.blockedBy = wanted < min ? this.blockers(doc, g.id, g.snap, wanted) : null;
    }
    const moved: Goal = { ...g, start, end };
    const preview: Doc = { ...doc, goals: doc.goals.map((o) => (o.id === g.id ? moved : o)) };
    ui.pushGhosts = pushPreview(preview, [g.id]);
    this.store.setPreview(preview);
  }

  private dragBig(d: Extract<Drag, { mode: 'big' }>, x: number, y: number) {
    const { cam, ui } = this;
    const doc = this.store.doc;
    const lay = this.store.layoutOf(doc);
    const kids = doc.goals.filter((g) => g.parent === d.id);
    const kidIds = new Set(kids.map((g) => g.id));
    const step = kids.reduce((s, g) => Math.max(s, g.snap), 1);
    let delta = snapRound(cam.monthAt(x) - d.offM - d.origStart, step);

    const shifted = (by: number): Doc => ({
      ...doc,
      goals: doc.goals.map((g) => (kidIds.has(g.id) ? { ...g, start: g.start + by, end: g.end + by } : g)),
      bigGoals: doc.bigGoals.map((b) => (b.id === d.id ? { ...b, start: b.start + by, end: b.end + by } : b)),
    });
    // Sub-goals that depend on something outside the bar limit how early it can go.
    let preview = shifted(delta);
    const blocked = this.outsideBlockers(preview, kidIds);
    if (blocked) {
      delta = d.lastDelta;
      preview = shifted(delta);
    }
    d.lastDelta = delta;
    ui.blockedBy = blocked;

    // Dragging up or down past another bar changes the order.
    if (Math.abs(y - this.downY) > 24) {
      const wy = cam.worldYAt(y);
      const order = preview.bigGoals;
      const fromIdx = order.findIndex((b) => b.id === d.id);
      let toIdx = fromIdx;
      const over = bandAtWorldY(lay, wy);
      if (over && over.kind === 'big') toIdx = order.findIndex((b) => b.id === over.id);
      else if (wy < (lay.bands[1]?.top ?? 0)) toIdx = 0;
      else if (wy >= lay.rowsBottom) toIdx = order.length - 1;
      if (fromIdx >= 0 && toIdx >= 0 && toIdx !== fromIdx) {
        const next = [...order];
        const [item] = next.splice(fromIdx, 1);
        next.splice(toIdx, 0, item);
        preview = { ...preview, bigGoals: next };
      }
    }

    const ghosts = pushPreview(preview, [...kidIds]);
    for (const id of kidIds) ghosts.delete(id);
    ui.pushGhosts = ghosts;
    this.store.setPreview(preview);
  }

  private dragMarker(d: Extract<Drag, { mode: 'marker' }>, x: number) {
    const doc = this.store.doc;
    const month = Math.floor(this.cam.monthAt(x));
    this.store.setPreview({ ...doc, markers: doc.markers.map((m) => (m.id === d.id ? { ...m, month } : m)) });
  }

  private dragLink(d: Extract<Drag, { mode: 'link' }>, x: number, y: number) {
    const { ui } = this;
    const doc = this.store.doc;
    const target = this.goalAt(x, y, d.from);
    let invalid = false;
    ui.pushGhosts = null;
    if (target) {
      invalid = wouldCycle(doc.deps, d.from, target) || doc.deps.some((o) => o.from === d.from && o.to === target);
      if (!invalid) {
        const trial: Doc = { ...doc, deps: [...doc.deps, { id: '~', from: d.from, to: target }] };
        ui.pushGhosts = pushPreview(trial, [d.from]);
      }
    }
    ui.link = { from: d.from, x, y, target, invalid };
  }

  /** Called every frame: scroll the canvas when a drag nears the screen edge. */
  tick(dt: number): boolean {
    const d = this.drag;
    if (!d || !this.started || d.mode === 'pan' || d.mode === 'press' || d.mode === 'place') return false;
    const { cam } = this;
    const EDGE = 44;
    const speed = 0.9; // px per ms at the very edge
    const pull = (pos: number, lo: number, hi: number) =>
      pos < lo + EDGE ? -(1 - Math.max(0, pos - lo) / EDGE) : pos > hi - EDGE ? 1 - Math.max(0, hi - pos) / EDGE : 0;
    const ax = pull(this.px, 0, cam.width);
    const ay = d.mode === 'resize' || d.mode === 'marker' || d.mode === 'create' ? 0 : pull(this.py, 0, cam.height);
    if (!ax && !ay) return false;
    cam.panBy(-ax * speed * dt, -ay * speed * dt);
    this.applyDrag(this.px, this.py);
    return true;
  }

  // ───────────────────────── keyboard ─────────────────────────

  private onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key;

    if (mod && key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && key.toLowerCase() === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (mod || e.altKey) return;

    if (key === ' ') {
      e.preventDefault();
      if (!this.space) {
        this.space = true;
        if (!this.drag) this.canvas.style.cursor = cursorCss('grab');
      }
      return;
    }
    if (key === 'Escape') {
      if (this.ui.tool !== 'select') this.setTool('select');
      if (this.drag && this.drag.mode !== 'pan') this.onCancel();
      this.select(null);
      this.refreshHover();
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      e.preventDefault();
      this.deleteSelection();
      return;
    }
    if (key === 'Enter') {
      const sel = this.ui.selected;
      const emoji = sel?.kind === 'item' && this.store.doc.items.find((o) => o.id === sel.id)?.kind === 'emoji';
      if (sel && sel.kind !== 'dep' && !emoji) {
        e.preventDefault();
        this.editor.open(sel);
      }
      return;
    }
    if (key === 't' || key === 'T') return this.jumpToToday();
    if (key === 'b' || key === 'B') return this.addBigGoal();
    if (key === 'f' || key === 'F') return this.zoomToFit();
    if (key === '+' || key === '=') return this.zoomBy(1.6);
    if (key === '-' || key === '_') return this.zoomBy(1 / 1.6);
    if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
      e.preventDefault();
      const dir = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
      const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
      const sel = this.ui.selected;
      if (this.ui.multi.size > 1 && horizontal) this.nudgeMany(dir);
      else if (sel?.kind === 'goal' && horizontal) this.nudge(sel.id, dir);
      else {
        this.cam.stop();
        if (horizontal) this.cam.panBy(-dir * 120, 0);
        else this.cam.panBy(0, -dir * 90);
        this.frame();
      }
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.key === ' ') {
      this.space = false;
      this.refreshHover();
    }
  };

  // ───────────────────────── actions ─────────────────────────

  undo() {
    this.editor.close();
    // A message offering "Undo" would now undo something else, so it goes.
    this.toast.hide();
    if (!this.store.undo()) this.toast.show('Nothing to undo.');
  }

  redo() {
    this.editor.close();
    this.toast.hide();
    if (!this.store.redo()) this.toast.show('Nothing to redo.');
  }

  private createAt(ghost: Ghost) {
    const id = uid();
    this.ui.ghost = null;
    const snap = creationSnap(this.cam.ppm);
    const goal: Goal = {
      id,
      title: '',
      notes: '',
      start: ghost.start,
      end: ghost.end,
      snap,
      y: ghost.y,
      parent: ghost.band === 'free' ? null : ghost.band,
      tag: null,
      done: false,
    };
    this.store.update((doc) => doc.goals.push(goal), 'edit:' + id);
    this.select({ kind: 'goal', id });
    this.editor.open({ kind: 'goal', id }, true);
  }

  /**
   * Add a big goal under the last row and start typing its name. Without
   * arguments it covers the months in the middle of the screen. The view moves
   * to it if it is off screen.
   */
  addBigGoal(from?: number, to?: number) {
    this.editor.close();
    const id = uid();
    const snap = creationSnap(this.cam.ppm);
    const len = snap === 1 ? 3 : snap === 3 ? 6 : 12;
    // given months (drawn with the tool), or the usual length around the middle of the screen
    const start = from ?? snapFloor(Math.floor(this.cam.centerMonth - len / 2), snap);
    const end = to ?? start + len - 1;
    const used = this.store.doc.bigGoals.length;
    const big: BigGoal = { id, title: '', notes: '', color: (3 + used) % 8, start, end, collapsed: false };
    this.store.update((doc) => doc.bigGoals.push(big), 'edit:' + id);
    this.select({ kind: 'big', id });
    const band = this.store.layout.byId.get(id)!;
    const top = this.cam.wy(band.top);
    const name = () => this.editor.open({ kind: 'big', id }, true);
    if (top < 80 || top + band.height * this.cam.sy > this.cam.height - 40) {
      this.cam.flyTo({ month: this.cam.centerMonth, worldY: band.top + band.height / 2 }, 320);
      this.cam.onArrive = name;
      this.frame();
    } else name();
  }

  /** Pick what the next click on the canvas does. An emoji can be passed for the emoji tool. */
  setTool(tool: Tool, emoji?: string) {
    if (emoji) this.emoji = emoji;
    this.editor.close();
    this.ui.tool = tool;
    this.onTool(tool);
    this.refreshHover();
    this.frame();
  }

  /** Put down whatever the current tool makes, centred on the pointer, then go back to selecting. */
  private placeItem(x: number, y: number) {
    const kind = this.ui.tool;
    if (kind === 'select' || kind === 'big') return;
    const id = uid();
    const item: Item = {
      id,
      kind,
      month: this.cam.monthAt(x),
      y: this.cam.worldYAt(y),
      text: kind === 'emoji' ? this.emoji : '',
      // notes cycle through the palette so a new one rarely matches the last
      color: (this.store.doc.items.filter((o) => o.kind === 'note').length * 5 + 1) % 14,
      size: NOTE_SIZE,
    };
    this.store.update((doc) => doc.items.push(item), 'edit:' + id);
    this.setTool('select');
    this.select({ kind: 'item', id });
    if (kind === 'emoji') {
      this.store.seal();
      return;
    }
    // Its size on screen is known only after it has been drawn once.
    this.renderer.draw();
    this.editor.open({ kind: 'item', id }, true);
  }

  private createMarker(month: number) {
    const id = uid();
    this.store.update((doc) => doc.markers.push({ id, month, title: '' }), 'edit:' + id);
    this.select({ kind: 'marker', id });
    // The flag's position is known only after it has been drawn once.
    this.renderer.draw();
    this.editor.open({ kind: 'marker', id }, true);
  }

  toggleDone(id: Id) {
    let done = false;
    this.store.update((doc) => {
      const g = doc.goals.find((o) => o.id === id);
      if (g) done = g.done = !g.done;
    });
    // A goal just finished celebrates for a moment before settling into its tick.
    const { celebrating } = this.ui;
    if (!done) {
      celebrating.delete(id);
      return;
    }
    const until = performance.now() + CELEBRATE_MS;
    celebrating.set(id, until);
    window.setTimeout(() => {
      if (celebrating.get(id) === until) celebrating.delete(id);
      this.frame();
    }, CELEBRATE_MS + 20);
  }

  toggleCollapsed(id: Id) {
    this.store.update((doc) => {
      const b = doc.bigGoals.find((o) => o.id === id);
      if (b) b.collapsed = !b.collapsed;
    });
  }

  private nudge(id: Id, dir: number) {
    const doc = this.store.doc;
    const g = this.store.indexOf(doc).goal.get(id);
    if (!g) return;
    const start = g.start + dir * g.snap;
    if (start < minStart(spansOf(doc), doc.deps, id, g.snap)) {
      this.toast.show('It depends on a goal that ends later than that.');
      return;
    }
    this.store.update((draft) => {
      const o = draft.goals.find((v) => v.id === id)!;
      o.end += start - o.start;
      o.start = start;
      applyPush(draft, [id]);
    }, 'nudge:' + id);
  }

  private nudgeMany(dir: number) {
    const doc = this.store.doc;
    const ids = new Set(this.ui.multi);
    const step = doc.goals.reduce((s, g) => (ids.has(g.id) ? Math.max(s, g.snap) : s), 1) * dir;
    const moved: Doc = { ...doc, goals: doc.goals.map((g) => (ids.has(g.id) ? { ...g, start: g.start + step, end: g.end + step } : g)) };
    if (this.outsideBlockers(moved, ids)) {
      this.toast.show('One of them depends on a goal that ends later than that.');
      return;
    }
    this.store.update((draft) => {
      for (const g of draft.goals) {
        if (ids.has(g.id)) {
          g.start += step;
          g.end += step;
        }
      }
      applyPush(draft, [...ids]);
    }, 'nudge:many');
  }

  private deleteMany() {
    const ids = new Set(this.ui.multi);
    this.editor.close();
    this.store.update((d) => {
      d.goals = d.goals.filter((o) => !ids.has(o.id));
      d.deps = d.deps.filter((o) => !ids.has(o.from) && !ids.has(o.to));
    });
    this.toast.show(`Deleted ${ids.size} goals.`, { label: 'Undo', run: () => this.undo() });
    this.select(null);
    this.refreshHover();
  }

  deleteSelection() {
    if (this.ui.multi.size > 1) return this.deleteMany();
    if (!this.ui.selected) return;
    // Closing a text field can itself discard a brand-new, still-blank item.
    this.editor.close();
    this.reconcile();
    const sel = this.ui.selected;
    if (!sel) {
      this.frame();
      return;
    }
    const doc = this.store.doc;
    const undo = { label: 'Undo', run: () => this.undo() };
    if (sel.kind === 'goal') {
      const g = doc.goals.find((o) => o.id === sel.id);
      this.store.update((d) => {
        d.goals = d.goals.filter((o) => o.id !== sel.id);
        d.deps = d.deps.filter((o) => o.from !== sel.id && o.to !== sel.id);
      });
      this.toast.show(`Deleted “${g?.title || 'Untitled goal'}”.`, undo);
    } else if (sel.kind === 'big') {
      const b = doc.bigGoals.find((o) => o.id === sel.id);
      const kids = new Set(doc.goals.filter((g) => g.parent === sel.id).map((g) => g.id));
      this.store.update((d) => {
        d.bigGoals = d.bigGoals.filter((o) => o.id !== sel.id);
        d.goals = d.goals.filter((o) => !kids.has(o.id));
        d.deps = d.deps.filter((o) => !kids.has(o.from) && !kids.has(o.to));
      });
      const name = b?.title || 'Untitled big goal';
      this.toast.show(kids.size ? `Deleted “${name}” and its ${kids.size} goal${kids.size === 1 ? '' : 's'}.` : `Deleted “${name}”.`, undo);
    } else if (sel.kind === 'item') {
      const it = doc.items.find((o) => o.id === sel.id);
      this.store.update((d) => {
        d.items = d.items.filter((o) => o.id !== sel.id);
      });
      this.toast.show(it?.kind === 'note' ? 'Deleted the note.' : it?.kind === 'emoji' ? 'Deleted the emoji.' : 'Deleted the text.', undo);
    } else if (sel.kind === 'marker') {
      this.store.update((d) => {
        d.markers = d.markers.filter((o) => o.id !== sel.id);
      });
      this.toast.show('Deleted the marker.', undo);
    } else {
      this.store.update((d) => {
        d.deps = d.deps.filter((o) => o.id !== sel.id);
      });
      this.toast.show('Removed the connection.', undo);
    }
    this.select(null);
    this.refreshHover();
  }

  zoomBy(factor: number) {
    this.cam.zoomToward(this.cam.width / 2, this.cam.height / 2, factor);
    this.frame();
  }

  jumpToToday() {
    this.cam.flyTo({ month: nowMonthFloat(), ppm: this.cam.ppm < 31 ? 110 : this.cam.ppm });
    this.frame();
  }

  zoomToFit() {
    const doc = this.store.doc;
    const lay = this.store.layoutOf(doc);
    let lo = Infinity;
    let hi = -Infinity;
    for (const g of doc.goals) {
      lo = Math.min(lo, g.start);
      hi = Math.max(hi, g.end + 1);
    }
    for (const b of lay.bands) {
      if (b.kind !== 'big') continue;
      lo = Math.min(lo, b.start);
      hi = Math.max(hi, b.end + 1);
    }
    for (const m of doc.markers) {
      lo = Math.min(lo, m.month);
      hi = Math.max(hi, m.month + 1);
    }
    for (const it of doc.items) {
      lo = Math.min(lo, it.month - 1);
      hi = Math.max(hi, it.month + 1);
    }
    if (!Number.isFinite(lo)) return this.jumpToToday();
    const span = Math.max(3, hi - lo);
    const ppm = clamp((this.cam.width * 0.86) / span, PPM_MIN, 170);
    this.cam.flyTo({ month: (lo + hi) / 2, worldY: this.centeredY(ppm, -150 / syFor(ppm)), ppm });
    this.frame();
  }

  /** World y to centre on so that `top` sits near the top of the screen at zoom `ppm`. */
  private centeredY(ppm: number, top: number): number {
    return top - 10 + this.cam.height / 2 / syFor(ppm);
  }

  flyToGoal(id: Id) {
    let doc = this.store.doc;
    let g = this.store.indexOf(doc).goal.get(id);
    if (!g) return;
    const parent = g.parent;
    if (parent && this.store.indexOf(doc).big.get(parent)?.collapsed) {
      this.toggleCollapsed(parent);
      doc = this.store.doc;
      g = this.store.indexOf(doc).goal.get(id)!;
    }
    const band = this.store.layoutOf(doc).byId.get(g.parent ?? 'free')!;
    const span = g.end - g.start + 1;
    const widthNow = span * this.cam.ppm;
    const ppm = widthNow >= 70 && widthNow <= this.cam.width * 0.6 ? this.cam.ppm : clamp((this.cam.width * 0.3) / span, 14, 150);
    this.select({ kind: 'goal', id });
    this.cam.flyTo({ month: g.start + span / 2, worldY: band.contentTop + g.y + GOAL_H / 2, ppm });
    this.frame();
  }

  flyToBig(id: Id) {
    const band = this.store.layoutOf(this.store.doc).byId.get(id);
    if (!band) return;
    const span = band.end - band.start + 1;
    const ppm = clamp((this.cam.width * 0.72) / span, PPM_MIN, 170);
    this.select({ kind: 'big', id });
    this.cam.flyTo({ month: band.start + span / 2, worldY: this.centeredY(ppm, band.top - 60), ppm });
    this.frame();
  }

  flyToItem(id: Id) {
    const it = this.store.doc.items.find((o) => o.id === id);
    if (!it) return;
    this.select({ kind: 'item', id });
    this.cam.flyTo({ month: it.month, worldY: it.y, ppm: this.cam.ppm < 31 ? 110 : this.cam.ppm });
    this.frame();
  }

  flyToMarker(id: Id) {
    const m = this.store.doc.markers.find((o) => o.id === id);
    if (!m) return;
    this.select({ kind: 'marker', id });
    this.cam.flyTo({ month: m.month + 0.5, ppm: this.cam.ppm < 31 ? 110 : this.cam.ppm });
    this.frame();
  }
}
