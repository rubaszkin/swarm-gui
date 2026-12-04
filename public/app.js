// Sworm GUI frontend: talks to the local server over REST + SSE.

const state = {
  agents: new Map(), // id -> agent view
  logs: new Map(),   // id -> array of {kind, text}
  queue: [],
};

const $ = (sel) => document.querySelector(sel);
const agentsEl = $('#agents');
const connEl = $('#conn');

// ---------- API helpers ----------
async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || res.statusText);
  }
  return res.json();
}

// ---------- Rendering ----------
function statusClass(status) {
  return { idle: 'status-idle', running: 'status-running', error: 'status-error', stopped: 'status-stopped' }[status] || 'status-stopped';
}

const cardEl = (id) => agentsEl.querySelector(`.agent-card[data-id="${CSS.escape(id)}"]`);
const nearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 24;

// Reconcile cards instead of wiping the grid, so a half-typed prompt, its focus
// and the log scroll position survive status updates from other agents.
function renderAgents() {
  if (!state.agents.size) {
    agentsEl.innerHTML = '<div class="empty-state">No agents yet. Click “+ Add agent” to spawn the first one.</div>';
    renderAgentSelect();
    return;
  }
  agentsEl.querySelector('.empty-state')?.remove();
  for (const agent of state.agents.values()) {
    const old = cardEl(agent.id);
    if (old) swapCard(old, agentCard(agent));
    else {
      const card = agentCard(agent);
      agentsEl.appendChild(card);
      const log = card.querySelector('.log');
      log.scrollTop = log.scrollHeight; // must happen after the card is in the DOM
    }
  }
  for (const el of [...agentsEl.querySelectorAll('.agent-card')]) {
    if (!state.agents.has(el.dataset.id)) el.remove();
  }
  renderAgentSelect();
}

function swapCard(old, fresh) {
  const oldTa = old.querySelector('.agent-prompt');
  const newTa = fresh.querySelector('.agent-prompt');
  const oldLog = old.querySelector('.log');
  const focused = document.activeElement === oldTa;
  const { selectionStart, selectionEnd } = oldTa;
  const stick = nearBottom(oldLog);
  const top = oldLog.scrollTop;
  newTa.value = oldTa.value;
  old.replaceWith(fresh);
  const newLog = fresh.querySelector('.log');
  newLog.scrollTop = stick ? newLog.scrollHeight : top;
  if (focused) { newTa.focus(); newTa.setSelectionRange(selectionStart, selectionEnd); }
}

function renderAgentSelect() {
  const sel = $('#task-agent');
  const current = sel.value;
  sel.innerHTML = '<option value="">Auto-assign (any idle agent)</option>';
  for (const a of state.agents.values()) {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = `${a.name} (${a.cli}${a.status === 'running' ? ', busy' : ''})`;
    sel.appendChild(opt);
  }
  sel.value = current;
}

