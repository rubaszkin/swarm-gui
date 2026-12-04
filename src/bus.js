// In-process pub/sub + Server-Sent Events fan-out.

const listeners = new Set();
const recentEvents = []; // ring buffer replayed to late-connecting SSE clients
const REPLAY_MAX = 200;

export function publish(type, data) {
  const event = { type, data, at: new Date().toISOString() };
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
