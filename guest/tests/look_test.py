"""Run the real Browser.node and LOOK with Chromium. python3 -IB guest/tests/look_test.py"""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent)]
import guard
sys.path.append(str(HERE))
import zh_buttons as zh
from zh_button_cases import NAVIGATION

# Only the captions and field names matter. No credentials, no form values, no network.
HTML = """<!doctype html><meta charset="utf-8"><title>Shop</title>"""
cases = []


def case(body, expected):
    global HTML
    cases.append(expected)
    HTML += '<section>' + body + '</section>\n'


for name in ['elements', 'innerText', 'querySelector', 'action', 'closest', 'tagName', 'nodeType', 'ownerDocument']:
    for text, expected in [('Pay now', 'pay'), (zh.PAY_IMMEDIATELY, 'pay'), ('Load more', None)]:
        case(f'<form action="/other"><input type=hidden name="{name}"><button>{text}</button></form>', expected)
case('<form><input name="amount"><button>Almost there</button></form>', 'pay')
case('<form><input name="elements"><input name="amount"><button>Search</button></form>', 'pay')
case('<form><input name="innerText"><input autocomplete="cc-number"><button>Next step</button></form>', 'pay')
case('<form><label>Card number<input></label><button>Next step</button></form>', 'pay')
case('<form><input name="action"><input type=password><button>Close</button></form>', 'login')
case('<form><input type=password><button type=button>Show password</button></form>', None)
case('<form><input name="query"><button>Next step</button></form>', None)
case('<form><input name="action"><button formaction="/checkout">Next step</button></form>', 'pay')
case('<form>' + 'x'*1600 + '$40<button>Next step</button></form>', 'pay')
case('<form><input name="innerText"><input name="elements"><span>€30</span><button>Next step</button></form>', 'pay')

case('<form><input type=hidden name="items[0][amount]">$12<button>Add to Cart</button></form>', None)
case('<form><input type=hidden name=amount><button>Continue</button></form>', 'pay')
case('<form><input type=hidden name=amount><button type=button>Next image</button></form>', None)
case('<form><input name="amount" hidden><button>Search</button></form>', None)
case('<form style="visibility:hidden"><input name=amount><button style="visibility:visible">Search</button></form>', None)
case('<form><input style="display:none" type=password><button>Close</button></form>', None)
case('<form><input style="opacity:0" autocomplete="cc-number"><button>Search</button></form>', None)
case('<form><input type=password style="display:none"><button>Next step</button></form>', 'login')
case('<form><input name=amount><button type=button>Next step</button></form>', None)
case('<form><input autocomplete="cc-number"><button type=button>Let’s go</button></form>', 'pay')
case('<form><input autocomplete="cc-number">Total $40<button type=button>Let’s go</button></form>', 'pay')
case('<form>Total $40<button type=button>Let’s go</button></form>', 'pay')
case('<form>Blue shirt $12<button>Almost there</button></form>', 'pay')
case('<form>$12<div role=dialog><button>Almost there</button></div></form>', 'pay')
case('<form>' + 'x'*1600 + ' Subtotal $40<button type=button>Let’s go</button></form>', 'pay')
case('<div role=dialog>Delivery $5<button type=button>Orchard</button></div>', None)
for choice in ('M', 'Navy', zh.WEIGHT, 'Next image', 'Description', 'Add to wishlist', 'Select', 'See availability'):
    case(f'<form action="/cart/add">Product $12<button type=button>{choice}</button></form>', None)

standalone = {}
for label in NAVIGATION:
    case(f'<form action="/checkout">Total $12<button>{label}</button></form>', None)
    case(f'<form action="/login"><input type=password><button>{label}</button></form>', 'login')
    standalone[label] = len(cases)
    case(f'<button>{label}</button>', None)
unknown = len(cases)
case('<button>Unfamiliar action</button>', None)
case('<div role=dialog>Total $12<button type=button>Unfamiliar action</button></div>', 'pay')
case('<form action="/other"><input name=amount><button type=button>Unfamiliar action</button></form>', None)
case('<form action="/other"><input name=amount><button>Unfamiliar action</button></form>', 'pay')


