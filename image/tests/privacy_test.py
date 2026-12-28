"""Exercise the release scan without using any personal data or working credentials."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

script = Path(__file__).resolve().parents[1] / 'privacy.py'
with TemporaryDirectory() as folder:
    root = Path(folder)
    disk = root / 'disk.raw'
    private = root / 'local-only'
    private.write_text('fictional-build-account\n')
    env = {**os.environ, 'DESKMUSTER_IMAGE_PRIVATE': str(private)}
    for path in ('opt/noca-kit/guest', 'usr/local/lib/deskmuster', 'usr/share/deskmuster', 'usr/local/bin'):
        (root / path).mkdir(parents=True)
    own = root / 'usr/local/bin/desktop-session'
    own.write_bytes(b'no addresses here')
    def check(bad, secret=b''):
        p = subprocess.run([sys.executable, '-I', script, '--guest', root, disk],
                           env=env, capture_output=True)
        assert bool(p.returncode) == bad, p.returncode
        if bad:
            assert b'private data found' in p.stderr and secret not in p.stderr + p.stdout
    for secret in [b'FICTIONAL-BUILD-ACCOUNT', b'sk' + b'-' + b'a' * 40, b'ghp' + b'_' + b'b' * 36]:
        with disk.open('wb') as f:
            f.seek(8 * 1024 * 1024 - 8)
            f.write(secret + b'\0')
        check(True, secret)
    disk.write_bytes(b'clean')
    check(False)
    address = b'contact' + b'@' + b'example.org'
    own.write_bytes(address)
    check(True, address)
    print('Image privacy checks reject build names, email and token-shaped strings without disclosing them')
