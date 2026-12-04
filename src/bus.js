// In-process pub/sub + Server-Sent Events fan-out.

import crypto from 'node:crypto';

const listeners = new Set();
// seq lets clients drop events they already applied (SSE replay on reconnect);
// boot changes on every server start so clients know to reset their seq.
export const BOOT = crypto.randomUUID();
let seq = 0;
export const currentSeq = () => seq;
const recentEvents = []; // ring buffer replayed to late-connecting SSE clients
const REPLAY_MAX = 200;

export function publish(type, data) {
  const event = { seq: ++seq, boot: BOOT, type, data, at: new Date().toISOString() };
  recentEvents.push(event);
  if (recentEvents.length > REPLAY_MAX) recentEvents.shift();
  for (const fn of listeners) {
    try { fn(event); } catch { /* ignore broken listener */ }
  }
  return event;
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function replay() {
  return recentEvents.slice();
}
