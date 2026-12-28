"""Runs in the desktop session and serves the window on the host: typed text, clipboard, screen size, wallpaper.
One JSON object per line over a virtio serial port, so there is no network port. Only text is exchanged.
The test edition adds two operations, see image/test/testing.py."""
import json
import os
import subprocess
import sys
import threading
import time

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('GdkX11', '3.0')
from gi.repository import Gdk, GdkX11, GLib, Gtk
from Xlib import display, error

sys.path.insert(0, '/usr/local/lib/deskmuster')
from device import Device, X, xtest

PORT = '/dev/virtio-ports/deskmuster.0'
LIMIT = 1_000_000
KINDS = 'UTF8_STRING', 'text/plain;charset=utf-8'
AGAIN = 50, 100, 200, 400, 800
DESKS = ('teal', 'ochre', 'indigo', 'moss', 'plum', 'slate')
port = None
gate = threading.Lock()


def tell(**row):
    data = json.dumps(row, ensure_ascii=False).encode() + b'\n'
    with gate:
        while data:
            data = data[os.write(port, data):]


clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
board = display.Display()    # only looks at who has the clipboard, and only from the main loop
turn = 0                     # goes up with every new owner, so that a late answer about an earlier one is known
last = None                  # the last text that went either way
fresh = False                # a program has copied, and the host has not been told yet
looking = False
other = None                 # the program that copied last
holder = None                # a program that may still paste its own text, although the host's is on the clipboard
freed = threading.Event()    # there is no such program


class Program:
    def __init__(self, window):
        self.window, self.client, self.asked = window, part(window), time.monotonic()
        self.office = None       # whether it is LibreOffice; None until it has answered


def part(window):
    """The part of a window number that the X server gave to the program."""
    return window.id & ~board.display.info.resource_id_mask


def owner(name='CLIPBOARD'):
    return board.get_selection_owner(board.intern_atom(name)) or None


def ours():
    """The text on the clipboard is the one the host gave. GDK may also know a window of another program by its number."""
    window = Gdk.selection_owner_get(Gdk.SELECTION_CLIPBOARD)
    return window is not None and window.get_window_type() != Gdk.WindowType.FOREIGN


def kept():
    """When a program closes, xfsettingsd takes over the text it had copied. That is not a new copy, and the user may
    have copied something else on Windows since. The same program has both selections then."""
    window, keeper = owner(), owner('CLIPBOARD_MANAGER')
    return bool(window and keeper) and part(window) == part(keeper)


def meet():
    """Asks the program that has the clipboard now what it offers. The question reaches it even when the host's text
    comes right after. Every new owner is asked, because the X server gives numbers out again."""
    global other
    window = owner()
    other = Program(window) if window else None
    if other:
        clipboard.request_contents(Gdk.atom_intern('TARGETS', False), offered, other)


def offered(_, data, program):
    # GTK gives up after half a minute. That says nothing about the program, a refusal does.
    if data.get_length() < 0 and time.monotonic() - program.asked > 5:
        return
    known, kinds = data.get_targets()
    keeper = owner('CLIPBOARD_MANAGER')          # offers the same kinds as the program that it has them from
    program.office = known and any(k.name().startswith('application/x-libreoffice-internal-id') for k in kinds) and not (
        keeper and part(keeper) == program.client)
    if not program.office:
        free(program)


def free(program):
    global holder
    if program is holder:
        holder = None
        freed.set()


def changed(*_):
    """A program may take the clipboard several times for one copy. What is there after a moment counts."""
    global looking, turn, fresh
    turn += 1
    if not ours():
        free(holder)                             # nothing to wait for any more: the host's text is gone
        fresh = fresh or not kept()
        meet()
    if not looking:
        looking = True
        GLib.timeout_add(50, look)


def look():
    global looking
    looking = False
    if not ours():
        ask(turn)
    return False


def ask(mine, tries=0, starting=False):
    # Writer briefly releases the clipboard. Ask for UTF-8 explicitly to avoid a Latin-1 fallback.
    if mine == turn and not ours():
        kind = Gdk.atom_intern(KINDS[tries % len(KINDS)], False)
        clipboard.request_contents(kind, copied, (mine, tries, starting))
    return False


