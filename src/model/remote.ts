import type { Doc } from './types';

// Talking to server.js, when the page is served by it. The server gives out nothing of the plan
// without the PIN, so every answer here is either the plan, or "locked" with what the lock
// screen needs to know.

/** True when this page was handed out by server.js (it leaves a mark in the page's head). */
export const serverMode = () => !!document.querySelector('meta[name="yearly-planner-server"]');

const SEND = { 'X-Yearly-Planner': '1', 'Content-Type': 'application/json' };

/** What a device that has not given the PIN is told. */
export interface Gate {
  /** A PIN has been chosen. */
  pin: boolean;
  /** This device is the computer the server runs on. */
  local: boolean;
  /** Seconds to wait before another try is looked at. */
  wait: number;
  /** Signing in from the network is locked until the PIN is given at the server's own computer. */
  locked: boolean;
}

export type Loaded =
  | { kind: 'open'; plan: unknown; broken: boolean; version: string }
  | { kind: 'locked'; gate: Gate }
  | { kind: 'offline' };

const gateOf = (j: Record<string, unknown>): Gate => ({
  pin: j.pin === true,
  local: j.local === true,
  wait: typeof j.wait === 'number' ? j.wait : 0,
  locked: j.locked === true,
});

export async function loadPlan(): Promise<Loaded> {
  try {
    const r = await fetch('api/plan', { headers: { 'X-Yearly-Planner': '1' }, cache: 'no-store' });
    const j = (await r.json()) as Record<string, unknown>;
    if (r.status === 401) return { kind: 'locked', gate: gateOf(j) };
    if (!r.ok) return { kind: 'offline' };
    return { kind: 'open', plan: j.plan ?? null, broken: j.broken === true, version: String(j.version ?? '') };
  } catch {
    return { kind: 'offline' };
  }
}

export type PinAnswer =
  | { ok: true }
  | { ok: false; error: 'wrong' | 'wait' | 'locked' | 'short' | 'unset' | 'slow' | 'offline'; left: number; wait: number };

/** Give the PIN, or (the first time, on the server's own computer) choose one. */
export async function sendPin(body: { pin: string } | { set: string }): Promise<PinAnswer> {
  try {
    const r = await fetch('api/pin', { method: 'POST', headers: SEND, body: JSON.stringify(body) });
    if (r.ok) return { ok: true };
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    const known = ['wrong', 'wait', 'locked', 'short', 'unset', 'slow'] as const;
    const error = known.find((e) => e === j.error) ?? 'offline';
    return { ok: false, error, left: typeof j.left === 'number' ? j.left : 0, wait: typeof j.wait === 'number' ? j.wait : 0 };
  } catch {
    return { ok: false, error: 'offline', left: 0, wait: 0 };
  }
}

export type Saved = { kind: 'saved'; version: string } | { kind: 'changed' } | { kind: 'locked' } | { kind: 'failed' };

/**
 * Save the plan. `version` says which state of the server's file this page last saw; if the
 * file has changed since (another device), the server refuses rather than write over it.
 */
export async function savePlan(doc: Doc, version: string, keepalive = false): Promise<Saved> {
  try {
    const r = await fetch('api/plan', { method: 'PUT', headers: { ...SEND, 'X-Version': version }, body: JSON.stringify(doc), keepalive });
    if (r.status === 409) return { kind: 'changed' };
    if (r.status === 401) return { kind: 'locked' };
    if (!r.ok) return { kind: 'failed' };
    const j = (await r.json()) as Record<string, unknown>;
    return { kind: 'saved', version: String(j.version ?? '') };
  } catch {
    return { kind: 'failed' };
  }
}

/** Forget this device: the next visit asks for the PIN again. */
export async function signOut(): Promise<void> {
  try {
    await fetch('api/signout', { method: 'POST', headers: SEND, body: '{}' });
  } catch {
    /* the cookie simply runs out later */
  }
}
