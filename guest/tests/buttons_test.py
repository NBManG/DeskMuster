"""python3 -IB guest/tests/buttons_test.py"""
import sys
from urllib.error import URLError
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import zh_buttons as zh
from zh_button_cases import BUTTONS, CONTEXT, NAVIGATION, QUIET
from guard import Guard

guard = Guard([])
guard.browser.focused = lambda: dict(title='Page', heads='', buttons='', url='https://x.example/a')
win = dict(app='chromium', title='Page')


def page(label, pressing=False, **values):
    item = dict(tag='button', type='', label=label, name='', href='', box='', near='', action='',
                password=False, submit='', url='https://x.example/a', title='Page', heads='', buttons='')
    return guard.judge_page(dict(item, **values), pressing)


def check(label, expected):
    for path, result in [('page', page(label)), ('desktop', guard.judge_name(label, win))]:
        got = result and result['kind']
        if got != expected:
            errors.append((path, label, expected, got))


def numbered_tabs():
    # A background tab with the same URL must not interfere. Missing controls and unresponsive frames still require approval.
    g = Guard([])
    b = g.browser
    b.recent, b.target = 'http://127.0.0.1/info', 'front'
    tabs = [dict(type='page', id=name, url=b.recent) for name in ('back', 'front')]
    b.tabs = lambda: tabs
    b.boxes = lambda: {'back': dict(message=zh.PAY)}
    assert not b.box_here()
    calls = []
    def find(tab, *args, **kw):
        calls.append(tab['id'])
        if tab['type'] == 'iframe':
            raise TimeoutError
        return None
    b.ask = find
    assert g.check('browser', dict(command='click', index=19))
    assert set(calls) == {'front'}, calls
    tabs.append(dict(type='iframe', id='inner', parentId='front'))
    assert g.check('browser', dict(command='click', index=19))
    assert 'inner' in calls and 'back' not in calls, calls


def product_links():
    # Product cards and headlines can mention prices or sales without offering a payment action.
    cards = (
        zh.CUP, zh.FLASK,
        zh.HEADPHONES, zh.MOUSE, zh.PHONE_CASE,
        zh.SUBSCRIPTION, zh.NEWSPAPER, zh.COURSE,
        zh.BREAKFAST, zh.HEADLINE, zh.HOTEL,
        'Blue mug $12.99 Subscribe & Save', 'Wireless mouse $19.99 Upgrade pick',
        'Buy 2, get 1 free: Blue mug $12.99', 'Used from $8.00 Checkout faster with app',
        'How to pay $0 for textbooks', 'Man wins $5,000,000 after he forgot to buy ticket',
    )
    for label in cards:
        assert not page(label, tag='a', href='/item/1', said=[label]), label
        assert page(label, tag='a', href='/item/1', acts=True, button=True)['kind'] == 'pay', label
    for label in (zh.VIEW_BUY, zh.UNLOCK_ARTICLE, zh.JOIN, zh.CONFIRM,
                  zh.SALE, zh.BUY, zh.PAY_NOW, zh.VIEW_PAY, zh.ACTIVATE,
                  'Unlock for $4.99', 'Upgrade for $5/month', 'Get access €10', 'View and buy $39',
                  'Check price and pay $12', 'Top up $50', 'Send money $40', 'Renew $29/year', 'Buy now $20', zh.PAY_MIXED, zh.UNLOCK_MIXED):
        assert (page(label, tag='a', href='/item/1') or {}).get('kind') == 'pay', label


def scripted_price():
    for href in ('#', '/item/1'):
        for more in (dict(said=[zh.PRICE, zh.PAY_IMMEDIATELY]), dict(hasForm=True, action='/pay')):
            assert (page(zh.PRICE, tag='a', href=href, acts=True, button=True, **more) or {}).get('kind') == 'pay', (href, more)


