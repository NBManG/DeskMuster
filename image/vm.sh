#!/bin/sh
# What a virtual machine needs on top of the desktop. Runs offline inside the new system, after setup.sh. Repeatable.
set -e
. /image/desktop-zh.sh
echo deskmuster > /etc/hostname
printf '127.0.0.1 localhost deskmuster\n::1 localhost\n' > /etc/hosts
printf '/dev/vda / ext4 noatime,errors=remount-ro,x-systemd.growfs 0 1\ntmpfs /tmp tmpfs nosuid,nodev,size=1g 0 0\n' > /etc/fstab
grep -q '^user:' /etc/shadow || echo 'user:*:20000:0:99999:7:::' >> /etc/shadow
for g in audio video input render; do
  grep -qE "^$g:.*\buser\b" /etc/group || sed -i -E "/^$g:/{s/:\$/:user/;t;s/\$/,user/}" /etc/group
done
# Nobody becomes root: no password works, sudo is not installed. The agent is the same user as the daemon and could read its token.
sed -i -E 's/^(root|user):[^:]*:/\1:*:/' /etc/shadow

rm -rf /home/user
cp -r /usr/share/deskmuster/home /home/user
mkdir -p /home/user/work
# Link the work folder from the Chinese desktop.
ln -s /home/user/work /home/user/$desktop_dir/$work_link
# The theme writes documents in grey, which looks weak next to Windows.
printf 'textview text, entry { color: #111; }\n' > /home/user/.config/gtk-3.0/gtk.css
chmod 700 /home/user
chown -hR 1000:1000 /home/user

# No question about the last session when a machine lost its power.
cat > /usr/share/glib-2.0/schemas/90_deskmuster.gschema.override <<'C'
[org.xfce.mousepad.preferences.file]
session-restore='never'
autosave-timer=0
C
/usr/lib/x86_64-linux-gnu/glib-2.0/glib-compile-schemas /usr/share/glib-2.0/schemas

# Only the drivers QEMU offers us, so that the start file is small and quick.
mkdir -p /etc/initramfs-tools/conf.d
printf 'MODULES=list\nCOMPRESS=zstd\n' > /etc/initramfs-tools/conf.d/vm
# The build machine's swap must not end up here: the start would wait 30 seconds for it.
echo 'RESUME=none' > /etc/initramfs-tools/conf.d/resume
printf 'virtio_pci\nvirtio_blk\next4\n' > /etc/initramfs-tools/modules
version=$(ls /lib/modules | sort -V | tail -1)
# The display driver that waits until the host has read a picture, see driver/build.sh.
[ "$version" = "$(cat /driver/kernel)" ]
cp /driver/virtio-gpu.ko.xz "/lib/modules/$version/kernel/drivers/gpu/drm/virtio/virtio-gpu.ko.xz"
depmod "$version"
# Include the serial port rule in the first initramfs as well as subsequent builds.
echo 'SUBSYSTEM=="virtio-ports", ATTR{name}=="deskmuster.0", GROUP="user", MODE="0660"' > /etc/udev/rules.d/60-deskmuster.rules
rm -f /boot/initrd.img-*
/usr/sbin/update-initramfs -c -k "$version"

# The host may give the address on the kernel line (ip=...). systemd writes that down as 70-/71-, which comes before this one.
cat > /etc/systemd/network/90-lan.network <<'C'
[Match]
Name=en* eth*
[Network]
DHCP=ipv4
IPv6AcceptRA=no
C
rm -f /etc/resolv.conf; echo 'nameserver 10.0.2.3' > /etc/resolv.conf

install -m 755 /image/guest/session /usr/local/bin/desktop-session
install -m 755 /image/guest/screen /usr/local/bin/screen-size
mkdir -p /usr/local/lib/deskmuster
cp /kit/guest/own/audit.py /kit/guest/own/probe.py /kit/guest/own/browser.py /image/guest/helper.py /image/guest/device.py /image/guest/trust.py /image/guest/compose /usr/local/lib/deskmuster/
mkdir -p /etc/X11/xorg.conf.d
cat > /etc/X11/xorg.conf.d/vm.conf <<'C'
Section "ServerFlags"
  Option "BlankTime" "0"
  Option "StandbyTime" "0"
  Option "SuspendTime" "0"
  Option "OffTime" "0"
EndSection
C
cat > /etc/systemd/system/desktop.service <<'C'
[Unit]
Description=Desktop
After=systemd-user-sessions.service systemd-logind.service dbus.service
[Service]
User=user
PAMName=login
WorkingDirectory=/home/user
TTYPath=/dev/tty7
TTYReset=yes
TTYVHangup=yes
StandardInput=tty
StandardOutput=journal
UtmpIdentifier=tty7
UtmpMode=user
Environment=XDG_SESSION_TYPE=x11 LANG=zh_CN.UTF-8 LANGUAGE=zh_CN:zh
ExecStart=/usr/bin/xinit /usr/local/bin/desktop-session -- /usr/lib/xorg/Xorg :0 vt7 -keeptty -nolisten tcp -noreset
Restart=on-failure
[Install]
WantedBy=graphical.target
C
systemctl --root=/ enable systemd-networkd desktop.service
systemctl --root=/ set-default graphical.target
systemctl --root=/ mask getty@tty1.service e2scrub_all.timer e2scrub_reap.service apt-daily.timer apt-daily-upgrade.timer dpkg-db-backup.timer systemd-networkd-wait-online.service

# The daemon and NOCA. This also writes /etc/chromium.d/deskmuster, the one place for the browser's flags.
bash /kit/guest/install-vm.sh user
# Keep install-vm.sh compatible with shipped images. Exclude tests and import tools from new installations.
find /opt/noca-kit/guest -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +
find /opt/noca-kit/guest -maxdepth 1 -type f -name '*.md' -delete
sed -i 's|^Environment=DM_USER=user |Environment=|;s|^ExecStart=/usr/bin/python3 -IB |ExecStart=/usr/bin/python3 -ISB |' /etc/systemd/system/deskmuster.service
cp -a /image/guest-pack/files/. /
# Check the cache before shipping. The timer handles later guest pack updates.
python3 -IB /usr/local/lib/deskmuster/compile
python3 -IB /image/tests/precompiled.py
chown 1000:1000 /home/user/work
