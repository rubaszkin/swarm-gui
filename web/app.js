// Swarm Monitor frontend: a terminal-style flow diagram (lead session -> dispatch layer ->
// subagents -> back to lead), the task board as the left rail, a session log and a command line.

const state = { swarm: null, endpoints: {}, sessions: [], roster: [], tasks: [], agents: { agents: [] }, board: { tasks: [] }, project: '', projects: [], projectState: null, models: null, cliModels: null };
const $ = (s) => document.querySelector(s);
const SVGNS = 'http://www.w3.org/2000/svg';

async function api(path, options = {}) {
  const token = document.querySelector('meta[name="swarm-token"]')?.content || '';
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json', 'X-Swarm-Token': token }, ...options });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  return res.json();
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'k' : String(n || 0));
const fmtDur = (s) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`);
const hhmmss = (d) => d.toTimeString().slice(0, 8);
const taskTok = (t) => t.tokens.input + t.tokens.output + t.tokens.cache_read + t.tokens.cache_creation;
const parseTs = (s) => (s ? new Date(s) : null);
const ago = (s) => { const d = Math.max(0, Math.round((Date.now() - new Date(s)) / 1000)); return d < 60 ? 'just now' : d >= 86400 ? Math.floor(d / 86400) + 'd ago' : fmtDur(d) + ' ago'; };
const pad2 = (n) => String(n).padStart(2, '0');
const mdhm = (d) => `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
// escape, then colour @mentions (agy board rule: @name at a word start)
const withMentions = (t) => esc(t).replace(/(^|[^A-Za-z0-9_])@([A-Za-z0-9_][A-Za-z0-9_-]*)/g, '$1<span class="mention">@$2</span>');

// ---------- model families -> colours ----------
const FAMILIES = [
  ['opus', 'opus', 'opus'], ['sonnet', 'sonnet', 'sonnet'], ['haiku', 'haiku', 'haiku'], ['fable', 'fable', 'fable'],
  ['gemini', 'gemini', 'gemini · agy'], ['orchestrator', 'gemini', ''], ['mistral', 'green', 'mistral · vibe'], ['devstral', 'green', ''], ['glm', 'teal', 'glm · deepseek · local'], ['deepseek', 'teal', ''],
];
function family(model, cli) {
  const m = String(model || '').toLowerCase();
  for (const [k, cls] of FAMILIES) if (m.includes(k)) return cls;
  if (cli === 'vibe') return 'green';
  if (cli === 'ollama' || cli === 'lms') return 'teal';
  if (cli === 'agy') return 'gemini';
  if (cli === 'claude') return 'sonnet';
  return 'gray';
}
function modelName(m) {
  if (!m) return 'unknown';
  const x = /(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-|$)/i.exec(m);
  if (x) return x[1][0].toUpperCase() + x[1].slice(1) + ' ' + x[2] + (x[3] ? '.' + x[3] : '');
  if (/^(opus|sonnet|haiku|fable)$/i.test(m)) return m[0].toUpperCase() + m.slice(1);
  const g = /^gemini-(\d+(?:\.\d+)?)-([a-z]+)(?:-(low|medium|high|xhigh))?$/i.exec(m); // agy ids: gemini-4-neon-high
  if (g) return `Gemini ${g[1]} ${g[2][0].toUpperCase()}${g[2].slice(1)}`;
  if (/^(gemini|claude|gpt)\b.*\((low|medium|high|xhigh|thinking|max)\)$/i.test(m)) return m.replace(/^claude /i, '').replace(/\s*\([^)]*\)$/, ''); // agy display names

  return m.replace(/^claude-/, '');
}

function renderLegend() {
  const lead = leadSession();
  const seen = new Map();
  const add = (cls, label) => { if (!seen.has(cls)) seen.set(cls, label); };
  if (lead) add(family(lead.model, lead.source), `${modelName(lead.model).toLowerCase()} · lead (${srcName(lead)})`);
  for (const p of peerSessions()) add(family(p.model, p.source), `${modelName(p.model).toLowerCase()} · ${srcName(p)}`);
  for (const a of state.agents.agents || []) add(family(a.model), `${modelName(a.model).toLowerCase()} · subagents`);
  for (const t of projectTasks()) add(family(t.model, t.cli), `${t.cli} · dispatch`);
  if (state.swarm) add('gemini', `agy swarm · ${state.swarm.members.length} members`);
  add('opus', 'board · approvals');
  $('#legend').innerHTML = [...seen].map(([cls, label]) => `<span><i class="sq" style="background:var(--${cls === 'green' ? 'green' : cls})"></i>${esc(label)}</span>`).join('');
}

// ---------- lead session ----------
const srcName = (s) => ({ agy: 'antigravity', claude: 'claude code', vibe: 'vibe' }[(s && s.source) || 'claude'] || 'claude code');
const srcTag = (s) => ({ agy: 'agy', claude: 'claude', vibe: 'vibe' }[(s && s.source) || 'claude'] || 'claude');
const sessTok = (s) => (s.tokens_known === false ? `${s.messages} prompts` : `${fmtTok(s.total_tokens)} tok`);
// other live sessions of the current folder run beside the lead: shown as cards in the fan
function swarmConvs() { return new Set(((state.swarm && state.swarm.members) || []).map((m) => m.conversation_id)); }
// when a folder is selected, everything session- and task-derived is scoped to it
const inProject = (s) => !state.project || samePath(s.cwd || s.project, state.project);
const projectSessions = () => state.sessions.filter(inProject);
const taskInProject = (t) => !state.project || !t.project || samePath(t.project, state.project);
const projectTasks = () => state.tasks.filter(taskInProject);
function peerSessions() { const l = leadSession(), sw = swarmConvs(); return projectSessions().filter((x) => x.active && x !== l && !sw.has(x.session)); }
function leadSession() {
  const proj = (state.project || '').toLowerCase().replace(/[\\/]+$/, '');
  const mine = (s) => (s.cwd || s.project || '').toLowerCase().replace(/[\\/]+$/, '') === proj;
  if (proj) return state.sessions.find((s) => s.active && mine(s)) || state.sessions.find(mine) || null;
  return state.sessions.find((s) => s.active) || state.sessions[0] || null;
}

function renderLead() {
  const s = leadSession();
  const el = $('#lead');
  if (!s) { el.className = 'box lead f-gray'; el.innerHTML = '<div class="hd dim">no Claude Code or Antigravity session yet</div>'; return; }
  const fam = family(s.model, s.source);
  const blocks = Math.max(1, Math.min(8, Math.round(Math.log10(Math.max(10, s.total_tokens)) * 1.3 - 2)));
  const others = peerSessions().length;
  el.className = `box lead f-${fam}`;
  el.innerHTML = `
    <div class="hd c-${fam}">${esc(modelName(s.model))} · main session <span class="dim">· ${srcName(s)}</span></div>
    <div class="task" title="${esc(s.task || '')}">${esc(s.task || '(no prompt yet)')}</div>
    ${s.tokens_known === false
      ? `<div><span class="dim">prompts</span> <span class="c-${fam}">${s.messages}</span> <span class="dim">· tokens not recorded by agy</span></div>`
      : `<div><span class="dim">tokens</span> <span class="blocks c-${fam}">${'▮'.repeat(blocks)}</span><span class="blocks dim">${'▯'.repeat(8 - blocks)}</span> <span class="c-${fam}">${fmtTok(s.total_tokens)}</span></div>`}
    <div class="dim">--model ${esc(s.model || '?')} · ${s.active ? '<span class="c-green">live</span>' : 'idle ' + fmtDur(s.idle_for_s)}${others ? ` · +${others} more live` : ''}</div>`;
  el.title = `${s.project}\n${s.session}\nclick: all sessions`;
}

