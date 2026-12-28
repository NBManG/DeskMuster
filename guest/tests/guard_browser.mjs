// Serve only the synthetic test pages, on two loopback origins. No display or persistent profile.
import { app, BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const home = process.env.GUARD_HOME;
app.setPath('userData', home);
app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
app.commandLine.appendSwitch('remote-debugging-port', '0');
app.disableHardwareAcceleration();

async function serve(html) {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(typeof html === 'string' ? html : html[req.url]);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}

app.whenReady().then(async () => {
  const frame = await serve({ '/video': '<video controls></video>', '/map': '<button>Zoom in</button>', '/pay': '<button>Pay</button>' });
  const page = await serve(readFileSync(join(home, 'page.html'), 'utf8').replaceAll('@frame@', frame));
  const win = new BrowserWindow({ show: false, width: 1100, height: 800 });
  await win.loadURL(page);
  // A hidden headless window can start with a 1 × 1 viewport.
  win.webContents.debugger.attach();
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',
    { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  await win.webContents.executeJavaScript(readFileSync(join(home, 'react.js'), 'utf8'));
  writeFileSync(join(home, 'ready'), '');
  process.stdin.once('end', () => app.quit());
  process.stdin.resume();
});
