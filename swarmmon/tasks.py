"""Task board: FIFO queue of tasks dispatched to swarm roles via claude/agy/vibe
CLIs. Tracks status (queued/running/done/error) and token usage per task.
Persists to data/tasks.json; logs to data/task-logs/<id>.log."""

import json
import os
import queue
import subprocess
import threading
import time
import uuid

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, 'data')
TASKS_FILE = os.path.join(DATA_DIR, 'tasks.json')
LOG_DIR = os.path.join(DATA_DIR, 'task-logs')
PROJECT_CWD = os.environ.get('SWARM_PROJECT', 'C:/Programming/Tenders' if os.name == 'nt' else '/c/Programming/Tenders')

_lock = threading.Lock()
_tasks = []          # list of task dicts, newest last
_by_id = {}
_q = queue.Queue()   # task ids waiting for a free worker
_worker = None
_listeners = []      # callbacks(event_type, payload)


def on_event(fn):
    _listeners.append(fn)


def _emit(etype, payload):
    for fn in _listeners:
        try:
            fn(etype, payload)
        except Exception:
            pass


def _persist():
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(TASKS_FILE, 'w', encoding='utf-8') as fh:
        json.dump([_public(t) for t in _tasks], fh, ensure_ascii=False, indent=1)


def load():
    global _tasks, _by_id
    try:
        with open(TASKS_FILE, encoding='utf-8') as fh:
            _tasks = json.load(fh)
    except (OSError, json.JSONDecodeError):
        _tasks = []
    for t in _tasks:
        if t['status'] == 'running':
            t['status'] = 'error'
            t['error'] = 'interrupted by restart'
        _by_id[t['id']] = t
    for t in _tasks:
        if t['status'] == 'queued':
            _q.put(t['id'])


def _public(t):
    return {k: v for k, v in t.items() if not k.startswith('_')}


def list_tasks():
    with _lock:
        return [_public(t) for t in _tasks]


def get_task(tid):
    with _lock:
        return _public(_by_id[tid]) if tid in _by_id else None


def add_task(prompt, agent=None, cli='claude', model=None):
    if not prompt or not prompt.strip():
        raise ValueError('prompt is required')
    if not model and agent:
        from .roster import mistral_for_role
        model = mistral_for_role(agent) if cli == 'vibe' else None
    t = {
        'id': uuid.uuid4().hex[:12],
        'prompt': prompt.strip(),
        'agent': agent,                # swarm role name or None
        'cli': cli,
        'model': model,                # model alias passed as --model (e.g. Mistral via vibe)
        'status': 'queued',
        'created_at': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'started_at': None,
        'finished_at': None,
        'tokens': {'input': 0, 'output': 0, 'cache_read': 0, 'cache_creation': 0},
        'error': None,
    }
    with _lock:
        _tasks.append(t)
        _by_id[t['id']] = t
        _persist()
    _q.put(t['id'])
    _emit('task', _public(t))
    return _public(t)


def stop_task(tid):
    with _lock:
        t = _by_id.get(tid)
        if t and t['status'] == 'running' and t.get('_proc'):
            _kill(t['_proc'])
            return True
    return False


def read_log(tid, max_bytes=200_000):
    path = os.path.join(LOG_DIR, f'{tid}.log')
    try:
        with open(path, 'rb') as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - max_bytes))
            return fh.read().decode('utf-8', errors='replace')
    except OSError:
        return ''


def _kill(proc):
    try:
        if os.name == 'nt':
            subprocess.run(['taskkill', '/pid', str(proc.pid), '/T', '/F'],
                           capture_output=True)
        else:
            proc.kill()
    except Exception:
        pass


def _role_prompt_file(role):
    """Materialize a swarm role (swarm/agents/<role>.md) as a plain system-prompt
    file for CLIs that don't read .claude/agents (e.g. vibe --system-prompt-file)."""
    import re
    src = os.path.join(BASE_DIR, 'swarm', 'agents', f'{role}.md')
    with open(src, encoding='utf-8') as fh:
        text = fh.read()
    body = re.sub(r'^---\n.*?\n---\n?', '', text, flags=re.S)  # strip frontmatter
    out_dir = os.path.join(DATA_DIR, 'agent-prompts')
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, f'{role}.md')
    with open(out, 'w', encoding='utf-8') as fh:
        fh.write(body)
    return out


