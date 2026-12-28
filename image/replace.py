"""A new version of the image pair in which some files of an earlier version have other content, and nothing else is different.
  python3 -I replace.py <folder with the old pair> <old version> <new version> <where the files come from> <folder to put it in> <work folder> <path in the system> <SHA-256 it has now> <new file> [the same three again ...]
For a file that is new, the SHA-256 is "new"; a folder it needs is made too. Both belong to root, and get the time of the folder they are in.
No root, nothing is mounted: debugfs replaces the files in the finished disk. Rights, owner and times stay those of the old files.
One disk after the other. The work folder needs about 12 GB for a while, and the file caches are let go afterwards."""
import hashlib, json, os, shutil, struct, subprocess, sys, time
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here))
from disk import Ext4, raw

if len(sys.argv) < 10 or len(sys.argv) % 3 != 1:
    sys.exit(__doc__)
pair, old, new, origin, to, work = sys.argv[1:7]
pair, to, work = Path(pair), Path(to), Path(work) / f'replace-{new}'
assert all(p.startswith('/') and not set(p) & set(' "') for p in sys.argv[7::3])
files = {path: (was, Path(source).read_bytes()) for path, was, source in zip(*[iter(sys.argv[7:])] * 3)}
begun = time.monotonic()


def say(text):
    print(f'{time.monotonic() - begun:5.0f} s  {text}', flush=True)


def sha(p):
    with open(p, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def drop(p):
    """Written out and no longer in memory."""
    with open(p, 'rb') as f:
        os.fsync(f.fileno())
        os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)


def copy(a, b):
    with open(a, 'rb') as f, open(b, 'xb') as o:
        shutil.copyfileobj(f, o, 256 << 10)       # Windows drives: a large piece can fail for lack of memory in one piece


def debugfs(disk, *commands):
    p = subprocess.run(['/usr/sbin/debugfs', '-w', '-f', '-', disk], input='\n'.join(commands) + '\n', capture_output=True, text=True)
    left = [x for x in p.stderr.splitlines() if x and not x.startswith('debugfs 1.')]
    if p.returncode or left:
        raise SystemExit(f'debugfs: {p.returncode} {left}')


def find(fs, name):
    """The number of the inode."""
    n = 2
    for part in name.strip('/').split('/'):
        data, at = b''.join(fs.content(fs.inode(n))), 0
        while at < len(data):
            child, length, size, _ = struct.unpack_from('<IHBB', data, at)
            if child and data[at + 8:at + 8 + size] == part.encode():
                n = child
                break
            at += length
        else:
            raise KeyError(f'not in the system: {name}')
    return n


def blocks(fs, inode):
    return {where + k for _, n, where in fs.extents(inode[40:100]) if where is not None for k in range(n)}


def there(fs, name):
    try:
        return find(fs, name)
    except KeyError:
        return None


def folder_of(path):
    return path.rpartition('/')[0] or '/'


def new_folders(fs):
    """The folders that the new files need."""
    out = []
    for path, (was, _) in files.items():
        while was == 'new' and not there(fs, path := folder_of(path)):
            out.append(path)
    return sorted(set(out))


def right(fs):
    """The old files are the expected ones, and Python has not kept a compiled copy of them."""
    for path, (was, _) in files.items():
        if was == 'new':
            if there(fs, path):
                raise SystemExit(f'{path} exists')
            continue
        now = hashlib.sha256(b''.join(fs.content(fs.inode(find(fs, path))))).hexdigest()
        if now != was:
            raise SystemExit(f'{path} is {now}, expected {was}')
        folder, _, name = path.rpartition('/')
        for place in (folder, f'{folder}/__pycache__'):
            try:
                data = b''.join(fs.content(fs.inode(find(fs, place))))
            except KeyError:
                continue
            if name.removesuffix('.py').encode() + b'.cpython-' in data or name.encode() + b'c' in data:
                raise SystemExit(f'a compiled copy of {path} is in {place}')


def swap(disk, path, source):
    fs = Ext4(disk)
    was = fs.inode(find(fs, path))
    half, word = (lambda at: struct.unpack_from('<H', was, at)[0]), (lambda at: struct.unpack_from('<I', was, at)[0])
    mode, links = half(0), half(26)
    if mode >> 12 != 8 or links != 1 or fs.attributes(was):
        raise SystemExit(f'{path} is no plain file with one name and without attributes')
    (work / 'file').write_bytes(source)
    keep = dict(mode=f'0{mode:o}', uid=half(2) | half(120) << 16, gid=half(24) | half(122) << 16,
                atime=f'@{word(8)}', ctime=f'@{word(12)}', mtime=f'@{word(16)}', crtime=f'@{word(144)}', ctime_extra=word(132), mtime_extra=word(136), atime_extra=word(140), crtime_extra=word(148))
    debugfs(disk, f'rm {path}', f'write {work / "file"} {path}', *(f'sif {path} {k} {v}' for k, v in keep.items()))
    fs = Ext4(disk)
    now = fs.inode(find(fs, path))
    if b''.join(fs.content(now)) != source:
        raise SystemExit('the new content is not in the disk')
    for a, b in ((0, 4), (8, 20), (24, 28), (120, 124), (132, 152)):          # rights, owner, times, links
        if was[a:b] != now[a:b]:
            raise SystemExit(f'inode bytes {a} to {b}: {was[a:b].hex()} before, {now[a:b].hex()} after')
    with open(disk, 'r+b') as f:                                              # nothing of the old file stays in free space
        for n in blocks(Ext4(disk), was) - blocks(fs, now):
            f.seek(n * fs.block)
            f.write(bytes(fs.block))


