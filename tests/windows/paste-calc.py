"""Disposable guest fixture for paste.ts. The terminal runs this in the new VM only."""
import os
import platform
import signal
import subprocess
import tempfile
import time
import xml.etree.ElementTree as xml
from pathlib import Path
from Xlib import display, XK

if 'microsoft' in platform.release().lower() or not Path('/opt/noca-kit/guest/guard.py').is_file():
    raise SystemExit('Only in a DeskMuster guest')
x = display.Display()
ctrl = x.keysym_to_keycode(XK.string_to_keysym('Control_R'))


def until(check):
    deadline = time.monotonic() + 45
    while not check():
        if time.monotonic() > deadline:
            raise TimeoutError('Calc did not reach the next step')
        time.sleep(.01)


def tell(text):
    subprocess.run(['xclip', '-selection', 'clipboard', '-i'], input=text, text=True, check=True)


def active(what):
    return subprocess.run(['xdotool', 'getactivewindow', what], text=True, capture_output=True).stdout.strip()


T = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0'
O = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0'
P = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0'


def play(n, path):
    path.write_text(f"""<office:document xmlns:office="{O}" xmlns:table="{T}" xmlns:text="{P}"
    office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.spreadsheet">
    <office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row>
    <table:table-cell office:value-type="string"><text:p>OLD{n}</text:p></table:table-cell>
    </table:table-row></table:table></office:spreadsheet></office:body></office:document>""")
    app = subprocess.Popen(['soffice', '--nologo', '--norestore', '--calc', path], start_new_session=True)
    until(lambda: path.name in active('getwindowname'))
    pid = int(active('getwindowpid'))
    assert os.getpgid(pid) == app.pid and Path(f'/proc/{pid}/comm').read_text().strip() == 'soffice.bin'
    subprocess.run(['wmctrl', '-r', ':ACTIVE:', '-b', 'add,maximized_vert,maximized_horz'], check=True)
    time.sleep(.5)
    tell(f'READY {n} {pid}')
    if n > 20:
        # Only the host paste uses right Ctrl. Stop exactly our own Calc, never another window.
        until(lambda: x.query_keymap()[ctrl // 8] & (1 << (ctrl % 8)))
        assert app.poll() is None and os.getpgid(pid) == app.pid
        os.kill(pid, signal.SIGSTOP)
        try:
            time.sleep(.36 if n == 21 else 1.65)
        finally:
            os.kill(pid, signal.SIGCONT)
    assert app.wait(timeout=60) == 0
    # Read the saved sheet. No duplicate, stray V, or unnoticed paste in a different cell.
    rows = xml.parse(path).findall(f'.//{{{T}}}table-row')
    values = [''.join(p.itertext()) for row in rows for p in row.iter(f'{{{P}}}p') if ''.join(p.itertext())]
    first = [''.join(c.itertext()).strip() for c in rows[0].findall(f'{{{T}}}table-cell')]
    ok = values == [f'OLD{n}', f'HOST{n}'] and ((first[1:2] == [f'HOST{n}']) == (n != 22))
    tell(f'RESULT {n} ' + ('ok' if ok else repr(values)))
    time.sleep(.6)


with tempfile.TemporaryDirectory() as home:
    for n in range(1, 23):
        try:
            play(n, Path(home) / f'round{n}.fods')
        except Exception as error:
            tell(f'ERROR {n} {error!r}')
            raise
