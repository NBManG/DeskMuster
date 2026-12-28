"""Use an installed deb browser with the same local debug endpoint and separate profile as the product VM."""
from pathlib import Path
import subprocess as sp
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, '/opt/noca-kit/guest')
from dm_machine import BROWSER, CHROMIUM, CHROME, WORK


def flags(root):
    value = (root / 'etc/chromium.d/deskmuster').read_text()
    if ('--no-sandbox' in value or '--remote-debugging-address=127.0.0.1' not in value
            or '--remote-debugging-port=35427' not in value or f'--user-data-dir={WORK.parent}/.config/chromium-desk ' not in value):
        raise ValueError('unsafe browser flags')


def check(binary):
    # Normal desktop account, no setuid helper, no disable-sandbox switch, no access to the real profile.
    if binary not in (CHROMIUM, CHROME):
        raise ValueError('unexpected browser')
    with TemporaryDirectory() as profile:
        result = sp.run([binary, '--headless', '--no-first-run', '--disable-background-networking',
                         '--user-data-dir=' + profile, '--dump-dom', 'data:text/html,<p>ready</p>'],
                        check=True, timeout=20, stdout=sp.PIPE, stderr=sp.DEVNULL)
        if b'<p>ready</p>' not in result.stdout:
            raise RuntimeError('browser')


if __name__ == '__main__':
    if BROWSER not in (CHROMIUM, CHROME):
        raise ValueError('missing browser')
    flags(Path('/'))
