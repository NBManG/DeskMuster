"""The only per-computer settings used by the guest programs. Never read them from the desktop user's environment."""
import os
from pathlib import Path
import re
import stat

FILE = Path('/etc/deskmuster/desktop')
CHROMIUM = '/usr/lib/chromium/chromium'
CHROME = '/opt/google/chrome/chrome'
DEFAULT = '/usr/bin/chromium'


def trusted(st, kind):
    if st.st_uid or st.st_mode & 0o022 or not kind(st.st_mode):
        raise ValueError('unsafe machine settings')


def load():
    try:
        # Reject symlinks, including dangling ones. A writable parent could replace the checked file.
        for directory in (FILE.parent, FILE.parent.parent):
            trusted(directory.lstat(), stat.S_ISDIR)
        trusted(FILE.lstat(), stat.S_ISREG)
    except FileNotFoundError:
        return 'user', DEFAULT
    fd = os.open(FILE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'r', encoding='ascii') as stream:
        info = os.fstat(fd)
        trusted(info, stat.S_ISREG)
        value = stream.read(257)
    if info.st_nlink != 1 or len(value) > 256:
        raise ValueError('invalid machine settings')
    user, binary = value.splitlines()
    if (not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', user) or user == 'root'
            or binary not in (CHROMIUM, CHROME)):
        raise ValueError('invalid account or browser')
    return user, binary


USER, BROWSER = load()
IMPORTED = BROWSER != DEFAULT
WORK = Path('/home', USER, 'work')

if __name__ == '__main__':
    print(BROWSER)
