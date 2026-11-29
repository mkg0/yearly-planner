/** Height on screen of the band of years and months above the main row. */
export const HEADER_H = 58;
/** Pixels per month: 3 shows ~30 years on a laptop screen, 640 shows about two months. */
export const PPM_MIN = 3;
export const PPM_MAX = 640;

/** The canvas is free in every direction; this only keeps numbers sane. */
const Y_LIMIT = 60_000;

/**
 * Vertical pixels per world unit at a given zoom. Zooming in past the normal
 * level scales rows as much as months, so goals gain room for their details.
 * Zooming out shrinks rows only gently, so thirty years stay readable.
 */
export function syFor(ppm: number): number {
  return ppm >= 150 ? ppm / 150 : Math.max(0.5, Math.pow(ppm / 150, 0.45));
}

const X_MIN = 1900 * 12;
const X_MAX = 2200 * 12;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

interface Flight {
  t: number;
  dur: number;
  cx0: number;
  cy0: number;
  lz0: number;
  cx1: number;
  cy1: number;
  lz1: number;
  bump: number;
}

/**
 * Maps the plan onto the screen. Horizontally one world unit is a month and
 * `ppm` is the zoom. Vertically the scale follows the zoom only gently, so
 * rows stay readable when thirty years are on screen.
 */
export class Camera {
  /** Month coordinate at the left edge of the screen. */
  x = 0;
  /** World y at the top edge of the screen. */
  y = -170;
  ppm = 130;
  width = 1;
  height = 1;
  /** Called once when a flyTo finishes. */
  onArrive: (() => void) | null = null;

  private flight: Flight | null = null;
  private zoomTarget: { ppm: number; sx: number; sy: number } | null = null;
  private vel: { vx: number; vy: number } | null = null;

  /** Vertical pixels per world unit. */
  get sy(): number {
    return syFor(this.ppm);
  }

  mx(month: number): number {
    return (month - this.x) * this.ppm;
  }

  wy(worldY: number): number {
    return (worldY - this.y) * this.sy;
  }

  monthAt(sx: number): number {
    return this.x + sx / this.ppm;
  }

  worldYAt(sy: number): number {
    return this.y + sy / this.sy;
  }

  get centerMonth(): number {
    return this.x + this.width / 2 / this.ppm;
  }

  get centerY(): number {
    return this.y + this.height / 2 / this.sy;
  }

  private constrain() {
    this.ppm = clamp(this.ppm, PPM_MIN, PPM_MAX);
    const visM = this.width / this.ppm;
    this.x = clamp(this.x, X_MIN - visM / 2, X_MAX - visM / 2);
    this.y = clamp(this.y, -Y_LIMIT, Y_LIMIT);
  }

  panBy(dx: number, dy: number) {
    this.x -= dx / this.ppm;
    this.y -= dy / this.sy;
    this.constrain();
  }

  /** Zoom by `factor`, keeping the point under (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number) {
    const m = this.monthAt(sx);
    const wy = this.worldYAt(sy);
    this.ppm = clamp(this.ppm * factor, PPM_MIN, PPM_MAX);
    this.x = m - sx / this.ppm;
    this.y = wy - sy / this.sy;
    this.constrain();
  }

  /** Smoothed zoom for stepped input (mouse wheel, keyboard, buttons). */
  zoomToward(sx: number, sy: number, factor: number) {
    this.onArrive = null;
    this.flight = null;
    this.vel = null;
    const base = this.zoomTarget?.ppm ?? this.ppm;
    this.zoomTarget = { ppm: clamp(base * factor, PPM_MIN, PPM_MAX), sx, sy };
  }

  /** Keep gliding after a drag is released. Velocity in px per ms. */
  fling(vx: number, vy: number) {
    this.vel = { vx, vy };
  }

  /** Cancel any motion in progress (the user grabbed the canvas). */
  stop() {
    this.onArrive = null;
    this.flight = null;
    this.zoomTarget = null;
    this.vel = null;
  }

  get moving(): boolean {
    return !!(this.flight || this.zoomTarget || this.vel);
  }

  /** Glide so that (month, worldY) is centred, optionally at a new zoom. */
  flyTo(target: { month: number; worldY?: number; ppm?: number }, duration = 520) {
    this.onArrive = null;
    this.zoomTarget = null;
    this.vel = null;
    const ppm1 = clamp(target.ppm ?? this.ppm, PPM_MIN, PPM_MAX);
    const cx0 = this.centerMonth;
    const cy0 = this.centerY;
    const screens = (Math.abs(target.month - cx0) * Math.min(this.ppm, ppm1)) / this.width;
    this.flight = {
      t: 0,
      dur: duration + Math.min(380, screens * 60),
      cx0,
      cy0,
      lz0: Math.log(this.ppm),
      cx1: target.month,
      cy1: target.worldY ?? cy0,
      lz1: Math.log(ppm1),
      // Pull back mid-flight on long trips so the journey is readable.
      bump: screens > 1.5 ? Math.min(1.5, Math.log(screens / 1.5) * 0.55) : 0,
    };
  }

  /** Advance animations by `dt` ms. Returns true while something is moving. */
  tick(dt: number): boolean {
    let active = false;

    if (this.flight) {
      const f = this.flight;
      f.t = Math.min(1, f.t + dt / f.dur);
      const e = easeInOut(f.t);
      const lz = f.lz0 + (f.lz1 - f.lz0) * e - f.bump * Math.sin(Math.PI * f.t);
      this.ppm = clamp(Math.exp(lz), PPM_MIN, PPM_MAX);
      const cx = f.cx0 + (f.cx1 - f.cx0) * e;
      const cy = f.cy0 + (f.cy1 - f.cy0) * e;
      this.x = cx - this.width / 2 / this.ppm;
      this.y = cy - this.height / 2 / this.sy;
      this.constrain();
      if (f.t >= 1) {
        this.flight = null;
        const arrived = this.onArrive;
        this.onArrive = null;
        arrived?.();
      } else active = true;
    }

    if (this.zoomTarget) {
      const z = this.zoomTarget;
      const k = 1 - Math.exp(-dt / 55);
      const ratio = z.ppm / this.ppm;
      if (Math.abs(Math.log(ratio)) < 0.003) {
        this.zoomAt(z.sx, z.sy, ratio);
        this.zoomTarget = null;
      } else {
        this.zoomAt(z.sx, z.sy, Math.pow(ratio, k));
        active = true;
      }
    }

    if (this.vel) {
      const v = this.vel;
      this.panBy(v.vx * dt, v.vy * dt);
      const decay = Math.exp(-dt / 240);
      v.vx *= decay;
      v.vy *= decay;
      if (Math.hypot(v.vx, v.vy) < 0.02) this.vel = null;
      else active = true;
    }

    return active;
  }
}
