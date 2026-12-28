"""Seal the copy once. Check it before allowing the desktop or daemon to start, including after a restart."""
import grp
import hashlib
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import sys

UNITS = Path('/etc/systemd/system')
BLOCKED = ('polkit.service', 'ssh.service', 'ssh.socket', 'sshd.service', 'cron.service', 'anacron.service',
           'atd.service', 'docker.service', 'docker.socket', 'containerd.service', 'lxd.socket', 'libvirtd.socket',
           'udisks2.service', 'display-manager.service', 'getty@.service', 'serial-getty@.service',
           'NetworkManager.service', 'networking.service', 'systemd-networkd-wait-online.service',
           'rc-local.service', 'apt-daily.timer', 'apt-daily-upgrade.timer', 'live-config.service', 'accounts-daemon.service',
           'cloud-init-local.service', 'cloud-init.service', 'cloud-config.service', 'cloud-final.service', 'cloud-init.target')
GUARD = 'own-check.service'
PROTECTED = ('desktop.service', 'deskmuster.service', 'deskmuster.socket', 'user@.service')
RULE = '[Unit]\nRequires=own-check.service\nAfter=own-check.service\n'


def need(condition):
    if not condition:
        raise SystemExit(f"account check failed at line {sys._getframe(1).f_lineno}")


class Unsafe(SystemExit):
    def __init__(self, path, reason='path'):
        super().__init__('unsafe system path')
        self.path, self.reason = path, reason


def writable(path, info, uid, gid, follow=False):
    if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
        return False
    if info.st_uid == uid or info.st_mode & (0o022 if info.st_gid == gid else 0o002):
        return True
    # Named ACLs can give this account access even if the group is unrelated.
    return bool(info.st_mode & 0o020 and 'system.posix_acl_access' in os.listxattr(path, follow_symlinks=follow))


HOME = Path('/home')
SHARED = {Path('/tmp'), Path('/var/tmp'), Path('/dev/shm'), Path('/var/crash')}


def protected(path, uid, gid, seen=None, shared=False):
    """Check every component before following a link, even if the target is missing or contains '..'."""
    if not path.is_absolute():
        return False
    current, links = Path('/'), 0
    parts = list(reversed(path.parts[1:]))
    while parts:
        name = parts.pop()
        if name == '..':
            current = current.parent
            continue
        current /= name
        if current == HOME or (current in SHARED and not shared):
            return False
        if seen is not None and current in seen:
            continue
        try:
            info = current.lstat()
        except FileNotFoundError:
            continue
        except (NotADirectoryError, ValueError):
            return False
        if stat.S_ISLNK(info.st_mode):
            links += 1
            if links > 40 or info.st_uid == uid:
                return False
            target = current.readlink()
            current = Path('/') if target.is_absolute() else current.parent
            parts.extend(reversed(target.parts[1:] if target.is_absolute() else target.parts))
        elif shared and current in SHARED and info.st_uid != uid:
            continue
        elif writable(current, info, uid, gid):
            return False
        elif seen is not None:
            seen.add(current)
    return True


# Remove unsafe optional hooks from the copy. Never rewrite the login stack or a package executable.
OPTIONAL = ('/etc/update-motd.d', '/usr/lib/systemd/system-shutdown', '/usr/lib/systemd/system-sleep',
            '/etc/udev/rules.d', '/usr/local/lib/systemd/system', '/etc/apt/apt.conf.d', '/etc/apt/apt.conf',
            '/etc/logrotate.d', '/etc/NetworkManager/dispatcher.d', '/etc/sysctl.d',
            '/usr/lib/dbus-1/system-services', '/usr/share/dbus-1/system-services', '/usr/local/share/dbus-1/system-services')
CONFIG = ('/etc/ld.so.conf', '/etc/ld.so.conf.d', '/etc/pam.conf', '/etc/pam.d', '/etc/security/pam_env.conf', '/etc/security/namespace.conf', '/etc/security/namespace.d',
          '/etc/dbus-1/system.d', '/etc/logrotate.conf', '/etc/dpkg/dpkg.cfg.d', '/etc/environment',
          '/etc/default', '/etc/network', '/etc/init.d', '/etc/sysctl.conf', '/etc/modules', '/etc/X11/xorg.conf', '/etc/X11/xorg.conf.d',
          '/usr/share/pam-configs', '/usr/share/dbus-1/system.d', '/usr/share/X11/xorg.conf.d')
