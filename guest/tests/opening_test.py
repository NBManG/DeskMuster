"""Opening something on the desktop: NOCA_KIT=<opt> xrun python3 -B guest/tests/opening_test.py
Windows are real ones on a screen of its own; the programs are stand-ins that show one after a while, and do what a window manager would."""
import asyncio
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_desktop as zh

if sys.argv[1:2] == ['window']:   # the stand-in: window CLASS TITLE DELAY [title]: only a new title for the window of that class
    from Xlib import X, Xatom, display
    _, _, kind, title, delay, *more = sys.argv
    time.sleep(float(delay))
    d = display.Display()
    root, atom = d.screen().root, d.intern_atom
    ids = list(p.value) if (p := root.get_full_property(atom('_NET_CLIENT_LIST'), X.AnyPropertyType)) else []
    if more:
        for i in ids:
            w = d.create_resource_object('window', i)
            if w.get_wm_class()[1] == kind:
                w.change_property(atom('_NET_WM_NAME'), atom('UTF8_STRING'), 8, title.encode())
                root.change_property(atom('_NET_ACTIVE_WINDOW'), Xatom.WINDOW, 32, [i])
        d.sync()
        raise SystemExit
    w = root.create_window(100, 100, 600, 400, 0, d.screen().root_depth, background_pixel=0xffffff, event_mask=X.ExposureMask)
    w.set_wm_class(kind.lower(), kind)
    w.change_property(atom('_NET_WM_NAME'), atom('UTF8_STRING'), 8, title.encode())
    if kind == 'Splash':
        w.change_property(atom('_NET_WM_WINDOW_TYPE'), Xatom.ATOM, 32, [atom('_NET_WM_WINDOW_TYPE_SPLASH')])
    w.map()
    root.change_property(atom('_NET_CLIENT_LIST'), Xatom.WINDOW, 32, [*ids, w.id])
    root.change_property(atom('_NET_ACTIVE_WINDOW'), Xatom.WINDOW, 32, [w.id])
    d.sync()
    time.sleep(.6)   # empty at first, like Writer
    for i in range(40):
        w.fill_rectangle(w.create_gc(foreground=i * 0x050505), i * 10, 50, 10, 100)
    d.sync()
    time.sleep(60)

TOP = Path(tempfile.mkdtemp())
os.environ.update(HOME=str(TOP), PATH=f'{TOP}/bin:' + os.environ['PATH'])
KIT = Path(os.environ['NOCA_KIT'])
sys.path[:0] = [str(Path(__file__).resolve().parents[1]), *(str(KIT / d) for d in ('extra', 'agent-site', 'noca_agent', 'ctl-site'))]
import daemon   # noqa: E402
import guard    # noqa: E402
import opening  # noqa: E402

for name in ('work', 'bin', zh.DOCUMENTS, '.config'):
    (TOP / name).mkdir()
(TOP / 'work/count1.txt').write_text('1\n2\n')
(TOP / 'work/a.sh').write_text('echo no')
(TOP / 'work/b.bin').write_bytes(b'\0\1')
(TOP / '.config/key').write_text('x')
(TOP / 'work/out').symlink_to('/etc')
WINDOW = f'exec {sys.executable} {Path(__file__).resolve()} window'
begun = []


def program(name, line):
    path = TOP / 'bin' / name
    path.write_text(f'#!/bin/bash\necho "{name} $*" >> {TOP}/begun\nexport PYTHONPATH={KIT}/ctl-site:{KIT}/agent-site\n{line}\n')
    path.chmod(0o755)


