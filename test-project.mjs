// Verify the swarm/project display against the real Tenders repo.
// Run: node test-project.mjs  (server must be running on :3777)
import http from 'node:http';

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

const main = async () => {
  const s = await req('GET', '/api/project/state');
  console.log('GET /api/project/state ->', s.status);
  const p = s.body;
  console.log('path:', p.path);
  console.log('roster roles:', p.roster.map((r) => `${r.name}(${r.model || '-'})`).join(', '));
  console.log('git:', p.git.branch, 'dirty:', p.git.dirtyCount, 'commits:', p.git.recentCommits.length);
  console.log('stages:', p.status.stages.map((x) => `${x.title.slice(0, 30)}… ${x.done}/${x.done + x.open}`).join(' | '));
  console.log('review: approved =', p.review.approved, ', open =', p.review.open.length, p.review.open.map((r) => r.status).join(','));
  console.log('dbTasks: todo =', p.dbTasks.todo, 'of', p.dbTasks.tasks.length);
  console.log('handoff open items:', p.handoff.openItems.length, '| title:', p.handoff.title);
  console.log('role agents synced:', p.agents.map((a) => `${a.name}[${a.role}] cli=${a.cli} cwd=${a.cwd}`).join(', '));

  // dispatch a task to the qa role, but with custom cli so no real LLM call happens
  const qa = p.agents.find((a) => a.role === 'qa');
  const patched = await req('PATCH', `/api/agents/${qa.id}`, { cli: 'custom', command: 'echo QA_ROLE_TASK={prompt}' });
  console.log('patch qa -> custom:', patched.status);
  const t = await req('POST', '/api/tasks', { prompt: 'review diff', agentId: qa.id });
  console.log('dispatch to qa:', t.status);
  let status = '';
  for (let i = 0; i < 20; i++) {
    await sleep(250);
    const { body } = await req('GET', '/api/agents');
    status = body.agents.find((x) => x.id === qa.id).status;
    if (status !== 'running') break;
  }
  console.log('qa final status:', status);
  const fs = await import('node:fs');
  const log = fs.readFileSync(`data/logs/${qa.id}.log`, 'utf8');
  const sawTask = log.includes('QA_ROLE_TASK=review diff');
  console.log('log contains role task output:', sawTask);

  const pass = p.roster.length === 8 && p.git.branch === 'main' && p.review.approved > 0
    && p.dbTasks.todo > 0 && p.agents.length === 8 && status === 'idle' && sawTask;
  console.log(pass ? 'PROJECT E2E PASS' : 'PROJECT E2E FAIL');
  process.exit(pass ? 0 : 1);
};

main().catch((e) => { console.error(e); process.exit(1); });
