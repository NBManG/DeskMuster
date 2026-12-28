"""Opens a program, a file, a folder or a web page on the desktop for a desktop step, and waits until its window can be used.

Without this the model had no way to do it: it opened a terminal window on the desktop with the keys, typed commands into it, looked for its windows,
and went back there to look at the saved file. That was half the time of a small letter."""
from recognition_zh import NAMES
import asyncio
import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path

import dm_machine

HOME = Path.home()
# Imported computers may only have Chrome. Share the browser tool profile.
BROWSER = str(Path(__file__).with_name('open-chromium')) if dm_machine.IMPORTED else 'chromium'
WORK = HOME / 'work'
OFFICE = 'libreoffice'
PROGRAMS = dict(
    writer=(['libreoffice', '--norestore', '--writer'], OFFICE), calc=(['libreoffice', '--norestore', '--calc'], OFFICE),
    editor=(['mousepad', '--opening-mode=window'], 'mousepad'), files=(['thunar'], 'thunar'), browser=([BROWSER], 'chrom'),
    settings=(['xfce4-settings-manager'], 'xfce4-settings-manager'))
KINDS = {**dict.fromkeys(('docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods', 'csv', 'pptx', 'ppt', 'odp'), (['libreoffice', '--norestore'], OFFICE)),
         **dict.fromkeys(('pdf', 'html', 'htm', 'svg', 'webp', 'mp4', 'webm', 'mp3'), ([BROWSER], 'chrom')),
         **dict.fromkeys(('png', 'jpg', 'jpeg', 'gif', 'bmp'), (['ristretto'], 'ristretto'))}
FIRST, AGAIN = 20, 4     # seconds a window may take; a program that runs already may just show it in a window that is there
SITE = re.compile(r'(?:https?://)\S+|(?:[\w-]+\.)+(?:com|cn|org|net|io|co|gov|edu|app|dev|ai|me|info)(?::\d+)?(?:/\S*)?', re.I)


class No(Exception):
    """Said to the model."""


def address(what):
    what = what.strip()
    return None if not SITE.fullmatch(what) else what if re.match('https?://', what, re.I) else 'https://' + what


def inside(path):
    """A file or folder of the person at this computer. Hidden ones are settings of programs."""
    full = Path(re.sub(r'^~(?=/|$)', str(HOME), path.strip().removeprefix('file://')))
    full = (full if full.is_absolute() else WORK / full).resolve()
    if not full.is_relative_to(HOME.resolve()) or any(p.startswith('.') for p in full.relative_to(HOME.resolve()).parts):
        raise No(f'Only files and folders in {HOME} that are not hidden.')
    if not full.exists():
        raise No(f'There is no {full}. If it was to be saved there, it was not.')
    return full


def meant(what):
    """-> (command, class of its windows, a name for the person who watches)."""
    if name := NAMES.get(re.sub(r'[\s_.-]', '', what).lower()):
        return (*PROGRAMS[name], what.strip())
    if url := address(what):
        if '/' in what or not (WORK / what.strip()).exists():
            return [BROWSER, url], 'chrom', url.split('?')[0]
    if re.match(r'(?!file:)[a-z][\w+.-]*:', what.strip(), re.I):
        raise No('Only web addresses that begin with http:// or https://.')
    if not re.search(r'[/.]', what) and not (WORK / what.strip()).exists():
        raise No('Give one of writer, calc, editor, files, browser, settings, or a path, or a web address. Anything else is started in a terminal step.')
    full = inside(what)
    if full.is_dir():
        return ['thunar', str(full)], 'thunar', full.name
    command, kind = KINDS.get(full.suffix[1:].lower(), PROGRAMS['editor'])   # a script is shown, never run
    if command == PROGRAMS['editor'][0] and b'\0' in full.open('rb').read(4096):
        raise No('No program here shows this kind of file.')
    return [*command, str(full)], kind, full.name


def windows():
    """(the active one, id -> (class, title)) without panels, the desktop and pictures that a program shows while it starts."""
    from Xlib import X, display, error
    screen = display.Display()
    try:
        root, atom = screen.screen().root, screen.intern_atom
        read = lambda w, name: (found.value if (found := w.get_full_property(atom(name), X.AnyPropertyType)) else ())
        active, skip, rows = [*read(root, '_NET_ACTIVE_WINDOW'), 0][0], {atom('_NET_WM_WINDOW_TYPE_' + t) for t in ('DESKTOP', 'DOCK', 'SPLASH', 'NOTIFICATION')}, {}
        for ident in read(root, '_NET_CLIENT_LIST_STACKING') or read(root, '_NET_CLIENT_LIST'):   # the lowest first
            w = screen.create_resource_object('window', ident)
            try:
                if not skip & set(read(w, '_NET_WM_WINDOW_TYPE')):
                    rows[ident] = ((w.get_wm_class() or ('', ''))[1].lower(), bytes(read(w, '_NET_WM_NAME')).decode(errors='replace'))
            except error.XError:
                pass    # closed just now
        return active, rows
    finally:
        screen.close()


