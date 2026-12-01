import type { Goal, Id, Item, Marker } from '../model/types';
import { BIG_TITLE_H, GOAL_H, type Band, type Layout } from '../model/layout';
import { HEADER_H, type Camera } from './camera';
import type { Selection, StripButton } from './ui-state';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const MARKER_FLAG_H = 20;
export const MARKER_FLAG_TOP = 8;

/**
 * The band of years and months. It is part of the canvas: it sits on top of
 * the main row and moves with it.
 */
export function headerRect(cam: Camera, lay: Layout): Rect {
  const bottom = Math.round(cam.wy(lay.bands[0].top));
  return { x: 0, y: bottom - HEADER_H, w: cam.width, h: HEADER_H };
}

/** Screen y where the rows end (the bottom of the last one). */
export function rowsBottom(cam: Camera, lay: Layout): number {
  return Math.round(cam.wy(lay.rowsBottom));
}

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Screen rectangle of a goal, or null if it is hidden inside a collapsed bar. */
export function goalRect(cam: Camera, lay: Layout, g: Goal): Rect | null {
  const band = lay.byId.get(g.parent ?? 'free');
  if (!band || band.collapsed) return null;
  const inset = Math.min(3, cam.ppm * 0.08);
  const x = cam.mx(g.start) + inset;
  const w = Math.max((g.end + 1 - g.start) * cam.ppm - inset * 2, 4);
  return { x, y: cam.wy(band.contentTop + g.y), w, h: GOAL_H * cam.sy };
}

/** Screen rectangle of a big goal's enclosing bar. */
export function barRect(cam: Camera, band: Band): Rect {
  const pad = Math.min(7, cam.ppm * 0.12);
  const x = cam.mx(band.start) - pad;
  const w = Math.max((band.end + 1 - band.start) * cam.ppm + pad * 2, 10);
  return { x, y: cam.wy(band.top), w, h: band.height * cam.sy };
}

/** Height on screen of the title strip at the top of a bar. */
export function barTitleH(cam: Camera, band: Band): number {
  return (band.collapsed ? band.height : BIG_TITLE_H) * cam.sy;
}

/** Bars narrower than this show their title outside, to the right. */
export const BAR_INSIDE_TITLE_MIN = 96;

/** Left edge of the bar's title content; it sticks to the screen edge while the bar is in view. */
export function barTitleX(r: Rect): number {
  return Math.min(Math.max(r.x, 0) + 12, Math.max(r.x + 12, r.x + r.w - 60));
}

export const GOAL_INSIDE_TEXT_MIN = 46;

/** The largest a goal's name is drawn in a box of height `h`; it shrinks from here to fit. */
export const goalTitleMax = (h: number) => Math.min(17, Math.max(11, h * 0.46));
/** Below this a name is unreadable anyway; only then is it cut short. */
export const GOAL_TITLE_MIN = 4.5;

/**
 * Where the pieces of a goal sit on screen. A goal shows more as it gets
 * bigger: just its name at first, then a line with its label and dates, then
 * its notes.
 */
export interface GoalParts {
  /** The name fits inside the box (otherwise it is written beside it). */
  inside: boolean;
  /** 0 = name only, centred. 1 = name on top with details below. */
  detail: number;
  /** Left edge of the contents; sticks to the screen edge for long bars. */
  textX: number;
  tick: { cx: number; cy: number; r: number } | null;
  titleX: number;
  titleCy: number;
  titleW: number;
  /** The space the name may fill. Its text is sized to fit this. */
  titleArea: Rect;
  /** Centre line of the label + dates row, when shown. */
  metaY: number | null;
  /** Area for notes, when the box is tall enough. */
  notes: Rect | null;
}

export function goalParts(r: Rect): GoalParts {
  const inside = r.w >= GOAL_INSIDE_TEXT_MIN && r.h >= 15;
  const textX = Math.min(Math.max(r.x, 0), r.x + r.w - 44) + 9;
  const right = r.x + r.w - 8;
  const detail = inside ? smoothstep(42, 56, r.h) : 0;
  // The name gets the whole box while it is the only thing shown, and a band
  // at the top once the label, dates and notes appear beneath it.
  const areaTop = r.y + 3 + 3 * detail;
  const areaBottom = r.y + r.h - 3 + (32 - r.h) * detail;
  const titleCy = (areaTop + areaBottom) / 2;
  const tick = inside && r.h >= 24 && r.w >= 84 ? { cx: textX + 7, cy: titleCy, r: 6.5 } : null;
  const titleX = textX + (tick ? 20 : 0);
  return {
    inside,
    detail,
    textX,
    tick,
    titleX,
    titleCy,
    titleW: right - titleX,
    titleArea: { x: titleX, y: areaTop, w: right - titleX, h: areaBottom - areaTop },
    metaY: detail > 0.5 ? r.y + 42 : null,
    notes: inside && r.h >= 80 ? { x: textX, y: r.y + 56, w: right - textX, h: r.h - 56 - 7 } : null,
  };
}

