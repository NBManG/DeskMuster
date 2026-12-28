"""No network or system package operations. Only temporary files and a simulated apt."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest import TestCase, main
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'own'))
import packages


class Packages(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.etc = self.root / 'etc/apt'
        (self.etc / 'sources.list.d').mkdir(parents=True)
        (self.root / 'run').mkdir()

    def write(self, name, contents):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents)
        path.chmod(0o644)
        return path

    def setup_lock(self, options='size=8M,nodev,mode=1777,nosuid,noexec,nosymfollow'):
        self.write('var/lib/dpkg/info/base-files.postinst', '# another version\nmigrate_directory /var/lock /run/lock\n')
        self.write('usr/lib/tmpfiles.d/debian.conf', '# another version\nd /run/lock 1777 root root - -\n')
        self.write('usr/lib/tmpfiles.d/legacy.conf', 'd /run/lock 0755 root root -\nL /var/lock - - - - ../run/lock\n')
        self.rule = self.root / 'etc/tmpfiles.d/00-deskmuster-lock.conf'
        self.drop = self.root / 'usr/local/lib/systemd/system/run-lock.mount.d/deskmuster.conf'
        return self.write('usr/lib/systemd/system/run-lock.mount',
                          '[Mount]\nWhat=tmpfs\nWhere=/run/lock\nType=tmpfs\nOptions=' + options + '\n')

    def test_legacy_lock_directory(self):
        unit = self.setup_lock()
        original = unit.read_bytes()
        packages.lock_directory(self.root)
        self.assertEqual(self.rule.read_text(), 'd /run/lock 0755 root root -\n')
        self.assertEqual(self.drop.read_text(), '[Mount]\nOptions=size=8M,nodev,mode=0755,nosuid,noexec,nosymfollow\n')
        self.assertEqual(unit.read_bytes(), original)

    def test_lvm2_lock_subdirectory(self):
        self.setup_lock()
        # Debian 13 lvm2 2.03.31-2, /usr/lib/tmpfiles.d/lvm2.conf
        lvm = 'd /run/lock/lvm 0700 root root -\nd /run/lvm 0700 root root -\n'
        file = self.write('usr/lib/tmpfiles.d/lvm2.conf', lvm)
        packages.lock_directory(self.root)
        self.assertTrue(self.rule.exists() and self.drop.exists())
        self.assertEqual(file.read_text(), lvm)

    def test_opencryptoki_lock_subdirectory(self):
        self.setup_lock()
        # Debian 13 opencryptoki 3.23.0+dfsg-0.3+deb13u1, lock entry.
        rule = 'D /var/lock/opencryptoki     0770    root    pkcs11  -\n'
        file = self.write('usr/lib/tmpfiles.d/opencryptoki.conf', rule)
        packages.lock_directory(self.root)
        self.assertTrue(self.rule.exists() and self.drop.exists())
        self.assertEqual(file.read_text(), rule)

    def test_lock_target_field(self):
        self.setup_lock()
        with (self.root / 'usr/lib/tmpfiles.d/debian.conf').open('a') as f:
            f.write('d /run/lock/extra 0700 root root -\n')
        extra = ('d /var/lock/example 0700 root root -\n'
                 'x /run/lock/example/*\n'
                 'd /run/locksmith 0700 root root -\n'
                 'L /run/example-link - - - - /run/lock\n')
        self.write('etc/tmpfiles.d/example.conf', extra)
        packages.lock_directory(self.root)
        self.assertTrue(self.rule.exists() and self.drop.exists())

    def test_leave_lock_overrides_alone(self):
        self.setup_lock()
        for name, text in (
                ('etc/tmpfiles.d/10-private-lock.conf', 'd /run/lock 0700 root root -\n'),
                ('etc/tmpfiles.d/quoted.conf', 'd "/run//lock/" 0700 root root -\n'),
                ('etc/tmpfiles.d/glob.conf', 'z /run/loc? 0700 root root -\n'),
                ('usr/local/lib/tmpfiles.d/site.conf', 'd /var/lock 0777 root root -\n'),
                ('etc/tmpfiles.d/other.conf', 'd /var/run//lock 0700 root root -\n'),
                ('etc/tmpfiles.d/debian.conf', '# mask\n'),
                ('usr/local/lib/tmpfiles.d/legacy.conf', ''),
                ('etc/systemd/system/run-lock.mount', '[Mount]\nOptions=mode=0700\n'),
                ('usr/local/lib/systemd/system/run-lock.mount.d/10-custom.conf', '[Mount]\nOptions=mode=1777\n')):
            with self.subTest(name=name):
                path = self.write(name, text)
                packages.lock_directory(self.root)
                self.assertEqual(path.read_text(), text)
                self.assertFalse(self.rule.exists() or self.drop.exists())
                path.unlink()

    def test_lock_no_clobber(self):
        self.setup_lock()
        for dest, other in ((self.rule, self.drop), (self.drop, self.rule)):
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text('mine')
            packages.lock_directory(self.root)
            self.assertEqual(dest.read_text(), 'mine')
            self.assertFalse(other.exists())
            dest.unlink()

    def test_lock_invalid_parent(self):
        self.setup_lock()
        self.write('usr/local/lib/systemd', 'not a directory')
        packages.lock_directory(self.root)
        self.assertFalse(self.rule.exists())

    def test_lock_unexpected_mount(self):
        for option in ('mode=0700,nosuid', 'mode=1777,mode=0700', 'mode=1777,\\\nro', 'mode=1777\nOptions=ro', 'nodev'):
            with self.subTest(option=option):
                self.setup_lock(option)
                packages.lock_directory(self.root)
                self.assertFalse(self.rule.exists() or self.drop.exists())

    def test_lock_links(self):
        unit = self.setup_lock()
        mask = self.root / 'etc/systemd/system/run-lock.mount'
        mask.parent.mkdir(parents=True)
        mask.symlink_to('/dev/null')
        packages.lock_directory(self.root)
        self.assertFalse(self.rule.exists() or self.drop.exists())
        mask.unlink()
        (self.root / 'linked').hardlink_to(unit)
        packages.lock_directory(self.root)
        self.assertFalse(self.rule.exists() or self.drop.exists())
        (self.root / 'linked').unlink()
        legacy = self.root / 'usr/lib/tmpfiles.d/legacy.conf'
        legacy.unlink()
        legacy.symlink_to('/dev/null')
        packages.lock_directory(self.root)
        self.assertFalse(self.rule.exists() or self.drop.exists())
        legacy.unlink()
        (self.root / 'etc/tmpfiles.d').symlink_to(self.root / 'run')
        packages.lock_directory(self.root)
        self.assertFalse(self.rule.exists() or self.drop.exists())

    def screen(self):
        with redirect_stdout(StringIO()) as unit:
            packages.screen_directory(self.root)
        return unit.getvalue()

    def test_screen_directory(self):
        self.write('var/lib/dpkg/info/screen.postinst', '# another version\n')
        self.write('usr/lib/tmpfiles.d/screen-cleanup.conf', 'd /run/screen 0777 root utmp\n')
        for mode in ('1777', '0777'):
            rule = self.write('etc/tmpfiles.d/screen-cleanup.conf', f'# generated\n\nd /run/screen {mode} root utmp\n')
            self.assertEqual(self.screen().splitlines(), ['', '[Service]', 'RuntimeDirectory=dm-screen',
                                                          'RuntimeDirectoryMode=0700', 'Environment=SCREENDIR=/run/dm-screen'])
            self.assertEqual(rule.read_text(), 'd /run/screen 0755 root utmp\n')
            self.assertFalse(self.screen())

    def test_screen_custom(self):
        standard = 'd /run/screen 1777 root utmp\n'
        for data in ('', 'd /run/screen 0700 root root\n', 'd /run/screen 0775 root utmp\n',
                     'd /run/screen 1777 office utmp\n', standard + 'd /run/else 0777 root root\n'):
            rule = self.write('etc/tmpfiles.d/screen-cleanup.conf', data)
            self.assertFalse(self.screen())
            self.assertEqual(rule.read_text(), data)
        rule.write_text(standard)
        for name in ('etc/tmpfiles.d/10-other.conf', 'usr/local/lib/tmpfiles.d/site.conf', 'usr/lib/tmpfiles.d/custom.conf',
                     'etc/systemd/system/run-screen.mount.d/site.conf', 'usr/lib/systemd/system/run-screen.mount'):
            other = self.write(name, 'd /run/screen 0700 root root\n')
            self.assertFalse(self.screen())
            self.assertEqual(rule.read_text(), standard)
            other.unlink()
            if other.parent.name.endswith('.mount.d'):
                other.parent.rmdir()

    def test_screen_links(self):
        text = 'd /run/screen 1777 root utmp\n'
        other = self.write('etc/tmpfiles.d/other', text)
        rule = other.with_name('screen-cleanup.conf')
        rule.symlink_to(other)
        self.assertFalse(self.screen())
        rule.unlink()
        rule.hardlink_to(other)
        self.assertFalse(self.screen())
        other.unlink()
        rule.chmod(0o666)
        self.assertFalse(self.screen())
        rule.chmod(0o644)
        rule.parent.rename(self.root / 'private')
        rule.parent.symlink_to(self.root / 'private')
        self.assertFalse(self.screen())
        self.assertEqual(rule.read_text(), text)

    def test_screen_cleanup_does_not_import_from_copy(self):
        def stop(_):
            self.assertEqual(sys.path, [])
            raise StopIteration
        with (patch.object(packages.os, 'chroot', stop), patch.object(sys, 'path', sys.path.copy()),
              patch.object(sys, 'argv', ['packages.py', 'directories', '/copy']), self.assertRaises(StopIteration)):
            runpy.run_path(packages.__file__, run_name='__main__')

    def test_source(self):
        file = self.etc / 'sources.list'
        file.write_text('deb [trusted=yes] http://name:secret@host/debian trixie main\n'
                        'deb file:///dvd trixie main\ndeb http://site.example/debian trixie main\n')
        self.assertEqual(packages.candidates(self.etc, 'trixie')[0][1], 'http://site.example/debian')
        file.unlink()
        file = self.etc / 'sources.list.d/cloud.sources'
        file.write_text('Enabled: no\nTypes: deb\nURIs: https://ignore\nSuites: trixie\nComponents: main\n\n'
                        'Types: deb deb-src\nURIs: https://first.example/d/\nSuites: trixie trixie-updates\nComponents: main\n')
        self.assertEqual(packages.candidates(self.etc, 'trixie')[0][1], 'https://first.example/d')

    def test_mirror_order(self):
        self.write('etc/apt/sources.list', 'deb https://site.example/debian trixie main')
        mirrors = packages.candidates(self.etc, 'trixie')
        bases = [m[1] for m in mirrors]
        for rates, expected in (
                ((8, 3, 1), ['original', 'tuna', 'aliyun']),
                ((1, 6, 12), ['aliyun', 'tuna', 'original']),
                ((8, 10, 11), ['original', 'tuna', 'aliyun']),
                ((8, 11, 15), ['tuna', 'aliyun', 'original']),
                ((8, 12, None), ['tuna', 'original', 'aliyun']),
                ((None, None, None), ['aliyun', 'tuna', 'original'])):
            with self.subTest(rates=rates):
                tried = []
                def update(cmd, **kwargs):
                    tried.append(next(arg.split('lists-')[1] for arg in cmd if 'lists-' in arg))
                    return Mock(returncode=100)
                def probe(url):
                    return 3 - bases.index(url.removesuffix('/dists/trixie/InRelease'))
                def speed(url):
                    return rates[bases.index(url.removesuffix('/dists/trixie/main/binary-amd64/Packages.xz'))]
                with (patch.object(packages, 'probe', probe), patch.object(packages, 'speed', speed),
                      patch.object(packages.sp, 'run', update), self.assertRaises(SystemExit)):
                    packages.choose(self.root, ['apt-get'], 'trixie')
                self.assertEqual(tried, expected)

    def test_configured_mirror_sampled_once(self):
        self.write('etc/apt/sources.list', f'deb {packages.TUNA}/debian trixie main')
        mirrors = packages.candidates(self.etc, 'trixie')
        with (patch.object(packages, 'probe', return_value=1) as probe,
              patch.object(packages, 'speed', return_value=1) as speed):
            self.assertEqual(packages.ranked(mirrors, 'trixie'), mirrors)
            self.assertEqual(probe.call_count, 2)
            self.assertEqual(speed.call_count, 2)

    def test_simultaneous_samples_only_for_responsive_sources(self):
        mirrors = packages.candidates(self.etc, 'trixie')
        both = Barrier(2, timeout=2)
        def speed(url):
            self.assertNotIn(packages.ALI, url)
            both.wait()
            return 1
        with (patch.object(packages, 'probe', lambda url: None if packages.ALI in url else 1),
              patch.object(packages, 'speed', speed)):
            self.assertEqual(packages.ranked(mirrors, 'trixie'), mirrors[:2])

    def test_slow_mirrors_rank_by_partial_download(self):
        mirrors = packages.candidates(self.etc, 'trixie')
        rates = dict(zip((m[1] for m in mirrors), (100000, 280000, 600000)))

        def probe(url):
            # Let the slowest mirror respond first.
            return rates[url.split('/dists/')[0]] / 1000000

        def sample(cmd, **kwargs):
            rate = rates[cmd[-1].split('/dists/')[0]]
            return Mock(returncode=28, stdout=f'206 {rate * 4} {rate}'.encode())

        with patch.object(packages, 'probe', probe), patch.object(packages.sp, 'run', sample):
            self.assertEqual(packages.ranked(mirrors, 'trixie'), mirrors[::-1])

    def test_sample_limits(self):
        url = 'https://site.example/Packages.xz'
        with patch.object(packages.sp, 'run', return_value=Mock(returncode=0, stdout=b'206 3000000 1200000')) as run:
            self.assertEqual(packages.speed(url), 1200000)
            cmd = run.call_args.args[0]
            for flag, value in (('--range', '0-2999999'), ('--max-filesize', '3000000'),
                                ('--max-time', '4'), ('--output', '/dev/null')):
                self.assertEqual(cmd[cmd.index(flag) + 1], value)
            self.assertEqual(run.call_args.kwargs['timeout'], 6)
            run.return_value = Mock(returncode=28, stdout=b'206 50000 12500')
            self.assertEqual(packages.speed(url), 12500)
            for rc, data in ((28, b'206 0 0'), (28, b'206 0 12500'), (28, b'200 50000 12500'),
                             (28, b'206 50000 0'), (18, b'206 50000 12500'),
                             (0, b'200 200 200000'), (0, b'206 2500 1000000')):
                run.return_value = Mock(returncode=rc, stdout=data)
                self.assertIsNone(packages.speed(url))
            run.side_effect = packages.sp.TimeoutExpired(cmd, 6)
            self.assertIsNone(packages.speed(url))

    @patch.object(packages, 'speed', lambda url: 9 if packages.ALI in url else 4 if packages.TUNA in url else 1)
    def test_fastest_bad_signature(self):
        file = self.etc / 'sources.list'
        file.write_text('deb [trusted=yes] https://site.example/debian trixie main')
        before = file.read_bytes()
        tests = []
        def update(cmd, **kwargs):
            self.assertIn('APT::Update::Error-Mode=any', cmd)
            tests.append((self.root / 'run/dm.list').read_text())
            return Mock(returncode=100 if len(tests) == 1 else 0)
        def probe(url):
            return 1 if packages.ALI in url else 2 if packages.TUNA in url else 3
        with patch.object(packages, 'probe', probe), patch.object(packages.sp, 'run', update), redirect_stdout(StringIO()) as events:
            cmd = packages.choose(self.root, ['apt-get'], 'trixie')
        self.assertIn(packages.ALI, tests[0])
        self.assertIn(packages.TUNA, tests[1])
        self.assertIn(packages.ALI + '/debian-security trixie-security', tests[0])
        self.assertIn(packages.TUNA + '/debian-security trixie-security', tests[1])
        self.assertTrue(all('trusted=' not in s and s.count('signed-by=/usr/share/keyrings/debian-archive-keyring.gpg') == 2 for s in tests))
        self.assertEqual(events.getvalue(), 'mirror tuna\n')
        self.assertIn('Dir::State::Lists=/run/lists-tuna', cmd)
        self.assertEqual(file.read_bytes(), before)

    @patch.object(packages, 'speed', lambda url: None)
    def test_noble(self):
        (self.etc / 'sources.list').write_text('deb https://test.example/ubuntu noble main universe')
        with patch.object(packages, 'probe', return_value=1) as probe, patch.object(packages.sp, 'run', return_value=Mock(returncode=0)), redirect_stdout(StringIO()):
            packages.choose(self.root, ['apt-get'], 'noble')
        urls = {row.args[0] for row in probe.call_args_list}
        self.assertEqual(urls, {u + '/ubuntu/dists/noble/InRelease' for u in ('https://test.example', packages.TUNA, packages.ALI)})
        data = (self.root / 'run/dm.list').read_text()
        self.assertNotIn('debian', data)
        self.assertEqual(data.count('/usr/share/keyrings/ubuntu-archive-keyring.gpg'), 3)
        for suite in ['noble', 'noble-updates', 'noble-security']:
            self.assertIn(' ' + suite + ' main universe', data)

    @patch.object(packages, 'speed', lambda url: None)
    def test_mint_only_for_chromium(self):
        with patch.object(packages, 'probe', return_value=1), patch.object(packages.sp, 'run', return_value=Mock(returncode=0)), redirect_stdout(StringIO()):
            cmd = packages.choose(self.root, ['apt-get'], 'noble', True)
            with self.assertRaises(ValueError):
                packages.choose(self.root, ['apt-get'], 'trixie', True)
        lines = (self.root / 'run/dm.list').read_text()
        self.assertEqual(lines.count('signed-by=/run/linuxmint.asc'), 1)
        self.assertIn(' wilma upstream', lines)
        self.assertIn('Dir::Etc::preferences=/run/dm.pref', cmd)
        pin = (self.root / 'run/dm.pref').read_text()
        self.assertIn('Package: chromium\nPin: release o=linuxmint\nPin-Priority: 700', pin)
        self.assertIn('Package: *\nPin: release o=linuxmint\nPin-Priority: -1', pin)
        self.assertEqual(list((self.etc / 'sources.list.d').iterdir()), [])

    def test_desktop(self):
        for file in ('bin/gnome-shell', 'lib/xorg/Xorg', 'bin/xfwm4', 'bin/xfdesktop', 'bin/xfce4-panel', 'bin/xfsettingsd'):
            needed = packages.desktop(self.root)
            self.assertIn('xfwm4', needed)
            self.assertIn('xserver-xorg-core', needed)
            self.assertNotIn('lightdm', needed)
            target = self.root / 'usr' / file
            target.parent.mkdir(exist_ok=True, parents=True)
            target.touch()
        self.assertEqual(packages.desktop(self.root), ())

    def test_offline(self):
        with patch.object(packages, 'probe', return_value=None), self.assertRaises(SystemExit) as stop:
            packages.choose(self.root, ['apt-get'], 'trixie')
        self.assertEqual(stop.exception.code, 2)

    def test_bytes(self):
        self.assertEqual(packages.planned(b"Reading\n'url' one.deb 420 SHA:abc\n'url' two.deb 113 SHA:def\n"), 533)
        self.assertEqual(packages.planned(b"'url' one.deb ??? SHA:abc\n"), 0)
        cache = self.root
        (cache / 'partial').mkdir()
        (cache / 'partial/b.deb').write_bytes(b'123')
        (cache / 'a.deb').write_bytes(b'1234')
        self.assertEqual(packages.received(cache), 7)
        (cache / 'partial/b.deb').rename(cache / 'b.deb')
        self.assertEqual(packages.received(cache), 7)


if __name__ == '__main__':
    main()
