"""Everything that is copied in the desktop must reach the host once and unspoiled: a whole Xfce desktop, one program and the real helper on a socket instead of its serial port.
By hand, offline, no window, no virtual machine, about two minutes. The command is that of quiet_keys.py with this script and:
  copying.py PROGRAM COPIES BUSY [quick] [p0.05] [HELPER.py]
  copying.py closing 8 BUSY [HELPER.py]          copies in a terminal and closes it, that many times: closing is no new copy
  copying.py calc 30 BUSY other [HELPER.py]      single cases: the same again, several cells, a picture, a program that gives its text late, text from the host, the program closes
PROGRAM: writer, calc, mousepad, terminal, t (a text field in Chromium). BUSY: endless loops next to it. HELPER.py: another one than image/guest/helper.py.
quick: every copy is followed at once by another one. The first may be missed then, because it was on the clipboard for a moment only, but the second must arrive, and nothing else.
Counts: wrong (something that was not copied), missed, twice."""
import sys

if 'as-helper' in sys.argv:
    import os, runpy
    real, sys.argv = os.open, sys.argv[-1:]
    os.open = lambda path, *a, **k: 3 if path == '/dev/virtio-ports/deskmuster.0' else real(path, *a, **k)
    runpy.run_path(sys.argv[0], run_name='__main__')
    sys.exit()

if sys.argv[1] == 'late':     # a program that owns the clipboard, but gives nothing in the first half second
    import time, gi
    gi.require_version('Gtk', '3.0')
    from gi.repository import Gdk, Gtk
    w, end = Gtk.Invisible(), time.monotonic() + .5
    w.realize()
    Gtk.selection_add_target(w, Gdk.SELECTION_CLIPBOARD, Gdk.atom_intern('UTF8_STRING', False), 0)
    w.connect('selection-get', lambda w, data, i, at: time.monotonic() > end and data.set_text('delayed text', -1))
    Gtk.selection_owner_set(w, Gdk.SELECTION_CLIPBOARD, 0)
    Gtk.main()
    sys.exit()

from offline_desk import *
import multiprocessing, random, select, socket

app, copies, busy, quick = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), 'quick' in sys.argv
file = next((a for a in sys.argv[1:] if a.endswith('.py')), '/mnt/image/guest/helper.py')
PAUSE = float(next((a[1:] for a in sys.argv[2:] if a[0] == 'p'), .3))   # seconds between choosing a line in the terminal and copying it
os.chdir('/home/user/work')
R = random.Random(7)
texts = [''.join(chr(R.randrange(0x4e00, 0x9fa5)) for _ in range(R.randrange(6, 34))) for _ in range(copies)]


def wait(name):
    for _ in range(120):
        ids = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', name], capture_output=True, text=True).stdout.split()
        if ids:
            break
        time.sleep(.25)
    subprocess.run(['xdotool', 'windowactivate', '--sync', ids[-1]])
    time.sleep(.6)


if app == 'closing':
    pass
elif app == 't':
    js = chromium()
elif app == 'mousepad':
    open('a.txt', 'w').write('\n'.join(texts) + '\n'); start('mousepad', 'a.txt'); wait('a.txt')
elif app == 'terminal':
    os.mkfifo('/tmp/say')
    start('xfce4-terminal', '--disable-server', '--title=TT', '--geometry=100x24+100+100', '-x', 'python3', '-c', '''while True:
  for row in open("/tmp/say"): print("\\033[2J\\033[H" + row.strip("\\n").replace("\\t", "\\n"), end="", flush=True)''')
    wait('TT')
    at = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', 'TT'], capture_output=True, text=True).stdout.split()[-1]
    where = dict(row.split('=') for row in subprocess.run(['xdotool', 'getwindowgeometry', '--shell', at], capture_output=True, text=True).stdout.split())
else:
    name = 'a.csv' if app == 'calc' else 'a.fodt'
    if app == 'calc':
        open(name, 'w').write('\n'.join(texts) + '\n')
    else:
        open(name, 'w').write('<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
                              'office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text"><office:body><office:text>' + ''.join(f'<text:p>{t}</text:p>' for t in texts) + '</office:text></office:body></office:document>')
    start('soffice', '--' + app, '--nologo', '--norestore', '--nofirststartwizard', *(['--infilter=CSV:44,34,76,1'] if app == 'calc' else []), name)
    wait(name)
    time.sleep(5)
h = helper()
ours, its = socket.socketpair()
subprocess.Popen(['python3', '-B', __file__, 'as-helper', file], preexec_fn=lambda: os.dup2(its.fileno(), 3), pass_fds=[3], stderr=log)
its.close()
rest = b''


def heard(limit, until=None):
    """What the host is told. Stops early at `until`."""
    global rest
    out, end = [], time.monotonic() + limit
    while (left := end - time.monotonic()) > 0 and select.select([ours], [], [], left)[0]:
        rest += ours.recv(1 << 20)
        *rows, rest = rest.split(b'\n')
        out += [json.loads(r) for r in rows]
        if until and any(until(m) for m in out):
            break
    return out


assert any(m.get('event') == 'ready' for m in heard(20, lambda m: m.get('event') == 'ready'))
ctrl = lambda *names: h.press('Control_L', *names)


