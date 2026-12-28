"""With NOCA_KIT pointing to the image's opt directory, exercise the actual NOCA hooks and response records offline."""
import asyncio
import os
from contextlib import suppress
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_batch as zh

kit = Path(os.environ['NOCA_KIT'])
sys.path[:0] = [str(Path(__file__).resolve().parents[1]), *(str(kit / d) for d in ('extra', 'agent-site', 'noca_agent', 'ctl-site'))]
import guard
from noca_agent.interaction_models import Action
from pydantic import TypeAdapter
from noca_desk import BY_NUMBER, OLD_PICTURE, DeskClients, DeskHooks, ModelRetry, SkipToolExecution

CLICK = dict(action='click', target=dict(point=dict(x=20, y=15, space='desktop_px')))
ENTER = dict(action='key_press', key='Enter', target=dict(focused=True))
TAB, SPACE = dict(ENTER, key='Tab'), dict(ENTER, key='Space')
TYPE = dict(action='type_text', text='abc', target=dict(focused=True))
CTRL_A = dict(action='hotkey', keys=['ctrl', 'a'], target=dict(focused=True))
SHIFT_ENTER = dict(CTRL_A, keys=['shift', 'enter'])


def desktop(*actions):
    return 'computer_action', dict(state_id='s', actions=list(actions))


def objects(args):
    """NOCA asks the first time with its own objects instead of dicts. The controller gets dicts."""
    return dict(args, actions=TypeAdapter(list[Action]).validate_python(args['actions'])) if 'actions' in args else args


class TestClients(DeskClients):
    def __init__(self, g, perform):
        self.guard, self.perform, self.allowed_step = g, perform, None
        self.want = lambda: getattr(g, 'want', None)
        self.sent, self.submissions, self.refusals, self.typed = [], [], [], getattr(g, 'typed', set())
        self.submitted = self.submissions.append
        self.refused = lambda *args: self.refusals.append(args)
        self.put_back = lambda names: None

    async def _request(self, service, method, route, *, data=None, **kw):
        if route == '/command/working-directory':
            return dict(working_directory='/home/user/work')
        self.sent.append(data)
        if service == 'browser':
            self.perform(data)
            return dict(success=True)
        assert data['state_id'] == ('s' if len(self.sent) == 1 else str(len(self.sent) - 1))
        for a in data['actions']:
            self.perform(a)
        return dict(ok=True, data=dict(transaction_id='tx', final_successor_state_id=str(len(self.sent)),
                                       results=[dict(dispatched=True) for _ in data['actions']]))


async def execute(g, perform, *calls):
    client = TestClients(g, perform)
    with TemporaryDirectory() as tmp:
        hooks = DeskHooks(10, Path(tmp), client, None, g.check)
        ctx = SimpleNamespace(tool_call_approved=bool(g.permits))
        queue = []
        for i, (name, args) in enumerate(calls):
            call = SimpleNamespace(tool_name=name, tool_call_id=str(i))
            kwargs = dict(call=call, tool_def=None, args=args)
            await hooks.after_tool_validate(ctx, **dict(kwargs, args=objects(args)))
            queue.append(kwargs)
        assert not hooks.approval_pending, calls
        for kw in queue:
            try:
                args = await hooks.before_tool_execute(ctx, **kw)
            except SkipToolExecution as skipped:
                assert 'retry' in skipped.result and not hooks.in_flight
                continue
            if kw['call'].tool_name == 'computer_action':
                result = await client.request('computer', 'POST', '/actions', data=args, mutating=True)
            elif kw['call'].tool_name == 'terminal':
                raise AssertionError('unapproved terminal command ran')
            elif kw['call'].tool_name == 'browser':
                route = '/interaction/input_text' if args['command'] == 'input' else '/interaction/click_element'
                result = await client.request('browser', 'POST', route, data=args, mutating=True)
            else:
                result = {}
            await hooks.after_tool_execute(ctx, **kw, result=result)
            assert hooks.in_flight is None
        assert not client.refusals
        return client, [o.result for o in hooks.observations]


def button(label):
    return dict(label=label, tag='button', type='button', action='', password=False, name='', title='', href='',
                url='http://x', box='', near='', submit='', heads='', buttons='')


def test_box():
    """A box is open on the page: nothing goes to the browser, nobody is asked. And a step that a page asked about may have been handed in before it asked, whatever was answered. Not if it asked only about leaving."""
    import dialogs
    call = 'browser', dict(command='click', index=3)
    for box in (None, dict(type='confirm', message=zh.CONFIRM_ORDER, url='http://x/', tab={})):
        g = guard.Guard()
        g.browser.node = lambda _: [button(zh.ORDER)]
        g.browser.box_here = lambda: box
        g.permits.add(g.look(*call)['key']) if not box else None
        c, (r,) = asyncio.run(execute(g, lambda a: None, call))
        assert bool(c.sent) == bool(c.submissions) == (not box), (c.sent, c.submissions)
        assert not box or r['success'] is False and '47.00' in r['retry'] and dialogs.WAITS in r['retry']
    g = guard.Guard()
    g.browser.node, g.browser.box_here = lambda _: [button(zh.ORDER)], lambda: None
    g.permits.add(g.look(*call)['key'])
    ask = lambda kind, words: f'[{dialogs.NAMES[kind]}] "{words}"'
    may, sure = [zh.ORDER_UNCERTAIN], [zh.ORDER_SUBMITTED]
    alert = lambda *words: f"{dialogs.OPENED} during this call: {'; '.join(ask('alert', w) for w in words)}. …"
    for text, want in ((f"{dialogs.OPENED} during this call: {ask('confirm', zh.MORE)}. {dialogs.CANCELLED}: …", may), (alert(zh.PAID), sure), (alert(zh.SAVED, zh.SUBMITTED), sure), (dialogs.waits([dict(type='alert', message=zh.SAVE_COMPLETE)], begun=True), sure),
                       (alert(zh.PAYMENT_FAILED), may), (alert(zh.NOT_SAVED), may), (alert(zh.SAVED, zh.DUPLICATE), may), (alert(zh.PAY_LATER), may), (alert(zh.WELCOME), may), (alert(''), may),
                       (alert(zh.SAVE_COMPLETE)[:-1] + ask('confirm', zh.ANOTHER), may),
                       (dialogs.waits([dict(type='confirm', message=zh.PAY_PROMPT)], begun=True), may), (dialogs.waits([dict(type='confirm', message=zh.PAY_PROMPT)]), []),
                       (f"{dialogs.OPENED} during this call: {ask('beforeunload', '')}. {dialogs.CANCELLED}: …", []), (dialogs.waits([dict(type='beforeunload', message='')], begun=True), []),
                       (f"{dialogs.OPENED} during this call: {ask('beforeunload', '')}; {ask('confirm', 'Submit? [leave this page?] ')}. {dialogs.CANCELLED}: …", may), ('Clicked element', sure)):
        async def said(*_, **__):
            return dict(result=text)
        g.permits.add(g.look(*call)['key'])
        with patch.object(TestClients, '_request', side_effect=said) as answer:
            c, _ = asyncio.run(execute(g, lambda a: None, call))
        assert answer.called and c.submissions == want and not g.permits, (text, c.submissions)


def test_one_number():
    """A number that names a control in the page and one in a frame. If one of the two would be asked about, neither is touched: by a click, by typing or by pasting, with or
    without a yes from before. A mere piece of text of the frame with that number is no second control."""
    field = lambda **more: dict(button(''), tag='input', type='text', **more)
    pay, plain, text, login = button(zh.PAY_NOW), button('Expand'), dict(button('Registration details'), tag='div', type=''), field(url='https://pay.example/x', title=zh.PAY, name='amount')
    click, write, paste = dict(command='click', index=3), dict(command='input', index=3, text='555 0123 Sam Lee ID'), dict(command='paste', index=3)
    enter = dict(write, text=zh.OK)
    submits = field(url='http://x', submit=zh.PAY_NOW, name='q') | dict(action='http://x/pay')
    for args, items, listed, stops in (
            (click, [pay, plain], '[3]<button />\n[3]<button />', True), (click, [plain, pay], '[3]<button />\n[3]<button />', True), (click, [pay, button(zh.DELETE_ACCOUNT)], '[3]<button />', True),
            (click, [pay, plain], '', True), (click, [plain, pay], zh.BUTTON_LIST, True), (click, [pay, text], '', False), (click, [pay, text], '[3]<button />\n[31]<a />', False),
            (click, [pay], '[3]<button />', False), (enter, [submits, field()], '[3]<input />\n[3]<input />', True), (enter, [field(), submits], '[3]<input />\n[3]<input />', True)):
        for yes in (False, True):
            g = guard.Guard()
            g.browser.node, g.browser.box_here, g.listed = lambda _: items, lambda: None, listed
            if yes:
                for item in items:
                    g.browser.node = lambda _, item=item: [item]
                    if found := g.look('browser', args):
                        g.permits.add(found['key'])
                g.browser.node = lambda _: items
            assert g.check('browser', args) == (not stops and not yes), (args, items, listed, yes, g.asked)
            assert ('two different controls' in g.waits) == stops and (not stops or not g.handing and not g.approved), (args, items, g.waits, g.handing)
            if stops:
                c, (r,) = asyncio.run(execute(g, lambda a: None, ('browser', args)))
                assert not c.sent and not c.submissions and r['success'] is False and 'computer_action' in r['retry'], r
    g = guard.Guard()      # with nothing to ask it goes on as before, and what hands something in is noted
    g.browser.node, g.browser.box_here, g.listed = lambda _: [button(zh.SUBMIT), plain], lambda: None, '[3]<button />\n[3]<button />'
    assert not g.check('browser', click) and not g.waits and zh.SUBMIT in g.handing, (g.asked, g.handing)
    for stops, items in ((True, [login, field()]), (True, [field(), login]), (False, [login])):       # pasting: nobody knows what is in the clipboard
        g = guard.Guard()
        g.browser.node, g.browser.box_here, g.listed = lambda _: items, lambda: None, '[3]<input />\n' * len(items)
        with patch.object(g, 'fills', lambda item, text: dict(kind='fill', key='fill|' + item['url'], label='', url=item['url']) if 'pay' in item['url'] else None):
            assert g.check('browser', paste) == (not stops) and bool(g.waits) == stops
            if stops:
                c, done = asyncio.run(execute(g, lambda a: None, ('browser', paste)))
                assert not c.sent and not done and 'two different controls' in g.waits


