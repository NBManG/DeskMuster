"""The boxes a web page opens by itself: alert, confirm, prompt, and “leave this page?”. The browser library answered every one of them with OK, whoever had
clicked: a payment nobody was asked about, a draft gone that the user wanted to keep.

Watch listens to the browser itself and knows every box that is open, in every tab, frame and small window. It runs twice:
- in browser_service.py, which also answers, and only this: a box that a browser tool brought up while the daemon says the task is at work. Those get Cancel
  (an alert has only OK, so only a recognized notice is dismissed) and the tool says what the box asked. All others are left for whoever is at the screen, see install(). So is what comes up while a step
  runs that the user has just said yes to: a Cancel there would mean asking for the same step twice.
- in guard.py, which reads: a click or an Enter while a box is in front is a question to the user, see Guard.judge_box. What came up while the task was at work is
  known as its own, and gets Cancel when the user says no or the task ends, see drop(): with the box left open, one Enter of the person would press OK.
A new tab is held for the moment it takes to ask for its boxes. Whoever asks later is not told of a box that is open already; then the tab only does not answer,
and it counts as one with a box nobody could read. Checked by tests/popup_test.py."""
import recognition_zh as recognition
from recognition_zh import DONE
import text_zh as zh
import asyncio
from contextlib import contextmanager
from contextvars import ContextVar
import functools
import json
import os
from pathlib import Path
import re
import sys
import threading
import time
import urllib.request

DOING = Path(os.environ.get('XDG_RUNTIME_DIR', '/tmp')) / 'noca/doing'   # the state of the task, written by daemon.py
AGREED = DOING.with_name('agreed')     # there while a step runs that the user has just allowed. A file of its own: nothing has to be put back over a new state
SILENT = 1      # seconds until a tab that does not answer counts as one with a box
MOST = 5        # boxes one call cancels. A page that asks again and again is left as it is
NAMES = dict(alert='alert', confirm='confirm', prompt='prompt', beforeunload='leave this page?', unknown='could not be read')
OPENED = 'The web page opened a box'     # noca_desk.py looks for these, see handed()
CANCELLED = 'NOT CONFIRMED'
WAITS = 'A BOX IS OPEN'
ON_SCREEN = 'You have the tools computer and computer_action for this now, also in a browser step.'     # noca_desk.py sees to it, see tools()
NOTHING = 'This call was not carried out.'
UNCERTAIN = zh.UNCERTAIN
_submissions = json.loads(Path(__file__).with_name('submissions.json').read_text(encoding='utf-8'))
UNCERTAIN_EN = _submissions['uncertain']
INTERRUPTED_EN = _submissions['interrupted']
INTERRUPTED = zh.INTERRUPTED
AFTER_SUBMIT = 3   # seconds after a tool returns: a server reply can bring up a box well after the click
SCREEN = (ON_SCREEN + ' Take a screenshot with computer and click a button of the box with computer_action, or press Escape for Cancel. Whether it may be confirmed is checked then; '
          'if it is not what the task asks for, choose Cancel. If you did not bring the box up, the user may have: ask the user what to choose, unless the task says it.')


def doing(state):
    """The daemon says what the task does now."""
    DOING.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    DOING.write_text(state)
    if state != 'working':
        AGREED.unlink(missing_ok=True)   # in case the daemon ended in the middle of such a step


@contextmanager
def agreed(yes):
    if yes:
        AGREED.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        AGREED.touch()
    try:
        yield
    finally:
        if yes:
            AGREED.unlink(missing_ok=True)


def at_work():
    try:
        return DOING.read_text() == 'working'
    except OSError:
        return False


def working():
    """May a box be answered with Cancel?"""
    return at_work() and not AGREED.exists()


def told(box):
    return f"[{NAMES.get(box['type'], box['type'])}] " + json.dumps(box['message'][:500], ensure_ascii=False)


def done(words):
    # told() cuts at 500 characters. The rest might change the meaning.
    return len(words) < 500 and DONE.fullmatch(words.strip().rstrip('。.！!'))


def notice(words):
    # Only dismiss a known message in full. A greeting gives no evidence of submission.
    return bool(done(words) or re.fullmatch(recognition.WELCOME, words.strip().rstrip('。.！!'), re.I))


