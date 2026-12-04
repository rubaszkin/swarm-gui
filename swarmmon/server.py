"""Stdlib HTTP server: REST API + SSE + static files for the swarm monitor."""

import json
import os
import queue
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import sessions, tasks
from .roster import read_roster, read_model_map, set_role_model


def cli_models():
    """Available models per CLI: static aliases for cloud CLIs, live lists for local ones."""
    out = {
        'claude': ['sonnet', 'opus', 'haiku'],
        'agy': ['sonnet', 'opus', 'haiku'],
        'vibe': (read_model_map().get('available_models') or ['mistral-large-4-0']),
        'ollama': [],
        'lms': [],
    }
    try:
        import subprocess
        r = subprocess.run(['ollama', 'list'], capture_output=True, text=True, timeout=20)
        out['ollama'] = [l.split()[0] for l in r.stdout.splitlines()[1:] if l.strip()]
    except Exception:
        pass
    try:
        import subprocess
        r = subprocess.run(['lms', 'ls'], capture_output=True, text=True, timeout=20)
        out['lms'] = [p[0] for l in r.stdout.splitlines() if (p := l.split()) and p[0] != 'LLM' and not l.startswith('You have')]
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
    last_fp = None
    while True:
        try:
            ss, fp = sessions.scan_sessions()
            if fp != last_fp:
                last_fp = fp
                broadcast('sessions', ss)
        except Exception:
            pass
        time.sleep(interval)


def start_watcher():
    threading.Thread(target=_watcher_loop, daemon=True).start()


class Handler(BaseHTTPRequestHandler):
    server_version = 'SwarmMon/0.1'

    def log_message(self, *a):  # quiet
        pass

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
        self.send_response(200)
        self.send_header('Content-Type', MIME.get(os.path.splitext(full)[1], 'application/octet-stream'))
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    # ---------- routes ----------
    def do_GET(self):
        path = self.path.split('?')[0]
        try:
            if path == '/api/state':
                ss, _ = sessions.scan_sessions()
                return self._json(200, {'roster': read_roster(), 'models': read_model_map(),
                                        'sessions': ss, 'tasks': tasks.list_tasks(),
                                        'project': tasks.PROJECT_CWD})
            if path == '/api/events':
                return self._sse()
            if path.startswith('/api/tasks/') and path.endswith('/log'):
                tid = path.split('/')[3]
                return self._json(200, {'log': tasks.read_log(tid)})
            if path == '/api/health':
                return self._json(200, {'ok': True})
            if path == '/api/cli-models':
                return self._json(200, {'models': cli_models()})
            return self._static(path)
        except Exception as e:
            return self._json(500, {'error': str(e)})

    def do_POST(self):
        path = self.path.split('?')[0]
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
                updated = set_role_model(role, model)
                broadcast('roster', read_roster())
                return self._json(200, {'role': role, 'model': updated['mistral'], 'roster': read_roster()})
            if path.startswith('/api/tasks/') and path.endswith('/stop'):
                tid = path.split('/')[3]
                ok = tasks.stop_task(tid)
                return self._json(200, {'ok': ok})
            return self._json(404, {'error': 'not found'})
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
            ss, _ = sessions.scan_sessions()
            self.wfile.write(f"data: {json.dumps({'type': 'sessions', 'data': ss})}\n\n".encode())
            self.wfile.write(f"data: {json.dumps({'type': 'tasks', 'data': tasks.list_tasks()})}\n\n".encode())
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


def serve(port=8377):
    tasks.load()
    tasks.on_event(lambda et, pl: broadcast(et, pl))
    tasks.start_worker()
    start_watcher()
    httpd = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    print(f'Swarm Monitor listening on http://localhost:{port}')
    print(f'Watching sessions in {sessions.PROJECTS_DIR}')
    print(f'Dispatching tasks in {tasks.PROJECT_CWD}')
    httpd.serve_forever()
