"""A page that crashed comes back, in a real Chromium with the real browser controller: NOCA_KIT=<opt> CHROMIUM=<chrome> python3 -B guest/tests/crashed_test.py
The renderer is ended with SIGKILL, as the kernel does it when the memory is gone. No model, no window."""
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import runpy
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
import traceback
from unittest.mock import patch
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_desktop as zh

KIT, ROOT = Path(os.environ['NOCA_KIT']), Path(__file__).resolve().parents[2]
sys.path[:0] = [str(KIT / 'controllers/browser_controller'), str(KIT / 'controllers'), str(KIT / 'ctl-site')]
os.environ.update(ANONYMIZED_TELEMETRY='false', BROWSER_USE_CLOUD_SYNC='false', BROWSER_USE_LOGGING_LEVEL='critical')
asked = []


class Site(BaseHTTPRequestHandler):
    def answer(self):
        if 'favicon' not in self.path:
            asked.append((self.command, self.path))
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(f'<!doctype html><meta charset=utf-8><title>Page {self.path}</title><h1>Content {self.path}</h1><button>Button</button>'
                         f'<form method=post action=/sent><button id=send>Submit</button></form><script>document.title += " " + {os.getpid()}</script>'.encode())

    def do_POST(self):
        self.rfile.read(int(self.headers['Content-Length'] or 0))
        self.answer()

    do_GET = answer

    def log_message(self, *args):
        pass


def ask(path):
    with urllib.request.urlopen(cdp + path, timeout=5) as answer:
        return json.load(answer)


def pages():
    return {t['id']: t['url'] for t in ask('/json/list') if t['type'] == 'page'}


async def command(tab, method, **params):
    """One question to one tab, from outside the controller."""
    from websockets.asyncio.client import connect
    async with connect(f"ws{cdp[4:]}/devtools/page/{tab}") as one:
        await one.send(json.dumps(dict(id=1, method=method, params=params)))
        while (m := json.loads(await asyncio.wait_for(one.recv(), 8))).get('id') != 1:
            pass
        return m.get('result')


async def text(tab):
    return (await command(tab, 'Runtime.evaluate', expression='document.body.innerText', returnByValue=True))['result']['value']


async def until(yes, limit=8):
    begun = time.monotonic()
    while True:
        try:
            if r := await yes():
                return r, time.monotonic() - begun
        except Exception as error:
            r = repr(error)
        assert time.monotonic() - begun < limit, f'waited in vain: {r}'
        await asyncio.sleep(.1)


def renderers():
    """pid of every renderer of this browser that shows a page."""
    found = set()
    for entry in Path('/proc').iterdir():
        try:
            line = (entry / 'cmdline').read_bytes() if entry.name.isdigit() else b''
            if b'--type=renderer' in line and profile.encode() in line:
                found.add(int(entry.name))
        except OSError:
            pass
    return found


async def kill(tab):
    """Ends the renderer of this tab: the one that gets busy when the tab is asked to work."""
    def used(pid):
        try:
            return sum(map(int, Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[11:13]))
        except OSError:
            return 0
    before = {pid: used(pid) for pid in renderers()}
    await command(tab, 'Runtime.evaluate', expression='{ const end = performance.now() + 400; while (performance.now() < end); }')
    pid = max(before, key=lambda p: used(p) - before[p])
    assert used(pid) - before[pid] > 20, 'cannot tell which renderer it is'
    os.kill(pid, signal.SIGKILL)


def browser():
    return subprocess.Popen([os.environ['CHROMIUM'], '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--proxy-bypass-list=*',
                             '--site-per-process', f'--remote-debugging-port={port}', '--user-data-dir=' + profile, 'about:blank'], stderr=subprocess.DEVNULL, start_new_session=True)


