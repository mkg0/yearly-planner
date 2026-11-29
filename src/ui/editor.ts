import type { Doc, Id } from '../model/types';
import { uid, type Store } from '../model/store';
import type { Camera } from '../view/camera';
import type { Selection, UiState } from '../view/ui-state';
import { FREE_SWATCHES, SWATCHES, type Swatch } from '../view/theme';
import { h } from './dom';

type Target = Exclude<Selection, { kind: 'dep' }>;

/**
 * Where the name field goes and how its text is set, so that it sits exactly
 * on the text it edits. `size`, `lineH` and `h` come from the same fitting
 * rule the canvas draws with, worked out for the text as currently typed.
 */
export interface TextBox {
  x: number;
  /** Top of the block of text. */
  y: number;
  w: number;
  /** Height of the block of text (all its lines). */
  h: number;
  size: number;
  lineH: number;
  weight: number;
  color: string;
  placeholder: string;
  /** The thing is too small to type inside: show the field as a small floating pill instead. */
  float: boolean;
  /** Long names wrap onto more lines (goals and big goals); markers stay on one line. */
  wrap: boolean;
  /** White text on a dark shape (marker flags). */
  dark?: boolean;
  /** Notes and free text are centred on their anchor. */
  align?: 'center';
}

export interface AreaBox {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

interface Hooks {
  /** `text` is what the field currently holds. */
  titleBox(sel: Target, text: string): TextBox | null;
  notesBox(id: Id): AreaBox | null;
  /** Top-left corner for the label / colour row (where the hover buttons sit). */
  rowAnchor(sel: Target): { x: number; y: number } | null;
  /** Typing was finished from the keyboard. */
  dismissed(): void;
  frame(): void;
}

type Mode =
  | { kind: 'title'; sel: Target; isNew: boolean }
  | { kind: 'notes'; id: Id }
  | { kind: 'label'; id: Id }
  | { kind: 'color'; id: Id }
  | { kind: 'noteColor'; id: Id };

/**
 * Editing happens on the canvas itself. This class places a bare text field
 * exactly over the text being changed (a name, or a goal's notes) and keeps it
 * there as the canvas moves. Labels and colours use a slim row of chips in the
 * spot where the hover buttons were.
 */
export class Editor {
  private el: HTMLElement | null = null;
  private mode: Mode | null = null;
  private refreshRow: (() => void) | null = null;

  constructor(
    private root: HTMLElement,
    private store: Store,
    private cam: Camera,
    private ui: UiState,
    private hooks: Hooks,
  ) {}

  get isOpen() {
    return this.el !== null;
  }

  private key(id: Id) {
    return 'edit:' + id;
  }

  private change(id: Id, fn: (doc: Doc) => void) {
    this.store.update(fn, this.key(id));
    this.refreshRow?.();
  }

  private mount(el: HTMLElement, mode: Mode) {
    this.el = el;
    this.mode = mode;
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.ui.editing =
      mode.kind === 'title'
        ? { kind: mode.sel.kind, id: mode.sel.id, field: 'title' }
        : mode.kind === 'notes'
          ? { kind: 'goal', id: mode.id, field: 'notes' }
          : null;
    this.ui.stripHidden = mode.kind === 'label' || mode.kind === 'color' || mode.kind === 'noteColor';
    this.root.append(el);
    this.reposition();
    this.hooks.frame();
  }

  /** The words of a goal, big goal, marker, note or line of text, and a way to change them. */
  private words(doc: Doc, sel: Target): { get(): string; set(v: string): void; notes(): string } | null {
    if (sel.kind === 'item') {
      const it = doc.items.find((o) => o.id === sel.id);
      return it ? { get: () => it.text, set: (v) => { it.text = v; }, notes: () => '' } : null;
    }
    const o =
      sel.kind === 'goal'
        ? doc.goals.find((x) => x.id === sel.id)
        : sel.kind === 'big'
          ? doc.bigGoals.find((x) => x.id === sel.id)
          : doc.markers.find((x) => x.id === sel.id);
    return o ? { get: () => o.title, set: (v) => { o.title = v; }, notes: () => ('notes' in o ? o.notes : '') } : null;
  }

