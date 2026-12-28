# Updates and releases

## Updating an installed copy

The release build checks for a new version at startup. With periodic checks enabled,
it checks again every six hours. A notification opens the [GitHub release page](https://github.com/NBManG/DeskMuster/releases).
Download the installer and run it yourself. The app does not silently replace itself.

The first computer needs the system image. DeskMuster checks the release manifest,
downloads the requested image parts and verifies their sizes and SHA-256 digests.
Existing computers keep the base they were created with. A compatible [guest pack](../image/guest-pack/README.md)
can update selected guest programs at boot.

## Storing computers on another drive

Set `DESKMUSTER_DATA` to an absolute path on a local drive before starting DeskMuster
to store the entire workspace there, including the downloaded image. Use a folder
that only you can write to. An empty folder opens a new workspace. Changing this
setting does not move existing computers or tasks. Quit DeskMuster before switching
folders and use the same path each time you start it.

The public installer ignores development overrides, including `DESKMUSTER_IMAGES`.
It uses its own copy of QEMU, the network helper and the guest pack.

## Building release assets

Use a clean checkout of the intended release. Use Linux with Python 3.11 or later and the Windows packaging tools. Keep the signing material outside the checkout and the output directory.
Running the app from source does not require release credentials.

1. Build [QEMU](qemu-build.md) and keep the 23 input archives. Run `node scripts/parts.mjs <work-dir>/qemu` to prepare the Windows components under `vendor/`. The network component is downloaded separately and verified.
2. Build the [product image](../image/README.md). Keep its notices and matching source materials. Never distribute the test edition.
3. Check the version, the pinned image in `native/release-image.json` and the verification material for this release. Review the [third-party notices](../THIRD_PARTY_NOTICES).
4. Run `npm run verify` and `node scripts/privacy.mjs`. For a release build, run the following on the authorized signing machine.

```sh
npm run release:assets -- "$IMAGE_DIR" "$NEW_OUTPUT_DIR" "$QEMU_ARCHIVES"
```

Set `IMAGE_DIR` to the product image directory, `NEW_OUTPUT_DIR` to a new path and
`QEMU_ARCHIVES` to the directory of inputs used by `scripts/qemu/build.sh`.
To reuse the exact same image, append the path to the previous signed manifest. Keep any release that supplies those image parts available.
The output directory must be new. This command prepares local files. Review them
before publishing anything.

The source bundle for `DeskMuster-0.2.0-setup.exe` is
[`DeskMuster-0.2.0-qemu-source.tar`](https://github.com/NBManG/DeskMuster/releases/download/v0.2.0/DeskMuster-0.2.0-qemu-source.tar).
It includes the 23 inputs for QEMU 11.2.0, `scripts/qemu`, the build guide,
`native/qemu.json` and the library notices. Compare the installer SHA-256 in
`SOURCE.txt` with the file you plan to distribute. Publish both assets together.

## What to check

- Test installation, initial image download, a stopped and resumed download and an upgrade on a disposable Windows account. Run `node scripts/apart.mjs` against the packaged app before distribution and check the installer warning.
- Check that the tag is `v` followed by the package version. The versioned manifest belongs at `releases/download/v<version>/<version>.json`. The update check uses `releases/latest/download/latest.json`.
- Keep the named installer, manifest, referenced image parts, checksums, notices and corresponding sources together. Check the links and the manifest signature from a clean machine.
- Release signing protects the manifest. The Windows installer has no Authenticode signature. Say so on the release page.