async def main():
    refused = lambda what: isinstance(_try(opening.meant, what), opening.No)
    for what, first, kind in (('writer', 'libreoffice', 'libreoffice'), ('LibreOffice Calc', 'libreoffice', 'libreoffice'), (zh.EDITOR, 'mousepad', 'mousepad'), ('count1.txt', 'mousepad', 'mousepad'), (zh.HOME_DOCUMENTS, 'thunar', 'thunar'),
                              ('https://a.example/x?y=1', 'chromium', 'chrom'), ('play2048.co', 'chromium', 'chrom'), ('a.sh', 'mousepad', 'mousepad')):
        command, k, _ = opening.meant(what)
        assert command[0] == first and k == kind, (what, command, k)
    assert opening.meant('play2048.co')[0][1] == 'https://play2048.co' and opening.meant('https://a.example/x?key=1')[2] == 'https://a.example/x'
    for what in ('xfce4-terminal', 'rm -rf x', '../../etc/passwd', '/etc/passwd', '~/.config/key', 'out/passwd', 'missing.docx', 'javascript:alert(1)', 'mailto:a@b.example', 'chrome://settings', 'b.bin', 'file:///etc/passwd'):
        assert refused(what), what
    # Whoever may be asked about a web address in the browser tool is asked here as well, and what is refused there is refused here.
    g = guard.Guard()
    g.task = 'Take a look'
    for url in ('https://a.example/', 'mailto:a@b.example', 'http://127.0.0.1:35427/json', 'https://a.example/?text=' + 'A long paragraph' * 30):
        got = [(g.check(*call), bool(g.refused)) for call in (('open_window', dict(what=url)), ('browser', dict(command='new_tab', url=url)))]
        assert got[0] == got[1], (url, got)
    assert not g.check('open_window', dict(what='writer')) and not g.check('saved_file', dict(path='count1.txt'))
    assert daemon.summary(g, 'open_window', dict(what='/home/x'), True) == 'Open window'
    assert daemon.summary(g, 'computer_action', dict(actions=[dict(action='click'), dict(action='type_text', text='Test')]), True) == 'Click, Type'
    assert daemon.summary(g, 'browser', dict(command='navigate', url='https://example.org/?a=b'), True) == 'Open page https://example.org/'
    assert daemon.summary(g, 'open_window', dict(what='/home/x'), True) == 'Open window' and daemon.summary(g, 'open_window', dict(what='writer'), True) == 'Open writer'

    # A program with a picture first, and a window that is empty for a moment.
    program('libreoffice', f'{WINDOW.replace("exec ", "")} Splash x .2 &\n{WINDOW} libreoffice-writer "Untitled 1 — Writer" 1')
    t = time.monotonic()
    said = await opening.show('writer', lambda: True)
    took = time.monotonic() - t
    active, rows = opening.windows()
    assert said == dict(window='Untitled 1 — Writer') and 1.6 < took < 6 and opening.drawn(active) and [r[0] for r in rows.values()] == ['libreoffice-writer'], (said, took, rows)
    # One that runs already and shows the page in the window it has.
    program('chromium', f'{WINDOW} Chromium "New tab" 0')
    assert (await opening.show('browser', lambda: True))['window'] == 'New tab'
    program('chromium', f'{WINDOW} Chromium "Page - Chromium" .5 title')
    t = time.monotonic()
    assert await opening.show('https://a.example', lambda: True) == dict(window='Page - Chromium') and time.monotonic() - t < 2.5
    # Nothing comes: it is said, after a short time as the program was running.
    program('chromium', 'exit 0')
    t = time.monotonic()
    said = await opening.show('https://a.example', lambda: True)
    assert 'No new window' in said['note'] and 'Page - Chromium' in said['note'] and time.monotonic() - t < 6, said
    # Taken over: it stops waiting at once.
    program('mousepad', 'sleep 9')
    t = time.monotonic()
    said = await opening.show('editor', lambda: time.monotonic() - t < .5)
    assert time.monotonic() - t < 1 and 'note' in said
    assert 'mousepad --opening-mode=window' in (TOP / 'begun').read_text()
    # Taken over before it was started: it is not started.
    (TOP / 'begun').write_text('')
    said = await opening.show('editor', lambda: False)
    assert said['note'].startswith('Not opened') and time.sleep(.3) is None and not (TOP / 'begun').read_text(), said

    said = await opening.saved('count1.txt')
    assert said['text'] == '1\n2\n' and said['bytes'] == 4, said
    assert (await opening.saved('~/work'))['entries'] and 'note' in await opening.saved('b.bin')
    for path in ('/etc/passwd', '.config/../../.config/key', '~/.config/key', 'missing.txt'):
        try:
            await opening.saved(path)
            raise SystemExit('read ' + path)
        except opening.No:
            pass


def _try(f, *args):
    try:
        return f(*args)
    except Exception as error:
        return error


try:
    import faulthandler; faulthandler.dump_traceback_later(25, exit=True)
    asyncio.run(main())
    print('opening: all good', flush=True)
finally:
    subprocess.run(['pkill', '-f', f'{Path(__file__).name} window'])
os._exit(0 if sys.exc_info()[0] is None else 1)
