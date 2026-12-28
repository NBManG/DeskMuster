"""Set up a fresh built-in desktop as the desktop user, before Xfce starts."""
from contextlib import suppress
import os
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import text_zh as zh

FOLDERS = dict(DESKTOP='Desktop', DOWNLOAD='Downloads', DOCUMENTS='Documents',
               PICTURES='Pictures', MUSIC='Music', VIDEOS='Videos', TEMPLATES='Templates',
               PUBLICSHARE='Public')


def write(path, data, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data.encode('utf-8') if isinstance(data, str) else data)
    tmp = Path(f.name)
    tmp.chmod(mode)
    tmp.replace(path)


def unchanged(path, original):
    return (not path.is_symlink() and path.is_file() and original.is_file()
            and path.read_bytes() == original.read_bytes())


def setup(home, share):
    config = home / '.config'
    done = config / 'deskmuster-english'
    if done.exists():
        return
    template = share / 'deskmuster/home'
    for name in FOLDERS.values():
        (home / name).mkdir(exist_ok=True)
    write(config / 'user-dirs.dirs', ''.join(f'XDG_{key}_DIR="$HOME/{name}"\n' for key, name in FOLDERS.items()))
    write(config / 'user-dirs.locale', os.environ.get('LANG', 'C').split('.')[0] + '\n')
    marks = Path('.config/gtk-3.0/bookmarks')
    if not (home / marks).exists() or unchanged(home / marks, template / marks):
        write(home / marks, ''.join(
            f'{(home / path).as_uri()} {label}\n' for path, label in
            [('work', 'Work'), ('Downloads', 'Downloads'), ('Documents', 'Documents'), ('Pictures', 'Pictures')]))

    # The image ships copies of its launchers on the desktop and panel. Only
    # retire unchanged copies. A previous boot without the pack may have left files here.
    old = home / zh.DESKTOP
    for n, app in enumerate(('files', 'calc', 'writer', 'text', 'web', 'term'), 3):
        name = app + '.desktop'
        data = (share / 'applications' / ('deskmuster-' + name)).read_bytes()
        icon = home / 'Desktop' / name
        if not icon.exists() and not icon.is_symlink():
            write(icon, data, 0o755)
        panel = Path('.config/xfce4/panel') / f'launcher-{n}' / name
        if not (home / panel).exists() or unchanged(home / panel, template / panel):
            write(home / panel, data)
        previous = old / name
        if not old.is_symlink() and unchanged(previous, template / zh.DESKTOP / name):
            previous.unlink()
    link = home / 'Desktop/Work'
    if not link.exists() and not link.is_symlink():
        link.symlink_to(home / 'work')
    previous = old / zh.WORK_LINK
    if not old.is_symlink() and previous.is_symlink() and previous.readlink() == home / 'work':
        previous.unlink()
    with suppress(OSError):
        old.rmdir()

    # Keep the CJK editing locale for Chinese text, independently of the UI.
    registry = config / 'libreoffice/4/user/registrymodifications.xcu'
    if registry.is_file():
        original = registry.read_text()
        prop = '<prop oor:name="{}" oor:op="fuse"><value>{}</value></prop>'
        default = prop.format('ooSetupSystemLocale', 'zh-CN')
        if default in original:
            write(registry, original.replace(default, prop.format('ooSetupSystemLocale', 'en-US') + prop.format('ooLocale', 'en-US')))
    write(done, '1\n')


if __name__ == '__main__':
    setup(Path.home(), Path('/usr/share'))
