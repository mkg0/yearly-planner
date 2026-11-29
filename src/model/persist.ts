import type { BigGoal, Dep, Doc, Goal, Item, Marker, Snap, Tag } from './types';
import { alignSpan } from './time';

const DB_NAME = 'yearly-planner';
const STORE_NAME = 'kv';
const DOC_KEY = 'doc';
const BACKUP_KEY = 'yearly-planner:last-backup';
const EDITS_KEY = 'yearly-planner:edits-since-backup';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadDoc(): Promise<Doc | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(DOC_KEY);
    req.onsuccess = () => {
      try {
        resolve(req.result ? validateDoc(req.result) : null);
      } catch (err) {
        reject(err);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

/** Remove the plan kept in this browser (after it has been moved to the server). */
export async function clearDoc(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(DOC_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveDoc(doc: Doc): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(doc, DOC_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const int = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback);
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];

/** Check and tidy a document read from storage or a backup file. Throws if it is not a plan. */
export function validateDoc(raw: unknown): Doc {
  if (!raw || typeof raw !== 'object') throw new Error('This file is not a Yearly Planner backup.');
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.goals) || !Array.isArray(r.bigGoals)) {
    throw new Error('This file is not a Yearly Planner backup.');
  }

  const tags: Tag[] = list(r.tags)
    .filter((t) => str(t.id))
    .map((t) => ({ id: str(t.id), name: str(t.name), color: Math.abs(int(t.color)) % 8 }));
  const tagIds = new Set(tags.map((t) => t.id));

  const bigGoals: BigGoal[] = list(r.bigGoals)
    .filter((b) => str(b.id))
    .map((b) => {
      const start = int(b.start);
      return {
        id: str(b.id),
        title: str(b.title),
        notes: str(b.notes),
        color: Math.abs(int(b.color)) % 8,
        start,
        end: Math.max(start, int(b.end, start)),
        collapsed: b.collapsed === true,
      };
    });
  const bigIds = new Set(bigGoals.map((b) => b.id));

  const goals: Goal[] = list(r.goals)
    .filter((g) => str(g.id))
    .map((g) => {
      const snap: Snap = g.snap === 3 || g.snap === 12 ? g.snap : 1;
      const rawStart = int(g.start);
      const span = alignSpan(rawStart, Math.max(rawStart, int(g.end, rawStart)), snap);
      const parent = str(g.parent);
      const tag = str(g.tag);
      return {
        id: str(g.id),
        title: str(g.title),
        notes: str(g.notes),
        start: span.start,
        end: span.end,
        snap,
        y: Math.max(0, int(g.y)),
        parent: bigIds.has(parent) ? parent : null,
        tag: tagIds.has(tag) ? tag : null,
        done: g.done === true,
      };
    });
  const goalIds = new Set(goals.map((g) => g.id));

  const deps: Dep[] = list(r.deps)
    .filter((d) => goalIds.has(str(d.from)) && goalIds.has(str(d.to)) && d.from !== d.to)
    .map((d) => ({ id: str(d.id) || `${str(d.from)}>${str(d.to)}`, from: str(d.from), to: str(d.to) }));

  const markers: Marker[] = list(r.markers)
    .filter((m) => str(m.id))
    .map((m) => ({ id: str(m.id), month: int(m.month), title: str(m.title) }));

  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const items: Item[] = list(r.items)
    .filter((i) => str(i.id) && (i.kind === 'note' || i.kind === 'text' || i.kind === 'emoji'))
    .map((i) => ({
      id: str(i.id),
      kind: i.kind as Item['kind'],
      month: num(i.month),
      y: num(i.y),
      text: str(i.text),
      color: Math.abs(int(i.color)) % 14,
      size: Math.min(900, Math.max(60, num(i.size) || 150)),
    }));

  return { version: 1, goals, bigGoals, deps, markers, tags, items };
}

/** Download the plan as a JSON file. */
export function exportBackup(doc: Doc) {
  const stamp = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `yearly-plan-${stamp}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  try {
    localStorage.setItem(BACKUP_KEY, String(Date.now()));
    localStorage.setItem(EDITS_KEY, '0');
  } catch {
    /* storage unavailable: the reminder just stays on */
  }
}

export async function readBackup(file: File): Promise<Doc> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error('This file could not be read as a backup.');
  }
  return validateDoc(parsed);
}

export function noteEdit() {
  try {
    localStorage.setItem(EDITS_KEY, String(Number(localStorage.getItem(EDITS_KEY) ?? 0) + 1));
    // The reminder clock starts with the first change, not at "never".
    if (!localStorage.getItem(BACKUP_KEY)) localStorage.setItem(BACKUP_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
}

const REMIND_AFTER_MS = 14 * 24 * 3600 * 1000;

/** True when there are changes not in any backup file and two weeks have passed since the last one. */
export function backupDue(): boolean {
  try {
    const edits = Number(localStorage.getItem(EDITS_KEY) ?? 0);
    if (edits < 5) return false;
    const last = Number(localStorage.getItem(BACKUP_KEY) ?? 0);
    return Date.now() - last > REMIND_AFTER_MS;
  } catch {
    return false;
  }
}

/** Ask the browser not to evict our storage under disk pressure. */
export function requestPersistence() {
  navigator.storage?.persisted?.().then((already) => {
    if (!already) navigator.storage.persist?.().catch(() => {});
  }).catch(() => {});
}