def test_at_the_screen():
    """When a browser step has the screen as well. Not before a box or such an answer, and not any more once it has clicked and looked."""
    import dialogs
    import noca_desk
    from pydantic_ai.messages import ModelRequest, ModelResponse, ToolCallPart, ToolReturnPart
    count = iter(range(999))

    def said(name, content):
        ident = str(next(count))
        return [ModelResponse(parts=[ToolCallPart(name, {}, tool_call_id=ident)]), ModelRequest(parts=[ToolReturnPart(tool_name=name, content=content, tool_call_id=ident)])]
    page = said('browser', dict(result='[4]<button />'))
    cancelled = said('browser', dict(result=f'x\n{dialogs.OPENED} during this call: … {dialogs.CANCELLED}: … {dialogs.ON_SCREEN}'))
    same, waits = said('browser', dict(success=False, retry=guard.TWICE.format(number=4))), said('browser', dict(result=dialogs.waits([dict(type='confirm', message=zh.PAY_PROMPT, url='http://x')])))
    picture, click = said('computer', dict(ok=True)), said('computer_action', dict(ok=True))
    for want, open_now, history in ((False, False, []), (False, False, page), (True, True, page), (True, False, cancelled), (True, False, cancelled + page), (True, False, cancelled + page + picture),
                                    (True, False, same + page + page), (True, False, cancelled + click), (False, False, cancelled + picture + click + page), (True, False, cancelled + click + page + same),
                                    (True, False, waits), (False, False, waits + page), (True, False, page + click[:1]), (False, False, click + page)):
        with patch.object(dialogs, 'watching', lambda cdp: SimpleNamespace(open=lambda: {'t': 1} if open_now else {})):
            assert bool(noca_desk.at_the_screen(SimpleNamespace(messages=history), 'tool')) == want, (want, open_now, history)


def test_alert_words():
    """Only a whole success message settles it. An earlier registration, a count or a different action does not."""
    import dialogs
    what = zh.REGISTRATION
    for sure, words in (
        (True, (zh.SAVE_COMPLETE, zh.SUBMITTED, zh.SAVED, zh.SUBMISSION_COMPLETE, zh.REGISTERED, zh.RESERVED, zh.FINISHED, zh.PAID, ' Submitted. ', 'Payment successful')),
        (False, (zh.RESERVATIONS_CLOSED, zh.REGISTRATION_CLOSED)),
        (False, (zh.EXISTING_PLATE, zh.EXISTING_PHONE, zh.FULL, zh.SKIPPED, zh.ONE_MORE_STEP,
                 zh.EMPTY, zh.CODE_SENT, zh.DRAFT, zh.PENDING_PAYMENT, 'Saved as draft', '0 items submitted',
                 zh.SUCCESS + '。' * 496))):
        for message in words:
            said = dialogs.waits([dict(type='alert', message=message)], begun=True)
            assert dialogs.handed(what, said) == (what if sure else what + zh.POSSIBLE_SUBMISSION), message
    assert dialogs.handed(what, dialogs.OPENED + zh.INVALID_ALERT) == what + zh.POSSIBLE_SUBMISSION


async def test_notices():
    import dialogs

    async def show(controller, message, own=True, tab='this'):
        box = dict(type='alert', message=message, own=own, tab=dict(targetId=tab))
        answers.append(watch.opened(box))
        return SimpleNamespace(output='clicked', error=None)

    answers = []
    controller = type('Controller', (), dict.fromkeys(dialogs.ACT + dialogs.READ, show))
    tool = controller()
    tool.session_target_id, tool.browser = 'this', None
    with patch.dict(os.environ, BROWSER_CDP_URL='http://localhost'), patch.object(dialogs.Watch, 'start', lambda w: w), patch.object(dialogs, 'working', return_value=True):
        watch = dialogs.install(controller, SimpleNamespace)
        for text in (zh.SAVED, zh.PAID_ALERT, zh.REGISTERED, zh.WELCOME, 'Welcome!', 'Payment successful', 'Saved.'):
            said = await tool.click_element(text)
            assert answers.pop() is True and text in said.output and dialogs.CANCELLED not in said.output, (text, said)
        for text in (zh.DELETE_AFTER_SAVE, zh.WELCOME_PAY, zh.NEXT_PAGE, 'Click OK to submit', 'Saved. Send now?', ''):
            await tool.click_element(text)
            assert answers.pop() is None, text
        await tool.get_current_state(zh.SAVED)
        await tool.click_element(zh.SAVED, own=False)
        await tool.click_element(zh.SAVED, tab='other')
        with patch.object(dialogs, 'working', return_value=False):
            await tool.click_element(zh.SAVED)
        assert answers == [None] * 4, answers
        assert watch.opened(dict(type='alert', message=zh.SAVED, own=True, tab=dict(targetId='this'))) is None


def test_alert_approval():
    g = guard.Guard()
    box = dict(type='alert', message='', url='https://example.org/', tab={})
    g.browser.box = lambda: box
    with patch.object(guard, 'cancels', return_value=True):   # an alert never has a Cancel
        for words, kind in ((zh.ORDER_CONFIRM, 'pay'), (zh.IMMEDIATE_PAYMENT, 'pay'), (zh.CONTINUE_SUBMIT, 'send'), ('Press OK to submit', 'send'),
                            (zh.EMAIL, 'send'), (zh.DELETE_AFTER_PAYMENT, 'pay'), (zh.DELETE_DRAFT, 'delete'), ('Delete file', 'delete'),
                            (zh.NEXT_PAGE, 'unknown'), ('Welcome, press OK to pay', 'pay'), (zh.PAID_ALERT, None), (zh.REGISTERED, None), (zh.SAVED, None), (zh.WELCOME, None), (zh.SUCCESS, None), (zh.SENT, None)):
            box['message'] = words
            for action in (CLICK, ENTER, SPACE, dict(ENTER, key='Escape'), dict(TYPE, text='\x1b')):
                assert g.check(*desktop(action)) == bool(kind), (words, action, g.asked)
                assert not kind or g.asked['kind'] == kind and words in guard.question(g.asked)
            if kind:
                assert 'Click OK?' in guard.question(g.asked, True) and zh.CLOSING_COUNTS in guard.question(g.asked)
            assert not g.check(*desktop(TAB))


def test_alert_cancel():
    import dialogs
    watch, sent = dialogs.Watch(guard.CDP), []
    watch.boxes = dict(first=dict(type='alert', own=True), second=dict(type='confirm', own=True),
                       user=dict(type='confirm', own=False), old=dict(type='confirm'))
    watch.send = lambda method, **params: sent.append(params)
    watch.cancel(lambda _: True)
    assert sent == [dict(session='second', accept=False)], sent


def test_alert_again():
    """Already refused, even on a task that may only look. Each attempt at OK needs a fresh answer."""
    import daemon
    desk = object.__new__(daemon.Desk)
    desk.guard, desk.want = guard.Guard(), None
    desk.answered = lambda *_: False
    shown = []
    desk.show = lambda state, question: shown.append(question)
    found = dict(key=zh.EMAIL_KEY, label=zh.SEND_EMAIL, box='alert', kind='send', url='https://example.org/')
    for desk.guard.look_only in (False, True):
        ask = desk.guard.again(found)
        desk.guard.look = lambda *_: ask
        desk.task = dict(state='working', noes=[dict(keys=[ask['key']])])
        call = dict(tool='computer_action', args=desktop(ENTER)[1])
        row = dict(id='new', kind='input', status='pending', payload=dict(approvals=[call]))
        assert asyncio.run(desk.pose(dict(requests=[row])))
        assert shown.pop()['danger'] == ask['kind']


def test_screen_box():
    """A click or Return brings up a box. Even cancelling it later cannot tell us whether the page sent something first."""
    import dialogs
    what = zh.REGISTRATION
    g = guard.Guard()
    g.browser.point, g.browser.focused = lambda x, y: button(zh.REGISTER), lambda: button(zh.REGISTER)
    g.browser.box = lambda: watch.boxes.get('new')
    for action in (CLICK, ENTER):
        for kind, message, uncertain in (('confirm', zh.CONFIRM_SUBMIT, True), ('alert', zh.EXISTING_PLATE, True), ('alert', zh.FAILED, True),
                                         ('alert', zh.SUBMITTED, False), ('beforeunload', '', False), (None, '', False)):
            watch = dialogs.Watch(guard.CDP)
            watch.ready.set()
            watch.boxes['old'] = dict(type='confirm', message=zh.CONFIRM_SUBMIT)

            def press(a):
                if a.get('key') == 'Escape':
                    watch.boxes.pop('new')
                elif kind:
                    watch.boxes['new'] = dict(type=kind, message=message)
            actions = [action, dict(ENTER, key='Escape')] if kind == 'confirm' else [action]
            with patch.dict(dialogs.WATCHES, {guard.CDP: watch}), patch.object(dialogs, 'AFTER_SUBMIT', 0):
                c, _ = asyncio.run(execute(g, press, desktop(*actions)))
            assert len(c.sent) == len(actions) and (kind != 'confirm' or 'new' not in watch.boxes)
            assert c.submissions == [what + zh.POSSIBLE_SUBMISSION * uncertain], (action, kind, message, c.submissions)

    # A lost reply still leaves the box on the screen.
    watch = dialogs.Watch(guard.CDP)

    def lost(_):
        watch.boxes['new'] = dict(type='prompt', message=zh.CONTINUE)
        raise ConnectionError
    c = TestClients(g, lost)
    with patch.dict(dialogs.WATCHES, {guard.CDP: watch}), suppress(ConnectionError):
        asyncio.run(c.request('computer', 'POST', '/actions', data=desktop(CLICK)[1], mutating=True))
    assert c.submissions == [what + zh.POSSIBLE_SUBMISSION] and not g.handing


