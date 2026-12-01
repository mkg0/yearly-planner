import type { Doc, Goal, Id, Item } from '../model/types';
import type { Store, Index } from '../model/store';
import { BAND_GAP, BIG_MIN_H, GOAL_H, type Layout } from '../model/layout';
import { HEADER_H } from './camera';
import { MONTHS_LONG, MONTHS_SHORT, formatSpan, monthOf, nowMonthFloat, yearOf } from '../model/time';
import type { Camera } from './camera';
import { C, CELEBRATE_EMOJI, DONE, DONE_EMOJI, EMOJI_FONT, FREE_SWATCHES, FRESH, SWATCHES, font, freeSwatch, quantize, type Swatch } from './theme';
import { fitText, fitTitle, textWidth, wrapText, type Fitted } from './text';
import type { StripButton, UiState } from './ui-state';
import {
  BAR_INSIDE_TITLE_MIN,
  MARKER_FLAG_H,
  MARKER_FLAG_TOP,
  STRIP_BTN,
  STRIP_PAD,
  barRect,
  barTitleH,
  barTitleX,
  EMOJI_SIZE,
  GOAL_TITLE_MIN,
  NOTE_SIZE,
  TEXT_LINE,
  TEXT_SIZE,
  goalTitleMax,
  curveBetween,
  depCurve,
  goalParts,
  goalRect,
  headerRect,
  linkHandle,
  markerX,
  rowsBottom,
  stripFor,
  type Curve,
  type Drawn,
  type Rect,
} from './geometry';

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Where a selected note's four resize handles sit: top-left, then clockwise. */
export const noteCorners = (r: Rect): [number, number][] => [
  [r.x - 3, r.y - 3],
  [r.x + r.w + 3, r.y - 3],
  [r.x + r.w + 3, r.y + r.h + 3],
  [r.x - 3, r.y + r.h + 3],
];

/** How visible dependency arrows are at a zoom level (0 = hidden, 1 = full). */
export const depVisibility = (ppm: number) => smoothstep(4.5, 26, ppm);

/** Header labels switch from months to quarters to years as you zoom out. */
export function headerLod(ppm: number) {
  const month = smoothstep(26, 36, ppm);
  const yearUnit = 1 - smoothstep(7.5, 10.5, ppm);
  return { month, quarter: (1 - month) * (1 - yearUnit), yearUnit };
}

/** Text sizes used for names at the current zoom. */
export const goalFontSize = (sy: number) => quantize(clamp(13 * sy, 10.5, 14.5));
export const barFontSize = (sy: number) => quantize(clamp(13.5 * sy, 11, 15));

const goalFont = (size: number) => font(650, size);
const barFont = (size: number) => font(800, size);
const noteFont = (size: number) => font(700, size);
const BAR_TITLE_MIN = 6;
const NOTE_LINE = 16;
/** Arrows get their pale outline only while this many or fewer are on screen: it doubles their drawing. */
const OUTLINED_ARROWS_MAX = 60;
/** The dot grid on the open canvas aims for this spacing on screen, in pixels. */
const DOT_GAP = 20;
/** Dot spacing at the default zoom, in months and in world units (both come to about 20 px there). */
const DOT_MONTHS = 2 / 13;
const DOT_WORLD = 21.3;
const SNAP_LETTER: Record<number, string> = { 1: 'M', 3: 'Q', 12: 'Y' };