  // ───────────────────────── names ─────────────────────────

  open(sel: Selection, isNew = false) {
    if (sel.kind === 'dep') return;
    this.close();
    const current = this.words(this.store.doc, sel);
    if (!current) return;
    const write = (d: Doc, v: string) => this.words(d, sel)?.set(v);

    // A textarea rather than a one-line input, so a long name can wrap and
    // shrink while it is being typed exactly as it will once it is drawn.
    const input = h('textarea.inline.title', { value: current.get(), rows: 1, spellcheck: false, 'aria-label': sel.kind === 'item' ? 'Text' : 'Name' });
    // Notes and free text can run over several lines; names cannot.
    const multiline = sel.kind === 'item';
    input.addEventListener('input', () => {
      // a name is one paragraph: pasted line breaks become spaces
      if (!multiline && /[\r\n]/.test(input.value)) input.value = input.value.replace(/\s*[\r\n]+\s*/g, ' ');
      this.change(sel.id, (d) => write(d, input.value));
      this.reposition();
    });
    input.addEventListener('keydown', (e) => {
      // In a note or free text Enter starts a new line; Escape (or Cmd/Ctrl+Enter,
      // or clicking away) finishes. In a name, Enter finishes.
      const newLine = multiline && e.key === 'Enter' && !e.metaKey && !e.ctrlKey;
      if (newLine) {
        e.stopPropagation();
      } else if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.finish();
      } else if (e.key === 'Tab' && sel.kind === 'goal' && input.value.trim() && this.hooks.notesBox(sel.id)) {
        // Tab moves on to the notes when the goal is big enough to show them.
        e.preventDefault();
        this.openNotes(sel.id);
      }
    });
    input.addEventListener('blur', () => {
      if (this.el === input) this.close();
    });
    // a goal being named for the first time stays grey until the name is in
    this.ui.creating = isNew && sel.kind === 'goal' ? sel.id : null;
    this.mount(input, { kind: 'title', sel, isNew });
    input.focus({ preventScroll: true });
    input.select();
  }

  // ───────────────────────── notes ─────────────────────────