async def check():
    global app
    with patch('uvicorn.run'), patch('service_transport.uvicorn_tls_kwargs', dict), patch.object(sys, 'argv', ['', str(KIT / 'controllers')]):
        service = runpy.run_path(str(ROOT / 'guest/browser_service.py'))
    Controller = service['Controller']
    control = Controller()
    control._is_linux_shared_cdp_mode, control._shared_cdp_url = lambda: True, lambda: cdp

    async def look(what, want, limit=3):
        begun = time.monotonic()
        state = await asyncio.wait_for(control.get_current_state(), 20)
        spent = time.monotonic() - begun
        said = str(state.output) + str(state.error or '')
        print(f'  {what}: looked at the page in {spent:.2f} s', flush=True)
        assert want in said and not state.error and spent < limit, (what, spent, said[:600])

    async def go(path):
        begun = time.monotonic()
        r = await asyncio.wait_for(control.go_to_url(site + path), 20)
        assert not r.error, r.error
        await until(lambda: at(path))
        print(f'  opened {path} in {time.monotonic() - begun:.2f} s', flush=True)

    async def at(path):
        return next((t for t, u in pages().items() if u == site + path), None)

    async def shows(tab, words):
        said = await text(tab)
        return said if words in said else None

    # 1. The page in use crashes once.
    await go('one')
    tab = await at('one')
    await look('before', '/one')
    asked.clear()
    await kill(tab)
    await look('right after the crash', '/one')
    _, spent = await until(lambda: shows(tab, 'Content /one'))
    assert asked == [('GET', '/one')], asked
    print('1 the page in use came back by itself', flush=True)

    # 2. Again within two minutes.
    await kill(tab)
    said, spent = await until(lambda: shows(tab, zh.CLOSED))
    assert site + 'one' in said and zh.MEMORY in said and asked == [('GET', '/one')], (said, asked)
    await look('the page that explains it', zh.CLOSED_FRAGMENT)
    await go('two')
    await look('another address', '/two')
    print('2 twice: the explanation, and other addresses work', flush=True)

    # 3. Another tab, opened by the person, crashes. A page that a form led to is asked for again, not sent again.
    request = urllib.request.Request(cdp + '/json/new?' + site + 'user', method='PUT')
    with urllib.request.urlopen(request, timeout=5) as answer:
        other = json.load(answer)['id']
    await until(lambda: shows(other, 'Content /user'))
    await command(other, 'Runtime.evaluate', expression="document.getElementById('send').click()")
    await until(lambda: shows(other, 'Content /sent'))
    # In front again: Chromium can take seconds for a picture of a tab that is covered, also when nothing crashed.
    await command(await at('two'), 'Page.bringToFront')
    asked.clear()
    await kill(other)
    await look('while another tab is down', '/two')
    await until(lambda: shows(other, 'Content /sent'))
    assert asked == [('GET', '/sent')], asked
    print('3 another tab: the page in use did not notice, the form was not sent again', flush=True)

    # 4. The browser is closed and opened again.
    os.killpg(app.pid, signal.SIGKILL)
    app.wait()
    await asyncio.sleep(1)
    app = browser()
    await until(lambda: asyncio.to_thread(lambda: ask('/json/version')))
    await asyncio.sleep(3)
    await go('three')
    tab = await at('three')
    await kill(tab)
    await look('after a new browser', '/three', 4)
    await until(lambda: shows(tab, 'Content /three'))
    print('4 the same after the browser was closed and opened', flush=True)

    # 5. Crashed while nobody listened.
    import crashed
    seen = []

    class Late(crashed.Watch):
        def crashed(self, tab, status):
            seen.append(tab)
    await command(tab, 'Runtime.evaluate', expression='1')
    paused = patch.object(crashed.Watch, 'back', lambda *a: None)
    with paused:
        await kill(tab)
        await asyncio.sleep(.5)
        threading.Thread(target=Late(cdp).run, daemon=True).start()
        await until(lambda: asyncio.to_thread(lambda: tab in seen))
    print('5 a page that was already down is found', flush=True)

    # 6. The page that explains crashes every time: not for ever.
    opened, watch = [], crashed.Watch(cdp)
    watch.send = lambda method, then=None, session=None, **p: (method == 'Page.navigate' and opened.append(p['url']), then and then(dict(sessionId='s')))
    page = dict(type='page', url=crashed.closed(site + 'big', True))
    with patch.object(crashed.time, 'sleep', lambda s: None):
        for _ in range(crashed.TRIES + 5):
            watch.back('tab', page, 'oom', True)
        assert len(opened) == crashed.TRIES, len(opened)
        watch.back('tab', dict(type='page', url=site + 'small'), 'oom', False)
        watch.back('tab', page, 'oom', True)
    assert opened[-2:] == [site + 'small', page['url']], opened[-2:]
    print('6 the explanation is opened again twenty times and then left alone; another page starts the count again', flush=True)


with TemporaryDirectory(ignore_cleanup_errors=True) as profile:
    server = ThreadingHTTPServer(('127.0.0.1', 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    site = f'http://127.0.0.1:{server.server_port}/'
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
    cdp = f'http://127.0.0.1:{port}'
    os.environ['BROWSER_CDP_URL'] = cdp
    app = browser()
    try:
        for _ in range(100):
            try:
                ask('/json/version')
                break
            except OSError:
                time.sleep(.1)
        asyncio.new_event_loop().run_until_complete(asyncio.wait_for(check(), 100))
        print('all good', flush=True)
        failed = 0
    except BaseException:
        traceback.print_exc()
        failed = 1
    finally:
        os.killpg(app.pid, signal.SIGKILL)
sys.stdout.flush()
os._exit(failed)
