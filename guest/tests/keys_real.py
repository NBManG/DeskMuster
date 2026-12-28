"""Real Chromium, real X server, real NOCA keys: random common characters, every wrong one is printed. Not part of the everyday tests, 1000 characters take about 20 seconds.
Offline, on two processors like a test computer, inside a copy of the product's system (<rootfs>) with NOCA (<kit>, the opt folder that guest/fetch.sh makes). No window, no virtual machine:
  taskset -c 2,3 bwrap --unshare-all --die-with-parent --ro-bind <rootfs> / --tmpfs /tmp --tmpfs /run --tmpfs /mnt --tmpfs /home --tmpfs /opt --dev /dev --proc /proc --tmpfs /dev/shm \\
    --ro-bind <kit> /opt/noca-kit --ro-bind guest /mnt/guest --clearenv --setenv PATH /usr/bin:/bin --setenv HOME /tmp --setenv LC_ALL C.UTF-8 \\
    --setenv PYTHONPATH /opt/noca-kit/extra:/opt/noca-kit/ctl-site:/opt/noca-kit/controllers /usr/bin/python3 -B /mnt/guest/tests/keys_real.py [characters] [busy processes] [plain]
plain: NOCA as it is, without computer_service.py. About 7 of 100 characters are then wrong; without errors there the test says nothing."""
import json, multiprocessing, os, random, runpy, subprocess, sys, time, urllib.parse, urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_input as zh

total, busy, plain = int((sys.argv[1:2] or ['2000'])[0]), int((sys.argv[2:3] or ['4'])[0]), 'plain' in sys.argv
os.environ.update(DISPLAY=':7', NO_AT_BRIDGE='1')
os.makedirs('/tmp/.X11-unix', exist_ok=True)
log = open('/tmp/log', 'ab', 0)
start = lambda *a: subprocess.Popen(a, stdout=log, stderr=log)
start('Xvfb', ':7', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'); time.sleep(1)
start('xfwm4', '--compositor=off'); time.sleep(1)
page = '<!doctype html><meta charset=utf-8><textarea id=t rows=14 cols=60 autofocus></textarea>'
start('/usr/lib/chromium/chromium', '--no-sandbox', '--no-first-run', '--disable-gpu', '--disable-dev-shm-usage', '--ozone-platform=x11', '--user-data-dir=/tmp/p', '--window-position=0,0',
      '--remote-debugging-port=9333', '--remote-allow-origins=*', '--force-renderer-accessibility=complete', 'data:text/html;charset=utf-8,' + urllib.parse.quote(page))
for _ in range(120):
    try:
        tab = next(t for t in json.load(urllib.request.urlopen('http://127.0.0.1:9333/json/list', timeout=1)) if t['type'] == 'page'); break
    except Exception:
        time.sleep(.25)
from websockets.sync.client import connect
link = connect(tab['webSocketDebuggerUrl'])


def js(code):
    link.send(json.dumps(dict(id=1, method='Runtime.evaluate', params=dict(expression=code))))
    while True:
        r = json.loads(link.recv())
        if r.get('id') == 1:
            return r['result']['result'].get('value')


time.sleep(1.5)
subprocess.run(['xdotool', 'mousemove', '300', '300', 'click', '1']); time.sleep(.5)
from computer_controller.services import input_controller
if not plain:
    run, runpy.run_module = runpy.run_module, lambda *a, **k: None
    runpy.run_path(str(Path(__file__).parents[1] / 'computer_service.py'))
    runpy.run_module = run
keys = input_controller._LinuxXTestBackend()


def typed(text):
    """The same calls as execute_type_text."""
    js("t.value='';t.focus()")
    assert keys.supports('type', text=text)
    for c in text:
        key = keys._text_key(c)
        keys.key_down(key); keys.key_up(key)
    for _ in range(60):
        time.sleep(.1)
        got = js('t.value')
        if len(got.encode('utf-16')) >= len(text.encode('utf-16')):
            break
    return got


def spin():
    while True:
        pass


common = (zh.COMMON)
some = random.Random(1)
for _ in range(busy):
    multiprocessing.Process(target=spin, daemon=True).start()
wrong, done, began = [], 0, time.monotonic()
while done < total:
    text = '\n'.join(''.join(some.choices(common, k=24)) for _ in range(8))
    got = typed(text)
    wrong += [(a, b) for a, b in zip(text, got) if a != b] if len(got) == len(text) else [('length', len(text), len(got))]
    done += len(text)
odd = zh.PUNCTUATION
seen = odd if plain else typed(odd)            # NOCA alone refuses the full-width space
keys.supports('type', text=zh.HELD); js("t.value=''")
keys.key_down(zh.HELD); time.sleep(2); keys.key_up(zh.HELD); time.sleep(.5)          # a computer that stood still between down and up
held = len(js('t.value'))
print(json.dumps(dict(characters=done, wrong=len(wrong), first=wrong[:8], special_characters=seen == odd or seen, held_for_two_seconds=held), ensure_ascii=False), flush=True)
os._exit(bool(wrong) or seen != odd or held != 1)
