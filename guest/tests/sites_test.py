"""The user's text on web sites the task does not name: NOCA_KIT=<opt> python3 -B guest/tests/sites_test.py. Uses the real hooks, no browser."""
import sys
import asyncio
from base64 import b64encode
import hashlib
import os
from pathlib import Path
import re
from types import SimpleNamespace
from unittest.mock import patch

from batch import CLICK, CTRL_A, SHIFT_ENTER, TYPE, box, button, desktop, execute, guard, writing
import daemon
import noca_desk

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_sites as zh

LETTER = 'Hi, two visitors are driving in next Wednesday.\nWhere should they park?\nThanks'
LONG = 'Two visitors are driving in next Wednesday. Where should they park? Do they need a permit, and how much does overnight parking cost?'
PUBLIC = 'https://www.ilovenote.example/new?x=1'

TOKEN = b64encode(hashlib.sha512(b'1').digest() * 3).decode()   # with + and /, as such things are


def fresh(url=PUBLIC, task='Draft this letter', **more):
    g = guard.Guard()
    g.task = task
    field = box(nearby='', url=url, **more)
    g.browser.node = lambda _: [field]
    g.browser.focused = lambda: field
    return g, field


def fill(text):
    return 'browser', dict(command='input', index=3, text=text)


def paste(*keys):
    return desktop(dict(CTRL_A, keys=list(keys)))


def test_when():
    ways = [fill, lambda t: desktop(dict(TYPE, text=t)), lambda t: desktop(dict(action='clipboard_write_and_paste', content=dict(data=t, decoded_bytes=len(t.encode())), target=dict(focused=True)))]
    unseen = [('browser', dict(command='paste', index=3)), paste('ctrl', 'v'), paste('Control_L', 'V'), paste('shift', 'Insert')]
    assert len(LONG) >= 60 > len(LONG[:59])
    for more in ({}, dict(tag='div'), dict(tag='input', type='text')):
        for call in [way(text) for way in ways for text in (LETTER, LONG, 'a\nb')] + unseen:
            g, _ = fresh(**more)
            assert g.check(*call) and g.asked['kind'] == 'fill', call
            for url, task in (('http://localhost:8088/chat', ''), ('http://127.0.0.1/x', ''), ('http://10.0.2.2:18790/', ''), ('http://192.168.1.4/', ''), ('http://[::1]:80/', ''),
                              ('http://nas/', ''), ('http://printer.local/', ''), ('file:///home/user/a.html', ''), ('data:text/html,x', ''),
                              (PUBLIC, 'Paste the letter into www.ilovenote.example'), (PUBLIC, 'Open https://ilovenote.example/new and finish the letter'),
                              (PUBLIC, zh.PASTE_TASK), (PUBLIC, zh.OPEN_TASK), (PUBLIC, zh.WRITE_TASK)):
                g, _ = fresh(url, task, **more)
                assert not g.check(*call), (url, task, call)
            for task in ('Use note.example', 'Use mail.ilovenote.example', 'Use ilovenote.test'):
                g, _ = fresh(task=task, **more)
                assert g.check(*call), task
        # A search, a name, a date. Also one after the other in the same box, each in place of the one before.
        g, field = fresh(**more)
        for short in ('visitor parking fees', 'Alex', '2027-01-05', LONG[:59], LONG[:59]):
            assert not g.check(*fill(short))
            asyncio.run(execute(g, writing(field), desktop(dict(TYPE, text=short, replace=True))))
            asyncio.run(execute(g, writing(field), desktop(CTRL_A, dict(TYPE, text=short))))
    g, _ = fresh('about:srcdoc')   # a frame without an address belongs to the page around it
    g.browser.recent = PUBLIC
    assert g.check(*fill(LETTER))
    g, _ = fresh('http://localhost/', parents=[dict(url=PUBLIC)])
    assert not g.check(*fill(LETTER))


