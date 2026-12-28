#!/bin/sh
# DL=<folder with zig/ and node/> native/test.sh [a different screen.c]     Runs screen_test.c on Windows, from WSL. No window, no machine, about half a minute.
set -e
here=$(cd "$(dirname "$0")" && pwd); dl=${DL:?}; from=$(realpath "${1:-$here/screen.c}"); to=$(mktemp -d "$(wslpath "$(cd /mnt/c && cmd.exe /c 'echo %TEMP%' | tr -d '\r')")/dm-screen-XXXXXX")
cp "$from" "$to/screen.c"; cp "$here/screen_test.c" "$to/"
"$dl"/zig/zig-x86_64-linux-0.17.1/zig cc -target x86_64-windows-gnu -O1 -g -Wall -Wno-unused -Wno-unused-value -Wno-misleading-indentation -DNAPI_VERSION=8 \
  -fsanitize=signed-integer-overflow,bounds,object-size -fsanitize-trap=all -I "$dl/node/node-v24.17.0/include/node" "$to/screen_test.c" -lws2_32 -o "$to/test.exe"
cd "$to"; code=0; for seed in 1 ${SEEDS:-2 3}; do for part in 1 2 3 4 5; do ./test.exe $part $seed || code=1; done; done; cd /; rm -r "${to:?}"; exit $code
