# Third-party notices

The Windows installer includes `THIRD-PARTY-NOTICES`. Use
`DESKMUSTER_PUBLIC=1 npm run package` for a public build. Packaging stops if
[the review list](../native/licenses/gaps.json) has any entries. Internal builds
list pending items at the top of the notices. An empty list does not replace
the release review. Check the project license and make the corresponding
source and build instructions available alongside the binaries.

## Windows files

- [scripts/build.mjs](../scripts/build.mjs) records the npm modules that
  contributed bytes to the Vite and esbuild bundles in `out/bundled.json`.
  [scripts/notices.ts](../scripts/notices.ts) reads that list after electron-builder
  has copied the application files. It checks package versions, file digests and
  license texts. The notices include Electron, Chromium, npm packages, Lucide
  and Feather icons, IBM Plex Sans SC, quicksand-net and its Go dependencies,
  native modules, QEMU and the guest image.
- The application and tray icons come from `scripts/icons.mjs`. The native
  modules use `native/screen.c` and `native/load.c`. The Zig and MinGW notices
  came from the [Zig 0.17.1](https://ziglang.org/download/) toolchain.
  The [NSIS 3.0.4.1](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis-3.0.4.1)
  text came from electron-builder's cache. Check the digest of `elevate.exe`
  against that cache when changing versions.
- [Build QEMU](qemu-build.md) from the pinned source archive. Keep the source
  archives, patches, build scripts and [runtime manifest](../native/qemu.json)
  together. The [library notices](../native/licenses/qemu-libraries.txt) identify
  each DLL, its package, the matching source archive and the firmware.

Only after reviewing changes to the upstream material, run
`node scripts/notices.ts --record release/win-unpacked` and inspect the
[checksum diff](../native/licenses/checksums.json). Ordinary builds verify
the recorded hashes and never refresh them.

## Guest image

Keep the product image's `image/packages.lock`, driver sources and patches,
kit, signed Debian repository metadata and matching package cache. Before
discarding the build cache, run

```sh
python3 -I scripts/image-notices.py --kit "$KIT" --lock "$IMAGE/image/packages.lock" \
  --archives "$CACHE/archives" --version "$VERSION" --out native/licenses/image.json.gz
```

Save the inventory with `pair.json`. Check the image version and digests,
then update the copy in this repository and its checksum. For a separately
verified Python license, pass `--extra DIR` with the text at
`DIR/lowercase-name@version/LICENSE`. Internal builds accept a missing item
only when the package, version and reason match the review list exactly.

## Find the source for a Debian package

Use the inventory for the image you downloaded. The installer includes it in
`THIRD-PARTY-NOTICES`. From the matching source checkout, extract the same text
with Python.

```sh
python3 -c 'import gzip,json; print(json.load(gzip.open("native/licenses/image.json.gz"))["notices"])' > notices.txt
```

Find the installed package name and version. Each row gives the corresponding
source package name and version, which may differ from the binary package.
Follow the first link in that row to [Debian Snapshot](https://snapshot.debian.org/).
Download the `.dsc` file and every source file listed in it into the same
directory. Use `dpkg-source -x path/to/package.dsc` to unpack the source
including Debian's patches. See the [Debian guide to source packages](https://www.debian.org/doc/manuals/debian-handbook/sect.source-package-structure.en.html).
The second link points to the archived repository at build time.

The inventory excludes test-only software, imported systems and packages
installed later. The guest keeps package notices in
`/usr/share/doc/PACKAGE/copyright`. The display driver entry links to the
kernel source, patches, build script and dependency lock. The release step
checks that the selected image matches the inventory.
