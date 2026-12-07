"""Run one prompt against an OpenAI-compatible /v1/chat/completions endpoint (LLM proxy, Ollama).

python -m swarmmon.llmcall --base URL --model M [--system-file F] [--key-env VAR] -- PROMPT

Streams the answer to stdout, then prints one JSON line {"usage": {...}} so the task runner
counts tokens. The API key is read from the environment variable named by --key-env, never
from the command line."""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', required=True)
    ap.add_argument('--model', required=True)
    ap.add_argument('--system-file')
    ap.add_argument('--key-env')
    ap.add_argument('prompt')
    a = ap.parse_args(argv)
    sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)

    messages = []
    if a.system_file:
        with open(a.system_file, encoding='utf-8') as fh:
            messages.append({'role': 'system', 'content': fh.read()})
    messages.append({'role': 'user', 'content': a.prompt})
    body = json.dumps({'model': a.model, 'messages': messages, 'stream': True,
                       'stream_options': {'include_usage': True}}).encode('utf-8')
    req = urllib.request.Request(a.base.rstrip('/') + '/chat/completions', data=body,
                                 headers={'Content-Type': 'application/json', 'Accept': 'text/event-stream'})
    key = os.environ.get(a.key_env) if a.key_env else None
    if key:
        req.add_header('Authorization', f'Bearer {key}')
    print(f'POST {a.base.rstrip("/")}/chat/completions  model={a.model}')
    usage = None
    try:
        with urllib.request.urlopen(req, timeout=600) as r:  # noqa: S310 - base URL from local config
            for raw in r:
                line = raw.decode('utf-8', 'replace').strip()
                if not line.startswith('data:'):
                    continue
                data = line[5:].strip()
                if data == '[DONE]':
                    break
                try:
                    ev = json.loads(data)
                except ValueError:
                    continue
                if ev.get('usage'):
                    usage = ev['usage']
                for ch in ev.get('choices') or []:
                    piece = (ch.get('delta') or {}).get('content')
                    if piece:
                        sys.stdout.write(piece)
    except urllib.error.HTTPError as e:
        print(f'\nHTTP {e.code}: {e.read(2000).decode("utf-8", "replace")}')
        return 1
    except OSError as e:
        print(f'\nrequest failed: {e}')
        return 1
    print()
    if usage:
        print(json.dumps({'usage': usage}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