def copied(_, data, asked):
    global last
    mine, tries, starting = asked
    if mine != turn or ours():
        return
    try:
        text = data.get_data().split(b'\0', 1)[0].decode() if data.get_length() > 0 else ''
    except UnicodeDecodeError:
        text = ''
    if not text:
        cycle, kind = divmod(tries, len(KINDS))
        if kind + 1 < len(KINDS):
            ask(mine, tries + 1, starting)
        elif cycle < len(AGAIN):
            GLib.timeout_add(AGAIN[cycle], ask, mine, tries + 1, starting)
        return
    if len(text) > LIMIT:
        return
    if starting:
        last = text
    elif text != last:
        report(mine, text)
    elif fresh and not kept():
        # Closing the terminal reclaims the selection before xfsettingsd takes it. Ignore both changes.
        GLib.timeout_add(150, report, mine, text)


def report(mine, text):
    global last, fresh
    if mine == turn and not ours():
        tell(event='clip', text=text)
        last, fresh = text, False
    return False


def begin():
    # The selection already present at startup predates this session.
    clipboard.connect('owner-change', changed)
    meet()
    if other:
        ask(turn, starting=True)


def paste(text):
    """The X server knows about the text when this returns."""
    global turn, last, fresh, holder
    if not ours():
        if kept():
            holder = None
        else:
            window = owner()
            if not (window and other and other.client == part(window)):
                meet()                           # so new that its event has not come yet
            holder = other if other and other.office is not False else None
    # Otherwise a program that did not let go of its own text the last time still has not.
    if holder:
        freed.clear()
        GLib.timeout_add(50, alive, holder)
    else:
        freed.set()
    turn += 1
    last, fresh = text, False
    Gtk.selection_owner_set(giver, Gdk.SELECTION_CLIPBOARD, GdkX11.x11_get_server_time(giver.get_window()))
    giver.get_display().sync()
    still()


def still():
    if not ours():
        raise RuntimeError('another program took the clipboard')


def let_go():
    """LibreOffice goes on pasting its own text after it has lost the clipboard: first it asks the new owner what there
    is, still taking keys, and only then it lets go (OwnerPossiblyChanged in vcl/unx/gtk3/gtkinst.cxx). So a key may come
    once that question is answered. Any other program is done as soon as it hears of the change. One that has not said
    yet what it is may be LibreOffice."""
    if not freed.wait(2.5):
        raise TimeoutError('the program that had the clipboard is busy')
    on_main(still)


def alive(program):
    """A program that has ended pastes nothing."""
    if program is not holder:
        return False
    try:
        program.window.get_attributes()
    except error.XError:
        free(program)
        return False
    return True


def requested(_, event):
    """Runs before GTK answers, so the rest waits for the next round of the main loop."""
    if holder and event.target.name() == 'TARGETS' and event.requestor.get_xid() & ~board.display.info.resource_id_mask == holder.client:
        GLib.idle_add(answered, holder, priority=GLib.PRIORITY_HIGH)
    return False


def answered(program):
    giver.get_display().sync()
    free(program)
    return False


# Gives the host's text to other programs. Gtk.Clipboard could do that too, but does not say who asks for what.
giver = Gtk.Invisible()
giver.add_events(Gdk.EventMask.PROPERTY_CHANGE_MASK)
giver.realize()
for name in ('UTF8_STRING', 'COMPOUND_TEXT', 'TEXT', 'STRING', 'text/plain;charset=utf-8', 'text/plain'):
    Gtk.selection_add_target(giver, Gdk.SELECTION_CLIPBOARD, Gdk.atom_intern(name, False), 0)
giver.connect('selection-get', lambda w, data, info, at: data.set_text(last, -1))
giver.connect('selection-request-event', requested)


