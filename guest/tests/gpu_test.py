"""WebGL is drawn and the graphics process has its sandbox: the browser of the product with its own flags, in a window, in a copy of the product's system.
  NOCA_KIT=<opt> python3 -B guest/tests/gpu_test.py <rootfs> [flags file]
<rootfs> is the Debian folder an image is made from. Offline, no virtual machine, on a display of its own, 20 seconds.
Looking for --no-sandbox in the flags is not enough: with --enable-unsafe-swiftshader the word is not there and the sandbox is not either. So Chromium is asked
(chrome://gpu), and the kernel (the graphics process has one filter more than the browser). A headless browser answers differently, that is no replacement."""
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
CDP = 'http://127.0.0.1:35427'
# Clears to red, then a shader with a texture made from text draws the lower half, for 90 pictures.
PAGE = '''<!doctype html><title>wait</title><canvas id=c width=256 height=256></canvas><script>
const g = c.getContext('webgl2'), at = (x, y) => { const p = new Uint8Array(4); g.readPixels(x, y, 1, 1, g.RGBA, g.UNSIGNED_BYTE, p); return [...p].join() };
if (!g) document.title = 'no WebGL'; else {
  const p = g.createProgram(), add = (t, s) => { const x = g.createShader(t); g.shaderSource(x, s); g.compileShader(x); g.attachShader(p, x) };
  add(g.VERTEX_SHADER, `#version 300 es
    in vec2 a; out vec2 u; void main() { u = a; gl_Position = vec4(a.x * 2. - 1., a.y - 1., 0, 1); }`);
  add(g.FRAGMENT_SHADER, `#version 300 es
    precision highp float; in vec2 u; uniform sampler2D t; out vec4 o; void main() { o = texture(t, u); }`);
  g.linkProgram(p); g.useProgram(p); g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), g.STATIC_DRAW);
  g.enableVertexAttribArray(0); g.vertexAttribPointer(g.getAttribLocation(p, 'a'), 2, g.FLOAT, false, 0, 0);
  const o = document.createElement('canvas'), x = o.getContext('2d'); o.width = o.height = 64; g.bindTexture(g.TEXTURE_2D, g.createTexture()); let n = 0;
  (function draw() {
    x.fillStyle = '#00f'; x.fillRect(0, 0, 64, 64); x.fillStyle = '#fff'; x.fillText(n, 20, 30); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, o); g.generateMipmap(g.TEXTURE_2D);
    g.clearColor(1, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT); g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    if (++n < 90) requestAnimationFrame(draw); else document.title = `drawn ${at(128, 250)} ${at(3, 3)} error ${g.getError()} ${g.getParameter(g.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)}`;
  })();
}</script>'''
ALL_TEXT = "(() => { let s = ''; const walk = n => { if (n.nodeType == 3) s += n.data + ' '; if (n.shadowRoot) walk(n.shadowRoot); n.childNodes.forEach(walk) }; walk(document.body); return s })()"


def outside(system, flags):
    # the same function that makes the pack writes the flags
    words = "const { browserFlags } = await import(process.env.PACK); process.stdout.write(browserFlags(require('node:fs').readFileSync(process.env.FLAGS, 'utf8')))"
    made = subprocess.run(['node', '-e', f'(async () => {{ {words} }})()'], env=dict(os.environ, PACK=str(ROOT / 'scripts/guest-pack.mjs'), FLAGS=str(flags)), stdout=subprocess.PIPE, check=True).stdout
    with TemporaryDirectory() as top:
        for f in (system / 'etc/chromium.d').iterdir():
            Path(top, f.name).write_bytes(f.read_bytes())
        Path(top, 'deskmuster').write_bytes(made)
        box = ['bwrap', '--unshare-all', '--die-with-parent', '--ro-bind', str(system), '/', '--dev', '/dev', '--proc', '/proc']
        for folder in '/tmp', '/run', '/home', '/opt', '/mnt', '/dev/shm':
            box += ['--tmpfs', folder]
        box += ['--ro-bind', os.environ['NOCA_KIT'], '/opt/noca-kit', '--ro-bind', __file__, '/mnt/guest/tests/gpu_test.py', '--ro-bind', top, '/etc/chromium.d', '--dir', '/home/user/.config', '--chdir', '/tmp', '--clearenv']
        for name, value in dict(PATH='/usr/bin:/bin', HOME='/home/user', LC_ALL='C.UTF-8', DISPLAY=':7').items():
            box += ['--setenv', name, value]
        return subprocess.run([*box, '/usr/bin/python3', '-B', '/mnt/guest/tests/gpu_test.py', 'inside'], timeout=100).returncode


