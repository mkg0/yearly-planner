import type { Store } from '../model/store';
import { formatSpan, MONTHS_SHORT, monthOf, yearOf } from '../model/time';
import { h, svg, ICON } from './dom';

export interface Command {
  label: string;
  /** Keyboard shortcut shown on the right, if any. */
  hint?: string;
  run(): void;
  /** Hide the command when it does not apply right now. */
  when?(): boolean;
}

interface Item {
  label: string;
  detail: string;
  run(): void;
}

interface Nav {
  goal(id: string): void;
  big(id: string): void;
  marker(id: string): void;
  item(id: string): void;
}

const MAX_RESULTS = 9;

/** Cmd+K: find a goal and glide to it, or run a command. */
export class Palette {
  private el: HTMLElement | null = null;
  private items: Item[] = [];
  private active = 0;
  private list!: HTMLElement;

  constructor(
    private root: HTMLElement,
    private store: Store,
    private nav: Nav,
    private commands: Command[],
    private onClose: () => void,
  ) {}

  get isOpen() {
    return this.el !== null;
  }

  toggle() {
    if (this.el) this.close();
    else this.open();
  }

  open() {
    if (this.el) return;
    const input = h('input', { type: 'text', placeholder: 'Find a goal, or type a command', 'aria-label': 'Find a goal, or type a command', spellcheck: false });
    this.list = h('div.results', { role: 'listbox' });
    this.el = h('div.palette', { role: 'dialog', 'aria-label': 'Search' }, h('div.field', null, svg(ICON.search), input), this.list);
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('input', () => this.search(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = this.items.length;
        if (n) this.setActive((this.active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.runItem(this.items[this.active]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    input.addEventListener('blur', () => setTimeout(() => this.el && !this.el.contains(document.activeElement) && this.close(), 0));
    this.root.append(this.el);
    this.search('');
    input.focus();
  }

  close() {
    if (!this.el) return;
    this.el.remove();
    this.el = null;
    this.onClose();
  }

  private runItem(item: Item | undefined) {
    if (!item) return;
    this.close();
    item.run();
  }

  private setActive(i: number) {
    this.active = i;
    [...this.list.children].forEach((c, n) => c.setAttribute('aria-selected', String(n === i)));
    this.list.children[i]?.scrollIntoView({ block: 'nearest' });
  }

  private search(raw: string) {
    const q = raw.trim().toLowerCase();
    const doc = this.store.doc;
    const found: (Item & { rank: number })[] = [];

    if (q) {
      const rank = (title: string, notes = '') => {
        const t = title.toLowerCase();
        if (t.startsWith(q)) return 0;
        if (t.includes(q)) return 1;
        if (notes.toLowerCase().includes(q)) return 2;
        return -1;
      };
      for (const b of doc.bigGoals) {
        const r = rank(b.title, b.notes);
        if (r >= 0) found.push({ rank: r, label: b.title || 'Untitled big goal', detail: 'Big goal', run: () => this.nav.big(b.id) });
      }
      for (const g of doc.goals) {
        const r = rank(g.title, g.notes);
        if (r >= 0) found.push({ rank: r, label: g.title || 'Untitled goal', detail: formatSpan(g.start, g.end, g.snap), run: () => this.nav.goal(g.id) });
      }
      for (const m of doc.markers) {
        const r = rank(m.title);
        if (r >= 0) found.push({ rank: r, label: m.title || 'Marker', detail: `Marker, ${MONTHS_SHORT[monthOf(m.month)]} ${yearOf(m.month)}`, run: () => this.nav.marker(m.id) });
      }
      for (const it of doc.items) {
        if (it.kind === 'emoji') continue;
        const r = rank(it.text);
        if (r >= 0) found.push({ rank: r, label: it.text, detail: it.kind === 'note' ? 'Note' : 'Text', run: () => this.nav.item(it.id) });
      }
      found.sort((a, b) => a.rank - b.rank);
    }

    const commands: Item[] = this.commands
      .filter((c) => (!c.when || c.when()) && (!q || c.label.toLowerCase().includes(q)))
      .map((c) => ({ label: c.label, detail: c.hint ?? '', run: c.run }));

    this.items = [...found.slice(0, MAX_RESULTS), ...commands];
    this.active = 0;
    if (!this.items.length) {
      this.list.replaceChildren(h('div.none', null, `Nothing in your plan matches “${raw.trim()}”.`));
      return;
    }
    this.list.replaceChildren(
      ...this.items.map((item, i) =>
        h(
          'div.result',
          {
            role: 'option',
            'aria-selected': String(i === 0),
            onpointermove: () => this.active !== i && this.setActive(i),
            onclick: () => this.runItem(item),
          },
          h('span.label', null, item.label),
          h('span.detail', null, item.detail),
        ),
      ),
    );
  }
}
