"""What the screen shows when a task is done. The person has watched it all the time: in front is what was made, a document, a page or a folder.
Terminals the task opened are minimized, not closed, something may still run in them. Windows of the person stay as they are."""
import subprocess
from urllib.error import URLError
import urllib.request

import guard
import opening

DOCUMENTS = '.docx', '.xlsx', '.odt', '.ods', '.doc', '.xls'
terminal = lambda kind: 'term' in kind
browser = lambda kind: 'chrom' in kind


def look():
    """-> (the active one, [(id, class, title)] from the top down). Nothing if the screen cannot be asked."""
    try:
        active, rows = opening.windows()
    except Exception:
        return None, []
    return active, [(ident, *row) for ident, row in reversed(rows.items())]


def chosen(active, rows, before, names, by_hand, browsed):
    """-> (what, window). what: 'window' that window goes to the front; 'stale' it shows one of the files as it was before this task;
    'open' nothing shows the result yet; 'page' the same, and the work was in the browser. names: files this task made or changed, the newest first."""
    for name in names:
        for ident, kind, title in rows:
            if name in title and not browser(kind) and not terminal(kind):
                return ('window' if by_hand or ident not in before else 'stale'), ident
    if any(name.lower().endswith(DOCUMENTS) for name in names):
        return 'open', None
    own = [r[0] for r in rows if r[0] not in before and not terminal(r[1]) and not browser(r[1])]
    pages = [r[0] for r in rows if browser(r[1])] if browsed else []
    if own:
        return 'window', active if active in own + pages else own[0]
    if names or not pages:
        return 'open', None
    return 'page', active if active in pages else pages[0]


def terminals(rows, before):
    return [ident for ident, kind, _ in rows if ident not in before and terminal(kind)]


def ask(*command):
    subprocess.run([*map(str, command)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)


def raise_(ident):
    ask('wmctrl', '-i', '-a', hex(ident))


def away(idents):
    for ident in idents:
        ask('xdotool', 'windowminimize', ident)


def close(ident):
    ask('wmctrl', '-i', '-c', hex(ident))


def numbers(idents):
    """wmctrl writes them as 0x..., the screen counts."""
    return {int(i, 16) if isinstance(i, str) else i for i in idents}


EMPTY = 'about:blank', 'chrome://newtab/', 'chrome://new-tab-page/'


def empty():
    """The ids of the tabs with nothing in them. No browser, no tabs. None: it did not say."""
    try:
        return [t['id'] for t in guard.Browser().tabs() if t['type'] == 'page' and t['url'] in EMPTY]
    except URLError as error:
        return [] if isinstance(error.reason, ConnectionRefusedError) else None
    except (OSError, ValueError, KeyError):
        return None


def tidy_tabs(theirs):
    """The browser opens with an empty tab, and the task works in another one. Closed are empty tabs that came during the task, unless the person opened them or
    nothing else is open: with its last tab the browser ends."""
    if not empty():
        return []
    browser, closed = guard.Browser(), []
    pages = [t for t in browser.tabs() if t['type'] == 'page']
    for tab in pages:
        if tab['url'] not in EMPTY or tab['id'] in theirs or all(t['url'] in EMPTY for t in pages):
            continue
        # A page can write into a window it has opened, a receipt to print. Its address stays the same. It may do so only when its server has answered, so one that a page opened stays.
        there = browser.ask(tab, ('Runtime.evaluate', dict(expression='(window.opener ? 1 : 0) + document.title.length + document.head.childNodes.length + document.body.childNodes.length', returnByValue=True)))
        if tab['url'] != EMPTY[0] or there.get('result', {}).get('value') == 0:
            urllib.request.urlopen(guard.CDP + '/json/close/' + tab['id'], timeout=2).read()
            closed.append(tab['id'])
    return closed
