// Swarm Monitor frontend: REST + SSE against the Python backend.

const state = { sessions: [], roster: [], tasks: [], project: '' };
const $ = (s) => document.querySelector(s);

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  return res.json();
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTok = (n) => (n >= 1_000_000 ? (n / 1_000_000).toFixed(2) + 'M' : n >= 1_000 ? (n / 1_000).toFixed(1) + 'k' : String(n));
const fmtIdle = (s) => (s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`);

// ---------- sessions ----------
function renderSessions() {
  const el = $('#sessions');
  const active = state.sessions.filter((s) => s.active);
  $('#btn-all-sessions').textContent = `all sessions (${state.sessions.length}) ▾`;
  if (!active.length) {
    el.innerHTML = `<span class="empty">No sessions running right now — ${state.sessions.length} idle. Click “all sessions ▾” to pick one.</span>`;
    return;
  }
  el.innerHTML = '';
  for (const s of active) {
    const card = document.createElement('div');
    card.className = 'session-card' + (s.active ? ' active' : '');
    card.innerHTML = `
      <div class="s-head">
        <span class="status-dot ${s.active ? 'status-active' : 'status-idle'}" title="${s.active ? 'active' : 'idle'}"></span>
        <span class="proj-name" title="${esc(s.project)}">${esc(s.project)}</span>
        ${s.model ? `<span class="model-badge">${esc(s.model)}</span>` : ''}
      </div>
      <div class="s-task">${esc(s.task || '(no prompt yet)')}</div>
      <div class="s-tokens">
        <span>in <b>${fmtTok(s.usage.input)}</b></span>
        <span>out <b>${fmtTok(s.usage.output)}</b></span>
        <span>cache read <b>${fmtTok(s.usage.cache_read)}</b></span>
        <span>cache write <b>${fmtTok(s.usage.cache_creation)}</b></span>
        <span>total <b class="tok">${fmtTok(s.total_tokens)}</b></span>
      </div>
      <div class="s-meta">${s.messages} messages · ${s.active ? 'active now' : 'idle ' + fmtIdle(s.idle_for_s)} · ${esc((s.session || '').slice(0, 8))}</div>
      <div class="s-last">${esc(s.last_event || '')}</div>`;
    card.style.cursor = 'pointer';
    card.title = 'click to open session picker';
    card.addEventListener('click', () => openSessionDialog(s.session));
    el.appendChild(card);
  }
}

// ---------- session picker ----------
let pickedSession = null;
function openSessionDialog(preselect) {
  pickedSession = preselect || null;
  renderSessionList();
  $('#session-dialog').showModal();
}
function renderSessionList() {
  const el = $('#session-list');
  el.innerHTML = '';
  for (const s of state.sessions) {
    const row = document.createElement('div');
    row.className = 'session-row' + (s.session === pickedSession ? ' picked' : '') + (s.active ? ' active' : '');
    row.innerHTML = `<span class="status-dot ${s.active ? 'status-active' : 'status-idle'}"></span>
      <b>${esc(s.project.split(/[\\/]/).pop())}</b>
      <span class="hint">${esc(s.model || '-')} · ${fmtTok(s.total_tokens)} tok · ${s.active ? 'running' : 'idle ' + fmtIdle(s.idle_for_s)}</span>
      <div class="hint">${esc((s.task || '').slice(0, 90))}</div>`;
    row.addEventListener('click', () => { pickedSession = s.session; renderSessionList(); });
    el.appendChild(row);
  }
  const s = state.sessions.find((x) => x.session === pickedSession);
  $('#session-run').hidden = !s;
  if (s) $('#session-run-title').textContent = `run in ${s.project} · ${s.session.slice(0, 8)}… (${s.model || 'unknown model'})`;
}
$('#btn-all-sessions').addEventListener('click', () => openSessionDialog(null));
$('#btn-session-run').addEventListener('click', async () => {
  const prompt = $('#session-prompt').value.trim();
  if (!prompt || !pickedSession) return;
  try {
    await api(`/api/sessions/${pickedSession}/run`, { method: 'POST', body: JSON.stringify({ prompt, cli: $('#session-cli').value }) });
    $('#session-dialog').close();
  } catch (e) { alert(e.message); }
});

// ---------- roster ----------
function mistralModels() {
  return (state.models && state.models.available_models) || ['mistral-large-4-0', 'deepseek-v4-1-flash-1017', 'zai-glm-5-3', 'zai-glm-5-3-flash'];
}

function renderRoster() {
  const el = $('#roster');
  el.innerHTML = '';
  const busyRoles = new Set(state.tasks.filter((t) => t.status === 'running' && t.agent).map((t) => t.agent));
  for (const r of state.roster) {
    const chip = document.createElement('div');
    chip.className = 'role-chip' + (busyRoles.has(r.name) ? ' busy' : '');
    chip.innerHTML = `
      <div class="r-name">${esc(r.name)}
        ${r.model ? `<span class="r-model" title="Claude tier from Tenders">${esc(r.model)}</span>` : ''}
        ${r.mistral ? `<button class="r-model mistral model-pick" data-role="${esc(r.name)}" title="Click to change model — ${esc(r.why || '')}">⚡ ${esc(r.mistral)} ▾</button>` : ''}
        ${busyRoles.has(r.name) ? '<span class="status-dot status-active" style="margin-left:auto"></span>' : ''}</div>
      <div class="r-desc">${esc(r.description || '')}</div>`;
    el.appendChild(chip);
  }
  document.querySelectorAll('.model-pick').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    showModelMenu(b, b.dataset.role);
  }));
  const sel = $('#task-agent');
  const cur = sel.value;
  sel.innerHTML = '<option value="">(orchestrator — no role)</option>' +
    state.roster.map((r) => `<option value="${esc(r.name)}">${esc(r.name)} — ⚡${esc(r.mistral || 'mistral-medium-3')}</option>`).join('');
  sel.value = cur;
  updateModelSelect();
}

let modelMenu = null;
function showModelMenu(anchor, role) {
  closeModelMenu();
  const r = state.roster.find((x) => x.name === role) || {};
  const current = r.mistral;
  modelMenu = document.createElement('div');
  modelMenu.className = 'model-menu';
  const groups = (state.cliModels || {});
  const cliNames = { claude: 'claude', agy: 'agy', vibe: 'mistral (vibe)', ollama: 'ollama', lms: 'lm studio' };
  let html = `<div class="mm-title">model for ${esc(role)} — all installed CLIs</div>`;
  for (const cli of Object.keys(cliNames)) {
    const models = groups[cli] || [];
    if (!models.length) continue;
    html += `<div class="mm-group">${cliNames[cli]}</div>` +
      models.map((m) => `<button class="mm-item ${m === current ? 'current' : ''}" data-model="${esc(m)}" data-cli="${cli}">${esc(m)}${m === current ? ' ✓' : ''}</button>`).join('');
  }
  modelMenu.innerHTML = html;
  document.body.appendChild(modelMenu);
  const rect = anchor.getBoundingClientRect();
  modelMenu.style.left = Math.min(rect.left, window.innerWidth - 280) + 'px';
  modelMenu.style.top = (rect.bottom + 4) + 'px';
  modelMenu.querySelectorAll('.mm-item').forEach((b) => (b.onclick = async () => {
    closeModelMenu();
    try {
      const res = await api('/api/models', { method: 'POST', body: JSON.stringify({ role, model: b.dataset.model, cli: b.dataset.cli }) });
      state.roster = res.roster;
      renderRoster();
    } catch (e2) { alert(e2.message); }
  }));
}
function closeModelMenu() { if (modelMenu) { modelMenu.remove(); modelMenu = null; } }
document.addEventListener('click', (e) => { if (modelMenu && !modelMenu.contains(e.target)) closeModelMenu(); });

function checkedClis() {
  return [...document.querySelectorAll('#cli-picker input:checked')].map((c) => c.value);
}

// A model picked by hand survives the 5 s redraws until the CLI or role changes.
let modelTouched = false;
let modelKey = '';
function updateModelSelect() {
  const sel = $('#task-model');
  const clis = checkedClis();
  const first = clis[0] || 'vibe';
  const roleName = $('#task-agent').value;
  const key = `${first}|${roleName}`;
  if (key !== modelKey) { modelTouched = false; modelKey = key; }
  const role = state.roster.find((r) => r.name === roleName);
  const list = (state.cliModels && state.cliModels[first]) || (first === 'vibe' ? mistralModels() : []);
  const prev = sel.value;
  const suggested = role && role.mistral && (role.cli || 'vibe') === first ? role.mistral : (list[0] || '');
  const want = modelTouched && (prev === '' || list.includes(prev)) ? prev : suggested;
  sel.innerHTML = '<option value="">auto (per-CLI default)</option>' +
    list.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  sel.value = list.includes(want) ? want : '';
  sel.title = clis.length > 1
    ? `Model applies to ${first} only; the other CLIs use their default`
    : 'Model for the selected CLI (auto = per-CLI default)';
}

document.querySelectorAll('#cli-picker input').forEach((c) => c.addEventListener('change', updateModelSelect));
$('#task-model').addEventListener('change', () => { modelTouched = true; });

// ---------- task board ----------
function renderTasks() {
  const counts = { queued: 0, running: 0, done: 0, error: 0 };
  for (const t of state.tasks) if (t.status in counts) counts[t.status]++;
  $('#live-counts').textContent = `▶ ${counts.running} running · ⏳ ${counts.queued} queued`;
  $('#live-counts').style.color = counts.running ? 'var(--green)' : 'var(--muted)';
  for (const st of ['queued', 'running', 'done', 'error']) {
    const col = $(`#col-${st}`);
    const list = state.tasks.filter((t) => t.status === st);
    $(`#c-${st}`).textContent = list.length;
    col.innerHTML = '';
    for (const t of list.slice().reverse()) {
      const card = document.createElement('div');
      card.className = `task-card st-${st}`;
      const tot = t.tokens.input + t.tokens.output + t.tokens.cache_read + t.tokens.cache_creation;
      card.innerHTML = `
        <div class="t-prompt">${esc(t.prompt)}</div>
        <div class="t-meta">
          <span>${esc(t.agent || 'orchestrator')} · ${esc(t.cli)}${t.model ? ` · ⚡${esc(t.model)}` : ''}</span>
          ${tot ? `<span class="tok">${fmtTok(tot)} tok (in ${fmtTok(t.tokens.input)} / out ${fmtTok(t.tokens.output)})</span>` : ''}
          ${t.error ? `<span style="color:var(--red)">${esc(t.error)}</span>` : ''}
        </div>
        <div class="t-actions">
          <button class="btn small" data-log="${t.id}">log</button>
          ${t.status === 'running' ? `<button class="btn small danger" data-stop="${t.id}">stop</button>` : ''}
        </div>`;
      col.appendChild(card);
    }
  }
  document.querySelectorAll('[data-log]').forEach((b) => (b.onclick = () => showLog(b.dataset.log)));
  document.querySelectorAll('[data-stop]').forEach((b) => (b.onclick = async () => {
    try { await api(`/api/tasks/${b.dataset.stop}/stop`, { method: 'POST' }); } catch (e) { alert(e.message); }
  }));
}