COMMON = ('systemd/system', 'systemd/system.conf', 'systemd/system.conf.d', 'systemd/system-generators',
          'systemd/system-environment-generators', 'systemd/network', 'udev/rules.d', 'tmpfiles.d', 'modprobe.d',
          'modules-load.d', 'sysctl.d', 'environment.d', 'pam.d', 'binfmt.d')
PATH = re.compile(r"""(?<![\w./])/+[^ \t\r\n'"`:;,|<>(){}=!?&*\\\[\]]+""")
INFO = Path('/var/lib/dpkg/info')
SYSTEM = ('/etc', '/usr', '/opt', '/root', '/var/spool', str(INFO))


def packages(uid, gid):
    """Index only protected dpkg records. Hash matches identify local defaults, not a trusted OS."""
    digests = {}
    status = INFO.parent / 'status'
    if status.is_file() and protected(status, uid, gid):
        conffiles = False
        for line in status.read_text(errors='replace').splitlines():
            if not line.startswith(' '):
                conffiles = line == 'Conffiles:'
            elif conffiles and line.startswith(' /'):
                name, _, digest = line[1:].rpartition(' ')
                digests[name] = digest
    merged = []
    for folder in ('lib', 'lib64', 'bin', 'sbin'):
        link = Path('/', folder)
        if link.is_symlink() and protected(link, uid, gid) and link.resolve() == Path('/usr', folder):
            merged.append(folder + '/')
    prefixes = tuple(merged)
    for manifest in INFO.glob('*.md5sums'):
        if manifest.is_file() and protected(manifest, uid, gid):
            for line in manifest.read_text(errors='replace').splitlines():
                digest, _, name = line.partition('  ')
                digests[('/usr/' if name.startswith(prefixes) else '/') + name] = digest
    return digests


def references(file, lines, uid, gid, original=False):
    for path in paths(file, lines, original):
        # Even a stock script must not use a desktop-owned item under a shared directory.
        if original and '..' not in path.parts and any(path.is_relative_to(folder) for folder in SHARED):
            if protected(path, uid, gid, shared=True):
                continue
        yield path


def data_fields(file, line):
    """Strip only the data field. Shells, mount options and additional commands still need inspection."""
    if file.parent == INFO:
        # Maintainer scripts have no digest. Recognize the distribution's temporary directory operations.
        if line in ('mkdir -p -m 3777 /var/crash', 'chmod g+s /var/crash', 'install -d -m 0700 /tmp/snap-private-tmp'):
            return ''
        return (line.replace('D /tmp 1777 root root -', '').replace('df --output=fstype /tmp ', '')
                .replace('mktemp "${TMPDIR:-/tmp}/', 'mktemp "'))
    if str(file) == '/etc/fstab':
        fields = line.split()
        return ' '.join(fields[:1] + fields[2:])
    if '/home' not in line:
        return line
    name = str(file)
    if name in ('/etc/passwd', '/etc/passwd-'):
        return line.rsplit(':', 1)[-1]
    if name == '/etc/default/useradd' and line == 'HOME=/home':
        return ''
    if name == '/etc/chromium.d/deskmuster':
        return re.sub(r' --user-data-dir=/home/[\w-]+/\.config/chromium-desk ', ' ', line)
    # The product's desktop launchers and bookmarks open the work folder as the desktop user.
    if name.startswith(('/usr/share/deskmuster/', '/usr/share/applications/')):
        if file.suffix == '.desktop' and line in ('Path=/home/user/work', 'Exec=thunar /home/user/work'):
            return ''
        if file.name in ('bookmarks', 'start.html'):
            return line.replace('file:///home/user/work', '')
    if name == '/etc/chromium/policies/managed/deskmuster.json':
        # Allow the Chinese Downloads folder and the legacy work folder.
        return re.sub(r'"DownloadDirectory": "/home/[a-z_][a-z0-9_-]{0,31}/(?:work|下载)"', '', line)
    if name == '/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-keyboard-shortcuts.xml':
        return line.replace('value="thunar /home/user/work"', '')
    return line


