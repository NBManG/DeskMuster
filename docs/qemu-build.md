# Building QEMU for Windows

Run this cross-build on x86-64 Linux. It produces the two Windows programs
DeskMuster uses, their DLLs and three firmware files. It does not install
anything on the build host.

## Rebuild

We used Ubuntu 24.04 under WSL, GNU tar, gzip, xz, zstd, patch, curl,
GCC, make, pkg-config and gdbus-codegen from GLib 2.80.0. The script uses
`/usr/bin/python3` (3.12.3 here) with venv, pip, setuptools and wheel.
QEMU supplies Meson 1.12.0. The input list pins Ninja, LLVM-MinGW and the
MSYS2 CLANG64 libraries. Use a new, empty work directory on a Linux filesystem.
Avoid spaces in its name. Keep the archives in a separate directory.

```sh
work=$(mktemp -d)
archives="$HOME/deskmuster-qemu-inputs"
scripts/qemu/build.sh "$work" "$archives"
diff -u native/qemu.json "$work/qemu.json"
diff -u native/licenses/qemu-libraries.txt "$work/qemu-libraries.txt"
node scripts/parts.mjs "$work/qemu"
```

The first command that builds QEMU downloads missing archives. Pass
`--offline` as the third argument to build.sh to require local copies instead.
[inputs.json](../scripts/qemu/inputs.json) pins each file by SHA-256.
Keep the archives with the release, including the MSYS2 source packages.
They contain the upstream sources, patches and PKGBUILD files. The script
checks each recipe against the digest in the binary package's `.BUILDINFO`.
Package mirrors may retire a particular revision. Restore it from the archived
inputs if that happens.

For a version change, verify the detached signature using the release
signer's fingerprint on the [QEMU download page](https://www.qemu.org/download/).
We verified [11.2.0](https://download.qemu.org/qemu-11.2.0.tar.xz) against
[its signature](https://download.qemu.org/qemu-11.2.0.tar.xz.sig) before
recording the digest. Run two builds in fresh directories. Compare both
manifests, the library notices and `imports.json`. Review every change
before replacing the checked-in files or updating the [notice checksums](licenses.md).

## What the build includes

[build.sh](../scripts/qemu/build.sh) gives the full configure command.
[windows.patch](../scripts/qemu/windows.patch) keeps GIO on Windows without
requiring the Unix-only GIO extension, and makes Meson respect the disabled
DirectSound option. The build disables feature and device autodetection.
[devices.mak](../scripts/qemu/devices.mak) selects Q35, HPET and the virtio
devices used by [the keeper](../src/keeper/vm.ts) and
[the import helper](../src/keeper/own.ts). QEMU also enables the hardware
these devices require.

The only accelerator is WHPX. Display choices are none and peer-to-peer
D-Bus with Windows shared memory. The guest uses a TCP stream to quicksand-net,
a named pipe, stdio and a serial log. The block driver list permits file, raw
and qcow2 for writing, and VDI, VHDX and VMDK for reading. The importer opens
the original read-only in every format. The same driver restrictions apply
to qemu-img.

All firmware comes byte for byte from `pc-bios/` in the signed QEMU archive.
`bios-256k.bin` is SeaBIOS. Its source lives in `roms/seabios/` and the build
target in `roms/Makefile`. The option ROMs `kvmvapic.bin` and `linuxboot_dma.bin`
come with their sources in `pc-bios/optionrom/`.

[stage.py](../scripts/qemu/stage.py) walks both PE import tables recursively,
copies only the DLLs it reaches, and rejects unknown imports and unused entries.
It writes a per-file [manifest](../native/qemu.json) and the license texts
from the same packages. Check the Windows process modules too, since libraries
loaded at runtime can be absent from the PE imports.

## Windows check, 2026-12-28

Two offline builds in separate empty directories produced byte-identical
outputs for all 19 files, both manifests and the library notices.

We used the keeper without a host browser. Both runs used WHPX, two virtual
CPUs, 2 GiB of RAM, a fresh 40 GiB overlay on image 20261228-1 and a
1920 by 1080 desktop. The timer starts when the keeper receives the start
request and ends when the guest is ready. The display test opened a context
menu with the mouse, dismissed it with Escape and dragged a selection for
six seconds. CPU time includes the QEMU process only, with one busy core
counted as 100%.

| Windows build | First start | Restart | Frames/s | CPU |
| --- | ---: | ---: | ---: | ---: |
| Previous installer, 20261218 | 17.703 s | 14.669 s | 59.4 | 43.7% |
| This build | 14.769 s | 11.297 s | 59.9 | 32.0% |

These are single runs on a shared host. They check for a large regression
and do not establish a speedup. The live process loaded the same 11 library
DLLs found in the PE import graph. Neither check found JACK, Berkeley DB,
JBIG-KIT, TIFF or GDK Pixbuf.

We opened raw, qcow2, VDI, VHDX and VMDK test images made by the previous
build. A qcow2 snapshot survived creation, restoration, deletion and a disk
check. The full import used a Debian 13 desktop qcow2. It copied the disk,
downloaded packages through the guest network, completed the permission checks,
booted, displayed the desktop and shut down. The next boot applied the guest
pack and shut down cleanly. We did not run a two-hour soak or install a guest
from each of the other four formats.
