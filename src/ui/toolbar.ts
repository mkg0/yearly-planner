import type { Tool } from '../view/ui-state';
import { h } from './dom';

interface Actions {
  /** The menu button: opens search and commands. */
  menu(): void;
  tool(tool: Tool, emoji?: string): void;
  undo(): void;
  redo(): void;
}

const icon = (body: string) => {
  const span = document.createElement('span');
  span.className = 'ico';
  span.innerHTML = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  return span;
};

/** Two small hand-drawn stars that sit beside the app's name. */
const sparkle = () => {
  const span = document.createElement('span');
  span.className = 'sparkle';
  span.innerHTML =
    '<svg width="22" height="24" viewBox="0 0 22 24" aria-hidden="true">' +
    '<path d="M8 3.5c.7 3.6 2.2 5.2 5.8 6-3.6.8-5.1 2.4-5.8 6-.7-3.6-2.2-5.2-5.8-6 3.6-.8 5.1-2.4 5.8-6Z" fill="#F2C94C"/>' +
    '<path d="M16.6 13.4c.4 2 1.2 2.9 3.2 3.3-2 .4-2.8 1.3-3.2 3.3-.4-2-1.2-2.9-3.2-3.3 2-.4 2.8-1.3 3.2-3.3Z" fill="#FF5D73"/>' +
    '</svg>';
  return span;
};

const ICONS = {
  menu: '<path d="M4 6h12M4 10h12M4 14h12"/>',
  select: '<path d="M4.5 3.8 16.2 8 Q10.7 10 8.6 15.8Z" fill="currentColor"/>',
  big: '<rect x="3" y="4.5" width="14" height="11" rx="3.2"/><path d="M6.2 8.6h3.6M6.2 11.6h7.2"/>',
  note: '<path d="M4 4h12v7.5L11.5 16H4z"/><path d="M11.5 16v-4.5H16"/>',
  text: '<path d="M5 5.5h10M10 5.5v9.5M8 15h4"/>',
  emoji: '<circle cx="10" cy="10" r="6.5"/><path d="M7.5 11.5c.6 1 1.5 1.6 2.5 1.6s1.9-.6 2.5-1.6"/><circle cx="7.8" cy="8.5" r=".7" fill="currentColor" stroke="none"/><circle cx="12.2" cy="8.5" r=".7" fill="currentColor" stroke="none"/>',
  undo: '<path d="M7.5 5.5 4 9l3.5 3.5"/><path d="M4.5 9H12a3.5 3.5 0 0 1 0 7H9.5"/>',
  redo: '<path d="M12.5 5.5 16 9l-3.5 3.5"/><path d="M15.5 9H8a3.5 3.5 0 0 0 0 7h2.5"/>',
};

const EMOJIS = ['⭐', '💖', '🎯', '🚀', '🔥', '🎉', '🌱', '🌸', '🍀', '🌈', '☕', '📚', '✈️', '🏠', '💪', '🏆', '💡', '📌', '⏰', '😀', '😍', '🥳', '🤔', '😴'];

/**
 * The app's name in the top-left corner, and below it the tools: select,
 * note, text and emoji, then undo and redo in a separate pill.
 */
export class Toolbar {
  private toolButtons = new Map<Tool, HTMLButtonElement>();
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;
  private tray: HTMLElement;

  constructor(root: HTMLElement, private actions: Actions) {
    const button = (label: string, body: string, run: () => void) =>
      h('button', { type: 'button', title: label, 'aria-label': label, onclick: run }, icon(body));

    const bar = h(
      'div.appbar',
      null,
      button('Menu and search', ICONS.menu, () => actions.menu()),
      h('span.name', null, 'Yearly Planner'),
      sparkle(),
    );

    const tool = (name: Tool, label: string, body: string, run: () => void) => {
      const b = button(label, body, run);
      b.setAttribute('aria-pressed', 'false');
      this.toolButtons.set(name, b);
      return b;
    };
    const tools = h(
      'div.tools',
      { role: 'toolbar', 'aria-label': 'Tools', 'aria-orientation': 'vertical' },
      tool('select', 'Select and move', ICONS.select, () => this.pick('select')),
      tool('big', 'Big goal: drag across the months it should cover', ICONS.big, () => this.pick('big')),
      tool('note', 'Sticky note: click the canvas to place one', ICONS.note, () => this.pick('note')),
      tool('text', 'Text: click the canvas to place it', ICONS.text, () => this.pick('text')),
      tool('emoji', 'Emoji: choose one, then click the canvas', ICONS.emoji, () => this.toggleTray()),
    );

    this.undoBtn = button('Undo', ICONS.undo, () => actions.undo());
    this.redoBtn = button('Redo', ICONS.redo, () => actions.redo());
    const history = h('div.tools', { role: 'toolbar', 'aria-label': 'History', 'aria-orientation': 'vertical' }, this.undoBtn, this.redoBtn);

    this.tray = h(
      'div.tray',
      { role: 'menu', 'aria-label': 'Choose an emoji', hidden: true },
      ...EMOJIS.map((e) =>
        h('button', { type: 'button', role: 'menuitem', 'aria-label': e, onclick: () => { this.tray.hidden = true; actions.tool('emoji', e); } }, e),
      ),
    );

    const side = h('div.side', null, tools, history, this.tray);
    for (const el of [bar, side]) el.addEventListener('pointerdown', (e) => e.stopPropagation());
    root.append(bar, side);
    this.setTool('select');
    this.setHistory(false, false);
  }

  private pick(tool: Tool) {
    this.tray.hidden = true;
    this.actions.tool(tool);
  }

  private toggleTray() {
    this.tray.hidden = !this.tray.hidden;
    if (this.tray.hidden) this.actions.tool('select');
  }

  /** Show which tool is active. */
  setTool(tool: Tool) {
    for (const [name, b] of this.toolButtons) b.setAttribute('aria-pressed', String(name === tool));
    if (tool !== 'emoji') this.tray.hidden = true;
  }

  setHistory(canUndo: boolean, canRedo: boolean) {
    this.undoBtn.disabled = !canUndo;
    this.redoBtn.disabled = !canRedo;
  }
}
