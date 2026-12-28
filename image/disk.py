"""Looks into a finished system disk (qcow2 from qcow2.py, or raw; one ext4, no partitions) without mounting it and without root.
  python3 -I disk.py raw  base.qcow2 disk.raw                  back to raw, with holes
  python3 -I disk.py list disk > files.jsonl                   every file: kind, rights, owner, links, times, size, SHA-256, target, attributes
  python3 -I disk.py same old new [/path ...]                  ends with 0 only when exactly these files differ, and only in content and size
                                                               +/path: this one is new. The folder it is in may have one more link then, for a new folder in it"""
import hashlib, json, os, struct, sys

C = 65536
KINDS = {1: 'fifo', 2: 'char', 4: 'dir', 6: 'block', 8: 'file', 10: 'link', 12: 'socket'}


class Disk:
    """The bytes of the disk, whichever way they are stored."""
    def __init__(self, path):
        self.fd = os.open(path, os.O_RDONLY)
        head = os.pread(self.fd, 104, 0)
        self.map = None
        if head[:4] != b'QFI\xfb':
            self.size = os.fstat(self.fd).st_size
            return
        version, backing, _, bits, self.size, crypt, l1n, l1at = struct.unpack('>IQIIQIIQ', head[4:48])
        features = struct.unpack('>Q', head[72:80])[0]
        if (version, backing, bits, crypt, features) != (3, 0, 16, 0, 0):
            raise ValueError('not a qcow2 file of the kind that qcow2.py writes')
        self.map = {}
        for t, row in enumerate(struct.unpack(f'>{l1n}Q', os.pread(self.fd, l1n * 8, l1at))):
            if row:
                for i, x in enumerate(struct.unpack('>8192Q', os.pread(self.fd, C, row & 0x00fffffffffffe00))):
                    if x & 1 << 62 or x & 1:
                        raise ValueError('compressed or zero cluster')
                    if x:
                        self.map[t * 8192 + i] = x & 0x00fffffffffffe00

    def read(self, at, n):
        if self.map is None:
            return os.pread(self.fd, n, at).ljust(n, b'\0')
        out = []
        while n:
            i, skip = divmod(at, C)
            now = min(n, C - skip)
            where = self.map.get(i)
            out.append(bytes(now) if where is None else os.pread(self.fd, now, where + skip).ljust(now, b'\0'))
            at, n = at + now, n - now
        return b''.join(out)


