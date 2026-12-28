#!/usr/bin/env bash
# Nothing in the product edition may lead to root, and nothing of the test edition may be in it.   image/check.sh <rootfs>
# The agent runs as the same user as the daemon. As root it could read the daemon's token and approve its own actions.
set -uo pipefail
. "$(dirname "$0")/desktop-zh.sh" || exit 1
root=${1:?system directory}; bad=0
no() { echo "NOT ALLOWED: $*"; bad=1; }
# Reject the obsolete Chinese work path at the top of the home directory.
for f in usr/bin/sudo etc/sudoers usr/bin/doas usr/bin/pkexec usr/sbin/sshd root/.ssh/authorized_keys home/user/.ssh usr/local/lib/deskmuster/testing.py usr/share/deskmuster/test home/user/$work_link; do
  [ -e "$root/$f" ] && no "$f"
done
grep -qE '^root:[*!]' "$root/etc/shadow" || no 'root has a password'
grep -qE '^user:[*!]' "$root/etc/shadow" || no 'the user has a password'
[ "$(awk -F: '$3 == 0' "$root/etc/passwd" | wc -l)" = 1 ] || no 'a second account with number 0'
for g in $(awk -F: '{n = split($4, m, ","); for (i = 1; i <= n; i++) if (m[i] == "user") print $1}' "$root/etc/group"); do
  case $g in audio|video|input|render) ;; *) no "the user is in group $g" ;; esac
done
known=' usr/bin/chsh usr/bin/gpasswd usr/bin/mount usr/bin/umount usr/bin/su usr/bin/passwd usr/bin/chfn usr/bin/newgrp usr/lib/dbus-1.0/dbus-daemon-launch-helper '
while read -r f; do case $known in *" $f "*) ;; *) no "set-user-id: $f" ;; esac; done < <(find "$root" -perm -4000 -type f -printf '%P\n')
[ -z "$(find "$root/etc" "$root/usr" "$root/opt" "$root/lib/" -perm -0002 ! -type l -print -quit)" ] || no 'a file anyone may write'
grep -qE "op == '(run|sh)'|subprocess.*shell=True" "$root/usr/local/lib/deskmuster/helper.py" && no 'run or sh in the helper'
grep -qsE -- '--no-sandbox' "$root/etc/chromium.d/deskmuster" && no 'browser without its sandbox'
for f in opt/noca-kit/guest/daemon.py etc/systemd/system/deskmuster.service etc/chromium.d/deskmuster home/user/work usr/local/lib/deskmuster/trust.py usr/share/deskmuster/desk-{teal,ochre,indigo,moss,plum,slate}.png; do [ -e "$root/$f" ] || no "missing: $f"; done
# What is in there is what lies here: an old kit folder or a setting that was not repeated would go unnoticed.
top=$(cd "$(dirname "$0")/.." && pwd)
python3 -IB - "$top/image/guest-pack" "$root" <<'PY' || no 'guest-pack settings differ'
import json, pathlib, stat, sys
pack, root = map(pathlib.Path, sys.argv[1:])
for name, mode in json.loads((pack / 'list.json').read_text())['files'].items():
    target = root / name.lstrip('/')
    if target.is_symlink() or stat.S_IMODE(target.stat().st_mode) != int(mode, 8) or target.read_bytes() != (pack / 'files' / name.lstrip('/')).read_bytes():
        raise SystemExit(f'guest-pack: wrong mode or content: {name}')
PY
for f in "$top"/guest/*; do
  case $(basename "$f") in *.md|tests|own|build) continue ;; esac
  [ -f "$f" ] && { cmp -s "$f" "$root/opt/noca-kit/guest/$(basename "$f")" || no "not the same as guest/$(basename "$f")"; }
done
for f in helper.py device.py trust.py compose; do cmp -s "$top/image/guest/$f" "$root/usr/local/lib/deskmuster/$f" || no "not the same as image/guest/$f"; done
[ ! -e "$root/opt/noca-kit/guest/own" ] || no 'import scripts inside the runtime'
for path in "$root"/opt/noca-kit/{agent-site/bin,ctl-site/bin,ctl-site/posthog/test,guest/*.md} "$root"/etc/ssh/ssh_host_*_key; do
  if [ -e "$path" ] || [ -L "$path" ]; then no "build-only file in the guest: ${path#"$root"/}"; fi
done
for f in audit.py browser.py probe.py; do cmp -s "$top/guest/own/$f" "$root/usr/local/lib/deskmuster/$f" || no "not the same as guest/own/$f"; done
for pair in session:desktop-session screen:screen-size; do
  cmp -s "$top/image/guest/${pair%:*}" "$root/usr/local/bin/${pair#*:}" || no "wrong program: $pair"
done
for f in etc/deskmuster/desktop usr/local/lib/deskmuster/browser-path; do
  if [ -e "$root/$f" ] || [ -L "$root/$f" ]; then no "machine-specific setting: $f"; fi
done
# Both Python versions: 3.13 here, 3.12 for a system of the user (guest/build/dual.py).
for site in agent-site ctl-site; do for v in 312 313; do
  [ -e "$root/opt/noca-kit/$site/_cffi_backend.cpython-$v-x86_64-linux-gnu.so" ] || no "$site without its parts for Python $v"
done; done
# Two packages whose licences are unclear and the unused Playwright runtime, see guest/fetch.sh.
found=$(find "$root/opt/noca-kit" -maxdepth 3 \( -iname 'browser?use?sdk*' -o -iname 'pymsgbox*' -o -iname 'playwright*' \) -printf '%f ')
[ -z "$found" ] || no "must not be passed on: $found"
[ -e "$root/usr/lib/x86_64-linux-gnu/girepository-1.0/GdkX11-3.0.typelib" ] || no 'the clipboard of the helper needs GdkX11'
# Check the Chinese desktop shortcut.
[ "$(readlink "$root/home/user/$desktop_dir/$work_link")" = /home/user/work ] || no 'the link to the work folder is wrong'
grep -q '(0, 33)' "$root/opt/noca-kit/ctl-site/Xlib/__init__.py" || no 'the wrong Xlib: the computer controller will not start'
# Owners are recorded by fakeroot. What root runs must belong to root.
[ $bad = 0 ] && echo "ok: $root"
exit $bad
