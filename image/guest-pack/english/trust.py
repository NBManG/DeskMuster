"""Trust only launchers identical to the installed applications."""
from hashlib import sha256
from pathlib import Path

from gi.repository import Gio

for launcher in Path('/usr/share/applications').glob('deskmuster-*.desktop'):
    icon = Path.home() / 'Desktop' / launcher.name.removeprefix('deskmuster-')
    if icon.is_file() and not icon.is_symlink() and icon.read_bytes() == launcher.read_bytes():
        Gio.File.new_for_path(str(icon)).set_attribute_string(
            'metadata::xfce-exe-checksum', sha256(launcher.read_bytes()).hexdigest(), 0, None)