def paths(file, lines, original):
    system = any(part in str(file) for part in ('/systemd/system/', '/systemd/system.attached/', '/systemd/system.control/'))
    loader = file.name == 'ld.so.conf' or file.parent.name == 'ld.so.conf.d'
    tmpfiles = file.parent.name == 'tmpfiles.d'
    continuation = ''
    for raw in lines:
        line = raw.strip()
        if not line or (line.startswith('#') and not line.startswith('#!')) or (system and line.startswith(';')):
            continue  # a systemd comment between continued lines doesn't end the assignment
        line = continuation + line
        continuation = ''
        if line.endswith('\\'):
            continuation = line[:-1] + (' ' if system else '')
            continue
        if '/' not in line and '\\' not in line and file.suffix != '.pth' and not (loader or tmpfiles):
            continue
        line = data_fields(file, line)
        if not line:
            continue
        if file.suffix == '.pth':
            if line.startswith(('import ', 'import\t')):
                # Distributions ship namespace and setuptools hooks. Don't run locally installed Python hooks.
                if file.parent != Path('/usr/lib/python3/dist-packages') or not original:
                    raise Unsafe(file, 'python')
            else:
                target = file.parent / line
                if not target.resolve().is_relative_to('/usr'):
                    raise Unsafe(file, 'python')
                yield target
                continue
        if system and line.startswith('Where='):
            continue
        if system and original and not re.match(r'(Exec\w*|Environment\w*|PassEnvironment|Root\w*|LoadCredential\w*|WorkingDirectory|Bind\w*|Extension\w*|MountImages|ImportCredential|PAMName|What|Options|Standard\w*)\s*=', line):
            continue
        if file.name == 'desktop.service' and file.resolve() == UNITS / 'desktop.service' and line.startswith('WorkingDirectory='):
            continue  # ordinary account's own home, checked against /etc/passwd
        if tmpfiles:
            fields = line.split(None, 6)
            # Local rules must not change permissions or ACLs after this scan, even via an alias.
            if not original:
                if fields[0][0] in 'zZaAtT':
                    raise Unsafe(file)
                if len(fields) >= 2 and fields[0][0] in 'dDevqQfFC' and fields[1] not in ('/tmp', '/var/tmp'):
                    target = Path(fields[1]).resolve()
                    if target == Path('/') or any(target.is_relative_to(root) for root in SYSTEM):
                        raise Unsafe(file)
            # Temporary-directory destinations are data. Still check copy/link sources.
            if len(fields) < 7:
                continue
            line = fields[6]
        if loader:
            # Includes can point at a second config directory outside the normal tree.
            config = line.partition('#')[0].strip()
            if config.startswith('include '):
                glob = config.split(None, 1)[1]
                if not glob.startswith('/') or '..' in Path(glob).parts or '**' in glob:
                    raise Unsafe(file)
                for sub in Path('/').glob(glob.lstrip('/')):
                    if sub.parent != Path('/etc/ld.so.conf.d') or sub.is_symlink():
                        raise Unsafe(file)
            elif config.startswith('/'):
                yield Path(config)
            elif config and not config.startswith('hwcap '):
                raise Unsafe(file)
        line = re.sub(r'\\x([0-9a-fA-F]{2})', lambda m: chr(int(m[1], 16)), line).replace(r'\/', '/')
        if re.search(r'(?<![\w./])~[a-z_][\w-]*(?=/)', line):
            raise Unsafe(file)
        for match in PATH.finditer(line):
            yield Path('/' + match[0].lstrip('/'))
        for match in re.finditer(r"""(['"])(/[^'"]+)\1""", line):
            if ' ' in match[2]:
                yield Path(match[2])


def system_files():
    def failed(error):
        raise error
    for base in SYSTEM:
        if not base.startswith('/var/') or os.path.lexists(base):
            yield from os.walk(base, onerror=failed)


