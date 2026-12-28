"""Arrow keys in one go: how long each takes, and whether the page gets them all. A real Chromium, NOCA's real computer controller and our real check before each key,
on a screen of its own. One browser, the same tab for everything.
NOCA_KIT=<opt> CHROMIUM=<chrome> xrun python3 -B guest/tests/row_test.py [games]     5 games each way take about 3 minutes, the everyday test plays 1

The page is a 2048 that always begins the same and always adds the same numbers: with the same 40 keys every game has to end the same, whichever way they were sent.
One by one is how it was before: a check, a key and a picture, for each."""
import os
if os.environ.get('DISPLAY') in (None, '', ':0') or os.environ.get('WAYLAND_DISPLAY'):
    raise SystemExit('this opens a window: run it through xrun, not on the desktop of the user')
import asyncio
import json
from pathlib import Path
import random
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch
import urllib.parse
import urllib.request

TOP = Path(tempfile.mkdtemp())
os.environ.update(HOME=str(TOP), XDG_RUNTIME_DIR=str(TOP), NO_AT_BRIDGE='1')
os.environ.pop('DBUS_SESSION_BUS_ADDRESS', None)      # nothing of the user's session
import batch   # noqa: F401  the paths
import guard
import hands
import noca_desk
import services
from noca_agent.config import Settings
from Xlib import X, display
from Xlib.error import BadWindow

GAMES = int((sys.argv[1:] or ['1'])[0])
PAGE = '''<!doctype html><meta charset=utf-8><title>2048</title><style>div div{display:inline-block;width:90px;height:90px;margin:4px;background:#cdc1b4;font:40px/90px sans-serif;text-align:center;transition:transform .1s}</style>
<div id=b></div><p><select id=s><option>a<option>b<option>c<option>d<option>e</select><script>
let g, seed, got = []
const next = n => (seed = seed * 48271 % 2147483647) % n
const add = () => { const f = g.flatMap((v, i) => v ? [] : [i]); if (f.length) g[f[next(f.length)]] = next(10) ? 2 : 4 }
const draw = () => { b.innerHTML = g.map((v, i) => `<div>${v || ''}</div>` + (i % 4 == 3 ? '<br>' : '')).join('') }
const begin = () => { seed = 2048; g = Array(16).fill(0); got = []; add(); add(); draw() }
const lines = { ArrowLeft: i => [0, 1, 2, 3].map(j => i * 4 + j), ArrowRight: i => [3, 2, 1, 0].map(j => i * 4 + j), ArrowUp: i => [0, 1, 2, 3].map(j => j * 4 + i), ArrowDown: i => [3, 2, 1, 0].map(j => j * 4 + i) }
addEventListener('keydown', e => {
  if (e.target != document.body || !lines[e.key]) return
  e.preventDefault(); got.push([e.key.slice(5).toLowerCase(), Math.round(performance.now())])
  const old = g.join()
  for (let i = 0; i < 4; i++) {
    const at = lines[e.key](i), row = at.map(k => g[k]).filter(Boolean)
    for (let k = 0; k + 1 < row.length; k++) if (row[k] == row[k + 1]) { row[k] *= 2; row.splice(k + 1, 1) }
    at.forEach((k, n) => g[k] = row[n] || 0)
  }
  if (g.join() != old) add()
  draw()
})
begin()</script>'''
KEYS = random.Random(5).choices(['up', 'left', 'down', 'right'], k=40)
key = lambda name, **more: dict(action='key_press', key=name, target=dict(focused=True), **more)
start = lambda *args, **more: subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=log, **more)


def free():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def in_front():
    """There is no window manager here: what one says about its windows, said once."""
    screen = display.Display()
    root = screen.screen().root
    end = time.monotonic() + 20

    def big(w):
        try:
            return w.get_wm_class() and w.get_attributes().map_state == X.IsViewable and w.get_geometry().width > 300
        except BadWindow:       # it was there for a moment only
            return False
    while not (shown := list(filter(big, root.query_tree().children))):
        assert time.monotonic() < end, 'no window'
        time.sleep(.1)
    kind = screen.intern_atom('WINDOW')
    for name in ('_NET_SUPPORTING_WM_CHECK', '_NET_CLIENT_LIST_STACKING', '_NET_CLIENT_LIST', '_NET_ACTIVE_WINDOW'):
        root.change_property(screen.intern_atom(name), kind, 32, [shown[-1].id])
    shown[-1].set_input_focus(X.RevertToParent, X.CurrentTime)
    screen.sync()
    return screen


