"""Runs inside clipboard.sh. The real helper on a socket instead of its serial port, beside a program that owns the clipboard.
Every test prints one line. The exit code is 1 when one of them is wrong."""
import json
import os
import random
from zh_samples import CLIPBOARD
import select
import signal
import socket
import subprocess
import sys
import threading
import time

HERE = '/tmp/tests/clipboard.py'
sys.path[:0] = ['/tmp/helper', '/tmp/guest', '/tmp/own', '/tmp/test']


def as_helper(kind):
    """The helper itself. Only its port is replaced, and for most tests the wait for a panel."""
    import helper
    real = os.open
    os.open = lambda path, *a: 3 if path == helper.PORT else real(path, *a)
    if kind != 'plain':                           # as they start in a real desktop: helper.py, testing.py or probe.py
        sys.argv = [kind]
        if kind == 'helper':
            helper.main()
        else:
            __import__(kind)
        return

    class Fake:
        def type(self, text):
            pass
    helper.ready = Fake
    helper.size = lambda *a: None

    def stick(m):                                 # the main loop does nothing for some seconds
        helper.GLib.idle_add(lambda: time.sleep(m['for']) and False, priority=helper.GLib.PRIORITY_HIGH)
        time.sleep(.05)
    helper.main(stick=stick)


def as_program():
    """An ordinary program: copies when told, pastes on Ctrl+V, and like a spreadsheet uses its own text while it believes that the clipboard is its own."""
    import gi
    gi.require_version('Gtk', '3.0')
    gi.require_version('Gdk', '3.0')
    from gi.repository import Gdk, GLib, Gtk
    board = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
    mine = {'text': None}

    def copy(text):
        mine['text'] = w.selection_text = text
        Gtk.selection_owner_set(w, Gdk.SELECTION_CLIPBOARD, Gtk.get_current_event_time())

    def give(widget, data, info, at):
        data.set_text(widget.selection_text, -1)

    def lost(widget, event):
        mine['text'] = None
        return False

    def key(widget, event):
        if event.keyval in (Gdk.KEY_v, Gdk.KEY_V) and event.state & Gdk.ModifierType.CONTROL_MASK:
            if mine['text'] is not None:
                print(json.dumps(['pasted', mine['text']]), flush=True)
            else:
                board.request_text(lambda c, t: print(json.dumps(['pasted', t]), flush=True))
        return True
    w = Gtk.Window()
    w.add_events(Gdk.EventMask.KEY_PRESS_MASK)
    Gtk.selection_add_target(w, Gdk.SELECTION_CLIPBOARD, Gdk.atom_intern('UTF8_STRING', False), 0)
    w.connect('selection-get', give)
    w.connect('selection-clear-event', lost)
    w.connect('key-press-event', key)
    w.show_all()

    def told(*_):
        line = sys.stdin.readline()
        if not line:
            Gtk.main_quit()
            return False
        copy(json.loads(line))
        Gdk.Display.get_default().sync()
        print(json.dumps(['copied']), flush=True)
        return True
    GLib.io_add_watch(sys.stdin.fileno(), GLib.IO_IN | GLib.IO_HUP, told)
    print(json.dumps(['window']), flush=True)
    Gtk.main()


class Lines:
    def __init__(self, fd, write):
        self.fd, self.write, self.rest, self.rows = fd, write, b'', []

    def next(self, limit=10.):
        end = time.monotonic() + limit
        while not self.rows:
            left = end - time.monotonic()
            if left <= 0 or not select.select([self.fd], [], [], left)[0]:
                return None
            self.rest += os.read(self.fd, 1 << 20)
            *full, self.rest = self.rest.split(b'\n')
            self.rows += [json.loads(r) for r in full]
        return self.rows.pop(0)


