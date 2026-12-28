"""Which keys can carry a borrowed character without doing anything else, and whether the helper types right with the ones it uses.
By hand, offline, no window, no virtual machine. <rootfs>, <kit>: see two_keyboards.py.
  taskset -c 2,3 bwrap --unshare-all --die-with-parent --ro-bind <rootfs> / --tmpfs /tmp --tmpfs /run --tmpfs /mnt --tmpfs /home --tmpfs /opt --dev /dev --proc /proc --tmpfs /dev/shm --ro-bind <kit> /opt/noca-kit \\
    --ro-bind image /mnt/image --chdir /tmp --clearenv --setenv PATH /usr/local/bin:/usr/bin:/bin --setenv HOME /home/user --setenv PYTHONPATH /opt/noca-kit/extra:/opt/noca-kit/ctl-site \\
    /usr/bin/python3 -B /mnt/image/tests/quiet_keys.py ...
quiet_keys.py keys FROM TO [num]                 every key code in turn: what a web page is told, and whether the text arrives in three kinds of field. About a second each.
quiet_keys.py PROGRAM CHARACTERS BUSY [num] [stall] types that many different characters three times and reads them back. BUSY: endless loops next to it.
                                                 PROGRAM: bar (address bar), t i e (textarea, input, contenteditable), writer, calc, mousepad, terminal, thunar (renames a file)
stall stops the program for 0.03 to 0.15 seconds again and again, at random moments, as a busy machine does. `writer 200 0 stall` is the case where
                                                 Writer says it has read the keys before it knows their characters: with device.py from 2c6acd2 some come out as others.
num presses NumLock once before. A key is quiet when the text arrives and the page sees neither a name nor a place nor a number: ["\\u0000", "", 0]."""
import sys

from offline_desk import *


def keys():
    lo, hi, num = int(sys.argv[2]), int(sys.argv[3]), 'num' in sys.argv
    js = chromium(); h = helper()
    if num: h.press('Num_Lock')
    taken = {*h.keys.values(), *(c for c, _ in h.plain.values()), *(c for row in h.d.get_modifier_mapping() for c in row)}
    free = [c for c in range(lo, hi) if c not in taken]; h.pointer(300, 330)
    for i, code in enumerate(free):
        out, c = {}, chr(0x4e00 + 37 * code)
        wins = len(h.windows()); active = h.value(h.root, '_NET_ACTIVE_WINDOW')
        for q in ('#t', '#i', '#e'):
            n = js('LOADS'); js(f'clr("{q}");0'); h.free = [code]; h.extra = {} if q == '#t' else h.extra
            try: h.type('a' + c + 'b')
            except Exception as e: out['error'] = repr(e)[:60]
            for _ in range(12):
                time.sleep(.02); got = js(f'val("{q}")')
                if got == 'a' + c + 'b': break
            if got != 'a' + c + 'b' or js('LOADS') != n or js('location.port') != '8088': out[q] = (got or '').replace(c, '#') if got is not None else 'page gone'
            if q == '#t': out['seen'] = (js('K') or [None, None])[1:2]
        if len(h.windows()) != wins or h.value(h.root, '_NET_ACTIVE_WINDOW') != active: out['windows'] = [wins, len(h.windows())]; subprocess.run(['pkill', '-f', 'appfinder|terminal']); time.sleep(.3)
        if js('typeof val') != 'function' or js('location.port') != '8088': js.ask('Page.navigate', url='http://127.0.0.1:8088/'); time.sleep(.7)
        out['key is the character'] = bool(out['seen']) and out['seen'][0] is not None and out['seen'][0][0] == c
        print(json.dumps([code, out], ensure_ascii=False), flush=True)
    os._exit(0)