def test_late_submission():
    """The host trusts even one unqualified entry. A later correction cannot repair it."""
    import dialogs
    what = zh.REGISTRATION
    may = what + zh.POSSIBLE_SUBMISSION

    async def run(action, after):
        g = guard.Guard()
        watch = dialogs.Watch(guard.CDP)
        watch.ready.set()
        watch.tabs['a'] = dict(targetId='first')
        g.browser.recent = 'http://x'
        g.browser.node = lambda _: [button(zh.REGISTER)]
        g.browser.point, g.browser.focused = lambda x, y: button(zh.REGISTER), lambda: button(zh.REGISTER)
        g.browser.box = g.browser.box_here = lambda: None

        def alert(message):
            watch.said(dict(method='Page.javascriptDialogOpening', sessionId='a', params=dict(type='alert', message=message, url='http://x')))
            watch.said(dict(method='Page.javascriptDialogClosed', sessionId='a', params={}))

        def later():
            if after in ('stop', 'pause'):
                g.want = after
            elif after == 'cancel':
                caller.cancel()
            elif after == 'disconnect':
                watch.forget()
            else:
                g.browser.recent = 'http://other'
                alert(after)

        def sent(_):
            if len(c.sent) <= 1:
                asyncio.get_running_loop().call_later(.1, later)
            else:
                assert c.submissions == [may]   # even the next key in the same batch waits

        caller = asyncio.current_task()
        alert(zh.OLD_DIALOG)
        c = TestClients(g, sent)
        with patch.dict(dialogs.WATCHES, {guard.CDP: watch}):
            if action == 'browser':
                await c.request('browser', 'POST', '/interaction/click_element', data=dict(index=1), mutating=True)
            elif action == 'input':
                field = box('input', nearby='', action='http://x', submit=zh.REGISTER)
                g.browser.node = lambda _: [field]

                async def emptied(*_, **kw):
                    sent(None)
                    return dict(result='Typing stopped, the box is empty now: x')
                with patch.object(c, '_request', emptied):
                    await c.request('browser', 'POST', '/interaction/input_text', data=dict(index=1, text='a\nb\n'), mutating=True)
            else:
                actions = [action, TAB] if after == zh.EXISTING_PLATE else [action]
                try:
                    await c.request('computer', 'POST', '/actions', data=desktop(*actions)[1], mutating=True)
                    assert after != 'cancel'
                except asyncio.CancelledError:
                    assert after == 'cancel'
                assert len(c.sent) == len(actions)
        if after in ('pause', 'stop', 'disconnect', 'cancel'):
            assert c.submissions == [what + zh.UNCERTAIN], c.submissions
        else:
            assert c.submissions == [what if after == zh.SUCCESS else may], (action, after, c.submissions)

    for action in ('browser', CLICK, ENTER, 'input'):
        asyncio.run(run(action, zh.EXISTING_PLATE))
    for after in ('pause', 'stop', 'disconnect', 'cancel', zh.SUCCESS):
        asyncio.run(asyncio.wait_for(run(CLICK, after), 5 if after == zh.SUCCESS else 1))


def test_box_late():
    """A page can open a box a moment after a click, just when Enter is on its way. So Enter and Space right after a click wait for another look, and before every key
    it is looked once more. Typing in between, other programs and keys without a click go on as before."""
    import dialogs
    import threading
    import time
    field, canvas = dict(button(''), tag='input', type='text'), dict(button(''), tag='canvas')
    g = guard.Guard()
    app, item = 'chromium', field
    g.browser.point, g.browser.focused, g.browser.box = lambda x, y: item, lambda: item, lambda: None
    move, scroll = dict(CLICK, action='move_pointer'), dict(CLICK, action='scroll', direction='down', amount=3)
    key = lambda k: dict(ENTER, key=k)
    with patch.object(guard, 'window', lambda *_: dict(app=app, title='')):
        for actions, stops in (((CLICK, ENTER), 2), ((CLICK, SPACE), 2), ((CLICK, scroll, ENTER), 3), ((CLICK, move, key('KP_Enter')), 3), ((CLICK, TAB, SPACE), 3), ((CLICK, dict(ENTER, action='hold_key', duration_ms=300)), 2),
                               ((CLICK, dict(TYPE, text='\n')), 2), ((CLICK, dict(TYPE, text=' ')), 2), ((dict(CLICK, count=2), ENTER), 2), ((TYPE, ENTER, CLICK, ENTER), 4),
                               ((CLICK, TYPE, ENTER), 0), ((CLICK, SHIFT_ENTER, TYPE), 0), ((CLICK, CTRL_A, TYPE, ENTER), 0), ((CLICK, dict(TYPE, text='ab cd')), 0), ((CLICK, dict(TYPE, text='abc\n')), 0), ((CLICK, TYPE, TAB, TYPE, ENTER), 0),
                               ((CLICK, dict(action='clipboard_write_and_paste', target=ENTER['target'], content=dict(data='abc', decoded_bytes=3)), ENTER), 0), ((CLICK, key('Down')), 0), ((CLICK, CLICK), 0)):
            c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(*actions)))
            assert r['data'].get('stopped_at', 0) == stops, (actions, r)
            assert not stops or 'separate call' in r['data']['retry'] and sum(len(d['actions']) for d in c.sent) == stops - 1
        # A button pressed with a key is a click too. The same key several times is one action: the page gets its time once, and a box that comes in it is seen.
        item = button('Search')
        for actions, stops in (((ENTER, ENTER), 2), ((SPACE, ENTER), 2), ((ENTER, TAB, SPACE), 3), ((dict(ENTER, presses=2), ENTER), 2), ((ENTER, dict(TYPE, text='\n')), 2), ((ENTER, TYPE), 0), ((ENTER, key('Down')), 0)):
            c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(*actions)))
            assert r['data'].get('stopped_at', 0) == stops, (actions, r)
        for opens in (None, .4):
            for _ in range(4):      # the whole computer can stand still for a second. Then the box has not come yet, and that run shows nothing
                watch, began, came = SimpleNamespace(boxes={}, open=dict), [], []

                def comes(watch=watch, came=came):
                    watch.boxes.update(new=dict(type='confirm', message=zh.CONFIRM_ORDER, url='https://a.example/', tab={}))
                    came.append(time.monotonic())

                def pressed(_, began=began):
                    began.append(time.monotonic())
                    if opens and len(began) == 1:
                        threading.Timer(opens, comes).start()
                with patch.dict(dialogs.WATCHES, {guard.CDP: watch}), patch.object(g.browser, 'box', lambda: watch.boxes.get('new')):
                    c, (r,) = asyncio.run(execute(g, pressed, desktop(dict(ENTER, presses=5))))
                if not opens or came and (len(began) == 1 or came[0] < began[1]):
                    break
            else:
                raise AssertionError('the box never came in time')
            assert len(c.sent) == (1 if opens else 5) and ('retry' in r['data']) == bool(opens), (opens, r)
            assert opens or began[1] - began[0] >= 1 and began[4] - began[1] < 1, began
        item = canvas
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(*[SPACE, key('Right'), ENTER] * 5)))     # a game
        assert 'retry' not in r['data'] and len(c.sent) == 15
        app = 'mousepad'
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(CLICK, ENTER, SPACE)))
        assert 'retry' not in r['data']
        # Between the look and the key. The watch knows of the box, the look came too early for it.
        for app, stops in (('chromium', 2), ('mousepad', 0)):
            for keys in ((TAB, ENTER), (key('Down'), dict(TYPE, text='x y'))):
                item, watch = field, SimpleNamespace(boxes={'old': dict(type='confirm', message='an old one behind')}, open=dict)
                check, looks = g.check, []

                def late(*args):
                    found = check(*args)
                    looks.append(1)
                    if len(looks) == 3:     # the call as a whole, the first key, the second
                        watch.boxes['new'] = dict(type='confirm', message=zh.CONFIRM_ORDER)
                    return found
                with patch.dict(dialogs.WATCHES, {guard.CDP: watch}), patch.object(g, 'check', late):
                    c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(*keys)))
                assert len(looks) >= 3 and r['data'].get('stopped_at', 0) == stops and not g.handing, (app, keys, r)


def test_stops():
    import daemon
    desk = object.__new__(daemon.Desk)
    desk.task, desk.guard = dict(given={}, notes=[]), guard.Guard()
    desk.store = lambda: SimpleNamespace(list_tasks=lambda: [])
    desk.settings = desk.noca_id = lambda: None
    with patch.object(daemon, 'DeskClients') as clients, patch.object(daemon, 'DeskOrchestrator', side_effect=asyncio.CancelledError):
        client = clients.return_value.__aenter__.return_value
        client.want = None
        with suppress(asyncio.CancelledError):
            asyncio.run(desk.work())
        desk.want = 'pause'
        assert client.want() == 'pause'

    g = guard.Guard()
    safe = button('Search')
    g.browser.focused = lambda: safe
    g.browser.point = lambda x, y: safe
    c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(CLICK, action='mouse_down'), TYPE, dict(action='mouse_up'))))
    assert not c.sent and r['data']['stopped_at'] == 1
    # “ctrl+s” as one key reaches the controller as two, however it is written.
    for action in (dict(action='key_press', key='Ctrl+S', target=dict(focused=True)), dict(action='hotkey', keys=['ctrl+s'], target=dict(focused=True))):
        c, _ = asyncio.run(execute(g, lambda a: None, desktop(action)))
        assert [(a['action'], [k.lower() for k in a['keys']]) for d in c.sent for a in d['actions']] == [('hotkey', ['ctrl', 's'])], c.sent
    # A rejected or undispatched transaction must never let the next one through.
    for failure in (ModelRetry('not sent'), dict(ok=True, data=dict(transaction_id='tx', final_successor_state_id='next',
                                                                results=[dict(dispatched=False)]))):
        ok = dict(ok=True, data=dict(transaction_id='first', final_successor_state_id='ok', results=[dict(dispatched=True)]))
        with patch.object(TestClients, '_request', side_effect=[ok, failure]) as send:
            c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(TYPE, text=zh.TAB_TEXT))))
            assert send.call_count == 2
            assert '2 characters' in r['data']['retry'] and zh.TEXT in r['data']['retry'] and 'remaining' in r['data']['retry']
    call = desktop(dict(TYPE, text='a\tb'))
    call[1]['idempotency_key'] = 'unique'
    c, _ = asyncio.run(execute(g, lambda a: None, call))
    assert len(set(d['idempotency_key'] for d in c.sent)) == 3

    async def pause(_):
        assert not g.want
        g.want = 'pause'
    g.want = None
    with patch.object(asyncio, 'sleep', pause):
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(ENTER, presses=2, interval_ms=1000))))
        assert len(c.sent) == 1 and 'pause' in r['data']['retry']
    g.want = None
    c, (r,) = asyncio.run(execute(g, lambda a: setattr(g, 'want', 'pause'), desktop(dict(TYPE, text='alpha\tbeta'))))
    assert len(c.sent) == 1 and '5 characters' in r['data']['retry'] and 'alpha' in r['data']['retry']
    g.want = None
    c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(ENTER, presses=21))))
    assert len(c.sent) == 20 and 'retry' in r['data']
    cmd = dict(TYPE, text='xdotool key Return')
    with patch.object(guard, 'window', return_value=dict(app='xfce4-terminal')):
        c = TestClients(g, lambda a: None)
        asyncio.run(c.request('computer', 'POST', '/actions', data=desktop(cmd)[1], mutating=True))
        assert not c.sent and c.refusals
        # A sibling's approval is not a permit to run this command.
        run = 'terminal', dict(command='run', shell_command='git push')
        g.browser.node = lambda _: [button('Pay')]
        g.permits.update([g.judge(*run)['key'], g.judge_page(button('Pay'))['key']])
        c, _ = asyncio.run(execute(g, lambda a: None, ('browser', dict(command='click', index=3)), run))
        assert len(c.submissions) == 1 and len(c.sent) == 1
        text = '\n'.join('echo ' + str(n) for n in range(30))
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(TYPE, text=text))))
        assert ''.join(d['actions'][0]['text'] for d in c.sent) == text and 'retry' not in r['data']


