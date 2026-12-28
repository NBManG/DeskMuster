"""Merge the CPython 3.12 extensions into a 3.13 installation of the same locked packages."""
from pathlib import Path
from shutil import copy2
import sys


def merge(base, extra):
    # Never replace common Python code, shared libraries or an extension used by Debian.
    def files(root):
        return {p.relative_to(root): p for p in root.rglob('*') if p.is_file()
                and p.relative_to(root).parts[0] != 'bin' and '.dist-info/' not in p.as_posix() and p.suffix != '.pyc'}
    packages = {p.name for p in base.glob('*.dist-info')} ^ {p.name for p in extra.glob('*.dist-info')}
    if packages:
        raise ValueError(f'{base.name}: different packages: {sorted(packages)}')
    old, new = files(base), files(extra)
    native = [p for p in new if p.match('*.cpython-312-*.so')]
    for p in native:
        other = p.with_name(p.name.replace('.cpython-312-', '.cpython-313-'))
        if other not in old:
            raise ValueError(f'{base.name}: unmatched extension {p}')
        del old[other], new[p]
    for p in old.keys() | new.keys():
        if p.match('*.cpython-312-*.so'):
            continue  # Repeating a build with the same output folder.
        if p not in old or p not in new or old[p].read_bytes() != new[p].read_bytes():
            raise ValueError(f'{base.name}: different shared file {p}')
    if not native:
        raise ValueError('no CPython 3.12 extensions')
    for p in native:
        copy2(extra / p, base / p)
    print(base.name, len(native), 'CPython 3.12 extensions')


if __name__ == '__main__':
    for site in ('agent-site', 'ctl-site'):
        merge(Path(sys.argv[1]) / site, Path(sys.argv[2]) / site)