function agentCard(agent) {
  const card = document.createElement('div');
  card.className = 'agent-card';
  card.dataset.id = agent.id;

  const head = document.createElement('div');
  head.className = 'agent-head';
  head.innerHTML = `
    <span class="status-dot ${statusClass(agent.status)}" title="${agent.status}"></span>
    <h3>${escapeHtml(agent.name)}</h3>
    ${agent.role ? `<span class="role-badge" title="${escapeHtml(agent.roleDescription || '')}">role</span>` : ''}
    <span class="cli-badge">${escapeHtml(agent.cli)}</span>`;
  card.appendChild(head);

  const meta = document.createElement('div');
  meta.className = 'agent-meta';
  const bits = [];
  if (agent.model) bits.push(`model: ${escapeHtml(agent.model)}`);
  if (agent.cwd) bits.push(`cwd: ${escapeHtml(agent.cwd)}`);
  bits.push(`status: ${agent.status}`);
  meta.innerHTML = bits.join(' · ');
  if (agent.currentTask) {
    const t = document.createElement('div');
    t.className = 'task';
    t.textContent = `▶ ${agent.currentTask.prompt.slice(0, 120)}`;
    meta.appendChild(t);
  }
  card.appendChild(meta);

  const log = document.createElement('div');
  log.className = 'log';
  const lines = state.logs.get(agent.id) || [];
  for (const l of lines.slice(-400)) log.appendChild(logLine(l));
  card.appendChild(log);

  const input = document.createElement('div');
  input.className = 'agent-input';
  input.innerHTML = `
    <textarea class="agent-prompt" rows="2" placeholder="Prompt for ${escapeHtml(agent.name)}…"></textarea>
    <button class="btn primary small">Run</button>`;
  const [textarea, runBtn] = [input.querySelector('textarea'), input.querySelector('button')];
  const doRun = async () => {
    const prompt = textarea.value.trim();
    if (!prompt) return;
    textarea.value = '';
    try { await api(`/api/tasks`, { method: 'POST', body: JSON.stringify({ prompt, agentId: agent.id }) }); }
    catch (e) { alert(e.message); }
  };
  runBtn.addEventListener('click', doRun);
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) doRun();
  });
  card.appendChild(input);

  const actions = document.createElement('div');
  actions.className = 'agent-actions';
  const stopBtn = document.createElement('button');
  stopBtn.className = 'btn small danger';
  stopBtn.textContent = 'Stop';
  stopBtn.disabled = agent.status !== 'running';
  stopBtn.addEventListener('click', () => api(`/api/agents/${agent.id}/stop`, { method: 'POST' }).catch(alert));
  const clearBtn = document.createElement('button');
  clearBtn.className = 'btn small';
  clearBtn.textContent = 'Clear log';
  clearBtn.addEventListener('click', () => { state.logs.set(agent.id, []); log.innerHTML = ''; });
  const editBtn = document.createElement('button');
  editBtn.className = 'btn small';
  editBtn.textContent = 'Edit';
  editBtn.disabled = agent.status === 'running';
  editBtn.addEventListener('click', () => openAgentDialog(agent));
  const delBtn = document.createElement('button');
  delBtn.className = 'btn small danger';
  delBtn.textContent = 'Remove';
  delBtn.addEventListener('click', async () => {
    if (!confirm(`Remove agent “${agent.name}”?`)) return;
    try { await api(`/api/agents/${agent.id}`, { method: 'DELETE' }); } catch (e) { alert(e.message); }
  });
  actions.append(stopBtn, editBtn, clearBtn, delBtn);
  card.appendChild(actions);

  return card;
}

function logLine(l) {
  const div = document.createElement('div');
  div.className = `line-${l.kind}`;
  div.textContent = l.text;
  return div;
}

function renderQueue() {
  const el = $('#queue');
  if (!state.queue.length) {
    el.innerHTML = '<span class="queue-empty">queue is empty</span>';
    return;
  }
  el.innerHTML = '';
  for (const t of state.queue) {
    const div = document.createElement('div');
    div.className = 'queue-item';
    div.textContent = `⏳ ${t.prompt.slice(0, 140)}`;
    el.appendChild(div);
  }
}

function upsertAgent(view) {
  const existing = state.agents.get(view.id);
  state.agents.set(view.id, { ...existing, ...view });
  renderAgents();
}

