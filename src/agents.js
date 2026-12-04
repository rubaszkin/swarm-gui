// Agent registry: CRUD + JSON persistence + runtime status.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CLI_TYPES = ['claude', 'agy', 'vibe', 'custom'];

const DATA_DIR = path.resolve('data');
const STORE_FILE = path.join(DATA_DIR, 'agents.json');

/** @type {Map<string, object>} */
const agents = new Map();

function persist() {
  const list = [...agents.values()].map(({ runtime, ...rest }) => rest);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STORE_FILE, JSON.stringify(list, null, 2));
}

export function loadAgents() {
  try {
    const list = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    for (const a of list) {
      agents.set(a.id, { ...a, runtime: { status: 'idle', proc: null, task: null } });
    }
  } catch { /* no store yet */ }
}

export function listAgents() {
  return [...agents.values()].map(a => publicView(a));
}

export function getAgent(id) {
  return agents.get(id) || null;
}

export function publicView(a) {
  return {
    id: a.id,
    name: a.name,
    cli: a.cli,
    model: a.model || null,
    cwd: a.cwd || null,
    role: a.role || null,
    roleDescription: a.roleDescription || null,
    autoApprove: !!a.autoApprove,
    command: a.command || null,
    status: a.runtime.status,
    currentTask: a.runtime.task ? { prompt: a.runtime.task.prompt, startedAt: a.runtime.task.startedAt } : null,
    createdAt: a.createdAt,
  };
}

export function createAgent({ name, cli, model, cwd, autoApprove, command, role = null, roleDescription = null }) {
  if (!name || typeof name !== 'string') throw httpError(400, 'name is required');
  if (!CLI_TYPES.includes(cli)) throw httpError(400, `cli must be one of ${CLI_TYPES.join(', ')}`);
  if (cli === 'custom' && !command) throw httpError(400, 'custom cli requires a command template');
  const agent = {
    id: crypto.randomUUID(),
    name: name.trim(),
    cli,
    model: model || null,
    cwd: cwd || null,
    role,
    roleDescription,
    autoApprove: !!autoApprove,
    command: command || null,
    createdAt: new Date().toISOString(),
    runtime: { status: 'idle', proc: null, task: null },
  };
  agents.set(agent.id, agent);
  persist();
  return agent;
}

/** Upsert one agent per roster role (role agents run in the project cwd). */
export function syncRoleAgents(roster, projectPath) {
  const synced = [];
  for (const role of roster) {
    let existing = [...agents.values()].find((a) => a.role === role.name);
    if (existing) {
      if (existing.runtime.status !== 'running') {
        existing.roleDescription = role.description;
        if (!existing.model && role.model) existing.model = role.model;
        if (!existing.cwd) existing.cwd = projectPath;
      }
      synced.push(existing);
    } else {
      const agent = createAgent({
        name: role.name,
        cli: 'claude',
        model: role.model,
        cwd: projectPath,
        role: role.name,
        roleDescription: role.description,
      });
      synced.push(agent);
    }
  }
  return synced;
}

export function updateAgent(id, patch) {
  const a = agents.get(id);
  if (!a) throw httpError(404, 'agent not found');
  if (a.runtime.status === 'running') throw httpError(409, 'stop the agent before editing');
  // validate everything before mutating, so a rejected PATCH changes nothing
  if (patch.cli !== undefined && !CLI_TYPES.includes(patch.cli)) throw httpError(400, `cli must be one of ${CLI_TYPES.join(', ')}`);
  if (patch.name !== undefined && (typeof patch.name !== 'string' || !patch.name.trim())) throw httpError(400, 'name is required');
  const nextCli = patch.cli ?? a.cli;
  const nextCommand = patch.command !== undefined ? patch.command : a.command;
  if (nextCli === 'custom' && !nextCommand) throw httpError(400, 'custom cli requires a command template');
  for (const key of ['name', 'model', 'cwd', 'command']) {
    if (patch[key] !== undefined) a[key] = key === 'name' ? patch.name.trim() : patch[key];
  }
  if (patch.autoApprove !== undefined) a.autoApprove = !!patch.autoApprove;
  if (patch.cli !== undefined) a.cli = patch.cli;
  if (patch.roleDescription !== undefined) a.roleDescription = patch.roleDescription;
  persist();
  return a;
}

export function deleteAgent(id) {
  const a = agents.get(id);
  if (!a) throw httpError(404, 'agent not found');
  if (a.runtime.status === 'running') throw httpError(409, 'stop the agent before deleting');
  agents.delete(id);
  persist();
}

export function setStatus(agent, status, task = null) {
  agent.runtime.status = status;
  agent.runtime.task = task;
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}
