"""Before telling the host that X11 works, check what GTK actually received. No Windows clipboard."""
import os
import pwd
import socket
from pathlib import Path
import sys
import threading
import time
import helper

sys.path.insert(0, '/opt/noca-kit/guest')
import dm_machine

Gtk, GLib = helper.Gtk, helper.GLib
ready = helper.ready


def check():
    if dm_machine.IMPORTED:
        import browser
        browser.check(dm_machine.BROWSER)
    device = ready()
    window, entry = [], []
    focused, clicked = threading.Event(), threading.Event()
    def show():
        w = Gtk.Window()
        field = Gtk.Entry()
        w.add(field)
        w.set_keep_above(True)
        field.connect('button-press-event', lambda *_: clicked.set())
        window.append(w)
        entry.append(field)
        field.connect('focus-in-event', lambda *_: focused.set())
        w.show_all()
        w.present()
        field.grab_focus()
    GLib.idle_add(show)
    if not focused.wait(10):
        raise RuntimeError('focus')
    time.sleep(.15)
    xy = []
    moved = threading.Event()
    def locate():
        _, x, y = entry[0].get_window().get_origin()
        xy.extend((x + 12, y + 12))
        moved.set()
    GLib.idle_add(locate)
    if not moved.wait(3):
        raise RuntimeError('position')
    device.pointer(*xy)
    device.button(1, True)
    device.button(1, False)
    if not clicked.wait(3):
        raise RuntimeError('click')
    # Exercise Chinese input and full-width punctuation in GTK.
    text = '你好，今天开会。'
    device.type(text)
    finished = threading.Event()
    result = []
    def read():
        result.append(entry[0].get_text())
        window[0].destroy()
        finished.set()
    GLib.idle_add(read)
    if not finished.wait(5) or result != [text]:
        raise RuntimeError('input')
    return device


def verify(_request):
    raw = Path('/sys/firmware/qemu_fw_cfg/by_name/opt/deskmuster/boot/raw')
    records = Path('/var/lib/deskmuster')
    account = pwd.getpwuid(os.getuid())
    if not dm_machine.IMPORTED or account.pw_name != dm_machine.USER or account.pw_dir != str(dm_machine.WORK.parent):
        raise RuntimeError('account')
    if not os.getuid() or not raw.exists() or os.access(raw, os.R_OK) or not records.exists() or os.access(records, os.R_OK) or os.access(records, os.X_OK):
        raise RuntimeError('access')
    if 'NoNewPrivs:\t1' not in Path('/proc/self/status').read_text() or set(os.getgroups()) - {os.getgid()}:
        raise RuntimeError('groups')
    for address in [('0.0.0.0', 8070), ('127.0.0.1', 8090)]:
        with socket.socket() as probe:
            try:
                probe.bind(address)
            except OSError:
                continue
            raise RuntimeError('socket')
    return {'verified': True}


helper.ready = check
helper.main(verify=verify)
