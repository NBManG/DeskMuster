#!/bin/sh
# Turns a copy of the product system into the test edition: optional test SSH access, two more helper operations, test pages.
# Runs offline inside that copy. The product edition itself never goes through this.
set -e
dpkg --force-unsafe-io --install /extra/*.deb
# Each test computer needs its own SSH identity. Discard the pair generated
# by the package installer and generate it at boot only when SSH is enabled.
rm -f /etc/ssh/ssh_host_*_key /etc/ssh/ssh_host_*_key.pub
printf 'PasswordAuthentication no\nPermitRootLogin prohibit-password\nUseDNS no\n' > /etc/ssh/sshd_config.d/vm.conf
if [ -s /image/test/key.pub ]; then
  for home in /root /home/user; do
    mkdir -p $home/.ssh; cp /image/test/key.pub $home/.ssh/authorized_keys; chmod 700 $home/.ssh; chmod 600 $home/.ssh/authorized_keys
  done
  chown -R 1000:1000 /home/user/.ssh
  cat > /etc/systemd/system/test-host-keys.service <<'UNIT'
[Unit]
Before=ssh.service
[Service]
Type=oneshot
ExecStart=/usr/bin/ssh-keygen -A
[Install]
RequiredBy=ssh.service
UNIT
  systemctl --root=/ enable test-host-keys.service ssh
else
  systemctl --root=/ mask ssh.service ssh.socket
fi
cp /image/test/testing.py /usr/local/lib/deskmuster/testing.py
sed -i 's|deskmuster/helper.py|deskmuster/testing.py|' /usr/local/bin/desktop-session
grep -q testing.py /usr/local/bin/desktop-session
mkdir -p /usr/share/deskmuster/test; cp /image/test/*.html /image/test/order.py /image/test/zh_input.py /usr/share/deskmuster/test/
