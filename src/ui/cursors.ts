// The pointer, traced from the dart-shaped cursors in the reference
// screenshot: a triangle whose back edge curves inward, light blue with a
// darker blue outline. Drawn as a vector so it stays sharp on any screen.
// A second version carries a small plus bubble, for places where a click
// adds a goal.

const svgCursor = (svg: string, x: number, y: number, fallback: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, ${fallback}`;

const FILL = '#A8C9FB';
const EDGE = '#4674B8';

// Tip at the top-left, then the right point, a curve bowing in towards the
// tip, and the bottom point. Proportions measured from the screenshot.
const DART = `<path d="M4.5 4.5 25.2 12 Q15.4 15.4 12 25.2Z" fill="${FILL}" stroke="${EDGE}" stroke-width="2.3" stroke-linejoin="round"/>`;
const PLUS =
  `<circle cx="24" cy="24.5" r="6.6" fill="${FILL}" stroke="${EDGE}" stroke-width="2"/>` +
  `<path d="M24 21.5v6M21 24.5h6" stroke="${EDGE}" stroke-width="2" stroke-linecap="round"/>`;

/** How large the pointer is drawn, relative to the 30-unit box its shapes are defined in. */
const SCALE = 0.78;

const svg = (box: number, body: string) => {
  const px = Math.round(box * SCALE);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${box} ${box}">${body}</svg>`;
};
const TIP = Math.round(4 * SCALE);

export const CURSOR = {
  arrow: svgCursor(svg(30, DART), TIP, TIP, 'default'),
  add: svgCursor(svg(34, DART + PLUS), TIP, TIP, 'crosshair'),
};

/** Translate the controller's cursor names into CSS, swapping in the drawn pointers. */
export function cursorCss(name: string): string {
  if (name === 'default') return CURSOR.arrow;
  if (name === 'crosshair') return CURSOR.add;
  return name;
}
