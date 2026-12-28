"""python3 -IB guest/tests/guard_browser_test.py. Chromium and React from the local build, no real clicks."""
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from unittest import TestCase, main
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path[:0] = [str(HERE), str(HERE.parent)]
import guard
import zh_guard_browser as zh
from zh_guard_browser import HTML, FORMS, LINKS, BLOCKS, GLIDE, VALUE, REACT, quiet, sensitive

def elements(node):
    attrs = node.get('attributes', [])
    if 'id' in attrs[::2]:
        yield attrs[attrs.index('id') + 1], node['backendNodeId']
    for child in node.get('children', []):
        yield from elements(child)


class Buttons(TestCase):
    def setUp(self):
        self.guard = guard.Guard([])
        self.browser = self.guard.browser
        self.tab, = self.browser.tabs()
        assert self.tab['title'].startswith('React ')
        self.ids = dict(elements(self.browser.ask(self.tab, ('DOM.getDocument', {'depth': -1}))['root']))
        self.enterContext(patch.object(guard, 'window', return_value={'app': 'chromium'}))

    def click(self, key):
        return self.guard.look('browser', dict(command='click', index=self.ids[key]))

    def test_wrong_field(self):
        """The browser keeps back only what it sends itself. A script behind another button or a link sends all the same."""
        for look_only in (False, True):
            self.guard.look_only = look_only
            for key, counts in (('own', False), ('script', True), ('link', True), ('old', True)):
                with self.subTest(name=key, look_only=look_only):
                    asked = self.guard.check('browser', dict(command='click', index=self.ids[key]))
                    self.assertEqual((asked, bool(self.guard.handing)), (counts and look_only, counts))
        self.js("document.getElementById('left').value = 'x'")
        try:
            self.assertTrue(self.guard.check('browser', dict(command='click', index=self.ids['own'])) and self.guard.handing)
        finally:
            self.js("document.getElementById('left').value = ''")

    def js(self, script):
        params = dict(expression=script, returnByValue=True)
        return self.browser.ask(self.tab, ('Runtime.evaluate', params))['result'].get('value')

    def decision(self, name, result, expected):
        with self.subTest(name=name):
            self.assertEqual(result and result['kind'], expected)

    def test_inspection_errors(self):
        self.decision('missing', self.guard.look('browser', dict(command='click', index=2147483647)), None)
        with patch.object(guard, 'LOOK', 'function(){ throw new Error("unreadable") }'):
            self.decision('LOOK error', self.click('q0'), 'unknown')
        with patch.object(guard, 'LOOK', 'function(){ const loop = {}; loop.self = loop; return loop }'):
            self.decision('serialization error', self.click('q0'), 'unknown')

    def test_form_fields(self):
        args = dict(command='input', index=self.ids['entry'], text='x\n')
        self.decision('Enter', self.guard.look('browser', args), 'pay')
        self.js('document.getElementById("entry").focus()')
        keys = dict(actions=[dict(action='key_press', key='Enter')])
        self.decision('keyboard Enter', self.guard.look('computer_action', keys), 'pay')
        self.decision('React pay', self.click('react-pay'), 'pay')
        self.decision('React next', self.click('react-next'), None)
        self.decision('Next', self.click('next'), None)
        for key in self.ids:
            if key.startswith('safe-'):
                self.decision(key, self.click(key), None)
                self.decision(key[5:], self.click('pay-' + key[5:]), 'pay')

    def test_english(self):
        for kind, labels in sensitive.items():
            for i, label in enumerate(labels):
                self.decision(label, self.click(f'{kind}{i}'), kind)
        for i, label in enumerate(quiet):
            self.decision(label, self.click(f'q{i}'), None)
        self.js('document.getElementById("plain").prepend("Total $13")')
        self.addCleanup(self.js, 'document.getElementById("plain").firstChild.remove()')
        for label in ('Order', 'Get it now', 'Tip'):
            self.decision(label + ' with total', self.click(f'q{quiet.index(label)}'), 'pay')

    def test_links(self):
        """A plain link that leads to another page is not a payment, and neither is a click beside it. The act itself is asked about on whatever it stands."""
        for key, kind in dict(head=None, nav=None, shop=None, donate=None, subs=None, payhelp=None, donatebutton='pay', donateclick='pay', donatehash='pay', donatejs='pay', paylink='pay', paynow='pay', placeorder='pay', buylink='pay',
                              paycard='pay', paybeside='pay', buttonbeside='pay', deletebeside='delete', donateform='pay').items():
            self.decision(key, self.click(key), kind)
        for first, some in ('l-', LINKS), ('b-', BLOCKS):
            for key, (_, _, kind) in some.items():
                self.decision(first + key, self.click(first + key), kind)

    def test_search(self):
        for key, (_, _, kind) in FORMS.items():
            self.decision('search ' + key, self.click(f'f-{key}'), kind)
        for key in ('trash', 'trash2'):     # beside the button that searches
            self.decision(key, self.click(key), 'delete')
        self.decision('purse', self.click('purse'), 'pay')
        self.js("history.replaceState(null, '', '?keyword=1')")
        self.addCleanup(self.js, "history.replaceState(null, '', location.pathname)")
        self.decision('the page of the results', self.click('f-results'), None)
        self.js("history.replaceState(null, '', '/talk/')")
        self.decision('the same page', self.click('f-slash'), 'send')
        self.js("history.replaceState(null, '', '/talk?q=hello')")
        self.decision('a talk with its first words in the address', self.click('f-again'), 'send')
        self.js("history.replaceState(null, '', '/')")
        self.js("document.querySelector('[name=wd]').focus()")
        self.decision('Enter in it', self.guard.look('computer_action', dict(actions=[dict(action='key_press', key='Enter')])), None)

    def test_glides(self):
        self.js('document.activeElement.blur()')
        self.assertTrue(self.guard.gliding())       # a page without any focus, like most games
        for key in GLIDE | VALUE:
            self.js(f"document.getElementById('k-{key}').focus()")
            self.assertEqual(self.js('document.activeElement.id'), 'k-' + key)
            self.assertEqual(self.guard.gliding(), key in GLIDE, key)
            keys = lambda *names: [dict(action='key_press', key=name) for name in names]
            self.assertEqual([len(g) for _, _, g in self.guard.batches(keys('up', 'Left', 'PageDown'))], [3] if key in GLIDE else [1, 1, 1], key)
        self.js('document.activeElement.blur()')
        with patch.object(guard, 'window', return_value={'app': 'xfce4-terminal'}):
            self.assertFalse(self.guard.gliding())

    def test_numbered_frame(self):
        self.js(zh.FRAME)
        self.addCleanup(self.js, 'widget.remove()')
        wait_for(lambda: self.js('!!widget.contentDocument.querySelector("button")'))
        self.ids.update(elements(self.browser.ask(self.tab, ('DOM.getDocument', {'depth': -1}))['root']))
        self.decision('frame centre', self.click('widget'), 'pay')
        self.js('widget.contentDocument.querySelector("button").innerText = "Play"')
        self.decision('frame centre', self.click('widget'), None)

    def test_frames(self):
        # A neutral article. Only the window identity is simulated, Chromium resolves the screen points.
        self.js("window.controls = document.querySelector('main'); controls.remove()")
        self.addCleanup(self.js, 'document.body.prepend(controls)')
        frames = self.js("[...document.querySelectorAll('iframe')].map(el => !!el.contentDocument)")
        self.assertEqual(frames, [True, True, False, False, False])
        _, view = self.browser.visible()
        for i, (name, want) in enumerate([('play', None), ('pay', 'pay'), ('video', None),
                                         ('map', None), ('embedded pay', 'pay')]):
            frame = f'document.querySelectorAll("iframe")[{i}]'
            rect = self.js(f'{frame}.getBoundingClientRect().toJSON()')
            x, y = rect['x'] + 18, rect['y'] + 18
            assert self.js(f'document.elementFromPoint({x}, {y}) === {frame}')
            point = dict(space='desktop_px', x=view['x'] + x * view['scale'], y=view['y'] + y * view['scale'])
            action = dict(action='click', target=dict(point=point))
            self.decision(name, self.guard.look('computer_action', dict(actions=[action])), want)


