// The plan as the server accepts it: only what the page keeps, in the shape it keeps it, within
// generous limits. Anything else in a save is dropped. This mirrors validateDoc in
// src/model/persist.ts; the two must change together (tests/server.test.js checks they agree).

const LIMITS = { goals: 5000, bigGoals: 500, deps: 10000, markers: 1000, tags: 500, items: 2000, title: 400, notes: 20000, text: 20000 };
const ID = /^[A-Za-z0-9_~>-]{1,80}$/;

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const id = v => (typeof v === 'string' && ID.test(v) ? v : '');
const int = (v, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const list = (v, max) => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && !Array.isArray(x)).slice(0, max) : []);
const clampMonth = m => Math.min(4000 * 12, Math.max(0, m));

/** Tidy a plan sent by the page. Throws if it is not a plan at all. */
export function planIn(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.goals) || !Array.isArray(raw.bigGoals)) {
    throw new Error('not a plan');
  }

  const tags = list(raw.tags, LIMITS.tags).filter(t => id(t.id))
    .map(t => ({ id: t.id, name: str(t.name, 60), color: Math.abs(int(t.color)) % 8 }));
  const tagIds = new Set(tags.map(t => t.id));

  const bigGoals = list(raw.bigGoals, LIMITS.bigGoals).filter(b => id(b.id)).map(b => {
    const start = clampMonth(int(b.start));
    return { id: b.id, title: str(b.title, LIMITS.title), notes: str(b.notes, LIMITS.notes), color: Math.abs(int(b.color)) % 8,
      start, end: Math.max(start, clampMonth(int(b.end, start))), collapsed: b.collapsed === true };
  });
  const bigIds = new Set(bigGoals.map(b => b.id));

  const goals = list(raw.goals, LIMITS.goals).filter(g => id(g.id)).map(g => {
    const snap = g.snap === 3 || g.snap === 12 ? g.snap : 1;
    const rawStart = clampMonth(int(g.start));
    const rawEnd = Math.max(rawStart, clampMonth(int(g.end, rawStart)));
    // both ends sit on the goal's own precision: whole quarters, or whole years
    const start = Math.floor(rawStart / snap) * snap;
    const end = Math.floor(rawEnd / snap) * snap + snap - 1;
    return { id: g.id, title: str(g.title, LIMITS.title), notes: str(g.notes, LIMITS.notes), start, end, snap,
      y: Math.min(100000, Math.max(0, int(g.y))), parent: bigIds.has(g.parent) ? g.parent : null, tag: tagIds.has(g.tag) ? g.tag : null, done: g.done === true };
  });
  const goalIds = new Set(goals.map(g => g.id));

  const deps = list(raw.deps, LIMITS.deps)
    .filter(d => goalIds.has(d.from) && goalIds.has(d.to) && d.from !== d.to)
    .map(d => ({ id: id(d.id) || `${d.from}>${d.to}`.slice(0, 80), from: d.from, to: d.to }));

  const markers = list(raw.markers, LIMITS.markers).filter(m => id(m.id))
    .map(m => ({ id: m.id, month: clampMonth(int(m.month)), title: str(m.title, LIMITS.title) }));

  const items = list(raw.items, LIMITS.items)
    .filter(i => id(i.id) && (i.kind === 'note' || i.kind === 'text' || i.kind === 'emoji'))
    .map(i => ({ id: i.id, kind: i.kind, month: num(i.month), y: num(i.y), text: str(i.text, LIMITS.text),
      color: Math.abs(int(i.color)) % 14, size: Math.min(900, Math.max(60, num(i.size) || 150)) }));

  return { version: 1, goals, bigGoals, deps, markers, tags, items };
}