async function showLog(id) {
  try {
    const { log } = await api(`/api/tasks/${id}/log`);
    $('#log-title').textContent = `Task ${id} — log`;
    $('#log-body').textContent = log || '(empty)';
    $('#log-dialog').showModal();
  } catch (e) { alert(e.message); }
}

// ---------- SSE ----------
function connect() {
  const es = new EventSource('/api/events');
  es.onopen = () => { $('#conn').textContent = 'live'; $('#conn').className = 'conn on'; };
  es.onerror = () => { $('#conn').textContent = 'reconnecting…'; $('#conn').className = 'conn off'; };
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'sessions') { state.sessions = ev.data; renderSessions(); }
    else if (ev.type === 'roster') { state.roster = ev.data; renderRoster(); }
    else if (ev.type === 'tasks' || ev.type === 'task') {
      if (ev.type === 'tasks') state.tasks = ev.data;
      else {
        const i = state.tasks.findIndex((t) => t.id === ev.data.id);
        if (i >= 0) state.tasks[i] = ev.data; else state.tasks.push(ev.data);
      }
      renderTasks();
      renderTokens();
      renderRoster();
    }
  };
}

// ---------- wiring ----------
function renderTokens() {
  const body = $('#tok-body');
  const foot = $('#tok-foot');
  body.innerHTML = '';
  const tot = { input: 0, output: 0, cache_read: 0, cache_creation: 0 };
  for (const t of state.tasks.slice().reverse()) {
    const tr = document.createElement('tr');
    const total = t.tokens.input + t.tokens.output + t.tokens.cache_read + t.tokens.cache_creation;
    for (const k of ['input', 'output', 'cache_read', 'cache_creation']) tot[k] += t.tokens[k];
    tr.innerHTML = `<td>${esc(t.id.slice(0, 8))}<br><span style="color:var(--muted)">${esc(t.prompt.slice(0, 40))}</span></td>
      <td>${esc(t.agent || 'orchestrator')}</td><td>${esc(t.model || '-')}</td><td>${esc(t.status)}</td>
      <td>${fmtTok(t.tokens.input)}</td><td>${fmtTok(t.tokens.output)}</td>
      <td>${fmtTok(t.tokens.cache_read)}</td><td>${fmtTok(t.tokens.cache_creation)}</td>
      <td class="tok">${fmtTok(total)}</td>`;
    body.appendChild(tr);
  }
  const grand = tot.input + tot.output + tot.cache_read + tot.cache_creation;
  foot.innerHTML = `<tr><td>TOTAL (${state.tasks.length} tasks)</td><td></td><td></td><td></td>
    <td>${fmtTok(tot.input)}</td><td>${fmtTok(tot.output)}</td><td>${fmtTok(tot.cache_read)}</td>
    <td>${fmtTok(tot.cache_creation)}</td><td>${fmtTok(grand)}</td></tr>`;
}

