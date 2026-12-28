#!/usr/bin/env bash
# The clipboard of the helper, without a virtual machine:   image/tests/clipboard.sh <rootfs> [helper.py] [names of tests]
# Uses the programs of a finished system, read-only, on an X server of its own. No network and no host /tmp in there, so
# the X server of this computer cannot be reached: under WSL that one shares its clipboard with Windows.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd); root=$(realpath "${1:?rootfs}"); helper=$(realpath "${2:-$here/guest/helper.py}"); own=$here/../guest/own
[ -x "$root/usr/bin/Xvfb" ] || { echo 'no Xvfb in there'; exit 1; }
exec bwrap --unshare-all --die-with-parent --ro-bind "$root" / --dev /dev --proc /proc --tmpfs /tmp --tmpfs /run --tmpfs /home --dir /home/user \
  --ro-bind "$here/tests" /tmp/tests --ro-bind "$here/guest" /tmp/guest --ro-bind "$helper" /tmp/helper/helper.py --ro-bind "$here/test" /tmp/test --ro-bind "$own" /tmp/own --ro-bind "$own/../dm_machine.py" /tmp/helper/dm_machine.py \
  --clearenv --setenv PATH /usr/bin:/bin --setenv HOME /home/user --setenv LANG zh_CN.UTF-8 --setenv XDG_RUNTIME_DIR /run --setenv NO_AT_BRIDGE 1 --setenv CPUS "${CPUS:-0,1}" \
  /usr/bin/dbus-run-session -- /usr/bin/python3 -B "/tmp/tests/${SCRIPT:-clipboard.py}" "${@:3}"
