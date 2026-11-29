import type { Snap } from './types';

export const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const monthIndex = (year: number, month: number) => year * 12 + month;
export const yearOf = (m: number) => Math.floor(m / 12);
export const monthOf = (m: number) => ((m % 12) + 12) % 12;
export const quarterOf = (m: number) => Math.floor(monthOf(m) / 3) + 1;

export const snapFloor = (m: number, snap: number) => Math.floor(m / snap) * snap;
export const snapRound = (m: number, snap: number) => Math.round(m / snap) * snap;

/** The current moment as a fractional month index. */
export function nowMonthFloat(date = new Date()): number {
  const y = date.getFullYear();
  const m = date.getMonth();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  return monthIndex(y, m) + (date.getDate() - 1 + date.getHours() / 24) / daysInMonth;
}

function unitLabel(m: number, snap: Snap, withYear: boolean): string {
  const y = yearOf(m);
  if (snap === 12) return String(y);
  if (snap === 3) return withYear ? `Q${quarterOf(m)} ${y}` : `Q${quarterOf(m)}`;
  return withYear ? `${MONTHS_SHORT[monthOf(m)]} ${y}` : MONTHS_SHORT[monthOf(m)];
}

/** "Mar – Jun 2027", "Q1 2028", "2029 – 2031", … */
export function formatSpan(start: number, end: number, snap: Snap): string {
  const single = end - start < snap;
  if (single) return unitLabel(start, snap, true);
  if (snap === 12) return `${yearOf(start)} – ${yearOf(end)}`;
  const sameYear = yearOf(start) === yearOf(end);
  return `${unitLabel(start, snap, !sameYear)} – ${unitLabel(end, snap, true)}`;
}

/** Widen a span so both ends sit on `snap` boundaries. */
export function alignSpan(start: number, end: number, snap: Snap): { start: number; end: number } {
  const s = snapFloor(start, snap);
  const e = snapFloor(end, snap) + snap - 1;
  return { start: s, end: e };
}