def local_files(checked, installed, uid, gid):
    """A new service type or an intermediate script need not appear in the list of known loaders."""
    for folder, dirs, names in system_files():
        if not protected(Path(folder), uid, gid):
            raise Unsafe(Path(folder), 'owner')
        if installed:
            # These two complete trees come from the product. programs() still checks every entry.
            dirs[:] = [d for d in dirs if os.path.join(folder, d) not in ('/opt/noca-kit', '/usr/local/lib/deskmuster')]
        for name in names:
            if folder == str(INFO) and not name.endswith(('.preinst', '.postinst', '.prerm', '.postrm', '.config')):
                continue
            file = Path(folder, name)
            if file in checked:
                continue
            st = file.lstat()
            if stat.S_ISREG(st.st_mode):
                if writable(file, st, uid, gid):
                    raise Unsafe(file, 'owner')
                yield file


def settings(uid, gid, clean=False, installed=False):
    seen = set()
    records = packages(uid, gid)
    checked = set()

    def inspect(file, strict):
        with file.open('rb') as src:
            data = src.read(4096)
            if data.startswith(b'\x7fELF') or (not strict and b'\0' in data and not data.startswith(b'#!')):
                return
            digest = records.get(str(file.resolve() if strict and file.is_symlink() else file))
            if not strict and digest and len(data) == 4096:
                src.seek(0)
                if hashlib.file_digest(src, lambda: hashlib.md5(usedforsecurity=False)).hexdigest() == digest:
                    return
                src.seek(4096)
            if len(data) == 4096:
                data += src.read(4 << 20)
        if len(data) > 4 << 20:
            raise Unsafe(file)
        original = digest and digest == hashlib.md5(data, usedforsecurity=False).hexdigest()
        if not strict and original:
            return
        if not strict and b'/' not in data and b'\\' not in data:
            return
        lines = data.decode(errors='replace').splitlines()
        if any(not protected(path, uid, gid, seen) for path in references(file, lines, uid, gid, original)):
            raise Unsafe(file)

    roots = dict.fromkeys(CONFIG)
    for base in ('/etc', '/usr/lib', '/usr/local/lib'):
        roots.update(dict.fromkeys(base + '/' + name for name in COMMON))
    for base in ('/usr/lib', '/usr/local/lib'):
        for file in Path(base).glob('python*/*-packages/*.pth'):
            roots[str(file)] = None
    for folder in OPTIONAL:
        roots[folder] = True
    if clean:
        roots[str(UNITS)] = True  # seal replaces original service overrides
    for folder, optional in roots.items():
        root = Path(folder)
        if not os.path.lexists(root):
            continue
        if not protected(root, uid, gid, seen):
            raise Unsafe(root, 'owner')
        for file in root.rglob('*') if root.is_dir() else [root]:
            try:
                if not protected(file, uid, gid, seen):
                    raise Unsafe(file, 'owner')
                if file.is_symlink() and file.is_dir():
                    raise Unsafe(file)  # rglob would silently skip a linked configuration subtree
                if not file.is_file():
                    continue
                checked.add(file)
                inspect(file, True)
            except Unsafe:
                if not clean or not optional or file.is_dir():
                    raise
                file.unlink()
                print('removed', os.fsencode(file).hex(), flush=True)

    for file in local_files(checked, installed, uid, gid):
        inspect(file, False)


# Check whole trees including parent directories, not just the final executable.
def trusted(path, uid, gid, seen=None, prepare=False):
    st = path.lstat()
    if stat.S_ISLNK(st.st_mode):
        if not protected(path, uid, gid, seen):
            raise Unsafe(path, 'owner')
        return
    if writable(path, st, uid, gid):
        raise Unsafe(path, 'owner')
    if prepare:
        return  # seal removes setuid bits and capabilities
    attrs = os.listxattr(path, follow_symlinks=False)
    need(not {'system.posix_acl_access', 'system.posix_acl_default', 'security.capability'}.intersection(attrs))
    if stat.S_ISREG(st.st_mode):
        need(not st.st_mode & 0o6000)


def no_rules(folder, uid, gid):
    # tmpfiles can restore the empty policy directory on boot. Never allow a link, a writable directory or any entry.
    if not os.path.lexists(folder):
        return
    need(not folder.is_symlink() and folder.is_dir() and folder.stat().st_uid == 0)
    trusted(folder, uid, gid)
    need(not any(folder.iterdir()))


