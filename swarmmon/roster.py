"""Swarm roster: roles from <project>/.claude/agents/*.md (the project's own agent files, so the
list never drifts), each with the CLI and model it is dispatched with.

Models: swarmmon/models.default.json (defaults, in git) overlaid by <data>/models.json (changes made
in the page). Schema: {"tiers": {tier: {cli: model}}, "roles": {role: {"tier", "cli", "model", "why"}}}.
A task for a role on CLI X without an explicit model uses the role's model when the role's CLI
is X, otherwise the tier default for X."""

import json
import re
from pathlib import Path

from . import config

DEFAULTS_FILE = config.BASE_DIR / 'swarmmon' / 'models.default.json'


def _overrides_file():
    return config.DATA_DIR / 'models.json'


def _load(path):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def _role_entry(entry):
    e = dict(entry or {})
    if 'model' not in e and 'mistral' in e:  # old schema
        e['model'] = e.pop('mistral')
    return e


def read_model_map():
    base = _load(DEFAULTS_FILE)
    over = _load(_overrides_file())
    roles = {k: _role_entry(v) for k, v in (base.get('roles') or {}).items()}
    for k, v in (over.get('roles') or {}).items():
        roles[k] = {**roles.get(k, {}), **_role_entry(v)}
    return {'available_models': base.get('available_models') or [],
            'tiers': base.get('tiers') or {}, 'roles': roles,
            'default': _role_entry(base.get('default')),
            'current': _role_entry(over.get('current'))}


def agents_dir():
    if not config.PROJECT:  # no folder selected: never read the server's own CWD
        return None
    return Path(config.PROJECT) / '.claude' / 'agents'


def _frontmatter(text):
    m = re.match(r'^---\r?\n(.*?)\r?\n---', text, re.S)
    out = {}
    for line in (m.group(1).splitlines() if m else []):
        kv = re.match(r'^(\w+):\s*(.*)$', line)
        if kv:
            out[kv.group(1)] = kv.group(2).strip()
    return out


def role_file(role):
    d = agents_dir()
    path = (d / f'{role}.md') if d else None
    if not re.fullmatch(r'[A-Za-z0-9_-]+', role or '') or not path or not path.is_file():
        raise ValueError(f'unknown role: {role}')
    return path


def read_roster():
    models = read_model_map()
    roles = []
    d = agents_dir()
    try:
        files = sorted(p for p in d.glob('*.md') if p.is_file()) if d else []
    except OSError:
        files = []
    for p in files:
        fm = _frontmatter(p.read_text(encoding='utf-8', errors='replace'))
        name = fm.get('name') or p.stem
        mm = models['roles'].get(name) or models['default']
        roles.append({'name': name, 'description': fm.get('description', ''), 'model': fm.get('model'),
                      'file': f'.claude/agents/{p.name}', 'tier': mm.get('tier'),
                      'cli': mm.get('cli', 'claude'), 'run_model': mm.get('model'), 'why': mm.get('why', '')})
    return roles


def model_for(role, cli):
    """Model for a role on a CLI when the task names none (None = the CLI's own default)."""
    models = read_model_map()
    mm = models['roles'].get(role) or models['default']
    if mm.get('cli', 'claude') == cli and mm.get('model'):
        return mm['model']
    return (models['tiers'].get(mm.get('tier') or 'implementation') or {}).get(cli)


def set_role_model(role, model, cli):
    """Store a role's CLI and model in <data>/models.json (the defaults file stays untouched)."""
    if not role or not model or not cli:
        raise ValueError('role, model and cli are required')
    path = _overrides_file()
    data = _load(path)
    roles = data.setdefault('roles', {})
    roles[role] = {**roles.get(role, {}), 'model': model, 'cli': cli}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    return read_model_map()['roles'][role]


def set_current_model(model, cli):
    """Default model for tasks in the monitored folder when no role names one.
    Empty model clears the override (back to auto)."""
    path = _overrides_file()
    data = _load(path)
    if model and cli:
        data['current'] = {'model': model, 'cli': cli}
    else:
        data.pop('current', None)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    return data.get('current') or {}
