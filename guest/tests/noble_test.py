"""No network, chroot or browsers. Use only temporary copies of the product scripts."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from unittest.mock import Mock, patch

GUEST = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(GUEST / 'own'), str(GUEST / 'build'), str(GUEST)]
import browser
import dual


class Noble(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_recognize_before_desktop_or_copy(self):
        script = (GUEST / 'own/install.sh').read_text()
        report = script[script.index('say()'):script.index('stage=root')]
        identify = script[script.index('field()'):script.index('[ -f "$old/usr/bin/apt-get" ]')]
        release = self.root / 'usr/lib/os-release'
        release.parent.mkdir(parents=True)
        for distro, version, outcome in (('ubuntu', '24.04', 'fail compat'), ('debian', '13', 'trixie'),
                                         ('ubuntu', '22.04', 'fail system')):
            with self.subTest(distro=distro, version=version):
                release.write_text(f'ID={distro}\nVERSION_ID="{version}"\n')
                result = subprocess.run(['bash', '-eu', '-c', 'old=$PWD\nexec 3>&1\n' + report + identify + 'echo "$suite"'],
                                        cwd=self.root, text=True, capture_output=True)
                self.assertEqual(result.stdout.splitlines(), [f'system {distro} {version}', outcome])
                self.assertEqual(result.returncode, int(outcome.startswith('fail')))

    def test_dual(self):
        old, new = self.root / 'opt', self.root / 'tmp'
        for folder, version in ((old, '313'), (new, '312')):
            (folder / 'example-1.dist-info').mkdir(parents=True)
            (folder / 'example.py').write_text('common')
            (folder / f'example.cpython-{version}-x86_64-linux-gnu.so').write_text(version)
        dual.merge(old, new)
        self.assertEqual([p.read_text() for p in sorted(old.glob('*.so'))], ['312', '313'])
        (new / 'example.py').write_text('different')
        with self.assertRaisesRegex(ValueError, 'different shared file'):
            dual.merge(old, new)
        (new / 'more-1.dist-info').mkdir()
        with self.assertRaisesRegex(ValueError, 'different packages'):
            dual.merge(old, new)

    def test_desktop(self):
        flags = self.root / 'etc/chromium.d/deskmuster'
        flags.parent.mkdir(parents=True)
        original = (GUEST / 'chromium-flags').read_text()
        safe = original.replace(' --no-sandbox', '')
        flags.write_text(safe)
        browser.flags(self.root)
        for bad in [original, safe.replace('/home/user', '/home/other'), safe.replace('127.0.0.1', '0.0.0.0')]:
            flags.write_text(bad)
            with self.assertRaisesRegex(ValueError, 'unsafe browser'):
                browser.flags(self.root)

    def test_browser(self):
        with patch.object(browser.sp, 'run', return_value=Mock(stdout=b'<p>ready</p>')) as run:
            browser.check(browser.CHROMIUM)
            self.assertNotIn('--no-sandbox', run.call_args.args[0])
            self.assertTrue(run.call_args.kwargs['check'])
            run.return_value = Mock(stdout=b'')
            with self.assertRaises(RuntimeError):
                browser.check(browser.CHROMIUM)


if __name__ == '__main__':
    main()
