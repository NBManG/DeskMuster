#!/bin/sh
# Runs inside the new system, offline. Can be repeated.
set -e
. /image/desktop-zh.sh
localedef -i zh_CN -f UTF-8 zh_CN.UTF-8 2>/dev/null || true
locale -a | grep -qi zh_CN.utf8
localedef -i en_US -f UTF-8 en_US.UTF-8
locale -a | grep -qi en_US.utf8
printf 'LANG=zh_CN.UTF-8\nLANGUAGE=zh_CN:zh\n' > /etc/default/locale
ln -sf /usr/share/zoneinfo/Asia/Singapore /etc/localtime
echo Asia/Singapore > /etc/timezone
echo debian > /etc/hostname
printf '127.0.0.1 localhost linux-1 linux-2 debian\n' > /etc/hosts
grep -q '^user:' /etc/group || echo 'user:x:1000:' >> /etc/group
# Use the Chinese display name in the account record.
grep -q '^user:' /etc/passwd || echo "user:x:1000:1000:$display_name:/home/user:/bin/bash" >> /etc/passwd
echo 6d7573746572000000000000deb1a913 > /etc/machine-id
rm -rf /usr/share/deskmuster/home
cp -r /image/files/. /
cp -r /image/files-zh/. /
home=/usr/share/deskmuster/home
# Install launchers in the desktop folder named by the Chinese XDG defaults.
mkdir -p $home/$desktop_dir
for name in files calc writer text web term; do
  cp /usr/share/applications/deskmuster-$name.desktop $home/$desktop_dir/$name.desktop
  chmod 755 $home/$desktop_dir/$name.desktop
done
mkdir -p $home/.config/xfce4/panel
n=2
for name in files calc writer text web term; do
  n=$((n + 1))
  mkdir -p $home/.config/xfce4/panel/launcher-$n
  cp /usr/share/applications/deskmuster-$name.desktop $home/.config/xfce4/panel/launcher-$n/$name.desktop
done
python3 /image/wallpaper.py /usr/share/deskmuster; rm -f /usr/share/deskmuster/wallpaper.png
python3 /image/office.py $home/.config/libreoffice/4/user/registrymodifications.xcu
fc-cache -f
for dir in Papirus Papirus-Dark Adwaita hicolor; do dir=/usr/share/icons/$dir
  [ ! -f "$dir/index.theme" ] || gtk-update-icon-cache -q -f "$dir" || true
done
update-desktop-database -q || true
rm -rf /var/cache/apt/*.bin /var/log/*.log
mkdir -p /home /app
echo 1 > /usr/share/deskmuster/build
