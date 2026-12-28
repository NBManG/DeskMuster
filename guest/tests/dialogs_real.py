"""Programs that open a dialog, and one that does not answer. Inside the machine, as the user of the desktop, with nothing open:
NOCA_KIT=/opt/noca-kit python3 -B dialogs_real.py [case...]. How long NOCA's screenshot takes while the dialog is there, whether the approval
reads the right names at the place of its buttons, whether a click on one closes it, and whether all is as before then."""
import json
import os
from pathlib import Path
import ssl
import statistics
import subprocess
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_desktop as zh

sys.path[:0] = [os.environ.get('NOCA_KIT', '/opt/noca-kit') + '/guest']
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

from guard import reachable

WORK = Path('/tmp/dialogs')
WORK.mkdir(exist_ok=True)
PAGE = WORK / 'leave.html'
PAGE.write_text(zh.LEAVE_PAGE)


def call(method, route):
    token = (Path(os.environ['XDG_RUNTIME_DIR']) / 'noca/token').read_text().strip()
    began = time.monotonic()
    try:
        with urllib.request.urlopen(urllib.request.Request('https://localhost:8000' + route, None, {'Authorization': 'Bearer ' + token}, method=method), context=ssl._create_unverified_context(), timeout=40) as answer:
            answer.read()
            return answer.status, round(time.monotonic() - began, 2)
    except urllib.error.HTTPError as error:
        return error.code, round(time.monotonic() - began, 2)


def shots(n=4):
    rows = [call('GET', '/screenshot/') for _ in range(n)]
    return dict(ok=all(s == 200 for s, _ in rows), first=rows[0][1], then=statistics.median(t for _, t in rows[1:])), all(s == 200 for s, _ in rows) and rows[0][1] < 2.5 and max(t for _, t in rows[1:]) < 1.2


def sh(text):
    return subprocess.run(['bash', '-c', text], capture_output=True, text=True).stdout.strip()


def windows():
    return {line.split(None, 3)[0]: line.split(None, 3)[-1] for line in sh('wmctrl -l').splitlines()}


def new(before, limit=12):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        if more := {k: v for k, v in windows().items() if k not in before}:
            time.sleep(1)
            return more
        time.sleep(.2)
    return {}


def button(name, titles):
    """The middle of a visible button with this name in a window with one of these titles."""
    Atspi.set_timeout(500, 0)

    def find(o, deep=0):
        if not o or deep > 14:
            return None
        try:
            if o.get_role_name() in ('push button', 'button') and (o.get_name() or '').replace('_', '').startswith(name) and o.get_state_set().contains(Atspi.StateType.SHOWING):
                b = o.get_extents(Atspi.CoordType.SCREEN)
                return b.x + b.width // 2, b.y + b.height // 2
            for i in range(min(o.get_child_count(), 200)):
                if got := find(o.get_child_at_index(i), deep + 1):
                    return got
        except Exception:
            return None
    desktop = Atspi.get_desktop(0)
    programs = [desktop.get_child_at_index(i) for i in range(desktop.get_child_count())]
    tops = [w for p in programs for i in range(p.get_child_count()) if (w := p.get_child_at_index(i)) and w.get_role_name() in ('dialog', 'alert', 'file chooser') or w and w.get_name() in titles]
    return next((p for w in tops if (p := find(w))), None)


