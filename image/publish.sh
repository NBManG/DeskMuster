#!/usr/bin/env bash
# The built systems -> two versions of the image, each a folder with base.qcow2, vmlinuz, initrd.img and image.json.
#   image/publish.sh <folder> [version, default: date and time]     the test edition gets the version with -test behind it
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); build=${BUILD:-$(dirname "$here")/.build}; to=${1:?folder}; version=${2:-$(date +%Y%m%d-%H%M)}
[ -s "$build/made.json" ] || { echo 'build.sh did not finish'; exit 1; }
"$here/check.sh" "$build/rootfs"
# The licences of everything in the product edition. First, because it needs the packages from the cache, and because an image
# whose licences are not known must not come out at all. The image notes of the program are made from this file.
mapfile -t used < "$build/used"
python3 -I "$(dirname "$here")/scripts/image-notices.py" --kit "${used[0]}" --lock "$here/packages.lock" --archives "${used[1]}/archives" --version "$version" --out "$build/notices.json.gz"
for edition in '' -test; do
  "$here/make-disk.sh" "$build" "rootfs$edition" > /dev/null; out=$build/out
  /usr/sbin/e2fsck -fn "$out/disk.raw" > /dev/null 2>&1
  python3 -I "$here/qcow2.py" "$out/disk.raw" "$out/base.qcow2"
  python3 -I "$here/privacy.py" --archives "${used[1]}/archives" --guest "$build/rootfs$edition" "$out/disk.raw" "$out/base.qcow2" "$out/vmlinuz" "$out/initrd.img"
  rm "$out/disk.raw"
  python3 -I - "$out" "$version$edition" <<'P'
import hashlib, json, pathlib, sys
out = pathlib.Path(sys.argv[1])
def sha(p):
    with open(p, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()
(out / 'image.json').write_text(json.dumps(dict(v=1, version=sys.argv[2], append='root=/dev/vda rw quiet loglevel=3 console=ttyS0 console=tty0',
                                               sha256={n: sha(out / n) for n in ('base.qcow2', 'vmlinuz', 'initrd.img')}), indent=1) + '\n')
P
  mkdir "$to/$version$edition"          # never over an existing version: machines keep the image they were made from
  for f in vmlinuz initrd.img base.qcow2 image.json; do dd if="$out/$f" of="$to/$version$edition/$f" bs=1M status=none; done
  (cd "$to/$version$edition"; python3 -I -c 'import json; [print(h, "", n) for n, h in json.load(open("image.json"))["sha256"].items()]' | sha256sum -c --quiet)
  ls -l "$to/$version$edition"
done
# The two disks differ, so their hashes alone cannot show that they belong together. The same record goes into both folders.
python3 -I - "$build/made.json" "$to/$version" "$to/$version-test" <<'P'
import json, pathlib, sys
made, *folders = map(pathlib.Path, sys.argv[1:])
editions = {f.name: json.loads((f / 'image.json').read_text())['sha256'] for f in folders}
text = json.dumps({'v': 1, 'what': 'both made in one run of image/build.sh; the second is a copy of the first with image/test.sh applied', **json.loads(made.read_text()), 'editions': editions}, indent=1) + '\n'
for f in folders:
    (f / 'pair.json').write_text(text)
print(text)
P
# What the test edition has more, compared file by file in the finished trees.
python3 -I "$here/difference.py" "$build/rootfs" "$build/rootfs-test" > "$to/$version/pair-difference.json"; cp "$to/$version/pair-difference.json" "$to/$version-test/"
cp "$build/notices.json.gz" "$to/$version/"
if [ "${KEEP_CACHE:-}" != 1 ]; then python3 -I "$here/uncache.py" "$build"; fi
