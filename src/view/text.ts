const widths = new Map<string, number>();

/** Width of `text` in `fontSpec`. Sets ctx.font as a side effect on a cache miss. */
export function textWidth(ctx: CanvasRenderingContext2D, fontSpec: string, text: string): number {
  const key = fontSpec + '\n' + text;
  let w = widths.get(key);
  if (w === undefined) {
    if (widths.size > 6000) widths.clear();
    ctx.font = fontSpec;
    w = ctx.measureText(text).width;
    widths.set(key, w);
  }
  return w;
}

/**
 * Shorten `text` to fit `maxW`. Uses the full-string width to estimate where
 * to cut instead of measuring repeatedly, which matters while zooming because
 * the available width changes every frame.
 */
export function fitText(ctx: CanvasRenderingContext2D, fontSpec: string, text: string, maxW: number): string {
  if (!text) return '';
  const w = textWidth(ctx, fontSpec, text);
  if (w <= maxW) return text;
  if (maxW < 16) return '';
  const n = Math.floor((text.length * (maxW - 11)) / w);
  if (n < 1) return '';
  return text.slice(0, n).trimEnd() + '…';
}

/**
 * Break `text` into at most `maxLines` lines no wider than `maxW`. Widths are
 * measured per word and cached, so re-wrapping every frame while zooming is
 * only arithmetic. The last line ends in an ellipsis if text is left over.
 */
export function wrapText(ctx: CanvasRenderingContext2D, fontSpec: string, text: string, maxW: number, maxLines: number): string[] {
  const lines: string[] = [];
  const space = textWidth(ctx, fontSpec, ' ');
  const paragraphs = text.split('\n');
  for (let p = 0; p < paragraphs.length; p++) {
    const words = paragraphs[p].split(' ').filter(Boolean);
    let line = '';
    let width = 0;
    for (let i = 0; i < words.length; i++) {
      const w = textWidth(ctx, fontSpec, words[i]);
      if (line && width + space + w > maxW) {
        if (lines.length === maxLines - 1) {
          // out of room: squeeze what is left onto this line and stop
          const rest = [line, ...words.slice(i)].join(' ');
          lines.push(fitText(ctx, fontSpec, rest + (p < paragraphs.length - 1 ? ' …' : ''), maxW));
          return lines;
        }
        lines.push(line);
        line = words[i];
        width = w;
      } else {
        line = line ? line + ' ' + words[i] : words[i];
        width = line === words[i] ? w : width + space + w;
      }
    }
    if (lines.length === maxLines - 1 && p < paragraphs.length - 1) {
      lines.push(fitText(ctx, fontSpec, line + ' …', maxW) || '…');
      return lines;
    }
    lines.push(fitText(ctx, fontSpec, line, maxW));
    if (lines.length >= maxLines) return lines;
  }
  return lines;
}

export interface Fitted {
  /** Font size in pixels. */
  size: number;
  lineH: number;
  lines: string[];
}

const FIT_REF = 16;
const LINE_RATIO = 1.16;
const fitted = new Map<string, Fitted>();

/**
 * Size a piece of text so that all of it fits inside a w × h area: as large
 * as `maxSize` when there is room, wrapping onto more lines and shrinking
 * down to `minSize` when there is not. Text is only ever cut short (with an
 * ellipsis) if it still does not fit at the smallest size.
 *
 * Word widths are measured once at a reference size and scaled, so trying
 * several sizes is plain arithmetic.
 */
export function fitTitle(
  ctx: CanvasRenderingContext2D,
  fontAt: (size: number) => string,
  text: string,
  w: number,
  h: number,
  minSize: number,
  maxSize: number,
): Fitted {
  const key = `${fontAt(0)}|${text}|${Math.round(w)}|${Math.round(h)}|${minSize}|${maxSize}`;
  const hit = fitted.get(key);
  if (hit) return hit;

  const ref = fontAt(FIT_REF);
  // Each line break typed with Enter starts a new paragraph; a paragraph with
  // no words is an empty line.
  const paragraphs = text.split('\n').map((p) => p.split(/[ \t]+/).filter(Boolean));
  const widths = paragraphs.map((words) => words.map((word) => textWidth(ctx, ref, word)));
  const space = textWidth(ctx, ref, ' ');

  /** Wrap at `size`; null if a word is wider than the area or the lines do not fit its height. */
  const wrapAt = (size: number): string[] | null => {
    const k = size / FIT_REF;
    const maxLines = Math.max(1, Math.floor((h + 1) / (size * LINE_RATIO)));
    const lines: string[] = [];
    for (let p = 0; p < paragraphs.length; p++) {
      const words = paragraphs[p];
      let line = '';
      let width = 0;
      for (let i = 0; i < words.length; i++) {
        const ww = widths[p][i] * k;
        if (ww > w) return null;
        if (line && width + space * k + ww > w) {
          lines.push(line);
          line = words[i];
          width = ww;
        } else {
          width = line ? width + space * k + ww : ww;
          line = line ? line + ' ' + words[i] : words[i];
        }
      }
      lines.push(line);
      if (lines.length > maxLines) return null;
    }
    return lines;
  };

  // Largest size that fits, searched in half-pixel steps.
  let lo = 0;
  let hi = Math.max(0, Math.round((maxSize - minSize) * 2));
  let best: Fitted | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const size = minSize + mid / 2;
    const lines = wrapAt(size);
    if (lines) {
      best = { size, lineH: size * LINE_RATIO, lines };
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (!best) {
    // Even the smallest size is too big: show what fits on the lines there are.
    const f = fontAt(minSize);
    const maxLines = Math.max(1, Math.floor((h + 1) / (minSize * LINE_RATIO)));
    best = { size: minSize, lineH: minSize * LINE_RATIO, lines: wrapText(ctx, f, text, w, maxLines) };
  }
  if (fitted.size > 5000) fitted.clear();
  fitted.set(key, best);
  return best;
}

export function clearTextCache() {
  fitted.clear();
  widths.clear();
}