  openNotes(id: Id) {
    this.close();
    const g = this.store.doc.goals.find((o) => o.id === id);
    if (!g || !this.hooks.notesBox(id)) return;
    const area = h('textarea.inline.notes', { value: g.notes, placeholder: 'Notes', 'aria-label': 'Notes', spellcheck: false });
    area.addEventListener('input', () =>
      this.change(id, (d) => {
        const o = d.goals.find((x) => x.id === id);
        if (o) o.notes = area.value;
      }),
    );
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Enter')) {
        e.preventDefault();
        e.stopPropagation();
        this.finish();
      }
    });
    area.addEventListener('blur', () => {
      if (this.el === area) this.close();
    });
    this.mount(area, { kind: 'notes', id });
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
  }

  // ───────────────────────── labels ─────────────────────────

  /** A row of labels to pick from, a field for a new one, and the label's colour. */
  openLabel(id: Id) {
    this.close();
    if (!this.store.doc.goals.some((o) => o.id === id)) return;
    const find = (d: Doc) => d.goals.find((o) => o.id === id);
    const row = h('div.row-picker', { role: 'group', 'aria-label': 'Label' });
    const chips = h('div.chips');
    const input = h('input', { type: 'text', placeholder: 'New label', 'aria-label': 'New label name', maxLength: 24 });
    const dots = this.swatches(
      () => {
        const tag = find(this.store.doc)?.tag;
        return tag ? (this.store.doc.tags.find((t) => t.id === tag)?.color ?? null) : null;
      },
      (i) =>
        this.change(id, (d) => {
          const t = d.tags.find((o) => o.id === find(d)?.tag);
          if (t) t.color = i;
        }),
    );

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const name = input.value.trim();
        if (!name) return this.finish();
        input.value = '';
        this.change(id, (d) => {
          const g = find(d);
          if (!g) return;
          const existing = d.tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
          if (existing) g.tag = existing.id;
          else {
            const tag = { id: uid(), name, color: d.tags.length % SWATCHES.length };
            d.tags.push(tag);
            g.tag = tag.id;
          }
        });
      }
    });

    this.refreshRow = () => {
      const doc = this.store.doc;
      const cur = find(doc)?.tag ?? null;
      chips.replaceChildren(
        ...doc.tags.map((t) => {
          const sw = SWATCHES[t.color];
          return h(
            'button.chip',
            {
              type: 'button',
              'aria-pressed': String(t.id === cur),
              style: { background: sw.fill, color: sw.ink, borderColor: t.id === cur ? sw.ink : sw.edge },
              onclick: () => {
                // Choosing a label is a complete action; clearing it leaves the row open.
                const clearing = t.id === cur;
                this.change(id, (d) => {
                  const g = find(d);
                  if (g) g.tag = clearing ? null : t.id;
                });
                if (!clearing) this.finish();
              },
            },
            t.name,
          );
        }),
      );
      dots.row.hidden = !cur;
      dots.refresh();
      this.reposition();
    };

    row.append(chips, input, dots.row);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.finish();
      }
    });
    this.mount(row, { kind: 'label', id });
    this.refreshRow();
    input.focus({ preventScroll: true });
  }

  /** The colour of a big goal. */
  openColor(id: Id) {
    this.close();
    if (!this.store.doc.bigGoals.some((o) => o.id === id)) return;
    const row = h('div.row-picker', { role: 'group', 'aria-label': 'Colour' });
    const dots = this.swatches(
      () => this.store.doc.bigGoals.find((o) => o.id === id)?.color ?? null,
      (i) => {
        this.change(id, (d) => {
          const b = d.bigGoals.find((o) => o.id === id);
          if (b) b.color = i;
        });
        this.finish();
      },
    );
    row.append(dots.row);
    row.tabIndex = -1;
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.finish();
      }
    });
    this.mount(row, { kind: 'color', id });
    dots.refresh();
    row.focus({ preventScroll: true });
  }

  /** The colour of a sticky note, from the same palette loose goals use. */
  openNoteColor(id: Id) {
    this.close();
    if (!this.store.doc.items.some((o) => o.id === id)) return;
    const row = h('div.row-picker', { role: 'group', 'aria-label': 'Colour' });
    const dots = this.swatches(
      () => this.store.doc.items.find((o) => o.id === id)?.color ?? null,
      (i) => {
        this.change(id, (d) => {
          const it = d.items.find((o) => o.id === id);
          if (it) it.color = i;
        });
        this.finish();
      },
      FREE_SWATCHES,
    );
    row.append(dots.row);
    row.tabIndex = -1;
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.finish();
      }
    });
    this.mount(row, { kind: 'noteColor', id });
    dots.refresh();
    row.focus({ preventScroll: true });
  }

  private swatches(current: () => number | null, pick: (i: number) => void, palette: Swatch[] = SWATCHES) {
    const row = h('div.swatches', { role: 'radiogroup', 'aria-label': 'Colour' });
    const buttons = palette.map((sw, i) =>
      h('button.swatch', {
        type: 'button',
        role: 'radio',
        title: sw.name,
        'aria-label': sw.name,
        style: { background: sw.fill, borderColor: sw.edge },
        onclick: () => pick(i),
      }),
    );
    row.append(...buttons);
    const refresh = () => {
      const cur = current();
      buttons.forEach((b, i) => b.setAttribute('aria-checked', String(i === cur)));
    };
    return { row, refresh };
  }

  // ───────────────────────── closing ─────────────────────────

  /** Close from the keyboard: also lets go of the selection, so the next click adds something new. */
  private finish() {
    this.close();
    this.hooks.dismissed();
  }

  close() {
    if (!this.el || !this.mode) return;
    const mode = this.mode;
    const el = this.el;
    this.el = null;
    this.mode = null;
    this.refreshRow = null;
    this.ui.editing = null;
    this.ui.creating = null;
    this.ui.stripHidden = false;
    el.remove();

    const doc = this.store.doc;
    if (mode.kind === 'title' && mode.isNew) {
      const words = this.words(doc, mode.sel);
      if (words && !words.get().trim()) {
        // Nothing was typed: the placeholder goes away as if never added.
        this.store.cancelLast();
        this.hooks.frame();
        return;
      }
    }
    if (mode.kind === 'title' && mode.sel.kind === 'item') {
      // blank lines left at the end of a note or text are trimmed off
      const sel = mode.sel;
      const text = this.words(doc, sel)?.get() ?? '';
      if (text !== text.trimEnd()) this.store.update((d) => this.words(d, sel)?.set(text.trimEnd()), this.key(sel.id));
    }
    if (mode.kind === 'label') {
      // Labels nobody uses any more are dropped.
      const used = new Set(doc.goals.map((g) => g.tag));
      if (doc.tags.some((t) => !used.has(t.id))) {
        this.store.update((d) => {
          d.tags = d.tags.filter((t) => used.has(t.id));
        }, this.key(mode.id));
      }
    }
    this.store.seal();
    this.hooks.frame();
  }

  /** Keep the field on top of what it edits. Called every frame while open. */
  reposition() {
    const el = this.el;
    const mode = this.mode;
    if (!el || !mode) return;
    const W = this.cam.width;
    const H = this.cam.height;
    const place = (x: number, y: number) => {
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    };

    if (mode.kind === 'title') {
      const field = el as HTMLTextAreaElement;
      const box = this.hooks.titleBox(mode.sel, field.value);
      el.style.visibility = box ? 'visible' : 'hidden';
      if (!box) return;
      if (field.placeholder !== box.placeholder) field.placeholder = box.placeholder;
      el.classList.toggle('float', box.float);
      el.classList.toggle('dark', !!box.dark);
      el.style.fontSize = box.size + 'px';
      el.style.lineHeight = box.lineH + 'px';
      el.style.fontWeight = String(box.weight);
      el.style.color = box.color;
      el.style.whiteSpace = box.wrap ? 'pre-wrap' : 'pre';
      el.style.textAlign = box.align ?? 'left';
      // A little room above and below, so the tops and tails of letters are
      // not clipped: lines are set tighter than the typeface's full height.
      const pad = box.float ? 0 : 3;
      el.style.padding = box.float ? '' : `${pad}px 0`;
      el.style.height = Math.ceil(box.h) + pad * 2 + 'px';
      // a hair wider than the area, so rounding never wraps a word the canvas keeps on its line
      el.style.width = Math.ceil(box.w) + 1 + 'px';
      const x = box.float ? Math.min(Math.max(6, box.x), W - box.w - 6) : box.x;
      place(x, box.y - pad);
      return;
    }
    if (mode.kind === 'notes') {
      const box = this.hooks.notesBox(mode.id);
      el.style.visibility = box ? 'visible' : 'hidden';
      if (!box) return;
      el.style.width = Math.round(box.w) + 'px';
      el.style.height = Math.round(box.h) + 'px';
      el.style.color = box.color;
      place(box.x, box.y);
      return;
    }
    const sel: Target = mode.kind === 'label' ? { kind: 'goal', id: mode.id } : mode.kind === 'noteColor' ? { kind: 'item', id: mode.id } : { kind: 'big', id: mode.id };
    const at = this.hooks.rowAnchor(sel);
    el.style.visibility = at ? 'visible' : 'hidden';
    if (!at) return;
    const w = el.offsetWidth;
    const ht = el.offsetHeight;
    place(Math.min(Math.max(6, at.x), W - w - 6), Math.min(Math.max(4, at.y), H - ht - 6));
  }
}
