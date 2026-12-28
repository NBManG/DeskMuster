"""Collect notices offline on the image builder. Inspect the pinned packages and build kit without importing or installing them."""
import argparse
import email
import gzip
import hashlib
import json
import re
import subprocess
import tarfile
from pathlib import Path
from urllib.parse import quote, unquote


def read(path):
    value = path.read_bytes()
    if not value.strip():
        raise ValueError(f'empty: {path}')
    try:
        return value.decode()
    except UnicodeDecodeError:
        return value.decode('latin1')


def sha(path):
    with path.open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest()


def copyright_file(archive, name):
    with subprocess.Popen(['dpkg-deb', '--fsys-tarfile', archive], stdout=subprocess.PIPE) as deb:
        text = None
        with tarfile.open(fileobj=deb.stdout, mode='r|') as files:
            for item in files:
                if item.name == f'./usr/share/doc/{name}/copyright' and item.isfile():
                    text = files.extractfile(item).read().decode()
        deb.stdout.read()
        if deb.wait() or not text:
            raise ValueError(f'no copyright: {archive.name}')
        return text


def debian(lock, archives, assets):
    lines = read(lock).splitlines()
    stamp = re.fullmatch(r'# (\d{8}T\d{6}Z)', lines[0])[1]
    for line in lines[1:]:
        group, url, file, size, digest = line.split()
        if group == 'test':
            continue
        if group not in ('base', 'desktop') or Path(file).name != file:
            raise ValueError(line)
        archive = archives / file
        if archive.stat().st_size != int(size) or 'SHA256:' + sha(archive) != digest:
            raise ValueError(f'checksum: {file}')
        # Binary and source versions can differ, including epochs and +bN suffixes.
        fmt = r'${Package}\t${Version}\t${Source}\t${Architecture}'
        name, version, source, arch = subprocess.check_output(
            ['dpkg-deb', '--show', '--showformat=' + fmt, archive], text=True).split('\t')
        if unquote(file) != f'{name}_{version}_{arch}.deb':
            raise ValueError(file)
        src, _, ver = source.partition(' (')
        src = src or name
        ver = ver.rstrip(')') or version
        origin = re.match(r'https://deb.debian.org/(debian(?:-security)?)/', url)[1]
        if name.startswith('fonts-') or name.endswith('-icon-theme'):
            assets.append(f'{name} {version}\n' + copyright_file(archive, name))
        yield (f'{name} {version} ({arch})   {src} {ver}   https://snapshot.debian.org/package/{src}/{quote(ver, safe="")}/'
               f'   https://snapshot.debian.org/archive/{origin}/{stamp}/')


def licenses(folder):
    return [p for p in sorted(folder.rglob('*')) if p.is_file() and (
        re.match(r'^(licen[cs]e|notice|copying|copyright|authors|patents|third.party)', p.name, re.I)
        or 'licenses' in p.relative_to(folder).parts)]


def packages(kit, src, extra, errors):
    for site in ('agent-site', 'ctl-site'):
        folders = sorted((kit / 'opt' / site).glob('*.dist-info'))
        if not folders:
            raise ValueError(f'no packages: {site}')
        for folder in folders:
            meta = email.message_from_bytes((folder / 'METADATA').read_bytes())
            name, version = meta['Name'], meta['Version']
            key = re.sub(r'[-_.]+', '-', name.lower()) + '@' + version
            if not re.fullmatch(r'[\w.+-]+@[\w.!+-]+', key):
                raise ValueError(key)
            labels = [s.split(' :: ')[-1] for s in meta.get_all('Classifier', []) if s.startswith('License :: ')]
            license = meta.get('License-Expression') or meta.get('License') or ', '.join(labels)
            if not license or license == 'UNKNOWN':
                errors.append(key + ' has no license declaration')
            # For metadata-only packages, use the license text from the matching NOCA release.
            paths = licenses(folder)
            if not paths:
                paths = licenses(src / 'third_party/licenses/python' / key)
            if extra:
                paths.extend(licenses(extra / key))
            if not paths and license == 'GPLv2':
                paths = [Path('/usr/share/common-licenses/GPL-2')]
            if not any(re.match(r'^(licen[cs]e|copying|copyright|GPL-2$)', p.name, re.I) for p in paths):
                errors.append(key + ' is missing the license text')
            where = f'https://pypi.org/project/{name}/{version}/'
            lines = [f'{site}  {name} {version}  {where}', str(license), *labels]
            for path in paths:
                lines.extend([f'--- {path.name} ---', read(path)])
            yield '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ('kit', 'lock', 'archives', 'out', 'extra'):
        parser.add_argument('--' + flag, type=Path, required=flag != 'extra')
    parser.add_argument('--version', required=True)
    args = parser.parse_args()
    if not re.fullmatch(r'[\w.-]+', args.version) or args.version.endswith('-test'):
        parser.error('use the product image version')
    src = args.kit / 'vendor/noca-src'
    fetch = read(Path(__file__).resolve().parents[1] / 'guest/fetch.sh')
    commit = re.search(r'^commit=([0-9a-f]{40})$', fetch, re.M)[1]
    tag = re.search(r'--branch (\S+) https://github.com/NVIDIA/NOCA', fetch)[1]
    if subprocess.check_output(['git', '-C', src, 'rev-parse', 'HEAD'], text=True).strip() != commit:
        raise ValueError('NOCA commit differs')
    notices = [f'NOCA {tag} Apache-2.0 https://github.com/NVIDIA/NOCA/tree/{commit}']
    for name in ['LICENSE', 'NOTICE']:
        if sha(src / name) != sha(args.kit / 'opt' / name):
            raise ValueError(f'NOCA {name} differs')
        notices.append(read(src / name))
    notices.append(read(src / 'THIRD_PARTY_NOTICES.md'))
    errors = []
    python = list(packages(args.kit, src, args.extra, errors))
    assets = []
    debs = list(debian(args.lock, args.archives, assets))
    if not debs:
        raise ValueError('empty Debian inventory')
    notices.extend(python)
    notices.extend(assets)
    notices.append('Debian 13   packages.lock SHA-256 ' + sha(args.lock) + '\n' + '\n'.join(debs))
    driver = args.lock.parent / 'driver'
    modules = read(driver / 'packages.lock')
    kernel = re.search(r' linux-source-[\d.]+_(\S+)_all.deb ', modules)[1]
    notices.extend(['virtio-gpu  GPL-2.0  https://snapshot.debian.org/package/linux/' + quote(kernel, safe='') + '/',
                    read(driver / 'wait-for-host.patch'), read(driver / 'build.sh'), modules])
    result = dict(v=1, version=args.version, python=len(python), debian=len(debs),
                  errors=errors, notices='\n\n'.join(notices))
    gaps = json.loads(read(Path(__file__).resolve().parents[1] / 'native/licenses/gaps.json'))
    known = {f"{g['name'].lower()}@{g['version']} {g['missing']}" for g in gaps if 'missing' in g}
    if set(errors) - known:
        raise SystemExit('\n'.join(errors))
    args.out.write_bytes(gzip.compress(json.dumps(result, ensure_ascii=False).encode(), mtime=0))
    print(f'Python {len(python)}  Debian {len(debs)}  fonts/icons {len(assets)}')
    print(f'{args.version}  {sha(args.out)}')


if __name__ == '__main__':
    main()
