"""NOCA's browser controller, listening on loopback instead of every interface, with one addition: text for a table cell or
a label that holds exactly one field goes into that field. The list of elements numbers cell and field next to each other;
typed into the cell, a date ended up half filled in while the answer said it had worked. NOCA's own files stay as they are.
And text of several lines goes into a box as it is. NOCA presses Enter for every line break, which sends a half-written message.
And a long line is put in as one piece after its first letters: letter by letter it takes seconds, and nobody could take over meanwhile.
And the text of a page keeps its Chinese: NOCA cleans it with a function that throws away everything but ASCII.
And an empty page stays empty: the browser library covers it with its own moving logo, fetched from its web site, under the title "Starting agent".
And a page that is not in front gives its picture at once, see hidden_page.py: the library waited 15 seconds for it.
And the page a task worked on stays open when the task is over, for the person and for GET /v1/page: NOCA closes it. Only an empty one goes.
And a page that crashed comes back by itself, see crashed.py.
And it lets go when a person takes over, see hands.py.
And a box a page opens (“really pay?”) is never confirmed by itself, see dialogs.py: the library pressed OK in every one, also while a person was clicking.
And a browser that a person closed and opened again is found: NOCA only notices the one it opened itself, and every call fails from then on.
Checked by tests/control.py cell and read_page."""
import asyncio
import gc
import json
import os
import re
import sys
from types import SimpleNamespace
import urllib.request

if os.environ.get('DM_USER'):
    import controller_log
    controller_log.watch('browser')

root = sys.argv[1]
sys.path.insert(0, root + '/browser_controller')
os.environ.setdefault('NOCA_BROWSER_ROOT', os.path.expanduser('~/.noca-browsers'))
sys.modules['cleantext'] = SimpleNamespace(clean=lambda text: text)   # replaced below anyway; its table of all emoji alone takes 10 MB
gc.disable()   # nothing to collect while everything loads
import uvicorn
from core.runtime import configure_logging
from service_transport import uvicorn_tls_kwargs

configure_logging()
from main import app
from browser_use.browser.watchdogs.aboutblank_watchdog import AboutBlankWatchdog
from browser_use.browser.watchdogs.popups_watchdog import PopupsWatchdog
from browser_use.browser.watchdogs.screenshot_watchdog import ScreenshotWatchdog
from services import browser_controller
sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import dialogs
import hidden_page
import hands
from cdp_use import CDPClient

hands.browser(CDPClient)
FIELDS = 'input', 'textarea', 'select'


async def field(controller, index):
    node = await (await controller._ensure_browser()).get_dom_element_by_index(index)
    if not node or node.tag_name in FIELDS or {'contenteditable', 'role'} & set(node.attributes or {}):
        return index
    found, rest = [], list(node.children_and_shadow_roots)
    while rest:
        one = rest.pop()
        if one.tag_name in FIELDS:
            found += [one] if (one.attributes or {}).get('type') != 'hidden' else []
        else:
            rest += one.children_and_shadow_roots
    return found[0].backend_node_id if len(found) == 1 else index


Controller = browser_controller.BrowserUseUtil
typed, pasted = Controller.input_text, Controller.paste_text


# What a box holds, whether the keyboard still goes to it, and the end of its text as the place to go on.
BOX = '''function() {
  const field = this.tagName === 'TEXTAREA' || this.tagName === 'INPUT', active = this.getRootNode().activeElement
  if (field && this.selectionStart !== null) this.setSelectionRange(this.value.length, this.value.length)
  return { text: field ? this.value : this.innerText, here: this.isConnected && (this === active || this.contains(active) || !!active && active.contains(this)) }
}'''
LONG = 40   # letters typed one by one
SENT = 'the box is empty now'   # noca_desk.py looks for this
WRONG = 'Typing stopped, {why}. The box holds this now: {text}. Look at the page before you go on.'


def rows(text, editor):
    """The lines to compare. An editor has its own way to show an empty line and spaces."""
    lines = re.sub('\r\n?', '\n', text).replace('\u200b', '').replace('\ufeff', '').split('\n')
    return [' '.join(line.split()) for line in lines if line.strip()] if editor else lines


