# E2E check for the Python swarm monitor (server must run on :8377).
import json
import threading
import time
import urllib.request

BASE = 'http://localhost:8377'


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=5) as r:
        return json.loads(r.read().decode())


def post(path, body):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.status, json.loads(r.read().decode())


# 1. static page + state
with urllib.request.urlopen(BASE + '/', timeout=5) as r:
    html = r.read().decode()
print('GET / ->', 'index ok' if 'Swarm Monitor' in html else 'HTML MISSING')

s = get('/api/state')
print('state: roster =', len(s['roster']), 'roles | sessions =', len(s['sessions']),
      '| tasks =', len(s['tasks']), '| project =', s['project'])
assert len(s['roster']) == 8
assert len(s['sessions']) > 0
top = s['sessions'][0]
print('top session:', top['project'], top['model'], 'tokens:', top['total_tokens'])

# 2. SSE receives a sessions snapshot
received = []


def listen():
    req = urllib.request.urlopen(BASE + '/api/events', timeout=10)
    start = time.time()
    buf = ''
    while time.time() - start < 4:
        chunk = req.read1(4096)
        if not chunk:
            break
        buf += chunk.decode()
        while '\n\n' in buf:
            msg, buf = buf.split('\n\n', 1)
            if msg.startswith('data: '):
                received.append(json.loads(msg[6:]))


t = threading.Thread(target=listen)
t.start()
t.join()
types = [e['type'] for e in received]
print('SSE event types received:', types[:5])
assert 'sessions' in types and 'tasks' in types

# 3. dispatch a task (will spawn claude; we stop it immediately to avoid a real LLM call)
st, body = post('/api/tasks', {'prompt': 'monitor self-test (stopped immediately)', 'agent': 'qa', 'cli': 'claude'})
tid = body['task']['id']
print('POST /api/tasks ->', st, tid)
time.sleep(1.0)
post(f'/api/tasks/{tid}/stop', {})
time.sleep(1.0)
tasks_now = get('/api/state')['tasks']
t = [x for x in tasks_now if x['id'] == tid][0]
print('task after stop:', t['status'], '| error:', t['error'])
log = get(f'/api/tasks/{tid}/log')['log']
print('log bytes:', len(log))

print('MONITOR E2E PASS')
