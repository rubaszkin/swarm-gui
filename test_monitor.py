#!/usr/bin/env python3
"""Unit/integration tests for the swarm monitor: the HTTP server runs on a free port
with a temp data dir; covers /api/state, board approve, the POST guards (token,
cross-origin, Host, content-type), dispatch disabled, and tasks._build_cmd."""

import http.client
import json
import os
import tempfile
import threading
import unittest

_TMP = tempfile.mkdtemp(prefix='swarmmon-test-')
os.environ['SWARM_DATA'] = _TMP
os.environ['SWARM_DISPATCH'] = '0'  # dispatch-disabled is the safe default under test
os.environ['SWARM_PROJECT'] = _TMP

from swarmmon import board, config, tasks  # noqa: E402
from swarmmon.server import Handler  # noqa: E402
from http.server import ThreadingHTTPServer  # noqa: E402


def _free_server():
    httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


class ServerCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = _free_server()
        cls.base = f'http://127.0.0.1:{cls.httpd.server_address[1]}'
        cls.token = config.TOKEN

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def _req(self, method, path, body=None, headers=None):
        """http.client (not urllib): urllib mishandles an explicit Host header and flakes."""
        # /api/state scans session files and runs git on a cold cache — allow for that
        conn = http.client.HTTPConnection('127.0.0.1', self.httpd.server_address[1], timeout=20)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            r = conn.getresponse()
            return r.status, r.read()
        finally:
            conn.close()

    def get(self, path, headers=None):
        return self._req('GET', path, headers=headers)

    def post(self, path, body, token='__sentinel__', content_type='application/json',
             origin=None, host=None):
        headers = {'Content-Type': content_type}
        if token != '__sentinel__':
            headers['X-Swarm-Token'] = token
        if origin:
            headers['Origin'] = origin
        if host:
            headers['Host'] = host
        code, raw = self._req('POST', path, body=json.dumps(body).encode(), headers=headers)
        try:
            return code, json.loads(raw.decode() or b'{}')
        except ValueError:
            return code, {}

    def test_state(self):
        code, body = self.get('/api/state')
        self.assertEqual(code, 200)
        s = json.loads(body)
        for key in ('sessions', 'roster', 'tasks', 'board', 'project', 'project_state'):
            self.assertIn(key, s)
        self.assertEqual(s['dispatch'], False)

    def test_index_injects_token(self):
        code, body = self.get('/')
        self.assertEqual(code, 200)
        html = body.decode()
        self.assertIn(f'<meta name="swarm-token" content="{self.token}"', html)

    def test_board_approve(self):
        t = board.set_task('test approve me', status='waiting', approve_msg='ok?')
        tid = board.task_id(t)
        code, body = self.post('/api/board/approve', {'id': tid}, token=self.token)
        self.assertEqual(code, 200)
        self.assertTrue(body['task']['approved'])
        # second approve: nothing left to approve
        code, body = self.post('/api/board/approve', {'id': tid}, token=self.token)
        self.assertEqual(code, 404)

    def test_bad_token(self):
        code, body = self.post('/api/board/approve', {'id': 'x'}, token='wrong')
        self.assertEqual(code, 403)
        code, body = self.post('/api/board/approve', {'id': 'x'})  # missing header
        self.assertEqual(code, 403)

    def test_cross_origin(self):
        code, _ = self.post('/api/board/approve', {'id': 'x'}, token=self.token,
                            origin='http://evil.example')
        self.assertEqual(code, 403)

    def test_bad_host(self):
        code, _ = self.get('/api/state', headers={'Host': 'evil.example'})
        self.assertEqual(code, 403)
        code, _ = self.get('/api/state', headers={'Host': 'localhost'})
        self.assertEqual(code, 200)

    def test_wrong_content_type(self):
        code, _ = self.post('/api/board/approve', {'id': 'x'}, token=self.token,
                            content_type='text/plain')
        self.assertEqual(code, 403)

    def test_dispatch_disabled(self):
        code, body = self.post('/api/tasks', {'prompt': 'x'}, token=self.token)
        self.assertEqual(code, 403)
        self.assertIn('dispatch is off', body.get('error', ''))


class BuildCmdCase(unittest.TestCase):
    def test_claude(self):
        t = {'id': 't1', 'prompt': 'do it', 'cli': 'claude', 'agent': 'qa', 'model': 'opus', 'session': None}
        cmd = tasks._build_cmd(t)
        self.assertEqual(cmd[0], 'claude')
        self.assertIn('-p', cmd)
        self.assertIn('do it', cmd)

    def test_vibe(self):
        t = {'id': 't2', 'prompt': 'hello', 'cli': 'vibe', 'agent': None, 'model': 'mistral-large-4-0', 'session': None}
        cmd = tasks._build_cmd(t)
        self.assertEqual(cmd[0], 'vibe')
        self.assertIn('hello', cmd)

    def test_resume(self):
        t = {'id': 't3', 'prompt': 'go on', 'cli': 'claude', 'agent': None, 'model': None, 'session': 'abc123'}
        cmd = tasks._build_cmd(t)
        self.assertIn('-r', cmd)
        self.assertIn('abc123', cmd)


if __name__ == '__main__':
    unittest.main()