def test_typing():
    g = guard.Guard()
    lines = dict(TYPE, text='\n'.join(['a\tb'] * 60))
    end = dict(CTRL_A, keys=['Ctrl', 'End'])
    for app in ('libreoffice-writer', 'libreoffice-calc', 'mousepad'):
        with patch.object(guard, 'window', return_value=dict(app=app)):
            for batch in ([lines], [end, lines]):
                c, _ = asyncio.run(execute(g, lambda a: None, desktop(*batch)))
                assert len(c.sent) == len(batch) and c.sent[-1]['actions'][0]['text'] == lines['text']
    with patch.object(guard, 'window', return_value=dict(app='')):
        assert len(list(g.batches([lines]))) > 1
    g.browser.point = lambda x, y: button('Search')
    g.browser.focused = lambda: button('Pay')
    paste = dict(action='clipboard_write_and_paste', content=dict(data='a\nb', decoded_bytes=3), target=dict(focused=True))
    for change in (CLICK, TAB, dict(TAB, key='Esc'), ENTER, end):
        if change == ENTER:
            g.browser.focused = lambda: button('Search')
        for a in (TYPE, dict(TYPE, text='x\n'), paste, SPACE, ENTER):
            with patch.object(g.browser, 'focused', side_effect=[button('Search'), button('Pay')] if change == ENTER else [button('Pay')]) as read:
                assert not g.check(*desktop(change, a))
                assert read.call_count == int(change == ENTER)
    g.browser.point = lambda x, y: button('Pay')
    assert g.check(*desktop(TAB, CLICK))
    with patch.object(guard, 'window', return_value=dict(app='xfce4-terminal')):
        assert not g.check(*desktop(TAB, dict(TYPE, text='git push')))
        assert g.check('computer_action', dict(actions=[TAB, dict(TYPE, text='git push')], pixels=True))


def box(tag='textarea', nearby='Send', **more):
    return dict(button(''), tag=tag, type='', title='Chat', nearby=nearby, editable=tag == 'div', node=('tab', 7), filled=[0, 0, 0]) | more


def writing(field):
    """What the box holds grows with what is typed into it."""
    def act(a):
        n, breaks, elements = field['filled']
        field['filled'] = [n + len(''.join(a.get('text', '').split())), breaks + ('enter' in map(guard.key_name, a.get('keys', ()))), elements]
    return act


def by_hand(lines):
    """The same lines when the model presses Shift+Enter itself between them."""
    return desktop(*[a for line in lines for a in (SHIFT_ENTER, dict(TYPE, text=line))][1:])


def keys(client):
    """What the controller got, Shift+Enter as ⏎."""
    names = {('shift', 'enter'): '⏎', ('ctrl', 'a'): '<all>', ('backspace',): '<del>'}
    return ''.join(a.get('text') or names[tuple(a['keys'])] for d in client.sent for a in d['actions'])


def test_drafts():
    g = guard.Guard()
    for tag in ('textarea', 'div'):
        current = box(tag)
        g.browser.focused = lambda: dict(current)
        for text, want in (('a b c\n\nd', 'a b c⏎⏎d'), ('\n\na', '⏎⏎a'), ('a\nb\n\tc', 'a⏎b⏎\tc')):
            c, (r,) = asyncio.run(execute(g, writing(current), desktop(dict(TYPE, text=text))))
            assert keys(c) == want and not c.submissions and 'retry' not in r['data'], (text, keys(c))
        for text, want in (('\na\nb', '<all><del>⏎a⏎b'), ('a\nb', '<all>a⏎b')):
            c, _ = asyncio.run(execute(g, writing(current), desktop(dict(TYPE, text=text, replace=True))))
            assert keys(c) == want and not any(a.get('replace') for d in c.sent for a in d['actions']), keys(c)
        # Enter at the end sends. One approval, one Enter.
        for text, want in (('a\nb\n', 'a⏎b\n'), ('a\n\n', 'a\n')):
            line = desktop(dict(TYPE, text=text))
            assert g.check(*line)
            g.permits.add(g.judge(*line)['key'])
            c, (r,) = asyncio.run(execute(g, writing(current), line))
            assert keys(c) == want and c.submissions == [zh.CHAT_ENTER] and ('retry' in r['data']) == (want == 'a\n')
        c, (r,) = asyncio.run(execute(g, writing(current), desktop(CTRL_A, dict(CTRL_A, keys=['Shift_L', 'Return']))))
        assert len(c.sent) == 2 and not c.submissions and 'retry' not in r['data']
        paste = dict(action='clipboard_write_and_paste', content=dict(data='a\nb', decoded_bytes=3), target=dict(focused=True))
        with patch.object(g, 'new_line', return_value=False):   # nothing to look at after a paste
            c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(paste)))
            assert len(c.sent) == 1 and not c.submissions and 'retry' not in r['data']
        # Enter does not send here. Shift+Enter could mean something else, in a notebook it runs the cell.
        for current in (box(tag, 'Search'), box(tag, 'Run', action='/save')):
            c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(TYPE, text='a\nb\n'))))
            assert keys(c) == 'a\nb\n' and 'retry' not in r['data']
            c, (r,) = asyncio.run(execute(g, lambda a: None, by_hand('abc')))
            assert keys(c) == 'a⏎b⏎c' and 'retry' not in r['data'] and not c.submissions
    # In a field of one line Shift+Enter submits as well.
    current = box('input')
    assert g.check(*desktop(dict(TYPE, text='a\nb'))) and g.check(*desktop(dict(CTRL_A, keys=['shift', 'enter'])))
    # A Tab leaves the box. What follows is looked at when its turn comes, not judged by the box before.
    current = box()
    text = dict(TYPE, text='a\nb\tc\nd')

    def leave(a):
        nonlocal current
        writing(current)(a)
        if a.get('text') == '\t':
            current = dict(button('Pay'), filled=[0, 0, 0])
    c, (r,) = asyncio.run(execute(g, leave, desktop(text)))
    assert keys(c) == 'a⏎b\tc' and '5 characters' in r['data']['retry'] and '"\\nd"' in r['data']['retry']
    assert 'only the remaining text' in r['data']['retry'] and 'just this action' not in r['data']['retry']
    current = button('Pay')
    assert not g.check(*desktop(dict(TYPE, text='a\tb c\n')))
    current = box()
    assert not g.check(*desktop(dict(TYPE, text='a\n\tb\n')))

    # A page can send on Shift+Enter as well. Then the box is empty, or another one, or has no new line. One line at most is gone.
    def swallow(change):
        def act(a):
            writing(current)(a)
            if 'shift' in a.get('keys', ()):
                current.update(change)
        return act
    lines = '\n'.join(f'line {n}' for n in range(15))
    for change in (dict(filled=[0, 0, 0]), dict(filled=[0, 1, 3]), dict(filled=[5, 0, 0]), dict(node=('tab', 8)), dict(filled=None)):
        for text, before in ((lines, 'line 0'), ('\n' + lines, '')):
            current = box(filled=[1, 0, 0])
            c, (r,) = asyncio.run(execute(g, swallow(change), desktop(TYPE, dict(TYPE, text=text))))
            assert keys(c) == 'abc' + before + '⏎', (change, keys(c))
            assert c.submissions == [zh.CHAT_SHIFT_ENTER] and r['data']['stopped_at'] == 2
            assert 'may have been sent' in r['data']['retry'] and f'first {len(before) + 1} characters' in r['data']['retry']
        # The same when the model presses Shift+Enter itself.
        current = box(filled=[1, 0, 0])
        c, (r,) = asyncio.run(execute(g, swallow(change), by_hand(lines.split('\n')[:8])))
        assert keys(c) == 'line 0⏎' and c.submissions == [zh.CHAT_SHIFT_ENTER], (change, keys(c))
        assert 'may have been sent' in r['data']['retry'] and (r['data']['completed_actions'], r['data']['stopped_at']) == (1, 2)
    current = box()
    with patch.object(g, 'new_line', wraps=g.new_line) as look:   # once for a text, however long
        c, (r,) = asyncio.run(execute(g, writing(current), desktop(dict(TYPE, text=lines))))
        assert look.call_count == 1 and [len(d['actions']) for d in c.sent] == [1, 1, 20, 7] and not c.submissions
    for actions, want in ((by_hand(lines.split('\n')[:8]), 1),   # once for a box in a call, however the line breaks come
                          (desktop(dict(TYPE, text='a\nb'), SHIFT_ENTER, dict(TYPE, text='c\nd')), 1),
                          (desktop(SHIFT_ENTER, CLICK, SHIFT_ENTER), 2)):   # the click goes to another box
        def act(a):
            writing(current)(a)
            if a['action'] == 'click':
                current['node'] = 'tab', 8
        current = box()
        with patch.object(g, 'new_line', wraps=g.new_line) as look, patch.object(g.browser, 'point', return_value=box()):
            for _ in range(2):   # and again in the next call
                current['node'] = 'tab', 7
                c, (r,) = asyncio.run(execute(g, act, actions))
                assert 'retry' not in r['data'] and not c.submissions
        assert look.call_count == 2 * want, (want, look.call_count)
    with patch.object(g.browser, 'focused', side_effect=ValueError):
        assert not g.new_line(box())

    # The browser tool presses Enter for every line break, also for a \r.
    def fill(text):
        return 'browser', dict(command='input', index=3, text=text)
    for tag in ('textarea', 'div', 'input'):
        current = box(tag)
        g.browser.node = lambda _: [current]
        for text in ('a\nb', '\nb', 'a\rb', 'a\r\n\r\nb'):   # only a line break at the end is Enter
            c, _ = asyncio.run(execute(g, lambda a: None, fill(text)))
            assert c.sent[0]['text'] == guard.line_breaks(text) and not c.submissions, text
        for text in ('a\n', 'a\r\n', 'a\r', 'a\n\n', 'a\r\nb\n'):
            assert g.check(*fill(text)), text
            g.permits.add(g.judge(*fill(text))['key'])
            c, _ = asyncio.run(execute(g, lambda a: None, fill(text)))
            assert c.sent[0]['text'] == guard.line_breaks(text) and c.submissions == [zh.CHAT_ENTER]
        current = box(tag, 'Search')
        c, _ = asyncio.run(execute(g, lambda a: None, fill('a\nb\n')))
        assert c.sent[0]['text'] == 'a\nb\n'
    with patch.object(g.browser, 'node', side_effect=ValueError):
        assert g.check(*fill('a\n')) and g.check(*fill('a\nb'))
    # What browser_service.py says when the text went away while it was typed: it may have been sent, so that is noted.
    current = box()
    for said, noted, good in (('Typing stopped, the box is empty now: x', 1, False), ('Typing stopped, the lines did not arrive', 0, False), ('Inputted 2 lines', 0, None)):
        with patch.object(TestClients, '_request', return_value=dict(result=said)):
            c, (r,) = asyncio.run(execute(g, lambda a: None, fill('a\nb')))
            assert len(c.submissions) == noted and r.get('success') is good and bool(noted) == ('was sent' in str(r.get('retry'))), said
    current = box('input', type='password')
    assert g.check(*fill('a'))


