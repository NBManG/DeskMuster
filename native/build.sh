#!/bin/sh
# DL=<folder with zig/ and node/> native/build.sh [screen] [load]
# Cross-compiles the Windows modules from Linux with Zig. No Visual Studio needed.
set -e
here=$(cd "$(dirname "$0")" && pwd); dl=${DL:?}
for name in ${@:-screen load}; do
  "$dl"/zig/zig-x86_64-linux-0.17.1/zig cc -target x86_64-windows-gnu -shared -O2 -Wall -Wno-unused-value -Wno-misleading-indentation -DNAPI_VERSION=8 \
    -I "$dl/node/node-v24.17.0/include/node" "$here/$name.c" -lws2_32 -o "$here/$name.node"
  rm -f "$here/$name".pdb "$here/$name".lib; ls -la "$here/$name.node"
done
