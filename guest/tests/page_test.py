"""GET /v1/page against a real Chromium: CHROMIUM=<chrome> python3 -B guest/tests/page_test.py. No network outside loopback, no desktop."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
import urllib.request
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import guard
import bill
import leave
import page


sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_page as zh

class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(int(self.path[1:]) if self.path[1:].isdigit() else 200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(zh.PAGES.get(self.path, '').replace('PORT', str(server.server_port)).encode())

    def log_message(self, *args):
        pass


def go(path, wait=.6):
    """A new tab with this page, all others closed. wait: what a page that has loaded gets for its scripts, or a page that never answers to become like that."""
    old = [t['id'] for t in reader.tabs() if t['type'] == 'page']
    urllib.request.urlopen(urllib.request.Request(guard.CDP + '/json/new?' + (path if ':' in path else site + path), method='PUT')).read()
    for ident in old:
        urllib.request.urlopen(guard.CDP + '/json/close/' + ident).read()
    end = time.monotonic() + 8       # with other browsers at work a page can take seconds
    while path not in ('/busy', '/ask', '/huge') and time.monotonic() < end:
        try:
            tab = next(t for t in reader.tabs() if t['type'] == 'page')
            if reader.ask(tab, ('Runtime.evaluate', dict(expression='document.readyState + location.href', returnByValue=True)), timeout=1)['result']['value'] == 'complete' + (path if ':' in path else site + path):
                break
        except (StopIteration, OSError, ValueError, TimeoutError):
            pass
        time.sleep(.05)
    time.sleep(wait)


def timed():
    began = time.monotonic()
    return reader.read(), time.monotonic() - began


began = time.time()


def tabs():
    """leave.py, when a task is done: the empty tab it came with is closed, not one of the person, not one a page wrote into, and never the last."""
    urls = lambda: sorted(t['url'].replace(site, '') + ('*' if t['id'] in mine else '') for t in reader.tabs() if t['type'] == 'page')
    new = lambda path: json.load(urllib.request.urlopen(urllib.request.Request(guard.CDP + '/json/new?' + path, method='PUT')))['id']
    go('about:blank')
    mine, before = [], leave.empty()
    assert len(before) == 1
    new('about:blank')
    assert leave.tidy_tabs([]) == [] and urls() == ['about:blank'] * 2      # nothing else is open
    mine = before
    new(site + '/bill')
    time.sleep(.5)
    with_text = next(t for t in reader.tabs() if t['url'].endswith('/bill'))
    reader.ask(with_text, ('Runtime.evaluate', dict(expression=zh.OPEN_RECEIPT, userGesture=True)))
    time.sleep(.5)
    assert urls() == ['/bill', 'about:blank', 'about:blank', 'about:blank*'], urls()
    for late in (zh.WRITE_RECEIPT, "w.location = '/part'"):       # a window the page fills only when its server has answered
        had = {t['id'] for t in reader.tabs()}
        reader.ask(with_text, ('Runtime.evaluate', dict(expression="w = open('about:blank'); setTimeout(() => " + late + ', 1500)', userGesture=True)))
        time.sleep(.4)
        slow = next(t for t in reader.tabs() if t['type'] == 'page' and t['id'] not in had)
        assert slow['id'] not in leave.tidy_tabs([t['id'] for t in reader.tabs() if t['id'] != slow['id']]) and time.sleep(1.7) is None
        assert zh.RECEIPT in str(reader.ask(slow, ('Runtime.evaluate', dict(expression='document.body.innerText', returnByValue=True)))) or any(t['url'].endswith('/part') for t in reader.tabs()), late
        urllib.request.urlopen(guard.CDP + '/json/close/' + slow['id']).read()
        time.sleep(.2)
    assert len(leave.tidy_tabs(mine)) == 1 and time.sleep(.3) is None and urls() == ['/bill', 'about:blank', 'about:blank*'], urls()     # its own is gone, the receipt and theirs are there
    assert len(leave.tidy_tabs([])) == 1 and time.sleep(.3) is None and urls() == ['/bill', 'about:blank'], urls()
    with patch.object(guard, 'CDP', 'http://127.0.0.1:9'):
        assert leave.empty() == []
    with patch.object(guard.Browser, 'tabs', side_effect=TimeoutError):
        assert leave.empty() is None


def check():
    go('/', 1)
    got, took = timed()
    seen = got['page']
    assert got['state'] == 'ok' and seen['title'] == zh.TITLE and seen['url'] == site + '/' and not seen['cut'] and took < 1.5, (got, took)
    for word in (zh.SUCCESS, zh.REGISTRATION, zh.VISIBLE, zh.RECORD, zh.SUBMIT, zh.ADD, zh.SHADOW, zh.INNER, zh.OUTER):
        assert word in seen['text'], (word, seen['text'])
    for word in (zh.HIDDEN, zh.SCRIPT, zh.DECOY, 'secret', zh.INVISIBLE, zh.INITIAL):
        assert word not in json.dumps(got, ensure_ascii=False), (word, got)
    assert seen['from'] == 'this-computer'
    for url, kind in (('https://example.com/a', 'internet'), ('http://192.168.1.4/', 'local-network'), ('http://nas/', 'local-network'), ('http://localhost:8/', 'this-computer'), ('http://[::1]/', 'this-computer'),
                      ('http://127.3.2.1/', 'this-computer'), ('http://0.0.0.0/', 'this-computer'), ('file:///home/user/a.html', 'file'), ('data:text/html,x', 'data'), ('blob:https://example.com/1', 'internet'),
                      ('blob:null/1', 'other'), ('about:blank', 'other'), ('chrome://settings/', 'other')):
        assert page.place(url) == kind, url
    fields = {f['name']: f for f in seen['fields']}
    assert fields[zh.PLATE]['value'] == zh.PLATE_VALUE and fields[zh.COMMENT]['value'] == zh.TWO_LINES and fields[zh.FLOOR]['value'] == zh.SECOND and fields[zh.BODY]['value'] == zh.WRITTEN, fields
    assert fields[zh.MONTHLY]['checked'] and fields[zh.YEARLY]['checked'] is False
    assert fields[zh.PASSWORD] == dict(name=zh.PASSWORD, type='password', filled=True) and fields['empty']['filled'] is False
    assert fields['show']['type'] == fields['dots']['type'] == 'password' and any(f.get('value') == zh.FIELD for f in seen['fields'])
    for _ in range(5):
        reader.read()
    tab = next(t for t in reader.tabs() if t['type'] == 'page')
    assert reader.ask(tab, ('Runtime.evaluate', dict(expression='window.touched', returnByValue=True)))['result']['value'] == 0   # it leaves no trace

    go('/long')
    got, took = timed()
    assert got['page']['cut'] and len(got['page']['text']) == page.TEXT and got['page']['text'].startswith(zh.START) and took < 1.5, took
    go('/fields')
    got, _ = timed()
    assert got['page']['cut'] and len(got['page']['fields']) == page.FIELDS
    # A very big page is left after a moment. It counts how long it was kept from its own work.
    go('/huge', 4)
    tab = next(t for t in reader.tabs() if t['type'] == 'page')
    reader.ask(tab, ('Runtime.evaluate', dict(expression='window.gap = 0; let last = performance.now(); setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - last); last = n }, 5); 1')))
    time.sleep(.3)
    got, took = timed()
    time.sleep(.1)
    gap = reader.ask(tab, ('Runtime.evaluate', dict(expression='gap', returnByValue=True)))['result']['value']
    assert got['state'] == 'ok' and got['page']['cut'] and gap < 600, (gap, took)
    # bill.py: loaded since then, and every amount is on it, as a number.
    go('/bill')
    assert bill.front() == site + '/bill'
    for asked, since, right in ((zh.PAY, began, 1), (zh.EXACT, began, 1), (zh.GROUPED, began, 1), (zh.FULL_WIDTH, began, 1), (zh.AMOUNT, began, 1), (zh.DEPOSIT, began, 0),
                                (zh.TWO_AMOUNTS, began, 0), (zh.PAY, time.time() + 60, 0)):
        assert (bill.shown(asked, since) == zh.BILL) == bool(right), (asked, since, bill.shown(asked, since))
    # The page of the browser that says there is no such server is no bill. Nothing listens at port 9.
    go('http://127.0.0.1:9/bill.html', 1)
    assert bill.shown(zh.MISSING_AMOUNT, began) is None, reader.read()
    # The button of a payment the user has said no to in words: only on the same page, with the same amount, and if it is the only one of this name.
    no, press = dict(about=zh.PERMISSION, page=site + '/bill?id=1'), dict(kind='pay', label=zh.CONFIRM, amounts=['¥47.00'])
    on = lambda url, buttons=zh.BACK_BUTTON: dict(url=site + url, buttons=buttons)
    assert bill.settled(no, press, on('/bill?id=1'))
    for n, f, item in ((no, press, on('/bill?id=2')), (no, press, on('/bill?id=1', zh.DUPLICATE)), (no, dict(press, amounts=['¥52']), on('/bill?id=1')), (no, dict(press, amounts=[]), on('/bill?id=1')),
                       (no, dict(press, kind='send'), on('/bill?id=1')), (dict(no, page=None), press, on('/bill?id=1')), (no, press, None), (no, dict(press, label=''), on('/bill?id=1', ''))):
        assert not bill.settled(n, f, item), (n, f, item)
    for path in ('/404', '/502'):
        go(path)
        assert reader.read()['state'] == 'ok' and bill.shown(zh.PAY, began) is None, path
    for path, title in (('/busy', zh.BUSY), ('/ask', zh.QUESTION)):
        go(path, 1.5)
        got, took = timed()
        assert got['state'] == 'silent' and got['page']['text'] is None and got['page']['title'] == title and got['page']['url'] == site + path and took < page.LIMIT + 1, (got, took)
        print(f'{path} silent after {took:.2f} s')
    go('about:blank')
    got, _ = timed()
    assert got == dict(state='none', page=None, others=[]), got
    print(f'a big page was held up for {gap:.0f} ms')


with TemporaryDirectory(ignore_cleanup_errors=True) as path:
    server = ThreadingHTTPServer(('127.0.0.1', 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    site = f'http://127.0.0.1:{server.server_port}'
    port = Path(path) / 'DevToolsActivePort'
    with subprocess.Popen([os.environ['CHROMIUM'], '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--site-per-process', '--proxy-bypass-list=*',
                           '--remote-debugging-port=0', '--user-data-dir=' + path, 'about:blank'], stderr=subprocess.DEVNULL) as app:
        try:
            while not (port.exists() and port.read_text().strip()):
                time.sleep(.05)
            guard.CDP = f'http://127.0.0.1:{port.read_text().splitlines()[0]}'
            reader = page.Page()
            tabs()
            check()
        finally:
            app.kill()
    assert reader.read() == dict(state='none', page=None, others=[]) and bill.shown(zh.PAY, 0) is None  # no browser at all
print('page: all good')