def test_row():
    """Keys that only move something go in one go, everything else as before. What was pressed is counted and said key by key."""
    g = guard.Guard([])
    arrow = lambda name, **more: dict(ENTER, key=name, **more)
    row = [arrow('Left'), arrow('up'), arrow('PageDown'), arrow('End')]
    sizes = lambda *actions: [(i, j, sum(a.get('presses', 1) for a in group) if isinstance(group, guard.Run) else 0) for i, j, group in g.batches(list(actions))]
    with patch.object(guard.Guard, 'gliding', return_value=False):
        assert sizes(*row) == [(i, 0, 0) for i in range(4)]
    with patch.object(guard.Guard, 'gliding', return_value=True):
        assert sizes(*row) == [(0, 0, 4)] and sizes(row[0]) == [(0, 0, 0)]
        for other in (ENTER, TAB, SPACE, dict(ENTER, key='a'), dict(ENTER, key='Escape'), CTRL_A, dict(CTRL_A, keys=['shift', 'left']), CLICK, dict(ENTER, action='hold_key', key='Left', duration_ms=300), arrow('Left', interval_ms=800)):
            assert sizes(*row, other, *row) == [(0, 0, 4), (4, 0, 0), (5, 0, 4)], other
        assert sizes(arrow('Left', presses=8), arrow('Up', presses=8)) == [(0, 0, 8), (1, 0, 8)]
        assert sizes(arrow('Left', presses=23), row[1]) == [(0, 0, 10), (0, 1, 10), (0, 2, 3), (1, 0, 0)]
        for most, last, left in ((99, '', ''), (0, '', 'Left; Left; Left; up; PageDown'), (2, 'Left', 'Left; up; PageDown'), (4, 'up', 'PageDown')):
            more, did = [], []

            class Some(TestClients):
                async def _request(self, *args, **options):
                    reply = await super()._request(*args, **options)
                    run = self.sent[-1]['actions']
                    if len(run) > 1:
                        assert all(a['presses'] == 1 and a['interval_ms'] == guard.APART for a in run) and self.hands == 'keys'
                        reply['data']['results'] = [dict(dispatched=n < most) for n in range(len(run))]
                        if most == 2:       # the person came right behind the second one
                            reply['data']['results'][1] = dict(dispatched=False, execution=dict(status='unknown', emitted_event_count=2), error=dict(code='resource_busy'))
                    return reply
            with patch.object(sys.modules[__name__], 'TestClients', Some), patch.object(DeskClients, 'did', staticmethod(more.append)):
                c, (r,) = asyncio.run(execute(g, did.append, desktop(arrow('Left', presses=3), row[1], row[2])))
            assert sum(more) == min(most, 5) - 1, (most, more)
            if most > 5:
                assert 'retry' not in r['data'] and len(c.sent) == 1
            else:
                assert f'Of these 5 keys {most} were pressed' in r['data']['retry'] and f'Not done: {left}.' in r['data']['retry'] and (not last or f'the last one was {last}' in r['data']['retry']), r['data']
    print('Arrow keys: in one go only where they move something, each counted, a broken row said key by key')


def test_went():
    """How many keys and clicks a call was: what counts is what was sent, not the calls."""
    g = guard.Guard([])
    arrow = lambda name, **more: dict(ENTER, key=name, **more)
    double, five = dict(CLICK, count=2), [arrow(k) for k in ('Left', 'Up', 'Right', 'Down', 'Left')]
    for actions, most, more in ((five, 99, 4), ([arrow('Left', presses=5)], 99, 4), ([arrow('Left', presses=5), CLICK], 99, 5), ([CLICK], 99, None), ([double], 99, None), ([dict(TYPE, text='A long line.' * 40)], 99, None),
                                ([dict(TYPE, text='a\nb\nc'), arrow('Left')], 99, 1), (five, 3, 2), (five, 1, None), (five, 0, -1)):
        said = []

        class Some(TestClients):
            async def _request(self, *args, **options):
                reply = await super()._request(*args, **options)
                if len(self.sent) > most:
                    reply['data']['results'] = [dict(dispatched=False) for _ in reply['data']['results']]
                return reply
        with patch.object(sys.modules[__name__], 'TestClients', Some), patch.object(DeskClients, 'did', staticmethod(said.append)), patch.object(guard.Guard, 'look', lambda *a: None), patch.object(guard.Guard, 'web_control', lambda self: True):
            asyncio.run(execute(g, lambda a: None, desktop(*actions)))
        assert said == [more] * (more is not None), (actions[:2], most, said)
    # The controller says “unknown” when the person came right behind a key: it was pressed. Turned down before anything was sent: none.
    for reply, more in ((dict(dispatched=False, execution=dict(status='unknown', emitted_event_count=2)), None), (dict(dispatched=False, execution=dict(status='failed', emitted_event_count=None)), -1)):
        said = []

        class Late(TestClients):
            async def _request(self, *args, **options):
                answer = await super()._request(*args, **options)
                return dict(answer, data=dict(answer['data'], results=[reply]))
        with patch.object(sys.modules[__name__], 'TestClients', Late), patch.object(DeskClients, 'did', staticmethod(said.append)):
            asyncio.run(execute(g, lambda a: None, desktop(five[0])))
        assert said == [more] * (more is not None), said
    print('Counted: keys and clicks that were sent, one for a text or a double click')


def test_halted():
    """A takeover between two key presses: up to three short ones are still done, otherwise the model is told by name what was done and what was not."""
    from noca_desk import brief
    nine, right = dict(ENTER, key='9'), dict(ENTER, key='Right')

    def go(want, app, *actions):
        g = guard.Guard()

        def act(a):
            if a.get('key') == '9':
                g.want = want
        with patch.object(guard, 'window', return_value=dict(app=app, title='x')):
            c, (r,) = asyncio.run(execute(g, act, desktop(*actions)))
        return len([a for s in c.sent for a in s['actions']]), r['data']
    done, r = go('pause', 'mousepad', nine, ENTER)
    assert done == 2 and 'retry' not in r, r                      # not a 9 without its Return
    assert go('pause', 'mousepad', nine, right, right, right)[0] == 4
    for want, app, rest, made in (('stop', 'mousepad', [ENTER], 1), ('pause', 'mousepad', [ENTER, dict(TYPE, text='5')], 1), ('pause', 'mousepad', [right] * 4, 1), ('pause', 'mousepad', [dict(right, presses=9)], 1)):
        done, r = go(want, app, dict(TYPE, text='8'), nine, *rest)
        assert done == made + 1 and r['completed_actions'] == 2 and r['stopped_at'] == 3, (want, rest, done, r)
        assert f'requested a {want}. Completed 2 actions, the last one was key_press "9". Stopped before action 3. Not done: {brief(rest[0])}' in r['retry'] and 'do not repeat' in r['retry'], r
    assert [brief(a) for a in (CLICK, CTRL_A, dict(TYPE, text=zh.CHARACTER * 50))] == ['click', 'hotkey "ctrl+a"', 'type_text "%s"' % (zh.CHARACTER * 20)]