let refreshing = false;
async function refresh() {
  if (refreshing) return; // don't stack 5 s polls when the server is slow
  refreshing = true;
  try { await doRefresh(); } finally { refreshing = false; }
}

async function doRefresh() {
  const s = await api('/api/state');
  state.sessions = s.sessions; state.roster = s.roster; state.tasks = s.tasks; state.models = s.models; state.project = s.project;
  $('#proj').textContent = `tasks dir: ${s.project}`;
  // cli-models is cached server-side; fetch without blocking the render
  api('/api/cli-models').then((cm) => { state.cliModels = cm.models; updateModelSelect(); }).catch(() => {});
  const now = new Date();
  $('#refresh-info').textContent = `· auto-refresh 5s · updated ${now.toLocaleTimeString()}`;
  for (const fn of [renderSessions, renderRoster, renderTasks, renderTokens]) {
    try { fn(); } catch (e) { console.error(e); }
  }
}

$('#btn-send').addEventListener('click', async () => {
  const prompt = $('#task-prompt').value.trim();
  if (!prompt) return;
  $('#task-prompt').value = '';
  try {
    const clis = checkedClis();
    if (!clis.length) { $('#task-prompt').value = prompt; alert('Select at least one CLI.'); return; }
    const body = { prompt, agent: $('#task-agent').value || null, model: $('#task-model').value || null };
    if (clis.length === 1) body.cli = clis[0]; else body.clis = clis;
    await api('/api/tasks', { method: 'POST', body: JSON.stringify(body) });
  } catch (e) { alert(e.message); }
});
$('#task-prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#btn-send').click(); });
$('#task-agent').addEventListener('change', updateModelSelect);
$('#btn-refresh').addEventListener('click', () => refresh().catch((e) => alert(e.message)));
document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === tab));
  $('#tab-board').hidden = tab.dataset.tab !== 'board';
  $('#tab-tokens').hidden = tab.dataset.tab !== 'tokens';
}));

refresh()
  .catch((e) => { $('#conn').textContent = `load failed: ${e.message}`; })
  .finally(connect); // connect even if the first load failed
setInterval(() => { refresh().catch(() => {}); }, 5000); // current task refresh every 5 s
