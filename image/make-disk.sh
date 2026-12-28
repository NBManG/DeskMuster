#!/usr/bin/env bash
# Turns the system directory into disk.raw, vmlinuz and initrd.img, with the owners recorded by fakeroot. No root.
#   image/make-disk.sh <build directory> <rootfs | rootfs-test> [size, default 12G]
set -euo pipefail
target=$(realpath "$1"); size=${3:-12G}; root=$target/$2
mkdir -p "$target/out"
cp "$root"/boot/vmlinuz-* "$target/out/vmlinuz"; cp "$root"/boot/initrd.img-* "$target/out/initrd.img"
# Include desktop defaults before any pack the keeper may append later.
top=$(cd "$(dirname "$0")/.." && pwd)
node "$top/image/desktop.mjs" "$target/out/initrd.img"
# The owners are only for this step. The list lies beside the system while the disk is written, so it does not get onto it.
[ -s "$root/.owners" ] || { echo "no $root/.owners"; exit 1; }
trap 'mv "$target/out/owners" "$root/.owners"' EXIT; mv "$root/.owners" "$target/out/owners"
rm -f "$target/out/disk.raw"; truncate -s "$size" "$target/out/disk.raw"
bwrap --unshare-user --unshare-pid --unshare-net --uid 0 --gid 0 --cap-add ALL --die-with-parent --bind "$root" / --dev /dev --proc /proc \
  --tmpfs /tmp --tmpfs /run --bind "$target/out" /mnt --dir /tmp/src --ro-bind "$root" /tmp/src --clearenv --setenv PATH /usr/sbin:/usr/bin --setenv LC_ALL C.UTF-8 \
  /usr/bin/fakeroot-sysv -i /mnt/owners mke2fs -q -F -t ext4 -L system -m 1 -d /tmp/src /mnt/disk.raw
[ -z "$(/usr/sbin/debugfs -R 'ls -p /' "$target/out/disk.raw" 2>/dev/null | grep -F '/.owners/')" ] || { echo '.owners is on the disk'; exit 1; }
ls -lsh "$target/out"
