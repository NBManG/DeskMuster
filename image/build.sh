#!/usr/bin/env bash
# Builds a complete Debian 13 desktop system as a plain directory. No root, no Docker, no containers.
# Packages come from the official Debian archive and are checked by apt against Debian's own signing keys.
#   image/build.sh [target directory]        default: .build. Uses exactly the packages in packages.lock.
#   UPDATE=1 image/build.sh                  look for newer packages and write a new packages.lock
#   SETTINGS_ONLY=1 image/build.sh           repeat only setup.sh and vm.sh on the finished system
# Result: rootfs (the product) and rootfs-test (a copy of it with test.sh applied).
# KIT=<folder> reuses the dependencies from guest/fetch.sh. Always take our programs from this checkout.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
top=$(dirname "$here")
target=$(realpath -m "${1:-$top/.build}")
cache=$(realpath -m "${CACHE:-$top/.cache}")
suite=trixie
mirror=${MIRROR:-https://deb.debian.org/debian}
security=${SECURITY:-https://deb.debian.org/debian-security}
kit=$(realpath -m "${KIT:-$target/kit}")
# The only file trusted by its hash. Everything else is verified with the keys inside it.
keyring_deb=pool/main/d/debian-archive-keyring/debian-archive-keyring_2025.1_all.deb
keyring_sha=9ea7778e443144ca490668737a8ab22dd3e748bb99e805e22ec055abeb3c7fac

say() { printf '\n== %s\n' "$*"; }
for tool in bwrap apt-get dpkg-deb curl sha256sum tar; do
  command -v $tool >/dev/null || { echo "Missing: $tool (sudo apt install bubblewrap curl)"; exit 1; }
done
[ "$(id -u)" != 0 ] || { echo 'Run this as a normal user.'; exit 1; }
[ "$(dpkg --print-architecture)" = amd64 ] || { echo 'Only amd64 is supported.'; exit 1; }

umask 022
# A private user namespace in which this user appears as root, without network or host files.
within() {
  # /tmp and /run stay on the disk: on a tmpfs, inode numbers repeat between runs and confuse the saved owners.
  local volatile="--dir /tmp --dir /run"
  bwrap --unshare-user --unshare-pid --unshare-ipc --unshare-uts --unshare-net --uid 0 --gid 0 --cap-add ALL \
    --die-with-parent --hostname debian --bind "$root" / --dev /dev --proc /proc $volatile \
    --ro-bind "$cache/archives" /debs --ro-bind "$here" /image --ro-bind "$kit" /kit --ro-bind "$top/guest" /kit/guest \
    --ro-bind "$target/extra" /extra --ro-bind "$target/driver" /driver --clearenv \
    --setenv PATH "$1/usr/sbin:/usr/bin:/sbin:/bin" --setenv HOME /root --setenv LC_ALL C.UTF-8 \
    --setenv FAKEROOTDONTTRYCHOWN 1 --setenv DEBIAN_FRONTEND noninteractive --setenv DEBCONF_NONINTERACTIVE_SEEN true \
    --chdir / "${@:2}"
}
# fakeroot only remembers file owners for dpkg. The slow caches are skipped there and made once at the end.
# The saved state keeps the real owners, so that make-disk can write them into the disk image.
inside() { touch "$root/.owners"; within /image/skip: /usr/bin/fakeroot-sysv -i /.owners -s /.owners "$@"; }
settings() {
  say 'Settings, theme and fonts'
  mkdir -p "$root/debs" "$root/image" "$root/kit" "$root/extra" "$root/driver"
  inside env PATH=/usr/sbin:/usr/bin:/sbin:/bin sh -c "sh /image/setup.sh && sh /image/vm.sh" >> "$target/build.log" 2>&1 || { tail -30 "$target/build.log"; exit 1; }
  rmdir "$root/debs" "$root/image" "$root/kit" "$root/extra" "$root/driver"
}
# The test edition is a copy, so the product never had any of it. Copying inside fakeroot writes the owners down anew.
edition() {
  say 'Test edition'
  root=$target/rootfs-test; rm -rf "$root"; mkdir "$root"
  bwrap --unshare-user --unshare-pid --unshare-net --uid 0 --gid 0 --cap-add ALL --die-with-parent --bind "$target/rootfs" / --dev /dev --proc /proc \
    --tmpfs /tmp --bind "$root" /mnt --dir /tmp/src --ro-bind "$target/rootfs" /tmp/src --clearenv --setenv PATH /usr/sbin:/usr/bin --setenv LC_ALL C.UTF-8 --setenv FAKEROOTDONTTRYCHOWN 1 \
    /usr/bin/fakeroot-sysv -i /.owners -s /mnt/.owners cp -a /tmp/src/. /mnt/ 2>> "$target/build.log"
  mkdir -p "$root/debs" "$root/image" "$root/kit" "$root/extra" "$root/driver"
  printf '#!/bin/sh\nexit 101\n' > "$root/usr/sbin/policy-rc.d"; chmod 755 "$root/usr/sbin/policy-rc.d"
  inside sh /image/test.sh >> "$target/build.log" 2>&1 || { tail -30 "$target/build.log"; exit 1; }
  rmdir "$root/debs" "$root/image" "$root/kit" "$root/extra" "$root/driver"; rm "$root/usr/sbin/policy-rc.d"
}
mkdir -p "$target/extra"
# Both editions come from this one run. publish.sh puts this record beside each of them. Gone while a run is not finished.
rm -f "$target/made.json"; began=$(date --iso-8601=seconds); commit=$(git -C "$top" rev-parse HEAD); changed=$(git -C "$top" status --porcelain | wc -l)
made() { printf '{"commit": "%s", "uncommitted": %d, "began": "%s", "done": "%s"}\n' "$commit" "$changed" "$began" "$(date --iso-8601=seconds)" > "$target/made.json"; }
# publish.sh lists the licences from the very same kit and packages.
printf '%s\n' "$kit" "$cache" > "$target/used"
say 'Display driver'
"$here/driver/build.sh" "$target/driver" "$cache"
[ -d "$kit/opt/agent-site" ] || { say 'NOCA'; bash "$top/guest/fetch.sh" "$kit"; }
if [ "${SETTINGS_ONLY:-}" = 1 ]; then  # repeat the last step on a finished system, with no desktop running
  root=$target/rootfs
  settings
  edition
  made
  exit 0
fi
mkdir -p "$cache/lists/partial" "$cache/archives/partial" "$cache/etc/trusted" "$target"
root=$target/rootfs.new
rm -rf "$root"
mkdir "$root"

say 'Debian signing keys'
if [ ! -s "$cache/keyring.deb" ] || ! echo "$keyring_sha  $cache/keyring.deb" | sha256sum -c --quiet 2>/dev/null; then
  curl -fsSL --retry 3 -o "$cache/keyring.deb" "https://deb.debian.org/debian/$keyring_deb"
  echo "$keyring_sha  $cache/keyring.deb" | sha256sum -c --quiet
fi
rm -rf "$cache/keyring"
dpkg-deb -x "$cache/keyring.deb" "$cache/keyring"
keys=$cache/keyring/usr/share/keyrings/debian-archive-keyring.gpg
[ -e "$keys" ] || keys=$(ls "$cache"/keyring/usr/share/keyrings/debian-archive-keyring.* | head -1)

sources() {
  echo "deb [signed-by=$1] $mirror $suite main"
  echo "deb [signed-by=$1] $mirror $suite-updates main"
  echo "deb [signed-by=$1] $security $suite-security main"
}
sources "$keys" > "$cache/etc/sources.list"
: > "$cache/status"
cat > "$cache/etc/apt.conf" <<C
Dir::State "$cache";
Dir::State::Lists "$cache/lists";
Dir::State::status "$cache/status";
Dir::Cache "$cache";
Dir::Cache::archives "$cache/archives";
Dir::Etc::sourcelist "$cache/etc/sources.list";
Dir::Etc::sourceparts "/dev/null";
Dir::Etc::main "/dev/null";
Dir::Etc::parts "/dev/null";
Dir::Etc::preferences "/dev/null";
Dir::Etc::preferencesparts "/dev/null";
Dir::Etc::trusted "/dev/null";
Dir::Etc::trustedparts "$cache/etc/trusted";
APT::Architecture "amd64";
APT::Architectures "amd64";
APT::Install-Recommends "false";
APT::Sandbox::User "";
Acquire::Retries "3";
Acquire::Languages "none";
Debug::NoLocking "true";
C
export APT_CONFIG=$cache/etc/apt.conf
mapfile -t wanted < <(grep -v '^#' "$here/packages.txt")
# Resolves the set once. Every line: address, file name, size, SHA256 from Debian's signed lists.
uris() { apt-get -qq -y --print-uris -o Acquire::ForceHash=SHA256 -o Dir::Cache::archives="$cache/none" install '?essential' fakeroot "$@" 2>/dev/null | tr -d "'"; }
lock=$here/packages.lock     # which part it belongs to (base, desktop, test), address, file name, size, SHA256
if [ -n "${UPDATE:-}" ] || [ ! -s "$lock" ]; then
  say 'Package lists'
  apt-get -qq update
  mapfile -t extra < <(grep -v '^#' "$here/packages-test.txt")
  uris | sort -k2 > "$cache/of-base"; uris "${wanted[@]}" | sort -k2 > "$cache/of-product"; uris "${wanted[@]}" "${extra[@]}" | sort -k2 > "$cache/of-test"
  { echo "# $(date -u +%Y%m%dT%H%M%SZ)"
    awk 'FILENAME == ARGV[1] {base[$2]; next} FILENAME == ARGV[2] {product[$2]; next} {print ($2 in base ? "base" : $2 in product ? "desktop" : "test"), $0}' \
      "$cache/of-base" "$cache/of-product" "$cache/of-test"; } > "$lock"
fi
stamp=$(sed -n '1s/^# //p' "$lock")
grep -v '^#' "$lock" | cut -d' ' -f2- > "$cache/uris"
awk '$1 == "base" {print $3}' "$lock" > "$cache/base"
awk '$1 == "base" || $1 == "desktop" {print $3}' "$lock" > "$cache/chosen"
awk '{sub("SHA256:", "", $4); print $4 "  " $2}' "$cache/uris" > "$cache/sums"
say "Downloading $(awk '{s += $3} END {printf "%d MB", s / 1e6}' "$cache/uris")"
cd "$cache/archives"
sha256sum -c "$cache/sums" 2>/dev/null | awk -F': ' '$2 == "OK" {print $1}' | sort > "$cache/have" || true
# Large files come in pieces, because the archive is fast in total but slow per connection.
rm -rf "$cache/part"
mkdir "$cache/part"
awk -v part="$cache/part" 'FILENAME == ARGV[1] {have[$1]; next} $2 in have {next}
  {n = int($3 / 8000000) + 1; step = int($3 / n) + 1
   for (i = 0; i < n; i++) {end = (i + 1) * step - 1; if (end >= $3) end = $3 - 1
     print "url = \"" $1 "\"\noutput = \"" part "/" $2 "." sprintf("%03d", i) "\"\nrange = " i * step "-" end "\nnext"}}' \
  "$cache/have" "$cache/uris" | sed '$d' > "$cache/fetch"
if [ -s "$cache/fetch" ]; then
  # Debian removes old versions from its main address; the snapshot of the lock's date keeps them.
  curl -fsSIL -o /dev/null -Z --parallel-max 24 $(sed -n 's/^url = "\(.*\)"$/\1/p' "$cache/fetch" | sort -u) > /dev/null 2>&1 \
    || sed -i -E "s#https://deb.debian.org/(debian|debian-security)/#https://snapshot.debian.org/archive/\1/$stamp/#" "$cache/fetch"
  sed -i 's/^next$/next\nfail\nsilent\nshow-error\nlocation\nretry = 5\nretry-all-errors\nhttp1.1/' "$cache/fetch"
  curl -fsSL --http1.1 --retry 5 --retry-all-errors -Z --parallel-immediate --parallel-max 24 -K "$cache/fetch"
  for piece in "$cache"/part/*.000; do cat "${piece%.000}".* > "$cache/archives/$(basename "${piece%.000}")"; done
fi
rm -rf "$cache/part"
sha256sum -c --quiet "$cache/sums"
cd "$top"
rm -rf "$target/extra"; mkdir "$target/extra"
for deb in $(awk '$1 == "test" {print $3}' "$lock"); do cp "$cache/archives/$deb" "$target/extra/"; done
echo "$(wc -l < "$cache/chosen") packages"

say 'Unpacking the base system'
first=$(grep '^base-files_' "$cache/base")
for deb in "$first" $(grep -v '^base-files_' "$cache/base"); do
  dpkg-deb --fsys-tarfile "$cache/archives/$deb" | tar -x -C "$root" --no-same-owner --keep-directory-symlink
done

mkdir -p "$root/var/lib/dpkg/info" "$root/etc" "$root/debs" "$root/image"
: > "$root/var/lib/dpkg/status"
printf '#!/bin/sh\nexit 101\n' > "$root/usr/sbin/policy-rc.d"
chmod 755 "$root/usr/sbin/policy-rc.d"
say 'Installing the base system'
sed 's|^|/debs/|' "$cache/base" > "$root/base.list"
inside sh -c 'dpkg --force-unsafe-io --force-depends --install /debs/base-passwd_* && dpkg --force-unsafe-io --force-depends --install $(cat /base.list)' > "$target/build.log" 2>&1 \
  || { tail -30 "$target/build.log"; exit 1; }
say 'Installing the desktop'
sed 's|^|/debs/|' "$cache/chosen" > "$root/chosen.list"
inside sh -c 'dpkg --force-unsafe-io --force-depends --unpack $(cat /chosen.list) && dpkg --force-unsafe-io --configure -a && dpkg --audit' >> "$target/build.log" 2>&1 \
  || { tail -30 "$target/build.log"; exit 1; }
settings
inside sh -c 'rm -rf /tmp/* /tmp/.[!.]* /run/*; chmod 1777 /tmp /var/tmp'
rm -f "$root/usr/sbin/policy-rc.d" "$root/base.list" "$root/chosen.list"
printf 'Types: deb\nURIs: https://deb.debian.org/debian\nSuites: trixie trixie-updates\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.gpg\n' \
  > "$root/etc/apt/sources.list.d/debian.sources"
rm -rf "$target/rootfs"
mv "$root" "$target/rootfs"
say "Ready: $target/rootfs ($(du -sh "$target/rootfs" | cut -f1))"
edition
made
