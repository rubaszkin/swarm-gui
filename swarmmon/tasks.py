"""Task board: FIFO queue of tasks dispatched to swarm roles via claude/agy/vibe
CLIs. Tracks status (queued/running/done/error) and token usage per task.
Persists to data/tasks.json; logs to data/task-logs/<id>.log."""

import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid

from . import config, roster, sources


def _data_dir():
    return str(config.DATA_DIR)


def _tasks_file():
    return os.path.join(_data_dir(), 'tasks.json')


def _log_dir():
    return os.path.join(_data_dir(), 'task-logs')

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
    os.makedirs(_data_dir(), exist_ok=True)
    tmp = _tasks_file() + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump([_public(t) for t in _tasks], fh, ensure_ascii=False, indent=1)
    os.replace(tmp, _tasks_file())


def load():
    global _tasks, _by_id
    try:
        with open(_tasks_file(), encoding='utf-8') as fh:
            data = json.load(fh)
        _tasks = data if isinstance(data, list) else []
    except (OSError, json.JSONDecodeError):
        _tasks = []
    _tasks = [t for t in _tasks if isinstance(t, dict) and t.get('id') and t.get('status')]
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


def clear_errors():
    """Drop finished error tasks from the board (the alerts tab's Clear Errors button)."""
    with _lock:
        before = len(_tasks)
        kept = [t for t in _tasks if t.get('status') != 'error']
        removed = before - len(kept)
        if removed:
            _tasks[:] = kept
            _by_id.clear()
            for t in _tasks:
                _by_id[t['id']] = t
            _persist()
    return removed


def get_task(tid):
    with _lock:
        return _public(_by_id[tid]) if tid in _by_id else None


CLIS = ['claude', 'agy', 'vibe', 'ollama', 'lms', 'proxy']


def add_task(prompt, agent=None, cli='claude', model=None, clis=None, session=None, batch=None):
    """Create one task. If `clis` is a list, one task per CLI sharing a batch id."""
    if clis:
        batch = batch or uuid.uuid4().hex[:8]
        out = []
        for c in clis:
            out.append(add_task(prompt, agent=agent, cli=c, model=model, session=session, batch=batch))
        return out
    if not config.DISPATCH:
        raise PermissionError('task dispatch is off on this server (SWARM_DISPATCH=0)')
    if not config.PROJECT:
        raise PermissionError('pick a folder to monitor first (folder switcher in the header)')
    if not prompt or not prompt.strip():
        raise ValueError('prompt is required')
    if cli not in CLIS:
        raise ValueError(f"unsupported cli: {cli}")
    if agent:
        roster.role_file(agent)  # unknown role -> ValueError
    if session and not re.fullmatch(r'[A-Za-z0-9-]{8,64}', session):
        raise ValueError('bad session id')
    if model and not re.fullmatch(r'[A-Za-z0-9._:/@+-]{1,120}', model):
        raise ValueError('bad model name')
    if not model and agent:
        model = roster.model_for(agent, cli)
    if not model and cli in ('ollama', 'lms', 'proxy'):
        model = default_local_model(cli)
    t = {
        'id': uuid.uuid4().hex[:12],
        'batch': batch,
        'prompt': prompt.strip(),
        'agent': agent,                # swarm role name or None
        'cli': cli,
        'model': model,                # model alias passed as --model (e.g. Mistral via vibe)
        'session': session,            # claude session id to resume, if any
        'status': 'queued',
        'project': str(config.PROJECT),  # folder this task runs in; UI scopes by it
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
    if not re.fullmatch(r'[0-9a-f]{12}', tid or ''):
        return ''
    path = os.path.join(_log_dir(), f'{tid}.log')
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
                           capture_output=True, creationflags=config.NO_WINDOW)
        else:
            proc.kill()
    except Exception:
        pass


def _role_prompt_file(role):
    """Materialize a role (<project>/.claude/agents/<role>.md) as a plain system-prompt
    file for CLIs that don't read .claude/agents (e.g. vibe --system-prompt-file)."""
    text = roster.role_file(role).read_text(encoding='utf-8')
    body = re.sub(r'^---\r?\n.*?\r?\n---\r?\n?', '', text, flags=re.S)  # strip frontmatter
    out_dir = os.path.join(_data_dir(), 'agent-prompts')
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, f'{role}.md')
    with open(out, 'w', encoding='utf-8') as fh:
        fh.write(body)
    return out


def default_local_model(cli):
    """First available model for ollama / lms / proxy."""
    try:
        if cli == 'proxy':
            models = sources.proxy_probe().get('models') or []
            return models[0] if models else None
        if cli == 'ollama' and not shutil.which('ollama'):
            models = sources.ollama_probe().get('models') or []
            return models[0] if models else None
        if cli == 'ollama':
            out = subprocess.run(['ollama', 'list'], capture_output=True, text=True, timeout=15, creationflags=config.NO_WINDOW).stdout
            for line in out.splitlines()[1:]:
                name = line.split()[0]
                if name and not name.startswith('NAME'):
                    return name
        if cli == 'lms':
            out = subprocess.run(['lms', 'ls'], capture_output=True, text=True, timeout=15, creationflags=config.NO_WINDOW).stdout
            for line in out.splitlines():
                parts = line.split()
                if parts and parts[0] != 'LLM' and not line.startswith('You have'):
                    return parts[0]
    except Exception:
        pass
    return None


