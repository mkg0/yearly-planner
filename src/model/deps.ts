import type { Dep, Doc, Id, Snap } from './types';
import { alignSpan, snapFloor } from './time';

export interface Span {
  start: number;
  end: number;
  snap: Snap;
}

function groupBy(deps: Dep[], key: 'from' | 'to'): Map<Id, Dep[]> {
  const map = new Map<Id, Dep[]>();
  for (const d of deps) {
    const list = map.get(d[key]);
    if (list) list.push(d);
    else map.set(d[key], [d]);
  }
  return map;
}

/** True if `dst` can be reached from `src` by following dependencies forward. */
export function reaches(deps: Dep[], src: Id, dst: Id): boolean {
  const byFrom = groupBy(deps, 'from');
  const seen = new Set<Id>([src]);
  const stack = [src];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === dst) return true;
    for (const d of byFrom.get(id) ?? []) {
      if (!seen.has(d.to)) {
        seen.add(d.to);
        stack.push(d.to);
      }
    }
  }
  return false;
}

/** Would adding from → to create a loop (or is it pointless)? */
export function wouldCycle(deps: Dep[], from: Id, to: Id): boolean {
  return from === to || reaches(deps, to, from);
}

/** Everything `id` depends on, everything that depends on it, and itself. */
export function chainOf(deps: Dep[], id: Id): Set<Id> {
  const out = new Set<Id>([id]);
  for (const [key, other] of [['from', 'to'], ['to', 'from']] as const) {
    const map = groupBy(deps, key);
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const d of map.get(cur) ?? []) {
        if (!out.has(d[other])) {
          out.add(d[other]);
          stack.push(d[other]);
        }
      }
    }
  }
  return out;
}

/**
 * `id` and every goal joined to it by arrows, in either direction and through
 * any number of steps, as long as the path stays among goals in the same row
 * (the main row, or the same big goal). These travel together when one of
 * them is dragged out to start a new big goal.
 */
export function linkedInRow(doc: Doc, id: Id): Set<Id> {
  const out = new Set<Id>([id]);
  const parentOf = new Map<Id, Id | null>();
  for (const g of doc.goals) parentOf.set(g.id, g.parent);
  if (!parentOf.has(id)) return out;
  const row = parentOf.get(id);
  const next = new Map<Id, Id[]>();
  const join = (a: Id, b: Id) => {
    const list = next.get(a);
    if (list) list.push(b);
    else next.set(a, [b]);
  };
  for (const d of doc.deps) {
    if (parentOf.get(d.from) !== row || parentOf.get(d.to) !== row || !parentOf.has(d.from) || !parentOf.has(d.to)) continue;
    join(d.from, d.to);
    join(d.to, d.from);
  }
  const stack = [id];
  while (stack.length) {
    for (const other of next.get(stack.pop()!) ?? []) {
      if (!out.has(other)) {
        out.add(other);
        stack.push(other);
      }
    }
  }
  return out;
}

/**
 * Earliest start allowed for a goal with granularity `snap` that depends on
 * something ending in month `prereqEnd`. Sharing the month (or, for fuzzy
 * goals, the quarter/year) with the prerequisite's end is allowed.
 */
export const requiredStart = (prereqEnd: number, snap: Snap) => snapFloor(prereqEnd, snap);

/** Earliest start `id` may take given what it depends on. -Infinity if free. */
export function minStart(spans: Map<Id, Span>, deps: Dep[], id: Id, snap: Snap, ignore?: Set<Id>): number {
  let min = -Infinity;
  for (const d of deps) {
    if (d.to !== id || ignore?.has(d.from)) continue;
    const a = spans.get(d.from);
    if (a) min = Math.max(min, requiredStart(a.end, snap));
  }
  return min;
}

/**
 * Push dependents later until every dependency downstream of `roots` holds.
 * Each goal moves the minimum needed and keeps its length. Returns only the
 * spans that changed; nothing is ever pulled earlier.
 */
export function cascade(spans: Map<Id, Span>, deps: Dep[], roots: Id[]): Map<Id, Span> {
  const out = new Map<Id, Span>();
  const get = (id: Id) => out.get(id) ?? spans.get(id);
  const byFrom = groupBy(deps, 'from');
  const queue = [...roots];
  let guard = 0;
  while (queue.length && guard++ < 200_000) {
    const id = queue.shift()!;
    const a = get(id);
    if (!a) continue;
    for (const d of byFrom.get(id) ?? []) {
      const b = get(d.to);
      if (!b) continue;
      const need = requiredStart(a.end, b.snap);
      if (b.start < need) {
        const delta = need - b.start;
        out.set(d.to, { start: b.start + delta, end: b.end + delta, snap: b.snap });
        queue.push(d.to);
      }
    }
  }
  return out;
}

export function spansOf(doc: Doc): Map<Id, Span> {
  const map = new Map<Id, Span>();
  for (const g of doc.goals) map.set(g.id, { start: g.start, end: g.end, snap: g.snap });
  return map;
}

/** Changes that pushing would make, without touching the document. */
export function pushPreview(doc: Doc, roots: Id[]): Map<Id, Span> {
  return cascade(spansOf(doc), doc.deps, roots);
}

/** Apply the pushes to a (mutable) document. */
export function applyPush(doc: Doc, roots: Id[]): number {
  const moved = pushPreview(doc, roots);
  if (!moved.size) return 0;
  for (const g of doc.goals) {
    const s = moved.get(g.id);
    if (s) {
      g.start = s.start;
      g.end = s.end;
    }
  }
  return moved.size;
}

/** True if every dependency in the document is satisfied. */
export function allValid(doc: Doc): boolean {
  const spans = spansOf(doc);
  for (const d of doc.deps) {
    const a = spans.get(d.from);
    const b = spans.get(d.to);
    if (a && b && b.start < requiredStart(a.end, b.snap)) return false;
  }
  return true;
}

/** Change how precise a goal's date is, keeping every dependency satisfied. */
export function setGoalSnap(doc: Doc, id: Id, snap: Snap) {
  const g = doc.goals.find((o) => o.id === id);
  if (!g) return;
  const span = alignSpan(g.start, g.end, snap);
  g.snap = snap;
  g.start = span.start;
  g.end = span.end;
  const min = minStart(spansOf(doc), doc.deps, id, snap);
  if (g.start < min) {
    g.end += min - g.start;
    g.start = min;
  }
  applyPush(doc, [id]);
}
