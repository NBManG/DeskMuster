"""order.py DEVICE.py [rounds]: types mixed rare characters into the open window again and again and compares what arrived."""
import importlib.util, sys, time
from pathlib import Path
import gi

sys.path.insert(0, str(Path(__file__).resolve().parent))
from zh_input import line
gi.require_version('Gtk', '3.0')
from gi.repository import Gdk, GLib, Gtk
spec = importlib.util.spec_from_file_location('dev', sys.argv[1]); dev = importlib.util.module_from_spec(spec); spec.loader.exec_module(dev)
d = dev.Device((0, 0)); d.prepare(); board = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD); bad = 0; n = int(sys.argv[2])
def press(*names):
    codes = [d.keys.get(dev.XK.string_to_keysym(x)) or d.plain[x][0] for x in names]
    for c in codes: d.key(c, True)
    for c in reversed(codes): d.key(c, False)
def until(s):
    end = time.monotonic() + s
    while time.monotonic() < end:
        while Gtk.events_pending(): Gtk.main_iteration()
        time.sleep(.01)
t = time.monotonic()
for i in range(n):
    press('Control_L', 'a'); press('Delete'); until(.1)
    d.type(line); until(.2); press('Control_L', 'a'); press('Control_L', 'c'); until(.4)
    got = (board.wait_for_text() or '').strip()
    if got != line: bad += 1; print(repr(got))
print(f'{sys.argv[1]}: wrong {bad} of {n}, {time.monotonic() - t:.0f} s')
