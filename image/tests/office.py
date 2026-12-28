"""A spreadsheet with OWN in its first cell and some formulas, on an X server of its own, beside the helper. Import it inside clipboard.sh."""
import os
import subprocess
import sys
import time

os.sched_setaffinity(0, set(map(int, os.environ['CPUS'].split(','))))
from clipboard import Helper, Keys, read

r, w = os.pipe()
x = subprocess.Popen(['Xvfb', '-displayfd', str(w), '-screen', '0', '1600x1000x24', '-nolisten', 'tcp', '-noreset'], pass_fds=[w], stderr=subprocess.DEVNULL)
os.environ.update(DISPLAY=':' + os.read(r, 20).decode().strip(), SAL_USE_VCLPLUGIN='gtk3')
k = Keys()
quiet = dict(stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
wm = subprocess.Popen(['xfwm4', '--compositor=off'], **quiet)
time.sleep(.5)
h = Helper()

rows = []
for n in range(1, 3001):
    first = '<table:table-cell office:value-type="string"><text:p>OWN</text:p></table:table-cell>' if n == 1 else '<table:table-cell/>'
    rows.append(f'<table:table-row>{first}<table:table-cell table:number-columns-repeated="25"/><table:table-cell table:formula="of:=SUM([.AB$1:.AB{n}])+RAND()" office:value-type="float" office:value="0"/>'
                f'<table:table-cell office:value-type="float" office:value="{n}"/></table:table-row>')
open('/tmp/a.fods', 'w').write('<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.spreadsheet">'
    '<office:body><office:spreadsheet><table:table table:name="A">' + ''.join(rows) + '</table:table></office:spreadsheet></office:body></office:document>')
calc = ['soffice', '--calc', '--norestore', '--nologo', '/tmp/a.fods']
subprocess.Popen(calc, **quiet)
X = k.X


def title():
    try:
        row = k.d.screen().root.get_full_property(k.d.intern_atom('_NET_ACTIVE_WINDOW'), X.AnyPropertyType)
        return k.d.create_resource_object('window', row.value[0]).get_full_property(k.d.intern_atom('_NET_WM_NAME'), X.AnyPropertyType).value.decode()
    except Exception:
        return ''


def owner():
    o = k.d.get_selection_owner(k.d.intern_atom('CLIPBOARD'))
    return (o.id & ~k.d.display.info.resource_id_mask) if o else 0


begun, again = time.monotonic(), False
while 'a.fods' not in title():
    if time.monotonic() > begun + 60:
        sys.exit(f'did not open: {title()!r}')
    if time.monotonic() > begun + 25 and not again:      # its first start in an empty home sometimes shows no window
        again = True
        running = subprocess.run(['pgrep', '-c', 'soffice.bin'], capture_output=True, text=True).stdout.strip()
        print(f'no spreadsheet after 25 s ({running} running), started once more', flush=True)
        subprocess.run(['pkill', '-KILL', 'soffice.bin'])
        time.sleep(1)
        subprocess.Popen(calc, **quiet)
    time.sleep(.1)
time.sleep(2)
key = lambda name, down: (k.t.fake_input(k.d, X.KeyPress if down else X.KeyRelease, k.d.keysym_to_keycode(k.XK.string_to_keysym(name))), k.d.sync())
