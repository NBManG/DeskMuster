"""Text of several lines through the browser tool, in a real Chromium: NOCA_KIT=<opt> CHROMIUM=<chrome> python3 -B guest/tests/lines_test.py
Every box must hold all lines, and the page must not have received anything unless the text ends with a line break.
EDITORS=<file.js> adds boxes of its own, see the end of BOXES."""
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
import traceback
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_input as zh

KIT, ROOT = Path(os.environ['NOCA_KIT']), Path(__file__).resolve().parents[2]
sys.path[:0] = [str(KIT / 'controllers'), str(KIT / 'ctl-site')]
sys.path.append(str(ROOT / 'guest'))   # as when it is started as a program; last, because services is also a package of NOCA
os.environ.update(ANONYMIZED_TELEMETRY='false', BROWSER_USE_CLOUD_SYNC='false', BROWSER_USE_LOGGING_LEVEL='critical')

SIX = zh.LETTER
BOXES = """<!doctype html><meta charset=utf-8><title>boxes</title><style>[contenteditable]{min-height:40px;border:1px solid}</style>
<textarea id=plain>old text</textarea><div id=rich contenteditable role=textbox>old text</div>
<textarea id=chat></textarea><div id=chatrich contenteditable role=textbox></div>
<div id=deaf contenteditable role=textbox></div><div id=blind contenteditable role=textbox></div><textarea id=short maxlength=12></textarea>
<textarea id=away></textarea><textarea id=other></textarea>
<form id=form action=/sent method=post target=out><input id=line name=line></form><iframe name=out></iframe><div id=react></div><div id=more></div>
<script>
const send = (el) => { const text = el.value ?? el.innerText; if (el.value === undefined) el.textContent = ''; else el.value = ''
  fetch('/sent', { method: 'POST', body: text }) }
const byKey = (id, also) => document.getElementById(id).addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (also || !e.shiftKey)) { e.preventDefault(); send(e.target) } })
byKey('chat'); byKey('chatrich'); byKey('deaf'); byKey('blind', true)
for (const id of ['deaf', 'blind']) document.getElementById(id).addEventListener('beforeinput', (e) => {   // makes a line only of a key press
  if (e.inputType === 'insertLineBreak') return
  if (e.inputType === 'insertParagraph' || /\\n/.test(e.data || '')) e.preventDefault() })
document.getElementById('away').addEventListener('input', (e) => e.target.value === 'one' && document.getElementById('other').focus())
</script>"""
REACT = """
import {createElement as h, useState} from 'react'
import {createRoot} from 'react-dom/client'
const Box = () => { const [text, set] = useState('')
  return h('textarea', {id: 'controlled', value: text, 'data-held': text, onChange: e => set(e.target.value),
    onKeyDown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); fetch('/sent', {method: 'POST', body: text}); set('') } }}) }
createRoot(document.getElementById('react')).render(h(Box))
"""
received = []


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(page.encode())

    def do_POST(self):
        received.append(self.rfile.read(int(self.headers['Content-Length'])).decode())
        self.do_GET()

    def log_message(self, *args):
        pass


