"""raw to qcow2, leaving out empty clusters. Usage: python3 -I qcow2.py disk.raw base.qcow2  (qemu-img check accepts it)"""
import os, struct, sys
C = 65536
src, dst = sys.argv[1:3]
size = os.path.getsize(src)
n = -(-size // C)
l1n = -(-n // 8192)
zero = bytes(C)
with open(src, 'rb') as f, open(dst, 'wb') as o:
    fd, l2, pos = f.fileno(), {}, 0
    at = C * (1 + -(-l1n * 8 // C))          # header, L1, then data
    l1at = C
    while pos < size:                        # jump over holes
        try:
            pos = os.lseek(fd, pos, os.SEEK_DATA)
        except OSError:
            break
        end = os.lseek(fd, pos, os.SEEK_HOLE)
        for i in range(pos // C, -(-end // C)):
            data = os.pread(fd, C, i * C).ljust(C, b'\0')
            if data != zero and i not in l2:
                o.seek(at); o.write(data)
                l2[i] = at; at += C
        pos = end
    l1 = [0] * l1n
    for t in range(l1n):
        row = [l2.get(i, 0) for i in range(t * 8192, (t + 1) * 8192)]
        if any(row):
            o.seek(at); o.write(struct.pack('>8192Q', *[x and x | 1 << 63 for x in row]))
            l1[t] = at | 1 << 63; at += C
    o.seek(l1at); o.write(struct.pack(f'>{l1n}Q', *l1))
    # Every cluster is used once: count the refcount blocks and table themselves too.
    used = at // C
    blocks = 1
    while blocks * 32768 < used + blocks + -(-blocks * 8 // C):
        blocks += 1
    tablen = -(-blocks * 8 // C)
    table = at; at += tablen * C
    first = at; at += blocks * C
    total = at // C
    o.seek(table); o.write(struct.pack(f'>{blocks}Q', *[first + i * C for i in range(blocks)]).ljust(tablen * C, b'\0'))
    o.seek(first); o.write((b'\0\1' * total).ljust(blocks * C, b'\0'))
    o.seek(0)
    o.write(struct.pack('>4sIQIIQIIQQIIQQQQII', b'QFI\xfb', 3, 0, 0, 16, size, 0, l1n, l1at, table, tablen, 0, 0, 0, 0, 0, 4, 104).ljust(C, b'\0'))
print(f'{total * C / 1e9:.2f} GB')
