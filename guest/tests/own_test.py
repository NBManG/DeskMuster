"""Check imported system files using only synthetic metadata, without a VM or root."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import Mock, patch
import hashlib
import runpy
import stat
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'own'))
import audit
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import boot_vm


class Audit(TestCase):
    def test_desktop_on_active_console(self):
        root = Path(__file__).resolve().parents[2]
        unit = 'etc/systemd/system/desktop.service'
        template = (root / 'image/vm.sh').read_text().split(f"cat > /{unit} <<'C'\n", 1)[1].split('\nC\n', 1)[0]
        installer = (root / 'guest/own/install.sh').read_text()
        edit = next(line for line in installer.splitlines() if line.startswith('sed -i ') and line.endswith(' ' + unit))
        with TemporaryDirectory() as folder:
            file = Path(folder) / unit
            file.parent.mkdir(parents=True)
            file.write_text(template)
            subprocess.run(['bash', '-ec', 'user=tty7user\n' + edit], cwd=folder, check=True)
            desktop = file.read_text()
        for setting in ('User=tty7user', 'WorkingDirectory=/home/tty7user', 'TTYPath=/dev/tty1', 'UtmpIdentifier=tty1'):
            self.assertIn(setting, desktop.splitlines())
        self.assertIn(' vt1 -keeptty ', desktop)
        self.assertIn('getty@.service', audit.BLOCKED)
        self.assertIn('NoNewPrivileges=yes', audit.rule('desktop.service'))

    def file(self, mode=0o755, uid=0, gid=0, attrs=()):
        path = Mock()
        path.lstat.return_value = SimpleNamespace(st_mode=mode if stat.S_IFMT(mode) else mode | stat.S_IFREG, st_uid=uid, st_gid=gid)
        path.resolve.return_value = Path('/home/office/command')
        with patch.object(audit.os, 'listxattr', return_value=attrs), patch.object(audit, 'protected', return_value=False):
            audit.trusted(path, 1000, 1000)

    def test_normal(self):
        self.file(stat.S_IFREG | 0o755)
        self.file(stat.S_IFDIR | 0o755)

    def test_can_replace(self):
        for mode, uid, gid in [(0o444, 1000, 0), (0o775, 0, 1000), (0o757, 0, 0), (stat.S_IFLNK, 0, 0)]:
            with self.subTest(mode=mode), self.assertRaises(SystemExit):
                self.file(mode, uid, gid)

    def test_privileges(self):
        for bit in (stat.S_ISUID, stat.S_ISGID):
            with self.subTest(bit=bit), self.assertRaises(SystemExit):
                self.file(stat.S_IFREG | bit | 0o755)
        for attr in ('security.capability', 'system.posix_acl_access', 'system.posix_acl_default'):
            with self.subTest(attr=attr), self.assertRaises(SystemExit):
                self.file(attrs=[attr])

    def test_policy_folders(self):
        folder = Mock()
        folder.is_dir.return_value = True
        folder.is_symlink.return_value = False
        folder.stat.return_value = folder.lstat.return_value = SimpleNamespace(st_mode=stat.S_IFDIR | 0o750, st_uid=0, st_gid=0)
        with patch.object(audit.os.path, 'lexists', return_value=True), patch.object(audit.os, 'listxattr', return_value=[]):
            folder.iterdir.return_value = []
            audit.no_rules(folder, 1000, 1000)
            folder.iterdir.return_value = ['office.rules']
            with self.assertRaises(SystemExit):
                audit.no_rules(folder, 1000, 1000)
            folder.iterdir.return_value = []
            folder.is_symlink.return_value = True
            with self.assertRaises(SystemExit):
                audit.no_rules(folder, 1000, 1000)
            folder.is_symlink.return_value = False
            folder.lstat.return_value.st_mode |= 0o002
            with self.assertRaises(SystemExit):
                audit.no_rules(folder, 1000, 1000)

    def test_choose_private_group(self):
        for group, expected in [('office', True), ('users', False), ('disk', False), (None, False)]:
            with self.subTest(group=group):
                self.assertEqual(audit.ordinary('office', 1000, 1200, group), expected)
        for name in ['wheel', 'shadow', 'docker', 'libvirt', 'disk', 'sudo', 'lxd']:
            self.assertFalse(audit.ordinary(name, 1000, 1200, name))
        rows = ['office:x:1000:1200::/home/office:/bin/bash', 'other:x:1001:1300::/home/other:/bin/bash']
        self.assertEqual(list(audit.select(rows, ['office:x:1200:', 'users:x:1300:'])), [('office', 1000)])
        self.assertEqual(list(audit.select(rows, ['office:x:1200:', 'other:x:1200:'])), [])

    def test_boot_drops_inherited_module_paths(self):
        who = SimpleNamespace(pw_uid=1234, pw_gid=1234, pw_dir='/home/office', pw_name='office', pw_shell='/bin/bash')
        os = Mock(environ=dict(STATE_DIRECTORY='/state', LISTEN_FDS='2', NOTIFY_SOCKET='@test'))
        os.getuid.return_value = who.pw_uid
        machine = SimpleNamespace(USER='office', WORK=Path(who.pw_dir, 'work'), IMPORTED=True)
        raw = b'{"v":1,"token":"00000000000000000000000000000000","model":"http://test"}'
        with (patch.object(boot_vm, 'os', os), patch.object(boot_vm, 'dm_machine', machine),
              patch.object(boot_vm.pwd, 'getpwnam', return_value=who), patch.object(boot_vm, 'socket'),
              patch.object(boot_vm, 'ctypes') as libc, patch('builtins.open'), patch.object(Path, 'read_bytes', return_value=raw),
              patch.object(sys, 'path', ['/home/office/modules', '/usr/local/lib/python3/site-packages'])):
            libc.CDLL.return_value.prctl.return_value = 0
            boot_vm.begin()
            self.assertEqual(sys.path, boot_vm.paths(boot_vm.KIT))

    def test_prepare_drops_module_paths_before_chroot(self):
        def stop(_):
            self.assertEqual(sys.path, [])
            raise StopIteration
        with (patch.object(audit.os, 'chroot', stop), patch.object(sys, 'path', sys.path.copy()),
              patch.object(sys, 'argv', ['audit.py', 'prepare', '/copy', 'office']), self.assertRaises(StopIteration)):
            runpy.run_path(audit.__file__, run_name='__main__')

    def test_boot(self):
        for unit in ('desktop.service', 'deskmuster.service', 'user@.service', 'deskmuster.socket'):
            rules = audit.rule(unit)
            self.assertIn('Requires=own-check.service', rules)
            self.assertIn('After=own-check.service', rules)
            if unit.endswith('.service'):
                self.assertIn('NoNewPrivileges=yes', rules)
            if unit == 'deskmuster.service':
                self.assertIn('Type=notify', rules)
                self.assertIn('ExecStartPre=/usr/bin/rm -f /run/dm-checked', rules)
                self.assertIn('ExecStartPost=/usr/bin/python3 -ISB /usr/local/lib/deskmuster/audit.py running ${MAINPID}', rules)


# From the independent audit. Text fixtures, never run the referenced programs.
SEEDED = {
    '/etc/udev/rules.d/99-kbd.rules': 'ACTION=="add", SUBSYSTEM=="input", RUN+="/home/office/bin/kbd.sh"',
    '/usr/local/lib/python3.13/dist-packages/__editable__.tool-0.1.pth': '/home/office/src/tool',
    '/etc/ld.so.conf.d/a-local.conf': '/home/office/lib',
    '/usr/local/lib/systemd/system/backup.service': '[Service]\nExecStart=/home/office/bin/backup.sh',
    '/usr/lib/systemd/system/site.service': '[Service]\nExecStart=/srv/app/run.sh',
    '/etc/sysctl.d/core.conf': 'kernel.core_pattern=|/home/office/bin/core.sh %p',
    '/etc/apt/apt.conf.d/99-notify': 'DPkg::Post-Invoke { "/home/office/bin/kbd.sh"; };',
    '/etc/logrotate.d/app': '/var/log/app.log {\n postrotate\n /home/office/bin/kbd.sh\n endscript\n}',
    '/etc/NetworkManager/dispatcher.d/60-home': '#!/bin/sh\n/home/office/bin/kbd.sh',
    '/usr/share/dbus-1/system-services/org.example.App.service': '[D-BUS Service]\nExec=/home/office/bin/kbd.sh\nUser=root',
    '/etc/pam.d/common-session': 'session optional pam_exec.so /home/office/bin/kbd.sh',
    '/etc/update-motd.d/99-status': '#!/bin/sh\n/home/office/bin/kbd.sh',
    '/usr/lib/systemd/system-shutdown/sync.sh': '#!/bin/sh\n/home/office/bin/backup.sh',
    '/usr/lib/systemd/system-sleep/x.sh': '#!/bin/sh\n/home/office/bin/backup.sh',
    '/etc/python3.13/sitecustomize.py': 'import sys\nsys.path.insert(0, "/home/office/lib")',
    '/usr/local/bin/monitor.sh': '#!/bin/sh\n/home/office/bin/kbd.sh',
    '/usr/local/sbin/site-start': '#!/bin/sh\ncd /srv/app && ./run.sh',
    '/usr/local/bin/hello.sh': '#!/bin/sh\n/home/office/bin/kbd.sh',
    '/etc/udev/rules.d/97-t.rules': 'RUN+="/home/office/bin/kbd.sh"',
    '/etc/udev/rules.d/96-t.rules': 'RUN+="/bin/sh -c \'~office/bin/kbd.sh\'"',
    '/etc/ssl/openssl.cnf': 'openssl_conf=a\n[a]\nproviders=b\n[b]\nc=d\n[d]\nmodule = /home/office/lib/p.so\nactivate=1',
    '/etc/dbus-1/system-local.conf': '<busconfig><servicedir>/home/office/services</servicedir></busconfig>',
    '/etc/tmpfiles.d/mode.conf': 'z /usr/local/bin 0775 office office -',
    '/etc/tmpfiles.d/acl.conf': 'a+ /usr/local/bin - - - - u:office:rwx',
    '/usr/lib/systemd/system/site3.service': '[Service]\nExecStart=/bin/sh \\\n# note\n/srv/app/run.sh',
    '/etc/systemd/system.attached/p.service': '[Service]\nExecStart=/srv/app/run.sh',
    '/usr/lib/systemd/system/usr-local.mount': '[Mount]\nWhat=overlay\nWhere=/usr/local\nOptions=lowerdir=/home/office/up:/usr/local',
}
CALLERS = {
    '/usr/local/bin/monitor.sh': ('/etc/udev/rules.d/95-monitor.rules', 'RUN+="/usr/local/bin/monitor.sh"'),
    '/usr/local/sbin/site-start': ('/usr/lib/systemd/system/site2.service', '[Service]\nExecStart=/usr/local/sbin/site-start'),
    '/usr/local/bin/hello.sh': ('/etc/pam.d/zz-local', 'session optional pam_exec.so /usr/local/bin/hello.sh'),
}


class Settings(TestCase):
    # Absolute Linux paths, backed by an in-memory disk. Never follow or unlink entries on the host.
    def scan(self, name, contents, clean=False, owner=None, records=None, lib=None, alias='/lib'):
        records = records or {}
        file = Path(name)
        files = {file: contents, **records}
        if name in CALLERS:
            caller, line = CALLERS[name]
            files[Path(caller)] = line
        present = {p for item in files for p in (item, *item.parents)}
        uid = 1234
        def attr(path, **_):
            kind = stat.S_IFREG if path in files else stat.S_IFDIR
            if path == Path(alias) and lib:
                kind = stat.S_IFLNK
            if path in (Path('/home/office'), Path('/srv/app'), owner):
                return SimpleNamespace(st_mode=kind | 0o555, st_uid=uid, st_gid=uid)
            return SimpleNamespace(st_mode=kind | 0o755, st_uid=0, st_gid=0, st_size=len(contents))

        def glob(path, pattern):
            if pattern == '*.md5sums':
                return [r for r in records if r.parent == path]
            if pattern == 'python*/*-packages/*.pth' and file.suffix == '.pth' and file.is_relative_to(path):
                return [file]
            return []

        with (patch.object(audit.os.path, 'lexists', lambda p: Path(p) in present),
              patch.object(Path, 'stat', attr), patch.object(Path, 'readlink', lambda p: Path(lib)),
              patch.object(Path, 'resolve', lambda p: Path('/', lib) if p == Path(alias) and lib else p),
              patch.object(Path, 'rglob', lambda p, pattern: [f for f in files if f.is_relative_to(p)]),
              patch.object(audit.os, 'walk', lambda root, **kw: [(str(p.parent), [], [p.name]) for p in files if p.is_relative_to(root)]),
              patch.object(Path, 'glob', glob), patch.object(Path, 'open', lambda p, mode: BytesIO(files[p].encode())),
              patch.object(Path, 'read_bytes', lambda p: records.get(p, contents).encode()),
              patch.object(Path, 'read_text', lambda p, **kw: records.get(p, contents)),
              patch.object(Path, 'unlink') as unlink, patch('builtins.print') as log):
            audit.settings(uid, uid, clean)
            if unlink.called:
                self.assertTrue(clean)
                unlink.assert_called_once()
                log.assert_called_once_with('removed', name.encode().hex(), flush=True)
            return unlink.called

    def test_boot_scripts_must_not_trust_a_writable_screen_directory(self):
        for name in ('screen-cleanup', 'other-cleanup'):
            with self.subTest(name=name), self.assertRaises(audit.Unsafe):
                self.scan('/etc/init.d/' + name, 'SCREENDIR=/run/screen', owner=Path('/run/screen'))
        with self.assertRaises(audit.Unsafe):
            self.scan('/var/lib/dpkg/info/screen.postrm', 'rm -rf /run/screen', owner=Path('/run/screen'))

    def test_maintainer_script_must_not_trust_a_writable_lock_directory(self):
        script = '/var/lib/dpkg/info/base-files.postinst'
        migrate = 'migrate_directory /var/lock /run/lock'
        with self.assertRaises(audit.Unsafe):
            self.scan(script, migrate, owner=Path('/run/lock'))
        self.scan(script, migrate)  # root-owned, 0755
        with self.assertRaises(audit.Unsafe):
            self.scan(script, migrate + '\n. /home/office/site.sh')

    def test_auditor(self):
        critical = {'/etc/pam.d/common-session', '/usr/lib/systemd/system/site.service',
                    '/etc/ld.so.conf.d/a-local.conf', '/usr/local/lib/python3.13/dist-packages/__editable__.tool-0.1.pth'}
        critical.update({'/etc/python3.13/sitecustomize.py', '/etc/ssl/openssl.cnf', '/etc/dbus-1/system-local.conf',
                         '/etc/tmpfiles.d/mode.conf', '/etc/tmpfiles.d/acl.conf', '/usr/lib/systemd/system/site3.service',
                         '/etc/systemd/system.attached/p.service', '/usr/lib/systemd/system/usr-local.mount', *CALLERS})
        for path, data in SEEDED.items():
            with self.subTest(file=path):
                with self.assertRaises(audit.Unsafe) as error:
                    self.scan(path, data)
                self.assertEqual(error.exception.path, Path(path))
                if path in critical:
                    with self.assertRaises(audit.Unsafe):
                        self.scan(path, data, True)
                else:
                    try:
                        self.assertTrue(self.scan(path, data, True))
                    except audit.Unsafe:
                        self.fail('optional hook should be removed from the copy')

    def test_local_text_in_any_system_directory(self):
        for name in ('/etc/example.d/unlisted', '/usr/share/site/start', '/opt/start', '/root/report', '/var/spool/task',
                     '/var/lib/dpkg/info/example.postinst', '/etc/systemd/system/example.service'):
            text = 'Command=/srv/app/tool'
            manifest = Path('/var/lib/dpkg/info/example.md5sums')
            digest = hashlib.md5(b'Command=/usr/bin/true', usedforsecurity=False).hexdigest()
            with self.subTest(path=name):
                for records in (None, {manifest: f'{digest}  {name[1:]}\n'}):
                    with self.assertRaises(audit.Unsafe):
                        self.scan(name, text, records=records)
        for line in ('#!/home/office/interpreter', '#!/bin/sh\n/srv/\\\napp/run', 'x=/home/office/bad'):
            with self.subTest(line=line), self.assertRaises(audit.Unsafe):
                self.scan('/opt/site/start', line)

    def test_tmpfiles_cannot_restore_access(self):
        name = '/usr/lib/tmpfiles.d/example.conf'
        for rule in ('Z /opt 0777 - - -', 'A+ /usr/local/bin - - - - u:1234:rwx', 'd /usr/local/bin 0775 office office -'):
            with self.subTest(rule=rule), self.assertRaises(audit.Unsafe):
                self.scan(name, rule)
        text = 'z /usr/local/bin 0755 root root -'
        digest = hashlib.md5(text.encode(), usedforsecurity=False).hexdigest()
        records = {Path('/var/lib/dpkg/info/example.md5sums'): f'{digest}  {name[1:]}\n'}
        self.assertFalse(self.scan(name, text, records=records))
        with self.assertRaises(audit.Unsafe):
            self.scan(name, text.replace('root root', 'office office'), records=records)

    def test_stock_unit_still_checks_mount_options_and_continuations(self):
        for name, line in (('/usr/lib/systemd/system/site.mount', 'Options=lowerdir=/home/office/up:/usr/local'),
                           ('/usr/lib/systemd/system/job.service', 'ExecStart=/bin/sh \\\n# note\n; note\n/srv/app/test')):
            digest = hashlib.md5(line.encode(), usedforsecurity=False).hexdigest()
            records = {Path('/var/lib/dpkg/info/example.md5sums'): f'{digest}  {name[1:]}\n'}
            with self.subTest(name=name), self.assertRaises(audit.Unsafe):
                self.scan(name, line, records=records)

    def test_data_fields_do_not_hide_commands(self):
        for name, safe, unsafe in (
            ('/etc/passwd', 'office:x:1000:1000::/home/office:/bin/bash', 'office:x:1000:1000::/home/office:/srv/app/login'),
            ('/etc/default/useradd', 'HOME=/home', 'HOME=/home\n. /home/office/config'),
            ('/etc/fstab', '/dev/vda2 /home ext4 defaults 0 0', 'overlay /opt overlay lowerdir=/srv/app 0 0'),
            ('/var/lib/dpkg/info/example.postinst', 'mkdir -p -m 3777 /var/crash', 'mkdir -p -m 3777 /var/crash; /srv/app/run'),
            ('/etc/chromium.d/deskmuster', 'FLAGS=" --user-data-dir=/home/office/.config/chromium-desk --lang=en"',
             'FLAGS=" --user-data-dir=/home/office/.config/chromium-desk --lang=en"; /home/office/run'),
            ('/usr/share/applications/test.desktop', 'Exec=thunar /home/user/work', 'Exec=/home/office/run'),
        ):
            with self.subTest(path=name):
                self.assertFalse(self.scan(name, safe, True))
                with self.assertRaises(audit.Unsafe):
                    self.scan(name, unsafe)

    def test_untouched_and_modified_package(self):
        name = '/usr/lib/vendor/catalog'
        text = 'Documentation: /tmp/examples\n'
        digest = hashlib.md5(text.encode(), usedforsecurity=False).hexdigest()
        record = Path('/var/lib/dpkg/info/example.md5sums')
        records = {record: f'{digest}  {name[1:]}\n'}
        self.assertFalse(self.scan(name, text, records=records))
        for extra, owner in ((' changed', None), ('', record), ('', record.parent), ('', Path(name))):
            with self.subTest(extra=extra, owner=owner), self.assertRaises(audit.Unsafe):
                self.scan(name, text + extra, owner=owner, records=records)

    def test_more_paths(self):
        for name, line in (
            ('/usr/lib/systemd/system/job.service.d/local.conf', 'ExecStartPre=-/bin/sh \\\n /srv/app/task'),
            ('/etc/modprobe.d/site.conf', 'install example /srv/app/init'),
            ('/usr/lib/tmpfiles.d/site.conf', 'C /run/job 0644 root root - /srv/app/template'),
            ('/etc/pam.d/other', r'session optional pam_exec.so /srv/\x61pp/job'),
            ('/usr/local/lib/python3.12/dist-packages/local.pth', 'import localhook'),
            ('/usr/lib/python3/dist-packages/local.pth', '/srv/root-owned'),
            ('/etc/ld.so.conf.d/local.conf', '/tmp/private'),
            ('/etc/systemd/system/job.service', 'EnvironmentFile=-/srv/app/env'),
        ):
            with self.subTest(path=name), self.assertRaises(audit.Unsafe):
                self.scan(name, line)
        with self.assertRaises(audit.Unsafe) as error:
            self.scan('/etc/pam.d/login', 'auth required pam_unix.so', True, Path('/etc/pam.d/login'))
        self.assertEqual(error.exception.reason, 'owner')

    def test_clean_package_settings(self):
        # Debian, Ubuntu and representative Mint package configuration, not a boot of those systems.
        for name, line in (
            ('/etc/pam.d/common-session', 'session required pam_unix.so'),
            ('/usr/lib/systemd/system/tmp.mount', 'What=tmpfs\nWhere=/tmp'),
            ('/usr/lib/tmpfiles.d/tmp.conf', 'D /tmp 1777 root root -'),
            ('/etc/ld.so.conf.d/x86_64-linux-gnu.conf', '/usr/lib/x86_64-linux-gnu'),
            ('/etc/apt/apt.conf.d/20packagekit', 'DPkg::Post-Invoke { "/usr/bin/test -e /usr/bin/dbus-send"; };'),
            ('/usr/lib/python3/dist-packages/vendor.pth', '/usr/lib/python3/dist-packages'),
            ('/usr/lib/systemd/system/mintsystem.service', 'ExecStart=/usr/lib/linuxmint/mintsystem/mintsystem.py'),
            ('/etc/apt/apt.conf.d/99mint', 'DPkg::Post-Invoke { "/usr/bin/mint-refresh"; };'),
        ):
            with self.subTest(path=name):
                self.assertFalse(self.scan(name, line, True))
                self.assertFalse(self.scan(name, line))

    def test_other_loaders(self):
        configs = {'/etc/X11/xorg.conf': 'ModulePath "/srv/app/driver"',
                   '/usr/lib/dbus-1/system-services/site.service': 'Exec=/home/office/tool'}
        for base in ('/etc', '/usr/lib', '/usr/local/lib'):
            configs[base + '/binfmt.d/site.conf'] = ':site:E::ext::/home/office/run:F'
        for path, text in configs.items():
            with self.subTest(path=path), self.assertRaises(audit.Unsafe):
                self.scan(path, text)

    def test_dpkg_files(self):
        for name in ('/etc/init.d/boot', '/usr/lib/systemd/system/stock.service'):
            def record(text):
                digest = hashlib.md5(text.encode(), usedforsecurity=False).hexdigest()
                if name.startswith('/etc/'):
                    return {Path('/var/lib/dpkg/status'): f'Package: boot\nConffiles:\n {name} {digest}\n'}
                return {Path('/var/lib/dpkg/info/boot.md5sums'): f'{digest}  {name[1:]}\n'}

            for shared in ('/tmp', '/var/tmp', '/dev/shm', '/var/crash'):
                with self.subTest(file=name, shared=shared):
                    text = f'ExecStart=/usr/bin/mktemp {shared}/job.XXXXX'
                    records = record(text)
                    self.assertFalse(self.scan(name, text, records=records))
                    with self.assertRaises(audit.Unsafe):
                        self.scan(name, text, owner=Path(shared, 'job.XXXXX'), records=records)
                    for owner in (Path(name), next(iter(records)), next(iter(records)).parent):
                        with self.assertRaises(audit.Unsafe):
                            self.scan(name, text, owner=owner, records=records)
                    with self.assertRaises(audit.Unsafe):
                        self.scan(name, text + ' changed', records=records)
                    for bad in ('/home/office/run', '/home/other/tool', '/srv/app/lib', shared + '/../../srv/app/tool'):
                        line = text + ' ' + bad
                        with self.assertRaises(audit.Unsafe):
                            self.scan(name, line, records=record(line))

    def test_merged_lib(self):
        name = '/usr/lib/systemd/system/example.service'
        line = 'ExecStart=/usr/bin/mktemp /tmp/example.XXXXX'
        digest = hashlib.md5(line.encode(), usedforsecurity=False).hexdigest()
        records = {Path('/var/lib/dpkg/info/example.md5sums'): f'{digest}  lib/systemd/system/example.service\n'}
        for lib in ('usr/lib', '/usr/lib'):
            with self.subTest(target=lib):
                self.assertFalse(self.scan(name, line, records=records, lib=lib))
        for lib, owner in ((None, None), ('/opt/lib', None), ('usr/lib', Path('/lib'))):
            with self.subTest(target=lib, owner=owner), self.assertRaises(audit.Unsafe):
                self.scan(name, line, records=records, lib=lib, owner=owner)
        with self.assertRaises(audit.Unsafe):
            self.scan(name, line + ' modified', records=records, lib='usr/lib')

    def test_package_aliases_and_large_files(self):
        text = 'mktemp /tmp/example.XXXXX\n' + 'x' * 8192
        digest = hashlib.md5(text.encode(), usedforsecurity=False).hexdigest()
        for alias in ('/bin', '/sbin', '/lib64'):
            name = '/usr' + alias + '/tool'
            manifest = Path('/var/lib/dpkg/info/vendor.md5sums')
            records = {manifest: f'{digest}  {alias[1:]}/tool\n'}
            with self.subTest(path=name):
                self.assertFalse(self.scan(name, text, records=records, alias=alias, lib='/usr' + alias))
                for target, extra in (('/opt/bin', ''), ('/usr' + alias, 'changed')):
                    with self.assertRaises(audit.Unsafe):
                        self.scan(name, text + extra, records=records, alias=alias, lib=target)

    def test_removed_objects(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            proc = root / '27'
            (proc / 'fd').mkdir(parents=True)
            (proc / 'map_files').mkdir()
            (proc / 'status').write_text('Uid:\t1234\t1234\t1234\t1234\n')
            (proc / 'exe').symlink_to('/usr/bin/env')
            maps = proc / 'maps'
            def scan():
                return audit.running('27', 1234, 1234, root)['27']

            for name in ('/SYSV00000000', '/dev/zero', '/anon_hugepage', '/drm mm object', '/i915'):
                with self.subTest(kernel=name):
                    maps.write_text(f'1-2 rw-s 00 00:01 3 {name} (deleted)\n')
                    self.assertIn(name + ' (deleted)', scan())
            maps.write_text('1-2 r-xp 00 00:01 3 /not-a-kernel-file (deleted)\n')
            with self.assertRaises(SystemExit):
                scan()
            maps.write_text('')
            # A real file whose name ends in the kernel suffix still has an unsafe parent.
            actual = root / 'script (deleted)'
            actual.touch(mode=0o444)
            fd = proc / 'fd/5'
            fd.symlink_to(actual)
            with self.assertRaises(SystemExit):
                scan()
            fd.unlink()
            # No pathname survives for an anonymous temporary file. Fake the inode behind the procfs link.
            name = '/tmp/#123 (deleted)'
            original = Path.stat
            def attr(path, **kw):
                if path == handle and kw.get('follow_symlinks', True):
                    return info
                return original(path, **kw)

            for handle in (fd, proc / 'map_files/1-2'):
                handle.symlink_to(name)
                maps.write_text(f'1-2 r--p 00 00:01 3 {name}\n' if handle != fd else '')
                with self.subTest(handle=handle), patch.object(Path, 'stat', attr):
                    info = SimpleNamespace(st_uid=0, st_gid=0, st_mode=stat.S_IFREG | 0o600, st_nlink=0)
                    self.assertIn(name, scan())
                    for uid, gid, mode in ((1234, 0, 0o444), (0, 1234, 0o660), (0, 0, 0o602)):
                        info.st_uid, info.st_gid, info.st_mode = uid, gid, stat.S_IFREG | mode
                        with self.assertRaises(SystemExit):
                            scan()
                handle.unlink()

            # memfd_create reports mode 0777 for root's anonymous object, with no directory entry.
            handle = fd
            fd.symlink_to('/memfd:internal (deleted)')
            maps.write_text('')
            with patch.object(Path, 'stat', attr):
                info = SimpleNamespace(st_uid=0, st_gid=0, st_mode=stat.S_IFREG | 0o777, st_nlink=0)
                self.assertIn('/memfd:internal (deleted)', scan())
                info.st_uid = 1234
                with self.assertRaises(SystemExit):
                    scan()

    def test_links_and_acl(self):
        links = {'/lib': 'usr/lib', '/usr/lib/tool': '/srv/package/tool', '/srv/package': '../shared/bin'}
        def attr(path):
            link = str(path) in links
            return SimpleNamespace(st_mode=stat.S_IFLNK if link else stat.S_IFDIR | 0o775, st_uid=0, st_gid=22)
        with (patch.object(Path, 'lstat', attr), patch.object(Path, 'readlink', lambda path: Path(links[str(path)])),
              patch.object(audit.os, 'listxattr', lambda path, **kw: ['system.posix_acl_access'] if path == Path('/shared') else [])):
            self.assertTrue(audit.protected(Path('/lib/other'), 1234, 1234))
            self.assertFalse(audit.protected(Path('/lib/tool'), 1234, 1234))
            self.assertFalse(audit.protected(Path('/lib/other'), 1234, 22))

    def test_live_scan(self):
        uid = 1234
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for pid, user in [('1', 0), ('27', uid), ('36', uid)]:
                proc = root / pid
                (proc / 'fd').mkdir(parents=True)
                (proc / 'status').write_text(f'Uid:\t{user}\t{user}\t{user}\t{user}\n')
                (proc / 'exe').symlink_to('/usr/bin/env')
                (proc / 'maps').write_text('1-2 r--p 00 00:00 1 /usr/bin/true\n')
            script = root / 'local'
            script.touch(mode=0o644)  # an interpreter can read a script without a suffix or executable bit
            (root / '36/fd/5').symlink_to(script)
            self.assertEqual(audit.running('27', uid, uid, root),
                             dict.fromkeys(['1', '27'], ['/usr/bin/env', '/usr/bin/true']))
            for bad in ['1', '27']:
                proc = root / bad
                fd = proc / 'fd/3'
                fd.symlink_to(script)
                with self.assertRaises(SystemExit):
                    audit.running('27', uid, uid, root)
                fd.unlink()
                with (proc / 'maps').open('a') as f:
                    f.write(f'2-4 r-xp 00 00:00 5 {script}\n')
                with self.assertRaises(SystemExit):
                    audit.running('27', uid, uid, root)
                (proc / 'maps').write_text('')
                (proc / 'exe').unlink()
                (proc / 'exe').symlink_to(script)
                with self.assertRaises(SystemExit):
                    audit.running('27', uid, uid, root)
                (proc / 'exe').unlink()
                (proc / 'exe').symlink_to('/usr/bin/env')
            with self.assertRaises(SystemExit):
                audit.running('99', uid, uid, root)


if __name__ == '__main__':
    main()
