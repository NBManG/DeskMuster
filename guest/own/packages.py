"""Run in the disposable installer. Only controlled, numeric progress and source labels go to the host."""
from concurrent.futures import ThreadPoolExecutor
from email.parser import Parser
from fnmatch import fnmatchcase
from pathlib import Path
import os
import re
import shutil
import stat
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
import time

TUNA = 'https://mirrors.tuna.tsinghua.edu.cn'
ALI = 'https://mirrors.aliyun.com'
DEBIAN = 'http://deb.debian.org/debian'
UBUNTU = 'http://archive.ubuntu.com/ubuntu'


def plain_directory(path):
    # The copied system is offline. Check parents first, including dangling links.
    for part in (*reversed(path.parents), path):
        try:
            if not stat.S_ISDIR(part.lstat().st_mode):
                return False
        except FileNotFoundError:
            break
    return True


def lines(path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_mode & 0o022
            or info.st_uid != os.geteuid() or info.st_gid != os.getegid() or info.st_size > 65536):
        raise ValueError('not a plain configuration file')
    return [s for line in path.read_text(encoding='utf-8').splitlines()
            if (s := line.strip()) and not s.startswith('#')]


def targets_directory(line, name):
    # tmpfiles sets the path in the second field. A child (e.g. lvm2's
    # /run/lock/lvm) or a symlink's source does not set the parent.
    fields = line.split(None, 2)
    if len(fields) < 2:
        return False
    target = os.path.normpath(re.sub('/+', '/', fields[1].strip('"\'')))
    return any(fnmatchcase(path, target) for path in ('/run/' + name, '/var/' + name, '/var/run/' + name))


def uncontested(root, name):
    # A same-name override (even an empty mask) can disable a vendor rule
    # without mentioning the directory at all. Never supersede local settings.
    vendor = root / 'usr/lib'
    for base in (root / 'etc', root / 'usr/local/lib', vendor):
        units = base / 'systemd/system'
        if not plain_directory(units):
            return False
        for unit in (f'run-{name}.mount', f'var-{name}.mount'):
            if os.path.lexists(units / (unit + '.d')):
                return False
            if (base != vendor or unit != 'run-lock.mount') and os.path.lexists(units / unit):
                return False
        if any(os.path.lexists(units / drop) for drop in ('mount.d', 'run-.mount.d', 'var-.mount.d')):
            return False
        folder = base / 'tmpfiles.d'
        if not plain_directory(folder):
            return False
        if not folder.exists():
            continue
        for file in folder.iterdir():
            if not file.name.endswith('.conf'):
                continue
            entries = lines(file)
            if name == 'lock' and file.name in ('debian.conf', 'legacy.conf'):
                if base != vendor:
                    return False
                continue
            if name == 'screen' and file.name == 'screen-cleanup.conf':
                if base == root / 'usr/local/lib':
                    return False
                # The generated /etc file overrides Debian's /usr/lib default.
                continue
            for line in entries:
                if targets_directory(line, name):
                    return False
                if base != vendor and re.search(r'[\\%\[]|/\.\.?/', line):
                    return False
    return True


def lock_options(root):
    if not uncontested(root, 'lock'):
        return
    vendor = root / 'usr/lib'
    rules = [s.split() for s in lines(vendor / 'tmpfiles.d/debian.conf') if targets_directory(s, 'lock')]
    if len(rules) != 1 or not public_directory(rules[0], '/run/lock', 'root'):
        return
    # Copy only an unambiguous tmpfs mount. Preserve option order and values.
    section = ''
    mount = {}
    for line in lines(vendor / 'systemd/system/run-lock.mount'):
        if line.startswith('['):
            section = line
        elif section == '[Mount]':
            key, sep, value = line.partition('=')
            if not sep or key not in ('What', 'Where', 'Type', 'Options') or key in mount or line.endswith('\\'):
                return
            mount[key] = value
    if (mount.get('What'), mount.get('Where'), mount.get('Type')) != ('tmpfs', '/run/lock', 'tmpfs'):
        return
    options = mount.get('Options', '').split(',')
    if not all(re.fullmatch(r'[a-zA-Z0-9_.-]+(?:=[a-zA-Z0-9_.-]+)?', item) for item in options):
        return
    modes = [item for item in options if item.partition('=')[0] == 'mode']
    if len(modes) == 1 and modes[0] in ('mode=1777', 'mode=0777', 'mode=777'):
        options[options.index(modes[0])] = 'mode=0755'
        return ','.join(options)


