import { describe, expect, it } from 'vitest';
import type { Dep, Doc, Goal } from '../src/model/types';
import { applyPush, cascade, chainOf, linkedInRow, minStart, pushPreview, setGoalSnap, spansOf, wouldCycle, allValid, type Span } from '../src/model/deps';
import { alignSpan, formatSpan, monthIndex as m, snapFloor } from '../src/model/time';
import { BAND_ROOM, BIG_COLLAPSED_H, BIG_TITLE_H, GOAL_H, bandAtWorldY, computeLayout, stickY } from '../src/model/layout';
import { validateDoc } from '../src/model/persist';
import { depCurve } from '../src/view/geometry';
import { Store } from '../src/model/store';
import { exampleDoc } from '../src/model/example';

const goal = (id: string, start: number, end = start, extra: Partial<Goal> = {}): Goal => ({
  id, title: id, notes: '', start, end, snap: 1, y: 0, parent: null, tag: null, done: false, ...extra,
});
const dep = (from: string, to: string): Dep => ({ id: `${from}>${to}`, from, to });
const doc = (goals: Goal[], deps: Dep[] = []): Doc => ({ version: 1, goals, bigGoals: [], deps, markers: [], tags: [], items: [] });

describe('time', () => {
  it('formats single months, ranges, quarters and years', () => {
    expect(formatSpan(m(2027, 0), m(2027, 0), 1)).toBe('Jan 2027');
    expect(formatSpan(m(2027, 2), m(2027, 5), 1)).toBe('Mar – Jun 2027');
    expect(formatSpan(m(2027, 10), m(2028, 1), 1)).toBe('Nov 2027 – Feb 2028');
    expect(formatSpan(m(2028, 3), m(2028, 5), 3)).toBe('Q2 2028');
    expect(formatSpan(m(2028, 0), m(2028, 8), 3)).toBe('Q1 – Q3 2028');
    expect(formatSpan(m(2029, 0), m(2029, 11), 12)).toBe('2029');
    expect(formatSpan(m(2029, 0), m(2031, 11), 12)).toBe('2029 – 2031');
  });

  it('widens a span to quarter and year boundaries', () => {
    expect(alignSpan(m(2027, 4), m(2027, 4), 3)).toEqual({ start: m(2027, 3), end: m(2027, 5) });
    expect(alignSpan(m(2027, 4), m(2028, 1), 12)).toEqual({ start: m(2027, 0), end: m(2028, 11) });
    expect(snapFloor(-1, 12)).toBe(-12);
  });
});