async def input_text(self, index, text):
    index = await field(self, index)
    text = re.sub('\r\n?', '\n', text)
    whole = text.rstrip('\n')
    single = '\n' not in whole
    if single and len(whole) <= LONG:
        return await typed(self, index, whole + '\n' * (whole != text))   # at the end it means Enter, once
    browser = await self._ensure_browser()
    node = await browser.get_dom_element_by_index(index)
    if node and node.tag_name == 'input' and not single:
        return await typed(self, index, whole.replace('\n', ' ') + '\n' * (whole != text))
    first, rest = (whole[:LONG], whole[LONG:]) if single else whole.split('\n', 1)
    result = await typed(self, index, first)   # empties the box before it types
    if result.error:
        return result
    session = await browser.cdp_client_for_node(node)
    send, ident = session.cdp_client.send, session.session_id
    thing = (await send.DOM.resolveNode(params=dict(backendNodeId=node.backend_node_id), session_id=ident))['object']['objectId']
    editor = node.tag_name not in ('textarea', 'input')

    async def look():
        answer = await send.Runtime.callFunctionOn(params=dict(objectId=thing, functionDeclaration=BOX, returnByValue=True), session_id=ident)
        return answer['result']['value']

    async def holds(want):
        """The box as it is once it holds these lines. Some pages draw it again a moment later, so look twice."""
        good = False
        for _ in range(12):
            box = await look()
            before, good = good, rows(box['text'], editor) == rows(want, editor)
            if before and good:
                break
            await asyncio.sleep(.05)
        return box, before and good

    async def enter(modifiers=0):
        key = dict(key='Enter', code='Enter', windowsVirtualKeyCode=13, modifiers=modifiers)
        await send.Input.dispatchKeyEvent(params=dict(key, type='keyDown', text='\r'), session_id=ident)
        await send.Input.dispatchKeyEvent(params=dict(key, type='keyUp'), session_id=ident)

    async def again():
        """The first line in place of everything in the box, the way a person does it: some editors undo what NOCA does to empty them."""
        key = dict(key='a', code='KeyA', windowsVirtualKeyCode=65, modifiers=2)
        await send.Input.dispatchKeyEvent(params=dict(key, type='rawKeyDown', commands=['selectAll']), session_id=ident)
        await send.Input.dispatchKeyEvent(params=dict(key, type='keyUp'), session_id=ident)
        await asyncio.sleep(.05)   # the editor hears of the selection a moment later
        await send.Input.insertText(params=dict(text=first), session_id=ident)
        return await holds(first)

    def wrong(box, why, began=True):
        if began and box['here'] and not box['text'].strip() and first.strip():
            why = SENT + ': what was in it may have been sent'
        shown = box['text'] if len(box['text']) <= 2000 else box['text'][:2000] + '…'
        return browser_controller.BrowserOpsResult(output=WRONG.format(why=why, text=json.dumps(shown, ensure_ascii=False)))

    box, good = await holds(first)
    if not good and editor and first and box['here'] and box['text'].strip():
        box, good = await again()
    if single:   # whatever this page does not like about it, the usual way is still there
        if good and box['here']:
            await send.Input.insertText(params=dict(text=rest), session_id=ident)
            box, good = await holds(whole)
        if not good and box['here'] and box['text'].strip() and whole.startswith(box['text']):
            return wrong(box, f"this box takes no more than {len(box['text'])} characters")
        if not good or not box['here']:
            return await typed(self, index, whole + '\n' * (whole != text))
        if whole != text:
            await enter()
        return browser_controller.BrowserOpsResult(output=f'Inputted {len(whole)} characters to element with index {index}, read back and complete'
                                                   + (', then pressed Enter' if whole != text else ''))
    if not box['here']:
        return wrong(box, 'the page moved the keyboard to something else')
    if not good:
        return wrong(box, 'the page changed the first line', began=False)
    await send.Input.insertText(params=dict(text='\n' + rest), session_id=ident)
    box, good = await holds(whole)
    if not good and editor and box['here'] and box['text'].strip():
        # This editor makes nothing of a line break in a text. Shift+Enter then, and look each time whether it began a new line.
        if first:
            box, good = await again()
        else:
            good = not (await typed(self, index, '')).error
        if not good:
            return wrong(box, 'the lines did not arrive as they were given')
        done = first
        for line in rest.split('\n'):
            before = (await look())['text'].count('\n')
            await enter(modifiers=8)
            for _ in range(8):   # a page that sends can take a moment to empty the box
                await asyncio.sleep(.05)
                box = await look()
            if not box['here'] or rows(box['text'], editor) != rows(done, editor) or line and box['text'].count('\n') <= before:
                return wrong(box, 'Shift+Enter does not start a new line here')
            if line:
                await send.Input.insertText(params=dict(text=line), session_id=ident)
            done += '\n' + line
        box, good = await holds(whole)
    if not good:
        return wrong(box, 'the lines did not arrive as they were given')
    if whole != text:
        if not box['here']:
            return wrong(box, 'the page moved the keyboard to something else and Enter was not pressed')
        await enter()
    return browser_controller.BrowserOpsResult(output=f'Inputted {len(whole.split(chr(10)))} lines to element with index {index}, read back and complete'
                                               + (', then pressed Enter' if whole != text else '. Enter was not pressed'))