function appendLog(agentId, entry) {
  if (!state.logs.has(agentId)) state.logs.set(agentId, []);
  const arr = state.logs.get(agentId);
  arr.push(entry);
  if (arr.length > 2000) arr.splice(0, arr.length - 2000);
  const log = cardEl(agentId)?.querySelector('.log');
  if (log) {
    const stick = nearBottom(log); // don't yank the view if the user scrolled up to read
    log.appendChild(logLine(entry));
    while (log.children.length > 400) log.firstChild.remove();
    if (stick) log.scrollTop = log.scrollHeight;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- SSE ----------
// The server replays its last 200 events on every (re)connect. Each event has a
// seq: skip ones already applied (lastSeq), and skip state events older than the
// REST snapshot (snapshotSeq) — their effect is already in that snapshot. Output
// lines older than the snapshot are still wanted, since logs aren't in REST.
let bootId = null;
let lastSeq = 0;
let snapshotSeq = 0;

function handleEvent(ev) {
  if (ev.boot !== bootId) { // server restarted: its seq starts over
    bootId = ev.boot; lastSeq = 0; snapshotSeq = 0; state.logs.clear();
    refresh().catch(() => {});
  }
  if (ev.seq <= lastSeq) return;
  lastSeq = ev.seq;
  const stale = ev.seq <= snapshotSeq;

  if (ev.type === 'agent.output') appendLog(ev.data.agentId, { kind: ev.data.kind, text: ev.data.text });
  else if (stale) return;
  else if (ev.type === 'agent.status' && ev.data.agent) upsertAgent(ev.data.agent);
  else if (ev.type === 'agent.removed') { state.agents.delete(ev.data.agentId); state.logs.delete(ev.data.agentId); renderAgents(); }
  else if (ev.type === 'task.queued') {
    if (!state.queue.some((t) => t.id === ev.data.task.id)) state.queue.push(ev.data.task);
    renderQueue();
  }
  else if (ev.type === 'task.started') {
    state.queue = state.queue.filter((t) => t.id !== ev.data.task.id);
    renderQueue();
  }
  else if (ev.type === 'task.finished' && ev.data.error && !state.agents.has(ev.data.agentId)) {
    // its agent was removed before the task could start
    alert(`Task failed: ${ev.data.error}`);
  }
}

function connectEvents() {
  const es = new EventSource('/api/events');
  let opened = false;
  es.onopen = () => {
    connEl.textContent = 'live'; connEl.className = 'conn on';
    if (opened) refresh().catch(() => {}); // events may have been missed while away
    opened = true;
  };
  es.onerror = () => { connEl.textContent = 'reconnecting…'; connEl.className = 'conn off'; };
  es.onmessage = (msg) => handleEvent(JSON.parse(msg.data));
}

// ---------- Wiring ----------
async function refresh() {
  const [a, t] = await Promise.all([api('/api/agents'), api('/api/tasks')]);
  if (a.boot !== bootId) { bootId = a.boot; lastSeq = 0; state.logs.clear(); }
  snapshotSeq = Math.min(a.seq, t.seq);
  state.agents = new Map(a.agents.map((x) => [x.id, x]));
  state.queue = t.tasks;
  renderAgents();
  renderQueue();
  refreshProject();
}

// ---------- Swarm / project state ----------
async function refreshProject() {
  try {
    const p = await api('/api/project/state');
    $('#proj-path').textContent = p.path;
    renderProjectState(p);
    renderRoster(p.roster, p.agents);
  } catch (e) {
    $('#project-state').textContent = `project state unavailable: ${e.message}`;
  }
}

function renderProjectState(p) {
  const el = $('#project-state');
  const g = p.git || {};
  const stages = (p.status.stages || []);
  const totalDone = stages.reduce((s, x) => s + x.done, 0);
  const totalOpen = stages.reduce((s, x) => s + x.open, 0);
  const pct = totalDone + totalOpen ? Math.round((totalDone / (totalDone + totalOpen)) * 100) : 100;
  const review = p.review || { approved: 0, open: [] };
  const db = p.dbTasks || { todo: 0, tasks: [] };
  const dbTodo = (db.tasks || []).filter((t) => /^TODO/i.test(t.status));
  const openItems = (p.handoff.openItems || []).slice(0, 5);

  el.innerHTML = `
    <div class="ps-card">
      <h3>Git</h3>
      <div class="big">${escapeHtml(g.branch || '?')} ${g.dirtyCount ? `<span class="ps-warn">(+${g.dirtyCount} changed)</span>` : '<span class="ps-ok">clean</span>'}</div>
      <ul class="mono">${(g.recentCommits || []).slice(0, 3).map(escapeHtml).map((c) => `<li>${c}</li>`).join('')}</ul>
    </div>
    <div class="ps-card">
      <h3>Stages (STATUS.md)</h3>
      <div class="big">${totalDone}/${totalDone + totalOpen} done — ${pct}%</div>
      <div class="ps-bar"><div style="width:${pct}%"></div></div>
      <ul>${stages.slice(-4).map((s) => `<li>${escapeHtml(s.title.slice(0, 60))} (${s.done}/${s.done + s.open})</li>`).join('')}</ul>
    </div>
    <div class="ps-card">
      <h3>Reviews (REVIEW.md)</h3>
      <div class="big"><span class="ps-ok">${review.approved} approved</span> · <span class="${review.open.length ? 'ps-warn' : 'ps-ok'}">${review.open.length} open</span></div>
      <ul>${review.open.slice(0, 4).map((r) => `<li>[${escapeHtml(r.status)}] ${escapeHtml(r.change)}</li>`).join('')}</ul>
    </div>
    <div class="ps-card">
      <h3>DB tasks (DB_TASKS.md)</h3>
      <div class="big">${db.todo} TODO of ${db.tasks.length}</div>
      <ul>${dbTodo.slice(0, 5).map((t) => `<li>${escapeHtml(t.id)} ${escapeHtml(t.title)}</li>`).join('')}</ul>
    </div>
    <div class="ps-card">
      <h3>Open items (HANDOFF_AGY.md)</h3>
      <ul>${openItems.length ? openItems.map((i) => `<li>${escapeHtml(i)}</li>`).join('') : '<li>none listed</li>'}</ul>
    </div>`;
}

function renderRoster(roster, roleAgents) {
  const el = $('#roster');
  el.innerHTML = '';
  const byRole = new Map((roleAgents || []).map((a) => [a.role, a]));
  for (const r of roster || []) {
    const chip = document.createElement('div');
    chip.className = 'role-chip';
    const agent = byRole.get(r.name);
    chip.innerHTML = `
      <div class="r-name">${escapeHtml(r.name)} ${r.model ? `<span class="r-model">${escapeHtml(r.model)}</span>` : ''}
        ${agent ? `<span class="status-dot ${statusClass(agent.status)}" style="margin-left:auto"></span>` : ''}</div>
      <div class="r-desc">${escapeHtml(r.description || '')}</div>`;
    chip.title = 'scroll to agent card';
    chip.addEventListener('click', () => {
      if (!agent) return;
      const card = agentsEl.querySelector(`.agent-card[data-id="${agent.id}"]`);
      if (card) { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); card.style.borderColor = 'var(--accent)'; setTimeout(() => (card.style.borderColor = ''), 1500); }
    });
    el.appendChild(chip);
  }
}

$('#btn-refresh-project').addEventListener('click', async () => {
  try { await api('/api/project/refresh', { method: 'POST', body: '{}' }); } catch (e) { alert(e.message); }
  refresh();
});

$('#btn-send-task').addEventListener('click', async () => {
  const prompt = $('#task-prompt').value.trim();
  if (!prompt) return;
  const agentId = $('#task-agent').value || null;
  $('#task-prompt').value = '';
  try { await api('/api/tasks', { method: 'POST', body: JSON.stringify({ prompt, agentId }) }); }
  catch (e) { alert(e.message); }
});

$('#task-prompt').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#btn-send-task').click();
});