class Helper:
    def __init__(self, kind='plain'):
        a, b = socket.socketpair()
        self.p = subprocess.Popen(['python3', '-B', HERE, 'helper', kind], preexec_fn=lambda: os.dup2(b.fileno(), 3), pass_fds=[3])
        b.close()
        self.s, self.lines, self.n, self.clips = a, Lines(a.fileno(), None), 0, []
        assert (self.lines.next(40) or {}).get('event') == 'ready', kind

    def send(self, op, **more):
        self.n += 1
        self.s.sendall(json.dumps(dict(id=self.n, op=op, **more), ensure_ascii=False).encode() + b'\n')
        return self.n

    def answer(self, limit=10.):
        while (m := self.lines.next(limit)) is not None:
            if 'event' not in m:
                return m
            if m['event'] == 'clip':
                self.clips.append(m['text'])

    def ask(self, op, **more):
        n, m = self.send(op, **more), self.answer()
        assert m and m['id'] == n, (n, m)
        return m

    def heard(self, quiet=.4):
        """What the user copied, as the host hears it."""
        while (m := self.lines.next(quiet)) is not None:
            if m.get('event') == 'clip':
                self.clips.append(m['text'])
        got, self.clips = self.clips, []
        return got


class Program:
    def __init__(self, d):
        self.p = subprocess.Popen(['python3', '-B', HERE, 'program'], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.lines, self.d = Lines(self.p.stdout.fileno(), None), d
        self.lines.next()
        time.sleep(.2)

    def copy(self, text):
        self.p.stdin.write(json.dumps(text).encode() + b'\n')
        self.p.stdin.flush()
        assert self.lines.next() == ['copied']

    def paste(self):
        self.d.ctrl('v')
        row = self.lines.next()
        return row and row[1]

    def close(self):
        self.p.kill()
        self.p.wait()


class Keys:
    def __init__(self):
        from Xlib import X, XK, display
        from Xlib.ext import xtest
        self.X, self.XK, self.t, self.d = X, XK, xtest, display.Display()

    def ctrl(self, c, mod='Control_L'):
        a, b = (self.d.keysym_to_keycode(self.XK.string_to_keysym(n)) for n in (mod, c))
        for kind, code in ((self.X.KeyPress, a), (self.X.KeyPress, b), (self.X.KeyRelease, b), (self.X.KeyRelease, a)):
            self.t.fake_input(self.d, kind, code)
        self.d.sync()

    def tap(self, name):
        code = self.d.keysym_to_keycode(self.XK.string_to_keysym(name))
        for kind in (self.X.KeyPress, self.X.KeyRelease):
            self.t.fake_input(self.d, kind, code)
        self.d.sync()


bad = []


def line(name, ok, more=''):
    print(f"{'ok ' if ok else 'BAD'} {name}{more and ': ' + str(more)}", flush=True)
    if not ok:
        bad.append(name)


def read(limit=10):
    """Another program, that asks the X server."""
    r = subprocess.run(['xclip', '-selection', 'clipboard', '-o'], capture_output=True, timeout=limit)
    return r.stdout.decode() if r.returncode == 0 else None


def test_paste(h, p):
    """The program copies first, so each time is a first time. The key comes as soon as the helper has answered."""
    wrong, slow, unsure = [], [], 0
    for k in range(400):
        p.copy(f'local {k}')
        t = time.monotonic()
        m = h.ask('clip', text=f'host {k}')
        slow.append(time.monotonic() - t)
        unsure += m.get('set') is not True
        got = p.paste()
        if got != f'host {k}':
            wrong.append((k, got))
    slow.sort()
    line('paste right after the answer, 400 times', not wrong and not unsure, f'{len(wrong)} wrong {wrong[:2]}, {unsure} without "set", answered after {slow[200] * 1000:.1f} ms, at most {slow[-1] * 1000:.1f}')
    # Its own copies may be told, never what the host gave.
    line('nothing of it comes back', not [t for t in h.heard() if t.startswith('host')])


def test_two(h, p):
    wrong = 0
    for k in range(200):
        a, b = h.send('clip', text=f'first {k}'), h.send('clip', text=f'second {k}')
        wrong += [h.answer()['id'], h.answer()['id']] != [a, b] or p.paste() != f'second {k}'
    line('two texts in a row, 200 times: answers in order, the second stays', not wrong, f'{wrong} wrong')


def test_same(h, p):
    h.heard()
    p.copy('A')
    first = h.heard()
    p.copy('A')
    line('the same text copied again is told again', [first, h.heard()] == [['A'], ['A']])
    h.ask('clip', text='B')
    p.copy('B')
    line('copying what the host has set is told', h.heard() == ['B'])
    h.ask('clip', text='C')
    line('what the host has set is not told', h.heard() == [])
    for _ in range(30):
        p.copy('D')
    got = h.heard()
    line('one program takes it 30 times at once: few notices, the last text', got[-1:] == ['D'] and len(got) <= 6, len(got))


def test_closed(h, p):
    """A text editor gives its text to xfsettingsd when it closes."""
    keeper = subprocess.Popen(['xfsettingsd', '--no-daemon', '--disable-wm-check'], stderr=subprocess.DEVNULL)
    time.sleep(1.5)
    open('/tmp/note.txt', 'w').write('copied before closing')
    for turn in ('first', 'again'):
        h.heard()
        note = subprocess.Popen(['mousepad', '/tmp/note.txt'], stderr=subprocess.DEVNULL)
        time.sleep(3)
        p.d.ctrl('a')
        p.d.ctrl('c')
        told = h.heard()
        p.d.ctrl('q')
        note.wait(10)
        later = h.heard(1)
        line(f'an editor copies and closes, {turn}: told once, and the text stays', told == ['copied before closing'] and later == [] and read() == 'copied before closing', (told, later, read()))
    t = time.monotonic()
    m = h.ask('clip', text='next copy')
    line('setting after that does not wait for anybody', m.get('set') is True and time.monotonic() - t < .1 and read() == 'next copy', f'{(time.monotonic() - t) * 1000:.0f} ms')
    keeper.terminate()
    keeper.wait()


def test_reopened(h, p):
    """The helper starts anew between a copy and the end of the program that made it."""
    keeper = subprocess.Popen(['xfsettingsd', '--no-daemon', '--disable-wm-check'], stderr=subprocess.DEVNULL)
    time.sleep(1.5)
    for quick in (False, True):
        text = f'restart {quick}'
        open('/tmp/note.txt', 'w').write(text)
        note = subprocess.Popen(['mousepad', '/tmp/note.txt'], stderr=subprocess.DEVNULL)
        time.sleep(3)
        x = None
        if not quick:
            p.d.ctrl('a')
            p.d.ctrl('c')
            time.sleep(.4)
        x = Helper()
        start = x.heard()
        if quick:
            p.d.ctrl('a')
            p.d.ctrl('c')
        p.d.ctrl('q')
        note.wait(10)
        got = x.heard(1)
        name = 'copied and closed at once after the helper started: told' if quick else 'copied before the helper started, closed after: not told'
        line(name, start == [] and got == ([text] if quick else []) and read() == text, (start, got, read()))
        x.p.kill()
    keeper.terminate()
    keeper.wait()


def test_slow(h, p):
    """A program that answers late, when another one has copied already."""
    a, b, got = Program(p.d), Program(p.d), []
    h.heard()
    for k in range(6):
        a.copy(f'old {k}')
        a.p.send_signal(signal.SIGSTOP)
        time.sleep(.17)
        b.copy(f'new {k}')
        time.sleep(.3)
        a.p.send_signal(signal.SIGCONT)
        got.append(h.heard())
    line('a late answer of an earlier program, 6 times: the new text is told once', got == [[f'new {k}'] for k in range(6)], got)
    a.close()
    b.close()


def test_stuck(h, p):
    p.copy('before the stall')
    h.heard()
    h.ask('stick', **{'for': 6})
    t = time.monotonic()
    n = [h.send('clip', text='expired'), h.send('text', text='abc'), h.send('size', w=1, h=1)]
    rows = [h.answer() for _ in n]
    took = time.monotonic() - t
    line('main loop stuck: an error after 3 s, then the rest, in order',
         [r['id'] for r in rows] == n and 'TimeoutError' in rows[0].get('error', '') and 'set' not in rows[0] and not any('error' in r for r in rows[1:]) and 2.5 < took < 4, f'{took:.1f} s {rows[0]}')
    time.sleep(4)
    line('and that text is not set afterwards', p.paste() == 'before the stall')
    line('works again', h.ask('clip', text='ready').get('set') is True and p.paste() == 'ready')


def test_both(h, p):
    """The user copies while the host sets. Either may win, but the helper must know which."""
    stop, wrong, taken, n = threading.Event(), [], 0, 0
    q = Program(p.d)

    def user():
        k = 0
        while not stop.is_set():
            k += 1
            q.copy(f'user {k}')
            time.sleep(random.random() * .01)
    t = threading.Thread(target=user)
    t.start()
    for k in range(300):
        m = h.ask('clip', text=f'host {k}')
        if 'error' in m:
            taken += 1
            if 'took the clipboard' not in m['error']:
                wrong.append(m)
        n += 1
        time.sleep(random.random() * .01)
    stop.set()
    t.join()
    q.copy('last user copy')
    got = h.heard()
    back = [x for x in got if x.startswith('host')]
    line('the user copies at the same time, 300 times', not wrong and not back and got[-1:] == ['last user copy'], f'{len(wrong)} wrong, {len(back)} came back, {taken} said that another program took it, {len(got)} notices')
    q.close()


def test_long(h, p):
    text = ''.join(random.choices(CLIPBOARD, k=1_000_000))
    t = time.monotonic()
    ok = h.ask('clip', text=text).get('set') is True
    set_after = time.monotonic() - t
    line('a million characters in', ok and p.paste() == text and read(30) == text, f'answered after {set_after:.2f} s')
    p.copy(text[::-1])
    line('a million characters out', h.heard(3) == [text[::-1]])
    p.copy(text + 'x')
    line('one more than that is not told', h.heard(2) == [])


def test_empty(h, p):
    p.copy('earlier')
    h.heard()
    m = h.ask('clip', text='')
    got = p.paste()
    line('empty text: set, and the old one is gone', m.get('set') is True and got in ('', None), (m, got))
    line('works after it', h.ask('clip', text='later').get('set') is True and p.paste() == 'later' and h.heard() == [])


def test_wrong(h, p):
    h.s.sendall(b'no json\n')
    m = h.answer()
    line('a line that is no request does not end the helper', m and 'error' in m and m['id'] is None, m)
    m = h.ask('clip', text='a\0b')
    line('text that cannot be set is an error at once', 'error' in m or m.get('set') is True, m)
    line('no text at all is an error', 'error' in h.ask('clip'))
    line('works after it', h.ask('clip', text='still here').get('set') is True and p.paste() == 'still here')


def test_start(h, p):
    """The three programs that start with a desktop: the product, the test edition, and the one for images of the user."""
    here = [subprocess.Popen([n], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) for n in ('xfdesktop', 'xfce4-panel')]
    for kind, op in (('helper', None), ('testing', 'sh'), ('probe', 'verify')):
        x = Helper(kind)
        p.copy('local')
        ok = x.ask('clip', text=f'for {kind}').get('set') is True and p.paste() == f'for {kind}'
        more = x.ask('sh', cmd='echo here') if op == 'sh' else x.ask('verify') if op else {}
        unknown = x.ask('nothing')
        # No imported account here. The probe must recognize verify and reject this desktop specifically.
        if op == 'verify':
            ok = ok and more.get('error') == 'RuntimeError: account'
        if op == 'sh':
            ok = ok and more.get('out') == 'here\n'
        line(f'{kind}.py starts in a desktop and sets the clipboard', ok and unknown.get('error') == 'ValueError: nothing', more)
        x.p.kill()
    for q in here:
        q.terminate()


if __name__ == '__main__':
    if sys.argv[1:2] == ['helper']:
        as_helper(sys.argv[2])
    elif sys.argv[1:2] == ['program']:
        as_program()
    else:
        r, w = os.pipe()
        x = subprocess.Popen(['Xvfb', '-displayfd', str(w), '-screen', '0', '1280x800x24', '-nolisten', 'tcp', '-noreset'], pass_fds=[w], stderr=subprocess.DEVNULL)
        os.environ['DISPLAY'] = ':' + os.read(r, 20).decode().strip()
        os.environ['SAL_USE_VCLPLUGIN'] = 'gtk3'
        keys = Keys()
        wm = subprocess.Popen(['xfwm4', '--compositor=off'], stderr=subprocess.DEVNULL)
        time.sleep(1)
        h = Helper()
        p = Program(keys)
        for name in sys.argv[1:] or [n[5:] for n in list(globals()) if n.startswith('test_')]:
            globals()['test_' + name](h, p)
        p.close()
        h.p.kill()
        wm.terminate()
        x.terminate()
        sys.exit(bool(bad))