def rule(unit):
    if unit == 'deskmuster.service':
        return (RULE + '[Service]\nNoNewPrivileges=yes\nType=notify\nNotifyAccess=main\n'
                'ExecStartPre=/usr/bin/rm -f /run/dm-checked\n'
                'ExecStartPost=/usr/bin/python3 -ISB /usr/local/lib/deskmuster/audit.py running ${MAINPID}\n')
    return RULE + ('[Service]\nNoNewPrivileges=yes\n' if unit.endswith('.service') else '')


def seal(user):
    # Discard local service overrides, auto-login, timers and startup commands from the old hardware.
    for entry in UNITS.iterdir():
        if entry.name in PROTECTED[:3]:
            continue
        if entry.is_symlink() or entry.is_file():
            entry.unlink()
        else:
            shutil.rmtree(entry)
    for name in PROTECTED:
        folder = UNITS / (name + '.d')
        folder.mkdir()
        (folder / 'guard.conf').write_text(rule(name))
    (UNITS / GUARD).write_text(
        '[Unit]\nDescription=Check desktop account\nDefaultDependencies=no\nFailureAction=poweroff\nAfter=local-fs.target systemd-modules-load.service\n'
        '[Service]\nType=oneshot\nRemainAfterExit=yes\nTimeoutStartSec=90\n'
        'ExecStart=/usr/bin/python3 -ISB /usr/local/lib/deskmuster/audit.py\n')
    def run(*args):
        subprocess.run(args, check=True)
    run('systemctl', '--root=/', 'enable', 'systemd-networkd.service', *PROTECTED[:3])
    run('systemctl', '--root=/', 'set-default', 'graphical.target')
    for name in BLOCKED:
        (UNITS / name).unlink(missing_ok=True)
        (UNITS / name).symlink_to('/dev/null')
    for file in ('/etc/sudoers', '/etc/doas.conf', '/etc/rc.local', '/etc/ld.so.preload', '/etc/crontab'):
        Path(file).unlink(missing_ok=True)
    for folder in ('/etc/sudoers.d', '/etc/polkit-1/rules.d', '/usr/share/polkit-1/rules.d',
                   '/var/lib/systemd/linger', '/var/spool/cron', '/root/.ssh'):
        if Path(folder).exists():
            shutil.rmtree(folder)
    for link in Path('/etc').glob('rc?.d/S*'):
        link.unlink()
    run('usermod', '-G', '', user)
    for row in Path('/etc/shadow').read_text().splitlines():
        account, password, *_ = row.split(':')
        if not password.startswith(('*', '!')):
            run('usermod', '-p', '*', account)
    # Remove even passwordless rules provided by third-party packages. No setuid, setgid executable or file capabilities.
    run('find', '/', '-xdev', '-type', 'f', '-perm', '/6000', '-exec', 'chmod', 'ug-s', '{}', '+')
    for folder, _, names in os.walk('/usr'):
        for name in names:
            path = os.path.join(folder, name)
            if 'security.capability' in os.listxattr(path, follow_symlinks=False):
                os.removexattr(path, 'security.capability', follow_symlinks=False)
    work = Path('/home', user, 'work')
    if not work.exists():
        work.mkdir(mode=0o700)
        who = pwd.getpwnam(user)
        os.chown(work, who.pw_uid, who.pw_gid)


def ordinary(user, uid, gid, group):
    reserved = {'disk', 'docker', 'libvirt', 'lxd', 'root', 'shadow', 'sudo', 'wheel', 'adm', 'systemd-journal'}
    return 1000 <= uid < 60000 and gid >= 1000 and group == user and user not in reserved


def select(accounts, groups):
    names = {}
    for line in groups:
        group, _, number, *_ = line.split(':')
        gid = int(number)
        names[gid] = group if gid not in names else None
    for line in accounts:
        name, _, uid, gid, _, home, shell = line.split(':')
        if not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', name) or home != '/home/' + name or shell.endswith(('/nologin', '/false')):
            continue
        if ordinary(name, int(uid), int(gid), names.get(int(gid))):
            yield name, int(uid)


