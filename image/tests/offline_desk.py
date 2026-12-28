"""For quiet_keys.py: a whole Xfce desktop on a private X server, Chromium with a page that notes every key, and the helper's keyboard."""
import json, os, subprocess, sys, time, threading, importlib.util
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
os.environ.update(DISPLAY=':7', LC_ALL='zh_CN.UTF-8', LANG='zh_CN.UTF-8', HOME='/home/user', XDG_CURRENT_DESKTOP='XFCE', GTK_CSD='0', SAL_USE_VCLPLUGIN='gtk3', NO_AT_BRIDGE='1', XDG_RUNTIME_DIR='/tmp/x', XDG_CONFIG_DIRS='/etc/xdg',
                  GTK_IM_MODULE='xim', XCOMPOSEFILE='/usr/local/lib/deskmuster/compose')
for d in ('/home/user/work', '/tmp/.X11-unix', '/tmp/x'): os.makedirs(d, exist_ok=True)
os.chmod('/tmp/x', 0o700)
log = open('/tmp/log', 'ab', 0)
def start(*a): return subprocess.Popen(a, stdout=log, stderr=log)
start('Xvfb', ':7', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'); time.sleep(1)
for row in subprocess.run(['dbus-launch', '--sh-syntax'], capture_output=True, text=True).stdout.splitlines():
    if row.startswith('DBUS_SESSION_BUS_ADDRESS='): os.environ['DBUS_SESSION_BUS_ADDRESS'] = row.split('=', 1)[1].strip("';")
start('xfsettingsd', '--no-daemon', '--disable-wm-check'); start('xfdesktop'); start('xfce4-panel'); start('xfwm4', '--compositor=off'); time.sleep(4)
PAGE = '''<!doctype html><meta charset=utf-8><title>P</title><textarea id=t rows=8 cols=60></textarea><br><input id=i size=60><div id=e contenteditable style="border:1px solid;height:60px;width:600px"></div>
<script>K=[];LOADS=(+sessionStorage.n||0)+1;sessionStorage.n=LOADS;addEventListener("keydown",e=>K.push([e.key,e.code,e.keyCode]),true);val=q=>{let x=document.querySelector(q);return x.value===undefined?x.textContent:x.value};
clr=q=>{let x=document.querySelector(q);if(x.value===undefined)x.textContent="";else x.value="";x.focus();K=[]}</script>'''.encode()
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self): self.send_response(200); self.send_header('content-type', 'text/html;charset=utf-8'); self.end_headers(); self.wfile.write(PAGE)
threading.Thread(target=ThreadingHTTPServer(('127.0.0.1', 8088), H).serve_forever, daemon=True).start()
def chromium():
    import urllib.request
    from websockets.sync.client import connect
    start('/usr/lib/chromium/chromium', '--no-sandbox', '--no-first-run', '--disable-gpu', '--disable-dev-shm-usage', '--ozone-platform=x11', '--user-data-dir=/tmp/p', '--window-position=0,0', '--window-size=1200,700',
          '--remote-debugging-port=9333', '--remote-allow-origins=*', '--force-renderer-accessibility=complete', 'http://127.0.0.1:8088/')
    for _ in range(100):
        try: tab = next(t for t in json.load(urllib.request.urlopen('http://127.0.0.1:9333/json/list', timeout=1)) if t['type'] == 'page' and t['url'].endswith('8088/')); break
        except Exception: time.sleep(.2)
    time.sleep(1.5); link = connect(tab['webSocketDebuggerUrl'])
    def ask(method, **params):
        link.send(json.dumps(dict(id=1, method=method, params=params)))
        while True:
            r = json.loads(link.recv())
            if r.get('id') == 1: return r.get('result', {})
    def js(code): return ask('Runtime.evaluate', expression=code, returnByValue=True).get('result', {}).get('value')
    js.ask = ask
    return js
def helper(file='/mnt/image/guest/device.py'):
    spec = importlib.util.spec_from_file_location('device', file); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    h = m.Device((1280, 800)); h.prepare(); h.XK = m.XK
    h.K = lambda n: h.keys.get(m.XK.string_to_keysym(n)) or h.plain[n][0]
    def press(*names):
        codes = [h.K(n) for n in names]
        for c in codes: h.key(c, True)
        for c in reversed(codes): h.key(c, False)
    h.press = press
    return h
