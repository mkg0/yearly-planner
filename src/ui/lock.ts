import { sendPin, type Gate } from '../model/remote';
import { h } from './dom';

const PIN_MIN = 6;

function clock(seconds: number): string {
  if (seconds >= 3600) {
    const hrs = Math.floor(seconds / 3600);
    const min = Math.ceil((seconds % 3600) / 60);
    return min ? `${hrs} h ${min} min` : `${hrs} h`;
  }
  if (seconds >= 60) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${seconds} s`;
}

/**
 * The lock screen. It covers everything until the PIN has been given, because the server sends
 * nothing of the plan before that. It also handles choosing the PIN the first time.
 */
export class Lock {
  private el: HTMLElement | null = null;
  private timer = 0;

  constructor(private root: HTMLElement) {
    // While locked, keys go to the lock screen only: nothing behind it reacts.
    window.addEventListener(
      'keydown',
      (e) => {
        if (this.el && !(e.target instanceof Node && this.el.contains(e.target))) e.stopImmediatePropagation();
      },
      true,
    );
  }

  get visible() {
    return this.el !== null;
  }

  hide() {
    window.clearInterval(this.timer);
    this.el?.remove();
    this.el = null;
  }

  /** Show the lock for the state in `gate`; `opened` runs once the server has taken the PIN. */
  show(gate: Gate, opened: () => void) {
    this.hide();
    const choosing = !gate.pin;
    const canAct = gate.pin || gate.local;

    const title = h('h1', null, choosing ? 'Choose a PIN' : 'Enter your PIN');
    const text = h('p.text');
    const first = h('input', { type: 'password', inputMode: 'numeric', autocomplete: choosing ? 'new-password' : 'current-password', placeholder: 'PIN', 'aria-label': 'PIN', maxLength: 64 });
    const second = h('input', { type: 'password', inputMode: 'numeric', autocomplete: 'new-password', placeholder: 'PIN again', 'aria-label': 'PIN again', maxLength: 64, hidden: !choosing });
    const error = h('p.error', { role: 'alert' });
    const button = h('button', { type: 'submit' }, choosing ? 'Set the PIN' : 'Unlock');
    const form = h('form', { noValidate: true }, first, second, error, button);
    const card = h('div.lock-card', null, h('div.lock-name', null, 'Yearly Planner'), title, text, form);
    const el = h('div.lock', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Locked' }, card);
    el.addEventListener('pointerdown', (e) => e.stopPropagation());

    const say = (message: string) => {
      error.textContent = message;
    };
    const setBusy = (busy: boolean) => {
      first.disabled = second.disabled = button.disabled = busy;
    };

    /** Count a wait down on screen; the form comes back when it is over. */
    const waitFor = (seconds: number) => {
      window.clearInterval(this.timer);
      let left = seconds;
      setBusy(true);
      const tick = () => {
        if (left <= 0) {
          window.clearInterval(this.timer);
          say('');
          setBusy(false);
          first.focus();
          return;
        }
        say(`Too many wrong tries. Try again in ${clock(left)}.`);
        left--;
      };
      tick();
      this.timer = window.setInterval(tick, 1000);
    };

    const lockedOut = () => {
      form.hidden = true;
      title.textContent = 'Locked';
      text.textContent = 'There were too many wrong tries from other devices, so signing in from them is locked. Enter the PIN on the computer that runs the server to open it again.';
    };

    if (!canAct) {
      form.hidden = true;
      text.textContent = 'No PIN has been chosen yet. Open this page on the computer that runs the server and choose one there, then come back.';
    } else if (gate.locked) {
      lockedOut();
    } else {
      text.textContent = choosing
        ? `Your plan is kept on this computer and shown only to devices that give the PIN. Choose one of at least ${PIN_MIN} digits.`
        : 'Your plan is shown only after the PIN.';
      if (gate.wait) waitFor(gate.wait);
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = first.value.trim();
      if (choosing) {
        if (!/^\d+$/.test(pin) || pin.length < PIN_MIN) return say(`Use at least ${PIN_MIN} digits, and digits only.`);
        if (pin !== second.value.trim()) return say('The two PINs are not the same.');
      } else if (!pin) return;

      setBusy(true);
      say('');
      const answer = await sendPin(choosing ? { set: pin } : { pin });
      if (answer.ok) {
        this.hide();
        opened();
        return;
      }
      setBusy(false);
      first.value = second.value = '';
      first.focus();
      switch (answer.error) {
        case 'wrong':
          say(answer.left > 0 ? `Wrong PIN. ${answer.left} ${answer.left === 1 ? 'try' : 'tries'} left before you have to wait.` : 'Wrong PIN.');
          break;
        case 'wait':
          waitFor(answer.wait);
          break;
        case 'slow':
          say('Too fast. Wait a moment and try again.');
          break;
        case 'locked':
          lockedOut();
          break;
        case 'short':
          say(`Use at least ${PIN_MIN} digits, and digits only.`);
          break;
        case 'unset':
          say('No PIN has been chosen yet. Choose one on the computer that runs the server.');
          break;
        default:
          say('The server cannot be reached. Check that it is running and try again.');
      }
    });

    this.el = el;
    this.root.append(el);
    if (!first.disabled && !form.hidden) first.focus();
  }
}