def on_main(work, limit=3):
    """Lets the main loop do something and waits for it. When the main loop is stuck, the rest of the helper goes on
    after `limit` seconds, and the work is not done later either: by then the user may have copied something."""
    lock, done, failed, state = threading.Lock(), threading.Event(), [], dict(late=False)

    def run():
        with lock:
            if state['late']:
                return False
        try:
            work()
        except Exception as e:
            failed.append(e)
        done.set()
        return False
    GLib.idle_add(run, priority=GLib.PRIORITY_HIGH)
    if not done.wait(limit):
        with lock:
            state['late'] = True
        if not done.is_set():
            raise TimeoutError('the desktop does not answer')
    if failed:
        raise failed[0]


def size(w, h, scale):
    dpi = str(round(96 * scale))
    subprocess.run(['xfconf-query', '-c', 'xsettings', '-p', '/Xft/DPI', '-s', dpi])
    subprocess.run(['xfconf-query', '-c', 'xsettings', '-p', '/Gtk/CursorThemeSize', '-s', str(round(24 * scale))])
    subprocess.run(['xfconf-query', '-c', 'xfce4-panel', '-p', '/panels/panel-1/size', '-s', str(round(36 * scale))])
    subprocess.run(['screen-size', f'{w}x{h}'], check=True)
    fill(w, h)


def desk(flag):
    if flag not in DESKS:
        raise ValueError(f'no such desktop: {flag}')
    subprocess.run(['xfconf-query', '-c', 'xfce4-desktop', '-p', '/backdrop/screen0/monitorVirtual-1/workspace0/last-image',
                    '-n', '-t', 'string', '-s', f'/usr/share/deskmuster/desk-{flag}.png'], check=True)


def fill(w, h):
    """A desktop that was still starting can miss the change: its window grows, but the new part stays black.
    So look at the right and bottom edge of the screen itself, and start the desktop again if nothing was painted."""
    d = Device((w, h))
    root = d.d.screen().root
    spots = [(w - 3, h * i // 8) for i in range(1, 7)] + [(w * i // 8, h * 7 // 8) for i in range(1, 8)]

    def painted():
        try:
            return any(any(root.get_image(x, y, 1, 1, X.ZPixmap, 0xffffffff).data[:3]) for x, y in spots)
        except Exception:                        # the screen is changing size right now
            return False
    for attempt in range(3):
        end = time.monotonic() + (1 if attempt == 0 else 4)
        while time.monotonic() < end:
            if painted():
                d.d.close()
                return
            time.sleep(.1)
        subprocess.run(['pkill', '-x', 'xfdesktop'])
        time.sleep(.3)
        subprocess.Popen(['xfdesktop'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    d.d.close()


def ready():
    """Panel and wallpaper windows exist."""
    d = Device((0, 0))
    while not d.desktop_shown():
        time.sleep(.05)
    d.prepare()
    return d


def serve(more):
    device = ready()
    tell(event='ready', uptime=float(open('/proc/uptime').read().split()[0]))
    rest = b''
    while True:
        got = os.read(port, 65536)
        if not got:                              # nobody is connected on the host
            time.sleep(.2)
            continue
        rest += got
        *lines, rest = rest.split(b'\n')
        for line in lines:
            answer, m = {}, None
            try:
                m = json.loads(line)
                op = m['op']
                if op == 'text':
                    device.type(m['text'])
                elif op == 'clip':
                    on_main(lambda text=m['text']: paste(text))
                    let_go()
                    answer['set'] = True
                elif op == 'size':
                    size(m['w'], m['h'], m.get('scale', 1))
                elif op == 'desk':
                    desk(m['flag'])
                elif op == 'wheel':
                    b = 5 if m['n'] > 0 else 4
                    for _ in range(min(10, abs(m['n']))):
                        device.button(b, True)
                        device.button(b, False)
                elif op in more:
                    answer.update(more[op](m) or {})
                elif op != 'ping':
                    raise ValueError(op)
            except Exception as e:
                answer['error'] = f'{type(e).__name__}: {e}'
            tell(id=m.get('id') if isinstance(m, dict) else None, **answer)


def main(**more):
    global port
    port = os.open(PORT, os.O_RDWR)
    begin()
    threading.Thread(target=serve, args=(more,), daemon=True).start()
    Gtk.main()


if __name__ == '__main__':
    main()