def handed(what, said, english=False):
    """What to write down as handed in, after a call that answered this. A page can send first and ask afterwards, so with a box it may be done, whatever was
    answered. Only “leave this page?” comes before anything is sent. A mere “Saved” with nothing to choose changes nothing: that is written down like a page without a box.
    One that says anything else, that it failed for example, is gone from the page afterwards, so nobody could see it any more: then it stays open."""
    if NOTHING in said:
        return ''
    if not (OPENED in said or WAITS in said):
        return what
    boxes = re.findall(r'\[(' + '|'.join(map(re.escape, NAMES.values())) + r')\] ("(?:[^"\\]|\\.)*")', said)
    kinds = [kind for kind, _ in boxes]
    try:
        if boxes and all(kind == NAMES['alert'] and done(json.loads(text)) for kind, text in boxes):
            return what
    except json.JSONDecodeError:
        pass   # unreadable, so still uncertain
    return '' if kinds and {*kinds} == {NAMES['beforeunload']} else what + (UNCERTAIN_EN if english else UNCERTAIN)


def casts_doubt(box):
    return box['type'] != 'beforeunload' and not (box['type'] == 'alert' and done(box['message']))


def on_screen(what, boxes, english=False):
    """A screen action leaves even “leave this page?” open. Keep the original submission as pressing Leave later records none."""
    return what + (UNCERTAIN_EN if english else UNCERTAIN) if any(map(casts_doubt, boxes)) else what


def where(box):
    return json.dumps((box.get('url') or box.get('tab', {}).get('url', ''))[:200], ensure_ascii=False)


def waits(boxes, begun=False, stuck=False):
    advice = (ON_SCREEN + ' An alert has no Cancel. Even Escape can confirm it. Use computer_action to click OK only if needed. '
              'If refused, leave it open.' if any(b['type'] == 'alert' for b in boxes) else SCREEN)
    return (f"{WAITS} on this web page and waits for an answer: {'; '.join(told(box) + ' at ' + where(box) for box in boxes)}. "
            + ('This call was broken off because of it, look how far it got. ' if stuck else 'This call began before it opened, look how far it got. ' if begun else NOTHING + ' ')
            + 'Until the box is closed the browser tool can do nothing on this page. ' + advice)


