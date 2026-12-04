// Spawns CLI headless processes, streams their output as events.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { publish } from './bus.js';
import { setStatus, httpError } from './agents.js';

const LOG_DIR = path.resolve('data', 'logs');

/** Build argv for a headless one-shot run of the given CLI. */
export function buildCommand(agent, prompt) {
  const model = agent.model ? ['--model', agent.model] : [];
  const role = agent.role ? ['--agent', agent.role] : [];
  const approve = agent.autoApprove
    ? (agent.cli === 'vibe' ? ['--auto-approve'] : ['--dangerously-skip-permissions'])
    : [];
  switch (agent.cli) {
    case 'claude':
      return { cmd: 'claude', args: ['-p', prompt, '--output-format', 'stream-json', ...role, ...model, ...approve] };
    case 'agy':
      return { cmd: 'agy', args: ['-p', prompt, '--output-format', 'stream-json', ...role, ...model, ...approve] };
    case 'vibe':
      return { cmd: 'vibe', args: ['-p', prompt, '--output', 'streaming', ...role, ...model, ...approve] };
    case 'custom': {
      const tpl = agent.command.replaceAll('{prompt}', prompt);
      return { cmd: 'cmd', args: ['/d', '/c', tpl], shell: true };
    }
    default:
      throw httpError(400, `unsupported cli: ${agent.cli}`);
  }
}

function killTree(proc) {
  if (!proc || proc.killed) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { proc.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

/**
 * Run one task on an agent. Emits SSE events:
 *   agent.output {agentId, kind: stdout|stderr|event|system, text, event?}
 *   agent.status {agent}
 * Resolves with the exit code.
 */
export function runTask(agent, prompt) {
  return new Promise((resolve) => {
    if (agent.runtime.status === 'running') {
      resolve({ code: -1, error: 'agent is busy' });
      return;
    }
    const { cmd, args, shell } = buildCommand(agent, prompt);
    const cwd = agent.cwd || process.cwd();
    const startedAt = new Date().toISOString();
    const task = { prompt, startedAt };

    setStatus(agent, 'running', task);
    publish('agent.status', { agent: snapshot(agent) });
    publish('agent.output', { agentId: agent.id, kind: 'system', text: `$ ${cmd} ${args.map(a => (a.length > 200 ? a.slice(0, 200) + '…' : a)).join(' ')}  (cwd: ${cwd})` });

    fs.mkdirSync(LOG_DIR, { recursive: true });
    const logFile = path.join(LOG_DIR, `${agent.id}.log`);
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    logStream.write(`\n===== ${startedAt} =====\nPROMPT: ${prompt}\n`);

    let proc;
    try {
      proc = spawn(cmd, args, { cwd, shell: !!shell, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      setStatus(agent, 'error');
      publish('agent.status', { agent: snapshot(agent) });
      publish('agent.output', { agentId: agent.id, kind: 'stderr', text: String(err) });
      logStream.end();
      resolve({ code: -1, error: String(err) });
      return;
    }
    agent.runtime.proc = proc;

    const handleLine = (line, kind) => {
      if (!line) return;
      logStream.write(line + '\n');
      let event = null;
      const trimmed = line.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try { event = JSON.parse(trimmed); } catch { /* plain text line */ }
      }
      publish('agent.output', { agentId: agent.id, kind: event ? 'event' : kind, text: line, event });
    };

    // one buffer per stream so partial stdout/stderr lines never get mixed
    const buffers = { stdout: '', stderr: '' };
    const onData = (kind) => (chunk) => {
      buffers[kind] += chunk.toString();
      let idx;
      while ((idx = buffers[kind].indexOf('\n')) >= 0) {
        handleLine(buffers[kind].slice(0, idx).replace(/\r$/, ''), kind);
        buffers[kind] = buffers[kind].slice(idx + 1);
      }
    };
    proc.stdout.on('data', onData('stdout'));
    proc.stderr.on('data', onData('stderr'));

    proc.on('error', (err) => {
      publish('agent.output', { agentId: agent.id, kind: 'stderr', text: `spawn error: ${err.message}` });
      logStream.write(`spawn error: ${err.message}\n`);
    });

    proc.on('close', (code) => {
      for (const kind of ['stdout', 'stderr']) if (buffers[kind].trim()) handleLine(buffers[kind], kind);
      agent.runtime.proc = null;
      const status = code === 0 ? 'idle' : (code === null ? 'stopped' : 'error');
      setStatus(agent, status);
      logStream.write(`----- exit code ${code} -----\n`);
      logStream.end();
      publish('agent.output', { agentId: agent.id, kind: 'system', text: `process exited with code ${code}` });
      publish('agent.status', { agent: snapshot(agent) });
      resolve({ code });
    });
  });
}

export function stopAgent(agent) {
  if (agent.runtime.proc) killTree(agent.runtime.proc);
}

function snapshot(agent) {
  return {
    id: agent.id, name: agent.name, cli: agent.cli, model: agent.model,
    status: agent.runtime.status,
    currentTask: agent.runtime.task ? { prompt: agent.runtime.task.prompt, startedAt: agent.runtime.task.startedAt } : null,
  };
}