async def test_navigation():
    # Both tabs have control 3. One opens details and the other pays.
    g = guard.Guard()
    desk = object.__new__(noca_desk.DeskClients)
    desk.guard = g
    g.listed = '[3] View'
    browser = g.browser
    browser.tabs = lambda: [dict(type='page', id='shop', url=PUBLIC), dict(type='page', id='cash', url='https://cash.example')]
    browser.boxes = lambda: {}
    browser.ask = lambda tab, *args, **kw: dict(result=dict(value=dict(button('View' if tab['id'] == 'shop' else 'Pay $47'), offset=None)))
    click = 'browser', dict(command='click', index=3)
    for route in ('scroll_to_text', 'switch_tab', 'go_to_url', 'refresh'):
        browser.target, browser.recent = 'shop', PUBLIC
        assert not g.check(*click) and not g.waits
        async def send(*args):
            if route == 'scroll_to_text':
                return dict(result='found')
            # The request failed after switching tabs.
            assert not browser.target and not browser.recent
            raise TimeoutError
        with patch.object(noca_desk.ServiceClients, 'request', send):
            try:
                await desk._request('browser', 'POST', '/navigation/' + route)
                assert route == 'scroll_to_text'
            except TimeoutError:
                assert route != 'scroll_to_text'
        if route == 'scroll_to_text':
            assert not g.check(*click) and not g.waits and browser.target == 'shop'
        else:
            assert g.check(*click) and g.asked['kind'] == 'pay'


def test_frame_editor():
    # The old URL in the task must not authorize the new tab after a content-only read.
    for src in ('about:blank', 'about:srcdoc'):
        for last in ('', 'https://old.example/'):
            g, _ = fresh(src, task='Organize notes on old.example')
            g.browser.target, g.browser.recent = 'new', last
            g.browser.boxes = lambda: {}
            g.browser.tabs = lambda: [dict(type='page', id='old', url=last), dict(type='page', id='new', url=PUBLIC)]
            assert g.check(*fill(LONG)) and g.asked['kind'] == 'fill'
            assert 'www.ilovenote.example' in guard.question(g.asked) and zh.DISCLOSURE in guard.question(g.asked)


def test_pieces():
    """The same text line by line, in one call or in several."""
    lines = LETTER.split('\n')
    g, field = fresh()
    g.browser.point = lambda x, y: field
    c, (r,) = asyncio.run(execute(g, writing(field), desktop(CLICK, dict(TYPE, text=lines[0]), SHIFT_ENTER, dict(TYPE, text=lines[1]))))
    assert 'retry' in r['data'] and [a['action'] for d in c.sent for a in d['actions']] == ['click']   # not a character is there
    g, field = fresh()
    for call in (dict(TYPE, text=lines[0]), SHIFT_ENTER):
        c, _ = asyncio.run(execute(g, writing(field), desktop(call)))
        assert c.sent
    assert g.check(*desktop(dict(TYPE, text=lines[1])))
    field['filled'] = [0, 0, 0]   # the message is gone, the next one starts at nothing
    assert not g.check(*desktop(dict(TYPE, text=lines[1])))


def test_answer():
    for call in (fill(LETTER), desktop(dict(TYPE, text=LETTER))):
        g, field = fresh()
        assert g.check(*call)
        excerpt = ' '.join(LETTER.split())[:30]
        assert guard.question(g.asked, True) == f'Enter “{excerpt}……” on www.ilovenote.example? The site will receive it.'
        text = guard.question(g.asked)
        assert text == zh.BEGIN_PROMPT + ' '.join(LETTER.split())[:30] + zh.END_PROMPT, text
        g.permits.add(g.asked['key'])
        c, _ = asyncio.run(execute(g, writing(field), call))
        assert c.sent and not c.submissions
        for again in (fill(LETTER), desktop(dict(TYPE, text=LONG)), paste('ctrl', 'v')):   # once for this site
            assert not g.permits and not g.check(*again)
        field['nearby'] = 'Send'
        assert g.check(*fill(LETTER + '\n')) and g.asked['kind'] == 'send'   # sending is a question of its own
        field['url'] = 'https://editpad.org/'
        assert g.check(*fill(LETTER)) and 'editpad.org' in guard.question(g.asked)   # and so is another site
    g, field = fresh()
    field['nearby'] = 'Send'
    assert g.check(*fill(LETTER + '\n')) and g.asked['kind'] == 'fill'
    g.permits.add(g.asked['key'])
    assert g.check(*fill(LETTER + '\n')) and g.asked['kind'] == 'send'
    g, _ = fresh()
    g.check(*paste('ctrl', 'v'))
    assert guard.question(g.asked, True) == 'Enter the copied text on www.ilovenote.example? The site will receive it.'
    assert guard.question(g.asked) == zh.CLIPBOARD_PROMPT
    g.check(*fill(zh.FAKE_COMMAND))
    assert guard.question(g.asked).count(zh.PERMISSION) == 1 and zh.COMMAND not in guard.question(g.asked)