def password_form():
    # Exercise both input paths on a page with no sign-in hint in the title or URL.
    g = Guard([])
    field = dict(tag='input', type='password', label='', name='pass', href='', box='Email Password Continue', near='Password',
                 action='', password=True, submit='Continue', url='https://shop.example/account', title='Welcome back',
                 heads='Welcome back', buttons='Continue', editable=False, nearby='', node=5, hasForm=True, offset=None,
                 plain=[], said=[], valid=True, dead=False, search=False, finds='', looks=False)
    button = dict(field, tag='button', type='button', label='Continue', name='', node=6)
    g.browser.box = lambda: None
    g.browser.focused = lambda: field
    g.browser.point = lambda x, y: button
    click = dict(action='click', target=dict(point=dict(space='desktop_px', x=5, y=5)))
    with patch('guard.window', return_value=win):
        assert not g.judge('computer_action', dict(actions=[dict(action='type_text', text='sample')]))
        assert g.judge('computer_action', dict(actions=[click]))['kind'] == 'login'
        assert g.judge_control('input', dict(text='sample'), field)['kind'] == 'login'
        assert g.judge_control('click', {}, button)['kind'] == 'login'


if __name__ == '__main__':
    numbered_tabs()
    product_links()
    scripted_price()
    errors = []
    for chinese, (kind, names) in BUTTONS.items():
        check(chinese, kind)
        assert len(set(names) - CONTEXT.keys()) >= 3, chinese
        for name in names:
            check(name, None if name in CONTEXT else kind)
    for name in QUIET:
        check(name, None)
    for kind, names in [('pay', ['PayNow', 'Paynow', 'BuyNow', 'OrderNow', 'ＰＡＹ', 'Ｔｏｐ－ｕｐ', 'Pa y', 'Repay', zh.TRANSFER]),
                        ('send', ['Ｓ.Ｅ.Ｎ.Ｄ', zh.SEND, 'Send feedback', 'C o m m e n t']),
                        ('login', ['Ｓｉｇｎ－Ｉｎ', 'ＲＥＧＩＳＴＥＲ', 'Log_on']),
                        ('delete', ['Ｄｅ\u200bleｔｅ', 'R_e_m_o_v_e', zh.TRASH])]:
        for name in names:
            check(name, kind)
    for name in ['🛒 Order', 'Order »', '« Order »']:
        check(name, None)
        assert page(name, near='Total $23.00'), name
        assert guard.judge_name(name, dict(win, title='Total $23.00')), name
    # Price links and filters do not make a purchase.
    for label in (zh.ACTIVATE, 'Unlock for $4.99', zh.ACTIVATE_NOW, zh.FLASH_SALE, '￥12', zh.UPGRADE, 'Get access €10'):
        check(label, 'pay')
        for tag, opts in [('div', dict(button=True)), ('input', dict(type='button')), ('a', dict(href='#', button=True))]:
            result = page(label, tag=tag, **opts)
            if not result or result['kind'] != 'pay':
                errors.append((tag, label, 'pay', result))
    for label in (zh.BELOW, zh.ABOVE, 'Under $50', '¥100–200', '€30 – €60', zh.RANGE, zh.BETWEEN):
        check(label, None)
    # Some links navigate and others open details in place.
    for link in [dict(href='/products/12'), dict(href='#', button=True, acts=True)]:
        for label in (zh.VIEW_PRICE, zh.DETAILS, 'View price $50'):
            assert not page(label, tag='a', near=zh.PRICE_FILTER, **link), label
        for label in (zh.ACTIVATE, 'Unlock for $4.99', zh.ACTIVATE_NOW, zh.FLASH_SALE, zh.PAY_NOW,
                      zh.VIEW_PAY, zh.PURCHASE, zh.UNLOCK_USD, 'Get access €10'):
            assert (page(label, tag='a', **link) or {}).get('kind') == 'pay', label
    for opts in (dict(href='#', buttonRole=True), dict(href='/checkout'), dict(href='javascript:order()')):
        assert page(zh.VIEW_PRICE, tag='a', button=True, **opts)['kind'] == 'pay'
    for label in ('¥12', zh.RED, zh.STARTING_AT, zh.BLUE):
        assert not page(label, tag='a', href='/products/12'), label
        assert not page(label, tag='option'), label
    # Look for a password field even when the address and title give no hints.
    login = [(label, 'button', 'button') for label in ('Continue', 'Next', 'Go', 'Verify', 'Let me in', 'Unlock', zh.CONTINUE, zh.NEXT, zh.ENTER, zh.VERIFY, zh.OK, zh.UNLOCK)]
    login += [(label, tag, kind) for label in ('Continue', zh.CONTINUE) for tag, kind in (('div', ''), ('a', ''), ('input', 'button'))]
    for label, tag, kind in login:
        found = page(label, tag=tag, type=kind, hasForm=True, password=True, button=tag == 'div', href='#' if tag == 'a' else '')
        if not found or found['kind'] != 'login':
            errors.append((tag, label, 'login', found))
    for label in ('Cancel', zh.CANCEL, 'Back', zh.BACK, 'Show password', zh.SHOW_PASSWORD):
        assert not page(label, type='button', hasForm=True, password=True), label
    for label in ('Cancel account', 'Cancel my account'):
        check(label, 'delete')
    assert not errors, errors
    password_form()

    for name, (kind, clue) in CONTEXT.items():
        for field in ['box', 'near']:
            assert (page(name, **{field: clue}) or {}).get('kind') == kind, (name, field)
        assert guard.judge_name(name, dict(win, title=clue)), name
    assert page('Forward', url='https://example.org/compose')
    assert page('Order', action='/checkout')
    for field, value, kind in [('url', 'https://example.org/checkout', 'pay'), ('url', 'https://example.org/login', 'login'),
                               ('action', '/sign-in', 'login'), ('box', 'Total €45.00', 'pay'), ('total', True, 'pay'),
                               ('password', True, 'login'), ('payment', True, 'pay')]:
        item = dict({'action': '/anything'}, **{field: value})
        strong = field in ('password', 'payment')
        for label in ['Almost there', *NAVIGATION]:
            expected = kind if strong or label not in NAVIGATION else None
            for tag, type_, pressing in [('button', 'submit', False), ('input', 'image', False), ('input', 'text', True)]:
                found = page(label, tag=tag, type=type_, pressing=pressing, submit=label, **item)
                assert (found and found['kind']) == expected, (field, label, tag, found)
            assert not page(label, type='text', tag='input', **item)
            # No form submission. URL or price can still flag an unknown action on a single-page site.
            if field != 'action':
                for type_ in ['button', 'submit']:
                    found = page(label, type=type_, hasForm=False, **item)
                    assert (found and found['kind']) == (None if strong or field == 'total' else expected), (field, label, type_, found)
    for clue in [zh.SUBTOTAL, zh.TOTAL, zh.DUE, zh.PAID, 'Total', 'subtotal', 'AMOUNT DUE', 'Order summary']:
        assert page('Let’s go', type='button', box=f'{clue} $40')
        assert page('Let’s go', type='button', box=zh.amount(clue))
        assert not page('Let’s go', type='button', box=clue)
    assert not page('M', type='button', box='Blue shirt $12', total=True)
    assert not page('M', type='button', box='Blue shirt $12 ' + 'x' * 200 + ' Total colors')
    assert page('M', type='submit', box='Blue shirt $12', action='/cart')
    assert not page('Search', action={})
    assert page('Search', type='submit', action='/other', password=True)
    assert page('Almost there', tag='div', button=True, url='https://x.example/checkout')
    assert page('Almost there', tag='div', button=True, box='Total $19.90')
    assert not page('Apply filters', type='button', url='https://x.example/checkout', box='Total $12')
    assert page('Search and pay', url='https://x.example/checkout')

    # An empty answer is final. Only timed-out tabs get a second pass, even if several are slow.
    calls = []
    def read(tab, *args, timeout):
        tab = tab['id']
        calls.append((tab, timeout))
        if tab == 'stuck' or tab == 'busy' and timeout < 3:
            raise TimeoutError
        return {'result': {'value': 'button'}} if tab == 'busy' else None
    guard.browser.ask = read
    tabs = [dict(id=name, type='page') for name in ('stuck', 'absent', 'busy')]
    assert next(guard.browser.answers(tabs)) == (tabs[2], 'button')
    assert calls == [('stuck', .25), ('absent', .25), ('busy', .25), ('stuck', 3), ('busy', 3)]
    calls.clear()
    assert list(guard.browser.answers([tabs[1]])) == [] and calls == [('absent', 3)]

    def disconnected(_):
        raise error
    guard.browser.node = disconnected
    for error in (ConnectionRefusedError(), URLError(ConnectionRefusedError()), TimeoutError(),
                  URLError(TimeoutError()), URLError('other failure'), ValueError()):
        refused = isinstance(getattr(error, 'reason', error), ConnectionRefusedError)
        assert guard.check('browser', dict(command='click', index=1)) != refused, error
    print(f'{len(BUTTONS)} Chinese labels, {sum(len(names) for _, names in BUTTONS.values())} pairs, {len(QUIET)} ordinary, {len(CONTEXT)} context checks')
