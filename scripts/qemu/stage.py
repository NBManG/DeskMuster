"""Assemble the runtime and generate its file and license inventories."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

lock = json.loads(Path(__file__).with_name('inputs.json').read_text())
src = Path('src')
prefix = Path('sysroot/clang64')
out = Path('qemu')
out.mkdir()
(out / 'share').mkdir()
for name in ['COPYING', 'COPYING.LIB', 'VERSION']:
    shutil.copyfile(src / name, out / name)
for name in ['bios-256k.bin', 'kvmvapic.bin', 'linuxboot_dma.bin']:
    shutil.copyfile(src / 'pc-bios' / name, out / 'share' / name)
for name in ['qemu-system-x86_64.exe', 'qemu-img.exe']:
    shutil.copy(Path('build') / name, out / name)
    subprocess.run(['llvm-strip', out / name], check=True)

# Fail on unknown imports, including DLLs installed on the build machine.
windows = {s + '.dll' for s in 'advapi32 dnsapi iphlpapi kernel32 shell32 shlwapi user32 winmm ws2_32 ole32'.split()}
libraries = {
    'gettext-runtime': ('libintl-8', 'LGPL-2.1-or-later', 'https://www.gnu.org/software/gettext/',
                        ['COPYING', 'intl/COPYING.LIB']),
    'glib2': ('libgio-2.0-0 libglib-2.0-0 libgmodule-2.0-0 libgobject-2.0-0', 'LGPL-2.1-or-later',
              'https://gitlab.gnome.org/GNOME/glib', ['COPYING']),
    'libffi': ('libffi-8', 'MIT', 'https://sourceware.org/libffi', ['LICENSE']),
    'libiconv': ('libiconv-2', 'LGPL-2.1-or-later', 'https://www.gnu.org/software/libiconv/',
                 ['COPYING.LIB', 'libcharset/COPYING.LIB']),
    'libwinpthread': ('libwinpthread-1', 'MIT AND BSD-3-Clause', 'https://www.mingw-w64.org/', ['COPYING']),
    'pcre2': ('libpcre2-8-0', 'BSD-3-Clause', 'https://pcre.org/', ['LICENSE.md']),
    'pixman': ('libpixman-1-0', 'MIT', 'https://gitlab.freedesktop.org/pixman/pixman', ['COPYING']),
    'zlib': ('libz-1', 'Zlib', 'https://www.zlib.net/', ['LICENSE']),
}
expected = {name + '.dll' for files, *_ in libraries.values() for name in files.split()}
imports = {}
pending = sorted(out.glob('*.exe'))
while pending:
    path = pending.pop()
    pe = subprocess.check_output(['llvm-readobj', '--coff-imports', path], text=True)
    names = sorted(set(re.findall(r'^  Name: (\S+)', pe, re.M)))
    if not names or 'Format: COFF-x86-64' not in pe:
        raise SystemExit(f'Unexpected PE format: {path}')
    imports[path.name] = names
    for name in names:
        dll = name.lower()
        if dll.startswith('api-ms-win-') or dll in windows:
            continue
        if dll not in expected:
            raise SystemExit(f'Unexpected import: {path.name} -> {name}')
        if not (out / dll).exists():
            shutil.copy(prefix / 'bin' / dll, out / dll)
            pending.append(out / dll)
missing = expected - imports.keys()
if missing:
    raise SystemExit(f'Unused library entries: {sorted(missing)}')
Path('imports.json').write_text(json.dumps(imports, indent=2, sort_keys=True) + '\n')


def section(file):
    # Keep the text in Git stable across line endings and remove trailing spaces.
    text = '\n'.join(line.rstrip() for line in file.read_text().splitlines()).strip()
    return f'---- {file} ----\n{text}'


notice = [
    'DeskMuster builds QEMU from ' + lock['qemu']['url'],
    'The three firmware files come unchanged from pc-bios in that archive.',
    'bios-256k.bin: SeaBIOS (roms/seabios).',
    'kvmvapic.bin and linuxboot_dma.bin: pc-bios/optionrom (GPL-2.0-or-later).',
    section(src / 'roms/seabios/COPYING'), section(src / 'roms/seabios/COPYING.LESSER'),
    'LLVM-MinGW (see also the MinGW license in THIRD-PARTY-NOTICES).',
    *[item['url'] + '  SHA-256 ' + item['sha256'] for item in lock['runtimeSources']],
    section(Path('llvm/LICENSE.TXT')),
]
for pkg, (files, license_id, project, texts) in libraries.items():
    item = lock['msys2'][pkg]
    names = ', '.join(f + '.dll' for f in files.split())
    notice.append(f"{pkg} {item['version']}\nFiles: {names}\nLicense: {license_id}\nProject: {project}")
    for text in texts:
        notice.append(section(prefix / 'share/licenses' / pkg / text))
    for key in ['binary', 'source']:
        obj = item[key]
        notice.append(f"{key.capitalize()}: {obj['url']}\nSHA-256: {obj['sha256']}")
Path('qemu-libraries.txt').write_text('\n\n'.join(notice) + '\n')
manifest = dict(version=(src / 'VERSION').read_text().strip(), **{'from': lock['qemu']['url']},
                sha256=lock['qemu']['sha256'], files={
                    str(p.relative_to(out)): hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in sorted(out.rglob('*')) if p.is_file()})
Path('qemu.json').write_text(json.dumps(manifest, indent=1) + '\n')
print(f"Staged {len(manifest['files'])} files in {out.resolve()}")