def check(browser):
    tab, = [t for t in browser.tabs() if t['url'].endswith('/page.html')]
    nodes = browser.ask(tab, ('DOM.getDocument', {'depth': -1}))['root']
    def buttons(node):
        if node['nodeName'] == 'BUTTON':
            yield node['backendNodeId']
        for child in node.get('children', []):
            yield from buttons(child)
    ids = list(buttons(nodes))
    assert len(ids) == len(cases), (len(ids), len(cases))
    g = guard.Guard([])
    g.browser = browser
    def click(index):
        found = g.look('browser', dict(command='click', index=index))
        return found and found['kind']
    wrong = [(i, want, got) for i, (index, want) in enumerate(zip(ids, cases)) if (got := click(index)) != want]
    unbound = ids[unknown]
    assert not next(browser.node(unbound))['hasForm']
    for route, kind in [('checkout', 'pay'), ('login', 'login')]:
        browser.ask(tab, ('Runtime.evaluate', dict(expression=f'location.hash = "/{route}"')))
        for name, i in standalone.items():
            if click(ids[i]):
                wrong.append((route, name))
        if click(unbound) != kind:
            wrong.append((route, 'unknown caption'))
    detach = '''window.kept = document.querySelector("button"); window.hits = 0
      kept.onclick = () => hits++; kept.remove(); kept.click(); hits'''
    assert browser.ask(tab, ('Runtime.evaluate', dict(expression=detach)))['result']['value'] == 1
    assert click(ids[0]) == 'pay', 'detached button still has a working click handler'
    # A real CDP exception on an otherwise harmless page must not look like a stale node.
    original = guard.LOOK
    guard.LOOK = 'function() { throw new Error("unreadable element") }'
    if click(ids[2]) != 'unknown':
        wrong.append('LOOK exception treated as missing')
    assert g.check('browser', dict(command='click', index=2147483647)) is False, 'stale node'
    assert g.check('browser', dict(command='click', index=ids[2])), 'exception skipped'
    guard.LOOK = original
    browser.ask(tab, ('Page.navigate', dict(url=(home / 'next.html').as_uri())))
    wait_for(lambda: any(t['title'] == 'Next' for t in browser.tabs()))
    if click(ids[1]) is not None:
        wrong.append('previous document')

    live, more = buttons(browser.ask(tab, ('DOM.getDocument', {'depth': -1}))['root'])
    p.stdin.write(b'second\n')
    p.stdin.flush()
    wait_for(lambda: (home / 'second').exists())
    bad, = [t for t in browser.tabs() if t['id'] != tab['id']]
    browser.tabs = lambda: [tab, bad]
    # The busy tab holds the actual target. Each lookup must read it, not just skip the click.
    busy = 'setTimeout(() => { const end = performance.now() + 700; while (performance.now() < end) {} }, 0)'
    for n in range(10):
        browser.ask(tab, ('Runtime.evaluate', dict(expression=busy)))
        g.item = None
        if click(more) or not g.item or g.item[0]['label'] != 'Load more':
            wrong.append(('busy tab', n))

    # A crashed tab comes first. Finding the other page must not wait for a second round.
    p.stdin.write(b'crash\n')
    p.stdin.flush()
    wait_for(lambda: (home / 'crashed').exists())
    browser.tabs = lambda: [bad, tab]
    start = time.monotonic()
    if click(live) != 'pay':
        wrong.append('payment behind a crashed tab')
    click_time = time.monotonic() - start
    start = time.monotonic()
    assert browser.visible()[0]['id'] == tab['id'], 'working tab'
    visible_time = time.monotonic() - start
    assert max(click_time, visible_time) < 1, (click_time, visible_time)
    assert click(ids[1]) == 'unknown', 'one tab did not answer'
    assert not wrong, wrong
    print(f'Chromium: {len(ids)} buttons, exception, navigation, busy 10/10, crash {click_time:.2f}/{visible_time:.2f}s')


def wait_for(ready):
    for _ in range(200):
        if ready():
            return
        if p.poll() is not None:
            raise RuntimeError('Electron stopped')
        time.sleep(.05)
    raise TimeoutError('Chromium did not reach the next test step')


with TemporaryDirectory() as path:
    home = Path(path)
    (home / 'page.html').write_text(HTML)
    (home / 'next.html').write_text('<title>Next</title><button>Pay now</button><button>Load more</button>')
    env = {**os.environ, 'HOME': path, 'LOOK_HOME': path, 'NO_PROXY': '127.0.0.1'}
    for key in ['DISPLAY', 'WAYLAND_DISPLAY', 'ELECTRON_RUN_AS_NODE', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DBUS_SESSION_BUS_ADDRESS']:
        env.pop(key, None)
    electron = HERE.parents[1] / 'node_modules/electron/dist/electron'
    with subprocess.Popen([electron, '--no-sandbox', '--ozone-platform=headless', '--disable-gpu',
                           '--disable-background-networking', HERE / 'look.mjs'], stdin=subprocess.PIPE, env=env) as p:
        try:
            port = home / 'DevToolsActivePort'
            wait_for(lambda: port.exists() and (home / 'ready').exists())
            guard.CDP = f'http://127.0.0.1:{int(port.read_text().splitlines()[0])}'
            check(guard.Browser())
        finally:
            p.stdin.close()
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.terminate()