// ---------- dispatch layer ----------
const CLI_LIST = ['claude', 'agy', 'vibe', 'ollama', 'lms', 'proxy'];
function endpointLine() {
  const o = state.endpoints.ollama, p = state.endpoints.proxy;
  const parts = [];
  if (o) parts.push(`<span title="${esc(o.url)}${o.models.length ? '\ninstalled: ' + esc(o.models.join(', ')) : ''}">ollama ${o.up
    ? `<span class="c-teal">● up</span> <span class="dim">${o.loaded.length ? 'loaded ' + esc(o.loaded.map((m) => m.name).join(', ')) : o.models.length + ' models, none loaded'}</span>`
    : '<span class="dim">○ down</span>'}</span>`);
  if (p) parts.push(`<span title="${esc(p.url || 'set SWARM_LLM_PROXY to an OpenAI-compatible URL')}">proxy ${!p.configured ? '<span class="dim">○ off</span>'
    : p.up ? `<span class="c-gray">● up</span> <span class="dim">${p.models.length} models</span>` : '<span class="c-red">○ unreachable</span>'}</span>`);
  return parts.length ? `<div class="foot endpoints">${parts.join(' <span class="dim">·</span> ')}</div>` : '';
}
function renderLayer() {
  const total = projectTasks().length;
  const count = (st) => projectTasks().filter((t) => t.status === st).length;
  const rows = CLI_LIST.map((cli) => {
    const list = projectTasks().filter((t) => t.cli === cli);
    const run = list.filter((t) => t.status === 'running').length;
    const fam = family(list[0] && list[0].model, cli);
    const share = total ? list.length / total : 0;
    return { cli, n: list.length, run, fam, share, tok: list.reduce((a, t) => a + taskTok(t), 0) };
  }).filter((r) => r.n || checkedClis().includes(r.cli));
  const el = $('#layer');
  el.className = 'box layer f-green';
  el.innerHTML = `
    <div class="hd"><span class="c-green b">DISPATCH · task layer</span><span><span class="dim">tasks</span>&nbsp;&nbsp;&nbsp;<b>${total}</b></span></div>
    ${rows.map((r) => `
      <div class="row"><span>${esc(r.cli)}</span>
        <div class="bar c-${r.fam}"><i style="width:${Math.round(r.share * 100)}%"></i></div>
        <span><span class="c-${r.fam}">${r.n}</span> ${r.run ? `<span class="c-green">${r.run} running</span>` : `<span class="dim">${fmtTok(r.tok)} tok</span>`}</span></div>`).join('')}
    <div class="foot"><span class="c-yellow">queued ${count('queued')}</span> <span class="dim">→</span> <span class="c-green">running ${count('running')}</span> <span class="dim">→</span> <span>done ${count('done')}</span>${count('error') ? ` <span class="c-red">· error ${count('error')}</span>` : ''}${state.dispatch === false ? ' <span class="c-red">· dispatch off</span>' : ''}</div>
    ${endpointLine()}`;
}

// ---------- dispatch-layer alerts (right side): errors + warnings ----------
function renderAlerts() {
  const el = $('#alerts');
  const errs = projectTasks().filter((t) => t.status === 'error');
  const now = Date.now();
  const warns = projectTasks().filter((t) => t.status === 'queued' && t.created_at
    && now - new Date(t.created_at).getTime() > 5 * 60e3);
  if (!errs.length && !warns.length) { el.hidden = true; return; }
  el.hidden = false;
  $('#alerts-n').textContent = `${errs.length} err · ${warns.length} warn`;
  $('#alerts-warn-hd').textContent = warns.length ? '· WARNINGS' : '';
  $('#btn-clear-errors').style.display = errs.length ? '' : 'none';
  const row = (t, kind) => `<div class="alrow ${kind}" data-task="${t.id}" title="${esc(t.prompt || '')}">
    <span class="${kind === 'err' ? 'c-red' : 'c-yellow'}">${kind === 'err' ? '✕' : '⚠'}</span>
    <span class="c-${family(t.model, t.cli)}">${esc(t.cli)}</span>
    <span>${esc((t.error || `queued ${fmtDur(Math.round((now - new Date(t.created_at).getTime()) / 1000))} — ${t.prompt || ''}`).slice(0, 90))}</span></div>`;
  $('#alerts-body').innerHTML = errs.map((t) => row(t, 'err')).join('') + warns.map((t) => row(t, 'warn')).join('');
  el.querySelectorAll('[data-task]').forEach((r) => (r.onclick = () => showLog(r.dataset.task)));
}

$('#btn-clear-errors').addEventListener('click', async () => {
  try { await api('/api/tasks/clear-errors', { method: 'POST', body: '{}' }); await refresh(); }
  catch (e) { alert(e.message); }
});

// ---------- subagent fan-out ----------
function fanItems() {
  const items = [];
  for (const a of state.agents.agents || []) {
    items.push({ kind: 'agent', name: a.type || 'subagent', model: a.model, fam: family(a.model), what: a.desc || a.detail,
      tip: `${a.desc}\n${a.tool} ${a.detail}\n${a.note || ''}`, status: a.status, size: a.tools, sizeLabel: `${a.tools} calls`,
      sub: a.status === 'running' ? `${a.phase} ${fmtDur(a.phase_s)}` : a.status });
  }
  for (const m of (state.swarm && state.swarm.members) || []) {
    const stuck = m.status === 'working' && m.active_at && Date.now() - new Date(m.active_at) > 10 * 60e3;
    const st = m.status === 'working' ? (stuck ? 'stalled?' : 'running') : m.status === 'killed' ? 'done' : 'waiting';
    items.push({ kind: 'member', name: `🐝 ${m.name}`, model: m.model_name || m.model, fam: 'gemini', what: m.task || '',
      tip: `${m.name} · ${m.role} · ${m.model}\n${m.task || ''}\nconversation ${m.conversation_id}${m.unread ? `\n${m.unread} unread posts` : ''}`,
      status: st, size: m.unread, sizeLabel: m.last_post ? `posted ${ago(m.last_post)}` : 'no posts',
      sub: m.status === 'working' ? (stuck ? `stuck? ${ago(m.active_at)}` : m.activity || 'working') : m.status === 'killed' ? 'killed' : `waiting${m.unread ? ` · ${m.unread} unread` : ''}`,
      failed: m.failed, role: m.role });
  }
  for (const p of peerSessions()) {
    items.push({ kind: 'peer', id: null, name: `${srcTag(p)} · ${String(p.project || '').split(/[\\/]/).pop()}`,
      model: p.model, fam: family(p.model, p.source), what: p.task || p.last_event || '', tip: `${p.project}\n${p.session}\n${p.last_event || ''}`,
      status: 'running', size: p.total_tokens || p.messages, sizeLabel: sessTok(p), sub: `live session · ${srcName(p)}` });
  }
  for (const t of projectTasks().filter((x) => x.status === 'running' || x.status === 'queued')) {
    items.push({ kind: 'task', id: t.id, name: t.agent || 'orchestrator', model: t.model || t.cli, fam: family(t.model, t.cli),
      what: t.prompt, tip: t.prompt, status: t.status, size: taskTok(t), sizeLabel: fmtTok(taskTok(t)), sub: `${t.cli} · ${t.status}` });
  }
  const rank = { running: 0, queued: 1, 'stalled?': 2, waiting: 3, done: 4 };
  items.sort((a, b) => (rank[a.status] ?? 4) - (rank[b.status] ?? 4));
  return items;
}