// Icons for the hover buttons, drawn in a 16×16 box.
const ICON_PATHS: Partial<Record<StripButton, string>> = {
  done: 'M3.5 8.4l3 3 6-6.6',
  notes: 'M3 4.5h10M3 8h10M3 11.5h6',
  label: 'M2.5 8.3V3.5a1 1 0 0 1 1-1h4.8l5.2 5.2a1 1 0 0 1 0 1.4l-4.4 4.4a1 1 0 0 1-1.4 0z',
  delete: 'M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.6 8.5h6.8l.6-8.5M6.6 7v3.5M9.4 7v3.5',
};
const icons = new Map<string, Path2D>();
function icon(name: StripButton): Path2D | null {
  const d = ICON_PATHS[name];
  if (!d) return null;
  let p = icons.get(name);
  if (!p) icons.set(name, (p = new Path2D(d)));
  return p;
}

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  /** Screen rectangles from the last frame, for hit-testing things sized by their text. */
  markerFlags = new Map<Id, Rect>();
  labelChips = new Map<Id, Rect>();
  itemRects = new Map<Id, Rect>();
  itemKinds = new Map<Id, Item['kind']>();

  /** Everything hit-testing needs to know about what was last drawn. */
  get drawn(): Drawn {
    return { flags: this.markerFlags, items: this.itemRects, itemKinds: this.itemKinds };
  }
  /** Milliseconds spent drawing the last frame. */
  lastFrameMs = 0;
  private dotStrip: HTMLCanvasElement | null = null;
  private dotKey = '';

  constructor(
    private canvas: HTMLCanvasElement,
    private cam: Camera,
    private store: Store,
    private ui: UiState,
  ) {
    // A plain context on purpose: an opaque (alpha: false) canvas measured
    // several times slower in Firefox when it draws without the GPU.
    this.ctx = canvas.getContext('2d')!;
  }

  /**
   * The size and line breaks a goal's name gets in an area of w × h inside a
   * box `boxH` tall. The text field used for typing asks this same question,
   * so what you see while typing is exactly what is drawn afterwards.
   */
  fitGoalTitle(text: string, w: number, h: number, boxH: number): Fitted {
    return fitTitle(this.ctx, goalFont, text, w, h, GOAL_TITLE_MIN, goalTitleMax(boxH));
  }

  /** The same for the words on a sticky note, given the note's size on screen. */
  fitNote(text: string, side: number): Fitted {
    const pad = side * 0.1;
    return fitTitle(this.ctx, noteFont, text, side - pad * 2, side - pad * 2, 5, Math.max(8, side * 0.16));
  }

  /** How wide free text is at a given size: the width of its longest line. */
  textItemWidth(text: string, size: number): number {
    let widest = 0;
    for (const line of text.split('\n')) widest = Math.max(widest, textWidth(this.ctx, noteFont(16), line));
    return widest * (size / 16);
  }

  /** The same for a big goal's title. */
  fitBarTitle(text: string, w: number, h: number): Fitted {
    return fitTitle(this.ctx, barFont, text, w, h, BAR_TITLE_MIN, barFontSize(this.cam.sy));
  }

  resize(width: number, height: number) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.canvas.width = Math.round(width * this.dpr);
    this.canvas.height = Math.round(height * this.dpr);
    this.canvas.style.width = width + 'px';
    this.canvas.style.height = height + 'px';
    this.cam.width = width;
    this.cam.height = height;
  }

  draw() {
    const t0 = performance.now();
    const { ctx, cam } = this;
    const W = cam.width;
    const H = cam.height;
    const doc = this.store.view;
    const lay = this.store.layout;
    const idx = this.store.index;
    const nowM = nowMonthFloat();

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    this.drawCanvasDots(lay);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // A whiteboard-style canvas: off-white with a grid of dots. The main row is
    // a white band under a flat header of years and months, with every other
    // month lightly shaded in place of ruled lines. Fills are opaque wherever
    // possible, which matters when the browser draws without the GPU.
    const todayX = cam.mx(nowM);
    const head = headerRect(cam, lay);
    const bottom = rowsBottom(cam, lay);
    this.drawMainRow(lay, nowM);
    this.drawBars(lay, idx);
    this.drawMarkerLines(doc, head.y + head.h, bottom);
    if (todayX > -2 && todayX < W + 2 && bottom > 0 && head.y < H) {
      ctx.fillStyle = C.today;
      ctx.fillRect(Math.round(todayX) - 1, head.y, 2, bottom - head.y);
    }
    // Arrows go over the goal cards, so one stays visible where it crosses a card.
    this.drawGoals(doc, lay, idx, nowM);
    this.drawDeps(doc, lay, idx);
    this.drawItems(doc);
    this.drawOverlays(lay, idx);
    this.drawMarkerFlags(doc, head.y + head.h);
    this.drawTodayPill(todayX, head.y);
    this.drawStrip(lay, idx);
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    this.lastFrameMs = performance.now() - t0;
  }

  /**
   * Fill a rounded rectangle using plain rectangles plus four tiny corner
   * wedges. A rounded path the size of a year card is slow to rasterise
   * without a GPU; rectangles are nearly free.
   */
  private fillRounded(x: number, y: number, w: number, h: number, radius: number, topOnly = false) {
    const { ctx } = this;
    const r = Math.round(Math.min(radius, w / 2, h / 2));
    if (r < 1) {
      ctx.fillRect(x, y, w, h);
      return;
    }
    const rb = topOnly ? 0 : r;
    ctx.fillRect(x, y + r, w, h - r - rb);
    ctx.fillRect(x + r, y, w - 2 * r, r);
    if (rb) ctx.fillRect(x + r, y + h - r, w - 2 * r, r);
    const wedge = (cx: number, cy: number, from: number) => {
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, from, from + Math.PI / 2);
      ctx.closePath();
    };
    ctx.beginPath();
    wedge(x + r, y + r, Math.PI);
    wedge(x + w - r, y + r, Math.PI * 1.5);
    if (rb) {
      wedge(x + w - r, y + h - r, 0);
      wedge(x + r, y + h - r, Math.PI / 2);
    }
    ctx.fill();
  }

  // ───────────────────────── canvas ─────────────────────────

  /**
   * The open canvas: off-white with a grid of small dots about 20 px apart.
   * The dots belong to the canvas, so they move with it; as you zoom, the grid
   * doubles or halves its spacing to stay near that size.
   *
   * One row of dots is drawn once into a thin strip, and that strip is then
   * stamped down the screen. Stamping a few dozen thin strips costs far less
   * than drawing thousands of dots, or than a repeating pattern fill, when
   * the browser draws without the GPU.
   */
  private drawCanvasDots(lay: Layout) {
    const { ctx, cam } = this;
    const dpr = this.dpr;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const near = (base: number, scale: number) => base * Math.pow(2, Math.round(Math.log2(DOT_GAP / (base * scale))));
    const w = Math.max(6, Math.round(near(DOT_MONTHS, cam.ppm) * cam.ppm * dpr));
    const h = Math.max(6, Math.round(near(DOT_WORLD, cam.sy) * cam.sy * dpr));
    const d = Math.max(2, Math.round(1.8 * dpr));

    const key = `${w}|${cw}|${d}`;
    if (key !== this.dotKey || !this.dotStrip) {
      const strip = this.dotStrip ?? document.createElement('canvas');
      strip.width = cw + w;
      strip.height = d;
      const t = strip.getContext('2d')!;
      t.fillStyle = C.bg;
      t.fillRect(0, 0, strip.width, d);
      t.fillStyle = C.dot;
      t.beginPath();
      for (let x = 0; x < strip.width; x += w) {
        t.moveTo(x + d, d / 2);
        t.arc(x + d / 2, d / 2, d / 2, 0, Math.PI * 2);
      }
      t.fill();
      this.dotStrip = strip;
      this.dotKey = key;
    }

    // Rows hidden behind the year cards are skipped.
    const main = lay.bands[0];
    const cardTop = (Math.round(cam.wy(main.top)) - HEADER_H) * dpr;
    const cardBottom = Math.round(cam.wy(main.top + main.height)) * dpr - d;

    // Work in device pixels so the strip is copied, never resampled.
    const mod = (v: number, m: number) => ((v % m) + m) % m;
    const ox = Math.round(mod(-cam.x * cam.ppm * dpr, w));
    const oy = Math.round(mod(-cam.y * cam.sy * dpr, h));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, cw, ch);
    for (let y = oy - h; y < ch; y += h) {
      if (y > cardTop && y < cardBottom) continue;
      ctx.drawImage(this.dotStrip, ox - w, y);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ───────────────────────── the main row ─────────────────────────

  /**
   * Alternating column shading between `left` and `right`: every other month,
   * or every other quarter or year once months are too narrow to tell apart.
   * It marks the columns without ruling lines between them.
   */
  private drawStripes(left: number, right: number, y: number, h: number, color: string) {
    const { ctx, cam } = this;
    const lod = headerLod(cam.ppm);
    const x0 = Math.max(left, 0);
    const x1 = Math.min(right, cam.width);
    if (x1 <= x0) return;
    const m0 = Math.floor(cam.monthAt(x0));
    const m1 = Math.ceil(cam.monthAt(x1));
    // One unit at a time, switched outright rather than cross-faded: blending
    // two sets of large translucent stripes is costly without a GPU.
    const step = lod.month >= 0.5 ? 1 : lod.yearUnit >= 0.5 ? 12 : 3;
    ctx.fillStyle = color;
    for (let u = Math.floor(m0 / step); u * step <= m1; u++) {
      if (((u % 2) + 2) % 2 === 0) continue;
      const xa = Math.max(x0, Math.round(cam.mx(u * step)));
      const xb = Math.min(x1, Math.round(cam.mx((u + 1) * step)));
      if (xb > xa) ctx.fillRect(xa, y, xb - xa, h);
    }
  }

  /**
   * The main row: a flat header band with the year (and below it the months)
   * written at the start of each period, over a white body where goals go.
   */
  private drawMainRow(lay: Layout, nowM: number) {
    const { ctx, cam } = this;
    const W = cam.width;
    const ppm = cam.ppm;
    const main = lay.bands[0];
    const laneY = Math.round(cam.wy(main.top));
    const laneH = Math.round(main.height * cam.sy);
    const top = laneY - HEADER_H;
    if (top > cam.height || laneY + laneH < 0) return;

    // body
    ctx.fillStyle = C.lane;
    ctx.fillRect(0, laneY, W, laneH);
    this.drawStripes(0, W, laneY, laneH, C.stripe);
    ctx.fillStyle = C.hair;
    ctx.fillRect(0, laneY + laneH, W, 1);

    // header band
    ctx.fillStyle = C.header;
    ctx.fillRect(0, top, W, HEADER_H);
    ctx.fillStyle = C.hair;
    ctx.fillRect(0, top, W, 1);

    const lod = headerLod(ppm);
    const m0 = Math.floor(cam.x);
    const m1 = Math.ceil(cam.x + W / ppm);
    const y0 = yearOf(m0);
    const y1 = yearOf(m1);
    const nowMonth = Math.floor(nowM);
    const TOP_Y = top + 20;
    const UNIT_Y = top + 42;
    const PAD = 8;

    // A label written at the start of its period; it stays in view while the period is on screen.
    const sticky = (label: string, f: string, xs: number, xe: number, y: number) => {
      const lw = textWidth(ctx, f, label);
      if (xe - xs < lw + PAD + 4) return;
      ctx.font = f;
      ctx.fillText(label, Math.min(Math.max(xs, 0) + PAD, xe - lw - PAD), y);
    };

    // upper line: years, or decades once years have moved to the lower line
    const upper = font(700, 14);
    ctx.fillStyle = C.headInk;
    if (lod.yearUnit < 0.99) {
      ctx.globalAlpha = 1 - lod.yearUnit;
      for (let y = y0; y <= y1; y++) sticky(String(y), upper, cam.mx(y * 12), cam.mx(y * 12 + 12), TOP_Y);
    }
    if (lod.yearUnit > 0.01) {
      ctx.globalAlpha = lod.yearUnit;
      for (let d = Math.floor(y0 / 10) * 10; d <= y1; d += 10) sticky(`${d}s`, upper, cam.mx(d * 12), cam.mx(d * 12 + 120), TOP_Y);
    }

    // lower line: months, quarters or years, each at the start of its column
    const lower = font(600, 12.5);
    const lowerNow = font(800, 12.5);
    if (lod.month > 0.01) {
      const names = ppm >= 100 ? MONTHS_LONG : MONTHS_SHORT;
      const pad = Math.min(PAD, ppm * 0.14);
      ctx.globalAlpha = lod.month;
      for (let m = m0; m <= m1; m++) {
        const isNow = m === nowMonth;
        ctx.fillStyle = isNow ? C.today : C.headMuted;
        ctx.font = isNow ? lowerNow : lower;
        ctx.fillText(names[monthOf(m)], cam.mx(m) + pad, UNIT_Y);
      }
    }
    if (lod.quarter > 0.01) {
      const nowQ = Math.floor(nowMonth / 3) * 3;
      ctx.globalAlpha = lod.quarter;
      for (let q = Math.floor(m0 / 3) * 3; q <= m1; q += 3) {
        const isNow = q === nowQ;
        ctx.fillStyle = isNow ? C.today : C.headMuted;
        ctx.font = isNow ? lowerNow : lower;
        ctx.fillText(`Q${Math.floor(monthOf(q) / 3) + 1}`, cam.mx(q) + Math.min(PAD, ppm * 0.4), UNIT_Y);
      }
    }
    if (lod.yearUnit > 0.01) {
      const nowYear = yearOf(nowMonth);
      const small = font(600, 11.5);
      const smallNow = font(800, 11.5);
      // When a year gets too narrow for its number, label every other one.
      const step = ppm * 12 < 36 ? 2 : 1;
      ctx.globalAlpha = lod.yearUnit;
      for (let y = y0; y <= y1; y++) {
        if (y % step !== 0 && y !== nowYear) continue;
        const isNow = y === nowYear;
        ctx.fillStyle = isNow ? C.today : C.headMuted;
        ctx.font = isNow ? smallNow : small;
        ctx.fillText(String(y), cam.mx(y * 12) + Math.min(PAD, ppm * 0.9), UNIT_Y);
      }
    }
    ctx.globalAlpha = 1;
  }

  // ───────────────────────── big-goal bars ─────────────────────────

  private drawBars(lay: Layout, idx: Index) {
    const { ctx, cam, ui } = this;
    const sy = cam.sy;
    const size = barFontSize(sy);
    const titleFont = barFont(size);
    const countFont = font(500, quantize(size - 1.5));

    for (const band of lay.bands) {
      if (band.kind !== 'big') continue;
      const big = idx.big.get(band.id);
      if (!big) continue;
      const r = barRect(cam, band);
      if (r.y > cam.height || r.y + r.h < 0) continue;
      const sw = SWATCHES[big.color];
      const selected = ui.selected?.kind === 'big' && ui.selected.id === big.id;
      const editing = ui.editing?.kind === 'big' && ui.editing.id === big.id;
      const dim = 1;
      const title = big.title || 'Untitled big goal';
      const offRight = r.x > cam.width;
      const offLeft = r.x + r.w < 0;

      if (!offRight && !offLeft) {
        const rad = Math.min(16, r.h / 2, r.w / 2);
        ctx.globalAlpha = dim;
        ctx.fillStyle = band.collapsed ? sw.washStrong : sw.wash;
        this.fillRounded(Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h), rad);
        // every other month shaded, in the bar's own colour (kept clear of the rounded ends)
        if (!band.collapsed) {
          this.drawStripes(cam.mx(band.start), cam.mx(band.end + 1), Math.round(r.y) + 3, Math.round(r.h) - 6, sw.stripe);
          ctx.globalAlpha = dim;
        }
        ctx.beginPath();
        ctx.roundRect(Math.round(r.x) + 0.5, Math.round(r.y) + 0.5, Math.round(r.w) - 1, Math.round(r.h) - 1, rad);
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = sw.edge;
        ctx.stroke();
        if (selected) {
          ctx.beginPath();
          ctx.roundRect(r.x - 2.5, r.y - 2.5, r.w + 5, r.h + 5, rad + 2.5);
          ctx.lineWidth = 2;
          ctx.strokeStyle = C.accent;
          ctx.stroke();
        }
      }

      const th = barTitleH(cam, band);
      const cy = r.y + th / 2;
      ctx.globalAlpha = dim;
      ctx.fillStyle = sw.ink;

      if (r.w >= BAR_INSIDE_TITLE_MIN) {
        if (offRight || offLeft) continue;
        let tx = barTitleX(r);
        // chevron
        ctx.beginPath();
        if (band.collapsed) {
          ctx.moveTo(tx + 1.5, cy - 4.5);
          ctx.lineTo(tx + 7, cy);
          ctx.lineTo(tx + 1.5, cy + 4.5);
        } else {
          ctx.moveTo(tx, cy - 2.5);
          ctx.lineTo(tx + 4.5, cy + 3);
          ctx.lineTo(tx + 9, cy - 2.5);
        }
        ctx.closePath();
        ctx.fill();
        tx += 17;
        const avail = r.x + r.w - tx - 10;
        if (avail > 20 && !editing) {
          // Like goal names, the title shrinks and wraps to fit rather than being cut off.
          const fit = fitTitle(ctx, barFont, title, avail, th - 8, BAR_TITLE_MIN, size);
          ctx.font = barFont(fit.size);
          let ty = cy - ((fit.lines.length - 1) * fit.lineH) / 2 + 0.5;
          for (const line of fit.lines) {
            ctx.fillText(line, tx, ty);
            ty += fit.lineH;
          }
          if (band.childCount > 0 && fit.lines.length === 1) {
            const used = textWidth(ctx, barFont(fit.size), fit.lines[0]);
            const count = `${band.doneCount} of ${band.childCount} done`;
            if (avail - used > textWidth(ctx, countFont, count) + 14) {
              ctx.globalAlpha = dim * 0.6;
              ctx.font = countFont;
              ctx.fillText(count, tx + used + 10, cy + 0.5);
            }
          }
        }
      } else if (r.x + r.w > -260 && !offRight && !editing) {
        // Too narrow to hold its name: write it beside the bar.
        ctx.font = titleFont;
        ctx.fillText(fitText(ctx, titleFont, title, 240), r.x + r.w + 8, cy + 0.5);
      }
    }
    ctx.globalAlpha = 1;
  }

  // ───────────────────────── dependencies ─────────────────────────

  /** Where an arrow attaches for a goal: the goal itself, or its bar if collapsed. */
  private anchor(lay: Layout, idx: Index, id: Id): { rect: Rect; band: string } | null {
    const g = idx.goal.get(id);
    if (!g) return null;
    const band = lay.byId.get(g.parent ?? 'free');
    if (!band) return null;
    if (band.collapsed) return { rect: barRect(this.cam, band), band: band.id };
    // While a drag is previewing a push, arrows point at where the goal will land.
    const landing = this.ui.pushGhosts?.get(id);
    const rect = goalRect(this.cam, lay, landing ? ({ ...g, start: landing.start, end: landing.end } as Goal) : g);
    return rect ? { rect, band: 'goal:' + id } : null;
  }

  depCurveFor(lay: Layout, idx: Index, from: Id, to: Id): Curve | null {
    const a = this.anchor(lay, idx, from);
    const b = this.anchor(lay, idx, to);
    if (!a || !b || a.band === b.band) return null;
    return depCurve(a.rect, b.rect);
  }

  /**
   * Arrows in the current colour: each a soft thick line with a dot where it
   * starts and a plump, round-cornered head. `width` is the line's thickness;
   * `pad` fattens every part by that much, for the pale outline drawn
   * underneath. All of them go down in two strokes and a fill however many
   * there are, which is what keeps hundreds of arrows cheap.
   */
  private strokeCurves(list: readonly Curve[], width = 2.6, pad = 0) {
    const { ctx } = this;
    ctx.lineWidth = width + pad;
    ctx.beginPath();
    for (const c of list) {
      ctx.moveTo(c.x0, c.y0);
      ctx.bezierCurveTo(c.c1x, c.c1y, c.c2x, c.c2y, c.x1, c.y1);
    }
    ctx.stroke();
    // Dots and heads are stroked as well as filled, so the heads' corners
    // come out round; the dot is drawn smaller by what its stroke adds.
    const edge = 2.4 + pad;
    const dot = Math.max(0.5, width * 1.25 + pad / 2 - edge / 2);
    const len = 6 + width;
    const half = 3.2 + width * 0.6;
    ctx.beginPath();
    for (const c of list) {
      if (!c.bare) {
        ctx.moveTo(c.x0 + dot, c.y0);
        ctx.arc(c.x0, c.y0, dot, 0, Math.PI * 2);
      }
      const bx = c.tx - c.ux * len;
      const by = c.ty - c.uy * len;
      ctx.moveTo(c.tx - c.ux * 1.5, c.ty - c.uy * 1.5);
      ctx.lineTo(bx - c.uy * half, by + c.ux * half);
      ctx.lineTo(bx + c.uy * half, by - c.ux * half);
      ctx.closePath();
    }
    ctx.lineWidth = edge;
    ctx.fill();
    ctx.stroke();
  }

  /** Arrows in one colour; with `outline`, each gets a pale edge so it reads on a goal card of any colour. */
  private drawArrows(list: readonly Curve[], color: string, alpha: number, width: number, outline: boolean) {
    const { ctx } = this;
    if (!list.length) return;
    ctx.globalAlpha = alpha;
    if (outline) {
      ctx.strokeStyle = C.depEdge;
      ctx.fillStyle = C.depEdge;
      this.strokeCurves(list, width, 2.4);
    }
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    this.strokeCurves(list, width);
  }

  private drawDeps(doc: Doc, lay: Layout, idx: Index) {
    const { ctx, cam, ui } = this;
    if (!doc.deps.length) return;
    const W = cam.width;
    const H = cam.height;
    // Arrows fade out when zoomed far away, where they would only be a tangle
    // of tiny squiggles.
    const base = depVisibility(cam.ppm);
    const faint = base < 0.06;
    const plain: Curve[] = [];
    const special: { c: Curve; color: string; width: number }[] = [];
    for (const d of doc.deps) {
      const selected = ui.selected?.kind === 'dep' && ui.selected.id === d.id;
      const blocked = ui.blockedBy?.has(d.id);
      if (faint && !selected && !blocked) continue;
      const c = this.depCurveFor(lay, idx, d.from, d.to);
      if (!c) continue;
      if ((c.x0 < 0 && c.tx < 0) || (c.x0 > W && c.tx > W)) continue;
      if ((c.y0 < 0 && c.ty < 0) || (c.y0 > H && c.ty > H)) continue;
      const hovered = ui.hover?.kind === 'dep' && ui.hover.id === d.id;
      if (blocked) special.push({ c, color: C.today, width: 3.4 });
      else if (selected) special.push({ c, color: C.accent, width: 3.4 });
      else if (hovered) special.push({ c, color: C.inkSoft, width: 2.6 });
      else plain.push(c);
    }
    // The ordinary ones together, then the few that stand out, on top. The
    // outline doubles the drawing, so a screen crowded with arrows goes without.
    this.drawArrows(plain, C.dep, base, 2.6, plain.length <= OUTLINED_ARROWS_MAX);
    for (const a of special) this.drawArrows([a.c], a.color, 1, a.width, true);
    ctx.globalAlpha = 1;
  }

  // ───────────────────────── goals ─────────────────────────

  private drawGoals(doc: Doc, lay: Layout, idx: Index, nowM: number) {
    const { ctx, cam, ui } = this;
    const W = cam.width;
    const H = cam.height;
    const sy = cam.sy;
    const ppm = cam.ppm;
    const size = goalFontSize(sy);
    const outFont = font(500, size);
    const chipFont = font(600, 11);
    const metaFont = font(500, 11.5);
    const noteFont = font(450, 12.5);
    const nowMonth = Math.floor(nowM);
    const selId = ui.selected?.kind === 'goal' ? ui.selected.id : null;
    const hoverId = ui.hover?.kind === 'goal' ? ui.hover.id : ui.stripTarget?.kind === 'goal' ? ui.stripTarget.id : null;
    const linkTarget = ui.link?.target ?? null;
    const editing = ui.editing?.kind === 'goal' ? ui.editing : null;
    this.labelChips.clear();

    for (const g of doc.goals) {
      const r = goalRect(cam, lay, g);
      if (!r) continue;
      if (r.y > H || r.y + r.h < 0 || r.x > W || r.x + r.w + 260 < 0) continue;

      const tag = g.tag ? idx.tag.get(g.tag) : undefined;
      const parent = g.parent ? idx.big.get(g.parent) : undefined;
      // finished goals turn pale pink; otherwise a label's colour, else the big
      // goal's. A loose goal is grey while it is first being named, then takes
      // one of the varied colours.
      const sw: Swatch = g.done ? DONE : tag ? SWATCHES[tag.color] : parent ? SWATCHES[parent.color] : g.id === ui.creating ? FRESH : freeSwatch(g.id);
      const fuzzy = g.snap > 1;
      const overdue = !g.done && g.end < nowMonth;
      const dim = 1;
      const rad = Math.min(10, r.h / 2, r.w / 2);
      const onScreen = r.x + r.w > 0;
      const active = g.id === selId || g.id === hoverId;

      if (onScreen) {
        const tiny = r.w < 9;
        ctx.globalAlpha = dim * (fuzzy ? 0.6 : 1);
        if (tiny) {
          // A sliver this small needs no rounded corners or outline.
          ctx.fillStyle = overdue ? C.today : sw.edge;
          ctx.fillRect(r.x, r.y, r.w, r.h);
        } else {
          if (r.h >= 18) {
            // a sliver of the edge colour underneath lifts the goal off the row like a sticker
            ctx.fillStyle = sw.edge;
            ctx.globalAlpha = dim * 0.5;
            ctx.beginPath();
            ctx.roundRect(r.x, r.y + 2, r.w, r.h, rad);
            ctx.fill();
            ctx.globalAlpha = dim * (fuzzy ? 0.6 : 1);
          }
          ctx.fillStyle = sw.fill;
          ctx.beginPath();
          ctx.roundRect(r.x, r.y, r.w, r.h, rad);
          ctx.fill();
        }
        ctx.globalAlpha = dim;
        if (tiny) {
          /* drawn above */
        } else if (overdue) {
          ctx.strokeStyle = C.today;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        } else if (fuzzy) {
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = sw.edge;
          ctx.lineWidth = 1.25;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.strokeStyle = sw.edge;
          // a finished goal's green outline is a touch heavier so it reads against the pink
          ctx.lineWidth = g.done ? 1.6 : 1;
          ctx.stroke();
        }

        if (g.id === selId || g.id === linkTarget || ui.multi.has(g.id)) {
          ctx.beginPath();
          ctx.roundRect(r.x - 2.5, r.y - 2.5, r.w + 5, r.h + 5, rad + 2.5);
          ctx.strokeStyle = g.id === linkTarget && ui.link?.invalid ? C.today : C.accent;
          ctx.lineWidth = 2;
          ctx.globalAlpha = 1;
          ctx.stroke();
          ctx.globalAlpha = dim;
        }
      }

      // contents
      const ink = sw.ink;
      const parts = goalParts(r);
      const editTitle = editing?.id === g.id && editing.field === 'title';
      if (parts.inside) {
        if (!onScreen) continue;
        const tick = parts.tick;
        if (tick) {
          ctx.beginPath();
          ctx.arc(tick.cx, tick.cy, tick.r, 0, Math.PI * 2);
          if (g.done) {
            ctx.font = `14px ${EMOJI_FONT}`;
            ctx.textAlign = 'center';
            ctx.fillStyle = ink;
            ctx.fillText((ui.celebrating.get(g.id) ?? 0) > performance.now() ? CELEBRATE_EMOJI : DONE_EMOJI, tick.cx, tick.cy + 1);
            ctx.textAlign = 'left';
          } else {
            ctx.strokeStyle = overdue ? C.today : ink;
            ctx.globalAlpha = dim * (overdue ? 1 : 0.4);
            ctx.lineWidth = 1.4;
            ctx.stroke();
            ctx.globalAlpha = dim;
          }
        }
        if (parts.titleW > 16 && g.title && !editTitle) {
          // The name is sized to its space: bigger when there is room, smaller
          // and on more lines when there is not, rather than cut off.
          const area = parts.titleArea;
          const fit = fitTitle(ctx, goalFont, g.title, area.w, area.h, GOAL_TITLE_MIN, goalTitleMax(r.h));
          ctx.fillStyle = ink;
          ctx.font = goalFont(fit.size);
          let ty = parts.titleCy - ((fit.lines.length - 1) * fit.lineH) / 2 + 0.5;
          for (const line of fit.lines) {
            ctx.fillText(line, area.x, ty);
            ty += fit.lineH;
          }
        }

        // Zoomed in: a line with the label and dates, then the notes.
        if (parts.metaY !== null) {
          const fade = (parts.detail - 0.5) * 2;
          const right = r.x + r.w - 8;
          let mx = parts.textX;
          const my = parts.metaY;
          if (tag || active) {
            const text = tag ? tag.name : '+ Label';
            const cw = textWidth(ctx, chipFont, text) + 14;
            if (mx + cw <= right) {
              ctx.globalAlpha = dim * fade * (tag ? 1 : 0.55);
              ctx.beginPath();
              ctx.roundRect(mx, my - 9, cw, 18, 9);
              if (tag) {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
                ctx.fill();
              } else {
                ctx.setLineDash([3, 3]);
                ctx.strokeStyle = ink;
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.setLineDash([]);
              }
              ctx.fillStyle = ink;
              ctx.font = chipFont;
              ctx.fillText(text, mx + 7, my + 0.5);
              this.labelChips.set(g.id, { x: mx, y: my - 9, w: cw, h: 18 });
              mx += cw + 8;
            }
          }
          const when = formatSpan(g.start, g.end, g.snap);
          if (mx + textWidth(ctx, metaFont, when) <= right) {
            ctx.globalAlpha = dim * fade * 0.62;
            ctx.fillStyle = ink;
            ctx.font = metaFont;
            ctx.fillText(when, mx, my + 0.5);
          }
          ctx.globalAlpha = dim;
        }
        const area = parts.notes;
        if (area && !(editing?.id === g.id && editing.field === 'notes')) {
          const maxLines = Math.floor(area.h / NOTE_LINE);
          if (g.notes && maxLines > 0) {
            const lines = wrapText(ctx, noteFont, g.notes, area.w, maxLines);
            ctx.globalAlpha = dim * 0.8;
            ctx.fillStyle = ink;
            ctx.font = noteFont;
            for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], area.x, area.y + NOTE_LINE / 2 + i * NOTE_LINE);
          } else if (active && maxLines > 0) {
            ctx.globalAlpha = dim * 0.42;
            ctx.fillStyle = ink;
            ctx.font = noteFont;
            ctx.fillText('Add notes', area.x, area.y + NOTE_LINE / 2);
          }
          ctx.globalAlpha = dim;
        }
      } else if (r.h >= 12 && g.title && !editTitle) {
        // Too small to hold its name: write it beside the goal if there is room.
        const free = lay.freeRight.get(g.id);
        const room = Math.min(240, free === undefined ? 240 : free * ppm - 12);
        if (room > 34) {
          const label = fitText(ctx, outFont, g.title, room);
          if (label) {
            // A backing in the background colour keeps arrows from striking through the name.
            const lw = textWidth(ctx, outFont, label);
            ctx.fillStyle = parent ? SWATCHES[parent.color].wash : C.lane;
            ctx.fillRect(r.x + r.w + 3, r.y + r.h / 2 - size * 0.62, lw + 6, size * 1.24);
            ctx.font = outFont;
            ctx.fillStyle = sw.ink;
            ctx.fillText(label, r.x + r.w + 6, r.y + r.h / 2 + 0.5);
          }
        }
      }
    }
    ctx.globalAlpha = 1;

    // handles on the selected / hovered goal
    if (ui.dragging || ui.link) return;
    for (const id of new Set([selId, hoverId])) {
      if (!id) continue;
      const g = idx.goal.get(id);
      const r = g && goalRect(cam, lay, g);
      if (!r) continue;
      const cy = r.y + r.h / 2;
      if (id === selId) {
        const gh = Math.min(16, r.h - 8);
        if (gh > 4) {
          ctx.fillStyle = '#FFFFFF';
          ctx.strokeStyle = C.accent;
          ctx.lineWidth = 1.5;
          for (const gx of [r.x - 2.5, r.x + r.w + 2.5]) {
            ctx.beginPath();
            ctx.roundRect(gx - 2.5, cy - gh / 2, 5, gh, 2.5);
            ctx.fill();
            ctx.stroke();
          }
        }
      }
      const h = linkHandle(r);
      const hot = ui.hover?.kind === 'goal' && ui.hover.id === id && ui.hover.part === 'link';
      ctx.beginPath();
      ctx.arc(h.x, h.y, hot ? 7 : 5.5, 0, Math.PI * 2);
      ctx.fillStyle = hot ? C.accent : '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = C.accent;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.strokeStyle = hot ? '#FFFFFF' : C.accent;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(h.x - 2.6, h.y);
      ctx.lineTo(h.x + 2.6, h.y);
      ctx.moveTo(h.x + 0.6, h.y - 2.2);
      ctx.lineTo(h.x + 2.8, h.y);
      ctx.lineTo(h.x + 0.6, h.y + 2.2);
      ctx.stroke();
    }
  }

  // ───────────────────────── notes, text and emoji ─────────────────────────

  /**
   * Things placed freely on the canvas. Each is anchored at its centre and
   * scales with the vertical zoom, so it keeps its shape however far the
   * timeline is stretched or squeezed sideways.
   */
  private drawItems(doc: Doc) {
    const { ctx, cam, ui } = this;
    this.itemRects.clear();
    this.itemKinds.clear();
    if (!doc.items.length) return;
    const s = cam.sy;
    const selId = ui.selected?.kind === 'item' ? ui.selected.id : null;
    const editId = ui.editing?.kind === 'item' ? ui.editing.id : null;

    for (const it of doc.items) {
      const cx = cam.mx(it.month);
      const cy = cam.wy(it.y);
      let rect: Rect;
      if (it.kind === 'note') {
        const side = (it.size || NOTE_SIZE) * s;
        rect = { x: cx - side / 2, y: cy - side / 2, w: side, h: side };
      } else if (it.kind === 'emoji') {
        const side = EMOJI_SIZE * s * 1.25;
        rect = { x: cx - side / 2, y: cy - side / 2, w: side, h: side };
      } else {
        // one line per line break typed, centred on the anchor
        const size = TEXT_SIZE * s;
        const w = Math.max(24, this.textItemWidth(it.text || 'Text', size));
        const h = Math.max(1, it.text.split('\n').length) * size * TEXT_LINE;
        rect = { x: cx - w / 2, y: cy - h / 2, w, h };
      }
      this.itemRects.set(it.id, rect);
      this.itemKinds.set(it.id, it.kind);
      if (rect.x > cam.width || rect.x + rect.w < 0 || rect.y > cam.height || rect.y + rect.h < 0) continue;

      if (it.kind === 'note') {
        const sw = FREE_SWATCHES[it.color % FREE_SWATCHES.length];
        const rad = Math.max(2, 7 * s);
        // a soft drop, then the paper
        ctx.fillStyle = 'rgba(40, 30, 80, 0.10)';
        ctx.beginPath();
        ctx.roundRect(rect.x + 1, rect.y + 3 * s + 1, rect.w - 2, rect.h, rad);
        ctx.fill();
        ctx.fillStyle = sw.fill;
        ctx.beginPath();
        ctx.roundRect(rect.x, rect.y, rect.w, rect.h, rad);
        ctx.fill();
        if (it.text && it.id !== editId) {
          const fit = this.fitNote(it.text, rect.w);
          ctx.fillStyle = sw.ink;
          ctx.font = noteFont(fit.size);
          ctx.textAlign = 'center';
          let ty = cy - ((fit.lines.length - 1) * fit.lineH) / 2 + 0.5;
          for (const line of fit.lines) {
            ctx.fillText(line, cx, ty);
            ty += fit.lineH;
          }
          ctx.textAlign = 'left';
        }
      } else if (it.kind === 'emoji') {
        ctx.font = `${quantize(EMOJI_SIZE * s)}px ${EMOJI_FONT}`;
        ctx.textAlign = 'center';
        ctx.fillStyle = C.ink;
        ctx.fillText(it.text, cx, cy + EMOJI_SIZE * s * 0.06);
        ctx.textAlign = 'left';
      } else if (it.text && it.id !== editId) {
        const size = TEXT_SIZE * s;
        const lineH = size * TEXT_LINE;
        const lines = it.text.split('\n');
        ctx.font = noteFont(size);
        ctx.fillStyle = C.ink;
        ctx.textAlign = 'center';
        for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], cx, rect.y + lineH * (i + 0.5) + 0.5);
        ctx.textAlign = 'left';
      }

      if (it.id === selId) {
        ctx.beginPath();
        ctx.roundRect(rect.x - 3, rect.y - 3, rect.w + 6, rect.h + 6, it.kind === 'note' ? 7 * s + 3 : 8);
        ctx.strokeStyle = C.accent;
        ctx.lineWidth = 2;
        ctx.stroke();
        // a selected note has a handle at each corner for resizing it
        if (it.kind === 'note' && !ui.dragging && it.id !== editId) {
          ctx.fillStyle = '#FFFFFF';
          ctx.lineWidth = 1.5;
          for (const [hx, hy] of noteCorners(rect)) {
            ctx.beginPath();
            ctx.roundRect(hx - 4.5, hy - 4.5, 9, 9, 2.5);
            ctx.fill();
            ctx.stroke();
          }
        }
      }
    }
  }

  // ───────────────────────── hover buttons ─────────────────────────

  private drawStrip(lay: Layout, idx: Index) {
    const { ctx, cam, ui } = this;
    if (ui.dragging || ui.link || ui.stripHidden) return;
    const target = ui.stripTarget;
    const found = stripFor(cam, lay, idx.goal, this.drawn, target);
    if (!found || !target) return;
    const s = found.strip;

    // a soft drop line, then the pill
    ctx.fillStyle = 'rgba(30, 34, 43, 0.10)';
    ctx.beginPath();
    ctx.roundRect(s.x, s.y + 1.5, s.w, s.h, 9);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(s.x, s.y, s.w, s.h, 9);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = C.hair;
    ctx.lineWidth = 1;
    ctx.stroke();

    const goal = target.kind === 'goal' ? idx.goal.get(target.id) : undefined;
    const tag = goal?.tag ? idx.tag.get(goal.tag) : undefined;
    const big = target.kind === 'big' ? idx.big.get(target.id) : undefined;
    const note = target.kind === 'item' ? this.store.view.items.find((o) => o.id === target.id) : undefined;

    s.buttons.forEach((name, i) => {
      const bx = s.x + STRIP_PAD + i * STRIP_BTN;
      const by = s.y + STRIP_PAD;
      const hot = ui.stripHot === name;
      const on = name === 'done' && !!goal?.done;
      if (hot || on) {
        ctx.beginPath();
        ctx.roundRect(bx + 1, by + 1, STRIP_BTN - 2, STRIP_BTN - 2, 6);
        ctx.fillStyle = name === 'delete' ? 'rgba(229, 72, 77, 0.13)' : on && !hot ? DONE.fill : '#F1EFFF';
        ctx.fill();
      }
      const color = name === 'delete' && hot ? C.danger : on ? C.accent : hot ? C.ink : C.inkSoft;
      const cx = bx + STRIP_BTN / 2;
      const cy = by + STRIP_BTN / 2;

      if (name === 'snap') {
        ctx.fillStyle = color;
        ctx.font = font(700, 12);
        ctx.textAlign = 'center';
        ctx.fillText(SNAP_LETTER[goal?.snap ?? 1], cx, cy + 0.5);
        ctx.textAlign = 'left';
        return;
      }
      const dot = name === 'color' ? (big ? SWATCHES[big.color] : note ? FREE_SWATCHES[note.color] : null) : name === 'label' && tag ? SWATCHES[tag.color] : null;
      if (dot) {
        ctx.beginPath();
        ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = dot.fill;
        ctx.fill();
        ctx.strokeStyle = dot.edge;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        return;
      }
      if (on) {
        ctx.font = `14px ${EMOJI_FONT}`;
        ctx.textAlign = 'center';
        ctx.fillStyle = C.ink;
        ctx.fillText(DONE_EMOJI, cx, cy + 1);
        ctx.textAlign = 'left';
        return;
      }
      const path = icon(name);
      if (!path) return;
      ctx.save();
      ctx.translate(bx + (STRIP_BTN - 16) / 2, by + (STRIP_BTN - 16) / 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.stroke(path);
      if (name === 'label') {
        ctx.beginPath();
        ctx.arc(5.6, 5.6, 1.1, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }
      ctx.restore();
    });
  }

  // ───────────────────────── previews and hints ─────────────────────────

  private drawOverlays(lay: Layout, idx: Index) {
    const { ctx, cam, ui } = this;
    const sy = cam.sy;

    // the outline of a goal being stretched across months
    const ghost = ui.ghost;
    const band = ghost ? lay.byId.get(ghost.band) : null;
    if (ghost && band) {
      const x = cam.mx(ghost.start) + 3;
      const w = Math.max((ghost.end + 1 - ghost.start) * cam.ppm - 6, 8);
      const y = cam.wy(band.contentTop + ghost.y);
      const h = GOAL_H * sy;
      const months = ghost.end - ghost.start + 1;
      const whole = months % 12 === 0 && ghost.start % 12 === 0;
      const label = ghost.stretching ? formatSpan(ghost.start, ghost.end, whole ? 12 : 1) : 'Goal';
      const rad = Math.min(8, h / 2, w / 2);
      const tint = ghost.stretching ? C.accent : C.inkSoft;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, rad);
      ctx.fillStyle = ghost.stretching ? C.accentSoft : 'rgba(255, 255, 255, 0.7)';
      ctx.fill();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = ghost.stretching ? C.accent : C.muted;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.setLineDash([]);
      // plus sign, with a word if there is room
      const f = font(550, 12);
      const wide = w > textWidth(ctx, f, label) + 40;
      const cy = y + Math.min(h, 44) / 2;
      const px = wide ? x + 16 : x + w / 2;
      if (w >= 14) {
        ctx.strokeStyle = tint;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px - 4, cy);
        ctx.lineTo(px + 4, cy);
        ctx.moveTo(px, cy - 4);
        ctx.lineTo(px, cy + 4);
        ctx.stroke();
      }
      if (wide) {
        ctx.fillStyle = tint;
        ctx.font = f;
        ctx.fillText(label, px + 10, cy + 0.5);
      }
    }

    // a big goal being drawn with the tool: shown where it will sit, under the last row
    if (ui.bigGhost) {
      const b = ui.bigGhost;
      const x = cam.mx(b.start) - 6;
      const w = Math.max((b.end + 1 - b.start) * cam.ppm + 12, 12);
      const y = cam.wy(lay.rowsBottom + BAND_GAP);
      const h = BIG_MIN_H * sy;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, Math.min(16, h / 2, w / 2));
      ctx.fillStyle = C.accentSoft;
      ctx.fill();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = C.accent;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
      const months = b.end - b.start + 1;
      const label = formatSpan(b.start, b.end, months % 12 === 0 && b.start % 12 === 0 ? 12 : 1);
      const f = font(800, 13);
      if (w > textWidth(ctx, f, label) + 28) {
        ctx.fillStyle = C.accent;
        ctx.font = f;
        ctx.fillText(label, Math.max(x, 0) + 14, y + 20);
      }
    }

    // the selection box
    if (ui.marquee) {
      const q = ui.marquee;
      ctx.fillStyle = C.accentSoft;
      ctx.fillRect(q.x, q.y, q.w, q.h);
      ctx.strokeStyle = C.accent;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(q.x) + 0.5, Math.round(q.y) + 0.5, Math.round(q.w), Math.round(q.h));
    }

    // where dependents will land
    if (ui.pushGhosts?.size) {
      ctx.lineWidth = 1.5;
      for (const [id, span] of ui.pushGhosts) {
        const g = idx.goal.get(id);
        if (!g) continue;
        const from = goalRect(cam, lay, g);
        const to = goalRect(cam, lay, { ...g, start: span.start, end: span.end } as Goal);
        if (!from || !to) continue;
        const rad = Math.min(8, to.h / 2, to.w / 2);
        ctx.beginPath();
        ctx.roundRect(to.x, to.y, to.w, to.h, rad);
        ctx.fillStyle = C.accentSoft;
        ctx.fill();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = C.accent;
        ctx.stroke();
        ctx.setLineDash([]);
        // a short arrow from the current spot to the landing spot
        const y = from.y + from.h / 2;
        const x0 = from.x + from.w + 3;
        const x1 = to.x - 3;
        if (x1 - x0 > 10) {
          ctx.globalAlpha = 0.7;
          ctx.beginPath();
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
          ctx.moveTo(x1 - 5, y - 3.5);
          ctx.lineTo(x1, y);
          ctx.lineTo(x1 - 5, y + 3.5);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    }

    // a dependency being drawn
    if (ui.link) {
      const g = idx.goal.get(ui.link.from);
      const a = g && goalRect(cam, lay, g);
      if (a) {
        let bx = ui.link.x;
        let by = ui.link.y;
        const tg = ui.link.target ? idx.goal.get(ui.link.target) : undefined;
        const tr = tg && goalRect(cam, lay, tg);
        if (tr && !ui.link.invalid) {
          bx = tr.x;
          by = tr.y + tr.h / 2;
        }
        const color = ui.link.invalid ? C.today : C.accent;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        if (ui.link.invalid) ctx.setLineDash([5, 4]);
        this.strokeCurves([curveBetween(a.x + a.w, a.y + a.h / 2, bx, by)], 3);
        ctx.setLineDash([]);
      }
    }
  }

  // ───────────────────────── markers ─────────────────────────

  private drawMarkerLines(doc: Doc, top: number, bottom: number) {
    const { ctx, cam } = this;
    if (!doc.markers.length || bottom <= 0 || top >= cam.height) return;
    ctx.strokeStyle = C.marker;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    for (const m of doc.markers) {
      const x = Math.round(markerX(cam, m)) + 0.5;
      if (x < -1 || x > cam.width + 1) continue;
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  /** Marker flags hang from the bottom edge of the header, at the top of the main row. */
  private drawMarkerFlags(doc: Doc, top: number) {
    const { ctx, cam, ui } = this;
    this.markerFlags.clear();
    const f = font(600, 11);
    const y = top + MARKER_FLAG_TOP;
    if (y > cam.height || y + MARKER_FLAG_H < 0) return;
    for (const m of doc.markers) {
      const x = Math.round(markerX(cam, m));
      const editing = ui.editing?.kind === 'marker' && ui.editing.id === m.id;
      const label = fitText(ctx, f, m.title || 'Marker', 180);
      // While its name is being typed the flag makes room for the text field.
      const w = editing ? Math.max(140, textWidth(ctx, f, m.title) + 28) : textWidth(ctx, f, label) + 16;
      if (x + w < 0 || x > cam.width) continue;
      const selected = ui.selected?.kind === 'marker' && ui.selected.id === m.id;
      this.markerFlags.set(m.id, { x, y, w, h: MARKER_FLAG_H });
      ctx.beginPath();
      ctx.roundRect(x, y, w, MARKER_FLAG_H, [0, 6, 6, 6]);
      ctx.fillStyle = selected ? C.accent : C.marker;
      ctx.fill();
      if (!editing) {
        ctx.fillStyle = '#FFFFFF';
        ctx.font = f;
        ctx.fillText(label, x + 8, y + MARKER_FLAG_H / 2 + 0.5);
      }
    }
  }

  // ───────────────────────── header ─────────────────────────

  /** "Today", a small tab sitting on the top edge of the year cards. */
  private drawTodayPill(x: number, y: number) {
    const { ctx, cam } = this;
    if (x < -30 || x > cam.width + 30 || y < -12 || y > cam.height + 12) return;
    const f = font(900, 10.5);
    const w = textWidth(ctx, f, 'Today') + 16;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - 11, w, 20, 10);
    ctx.fillStyle = C.today;
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = f;
    ctx.textAlign = 'center';
    ctx.fillText('Today', x, y - 0.5);
    ctx.textAlign = 'left';
  }
}
