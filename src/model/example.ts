import type { Doc, Goal } from './types';
import { monthIndex } from './time';

const goal = (g: Partial<Goal> & Pick<Goal, 'id' | 'title' | 'start'>): Goal => ({
  notes: '',
  end: g.start,
  snap: 1,
  y: 0,
  parent: null,
  tag: null,
  done: false,
  ...g,
});

/** A small plan to explore: the rocket example plus a few loose goals. */
export function exampleDoc(): Doc {
  const m = monthIndex;
  return {
    version: 1,
    tags: [
      { id: 't-fit', name: 'fit', color: 5 },
      { id: 't-mind', name: 'mind', color: 0 },
    ],
    bigGoals: [{ id: 'b-rocket', title: 'Build a rocket', notes: '', color: 4, start: m(2027, 0), end: m(2027, 11), collapsed: false }],
    goals: [
      goal({ id: 'g-radars', title: 'Start learning radars', start: m(2027, 0), parent: 'b-rocket', y: 8 }),
      goal({ id: 'g-signal', title: 'Signaling course', start: m(2027, 2), end: m(2027, 5), parent: 'b-rocket', y: 52 }),
      goal({ id: 'g-signup', title: 'Sign up to rocket science', start: m(2027, 7), parent: 'b-rocket', y: 8 }),
      goal({ id: 'g-electronics', title: 'Finish electronics', start: m(2027, 11), parent: 'b-rocket', y: 96 }),
      goal({ id: 'g-engine', title: 'First engine test', start: m(2028, 3), end: m(2028, 5), snap: 3, parent: 'b-rocket', y: 52 }),
      goal({ id: 'g-launch', title: 'Launch', start: m(2029, 0), end: m(2029, 11), snap: 12, parent: 'b-rocket', y: 8 }),
      goal({ id: 'g-shoes', title: 'Buy running shoes', start: m(2027, 0), tag: 't-fit', y: 4, done: true }),
      goal({ id: 'g-gym', title: 'Gym plan', start: m(2027, 1), end: m(2027, 4), tag: 't-fit', y: 48 }),
      goal({ id: 'g-10k', title: 'Run 10k', start: m(2027, 5), tag: 't-fit', y: 4 }),
      goal({ id: 'g-book', title: 'Read one book a month', start: m(2027, 2), end: m(2027, 8), tag: 't-mind', y: 96 }),
      // loose goals with no label: each gets its own colour
      goal({ id: 'g-lisbon', title: 'Trip to Lisbon', start: m(2027, 6), y: 4 }),
      goal({ id: 'g-piano', title: 'Piano lessons', start: m(2027, 8), end: m(2027, 11), y: 48 }),
      goal({ id: 'g-flat', title: 'Find a new flat', start: m(2027, 9), end: m(2027, 10), y: 140 }),
      goal({ id: 'g-garden', title: 'Plant the garden', start: m(2028, 2), end: m(2028, 3), y: 4 }),
      goal({ id: 'g-marathon', title: 'Half marathon', start: m(2028, 4), y: 96 }),
      goal({ id: 'g-language', title: 'Spanish B1', start: m(2028, 0), end: m(2028, 5), y: 48 }),
      goal({ id: 'g-save', title: 'Save for the move', start: m(2027, 0), end: m(2027, 5), y: 140 }),
    ],
    deps: [
      { id: 'd1', from: 'g-radars', to: 'g-signal' },
      { id: 'd2', from: 'g-signal', to: 'g-signup' },
      { id: 'd3', from: 'g-radars', to: 'g-electronics' },
      { id: 'd4', from: 'g-electronics', to: 'g-engine' },
      { id: 'd5', from: 'g-engine', to: 'g-launch' },
      { id: 'd6', from: 'g-shoes', to: 'g-gym' },
      { id: 'd7', from: 'g-gym', to: 'g-10k' },
    ],
    markers: [{ id: 'm-lease', month: m(2027, 8), title: 'Lease ends' }],
    items: [
      { id: 'i-note', kind: 'note', month: m(2027, 2) + 0.4, y: -330, text: 'Ask Sam how she planned her year', color: 1, size: 150 },
      { id: 'i-text', kind: 'text', month: m(2027, 6), y: -300, text: 'Ideas for later', color: 0, size: 150 },
      { id: 'i-emoji', kind: 'emoji', month: m(2027, 4) + 0.3, y: -290, text: '🚀', color: 0, size: 150 },
    ],
  };
}

/** A big random plan for measuring drawing speed (open with ?stress=2000). */
export function stressDoc(count: number, fromMonth: number): Doc {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const doc: Doc = { version: 1, goals: [], bigGoals: [], deps: [], markers: [], tags: [], items: [] };
  for (let i = 0; i < 6; i++) doc.tags.push({ id: 't' + i, name: 'label ' + i, color: i });
  for (let i = 0; i < 8; i++) {
    doc.bigGoals.push({ id: 'b' + i, title: 'Big goal ' + (i + 1), notes: '', color: i % 8, start: fromMonth, end: fromMonth + 6, collapsed: false });
  }
  for (let i = 0; i < count; i++) {
    const start = fromMonth - 24 + Math.floor(rnd() * 264);
    const len = rnd() < 0.6 ? 0 : Math.floor(rnd() * 8);
    const band = Math.floor(rnd() * 9);
    doc.goals.push(
      goal({
        id: 'g' + i,
        title: 'Goal number ' + i,
        start,
        end: start + len,
        y: Math.floor(rnd() * 14) * 44,
        parent: band === 0 ? null : 'b' + (band - 1),
        tag: rnd() < 0.5 ? 't' + Math.floor(rnd() * 6) : null,
        done: rnd() < 0.15,
      }),
    );
  }
  for (let i = 0; i < count / 3; i++) {
    const a = doc.goals[Math.floor(rnd() * count)];
    const b = doc.goals[Math.floor(rnd() * count)];
    if (a.end <= b.start && a.id !== b.id) doc.deps.push({ id: 'd' + i, from: a.id, to: b.id });
  }
  return doc;
}