function renderFan() {
  const items = fanItems();
  const shown = items.slice(0, state.swarm ? 10 : 6);
  const max = Math.max(1, ...shown.map((i) => i.size || 0));
  const running = items.filter((i) => i.status === 'running');
  const fams = [...new Set(running.map((i) => i.fam))];
  $('#delegate').innerHTML = `delegate to subagents · ${fams.length ? fams.map((f) => `<span class="c-${f} b">${esc(modelName(running.find((i) => i.fam === f).model))}</span>`).join(', ') : '<span class="dim">idle</span>'}`;
  const el = $('#fan');
  if (!shown.length) {
    el.innerHTML = '<div class="box card empty-card">no subagents or tasks right now</div>';
    return;
  }
  el.innerHTML = shown.map((i) => {
    const pct = Math.round(((i.size || 0) / max) * 100);
    const spin = i.status === 'running' ? '<span class="spin">◐</span>' : i.status === 'queued' ? '◌' : i.status === 'waiting' ? '○' : i.status === 'done' ? '✓' : '!';
    const stc = i.failed ? 'c-red' : i.status === 'running' ? 'c-green' : i.status === 'stalled?' ? 'c-yellow' : i.status === 'queued' ? 'c-yellow' : 'dim';
    return `<div class="box card f-${i.fam} ${i.kind} ${i.status === 'done' ? 'done' : ''}" ${i.id ? `data-task="${i.id}"` : ''} title="${esc(i.tip)}">
      <div class="nm">${esc(i.name)}</div>
      <div class="md c-${i.fam}">${esc(modelName(i.model))}</div>
      <div class="meter"><div class="bar c-${i.fam}"><i style="width:${Math.max(4, Math.min(pct, 92))}%"></i></div><span class="pct">${esc(i.sizeLabel)}</span></div>
      <div class="what">${esc(i.what || '')}</div>
      <div class="st ${stc}">${spin} ${esc(i.sub)}</div></div>`;
  }).join('') + (items.length > shown.length ? `<div class="box card empty-card">+${items.length - shown.length} more</div>` : '');
  el.querySelectorAll('[data-task]').forEach((c) => (c.onclick = () => showLog(c.dataset.task)));
}

// ---------- back to lead ----------
function renderBack() {
  const s = leadSession();
  const fam = s ? family(s.model, s.source) : 'gray';
  const waiting = (state.board.tasks || []).filter((t) => t.status === 'waiting');
  const pending = waiting.filter((t) => t.approve && !t.approved);
  const done = projectTasks().filter((t) => t.status === 'done').length + (state.agents.agents || []).filter((a) => a.status === 'done').length;
  const el = $('#back');
  el.className = `box back f-${fam}`;
  el.innerHTML = `<div class="hd c-${fam}">back to ${esc(s ? modelName(s.model) : 'lead')} · lead</div>
    <div>review + verify <span class="dim">·</span> ${done} returned${pending.length ? ` <span class="dim">·</span> <span class="c-opus">${pending.length} awaiting approval</span>` : ''}</div>`;
}

// ---------- left rail: task board ----------
function renderRail() {
  const b = state.board || { tasks: [] };
  const tasks = b.tasks || [];
  const by = (st) => tasks.filter((t) => t.status === st);
  const item = (t) => {
    if (t.approve) {
      const canApprove = t.status === 'waiting' && !t.approved;
      return `<div class="rail-item hl ${t.approved ? 'ok' : ''}" title="${esc(t.approve)}"><span class="appr">${t.approved ? '✓' : '◆'} ${esc(t.title)}</span>
        <div class="dim">${t.approved ? 'approved' + (t.approved_at ? ' ' + ago(t.approved_at) : '') : 'approve: ' + esc(t.approve)}
        ${canApprove ? ` <button class="tbtn appr-btn" data-approve="${t.id}">approve</button>` : ''}</div></div>`;
    }
    return `<div class="rail-item" title="${esc(t.owner || '')}"><span class="st-${t.status}">${esc(t.title)}</span>${t.owner ? ` <span class="dim">· ${esc(t.owner)}</span>` : ''}</div>`;
  };
  const group = (st, label) => {
    const list = by(st);
    if (!list.length) return '';
    return `<div class="rail-gap"></div><div class="rail-item"><span class="lbl">${label}</span></div>${list.map(item).join('')}`;
  };
  const pending = tasks.filter((t) => t.approve && !t.approved && t.status === 'waiting').length;
  const sw = state.swarm;
  $('#rail-title').textContent = sw ? 'SWARM OVERVIEW' : 'TASK BOARD';
  $('#rail-sub').innerHTML = sw ? `<span title="${esc(sw.dir)}">"${esc(sw.title || 'swarm')}"</span> · ${sw.posts_total} posts` : 'request · approvals';
  if (sw) { $('#rail-body').innerHTML = swarmOverview(sw) + (tasks.length ? `<div class="rail-gap"></div><div class="rail-item mark"><span class="c-opus">◇</span> <span class="ml">task board</span></div>${group('running', 'running:')}${group('waiting', 'waiting:')}${group('next', 'next:')}` : ''); return; }
  $('#rail-body').innerHTML = `
    <div class="rail-item mark" id="rail-top"><span class="c-opus">◇</span> <span class="ml">request</span></div>
    <div class="rail-item">${b.request ? esc(b.request) : '<span class="dim">(no request on the board)</span>'}</div>
    ${group('running', 'running:')}${group('waiting', 'waiting:')}${group('next', 'next:')}
    <div class="rail-gap"></div>
    <div class="rail-item rail-num"><span class="lbl">tasks</span><b>${tasks.length}</b></div>
    <div class="rail-item rail-num"><span class="lbl">approvals</span><b class="${pending ? 'c-opus' : ''}">${pending}</b></div>
    ${group('done', 'done:')}
    <div class="rail-gap"></div>
    <div class="rail-item mark" id="rail-bottom"><span class="c-opus">◇</span> <span class="ml">before done</span></div>`;
  $('#rail-body').querySelectorAll('[data-approve]').forEach((b) => (b.onclick = () => openApproveDialog(b.dataset.approve)));
}

// ---------- approve confirm dialog ----------
let approveId = null;
function openApproveDialog(tid) {
  const t = (state.board.tasks || []).find((x) => x.id === tid);
  if (!t) return;
  approveId = tid;
  $('#approve-body').innerHTML = `<div class="c-opus b">${esc(t.title)}</div>
    <div class="dim">${esc(t.owner || '')}</div>
    <div style="margin:8px 0">${esc(t.approve)}</div>
    <div class="dim">approving marks the task approved and appends to approvals.jsonl</div>`;
  $('#approve-dialog').showModal();
}
$('#btn-approve-yes').addEventListener('click', async () => {
  if (!approveId) return;
  try {
    const res = await api('/api/board/approve', { method: 'POST', body: JSON.stringify({ id: approveId }) });
    state.board = res.board;
    $('#approve-dialog').close();
    renderAll();
  } catch (e) { alert(e.message); }
});

// agy swarm Overview: goal, then each thread with its members' progress (waiting = their piece is handed back)
function swarmOverview(sw) {
  const plan = sw.plan || {}, goal = plan.goal || {};
  const byName = Object.fromEntries(sw.members.map((m) => [m.name, m]));
  const workers = sw.members.filter((m) => m.role !== 'coordinator');
  const idle = workers.filter((m) => m.status !== 'working').length;
  const dot = (m) => (!m ? '<span class="dim">·</span>' : m.status === 'working' ? '<span class="c-green">●</span>' : m.status === 'killed' ? '<span class="c-red">✕</span>' : '<span class="dim">○</span>');
  const blocks = (n, of) => `<span class="c-gemini">${'■'.repeat(n)}</span><span class="dim">${'■'.repeat(Math.max(0, of - n))}</span>`;
  let threads = Array.isArray(plan.threads) && plan.threads.length ? plan.threads : [{ title: 'members', tasks: workers.map((m) => m.name) }];
  const html = threads.map((t) => {
    const names = (t.tasks || []).filter((n) => typeof n === 'string');
    const done = names.filter((n) => byName[n] && byName[n].status !== 'working').length;
    return `<div class="rail-gap"></div>
      <div class="rail-item" title="${esc(t.goal || '')}"><b class="c-text">${esc(t.title || t.id || '')}</b></div>
      <div class="rail-item">${blocks(done, names.length)} <span class="dim">${done}/${names.length}</span></div>
      ${names.map((n) => { const m = byName[n]; return `<div class="rail-item sw-task" title="${esc((plan.tasks || {})[n] || '')}">${dot(m)} ${esc(n)} <span class="${m && m.status === 'working' ? 'c-green' : 'dim'}">${m ? esc(m.status) : 'not in roster'}</span></div>`; }).join('')}`;
  }).join('');
  return `<div class="rail-item mark"><span class="c-gemini">◇</span> <span class="ml">${esc(goal.title || sw.title || 'swarm')}</span></div>
    ${goal.line ? `<div class="rail-item">${esc(goal.line)}</div>` : ''}
    <div class="rail-item rail-num"><span class="lbl">idle / workers</span><b>${idle}/${workers.length}</b></div>
    ${sw.done ? '<div class="rail-item c-green">coordinator posted [done]</div>' : ''}
    ${html}`;
}

