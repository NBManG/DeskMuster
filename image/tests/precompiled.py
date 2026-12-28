"""Check bytecode headers with the image interpreter without running the modules."""
from importlib.util import MAGIC_NUMBER, cache_from_source, source_hash
from pathlib import Path
import struct
import sys


def check(source, hashed):
    saved = Path(cache_from_source(str(source)))
    info = source.stat()
    stamp = struct.pack('<III', 0, int(info.st_mtime), info.st_size)
    expected = MAGIC_NUMBER + (struct.pack('<I', 3) + source_hash(source.read_bytes()) if hashed else stamp)
    if not saved.is_file() or saved.stat().st_size <= 16 or saved.open('rb').read(16) != expected:
        raise SystemExit(f'missing or stale bytecode: {source}')


root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('/')
kit = root / 'opt/noca-kit'
names = (root / 'usr/local/lib/deskmuster/compile.list').read_text().splitlines()
guest = sorted((kit / 'guest').glob('*.py'))
libs = [kit / n for n in names if n.endswith('.py') and (kit / n).is_file()]
if not guest or not libs:
    raise SystemExit('no guest or library sources')
for src in guest:
    check(src, True)
for src in libs:
    check(src, False)
print(f'precompiled: {len(guest)} guest, {len(libs)} libraries')
