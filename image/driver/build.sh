#!/usr/bin/env bash
# Builds the virtio-gpu module of the image's own kernel with wait-for-host.patch. No root, nothing installed on this computer.
#   image/driver/build.sh <folder> [cache of image/build.sh]      result: <folder>/virtio-gpu.ko.xz
# Why: X draws every picture into the same memory. The original driver waits for the host only when the buffer is exchanged, so a host that
# is a little late reads the next picture's beginning together with the old rest: a torn picture. With the patch every update waits
# until QEMU has read it (50 ms at most).
# A new kernel in packages.lock needs a new packages.lock here. The build stops when the versions differ.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); to=$(realpath -m "$1"); cache=$(realpath -m "${2:-$to/none}")
kernel=$(sed -n 's/.* linux-headers-\([^_]*-amd64\)_.*/\1/p' "$here/packages.lock")
grep -q "linux-image-$kernel" "$here/../packages.lock" || { echo "The image has another kernel than $kernel. Make a new $here/packages.lock."; exit 1; }
mkdir -p "$to/debs"; cd "$to"; root=$to/root; common=${kernel%-amd64}-common
stamp=$(sed -n '1s/^# //p' "$here/../packages.lock")
grep -v '^#' "$here/packages.lock" | while read -r url name _; do
  if [ -e "$cache/archives/$name" ]; then ln -sf "$cache/archives/$name" "debs/$name"
  elif [ ! -e "debs/$name" ]; then printf 'url = "%s"\noutput = "debs/%s"\n' "$url" "$name"; fi
done > fetch
if [ -s fetch ]; then
  curl -fsSL --retry 5 -Z --parallel-max 16 -K fetch \
    || { sed -i -E "s#https://deb.debian.org/(debian|debian-security)/#https://snapshot.debian.org/archive/\1/$stamp/#" fetch; curl -fsSL --retry 5 -Z --parallel-max 8 -K fetch; }
fi
grep -v '^#' "$here/packages.lock" | awk '{sub("SHA256:", "", $4); print $4 "  debs/" $2}' | sha256sum -c --quiet
rm -rf "$root"; mkdir "$root"
for deb in debs/base-files_* $(ls debs/*.deb); do dpkg-deb --fsys-tarfile "$deb" | tar -x -C "$root" --no-same-owner --keep-directory-symlink; done
ln -sf mawk "$root/usr/bin/awk"
mkdir "$root/work"; tar -xJf "$root"/usr/src/linux-source-*.tar.xz -C "$root/work" --strip-components=1 --wildcards '*/drivers/gpu/drm/virtio'
patch -d "$root/work" -p1 --fuzz=0 < "$here/wait-for-host.patch"
at=drivers/gpu/drm/virtio; mkdir -p "$root/usr/src/linux-headers-$common/$at"; cp "$root/work/$at/virtgpu_trace.h" "$root/usr/src/linux-headers-$common/$at/"
bwrap --unshare-all --uid 0 --gid 0 --die-with-parent --bind "$root" / --dev /dev --proc /proc --tmpfs /tmp --clearenv --setenv PATH /usr/sbin:/usr/bin --setenv LC_ALL C.UTF-8 \
  sh -ec "make -C /usr/src/linux-headers-$kernel M=/work/$at CONFIG_DRM_VIRTIO_GPU=m CONFIG_DRM_VIRTIO_GPU_KMS=y -j8 modules
          strip --strip-debug /work/$at/virtio-gpu.ko; xz -T1 --check=crc32 -f /work/$at/virtio-gpu.ko" > build.log 2>&1 || { tail -20 build.log; exit 1; }
cp "$root/work/$at/virtio-gpu.ko.xz" .; echo "$kernel" > kernel; rm -rf "$root"; ls -la "$to/virtio-gpu.ko.xz"