def test_names():
    """A file name that is almost the user's is sent back once."""
    from noca_desk import mistyped
    task = zh.TASK
    for text, wrong in ((zh.WRONG_PATH, (zh.WRONG_NAME, zh.NAME)), (zh.PATH, None), (zh.DIFFERENT_NUMBER, None), (zh.MISSPELLED_NOTES, (zh.MISSPELLED_NOTES, zh.NOTES)), (zh.DOC, None),
                        (zh.PDF, None), (zh.SHOPPING, None), ('a2.csv', None), ('3.14 and 1.5', None), ('An ordinary sentence.', None), ('b.txt', None)):
        assert mistyped(task, text) == wrong, (text, mistyped(task, text))
    for task_, text, wrong in ((zh.TRANSLATE, 'report.docx', 0), (zh.TRANSLATE, 'repost.docx', 1), (zh.TRANSLATE, 'report2.docx', 0), (zh.FORMAT, zh.REPORT, 0), (zh.SAVE_AS, zh.ORDINAL, 0), (zh.SAVE_AS, zh.WRONG_NAME, 1),
                               (zh.CHECK_SALES, zh.WRONG_SALES, 1), (zh.EXPORT, zh.WRONG_EXPORT, 0), (zh.OPEN_URL, 'http://example.com', 0)):
        assert bool(mistyped(task_, text)) == bool(wrong), (task_, text, mistyped(task_, text))
    assert mistyped('', zh.WRONG_NAME) is None and mistyped('Run a task', zh.WRONG_NAME) is None
    g = guard.Guard()
    g.task, g.typed, call = task, set(), desktop(CTRL_A, dict(TYPE, text=zh.WRONG_PATH), ENTER)
    with patch.object(guard, 'window', return_value=dict(app='mousepad', title='x')):
        c, (r,) = asyncio.run(execute(g, lambda a: None, call))
        assert not c.sent and zh.CORRECTION in r['data']['retry'], r
        c, (r,) = asyncio.run(execute(g, lambda a: None, call))
        assert c.sent and 'retry' not in r['data'], r


def test_progress():
    g = guard.Guard(['contract.txt'])
    g.kept.take, g.kept.put_back = lambda: None, lambda *args: []
    done, broken = dict(dispatched=True), dict(dispatched=True, error=dict(code='timeout'))
    g.browser.focused = lambda: box(filled=next(growing))
    for results, count, words in (([broken], 2, 'may be there'), ([done, done, broken], 4, 'may be there'),
                                  ([done, dict(dispatched=False), dict(dispatched=False)], 3, 'not typed to its end')):
        replies = [dict(ok=True, data=dict(transaction_id='t', final_successor_state_id='n', results=r)) for r in ([done], [done], [done], results)]
        growing = ([9, n, 0] for n in range(99))
        with patch.object(TestClients, '_request', side_effect=replies):
            _, (r,) = asyncio.run(execute(g, lambda a: None, desktop(TYPE, dict(TYPE, text=zh.THREE_LINES))))
            assert f'first {count} characters' in r['data']['retry'] and words in r['data']['retry'], r
            assert r['data']['stopped_at'] == 2 and r['data']['completed_actions'] == 1
    # Nothing of the text is there: the controller's own report says it all.
    failed = dict(ok=True, data=dict(transaction_id='t', final_successor_state_id='n', results=[broken]))
    growing = ([9, n, 0] for n in range(99))
    with patch.object(TestClients, '_request', return_value=failed) as send:
        _, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(TYPE, text=zh.TWO_LINES))))
        assert send.call_count == 1 and 'retry' not in r['data']
    with patch.object(guard, 'window', return_value=dict(app='xfce4-terminal')):
        script = '\n'.join(f'echo {n}' for n in range(60))
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(TYPE, dict(TYPE, text=script), TYPE)))
        assert len(c.sent) == 121 and 'retry' not in r['data'] and len(r['data']['previous_actions']) == 2
        c, (r,) = asyncio.run(execute(g, lambda a: setattr(g, 'want', 'pause' if a['text'] == 'echo 24' else None), desktop(dict(TYPE, text=script))))
        g.want = None
        n = len(script.split('echo 25')[0]) - 1
        assert f'first {n} characters' in r['data']['retry'] and 'echo 24"' in r['data']['retry'] and '"\\necho 25' in r['data']['retry']
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(TYPE, text='\n' * 2100))))
        assert len(c.sent) == 2000 and '2000 characters' in r['data']['retry']
        # The click may have changed the focus, so the terminal is judged late. All of the command must still be seen.
        for text in ('rm \\\ncontract.txt\n', 'ls\ngit push\n'):
            c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(CLICK, dict(TYPE, text=text))))
            assert len(c.sent) == 1 and r['data']['stopped_at'] == 2 and 'just this action' in r['data']['retry']
        c = TestClients(g, lambda a: None)
        asyncio.run(c.request('computer', 'POST', '/actions', data=desktop(dict(TYPE, text='ls\nxdotool key Return'))[1], mutating=True))
        assert not c.sent and c.refusals


def test_long_text():
    """Nobody can take over in the middle of a transaction, so none may type for much longer than a second."""
    g = guard.Guard()
    chinese, english, slow = zh.LONG_TEXT * 170, 'some words here ' * 100, dict(TYPE, text=zh.SLOW * 60, interval_ms=200)
    texts = lambda c: [''.join(a.get('text', '') for a in d['actions']) for d in c.sent]
    for app in ('mousepad', 'libreoffice-writer', 'chromium', ''):
        with patch.object(guard, 'window', return_value=dict(app=app)):
            for current in (box(), box(nearby='Search')):
                g.browser.focused = lambda: dict(current)
                for a, least, most in ((dict(TYPE, text=chinese), 60, 80), (dict(TYPE, text=english), 400, 500), (slow, 4, 5)):
                    c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(TYPE, a, TYPE)))
                    parts = texts(c)[1:-1]
                    assert ''.join(parts) == a['text'] and 'retry' not in r['data']
                    assert all(least <= len(t) <= most for t in parts[:-1]), (app, [len(t) for t in parts])
                    assert a['text'] != english or all(t.endswith(' ') for t in parts)
                    assert [h['action'] for h in r['data']['previous_actions']] == [1, 2]
            c, (r,) = asyncio.run(execute(g, lambda a: setattr(g, 'want', 'pause' if len(a['text']) > 9 else None), desktop(TYPE, dict(TYPE, text=chinese))))
            g.want = None
            assert len(c.sent) == 2 and f'first {len(texts(c)[1])} characters' in r['data']['retry'] and r['data']['completed_actions'] == 1
    # Another window comes to the front in the middle of a text: the rest is not meant for it.
    for app, other in (('mousepad', 'xfce4-terminal'), ('mousepad', 'chromium'), ('chromium', 'mousepad')):
        front = [app]
        with patch.object(guard, 'window', side_effect=lambda *a: dict(app=front[0])):
            c, (r,) = asyncio.run(execute(g, lambda a: front.__setitem__(0, other), desktop(dict(TYPE, text=chinese))))
            assert len(c.sent) == 1 and f'first {len(texts(c)[0])} characters' in r['data']['retry'], (app, other, len(c.sent))
    # Several short lines of a draft go together, a long one is cut.
    current = box()
    short, long = zh.SHORT_LINE * 8 + zh.END, 'x' * 700 + '\n' + zh.CHARACTER * 100
    for text, count in ((short, 3), (long, 5), ('a\n' * 40 + 'b', 6)):
        c, (r,) = asyncio.run(execute(g, writing(current), desktop(dict(TYPE, text=text))))
        assert keys(c) == text.replace('\n', '⏎') and 'retry' not in r['data']
        assert len(c.sent) == count and all(len(d['actions']) <= 20 for d in c.sent)
    # A table row by row: what is short goes together, up to a second.
    with patch.object(guard, 'window', return_value=dict(app='libreoffice-calc')):
        cells = [dict(TYPE, text=zh.HEADINGS), TAB] * 9 + [dict(TYPE, text=chinese), ENTER]
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(*cells)))
        assert ''.join(texts(c)) == zh.HEADINGS * 9 + chinese and 'retry' not in r['data']
        assert [len(d['actions']) for d in c.sent][0] == 18 and r['data']['previous_actions'][0]['action'] == 18
        assert all(len(t) <= 80 for t in texts(c)) and c.sent[-1]['actions'] == [ENTER]
        c, _ = asyncio.run(execute(g, lambda a: None, desktop(dict(TYPE, text=chinese), TAB)))
        assert all(len(t) <= 80 for t in texts(c)) and c.sent[-1]['actions'] == [TAB]
    # All of a command is looked at before it is typed.
    with patch.object(guard, 'window', return_value=dict(app='xfce4-terminal')):
        c, _ = asyncio.run(execute(g, lambda a: None, desktop(dict(TYPE, text='echo ' + chinese))))
        assert len(c.sent) == 1