def ask(path, method='GET'):
    with urllib.request.urlopen(urllib.request.Request(CDP + path, method=method), timeout=10) as answer:
        return json.load(answer)


def until(yes, limit=30):
    end = time.monotonic() + limit
    while True:
        try:
            if r := yes():
                return r
        except (OSError, IndexError, KeyError):
            pass
        if time.monotonic() > end:
            return None
        time.sleep(.2)


def evaluate(tab, words):
    from websockets.sync.client import connect
    with connect(tab['webSocketDebuggerUrl'], max_size=None) as one:
        one.send(json.dumps(dict(id=1, method='Runtime.evaluate', params=dict(expression=words, returnByValue=True))))
        return json.loads(one.recv(timeout=20))['result']['result'].get('value')


def processes():
    """type -> how many filters the kernel has on each"""
    found = {}
    for entry in Path('/proc').iterdir():
        try:
            line = (entry / 'cmdline').read_text() if entry.name.isdigit() else ''
            if line.startswith('/usr/lib/chromium/chromium'):
                kind = (re.findall(r'--type=([\w-]+)', line) or ['browser'])[0]
                found.setdefault(kind, []).append(int(re.search(r'Seccomp_filters:\s*(\d+)', (entry / 'status').read_text())[1]))
        except OSError:
            pass
    return found


def inside():
    sys.path.insert(0, '/opt/noca-kit/ctl-site')
    Path('/tmp/site').mkdir()
    Path('/tmp/site/gl.html').write_text(PAGE)
    Path('/tmp/site/page.html').write_text('<!doctype html><title>page</title><h1>text</h1>')

    class Site(SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass
    server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Site, directory='/tmp/site'))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    site = f'http://127.0.0.1:{server.server_port}/'
    subprocess.Popen(['Xvfb', ':7', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], stderr=subprocess.DEVNULL)
    time.sleep(1.5)
    with open('/tmp/log', 'w') as log:
        subprocess.Popen(['/usr/bin/chromium', '--enable-logging=stderr', site + 'gl.html'], stdout=log, stderr=log)
    bad = 0

    def check(what, yes, more):
        nonlocal bad
        bad += not yes
        print('ok  ' if yes else 'BAD ', what, '' if yes else more, flush=True)
    drawn = until(lambda: next((t['title'] for t in ask('/json/list') if t['type'] == 'page' and t['title'].startswith(('drawn', 'no WebGL'))), None)) or 'nothing'
    check('WebGL draws 90 pictures with a shader and a texture', drawn.startswith('drawn 255,0,0,255 0,0,255,255 error 0 '), drawn)
    about = ask('/json/new?chrome://gpu', 'PUT')
    said = until(lambda: (lambda s: s if 'Sandboxed' in s else None)(evaluate(about, ALL_TEXT) or '')) or ''
    sandboxed = re.findall(r'Sandboxed\s*:?\s*(\w+)', said)[:1]
    check('chrome://gpu says Sandboxed: true', sandboxed == ['true'], sandboxed)
    plain = {k: re.findall(k + r'\s*:\s*([\w ]+)', said)[:1] for k in ('Canvas', 'Compositing', 'Rasterization')}
    check('everything but WebGL is drawn as without a graphics card', all(v and v[0].startswith('Software only') for v in plain.values()), plain)
    now = processes()
    check('the kernel: one filter more on the graphics process and every page', now.get('gpu-process') and now.get('renderer') and min(now['gpu-process'] + now['renderer']) > min(now['browser']), now)
    log = Path('/tmp/log').read_text(errors='replace')
    wrong = [line[-200:] for line in log.splitlines() if re.search(r'CRASHING|InitializeSandbox|GPU process (exited|isn)', line)]
    check('nothing was ended by the sandbox', not wrong, wrong[:3])
    print('ALL GOOD' if not bad else 'NOT GOOD', drawn.split('error 0 ')[-1])
    return bad


if __name__ == '__main__':
    sys.exit(inside() if sys.argv[1:] == ['inside'] else outside(Path(sys.argv[1]).resolve(), Path(sys.argv[2] if len(sys.argv) > 2 else ROOT / 'guest/chromium-flags').resolve()))