def public_directory(fields, path, group):
    return (fields[:2] == ['d', path] and len(fields) >= 5 and fields[2] in ('1777', '0777', '777')
            and fields[3:5] == ['root', group] and fields[5:] in ([], ['-'], ['-', '-']))


def lock_directory(root):
    try:
        options = lock_options(root)
    except (OSError, ValueError):
        return  # Leave unfamiliar configurations to the normal audits.
    if not options:
        return
    settings = {
        root / 'etc/tmpfiles.d/00-deskmuster-lock.conf': 'd /run/lock 0755 root root -\n',
        root / 'usr/local/lib/systemd/system/run-lock.mount.d/deskmuster.conf':
            f'[Mount]\nOptions={options}\n',
    }
    if any(os.path.lexists(path) for path in settings):
        return
    for path, text in settings.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('x') as out:
            out.write(text)


def screen_directory(root):
    rule = root / 'etc/tmpfiles.d/screen-cleanup.conf'
    try:
        if not uncontested(root, 'screen'):
            return
        rules = lines(rule)
    except (OSError, ValueError):
        return
    if len(rules) != 1 or not public_directory(rules[0].split(), '/run/screen', 'utmp'):
        return
    # Screen requires a writable shared directory unless SCREENDIR is set.
    # Give the desktop a separate private directory for its sockets.
    rule.write_text('d /run/screen 0755 root utmp\n')
    print('\n[Service]\nRuntimeDirectory=dm-screen\nRuntimeDirectoryMode=0700\nEnvironment=SCREENDIR=/run/dm-screen')


def original(folder, suite):
    # Read only enabled binary sources. Never reuse credentials, options, hooks or a custom trust store.
    for path in [folder / 'sources.list', *sorted((folder / 'sources.list.d').glob('*.list')),
                 *sorted((folder / 'sources.list.d').glob('*.sources'))]:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 65536:
            continue
        text = re.sub(r'(?m)#.*$', '', path.read_text(errors='replace'))
        if path.suffix == '.sources':
            for block in re.split(r'\n\s*\n', text):
                row = Parser().parsestr(block.strip())
                if (row.get('Enabled', 'yes').strip().lower() == 'yes' and 'deb' in row.get('Types', '').split()
                        and suite in row.get('Suites', '').split() and 'main' in row.get('Components', '').split()):
                    yield from row.get('URIs', '').split()
        else:
            for url, name, parts in re.findall(r'(?m)^\s*deb\s+(?:\[[^\]\n]*\]\s+)?(\S+)\s+(\S+)[ \t]+(.+)$', text):
                if name == suite and 'main' in parts.split():
                    yield url


def candidates(folder, suite):
    url = next((u.rstrip('/') for u in original(folder, suite)
                if re.fullmatch(r'https?://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:/[a-zA-Z0-9._~-]*)*', u)), None)
    if suite == 'noble':
        return [('original' if url else 'ubuntu', url or UBUNTU, 'http://security.ubuntu.com/ubuntu'),
                ('tuna', TUNA + '/ubuntu', TUNA + '/ubuntu'), ('aliyun', ALI + '/ubuntu', ALI + '/ubuntu')]
    return [('original' if url else 'debian', url or DEBIAN, DEBIAN + '-security'),
            ('tuna', TUNA + '/debian', TUNA + '/debian-security'),
            ('aliyun', ALI + '/debian', ALI + '/debian-security')]


