"""A web page that crashed comes back by itself. Runs beside the browser controller, for every tab, whoever opened it.

A page can be ended because the computer has no memory left. The tab stays, and everything the browser controller asks it waits
half a minute for an answer that never comes. The browser library has a part for this, but nobody starts it.
So we listen to the browser itself. The first time, the page is opened again at its address: going there and not reloading, which could
send a form twice. When it crashes again within two minutes, a page that says so takes its place, for the person and for the model.
That page is a data: address, because the browser library sends every file: address away.
Checked by tests/crashed_test.py."""
import text_zh as zh
from html import escape
import json
import os
import sys
import threading
import time
from urllib.parse import quote
import urllib.request

AGAIN = 120   # seconds
TRIES = 20   # for the page that explains, three seconds apart
KILLED = 'oom', 'killed'   # no memory. Everything else is a fault of the page or the browser
WORDS = zh.CRASH_MESSAGES
CLOSED = 'data:text/html;charset=utf-8,'
HEAD = quote(zh.CRASH_HEADER)


def closed(url, memory):
    why, do = WORDS[memory]
    shown = escape(url if len(url) <= 2000 else url[:2000] + '…')
    link = f'<a href="{escape(url)}">{shown}</a>' if url.startswith(('http://', 'https://')) and len(url) <= 2000 else shown
    return CLOSED + HEAD + quote(f'<p>{why}<p>{do}<p>{zh.ORIGINAL_URL}{link}')


class Watch:
    def __init__(self, cdp):
        self.cdp, self.last, self.tries = cdp, {}, {}   # tab -> when it crashed, how often the page that explains did

    def send(self, method, then=None, session=None, **params):
        self.count += 1
        self.waiting[self.count] = then
        self.socket.send(json.dumps(dict(id=self.count, method=method, params=params, **(dict(sessionId=session) if session else {}))))

    def listen(self):
        """Until the browser goes away."""
        from websockets.sync.client import connect
        with urllib.request.urlopen(self.cdp + '/json/version', timeout=3) as answer:
            address = json.load(answer)['webSocketDebuggerUrl']
        with connect(address, max_size=None, open_timeout=5, compression=None) as self.socket:
            self.count, self.waiting, self.looking = 0, {}, {}
            self.send('Target.setDiscoverTargets', discover=True)
            self.send('Target.getTargets', lambda r: [self.look(t['targetId']) for t in r.get('targetInfos', []) if t['type'] == 'page'])
            for message in self.socket:
                self.said(json.loads(message))

    def said(self, message):
        if 'id' in message:
            then = self.waiting.pop(message['id'], None)
            if then:
                then(message.get('result', {}))
            return
        method, params = message.get('method'), message.get('params', {})
        if method == 'Target.targetCrashed':
            self.crashed(params['targetId'], params.get('status'))
        elif method == 'Inspector.targetCrashed' and message.get('sessionId') in self.looking:
            self.crashed(self.looking.pop(message['sessionId']), 'killed')   # before we listened, nobody knows why
        elif method == 'Target.targetDestroyed':
            self.last.pop(params['targetId'], None)
            self.tries.pop(params['targetId'], None)

    def look(self, tab):
        """Has it crashed already? Then the answer comes before the one to Inspector.enable."""
        def attached(result):
            if session := result.get('sessionId'):
                self.looking[session] = tab
                self.send('Inspector.enable', lambda _: (self.looking.pop(session, None), self.leave(session)), session)
        self.send('Target.attachToTarget', attached, targetId=tab, flatten=True)

    def leave(self, session):
        self.send('Target.detachFromTarget', sessionId=session)

    def crashed(self, tab, status):
        now = time.monotonic()
        before, self.last[tab] = self.last.get(tab), now
        self.send('Target.getTargetInfo', lambda r: self.back(tab, r.get('targetInfo', {}), status, before is not None and now - before < AGAIN), targetId=tab)

    def back(self, tab, info, status, twice):
        if info.get('type') != 'page':
            return
        url = info.get('url') or 'about:blank'
        explains = url.startswith(CLOSED + HEAD)
        self.tries[tab] = self.tries.get(tab, 0) + 1 if explains else 0
        if self.tries[tab] > TRIES:   # the tab stays as it is, another address still opens in it
            return print('crashed: the explanation too, left alone', file=sys.stderr, flush=True)
        if explains:
            time.sleep(3)   # not even this one had room
        elif twice and not url.startswith(('about:', 'chrome:')):   # an empty tab needs no explanation
            url = closed(url, status in KILLED)
        print(f"crashed: {status}, {'explained' if url.startswith(CLOSED + HEAD) else 'opened again'}", file=sys.stderr, flush=True)

        def attached(result):
            if session := result.get('sessionId'):
                self.send('Page.navigate', lambda _: self.leave(session), session, url=url)
        self.send('Target.attachToTarget', attached, targetId=tab, flatten=True)

    def run(self):
        while True:
            try:
                self.listen()
            except Exception as error:   # the browser is not open, or was closed
                if not isinstance(error, OSError) and type(error).__module__.split('.')[0] != 'websockets':
                    print(f'crashed: {type(error).__name__}: {error}', file=sys.stderr, flush=True)
            time.sleep(2)


def start():
    if cdp := os.environ.get('BROWSER_CDP_URL'):
        threading.Thread(target=Watch(cdp.rstrip('/')).run, daemon=True).start()
