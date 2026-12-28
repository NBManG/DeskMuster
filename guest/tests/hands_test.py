"""Taking over while a tool is still busy: nothing is pressed any more, and nobody waits for what only looks. NOCA_KIT=<opt> python3 -B guest/tests/hands_test.py
The gate between two processes, and NOCA's real classes for keys and pages with a keyboard and a browser that are made up."""
import asyncio
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

TOP = tempfile.mkdtemp()
os.environ['XDG_RUNTIME_DIR'] = TOP
sys.path[:0] = [str(Path(__file__).resolve().parents[1]), *(str(Path(os.environ['NOCA_KIT']) / part) for part in ('controllers', 'ctl-site'))]
import hands

gate, other = hands.Gate(), hands.Hands()


def refused(act):
    try:
        act()
    except hands.Off:
        return True


# Held: not free yet, but the gate is shut. What goes with it still goes; after it nothing.
other.down('ctrl')
assert not gate.close() and gate.shut
other.down('s')
other.up('s')
other.up('s')
assert not gate.close()
other.up('ctrl')
assert gate.close() and refused(lambda: other.down('a')) and other.off() and not other.held
gate.open()
other.down('a')
other.up('a')
assert not other.off()
# One that is never let go counts for its time only.
other.down('lost', .2)
assert not gate.close()
time.sleep(.8)     # on a busy computer the timer comes late
assert gate.close()
gate.open()
# Somebody deletes the files: both sides find the new ones.
for name in ('gate', 'press'):
    os.unlink(Path(TOP, 'noca', name))
assert gate.close() and refused(lambda: other.down('a'))
gate.open()

# Another process presses as fast as it can. From the moment the gate is shut and press was free, nothing more is pressed.
script = '''import sys, time; sys.path.insert(0, sys.argv[1]); import hands
h, end, at = hands.Hands(), time.monotonic() + 3, []
print('up', flush=True)
while time.monotonic() < end:
    try:
        h.down('k')
    except hands.Off:
        time.sleep(.0005)
        continue
    at.append(time.monotonic()); h.up('k'); time.sleep(.0002)
print(*at, sep=chr(10))
'''
with subprocess.Popen([sys.executable, '-c', script, str(Path(hands.__file__).parent)], stdout=subprocess.PIPE, text=True) as busy:
    busy.stdout.readline()
    shut = []
    for _ in range(40):
        time.sleep(.02)
        begun = time.monotonic()
        while not gate.close():
            assert time.monotonic() < begun + .5
        free = time.monotonic()
        time.sleep(.02)
        shut.append((free, time.monotonic(), free - begun))
        gate.open()
    pressed = [float(line) for line in busy.stdout]
assert len(pressed) > 200 and not [p for p in pressed for a, b, _ in shut if a < p < b], 'pressed behind the gate'
print(f'{len(pressed)} presses, shut 40 times, the longest wait {max(s[2] for s in shut) * 1000:.0f} ms')
# A daemon that dies leaves the gate open.
subprocess.run([sys.executable, '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import hands; assert hands.Gate().close()', str(Path(hands.__file__).parent)], check=True)
assert not other.off()

# ---- NOCA's keyboard ----
from computer_controller.core import physical_input
from computer_controller.services import coordinator, input_controller

done, state = [], input_controller._SubmissionState


class Keyboard(input_controller._LinuxXTestBackend):
    def __init__(self):
        pass


for name in ('key_down', 'key_up', 'button_down', 'button_up', 'scroll_button', 'move'):
    setattr(input_controller._LinuxXTestBackend, name, lambda self, *a, _n=name, **k: done.append((_n, *a)) or state.SUBMITTED)
physical_input.PhysicalInputSession.checkpoint = lambda self: None
coordinator._cancelled_or_expired = lambda *a: False
mine = hands.computer(input_controller._LinuxXTestBackend)
keys, between = Keyboard(), lambda: physical_input.PhysicalInputSession.checkpoint(None)
keys.key_down('ctrl')
assert not gate.close()
between()                                        # not between ctrl and s
keys.key_down('s'), keys.key_up('s'), keys.key_up('ctrl')
assert gate.close() and [d[1] for d in done] == ['ctrl', 's', 's', 'ctrl']
done.clear()
assert {keys.key_down('a'), keys.button_down('left'), keys.move(1, 2), keys.scroll_button(1, horizontal=False, pressed=True)} == {state.NOT_SUBMITTED} and not done and coordinator._cancelled_or_expired()
try:
    between()
    raise SystemExit('a long text goes on')
except physical_input.PhysicalInputCancelled:
    pass
gate.open()
keys.button_down('left')                         # a drag: it goes on for a moment, then it is broken off and the button let go
assert not gate.close() and keys.move(3, 4) == state.SUBMITTED
time.sleep(.3)
try:
    between()
    raise SystemExit('the drag goes on')
except physical_input.PhysicalInputCancelled:
    keys.button_up('left')
assert gate.close()
gate.open()
between()

# ---- NOCA's browser ----
from cdp_use import CDPClient

sent = []


async def send_raw(self, method, params=None, session_id=None):
    sent.append(method + ':' + str((params or {}).get('type')))
    if (params or {}).get('functionDeclaration', '').startswith('slow'):
        await asyncio.sleep(1)
    return {}
CDPClient.send_raw = send_raw
hands.browser(CDPClient)
client = CDPClient('ws://x')


async def pages():
    say = lambda method, **params: client.send_raw(method, params, 's')
    await say('Input.dispatchMouseEvent', type='mousePressed', button='left')
    assert not gate.close()
    await say('Input.dispatchMouseEvent', type='mouseReleased', button='left')
    assert gate.close()
    sent.clear()
    for method, params in (('Input.dispatchMouseEvent', dict(type='mousePressed', button='left')), ('Input.dispatchKeyEvent', dict(type='keyDown', code='Enter')), ('Input.dispatchKeyEvent', dict(type='char', text='a')), ('Input.insertText', dict(text='x')),
                           ('Runtime.callFunctionOn', dict(functionDeclaration='function() { this.click(); }')), ('Page.navigate', dict(url='http://x/')), ('Page.bringToFront', {}),
                           ('DOM.setFileInputFiles', dict(files=['/x'], backendNodeId=1)), ('Input.synthesizeScrollGesture', dict(x=1, y=1))):
        try:
            await say(method, **params)
            raise SystemExit(f'{method} behind the gate')
        except hands.Off:
            pass
    assert not sent
    await say('Page.captureScreenshot')          # looking goes on
    await say('Runtime.callFunctionOn', functionDeclaration='function() { return this.value }')
    await say('Input.dispatchKeyEvent', type='keyUp', code='a')
    assert len(sent) == 3
    gate.open()
    slow = asyncio.create_task(say('Runtime.callFunctionOn', functionDeclaration='slow; this.click()'))      # a page that asks something answers late
    await asyncio.sleep(.05)
    assert not gate.close()
    await asyncio.sleep(.4)
    assert gate.close()
    await slow
    gate.open()
asyncio.run(pages())
print('hands: all good', flush=True)
os._exit(0)
