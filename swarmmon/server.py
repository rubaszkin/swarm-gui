"""Stdlib HTTP server: REST API + SSE + static files for the swarm monitor."""

import json
import os
import queue
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from . import agents, board, config, project, sessions, sources, tasks
from .roster import read_roster, read_model_map, set_current_model, set_role_model


CLAUDE_MODELS = ['sonnet', 'opus', 'haiku',
                 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5',
                 'claude-fable-5-1', 'claude-fable-5-2']


def _vibe_catalog():
    """All model ids known to vibe's catalog cache, plus the registered (working) aliases."""
    try:
        with open(config.VIBE_HOME / 'model_catalog_cache.json', encoding='utf-8') as fh:
            import re
            s = fh.read()
        ids = sorted(set(re.findall(r'"([a-z0-9]+(?:-[a-z0-9]+)+)"', s)))
        ids = [i for i in ids if re.search(r'\d|mistral|glm|deepseek|vibe', i)]
        registered = read_model_map().get('available_models') or []
        for r in registered:
            if r not in ids:
                ids.append(r)
        return sorted(set(ids))
    except Exception:
        return read_model_map().get('available_models') or ['mistral-large-4-0']


_cli_models_cache = {}


def _refresh_cli_models():
    global _cli_models_cache
    try:
        _cli_models_cache = cli_models()
    except Exception:
        pass


def start_model_refresher():
    def loop():  # first fill right away, in the background: agy/ollama/lms listings can take seconds
        while True:
            _refresh_cli_models()
            time.sleep(30)
    threading.Thread(target=loop, daemon=True).start()


def cli_models():
    """All possible models per installed CLI: full claude IDs, vibe catalog, live ollama/lms."""
    out = {
        'claude': CLAUDE_MODELS,
        'agy': [],
        'vibe': _vibe_catalog(),
        'ollama': [],
        'lms': [],
        'proxy': sources.proxy_probe().get('models') or [],
    }
    try:
        import subprocess
        r = subprocess.run(['agy', 'models'], capture_output=True, text=True, timeout=30, creationflags=config.NO_WINDOW)
        out['agy'] = [l.split('	')[0].strip() for l in r.stdout.splitlines() if '	' in l]
    except Exception:
        pass
    try:
        import subprocess
        r = subprocess.run(['ollama', 'list'], capture_output=True, text=True, timeout=20, creationflags=config.NO_WINDOW)
        out['ollama'] = [l.split()[0] for l in r.stdout.splitlines()[1:] if l.strip()]
    except Exception:
        out['ollama'] = sources.ollama_probe().get('models') or []  # no CLI: ask the server
    try:
        import subprocess
        r = subprocess.run(['lms', 'ls'], capture_output=True, text=True, timeout=20, creationflags=config.NO_WINDOW)
        out['lms'] = [p[0] for l in r.stdout.splitlines() if (p := l.split()) and p[0] not in ('LLM', 'EMBEDDING') and not l.startswith('You have') and 'embed' not in p[0].lower()]
    except Exception:
        pass
    return out

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(BASE_DIR, 'web')

MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
        '.svg': 'image/svg+xml'}

_sse_queues = set()
_sse_lock = threading.Lock()


def broadcast(etype, payload):
    msg = f"data: {json.dumps({'type': etype, 'data': payload, 'at': time.strftime('%H:%M:%S')}, default=str)}\n\n"
    with _sse_lock:
        for q in list(_sse_queues):
            q.put(msg)


def _watcher_loop(interval=2.0):
    last_fp = last_sw = None
    while True:
        try:
            ss, fp = all_sessions()
            if fp != last_fp:
                last_fp = fp
                broadcast('sessions', ss)
            sw = sources.agy_swarm()
            sw_fp = sw and (sw['id'], sw['head'], tuple((m['name'], m['status'], m['activity']) for m in sw['members']))
            if sw_fp != last_sw:
                last_sw = sw_fp
                broadcast('swarm', sw)
        except Exception:
            pass
        time.sleep(interval)


def all_sessions():
    """Claude Code + Antigravity + Vibe sessions, newest first, plus a change fingerprint."""
    ss, fp = sessions.scan_sessions()
    ag = sources.agy_sessions()
    vb = sources.vibe_sessions()
    for x in ss:
        x.setdefault('source', 'claude')
    merged = sorted(ss + ag + vb, key=lambda x: x.get('mtime') or 0, reverse=True)
    return merged, (fp, tuple((x['session'], x['mtime'], x['active']) for x in ag),
                    tuple((x['session'], x['mtime'], x['active']) for x in vb))


def start_watcher():
    threading.Thread(target=_watcher_loop, daemon=True).start()


