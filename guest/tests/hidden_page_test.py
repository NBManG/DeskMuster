"""Looking at a page while the user has another tab in front. The real browser library and a real Chromium with a window, on a screen of its own:
NOCA_KIT=<opt> CHROMIUM=<chrome> xrun python3 -B guest/tests/hidden_page_test.py [usual]   (usual: as the library does it, to compare)"""
import os
if os.environ.get('DISPLAY') in (None, '', ':0') or os.environ.get('WAYLAND_DISPLAY'):
    raise SystemExit('this opens a window: run it through xrun, not on the desktop of the user')
import asyncio
import base64
import io
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

os.environ.pop('DBUS_SESSION_BUS_ADDRESS', None)      # nothing of the user's session; Chromium also waited for an answer from it before it opened
os.environ.update(ANONYMIZED_TELEMETRY='false', BROWSER_USE_LOGGING_LEVEL='critical', HOME=tempfile.mkdtemp())
kit = Path(os.environ['NOCA_KIT'])
sys.path[:0] = [str(kit / 'ctl-site'), str(Path(__file__).resolve().parent.parent)]
from browser_use.browser import BrowserSession   # noqa: E402
from browser_use.browser.watchdogs.screenshot_watchdog import ScreenshotWatchdog   # noqa: E402
from PIL import Image   # noqa: E402
import hidden_page   # noqa: E402


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('content-type', 'text/html')
        self.end_headers()
        back, name = ('#c00', 'agent') if 'agent' in self.path else ('#00c', 'user')
        self.wfile.write(f'<title>{name}</title><body style="background:{back}"><button>press {name}</button><p id=n>0</p>'.encode())

    def log_message(self, *_):
        pass


async def main():
    site = HTTPServer(('127.0.0.1', 0), Site)
    threading.Thread(target=site.serve_forever, daemon=True).start()
    home, port = f'http://127.0.0.1:{site.server_port}', random.randrange(41000, 49000)
    chrome = subprocess.Popen([os.environ['CHROMIUM'], '--no-sandbox', '--no-first-run', '--disable-gpu', '--password-store=basic', '--window-size=1280,800', '--user-data-dir=' + tempfile.mkdtemp(), f'--remote-debugging-port={port}',
                               '--remote-allow-origins=*', home + '/agent'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tabs = lambda: [t for t in json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json')) if t['type'] == 'page']   # the one in front comes first
    try:
        for _ in range(200):
            try:
                if tabs():
                    break
            except OSError:
                pass
            await asyncio.sleep(.1)
        await asyncio.sleep(3)
        browser = BrowserSession(cdp_url=f'http://127.0.0.1:{port}')
        await browser.start()

        async def look():
            begun = time.monotonic()
            state = await browser.get_browser_state_summary(include_screenshot=True)
            shot = state.screenshot and Image.open(io.BytesIO(base64.b64decode(state.screenshot))).convert('RGB')
            return time.monotonic() - begun, state.url, 'press agent' in state.dom_state.llm_representation(), shot and shot.getpixel((shot.width - 30, shot.height // 2))
        rows = [('in front', *await look())]
        urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{port}/json/new?{home}/user', method='PUT')).read()
        await asyncio.sleep(1)
        assert tabs()[0]['title'] == 'user', tabs()
        rows += [(f'behind {i}', *await look()) for i in range(1 if 'usual' in sys.argv else 4)]
        front = tabs()[0]['title']
        real, hidden_page.LONGEST = hidden_page.LONGEST, .001
        late = await look()                      # no picture in time: the text all the same
        hidden_page.LONGEST = real
        after = await look()                     # and the next picture comes as before
        await asyncio.sleep(1)
        print('still tidying up:', len(hidden_page.LEFT))
        for row in rows:
            print('%s: %.2f s, %s, text %s, pixel %s' % row, flush=True)
        print('without a picture: %.2f s, text %s, pixel %s' % (late[0], late[2], late[3]))
        if 'usual' not in sys.argv:
            assert front == tabs()[0]['title'] == 'user', 'the tab of the user is not in front any more'
            assert all(r[2].endswith('/agent') and r[3] and r[4] == (204, 0, 0) for r in rows) and max(r[1] for r in rows) < 2, rows
            assert late[2] and late[3] is None and late[0] < 2, late
            assert after[0] < 2 and after[3] == (204, 0, 0) and not hidden_page.LEFT, after
        print('hidden page: all good', flush=True)
    except BaseException:
        traceback.print_exc()
        code = 1
    else:
        code = 0
    chrome.terminate()
    os._exit(code)                               # the library leaves tasks behind that never end

if 'usual' not in sys.argv:
    hidden_page.install(ScreenshotWatchdog)
asyncio.run(asyncio.wait_for(main(), 55))