class Watch:
    def __init__(self, cdp, opened=None):
        """opened(box): called at once for every new box. True presses OK, False Cancel, None leaves it."""
        self.cdp, self.opened = cdp.rstrip('/'), opened or (lambda box: None)
        self.ready, self.lock = threading.Event(), threading.Lock()
        self.forget()

    def forget(self):
        self.count, self.then, self.tabs, self.boxes, self.asked = 0, {}, {}, {}, {}   # tabs: session -> what the browser says of the tab
        self.disconnected = time.monotonic()
        self.last_doubt = 0

    def start(self):
        threading.Thread(target=self.run, daemon=True).start()
        return self

    def run(self):
        while True:
            try:
                self.listen()
            except Exception as error:   # the browser is not open, or was closed
                if not isinstance(error, OSError) and type(error).__module__.split('.')[0] != 'websockets':
                    print(f'dialogs: {type(error).__name__}: {error}', file=sys.stderr, flush=True)
            self.ready.clear()
            self.forget()
            time.sleep(1)

    def listen(self):
        from websockets.sync.client import connect
        with urllib.request.urlopen(self.cdp + '/json/version', timeout=3) as answer:
            address = json.load(answer)['webSocketDebuggerUrl']
        with connect(address, max_size=None, open_timeout=5, compression=None) as self.socket:
            self.send('Target.setAutoAttach', lambda r: self.send('Target.getTargets', self.frames), autoAttach=True, waitForDebuggerOnStart=True, flatten=True,
                      filter=[dict(type='page'), dict(exclude=True)])
            asked = time.monotonic()
            while True:
                try:
                    self.said(json.loads(self.socket.recv(timeout=.3)))
                except TimeoutError:
                    pass
                if self.asked and time.monotonic() > asked + .3:   # a question is lost when the tab goes to another site just then. With a box open none is answered
                    asked = time.monotonic()
                    for session, (_, since) in [*self.asked.items()]:
                        if asked < since + 60:
                            self.send('Runtime.evaluate', lambda _, session=session: self.asked.pop(session, None), session, expression='1')

    def send(self, method, then=None, session=None, **params):
        with self.lock:
            self.count += 1
            number, self.then[self.count] = self.count, then
        self.socket.send(json.dumps(dict(id=number, method=method, params=params, **(dict(sessionId=session) if session else {}))))

    def ask(self, method, **params):
        """From another thread: the answer, or {} if there is none in time."""
        done, found = threading.Event(), []
        self.send(method, lambda r: (found.append(r), done.set()), **params)
        done.wait(2)
        return found[0] if found else {}

    def frames(self, result):
        """Frames of other sites run by themselves: while one of them has a box open, the page around it still answers. Asked once, for boxes from before."""
        rows = result.get('targetInfos', [])
        around = {t['targetId']: t.get('parentFrameId') for t in rows if t['type'] == 'iframe'}
        pages = {t['targetId'] for t in rows if t['type'] == 'page'}
        for frame in around:
            page = frame
            for _ in range(20):
                page = around.get(page, page)
            for tab in [page] if page in pages else pages:   # inside a frame that cannot be followed: any of them

                def attached(r, tab=tab, frame=frame):
                    if session := r.get('sessionId'):
                        self.asked[session] = tab, time.monotonic()
                        self.send('Runtime.evaluate', lambda _: (self.asked.pop(session, None), self.send('Target.detachFromTarget', sessionId=session)), session, expression='1')
                self.send('Target.attachToTarget', attached, targetId=frame, flatten=True)
        self.ready.set()

    def said(self, message):
        if 'id' in message:
            if then := self.then.pop(message['id'], None):
                then(message.get('result', {}))
            return
        method, params, session = message.get('method'), message.get('params', {}), message.get('sessionId')
        if method == 'Target.attachedToTarget' and params['targetInfo']['type'] == 'page':
            session, tab = params['sessionId'], params['targetInfo']
            self.tabs[session] = dict(tab, since=time.monotonic())
            self.asked[session] = tab['targetId'], time.monotonic()
            self.send('Page.enable', lambda _: self.asked.pop(session, None), session)
            if params['waitingForDebugger']:
                self.send('Runtime.runIfWaitingForDebugger', session=session)
        elif method == 'Target.detachedFromTarget':
            self.tabs.pop(params['sessionId'], None)
            self.asked.pop(params['sessionId'], None)
            self.boxes.pop(params['sessionId'], None)
        elif method == 'Page.javascriptDialogOpening' and session in self.tabs:
            box = dict(type=params['type'], message=params['message'], url=params['url'], tab=self.tabs[session], own=at_work())
            if casts_doubt(box):
                self.last_doubt = time.monotonic()  # keep the fact even after a close, tab change or another alert
            self.boxes[session] = box   # first: a call that is told to stop looks here what it says
            if (answer := self.opened(box)) is not None:
                self.boxes.pop(session, None)
                self.send('Page.handleJavaScriptDialog', session=session, accept=answer)
        elif method == 'Page.javascriptDialogClosed':
            self.boxes.pop(session, None)

    def cancel(self, which):
        """The user has said no to it."""
        for session, box in [*self.boxes.items()]:
            if box.get('own') and box['type'] != 'alert' and which(box):   # Dismissing the alert lets the page continue.
                self.send('Page.handleJavaScriptDialog', session=session, accept=False)

    def silent(self, which):
        """Does one of these tabs not answer? One without a box can be held up as well: a page and the one it opened share a process."""
        for session, tab in [*self.tabs.items()]:
            if which(tab):
                done = threading.Event()
                try:
                    self.send('Runtime.evaluate', lambda _: done.set(), session, expression='1')
                except Exception:   # the browser is gone, so no box is in the way
                    return False
                if not done.wait(SILENT):
                    return True
        return False

    def open(self):
        """tab -> the box that waits there."""
        late = time.monotonic() - SILENT
        known = {tab['targetId']: tab for tab in [*self.tabs.values()]}
        found = {tab: dict(type='unknown', message='', url='', tab=known.get(tab, dict(targetId=tab))) for tab, since in [*self.asked.values()] if since < late}
        return found | {box['tab']['targetId']: box for box in [*self.boxes.values()]}


WATCHES = {}


def watching(cdp):
    """The one that only reads, one for each browser."""
    if cdp not in WATCHES:
        WATCHES[cdp] = Watch(cdp).start()
    return WATCHES[cdp]


def drop():
    """Cancel in every box that came up while the task was at work. An alert has no Cancel: closing it is OK, and the page goes on, to a payment for one. It stays. Those of the person stay, and so does one from before this program began: nobody knows whose it is."""
    for watch in [*WATCHES.values()]:
        try:
            watch.cancel(lambda _: True)
        except Exception as error:   # the browser is gone, and the box with it
            print(f'dialogs: {type(error).__name__}: {error}', file=sys.stderr, flush=True)


