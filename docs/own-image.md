# Import a Debian image

Start with a copy of a disk you trust. Sign out of accounts, remove sensitive files,
then shut down the original computer cleanly. An imported computer uses an existing
account and can see its files and signed-in sessions. Keep a separate backup.

## Check the disk

- Use an installed Debian 13 amd64 system with systemd, apt and Python 3.13. Ubuntu and Windows guests are unsupported.
- Keep the system and home directories on the same unencrypted ext4 filesystem. Use a local account with its own group and home directory under `/home`.
- Choose a self-contained qcow2, VHDX, VDI, single-file sparse VMDK or raw IMG. An installer ISO, encrypted disk, snapshot chain, external data file or split disk won't work. Consolidate snapshots in the original VM software first.

## Create the computer

1. Select **New computer**, then **My own disk image**. On first launch you can also select **Use my own disk image**.
2. Choose the file and check the selected path. Leave space for a writable copy and for the built-in system files used during setup.
3. Select **Create** and follow the setup task. Leave the original file in place until setup finishes. The installer may need to download additional Debian packages.

DeskMuster reads the original disk and prepares a separate copy. Setup installs the
guest service, switches the desktop to Xfce and removes administrator access from
the working account in the copy. Some existing services and startup customizations
can prevent the checks from passing.

If setup stops, read the failing step before retrying. Fix the source in the original
VM software, shut it down and import a clean copy. Use the built-in image if you
can't meet the checks. The checks cannot make a malicious guest trustworthy.

See [the import code](../src/keeper/own.ts), [guest setup](../guest/own) and [privacy guide](privacy.md).