/** The little handle a dependency is dragged from. */
export function linkHandle(r: Rect): { x: number; y: number } {
  return { x: r.x + r.w + 15, y: r.y + r.h / 2 };
}

// ───────────────────────── hover buttons ─────────────────────────

export const STRIP_BTN = 26;
export const STRIP_PAD = 3;

export interface Strip extends Rect {
  buttons: StripButton[];
}

function placeStrip(cam: Camera, anchor: Rect, buttons: StripButton[]): Strip {
  const w = buttons.length * STRIP_BTN + STRIP_PAD * 2;
  const h = STRIP_BTN + STRIP_PAD * 2;
  const left = Math.max(anchor.x, 0);
  const right = Math.min(anchor.x + anchor.w, cam.width);
  let x = right - left >= w ? right - w : left;
  x = Math.min(Math.max(6, x), cam.width - w - 6);
  let y = anchor.y - h - 5;
  if (y < 4) y = anchor.y + anchor.h + 5;
  return { x, y, w, h, buttons };
}

/** The buttons shown beside `sel`, and the rectangle they belong to. */
/** Screen rectangles of things whose size depends on their text, as drawn in the last frame. */
export interface Drawn {
  flags: Map<Id, Rect>;
  items: Map<Id, Rect>;
  itemKinds: Map<Id, Item['kind']>;
}

/** Sizes of canvas items in world units; on screen they scale with the vertical zoom. */
export const NOTE_SIZE = 150;
export const NOTE_MIN = 70;
export const NOTE_MAX = 800;
/** A line of free text is this much taller than its letters. */
export const TEXT_LINE = 1.25;
export const EMOJI_SIZE = 46;
export const TEXT_SIZE = 18;

export function stripFor(
  cam: Camera,
  lay: Layout,
  goals: Map<Id, Goal>,
  drawn: Drawn,
  sel: Selection | null,
): { strip: Strip; anchor: Rect } | null {
  if (!sel) return null;
  const flags = drawn.flags;
  if (sel.kind === 'item') {
    const r = drawn.items.get(sel.id);
    if (!r) return null;
    const buttons: StripButton[] = drawn.itemKinds.get(sel.id) === 'note' ? ['color', 'delete'] : ['delete'];
    return { strip: placeStrip(cam, r, buttons), anchor: r };
  }
  if (sel.kind === 'goal') {
    const g = goals.get(sel.id);
    const r = g && goalRect(cam, lay, g);
    if (!r) return null;
    const buttons: StripButton[] = ['done', 'label', 'snap'];
    // Notes are edited on the goal itself once it is big enough to show them.
    if (!goalParts(r).notes) buttons.push('notes');
    buttons.push('delete');
    return { strip: placeStrip(cam, r, buttons), anchor: r };
  }
  if (sel.kind === 'big') {
    const band = lay.byId.get(sel.id);
    if (!band) return null;
    const r = barRect(cam, band);
    const anchor = { x: r.x, y: r.y, w: r.w, h: barTitleH(cam, band) };
    return { strip: placeStrip(cam, anchor, ['color', 'delete']), anchor };
  }
  if (sel.kind === 'marker') {
    const flag = flags.get(sel.id);
    if (!flag) return null;
    const h = STRIP_BTN + STRIP_PAD * 2;
    const strip: Strip = { x: flag.x + flag.w + 4, y: flag.y + flag.h / 2 - h / 2, w: STRIP_BTN + STRIP_PAD * 2, h, buttons: ['delete'] };
    return { strip, anchor: flag };
  }
  return null;
}

/** Which button of a strip is at (x, y), if any. */
export function stripButtonAt(s: Strip, x: number, y: number): StripButton | null {
  if (y < s.y || y > s.y + s.h) return null;
  const i = Math.floor((x - s.x - STRIP_PAD) / STRIP_BTN);
  return i >= 0 && i < s.buttons.length && x >= s.x + STRIP_PAD ? s.buttons[i] : null;
}

/** True over the strip or the small gap between it and what it belongs to. */
export function inStripZone(s: Strip, anchor: Rect, x: number, y: number): boolean {
  const sideBySide = s.y < anchor.y + anchor.h && s.y + s.h > anchor.y;
  if (sideBySide) {
    return y >= s.y && y <= s.y + s.h && x >= Math.min(s.x, anchor.x + anchor.w) && x <= s.x + s.w;
  }
  if (x < s.x || x > s.x + s.w) return false;
  return s.y < anchor.y ? y >= s.y && y <= anchor.y : y >= anchor.y + anchor.h && y <= s.y + s.h;
}

// ───────────────────────── dependency arrows ─────────────────────────

export interface Curve {
  x0: number;
  y0: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  /** Where the line stops, just short of the arrow tip. */
  x1: number;
  y1: number;
  /** Arrow tip and the direction it points. */
  tx: number;
  ty: number;
  ux: number;
  uy: number;
  /** A short arrow between neighbours: drawn without the dot at its start. */
  bare?: boolean;
}

