"""The AI's keyboard (guest/computer_service.py) and the user's input method (image/guest/device.py) take turns on one X server and must not borrow the same keys.
Run by hand, half a minute, offline, no window, no virtual machine. <rootfs>: a copy of the product's system, <kit>: the opt folder that guest/fetch.sh makes, <guest>: the guest folder to test:
  bwrap --unshare-all --die-with-parent --ro-bind <rootfs> / --tmpfs /tmp --tmpfs /run --tmpfs /mnt --tmpfs /home --tmpfs /opt --dev /dev --proc /proc --tmpfs /dev/shm --ro-bind <kit> /opt/noca-kit \\
    --ro-bind <guest> /mnt/guest --ro-bind image /mnt/image --clearenv --setenv PATH /usr/bin:/bin --setenv HOME /tmp --setenv LC_ALL C.UTF-8 \\
    --setenv PYTHONPATH /opt/noca-kit/extra:/opt/noca-kit/ctl-site:/opt/noca-kit/controllers /usr/bin/python3 -B /mnt/image/tests/two_keyboards.py [killed | stale] [plain] [DEVICE.py]
plain: NOCA's keyboard as it is, without computer_service.py. DEVICE.py: another one than image/guest/device.py; with the one from 8c7eb89 14 of the 24 turns are wrong.
killed: the AI's service is killed, as daemon.py does when it starts it again, and its keys keep their characters. The next one has to type all the same.
stale: the user has typed before the AI's service starts, so the helper's keys carry characters that will change. The service must not rely on them.
With computer_service.py from keys-v1 61bb124 both go wrong: after killed the AI refuses every Chinese character, in stale it types other ones."""
import importlib.util
import os
import random
import runpy
import subprocess
import sys
import time

WINDOW = """import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk
w = Gtk.Window(title='text'); v = Gtk.TextView(); w.add(v); w.set_default_size(700, 400); b = v.get_buffer()
save = lambda *_: open('/tmp/text', 'w').write(b.get_text(*b.get_bounds(), True))
b.connect('changed', save); save(); w.show_all(); Gtk.main()"""
os.environ.update(DISPLAY=':7', NO_AT_BRIDGE='1')
os.makedirs('/tmp/.X11-unix', exist_ok=True)
log = open('/tmp/log', 'ab', 0)
start = lambda *a: subprocess.Popen(a, stdout=log, stderr=log)
start('Xvfb', ':7', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'); time.sleep(1)
start('xfwm4', '--compositor=off'); time.sleep(1)
start('/usr/bin/python3', '-c', WINDOW); time.sleep(1.5)
subprocess.run(['xdotool', 'mousemove', '640', '400', 'click', '1']); time.sleep(.4)
from computer_controller.services import input_controller
if 'plain' not in sys.argv:
    run, runpy.run_module = runpy.run_module, lambda *a, **k: None
    runpy.run_path('/mnt/guest/computer_service.py')
    runpy.run_module = run
ai = input_controller._LinuxXTestBackend()
file = next((a for a in sys.argv[1:] if a.endswith('.py')), '/mnt/image/guest/device.py')
spec = importlib.util.spec_from_file_location('device', file)
device = importlib.util.module_from_spec(spec)
spec.loader.exec_module(device)
user = device.Device((0, 0))
user.prepare()


def by_ai(text):
    if not ai.supports('type', text=text):
        return
    for c in text:
        key = ai._text_key(c)
        ai.key_down(key); ai.key_up(key)


def right(by, text):
    global turns, bad
    subprocess.run(['xdotool', 'key', 'ctrl+a', 'Delete']); time.sleep(.3)
    by(text); time.sleep(.6)
    got = open('/tmp/text').read()
    turns, bad = turns + 1, bad + (got != text)
    return 'ok' if got == text else 'WRONG ' + (got or 'nothing arrived')


turns = bad = 0
shared = set(ai._spare_keycodes()) & set(user.free)
print(f'keys: the AI borrows {len(ai._spare_keycodes())}, the user {len(user.free)}, both {len(shared)}')
pool = [chr(0x4e00 + 7 * i) for i in range(400)]
random.Random(5).shuffle(pool)
first = ''.join(pool[:12])
if 'killed' in sys.argv or 'stale' in sys.argv:
    some, others, new = ''.join(pool[:20]) + 'éüñ', ''.join(pool[20:60]), ''.join(pool[100:140])
    if 'killed' in sys.argv:
        print('the AI types:', right(by_ai, some), '| the user:', right(user.type, others))
    else:
        print('the user types:', right(user.type, some))
    ai = input_controller._LinuxXTestBackend()  # nobody closed the one before
    for name, by, text in (('the AI, the same characters', by_ai, some), ('the AI, new ones', by_ai, new), ('the user, others', user.type, others),
                           ('the AI, the first again', by_ai, some), ('the user, the first', user.type, some), ('the AI, the others', by_ai, others)):
        print(f'after the start, {name}:', right(by, text), flush=True)
    print(f'{bad} of {turns} turns wrong')
    sys.exit(bool(bad or shared))
for name, one, other in (('the user', by_ai, user.type), ('the AI', user.type, by_ai)):
    for n in (10, 40, 90, 140):
        print(f'{name} types {n:3d} characters in between:', right(one, first), '|', right(other, ''.join(pool[12:12 + n])), '|', right(one, first), flush=True)
print(f'{bad} of {turns} turns wrong')
sys.exit(bool(bad or shared))
