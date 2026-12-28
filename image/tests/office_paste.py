"""How long after the helper's answer does LibreOffice still paste its own text?   Runs inside clipboard.sh:
  SCRIPT=office_paste.py image/tests/clipboard.sh <rootfs> <helper.py> <mode> <idle seconds> <rounds> <delays in ms ...>
The spreadsheet copies a cell itself, idles, Ctrl goes down, the host's text goes to the helper, and V comes that long
after the answer: the order of the product. Modes: calm, busy (moves and calculates again right before), load (as busy, both processors taken),
held (the spreadsheet does nothing for 150 ms, from just before the text is sent).
Two processors, like a virtual machine. Everything pasted stays in the sheet and is read from there at the end."""
import os
import subprocess
import sys
import threading
import time

from office import X, h, k, key, owner, read

mode, idle, rounds, delays = sys.argv[1], float(sys.argv[2]), int(sys.argv[3]), [float(d) for d in sys.argv[4:]]
if mode == 'load':
    for _ in range(3):
        subprocess.Popen(['python3', '-c', 'while True: pass'])
took, waits = [], []
for c, delay in enumerate(delays, 1):
    for n in range(rounds):
        before = owner()
        k.ctrl('Home')
        k.ctrl('c')
        t = time.monotonic()
        while owner() in (0, before) and time.monotonic() - t < 5:
            time.sleep(.01)
        time.sleep(.15)
        for _ in range(c):
            k.tap('Right')
        for _ in range(n):
            k.tap('Down')
        time.sleep(max(idle, .15))
        if mode in ('busy', 'load'):
            for name in ('Right', 'Left', 'Down', 'Up') * 5:
                k.tap(name)
            if n % 2:
                k.tap('F9')
        key('Control_L', True)
        if mode == 'held':
            subprocess.run(['pkill', '-STOP', 'soffice.bin'])
            threading.Timer(.15, subprocess.run, [['pkill', '-CONT', 'soffice.bin']]).start()
        t = time.monotonic()
        m = h.ask('clip', text=f'H{c}.{n}')
        took.append(time.monotonic() - t)
        if 'error' in m:
            waits.append(m)
        if delay:
            time.sleep(delay / 1000)
        key('v', True)
        key('v', False)
        key('Control_L', False)
        time.sleep(.8 if mode in ('busy', 'load') else .4)
k.ctrl('Home')
k.ctrl('a')
time.sleep(.3)
k.ctrl('c')
time.sleep(2)
rows = [line.split('\t') for line in (read(20) or '').split('\n')]
took.sort()
print(f'{mode}, idle {idle:g} s; answered after {took[len(took) // 2] * 1000:.1f} ms, at most {took[-1] * 1000:.1f}; errors {len(waits)} {waits[:1]}')
for c, delay in enumerate(delays, 1):
    got = [rows[n][c] if n < len(rows) and c < len(rows[n]) else None for n in range(rounds)]
    own, right = got.count('OWN'), sum(g == f'H{c}.{n}' for n, g in enumerate(got))
    print(f'  V {delay:4g} ms after the answer: {own:3} its own, {right:3} right, {rounds - own - right:3} else {[g for n, g in enumerate(got) if g not in ("OWN", f"H{c}.{n}")][:3]}')
sys.stdout.flush()
os._exit(0)
