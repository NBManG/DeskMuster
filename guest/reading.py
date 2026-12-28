"""Turns a finished file into text and pictures, so that the host never has to parse one. The parsing itself is done by
convert.py in a process of its own; this side only starts it and collects the result."""
import recognition_zh as recognition
import base64
import io
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from PIL import ImageGrab

LIMIT_S = 150


class Unreadable(Exception):
    pass


def convert(name, data):
    """-> dict(text, pictures: [dict(type, data)], cut). Pictures are base64; the first one serves as the preview."""
    with tempfile.TemporaryDirectory(prefix='read-') as folder:
        source = Path(folder, 'source' + Path(name).suffix.lower())
        source.write_bytes(data)
        try:
            done = subprocess.run(['/usr/bin/python3', '-IB', str(Path(__file__).with_name('convert.py')), str(source)], cwd=folder,
                                  stdin=subprocess.DEVNULL, capture_output=True, timeout=LIMIT_S)
        except subprocess.TimeoutExpired as error:
            raise Unreadable('timeout') from error
        if done.returncode:
            print('read:', done.stderr.decode(errors='replace')[-600:], file=sys.stderr, flush=True)
            raise Unreadable('convert')
        facts = json.loads(done.stdout)
        pictures = [dict(type='image/png', data=base64.b64encode(Path(folder, p).read_bytes()).decode()) for p in facts['pictures']]
        return dict(text=facts['text'], pictures=pictures, cut=facts['cut'])


def screen():
    """The whole desktop as it is now, PNG."""
    from PIL import Image
    from Xlib import X, display
    shown = display.Display()
    try:
        root = shown.screen().root
        size = root.get_geometry()
        out = io.BytesIO()
        Image.frombytes('RGB', (size.width, size.height), root.get_image(0, 0, size.width, size.height, X.ZPixmap, 0xffffffff).data, 'raw', 'BGRX').save(out, 'PNG', compress_level=3)
        return out.getvalue()
    finally:
        shown.close()


def drawn():
    """More on the screen than an empty window: between its title and the task bar there are toolbars and a page."""
    screen = ImageGrab.grab(xdisplay=os.environ.get('DISPLAY', ':0')).convert('L')
    return len(screen.crop((0, screen.height // 20, screen.width, screen.height * 9 // 10)).getcolors()) > 20


def windows():
    """id -> title of every window. Empty if they cannot be listed."""
    try:
        rows = subprocess.run(['wmctrl', '-l'], capture_output=True, text=True, timeout=5).stdout.splitlines()
    except (OSError, subprocess.TimeoutExpired):
        return {}
    return {row.split()[0]: row for row in rows if row.split()}


def open_folder(path, wanted, last=None):
    """Leaves the folder open on the screen and comes back when its window is there. last: what this gave the time before; if that window still shows
    the same folder it is brought to the front instead of opening one more. Returns (path, window)."""
    before = windows()
    if last and last[0] == str(path) and f' {Path(path).name} - Thunar' in before.get(last[1], ''):
        subprocess.run(['wmctrl', '-i', '-a', last[1]], timeout=5)
        return last
    subprocess.Popen(['thunar', str(path)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    end = time.monotonic() + 8
    while wanted() and not set(windows()) - set(before) and time.monotonic() < end:
        time.sleep(.2)
    time.sleep(.5)   # drawn
    return (str(path), new[0]) if (new := [*set(windows()) - set(before)]) else None


def present(path, seconds, wanted, stay=False):
    """Opens a document on the desktop, read only, and closes its window again, at once when wanted() says no more. stay: leaves it open and returns its window."""
    def windows():
        rows = subprocess.run(['wmctrl', '-l'], capture_output=True, text=True, timeout=5).stdout.splitlines()
        return {row.split()[0] for row in rows if path.name in row}
    before = windows()
    subprocess.Popen(['soffice', '--norestore', '--view', str(path)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    end = time.monotonic() + 15
    while not (new := windows() - before):
        if not wanted():
            return None
        if time.monotonic() > end:
            raise TimeoutError('no window')
        time.sleep(.2)
    while wanted() and not drawn() and time.monotonic() < end:   # after a start of the machine the window stays empty for seconds
        time.sleep(.2)
    if stay:
        return min(new)
    end = time.monotonic() + seconds
    while wanted() and time.monotonic() < end:
        time.sleep(.1)
    for ident in new:
        subprocess.run(['wmctrl', '-i', '-c', ident], timeout=5)
    end = time.monotonic() + 5
    while wanted() and windows() - before and time.monotonic() < end:
        time.sleep(.2)


def put_away(ident):
    """Closes the document that present() left open: it is read only and would stand in the way of a task that goes on with this file. Not once somebody edits it."""
    # Match both traditional and simplified Chinese read-only window titles.
    if re.search(recognition.READ_ONLY, windows().get(ident, ''), re.I):
        subprocess.run(['wmctrl', '-i', '-c', ident], timeout=5)