// ---------- agy swarm posts + selected message ----------
let follow = true, pickedSeq = null;
function renderPosts() {
  const sw = state.swarm, box = $('#posts-box');
  box.hidden = !sw;
  if (!sw) return;
  const posts = sw.posts || [];
  if (follow || !posts.some((p) => p.seq === pickedSeq)) pickedSeq = posts.length ? posts[posts.length - 1].seq : null;
  $('#posts-head').innerHTML = `posts <span class="dim">· latest ${posts.length} of ${sw.posts_total} ·</span> <a id="follow" class="${follow ? 'c-green' : 'dim'}">[follow: ${follow ? 'on' : 'off'}]</a>`;
  $('#follow').onclick = () => { follow = !follow; renderPosts(); };
  const list = $('#posts');
  const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
  list.innerHTML = posts.map((p) => {
    const at = parseTs(p.at);
    return `<div class="prow ${p.seq === pickedSeq ? 'picked' : ''}" data-seq="${p.seq}"><span class="dim">#${p.seq}</span><span class="dim">${at ? mdhm(at) : ''}</span><span class="c-gemini b">${esc(p.agent)}</span><span class="txt">${withMentions(p.text.replace(/\s+/g, ' '))}</span></div>`;
  }).join('') || '<div class="dim">no posts yet</div>';
  list.querySelectorAll('.prow').forEach((r) => (r.onclick = () => { follow = false; pickedSeq = Number(r.dataset.seq); renderPosts(); }));
  if (follow || atBottom) list.scrollTop = list.scrollHeight;
  const p = posts.find((x) => x.seq === pickedSeq);
  $('#message').innerHTML = p
    ? `<div class="dim">#${p.seq} · <span class="c-gemini b">${esc(p.agent)}</span> · ${p.at ? esc(parseTs(p.at).toLocaleString()) : ''}</div><div class="msg-text">${withMentions(p.text)}</div>`
    : '<div class="dim">pick a post</div>';
}

