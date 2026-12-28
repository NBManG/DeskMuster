"""A new token while the task is running reaches the relay with the next request, and only for who had an earlier one:
python3 guest/tests/renewed_test.py   (needs httpx, starlette, pillow). The method of the daemon is taken from its source,
because the whole program only loads inside a virtual machine."""
import ast
import asyncio
import json
import secrets
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
from starlette.testclient import TestClient

GUEST = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(GUEST)]
import pictures

code = (GUEST / 'daemon.py').read_text()
desk = next(n for n in ast.parse(code).body if isinstance(n, ast.ClassDef) and n.name == 'Desk')
space = dict(secrets=secrets)
for node in desk.body:
    if getattr(node, 'name', '') in ('renewed', 'model'):
        exec(compile(ast.Module([node], []), 'daemon.py', 'exec'), space)

me = SimpleNamespace(token='dm-one', replaced=set(), task=dict(state='working'))
seen = []


def relay(request):
    seen.append(request.headers.get('authorization'))
    return httpx.Response(200, json={})


real, pictures.httpx.AsyncHTTPTransport = httpx.AsyncHTTPTransport, lambda **_: httpx.MockTransport(relay)
app = pictures.app('unix:/none', lambda sent: space['renewed'](me, sent))
pictures.httpx.AsyncHTTPTransport = real


def ask(authorization):
    with TestClient(app) as client:
        client.post('/v1/chat/completions', content=json.dumps(dict(model='x', messages=[])), headers=dict(authorization=authorization) if authorization else {})
    return seen[-1]


assert ask('Bearer dm-one') == 'Bearer dm-one'
for new in ('dm-two', 'dm-three'):
    asyncio.run(space['model'](me, dict(token=new)))
    assert ask('Bearer dm-one') == f'Bearer {new}', seen      # what NOCA started with
    assert ask(f'Bearer {new}') == f'Bearer {new}'
assert ask('Bearer dm-two') == 'Bearer dm-three'
assert ask('Bearer guessed') == 'Bearer guessed'               # another program gets nothing
assert not ask(None)
print('ok')
