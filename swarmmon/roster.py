"""Swarm roster: parse role definitions from swarm/agents/*.md (copied from
Tenders) and attach the suitable Mistral model per role from swarm/models.json."""

import json
import os
import re

SWARM_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'swarm')
ROSTER_DIR = os.path.join(SWARM_DIR, 'agents')
MODELS_FILE = os.path.join(SWARM_DIR, 'models.json')


def read_model_map():
    try:
        with open(MODELS_FILE, encoding='utf-8') as fh:
            return json.load(fh)
    except (OSError, json.JSONDecodeError):
        return {'roles': {}, 'default': {'mistral': 'mistral-medium-3'}}


def _frontmatter(text):
    m = re.match(r'^---\n(.*?)\n---', text, re.S)
    if not m:
        return {}
    out = {}
    for line in m.group(1).splitlines():
        kv = re.match(r'^(\w+):\s*(.*)$', line)
        if kv:
            out[kv.group(1)] = kv.group(2).strip()
    return out


def read_roster():
    roles = []
    if not os.path.isdir(ROSTER_DIR):
        return roles
    models = read_model_map()
    for f in sorted(os.listdir(ROSTER_DIR)):
        if not f.endswith('.md'):
            continue
        with open(os.path.join(ROSTER_DIR, f), encoding='utf-8') as fh:
            fm = _frontmatter(fh.read())
        name = fm.get('name') or f[:-3]
        mm = models.get('roles', {}).get(name, models.get('default', {}))
        roles.append({
            'name': name,
            'description': fm.get('description', ''),
            'model': fm.get('model'),
            'tools': fm.get('tools'),
            'file': f'swarm/agents/{f}',
            'tier': mm.get('tier'),
            'mistral': mm.get('mistral'),
            'cli': mm.get('cli', 'vibe'),
            'why': mm.get('why', ''),
        })
    return roles


def mistral_for_role(role_name):
    models = read_model_map()
    mm = models.get('roles', {}).get(role_name) or models.get('default', {})
    return mm.get('mistral')


def set_role_model(role_name, model, cli=None):
    """Persist a new default model (and its CLI) for a role in swarm/models.json."""
    with open(MODELS_FILE, encoding='utf-8') as fh:
        data = json.load(fh)
    roles = data.setdefault('roles', {})
    if role_name not in roles:
        roles[role_name] = {'tier': 'implementation', 'mistral': model, 'cli': cli or 'vibe', 'why': 'set from Swarm Monitor UI'}
    roles[role_name]['mistral'] = model
    roles[role_name]['cli'] = cli or roles[role_name].get('cli') or 'vibe'
    with open(MODELS_FILE, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
    return roles[role_name]
