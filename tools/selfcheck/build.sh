#!/bin/sh
# DL=<folder with zig/> sh tools/selfcheck/build.sh <folder>
# Tests the decisions, then makes one .exe, from Linux. Everything else stays in a temporary folder.
set -eu
here=$(cd "$(dirname "$0")" && pwd); zig=$(cd "$DL" && pwd)/zig/zig-x86_64-linux-0.17.1/zig; work=$(mktemp -d)
"$zig" cc -Wall -Werror "$here/decide_test.c" -o "$work/test" && "$work/test"
"$zig" rc "/fo$work/check.res" -- "$here/check.rc"
"$zig" cc -target x86_64-windows-gnu -municode -Os -s -Wall ${PRETEND:+-DPRETEND=$PRETEND} -Wl,--subsystem,windows "$here/check.c" "$work/check.res" -lcomctl32 -lshell32 -ladvapi32 -luser32 -o "$work/DeskMuster-check.exe"
mkdir -p "$1" && cp "$work/DeskMuster-check.exe" "$1/" && ls -l "$1/DeskMuster-check.exe"
