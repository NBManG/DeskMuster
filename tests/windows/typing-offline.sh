#!/usr/bin/env bash
# Usage: typing-offline.sh <rootfs> <kit/opt> [character count]

set -euo pipefail
root=$(realpath "${1:?}"); kit=$(realpath "${2:?}"); here=$(realpath "$(dirname "$0")/../.."); box=$(mktemp -d)
gi=${GI:-$kit/girepository}
binds=(--ro-bind "$gi" /opt/noca-kit/girepository); for d in "$kit"/*; do binds+=(--ro-bind "$d" "/opt/noca-kit/$(basename "$d")"); done
cat > "$box/start.sh" <<'IN'
export DISPLAY=:0; mkdir -p /tmp/.X11-unix "$XDG_RUNTIME_DIR" ~/work
Xvfb :0 -screen 0 1920x1080x24 -nolisten tcp & sleep 1
xfwm4 --compositor=off & sleep .5
xfdesktop & xfce4-panel & sleep 1
exec python3 -B /opt/noca-kit/guest/daemon.py
IN
timeout 80 bwrap --unshare-all --die-with-parent --ro-bind "$root" / --tmpfs /tmp --tmpfs /run --tmpfs /home --tmpfs /opt --dev /dev --proc /proc --tmpfs /dev/shm \
  "${binds[@]}" --ro-bind "$here/guest" /opt/noca-kit/guest --bind "$box" /media --dir /home/user --clearenv --setenv HOME /home/user --setenv XDG_RUNTIME_DIR /media/run --setenv LANG zh_CN.UTF-8 --setenv LC_ALL C.UTF-8 \
  --setenv PATH /usr/local/bin:/usr/bin:/bin --setenv NOCA_KIT /opt/noca-kit --setenv PYTHONDONTWRITEBYTECODE 1 --setenv PYTHONPATH /opt/noca-kit/agent-site:/opt/noca-kit/noca_agent:/opt/noca-kit/guest \
  dbus-run-session -- bash /media/start.sh > "$box/log.txt" 2>&1 & pid=$!
code=0; node "$here/tests/windows/typing-offline.ts" "$box" "${3:-24}" || code=$?
kill $pid 2>/dev/null || true; wait $pid 2>/dev/null || true
[ $code = 0 ] || { echo "Logs saved in $box"; tail -5 "$box/log.txt"; }
exit $code
