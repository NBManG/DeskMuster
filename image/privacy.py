"""Reject build-machine details and credential-shaped strings without logging matches."""
import argparse
from collections import Counter
import hashlib
import os
from pathlib import Path
import pwd
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
# The disk contains upstream copyright notices and package maintainer addresses.
# Match the builder's addresses everywhere and any address in our own runtime.
EMAIL = r'\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-zA-Z]{2,}\b'
URL_CREDENTIALS = r'\b(?:https?|socks5)://[^/\s:@]{1,64}:[^/\s@]{8,}@'
SECRETS = [
    r'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/]{32}',
    r'\b(?:github_pat_|gh[pousr]_|AKIA|AIza)[A-Za-z0-9_-]{16,}',
    r'\bsk-(?:or-v1-|ant-)?[A-Za-z0-9_-]{24,}',
]


def identifiers():
    user = pwd.getpwuid(os.getuid())
    values = {user.pw_name, user.pw_dir, str(Path.home()), str(ROOT)}
    for name in ('USER', 'LOGNAME', 'EMAIL', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL'):
        if os.getenv(name):
            values.add(os.environ[name])
    email = subprocess.run(['git', 'config', '--get', 'user.email'], cwd=ROOT,
                           text=True, stdout=subprocess.PIPE, check=False).stdout.strip()
    if email:
        values.add(email)
    extra = os.environ.get('DESKMUSTER_IMAGE_PRIVATE')
    if extra:
        source = Path(extra).resolve()
        if source.is_relative_to(ROOT):
            raise SystemExit('Keep the private image checklist outside the checkout')
        values.update(line.strip() for line in source.read_text().splitlines() if line.strip())
    if any(len(s) < 3 or '\n' in s or '\r' in s for s in values):
        raise SystemExit('Use a build account and checklist entries of at least three characters')
    return sorted(values)


# These Debian binaries contain built-in test or protocol constants. Chromium
# also ships a public configuration file. Check their source packages and exact
# contents before accounting for those same bytes in either disk format.
DEBIAN = {
    'chromium': 'etc/chromium.d/apikeys',
    'libgnutls30t64': 'usr/lib/x86_64-linux-gnu/libgnutls.so.30.40.3',
    'libssh2-1t64': 'usr/lib/x86_64-linux-gnu/libssh2.so.1.0.1',
}
# OpenSSH embeds algorithm names starting with "sk-". Only the test edition
# includes these executables. Verify each against its own pinned archive.
TEST_SSH = {
    'openssh-client': (
        'usr/bin/ssh', 'usr/bin/ssh-add', 'usr/bin/ssh-agent', 'usr/bin/ssh-keygen',
        'usr/bin/ssh-keyscan', 'usr/lib/openssh/ssh-keysign',
        'usr/lib/openssh/ssh-pkcs11-helper', 'usr/lib/openssh/ssh-sk-helper',
    ),
    'openssh-server': ('usr/lib/openssh/sshd-auth', 'usr/lib/openssh/sshd-session', 'usr/sbin/sshd'),
}


def matches(path, patterns):
    # Return only offsets. Never include a matching string in a diagnostic.
    result = subprocess.run(['rg', '--no-config', '--null-data', '--no-unicode', '-a', '-b',
                             '-o', '--no-filename', '--replace', 'hit', '-f', '-', '--', path],
                            input=('\n'.join(patterns) + '\n').encode(),
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode not in (0, 1):
        raise SystemExit('Could not scan the complete image')
    # ext4 blocks and the uncompressed qcow2 clusters are both 4 KiB aligned.
    # A byte-for-byte copy at a second location counts as an extra match.
    seen = Counter()
    with path.open('rb') as stream:
        for row in result.stdout.split(b'\0'):
            if not row:
                continue
            offset = int(row.split(b':', 1)[0])
            stream.seek(offset - offset % 4096)
            digest = hashlib.sha256(stream.read(4096).ljust(4096, b'\0')).digest()
            seen[digest, offset % 4096] += 1
    return seen


def approved(root, archives, raw):
    # The only inputs here are the packages pinned by the image build.
    rows = (ROOT / 'image/packages.lock').read_text().splitlines()
    allowed = Counter()
    files = list(DEBIAN.items())
    if root.name == 'rootfs-test':
        files.extend((pkg, path) for pkg, paths in TEST_SSH.items() for path in paths)
    for package, path in files:
        record, = [row.split() for row in rows if not row.startswith('#') and row.split()[2].startswith(package + '_')]
        deb = archives / record[2]
        with deb.open('rb') as source:
            if hashlib.file_digest(source, 'sha256').hexdigest() != record[4].removeprefix('SHA256:'):
                raise SystemExit(f'Unexpected package digest for {package}')
        original = root / path
        if not original.is_file() or original.is_symlink():
            raise SystemExit(f'Missing regular file from {package}')
        # cmp checks the whole file, including bytes outside the matching block.
        with subprocess.Popen(['dpkg-deb', '--fsys-tarfile', deb], stdout=subprocess.PIPE) as archive:
            with subprocess.Popen(['tar', '-xOf', '-', './' + path], stdin=archive.stdout, stdout=subprocess.PIPE) as extract:
                subprocess.run(['cmp', '-s', original, '-'], stdin=extract.stdout, check=True)
            if extract.returncode:
                raise SystemExit(f'Failed to extract file from {package}')
        if archive.returncode:
            raise SystemExit(f'Failed to read package {package}')
        with subprocess.Popen(['/usr/sbin/debugfs', '-R', 'cat /' + path, raw],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as disk:
            subprocess.run(['cmp', '-s', original, '-'], stdin=disk.stdout, check=True)
        if disk.returncode:
            raise SystemExit(f'Failed to verify disk file from {package}')
        allowed.update(matches(original, SECRETS))
    return allowed


def scan(paths, patterns, label):
    # NUL-delimited input keeps long binary runs from becoming a single line.
    # Ripgrep reports only filenames, even in the event of a match.
    result = subprocess.run(['rg', '--no-config', '--no-ignore', '--hidden', '--threads', '1',
                             '--null-data', '-a', '--no-unicode', '-l', '-0', '-f', '-', '--', *paths],
                            input=('\n'.join(patterns) + '\n').encode(),
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode == 0:
        raise SystemExit(f'{label}: private data found in {result.stdout.count(bytes(1))} file(s)')
    if result.returncode != 1:
        raise SystemExit(f'{label}: scan incomplete (ripgrep exit {result.returncode})')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--guest', type=Path, help='also check all email addresses in first-party files')
    parser.add_argument('--archives', type=Path, help='locked Debian packages for disk verification')
    parser.add_argument('files', nargs='+', type=Path)
    args = parser.parse_args()
    patterns = ['(?i:' + re.escape(x) + ')' for x in identifiers()] + SECRETS
    if args.archives:
        raw, qcow, *other = args.files
        allowed = approved(args.guest, args.archives, raw)
        for disk in (raw, qcow):
            if matches(disk, patterns) != allowed:
                raise SystemExit(f'{disk.name}: unexpected private data or missing Debian files')
        scan(other, patterns, 'Boot files')
    else:
        scan(args.files, patterns, 'Image')
    if args.guest:
        own = [args.guest / p for p in ('opt/noca-kit/guest', 'usr/local/lib/deskmuster',
                                        'usr/share/deskmuster', 'usr/local/bin/desktop-session')]
        scan(own, patterns + [EMAIL, URL_CREDENTIALS], 'Guest')
    print('Image privacy checks passed')


if __name__ == '__main__':
    main()