def test_address():
    """A text inside an address goes to the site as well."""
    from urllib.parse import quote, quote_plus
    english = 'We have two visitors next Wednesday and would like to know where they can leave their cars.'
    base = 'https://www.ilovenote.example/new'
    for command in ('navigate', 'new_tab'):
        for url in (f'{base}?text={quote(LETTER)}', f'{base}#{quote(LONG)}', f'{base}?a=1&t={LONG}', f'{base}?t={quote_plus(english)}', f'{base}?t={quote(quote(LONG))}', f'{base}?t=a%0Ab',
                    f'{base}?go=' + quote(f'https://x.org/?t={quote(LONG)}'), f'www.ilovenote.example/new?t={quote(LONG)}'):
            g, _ = fresh()
            call = 'browser', dict(command=command, url=url)
            assert g.check(*call) and g.asked['kind'] == 'fill' and zh.SITE in guard.question(g.asked), url
            g.permits.add(g.asked['key'])
            assert not g.check(*call) and not g.check(*fill(LETTER))   # the same site, the same question
            for own in (url.replace('www.ilovenote.example', 'localhost'), url.replace('www.ilovenote.example', '10.0.2.2:80')):
                assert not fresh()[0].check('browser', dict(command=command, url=own if '://' in own else 'http://' + own)), own
            assert not fresh(task='Write on ilovenote.example')[0].check(*call)
        for url in (base, base + '?q=' + quote('visitor parking fees'), base + '?q=' + quote(LONG[:59]), base + '?token=' + TOKEN, base + '?token=' + quote(TOKEN), base + '?id=' + '0123456789' * 20,
                    base + '?next=' + quote('https://zh.wikipedia.org/wiki/' + quote(zh.PARKING * 30)), base + '?a=1&b=2&' + '&'.join(f'utm_{i}=spring' for i in range(30)), 'https://zh.wikipedia.org/wiki/' + quote(zh.PARKING * 30)):
            assert not fresh()[0].check('browser', dict(command=command, url=url)), url