def drawn(ident):
    """More in the window than one empty colour."""
    from PIL import Image
    from Xlib import X, display, error
    screen = display.Display()
    try:
        w = screen.create_resource_object('window', ident)
        g, root = w.get_geometry(), screen.screen().root
        at, all_ = root.translate_coords(w, 0, 0), root.get_geometry()
        left, top = max(0, at.x), max(0, at.y)
        wide, high = min(all_.width, at.x + g.width) - left, min(all_.height, at.y + g.height) - top
        if wide < 1 or high < 1:
            return True
        shown = Image.frombytes('RGB', (wide, high), root.get_image(left, top, wide, high, X.ZPixmap, 0xffffffff).data, 'raw', 'BGRX').convert('L')
        return len(shown.getcolors()) > 20
    except error.XError:
        return True
    finally:
        screen.close()


def here(before, now, kind):
    """The window that came: a new one in front, or one of a program that ran already and now shows something else or came to the front."""
    (was, old), (active, rows) = before, now
    if active not in rows:
        return None
    if active not in old:
        return active
    title = lambda row: row[1].lstrip('*')
    if kind in rows[active][0] and (active != was or title(rows[active]) != title(old[active])):
        return active
    return None


async def show(what, wanted):
    """-> dict(window=title) or dict(note=...). wanted(): False once the computer is in other hands; then nothing is started any more, and what was started is not waited for."""
    command, kind, _ = await asyncio.to_thread(meant, what)
    before = await asyncio.to_thread(windows)
    if not wanted():
        return dict(note='Not opened: the user took over the computer first. When you go on, look first, then open it if it is still needed.')
    try:
        started = subprocess.Popen(command, cwd=WORK, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    except OSError as error:
        raise No(f'{command[0]} could not be started: {error.strerror}') from None
    threading.Thread(target=started.wait, daemon=True).start()   # no zombies. A thread of its own: it lasts as long as the window
    runs = any(kind in row[0] for row in before[1].values())
    begun = time.monotonic()
    limit = begun + (AGAIN if runs and kind != OFFICE else FIRST)
    found = now = None
    while wanted() and time.monotonic() < limit:
        now = await asyncio.to_thread(windows)
        if found := here(before, now, kind):
            break
        await asyncio.sleep(.1)
    if not found:
        title = (now or before)[1].get((now or before)[0], ('', ''))[1]
        return dict(note=f'No new window came to the front in {time.monotonic() - begun:.0f} seconds. In front is still “{title}”. Look at the picture before you type anything.')
    ready = time.monotonic() + 5
    while wanted() and time.monotonic() < ready and not await asyncio.to_thread(drawn, found):
        await asyncio.sleep(.1)
    await asyncio.sleep(.3)
    now = await asyncio.to_thread(windows)
    return dict(window=now[1].get(now[0], ('', ''))[1])


async def saved(path):
    """What is in a file, read from the disk. In a process of its own: the file may come from anywhere."""
    full = await asyncio.to_thread(inside, path)
    if full.is_dir():
        return dict(path=str(full), entries=sorted(p.name + '/' * p.is_dir() for p in full.iterdir() if not p.name.startswith('.'))[:200])
    asked = await asyncio.create_subprocess_exec('/usr/bin/python3', '-IB', str(Path(__file__).with_name('peek.py')), str(full), stdin=subprocess.DEVNULL,
                                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={k: v for k, v in os.environ.items() if k in ('PATH', 'HOME', 'LANG', 'LC_ALL')})
    try:
        out, _ = await asyncio.wait_for(asked.communicate(), 20)
        said = json.loads(out)
    except (asyncio.TimeoutError, ValueError):
        said = dict(note='Its content could not be read here.')
    finally:
        if asked.returncode is None:
            asked.kill()
    info = full.stat()
    return dict(path=str(full), bytes=info.st_size, saved=time.strftime('%H:%M:%S', time.localtime(info.st_mtime)), now=time.strftime('%H:%M:%S'), **said)
