import { describe, expect, it } from 'vitest';
import { FREE_TRIES, HARD_LOCK, WAITS, afterTry, fresh, triesLeft, waitLeft } from '../server/lockout.js';
import { planIn } from '../server/plan.js';
import { validateDoc } from '../src/model/persist.ts';
import { exampleDoc } from '../src/model/example.ts';

const NOW = 1_800_000_000_000;
/** The state after `n` wrong tries in a row, each made as soon as it is allowed. */
function wrongTries(n, fromNetwork) {
  let f = fresh();
  let now = NOW;
  const waits = [];
  for (let i = 0; i < n; i++) {
    now = Math.max(now, f.until);          // wait out whatever is owed
    f = afterTry(f, now, fromNetwork);
    waits.push(waitLeft(f, now));
  }
  return { f, waits, elapsed: now - NOW };
}

describe('wrong PINs', () => {
  it('lets three tries through, then makes each further one wait longer', () => {
    const { waits } = wrongTries(8, false);
    expect(FREE_TRIES).toBe(3);
    // nothing owed after the 1st and 2nd; the 3rd starts the first wait
    expect(waits).toEqual([0, 0, 5 * 60, 30 * 60, 2 * 3600, 12 * 3600, 24 * 3600, 24 * 3600]);
    expect(WAITS[WAITS.length - 1]).toBe(24 * 3600);
  });

  it('counts down the free tries', () => {
    expect([0, 1, 2, 3, 4].map((n) => triesLeft(wrongTries(n, true).f))).toEqual([3, 2, 1, 0, 0]);
  });

  it('locks the network for good at the tenth wrong try, but never this computer', () => {
    expect(wrongTries(HARD_LOCK - 1, true).f.locked).toBe(false);
    expect(wrongTries(HARD_LOCK, true).f.locked).toBe(true);
    expect(wrongTries(HARD_LOCK + 20, false).f.locked).toBe(false);
  });

  it('stays locked once locked', () => {
    const locked = wrongTries(HARD_LOCK, true).f;
    expect(afterTry(locked, NOW + 10 * 86400e3, true).locked).toBe(true);
  });

  it('makes ten guesses cost more than four days of waiting', () => {
    // 5 min + 30 min + 2 h + 12 h + 24 h × 3 before the tenth try can even be made
    expect(wrongTries(HARD_LOCK, true).elapsed / 3600e3).toBeGreaterThan(86);
  });

  it('never forgets wrong tries by itself', () => {
    const three = wrongTries(3, true).f;
    const muchLater = afterTry(three, NOW + 365 * 86400e3, true);
    expect(muchLater.n).toBe(4);
    expect(waitLeft(muchLater, NOW + 365 * 86400e3)).toBe(30 * 60);
  });

  it('reports the wait that is left', () => {
    const f = wrongTries(3, false).f;
    expect(waitLeft(f, NOW)).toBe(300);
    expect(waitLeft(f, NOW + 299_500)).toBe(1);
    expect(waitLeft(f, NOW + 300_000)).toBe(0);
  });
});

describe('what the server accepts as a plan', () => {
  it('agrees with the page about a real plan', () => {
    const plan = exampleDoc();
    expect(planIn(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
    expect(planIn(JSON.parse(JSON.stringify(plan)))).toEqual(validateDoc(JSON.parse(JSON.stringify(plan))));
  });

  it('refuses what is not a plan', () => {
    for (const bad of [null, 'plan', 42, [], {}, { goals: [] }, { goals: 'x', bigGoals: [] }]) expect(() => planIn(bad)).toThrow();
  });

  it('drops anything it does not know, and repairs what does not fit', () => {
    const out = planIn({
      goals: [
        { id: 'a', title: 'A', start: 5, end: 5, parent: 'ghost', tag: 'nope', evil: '<script>' },
        { id: 'bad id!', title: 'dropped' },
        { id: 'q', title: 'Q', start: 24328, end: 24328, snap: 3 },
        'not an object',
      ],
      bigGoals: [],
      deps: [{ id: 'd', from: 'a', to: 'missing' }, { id: 'e', from: 'a', to: 'q' }],
      items: [{ id: 'n', kind: 'note', size: 99999 }, { id: 'x', kind: 'script' }],
      __proto__: { polluted: true },
      extra: 'ignored',
    });
    expect(Object.keys(out).sort()).toEqual(['bigGoals', 'deps', 'goals', 'items', 'markers', 'tags', 'version']);
    expect(out.goals.map((g) => g.id)).toEqual(['a', 'q']);
    expect(out.goals[0]).not.toHaveProperty('evil');
    expect(out.goals[0].parent).toBeNull();
    expect(out.goals[1]).toMatchObject({ start: 24327, end: 24329 });
    expect(out.deps.map((d) => d.id)).toEqual(['e']);
    expect(out.items).toHaveLength(1);
    expect(out.items[0].size).toBe(900);
  });

  it('cuts overlong text rather than storing it', () => {
    const out = planIn({ goals: [{ id: 'a', title: 'x'.repeat(5000), notes: 'y'.repeat(50000) }], bigGoals: [] });
    expect(out.goals[0].title.length).toBe(400);
    expect(out.goals[0].notes.length).toBe(20000);
  });
});
