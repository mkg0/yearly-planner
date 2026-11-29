import { h, svg, ICON } from './dom';

interface Actions {
  today(): void;
  zoomIn(): void;
  zoomOut(): void;
  search(): void;
  backup(): void;
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? '⌘' : 'Ctrl+';

/** The small control cluster in the bottom-right corner. */
export class Controls {
  private backupBtn: HTMLButtonElement;
  private hint: HTMLElement;

  constructor(root: HTMLElement, actions: Actions) {
    const btn = (label: string, icon: string, run: () => void, text?: string) =>
      h('button', { type: 'button', title: label, 'aria-label': label, onclick: run }, svg(icon), text ? h('span', null, text) : null);

    this.backupBtn = btn('Download a backup file', ICON.download, actions.backup);
    const bar = h(
      'div.controls',
      { role: 'toolbar', 'aria-label': 'Canvas controls' },
      btn('Jump to today (T)', ICON.today, actions.today, 'Today'),
      h('span.sep'),
      btn('Zoom out (−)', ICON.minus, actions.zoomOut),
      btn('Zoom in (+)', ICON.plus, actions.zoomIn),
      h('span.sep'),
      btn(`Search (${MOD}K)`, ICON.search, actions.search, `${MOD}K`),
      h('span.sep'),
      this.backupBtn,
    );
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());

    this.hint = h('div.hint', null, 'Click under the months to add a goal, or drag across them for a longer one. Scroll to move, pinch to zoom.');
    root.append(bar, this.hint);
  }

  /** Show the first-run hint only while the plan is empty. */
  setEmpty(empty: boolean) {
    this.hint.hidden = !empty;
  }

  /** A dot on the backup button when changes have gone a while without a backup. */
  setBackupDue(due: boolean) {
    this.backupBtn.classList.toggle('due', due);
    this.backupBtn.title = due ? 'You have changes that are not in any backup file. Download one' : 'Download a backup file';
  }
}

/** One-line messages at the bottom of the screen, optionally with an action. */
export class Toasts {
  private el: HTMLElement;
  private timer = 0;

  constructor(root: HTMLElement) {
    this.el = h('div.toast', { role: 'status', hidden: true });
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    root.append(this.el);
  }

  show(message: string, action?: { label: string; run: () => void }) {
    window.clearTimeout(this.timer);
    this.el.replaceChildren(h('span', null, message));
    if (action) {
      this.el.append(h('button', { type: 'button', onclick: () => { this.hide(); action.run(); } }, action.label));
    }
    this.el.hidden = false;
    this.timer = window.setTimeout(() => this.hide(), action ? 6000 : 3200);
  }

  hide() {
    window.clearTimeout(this.timer);
    this.el.hidden = true;
  }
}
