"""Does disk.py find what is different? Breaks copies of a finished disk in many ways, one at a time.   python3 -I disk_same.py <base.qcow2> <work folder>
The copies are sparse and are put right again after each case."""
import os, re, subprocess, sys
from pathlib import Path

here = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(here), str(here / "tests")]
from zh_samples import WORK_LINK
from disk import Ext4, compare, raw

old, disk = sys.argv[1], str(Path(sys.argv[2]) / 'broken.raw')
raw(old, disk)
before = dict(Ext4(old).files())
F, G = '/opt/noca-kit/guest/guard.py', '/opt/noca-kit/guest/kept.py'


def debugfs(*c, write=True):
    p = subprocess.run(['/usr/sbin/debugfs', *(['-w'] if write else []), '-f', '-', disk], input='\n'.join(c) + '\n', capture_output=True, text=True)
    assert not [x for x in p.stderr.splitlines() if x and not x.startswith('debugfs 1.')], p.stderr
    return p.stdout


bad = 0


def case(name, expect, *allowed):
    global bad
    right, seen = compare(before, dict(Ext4(disk).files()), list(allowed))
    ok = right == (expect is None) and (expect is None or set(expect) <= set(seen))
    bad += not ok
    print('ok ' if ok else 'BAD', name, {k: list(v) if isinstance(v, dict) else v for k, v in seen.items()}, flush=True)


case('nothing changed, nothing expected', None)
case('nothing changed, but a change was expected', [], F)
block = int(re.search(r'\d+', debugfs(f'blocks {G}', write=False).split('\n', 1)[1])[0])
fd = os.open(disk, os.O_RDWR)
byte = os.pread(fd, 1, block * 4096 + 100)
os.pwrite(fd, bytes([byte[0] ^ 1]), block * 4096 + 100)
case('one bit of another file, same size', [G], F)
case('the same, when that file may differ', None, G)
os.pwrite(fd, byte, block * 4096 + 100)
now = int(re.search(r'mtime: 0x([0-9a-f]+)', debugfs(f'stat {G}', write=False))[1], 16)
for name, field, value, back in (('rights', 'mode', '0100755', '0100644'), ('set-user-id', 'mode', '0104644', '0100644'), ('owner', 'uid', '1000', '0'), ('owner above 65535', 'uid', '65536', '0'),
                                 ('group', 'gid', '1000', '0'), ('time', 'mtime', '@1', f'@{now}'), ('immutable', 'flags', '0x80010', '0x80000')):
    debugfs(f'sif {G} {field} {value}')
    case(name, [G], G)
    debugfs(f'sif {G} {field} {back}')
case('all put right again', None)
debugfs('symlink /opt/x /etc/shadow', 'mkdir /opt/noca-kit/new')
case('a new link and a new directory', ['/opt/x', '/opt/noca-kit/new'])
debugfs('rm /opt/x', 'rmdir /opt/noca-kit/new')
debugfs(f'ea_set {G} user.a b')
case('an attribute', [G], G)
debugfs(f'ea_rm {G} user.a')
debugfs(f'ln {G} /opt/second', f'sif {G} links_count 2')
case('a second name', [G, '/opt/second'], G)
debugfs('unlink /opt/second', f'sif {G} links_count 1')
debugfs(f'rm {WORK_LINK}', f'symlink {WORK_LINK} /home/user/other')
case('a link that points elsewhere', [WORK_LINK])
debugfs(f'rm {G}')
case('a file is gone', [G])
os.unlink(disk)
sys.exit(bool(bad))
