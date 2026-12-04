// Sworm GUI — local server: REST API + SSE events + static dashboard.
// Zero dependencies; run with `npm start` and open http://localhost:3777

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { publish, subscribe, replay, currentSeq, BOOT } from './src/bus.js';
import { loadAgents, listAgents, getAgent, createAgent, updateAgent, deleteAgent, publicView, httpError } from './src/agents.js';
import { runTask, stopAgent } from './src/runner.js';
import { addTask, listTasks, pump } from './src/queue.js';
import { getProjectState, readRoster, PROJECT_PATH } from './src/project.js';
import { syncRoleAgents } from './src/agents.js';

const PORT = Number(process.env.PORT || 3777);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1_000_000) { reject(httpError(413, 'body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(httpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // e.g. ['api','agents',':id','stop']
  const method = req.method;

  if (parts[1] === 'events' && method === 'GET') return handleEvents(req, res);

  if (parts[1] === 'agents' && method === 'GET' && parts.length === 2) {
    return sendJson(res, 200, { agents: listAgents(), seq: currentSeq(), boot: BOOT });
  }
  if (parts[1] === 'agents' && method === 'POST' && parts.length === 2) {
    const body = await readBody(req);
    const agent = createAgent(body);
    publish('agent.status', { agent: publicView(agent) });
    return sendJson(res, 201, { agent: publicView(agent) });
  }
  const agentId = parts[2];
  if (parts[1] === 'agents' && agentId) {
    const agent = getAgent(agentId);
    if (!agent) throw httpError(404, 'agent not found');
    const action = parts[3];

    if (method === 'PATCH' && !action) {
      const body = await readBody(req);
      updateAgent(agentId, body);
      publish('agent.status', { agent: publicView(getAgent(agentId)) });
      return sendJson(res, 200, { agent: publicView(getAgent(agentId)) });
    }
    if (method === 'DELETE' && !action) {
      deleteAgent(agentId);
      publish('agent.removed', { agentId });
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && action === 'run') {
      const body = await readBody(req);
      if (!body.prompt) throw httpError(400, 'prompt is required');
      const result = await runTask(agent, body.prompt);
      return sendJson(res, 200, { result });
    }
    if (method === 'POST' && action === 'stop') {
      stopAgent(agent);
      return sendJson(res, 200, { ok: true });
    }
  }

  if (parts[1] === 'project' && method === 'GET' && parts[2] === 'state') {
    const state = getProjectState();
    return sendJson(res, 200, { ...state, agents: listAgents().filter((a) => a.role) });
  }
  if (parts[1] === 'project' && method === 'POST' && parts[2] === 'refresh') {
    const roster = readRoster();
    const synced = syncRoleAgents(roster, PROJECT_PATH);
    for (const a of synced) publish('agent.status', { agent: publicView(a) });
    return sendJson(res, 200, { roster, synced: synced.map(publicView) });
  }

  if (parts[1] === 'tasks') {
    if (method === 'GET' && parts.length === 2) return sendJson(res, 200, { tasks: listTasks(), seq: currentSeq(), boot: BOOT });
    if (method === 'POST' && parts.length === 2) {
      const body = await readBody(req);
      const task = addTask(body);
      return sendJson(res, 201, { task });
    }
  }

  throw httpError(404, 'not found');
}

function handleEvents(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  for (const ev of replay()) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  const off = subscribe((ev) => {
    res.write(`data: ${JSON.stringify(ev)}\n\n`);
  });
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => { off(); clearInterval(ping); });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url);
  } catch (err) {
    sendJson(res, err.status || 500, { error: err.message });
  }
});

loadAgents();
syncRoleAgents(readRoster(), PROJECT_PATH); // auto-register swarm roles as agents
pump(); // resume any queued work state (agents reload as idle)
server.listen(PORT, () => {
  console.log(`Sworm GUI listening on http://localhost:${PORT}`);
});