async def check():
    with patch('uvicorn.run'), patch('service_transport.uvicorn_tls_kwargs', dict), patch.object(sys, 'argv', ['', str(KIT / 'controllers')]):
        service = runpy.run_path(str(ROOT / 'guest/browser_service.py'))
    from browser_use.browser.session import BrowserSession
    from browser_use.browser.events import NavigateToUrlEvent
    browser = BrowserSession(cdp_url=cdp)
    await browser.start()

    async def the_browser():
        return browser
    controller = SimpleNamespace(lock=asyncio.Lock(), _ensure_browser=the_browser)

    async def js(code):
        session = await browser.get_or_create_cdp_session()
        return (await session.cdp_client.send.Runtime.evaluate(params=dict(expression=code, returnByValue=True), session_id=session.session_id))['result'].get('value')

    async def fill(ident, text):
        """A fresh page, the text put into this box, what came back, what the box holds, what the page received."""
        received.clear()
        await browser.event_bus.dispatch(NavigateToUrlEvent(url=site))
        await browser.get_browser_state_summary(include_screenshot=False)
        node = next(n for n in (await browser.get_selector_map()).values() if (n.attributes or {}).get('id') == ident)
        begun = time.monotonic()
        result = await service['input_text'](controller, node.backend_node_id, text)
        spent = time.monotonic() - begun
        assert not result.error, (ident, result.error)
        await asyncio.sleep(.2)
        held = await js(f'(e => e.value ?? e.innerText)(document.getElementById({json.dumps(ident)}))')
        print(f'{ident:12} {spent:5.2f} s  received {len(received)}  {result.output[:90]}', flush=True)
        return result.output, held, list(received)

    squeeze = lambda text: [' '.join(line.split()) for line in text.split('\n') if line.strip()]
    for ident in ('plain', 'chat', 'controlled'):
        said, held, sent = await fill(ident, SIX)
        assert held == SIX and not sent and 'complete' in said, (ident, held, sent, said)
    assert await js("document.getElementById('controlled').dataset.held") == SIX   # React has it too, not only the page
    for ident in ('rich', 'chatrich', 'deaf', *extra):
        said, held, sent = await fill(ident, SIX)
        assert squeeze(held) == squeeze(SIX) and not sent and 'complete' in said, (ident, held, sent, said)
    # A line break at the end is Enter, once, and only after all lines are there.
    for ident in ('chat', 'chatrich', 'controlled'):
        said, held, sent = await fill(ident, SIX + '\r\n\n')
        assert not held.strip() and [squeeze(t) for t in sent] == [squeeze(SIX)] and 'pressed Enter' in said, (ident, held, sent, said)
    # One line only: spaces, and no sending.
    said, held, sent = await fill('line', 'one\ntwo\r\nthree')
    assert held == 'one two three' and not sent, (held, sent)
    said, held, sent = await fill('line', 'one\ntwo\n')
    assert len(sent) == 1 and 'one+two' in sent[0], sent
    said, held, sent = await fill('chat', 'one\n')
    assert sent == ['one'], sent
    # A long line: the first letters one by one, the rest in one piece. 1500 characters may not take longer than the hand of a person needs to wait.
    long = (zh.UNBROKEN * 110)[:1500]
    for ident in ('plain', 'chat', 'controlled', 'rich', 'line'):
        said, held, sent = await fill(ident, long)
        assert held.strip() == long and not sent and 'complete' in said, (ident, held[:80], sent, said)
    assert await js("document.getElementById('line').value.length") == 1500
    said, held, sent = await fill('chat', long + '\n')
    assert sent == [long] and not held, (sent, held)
    said, held, sent = await fill('short', long)      # the page takes only twelve: as before, no more than they, and it is said
    assert len(held) == 12 and not sent and 'no more than 12' in said, (held, said)
    # What went wrong is said as it is.
    said, held, sent = await fill('short', 'one\ntwo\nthree four')
    assert 'did not arrive' in said and json.dumps(held) in said and len(held) == 12, said
    said, held, sent = await fill('away', 'one\ntwo\n')
    assert 'keyboard' in said and '\n' not in held and not await js("document.getElementById('other').value"), (said, held)
    # Shift+Enter sends here as well: one line is out, no more, and it is said.
    said, held, sent = await fill('blind', 'one\ntwo\nthree')
    assert sent == ['one'] and service['SENT'] in said and not held.strip(), (said, held, sent)
    await browser.stop()


def wait_for(ready):
    for _ in range(200):
        if ready():
            return
        time.sleep(.05)
    raise RuntimeError('Chromium not ready')


extra = [e for e in os.environ.get('EXTRA', '').split(',') if e]
with TemporaryDirectory(ignore_cleanup_errors=True) as path:
    bundle = subprocess.run([ROOT / 'node_modules/.bin/esbuild', '--bundle', '--minify', '--log-level=error'], input=REACT, text=True, check=True,
                            cwd=ROOT, stdout=subprocess.PIPE).stdout
    more = Path(os.environ['EDITORS']).read_text() if 'EDITORS' in os.environ else ''
    page = BOXES + ''.join('<script>' + s.replace('</script', '<\\/script') + '</script>' for s in (bundle, more) if s)
    server = ThreadingHTTPServer(('127.0.0.1', 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    site = f'http://127.0.0.1:{server.server_port}/'
    port = Path(path) / 'DevToolsActivePort'
    with subprocess.Popen([os.environ['CHROMIUM'], '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--proxy-bypass-list=*',
                           '--remote-debugging-port=0', '--user-data-dir=' + path, 'about:blank'], stderr=subprocess.DEVNULL) as app:
        try:
            wait_for(lambda: port.exists() and port.read_text().strip())
            cdp = f'http://127.0.0.1:{port.read_text().splitlines()[0]}'
            asyncio.new_event_loop().run_until_complete(asyncio.wait_for(check(), 100))   # run() would wait for the library's own tasks
            print('all good', flush=True)
            failed = 0
        except BaseException:
            traceback.print_exc()
            failed = 1
        finally:
            app.kill()
sys.stdout.flush()
os._exit(failed)
