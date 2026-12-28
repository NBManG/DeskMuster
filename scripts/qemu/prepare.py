"""Fetch pinned inputs or verify an offline archive, then unpack the build tools."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import zipfile

here = Path(__file__).resolve().parent
lock = json.loads((here / 'inputs.json').read_text())
archive = Path(sys.argv[1])
archive.mkdir(parents=True, exist_ok=True)


def fetch(item):
    url = item['url']
    file = archive / item.get('file', url.split('/')[-1])
    if not file.exists():
        if '--offline' in sys.argv:
            raise SystemExit(f'Missing archive: {file}')
        print('Fetching', url, flush=True)
        subprocess.run(['curl', '-q', '-fsSL', '--proto', '=https', '--retry', '2',
                        '--remove-on-error', '-o', file, url], check=True)
    with file.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != item['sha256']:
            raise SystemExit(f'SHA-256 mismatch: {file}')
    return file


def unpack(file, target, *options):
    Path(target).mkdir(exist_ok=True)
    subprocess.run(['tar', '--no-same-owner', '-xf', file, '-C', target, *options], check=True)


for item in lock['runtimeSources']:
    fetch(item)
fetch(lock['signature'])
unpack(fetch(lock['qemu']), 'src', '--strip-components=1')
unpack(fetch(lock['compiler']), 'llvm', '--strip-components=1')
with zipfile.ZipFile(fetch(lock['ninja'])) as wheel:
    ninja = Path('ninja/ninja')
    ninja.parent.mkdir()
    member, = [s for s in wheel.namelist() if s.endswith('/scripts/ninja')]
    ninja.write_bytes(wheel.read(member))
    ninja.chmod(0o755)

# Check that the binary package and its source archive use the same recipe.
for name, item in lock['msys2'].items():
    binary, source = fetch(item['binary']), fetch(item['source'])
    info = subprocess.check_output(['tar', '-xOf', binary, '.BUILDINFO'], text=True)
    fields = dict(line.split(' = ', 1) for line in info.splitlines() if ' = ' in line)
    recipe = subprocess.check_output(['tar', '-xOf', source, fields['pkgbase'] + '/PKGBUILD'])
    if (fields['pkgver'] != item['version'] or fields['pkgname'] != 'mingw-w64-clang-x86_64-' + name
            or hashlib.sha256(recipe).hexdigest() != fields['pkgbuild_sha256sum']):
        raise SystemExit(f'Package metadata mismatch: {name}')
    unpack(binary, 'sysroot', 'clang64')
