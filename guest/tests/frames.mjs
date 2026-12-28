// A disposable, local-only Chromium session. Distinct sites force separate renderer processes.
import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

app.setPath('userData', process.env.HOME);
app.disableHardwareAcceleration();
for (const [name, value] of [['site-per-process', ''], ['no-proxy-server', ''], ['host-resolver-rules', 'MAP *.test 127.0.0.1'],
  ['remote-debugging-address', '127.0.0.1'], ['remote-debugging-port', '0']]) app.commandLine.appendSwitch(name, value);

const buttons = `<style>body{margin:0}button,input{display:block;width:120px;height:40px;box-sizing:border-box}</style>
  <button id="pay">Pay</button><button id="send">Comment</button><button id="login">Log in</button>
  <input id="field"><button id="video">Play</button><button id="map">Zoom in</button>`;
const frame = (id, url) => `<iframe id="${id}" style="width:190px;height:300px;border:9px solid" src="${url}"></iframe>`;
async function listen() {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(req.url === '/' ? page : req.url === '/wrap' ? frame('inner', remote) : buttons);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}
let page, remote;
app.whenReady().then(async () => {
  const port = await listen();
  remote = 'http://embed.test:' + port + '/controls';
  page = '<title>Article</title>' + frame('same', '/controls') + frame('port', 'http://shop.test:' + await listen() + '/controls')
    + frame('cross', remote) + frame('nested', 'http://wrapper.test:' + port + '/wrap');
  const win = new BrowserWindow({ show: false });
  await win.loadURL('http://shop.test:' + port + '/');
  win.webContents.debugger.attach();
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',
    { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  const processes = win.webContents.mainFrame.framesInSubtree.map(f => f.osProcessId);
  writeFileSync(join(process.env.HOME, 'processes'), JSON.stringify(processes));
  process.stdin.once('end', () => app.quit());
  process.stdin.resume();
});