OFFICE = 'setsid soffice --norestore --{} >/dev/null 2>&1 &'
CASES = {
    # 'no dialog': the image has this switched off, the window just closes. 'inside': the question is in the browser's own window.
    # start, what makes it unsaved, what opens the dialog, names that must be read, the button that closes it, program to end
    'editor': ('setsid mousepad >/dev/null 2>&1 &', 'xdotool type hello', 'xdotool key ctrl+w', (zh.CANCEL, zh.DISCARD, zh.SAVE), zh.CANCEL, 'mousepad'),
    'writer': (OFFICE.format('writer'), 'xdotool type hello', 'xdotool key ctrl+w', (zh.CANCEL, zh.DISCARD, zh.SAVE), zh.CANCEL, 'soffice.bin'),
    'calc': (OFFICE.format('calc'), 'xdotool type 12; xdotool key Return', 'xdotool key ctrl+w', (zh.CANCEL, zh.DISCARD, zh.SAVE), zh.CANCEL, 'soffice.bin'),
    'files': (f'mkdir -p {WORK}/folder; echo x > {WORK}/folder/old.txt; setsid thunar {WORK}/folder >/dev/null 2>&1 &', 'xdotool key ctrl+a', 'xdotool key shift+Delete', (zh.CANCEL, zh.DELETE), zh.CANCEL, None),
    'terminal': ('setsid xfce4-terminal >/dev/null 2>&1 &', "xdotool type 'sleep 300'; xdotool key Return", 'wmctrl -c :ACTIVE:', (), 'no dialog', None),
    'leave': (f'setsid chromium --user-data-dir={WORK}/web http://127.0.0.1:8099/leave.html >/dev/null 2>&1 &', 'xdotool type hello', 'xdotool key ctrl+w', (), 'inside', None),
    'picker': (f'setsid chromium --user-data-dir={WORK}/web http://127.0.0.1:8099/leave.html >/dev/null 2>&1 &', 'true', 'xdotool key Tab space', (), 'Escape', None)    # its buttons have no names on the bus, guard.py asks before anything in it,
}


def run(name):
    start, unsaved, trigger, names, closer, program = CASES[name]
    before = windows()
    normal, _ = shots()
    sh(start)
    own = new(before, 40)
    time.sleep(4 if 'chromium' in start or 'soffice' in start else 1)
    row = dict(case=name, normal=normal['then'], opened=list(own.values()))
    sh(unsaved)
    time.sleep(.7)
    inside = windows()
    own = {k: v for k, v in inside.items() if k not in before}      # an office program starts with another window
    row['open'], good = shots()
    sh(trigger)
    dialog = new(inside, 8)
    row['dialog'] = list(dialog.values()) or None      # a question inside the browser's own window is no window
    row['with_dialog'], fast = shots()
    read = {n: (p := button(n, dialog.values())) and reachable(*p) for n in names}
    row['read'] = read
    known = all(got and n in got for n, got in read.items())
    if closer == 'no dialog':
        assert not dialog
    elif names:
        x, y = button(closer, dialog.values()) or (0, 0)
        sh(f'xdotool mousemove {x} {y} click 1')
    else:
        sh('xdotool key Escape')
    time.sleep(1)
    gone = not set(dialog) & set(windows()) and bool(own.keys() & windows().keys()) == (closer != 'no dialog')
    row['after'], again = shots()
    row['ok'] = bool(good and fast and known and gone and again and (dialog or closer in ('no dialog', 'inside')))
    row['wrong'] = [k for k, v in dict(open=good, with_dialog=fast, names=known, closed=gone, after=again, dialog=dialog or closer in ('no dialog', 'inside')).items() if not v]
    for w in own:   # ours only; a window with something unsaved asks again
        sh(f'P=$(xdotool getwindowpid {int(w, 16)}); [ -n "$P" ] && kill -9 $P')
    if program:
        sh(f'pkill -9 -x {program}')
    time.sleep(1)
    return row


def stopped():
    """A program that hangs, whatever the reason."""
    before = windows()
    sh('setsid mousepad >/dev/null 2>&1 &')
    new(before)
    first, _ = shots()
    sh('pkill -STOP -x mousepad')
    try:
        hung, fast = shots()
    finally:
        sh('pkill -CONT -x mousepad')
    after, good = shots()
    sh('pkill -9 -x mousepad')
    return dict(case='hangs', open=first, hangs=hung, after=after, ok=fast and good and after['then'] < .6)


from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import functools
import threading
SimpleHTTPRequestHandler.log_message = lambda *a: None
threading.Thread(target=ThreadingHTTPServer(('127.0.0.1', 8099), functools.partial(SimpleHTTPRequestHandler, directory=str(WORK))).serve_forever, daemon=True).start()
rows = []
for case in sys.argv[1:] or [*CASES, 'hangs']:
    rows.append(stopped() if case == 'hangs' else run(case))
    print(json.dumps(rows[-1], ensure_ascii=False), flush=True)
print(f'{sum(r["ok"] for r in rows)} of {len(rows)}')
raise SystemExit(not all(r['ok'] for r in rows))