def keep():
    """The user does not want Cancel either, it would throw a draft away for one. What is open now is theirs from here on, also when the task ends."""
    for watch in [*WATCHES.values()]:
        for box in [*watch.boxes.values()]:
            box['own'] = False


# ---- the browser tools ---------------------------------------------------------------------------
ACT = 'click_element', 'input_text', 'paste_text', 'select_dropdown_option', 'scroll', 'scroll_to_text', 'go_to_url', 'go_back', 'refresh', 'create_new_tab', 'switch_tab', 'close_tab'
READ = 'get_dropdown_options', 'copy_element_text', 'get_clipboard', 'clear_clipboard', 'get_page_content', 'screenshot', 'get_current_state', \
    'get_download_status', 'get_all_downloads', 'get_download_progress'
PATIENCE = 3    # seconds a call may take before it is looked at whether a box somewhere else holds it up
RUNNING = {}    # task -> controller, for let_go()
BROKEN = []     # the library's browsers in which a call was broken off


class Call:
    """One call of a browser tool, while it runs."""
    def __init__(self, controller, name, tab):
        self.controller, self.acts, self.named, self.begun = controller, name in ACT, tab, time.monotonic()
        self.answered, self.left = [], asyncio.Event()
        self.loop = asyncio.get_running_loop()

    def owns(self, tab):
        """The tab it works in, and what it opened. Another tab that asks something by itself is not its business."""
        browser = self.controller.browser
        own = {self.controller.session_target_id, browser and browser.agent_focus_target_id} - {None}
        # The model gives the last four letters of a tab, and NOCA takes any part of the number.
        return bool(self.named) and self.named in tab['targetId'] or tab['targetId'] in own or tab.get('openerId') in own or tab.get('since', 0) > self.begun


def let_go(controller):
    """The session ends. What still waits behind a box holds locks that the next session needs too. The library's part of it, if a call was broken off there: see part()."""
    broken = False
    for task, whose in [*RUNNING.items()]:
        if whose is controller:
            broken = task.cancel() or broken
    browser = controller.browser
    return browser if browser is not None and (broken or any(b is browser for b in BROKEN)) else None


async def part(browser):
    """What a call broken off has left in the library holds a lock that every session shares, for up to a minute: the next task waited 58 seconds for its first page. So its
    events are stopped. Its connection as well: left open like that it kept the next session from opening a tab."""
    BROKEN[:] = [b for b in BROKEN if b is not browser]
    try:
        await browser.event_bus.stop(timeout=0)
        await asyncio.wait_for(browser.reset(), 2)
    except Exception as error:   # the browser is gone, or does not answer
        print(f'dialogs: {type(error).__name__}: {error}', file=sys.stderr, flush=True)


