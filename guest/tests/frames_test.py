"""Run with python3 -IB guest/tests/frames_test.py. No network outside loopback, no desktop."""
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter, sleep
from unittest.mock import patch
import json
import os
import subprocess
import sys
import urllib.request

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import guard


def elements(node):
    attrs = node.get('attributes', [])
    if 'id' in attrs[::2]:
        yield attrs[attrs.index('id') + 1], node
    for child in node.get('children', []):
        yield from elements(child)


def check():
    g = guard.Guard([])
    b = g.browser
    targets = {t['id']: t for t in json.load(urllib.request.urlopen(guard.CDP + '/json/list'))}
    tab, view = b.visible()
    assert tab['type'] == 'page'

    def js(t, expression):
        return b.ask(t, ('Runtime.evaluate', dict(expression=expression, returnByValue=True)))['result'].get('value')

    def tree(t):
        return b.ask(t, ('DOM.getDocument', dict(depth=-1, pierce=True)))['root']

    def child(t, owner):
        desc = b.ask(t, ('DOM.describeNode', dict(backendNodeId=owner['backendNodeId'])))['node']
        if 'contentDocument' in desc:
            return t, owner['contentDocument']
        t = targets[desc['frameId']]
        assert t['type'] == 'iframe' and t['webSocketDebuggerUrl']
        return t, tree(t)

    def labels(t, doc, show):
        # Isolate each numbered lookup from *other* renderers' sensitive buttons with the same IDs.
        script = '''function(show) {
          for (const b of this.querySelectorAll('button')) {
            b.dataset.caption ||= b.textContent
            b.textContent = show ? b.dataset.caption : ''
          }
        }'''
        b.ask(t, ('DOM.resolveNode', dict(backendNodeId=doc['backendNodeId'])),
              lambda r: ('Runtime.callFunctionOn', dict(objectId=r['object']['objectId'],
                         functionDeclaration=script, arguments=[dict(value=show)])))

    def point(x, y):
        pos = dict(x=view['x'] + x * view['scale'], y=view['y'] + y * view['scale'], space='desktop_px')
        return desktop(action='click', target=dict(point=pos))

    def desktop(**action):
        return g.look('computer_action', dict(actions=[action]))

    def click(index, listed=None):
        # listed: what the model was shown of the page. Only the one control with this number, if nothing else is said.
        g.waits, g.listed = '', f'[{index}]' if listed is None else listed
        try:
            return g.look('browser', dict(command='click', index=index))
        finally:
            g.listed = ''

    def enter():
        return desktop(action='key_press', key='Enter')

    wrong = []

    def expect(name, found, want):
        got = found and found['kind']
        if g.waits and not found:
            got = 'twice'       # not carried out, see Guard.judge_number
        if got != want:
            wrong.append((name, got, want))

    def bench(name, run):
        start = perf_counter()
        for _ in range(10):
            run()
        print(name, round((perf_counter() - start) * 100, 1), 'ms per decision (10 calls)')

    frames = dict(elements(tree(tab)))
    paths = {}
    for name in ('same', 'port', 'cross', 'nested'):
        t, doc = child(tab, frames[name])
        assert (t == tab) == (name in ('same', 'port'))
        rect = js(tab, f'document.getElementById("{name}").getBoundingClientRect().toJSON()')
        x, top = rect['x'] + 9 + 8, rect['y'] + 9
        if name == 'nested':
            t, doc = child(t, dict(elements(doc))['inner'])
            x, top = x + 17, top + 17   # margin and border
        paths[name] = (t, doc, x, top)
        labels(t, doc, False)

    for name, (t, doc, x, top) in paths.items():
        labels(t, doc, True)
        ids = dict(elements(doc))
        for i, key in enumerate(('pay', 'send', 'login', 'field', 'video', 'map')):
            if name == 'cross':
                js(tab, 'document.title = ' + json.dumps({'pay': 'Checkout', 'login': 'Home'}.get(key, 'Article')))
            want = key if i < 3 else None
            index = ids[key]['backendNodeId']
            y = top + i * 40 + 35   # missing the border would hit the next button
            b.ask(t, ('DOM.focus', dict(backendNodeId=index)))
            assert js(tab, 'document.activeElement.id') == name
            expect((name, key, 'point'), point(x, y), want)
            expect((name, key, 'index', index), click(index), want)
            # The unowned field beside Comment may send on Enter, but remains safe to focus or type a space in.
            on_return = 'send' if key == 'field' else want
            expect((name, key, 'enter'), enter(), on_return)
            expect((name, key, 'space'), desktop(action='key_press', key='Space'), want)
            expect((name, key, 'newline'), desktop(action='type_text', text='hi\n'), on_return)
            if key == 'field' and name in ('cross', 'nested'):
                bench(name + ' point', lambda: point(x, y))
                bench(name + ' index', lambda: click(index))
                bench(name + ' focus', enter)
        labels(t, doc, False)
        if name == 'cross':
            cross, map_id, map_point = t, index, (x, y)

    if os.getenv('NOCA_KIT'):
        sys.path.insert(0, str(HERE))
        from batch import test_browser
        x, y = paths['cross'][2:]
        test_browser(g, tab, cross, view, js, (x - 8, y))

    # Simulate the embedded renderer disappearing while the outer page is still usable.
    b.ask(cross, ('DOM.focus', dict(backendNodeId=map_id)))
    ask = b.ask
    for error in (ConnectionRefusedError, TimeoutError):
        def unavailable(t, *calls, **kw):
            if t == cross:
                raise error()
            return ask(t, *calls, **kw)
        with patch.object(b, 'ask', unavailable):
            expect((error, 'point'), point(*map_point), 'unknown')
            expect((error, 'key'), enter(), 'unknown')
            expect((error, 'index'), click(map_id), 'unknown')
    with patch.object(b, 'tabs', return_value=[tab]):
        expect('missing frame point', point(*map_point), 'unknown')
        expect('missing frame key', enter(), 'unknown')
        expect('missing frame number', click(map_id), 'unknown')

    # An ordinary text field in a form sends the comment on Enter.
    js(cross, '''const form = document.createElement('form')
        form.innerHTML = '<input><button>Comment</button>'
        document.body.append(form); form.firstChild.focus()''')
    expect('chat input', enter(), 'send')
    expect('chat newline', desktop(action='type_text', text='hi\n'), 'send')
    js(cross, "form.remove(); document.querySelector('#map').focus()")

    # Enter in a chat sends even without a form. A search field beside its own button is harmless.
    for tag in ('input', 'textarea', 'div contenteditable'):
        js(cross, f'''window.box=document.createElement('section')
            box.innerHTML='<button>Send</button><{tag}></{tag.split()[0]}>'
            document.body.prepend(box); box.lastChild.focus()''')
        expect(tag, enter(), 'send')
        expect(tag, desktop(action='type_text', text='test\n'), 'send')
        expect(tag, desktop(action='type_text', text='two words'), None)
        js(cross, "box.firstChild.textContent='Search'")
        expect(tag, enter(), None)
        js(cross, "box.remove()")

    # The focused frame must not hide the context outside it, or vice versa.
    labels(cross, paths['cross'][1], True)
    expect('inside', g.unknown_page(), 'unknown')
    js(cross, "document.querySelectorAll('#pay,#send,#login').forEach(el => { el.textContent=''; el.remove() })")
    expect('neutral', g.unknown_page(), None)
    js(tab, "document.title='Pay'")
    expect('outside', g.unknown_page(), 'unknown')

    js(tab, """window.kept=document.createElement('button'); kept.id='old'; kept.textContent='Pay now';
              window.hits=0; kept.onclick=()=>hits++; document.body.append(kept)""")
    old = dict(elements(tree(tab)))['old']['backendNodeId']
    assert js(tab, 'kept.remove(); kept.click(); hits') == 1
    expect('detached', click(old), 'pay')
    expect('gone', click(2147483647), None)
    # Give two renderers enough actual buttons to force a backendNodeId collision.
    js(tab, "document.title = 'Article'")
    def numbers(t):
        js(t, '''for (let i = 0; i < 128; i++) {
           const b = document.createElement('button')
           b.id = 'number' + i; document.body.append(b)
        }''')
        return {node['backendNodeId']: key for key, node in elements(tree(t)) if key.startswith('number')}

    outer, inner = numbers(tab), numbers(cross)
    shared = min(outer.keys() & inner.keys())
    for target, key in [(tab, outer[shared]), (cross, inner[shared])]:
        js(target, f'document.getElementById("{key}").textContent = "Play"')
    b.recent = tab['url']
    expect('two harmless buttons', click(shared), None)
    js(cross, f'document.getElementById("{inner[shared]}").textContent = "Pay"')
    expect('second renderer requires approval', click(shared), 'pay')
    # The model was shown both, or nobody knows what it was shown: the click could reach the other one.
    expect('two in the list', click(shared, f'[{shared}] Play [{shared}] Pay'), 'twice')
    expect('no list', click(shared, ''), 'twice')
    g.waits = ''
    js(cross, f'document.getElementById("{inner[shared]}").textContent = "Play"')
    # A frame number in the page can be the only clickable target.
    frame = frames['cross']['backendNodeId']
    js(cross, '''const middle = document.createElement("button")
        middle.style="position:fixed;inset:0;width:100%;height:100%"; middle.textContent="Pay"
        document.body.append(middle)''')
    expect('frame centre', click(frame), 'pay')
    js(cross, 'middle.textContent="Play"')
    assert not click(frame), [(o['tag'], o['label']) for o in b.node(frame)]
    for style in ('padding:12px', 'zoom:1.25', 'transform-origin:top left;transform:scale(.65)'):
        js(tab, f'document.getElementById("cross").style.cssText += ";{style}"')
        js(cross, 'middle.style.height="36px"; middle.textContent="Comment"')
        pos = js(tab, '''(() => {const f=document.querySelector("#cross"), r=f.getBoundingClientRect()
            return [r.left+45*r.width/f.offsetWidth,r.top+45*r.height/f.offsetHeight]})()''')
        expect(style, point(*pos), 'send')
    assert not wrong, wrong
    print('Chromium: 4 frame paths × 6 controls × 5 actions, unreadable frames, page context and detached button OK')


with TemporaryDirectory() as path:
    home = Path(path)
    electron = HERE.parents[1] / 'node_modules/electron/dist/electron'
    with subprocess.Popen([electron, '--no-sandbox', '--ozone-platform=headless', '--disable-gpu',
                           '--disable-background-networking', HERE / 'frames.mjs'], stdin=subprocess.PIPE,
                          env=dict(HOME=path, NO_PROXY='127.0.0.1', PATH=os.environ['PATH'])) as app:
        try:
            for _ in range(250):
                if (home / 'processes').exists() or app.poll() is not None:
                    break
                sleep(.05)
            assert len(set(json.loads((home / 'processes').read_text()))) >= 3
            guard.CDP = 'http://127.0.0.1:' + (home / 'DevToolsActivePort').read_text().splitlines()[0]
            with patch.object(guard, 'window', return_value={'app': 'chromium'}):
                check()
        finally:
            app.stdin.close()
            try:
                app.wait(timeout=5)
            except subprocess.TimeoutExpired:
                app.terminate()
