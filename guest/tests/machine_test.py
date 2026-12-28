"""The AI must not choose an account or executable. Synthetic config only, no system changes."""
from pathlib import Path
import os
import runpy
import stat
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import boot_vm
import dm_machine as dm
import guard


class Machine(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.etc = Path(tmp.name)
        self.file = self.etc / 'deskmuster/desktop'
        self.file.parent.mkdir()
        self.file.write_text('office\n' + dm.CHROME + '\n')
        self.enterContext(patch.object(dm, 'FILE', self.file))

    def read(self, bad=None, uid=0, mode=0):
        def attr(path):
            st = path.stat(follow_symlinks=False)
            return SimpleNamespace(st_mode=st.st_mode | (mode if path == bad else 0), st_uid=uid if path == bad else 0,
                                   st_nlink=st.st_nlink)
        with patch.object(Path, 'lstat', attr), patch.object(os, 'fstat', lambda fd: attr(self.file)):
            return dm.load()

    def test_product_and_import(self):
        with patch.dict(os.environ, DM_USER='root', HOME='/tmp/fake', BROWSER='/tmp/fake'):
            self.assertEqual(self.read(), ('office', dm.CHROME))
            self.file.unlink()
            self.assertEqual(self.read(), ('user', '/usr/bin/chromium'))

    def test_imported_window(self):
        guest = Path(__file__).resolve().parents[1]
        with patch.object(dm, 'IMPORTED', True), patch.dict(os.environ, HOME=str(self.etc)):
            opening = runpy.run_path(str(guest / 'opening.py'))
        folder = self.etc / 'work'
        folder.mkdir()
        (folder / 'a.pdf').touch()
        for name in ('browser', 'https://a.example/', 'a.pdf'):
            self.assertEqual(opening['meant'](name)[0][0], str(guest / 'open-chromium'))

    def test_wait_for_root(self):
        marker = Mock()
        info = SimpleNamespace(st_mode=stat.S_IFREG | 0o644, st_uid=0)
        marker.lstat.return_value = info
        with (patch.object(boot_vm, 'Path', return_value=marker), patch.object(boot_vm.socket, 'socket') as channel,
              patch('time.sleep') as wait):
            marker.read_text.side_effect = [FileNotFoundError(), '0', str(os.getpid())]
            boot_vm.confirm('@test')
            channel.return_value.__enter__.return_value.sendto.assert_called_once_with(b'READY=1', '\0test')
            self.assertEqual(wait.call_count, 2)
            marker.read_text.side_effect = None
            marker.read_text.return_value = '0'
            with self.assertRaises(SystemExit):
                boot_vm.confirm('/run/example')
            info.st_uid = 1000
            marker.read_text.return_value = str(os.getpid())
            with self.assertRaises(ValueError):
                boot_vm.confirm('/run/example')

    def test_owner_and_write_bits(self):
        for bad in [self.file, self.file.parent, self.etc]:
            for uid, mode in [(1000, 0), (0, 0o020), (0, 0o002)]:
                with self.subTest(path=bad, uid=uid, mode=mode), self.assertRaises(ValueError):
                    self.read(bad, uid, mode)

    def test_links_and_content(self):
        for content in ['root\n' + dm.CHROME, 'office\n/tmp/browser', '../user\n' + dm.CHROME,
                        'office\n' + dm.CHROME + '\nextra', 'office\n' + dm.CHROME + '; echo command']:
            self.file.write_text(content)
            with self.assertRaises(ValueError):
                self.read()
        self.file.unlink()
        self.file.symlink_to(self.etc / 'absent')
        with self.assertRaises((ValueError, OSError)):
            self.read()
        self.file.unlink()
        self.file.parent.rmdir()
        self.file.parent.symlink_to(self.etc / 'absent')
        with self.assertRaises((ValueError, OSError)):
            self.read()

    def test_probe(self):
        helper = Mock()
        path = Path(__file__).resolve().parents[1] / 'own/probe.py'
        with patch.dict(sys.modules, helper=helper), patch.object(sys, 'path', sys.path.copy()):
            runpy.run_path(str(path))
        verify = helper.main.call_args.kwargs['verify']
        with self.assertRaisesRegex(RuntimeError, 'account'):
            verify({})
        account = SimpleNamespace(pw_name='office', pw_dir='/home/office')
        with (patch.object(dm, 'IMPORTED', True), patch.object(dm, 'USER', 'office'),
              patch.object(dm, 'WORK', Path('/home/office/work')), patch('pwd.getpwuid', return_value=account),
              patch('os.getuid', return_value=1000), patch('os.getgroups', return_value=[1000]),
              patch('os.getgid', return_value=1000), patch('os.access', return_value=False),
              patch.object(Path, 'exists', return_value=True),
              patch.object(Path, 'read_text', return_value='NoNewPrivs:\t1'),
              patch('socket.socket') as sock):
            sock.return_value.__enter__.return_value.bind.side_effect = OSError()
            self.assertEqual(verify({}), {'verified': True})
            account.pw_name = 'other'
            with self.assertRaisesRegex(RuntimeError, 'account'):
                verify({})

    def test_work_files(self):
        with patch.object(dm, 'USER', 'office'), patch.object(dm, 'WORK', Path('/home/office/work')):
            g = guard.Guard(['quote.txt'])
            self.assertEqual(g.kept.folder, dm.WORK)
            for path in ('/home/office/work/quote.txt', '/home/office/work', '/home/office'):
                self.assertTrue(g.judge_shell('rm -rf ' + path), path)
            self.assertFalse(g.judge_shell('rm /home/office/work/scratch.txt'))


if __name__ == '__main__':
    main()
