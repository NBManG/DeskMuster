#!/bin/bash
# Started by dm-import.service in the product VM. vda is disposable, vdb read-only, vdc belongs to the new machine.
set -Eeuo pipefail
export LC_ALL=C.UTF-8 PATH=/usr/sbin:/usr/bin:/sbin:/bin
modprobe virtio_console
udevadm settle
for i in {1..100}; do [ ! -c /dev/virtio-ports/dm.import ] || break; sleep .1; done
exec 3<>/dev/virtio-ports/dm.import
say() { printf '%s\n' "$*" >&3; }
fail() { say "fail $1"; exit 1; }
stage=root
trap 'fail "$stage"' ERR
say ready
old=/mnt/original new=/mnt/new
mkdir -p "$old" "$new"
for dev in /dev/vdb[0-9]* /dev/vdb; do
  [ -b "$dev" ] || continue
  case "$(blkid -p -s TYPE -o value "$dev" || true)" in
    crypto_LUKS|BitLocker) fail encrypted ;;
    ext4) mount -t ext4 -o ro,noload,nosuid,nodev,noexec "$dev" "$old" || continue ;;
    *) continue ;;
  esac
  [ ! -f "$old/usr/lib/os-release" ] || break
  umount "$old"
done
[ -f "$old/usr/lib/os-release" ] || fail root
# Never source a file from a guest as shell input.
field() { sed -nE "s/^$1=\"?([a-zA-Z0-9._-]+)\"?$/\\1/p" "$old/usr/lib/os-release" | head -1; }
id=$(field ID); version=$(field VERSION_ID)
say "system ${id:-unknown} ${version:-unknown}"
stage=system
case "$id:$version" in
  debian:13) suite=trixie ;;
  ubuntu:24.04) fail compat ;;  # Keep the noble installer below until first boot is supported.
  *) fail system ;;
esac
[ -f "$old/usr/bin/apt-get" ] && [ -f "$old/usr/lib/systemd/systemd" ] || fail system
[ "$(od -An -j18 -N2 -tu2 "$old/usr/bin/dpkg" | tr -d ' ')" = 62 ] || fail system
# No separate mounts, including /home and /usr. A missing mount must never silently turn into an empty home.
awk '!/^[[:space:]]*#/ && NF >= 2 && $2 ~ /^\// && $2 != "/" && $2 != "/boot" && $2 != "/boot/efi" && $2 != "/tmp" && $2 !~ /^\/media\// {exit 1}' "$old/etc/fstab" || fail root
stage=desktop
fw=/sys/firmware/qemu_fw_cfg/by_name/opt/dm
cp "$fw/packages.py/raw" /run/dm-packages.py
needed=$(python3 -ISB /run/dm-packages.py desktop "$old")
read -ra desktop <<< "$needed"
if [ -n "$needed" ]; then say "desktop add"; else say desktop; fi
kit=/opt/noca-kit
lib=/usr/local/lib/deskmuster
# The guest and the helpers are a matched set in the product image. Never patch an older copy in place.
for program in "$kit/guest/dm_machine.py" "$lib"/{audit,probe,browser}.py; do [ -f "$program" ] || fail runtime; done
py=3.13
if [ "$suite" = noble ]; then
  py=3.12
  for site in agent-site ctl-site; do [ -f "$kit/$site/_cffi_backend.cpython-312-x86_64-linux-gnu.so" ] || fail compat; done
