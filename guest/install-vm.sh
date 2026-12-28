#!/usr/bin/env bash
# Installs the daemon and NOCA into a Debian 13 desktop. Run as root inside the VM, from a folder that holds this repository's
# guest/ and opt/ folders:   bash guest/install-vm.sh <desktop user>
# The daemon then starts at boot. The host passes the access token and the relay address with every start of QEMU:
#   -fw_cfg name=opt/deskmuster/boot,file=<path>   holding {"v":1,"token":"...","model":"http://10.0.2.2:<port>"}
# The user must not be able to become root (no sudo rule), or the agent can read the token.
set -euo pipefail
user=${1:?desktop user}
[ "$(id -u)" = 0 ] || { echo 'Run as root.'; exit 1; }
. /etc/os-release; [ "$VERSION_ID" = 13 ] || { echo 'Made for Debian 13.'; exit 1; }
home=$(getent passwd "$user" | cut -d: -f6); [ -d "$home" ] || { echo "No such user: $user"; exit 1; }
here=$(cd "$(dirname "$0")/.." && pwd)
packages=(chromium python3 python3-gi gir1.2-atspi-2.0 at-spi2-core openssl libseccomp2 lsof xclip xdotool wmctrl x11-utils x11-xserver-utils curl procps psmisc
  poppler-utils python3-openpyxl python3-docx python3-pil python3-xlib)      # the last line also serves guest/convert.py
missing=(); for p in "${packages[@]}"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
[ ${#missing[@]} = 0 ] || { apt-get update -qq; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${missing[@]}"; }
python3 -c 'import sys; sys.exit(sys.version_info[:2] != (3, 13))' || { echo 'The packages in opt/ need Python 3.13.'; exit 1; }

rm -rf /opt/noca-kit.new; mkdir -p /opt/noca-kit.new
cp -r "$here"/opt/. "$here/guest" /opt/noca-kit.new/
rm -rf /opt/noca-kit.new/girepository        # Debian's own packages provide these here
chown -R root:root /opt/noca-kit.new; chmod -R u=rwX,go=rX /opt/noca-kit.new; chmod 755 /opt/noca-kit.new/guest/open-chromium
rm -rf /opt/noca-kit; mv /opt/noca-kit.new /opt/noca-kit
install -D -m 644 /opt/noca-kit/guest/office_files.py /usr/local/lib/python3.13/dist-packages/office_files.py      # for the agent's own scripts
sed "s|/home/user|$home|g; s| --no-sandbox||" /opt/noca-kit/guest/chromium-flags > /etc/chromium.d/deskmuster
install -d -o "$user" "$home/work"

# What the daemon must keep from the agent (it runs as the same user) is settled in guest/boot_vm.py. These two units are its half:
# systemd holds the ports, so nobody can take them over while the daemon is down, and the daemon starts as root.
echo qemu_fw_cfg > /etc/modules-load.d/deskmuster.conf      # brings what the host sent: token and relay address
modprobe qemu_fw_cfg 2>/dev/null || true
cat > /etc/systemd/system/deskmuster.socket <<U
[Unit]
Description=DeskMuster ports

[Socket]
ListenStream=0.0.0.0:8070
ListenStream=127.0.0.1:8090
TriggerLimitIntervalSec=0

[Install]
WantedBy=sockets.target
U
cat > /etc/systemd/system/deskmuster.service <<U
[Unit]
Description=DeskMuster daemon
Requires=deskmuster.socket
After=deskmuster.socket desktop.service
StartLimitIntervalSec=0

[Service]
Environment=DM_USER=$user NOCA_KIT=/opt/noca-kit PYTHONPATH=/opt/noca-kit/agent-site:/opt/noca-kit/noca_agent:/opt/noca-kit/guest PYTHONDONTWRITEBYTECODE=1
Environment=DISPLAY=:0 XDG_CURRENT_DESKTOP=XFCE LANG=zh_CN.UTF-8 LANGUAGE=zh_CN:zh GTK_CSD=0 SAL_USE_VCLPLUGIN=gtk3
Environment=GTK_MODULES=gail:atk-bridge GNOME_ACCESSIBILITY=1
StateDirectory=deskmuster
StateDirectoryMode=0700
# -I: nothing from the environment or the user's folders is loaded. It becomes $user by itself, right at the start.
ExecStart=/usr/bin/python3 -IB /opt/noca-kit/guest/daemon.py
Restart=always
RestartSec=1
# Only the daemon itself is stopped or restarted: the controllers and the browser live on and are taken over again.
# If a program of the agent runs out of memory, only that program ends.
KillMode=process
OOMPolicy=continue

[Install]
WantedBy=multi-user.target
U
if [ -d /run/systemd/system ]; then
  systemctl daemon-reload
  systemctl enable -q deskmuster.socket deskmuster.service
else                                                         # while an image is being built
  systemctl --root=/ enable -q deskmuster.socket deskmuster.service
fi
echo 'Installed. It starts with the next boot.'