def test_files():
    """The browser's window for choosing a file."""
    path = dict(TYPE, text=zh.CONTRACT)
    enter, escape = dict(CTRL_A, action='key_press', key='Return'), dict(CTRL_A, action='key_press', key='Escape')
    del enter['keys'], escape['keys']
    open_, save = dict(app='chromium', title=zh.OPEN, picker=True), dict(app='chromium', title=zh.SAVE_AS)

    def at(url=PUBLIC, task='Convert the contract to PDF', win=open_):
        g, field = fresh(url, task, type='file')
        field['tag'] = 'input'
        g.browser.shown = lambda: [url]
        g.browser.point = lambda x, y: field
        return g, patch.object(guard, 'window', return_value=win)
    for actions, name in (([path], zh.QUOTED_CONTRACT), ([dict(CTRL_A)], zh.FILE), ([enter], zh.FILE), ([CLICK], zh.QUOTED_CONTRACT)):
        with patch.object(guard, 'reachable', return_value=zh.FILE_ROW):
            g, win = at()
            with win:
                assert g.check(*desktop(*actions)), actions
                item = 'a file' if name == zh.FILE else name
                assert guard.question(g.asked, True) == f'Upload {item} to www.ilovenote.example? The site will receive the file.'
                assert guard.question(g.asked) == zh.upload_prompt(name)
                assert not g.handing
                g.permits.add(g.asked['key'])
                c, _ = asyncio.run(execute(g, lambda a: None, desktop(*actions)))
                assert c.sent and not c.submissions and not g.permits
                assert not g.check(*desktop(path)) and not g.check(*desktop(enter))   # once for this site
            assert g.check(*fill(LETTER)) and g.asked['kind'] == 'fill'   # a text is another matter, and the other way round
            for more in (dict(url='http://localhost:8088/'), dict(url='http://192.168.1.4/'), dict(url='file:///a.html'), dict(task='Upload to ilovenote.example'), dict(win=save)):
                g, win = at(**more)
                with win:
                    assert not g.check(*desktop(*actions)), (actions, more)
    g, win = at()
    g.sites.add('www.ilovenote.example')
    with win:
        assert g.check(*desktop(path)) and not g.check(*desktop(escape))
        with patch.object(guard, 'reachable', return_value=zh.CANCEL):
            assert not g.check(*desktop(CLICK))
        g.browser.focused = lambda: dict(url='https://upload.example.org/', parents=[dict(url='http://localhost/')])   # a frame of another site in a page of one's own
        assert g.check(*desktop(path)) and 'upload.example.org' in guard.question(g.asked)


def test_search_box():
    """Pressing the magnifier is no question. Putting a letter into the search box still is."""
    for more in (dict(tag='textarea', type='', name='q', search=True, finds='said'), dict(tag='input', type='search', name='q', search=True, finds='said')):
        g, _ = fresh(**more)
        assert g.check(*fill(LETTER)) and g.asked['kind'] == 'fill', (more, g.asked)
        assert not fresh(**more)[0].check(*fill('Five years of prices for the ten largest stocks'))


def whole(text, files=(), previous=None):
    """The guard after NOCA was given what the daemon really makes of a task."""
    query = daemon.Desk.query(SimpleNamespace(task=dict(text=text, files=list(files), previous=previous)))
    desk = object.__new__(noca_desk.DeskOrchestrator)
    desk.guard = fresh()[0]

    async def run(self, *_):
        return query
    with patch.object(noca_desk.Orchestrator, 'run', run):
        assert asyncio.run(desk.run('1', query, 'sequential')) == query   # NOCA still gets all of it
    return desk.guard


def test_added():
    """What was put behind the task later names no site: the user may have said no to it there."""
    end = '\n\nSave outputs in the work folder with these exact names: letter.txt\n\nCompletion criteria:\n- Three lines'   # fullText() in real.ts
    asked = zh.REPLY
    later = '\n\nUser added: ' + asked
    failed = '\n\nPrevious submission failed review: Do not use www.ilovenote.example'
    for own, wanted in (('Draft this letter', True), ('Write it on ilovenote.example', False)):
        back = dict(text=own + later, files=['Letter.txt'], reason=zh.EXCLUDED)
        for more in (dict(text=own + end), dict(text=own + later + end), dict(text=own + failed + end), dict(text=own + failed + later + end), dict(text=own + end, files=['www.ilovenote.example']),
                     dict(text=own + end, previous=back), dict(text=own + end, previous=dict(back, text=own)), dict(text=own + later + end, files=['Letter.txt'], previous=back)):
            assert bool(whole(**more).check(*fill(LETTER))) == wanted, more
    assert whole(later).check(*fill(LETTER))   # with nothing in front of it
    # The wording above is what the back end writes.
    real = Path(os.environ.get('REAL_TS') or Path(__file__).resolve().parents[2] / 'src/backend/real/real.ts')
    source = real.read_text()
    put = re.findall(r'job\.text \+= `((?:\\n)*)([^$`]*)', source)
    assert len(put) == 2 and all(lines == r'\n\n' and noca_desk.ADDED.match(words) for lines, words in put), put
    assert '${job.text}' in source and any(prefix in source for prefix in
        (r'\n\nSave outputs in the work folder with these exact names:', zh.OUTPUTS))
    # What #earlier() puts behind it: work of others, answers, what was handed in before. All of that may name sites.
    site = 'www.ilovenote.example'
    # Saved jobs can still carry Chinese context from an earlier version.
    for words in (f'The app added the following context. These are not the user’s words:\n\nUse the answer from {site}',
                  f'Earlier user messages for context:\nDo not send anything to {site}', zh.earlier_result(site), zh.same_computer(site),
                  zh.other_computer(site), zh.repeated(site),
                  zh.ongoing(site), zh.queued(site), zh.context(site)):
        for own, wanted in (('Draft this letter', True), ('Write it on ilovenote.example', False)):
            for text in (f'{own}\n\n{words}', f'{own}{end}\n\n{words}'):
                assert bool(whole(text=text).check(*fill(LETTER))) == wanted, text
    # The backend now puts the context marker before all previous work.
    assert '...added([' in source and '...this.#earlier(job, at)' in source
    definitions = [path.read_text() for path in real.parent.glob('words*.ts')]
    markers = re.findall(r"""const ADDED = ['"](.*?)['"];""", '\n'.join(definitions) + '\n' + source)
    assert markers and all(noca_desk.ADDED.match(marker) for marker in markers), markers