CURL = ['curl', '-q', '-fsSL', '--proto', '=http,https', '--max-redirs', '3']


def probe(url):
    start = time.monotonic()
    result = sp.run([*CURL, '--max-time', '8', '--max-filesize', '524288', url],
                    stdout=sp.PIPE, stderr=sp.DEVNULL)
    if not result.returncode and result.stdout.startswith(b'-----BEGIN PGP SIGNED MESSAGE-----'):
        return time.monotonic() - start
    return None


def speed(url):
    # Cap the body even if the server ignores Range. Keep only curl's counters.
    size = 3_000_000
    try:
        result = sp.run([*CURL, '--max-time', '4', '--range', f'0-{size - 1}', '--max-filesize', str(size),
                         '--output', '/dev/null', '--write-out', '%{response_code} %{size_download} %{speed_download}', url],
                        stdout=sp.PIPE, stderr=sp.DEVNULL, timeout=6)
        status, received, rate = map(int, result.stdout.split())
    except (sp.TimeoutExpired, ValueError):
        return None
    if status != 206 or rate <= 0:
        return None
    # curl reports the average transfer rate even if the four-second sample times out.
    if (result.returncode == 0 and received == size) or (result.returncode == 28 and 0 < received <= size):
        return rate
    return None


def ranked(mirrors, suite):
    # A configured URL may also be one of the two defaults. Sample it only once.
    urls = {base: f'{base}/dists/{suite}/' for _, base, _ in mirrors}
    with ThreadPoolExecutor(max_workers=3) as pool:
        times = dict(zip(urls, pool.map(probe, [u + 'InRelease' for u in urls.values()])))
        live = [base for base in urls if times[base] is not None]
        samples = [urls[base] + 'main/binary-amd64/Packages.xz' for base in live]
        rates = dict(zip(live, pool.map(speed, samples)))

    # Group against the fastest remaining sample to avoid chaining near ties.
    order = []
    pending = [m for m in mirrors if rates.get(m[1])]
    while pending:
        fastest = max(rates[m[1]] for m in pending)
        group = [m for m in pending if rates[m[1]] * 1.5 > fastest]
        order.extend(group)
        pending = [m for m in pending if m not in group]
    failed = [m for m in mirrors if m[1] in live and not rates[m[1]]]
    return order + sorted(failed, key=lambda m: (times[m[1]], m))


# Only the packages used by the product X11 session. Do not replace the user's display manager or install Xfce metapackages.
DESKTOP = ('xserver-xorg-core', 'libgl1-mesa-dri', 'xauth', 'dbus-x11', 'xfce4-panel', 'xfce4-settings',
           'xfce4-notifyd', 'xfwm4', 'xfdesktop4', 'xfconf', 'xfce4-terminal', 'xfce4-appfinder',
           'thunar', 'mousepad', 'xdg-user-dirs', 'xdg-utils')


def desktop(root):
    required = ('lib/xorg/Xorg', 'bin/xfwm4', 'bin/xfdesktop', 'bin/xfce4-panel', 'bin/xfsettingsd')
    if all((root / 'usr' / file).is_file() for file in required):
        return ()
    return DESKTOP