class Ext4:
    def __init__(self, path):
        self.d = Disk(path)
        s = self.s = self.d.read(1024, 1024)
        word = lambda at: struct.unpack_from('<I', s, at)[0]
        if struct.unpack_from('<H', s, 56)[0] != 0xef53:
            raise ValueError('no ext4')
        self.block, self.per, self.isize = 1024 << word(24), word(40), struct.unpack_from('<H', s, 88)[0]
        needs = word(96)
        if needs & ~(0x2 | 0x40 | 0x80 | 0x200 | 0x2000):       # filetype, extents, 64bit, flex_bg, csum seed. A journal to replay (4) is refused
            raise ValueError(f'unknown features {needs:x}')
        self.wide = struct.unpack_from('<H', s, 254)[0] if needs & 0x80 else 32
        self.count = word(0)
        groups = -(-self.count // self.per)
        table = self.d.read(self.block * (word(20) + 1), groups * self.wide)
        self.tables = []
        for g in range(groups):
            row = table[g * self.wide:(g + 1) * self.wide]
            self.tables.append(struct.unpack_from('<I', row, 8)[0] | (struct.unpack_from('<I', row, 40)[0] << 32 if self.wide >= 64 else 0))

    def inode(self, n):
        g, i = divmod(n - 1, self.per)
        return self.d.read(self.tables[g] * self.block + i * self.isize, self.isize)

    def extents(self, node):
        """(block in the file, how many, block on the disk or None for zeros)"""
        magic, n, _, depth = struct.unpack_from('<4H', node, 0)
        if magic != 0xf30a:
            raise ValueError('no extents')
        for k in range(n):
            row = node[12 + k * 12:24 + k * 12]
            if depth:
                _, low, high = struct.unpack_from('<IIH', row)
                yield from self.extents(self.d.read((high << 32 | low) * self.block, self.block))
            else:
                first, length, high, low = struct.unpack('<IHHI', row)
                empty = length > 32768
                yield first, length - 32768 if empty else length, None if empty else high << 32 | low

    def content(self, raw):
        """The file in pieces."""
        size, at = self.size(raw), 0
        if not size:
            return
        if not struct.unpack_from('<I', raw, 32)[0] & 0x80000:
            raise ValueError('a file without extents')
        for first, n, where in self.extents(raw[40:100]):
            start = first * self.block
            while at < start:                                   # a hole
                now = min(1 << 20, start - at)
                yield bytes(now)
                at += now
            end = min(size, start + n * self.block)
            while at < end:
                now = min(1 << 20, end - at)
                yield bytes(now) if where is None else self.d.read(where * self.block + at - start, now)
                at += now
        while at < size:
            now = min(1 << 20, size - at)
            yield bytes(now)
            at += now

    @staticmethod
    def size(raw):
        return struct.unpack_from('<I', raw, 4)[0] | struct.unpack_from('<I', raw, 108)[0] << 32

    def attributes(self, raw):
        """Extended attributes as they are stored: the ones in the inode, and the block of its own."""
        out, more = [], struct.unpack_from('<H', raw, 128)[0] if self.isize > 128 else 0
        if more and raw[128 + more:132 + more] == b'\0\0\x02\xea':
            out.append(raw[132 + more:].hex().rstrip('0'))
        at = struct.unpack_from('<I', raw, 104)[0] | struct.unpack_from('<H', raw, 118)[0] << 32
        if at:
            out.append(hashlib.sha256(self.d.read(at * self.block, self.block)[32:]).hexdigest())
        return out

    def files(self):
        """Every path, with what is known about it. Hard links are read once."""
        known, todo = {}, [('', 2)]
        while todo:
            path, n = todo.pop()
            if n not in known:
                raw = self.inode(n)
                mode, uid = struct.unpack_from('<HH', raw, 0)
                gid, links = struct.unpack_from('<HH', raw, 24)
                kind = KINDS[mode >> 12]
                row = known[n] = dict(kind=kind, mode=f'{mode & 0o7777:04o}', uid=uid | struct.unpack_from('<H', raw, 120)[0] << 16, gid=gid | struct.unpack_from('<H', raw, 122)[0] << 16,
                                      links=links, flags=struct.unpack_from('<I', raw, 32)[0] & ~0x1000, mtime=struct.unpack_from('<I', raw, 16)[0], attributes=self.attributes(raw))   # 0x1000: how a directory is indexed
                if kind == 'file':
                    h = hashlib.sha256()
                    for piece in self.content(raw):
                        h.update(piece)
                    row.update(size=self.size(raw), sha256=h.hexdigest())
                elif kind == 'link':
                    size = self.size(raw)
                    row['target'] = (raw[40:40 + size] if size < 60 else b''.join(self.content(raw))).decode()
                elif kind in ('char', 'block'):
                    row['device'] = raw[40:48].hex()
                elif kind == 'dir':
                    row['inside'] = []
                    data = b''.join(self.content(raw))
                    at = 0
                    while at < len(data):
                        child, length, name, _ = struct.unpack_from('<IHBB', data, at)
                        if length < 8 or length % 4:
                            raise ValueError(f'broken directory {path}')
                        text = data[at + 8:at + 8 + name].decode('utf-8', 'surrogateescape')
                        if child and text not in ('.', '..'):
                            row['inside'].append((text, child))
                        at += length
            row = known[n]
            yield path or '/', {k: v for k, v in row.items() if k != 'inside'}
            if row['kind'] == 'dir':
                todo += [(f'{path}/{name}', child) for name, child in sorted(row['inside'], reverse=True)]


def raw(src, dst):
    d = Disk(src)
    with open(dst, 'xb') as o:
        o.truncate(d.size)
        for i, at in sorted(d.map.items()):
            data = os.pread(d.fd, C, at)
            o.seek(i * C)
            o.write(data[:d.size - i * C])


def compare(a, b, allowed):
    """Two results of files(): whether exactly these files differ, and only in content and size; and everything that is different."""
    changed = {}
    for p in sorted(a.keys() | b.keys()):
        x, y = a.get(p), b.get(p)
        if x != y:
            changed[p] = {k: [(x or {}).get(k), (y or {}).get(k)] for k in {**(x or {}), **(y or {})} if (x or {}).get(k) != (y or {}).get(k)} if x and y else 'only in the old one' if x else 'only in the new one'
    new = {p[1:] for p in allowed if p[0] == '+'}
    folders = {p.rpartition('/')[0] for p in new if b.get(p, {}).get('kind') == 'dir'} - new
    more = lambda p: changed[p] == {'links': [a[p]['links'], a[p]['links'] + sum(q.rpartition('/')[0] == p and b[q]['kind'] == 'dir' for q in new)]}
    ok = sorted(changed) == sorted({p.lstrip('+') for p in allowed} | folders) and all(
        v == 'only in the new one' if p in new else more(p) if p in folders else isinstance(v, dict) and 'sha256' in v and set(v) <= {'size', 'sha256'} for p, v in changed.items())
    return ok, changed


def same(old, new, allowed):
    a, b = dict(Ext4(old).files()), dict(Ext4(new).files())
    ok, changed = compare(a, b, allowed)
    print(json.dumps(dict(ok=ok, files=[len(a), len(b)], bytes=[sum(r.get('size', 0) for r in x.values()) for x in (a, b)], allowed=allowed, different=changed), ensure_ascii=False, indent=1))
    return ok


if __name__ == '__main__':
    what, *rest = sys.argv[1:]
    if what == 'raw':
        raw(*rest)
    elif what == 'list':
        for p, row in Ext4(rest[0]).files():
            print(json.dumps(dict(path=p, **row), ensure_ascii=False).encode('utf-8', 'surrogateescape').decode('utf-8', 'replace'))
    elif what == 'same':
        sys.exit(not same(rest[0], rest[1], rest[2:]))
    else:
        sys.exit(__doc__)
