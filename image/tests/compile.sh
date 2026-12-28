#!/usr/bin/env bash
# Exercise bytecode caching in a temporary directory.
set -u; cd "$(dirname "$0")/../.."; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT; bad=0; L=$PWD/image/guest-pack/files/usr/local/lib/deskmuster; k=$t/kit
ok() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 expected $3, got $2"; bad=1; fi; }
mkdir -p "$k"/{guest,lib/p}; echo 'def f(): return 1' > "$k/guest/one.py"; echo 'V = 1' > "$k/lib/p/__init__.py"; echo 'V = 2' > "$k/lib/p/unlisted.py"; echo 'def (' > "$k/lib/p/broken.py"
printf 'lib/p/__init__.py\nlib/p/broken.py\nlib/gone.py\n../out.py\n/etc/out.py\n' > "$t/list"; echo 'X = 1' > "$t/out.py"
go() { python3 -IB "$L/compile" "$k" "$t/list" 2>&1; }
kept() { (cd "$t"; find . -path '*__pycache__*' -type f | sed 's/\.cpython-[0-9]*//' | sort | paste -sd' '); }
# Load without writing. Distinguish cached bytecode from source compilation.
use() { python3 -IB -v -c "import sys; sys.path[:0] = ['$k/guest', '$k/lib']; import one, p; print('says', one.f(), p.V)" 2>&1 | awk '/^says/ {s = $0} /matches .*kit\/guest\/one.py/ {o = "kept"} /matches .*kit\/lib\/p\/__init__.py/ {p = "kept"} END {print s, "one:" (o ? o : "source"), "p:" (p ? p : "source")}'; }
ok 'compile listed libraries and guest files, skipping invalid, missing or external paths' "$(go)" '2 compiled, 0 were good'
ok 'keep only the two cache files' "$(kept)" './kit/guest/__pycache__/one.pyc ./kit/lib/p/__pycache__/__init__.pyc'
ok 'load cached bytecode' "$(use)" 'says 1 1 one:kept p:kept'
ok 'skip current files' "$(go)" '0 compiled, 2 were good'
was=$(stat -c %Y "$k/guest/one.py"); echo 'def f(): return 2' > "$k/guest/one.py"; touch -d "@$was" "$k/guest/one.py"
ok 'detect a change with the same size and timestamp' "$(use | cut -d' ' -f1-3)" 'says 2 1'
ok 'recompile only the changed file' "$(go) $(use)" '1 compiled, 1 were good says 2 1 one:kept p:kept'
echo 'def f(): return 1' > "$k/guest/one.py"; ok 'roll back to an earlier version' "$(use | cut -d' ' -f1-3)" 'says 1 1'; go > /dev/null
echo half > "$k/guest/__pycache__/one.x.pyc.deskmuster-new"; ok 'clean up interrupted writes' "$(go) $(kept)" '0 compiled, 2 were good ./kit/guest/__pycache__/one.pyc ./kit/lib/p/__pycache__/__init__.pyc'
echo 'def f(): return 3' > "$k/guest/one.py"; ok 'load from source when disk space is low' "$(ROOM=99999999999999999 python3 -IB "$L/compile" "$k" "$t/list") $(use | cut -d' ' -f1-3)" 'stopped: [Errno 28] little room on the disk, 0 of 2 compiled says 3 1'; go > /dev/null
chmod 555 "$k/guest/__pycache__"; echo 'def f(): return 4' > "$k/guest/one.py"; ok 'load from source when the cache is read-only' "$(go | cut -c1-26) $(use | cut -d' ' -f1-3)" 'stopped: [Errno 13] Permis says 4 1'; chmod 755 "$k/guest/__pycache__"; go > /dev/null
f=$(echo "$k"/guest/__pycache__/one.*.pyc); head -c 30 "$f" > "$t/cut"; cat "$t/cut" > "$f"
ok 'corrupt bytecode fails to load' "$(use | cut -d' ' -f1-2)" ' one:kept'
ok 'bypass the cache' "$(PYTHONPYCACHEPREFIX=/nonexistent python3 -B -c "import sys; sys.path[:0] = ['$k/guest']; import one; print(one.f())")" 4
for r in success oom-kill ''; do SERVICE_RESULT=$r sh "$L/uncompile" "$k"; done; ok 'keep the cache after normal shutdown' "$(kept | wc -w)" 2
SERVICE_RESULT=exit-code sh "$L/uncompile" "$k"; ok 'discard the cache after a service crash' "$(kept | wc -w) $(use | cut -d' ' -f1-3)" '0 says 4 1'
[ -e "$t/__pycache__" ] && { echo '  FAIL  compiled a file outside the directory'; bad=1; }
exit $bad
