#!/usr/bin/env bash
# Install the guest pack into a temporary root.
set -u; cd "$(dirname "$0")/../.."; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT; bad=0
ok() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 expected $3, got $2"; bad=1; fi; }
r=$t/root; mkdir -p "$r"/{usr,proc,dev,run/files,opt/kit,etc/a,home/user}; for l in bin lib lib64 sbin; do ln -s "usr/$l" "$r/$l"; done; cp image/guest-pack/run "$r/run/run"
echo mine > "$r/home/user/own.txt"; echo old1 > "$r/opt/kit/one.py"; echo keep > "$r/etc/a/other.conf"; echo v1 > "$r/run/version"
put() { printf '%s\n' "$2" > "$r/run/files/$1"; echo "$(sha256sum < "$r/run/files/$1" | cut -d' ' -f1) $3 $1 $4"; }
{ put one new1 644 /opt/kit/one.py; put two new2 755 /etc/b.d/two.conf; put v v1 644 /opt/kit/pack.txt; } > "$r/run/list"
go() { unshare -rm sh -c 'mount --rbind /usr "$0/usr" && exec chroot "$0" /bin/sh /run/run "$@"' "$r" "$@" 2>&1; }
all() { (cd "$r"; for f in opt/kit/one.py etc/b.d/two.conf opt/kit/pack.txt; do [ -f $f ] && echo "$(cat $f)$(stat -c :%a $f)" || echo none; done) | paste -sd' '; }
ok 'install all files on first boot' "$(go)" 'ok v1, 3 written'; ok 'contents and modes' "$(all)" 'new1:644 new2:755 v1:644'
ok 'skip unchanged files' "$(go)" 'ok v1, 0 written'
echo old1 > "$r/opt/kit/one.py"; echo half > "$r/opt/kit/one.py.deskmuster-new"; echo x > "$r/opt/kit/pack.txt"; ok 'resume interrupted installation' "$(go) $(all)" 'ok v1, 2 written new1:644 new2:755 v1:644'
chmod 600 "$r/opt/kit/one.py"; ok 'repair file permissions' "$(go) $(all)" 'ok v1, 1 written new1:644 new2:755 v1:644'
echo old1 > "$r/opt/kit/one.py"; echo old2 > "$r/etc/b.d/two.conf"; echo rot >> "$r/run/files/two"; ok 'reject a damaged pack before writing' "$(go) $(all)" 'old: damaged: two old1:644 old2:755 v1:644'
ok 'clean up temporary files' "$(find "$r" -path "$r/usr" -prune -o -name '*.deskmuster-new' -print)" ''; ok 'preserve unrelated files' "$(cat "$r/home/user/own.txt" "$r/etc/a/other.conf" | paste -sd' ')" 'mine keep'
{ put en-locale 'LANG=C.UTF-8' 644 /etc/default/locale
  put flags '--lang=zh-CN' 644 /etc/chromium.d/deskmuster
  put policy '"DownloadDirectory": "/home/user/work"' 644 /etc/chromium/policies/managed/deskmuster.json
  put folders 'ExecStartPre=-/bin/sh /usr/local/lib/deskmuster/folders' 644 /etc/systemd/system/desktop.service.d/folders.conf; } > "$r/run/list"
cp image/guest-pack/account-zh "$r/run/account-zh"
cp "$r/run/account-zh" "$r/etc/passwd"
ok 'legacy boot skips English files' "$(go)" 'ok v1, 3 written'
ok 'preserve the original display name' "$(cat "$r/etc/passwd")" "$(cat "$r/run/account-zh")"
ok 'keep the original Chromium language' "$(cat "$r/etc/chromium.d/deskmuster")" '--lang=zh-CN'
ok 'English boot updates both services and the browser' "$(go en America/New_York)" 'ok v1, 4 written'
expected=C.UTF-8
if locale -a | grep -iqx 'en_US[.]utf8'; then expected=en_US.UTF-8; fi
ok 'select the installed English locale' "$(cat "$r/etc/default/locale")" "LANG=$expected"
ok 'localize the default menu profile' "$(cat "$r/etc/passwd")" 'user:x:1000:1000:User:/home/user:/bin/bash'
sed -i 's/:User:/:Office:/' "$r/etc/passwd"
ok 'select English Chromium' "$(cat "$r/etc/chromium.d/deskmuster")" '--lang=en-US'
ok 'use Downloads' "$(cat "$r/etc/chromium/policies/managed/deskmuster.json")" '"DownloadDirectory": "/home/user/Downloads"'
ok 'initialize English folders as the desktop user' "$(cat "$r/etc/systemd/system/desktop.service.d/folders.conf")" 'ExecStartPre=-/usr/bin/python3 -IB /opt/noca-kit/guest/english_desktop.py'
ok 'set the time zone' "$(readlink "$r/etc/localtime")" '/usr/share/zoneinfo/America/New_York'
ok 'skip unchanged English files' "$(go en Europe/London)" 'ok v1, 0 written'
ok 'preserve a custom display name' "$(cat "$r/etc/passwd")" 'user:x:1000:1000:Office:/home/user:/bin/bash'
go en ../etc/passwd >/dev/null
ok 'change zones on reboot and ignore invalid zone paths' "$(cat "$r/etc/timezone")" 'Europe/London'
mkdir -p "$r/etc/deskmuster"
printf 'alice\n/usr/lib/chromium/chromium\n' > "$r/etc/deskmuster/desktop"
download=$(python3 -I -c 'import json, sys; print(json.load(sys.stdin)["DownloadDirectory"].split("/")[-1])' < image/guest-pack/files/etc/chromium/policies/managed/deskmuster.json)
{ put flags '--user-data-dir=/home/user/.config/chromium-desk' 644 /etc/chromium.d/deskmuster
  put policy "/home/user/$download" 644 /etc/chromium/policies/managed/deskmuster.json; } > "$r/run/list"
ok 'keep the imported account' "$(go)" 'ok v1, 2 written'
ok 'use its browser profile and download folder' "$(cat "$r/etc/chromium.d/deskmuster" "$r/etc/chromium/policies/managed/deskmuster.json" | paste -sd' ')" "--user-data-dir=/home/alice/.config/chromium-desk /home/alice/$download"
ok 'keep imported settings even when the app is in English' "$(go en Africa/Cairo)" 'ok v1, 0 written'
ok 'leave the imported time zone alone' "$(cat "$r/etc/timezone")" 'Europe/London'
echo bad >> "$r/run/files/policy"
ok 'verify before rewriting paths' "$(go)" 'old: damaged: policy'
chmod 666 "$r/etc/deskmuster/desktop"
ok 'reject writable account settings' "$(go)" 'old: unsafe desktop settings'
chmod 644 "$r/etc/deskmuster/desktop"
mv "$r/etc/deskmuster/desktop" "$r/etc/deskmuster/real"
ln -s real "$r/etc/deskmuster/desktop"
ok 'reject symlinked account settings' "$(go)" 'old: unsafe desktop settings'
mv -f "$r/etc/deskmuster/real" "$r/etc/deskmuster/desktop"
echo '../bad' > "$r/etc/deskmuster/desktop"
ok 'reject invalid account names' "$(go)" 'old: invalid desktop account'
exit $bad
