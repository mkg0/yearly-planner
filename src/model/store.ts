import type { BigGoal, Dep, Doc, Goal, Id, Tag } from './types';
import { computeLayout, type Layout } from './layout';

export interface Index {
  goal: Map<Id, Goal>;
  big: Map<Id, BigGoal>;
  tag: Map<Id, Tag>;
  /** Dependencies touching each goal, in either direction. */
  linked: Map<Id, Dep[]>;
}

export function emptyDoc(): Doc {
  return { version: 1, goals: [], bigGoals: [], deps: [], markers: [], tags: [], items: [] };
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);

const HISTORY_LIMIT = 200;

type Listener = (committed: boolean) => void;

/**
 * Holds the plan. `doc` is the saved truth; `preview` is a temporary version
 * shown while something is being dragged. Documents are never mutated in
 * place, so undo is just a stack of earlier documents.
 */
export class Store {
  doc: Doc = emptyDoc();
  preview: Doc | null = null;
  private undoStack: Doc[] = [];
  private redoStack: Doc[] = [];
  private mergeKey: string | null = null;
  private listeners = new Set<Listener>();
  private indexCache = new WeakMap<Doc, Index>();
  private layoutCache = new WeakMap<Doc, Layout>();

  /** What should be drawn right now. */
  get view(): Doc {
    return this.preview ?? this.doc;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(committed: boolean) {
    for (const fn of this.listeners) fn(committed);
  }

  indexOf(doc: Doc): Index {
    let idx = this.indexCache.get(doc);
    if (!idx) {
      idx = { goal: new Map(), big: new Map(), tag: new Map(), linked: new Map() };
      for (const g of doc.goals) idx.goal.set(g.id, g);
      for (const b of doc.bigGoals) idx.big.set(b.id, b);
      for (const t of doc.tags) idx.tag.set(t.id, t);
      for (const d of doc.deps) {
        for (const id of [d.from, d.to]) {
          const list = idx.linked.get(id);
          if (list) list.push(d);
          else idx.linked.set(id, [d]);
        }
      }
      this.indexCache.set(doc, idx);
    }
    return idx;
  }

  layoutOf(doc: Doc): Layout {
    let lay = this.layoutCache.get(doc);
    if (!lay) {
      lay = computeLayout(doc);
      this.layoutCache.set(doc, lay);
    }
    return lay;
  }

  get index(): Index {
    return this.indexOf(this.view);
  }

  get layout(): Layout {
    return this.layoutOf(this.view);
  }

  /** Load a document without recording history (startup). */
  load(doc: Doc) {
    this.doc = doc;
    this.preview = null;
    this.undoStack = [];
    this.redoStack = [];
    this.mergeKey = null;
    this.emit(false);
  }

  /**
   * Change the plan. Consecutive updates sharing a `mergeKey` (typing in the
   * same field, nudging the same goal) collapse into a single undo step.
   */
  update(fn: (draft: Doc) => void, mergeKey?: string) {
    const next = structuredClone(this.doc);
    fn(next);
    if (!(mergeKey && mergeKey === this.mergeKey)) {
      this.undoStack.push(this.doc);
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    }
    this.mergeKey = mergeKey ?? null;
    this.redoStack.length = 0;
    this.doc = next;
    this.preview = null;
    this.emit(true);
  }

  /** Stop merging further updates into the current undo step. */
  seal() {
    this.mergeKey = null;
  }

  /** Throw away the latest step entirely (e.g. a new goal left untitled). */
  cancelLast() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.doc = prev;
    this.preview = null;
    this.mergeKey = null;
    this.emit(true);
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(this.doc);
    this.doc = prev;
    this.preview = null;
    this.mergeKey = null;
    this.emit(true);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.doc);
    this.doc = next;
    this.preview = null;
    this.mergeKey = null;
    this.emit(true);
    return true;
  }

  setPreview(doc: Doc | null) {
    if (this.preview === doc) return;
    this.preview = doc;
    this.emit(false);
  }
}