async def paste_text(self, index):
    return await pasted(self, await field(self, index))


Controller.input_text, Controller.paste_text = input_text, paste_text
assert hasattr(browser_controller, 'clean')
browser_controller.clean = lambda text: text.replace('|SHADOW(open)|', '')


async def nothing(self):
    pass

original_cleanup = browser_controller.BrowserUseUtil.cleanup


def address(cdp, target):
    """The address of this tab. None: it is gone, or the browser is."""
    try:
        with urllib.request.urlopen(cdp.rstrip('/') + '/json/list', timeout=2) as answer:
            return next((t['url'] for t in json.load(answer) if t['id'] == target), None)
    except (OSError, ValueError, KeyError):
        return None


async def cleanup(self):
    browser = dialogs.let_go(self)
    if browser:
        await browser.event_bus.stop(timeout=0)      # first: what is left there may hold a lock that is needed here
    if self.session_target_id and self._is_linux_shared_cdp_mode():
        # The browser is asked, not the page: with a box open that does not answer, and the task ended three minutes late.
        if await asyncio.to_thread(address, self._shared_cdp_url(), self.session_target_id) not in ('about:blank', 'chrome://newtab/', 'chrome://new-tab-page/', ''):
            self.session_target_id = None
    try:
        await asyncio.wait_for(original_cleanup(self), 5)
    except TimeoutError:
        print('cleanup: the browser did not answer', file=sys.stderr, flush=True)
        self.browser = self.session_target_id = None
    if browser:
        await dialogs.part(browser)

browser_controller.BrowserUseUtil.cleanup = cleanup

ensured = Controller._ensure_browser


def now_open(cdp):
    """The address of the browser that runs now. It is another one after every start."""
    try:
        with urllib.request.urlopen(cdp.rstrip('/') + '/json/version', timeout=1) as answer:
            return json.load(answer)['webSocketDebuggerUrl']
    except (OSError, ValueError, KeyError):
        return None


async def ensure_browser(self):
    if self.browser is not None and self._is_linux_shared_cdp_mode():
        held, now = self.browser.cdp_url, await asyncio.to_thread(now_open, self._shared_cdp_url())
        if now and held and held.startswith('ws') and now.rsplit('/', 1)[1] != held.rsplit('/', 1)[1]:
            self.browser = self.session_target_id = None
    return await ensured(self)

Controller._ensure_browser = ensure_browser

assert hasattr(AboutBlankWatchdog, '_show_dvd_screensaver_on_about_blank_tabs')
AboutBlankWatchdog._show_dvd_screensaver_on_about_blank_tabs = nothing
hidden_page.install(ScreenshotWatchdog)

dialogs.leave(PopupsWatchdog)
if os.environ.get('BROWSER_CDP_URL'):
    dialogs.pass_by(CDPClient, dialogs.install(Controller, browser_controller.BrowserOpsResult))

import crashed
crashed.start()
gc.enable()
uvicorn.run(app, host='127.0.0.1', port=8001, log_level='warning', ws='websockets', **uvicorn_tls_kwargs())
