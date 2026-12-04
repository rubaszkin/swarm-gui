// E2E smoke test: create a custom echo agent, dispatch a task, verify streaming + status.
// Run: node test-e2e.mjs  (server must be running on :3777)
import http from 'node:http';
import fs from 'node:fs';

const BASE = 'http://localhost:3777';

function req(method, path, body) {
  return new Promise((resolve, reject) => {
    const r = http.request(BASE + path, { method, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null }));
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// capture SSE events for `ms`
function captureEvents(ms) {
  return new Promise((resolve) => {
    const events = [];
    const r = http.get(BASE + '/api/events', (res) => {
      r.on('error', () => {});
      let buf = '';
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (line) events.push(JSON.parse(line.slice(6)));
        }
      });
    });
    setTimeout(() => { r.destroy(); resolve(events); }, ms);
  });
}

const main = async () => {
  const created = await req('POST', '/api/agents', {
    name: 'test-echo', cli: 'custom', command: 'echo SWARM_SAYS={prompt}',
  });
  console.log('create agent:', created.status, created.body.agent.name, created.body.agent.id);
  const id = created.body.agent.id;

  const ssePromise = captureEvents(4000);
  const task = await req('POST', '/api/tasks', { prompt: 'hello swarm', agentId: id });
  console.log('dispatch task:', task.status, task.body.task.prompt);

  // wait until agent is idle again
  let status = '';
  for (let i = 0; i < 20; i++) {
    await sleep(250);
    const { body } = await req('GET', '/api/agents');
    const a = body.agents.find((x) => x.id === id);
    status = a.status;
    if (status === 'idle' || status === 'error') break;
  }
  console.log('final status:', status);

  const events = await ssePromise;
  const outputs = events.filter((e) => e.type === 'agent.output' && e.data.agentId === id);
  const statuses = events.filter((e) => e.type === 'agent.status' && e.data.agent.id === id);
  console.log('SSE output events:', outputs.map((e) => `[${e.data.kind}] ${e.data.text.slice(0, 80)}`));
  console.log('SSE status transitions:', statuses.map((e) => e.data.agent.status));

  const log = fs.readFileSync(`data/logs/${id}.log`, 'utf8');
  console.log('log file contains SWARM_SAYS=hello swarm:', log.includes('SWARM_SAYS=hello swarm'));

  // queue listing + delete cleanup
  const { body: q } = await req('GET', '/api/tasks');
  console.log('queue after run:', q.tasks.length);
  const del = await req('DELETE', `/api/agents/${id}`);
  console.log('delete agent:', del.status);

  const pass = status === 'idle' && outputs.some((e) => (e.data.text || '').includes('SWARM_SAYS=hello swarm'));
  console.log(pass ? 'E2E PASS' : 'E2E FAIL');
  process.exit(pass ? 0 : 1);
};

main().catch((e) => { console.error(e); process.exit(1); });
