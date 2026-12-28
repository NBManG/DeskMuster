#!/bin/bash
# Runs ONLY inside the disposable test VM. vdc is an enlarged copy of the official partitioned cloud disk.
set -Eeuo pipefail
export LC_ALL=C.UTF-8 PATH=/usr/sbin:/usr/bin:/sbin:/bin
exec >/dev/ttyS0 2>&1
modprobe virtio_console
udevadm settle
exec 3<>/dev/virtio-ports/dm.import
trap 'echo "line $LINENO failed"; echo "fail root" >&3' ERR
desktop=xfce
echo ready >&3
[ "$(blockdev --getro /dev/vdb)" = 1 ]
[ "$(blockdev --getsize64 /dev/vdc)" = 5368709120 ]
parted -s -f /dev/vdc print
dev=$(blkid -t TYPE=ext4 -o device /dev/vdc[0-9]* | head -1)
[ -b "$dev" ]
if [ "$desktop" = none ]; then echo 'system ubuntu 24.04' >&3; else echo 'system debian 13' >&3; fi
echo desktop >&3
echo 'users office' >&3
read -r login <&3
test "$login" = office
echo 'need 4294967296' >&3
read -r go <&3
test "$go" = copy
parted -s -f /dev/vdc resizepart "${dev#/dev/vdc}" 100%
udevadm settle
e2fsck -fp "$dev" || test "$?" = 1
resize2fs "$dev"
mkdir /mnt/new
mount "$dev" /mnt/new
cd /mnt/new
echo install >&3
if [ "$desktop" = none ]; then
  grep -q '^VERSION_ID="24.04"' usr/lib/os-release
else
  grep -q '^VERSION_ID="13"' usr/lib/os-release
  modprobe virtio_net
  udevadm settle
  nic=$(ls /sys/class/net | grep -v '^lo$' | head -1)
  ip link set "$nic" up
  ip address replace 10.0.2.15/24 dev "$nic"
  ip route replace default via 10.0.2.2
  rm -f etc/resolv.conf
  echo 'nameserver 10.0.2.3' > etc/resolv.conf
  mount --rbind /dev dev
  mount --make-rslave dev
  mount -t proc proc proc
  mount -t sysfs sysfs sys
  mount -t tmpfs tmpfs run
  printf '#!/bin/sh\nexit 101\n' > usr/sbin/policy-rc.d
  chmod 755 usr/sbin/policy-rc.d
  echo 'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://deb.debian.org/debian trixie main' > run/dm.list
  apt() { chroot . /usr/bin/env -i PATH="$PATH" LC_ALL=C.UTF-8 DEBIAN_FRONTEND=noninteractive apt-get -o Dir::Etc::sourcelist=/run/dm.list -o Dir::Etc::sourceparts=- -o Acquire::Retries=1 -o Acquire::http::Timeout=20 "$@" 3>&-; }
  apt update -o APT::Update::Error-Mode=any
  if [ "$desktop" = gnome ]; then
    apt install -y --no-install-recommends gnome-session gnome-shell gdm3 nautilus xserver-xorg-core dbus-user-session sudo
    test -x usr/bin/gnome-shell && test ! -e usr/bin/xfwm4 || exit 1
  else
    apt install -y --no-install-recommends xfce4 lightdm xserver-xorg-core dbus-user-session sudo
  fi
  apt clean
  rm -f usr/sbin/policy-rc.d
fi
mkdir -p etc/sudoers.d
chroot . groupadd -f sudo
chroot . useradd -m -U -G sudo,disk -s /bin/bash office
echo 'office ALL=(ALL) NOPASSWD: ALL' > etc/sudoers.d/office
chmod 440 etc/sudoers.d/office
mkdir -p home/office/work
echo preserved > home/office/work/kept.txt
chroot . chown -R office:office /home/office/work
echo secure >&3
df -h .
cd /
sync
umount -R /mnt/new
echo done >&3
