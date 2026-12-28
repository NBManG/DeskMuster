"""Ship the exact QEMU build inputs beside the Windows installer."""

import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile


def inputs(lock):
    for name in ('qemu', 'signature', 'compiler', 'ninja'):
        yield lock[name]
    yield from lock['runtimeSources']
    for library in lock['msys2'].values():
        yield library['binary']
        yield library['source']


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def add(tar, name, path):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f'Expected a regular file: {name}')
    info = tarfile.TarInfo(name)
    info.size = path.stat().st_size
    if path.stat().st_mode & 0o111:
        info.mode = 0o755
    with path.open('rb') as stream:
        tar.addfile(info, stream)


def bundle(archives, folder):
    version = json.loads(Path('package.json').read_bytes())['version']
    installer = folder / f'DeskMuster-{version}-setup.exe'
    build = Path('scripts/qemu')
    lock = json.loads((build / 'inputs.json').read_bytes())
    qemu = json.loads(Path('native/qemu.json').read_bytes())
    if lock['qemu']['sha256'] != qemu['sha256']:
        raise ValueError('The QEMU release and build inputs do not match')
    files = {}
    for item in inputs(lock):
        name = item.get('file', item['url'].split('/')[-1])
        if not name or name != Path(name).name or name in files:
            raise ValueError(f'Invalid or duplicate input: {name}')
        path = archives / name
        if path.is_symlink() or digest(path) != item['sha256']:
            raise ValueError(f'SHA-256 mismatch: {name}')
        files[name] = path
    note = (f'QEMU {qemu["version"]} build inputs for {installer.name}\n'
            f'Installer SHA-256: {digest(installer)}\n\n'
            'See docs/qemu-build.md. To build from the included archives on Linux, run\n'
            'scripts/qemu/build.sh "$(mktemp -d)" "$PWD/archives" --offline\n').encode()
    # The inputs are already compressed. Never include logs or unlisted files from the build host.
    target = folder / f'DeskMuster-{version}-qemu-source.tar'
    with tarfile.open(target, 'x') as tar:
        info = tarfile.TarInfo('SOURCE.txt')
        info.size = len(note)
        tar.addfile(info, io.BytesIO(note))
        for name in ('docs/qemu-build.md', 'native/qemu.json', 'native/licenses/qemu-libraries.txt'):
            add(tar, name, Path(name))
        for name in ('build.sh', 'devices.mak', 'inputs.json', 'prepare.py', 'stage.py', 'win-pkg-config', 'windows.patch'):
            path = build / name
            add(tar, path.as_posix(), path)
        for name, path in sorted(files.items()):
            add(tar, 'archives/' + name, path)
    if target.stat().st_size >= 2**31:
        raise ValueError('The QEMU source archive exceeds the release asset limit')
    print(f'{target.name}: {len(files)} verified inputs')


if __name__ == '__main__':
    bundle(Path(sys.argv[1]), Path(sys.argv[2]))
