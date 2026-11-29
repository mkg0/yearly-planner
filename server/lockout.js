// What happens when PINs are guessed wrong. Kept apart from the server so the rules can be read,
// and tested, on their own.
//
// The rules, on purpose harsh:
//   - 3 wrong tries are let through. Every wrong try after that starts a wait before the next
//     one is even looked at: 5 minutes, then 30 minutes, 2 hours, 12 hours, and 24 hours from then on.
//   - Waits are remembered in a file, so restarting the server does not clear them.
//   - Wrong tries are only forgotten when the right PIN is given. They never fade with time.
//   - From the network, the 10th wrong try locks signing in from the network altogether. Only
//     giving the right PIN on the computer that runs the server opens it again.

export const FREE_TRIES = 3;
/** Seconds to wait after the 3rd, 4th, 5th... wrong try. The last one applies to every try after it. */
export const WAITS = [5 * 60, 30 * 60, 2 * 3600, 12 * 3600, 24 * 3600];
/** Wrong tries from the network after which signing in from the network is locked. */
export const HARD_LOCK = 10;
/** Tries closer together than this are turned away unlooked-at, whatever they hold. */
export const MIN_GAP_MS = 2000;

export const fresh = () => ({ n: 0, until: 0, locked: false });

/** Seconds still to wait before another try is looked at. */
export const waitLeft = (f, now) => Math.max(0, Math.ceil((f.until - now) / 1000));

/**
 * The count after one more try, written down BEFORE the try is checked, so that many tries sent
 * at once cannot slip past the limit together. A right PIN wipes it (see `fresh`).
 * `canLock` is true for tries from the network.
 */
export function afterTry(f, now, canLock) {
  const n = f.n + 1;
  const over = n - FREE_TRIES;                       // 0 at the last free try
  const wait = over >= 0 ? WAITS[Math.min(over, WAITS.length - 1)] : 0;
  return { n, until: wait ? now + wait * 1000 : f.until, locked: f.locked || (canLock && n >= HARD_LOCK) };
}

/** Free tries left before waits begin. */
export const triesLeft = f => Math.max(0, FREE_TRIES - f.n);