def test_older():
    """What the daemon takes for files from before a task."""
    import json
    import tempfile
    with tempfile.TemporaryDirectory() as top:
        home = Path(top)
        for name in (zh.GIVEN_PATH, zh.OLD_PATH, zh.RECEIPT_PATH, zh.BILL, zh.HIDDEN, zh.DOCUMENT, zh.ARCHIVE):
            (home / name).parent.mkdir(parents=True, exist_ok=True)
            (home / name).write_text(name)
        desk = object.__new__(daemon.Desk)
        old = [zh.ARCHIVE]
        with patch.multiple(daemon, WORK=home / 'work', OLD=home / zh.PREVIOUS, THERE=home / 'there.json'), patch.object(daemon.Path, 'home', return_value=home), patch.object(daemon.Desk.files, '__defaults__', (home / 'work', 500)):
            first = desk.older([zh.GIVEN], {})
            assert sorted(first) == sorted([zh.OLD, zh.RECEIPT, zh.BILL, zh.DOCUMENT, *old]) and first[zh.OLD] == str(home / zh.OLD_PATH), first
            again = dict(text='Write a receipt', files=[zh.RECEIPT])
            assert zh.RECEIPT not in desk.older([zh.GIVEN], again) and zh.OLD in desk.older([zh.GIVEN], again)
            (home / 'work/draft.py').write_text('')   # its own from last time, but only sure if nothing else was done since
            for text, asked in (('Write a receipt', False), ('Another task', True)):
                (home / 'there.json').write_text(json.dumps(dict(task='1', text=text, files=first), ensure_ascii=False))
                rows = desk.older([zh.GIVEN], again)
                assert ('draft.py' in rows) == asked and zh.OLD in rows and zh.BILL in rows, rows
            (home / zh.WORK_DOWNLOADS).mkdir()
            (home / zh.WORK_BILL).write_text('')
            assert len(desk.older([], {})) == 8   # two of the same name are both on it
            # The whole way: a task begins, and this program starts anew in the middle of it.
            desk.task, desk.token, desk.guard = None, None, None
            desk.store = lambda: SimpleNamespace(list_tasks=lambda: [])
            desk.show = desk.begin = lambda *a, **k: None
            asyncio.run(desk.start(dict(id='t1', text='Organize downloads', files=[zh.GIVEN], look_only=True, model=dict(name='m', token='t'))))
            for _ in range(2):
                assert zh.BILL in desk.guard.there.held and desk.guard.user_files == {zh.GIVEN} and desk.guard.look_only and 'there' not in str(desk.task)
                desk.guard = None
                desk.ready()
            desk.task['id'] = 't2'   # the list of another task is not this one's
            desk.watchful()
            assert not desk.guard.there.files
        # Through NOCA's hooks: a file from before that some action deletes comes back and the model is told, one a person allowed stays away.
        bill = home / zh.BILL
        g = guard.Guard((), first)
        _, seen = asyncio.run(execute(g, lambda a: bill.unlink(), desktop(CLICK)))
        assert bill.read_text() == zh.BILL and zh.BILL in str(seen), seen
        delete = desktop(dict(action='key_press', key='Delete', target=dict(focused=True)))
        with patch.object(guard, 'window', return_value=dict(app='thunar', title=zh.DOWNLOADS)):
            assert g.check(*delete) and guard.question(g.asked) == zh.DELETE_PROMPT
            g.permits.add(g.asked['key'])
            asyncio.run(execute(g, lambda a: bill.unlink(), delete))
            assert not bill.exists() and not g.put_back()


