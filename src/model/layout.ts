import type { Doc, Goal, Id } from './types';

// Vertical sizes are in world units; the camera scales them to pixels.
export const GOAL_H = 34;
export const Y_SNAP = 4;
/** Room at the top of the main row, where marker flags hang. */
export const FREE_TOP_PAD = 36;
export const FREE_MIN_H = 250;
export const BAND_GAP = 22;
export const BIG_TITLE_H = 36;
export const BIG_MIN_H = 132;
export const BIG_COLLAPSED_H = 40;
/** Empty space kept under the lowest goal so there is always room to add a row. */
export const BAND_ROOM = 60;

export type BandId = Id | 'free';

export interface Band {
  id: BandId;
  kind: 'free' | 'big';
  top: number;
  height: number;
  /** World y where a child's y = 0 sits. */
  contentTop: number;
  /** Month extents of the enclosing bar (big goals only). */
  start: number;
  end: number;
  collapsed: boolean;
  childCount: number;
  doneCount: number;
}

export interface Layout {
  bands: Band[];
  byId: Map<BandId, Band>;
  /** World y where the rows end (the bottom of the last one). */
  rowsBottom: number;
  /** Months of empty space to the right of each goal, for outside labels. */
  freeRight: Map<Id, number>;
}

const LABEL_SCAN = 48;

export function computeLayout(doc: Doc): Layout {
  const kids = new Map<BandId, Goal[]>();
  kids.set('free', []);
  for (const b of doc.bigGoals) kids.set(b.id, []);
  for (const g of doc.goals) {
    const list = kids.get(g.parent ?? 'free') ?? kids.get('free')!;
    list.push(g);
  }

  const bands: Band[] = [];
  const byId = new Map<BandId, Band>();
  const freeRight = new Map<Id, number>();

  const bottomOf = (list: Goal[]) => {
    let max = 0;
    for (const g of list) if (g.y + GOAL_H > max) max = g.y + GOAL_H;
    return max;
  };

  let y = 0;
  const freeKids = kids.get('free')!;
  const free: Band = {
    id: 'free',
    kind: 'free',
    top: 0,
    height: Math.max(FREE_MIN_H, FREE_TOP_PAD + bottomOf(freeKids) + BAND_ROOM),
    contentTop: FREE_TOP_PAD,
    start: 0,
    end: 0,
    collapsed: false,
    childCount: freeKids.length,
    doneCount: 0,
  };
  bands.push(free);
  byId.set('free', free);
  y = free.height + BAND_GAP;

  for (const b of doc.bigGoals) {
    const list = kids.get(b.id)!;
    let start = b.start;
    let end = b.end;
    let done = 0;
    if (list.length) {
      start = Infinity;
      end = -Infinity;
      for (const g of list) {
        if (g.start < start) start = g.start;
        if (g.end > end) end = g.end;
        if (g.done) done++;
      }
    }
    const band: Band = {
      id: b.id,
      kind: 'big',
      top: y,
      height: b.collapsed ? BIG_COLLAPSED_H : Math.max(BIG_MIN_H, BIG_TITLE_H + bottomOf(list) + BAND_ROOM),
      contentTop: y + BIG_TITLE_H,
      start,
      end,
      collapsed: b.collapsed,
      childCount: list.length,
      doneCount: done,
    };
    bands.push(band);
    byId.set(b.id, band);
    y += band.height + BAND_GAP;
  }

  // Free space to the right of each goal, among goals on overlapping rows.
  for (const list of kids.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.start - b.start);
    for (let i = 0; i < sorted.length; i++) {
      const g = sorted[i];
      const limit = Math.min(sorted.length, i + 1 + LABEL_SCAN);
      for (let j = i + 1; j < limit; j++) {
        const o = sorted[j];
        if (o.start > g.end && Math.abs(o.y - g.y) < GOAL_H) {
          freeRight.set(g.id, o.start - (g.end + 1));
          break;
        }
      }
    }
  }

  return { bands, byId, rowsBottom: y - BAND_GAP, freeRight };
}

/** The row a world-y falls in, or null for the open canvas around the rows. */
export function bandAtWorldY(lay: Layout, wy: number): Band | null {
  for (const band of lay.bands) {
    if (wy >= band.top && wy < band.top + band.height) return band;
  }
  return null;
}

export const snapY = (y: number) => Math.max(0, Math.round(y / Y_SNAP) * Y_SNAP);

/**
 * Where a goal being dragged up or down should sit. Goals may overlap, but as
 * its edge comes within `reach` of the top or bottom edge of another goal in
 * the same months, it sticks there, so the two sit flush against each other.
 * Away from any such edge it follows the usual grid.
 */
export function stickY(y: number, start: number, end: number, others: Iterable<Goal>, reach: number): number {
  let best = snapY(y);
  let bestGap = reach;
  for (const o of others) {
    if (o.start > end || o.end < start) continue;
    for (const at of [o.y - GOAL_H, o.y + GOAL_H]) {
      const gap = Math.abs(y - at);
      if (at >= 0 && gap <= bestGap) {
        best = at;
        bestGap = gap;
      }
    }
  }
  return best;
}
