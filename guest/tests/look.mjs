// Only a local file and a disposable profile. The Python test closes stdin when done.
import { app, BrowserWindow } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const home = process.env.LOOK_HOME;
app.setPath('userData', home);
app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
app.commandLine.appendSwitch('remote-debugging-port', '0');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadFile(join(home, 'page.html'));
  writeFileSync(join(home, 'ready'), '');
  process.stdin.once('data', async () => {
    const bad = new BrowserWindow({ show: false });
    await bad.loadURL('data:text/html,<title>bad</title>');
    writeFileSync(join(home, 'second'), '');
    process.stdin.once('data', () => {
      bad.webContents.once('render-process-gone', () => writeFileSync(join(home, 'crashed'), ''));
      bad.webContents.forcefullyCrashRenderer();
    });
  });
  process.stdin.once('end', () => app.quit());
});