def add(disk, path, source=None):
    """A new file, or a new folder when there is no content."""
    up = Ext4(disk)
    up = up.inode(find(up, folder_of(path)))
    word = lambda at: struct.unpack_from('<I', up, at)[0]
    if source is None:
        debugfs(disk, f'mkdir {path}')
    else:
        (work / 'file').write_bytes(source)
        debugfs(disk, f'write {work / "file"} {path}')
    keep = dict(mode='040755' if source is None else '0100644', uid=0, gid=0, **{k: f'@{word(16)}' for k in ('atime', 'ctime', 'mtime', 'crtime')},
                **{k: word(136) for k in ('ctime_extra', 'mtime_extra', 'atime_extra', 'crtime_extra')})
    debugfs(disk, *(f'sif {path} {k} {v}' for k, v in keep.items()))
    fs = Ext4(disk)
    now = dict(fs.files())[path]
    want = dict(kind='dir', mode='0755') if source is None else dict(kind='file', mode='0644', sha256=hashlib.sha256(source).hexdigest())
    if {k: now[k] for k in (*want, 'uid', 'gid', 'mtime', 'attributes')} != dict(want, uid=0, gid=0, mtime=word(16), attributes=[]):
        raise SystemExit(f'{path} is {now}')


def room():
    """Turning a disk around fills the file cache, and the memory of Windows with it. Waits until there is enough."""
    for _ in range(60):
        here_free = int(next(x for x in open('/proc/meminfo') if x.startswith('MemAvailable')).split()[1]) / 1e6
        windows = int(subprocess.run(['powershell.exe', '-NoProfile', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory'], capture_output=True, text=True).stdout) / 1e6
        if here_free >= 4 and windows >= 3:
            return
        say(f'waiting for memory: {here_free:.1f} GB here, {windows:.1f} GB on Windows')
        for f in work.iterdir():
            drop(f)
        time.sleep(10)
    raise SystemExit('too little free memory for ten minutes')


if (to / new).exists() or (to / f'{new}-test').exists():
    raise SystemExit('this version exists')                                   # machines keep the image they were made from
difference = (pair / old / 'pair-difference.json').read_text()
if any(path in difference for path in files):
    raise SystemExit('one of the files is not the same in both editions')
for edition in ('', '-test'):
    right(Ext4(pair / f'{old}{edition}' / 'base.qcow2'))
work.mkdir(parents=True)
try:
    editions, compared = {}, {}
    for edition in ('', '-test'):
        room()
        source_folder, target = pair / f'{old}{edition}', to / f'{new}{edition}'
        image = json.loads((source_folder / 'image.json').read_text())
        for name in image['sha256']:
            copy(source_folder / name, work / f'old-{name}')
            if sha(work / f'old-{name}') != image['sha256'][name]:
                raise SystemExit(f'{source_folder / name} is damaged')
        say(f'{old}{edition}: read, the hashes are right')
        disk = str(work / 'disk.raw')
        raw(work / 'old-base.qcow2', disk)
        folders = new_folders(Ext4(disk))
        for path in folders:
            add(disk, path)
        for path, (was, source) in files.items():
            add(disk, path, source) if was == 'new' else swap(disk, path, source)
        subprocess.run(['/usr/sbin/e2fsck', '-fn', disk], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        say('replaced, e2fsck finds nothing')
        room()
        subprocess.run([sys.executable, '-I', here / 'qcow2.py', disk, work / 'base.qcow2'], check=True, stdout=subprocess.DEVNULL)
        drop(disk)
        os.unlink(disk)
        room()
        p = subprocess.run([sys.executable, '-I', here / 'disk.py', 'same', work / 'old-base.qcow2', work / 'base.qcow2', *('+' + p for p in folders), *('+' * (was == 'new') + p for p, (was, _) in files.items())], capture_output=True, text=True)
        if p.returncode:
            raise SystemExit(f'not exactly these files are different:\n{p.stdout[:3000]}{p.stderr}')
        compared[f'{new}{edition}'] = json.loads(p.stdout)
        say('compared file by file: exactly these files are different')
        image.update(version=f'{new}{edition}')
        image['sha256']['base.qcow2'] = sha(work / 'base.qcow2')
        editions[f'{new}{edition}'] = image['sha256']
        room()
        target.mkdir()
        for name in image['sha256']:
            copy(work / ('base.qcow2' if name == 'base.qcow2' else f'old-{name}'), target / name)
            if sha(target / name) != image['sha256'][name]:
                raise SystemExit(f'{target / name} was not written well')
        (target / 'image.json').write_text(json.dumps(image, indent=1) + '\n')
        for f in work.iterdir():
            drop(f)
            f.unlink()
        for f in target.iterdir():
            drop(f)
        say(f'{target} is done')
    git = lambda *a: subprocess.run(['git', '-C', here, *a], check=True, capture_output=True, text=True).stdout.strip()
    record = json.dumps(dict(v=1, what=f'both editions of {old} with files replaced by image/replace.py; nothing was built again',
                             source=origin, replaced={path: [was, hashlib.sha256(source).hexdigest()] for path, (was, source) in files.items()}, commit=git('rev-parse', 'HEAD'),
                             uncommitted=len(git('status', '--porcelain').splitlines()), before=json.loads((pair / old / 'pair.json').read_text()), editions=editions), indent=1) + '\n'
    for name in editions:
        (to / name / 'pair.json').write_text(record)
        (to / name / 'pair-difference.json').write_text(difference)
        (to / name / 'replaced.json').write_text(json.dumps(compared, ensure_ascii=False, indent=1) + '\n')
    say('done')
finally:
    shutil.rmtree(work, ignore_errors=True)