describe('dependencies', () => {
  it('detects loops and self-links', () => {
    const deps = [dep('a', 'b'), dep('b', 'c')];
    expect(wouldCycle(deps, 'c', 'a')).toBe(true);
    expect(wouldCycle(deps, 'a', 'a')).toBe(true);
    expect(wouldCycle(deps, 'a', 'c')).toBe(false);
  });

  it('finds the whole chain around a goal', () => {
    const deps = [dep('a', 'b'), dep('b', 'c'), dep('x', 'y')];
    expect([...chainOf(deps, 'b')].sort()).toEqual(['a', 'b', 'c']);
    expect([...chainOf(deps, 'x')].sort()).toEqual(['x', 'y']);
  });

  it('pushes dependents the minimum needed, keeping their length', () => {
    const d = doc([goal('a', 10, 14), goal('b', 12, 13), goal('c', 13)], [dep('a', 'b'), dep('b', 'c')]);
    const moved = pushPreview(d, ['a']);
    // b must start no earlier than a's last month; c no earlier than b's.
    expect(moved.get('b')).toEqual({ start: 14, end: 15, snap: 1 });
    expect(moved.get('c')).toEqual({ start: 15, end: 15, snap: 1 });
  });

  it('lets a goal share the month its prerequisite ends in', () => {
    const d = doc([goal('a', 5), goal('b', 5)], [dep('a', 'b')]);
    expect(pushPreview(d, ['a']).size).toBe(0);
    expect(allValid(d)).toBe(true);
  });

  it('never pulls a dependent earlier', () => {
    const d = doc([goal('a', 2), goal('b', 20)], [dep('a', 'b')]);
    expect(pushPreview(d, ['a']).size).toBe(0);
  });

  it('moves fuzzy goals by whole quarters or years', () => {
    const spans = new Map<string, Span>([
      ['a', { start: m(2028, 4), end: m(2029, 1), snap: 1 }], // ends Feb 2029
      ['q', { start: m(2028, 3), end: m(2028, 5), snap: 3 }],
      ['y', { start: m(2028, 0), end: m(2028, 11), snap: 12 }],
    ]);
    const moved = cascade(spans, [dep('a', 'q'), dep('a', 'y')], ['a']);
    expect(moved.get('q')).toEqual({ start: m(2029, 0), end: m(2029, 2), snap: 3 });
    expect(moved.get('y')).toEqual({ start: m(2029, 0), end: m(2029, 11), snap: 12 });
  });

  it('leaves a fuzzy goal alone if its period still contains the prerequisite end', () => {
    const spans = new Map<string, Span>([
      ['a', { start: m(2028, 2), end: m(2028, 2), snap: 1 }],
      ['y', { start: m(2028, 0), end: m(2028, 11), snap: 12 }],
    ]);
    expect(cascade(spans, [dep('a', 'y')], ['a']).size).toBe(0);
  });

  it('follows diamonds to a consistent result', () => {
    const d = doc(
      [goal('a', 0, 6), goal('b', 1, 3), goal('c', 2), goal('d', 3)],
      [dep('a', 'b'), dep('a', 'c'), dep('b', 'd'), dep('c', 'd')],
    );
    applyPush(d, ['a']);
    expect(allValid(d)).toBe(true);
    const s = spansOf(d);
    expect(s.get('b')).toMatchObject({ start: 6, end: 8 });
    expect(s.get('c')).toMatchObject({ start: 6 });
    expect(s.get('d')).toMatchObject({ start: 8 });
  });

  it('changes precision without breaking the order', () => {
    // b depends on a, which ends in March 2028. Making b a year-level goal is
    // fine (2028 still contains March); making it a month again must move it
    // to March or later, and push what depends on it.
    const d = doc(
      [goal('a', m(2028, 2)), goal('b', m(2028, 4)), goal('c', m(2028, 5))],
      [dep('a', 'b'), dep('b', 'c')],
    );
    setGoalSnap(d, 'b', 12);
    expect(spansOf(d).get('b')).toEqual({ start: m(2028, 0), end: m(2028, 11), snap: 12 });
    expect(spansOf(d).get('c')!.start).toBe(m(2028, 11));
    setGoalSnap(d, 'b', 1);
    expect(spansOf(d).get('b')!.start).toBe(m(2028, 2));
    expect(allValid(d)).toBe(true);
  });

  it('reports the earliest start a goal may take', () => {
    const d = doc([goal('a', 0, 4), goal('b', 2, 9), goal('c', 12)], [dep('a', 'c'), dep('b', 'c')]);
    expect(minStart(spansOf(d), d.deps, 'c', 1)).toBe(9);
    expect(minStart(spansOf(d), d.deps, 'c', 12)).toBe(0);
    expect(minStart(spansOf(d), d.deps, 'a', 1)).toBe(-Infinity);
  });
});

describe('layout', () => {
  it('stretches a big-goal bar around its sub-goals and stacks bands', () => {
    const d = exampleDoc();
    const lay = computeLayout(d);
    const rocket = lay.byId.get('b-rocket')!;
    expect(rocket.start).toBe(m(2027, 0));
    expect(rocket.end).toBe(m(2029, 11));
    expect(rocket.childCount).toBe(6);
    expect(rocket.top).toBeGreaterThan(lay.byId.get('free')!.height);
    expect(rocket.height).toBe(BIG_TITLE_H + 96 + GOAL_H + BAND_ROOM);
    expect(bandAtWorldY(lay, 10)).toBe(lay.byId.get('free'));
    expect(bandAtWorldY(lay, rocket.top + 20)).toBe(rocket);
  });

  it('treats everything outside the rows as free canvas', () => {
    const lay = computeLayout(exampleDoc());
    const main = lay.byId.get('free')!;
    expect(bandAtWorldY(lay, -200)).toBeNull();
    expect(bandAtWorldY(lay, main.height + 5)).toBeNull(); // the gap between rows
    expect(bandAtWorldY(lay, lay.rowsBottom + 5)).toBeNull();
    expect(bandAtWorldY(lay, lay.rowsBottom + 4000)).toBeNull();
  });

  it('uses its own dates when a big goal is empty, and shrinks when collapsed', () => {
    const d = exampleDoc();
    d.goals = d.goals.filter((g) => g.parent !== 'b-rocket');
    d.bigGoals[0].collapsed = true;
    const band = computeLayout(d).byId.get('b-rocket')!;
    expect(band.start).toBe(m(2027, 0));
    expect(band.end).toBe(m(2027, 11));
    expect(band.height).toBe(BIG_COLLAPSED_H);
  });

  it('measures the free space to the right of a goal on the same row', () => {
    const d = doc([goal('a', 0), goal('b', 5), goal('c', 2, 2, { y: 200 })]);
    const lay = computeLayout(d);
    expect(lay.freeRight.get('a')).toBe(4);
    expect(lay.freeRight.has('b')).toBe(false);
    expect(lay.freeRight.has('c')).toBe(false);
  });
});