async def run(settings):
    from websockets.sync.client import connect
    tab = next(t for t in json.load(urllib.request.urlopen(guard.CDP + '/json/list')) if t['type'] == 'page')
    link, number = connect(tab['webSocketDebuggerUrl']), 0

    def js(code):
        nonlocal number
        number += 1
        link.send(json.dumps(dict(id=number, method='Runtime.evaluate', params=dict(expression=code, returnByValue=True))))
        while (row := json.loads(link.recv(timeout=10))).get('id') != number:
            pass
        assert 'exceptionDetails' not in row['result'], row
        return row['result']['result'].get('value')

    watch, more, gate = guard.Guard([]), [], hands.Gate()
    async with noca_desk.DeskClients(settings, watch, lambda what: None, lambda *a: None, lambda names: None) as clients:
        clients.did = more.append

        async def look():
            return (await clients.interaction.computer('screenshot'))['data']['state']['header']['state_id']

        async def press(*actions):
            """One call of the model."""
            reply = (await clients.interaction._request('POST', '/actions', data=dict(state_id=press.state, actions=list(actions), deadline_ms=30000), mutating=True))['data']
            press.state = reply.get('final_successor_state_id') or await look()
            return reply
        press.state = await look()
        await press(key('up'))      # the first one starts things up
        times, ends = dict(single=[], together=[]), set()
        for n in range(GAMES):
            for way in times:
                js('begin()')
                del more[:]
                with patch.object(guard.Guard, 'gliding', lambda self: False) if way == 'single' else patch.object(guard, 'GLIDES', guard.GLIDES):
                    began = time.monotonic()
                    for i in range(0, 40, 5):
                        reply = await press(*map(key, KEYS[i:i+5]))
                        assert 'retry' not in reply, reply['retry']
                    times[way].append((time.monotonic() - began) / 40 * 1000)
                got = js('got')
                assert [k for k, _ in got] == KEYS, f'{way}: the page got {len(got)} of 40 keys'
                ends.add(js('g.join()'))
                assert sum(more) == 32, (way, more)       # each of the 8 calls counts as one by itself
                if way == 'together':
                    gaps = [b - a for i, ((_, a), (_, b)) in enumerate(zip(got, got[1:])) if i % 5 != 4]
                    assert min(gaps) >= 90, gaps
        assert len(ends) == 1, ends
        for way, some in times.items():
            print(f'{way:9} {len(some)} games of 40 keys: {statistics.mean(some):.0f} ms for each key, {min(some):.0f} to {max(some):.0f}, the page got all 40 each time', flush=True)
        assert statistics.mean(times['together']) < 250

        # A number of presses in one action, more than go at once.
        js('begin()')
        reply = await press(key('left', presses=13), key('pagedown'))
        assert 'retry' not in reply and [k for k, _ in js('got')] == ['left'] * 13, reply

        # The person takes the computer in the middle: the gate shuts, the rest is not pressed, and what is said fits what the page got, also right behind a key.
        seen = []
        for wait in (.25, .12, .13, .14, .15, .02, .36):
            js('begin()')
            del more[:]
            press.state = await look()
            busy = asyncio.create_task(press(*map(key, KEYS[:8])))
            while not js('got.length'):
                await asyncio.sleep(.002)
            await asyncio.sleep(wait)
            assert clients.hands == 'keys'
            while not gate.close():
                await asyncio.sleep(.001)
            reply = await busy
            gone = js('got.length')
            assert gone < 8 and sum(more) == gone - 1, (wait, gone, more, [r.get('execution') for r in reply['results']])
            assert f'Of these 8 keys {gone} were pressed, the last one was {KEYS[gone-1]}' in reply['retry'] and 'Not done: ' + '; '.join(KEYS[gone:8]) + '.' in reply['retry'], reply['retry']
            gate.open()
            seen.append(gone)
        print(f'taken over in the middle, seven times: {seen} of 8 keys, each time as said', flush=True)

        # In a list the arrows change what is chosen: one by one, with a picture after each.
        js('s.focus()')
        press.state = await look()
        with patch.object(noca_desk.DeskClients, '_send', autospec=True, side_effect=noca_desk.DeskClients._send) as sent:
            reply = await press(key('down'), key('down'))
        assert js('s.value') == 'c' and len([c for c in sent.call_args_list if c.args[3] == '/actions']) == 2, reply
        print('in a list: one by one')


log = open(TOP / 'log', 'ab', 0)
started = []
try:
    guard.CDP = f'http://127.0.0.1:{(debug := free())}'
    (TOP / 'page.html').write_text(PAGE)
    started.append(start(os.environ['CHROMIUM'], '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--password-store=basic', '--ozone-platform=x11', '--disable-background-networking',
                         f'--user-data-dir={TOP / "profile"}', '--window-position=0,0', '--window-size=1440,870', f'--remote-debugging-port={debug}', (TOP / 'page.html').as_uri(), start_new_session=True))
    screen = in_front()
    args, env = services.commands()['computer']
    port = free()
    started.append(start(sys.executable, *args, env={**os.environ, **env, 'COMPUTER_INTERACTION_PORT': str(port)}, start_new_session=True))
    cert, _, token = services.credentials()
    for _ in range(150):
        with socket.socket() as s:
            if not s.connect_ex(('127.0.0.1', port)):
                break
        assert started[-1].poll() is None, (TOP / 'log').read_text(errors='replace')[-3000:]
        time.sleep(.2)
    model = dict(model='m', base_url='http://127.0.0.1:9/v1', api_key='none')
    asyncio.run(run(Settings.model_validate(dict(models=dict(default=model), state_dir=str(TOP / 'noca'), limits=dict(request_timeout_seconds=30),
                                                 services=dict(base_host='localhost', computer_use_url=f'https://localhost:{port}', ca_file=str(cert), auth_token=token.read_text().strip())))))
    print('row: ok')
except BaseException:
    print((TOP / 'log').read_text(errors='replace')[-2500:])
    raise
finally:
    for program in reversed(started):
        program.terminate()
        try:
            program.wait(10)
        except subprocess.TimeoutExpired:
            program.kill()
    shutil.rmtree(TOP, ignore_errors=True)