const dialog = $('#agent-dialog');
const form = $('#agent-form');
let editingId = null; // null = adding a new agent

function setCustomVisible(cli) {
  $('#custom-cmd-wrap').hidden = cli !== 'custom';
  form.elements.command.required = cli === 'custom';
}

function openAgentDialog(agent = null) {
  form.reset();
  editingId = agent ? agent.id : null;
  $('#dialog-title').textContent = agent ? `Edit agent “${agent.name}”` : 'Add agent';
  if (agent) {
    form.elements.name.value = agent.name;
    form.elements.cli.value = agent.cli;
    form.elements.model.value = agent.model || '';
    form.elements.cwd.value = agent.cwd || '';
    form.elements.autoApprove.checked = !!agent.autoApprove;
    form.elements.command.value = agent.command || '';
  }
  setCustomVisible(form.elements.cli.value);
  dialog.showModal();
}

$('#btn-add-agent').addEventListener('click', () => openAgentDialog());
$('#btn-dialog-cancel').addEventListener('click', () => dialog.close());
form.elements.cli.addEventListener('change', (e) => setCustomVisible(e.target.value));
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(form);
  const body = {
    name: fd.get('name').trim(),
    cli: fd.get('cli'),
    model: fd.get('model').trim() || null,
    cwd: fd.get('cwd').trim() || null,
    autoApprove: fd.get('autoApprove') === 'on',
    command: fd.get('command').trim() || null,
  };
  try {
    if (editingId) await api(`/api/agents/${editingId}`, { method: 'PATCH', body: JSON.stringify(body) });
    else await api('/api/agents', { method: 'POST', body: JSON.stringify(body) });
    dialog.close();
  } catch (err) { alert(err.message); }
});

refresh()
  .catch((e) => { connEl.textContent = `load failed: ${e.message}`; })
  .finally(connectEvents);
