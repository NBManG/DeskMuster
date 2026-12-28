"""python3 -I image/difference.py <product tree> <test tree>     What the test edition has more, less or different, as JSON: packages by name, files one by one."""
import hashlib, json, os, pathlib, re, stat, sys


def packages(top):
    text = (top / 'var/lib/dpkg/status').read_text()
    return {re.search(r'^Package: (.+)$', p, re.M)[1]: re.search(r'^Version: (.+)$', p, re.M)[1] for p in text.split('\n\n') if '\nStatus: install ok installed' in p}


def files(top):
    out = {}
    for d, dirs, names in os.walk(top):
        for n in dirs + names:
            p = pathlib.Path(d, n); s = p.lstat(); kind = stat.S_IFMT(s.st_mode)
            what = os.readlink(p) if stat.S_ISLNK(kind) else hashlib.sha256(p.read_bytes()).hexdigest() if stat.S_ISREG(kind) and os.access(p, os.R_OK) else 'unreadable' if stat.S_ISREG(kind) else ''
            out['/' + str(p.relative_to(top))] = (kind, oct(stat.S_IMODE(s.st_mode)), what)
    return out


a, b = map(pathlib.Path, sys.argv[1:3])
pa, pb, fa, fb = packages(a), packages(b), files(a), files(b)
print(json.dumps({
    'packages_only_in_test': sorted(pb.keys() - pa.keys()), 'packages_only_in_product': sorted(pa.keys() - pb.keys()), 'packages_with_another_version': sorted(n for n in pa.keys() & pb.keys() if pa[n] != pb[n]),
    'files_only_in_test': sorted(fb.keys() - fa.keys()), 'files_only_in_product': sorted(fa.keys() - fb.keys()), 'files_that_differ': sorted(n for n in fa.keys() & fb.keys() if fa[n] != fb[n]),
    'unreadable_when_compared': sorted(n for n in fa.keys() | fb.keys() if 'unreadable' in (fa.get(n, ('',) * 3)[2], fb.get(n, ('',) * 3)[2])),
}, indent=1, ensure_ascii=False))
