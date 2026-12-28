#!/bin/bash
# Run on x86-64 Linux. Use a fresh directory for every build.
set -euo pipefail
if [[ $# -lt 2 || $# -gt 3 || ( $# == 3 && $3 != --offline ) ]]; then
    echo "Usage: $0 WORK ARCHIVES [--offline]" >&2
    exit 2
fi
here=$(cd "$(dirname "$0")" && pwd -P)
mkdir -p "$1" "$2"
export T=$(realpath "$1")
archive=$(realpath "$2")
cd "$T"
if [[ -n $(ls -A) || "$T" == *[[:space:]]* ]]; then
    echo 'Use an empty build directory with no whitespace in its path.' >&2
    exit 2
fi
/usr/bin/python3 -I "$here/prepare.py" "$archive" "${@:3}"
patch --fuzz=0 -p1 -d src < "$here/windows.patch"
cp "$here/devices.mak" src/configs/devices/x86_64-softmmu/default.mak

export PATH="$T/ninja:$T/llvm/bin:/usr/bin:/bin"
export PKG_CONFIG="$here/win-pkg-config"
export SOURCE_DATE_EPOCH=1797552000 LC_ALL=C.UTF-8 PYTHONNOUSERSITE=1
unset CFLAGS CXXFLAGS CPPFLAGS LDFLAGS PYTHONPATH PKG_CONFIG_PATH
mkdir build
cd build
../src/configure --cross-prefix=x86_64-w64-mingw32- --target-list=x86_64-softmmu \
    --without-default-features --without-default-devices --disable-download \
    --disable-docs --disable-werror --disable-debug-info --disable-qom-cast-debug \
    --disable-tcg --disable-dsound --enable-system --enable-tools --enable-whpx \
    --enable-gio --enable-pixman --enable-dbus-display \
    --enable-vdi --enable-vhdx --enable-vmdk \
    --block-drv-rw-whitelist=file,raw,qcow2 --block-drv-ro-whitelist=vdi,vhdx,vmdk \
    --enable-block-drv-whitelist-in-tools \
    --extra-ldflags=-Wl,--no-insert-timestamp --extra-cflags="-ffile-prefix-map=$T=."
ninja -j8 qemu-img.exe qemu-system-x86_64.exe
cd ..
python3 -I "$here/stage.py"
