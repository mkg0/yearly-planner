export const FONT = '"Nunito Variable", "Nunito", system-ui, -apple-system, "Segoe UI", sans-serif';

export const C = {
  /** The open canvas: off-white with a grid of small dots, matched to the reference screenshot. */
  bg: '#F6F5F8',
  dot: '#D8D7DE',
  // The greys below all carry the canvas's own faint violet tint (it is
  // #F6F5F8, not a neutral grey), so they sit on it without looking bluish
  // or dirty beside it.
  /** The main row: white, with every other month very lightly shaded instead of ruled lines. */
  lane: '#FFFFFF',
  stripe: '#FAF9FC',
  /** The band of years and months on top of the main row, and its two tones of text. */
  header: '#EFEEF3',
  headInk: '#56545F',
  headMuted: '#878590',
  ink: '#27263A',
  inkSoft: '#5E5C76',
  muted: '#9C9AB0',
  hair: '#E6E5EC',
  accent: '#6C5CE7',
  accentSoft: 'rgba(108, 92, 231, 0.12)',
  today: '#FF5D73',
  /** Arrows between goals: a soft lavender, so thick lines stay gentle. */
  dep: '#B7B3D6',
  /** The pale outline around an arrow, so it reads on a card of any colour. */
  depEdge: '#FFFFFF',
  marker: '#2F3150',
  danger: '#E5484D',
};

export interface Swatch {
  name: string;
  /** Goal card fill, and the tab of a year card. */
  fill: string;
  edge: string;
  /** Text on top of `fill`. */
  ink: string;
  /** A lighter tint for large areas: the inside of a big-goal bar, the month strip of a year card. */
  wash: string;
  /** A stronger tint for a collapsed bar. */
  washStrong: string;
  /** The shade of every other month inside a big-goal bar. */
  stripe: string;
}

/** Blend `over` onto `base` (both #RRGGBB) at `alpha`, as an opaque colour. */
export function premix(base: string, over: string, alpha: number): string {
  const b = parseInt(base.slice(1), 16);
  const o = parseInt(over.slice(1), 16);
  const ch = (shift: number) => Math.round(((o >> shift) & 255) * alpha + ((b >> shift) & 255) * (1 - alpha));
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

// Tints are mixed with white ahead of time so large areas can be painted
// opaque, which is much cheaper than blending them every frame.
function swatch(name: string, fill: string, edge: string, ink: string): Swatch {
  return { name, fill, edge, ink, wash: premix('#FFFFFF', fill, 0.42), washStrong: premix('#FFFFFF', fill, 0.8), stripe: premix('#FFFFFF', fill, 0.6) };
}

export const SWATCHES: Swatch[] = [
  swatch('Sun', '#FFE58A', '#F0C640', '#5A4300'),
  swatch('Peach', '#FFCFB0', '#F4A070', '#6B2C08'),
  swatch('Rose', '#FFC2D6', '#F088AD', '#701537'),
  swatch('Lilac', '#DCCBFF', '#B096F4', '#3A1F8A'),
  swatch('Sky', '#BFE0FF', '#7FB8F4', '#0B3B75'),
  swatch('Mint', '#B4F0D8', '#66D2A9', '#064A34'),
  swatch('Lime', '#DAF29B', '#A8D150', '#374A05'),
  swatch('Stone', '#E5E7EE', '#B9BECC', '#333A47'),
];

/**
 * Colours for goals that belong to no big goal and carry no label. Each such
 * goal gets one of these, so the main row is varied rather than one colour.
 * The fills come from the reference palette; the edge and text colours are
 * darker shades of the same fill.
 */
export const FREE_SWATCHES: Swatch[] = [
  '#FBF79E', '#F9E86E', '#F6B576',
  '#D1F09F', '#B3E65F', '#6AE08D', '#81E7DE',
  '#FBD2F2', '#F89AE7', '#B8ACFB', '#F69E9E',
  '#B2D0FE', '#9CE6FF', '#86B5F9',
].map((fill, i) => swatch('Free ' + i, fill, premix(fill, '#1B1030', 0.2), premix(fill, '#140B26', 0.76)));

/**
 * A loose goal that has just been added and is still being named. It is the
 * grey from the reference palette; the goal takes its own colour once the
 * name is entered.
 */
export const FRESH: Swatch = swatch('New', '#F3F5F7', premix('#F3F5F7', '#1B1030', 0.2), '#56545F');

/**
 * A finished goal: pale pink with rosy text and a fresh green outline. It
 * keeps its full strength; it does not fade.
 */
export const DONE: Swatch = swatch('Done', '#FFE1EA', '#5CC98B', '#8C3A58');
/** What a finished goal shows where its tick was. */
export const DONE_EMOJI = '✅';
/** What it shows instead for a moment, right after being marked done. */
export const CELEBRATE_EMOJI = '🎉';
export const EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

/**
 * Which of those colours a goal gets. It is worked out from the goal's id, so
 * it looks random but never changes for the same goal.
 */
export function freeSwatch(id: string): Swatch {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return FREE_SWATCHES[(hash >>> 0) % FREE_SWATCHES.length];
}

export const font = (weight: number, size: number) => `${weight} ${size}px ${FONT}`;

/** Half-pixel steps keep the browser's font cache warm while zooming. */
export const quantize = (size: number) => Math.round(size * 2) / 2;