def agents_defined():
    """Which agents exist for the monitored folder, per tool: claude roles, vibe agents, agy swarm members."""
    out = {'claude': [r['name'] for r in read_roster()], 'vibe': [], 'agy': []}
    try:
        out['vibe'] = sorted(p.stem for p in (config.VIBE_HOME / 'agents').glob('*.toml') if p.is_file())
    except OSError:
        pass
    sw = sources.agy_swarm()
    if sw:
        out['agy'] = sorted(m['name'] for m in sw.get('members', []))
    return out


def list_projects():
    """Folders that have sessions, newest activity first — the folder switcher's options."""
    ss, _ = all_sessions()
    by = {}
    for s in ss:
        p = s.get('cwd') or s.get('project')
        if not p:
            continue
        e = by.setdefault(p, {'path': p, 'sessions': 0, 'live': 0, 'last': 0})
        e['sessions'] += 1
        if s.get('active'):
            e['live'] += 1
        e['last'] = max(e['last'], s.get('mtime') or 0)
    return sorted(by.values(), key=lambda e: e['last'], reverse=True)[:20]


class Handler(BaseHTTPRequestHandler):
    server_version = 'SwarmMon/0.1'

    def log_message(self, *a):  # quiet
        pass

    # ---------- request guards ----------
    def _host_ok(self):
        """Host allowlist: localhost names + SWARM_ALLOWED_HOSTS (port stripped)."""
        host = (self.headers.get('Host') or '').split(':')[0].strip('[]').lower()
        return host in {'localhost', '127.0.0.1', '::1'} | config.ALLOWED_HOSTS

    def _origin_ok(self):
        """If Origin is present it must match the Host header (same page, no cross-site POST)."""
        origin = self.headers.get('Origin')
        if not origin:
            return True
        return urlsplit(origin).netloc == (self.headers.get('Host') or '')

    def _guard_get(self):
        if not self._host_ok() or not self._origin_ok():
            self._json(403, {'error': 'forbidden'})
            return False
        return True

    def _guard_post(self):
        if not self._host_ok() or not self._origin_ok():
            self._json(403, {'error': 'forbidden'})
            return False
        if (self.headers.get('Content-Type') or '').split(';')[0].strip() != 'application/json':
            self._json(403, {'error': 'content-type must be application/json'})
            return False
        if self.headers.get('X-Swarm-Token') != config.TOKEN:
            self._json(403, {'error': 'bad or missing X-Swarm-Token'})
            return False
        return True

    # ---------- helpers ----------
    def _json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n > 1_000_000:
            raise ValueError('body too large')
        raw = self.rfile.read(n) if n else b'{}'
        return json.loads(raw.decode('utf-8'))

    def _static(self, path):
        if path == '/':
            path = '/index.html'
        full = os.path.normpath(os.path.join(WEB_DIR, path.lstrip('/')))
        if not full.startswith(WEB_DIR) or not os.path.isfile(full):
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b'not found')
            return
        with open(full, 'rb') as fh:
            data = fh.read()
        if path == '/index.html':  # inject the per-process token for the UI's POSTs
            data = data.replace(b'__SWARM_TOKEN__', config.TOKEN.encode())
        self.send_response(200)
        self.send_header('Content-Type', MIME.get(os.path.splitext(full)[1], 'application/octet-stream'))
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-cache, must-revalidate')
        self.end_headers()
        self.wfile.write(data)

    # ---------- routes ----------
    def do_GET(self):
        path = self.path.split('?')[0]
        if not self._guard_get():
            return
        try:
            if path == '/api/state':
                ss, _ = all_sessions()
                return self._json(200, {'roster': read_roster(), 'models': read_model_map(),
                                        'sessions': ss, 'tasks': tasks.list_tasks(),
                                        'project': str(config.PROJECT), 'title': config.title(),
                                        'dispatch': config.DISPATCH,
                                        'agents': agents.rows() if config.AGENTS else {'session': None, 'agents': []},
                                        'board': board.load(), 'endpoints': sources.status(),
                                        'project_state': project.state(),
                                        'projects': list_projects(),
                                        'agents_defined': agents_defined(),
                                        'swarm': sources.agy_swarm()})
            if path == '/api/events':
                return self._sse()
            if path.startswith('/api/tasks/') and path.endswith('/log'):
                tid = path.split('/')[3]
                return self._json(200, {'log': tasks.read_log(tid)})
            if path == '/api/health':
                return self._json(200, {'ok': True})
            if path == '/api/board':
                return self._json(200, board.load())
            if path == '/api/cli-models':
                return self._json(200, {'models': _cli_models_cache})
            return self._static(path)
        except Exception as e:
            return self._json(500, {'error': str(e)})

    def do_POST(self):
        path = self.path.split('?')[0]
        if not self._guard_post():
            return
        try:
            if path == '/api/tasks':
                body = self._body()
                t = tasks.add_task(body.get('prompt', ''), body.get('agent'),
                                   body.get('cli', 'claude'), body.get('model'),
                                   clis=body.get('clis'))
                return self._json(201, {'task': t})
            if path.startswith('/api/sessions/') and path.endswith('/run'):
                sid = path.split('/')[3]
                body = self._body()
                t = tasks.add_task(body.get('prompt', ''), body.get('agent'),
                                   body.get('cli', 'claude'), body.get('model'),
                                   session=sid)
                return self._json(201, {'task': t})
            if path == '/api/models':
                body = self._body()
                role = body.get('role')
                model = body.get('model')
                if not role or not model:
                    return self._json(400, {'error': 'role and model are required'})
                updated = set_role_model(role, model, body.get('cli'))
                broadcast('roster', read_roster())
                return self._json(200, {'role': role, 'model': updated.get('model'), 'cli': updated.get('cli'), 'roster': read_roster()})
            if path.startswith('/api/tasks/') and path.endswith('/stop'):
                tid = path.split('/')[3]
                ok = tasks.stop_task(tid)
                return self._json(200, {'ok': ok})
            if path == '/api/tasks/clear-errors':
                removed = tasks.clear_errors()
                broadcast('tasks', tasks.list_tasks())
                return self._json(200, {'removed': removed})
            if path == '/api/board/approve':
                body = self._body()
                t = board.approve(body.get('id', ''))
                if t is None:
                    return self._json(404, {'error': 'nothing to approve'})
                broadcast('board', board.load())
                return self._json(200, {'task': t, 'board': board.load()})
            if path == '/api/model-current':
                body = self._body()
                cur = set_current_model(body.get('model'), body.get('cli'))
                broadcast('roster', read_roster())
                return self._json(200, {'current': cur, 'models': read_model_map()})
            if path == '/api/project':
                body = self._body()
                p = str(body.get('path') or '')
                # only folders that actually have sessions (the switcher's list) plus the
                # folder the server was started with — never an arbitrary host directory
                allowed = {x['path'] for x in list_projects()}
                if config.INITIAL_PROJECT:
                    allowed.add(config.INITIAL_PROJECT)
                if p not in allowed or not os.path.isdir(p):
                    return self._json(400, {'error': 'folder not watched: ' + p})
                config.set_project(p)
                broadcast('project', {'project': str(config.PROJECT)})
                return self._json(200, {'project': str(config.PROJECT), 'projects': list_projects()})
            return self._json(404, {'error': 'not found'})
        except PermissionError as e:
            return self._json(403, {'error': str(e)})
        except ValueError as e:
            return self._json(400, {'error': str(e)})
        except Exception as e:
            return self._json(500, {'error': str(e)})

    def _sse(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Connection', 'keep-alive')
        self.end_headers()
        q = queue.Queue()
        with _sse_lock:
            _sse_queues.add(q)
        try:
            # send current snapshot immediately
            ss, _ = all_sessions()
            self.wfile.write(f"data: {json.dumps({'type': 'sessions', 'data': ss})}\n\n".encode())
            self.wfile.write(f"data: {json.dumps({'type': 'tasks', 'data': tasks.list_tasks()})}\n\n".encode())
            self.wfile.write(f"data: {json.dumps({'type': 'board', 'data': board.load()})}\n\n".encode())
            while True:
                try:
                    msg = q.get(timeout=15)
                    self.wfile.write(msg.encode())
                except queue.Empty:
                    self.wfile.write(b': ping\n\n')
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with _sse_lock:
                _sse_queues.discard(q)


def serve(port=8377, host='127.0.0.1'):
    tasks.load()
    tasks.on_event(lambda et, pl: broadcast(et, pl))
    tasks.start_worker()
    start_watcher()
    sources.start_prober()
    start_model_refresher()
    httpd = ThreadingHTTPServer((host, port), Handler)
    print(f'Swarm Monitor listening on http://{host}:{port}')
    print(f'Watching sessions in {sessions.PROJECTS_DIR}')
    print(f'Antigravity conversations in {config.AGY_HOME}' + ('' if config.AGY else ' (off)'))
    print(f'Vibe sessions in {config.VIBE_HOME / "logs" / "session"}' + ('' if config.VIBE else ' (off)'))
    print(f'Ollama at {config.OLLAMA_URL}; LLM proxy: {config.LLM_PROXY or "off (set SWARM_LLM_PROXY)"}')
    print(f'Dispatching tasks in {config.PROJECT or "(no folder yet — pick one in the UI)"}')
    httpd.serve_forever()