def loaded(proc):
    """File-backed mappings, the running program, and scripts still open in interpreters."""
    try:
        yield (proc / 'exe').readlink(), proc / 'exe', None
    except FileNotFoundError:
        # Kernel threads have neither exe nor file mappings.
        pass
    with (proc / 'maps').open(errors='surrogateescape') as maps:
        for line in maps:
            fields = line.rstrip('\n').split(None, 5)
            if len(fields) == 6 and fields[5].startswith('/'):
                yield Path(fields[5].replace(r'\012', '\n')), proc / 'map_files' / fields[0], None
    for fd in (proc / 'fd').iterdir():
        try:
            path = fd.readlink()
            # An interpreter can read a script under any name, without the executable bit.
            # Check every open regular file with a filesystem path, without reading its contents.
            if path.is_absolute() and stat.S_ISREG((info := fd.stat()).st_mode):
                yield path, fd, info
        except FileNotFoundError:
            continue  # the file descriptor has already closed


# Linux names anonymous kernel mappings in maps even though no directory entry ever existed.
ANONYMOUS = re.compile(r'/(?:SYSV[0-9A-Fa-f]{8}|dev/zero|anon_hugepage|drm mm object|i915) \(deleted\)')


def check_unlinked(path, handle, info, uid, gid):
    kernel = handle.parent.name == 'map_files' and ANONYMOUS.fullmatch(str(path))
    try:
        info = info or handle.stat()
    except (FileNotFoundError, PermissionError):
        if kernel:
            return
        raise
    # Root's anonymous memfd is mode 0777 but cannot be opened by name.
    if kernel or (str(path).startswith('/memfd:') and not info.st_nlink):
        need(info.st_uid != uid)
    else:
        need(not writable(handle, info, uid, gid, follow=True))


def running(pid, uid, gid, root=Path('/proc')):
    seen, files = set(), {}
    for proc in root.glob('[0-9]*'):
        try:
            ids = next(line for line in (proc / 'status').read_text(errors='replace').splitlines() if line.startswith('Uid:'))
            users = [int(i) for i in ids.split()[1:]]
            if proc.name == pid:
                need(users[:2] == [uid, uid] and (proc / 'exe').exists())
            elif 0 not in users:
                continue
            paths = set()
            for path, handle, info in loaded(proc):
                if path.name.endswith(' (deleted)') and not path.exists():
                    # Identical labels may denote different inodes. Check each through its own
                    # procfs handle. A real name ending in the suffix still goes through protected().
                    check_unlinked(path, handle, info, uid, gid)
                elif path not in paths:
                    need(protected(path, uid, gid, seen) and path.exists())
                paths.add(path)
        except (FileNotFoundError, ProcessLookupError):
            need(proc.name != pid and not proc.exists())
            continue
        files[proc.name] = sorted(map(str, paths))
    need(pid in files and files[pid])
    return files


def post_start(pid, login):
    import json
    import time
    start = time.monotonic()
    who = pwd.getpwnam(login)
    files = running(pid, who.pw_uid, who.pw_gid)
    # Only root sees the file list. A fresh marker releases this daemon, never the next one.
    os.umask(0o077)
    manifest = Path('/run/dm-loaded.json')
    manifest.unlink(missing_ok=True)
    manifest.write_text(json.dumps(files))
    print('Checked', len(files), 'processes in', round((time.monotonic() - start) * 1000), 'ms')
    marker = Path('/run/dm-checked')
    os.umask(0o022)
    marker.write_text(pid)


def programs(uid, gid, prepare=False):
    for folder in ('/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'):
        path = Path(folder)
        if not protected(path, uid, gid) or not path.resolve().is_relative_to('/usr'):
            raise Unsafe(path, 'owner')
    for p in ('/', '/home', '/var', '/var/lib'):
        trusted(Path(p), uid, gid, prepare=prepare)
    seen = set()
    for folder, dirs, files in system_files():
        trusted(Path(folder), uid, gid, prepare=prepare)
        for name in files:
            trusted(Path(folder, name), uid, gid, seen, prepare)
        for name in dirs:
            path = Path(folder, name)
            if path.is_symlink():
                trusted(path, uid, gid, seen, prepare)


