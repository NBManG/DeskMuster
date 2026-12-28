"""Collects the license texts of the libraries that come with QEMU into one file:
  python3 -I scripts/qemu-licenses.py <new folder for downloads> <list of dll names> <out.txt>
QEMU for Windows brings libraries built by MSYS2 (clang64) without their texts, so these come from the MSYS2 packages that hold
the same files. The versions there may be newer; the texts belong to the same projects. Needs bsdtar. Nothing downloaded is run.
Nine packages hold no text; GPL 3, LGPL 3, p11-kit and snappy were added at the end of the result by hand."""
import concurrent.futures as pool
import hashlib
from pathlib import Path
import re
import subprocess
import sys
import urllib.request

BASE = 'https://repo.msys2.org/mingw/clang64/'
work, names, out = Path(sys.argv[1]), [n.strip().lower() for n in open(sys.argv[2]) if n.strip().lower().endswith('.dll')], Path(sys.argv[3])
work.mkdir(parents=True)


def get(name):
    to = work / name.replace('/', '_')
    urllib.request.urlretrieve(BASE + name, to)
    return to


def tar(*args):
    return subprocess.run(['bsdtar', *map(str, args)], capture_output=True, check=True).stdout


(work / 'db').mkdir()
tar('-xf', get('clang64.files'), '-C', work / 'db')
wanted = {}
for entry in sorted((work / 'db').iterdir()):
    files = (entry / 'files').read_text(errors='replace').lower().splitlines()
    for name in names:
        if f'clang64/bin/{name}' in files:
            wanted.setdefault(entry, []).append(name)
missing = set(names) - {n for v in wanted.values() for n in v}
if missing:
    sys.exit(f'no package has {missing}')


def one(entry):
    desc = (entry / 'desc').read_text()
    field = lambda k: (re.search(rf'%{k}%\n((?:.+\n)+)', desc) or [0, '-\n'])[1].strip().replace('\n', ', ')
    file = get(field('FILENAME'))
    if hashlib.sha256(file.read_bytes()).hexdigest() != field('SHA256SUM'):
        raise SystemExit(f'checksum differs: {file.name}')
    inside = [p for p in tar('-tf', file).decode().splitlines() if '/share/licenses/' in p and not p.endswith('/')]
    return entry, field, [(p.split('/share/licenses/')[1], tar('-xOf', file, p).decode('utf-8', 'replace').strip()) for p in inside]


with pool.ThreadPoolExecutor(8) as p:
    got = list(p.map(one, wanted))
seen, part = {}, []
for entry, field, texts in got:
    head = f'{field("NAME").removeprefix("mingw-w64-clang-x86_64-")}\nFiles: {", ".join(wanted[entry])}\nLicense: {field("LICENSE")}\nProject: {field("URL")}\n'
    if not texts:
        head += 'The package holds no separate text; see the end of this file.\n'
        print('no text:', field('NAME'), field('LICENSE'))
    for name, text in texts:
        if text in seen:
            head += f'\nThe text is the same as {seen[text]}, printed there.\n'
        else:
            seen[text] = name
            head += f'\n---- {name} ----\n{text}\n'
    part.append(head)
out.write_text('Libraries that come with QEMU for Windows, and their licenses.\nQEMU itself is under the GPL 2, see COPYING. Its source: https://www.qemu.org/download/#source\n\n' + f'\n{"=" * 100}\n'.join(part), encoding='utf-8')
print(len(got), 'packages', out.stat().st_size, 'bytes')