def choose(root, apt, suite, mint=False):
    mirrors = candidates(root / 'etc/apt', suite)
    distro, sections = ('ubuntu', 'main universe') if suite == 'noble' else ('debian', 'main')
    signed = f'deb [signed-by=/usr/share/keyrings/{distro}-archive-keyring.gpg]'
    if mint:
        if suite != 'noble':
            raise ValueError('unexpected repository')
        (root / 'run/dm.pref').write_text('Package: chromium\nPin: release o=linuxmint\nPin-Priority: 700\n\n'
                                          'Package: *\nPin: release o=linuxmint\nPin-Priority: -1\n')
        apt = [*apt, '-o', 'Dir::Etc::preferences=/run/dm.pref', '-o', 'Dir::Etc::preferencesparts=-']
    for name, base, security in ranked(mirrors, suite):
        sources = [(base, suite), (security, suite + '-security')]
        if suite == 'noble':
            sources.append((base, 'noble-updates'))
        lines = ''.join(f'{signed} {url} {release} {sections}\n' for url, release in sources)
        if mint:
            repo = {'tuna': TUNA + '/linuxmint', 'aliyun': 'https://mirrors.ustc.edu.cn/linuxmint'}.get(name, 'https://fastly.linuxmint.io')
            lines += f'deb [signed-by=/run/linuxmint.asc] {repo} wilma upstream\n'
        (root / 'run/dm.list').write_text(lines)
        # A fast response is not proof of authenticity. Use a fresh list directory, require all signed indexes.
        lists = root / 'run' / ('lists-' + name)
        lists.mkdir()
        cmd = apt + ['-o', 'Dir::State::Lists=/run/' + lists.name]
        if sp.run([*cmd, 'update', '-o', 'APT::Update::Error-Mode=any', '-o', 'Acquire::Retries=0'],
                  stdout=sys.stderr).returncode == 0:
            print('mirror', name, flush=True)
            return cmd
        shutil.rmtree(lists)
    raise SystemExit(2)


def planned(text):
    # apt-get --print-uris lists the uncached packages, with an exact byte count for each.
    rows = [line.split() for line in text.splitlines() if line.startswith(b"'")]
    return sum(int(r[2]) for r in rows) if all(len(r) >= 3 and r[2].isdigit() for r in rows) else 0


def received(cache):
    files = [*cache.glob('*.deb'), *(cache / 'partial').glob('*')]
    total = 0
    for path in files:
        try:
            total += path.lstat().st_size
        except FileNotFoundError:  # apt just renamed the completed file.
            pass
    return total


def download(cmd, cache):
    plan = sp.run([*cmd, '--print-uris'], stdout=sp.PIPE)
    total = planned(plan.stdout) if not plan.returncode else 0
    last = -1
    with sp.Popen([*cmd, '--download-only'], stdout=sys.stderr) as fetch:
        while True:
            ended = fetch.poll() is not None
            done = received(cache)
            if done > last:
                print('download', done, total, flush=True)
                last = done
            if ended:
                if fetch.returncode:
                    raise SystemExit(2)
                break
            time.sleep(1)


def install(root, suite, packages):
    with TemporaryDirectory(dir=root) as tmp:
        cache = Path(tmp)
        cache.chmod(0o755)
        apt = ['chroot', str(root), '/usr/bin/env', '-i', 'PATH=/usr/sbin:/usr/bin:/sbin:/bin',
               'LC_ALL=C.UTF-8', 'DEBIAN_FRONTEND=noninteractive', 'APT_CONFIG=/run/dm.conf', 'apt-get',
               '-o', 'Dir::Etc::sourcelist=/run/dm.list', '-o', 'Dir::Etc::sourceparts=-',
               '-o', 'Dir::Etc::netrc=/dev/null', '-o', 'Dir::Etc::netrcparts=-',
               '-o', 'Dir::Cache::archives=/' + cache.name, '-o', 'Acquire::Retries=2',
               '-o', 'Acquire::http::Timeout=30', '-o', 'Acquire::Languages=none']
        mint = suite == 'noble' and 'chromium' in packages
        cmd = choose(root, apt, suite, mint) + ['install', '-y', '--no-remove', '--no-install-recommends', *packages]
        download(cmd, cache)
        print('unpack', flush=True)
        sp.run([*cmd, '--no-download'], stdout=sys.stderr, check=True)


if __name__ == '__main__':
    if sys.argv[1] == 'desktop':
        print(*desktop(Path(sys.argv[2])))
    elif sys.argv[1] == 'directories':
        sys.path.clear()  # Never import Python modules from the copy after chroot.
        os.chroot(sys.argv[2])
        os.chdir('/')
        lock_directory(Path('/'))
        screen_directory(Path('/'))
    else:
        install(Path(sys.argv[1]), sys.argv[2], sys.argv[3:])