def check(user, installing):
    who = pwd.getpwnam(user)
    uid, gid = who.pw_uid, who.pw_gid
    home = Path('/home', user)
    need(ordinary(user, uid, gid, grp.getgrgid(gid).gr_name))
    need(who.pw_dir == str(home) and set(os.getgrouplist(user, gid)) == {gid})
    need(len([p for p in pwd.getpwall() if p.pw_uid in (0, uid)]) == 2)
    for d in (home, home / 'work'):
        need(d.is_dir() and d.resolve() == d and d.stat().st_uid == uid)
    need(all(row.split(':')[1].startswith(('!', '*')) for row in Path('/etc/shadow').read_text().splitlines()))
    need(not Path('/etc/sudoers').exists() and not Path('/etc/doas.conf').exists())
    need(all((UNITS / name).readlink() == Path('/dev/null') for name in BLOCKED))
    need(all((UNITS / (name + '.d/guard.conf')).read_text() == rule(name) for name in PROTECTED))
    for path in ('/etc/sudoers.d', '/etc/polkit-1/rules.d', '/usr/share/polkit-1/rules.d'):
        no_rules(Path(path), uid, gid)
    for path in ('/etc/rc.local', '/etc/crontab', '/etc/ld.so.preload', '/usr/local/lib/deskmuster/testing.py'):
        need(not os.path.lexists(path))
    settings(uid, gid, installed=True)
    if not installing:
        raw = Path('/sys/firmware/qemu_fw_cfg/by_name/opt/deskmuster/boot/raw')
        need(raw.stat().st_uid == 0 and not raw.stat().st_mode & 0o077)
        need('nosuid' in next(r.split()[3] for r in Path('/proc/mounts').read_text().splitlines() if r.split()[1] == '/').split(','))
        subprocess.run(['modprobe', 'virtio_gpu'], check=True)
        need(Path('/sys/module/virtio_gpu').is_dir())
    programs(uid, gid)
    need(not subprocess.run(['find', '/', '-xdev', '-type', 'f', '-perm', '/6000', '-print', '-quit'],
                            check=True, stdout=subprocess.PIPE).stdout)


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == 'users' and sys.argv[2].startswith('/'):
        root = Path(sys.argv[2])
        for name, uid in select((root / 'etc/passwd').read_text().splitlines(), (root / 'etc/group').read_text().splitlines()):
            home = root / 'home' / name
            if home.is_dir() and home.resolve() == home and home.stat().st_uid == uid:
                print(name)
        raise SystemExit(0)
    if len(sys.argv) == 4 and sys.argv[1] == 'prepare':
        # Use the product interpreter, before running a single executable in the new copy.
        # Do not let a lazy stdlib import run code from the copy during preflight.
        import glob
        sys.path.clear()
        os.chroot(sys.argv[2])
        os.chdir('/')
        uid, gid = next((int(r[2]), int(r[3])) for r in (s.split(':') for s in Path('/etc/passwd').read_text().splitlines())
                        if r[0] == sys.argv[3])
        try:
            settings(uid, gid, True)
            programs(uid, gid, True)
        except Unsafe as error:
            print('unsafe', error.reason, os.fsencode(error.path).hex(), flush=True)
            raise
        raise SystemExit(0)
    install = sys.argv[1:] == ['install']
    try:
        sys.path.insert(0, '/opt/noca-kit/guest')
        import dm_machine
        need(dm_machine.IMPORTED)
        login = dm_machine.USER
        if len(sys.argv) == 3 and sys.argv[1] == 'running':
            post_start(sys.argv[2], login)
        else:
            desktop = (UNITS / 'desktop.service').read_text().splitlines()
            need(f'User={login}' in desktop and f'WorkingDirectory=/home/{login}' in desktop)
            need(not os.path.lexists('/usr/local/lib/deskmuster/browser-path'))
            if install:
                seal(login)
            check(login, install)
    except BaseException as error:
        # A failed guard powers off the guest. Give the host a numeric location, never the filename or account.
        if install and isinstance(error, Unsafe):
            print('unsafe', error.reason, os.fsencode(error.path).hex(), flush=True)
        if not install:
            trace = error.__traceback__
            while trace.tb_next and trace.tb_next.tb_frame.f_code.co_name != 'need':
                trace = trace.tb_next
            with open('/dev/ttyS0', 'w') as serial:
                print(f'dm-check-failed {trace.tb_lineno}', file=serial)
        raise
