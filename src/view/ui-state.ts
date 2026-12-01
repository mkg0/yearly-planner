import type { Id } from '../model/types';
import type { BandId } from '../model/layout';
import type { Span } from '../model/deps';

export type GoalPart = 'body' | 'tick' | 'l' | 'r' | 'link';

/** Buttons that appear beside a goal, big goal or marker under the pointer. */
export type StripButton = 'done' | 'label' | 'snap' | 'notes' | 'color' | 'delete';

export type Selection =
  | { kind: 'goal'; id: Id }
  | { kind: 'big'; id: Id }
  | { kind: 'dep'; id: Id }
  | { kind: 'marker'; id: Id }
  /** A note, text or emoji placed on the canvas. */
  | { kind: 'item'; id: Id };

/** What a click on the canvas does: select things, or place something new. */
export type Tool = 'select' | 'big' | 'note' | 'text' | 'emoji';

export type Hit =
  | { kind: 'goal'; id: Id; part: GoalPart }
  | { kind: 'big'; id: Id; part: 'title' | 'chevron' }
  | { kind: 'dep'; id: Id }
  | { kind: 'marker'; id: Id }
  /** `corner` is set over a selected note's resize handle: 0 top-left, then clockwise. */
  | { kind: 'item'; id: Id; corner?: number }
  | { kind: 'strip'; target: Selection; button: StripButton | null }
  | { kind: 'header'; month: number }
  /** `band` is the row (or big-goal bar) under the pointer, or null for the open canvas. */
  | { kind: 'empty'; band: BandId | null };

/** The outline shown while a drag stretches a new goal across months. */
export interface Ghost {
  band: BandId;
  start: number;
  end: number;
  /** Offset inside the band's content area. */
  y: number;
  /** True while a drag is stretching it across months. */
  stretching?: boolean;
}

/** Transient interface state shared by the input controller and the renderer. */
export interface UiState {
  hover: Hit | null;
  selected: Selection | null;
  ghost: Ghost | null;
  /** Several goals selected together (by dragging a box, or shift-clicking). */
  multi: Set<Id>;
  /** Goals marked done a moment ago, and until when (page clock) each shows its party emoji. */
  celebrating: Map<Id, number>;
  /** The selection box being dragged, in screen pixels. */
  marquee: { x: number; y: number; w: number; h: number } | null;
  /** Where dependents will land if the current drag is released. */
  pushGhosts: Map<Id, Span> | null;
  /** A dependency being drawn from a goal. */
  link: { from: Id; x: number; y: number; target: Id | null; invalid: boolean } | null;
  /** Dependency that stopped the current drag from going earlier. */
  blockedBy: Set<Id> | null;
  dragging: boolean;
  /** What the hover buttons currently belong to, and which one is under the pointer. */
  stripTarget: Selection | null;
  stripHot: StripButton | null;
  /** Hidden while a label or colour row sits in the same spot. */
  stripHidden: boolean;
  /** Text being typed in place; the canvas leaves that text to the input field. */
  editing: { kind: 'goal' | 'big' | 'marker' | 'item'; id: Id; field: 'title' | 'notes' } | null;
  tool: Tool;
  /** The months a big goal being drawn with the big-goal tool will cover. */
  bigGhost: { start: number; end: number } | null;
  /** A goal that was just added and is still being named. It stays grey until that is done. */
  creating: Id | null;
}

export function createUiState(): UiState {
  return {
    hover: null,
    selected: null,
    ghost: null,
    multi: new Set(),
    celebrating: new Map(),
    marquee: null,
    pushGhosts: null,
    link: null,
    blockedBy: null,
    dragging: false,
    stripTarget: null,
    stripHot: null,
    stripHidden: false,
    editing: null,
    tool: 'select',
    creating: null,
    bigGhost: null,
  };
}