def test_mail():
    for task in ('Email zhang@ilovenote.example', zh.ADDRESS_ADJACENT, 'a_b-c@mail.ilovenote.example'):
        assert fresh(task=task)[0].check(*fill(LETTER)), task
    assert not fresh(task=zh.ADDRESS_PUNCTUATION)[0].check(*fill(LETTER))


def test_curl():
    g, _ = fresh()
    for options in ('-d a=1', '-da=1', '-sd a=1', '-sF f=@a.txt', '-sSF f=@a.txt', '-sST a.txt', '-T a.txt', '-X POST', '-sXPOST', "-sX 'PUT'", '--data-binary @a.txt', '-o x -sd @a.txt'):
        assert g.check('terminal', dict(command='run', shell_command=f'curl {options} https://x.org/')) and g.asked['kind'] == 'send', options
    for options in ('', '-s', '-fsSL', '-sS -o a.html', '-sLO', '-I', '-H "Accept: text/html"', '-sX GET', '-D head.txt'):
        assert not g.check('terminal', dict(command='run', shell_command=f'curl {options} https://x.org/')), options


def test_no():
    """What the model is told, through NOCA's own way of handing over the answer."""
    from pydantic_ai import ToolDenied
    g, _ = fresh()
    desk = object.__new__(noca_desk.DeskOrchestrator)
    desk.guard, desk.results, desk.clients, desk.replan_reason = g, {}, SimpleNamespace(step=None), ''
    given = []

    async def batch(self, *_):
        given.append(noca_desk.executor.DeferredToolResults(approvals=dict(a=False, b=True)).approvals)
    with patch.object(noca_desk.Orchestrator, '_execute_batch', batch):
        g.check(*fill(LETTER))
        asyncio.run(desk._execute_batch([], None))
        with patch.object(g, 'look', return_value=dict(kind='upload', key='upload|x', label='')):
            g.check(*paste('ctrl', 'v'))
        asyncio.run(desk._execute_batch([], None))
        g.check('terminal', dict(command='run', shell_command='git push'))
        asyncio.run(desk._execute_batch([], None))
    assert given[0] == dict(a=ToolDenied(noca_desk.NOT_THERE['fill']), b=True) and given[1]['a'].message == noca_desk.NOT_THERE['upload'] and given[2] == dict(a=ToolDenied(), b=True), given

    async def run(self, *_):
        return self.guard.task
    with patch.object(noca_desk.Orchestrator, 'run', run):
        assert asyncio.run(desk.run('1', 'Use ilovenote.example', 'sequential')) == 'Use ilovenote.example'


with patch.object(guard, 'window', return_value=dict(app='chromium', title='Browser')):
    test_when()
    asyncio.run(test_navigation())
    test_frame_editor()
    test_pieces()
    test_answer()
    test_address()
    test_files()
    test_added()
    test_older()
    test_mail()
    test_curl()
    test_no()
    test_search_box()
print('sites: asked once for a site the task does not name, never for this computer, short entries or a named site')
