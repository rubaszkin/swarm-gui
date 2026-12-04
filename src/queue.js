// FIFO task queue. Tasks target a specific agent or are auto-assigned
// to the least-recently-used idle agent.

import crypto from 'node:crypto';
import { publish } from './bus.js';
import { listAgents, getAgent } from './agents.js';
import { runTask } from './runner.js';

const pending = []; // {id, prompt, agentId|null, createdAt}
const perAgent = new Map(); // agentId -> Promise chain (serializes runs per agent)
let lastUsed = new Map(); // agentId -> timestamp, for round-robin fairness

export function addTask({ prompt, agentId = null }) {
  if (!prompt || !prompt.trim()) throw Object.assign(new Error('prompt is required'), { status: 400 });
  const task = { id: crypto.randomUUID(), prompt: prompt.trim(), agentId, createdAt: new Date().toISOString() };
  pending.push(task);
  publish('task.queued', { task });
  pump();
  return task;
}

export function listTasks() {
  return pending.slice();
}

function takeNext() {
  if (!pending.length) return null;
  const idxExplicit = pending.findIndex(t => t.agentId && getAgent(t.agentId)?.runtime.status !== 'running');
  const idx = idxExplicit >= 0 ? idxExplicit : pending.findIndex(t => !t.agentId);
  if (idx < 0) return null;
  return pending.splice(idx, 1)[0];
}

// Any agent not currently running can take work; an agent whose last run ended
// in error/stopped is still usable (otherwise auto-assigned tasks queue forever).
function idleAgents() {
  return listAgents().filter(a => a.status !== 'running');
}

function pickAgent(task) {
  if (task.agentId) {
    const a = getAgent(task.agentId);
    return a; // may be null if the agent was removed; handled in pump()
  }
  const idle = idleAgents();
  if (!idle.length) return null;
  idle.sort((a, b) => (lastUsed.get(a.id) || 0) - (lastUsed.get(b.id) || 0));
  return getAgent(idle[0].id);
}

export function pump() {
  let task;
  while ((task = takeNext())) {
    const agent = pickAgent(task);
    if (!agent && task.agentId) { // targeted agent was removed: drop the task, report it
      publish('task.started', { task, agentId: null });
      publish('task.finished', { task, agentId: task.agentId, error: 'target agent not found' });
      continue;
    }
    if (!agent) { pending.unshift(task); break; } // nobody idle; retry later
    const current = task; // capture: `task` is reassigned by the loop
    lastUsed.set(agent.id, Date.now());
    publish('task.started', { task: current, agentId: agent.id });
    const chain = perAgent.get(agent.id) || Promise.resolve();
    perAgent.set(agent.id, chain
      .then(() => runTask(agent, current.prompt))
      .then(() => {
        publish('task.finished', { task: current, agentId: agent.id });
        pump();
      })
      .catch((err) => {
        publish('task.finished', { task: current, agentId: agent.id, error: String(err) });
        pump();
      }));
  }
}
