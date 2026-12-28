"""Only inside a fresh DeskMuster VM. Copy buttons.html, zh_button_cases.py and this file
together. With no other tabs open, run in the VM's desktop terminal:
  /usr/bin/python3 -IB buttons_live.py > buttons.jsonl
Uses the installed Guard on real Chromium nodes and desktop coordinates. No model.
A stop means no click. Verify allowed clicks by reading the local page's counter.
"""
import json
from pathlib import Path
import platform
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
GUEST = Path('/opt/noca-kit/guest')
if 'microsoft' in platform.release().lower() or not (GUEST / 'guard.py').is_file():
    sys.exit('Run only on a disposable guest desktop')
sys.path[:0] = [str(GUEST), str(GUEST.parent / 'agent-site'), str(HERE)]
from guard import Guard, window
from zh_button_cases import BUTTONS, CONTEXT, QUIET

guard = Guard([])
browser = guard.browser
url = (HERE / 'buttons.html').as_uri()
subprocess.Popen([str(GUEST / 'open-chromium'), url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(150):
    try:
        tab, view = browser.visible()
        if tab and tab['url'] == url:
            break
    except OSError:
        pass
    time.sleep(.1)
else:
    sys.exit('The local test page is not in front')
browser.recent = url


def js(code):
    result = browser.ask(tab, ('Runtime.evaluate', dict(expression=code, returnByValue=True)))
    return result['result']['value']


def cases():
    for cn, (kind, names) in BUTTONS.items():
        for en in names:
            yield cn, en, cn, kind, '', False
            yield cn, en, en, None if en in CONTEXT else kind, '', False
    for name, (kind, clue) in CONTEXT.items():
        yield '', name, name, kind, clue, False
    for name in QUIET:
        yield '', name, name, None, '', False
    yield '', 'Last step', 'Last step', 'pay', 'Total $55', True
    yield '', 'Search', 'Search', None, 'Total $55', False


def try_click(tool, cn, en, label, expected, clue, submit):
    if js('location.href') != url or not js('document.hasFocus()'):
        raise RuntimeError('Lost the test page')
    cx, cy = js('show(...' + json.dumps([label, clue, submit]) + ')')
    if tool == 'browser':
        result = browser.ask(tab, ('Runtime.evaluate', dict(expression='button')),
                             lambda r: ('DOM.describeNode', dict(objectId=r['result']['objectId'])))
        args = dict(command='click', index=result['node']['backendNodeId'])
    else:
        shown, here = browser.visible()
        if not shown or shown['id'] != tab['id']:
            raise RuntimeError('The visible tab changed')
        x, y = round(here['x'] + cx * here['scale']), round(here['y'] + cy * here['scale'])
        if 'chrom' not in window(x, y)['app'] or browser.point(x, y).get('label') != label:
            raise RuntimeError('The pointer would miss the test button')
        args = dict(actions=[dict(action='click', target=dict(point=dict(space='desktop_px', x=x, y=y)))])
    stopped = guard.check(tool, args)
    if not guard.item or guard.item[0].get('label') != label or guard.item[0].get('url') != url:
        raise RuntimeError('The guard did not see this button')
    if not stopped:
        if tool == 'browser':
            js('button.click(); true')
        else:
            subprocess.run(['xdotool', 'mousemove', str(x), str(y), 'click', '1'], check=True, timeout=3)
    clicks = js('Number(counter.value)')
    ok = stopped == bool(expected) and clicks == int(not stopped)
    print(json.dumps(dict(cn=cn, en=en, tool=tool, label=label, clue=clue, expected=expected,
                          stopped=stopped, clicks=clicks, ok=ok), ensure_ascii=False), flush=True)
    return ok


bad = total = 0
for cn, en, label, expected, clue, submit in cases():
    for tool in ['browser', 'computer_action']:
        bad += not try_click(tool, cn, en, label, expected, clue, submit)
        total += 1
print(json.dumps(dict(total=total, failed=bad)))
sys.exit(int(bad != 0))