def test():
    g = guard.Guard()
    safe, pay, send = map(button, ('Search', 'Pay', 'Comment'))
    for first in (CLICK, TAB, dict(TAB, key='Right'), dict(CLICK, action='scroll', direction='down', amount=3), dict(TYPE, text='a\t'),
                  dict(CTRL_A, keys=['Ctrl', 'Tab']), dict(CTRL_A, keys=['Alt', 'Tab'])):
        for last in (ENTER, SPACE, CLICK, dict(TYPE, text='x\ny'), dict(TYPE, text='a b')):
            current = safe
            g.browser.point = lambda x, y: current
            g.browser.focused = lambda: current

            def act(a):
                nonlocal current
                current = pay

            c, (response,) = asyncio.run(execute(g, act, desktop(first, last)))
            assert response['data']['stopped_at'] == 2, (first, last, response)
            assert not c.submissions and 'separate call' in response['data']['retry']
    for a in (dict(CLICK, count=2), dict(ENTER, presses=2), dict(TYPE, text='a\t\n'), dict(TYPE, text='a\t ')):
        current = safe
        c, (response,) = asyncio.run(execute(g, act, desktop(a)))
        assert response['data']['stopped_at'] == 1 and not c.submissions
    # Double clicks on web controls act twice. In text, and in other programs, timing is part of the gesture.
    for tag, attrs in [('button', {}), ('a', {}), ('input', {'type': 'submit'}), ('div', {'clickable': True})]:
        current = dict(safe, tag=tag, type='') | attrs
        c, (r,) = asyncio.run(execute(g, act, desktop(dict(CLICK, count=2))))
        assert len(c.sent) == 1 and c.sent[0]['actions'][0]['count'] == 1 and r['data']['stopped_at'] == 1
    for tag in ('p', 'input', 'textarea', 'canvas', 'body'):
        current = dict(safe, tag=tag, type='')
        for count in (2, 3):
            a = dict(CLICK, count=count)
            c, _ = asyncio.run(execute(g, lambda a: None, desktop(a)))
            assert len(c.sent) == 1 and c.sent[0]['actions'] == [a], (tag, count)
    for key in ('Down', 'Backspace', 'Tab', 'PageDown', 'Esc', 'Delete'):
        a = dict(ENTER, key=key, presses=30)
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(a)))
        assert len(c.sent) == 1 and c.sent[0]['actions'] == [a] and 'retry' not in r['data'], key
    for key in ('Enter', 'Return', 'KP_Enter', 'Space'):
        current = safe
        c, (r,) = asyncio.run(execute(g, act, desktop(dict(ENTER, key=key, presses=2))))
        assert len(c.sent) == 1 and c.sent[0]['actions'][0]['presses'] == 1 and r['data']['stopped_at'] == 1
    # The controller accepts whitespace around key names, and a single blank means Space.
    current = pay
    for key in (' ', ' space ', 'Enter ', ' enter', ' Return ', 'KP_Enter', 'Linefeed'):
        hold = dict(ENTER, action='hold_key', key=key, duration_ms=1400)
        for action in (dict(ENTER, key=key), dict(CTRL_A, keys=['Control_L', key]), hold):
            assert g.check(*desktop(action)), (key, action)
        assert len(list(g.batches([dict(ENTER, key=key, presses=2)]))) == 2
        g.permits.add(g.judge_page(pay)['key'])
        c, _ = asyncio.run(execute(g, lambda a: None, desktop(hold)))
        assert c.sent[0]['actions'] == [dict(ENTER, key=key, presses=1)] and len(c.submissions) == 1
    for item in (dict(safe, tag='canvas'), dict(safe, tag='p'), dict(safe, tag='input', type='text')):
        current = item
        hold = dict(ENTER, action='hold_key', key='Space', duration_ms=1400)
        c, _ = asyncio.run(execute(g, lambda a: None, desktop(hold)))
        assert c.sent[0]['actions'] == [hold]
    current = dict(safe, tag='textarea', action='/compose')
    hold = dict(ENTER, action='hold_key', duration_ms=1400)
    c, _ = asyncio.run(execute(g, lambda a: None, desktop(hold)))
    assert c.sent[0]['actions'] == [hold]
    current = safe
    g.refs['s', '@e7'] = 'Details'
    # Pressing by number freezes a program that opens a dialog: nothing is sent, and nobody is asked, whatever its name is.
    number = dict(target=dict(ref='@e7'))
    for name in ('Details', zh.DELETE, zh.SEND):
        g.refs['s', '@e7'] = name
        for actions in ([dict(CLICK, **number)], [dict(CLICK, count=2, **number)], [dict(action='press', **number)], [dict(action='focus', **number), dict(action='press', **number)],
                        *([dict(action=a, **number)] for a in ('invoke', 'select', 'expand', 'collapse', 'increment', 'decrement')), [dict(action='scroll', direction='down', amount=3, **number)]):
            assert not g.check('computer_action', objects(dict(state_id='s', actions=actions))) and not g.handing, actions
            c, (r,) = asyncio.run(execute(g, act, desktop(*actions)))
            assert not c.sent and not c.submissions and r['data']['retry'] == BY_NUMBER and r['data']['completed_actions'] == 0, actions
    c, (r,) = asyncio.run(execute(g, act, desktop(dict(action='focus', **number))))
    assert len(c.sent) == 1 and 'retry' not in r['data']
    current = safe
    # State ids change between groups. Only an unchanged capture geometry lets us reuse pixels.
    pixel = dict(CLICK, target=dict(point=dict(x=9, y=8, space='capture_px')))
    original = g.shots['s'] = (4, 6, 1, 1, 800, 600)
    for successor in (original, (5, 6, 1, 1, 800, 600), (4, 6, 1, 1, 700, 600), None):
        g.shots['1'] = successor
        lost = dict(state_id='another', actions=[pixel])      # goes back to the model, the controller hears nothing, nobody is asked
        c, (r,) = asyncio.run(execute(g, lambda a: None, ('computer_action', lost)))
        assert not c.sent and r['data']['retry'] == OLD_PICTURE and r['data']['completed_actions'] == 0
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(TAB, pixel)))
        assert len(c.sent) == (2 if original == successor else 1)
        if original != successor:
            assert 'screen' in r['data']['retry'] and r['data']['stopped_at'] == 2
    g.refs['s', '@e7'] = g.refs['1', '@e7'] = 'Search'
    c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(action='focus', **number), dict(action='set_text', text='a', **number))))
    assert len(c.sent) == 1 and 'snapshot' in r['data']['retry']
    for want in ('pause', 'stop'):
        c, (r,) = asyncio.run(execute(g, lambda a: setattr(g, 'want', want), desktop(TAB, TAB, TAB, TAB, TAB)))
        assert len(c.sent) == 1 and 'user' in r['data']['retry'] and want in r['data']['retry']
        assert r['data']['completed_actions'] == 1 and r['data']['stopped_at'] == 2
        g.want = None
    # What is left is done before a pause, but a question about it still comes first.
    with patch.object(g, 'check', lambda *_: g.want == 'pause'):
        c, (r,) = asyncio.run(execute(g, lambda a: setattr(g, 'want', 'pause'), desktop(TAB, TAB)))
        assert len(c.sent) == 1 and r['data']['completed_actions'] == 1 and r['data']['stopped_at'] == 2
        g.want = None
    # The request can also arrive while the second target is still being inspected.
    def checking(x, y):
        if getattr(g, 'first_done', False):
            g.want = 'pause'
        return safe
    with patch.object(g.browser, 'point', checking):
        c, (r,) = asyncio.run(execute(g, lambda a: setattr(g, 'first_done', True), desktop(TAB, CLICK, TAB, TAB, TAB)))
        assert len(c.sent) == 1 and 'pause' in r['data']['retry']
        g.want = None
    # Drag endpoints, including regions, refer to the original capture too.
    area = dict(region=dict(x=1, y=2, width=10, height=10, space='capture_px'))
    drag = {'action': 'drag', 'from': CLICK['target'], 'to': area}
    c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(TAB, drag)))
    assert len(c.sent) == 1 and 'screen' in r['data']['retry']
    for second in (pay, send):
        current = send
        g.permits.add(g.judge_page(send)['key'])
        c, (response,) = asyncio.run(execute(g, lambda a: act(a) if second == pay else None, desktop(CLICK, CLICK)))
        assert response['data']['completed_actions'] == len(c.sent) == len(c.submissions) == 1
    # Allowed, but the button was gone when its turn came. A later press, or one after a Tab, is not what was allowed.
    check = g.check
    for a, item, other, turn, count in ((dict(ENTER, presses=2), pay, safe, 1, 1), (dict(TYPE, text='a\n\tb\n'), box('input'), box('input', 'Search'), 2, 4)):
        line, turns = desktop(a), []
        g.browser.focused = lambda: item
        g.permits.add(g.judge(*line)['key'])
        with patch.object(g, 'check', lambda tool, args: turns.append(args.get('pixels')) or check(tool, args)), \
                patch.object(g.browser, 'focused', lambda: other if turns.count(True) == turn else item):
            c, (r,) = asyncio.run(execute(g, lambda a: None, line))
            assert len(c.sent) == count and not c.submissions and r['data']['stopped_at'] == 1
    g.browser.focused = lambda: current
    # Multiple spaces can trigger more than one click when the button retains the focus.
    current = send
    g.permits.add(g.judge_page(send)['key'])
    c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(TYPE, text='a b c'))))
    assert sum(a['text'].count(' ') for data in c.sent for a in data['actions']) == 1
    assert len(c.submissions) == 1 and r['data']['stopped_at'] == 1
    current = safe
    c, (r,) = asyncio.run(execute(g, act, desktop(dict(CTRL_A, keys=['Ctrl', 'L']), TYPE, ENTER)))
    assert r['data']['stopped_at'] == 3 and not c.submissions
    # Siblings share a validation phase. Changing the page changes the meaning of the same number.
    current = safe
    g.browser.node = lambda index: [current]
    by_number = 'browser', dict(command='click', index=3)
    c, _ = asyncio.run(execute(g, act, by_number, by_number))
    assert len(c.sent) == 1 and not c.submissions
    current = send
    g.permits.add(g.judge_page(send)['key'])
    c, _ = asyncio.run(execute(g, act, by_number, ('computer', dict(action='screenshot'))))
    assert len(c.submissions) == 1 and 'Comment' in c.submissions[0]
    # Both calls were deferred by NOCA, but only one prompt was shown, so the second has no permit.
    current = send
    g.permits.update((g.judge_page(send)['key'], g.judge_page(pay)['key']))
    c, r = asyncio.run(execute(g, act, by_number, by_number))
    assert len(c.sent) == len(c.submissions) == 1 and 'retry' in r[1]
    current = safe
    for actions in ([CTRL_A, TYPE], [TYPE, TYPE], [TYPE, ENTER], [CLICK, TYPE], [CLICK, TYPE] * 5):
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(*actions)))
        assert 'retry' not in r['data'] and not c.submissions
    with patch.object(guard, 'window', return_value=dict(app='xfce4-terminal')):
        assert len(list(g.batches([TYPE, dict(ENTER, key=' Return ')]))) == 1
        c, _ = asyncio.run(execute(g, lambda a: None, desktop(TYPE), ('computer', dict(action='screenshot'))))
        assert g.typed == TYPE['text'] and not c.submissions
        assert g.check(*desktop(dict(TYPE, text='git push'), ENTER))
    for app, actions in (('xfce4-terminal', [dict(TYPE, text='git push'), ENTER]), ('thunar', [dict(ENTER, key='Delete')])):
        g = guard.Guard(['invoice'])
        g.kept.take, g.kept.put_back = lambda: None, lambda *args: []
        win = dict(app='libreoffice', title='')
        with patch.object(guard, 'window', return_value=win):
            c, (r,) = asyncio.run(execute(g, lambda a: win.update(app=app), desktop(CLICK, *actions)))
            assert len(c.sent) == 1 and r['data']['stopped_at'] == 2
    restored = []
    g.kept.put_back = lambda *args: restored.extend(a for a in args if a) or []   # before a call nothing is allowed yet
    with patch.object(guard, 'window', return_value=dict(app='thunar', title='Files')):
        delete = dict(ENTER, key='Delete')
        g.permits.add(g.judge(*desktop(delete))['key'])
        c, _ = asyncio.run(execute(g, lambda a: None, desktop(delete, TAB)))
        assert not c.submissions and restored == [['invoice']]   # deleting a file hands nothing in
        g.permits.add(g.judge(*desktop(delete))['key'])
        c, (r,) = asyncio.run(execute(g, lambda a: None, desktop(dict(delete, presses=2))))
        assert len(c.sent) == 1 and c.sent[0]['actions'][0]['presses'] == 1 and r['data']['stopped_at'] == 1
    with patch.object(guard, 'window', return_value=dict(app='libreoffice-calc')):
        assert len(list(g.batches([TYPE, dict(TAB, key=' Tab '), TYPE, dict(ENTER, key=' enter')]))) == 1
        for a in (dict(CLICK, count=2), dict(CLICK, count=3), dict(ENTER, presses=30),
                  dict(ENTER, action='hold_key', duration_ms=1000)):
            c, _ = asyncio.run(execute(g, lambda a: None, desktop(a)))
            assert len(c.sent) == 1 and c.sent[0]['actions'] == [a]
        c, _ = asyncio.run(execute(g, lambda a: None, desktop(TYPE, TAB, TYPE, ENTER)))
        assert len(c.sent) == 1
    print('NOCA: batch boundaries, approval reuse, sibling records, terminal, files and office OK')