def install(Controller, result):
    """Around every browser tool. result: what a tool answers with."""
    calls = set()

    def opened(box):
        for call in [*calls]:
            if call.owns(box['tab']):
                alert = box['type'] == 'alert'
                if box.get('own') and call.acts and working() and len(call.answered) < MOST and (not alert or notice(box['message'])):
                    call.answered.append(box)
                    return alert
                call.loop.call_soon_threadsafe(call.left.set)
        return None

    watch = Watch(os.environ['BROWSER_CDP_URL'], opened).start()

    def around(name, usual):
        @functools.wraps(usual)
        async def tool(self, *args, **more):
            call = Call(self, name, next(iter(args), more.get('target_id')) if name in ('switch_tab', 'close_tab') else None)
            here = lambda: [box for box in watch.open().values() if call.owns(box['tab'])]
            if boxes := here():
                return result(output=waits(boxes))
            calls.add(call)
            running, left = asyncio.create_task(usual(self, *args, **more)), asyncio.create_task(call.left.wait())
            RUNNING[running] = self
            running.add_done_callback(lambda task: RUNNING.pop(task, None))
            held_up = []
            try:
                while not held_up:
                    done, _ = await asyncio.wait([running, left], timeout=PATIENCE, return_when=asyncio.FIRST_COMPLETED)
                    if done:
                        break
                    boxes = [*watch.open().values()]
                    # A page that only takes long still answers.
                    if boxes and await asyncio.to_thread(watch.silent, call.owns) and not (running.done() or left.done()):
                        held_up = boxes
            finally:
                calls.discard(call)
                left.cancel()
            said = ''
            if call.answered:
                said = f"{OPENED} during this call: {'; '.join(map(told, call.answered))}. "
                if any(b['type'] == 'alert' for b in call.answered):
                    said += 'The notice with only an OK button was closed. '
                if any(b['type'] != 'alert' for b in call.answered):
                    said += (f'{CANCELLED}: the question was answered with Cancel, so what it asks about has not been done. But the page may have sent something before it asked: look at the page first. Only if what the task needs is not done yet, do the same step on the screen: take a screenshot with computer and click there with '
                             'computer_action. ' + ON_SCREEN + ' Then the box stays open, and you can choose its button.')
            if held_up:
                running.cancel()
                await asyncio.wait([running], timeout=.2)
                if self.browser is not None:
                    BROKEN.append(self.browser)
                    if not self.session_target_id:     # broken off while it was still connecting
                        browser, self.browser = self.browser, None
                        await part(browser)
                return result(output=f'{said} {waits(held_up, stuck=True)}'.strip())
            if not running.done():   # it goes on when the box is gone; nobody waits for it
                running.add_done_callback(lambda task: task.cancelled() or task.exception())
                return result(output=f'{said} {waits(here(), begun=True)}'.strip())
            answer = running.result()
            # The content response lacks a target ID and state can omit it. Pass the tab ID only to approval.
            if self.browser and not answer.error:
                if name == 'get_page_content' and isinstance(answer.output, str):
                    return result(output=dict(content=answer.output, _desk_target=self.browser.agent_focus_target_id))
                if name == 'get_current_state' and isinstance(answer.output, dict):
                    answer.output['_desk_target'] = self.browser.agent_focus_target_id
            if name == 'get_current_state' and isinstance(answer.output, dict) and (boxes := [*watch.open().values()]):   # the list of tabs does not show it
                answer.output['boxes_in_other_tabs'] = waits(boxes).replace(' ' + NOTHING, '').replace('on this web page', 'in another tab').replace('on this page', 'in that tab')
            if not said:
                return answer
            if isinstance(answer.output, dict) and not answer.error:
                return result(output=dict(answer.output, box=said))
            return result(output=f'{answer.error or answer.output}\n{said}')   # an error here is what Cancel made of it
        return tool

    for name in ACT + READ:
        setattr(Controller, name, around(name, getattr(Controller, name)))
    return watch


def pass_by(Client, watch):
    """For a page with a frame of another site in it the library asks every tab for its frames, also one of the user with a box open, and waited there until it gave up
    after half a minute. It goes on without a tab that gives an error, so while a box is open another tab that says nothing for half a second counts as that. Only in
    that walk, and never the page the task works on: without its answer a page that is only busy was told as an empty one. A frame can belong to it, so it gets longer."""
    from browser_use.browser.session import BrowserSession
    send, walk, walking, quiet = Client.send_raw, BrowserSession.get_all_frames, ContextVar('walking', default=None), {}

    async def get_all_frames(self):
        before = walking.set(self)
        try:
            return await walk(self)
        finally:
            walking.reset(before)

    async def send_raw(self, method, params=None, session_id=None):
        browser = walking.get() if method == 'Page.getFrameTree' else None
        tab = browser and browser.session_manager.get_session(session_id)
        if not tab or tab.target_id == browser.agent_focus_target_id or not watch.open():
            return await send(self, method, params, session_id)
        if time.monotonic() < quiet.get(session_id, 0):
            raise RuntimeError('this tab does not answer, a box is open')
        target = browser.session_manager.get_target(tab.target_id)
        try:
            return await asyncio.wait_for(send(self, method, params, session_id), 3 if target and target.target_type == 'iframe' else .5)
        except TimeoutError:
            quiet[session_id] = time.monotonic() + 5     # it is asked again for every frame of the page
            raise
    Client.send_raw, BrowserSession.get_all_frames = send_raw, get_all_frames


def leave(watchdog):
    """The library's own part: it only asks to be told of boxes now, which other parts of it rely on, and answers none."""
    async def on_TabCreatedEvent(self, event):
        try:
            session = await self.browser_session.get_or_create_cdp_session(event.target_id, focus=False)
            await asyncio.wait_for(session.cdp_client.send.Page.enable(session_id=session.session_id), 1)
        except Exception as error:   # gone already, or it has a box open
            self.logger.debug(f'{type(error).__name__}: {error}')
    assert hasattr(watchdog, 'on_TabCreatedEvent')
    watchdog.on_TabCreatedEvent = on_TabCreatedEvent