fi
stage=account
python3 -ISB "$lib/audit.py" users "$old" > /run/dm-users
mapfile -t users < /run/dm-users
(("${#users[@]}")) || fail account
say "users ${users[*]}"
read -r user <&3
[[ " ${users[*]} " = *" $user "* && $user =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || fail account
kernel=$(uname -r)
[ ! -e /usr/local/lib/deskmuster/testing.py ] && [ ! -e /usr/sbin/sshd ] || fail secure
used=$(df -B1 --output=used "$old" | tail -1)
extra=$(du -scB1 "$kit" "/lib/modules/$kernel" /usr/share/deskmuster | tail -1 | cut -f1)
# Includes two GiB for package downloads, unpacking, new files and filesystem metadata.
if [ -n "$needed" ]; then extra=$((extra + 536870912)); fi
say "need $((used + extra + 2147483648))"
read -r answer <&3
[ "$answer" = copy ] || fail stopped
stage=no-disk
mkfs.ext4 -q -F -m 1 /dev/vdc
mount /dev/vdc "$new"
cp -ax "$old/." "$new/"
umount "$old"
[ -d "$new/etc" ] && [ ! -L "$new/etc" ] || fail secure
stage=secure
# Use the product Python and linker before running anything from the copied system.
rm -f "$new/etc/ld.so.preload" "$new/etc/ld.so.cache"
python3 -ISB "$lib/audit.py" prepare "$new" "$user" >&3 3>&-
ldconfig -r "$new"
stage=install
say install
# Keep the old desktop services stopped while working in the copy.
modprobe virtio_net
udevadm settle
nic=$(ls /sys/class/net | grep -v '^lo$' | head -1)
ip link set "$nic" up
ip address replace 10.0.2.15/24 dev "$nic"
ip route replace default via 10.0.2.2
rm -f "$new/etc/resolv.conf"
echo 'nameserver 10.0.2.3' > "$new/etc/resolv.conf"
mount --rbind /dev "$new/dev"
mount --make-rslave "$new/dev"
mount -t proc proc "$new/proc"
mount -t sysfs sysfs "$new/sys"
mount -t tmpfs -o mode=0755 tmpfs "$new/run"
# Do not inherit old path overrides or package hooks for installation. Apt verifies the distribution signatures.
in_new() { chroot "$new" /usr/bin/env -i PATH="$PATH" LC_ALL=C.UTF-8 DEBIAN_FRONTEND=noninteractive "$@" 3>&-; }
rm -f "$new/usr/sbin/policy-rc.d"
printf '#!/bin/sh\nexit 101\n' > "$new/usr/sbin/policy-rc.d"
chmod 755 "$new/usr/sbin/policy-rc.d"
mkdir "$new/run/dm-apt"
echo 'Dir::Etc::Parts "/run/dm-apt"; Dir::Etc::Main "/dev/null";' > "$new/run/dm.conf"
# The controller needs soffice for reading back finished documents and spreadsheets.
packages=("${desktop[@]}" libreoffice-writer libreoffice-calc libreoffice-gtk3 libreoffice-l10n-zh-cn xinit dbus-user-session libpam-systemd xserver-xorg-input-libinput x11-xkb-utils fonts-noto-cjk \
  python3 python3-gi gir1.2-gtk-3.0 gir1.2-atspi-2.0 at-spi2-core openssl libseccomp2 lsof xclip xdotool wmctrl x11-utils x11-xserver-utils curl procps psmisc \
  poppler-utils python3-openpyxl python3-docx python3-pil python3-xlib)
# Prefer an installed native browser. A Snap launcher alone cannot run in this session.
browser=/usr/lib/chromium/chromium
if ! in_new /usr/bin/test -x "$browser"; then
  if in_new /usr/bin/test -x /opt/google/chrome/chrome; then
    browser=/opt/google/chrome/chrome
  else
    packages+=(chromium)
    if [ "$suite" = noble ]; then
      cp "$fw/linuxmint.asc/raw" "$new/run/linuxmint.asc"
      chmod 644 "$new/run/linuxmint.asc"
    fi
  fi
fi
# curl runs in the disposable product system. apt runs in the new root with a private source list.
rm -f /etc/resolv.conf
cp "$new/etc/resolv.conf" /etc/resolv.conf
python3 -ISB /run/dm-packages.py "$new" "$suite" "${packages[@]}" >&3 3>&- || {
  code=$?
  [ "$code" != 2 ] || fail network
  fail install
}
rm -f "$new/usr/sbin/policy-rc.d"
in_new /usr/bin/test -x /usr/bin/soffice
for f in lib/xorg/Xorg bin/xfwm4 bin/xfdesktop bin/xfce4-panel bin/xfsettingsd; do in_new /usr/bin/test -x "/usr/$f" || fail desktop; done
in_new /usr/bin/test -x "$browser" || fail install
in_new /usr/bin/python3 -ISB -c 'import sys; sys.exit(sys.version_info[:2] != tuple(map(int, sys.argv[1].split("."))))' "$py" || fail system
stage=secure
say secure
# Bring the matching kernel modules, driver, controllers and root-owned units from the same, checked product build.
[ ! -L "$new/opt" ] || fail secure
rm -rf "$new$kit" "$new/usr/local/lib/deskmuster" "$new/lib/modules/$kernel" "$new/var/lib/deskmuster"
for f in "$kit" /lib/modules/"$kernel" /usr/local/lib/deskmuster /usr/share/deskmuster /usr/local/bin/{screen-size,desktop-session} \
  /etc/systemd/system/{desktop.service,deskmuster.service,deskmuster.socket} /etc/modules-load.d/deskmuster.conf /etc/udev/rules.d/60-deskmuster.rules \
  /etc/X11/xorg.conf.d/vm.conf /etc/chromium.d/deskmuster; do
  mkdir -p "$new$(dirname "$f")"
  cp -aT --remove-destination "$f" "$new$f"
done
cd "$new"
# Only the product network and service files may enable root programs.
rm -rf etc/systemd/system-generators etc/systemd/system-preset etc/systemd/system.control
# A cloud image must not recreate its original sudo rules or credentials during first boot.
if [ -d etc/cloud ]; then in_new /usr/bin/touch /etc/cloud/cloud-init.disabled; fi
# No video group on imported systems. logind grants the DRM device only to
# the active terminal. The guest starts on tty1 and seal() masks getty.
sed -i "s/tty7$/tty1/;s/ vt7 / vt1 /;s|/home/user|/home/$user|g;s/^User=user$/User=$user/" etc/systemd/system/desktop.service
if [ "$suite" = trixie ]; then
  python3 -ISB /run/dm-packages.py directories "$new" >> etc/systemd/system/desktop.service
fi
sed -i "s/GROUP=\"user\"/OWNER=\"$user\"/" etc/udev/rules.d/60-deskmuster.rules
sed -i "s|/home/user/|/home/$user/|g" etc/chromium.d/deskmuster
# Never reuse a file (or a symlink) from the imported system for these settings.
rm -rf etc/deskmuster
install -d -o root -g root -m 755 etc/deskmuster
printf '%s\n%s\n' "$user" "$browser" > etc/deskmuster/desktop
chmod 644 etc/deskmuster/desktop
in_new /usr/bin/python3 -ISB "$lib/browser.py" || fail install
rm -f usr/share/applications/deskmuster-chromium.desktop
printf '%s\n' '[Desktop Entry]' Type=Application Name=Chromium "Exec=$kit/guest/open-chromium %U" Icon=chromium 'Categories=Network;WebBrowser;' > usr/share/applications/deskmuster-chromium.desktop
in_new install -D -m 644 "$kit/guest/office_files.py" "/usr/local/lib/python$py/dist-packages/office_files.py"
# The new system has no dependency on the old partition table, swap, network manager or boot loader.
printf '/dev/vda / ext4 noatime,nosuid,errors=remount-ro 0 1\ntmpfs /tmp tmpfs nosuid,nodev,size=1g 0 0\n' > etc/fstab
: > etc/crypttab
: > etc/machine-id
rm -rf etc/systemd/network
mkdir -p etc/systemd/network
printf '[Match]\nType=ether\n[Network]\nAddress=10.0.2.15/24\nGateway=10.0.2.2\nIPv6AcceptRA=no\nLinkLocalAddressing=no\n' > etc/systemd/network/00-dm.network
in_new /usr/bin/python3 -ISB "$lib/audit.py" install >&3
# These are the two directories exchanged on an update, unchanged for every account and browser.
for dir in "$kit/guest" "$lib"; do diff -qr --no-dereference "$dir" "$new$dir" || fail secure; done
cmp -s /usr/local/bin/desktop-session "$new/usr/local/bin/desktop-session" || fail secure
cd /
sync
umount -R "$new"
say done