def _build_cmd(t):
    prompt = t['prompt']
    model = ['--model', t['model']] if t.get('model') else []
    if t['cli'] == 'claude':
        # claude reads project agents from .claude/agents/ via --agent
        role = ['--agent', t['agent']] if t.get('agent') else []
        return ['claude', '-p', prompt, '--output-format', 'stream-json', *role, *model]
    if t['cli'] == 'agy':
        role = ['--agent', t['agent']] if t.get('agent') else []
        return ['agy', '-p', prompt, '--output-format', 'stream-json', *role, *model]
    if t['cli'] == 'vibe':
        # vibe agents live in ~/.vibe/agents/*.toml, so pass the role as system prompt;
        # --output-dir makes vibe write export.json with token usage on exit
        out_dir = os.path.join(LOG_DIR, f'{t["id"]}-export')
        args = ['vibe', '-p', prompt, '--output', 'streaming', '--output-dir', out_dir]
        if t.get('agent'):
            args += ['--system-prompt-file', _role_prompt_file(t['agent'])]
        return args + model
    raise ValueError(f"unsupported cli: {t['cli']}")


def _add_usage(tokens, usage):
    tokens['input'] += usage.get('input_tokens', usage.get('prompt_tokens', 0)) or 0
    tokens['output'] += usage.get('output_tokens', usage.get('completion_tokens', 0)) or 0
    tokens['cache_read'] += usage.get('cache_read_input_tokens', usage.get('cached_input_tokens', 0)) or 0
    tokens['cache_creation'] += usage.get('cache_creation_input_tokens', 0) or 0


def _accumulate(tokens, obj):
    """Pull token usage out of any NDJSON event (assistant message or result)."""
    if not isinstance(obj, dict):
        return
    usage = obj.get('usage') if isinstance(obj.get('usage'), dict) else None
    msg = obj.get('message')
    if isinstance(msg, dict) and isinstance(msg.get('usage'), dict):
        usage = msg['usage']
    if usage:
        _add_usage(tokens, usage)


def _merge_export_usage(t):
    """vibe writes export.json (with token usage) into --output-dir on exit."""
    path = os.path.join(LOG_DIR, f"{t['id']}-export", 'export.json')
    try:
        with open(path, encoding='utf-8') as fh:
            data = json.load(fh)
    except (OSError, json.JSONDecodeError):
        return

    # root-level usage is the session summary; nested ones are per-turn (avoid double count)
    if isinstance(data.get('usage'), dict):
        _add_usage(t['tokens'], data['usage'])
        return

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ('usage', 'tokens', 'token_usage') and isinstance(v, dict):
                    _add_usage(t['tokens'], v)
                else:
                    walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    walk(data)


def _run_one(t):
    os.makedirs(LOG_DIR, exist_ok=True)
    log_path = os.path.join(LOG_DIR, f"{t['id']}.log")
    with _lock:
        t['status'] = 'running'
        t['started_at'] = time.strftime('%Y-%m-%dT%H:%M:%S')
        _persist()
    _emit('task', _public(t))
    cmd = _build_cmd(t)
    with open(log_path, 'w', encoding='utf-8') as log:
        log.write(f"$ {' '.join(cmd[:2])} … (cwd: {PROJECT_CWD})\n")
        log.flush()
        try:
            proc = subprocess.Popen(cmd, cwd=PROJECT_CWD, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True, encoding='utf-8',
                                    errors='replace')
            with _lock:
                t['_proc'] = proc
            for line in proc.stdout:
                line = line.rstrip('\n')
                if not line:
                    continue
                log.write(line + '\n')
                log.flush()
                s = line.strip()
                if s.startswith('{') and s.endswith('}'):
                    try:
                        _accumulate(t['tokens'], json.loads(s))
                    except json.JSONDecodeError:
                        pass
                _emit('task_output', {'id': t['id'], 'line': line[:2000]})
            rc = proc.wait()
            if t['cli'] == 'vibe':
                _merge_export_usage(t)
        except FileNotFoundError as e:
            rc = -1
            log.write(f'spawn error: {e}\n')
            with _lock:
                t['error'] = str(e)
        finally:
            with _lock:
                t.pop('_proc', None)
    with _lock:
        t['status'] = 'done' if rc == 0 else 'error'
        if rc != 0 and not t.get('error'):
            t['error'] = f'exit code {rc}'
        t['finished_at'] = time.strftime('%Y-%m-%dT%H:%M:%S')
        _persist()
    _emit('task', _public(t))


def _worker_loop():
    while True:
        tid = _q.get()
        with _lock:
            t = _by_id.get(tid)
            if not t or t['status'] != 'queued':
                continue
        _run_one(t)


def start_worker():
    global _worker
    if _worker is None:
        _worker = threading.Thread(target=_worker_loop, daemon=True)
        _worker.start()
