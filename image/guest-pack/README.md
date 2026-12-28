# Guest packs

A guest pack updates selected files inside an existing computer without replacing its
base image. The desktop installer carries the pack. To build and test one from the
repository root, run the following commands.

```sh
node scripts/guest-pack.mjs vendor/guest-pack
bash image/tests/guest_pack.sh
bash image/tests/folders.sh
bash image/tests/compile.sh
```

[The builder](../../scripts/guest-pack.mjs) creates a cpio archive and a JSON
descriptor with file digests and compatible initrd hashes. Review [list.json](list.json)
and [fits.json](fits.json) when you change a guest file or ship a new base image.

Guest pack `d086f6a851a7d990` supports image `20261228-2` and the earlier initrds
listed in `fits.json`. It installs `guest/submissions.json` alongside `dialogs.py`
so existing computers can use the same submission rules as the host.

At startup the [keeper](../../src/keeper/pack.ts) appends a compatible pack to a
private copy of the initrd. A damaged, oversized or incompatible pack is skipped.
Before systemd starts, the guest stages and checks the files, then renames them into
place. If a boot fails, the keeper can retry with the original initrd. That doesn't
undo files already written to the computer's disk.

Compare the guest version in the hello response with the expected pack version
when investigating a mismatch. For larger system changes, [rebuild the image](../README.md).

## Desktop language

The keeper records the app language in `machine.json` when it creates a computer.
On each boot, it passes that language and the current host time zone as
`dm.language` and `dm.timezone`. Older computers default to Chinese. Imported
desktops keep their own language and time zone.

New images include en_US.UTF-8. Earlier images use C.UTF-8 with the same
fonts. The initrd carries a small set of desktop defaults for a first English
boot without an update. It contains no guest programs. A pack appended by
the keeper takes precedence, and fallback boots leave applied updates alone. The desktop
service runs [the setup script](../../guest/english_desktop.py) as the desktop
user before Xfce starts. It writes XDG paths, bookmarks, shortcuts and Office
defaults once. The marker in `~/.config/deskmuster-english` keeps later boots
from undoing user edits. Tasks can still use either language on either desktop.
