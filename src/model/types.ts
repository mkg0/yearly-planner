export type Id = string;

/** Granularity of a goal in months: 1 = month, 3 = quarter, 12 = year. */
export type Snap = 1 | 3 | 12;

export interface Goal {
  id: Id;
  title: string;
  notes: string;
  /** Inclusive month indices (year * 12 + month). Always aligned to `snap`. */
  start: number;
  end: number;
  snap: Snap;
  /** Vertical offset from the top of its band's content area, in world units. */
  y: number;
  /** Big goal this belongs to, or null for the free row. */
  parent: Id | null;
  tag: Id | null;
  done: boolean;
}

export interface BigGoal {
  id: Id;
  title: string;
  notes: string;
  /** Index into the swatch palette. */
  color: number;
  /** Only used while the big goal has no sub-goals. */
  start: number;
  end: number;
  collapsed: boolean;
}

export interface Dep {
  id: Id;
  /** `from` must happen before `to`. */
  from: Id;
  to: Id;
}

export interface Marker {
  id: Id;
  month: number;
  title: string;
}

/** A label + colour shared by a group of goals. */
export interface Tag {
  id: Id;
  name: string;
  color: number;
}

/**
 * Something placed freely on the canvas: a sticky note, a line of text, or an
 * emoji. It is anchored by its centre, at a (fractional) month and a height.
 */
export interface Item {
  id: Id;
  kind: 'note' | 'text' | 'emoji';
  month: number;
  y: number;
  /** The note's or text's words; for an emoji, the emoji itself. */
  text: string;
  /** Index into the palette of free colours (notes only). */
  color: number;
  /** Side length of a note, in world units (notes only). */
  size: number;
}

export interface Doc {
  version: 1;
  goals: Goal[];
  /** Array order is the top-to-bottom order of the bars. */
  bigGoals: BigGoal[];
  deps: Dep[];
  markers: Marker[];
  tags: Tag[];
  items: Item[];
}