// ---------- wires (SVG overlay) ----------
function drawWires() {
  const svg = $('#wires');
  const host = $('#diagram').getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${host.width} ${host.height}`);
  svg.innerHTML = '';
  const r = (el) => { const b = el.getBoundingClientRect(); return { l: b.left - host.left, r: b.right - host.left, t: b.top - host.top, b: b.bottom - host.top, cx: (b.left + b.right) / 2 - host.left, cy: (b.top + b.bottom) / 2 - host.top }; };
  const path = (d, cls = 'wire') => { const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); p.setAttribute('class', cls); svg.appendChild(p); return p; };
  const arrowDown = (x, y) => path(`M${x - 5},${y - 7} L${x + 5},${y - 7} L${x},${y} Z`, 'arrow');
  const arrowRight = (x, y) => path(`M${x - 7},${y - 5} L${x - 7},${y + 5} L${x},${y} Z`, 'arrow');
  const dot = (x, y, rad = 4) => { const c = document.createElementNS(SVGNS, 'circle'); c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', rad); c.setAttribute('class', 'wire-dot'); svg.appendChild(c); };
  const mover = (d, dur, delay = 0) => {
    const c = document.createElementNS(SVGNS, 'circle'); c.setAttribute('r', 3.5); c.setAttribute('class', 'wire-dot');
    const a = document.createElementNS(SVGNS, 'animateMotion');
    a.setAttribute('path', d); a.setAttribute('dur', dur + 's'); a.setAttribute('begin', -delay + 's'); a.setAttribute('repeatCount', 'indefinite');
    c.appendChild(a); svg.appendChild(c);
  };

  const lead = r($('#lead')), layer = r($('#layer')), del = r($('#delegate')), back = r($('#back'));
  const cards = [...document.querySelectorAll('#fan > .card')].map(r);
  const busy = projectTasks().some((t) => t.status === 'running') || (state.agents.agents || []).some((a) => a.status === 'running');

  const top = $('#rail-top'), bottom = $('#rail-bottom'), rail = r($('#rail'));
  const stacked = rail.r > lead.l; // narrow screen: rail above the flow, no side wires
  if (top && !stacked) { const a = r(top.querySelector('.ml')); path(`M${a.r + 14},${a.cy} H${lead.l - 2}`, 'wire dash'); arrowRight(lead.l - 2, a.cy); }
  if (bottom && !stacked) { const a = r(bottom.querySelector('.ml')); path(`M${a.r + 14},${a.cy} H${back.l - 2}`, 'wire dash'); arrowRight(back.l - 2, a.cy); }

  path(`M${lead.cx},${lead.b} V${layer.t}`);
  path(`M${layer.cx},${layer.b} V${del.t - 4}`);
  dot(layer.cx, layer.b + (del.t - layer.b) / 2, 4.5);
  if (!cards.length) return;
  const bus1 = del.b + (cards[0].t - del.b) * 0.45;
  const xs = cards.map((c) => c.cx);
  const minX = Math.min(...xs, del.cx), maxX = Math.max(...xs, del.cx);
  path(`M${del.cx},${del.b + 2} V${bus1}`);
  path(`M${minX},${bus1} H${maxX}`);
  for (const c of cards) { path(`M${c.cx},${bus1} V${c.t - 2}`); arrowDown(c.cx, c.t - 1); }
  const bus2 = Math.max(...cards.map((c) => c.b)) + (back.t - Math.max(...cards.map((c) => c.b))) * 0.5;
  for (const c of cards) path(`M${c.cx},${c.b} V${bus2}`);
  path(`M${minX},${bus2} H${maxX}`);
  path(`M${back.cx},${bus2} V${back.t}`);
  dot(back.cx, bus2 + (back.t - bus2) / 2, 2);
  if (busy) {
    if (maxX > del.cx + 10) mover(`M${del.cx},${bus1} H${maxX}`, 2.4);
    if (minX < del.cx - 10) mover(`M${del.cx},${bus1} H${minX}`, 2.4, 1.2);
    mover(`M${minX},${bus2} H${back.cx}`, 2.6, .4);
  }
}

// ---------- session log ----------
function renderLog() {
  const rows = [];
  const s = leadSession();
  if (s && s.last_ts) rows.push({ at: parseTs(s.last_ts), who: modelName(s.model).toLowerCase(), fam: family(s.model, s.source), text: s.last_event || '', meta: 'lead · ' + srcName(s) });
  for (const p of peerSessions()) if (p.last_ts) rows.push({ at: parseTs(p.last_ts), who: modelName(p.model).toLowerCase(), fam: family(p.model, p.source), text: p.last_event || '', meta: srcName(p) });
  for (const a of state.agents.agents || []) {
    for (const ev of a.recent || []) {
      rows.push({ at: parseTs(ev.at), who: a.type || 'subagent', fam: family(a.model), text: `${ev.tool}  ${ev.detail || ''}`, meta: a.desc });
    }
  }
  for (const t of projectTasks()) {
    const who = t.agent || t.cli, fam = family(t.model, t.cli);
    rows.push({ at: parseTs(t.created_at), who, fam, text: `queued · ${t.prompt}`, meta: `${t.cli}${t.model ? ' · ' + t.model : ''}`, task: t.id });
    if (t.started_at) rows.push({ at: parseTs(t.started_at), who, fam, text: `started → ${t.cli}`, meta: t.model || '', task: t.id });
    if (t.finished_at) rows.push({ at: parseTs(t.finished_at), who, fam, text: `${t.status}${t.error ? ': ' + t.error : ''}`, meta: `${fmtTok(taskTok(t))} tok`, task: t.id });
  }
  for (const t of (state.board.tasks || []).filter((x) => x.approved_at)) {
    rows.push({ at: parseTs(t.approved_at), who: 'board', fam: 'opus', text: `approved · ${t.title}`, meta: t.owner || '' });
  }
  const last = rows.filter((x) => x.at && !isNaN(x.at)).sort((a, b) => a.at - b.at).slice(-7);
  $('#log-rows').innerHTML = last.length ? last.map((x) => `
    <div class="lrow ${x.task ? 'click' : ''}" ${x.task ? `data-task="${x.task}"` : ''}>
      <span class="t">${hhmmss(x.at)}</span><span class="who c-${x.fam}">${esc(x.who)}</span>
      <span title="${esc(x.text)}">${esc(x.text)}</span><span class="dim">${esc(x.meta)}</span></div>`).join('')
    : '<div class="dim">nothing logged yet</div>';
  document.querySelectorAll('#log-rows [data-task]').forEach((el) => (el.onclick = () => showLog(el.dataset.task)));
}

// ---------- agents now ----------
function renderAgentsNow() {
  const el = $('#agents-now');
  const ag = state.agents.agents || [];
  if (!ag.length) {
    el.innerHTML = `<div class="dim">no subagent cards${state.agents.session ? '' : ' (no Claude Code session for this project)'}</div>`;
    return;
  }
  el.innerHTML = ag.map((a) => {
    const idleWarn = a.status === 'running' && a.idle_s > 300;
    const stc = a.status === 'running' ? (idleWarn ? 'c-yellow' : 'c-green') : a.status === 'stalled?' ? 'c-yellow' : 'dim';
    const st = a.status === 'running' ? (idleWarn ? `idle ${fmtDur(a.idle_s)}` : 'running') : a.status;
    return `<div class="anow f-${family(a.model)}" title="${esc(a.desc || '')}\n${esc(a.note || '')}\n${esc(a.result || '')}">
      <div class="nm"><span class="c-haiku b">${esc(a.type || 'subagent')}</span> <span class="dim">${esc(a.desc || '')}</span></div>
      <div class="md c-${family(a.model)}">${esc(modelName(a.model))} <span class="dim">· ${a.tools} tool calls</span></div>
      <div class="what">${esc(a.phase === 'running tool' ? a.tool + ' ' + a.detail : a.note || a.detail || '')}</div>
      <div class="st ${stc}">${a.status === 'running' ? '◐' : a.status === 'done' ? '✓' : '!'}${idleWarn ? ' ⚠' : ''} ${esc(st)}${a.phase && a.status === 'running' ? ` · ${esc(a.phase)} ${fmtDur(a.phase_s)}` : ''}</div>
    </div>`;
  }).join('');
}

// ---------- project panel ----------
function renderProject() {
  const p = state.projectState;
  const el = $('#project-panel');
  if (!state.project) { el.innerHTML = '<div class="dim">no folder selected — pick one from the folder switcher in the header</div>'; return; }
  if (!p) { el.innerHTML = '<div class="dim">no project state</div>'; return; }
  const g = p.git || {};
  const parts = [];
  parts.push(`<div class="prow2"><span class="dim">git</span> <b>${esc(g.branch || '?')}</b>${g.is_repo ? '' : ' <span class="c-red">(not a repo)</span>'}${g.dirty ? ` <span class="c-yellow">· ${g.dirty} dirty</span>` : ' <span class="c-green">· clean</span>'}</div>`);
  if (g.commits && g.commits.length) parts.push(`<div class="prow2 dim">${g.commits.map(esc).join(' &nbsp; ')}</div>`);
  if (g.dirty_files && g.dirty_files.length) parts.push(`<div class="prow2 dim">${g.dirty_files.slice(0, 6).map(esc).join(' · ')}</div>`);
  const st = p.stages || [];
  if (st.length) parts.push(`<div class="prow2"><span class="dim">STATUS</span> ${st.map((s) => `<span title="${esc(s.title)}">${esc(s.title)} <b class="${s.open ? 'c-yellow' : 'c-green'}">${s.done}/${s.done + s.open}</b></span>`).join(' · ')}</div>`);
  const rv = p.review || {};
  if (rv.approved || (rv.open && rv.open.length)) parts.push(`<div class="prow2"><span class="dim">REVIEW</span> <b class="c-green">${rv.approved || 0} approved</b>${rv.open && rv.open.length ? ` <span class="c-yellow">· ${rv.open.length} open</span>` : ''}</div>`);
  const db = p.db_tasks || {};
  if (db.total) parts.push(`<div class="prow2"><span class="dim">DB_TASKS</span> <b>${db.total}</b> <span class="c-yellow">${(db.todo || []).length} todo</span></div>`);
  if (db.todo && db.todo.length) parts.push(`<div class="prow2 dim">${db.todo.slice(0, 5).map((t) => esc(`${t.id} ${t.title}`)).join(' · ')}</div>`);
  if (p.handoff && p.handoff.length) parts.push(`<div class="prow2"><span class="dim">HANDOFF</span> ${p.handoff.slice(0, 3).map(esc).join(' · ')}</div>`);
  el.innerHTML = parts.join('') || '<div class="dim">no STATUS/REVIEW/DB_TASKS/HANDOFF files in ' + esc(p.path || '') + '</div>';
}

// ---------- status line ----------
function renderStatus() {
  const ag = state.agents.agents || [];
  const run = projectTasks().filter((t) => t.status === 'running').length;
  const q = projectTasks().filter((t) => t.status === 'queued').length;
  const pending = (state.board.tasks || []).filter((t) => t.approve && !t.approved && t.status === 'waiting').length;
  const live = projectSessions().filter((s) => s.active).length;
  const tok = projectTasks().reduce((a, t) => a + taskTok(t), 0);
  const s = leadSession();
  const fam = s ? family(s.model, s.source) : 'gray';
  const o = state.endpoints.ollama, px = state.endpoints.proxy;
  $('#status-line').innerHTML = `
    <span>${esc(s ? modelName(s.model).toLowerCase() : 'lead')} <b class="c-${fam}">[${s && s.active ? 'leading' : 'idle'}]</b></span>
    <span>subagents <b class="c-haiku">[${ag.filter((a) => a.status === 'running').length}/${ag.length}]</b></span>
    <span>tasks <b class="c-green">[${run} running · ${q} queued]</b></span>
    ${state.swarm ? `<span>swarm <b class="c-gemini">[${state.swarm.members.filter((m) => m.status === 'working').length} working / ${state.swarm.members.length}]</b></span>` : ''}
    <span>board <b class="c-opus">[${pending} to approve]</b></span>
    ${o ? `<span>ollama <b class="${o.up ? 'c-teal' : 'dim'}">[${o.up ? o.loaded.length + ' loaded' : 'down'}]</b></span>` : ''}
    ${px && px.configured ? `<span>proxy <b class="${px.up ? 'c-gray' : 'c-red'}">[${px.up ? 'up' : 'down'}]</b></span>` : ''}
    <a id="lnk-sessions">sessions <b class="c-text">[${live}/${projectSessions().length}]</b></a>
    <a id="lnk-tokens">tokens <b class="c-sonnet">[${fmtTok(tok)}]</b></a>`;
  $('#lnk-sessions').onclick = () => openSessionDialog(s && s.session);
  $('#lnk-tokens').onclick = () => { renderTokens(); $('#tasks-dialog').showModal(); };
  renderHeader();
}

// ---------- header: folder, main CLI, subagents, running / waiting work ----------
let switchedAt = 0; // timestamp of the last folder switch (shows "switching…" briefly)

function renderHeader() {
  const s = leadSession();
  const ag = state.agents.agents || [];
  const members = ((state.swarm && state.swarm.members) || []).filter((m) => m.role !== 'coordinator' && m.status !== 'killed');
  const subs = ag.length + members.length;
  const run = { tasks: projectTasks().filter((t) => t.status === 'running').length, agents: ag.filter((a) => a.status === 'running').length,
    members: members.filter((m) => m.status === 'working').length };
  const wait = { tasks: projectTasks().filter((t) => t.status === 'queued').length, members: members.filter((m) => m.status === 'waiting').length };
  const nRun = run.tasks + run.agents + run.members, nWait = wait.tasks + wait.members;
  const sel = $('#project-switch');
  const cur = state.project || '';
  const opts = (state.projects && state.projects.length ? state.projects : [{ path: cur, sessions: 0, live: 0 }]);
  sel.innerHTML = (cur ? '' : '<option value="" selected>— pick folder —</option>') + opts.map((p) => {
    const name = String(p.path || '').split(/[\\/]/).filter(Boolean).pop() || p.path;
    // green dot = an LLM session is live in this folder right now
    return `<option value="${esc(p.path)}" class="${p.live ? 'in-use' : ''}" ${p.path === cur ? 'selected' : ''}>${p.live ? '● ' : ''}${esc(name)}${p.live ? ` (${p.live} live)` : ''}</option>`;
  }).join('');
  const cur0 = (state.models && state.models.current) || null;
  const fm = $('#folder-model');
  fm.textContent = cur0 && cur0.model ? `${cur0.model} ▾` : 'auto ▾';
  fm.className = `model-pick c-${family(cur0 && cur0.model, cur0 && cur0.cli)}`;
  fm.title = cur0 ? `default model for this folder: ${cur0.model} (${cur0.cli}) — click to change` : 'default model for this folder: auto — click to change';
  fm.onclick = (e) => { e.stopPropagation(); showCurrentModelMenu(fm); };
  sel.title = 'folders with sessions — switch the watched project';
  sel.onchange = async () => {
    if (!sel.value || sel.value === cur) return;
    try {
      await api('/api/project', { method: 'POST', body: JSON.stringify({ path: sel.value }) });
      switchedAt = Date.now();
      setTimeout(() => renderAll(), 4200); // clear the "switching…" state even if no data arrives
      await refresh(); // queued after any in-flight poll, so the new folder's state lands last
    } catch (e) { alert(e.message); sel.value = cur; }
  };
  $('#t-cli').textContent = s ? `${srcName(s)} · ${modelName(s.model)}` : 'no session';
  $('#t-subs').textContent = subs;
  $('#t-subs-tip').title = `${ag.length} Claude Code subagents + ${members.length} agy swarm members (coordinator not counted)`;
  $('#t-run').textContent = nRun;
  $('#t-run-tip').title = `${run.tasks} dispatched tasks running
${run.agents} subagents running
${run.members} swarm members working`;
  $('#t-wait').textContent = nWait;
  $('#t-wait-tip').title = `${wait.tasks} dispatched tasks queued
${wait.members} swarm members waiting`;
  // the dashboard status changes only when a command from the orchestrator is on the board:
  // a dispatched task with no role (orchestrator) that is running or queued
  const orchCmd = projectTasks().some((t) => (t.status === 'running' || t.status === 'queued')
    && (!t.agent || t.agent === 'orchestrator'));
  const live = orchCmd;
  const ws = $('#work-state');
  if (Date.now() - switchedAt < 4000) { // just switched folder: say so instead of a bare "waiting"
    ws.className = 'work-state idle';
    ws.textContent = '◌ switching…';
    ws.title = 'folder switched — loading its state';
  } else {
    ws.className = `work-state ${live ? 'live' : 'idle'}`;
    ws.textContent = live ? '● live' : '○ waiting';
    ws.title = live ? 'an orchestrator command is running or queued' : 'waiting for a command from the orchestrator';
  }
}

// ---------- token statistics (bottom panel) ----------
const ZERO = () => ({ input: 0, output: 0, cache_read: 0, cache_creation: 0 });
const uTot = (u) => u.input + u.output + u.cache_read + u.cache_creation;
const uAdd = (a, b) => { for (const k of ['input', 'output', 'cache_read', 'cache_creation']) a[k] += (b && b[k]) || 0; return a; };
const hitPct = (u) => { const inp = u.input + u.cache_read + u.cache_creation; return inp ? Math.round((u.cache_read / inp) * 100) + '%' : '–'; };
const samePath = (a, b) => String(a || '').toLowerCase().replace(/[\\/]+$/, '') === String(b || '').toLowerCase().replace(/[\\/]+$/, '');
function tokenRows() {
  const rows = [], seen = new Set();
  const lead = leadSession();
  const sess = (x, grp) => { seen.add(x.session); rows.push({ name: `${srcTag(x)} · ${String(x.project || '').split(/[\\/]/).pop()}`, grp, fam: family(x.model, x.source), model: modelName(x.model), u: uAdd(ZERO(), x.usage), tip: `${x.project}\n${x.session}` }); };
  if (lead) sess(lead, 'lead');
  for (const m of (state.swarm && state.swarm.members) || []) {
    if (seen.has(m.conversation_id) || !m.usage) continue;
    seen.add(m.conversation_id);
    rows.push({ name: `🐝 ${m.name}`, grp: m.role === 'coordinator' ? 'swarm lead' : 'swarm', fam: 'gemini', model: modelName(m.model_name || m.model), u: uAdd(ZERO(), m.usage), tip: `${m.usage.calls} model calls · ${m.conversation_id}` });
  }
  for (const p of projectSessions().filter((x) => x.active && !seen.has(x.session))) sess(p, 'live');
  const older = projectSessions().filter((x) => !seen.has(x.session) && samePath(x.cwd || x.project, state.project));
  if (older.length) rows.push({ name: `${older.length} earlier sessions`, grp: 'this folder', fam: 'gray', model: '', u: older.reduce((a, x) => uAdd(a, x.usage), ZERO()), tip: older.map((x) => `${x.session.slice(0, 8)} ${modelName(x.model)} ${fmtTok(x.total_tokens)}`).join('\n') });
  const byCli = {};
  for (const t of projectTasks()) (byCli[t.cli] = byCli[t.cli] || { n: 0, u: ZERO(), model: t.model }).n++, uAdd(byCli[t.cli].u, t.tokens);
  for (const [cli, v] of Object.entries(byCli)) rows.push({ name: `${v.n} task${v.n > 1 ? 's' : ''} · ${cli}`, grp: 'dispatch', fam: family(v.model, cli), model: '', u: v.u, tip: '' });
  return rows.filter((r) => uTot(r.u) > 0);
}
function renderTokenStats() {
  const rows = tokenRows();
  const all = rows.reduce((a, r) => uAdd(a, r.u), ZERO());
  const max = Math.max(1, ...rows.map((r) => uTot(r.u)));
  $('#tok-summary').innerHTML = `
    <span><span class="dim">total</span> <b class="c-text">${fmtTok(uTot(all))}</b></span>
    <span title="new input + output + cache writes: tokens processed at full price"><span class="dim">used (not cached)</span> <b class="c-sonnet">${fmtTok(all.input + all.output + all.cache_creation)}</b></span>
    <span><span class="dim">input</span> <b>${fmtTok(all.input)}</b></span>
    <span><span class="dim">output</span> <b>${fmtTok(all.output)}</b></span>
    <span title="input served from the prompt cache"><span class="dim">cache read</span> <b class="c-green">${fmtTok(all.cache_read)}</b></span>
    <span title="tokens written to the prompt cache (Claude only; agy does not report it)"><span class="dim">cache write</span> <b class="c-yellow">${fmtTok(all.cache_creation)}</b></span>
    <span title="cache read / all input"><span class="dim">cache hit</span> <b class="c-green">${hitPct(all)}</b></span>`;
  const n = (v) => `<span class="n">${fmtTok(v)}</span>`;
  $('#tok-rows').innerHTML = rows.length ? `
    <div class="trow head"><span>who</span><span>model</span><span>share</span><span class="n">input</span><span class="n">output</span><span class="n">cache r</span><span class="n">cache w</span><span class="n">total</span><span class="n">hit</span></div>
    ${rows.map((r) => `<div class="trow" title="${esc(r.tip)}"><span><span class="grp">${esc(r.grp)}</span> <span class="c-${r.fam} b">${esc(r.name)}</span></span><span class="c-${r.fam}">${esc(r.model)}</span>
      <div class="bar c-${r.fam}"><i style="width:${Math.max(1, Math.round((uTot(r.u) / max) * 100))}%"></i></div>
      ${n(r.u.input)}${n(r.u.output)}${n(r.u.cache_read)}${n(r.u.cache_creation)}${n(uTot(r.u))}<span class="n">${hitPct(r.u)}</span></div>`).join('')}
    <div class="trow total"><span>all</span><span></span><span></span>${n(all.input)}${n(all.output)}${n(all.cache_read)}${n(all.cache_creation)}${n(uTot(all))}<span class="n">${hitPct(all)}</span></div>`
    : '<div class="dim">no token usage recorded yet</div>';
}

// ---------- roster ----------
function renderRoster() {
  const busy = new Set(projectTasks().filter((t) => t.status === 'running' && t.agent).map((t) => t.agent));
  // agents defined for the current folder, per tool — or a clear "none defined" message
  const ad = state.agentsDefined || { claude: [], vibe: [], agy: [] };
  const n = (ad.claude || []).length + (ad.vibe || []).length + (ad.agy || []).length;
  let summary;
  if (!state.project) {
    summary = '<div class="dim">pick a folder first — agent definitions are per folder</div>';
  } else if (!n) {
    summary = '<div class="c-yellow">no agents defined for this folder</div><div class="dim">looked in .claude/agents/*.md, ~/.vibe/agents/*.toml and the agy swarm of this folder</div>';
  } else {
    const parts = [];
    if (ad.claude && ad.claude.length) parts.push(`<span class="c-sonnet b">claude</span> ${ad.claude.map(esc).join(', ')}`);
    if (ad.vibe && ad.vibe.length) parts.push(`<span class="c-green b">vibe</span> ${ad.vibe.map(esc).join(', ')}`);
    if (ad.agy && ad.agy.length) parts.push(`<span class="c-gemini b">agy</span> ${ad.agy.map(esc).join(', ')}`);
    summary = `<div>${parts.join(' &nbsp;·&nbsp; ')}</div>`;
  }
  $('#roster').innerHTML = summary + state.roster.map((r) => {
    const m = r.run_model || r.mistral || '';
    const fam = family(m, r.cli);
    return `<div class="rrow ${busy.has(r.name) ? 'busy' : ''}" title="${esc(r.description || '')}">
      <span class="nm">${esc(r.name)}</span><span class="dim">${esc(r.tier || '')}</span><span>${esc(r.cli || '')}</span>
      <span><button class="model-pick c-${fam}" data-role="${esc(r.name)}" title="${esc(r.why || '')}">${esc(m || 'default')} ▾</button></span></div>`;
  }).join('');
  document.querySelectorAll('.model-pick').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); showModelMenu(b, b.dataset.role); }));
  const sel = $('#task-agent');
  const cur = sel.value;
  sel.innerHTML = '<option value="">--role orchestrator</option>' + state.roster.map((r) => `<option value="${esc(r.name)}">--role ${esc(r.name)}</option>`).join('');
  sel.value = cur;
  updateModelSelect();
}

let modelMenu = null;
function showModelMenu(anchor, role) {
  closeModelMenu();
  const r = state.roster.find((x) => x.name === role) || {};
  const current = r.run_model || r.mistral;
  modelMenu = document.createElement('div');
  modelMenu.className = 'model-menu';
  const groups = state.cliModels || {};
  // the running LLM's CLI first, so its models are the top of the list
  const leadCli = leadSession() && leadSession().source;
  const ordered = leadCli ? [leadCli, ...CLI_LIST.filter((c) => c !== leadCli)] : CLI_LIST;
  let html = `<div class="mm-title">model for ${esc(role)}</div>`;
  for (const cli of ordered) {
    const models = groups[cli] || [];
    if (!models.length) continue;
    html += `<div class="mm-group">${cli}</div>` + models.map((m) => `<button class="mm-item ${m === current && cli === r.cli ? 'current' : ''}" data-model="${esc(m)}" data-cli="${cli}">${esc(m)}${m === current && cli === r.cli ? ' ✓' : ''}</button>`).join('');
  }
  modelMenu.innerHTML = html;
  document.body.appendChild(modelMenu);
  const rect = anchor.getBoundingClientRect();
  modelMenu.style.left = Math.min(rect.left, window.innerWidth - 280) + 'px';
  modelMenu.style.top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - modelMenu.offsetHeight - 8)) + 'px';
  modelMenu.querySelectorAll('.mm-item').forEach((b) => (b.onclick = async () => {
    closeModelMenu();
    try {
      const res = await api('/api/models', { method: 'POST', body: JSON.stringify({ role, model: b.dataset.model, cli: b.dataset.cli }) });
      state.roster = res.roster;
      renderRoster();
    } catch (e2) { alert(e2.message); }
  }));
}
// model menu for the folder's default model (header "model" button)
function showCurrentModelMenu(anchor) {
  closeModelMenu();
  const cur = (state.models && state.models.current) || {};
  modelMenu = document.createElement('div');
  modelMenu.className = 'model-menu';
  const groups = state.cliModels || {};
  let html = `<div class="mm-title">default model for ${esc((state.project || '').split(/[\\/]/).pop() || 'this folder')}</div>`;
  html += `<button class="mm-item ${!cur.model ? 'current' : ''}" data-model="" data-cli="">auto (role / CLI default)${!cur.model ? ' ✓' : ''}</button>`;
  const leadCli = leadSession() && leadSession().source;
  const ordered = leadCli ? [leadCli, ...CLI_LIST.filter((c) => c !== leadCli)] : CLI_LIST;
  for (const cli of ordered) {
    const models = groups[cli] || [];
    if (!models.length) continue;
    html += `<div class="mm-group">${cli}</div>` + models.map((m) => `<button class="mm-item ${m === cur.model && cli === cur.cli ? 'current' : ''}" data-model="${esc(m)}" data-cli="${cli}">${esc(m)}${m === cur.model && cli === cur.cli ? ' ✓' : ''}</button>`).join('');
  }
  modelMenu.innerHTML = html;
  document.body.appendChild(modelMenu);
  const rect = anchor.getBoundingClientRect();
  modelMenu.style.left = Math.min(rect.left, window.innerWidth - 280) + 'px';
  modelMenu.style.top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - modelMenu.offsetHeight - 8)) + 'px';
  modelMenu.querySelectorAll('.mm-item').forEach((b) => (b.onclick = async () => {
    closeModelMenu();
    try {
      const res = await api('/api/model-current', { method: 'POST', body: JSON.stringify({ model: b.dataset.model || null, cli: b.dataset.cli || null }) });
      state.models = res.models;
      renderHeader();
      updateModelSelect();
    } catch (e2) { alert(e2.message); }
  }));
}

function closeModelMenu() { if (modelMenu) { modelMenu.remove(); modelMenu = null; } }
document.addEventListener('click', (e) => { if (modelMenu && !modelMenu.contains(e.target)) closeModelMenu(); });

// ---------- command line ----------
function checkedClis() { return [...document.querySelectorAll('#cli-picker input:checked')].map((c) => c.value); }

// A model picked by hand survives redraws until the CLI or role changes.
let modelTouched = false, modelKey = '';
function updateModelSelect() {
  const sel = $('#task-model');
  const clis = checkedClis();
  // default CLI follows the running LLM (the lead session's tool), not a fixed one
  const first = clis[0] || (leadSession() && leadSession().source) || 'vibe';
  const roleName = $('#task-agent').value;
  const key = `${first}|${roleName}`;
  if (key !== modelKey) { modelTouched = false; modelKey = key; }
  const role = state.roster.find((r) => r.name === roleName);
  const list = (state.cliModels && state.cliModels[first]) || (state.models && first === 'vibe' ? state.models.available_models || [] : []);
  const prev = sel.value;
  const roleModel = role && (role.run_model || role.mistral);
  const cur = (state.models && state.models.current) || {};
  const curModel = cur.model && cur.cli === first ? cur.model : '';
  const suggested = roleModel && (role.cli || 'vibe') === first ? roleModel : curModel;
  const want = modelTouched && (prev === '' || list.includes(prev)) ? prev : suggested;
  sel.innerHTML = '<option value="">auto</option>' + list.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  sel.value = list.includes(want) ? want : '';
  sel.title = clis.length > 1 ? `model applies to ${first} only; the other CLIs use their default` : 'model (auto = role / CLI default)';
}
document.querySelectorAll('#cli-picker input').forEach((c) => c.addEventListener('change', () => { updateModelSelect(); renderLayer(); drawWires(); }));
$('#task-model').addEventListener('change', () => { modelTouched = true; });
$('#task-agent').addEventListener('change', updateModelSelect);

async function send() {
  const prompt = $('#task-prompt').value.trim();
  if (!prompt) return;
  const clis = checkedClis();
  if (!clis.length) { alert('Pick at least one CLI.'); return; }
  const body = { prompt, agent: $('#task-agent').value || null, model: $('#task-model').value || null };
  if (clis.length === 1) body.cli = clis[0]; else body.clis = clis;
  try {
    await api('/api/tasks', { method: 'POST', body: JSON.stringify(body) });
    $('#task-prompt').value = '';
    refresh();
  } catch (e) { alert(e.message); }
}
$('#btn-send').addEventListener('click', send);
$('#task-prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });

// ---------- dialogs ----------
let pickedSession = null;
function openSessionDialog(preselect) { pickedSession = preselect || null; renderSessionList(); $('#session-dialog').showModal(); }
function renderSessionList() {
  const el = $('#session-list');
  el.innerHTML = '';
  for (const s of projectSessions()) {
    const row = document.createElement('div');
    row.className = 'session-row' + (s.session === pickedSession ? ' picked' : '');
    row.innerHTML = `<span class="${s.active ? 'c-green' : 'dim'}">${s.active ? '●' : '○'}</span>
      <span class="c-${family(s.model, s.source)}">[${srcTag(s)}]</span>
      <b>${esc(s.project.split(/[\\/]/).pop())}</b> <span class="c-${family(s.model, s.source)}">${esc(modelName(s.model))}</span>
      <span class="dim">· ${sessTok(s)} · ${s.active ? 'live' : 'idle ' + fmtDur(s.idle_for_s)}</span>
      <div class="dim">${esc((s.task || '').slice(0, 110))}</div>`;
    row.addEventListener('click', () => { pickedSession = s.session; renderSessionList(); });
    el.appendChild(row);
  }
  const s = projectSessions().find((x) => x.session === pickedSession);
  $('#session-run').hidden = !s;
  if (s) $('#session-cli').value = srcTag(s); // a conversation resumes only in its own tool
  if (s) $('#session-run-title').textContent = `run in ${s.project} · ${s.session.slice(0, 8)}… (${s.model || 'unknown model'})`;
}
$('#lead').addEventListener('click', () => { const s = leadSession(); openSessionDialog(s && s.session); });
$('#btn-session-run').addEventListener('click', async () => {
  const prompt = $('#session-prompt').value.trim();
  if (!prompt || !pickedSession) return;
  try {
    await api(`/api/sessions/${pickedSession}/run`, { method: 'POST', body: JSON.stringify({ prompt, cli: $('#session-cli').value }) });
    $('#session-dialog').close();
  } catch (e) { alert(e.message); }
});

function renderTokens() {
  const tot = { input: 0, output: 0, cache_read: 0, cache_creation: 0 };
  $('#tok-body').innerHTML = projectTasks().slice().reverse().map((t) => {
    for (const k in tot) tot[k] += t.tokens[k];
    return `<tr><td>${esc(t.id.slice(0, 8))} <span class="dim">${esc(t.prompt.slice(0, 36))}</span></td>
      <td>${esc(t.agent || 'orchestrator')}</td><td>${esc(t.cli)}${t.model ? ' · ' + esc(t.model) : ''}</td><td>${esc(t.status)}</td>
      <td>${fmtTok(t.tokens.input)}</td><td>${fmtTok(t.tokens.output)}</td><td>${fmtTok(t.tokens.cache_read)}</td><td>${fmtTok(t.tokens.cache_creation)}</td>
      <td class="c-sonnet">${fmtTok(taskTok(t))}</td>
      <td><button class="tbtn" data-log="${t.id}">log</button>${t.status === 'running' ? ` <button class="tbtn" data-stop="${t.id}">stop</button>` : ''}</td></tr>`;
  }).join('');
  const grand = tot.input + tot.output + tot.cache_read + tot.cache_creation;
  $('#tok-foot').innerHTML = `<tr><td>total (${projectTasks().length})</td><td></td><td></td><td></td><td>${fmtTok(tot.input)}</td><td>${fmtTok(tot.output)}</td><td>${fmtTok(tot.cache_read)}</td><td>${fmtTok(tot.cache_creation)}</td><td>${fmtTok(grand)}</td><td></td></tr>`;
  document.querySelectorAll('#tok-body [data-log]').forEach((b) => (b.onclick = () => showLog(b.dataset.log)));
  document.querySelectorAll('#tok-body [data-stop]').forEach((b) => (b.onclick = async () => {
    try { await api(`/api/tasks/${b.dataset.stop}/stop`, { method: 'POST' }); refresh(); } catch (e) { alert(e.message); }
  }));
}

async function showLog(id) {
  try {
    const { log } = await api(`/api/tasks/${id}/log`);
    const t = projectTasks().find((x) => x.id === id);
    $('#log-title').textContent = `task ${id}${t ? ' · ' + (t.agent || 'orchestrator') + ' · ' + t.cli + ' · ' + t.status : ''}`;
    $('#log-body').textContent = log || '(empty)';
    $('#log-dialog').showModal();
  } catch (e) { alert(e.message); }
}

// ---------- render loop ----------
function renderAll() {
  for (const fn of [renderLegend, renderLead, renderLayer, renderAlerts, renderFan, renderBack, renderRail, renderPosts, renderAgentsNow, renderProject, renderLog, renderStatus, renderTokenStats]) {
    try { fn(); } catch (e) { console.error(e); }
  }
  requestAnimationFrame(() => { try { drawWires(); } catch (e) { console.error(e); } });
}

// serialized: refreshes always apply in order, so a stale in-flight poll can never
// overwrite the state right after a folder switch
let refreshChain = Promise.resolve();
function refresh() {
  const run = refreshChain.then(async () => {
    const s = await api('/api/state');
    Object.assign(state, { sessions: s.sessions, roster: s.roster, tasks: s.tasks, models: s.models, project: s.project,
      agents: s.agents || { agents: [] }, board: s.board || { tasks: [] }, dispatch: s.dispatch, endpoints: s.endpoints || {},
      projectState: s.project_state || null, projects: s.projects || [], agentsDefined: s.agents_defined || null, swarm: s.swarm || null });
    $('#cwd').textContent = s.project ? '~/' + s.project.split(/[\\/]/).filter(Boolean).pop() : '~ (pick a folder)';
    if (s.title) { $('#title').textContent = s.title.toUpperCase(); document.title = `${s.title} · swarm monitor`; }
    api('/api/cli-models').then((cm) => { state.cliModels = cm.models; updateModelSelect(); }).catch(() => {});
    renderRoster();
    renderAll();
  });
  refreshChain = run.catch(() => {});
  return run;
}

function connect() {
  const es = new EventSource('/api/events');
  const conn = $('#conn');
  es.onopen = () => { conn.textContent = '● connected'; conn.className = 'conn on'; };
  es.onerror = () => { conn.textContent = '○ reconnecting'; conn.className = 'conn off'; };
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'sessions') state.sessions = ev.data;
    else if (ev.type === 'board') state.board = ev.data;
    else if (ev.type === 'project') { refresh().catch(() => {}); return; }
    else if (ev.type === 'roster') { state.roster = ev.data; renderRoster(); }
    else if (ev.type === 'tasks') state.tasks = ev.data;
    else if (ev.type === 'swarm') state.swarm = ev.data;
    else if (ev.type === 'task') {
      const i = state.tasks.findIndex((t) => t.id === ev.data.id);
      if (i >= 0) state.tasks[i] = ev.data; else state.tasks.push(ev.data);
    } else return;
    renderAll();
  };
}

const SPIN = '◐◓◑◒';
let spinI = 0;
setInterval(() => { spinI = (spinI + 1) % 4; document.querySelectorAll('.spin').forEach((e) => (e.textContent = SPIN[spinI])); }, 250);
window.addEventListener('resize', () => drawWires());
$('#fan').addEventListener('scroll', () => drawWires());

refresh().catch((e) => { $('#conn').textContent = `load failed: ${e.message}`; }).finally(connect);
setInterval(() => { refresh().catch(() => {}); }, 5000);
