#!/usr/bin/env bash
# Set up Chinese XDG folders in a temporary home directory.
set -u; cd "$(dirname "$0")/../.."; S=$PWD/image/guest-pack/files/usr/local/lib/deskmuster/folders; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT; bad=0
. image/tests/folders-zh.sh
ok() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 expected $3, got $2"; bad=1; fi; }
mkdir -p "$t/.config/gtk-3.0" "$t/$downloads" "$t/$desktop"; echo mine > "$t/$downloads/own.txt"; D=$t/.config/user-dirs.dirs M=$t/.config/gtk-3.0/bookmarks
printf '%s\n' "$desktop_setting" 'XDG_DOCUMENTS_DIR="$HOME/work"' 'XDG_DOWNLOAD_DIR="$HOME"' 'XDG_PICTURES_DIR="$HOME"' 'XDG_MUSIC_DIR="$HOME"' > "$D"; echo "file://$t/work $work_label" > "$M"
go() { HOME=$t LC_ALL=C dash "$S"; }; dirs() { (. "$D"; echo "$XDG_DESKTOP_DIR $XDG_DOCUMENTS_DIR $XDG_DOWNLOAD_DIR $XDG_PICTURES_DIR $XDG_MUSIC_DIR" | sed "s#$HOME#~#g"); }
export HOME=$t; go; ok 'create four folders' "$(cd "$t"; ls -d $downloads $documents $pictures $desktop | wc -l)" 4; ok 'preserve existing files' "$(cat "$t/$downloads/own.txt")" mine; ok 'set XDG paths' "$(dirs)" "$expected_dirs"
ok 'set sidebar bookmarks' "$(python3 -I -c 'import sys,urllib.parse as u; print(" ".join(u.unquote(l.split()[0]).rsplit("/",1)[1]+"="+l.split()[1] for l in open(sys.argv[1])))' "$M")" "$expected_marks"
head -1 "$M" > "$M.2"; mv "$M.2" "$M"; rmdir "$t/$pictures"; sed -i "$edit_music" "$D"; go
ok 'keep custom paths and removed bookmarks, recreate missing folders' "$(wc -l < "$M") $(dirs) $(ls -d "$t/$pictures" | wc -l)" "$updated_dirs"; ok 'leave no temporary files' "$(find "$t" -name '*.new')" ''
exit $bad
