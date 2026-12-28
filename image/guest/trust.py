"""Marks the program icons on the desktop as trusted, as "mark as safe and start" does. Otherwise the first double click asks."""
import glob, hashlib, os
from gi.repository import Gio
# Use the Chinese desktop path set in user-dirs.dirs.
for path in glob.glob(os.path.expanduser('~/桌面/*.desktop')):
    with open('/usr/share/applications/deskmuster-' + os.path.basename(path), 'rb') as ours, open(path, 'rb') as icon:
        text = icon.read()
        if text == ours.read():     # only what came with the system
            Gio.File.new_for_path(path).set_attribute_string('metadata::xfce-exe-checksum', hashlib.sha256(text).hexdigest(), 0, None)
