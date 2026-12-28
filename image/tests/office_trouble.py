"""A spreadsheet that does nothing for a while, and other trouble while the helper waits for it.   Runs inside clipboard.sh:
  SCRIPT=office_trouble.py image/tests/clipboard.sh <rootfs> <helper.py> <case ...>        without a case: all of them
Most of these were found by an independent review. In every case V is only pressed after "set": true, and then the host's
text must be in the cell. An answer with an error is honest, an answer that lets the old text through is wrong."""
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import office
from clipboard import Helper, bad, line, read
from office import k, key, owner, quiet, title

soffice = next(int(f.parent.name) for f in Path('/proc').glob('[0-9]*/comm') if f.read_text().strip() == 'soffice.bin')
h, cells = office.h, 0


def held(for_s=None):
    """The spreadsheet does nothing from now on, and goes on after for_s seconds."""
    os.kill(soffice, signal.SIGSTOP)
    if for_s:
        threading.Timer(for_s, os.kill, [soffice, signal.SIGCONT]).start()


def restart():
    global h
    h.p.terminate()
    h.p.wait(3)
    h = Helper()


def copy_own():
    """Copies the first cell, and goes from there step by step to a cell that nobody has used."""
    global cells
    cells += 1
    k.ctrl('Home')
    time.sleep(.1)
    k.ctrl('c')
    end = time.monotonic() + 10                  # right after its start the spreadsheet can take a while
    time.sleep(.35)
    while (got := (read() or '').strip()) != 'OWN' and time.monotonic() < end:
        time.sleep(.2)
    assert got == 'OWN', (got, title())
    to_cell()
    time.sleep(.2)
    h.heard(.1)


def to_cell():
    k.ctrl('Home')
    for _ in range(cells):
        k.tap('Right')


def send(text):
    t = time.monotonic()
    m = h.ask('clip', text=text)
    return m, round((time.monotonic() - t) * 1000)


def paste(name, text, need_set=True):
    """Ctrl is down before the text is sent, as in the product."""
    key('Control_L', True)
    m, ms = send(text)
    if m.get('set'):
        key('v', True)
        key('v', False)
    key('Control_L', False)
    got = None
    if m.get('set'):
        time.sleep(1.2)
        k.ctrl('c')
        time.sleep(.4)
        got = (read() or '').strip()
        k.tap('Escape')
        send('between')
    line(name, got == text if m.get('set') else not need_set, f'{ms} ms, {m}, in the cell: {got!r}')


def case_normal():
    copy_own()
    paste('spreadsheet, nothing special', 'normal')


def case_known():
    for n in range(3):
        copy_own()
        held(.68)
        paste(f'does nothing for 680 ms, {n + 1}', f'known {n}')


def case_restart():
    for n in range(3):
        copy_own()
        held()
        restart()
        threading.Timer(.68, os.kill, [soffice, signal.SIGCONT]).start()
        paste(f'does nothing, the helper is new and has never seen it, {n + 1}', f'restart {n}')
    copy_own()
    restart()
    paste('the helper is new, the spreadsheet is not busy', 'new')


def case_unseen():
    """It has copied while the helper did nothing, so the notice of that comes together with the text."""
    global cells
    cells += 1
    k.ctrl('Home')
    time.sleep(.1)
    before = owner()
    h.p.send_signal(signal.SIGSTOP)
    k.ctrl('c')
    end = time.monotonic() + 3
    while owner() in (0, before) and time.monotonic() < end:
        time.sleep(.005)
    time.sleep(.1)
    to_cell()
    time.sleep(.3)
    held(.68)
    h.p.send_signal(signal.SIGCONT)
    paste('copied a moment ago, then does nothing', 'unseen')


def case_long():
    """Longer than the helper waits: an error, and an error again as long as it is so. Then it works."""
    copy_own()
    held()
    m, ms = send('first')
    line('does nothing for longer than the helper waits: an error', 'set' not in m and 'busy' in m.get('error', '') and 2400 < ms < 3000, f'{ms} ms, {m}')
    threading.Timer(.6, os.kill, [soffice, signal.SIGCONT]).start()
    paste('sent once more while it still does nothing', 'long')


def case_lost():
    copy_own()
    held()
    user = []

    def steal():
        user.append(subprocess.Popen(['xclip', '-selection', 'clipboard', '-quiet'], stdin=subprocess.PIPE, **quiet))
        user[0].stdin.write(b'OTHER')
        user[0].stdin.close()
    threading.Timer(.15, steal).start()
    m, ms = send('HOST')
    told = h.heard(.3)
    os.kill(soffice, signal.SIGCONT)
    line('another program copies while the helper waits: an error at once, and the copy is told', 'set' not in m and 'took the clipboard' in m.get('error', '') and ms < 600 and told == ['OTHER'], f'{ms} ms, {m}, {told}')
    time.sleep(.6)
    copy_own()
    paste('works after it', 'after')
    user[0].kill()


def case_two():
    copy_own()
    first = title()
    k.ctrl('n')
    end = time.monotonic() + 15
    while title() in ('', first) and time.monotonic() < end:
        time.sleep(.05)
    time.sleep(2)
    k.tap('Right')
    time.sleep(.2)
    assert title() not in ('', first), title()
    paste('a second window of the same program', 'two')
    subprocess.run(['xdotool', 'search', '--name', 'a.fods', 'windowactivate', '--sync'], timeout=10, **quiet)
    time.sleep(.5)
    assert title() == first, title()             # for the next case


def case_exit():
    copy_own()
    held()
    threading.Timer(.12, os.kill, [soffice, signal.SIGKILL]).start()
    m, ms = send('BYE')
    line('it ends while the helper waits: answered soon', m.get('set') is True and ms < 600 and read() == 'BYE', f'{ms} ms, {m}')


for name in sys.argv[1:] or [n[5:] for n in list(globals()) if n.startswith('case_')]:
    globals()['case_' + name]()
sys.stdout.flush()
os._exit(bool(bad))