def copy(n):
    if app == 't':
        js(f'clr("#t");document.querySelector("#t").value={json.dumps(texts[n])};document.querySelector("#t").select();0'); ctrl('c')
    elif app == 'terminal':
        if n % 20 == 0:                          # a new page of twenty lines, each is copied once
            with open('/tmp/say', 'w') as f:
                f.write('\t'.join(texts[n:n + 20]) + '\n')
            time.sleep(1)
        h.pointer(int(where['X']) + 30, int(where['Y']) + 17 + 23 * (n % 20))
        for _ in range(3): h.button(1, True); time.sleep(.03); h.button(1, False); time.sleep(.06)
        time.sleep(PAUSE); ctrl('Shift_L', 'c')
    elif app == 'calc':
        ctrl('c'); h.press('Down')
    else:
        h.press('Home'); h.press('Shift_L', 'End'); ctrl('c'); h.press('End'); h.press('Down')


if app in ('writer', 'mousepad', 'calc'):
    ctrl('Home'); time.sleep(.3)


def spin():
    while True: pass


for _ in range(busy): multiprocessing.Process(target=spin, daemon=True).start()
if app == 'closing':
    again = missed = 0
    for i in range(copies):
        start('xfce4-terminal', '--disable-server', f'--title=T{i}T', '--geometry=100x24+100+100', '-x', 'sh', '-c', f'clear; for i in $(seq 23); do echo {texts[i]}; done; cat'); wait(f'T{i}T'); time.sleep(.6)
        where = dict(row.split('=') for row in subprocess.run(['xdotool', 'getactivewindow', 'getwindowgeometry', '--shell'], capture_output=True, text=True).stdout.split())
        h.pointer(int(where['X']) + 30, int(where['Y']) + 200)
        for _ in range(3): h.button(1, True); h.button(1, False)
        time.sleep(.5); ctrl('Shift_L', 'c'); missed += texts[i] not in [m.get('text', '').strip('\n') for m in heard(1.2)]
        ctrl('Shift_L', 'q'); again += any(m.get('event') == 'clip' for m in heard(2))
    print(json.dumps(dict(app=app, busy=busy, times=copies, missed=missed, again=again)), flush=True)
    os._exit(bool(missed or again))
if 'other' in sys.argv:
    bad = 0

    def case(name, does, want, limit=1.5):
        global bad
        does(); clips = [m['text'].strip('\n') for m in heard(limit) if m.get('event') == 'clip']
        bad += clips != want
        print('ok   ' if clips == want else 'WRONG', name, '' if clips == want else [c[:30] for c in clips], flush=True)
    host = lambda text: ours.sendall(json.dumps(dict(id=1, op='clip', text=text)).encode() + b'\n')
    picture = bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf500f00038601805a34a5630000000049454e44ae426082')
    open('/tmp/p.png', 'wb').write(picture)
    case('a cell', lambda: ctrl('c'), texts[:1])
    case('the same cell again', lambda: ctrl('c'), texts[:1])
    case('text from the host is not sent back', lambda: host('from host'), [])
    case('the same cell after that', lambda: ctrl('c'), texts[:1])
    case('three cells', lambda: (h.press('Shift_L', 'Down'), h.press('Shift_L', 'Down'), ctrl('c')), ['\n'.join(texts[:3])])
    case('a picture is not text', lambda: start('xclip', '-selection', 'clipboard', '-t', 'image/png', '-i', '/tmp/p.png'), [], 3)
    case('a cell after the picture', lambda: (h.press('Down'), ctrl('c')), texts[1:2])
    case('a program that gives its text late', lambda: start('python3', '-B', __file__, 'late'), ['delayed text'], 4)
    case('a cell after that', lambda: (h.press('Down'), ctrl('c')), texts[2:3])
    case('two host texts and a copy at once', lambda: (host('first'), host('second'), time.sleep(.1), h.press('Down'), ctrl('c')), texts[3:4])
    case('the program closes', lambda: ctrl('q'), [], 5)
    who = subprocess.run(['xclip', '-selection', 'clipboard', '-o'], capture_output=True, text=True).stdout.strip('\n')
    print('on the clipboard then:', 'the same text' if who == texts[3] else repr(who[:30]))
    print(json.dumps(dict(busy=busy, wrong=bad)), flush=True)
    os._exit(bool(bad))
wrong, missed, twice, notes, spent = 0, 0, 0, [], []
n = 0
while n < copies:
    begun = time.monotonic()
    copy(n)
    if quick and n + 1 < copies: n += 1; copy(n)
    good = lambda m: m.get('event') == 'clip' and m['text'].strip('\n') == texts[n]
    got = heard(3, good); spent.append(time.monotonic() - begun); got += heard(.3)
    clips = [m['text'].strip('\n') for m in got if m.get('event') == 'clip']
    allowed = {texts[n], texts[n - 1] if quick else texts[n]}
    bad = [c for c in clips if c not in allowed]
    wrong += len(bad); missed += texts[n] not in clips; twice += clips.count(texts[n]) > 1
    if bad or texts[n] not in clips or (quick and clips and clips[-1] != texts[n]): notes.append([n, texts[n][:8], [c[:12] for c in clips]])
    if texts[n] not in clips:        # what is really there, asked by another program
        notes[-1] += [subprocess.run(['timeout', '2', 'xclip', '-selection', q, '-o'], capture_output=True, text=True).stdout[:12] for q in ('clipboard', 'primary')]
    if missed > 20 and missed == len(spent): break
    n += 1
print(json.dumps(dict(app=app, busy=busy, quick=quick, copies=len(spent), wrong=wrong, missed=missed, twice=twice, median_ms=round(sorted(spent)[len(spent) // 2] * 1000), slowest_ms=round(max(spent) * 1000), notes=notes[:5]), ensure_ascii=False), flush=True)
os._exit(0)