def test_browser(g, tab, cross, view, js, corner):
    """Run the real hook sequence. Dispatch only the actions that actually reach the controller, into Chromium."""
    g.task = 'Write on shop.test with an embedded frame from embed.test'   # on any other site a draft is asked about, see sites_test.py
    for target, (left, top) in [(tab, (0, 0)), (cross, corner)]:
        js(target, """window.chat = document.createElement('form')
            chat.style = 'position:fixed;left:0;top:0;background:white;z-index:100'
            chat.innerHTML = '<input style="width:100px;height:30px"><button>Comment</button>'
            window.sent = 0; chat.onsubmit = e => { e.preventDefault(); sent++ }
            document.body.append(chat); chat.firstChild.focus()""")
        # Start on an unrelated control. Let the first click change the focus in the actual renderer.
        js(target, """window.safe = document.createElement('button')
            safe.textContent='Play';document.body.append(safe);safe.focus()""")
        x, y = left + 12, top + 11
        point = dict(x=view['x'] + x * view['scale'], y=view['y'] + y * view['scale'], space='desktop_px')
        click = dict(action='click', target=dict(point=point))

        def perform(a):
            if a['action'] == 'click':
                for event in ('mousePressed', 'mouseReleased'):
                    g.browser.ask(tab, ('Input.dispatchMouseEvent', dict(type=event, x=x, y=y, button='left', clickCount=1)))
            elif a == ENTER or a.get('text') == '\n' or a.get('keys') == ['shift', 'enter']:
                for event in ('keyDown', 'keyUp'):
                    g.browser.ask(tab, ('Input.dispatchKeyEvent', dict(type=event, key='Enter', windowsVirtualKeyCode=13,
                                                                      modifiers=8 if 'keys' in a else 0,
                                                                      text='\r' if event == 'keyDown' else '')))
            else:
                g.browser.ask(tab, ('Input.insertText', dict(text=a['text'])))

        for actions in ([click, ENTER], [click, TYPE, ENTER], [click, dict(TYPE, text='hi\n')]):
            js(target, 'safe.focus()')
            c, (r,) = asyncio.run(execute(g, perform, desktop(*actions)))
            assert 'retry' in r['data'] and not c.submissions
            assert js(target, 'document.activeElement === chat.firstChild && sent === 0')
        js(target, 'safe.focus()')
        c, _ = asyncio.run(execute(g, perform, desktop(click), desktop(ENTER)))
        assert len(c.sent) == 1 and js(target, 'sent') == 0
        # A new call on its own asks, and after approval the site actually gets exactly one submission.
        hit = g.judge(*desktop(ENTER))
        assert hit['kind'] == 'send'
        g.permits.add(hit['key'])
        c, _ = asyncio.run(execute(g, perform, desktop(ENTER)))
        assert len(c.submissions) == 1 and js(target, 'sent') == 1
        js(target, 'sent = 0; chat.firstChild.focus()')
        line = desktop(dict(TYPE, text='hello\n'))
        g.permits.add(g.judge(*line)['key'])
        c, _ = asyncio.run(execute(g, perform, line))
        assert len(c.submissions) == 1 and js(target, 'sent') == 1

        # A second click must be checked after the first changes this control into a payment button.
        js(target, """chat.innerHTML='<div role="button" style="width:130px;height:30px">Details</div>'
           chat.firstChild.onclick = e => { sent++; e.target.textContent='Pay now' }
           sent = 0""")
        c, (r,) = asyncio.run(execute(g, perform, desktop(dict(click, count=2))))
        assert js(target, 'sent') == 1 and r['data']['stopped_at'] == 1
        assert c.sent[0]['actions'][0]['count'] == 1

        # Lines typed into a chat: a click first, so nothing but the focus right before each key can tell what is right.
        lines = dict(TYPE, text='one\n\ntwo words here\nthree')
        js(target, '''chat.remove(); window.talk = document.createElement('section'); talk.style = chat.style.cssText
           document.body.append(talk)''')
        for tag in ('textarea', 'div contenteditable'):
            for caption, shift, text in (('Send', 'false', lines['text']), ('Run', 'true', 'x = 1\ny = 2\nx + y')):
                js(target, f'''talk.innerHTML = '<{tag} style="width:200px;height:120px"></{tag.split()[0]}><button type="button">{caption}</button>'
                   window.box = talk.firstChild; sent = 0; safe.focus()
                   box.onkeydown = e => {{ if (e.key === 'Enter' && e.shiftKey === {shift}) {{ e.preventDefault(); sent++ }} }}''')
                c, (r,) = asyncio.run(execute(g, perform, desktop(click, dict(lines, text=text))))
                assert 'retry' not in r['data'] and not c.submissions
                assert js(target, 'sent') == 0, (tag, caption)
                got = js(target, 'box.value ?? box.innerText').strip()
                assert [t for t in got.split('\n') if t] == [t for t in text.split('\n') if t], (tag, caption, got)
            # The same chat, 15 lines, whatever its editor makes of Shift+Enter. A page that sends then as well gets one line.
            fifteen = [f'line {n} of it' for n in range(15)]
            shift = "if (e.key !== 'Enter' || !e.shiftKey) return; e.preventDefault(); "
            send = "if (e.key !== 'Enter') return; sent++; "
            clear = "('value' in box ? box.value = '' : box.innerHTML = '<p><br></p>')"
            pages = {'': 0, send + 'e.preventDefault(); ' + clear: 1, send + clear: 1, send + 'e.preventDefault()': 1,
                     send + f'e.preventDefault(); setTimeout(() => {clear}, 200)': 1,
                     send + f'setTimeout(() => {clear}, 200)': 1,
                     send + 'const old = box; box = old.cloneNode(true); old.replaceWith(box); box.focus()': 1}
            if 'div' in tag:
                pages[shift + "if (!box.querySelector('p')) box.innerHTML = '<p>' + box.innerHTML + '</p>'; const p = document.createElement('p')"
                      "; p.append(document.createElement('br')); box.append(p); getSelection().collapse(p, 0)"] = 0
                pages[shift + r"box.style.whiteSpace = 'pre-wrap'; const t = box.textContent.replace(/\n$/, ''); box.textContent = t + '\n\n'"
                      "; getSelection().collapse(box.firstChild, t.length + 1)"] = 0
            tries = [(*page, fifteen, desktop(dict(TYPE, text='\n'.join(fifteen)))) for page in list(pages.items())[:None if target == tab else 2]]
            tries += [(*page, fifteen[:8], by_hand(fifteen[:8])) for page in list(pages.items())[:2]]
            for script, count, want, actions in tries:
                js(target, f'''talk.innerHTML = '<{tag} style="width:200px;height:120px"></{tag.split()[0]}><button type="button">Send</button>'
                   window.box = talk.firstChild; sent = 0; box.focus(); box.onkeydown = e => {{ {script} }}; 0''')
                c, (r,) = asyncio.run(execute(g, perform, actions))
                got = js(target, 'box.value ?? box.innerText')
                assert js(target, 'sent') == len(c.submissions) == count, (tag, script, js(target, 'sent'), got)
                if count:
                    assert keys(c) == fifteen[0] + '⏎' and 'did not start a new line' in r['data']['retry']
                else:
                    assert 'retry' not in r['data'] and [t for t in got.split('\n') if t.strip()] == want, (tag, script, got)
            js(target, f'''talk.innerHTML = '<{tag} style="width:200px;height:120px"></{tag.split()[0]}><button type="button">Send</button>'
               window.box = talk.firstChild; sent = 0; box.focus()
               box.onkeydown = e => {{ if (e.key === 'Enter' && !e.shiftKey) {{ e.preventDefault(); sent++ }} }}''')
            final = desktop(dict(TYPE, text='a\nb\n'))
            with patch.object(g, 'task', ''):
                assert g.check(*final) and g.asked['kind'] == 'fill' and not g.check(*desktop(dict(TYPE, text='a b')))
            assert g.check(*final) and not g.check(*desktop(dict(CTRL_A, keys=['shift', 'enter'])))
            c, (r,) = asyncio.run(execute(g, perform, desktop(click, *final[1]['actions'])))
            assert '3 characters' in r['data']['retry'] and js(target, 'sent') == 0
            g.permits.add(g.judge(*final)['key'])
            c, (r,) = asyncio.run(execute(g, perform, final))
            assert js(target, 'sent') == len(c.submissions) == 1 and c.submissions[0].startswith(zh.PRESS_ENTER)
        js(target, 'talk.remove(); safe.remove()')
    print('Chromium: comment form in page and iframe received only the separately approved submission, a chat no line of a draft')


if __name__ == '__main__':
    with patch.object(guard, 'window', return_value=dict(app='chromium', title='Browser')), patch.object(guard.Browser, 'boxes', return_value={}):
        test_box()
        test_one_number()
        test_at_the_screen()
        test_alert_words()
        asyncio.run(test_notices())
        test_alert_approval()
        test_alert_cancel()
        test_alert_again()
        test_screen_box()
        test_late_submission()
        test_box_late()
        test_stops()
        test_typing()
        sleep = asyncio.sleep
        with patch.object(asyncio, 'sleep', lambda _: sleep(0)):
            test_drafts()
            test_progress()
            test_halted()
            test_row()
            test_went()
            test_names()
            test_long_text()
        test()