def wait_for(ready):
    for _ in range(200):
        if ready():
            return
        if app.poll() is not None:
            break
        time.sleep(.05)
    raise RuntimeError('Chromium not ready')


with TemporaryDirectory() as path:
    home = Path(path)
    (home / 'page.html').write_text(HTML)
    modules = ROOT / 'node_modules'
    subprocess.run([modules / '.bin/esbuild', '--bundle', '--minify', '--log-level=error', '--outfile=' + path + '/react.js'],
                   input=REACT, text=True, check=True, cwd=ROOT)
    env = dict(HOME=path, GUARD_HOME=path, NO_PROXY='127.0.0.1', PATH=os.environ['PATH'])
    with subprocess.Popen([modules / 'electron/dist/electron', '--no-sandbox', '--ozone-platform=headless', '--disable-gpu',
                           '--disable-background-networking', HERE / 'guard_browser.mjs'], stdin=subprocess.PIPE, env=env) as app:
        try:
            port = home / 'DevToolsActivePort'
            wait_for(lambda: port.exists() and (home / 'ready').exists())
            guard.CDP = f'http://127.0.0.1:{int(port.read_text().splitlines()[0])}'
            main(verbosity=2)
        finally:
            app.stdin.close()
            try:
                app.wait(timeout=5)
            except subprocess.TimeoutExpired:
                app.terminate()