const HEAD = 8;
/** Below this gap between two goals, the arrow is a short straight one instead of a curve. */
const NEAR = 24;

/**
 * A straight arrow from (px, py) to (qx, qy). With too little room for a
 * line, it is just the arrow head, sitting in the middle of the gap.
 */
function straight(px: number, py: number, qx: number, qy: number, ux: number, uy: number): Curve {
  const len = Math.hypot(qx - px, qy - py);
  if (len < HEAD + 6) {
    const tx = (px + qx) / 2 + ux * 5;
    const ty = (py + qy) / 2 + uy * 5;
    const bx = tx - ux * HEAD;
    const by = ty - uy * HEAD;
    return { x0: bx, y0: by, c1x: bx, c1y: by, c2x: bx, c2y: by, x1: bx, y1: by, tx, ty, ux, uy, bare: true };
  }
  const x1 = qx - ux * HEAD;
  const y1 = qy - uy * HEAD;
  return { x0: px, y0: py, c1x: px + (x1 - px) / 3, c1y: py + (y1 - py) / 3, c2x: px + ((x1 - px) * 2) / 3, c2y: py + ((y1 - py) * 2) / 3, x1, y1, tx: qx, ty: qy, ux, uy, bare: len < 30 };
}

/** Dependency arrow from `a` to `b`. */
export function depCurve(a: Rect, b: Rect): Curve {
  // When `b` starts in the month `a` ends in, the two sit above one another:
  // a short vertical arrow reads better than a loop around the side.
  const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const below = b.y - (a.y + a.h);
  const above = a.y - (b.y + b.h);
  if (overlap >= 6 && (below >= 6 || above >= 6)) {
    const cx = Math.max(a.x, b.x) + overlap / 2;
    const uy = below >= 6 ? 1 : -1;
    const y0 = uy > 0 ? a.y + a.h : a.y;
    const ty = uy > 0 ? b.y : b.y + b.h;
    const d = Math.abs(ty - y0) * 0.4;
    return { x0: cx, y0, c1x: cx, c1y: y0 + uy * d, c2x: cx, c2y: ty - uy * d, x1: cx, y1: ty - uy * HEAD, tx: cx, ty, ux: 0, uy };
  }
  // `b` begins right where `a` ends: the two are neighbours, and a curve
  // squeezed into the gap comes out as a wiggle. A short straight arrow
  // from one to the other says the same thing more simply.
  const gap = b.x - (a.x + a.w);
  if (gap >= -6 && gap < NEAR) {
    const shared = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (shared >= Math.min(a.h, b.h) * 0.4) {
      // side by side: straight across, level with the part they share
      const cy = Math.max(a.y, b.y) + shared / 2;
      return straight(a.x + a.w, cy, b.x, cy, 1, 0);
    }
    // `b` is in another row: from the end of `a`'s near edge to the start of `b`'s
    const down = b.y > a.y;
    const px = a.x + a.w - Math.min(12, a.w / 2);
    const qx = b.x + Math.min(12, b.w / 2);
    const py = down ? a.y + a.h : a.y;
    const qy = down ? b.y : b.y + b.h;
    if (Math.abs(qy - py) < HEAD + 6 || (qy - py > 0) !== down) {
      // the rows touch (or overlap): only a head fits, at the corner where the two meet
      const mx = a.x + a.w + gap / 2;
      const my = (py + qy) / 2;
      const r = Math.SQRT1_2;
      return straight(mx, my, mx, my, r, down ? r : -r);
    }
    const len = Math.hypot(qx - px, qy - py);
    return straight(px, py, qx, qy, (qx - px) / len, (qy - py) / len);
  }
  return curveBetween(a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2);
}

/** Arrow leaving (ax, ay) to the right and arriving at (bx, by) from the left. */
export function curveBetween(ax: number, ay: number, bx: number, by: number): Curve {
  const gap = bx - ax;
  // Far apart: a relaxed curve. Close or overlapping: a compact S that still
  // leaves and arrives horizontally, sized to the vertical distance.
  const reach = Math.min(34, 10 + Math.abs(by - ay) * 0.5);
  const k = gap >= 2 * reach ? Math.min(gap * 0.5, 160) : Math.min(110, reach + Math.max(0, -gap) * 0.3);
  return { x0: ax, y0: ay, c1x: ax + k, c1y: ay, c2x: bx - k, c2y: by, x1: bx - HEAD, y1: by, tx: bx, ty: by, ux: 1, uy: 0 };
}

export function curvePoint(c: Curve, t: number): { x: number; y: number } {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return { x: w0 * c.x0 + w1 * c.c1x + w2 * c.c2x + w3 * c.x1, y: w0 * c.y0 + w1 * c.c1y + w2 * c.c2y + w3 * c.y1 };
}

export function markerX(cam: Camera, m: Marker | number): number {
  const month = typeof m === 'number' ? m : m.month;
  return cam.mx(month + 0.5);
}

export const inRect = (r: Rect, x: number, y: number, pad = 0) =>
  x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
