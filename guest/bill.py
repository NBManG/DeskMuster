"""Before the user is asked whether to pay: is the page with the bill on the screen, where they can see it? The model sometimes read it in the terminal
and asked, while the screen still showed the bill of the task before. This only sends a question back once, it never answers one and never allows anything."""
import recognition_zh as recognition
from recognition_zh import NUMBER, MONEY
from decimal import Decimal
import re
import unicodedata

import leave
import page
import refusal

FIRST = ('The user has not been asked yet: the page this payment is on is not on the screen in front of them. {} Only open it and look at it. Do not press pay, submit, order or '
         'anything else on it. Then ask the user, with the payee and the amount as the page shows them. Their answer is still needed before anything is paid. '
         'If it is open there already, only look at it: do not load it again. If it cannot be shown there, or this is in a program, ask the same question again at once.')
UNASKED = 'The user has not been asked: {} That question was sent back to you only to have the page on the screen first. Ask it now, whether the page is there or not. If it was settled some other way, end the step again.'
PLANNED = 'The page with the bill was not on the screen when the user was to be asked. The plan was made anew for that. What the user has answered since then counts.'
STEP = 'Open it now in the browser on the screen, with the browser tool, or in a terminal step with: chromium <address>.'
PLAN = 'Begin the plan with a step that opens it in the browser on the screen and asks there, right before the act.'
flat = lambda text: unicodedata.normalize('NFKC', text)     # “￥４７” is “¥47”
value = lambda number: Decimal(number.replace(',', ''))


def pays(question):
    """Whether it asks for leave to pay, transfer or order."""
    bare = refusal.unquoted(question)
    # Match Chinese payment and order confirmations as well as explicit English requests.
    return bool(refusal.leave(question) or re.search(recognition.APPROVAL, bare)) and bool(
        refusal.act(question) in (recognition.PAY, recognition.ORDER) or re.search(recognition.PURCHASE, question, re.I))


def amounts(question):
    return {value(a or b) for a, b in MONEY.findall(flat(re.sub(r'https?://[^\s“”，。；？（）()]+', '', question)))}


def shown(question, since):
    """The title of the page in front if it was loaded in this task and shows every amount the question names, else None. since: when the task began."""
    try:
        reader = page.Page()
        seen = reader.read()
        if seen['state'] != 'ok' or not reader.loaded or reader.loaded < since - 2 or reader.status >= 400:     # “404”, “502” is no bill, also when the question names no amount
            return None
        here = seen['page']
        if not re.match('(?:https?|file):', here['url'] or ''):     # Internal error pages and empty tabs have no bill to check.
            return None
        text = flat(' \n '.join([here['title'], here['text'] or '', *(str(f.get('value') or '') for f in here['fields'])]))
        there = {value(n) for n in re.findall(rf'(?<!\d)(?<!\d[.,])(?:{NUMBER})(?![\d]|,\d{{3}})', text)}
        return here['title'] if amounts(question) <= there else None
    except Exception as error:      # no browser, no connection, too slow: the user cannot be said to see it
        print(f'bill: {type(error).__name__}: {error}', flush=True)
        return None


def front():
    """The address of the page in front, None if there is none."""
    try:
        return (page.Page().read()['page'] or {}).get('url')
    except Exception as error:
        print(f'bill: {type(error).__name__}: {error}', flush=True)
        return None


def settled(no, found, item):
    """The user said no to a question of the model about this payment, and now its button is to be pressed: the same page is in front, nothing was filled in or pressed since, the
    amount beside the button is the one in the question, and no other button there has this name. In doubt it is another payment, and the user is asked."""
    there = amounts(' '.join(found.get('amounts') or ()))
    return bool(found['kind'] == 'pay' and found.get('label') and no.get('page') and item and item['url'][:page.ADDRESS] == no['page'] and there and there <= amounts(no['about'])
                and item['buttons'].split(' | ').count(found['label']) == 1)


def forward(title, theirs):
    """Puts the window with that page in front of a terminal or whatever else of ours covers it. theirs: windows of the user. One they are using stays in front."""
    active, rows = leave.look()
    pages = [i for i, kind, name in rows if leave.browser(kind) and title and title in name]
    if pages and active not in pages and active not in theirs:
        leave.raise_(pages[0])
        return pages[0]
