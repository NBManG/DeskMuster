# Build a DeskMuster system image

The built-in computer runs Debian 13 amd64 with Xfce, Chromium and LibreOffice.
These instructions produce local files. The desktop demo and unit tests do not
require an image build.

## Prepare a Linux build directory

Use a Git checkout on an amd64 Debian or Ubuntu filesystem, including WSL2.
Run as a regular user. You need working unprivileged user namespaces, Bubblewrap,
apt, dpkg, curl, Git, uv, Node.js 24, ripgrep, Python 3.11 or newer, e2fsprogs, tar and standard GNU tools.
Use a filesystem that supports hard links, sparse files and executable bits.
Leave space for package downloads, two root trees and the intermediate disk.

From the repository root, choose a new version and an empty output location.

```sh
mkdir -p out/images
image/build.sh
image/check.sh .build/rootfs
image/publish.sh out/images
```

Despite its name, `publish.sh` only writes local image directories. The default
version is a timestamp. Pass a second argument for an explicit version.
Use a fresh version every time. An existing computer can still depend on the exact
contents of an older base.

## What the build does

- [build.sh](build.sh) verifies packages against [packages.lock](packages.lock), prepares a private filesystem and uses [guest/fetch.sh](../guest/fetch.sh) to fetch the pinned NOCA source and Python dependencies. The `KIT` variable can point to a previously prepared dependency directory.
- [driver/build.sh](driver/build.sh) builds the matching virtio-gpu module with [a small patch](driver/wait-for-host.patch) that waits for the host to read a frame. Keep both package locks in sync when changing the kernel.
- [check.sh](check.sh) checks the product filesystem for test helpers, unexpected privileges and configuration errors. The test edition is a separate copy with its own helpers.
- [publish.sh](publish.sh) generates license notices from the same package cache and kit, creates the disk with recorded file owners, checks the filesystem and writes the image descriptor and hashes.

The product directory contains `base.qcow2`, `vmlinuz`, `initrd.img` and `image.json`.
Keep `notices.json.gz` and the build and difference records alongside it.
The directory with the `-test` suffix is for isolated testing only. SSH access is
disabled there by default. To opt in, supply your own disposable public key as
`image/test/key.pub` before building. Never put the private half in the repository
or use the test edition for a release.

## Check for local data

Set `DESKMUSTER_IMAGE_PRIVATE` to a text file outside the checkout with one
extra identifier per line. Include internal workspace and project names,
aliases and build email addresses. Do not put credentials in this list. The
scanner automatically includes the current account, home and checkout paths,
and Git email.

[The privacy check](privacy.py) runs before either disk leaves the build
directory. It checks the raw filesystem, the qcow2 file and both boot files.
It also rejects arbitrary email addresses in DeskMuster's guest files. Debian
and Python packages retain their original copyright and maintainer notices.

Three files in the product and eleven additional OpenSSH executables in the
test edition contain strings that look like credentials. The check
compares each file with its counterpart in a checksum-verified package and
with the file in the finished filesystem. Both disk formats must have exactly
the expected matching blocks, offsets and counts. New versions of those
libraries may require a review. The scan prints no matching strings.

## Rebuilds

`SETTINGS_ONLY=1 image/build.sh` repeats setup on an existing build. Use
`UPDATE=1 image/build.sh` only for a deliberate package update and review the
lockfile changes. Preserve the exact package versions, source releases, patches,
driver sources and build instructions for any distributed image.

For changes limited to selected guest files, see [guest packs](guest-pack/README.md).
For disks that already contain an operating system, see [importing an image](../docs/own-image.md).