describe('backup files', () => {
  it('round-trips the example plan', () => {
    const d = exampleDoc();
    expect(validateDoc(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });

  it('keeps notes, text and emoji, and drops anything it does not recognise', () => {
    const fixed = validateDoc({
      goals: [],
      bigGoals: [],
      items: [
        { id: 'n', kind: 'note', month: 24325.4, y: -120, text: 'Hello', color: 3 },
        { id: 'e', kind: 'emoji', month: 24326, y: 10, text: '🚀' },
        { id: 'x', kind: 'drawing', month: 1, y: 1 },
      ],
    });
    expect(fixed.items).toEqual([
      { id: 'n', kind: 'note', month: 24325.4, y: -120, text: 'Hello', color: 3, size: 150 },
      { id: 'e', kind: 'emoji', month: 24326, y: 10, text: '🚀', color: 0, size: 150 },
    ]);
    // a resized note keeps its size, within sane limits
    const sized = validateDoc({ goals: [], bigGoals: [], items: [{ id: 'a', kind: 'note', size: 320 }, { id: 'b', kind: 'note', size: 99999 }] });
    expect(sized.items.map((i) => i.size)).toEqual([320, 900]);
    // older backups have no items at all
    expect(validateDoc({ goals: [], bigGoals: [] }).items).toEqual([]);
  });

  it('rejects files that are not a plan', () => {
    expect(() => validateDoc({ hello: 'world' })).toThrow();
    expect(() => validateDoc(null)).toThrow();
  });

  it('repairs dangling references and misaligned fuzzy goals', () => {
    const fixed = validateDoc({
      goals: [
        { id: 'a', title: 'A', start: 5, end: 5, parent: 'ghost', tag: 'nope' },
        { id: 'b', title: 'B', start: m(2027, 4), end: m(2027, 4), snap: 3 },
      ],
      bigGoals: [],
      deps: [{ id: 'd', from: 'a', to: 'missing' }, { id: 'e', from: 'a', to: 'b' }],
    });
    expect(fixed.goals[0].parent).toBeNull();
    expect(fixed.goals[0].tag).toBeNull();
    expect(fixed.goals[1]).toMatchObject({ start: m(2027, 3), end: m(2027, 5) });
    expect(fixed.deps.map((d) => d.id)).toEqual(['e']);
  });
});

describe('store history', () => {
  it('undoes and redoes, merging steps that share a key', () => {
    const store = new Store();
    store.update((d) => d.goals.push(goal('a', 1)), 'edit:a');
    store.update((d) => { d.goals[0].title = 'Hello'; }, 'edit:a');
    store.seal();
    store.update((d) => { d.goals[0].start = 4; });
    expect(store.doc.goals[0]).toMatchObject({ title: 'Hello', start: 4 });
    store.undo();
    expect(store.doc.goals[0].start).toBe(1);
    store.undo();
    expect(store.doc.goals).toHaveLength(0);
    expect(store.canUndo).toBe(false);
    store.redo();
    store.redo();
    expect(store.doc.goals[0]).toMatchObject({ title: 'Hello', start: 4 });
  });

  it('can discard a step without leaving a redo', () => {
    const store = new Store();
    store.update((d) => d.goals.push(goal('a', 1)), 'edit:a');
    store.cancelLast();
    expect(store.doc.goals).toHaveLength(0);
    expect(store.canRedo).toBe(false);
  });
});

describe('dragging a goal up or down', () => {
  const other = goal('o', 10, 12, { y: 100 });

  it('sticks to the bottom or top edge of a goal in the same months', () => {
    // coming up from below: its top meets the other goal's bottom
    expect(stickY(100 + GOAL_H + 5, 11, 11, [other], 7)).toBe(100 + GOAL_H);
    expect(stickY(100 + GOAL_H - 6, 11, 11, [other], 7)).toBe(100 + GOAL_H);
    // coming down from above: its bottom meets the other goal's top
    expect(stickY(100 - GOAL_H - 4, 12, 14, [other], 7)).toBe(100 - GOAL_H);
  });

  it('moves on over the other goal once past the edge', () => {
    expect(stickY(100 + GOAL_H - 14, 11, 11, [other], 7)).toBe(120);
    expect(stickY(101, 11, 11, [other], 7)).toBe(100);
  });

  it('ignores goals in other months, and edges above the top of the row', () => {
    expect(stickY(100 + GOAL_H + 5, 13, 15, [other], 7)).toBe(140);
    expect(stickY(3, 11, 11, [goal('top', 11, 11, { y: 20 })], 7)).toBe(4);
  });

  it('picks the nearer edge when two are in reach', () => {
    const a = goal('a', 10, 10, { y: 0 });
    const b = goal('b', 10, 10, { y: 2 * GOAL_H + 6 });
    // a gap 6 units too tall for one goal: nearer to a's bottom edge
    expect(stickY(GOAL_H + 2, 10, 10, [a, b], 7)).toBe(GOAL_H);
    expect(stickY(GOAL_H + 5, 10, 10, [a, b], 7)).toBe(GOAL_H + 6);
  });
});

describe('goals joined by arrows', () => {
  it('finds everything linked to a goal within its own row', () => {
    const d = doc(
      [goal('a', 1), goal('b', 3), goal('c', 5), goal('side', 3), goal('alone', 9), goal('sub', 7, 7, { parent: 'big' }), goal('past', 9, 9)],
      [dep('a', 'b'), dep('b', 'c'), dep('a', 'side'), dep('c', 'sub'), dep('sub', 'past')],
    );
    // forwards, backwards and sideways, but not across into the big goal or beyond it
    expect([...linkedInRow(d, 'c')].sort()).toEqual(['a', 'b', 'c', 'side']);
    expect([...linkedInRow(d, 'side')].sort()).toEqual(['a', 'b', 'c', 'side']);
    expect([...linkedInRow(d, 'alone')]).toEqual(['alone']);
    expect([...linkedInRow(d, 'sub')]).toEqual(['sub']);
  });
});

describe('arrows between neighbours', () => {
  const box = (x: number, y: number, w = 100, h = 34) => ({ x, y, w, h });

  it('is only an arrow head across the seam when the two sit side by side', () => {
    const c = depCurve(box(0, 0), box(106, 0));
    expect(c.bare).toBe(true);
    expect([c.ux, c.uy]).toEqual([1, 0]);
    expect(c.x0).toBe(c.x1);            // no line, just the head
    expect(c.ty).toBe(17);
    expect(c.tx).toBeGreaterThan(100);
    expect(c.tx).toBeLessThan(114);
  });

  it('is a short straight line from edge to edge when the neighbour is in another row', () => {
    const down = depCurve(box(0, 0), box(106, 90));
    expect([down.x0, down.y0]).toEqual([88, 34]);     // leaves the bottom edge near its end
    expect([down.tx, down.ty]).toEqual([118, 90]);    // arrives at the top edge near its start
    // straight: the control points lie on the line
    const slope = (down.y1 - down.y0) / (down.x1 - down.x0);
    expect((down.c1y - down.y0) / (down.c1x - down.x0)).toBeCloseTo(slope);
    const up = depCurve(box(0, 90), box(106, 0));
    expect([up.y0, up.ty]).toEqual([90, 34]);
    expect(up.uy).toBeLessThan(0);
  });

  it('keeps the curve for goals that are further apart', () => {
    const c = depCurve(box(0, 0), box(300, 90));
    expect(c.bare).toBeUndefined();
    expect([c.x0, c.y0, c.tx, c.ty]).toEqual([100, 17, 300, 107]);
    expect(c.c1y).toBe(17);             // leaves level, as before
  });
});
