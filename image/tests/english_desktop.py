"""Run the first login setup against the image's actual launcher and Office defaults."""
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / 'guest'))
import english_desktop
import text_zh as zh

with TemporaryDirectory() as tmp:
    share = Path(tmp) / 'share'
    template = share / 'deskmuster/home'
    home = Path(tmp) / 'user'
    source = root / 'image/files-zh/usr/share'
    shutil.copytree(source, share)
    (template / zh.DESKTOP).mkdir()
    for i, app in enumerate(('files', 'calc', 'writer', 'text', 'web', 'term'), 3):
        launcher = share / 'applications' / f'deskmuster-{app}.desktop'
        panel = template / f'.config/xfce4/panel/launcher-{i}'
        panel.mkdir(parents=True)
        for place in (panel, template / zh.DESKTOP):
            shutil.copyfile(launcher, place / f'{app}.desktop')
        launcher.write_text(f'Name={app}')
    shutil.copytree(template, home)
    (home / 'work').mkdir()
    (home / zh.DESKTOP / zh.WORK_LINK).symlink_to(home / 'work')
    (home / zh.DESKTOP / 'mine.txt').write_text('keep')
    registry = home / '.config/libreoffice/4/user/registrymodifications.xcu'
    subprocess.run([sys.executable, '-I', root / 'image/office.py', registry], check=True)
    english_desktop.setup(home, share)
    assert (home / 'Desktop/Work').resolve() == home / 'work'
    assert (home / 'Desktop/files.desktop').read_text() == 'Name=files'
    assert (home / '.config/xfce4/panel/launcher-3/files.desktop').read_text() == 'Name=files'
    assert [p.name for p in (home / zh.DESKTOP).iterdir()] == ['mine.txt']
    assert 'file://' + str(home / 'work') + ' Work' in (home / '.config/gtk-3.0/bookmarks').read_text()
    dirs = home / '.config/user-dirs.dirs'
    for key, name in english_desktop.FOLDERS.items():
        assert (home / name).is_dir() and f'XDG_{key}_DIR="$HOME/{name}"' in dirs.read_text()
    values = {p.get('{http://openoffice.org/2001/registry}name'): p.findtext('value')
              for p in ElementTree.parse(registry).iter('prop')}
    assert values['ooLocale'] == values['ooSetupSystemLocale'] == 'en-US'
    assert values['DefaultLocale_CJK'] == 'zh-CN'
    dirs.write_text('custom')
    (home / 'Desktop/files.desktop').unlink()
    english_desktop.setup(home, share)
    assert dirs.read_text() == 'custom' and not (home / 'Desktop/files.desktop').exists()
    print('English desktop, shortcuts, XDG, Office and second login passed')
