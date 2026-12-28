"""Boxes a web page opens by itself (confirm, alert, prompt, “leave this page?”), with a real Chromium without a window and the real browser service:
NOCA_KIT=<opt> CHROMIUM=<chrome> python3 -B guest/tests/popup_test.py [usual] [case...]   (usual: with the library's own part, to see what it did)
Only made-up pages on this computer. A box is answered here the way a person would, through a connection of its own."""
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from types import SimpleNamespace
import urllib.request
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_popup as zh

KIT, ROOT = Path(os.environ['NOCA_KIT']), Path(__file__).resolve().parents[2]
TOP = tempfile.mkdtemp()
os.environ.update(ANONYMIZED_TELEMETRY='false', BROWSER_USE_CLOUD_SYNC='false', BROWSER_USE_LOGGING_LEVEL='critical', NO_PROXY='*', HOME=TOP, XDG_RUNTIME_DIR=TOP)
sys.path[:0] = [str(KIT / d) for d in ('controllers', 'ctl-site')]
sys.path.append(str(ROOT / 'guest'))
sys.path += [str(KIT / d) for d in ('agent-site', 'noca_agent', 'extra')]
import dialogs   # noqa: E402
import guard   # noqa: E402
import noca_desk   # noqa: E402

USUAL = 'usual' in sys.argv[1:]
seen = []
inner = zh.PAGES['/inner']


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split('?')[0]
        seen.append(path)
        if path == '/slow':
            time.sleep(6)
        self.send_response(200)
        self.send_header('content-type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(zh.PAGES.get(path, '').replace('PORT', str(port)).encode())

    def log_message(self, *_):
        pass


site = ThreadingHTTPServer(('127.0.0.1', 0), Site)
port = site.server_port
home = f'http://127.0.0.1:{port}'
threading.Thread(target=site.serve_forever, daemon=True).start()
chrome = None


def open_browser():
    global chrome
    for old in Path(TOP).glob('web/DevToolsActivePort'):
        old.unlink()
    at = os.environ.get('BROWSER_CDP_URL', ':0').rsplit(':', 1)[1]
    chrome = subprocess.Popen([os.environ['CHROMIUM'], '--headless=new', '--no-sandbox', '--no-first-run', '--disable-gpu', '--site-per-process', '--password-store=basic', '--disable-background-networking',
                               f'--user-data-dir={TOP}/web', f'--remote-debugging-port={at}', '--remote-allow-origins=*', 'about:blank'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if at == '0':
        ready = Path(TOP) / 'web/DevToolsActivePort'
        wait(lambda: ready.exists() and ready.read_text().count('\n') > 0)
        at = ready.read_text().split()[0]
        os.environ['BROWSER_CDP_URL'] = guard.CDP = f'http://127.0.0.1:{at}'
    wait(tabs)


def tabs():
    try:
        with urllib.request.urlopen(guard.CDP + '/json/list', timeout=2) as answer:
            return [t for t in json.load(answer) if t['type'] == 'page']
    except OSError:
        return []


def wait(what, limit=12):
    end = time.monotonic() + limit
    while not (found := what()):
        assert time.monotonic() < end, 'waited in vain'
        time.sleep(.05)
    return found


async def until(what, limit=12):
    return await asyncio.to_thread(wait, what, limit)


class Person:
    """Whoever sits at the screen: sees each box, clicks in the page, answers."""
    def __init__(self):
        self.watch = dialogs.Watch(guard.CDP).start()
        wait(self.watch.ready.is_set)

    def boxes(self):
        return [b['message'] or b['type'] for b in self.watch.open().values()]

    def answer(self, accept):
        for session in [*self.watch.boxes]:
            self.watch.send('Page.handleJavaScriptDialog', session=session, accept=accept)
        wait(lambda: not self.watch.boxes)

    def session(self, url):
        return next(s for s, t in self.watch.tabs.items() if any(x['id'] == t['targetId'] and url in x['url'] for x in tabs()))

    def click(self, url, name):
        """A real click. It comes back at once, also when the page asks something."""
        session, found, done = self.session(url), [], threading.Event()
        self.watch.send('Runtime.evaluate', lambda r: (found.append(r), done.set()), session, returnByValue=True, expression=f'(r=>[r.x+r.width/2,r.y+r.height/2])(document.getElementById("{name}").getBoundingClientRect())')
        assert done.wait(3)
        x, y = found[0]['result']['value']
        for kind in ('mousePressed', 'mouseReleased'):
            self.watch.send('Input.dispatchMouseEvent', session=session, type=kind, x=x, y=y, button='left', clickCount=1)

    def write(self, url, text):
        self.click(url, 't')
        self.watch.send('Input.insertText', session=self.session(url), text=text)
        time.sleep(.2)

    def js(self, url, code):
        found, done = [], threading.Event()
        self.watch.send('Runtime.evaluate', lambda r: (found.append(r), done.set()), self.session(url), returnByValue=True, userGesture=True, expression=code)
        assert done.wait(3), 'the page does not answer'
        return found[0]['result'].get('value')


async def number(tool, name):
    for _ in range(6):   # a frame can come a little later
        browser = await tool._ensure_browser()
        await browser.get_browser_state_summary()
        found = {(n.attributes or {}).get('id'): i for i, n in (await browser.get_selector_map()).items()}
        if name in found:
            break
        await asyncio.sleep(.3)
    assert name in found, found
    return found[name]


async def go(tool, path):
    dialogs.doing('working')
    seen.clear()
    said = await tool.go_to_url(home + path)
    assert not said.error, said
    return said


async def paid_by_itself(tool, person):
    """1. The model clicks “next”, the page asks whether to pay."""
    await go(tool, '/shop')
    begun = time.monotonic()
    said = await tool.click_element(await number(tool, 'pay'))
    await asyncio.sleep(.4)
    assert '/paid' not in seen, 'paid without a question'
    assert zh.CONFIRM_AMOUNT in said.output and dialogs.CANCELLED in said.output and 'computer_action' in said.output, said
    assert not person.boxes() and time.monotonic() - begun < 6
    said = await tool.click_element(await number(tool, 'hello'))   # only an OK button
    assert zh.SAVED in said.output and dialogs.CANCELLED not in said.output and dialogs.WAITS not in said.output, said
    await until(lambda: '/after' in seen and not person.boxes())
    said = await tool.click_element(await number(tool, 'ask'))
    await until(lambda: '/promptnull' in seen)
    assert zh.NAME in said.output and dialogs.CANCELLED in said.output
    said = await tool.click_element(await number(tool, 'plain'))
    assert said.output.startswith('Clicked') and 'box' not in said.output, said


async def person_decides(tool, person):
    """2. Taken over, asked, stopped, done, or no task: every box stays until the person answers."""
    await go(tool, '/shop')
    for state in ('paused', 'pausing', 'asking', 'done', 'failed', 'stopped', None):
        dialogs.DOING.unlink() if state is None else dialogs.doing(state)
        for name, yes, gives in (('del', True, '/deleted'), ('del', False, None), ('hello', True, '/after'), ('ask', False, '/promptnull')):
            seen.clear()
            person.click('/shop', name)
            await until(person.boxes, 3)
            await asyncio.sleep(.25)
            assert person.boxes() and not seen, (state, name, 'answered by the program', seen)
            await asyncio.to_thread(person.answer, yes)
            await asyncio.sleep(.1)
            assert seen == [gives] * bool(gives), (state, name, seen)
    dialogs.doing('working')   # at work, but with the mouse and not with a browser tool
    person.click('/shop', 'del')
    await until(person.boxes, 3)
    await asyncio.sleep(.6)
    assert person.boxes() == [zh.DELETE_CONFIRM] and '/deleted' not in seen
    await asyncio.to_thread(person.answer, False)


async def half_written(tool, person):
    """3. Something is written, and a link is clicked by mistake; and the browser tool goes away from such a page."""
    await go(tool, '/write')
    dialogs.doing('paused')
    await asyncio.to_thread(person.write, '/write', zh.DRAFT)
    person.click('/write', 'away')
    await until(person.boxes, 3)
    await asyncio.sleep(.4)
    assert person.boxes() == ['beforeunload'] and '/shop' not in seen, seen
    await asyncio.to_thread(person.answer, False)
    dialogs.doing('working')
    for way in (lambda: tool.go_to_url(home + '/shop'), tool.refresh):
        said = await way()
        assert dialogs.CANCELLED in str(said.output) and 'leave this page' in said.output and not said.error, said
        assert await asyncio.to_thread(person.js, '/write', 't.value') == zh.DRAFT and '/shop' not in seen
    said = await tool.click_element(await number(tool, 'away'))
    assert dialogs.CANCELLED in said.output and '/shop' not in seen, said
    await asyncio.to_thread(person.js, '/write', 'onbeforeunload=null')


async def not_stuck(tool, person):
    """4. While a box is open every browser tool answers at once and says what the box asks, also one that was running when it opened."""
    await go(tool, '/shop')
    index = await number(tool, 'plain')
    person.click('/shop', 'pay')
    await until(person.boxes, 3)
    for call in (lambda: tool.get_current_state(), lambda: tool.get_page_content(), lambda: tool.click_element(index), lambda: tool.input_text(index, 'x'), lambda: tool.go_to_url(home + '/write'),
                 lambda: tool.create_new_tab(home + '/write'), lambda: tool.screenshot(), lambda: tool.scroll(0, 100), lambda: tool.refresh()):
        begun = time.monotonic()
        said = await call()
        assert time.monotonic() - begun < .5 and dialogs.WAITS in said.output and zh.CONFIRM_AMOUNT in said.output and 'not carried out' in said.output, said
    await until(person.boxes, 1)   # the watch of the test is another one, and can hear of a box a moment later
    assert '/paid' not in seen and '/write' not in seen
    await asyncio.to_thread(person.answer, False)
    state = await tool.get_current_state()
    assert isinstance(state.output, dict) and zh.NEXT in state.output['interactive_elements'], state
    # It opens by itself while a tool only reads: nobody asked for it, so it stays.
    await asyncio.to_thread(person.js, '/shop', zh.SHOW_AUTOMATIC)
    for _ in range(40):
        begun, said = time.monotonic(), await tool.get_current_state()
        if isinstance(said.output, str):
            break
    assert dialogs.WAITS in said.output and zh.AUTOMATIC in said.output and time.monotonic() - begun < 3, said
    await until(person.boxes, 1)
    await asyncio.to_thread(person.answer, False)
    assert isinstance((await tool.get_current_state()).output, dict)
    # The user takes over in the middle of the click: the box it brought up is theirs.
    click = tool.click_element
    index = await number(tool, 'pay')
    dialogs.doing('pausing')
    said = await click(index)
    assert dialogs.WAITS in said.output and 'began before' in said.output, said
    await until(person.boxes, 1)
    assert '/paid' not in seen
    await asyncio.to_thread(person.answer, False)
    dialogs.doing('working')
    said = await click(await number(tool, 'again'))   # a page that does not take no for an answer
    assert dialogs.CANCELLED in said.output and dialogs.WAITS in said.output, said
    await until(lambda: person.boxes() == [zh.REQUIRED], 1)
    await asyncio.to_thread(person.answer, True)


async def everywhere(tool, person):
    """5. In a frame of another site, in a small window, in a new tab, while a page loads, and after the browser was opened again."""
    await go(tool, '/around')
    await asyncio.sleep(.3)
    said = await tool.click_element(await number(tool, 'f'))   # the whole frame has one number, and is clicked in the middle
    await asyncio.sleep(.2)
    assert zh.FRAME_PAY in said.output and dialogs.CANCELLED in said.output and '/inneryes' not in seen, said
    dialogs.doing('paused')
    person.watch.send('Runtime.evaluate', session=person.session('/around'), expression='f.contentWindow.postMessage(1,"*")')
    await until(person.boxes, 3)
    await asyncio.sleep(.4)
    assert person.boxes() == [zh.FRAME_PAY] and '/inneryes' not in seen
    dialogs.doing('working')
    assert zh.FRAME_PAY in (await tool.get_current_state()).output
    await asyncio.to_thread(person.answer, False)

    await go(tool, '/shop')
    said = await tool.click_element(await number(tool, 'small'))
    await asyncio.sleep(.5)
    assert '/smallyes' not in seen and '/small' in seen, seen
    assert zh.AGREE_PAY in said.output and dialogs.CANCELLED in said.output or person.boxes(), said
    if person.boxes():
        await asyncio.to_thread(person.answer, False)
    dialogs.doing('done')
    person.click('/shop', 'small')
    await until(person.boxes, 5)
    await asyncio.sleep(.4)
    assert person.boxes() == [zh.CHILD_PAY] and '/smallyes' not in seen
    await asyncio.to_thread(person.answer, False)
    for t in tabs():
        if '/small' in t['url']:
            person.watch.send('Target.closeTarget', targetId=t['id'])

    dialogs.doing('working')
    for way in (lambda: tool.create_new_tab(home + '/load'), lambda: tool.go_to_url(home + '/load?2')):
        said = await way()
        await asyncio.sleep(.3)
        assert zh.WELCOME in str(said.output) and zh.LOGIN in str(said.output) and dialogs.CANCELLED in str(said.output), said
        assert '/loadyes' not in seen and not person.boxes(), (seen, person.boxes())

    # Closed and opened again: the next one is watched as well.
    chrome.kill()
    chrome.wait()
    await asyncio.to_thread(open_browser)
    await asyncio.to_thread(wait, person.watch.ready.is_set)
    await go(tool, '/shop')
    said = await tool.click_element(await number(tool, 'pay'))
    assert dialogs.CANCELLED in said.output and '/paid' not in seen, said
    dialogs.doing('paused')
    person.click('/shop', 'del')
    await until(person.boxes, 3)
    await asyncio.sleep(.4)
    assert person.boxes() == [zh.DELETE_CONFIRM] and '/deleted' not in seen
    # The program is started again while a box is open. Nobody can read it any more, but it counts.
    late = dialogs.Watch(guard.CDP).start()
    await asyncio.to_thread(late.ready.wait, 3)
    await until(late.open, 3)
    assert [b['type'] for b in late.open().values()] == ['unknown']
    await asyncio.to_thread(person.answer, False)
    await until(lambda: not late.open(), 3)
    person.watch.send('Page.navigate', session=person.session('/shop'), url=home + '/around')
    await asyncio.sleep(.6)
    person.watch.send('Runtime.evaluate', session=person.session('/around'), expression='f.contentWindow.postMessage(1,"*")')
    await until(person.boxes, 3)
    late = dialogs.Watch(guard.CDP).start()
    await until(late.open, 4)   # the page around the frame answers all the while
    await asyncio.to_thread(person.answer, False)
    await until(lambda: not late.open(), 3)
    dialogs.doing('working')


KEY = lambda key: ('computer_action', dict(state_id='s', actions=[dict(action='key_press', key=key, target=dict(focused=True))]))
CLICK = 'computer_action', dict(state_id='s', actions=[dict(action='click', target=dict(point=dict(x=300, y=200, space='desktop_px')))])
TEXT = lambda text: ('computer_action', dict(state_id='s', actions=[dict(action='type_text', text=text, target=dict(focused=True))]))


async def asked_first(tool, person):
    """3. With the mouse or the keyboard: OK and Enter are a question with the words of the box in it, Cancel and Escape are not."""
    await go(tool, '/shop')
    index = await number(tool, 'plain')
    g = guard.Guard()
    g.browser.recent = home + '/shop'
    cancel = False

    async def judge(call):
        begun = time.monotonic()
        with patch.object(guard, 'window', lambda *_: dict(app='chromium', title=zh.STORE)), patch.object(guard, 'cancels', lambda x, y: cancel):
            asked = await asyncio.to_thread(g.check, *call)
        assert time.monotonic() - begun < 2.5, (call, time.monotonic() - begun)
        return guard.question(g.asked) if asked else None
    assert not await judge(KEY('Escape'))
    person.click('/shop', 'pay')
    await until(person.boxes, 3)
    for call in (CLICK, KEY('Return'), KEY('KP_Enter'), KEY('space'), TEXT(zh.SPACED_OK), TEXT(zh.OK_LINE)):
        text = await judge(call)
        assert text and zh.CONFIRM_AMOUNT in text and zh.PAY in text and zh.CLICK_OK in text and text.endswith(zh.PERMISSION) and g.asked['kind'] == 'pay', (call, text)
    cancel = True
    assert await judge(CLICK) is None
    cancel = False
    for call in (KEY('Escape'), KEY('Tab')):
        assert await judge(call) is None, call
    for command in (dict(command='click', index=index), dict(command='input', index=index, text='x\n'), dict(command='paste', index=index)):
        assert await judge(('browser', command)) is None and dialogs.WAITS in g.waits and '47.00' in g.waits   # not carried out, noca_desk.py says so
    await judge(CLICK)
    g.permits.add(g.asked['key'])
    assert await judge(CLICK) is None and g.approved and zh.CONFIRM_AMOUNT in g.handing   # a yes is for this box
    await asyncio.to_thread(person.answer, False)
    person.click('/shop', 'del')
    await until(person.boxes, 3)
    text = await judge(CLICK)
    assert text and zh.DELETE_CONFIRM in text and g.asked['kind'] == 'delete'           # and for no other
    await asyncio.to_thread(person.answer, False)
    g.permits.clear()
    person.click('/shop', 'english')
    await until(person.boxes, 3)
    assert await judge(KEY('Return')) and g.asked['kind'] == 'pay'
    english = guard.question(g.asked, True)
    assert 'Pay $15 to Jo?' in english and 'Click OK?' in english, english
    await asyncio.to_thread(person.answer, False)
    person.click('/shop', 'late')
    await until(person.boxes, 4)
    text = await judge(CLICK)
    assert text and zh.DELAYED in text and g.asked['kind'] == 'unknown', text
    await asyncio.to_thread(person.answer, False)
    person.click('/shop', 'hello')
    await until(person.boxes, 3)
    assert await judge(CLICK) is None and await judge(KEY('Return')) is None                    # there is nothing to choose
    await asyncio.to_thread(person.answer, True)
    person.click('/shop', 'ask')
    await until(person.boxes, 3)
    assert await judge(TEXT(zh.FULL_NAME)) is None and zh.NAME in await judge(KEY('Return'))
    await asyncio.to_thread(person.answer, False)
    assert not g.waits or await judge(('browser', dict(command='click', index=index))) is None and not g.waits
    # A box in another tab that lies behind this one does not get the click.
    said = await tool.create_new_tab(home + '/around')
    assert not said.error
    person.watch.send('Runtime.evaluate', session=person.session('/shop'), expression=zh.SHOW_SECOND)
    await until(person.boxes, 4)
    assert person.boxes() == [zh.SECOND] and not await judge(CLICK), g.asked
    await asyncio.to_thread(person.answer, False)
    # The watch of the approval check began only now, with a box open that nobody can read.
    person.watch.send('Page.bringToFront', session=person.session('/around'))
    person.watch.send('Runtime.evaluate', session=person.session('/around'), expression=zh.SHOW_THIRD, userGesture=True)
    await until(person.boxes, 3)
    dialogs.WATCHES.pop(guard.CDP)
    with patch.object(guard, 'window', lambda *_: dict(app='chromium', title=zh.STORE)), patch.object(guard, 'cancels', lambda x, y: False):
        assert await asyncio.to_thread(g.check, *CLICK) and zh.UNREADABLE in guard.question(g.asked), g.asked
    await asyncio.to_thread(person.answer, False)


class Desk(noca_desk.DeskClients):
    """The real way of a call from the model to the browser service, with the person's mouse in place of the desktop service."""
    def __init__(self, tool, person):
        self.guard, self.tool, self.person, self.handed = guard.Guard(), tool, person, []
        self.submitted, self.meanwhile = self.handed.append, lambda: None
        self.guard.browser.recent = home + '/order'

    async def _request(self, service, method, route, *, data=None, **_):
        assert service == 'browser'
        self.meanwhile()
        return dict(result=(await self.tool.click_element(data['index'])).output)

    async def look(self, what):
        """The page as the model is told of it, by way of DeskClients, which notes what it said."""
        async def service(_, where, method, route, **more):
            return dict(result=(await getattr(self.tool, route[7:])()).output)
        with patch.object(noca_desk.ServiceClients, 'request', service):
            result = await noca_desk.DeskClients._request(self, 'browser', 'POST', '/state/' + dict(state='get_current_state', content='get_page_content')[what])
        return result['result'] if what == 'content' else result['result']['interactive_elements']

    async def click(self, index, yes=False):
        """Whether it is asked about first, then what the model gets."""
        call = 'browser', dict(command='click', index=index)
        asked = await asyncio.to_thread(self.guard.check, *call)
        assert asked == yes, self.guard.asked
        if yes:
            self.guard.permits.add(self.guard.asked['key'])
        result = await self.request('browser', 'POST', '/interaction/click_element', data=dict(index=index), mutating=True)
        assert not dialogs.AGREED.exists()
        return str(result.get('retry') or result['result'])

    async def ok(self):
        """A click on OK on the screen: the question it makes."""
        with patch.object(guard, 'window', lambda *_: dict(app='chromium', title=zh.STORE)), patch.object(guard, 'cancels', lambda x, y: False):
            assert await asyncio.to_thread(self.guard.check, *CLICK)
            question = guard.question(self.guard.asked)
            self.guard.permits.add(self.guard.asked['key'])
            assert not await asyncio.to_thread(self.guard.check, *CLICK)   # a yes, and it goes through
            self.guard.permits.clear()
        return question


async def alert_approval(tool, person):
    """The page continues after alert even on Cancel. Only an allowed click may let it post."""
    await go(tool, '/notice')
    desk = Desk(tool, person)
    desk.guard.browser.recent = home + '/notice'
    said = await desk.click(await number(tool, 'next'))
    await asyncio.sleep(.3)
    assert '/posted' not in seen, (seen, said)
    assert dialogs.WAITS in said and person.boxes() == [zh.ORDER], said

    import daemon
    task = object.__new__(daemon.Desk)
    task.guard, task.token, task.latest = desk.guard, 'test', None
    task.person, task.keep, task.journal, task.give = Mock(), Mock(), Mock(), Mock()
    task.files, task.go_on = list, AsyncMock(side_effect=lambda: task.show('working'))
    task.over = task.live = task.want = None
    task.task = dict(id='test', state='working', used={})
    with patch.object(guard, 'window', return_value=dict(app='chromium', title=zh.STORE)):
        for i, (name, args) in enumerate((CLICK, KEY('Return'), KEY('space'), KEY('Escape'), CLICK)):
            assert await asyncio.to_thread(task.guard.check, name, args)
            row = dict(id=str(i), kind='input', status='pending', payload=dict(approvals=[dict(tool=name, args=args)]))
            assert await task.pose(dict(requests=[row]))
            question = task.task['question']
            assert question and question['danger'] == 'pay' and zh.ORDER in question['text'], question
            await task.answer(dict(question=str(i), allow=i == 4))
            if i == 1:
                task.finish(dict(status='stopped', final={}, used_requests=0))
            if i == 2:
                task.fail('test', zh.FAILED)
            await asyncio.sleep(.2)
            assert '/posted' not in seen and person.boxes() == [zh.ORDER], (i, seen)
            if task.task['state'] != 'working':
                task.show('working')
        assert not await asyncio.to_thread(task.guard.check, *CLICK) and task.guard.approved
        await asyncio.to_thread(person.answer, True)
        task.guard.carried_out()
    await until(lambda: '/posted' in seen)
    for i, text in enumerate((zh.PAID, zh.REGISTERED, zh.SAVED, zh.WELCOME)):
        said = await tool.click_element(await number(tool, f'n{i}'))
        assert text in said.output and dialogs.WAITS not in said.output and dialogs.CANCELLED not in said.output, said
        await until(lambda: f'/after{i}' in seen and not person.boxes())
        assert seen.count(f'/after{i}') == 1, seen
    assert seen.count('/posted') == 1, seen


async def just_agreed(tool, person):
    """The user has said yes to the button. The box it brings up stays, and there is one question more, not two."""
    await go(tool, '/order')
    desk = Desk(tool, person)
    said = await desk.click(await number(tool, 'order'), yes=True)
    await asyncio.sleep(.3)
    assert dialogs.WAITS in said and zh.CONFIRM_ORDER in said and dialogs.CANCELLED not in said and person.boxes() == [zh.CONFIRM_ORDER] and '/paid' not in seen, said
    assert desk.handed == [zh.order_status(home)] and zh.CONFIRM_ORDER in await desk.ok()   # nobody knows what the page did before it asked
    await asyncio.to_thread(person.answer, True)
    await until(lambda: '/paid' in seen)
    await asyncio.sleep(.3)
    assert seen.count('/paid') == 1 and not person.boxes()

    # The second answer is no: Cancel, only in this box, and the page goes on.
    await go(tool, '/order')
    said = await desk.click(await number(tool, 'order'), yes=True)
    assert dialogs.WAITS in said, said
    await until(person.boxes, 3)
    await desk.ok()
    key = desk.guard.asked['key']
    await asyncio.to_thread(desk.guard.refuse_box, ['pay|x', key.replace('128', '129')])
    await asyncio.sleep(.3)
    assert person.boxes()
    await asyncio.to_thread(desk.guard.refuse_box, [key])
    await until(lambda: not person.boxes(), 3)
    assert (await desk.click(await number(tool, 'plain'))).startswith('Clicked') and '/paid' not in seen
    # The yes was for that one step. Without one, Cancel as before.
    said = (await tool.click_element(await number(tool, 'order'))).output
    assert dialogs.CANCELLED in said and not person.boxes() and '/paid' not in seen

    # The user takes over just as the step is sent.
    for state in ('pausing', 'paused', 'stopping'):
        desk.meanwhile = lambda: dialogs.doing(state)
        said = await desk.click(await number(tool, 'order'), yes=True)
        await asyncio.sleep(.2)
        assert dialogs.DOING.read_text() == state and person.boxes() == [zh.CONFIRM_ORDER] and '/paid' not in seen, said
        await asyncio.to_thread(person.answer, False)
        dialogs.doing('working')
    # It breaks off: nothing stays behind.
    def broken():
        raise RuntimeError('gone')
    for desk.meanwhile, kind in ((broken, RuntimeError), (lambda: asyncio.current_task().cancel(), asyncio.CancelledError)):
        index = await number(tool, 'order')
        try:
            await asyncio.create_task(desk.click(index, yes=True))
            raise AssertionError('went through')
        except kind:
            pass
        assert not dialogs.AGREED.exists() and dialogs.working()
        desk.guard.permits.clear()
        await asyncio.sleep(.6)
        if person.boxes():
            await asyncio.to_thread(person.answer, False)
    assert '/paid' not in seen


async def new_tab(tool, person):
    """A page opened the pay page with window.open. Both share a process, and both are silent while the box is open. The question has the words of the box all the same."""
    await go(tool, '/open')
    await asyncio.to_thread(dialogs.watching(guard.CDP).ready.wait, 5)
    person.click('/open', 'go')
    await until(lambda: '/order' in seen, 5)
    await asyncio.sleep(.6)
    g = guard.Guard()
    g.browser.recent = home + '/order'

    async def judge(call, cancel=False):
        begun = time.monotonic()
        with patch.object(guard, 'window', lambda *_: dict(app='chromium', title=zh.ORDER_TITLE)), patch.object(guard, 'cancels', lambda x, y: cancel):
            asked = await asyncio.to_thread(g.check, *call)
        assert time.monotonic() - begun < 1.5, (call, time.monotonic() - begun)
        return guard.question(g.asked) if asked else None
    person.click('/order', 'order')
    await until(person.boxes, 3)
    assert not await judge(KEY('Escape')) and not await judge(CLICK, cancel=True)
    for call in (CLICK, KEY('Return')):
        assert zh.CONFIRM_ORDER in (await judge(call) or ''), g.asked
    await asyncio.to_thread(g.refuse_box, [g.asked['key']])
    await until(lambda: not person.boxes(), 3)
    for t in [t for t in tabs() if t['url'].endswith('/order')]:
        person.watch.send('Target.closeTarget', targetId=t['id'])
    # The same box in two tabs, then two different ones: no closes what the question was about.
    await go(tool, '/order')
    assert not (await tool.create_new_tab(home + '/order?2')).error
    await asyncio.sleep(.5)
    for path, code in (('/order?2', 'order.click()'), ('/order?2', zh.NEW_MESSAGE)):
        both = [person.session('/order?2'), next(s for s, t in person.watch.tabs.items() if any(x['id'] == t['targetId'] and x['url'].endswith('/order') for x in tabs()))]
        for session, run in zip(both, (code, 'order.click()')):
            person.watch.send('Runtime.evaluate', session=session, expression=f'setTimeout(()=>{{{run}}},50)', userGesture=True)
        await until(lambda: len(person.boxes()) == 2, 4)
        await asyncio.sleep(.2)
        said = await judge(CLICK)
        assert said and said.count(zh.CONFIRM_ORDER) == 1, said
        await asyncio.to_thread(g.refuse_box, [zh.OTHER_AMOUNT + home + '/order'])
        await asyncio.sleep(.2)
        assert len(person.boxes()) == 2
        await asyncio.to_thread(g.refuse_box, [g.asked['key']])
        await until(lambda: not person.boxes(), 3)
    assert '/paid' not in seen


async def written_down(tool, person):
    """What may have been handed in is written down, also when the page asked something before or after. Only “leave this page?” comes before anything is sent.
    And a box that only says it is done counts like none."""
    for path, name, box in (('/form', 'bare', False), ('/form', 'first', True), ('/form', 'then', True), ('/form', 'say', False), ('/form', 'sad', True), ('/leave', 'send', None)):
        await go(tool, path)
        desk = Desk(tool, person)
        desk.guard.browser.recent = home + path
        said = await desk.click(await number(tool, name))
        await asyncio.sleep(.3)
        what = zh.registration_status(home, path)
        want = [] if path == '/leave' else [what + zh.MAYBE_SUBMITTED] if box else [what]
        assert desk.handed == want, (name, desk.handed, said)
        assert ('/applied' in seen) == (name not in ('first', 'send')) and '/more' not in seen, (name, seen)
        assert dialogs.CANCELLED not in said or 'may have sent something before it asked' in said
        if person.boxes():
            await asyncio.to_thread(person.answer, False)
    await asyncio.to_thread(person.js, '/leave', 'onbeforeunload=null')


async def late_submission(tool, person):
    """The server reply comes after the browser tool's click. The only entry must already say it is uncertain."""
    for delay in (600, 1000, 2000):
        path = f'/late{delay}'
        zh.PAGES[path] = zh.registration_page(delay)
        await go(tool, path)
        desk = Desk(tool, person)
        desk.guard.browser.recent = home + path
        await desk.click(await number(tool, 'send'))
        assert desk.handed == [zh.form_status(home, path)], (delay, desk.handed)
        if person.boxes():
            await asyncio.to_thread(person.answer, False)


async def open_before(tool, person):
    """A box was open before the task began, in the user's own tab, and one stays when it ends."""
    dialogs.doing('done')
    person.watch.send('Page.navigate', session=[*person.watch.tabs][-1], url=home + '/shop?mine')
    await asyncio.sleep(.8)
    person.click('/shop?mine', 'del')
    await until(person.boxes, 3)
    dialogs.doing('working')
    new = type(tool)(session_id='second')
    begun = time.monotonic()
    said = await asyncio.wait_for(new.go_to_url(home + '/write'), 40)
    print(f'  with a box open in the tab of the user: {time.monotonic() - begun:.1f} s, {str(said.error or said.output)[:90]}')
    assert person.boxes() == [zh.DELETE_CONFIRM] and '/deleted' not in seen
    begun = time.monotonic()
    await asyncio.wait_for(new.cleanup(), 20)
    print(f'  cleaned up after {time.monotonic() - begun:.1f} s')
    assert person.boxes() == [zh.DELETE_CONFIRM] and '/deleted' not in seen
    await asyncio.to_thread(person.answer, False)


def daemon_at(person):
    """The real daemon object, without NOCA and without files. box(): a click on the screen while the task is in this state, and the question about it."""
    import daemon
    desk = daemon.Desk.__new__(daemon.Desk)
    desk.journal, desk.guard, desk.want, desk.shots = SimpleNamespace(add=lambda *_, **__: None, rows=[]), guard.Guard(), None, {}
    desk.keep = desk.person = desk.ready = lambda *_: None
    desk.give, desk.files, desk.rests_on = lambda *_: None, lambda *_: [], lambda *_: None
    desk.latest = None

    async def go_on(*_):
        desk.show('working')
    desk.go_on = go_on
    wait(dialogs.watching(guard.CDP).ready.is_set)

    async def box(state, name='del', words=zh.DELETE_CONFIRM, page='/shop', asks=None):
        desk.task = dict(id='t', state='working', question=None, noes=[], used={}, kept=[])
        dialogs.doing(state)
        person.click(page, name)
        await until(person.boxes, 3)
        if asks == '':
            return
        desk.show('asking', question=dict(id='q', kind='question', text=asks or zh.confirm_prompt(words), by='model'))
        await asyncio.sleep(.3)
        assert person.boxes() == [words]      # as long as the question is open
    return desk, box


async def none_left(tool, person):
    """The model clicks with the mouse, a box comes up and it asks the user itself. After a no, and whenever the task ends, the box gets Cancel, and nothing waits for it.
    One that came up under the hands of the person stays."""
    desk, box = await asyncio.to_thread(daemon_at, person)
    before = seen.count('/deleted')
    await go(tool, '/shop')
    await box('working')
    await desk.answer(dict(question='q', text=zh.NO))
    await until(lambda: not person.boxes(), 3)
    await box('working')
    await desk.answer(dict(question='q', text=zh.YES))
    await asyncio.sleep(.5)
    assert person.boxes()                # the model is to press OK now, and is asked about that, see asked_first
    for end in ('done', 'failed', 'stopped'):
        if not person.boxes():
            await box('working')
        desk.show(end)
        await until(lambda: not person.boxes(), 3)
    await box('paused')                  # the hands of the person
    await desk.answer(dict(question='q', text=zh.NO))
    desk.show('done')
    await asyncio.sleep(.5)
    assert person.boxes() == [zh.DELETE_CONFIRM]
    # The end does not wait for a page that does not answer, and the page stays.
    begun = time.monotonic()
    await asyncio.wait_for(tool.cleanup(), 12)
    took = time.monotonic() - begun
    assert took < 6 and person.boxes() and any('/shop' in t['url'] for t in tabs()), took
    print(f'  cleaned up after {took:.1f} s with the box of the person open')
    await asyncio.to_thread(person.answer, False)
    dialogs.doing('working')
    assert seen.count('/deleted') == before


async def only_ok(tool, person):
    """An alert has no Cancel. Closing it is pressing OK, and the page goes on behind it: with a payment, for one. So it stays for the person, however the task ends."""
    desk, box = await asyncio.to_thread(daemon_at, person)
    words = zh.ORDER_AMOUNT

    async def no():
        await desk.answer(dict(question='q', text=zh.NO))

    async def end(state):
        desk.show(state)
    wrong = []
    for name, act in (('no', no), ('stopped', lambda: end('stopped')), ('failed', lambda: end('failed')), ('done', lambda: end('done'))):
        await go(tool, '/shop')
        await box('working', 'settle', words)
        await act()
        await asyncio.sleep(.6)
        if '/settled' in seen or person.boxes() != [words]:
            wrong.append((name, 'handed in', seen.count('/settled')))
        else:
            begun = time.monotonic()
            await asyncio.wait_for(tool.cleanup(), 12)
            if (took := time.monotonic() - begun) > 5 or '/settled' in seen or person.boxes() != [words]:
                wrong.append((name, 'at the end', took))
            await asyncio.to_thread(person.answer, True)
            await until(lambda: '/settled' in seen, 3)     # OK is what hands it in
        seen[:] = [path for path in seen if path != '/settled']
        dialogs.doing('working')
    assert not wrong, wrong


async def not_cancelled(tool, person):
    """Cancel can be what the user does not want: a draft thrown away. A no to that leaves the box alone, also when the task ends. And one the person has in front of them
    after taking over is theirs, whatever becomes of the task."""
    desk, box = await asyncio.to_thread(daemon_at, person)
    words, wrong = zh.DRAFT_NOTICE, []

    async def look(name, stays=True):
        await asyncio.sleep(.5)
        if stays != (person.boxes() == [words]) or stays and '/thrown' in seen:
            wrong.append((name, person.boxes(), seen.count('/thrown')))
        if person.boxes():
            await asyncio.to_thread(person.answer, True)
        await asyncio.sleep(.2)
        seen[:] = [path for path in seen if path not in ('/thrown', '/kept')]
        dialogs.doing('working')
    await go(tool, '/draft')
    for asks in (zh.DISCARD_PROMPT, zh.CANCEL_PROMPT, zh.CLOSE_PROMPT, 'Should I click “Cancel”?'):
        await box('working', 'back', words, '/draft', asks)
        await desk.answer(dict(question='q', text=zh.NO))
        await look(asks)
        await box('working', 'back', words, '/draft', asks)
        await desk.answer(dict(question='q', text=zh.NO))
        desk.show('done')
        await look(asks + ' done')
    # Asked the same again, the program answers by itself.
    async def work():
        pass
    desk.work, asks = work, zh.DISCARD_ACTION
    await box('working', 'back', words, '/draft', '')
    desk.task['noes'] = [dict(about=asks, label=None, keys=[], ids=['p'], fresh=True)]
    assert await desk.pose(dict(requests=[dict(id='q2', kind='input', status='pending', payload=dict(question=asks))])) and desk.task['noes'][0].get('again')
    await look('again')
    for way in (['pausing', 'paused', 'stopped'], ['pausing', 'paused', 'stopping', 'stopped'], ['pausing', 'stopping', 'stopped'], ['pausing', 'paused', 'failed']):
        await box('working', 'back', words, '/draft', '')
        for state in way:
            desk.show(state)
        await look(way)
    await box('working', 'back', words, '/draft', '')
    for state in ('pausing', 'paused', 'working', 'done'):       # given back: it is the task's again
        desk.show(state)
    await look('given back', stays=False)
    # Taken over while the question is open, which leaves the state at asking. Then stopped, or the task ends in some other way.
    for way in (['stopped'], ['stopping', 'stopped'], ['failed']):
        await box('working', 'back', words, '/draft')
        assert not await desk.rest() and desk.task['state'] == 'asking'
        for state in way:
            desk.show(state)
        await look(['taken over while asked', *way])
    assert not wrong, wrong


async def given_back(tool, person):
    """The user clicks something in the page the task works on, a box comes up, and they give the computer back. Whatever browser tool comes first, it answers within
    seconds and says which page has what box, the box stays, and so does the page. The model shortens the number of a tab to its last four letters. It also ends the
    session and begins a new one, which does not know that page."""
    wrong, calls = [], dict(
        state=lambda t, tab: t.get_current_state(), content=lambda t, tab: t.get_page_content(), screenshot=lambda t, tab: t.screenshot(), new_tab=lambda t, tab: t.create_new_tab(home + '/order'),
        switch=lambda t, tab: t.switch_tab(tab[-4:]), switch_whole=lambda t, tab: t.switch_tab(tab), close=lambda t, tab: t.close_tab(tab[-4:]), goto=lambda t, tab: t.go_to_url(home + '/order'),
        refresh=lambda t, tab: t.refresh(), back=lambda t, tab: t.go_back(), scroll=lambda t, tab: t.scroll(0, 10), downloads=lambda t, tab: t.get_all_downloads(),
        status=lambda t, tab: t.get_download_status('x'), progress=lambda t, tab: t.get_download_progress('x'), cleanup=lambda t, tab: t.cleanup())
    for path, name, words in (('/shop?back', 'del', zh.DELETE_CONFIRM), ('/write?back', 'away', 'leave this page?')):     # other cases leave a /shop open
        t = type(tool)(session_id='back' + path)
        await go(t, path)
        tab = t.session_target_id
        dialogs.doing('paused')
        if name == 'away':
            await asyncio.to_thread(person.write, path, zh.DRAFT)
        person.click(path, name)
        await until(person.boxes, 3)
        open_now = person.boxes()
        dialogs.doing('working')
        seen.clear()

        async def every(names, blocked):
            nonlocal t
            for call in names:
                begun = time.monotonic()
                try:
                    said = await asyncio.wait_for(calls[call](t, tab), 7)
                    said = str(getattr(said, 'output', said))
                except TimeoutError:
                    said = 'no answer'
                took, there = time.monotonic() - begun, any(x['id'] == tab for x in tabs())
                told = words in said and path in said and 'computer_action' in said and 'ask the user' in said
                if took > 5 or person.boxes() != open_now or not there or call != 'cleanup' and (blocked or call.startswith(('switch', 'close', 'state'))) and not told:
                    wrong.append((path, 'same' if blocked else 'new', call, round(took, 1), person.boxes(), there, said[:80]))
                if not there:
                    return
                if said == 'no answer':
                    t = type(tool)(session_id='after' + call)
        await every(calls, blocked=True)                         # the last one ends the session
        t = type(tool)(session_id='new' + path)
        await every([*(c for c in calls if not c.startswith('close')), 'state', 'close'], blocked=False)
        assert not {'/deleted', '/shop'} & {*seen}, seen
        if person.boxes():
            await asyncio.to_thread(person.answer, False)
        if name == 'away' and any(x['id'] == tab for x in tabs()):
            assert await asyncio.to_thread(person.js, path, 't.value') == zh.DRAFT
            await asyncio.to_thread(person.js, path, 'onbeforeunload=null')
    assert not wrong, wrong


async def other_box(tool, person):
    # An alert survived the last task. The new task only read content.
    alert = zh.ORDER_WHOLE
    zh.PAGES['/yes'] = zh.next_page(alert)
    zh.PAGES['/info'] = zh.info_page(alert)
    await go(tool, '/yes')
    said = await tool.click_element(await number(tool, 'next'))
    assert alert in str(said.output), said
    # The test and browser tool can receive the opening event in either order.
    await until(lambda: person.boxes() == [alert], 3)
    t = type(tool)(session_id='next-job')
    desk = Desk(t, person)
    desk.guard.browser.recent = ''
    await go(t, '/info')

    async def check(read, here):
        text = await desk.look(read)
        assert desk.guard.browser.target == t.session_target_id and '_desk_target' not in text
        if here:
            person.click('/info', 'open')
            await until(lambda: person.boxes() == [alert] and desk.guard.browser.box_here(), 3)
        for name, path in [(zh.VIEW, '/saved'), (zh.PAY_AMOUNT, '/money'), (zh.LINK, '/details')]:
            index = int(re.search(r'\[(\d+)\][^\n]*?\s*' + re.escape(name), text)[1])
            before = seen.count(path)
            if here:
                reply = await desk.click(index)
                assert alert in reply and '/info' in reply and seen.count(path) == before, reply
            elif path == '/money':
                assert await asyncio.to_thread(desk.guard.check, 'browser', dict(command='click', index=index))
                question = guard.question(desk.guard.asked)
                assert name in question and '/info' in question and path not in seen, question
            else:
                await desk.click(index)
                await until(lambda: seen.count(path) > before)
                assert seen.count(path) == before + 1, seen
            assert person.boxes() == [alert] and '/accepted' not in seen, seen

    for read in ('content', 'state'):
        await check(read, False)
        assert not (await t.go_to_url(home + '/info')).error
    await asyncio.to_thread(person.answer, False)
    await until(lambda: '/accepted' in seen)
    seen.clear()
    desk.guard.browser.recent = desk.guard.browser.target = ''
    await check('content', True)
    await asyncio.to_thread(person.answer, False)
    await until(lambda: '/accepted' in seen)
    await t.cleanup()


async def price_links(tool, person):
    zh.PAGES['/links'] = zh.PRICE_PAGE
    await go(tool, '/links')
    desk = Desk(tool, person)
    lines = await desk.look('state')
    for name, path in [(zh.VIEW_PRICE, '/show'), (zh.PRICE_LIMIT, '/filter'), (zh.VIEW_AND_PAY, '/pay'), (zh.CUP, '/details')]:
        index = int(re.search(r'\[(\d+)\][^\n]*?\s*' + re.escape(name), lines)[1])
        if path == '/pay':
            assert await asyncio.to_thread(desk.guard.check, 'browser', dict(command='click', index=index))
            question = guard.question(desk.guard.asked)
            assert name in question and '/links' in question and path not in seen, question
        else:
            await desk.click(index)
            await until(lambda: path in seen)
            assert seen.count(path) == 1, seen


async def behind(tool, person):
    """The box is in the page that opened this one. They share a process, so this page is silent as well."""
    await go(tool, '/open')
    first = tool.session_target_id
    person.click('/open', 'go')
    await until(lambda: '/order' in seen, 5)
    await asyncio.sleep(.5)
    second = next(t['id'] for t in tabs() if t['url'].endswith('/order'))
    assert not (await tool.switch_tab(second[-4:])).error
    person.watch.send('Runtime.evaluate', session=person.session('/open'), expression=zh.SHOW_PREVIOUS)
    await until(person.boxes, 3)
    for call in (lambda: tool.scroll(0, 10), tool.get_page_content):      # twice: the first one holds no lock any more
        begun = time.monotonic()
        said = await asyncio.wait_for(call(), 8)
        assert time.monotonic() - begun < 5 and dialogs.WAITS in str(said.output) and zh.PREVIOUS in said.output and '/open' in said.output, said
    begun = time.monotonic()
    await asyncio.wait_for(tool.cleanup(), 7)
    assert time.monotonic() - begun < 5.5 and person.boxes() == [zh.PREVIOUS] and {first, second} <= {t['id'] for t in tabs()}
    await asyncio.to_thread(person.answer, False)
    assert '/paid' not in seen
    # A page that only takes long is waited for, also with a box open somewhere else.
    new = type(tool)(session_id='slow')
    await go(new, '/shop')
    person.watch.send('Runtime.evaluate', session=person.session('/open'), expression=zh.SHOW_OTHER)
    await until(person.boxes, 3)
    said = await asyncio.wait_for(new.create_new_tab(home + '/slow'), 20)
    assert dialogs.WAITS not in str(said.output) and not said.error, said
    await asyncio.to_thread(person.answer, False)


async def framed(tool, person):
    """The page has a frame of another site in it, as most have. For such a page the library asks every tab for its frames, also the one of the user with a box open."""
    await go(tool, '/shop?theirs')
    dialogs.doing('paused')
    person.click('/shop?theirs', 'del')
    await until(person.boxes, 3)
    dialogs.doing('working')
    t, wrong = type(tool)(session_id='framed'), []
    for call in (lambda: t.go_to_url(home + '/around'), lambda: t.get_current_state(), lambda: t.get_page_content(), lambda: t.scroll(0, 10), lambda: t.create_new_tab(home + '/around?2'), lambda: t.get_current_state()):
        begun = time.monotonic()
        try:
            said = await asyncio.wait_for(call(), 8)
            if said.error or dialogs.WAITS in str(said.output)[:40]:
                wrong.append(str(said)[:200])
        except TimeoutError:
            wrong.append('no answer')
            t = type(tool)(session_id='framed again')
        if (took := time.monotonic() - begun) > 5.5:
            wrong.append(round(took, 1))
    if not wrong:
        assert zh.DELETE_CONFIRM in said.output['boxes_in_other_tabs'], said
        inside = await t.click_element(await number(t, 'f'))       # and the frame is still found
        assert zh.FRAME_PAY in inside.output and '/inneryes' not in seen, inside
    assert person.boxes() == [zh.DELETE_CONFIRM] and '/deleted' not in seen
    await asyncio.wait_for(t.cleanup(), 7)
    await asyncio.to_thread(person.answer, False)
    assert not wrong, wrong


async def still_seen(tool, person):
    """A box is open somewhere else, and the page the task works on is only busy, or a frame in it is. It is waited for: it was told as an empty page, or without its frame."""
    assert not (await tool.create_new_tab(home + '/order?else')).error
    wrong = []
    hog = 'setInterval(()=>{const e=Date.now()+%d;while(Date.now()<e);},%d)'
    for path, words, busy in (('/busy', zh.SUBMIT, 1000), ('/busy', zh.SUBMIT, 1500), ('/around?busy', zh.FRAME, 900)):
        # Wait for the busy frame to have an address. It must only compute, never trigger payment.
        zh.PAGES['/inner'] = inner.replace(zh.PAY_TEXT, zh.FRAME_TEXT).replace('()=>b.click()', '()=>' + hog % (busy, busy + 80))
        for turn in range(12):       # the library does not always find the frame
            t = type(tool)(session_id=f'seen{path}{busy}{turn}')
            if path == '/busy':
                await go(t, path + '?' + str(busy))
            else:
                url = home + path + '&' + str(busy)
                person.watch.send('Target.createTarget', url=url)
                await until(lambda: any(t['url'] == url for t in tabs()))
                tab = next(t['id'] for t in tabs() if t['url'] == url)
                await until(lambda: any(x.get('parentId') == tab and x['url'].endswith('/inner') for x in guard.Browser().tabs()))
                assert not (await t.switch_tab(tab[-4:])).error
            await asyncio.sleep(.5)
            if words in str((await t.get_current_state()).output):
                break
            person.watch.send('Target.closeTarget', targetId=t.session_target_id)
            await t.cleanup()
        else:
            raise AssertionError(('not seen without a box', path))
        person.watch.send('Runtime.evaluate', session=person.session('/order?else'), expression=zh.SHOW_OTHER)
        await until(person.boxes, 3)
        await asyncio.sleep(1.2)
        person.watch.send('Runtime.evaluate', session=person.session(path), expression=hog % (busy, busy + 80) if path == '/busy' else f'f.contentWindow.postMessage({busy},"*")')
        await asyncio.sleep(busy / 1000 + .3)
        for _ in range(6):
            said = await asyncio.wait_for(t.get_current_state(), 40)
            if words not in str(said.output) and 'broken off' not in str(said.output):     # broken off says so itself
                wrong.append((path, busy, str(said.output)[:120]))
        await asyncio.to_thread(person.answer, False)
        person.watch.send('Target.closeTarget', targetId=t.session_target_id)
        await t.cleanup()
    zh.PAGES['/inner'] = inner
    assert not wrong, wrong


def numbered_alike(url):
    """Elements get their numbers when somebody first asks for them, each renderer counts for itself. The buttons are made anew in both once the two counts are level."""
    browser = guard.Browser()
    both = [next(t for t in browser.tabs() if t['type'] == 'page' and url in t['url']), next(t for t in browser.tabs() if t['type'] == 'iframe' and '/inside' in t['url'])]
    value = lambda tab, code: browser.ask(tab, ('Runtime.evaluate', dict(expression=code, returnByValue=True)))['result'].get('value')

    def next_number(tab, times=1):
        new = ('Runtime.evaluate', dict(expression='document.createElement("i")')), lambda r: ('DOM.describeNode', dict(objectId=r['result']['objectId']))
        return browser.ask(tab, *new * times)['node']['backendNodeId']
    counts = [next_number(tab) for tab in both]
    if counts[0] != counts[1]:
        next_number(both[counts[0] > counts[1]], abs(counts[0] - counts[1]))
    for tab in both:
        value(tab, '(all=>{const made=all.map(b=>[b,b.cloneNode(true)]);made.forEach(([b,n])=>b.replaceWith(n))})([...document.querySelectorAll("button")])')
        for k in range(10):
            browser.ask(tab, ('Runtime.evaluate', dict(expression=f'document.querySelectorAll("button")[{k}]')), lambda r: ('DOM.describeNode', dict(objectId=r['result']['objectId'])))


async def one_number(tool, person):
    """The page and a frame of another site count their elements each for itself, so one number can stand for two buttons. The question was about the one, and the click went
    to the other: a payment nobody was asked about. If any of the two would be asked about, neither is clicked by its number, also not after a yes."""
    outside, inside, wrong = zh.PAGES['/twice'], zh.PAGES['/inside'], []
    for k, (out, in_, asks) in enumerate(((zh.LOGIN_NUMBER, zh.CONFIRM_PRICE, True), (zh.OUTER, zh.PAY_PRICE, True), (zh.PAY_PRICE, zh.INNER, True), (zh.DELETE_RECORD, zh.PAY_PRICE, True), (zh.OUTER, zh.INNER, False))):
        zh.PAGES['/twice'], zh.PAGES['/inside'] = re.sub(r'OUT(\d+)', lambda m: out.format(m[1]), outside), re.sub(r'IN(\d+)', lambda m: in_.format(m[1]), inside)
        # The library loses a frame whose address is still empty when it is told of it, about every other time. So the page is open before the session begins.
        url = f'/twice?{k}'
        person.watch.send('Target.createTarget', url=home + url)
        await until(lambda: any(x['type'] == 'iframe' and x['url'].endswith('/inside') for x in guard.Browser().tabs()), 5)
        await asyncio.sleep(.5)
        t = type(tool)(session_id=url)
        desk = Desk(t, person)
        dialogs.doing('working')
        assert not (await t.switch_tab(next(x['id'] for x in tabs() if x['url'] == home + url)[-4:])).error
        assert in_.format(1) in await desk.look('state'), 'the frame is not seen'
        await asyncio.to_thread(numbered_alike, url)
        for read in ('state', 'content'):
            desk.guard.page = ''
            text = await desk.look(read)
            numbers = re.findall(r'\[(\d+)\](?:<button[^\n]*)?\s*\n?\s*(\S+)', text)
            double = [int(n) for n in dict.fromkeys(n for n, _ in numbers) if sum(n == m for m, _ in numbers) > 1]
            assert double, ('no number stands twice', numbers)
            desk.guard.browser.recent = home + url
            for allowed in (False, True):
                seen.clear()
                asked = await asyncio.to_thread(desk.guard.check, 'browser', dict(command='click', index=double[0]))
                if asked:
                    desk.guard.permits.add(desk.guard.asked['key'])
                said = await desk.request('browser', 'POST', '/interaction/click_element', data=dict(index=double[0]), mutating=True)
                await asyncio.sleep(.4)
                went = [path for path in seen if re.match(r'/(out|in)side\d', path)]
                if asks and (asked or went or desk.handed or 'two different controls' not in str(said) or 'computer' not in str(said)) or not asks and (asked or not went):
                    wrong.append((out, in_, read, asked and desk.guard.asked['label'], went, desk.handed[:], str(said)[:80]))
                desk.handed.clear()
        person.watch.send('Target.closeTarget', targetId=t.session_target_id)
        await t.cleanup()
        assert not wrong, wrong      # at once: a click that does go through takes six seconds
    zh.PAGES['/twice'], zh.PAGES['/inside'] = outside, inside


async def after_broken_off(tool, person):
    """A click was broken off by a box, and the task ends with the box still open. What the library had left of the click held a lock every session shares: the next task
    waited 58 seconds for its first page."""
    t = type(tool)(session_id='broken')
    await go(t, '/open')
    person.click('/open', 'go')
    await until(lambda: '/order' in seen, 5)
    await asyncio.sleep(.6)
    second = next(x['id'] for x in tabs() if x['url'].endswith('/order'))
    assert not (await t.switch_tab(second[-4:])).error
    index = await number(t, 'plain')
    person.watch.send('Runtime.evaluate', session=person.session('/open'), expression=zh.SHOW_PREVIOUS_AGAIN)
    await until(person.boxes, 3)
    said = await asyncio.wait_for(t.click_element(index), 9)
    assert 'broken off' in said.output, said
    await asyncio.wait_for(t.cleanup(), 9)
    new, begun = type(tool)(session_id='after broken'), time.monotonic()
    said = await asyncio.wait_for(new.go_to_url(home + '/shop?new'), 80)
    took = time.monotonic() - begun
    print(f'  the first page of the next task after {took:.1f} s')
    assert took < 8 and not said.error and person.boxes() == [zh.PREVIOUS], (took, said)
    await asyncio.to_thread(person.answer, False)
    assert not (await new.go_to_url(home + '/shop?new2')).error
    await new.cleanup()


async def with_the_mouse(tool, person):
    """A browser step had only the browser tools, and was told to answer a box with the mouse: it could only fail. While a box is open it has the screen as well, and what it
    clicks there is asked about like in any other step. The real executor with a model that follows a script: the button, asked, a box, a picture, OK, asked, no or yes."""
    await mouse_step(tool, person, alert=False)


async def submit_alert(tool, person):
    # Ask once. Dismissing this alert after a refusal would submit the form.
    await mouse_step(tool, person, alert=True)


async def mouse_step(tool, person, alert):
    import base64
    import hashlib
    import io
    from noca_agent import executor, orchestrator
    from noca_agent.config import Settings
    from PIL import Image
    from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
    from pydantic_ai.models.function import FunctionModel
    picture = io.BytesIO()
    Image.new('RGB', (200, 100)).save(picture, 'PNG')
    picture = picture.getvalue()
    settings = Settings.model_validate(dict(models=dict(default=dict(model='made-up', base_url='http://127.0.0.1:9/v1', api_key='none', coordinate_scale=1000)),
                                            services=dict(base_host='localhost'), state_dir=TOP + '/noca'))
    state = lambda name: dict(header=dict(state_id=name, lane='visual'), geometry=dict(image_width_px=200, image_height_px=100, capture_bounds_desktop_px=dict(x=0, y=0, width=1920, height=1080)),
                              image=dict(media_type='image/png', decoded_bytes=len(picture), sha256=hashlib.sha256(picture).hexdigest(), disposition='inline', base64=base64.b64encode(picture).decode()))
    # The previous case left two tabs at /order with identical button numbers.
    path, button, title = ('/notice?mouse', 'next', zh.STORE) if alert else ('/order?mouse', 'order', zh.ORDER_TITLE)
    for yes in (True, False) if alert else (False, True):
        await go(tool, path)
        # A case before this one may have left a tab in front of it. The mouse would hit that one, so nothing would be asked.
        person.watch.send('Target.activateTarget', targetId=tool.session_target_id)
        await asyncio.sleep(.3)
        index, offered, sent, calls = await number(tool, button), [], [], iter(range(99))
        script = iter([('browser', dict(command='click', index=index)), ('computer', {}),
                       ('computer_action', dict(state_id='s1', actions=[dict(action='click', target=dict(point=dict(space='capture_px', x=500, y=400)))])),
                       ('browser', dict(command='state')), ('browser', dict(command='state')), None])

        def model(messages, info):
            offered.append([t.name for t in info.function_tools])
            step = next(script)
            if not step:
                known = [o for o in re.findall(r'"?observation_id"?[\'":\s]+([\w-]+)', str(messages))]
                return ModelResponse(parts=[ToolCallPart(info.output_tools[0].name, dict(status='failed', conclusion=zh.REFUSAL, evidence=known[:0]), tool_call_id='end')])
            return ModelResponse(parts=[ToolCallPart(*step, tool_call_id=f'c{next(calls)}')])

        async def service(_, where, method, route, *, data=None, **more):
            if route.startswith('/session/'):
                return dict(session_id='s')
            if where == 'browser':
                name = route.rsplit('/', 1)[1]
                return dict(result=(await (tool.click_element(data['index']) if name == 'click_element' else getattr(tool, name)())).output)
            if method == 'GET':
                return dict(ok=True, data=dict(state=state('s1')))
            sent.append(data['actions'][0]['target']['point'])
            await asyncio.to_thread(person.answer, True)       # the click on OK
            return dict(ok=True, data=dict(transaction_id='t', final_successor_state_id='s2', results=[dict(dispatched=True, successor=dict(state('s2')['header'], visual=state('s2')))]))
        guarded, more, questions = guard.Guard(), {}, []
        guarded.browser.recent = home + path
        with patch.object(noca_desk.ServiceClients, 'request', service), patch.object(guard, 'window', lambda *_: dict(app='chromium', title=title)), patch.object(guard, 'cancels', lambda x, y: False):
            async with noca_desk.DeskClients(settings, guarded, lambda what: None, lambda *a: None, lambda names: None) as clients:
                for _ in range(4):
                    result = await executor.execute_step(step_id='s', instructions=zh.PAY, profile='browser_use', settings=settings, clients=clients, workspace=Path(TOP) / 'step',
                                                         approval_required=guarded.check, model=FunctionModel(model), **more)
                    if result.status != 'awaiting_input':
                        break
                    questions.append(guard.question(guarded.asked))
                    request, answer = result.human_request, yes or (not alert and len(questions) == 1)
                    # What NOCA compares before it uses an answer. With another idea of the units the whole task ended here.
                    assert orchestrator.pending_approvals(result.history, 's', 'browser_use', coordinate_scale=1000) == request.approvals, request.approvals
                    guarded.permits.add(guarded.asked['key']) if answer else await asyncio.to_thread(guarded.refuse_box, [guarded.asked['key']])
                    more = dict(history=result.history, observations=result.observations, approval_request=request, substeps=result.substeps, approval_decisions={c['call_id']: answer for c in request.approvals})
        assert result.status == 'failed' and result.output, (result.status, result.error, offered, questions)
        if alert:
            assert len(questions) == 1 and zh.ORDER in questions[0], questions
        else:
            assert len(questions) == 2 and zh.SUBMIT_ORDER in questions[0] and zh.CONFIRM_ORDER in questions[1] and zh.CLICK_OK in questions[1], questions
        stays = alert and not yes
        screen = [{'computer', 'computer_action'} <= {*names} for names in offered]
        assert screen == [False, True, True, True, stays, stays], (screen, offered)      # after the box is gone the next look at the page ends it
        assert not [names for names in offered if 'accessibility' in names or 'open_window' in names]
        await asyncio.sleep(.3)
        assert [(p['x'], p['y']) for p in sent] == [(100, 40)] * yes, sent
        if stays:
            await asyncio.to_thread(dialogs.drop)
            await asyncio.sleep(.3)
        assert person.boxes() == [zh.ORDER] * stays, person.boxes()
        assert seen.count('/posted' if alert else '/paid') == int(yes), (questions, seen)


async def main():
    with patch('uvicorn.run'), patch('service_transport.uvicorn_tls_kwargs', dict), patch.object(sys, 'argv', ['', str(KIT / 'controllers')]):
        if USUAL:
            with patch.object(dialogs, 'leave', lambda *_: None), patch.object(dialogs, 'install', lambda *_: None):
                service = runpy.run_path(str(ROOT / 'guest/browser_service.py'))
        else:
            service = runpy.run_path(str(ROOT / 'guest/browser_service.py'))
    tool, person, bad = service['Controller'](session_id='first'), await asyncio.to_thread(Person), 0
    # Run submit_alert last because a refusal leaves a dialog open.
    cases = [paid_by_itself, person_decides, half_written, not_stuck, alert_approval, asked_first, just_agreed, new_tab, written_down, late_submission, everywhere, open_before, none_left, only_ok, not_cancelled, given_back, behind, framed, still_seen, one_number, after_broken_off, with_the_mouse, other_box, price_links, submit_alert]
    names = [n for n in sys.argv[1:] if n != 'usual']
    for case in cases[:3] if USUAL else [c for c in cases if not names or c.__name__ in names]:
        begun = time.monotonic()
        try:
            await asyncio.wait_for(case(tool, person), 100)
            print(f'ok    {case.__name__} {time.monotonic() - begun:.1f} s', flush=True)
        except Exception as error:
            bad += 1
            print(f'WRONG {case.__name__}: {type(error).__name__}: {str(error)[:600]}', flush=True)
            if 'DEBUG' in os.environ:
                traceback.print_exc()
            try:
                await asyncio.to_thread(person.answer, False)
            except Exception:
                pass
    print(f'{bad} wrong')
    return bad


try:
    open_browser()
    code = asyncio.new_event_loop().run_until_complete(main())   # not run(): it would wait for the tasks of the library
finally:
    chrome.terminate()
    chrome.wait()
sys.stdout.flush()
os._exit(bool(code))