def _build_cmd(t):
    prompt = t['prompt']
    model = t.get('model')
    resume = t.get('session')
    if t['cli'] == 'claude':
        args = ['claude', '-p', prompt, '--output-format', 'stream-json']
        if resume:
            args += ['-r', resume]
        if t.get('agent'):
            args += ['--agent', t['agent']]
        if model:
            args += ['--model', model]
        return args
    if t['cli'] == 'agy':
        args = ['agy', '-p', prompt, '--output-format', 'stream-json']
        if resume:
            args += ['-r', resume]
        if t.get('agent'):
            args += ['--agent', t['agent']]
        if model:
            args += ['--model', model]
        return args
    if t['cli'] == 'vibe':
        # vibe agents live in ~/.vibe/agents/*.toml, so pass the role as system prompt;
        # --output-dir makes vibe write export.json with token usage on exit
        out_dir = os.path.join(_log_dir(), f'{t["id"]}-export')
        args = ['vibe', '-p', prompt, '--output', 'streaming', '--output-dir', out_dir]
        if resume:
            args += ['--resume', resume]
        if t.get('agent'):
            args += ['--system-prompt-file', _role_prompt_file(t['agent'])]
        if model:
            args += ['--model', model]
        return args
    if t['cli'] == 'ollama':
        if not model:
            raise ValueError('ollama requires a model (ollama list)')
        if shutil.which('ollama'):
            return ['ollama', 'run', model, prompt, '--verbose']
        # no CLI here (e.g. Ollama on another box or in Docker): its OpenAI-compatible API
        return _llmcall(config.OLLAMA_URL + '/v1', model, t, prompt)
    if t['cli'] == 'proxy':
        base = sources.proxy_base()
        if not base:
            raise ValueError('no LLM proxy configured (set SWARM_LLM_PROXY)')
        if not model:
            raise ValueError('proxy requires a model (see its /v1/models)')
        return _llmcall(base, model, t, prompt, key_env='SWARM_LLM_PROXY_KEY')
    if t['cli'] == 'lms':
        if not model:
            raise ValueError('lms requires a model (lms ls)')
        args = ['lms', 'chat', model, '-p', prompt, '--stats', '-y']
        if t.get('agent'):
            args += ['-s', _role_prompt_file(t['agent'])]
        return args
    raise ValueError(f"unsupported cli: {t['cli']}")


def _llmcall(base, model, t, prompt, key_env=None):
    args = [sys.executable, '-m', 'swarmmon.llmcall', '--base', base, '--model', model]
    if key_env:
        args += ['--key-env', key_env]
    if t.get('agent'):
        args += ['--system-file', _role_prompt_file(t['agent'])]
    return args + ['--', prompt]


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
    path = os.path.join(_log_dir(), f"{t['id']}-export", 'export.json')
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


def _parse_local_stats(t, line):
    """Best-effort token extraction from ollama --verbose / lms --stats output."""
    if t['cli'] == 'ollama':
        m = re.search(r'prompt eval count:\s*(\d+)', line)
        if m:
            t['tokens']['input'] += int(m.group(1))
        m = re.search(r'eval count:\s*(\d+)', line)
        if m:
            t['tokens']['output'] += int(m.group(1))
    elif t['cli'] == 'lms':
        m = re.search(r'(?:prompt|input)[^\d]*(\d+)\s*tokens?', line, re.I)
        if m:
            t['tokens']['input'] += int(m.group(1))
        m = re.search(r'(?:completion|output)[^\d]*(\d+)\s*tokens?', line, re.I)
        if m:
            t['tokens']['output'] += int(m.group(1))


def _run_one(t):
    os.makedirs(_log_dir(), exist_ok=True)
    log_path = os.path.join(_log_dir(), f"{t['id']}.log")
    with _lock:
        t['status'] = 'running'
        t['started_at'] = time.strftime('%Y-%m-%dT%H:%M:%S')
        _persist()
    _emit('task', _public(t))
    with open(log_path, 'w', encoding='utf-8') as log:
        log.write(f"$ {t['cli']} … (cwd: {config.PROJECT})\n")
        log.flush()
        try:
            cmd = _build_cmd(t)
            env = dict(os.environ, PYTHONPATH=str(config.BASE_DIR) + os.pathsep + os.environ.get('PYTHONPATH', ''))
            proc = subprocess.Popen(cmd, cwd=str(config.PROJECT), env=env, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True, encoding='utf-8',
                                    errors='replace', creationflags=config.NO_WINDOW)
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
                else:
                    _parse_local_stats(t, s)
                _emit('task_output', {'id': t['id'], 'line': line[:2000]})
            rc = proc.wait()
            if t['cli'] == 'vibe':
                _merge_export_usage(t)
        except (OSError, ValueError) as e:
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