def program():
    import random, multiprocessing
    app, n, busy, num = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), 'num' in sys.argv
    import gi
    gi.require_version('Gtk', '3.0'); gi.require_version('Gdk', '3.0')
    from gi.repository import Gdk, Gtk
    board = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
    def until(s):
        end = time.monotonic() + s
        while time.monotonic() < end:
            while Gtk.events_pending(): Gtk.main_iteration()
            time.sleep(.005)
    js = chromium() if app in ('bar', 't', 'i', 'e') else None
    os.chdir('/home/user/work')
    def wait(name):
        for _ in range(80):
            ids = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', name], capture_output=True, text=True).stdout.split()
            if ids: break
            time.sleep(.25)
        subprocess.run(['xdotool', 'windowactivate', '--sync', ids[-1]]); time.sleep(.5)
    if app == 'mousepad': start('mousepad'); wait('Mousepad')
    if app == 'terminal': start('xfce4-terminal', '--disable-server', '--title=TT', '-x', 'bash', '--norc'); wait('TT')
    if app in ('writer', 'calc'):
        start('soffice', '--' + app, '--nologo', '--norestore', '--nofirststartwizard'); wait('LibreOffice'); time.sleep(6)
        for _ in range(3): subprocess.run(['xdotool', 'key', 'Escape'])
    if app == 'thunar': open('a', 'w').close(); start('thunar', '/home/user/work'); wait('work'); time.sleep(1.5)
    h = helper()
    if 'stall' in sys.argv:
        import signal
        name = 'chromium/chromium' if js else 'soffice.bin' if app in ('writer', 'calc') else app
        pid = int(subprocess.run(['pgrep', '-o', '-f', name], capture_output=True, text=True).stdout.split()[0])
        def stall():
            while True:
                time.sleep(random.uniform(.1, .5)); os.kill(pid, signal.SIGSTOP); time.sleep(random.uniform(.03, .15)); os.kill(pid, signal.SIGCONT)
        threading.Thread(target=stall, daemon=True).start()
    if num: h.press('Num_Lock')
    def spin():
        while True: pass
    for _ in range(busy): multiprocessing.Process(target=spin, daemon=True).start()
    R = random.Random(9); pool = [chr(0x4e00 + 7 * i) for i in range(2900)]
    def copied():
        board.set_text('-', -1); board.store(); until(.05); h.press('Control_L', 'a'); until(.1); h.press('Control_L', 'c'); until(.5); return (board.wait_for_text() or '').strip('\n')
    bad, spent, first = 0, 0, []
    wins = sorted(h.windows())
    for turn in range(3):
        text = ''.join(R.sample(pool, min(n, 60) if app == 'thunar' else n))
        if app in ('t', 'i', 'e'): js(f'clr("#{app}");0')
        elif app == 'bar': h.press('Control_L', 'l'); until(.1)
        elif app == 'terminal': h.type('cat >/tmp/o\n'); until(.2)
        elif app == 'thunar': h.press('Control_L', 'a'); until(.2); h.press('F2'); until(.6); h.press('Control_L', 'a')
        elif app != 'calc': h.press('Control_L', 'a'); h.press('Delete')
        until(.1); t = time.monotonic()
        try: h.type(text)
        except Exception as e: first.append(repr(e)[:80])
        spent += time.monotonic() - t; until(.5)
        if app in ('t', 'i', 'e'): got = js(f'val("#{app}")') or ''
        elif app == 'terminal': h.type('\n'); h.press('Control_L', 'd'); until(.4); got = open('/tmp/o').read().strip('\n')
        elif app == 'thunar': h.press('Return'); until(.6); got = ''.join(os.listdir('.'))
        elif app == 'calc':
            h.press('Return'); until(.4); h.press('Up'); until(.2); board.set_text('-', -1); until(.05); h.press('Control_L', 'c'); until(.8); got = (board.wait_for_text() or '').strip('\n'); h.press('Escape')
        else: got = copied()
        if got != text: bad += 1; first.append([next((i for i, (a, b) in enumerate(zip(text, got)) if a != b), min(len(text), len(got))), len(text), len(got), got[:12]])
        if sorted(h.windows()) != wins: first.append('windows changed'); wins = sorted(h.windows())
    print(json.dumps(dict(app=app, num=num, busy=busy, stall='stall' in sys.argv, characters=n, wrong_turns=f'{bad} of 3', ms=round(spent / 3 / len(text) * 1000, 1), first=first[:4], loads=js('LOADS') if js and app != 'bar' else None), ensure_ascii=False), flush=True)
    os._exit(0)


keys() if sys.argv[1] == 'keys' else program()
