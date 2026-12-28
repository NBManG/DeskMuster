import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, normalize, sep, resolve } from 'node:path';
import {
  BrowserWindow, Menu, Notification, Tray, app, clipboard, dialog, ipcMain, nativeImage, nativeTheme, powerMonitor, protocol, screen, session, shell,
  type IpcMainEvent, type IpcMainInvokeEvent,
} from 'electron';
import type { PickedFiles, CallName, Calls, FileKind, PickedImage, Reply, State, Update, Usage } from '../contract/index.ts';
import { webAddress } from '../contract/web.ts';
import { MOST_TEXT, MOST_FILE_BYTES } from '../contract/index.ts';
import { languageOf, textIn } from '../text/index.ts';
import { installing, owners } from '../updates/install.ts';
import { feed } from '../updates/manifest.ts';
import { launch } from '../wire/launch.ts';
import { ClipboardGate } from './clipboard.ts';
import { BackendLink } from './link.ts';
import { Picked } from './picked.ts';

const root = join(import.meta.dirname, '..');
const data = resolve(process.env.DESKMUSTER_DATA ?? join(process.env.LOCALAPPDATA ?? join(app.getPath('home'), '.local/share'), 'DeskMuster'));
mkdirSync(data, { recursive: true });
app.setPath('userData', join(data, 'window'));
/**
 * Electron registers a Start menu shortcut and registry entry when it first sends a notification.
 * Give unpacked builds a separate identity and suppress notifications to protect the installed shortcut.
 * Keep the ID in sync with build/installer.nsh.
 */
const installed = app.isPackaged && existsSync(join(dirname(process.execPath), 'Uninstall DeskMuster.exe'));
app.setAppUserModelId(installed ? 'app.deskmuster.desktop' : 'app.deskmuster.test');
if (process.platform === 'win32') app.setToastActivatorCLSID('{6B0C2A53-3C0E-4B5E-9B57-2F1D7E8A4C16}');

/** Only forward calls on this list. */
const ALLOWED: Record<CallName, true> = {
  tell: true, answer: true, assign: true, promote: true, cancel: true, retry: true, takeOver: true, handBack: true, pause: true, resume: true,
  createComputers: true, start: true, shutDown: true, remove: true, setKey: true, setModel: true, refreshModels: true, addModel: true, removeModel: true, setSettings: true, checkAgain: true, measure: true, demo: true,
};
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' app://media data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

let win: BrowserWindow | null = null;
let shown = false;
let tray: Tray | null = null;
let quitting = false;
let askingBackend = false;
let dimmed = false;
/** Send a full snapshot before any incremental updates. */
let listening = false;

if (!app.requestSingleInstanceLock()) app.exit(0);
const remembered = recall();
if (installed && feed && installing(data)) {
  const t = textIn(remembered.language);
  dialog.showErrorBox(t.app, t.tray.installing);
  app.exit(0);
}
// Chromium can disable WebGL after repeated GPU crashes. Only our bundled page runs here.
app.disableDomainBlockingFor3DAPIs();
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);

nativeTheme.themeSource = remembered.theme;

const link = new BackendLink({
  data,
  script: join(root, 'backend/main.mjs'),
  // Installed builds use the bundled QEMU and network helper unless an environment variable selects a test backend.
  env: { DESKMUSTER_LANGUAGE: remembered.language, DESKMUSTER_INSTALLED: installed ? '1' : '0', DESKMUSTER_BACKEND: process.env.DESKMUSTER_BACKEND ?? (app.isPackaged ? 'real' : 'demo'), DESKMUSTER_MEDIA: app.isPackaged ? join(process.resourcesPath, 'media/demo') : join(root, '../media/demo'), DESKMUSTER_QEMU: process.env.DESKMUSTER_QEMU ?? join(process.resourcesPath, 'qemu'), DESKMUSTER_NET: process.env.DESKMUSTER_NET ?? join(process.resourcesPath, 'net') },
});
const text = () => textIn(link.state?.settings.language ?? remembered.language);

link.onUpdate = (update) => {
  if (update.computers) gate.sync();
  if (listening) win?.webContents.send('update', update);
  if (update.settings) { nativeTheme.themeSource = update.settings.theme; remembered.theme = update.settings.theme; remembered.language = update.settings.language; drawTray(); }
  if (update.tasks) { notice(update.tasks); drawTray(); }
};
// Keep window tests off the system clipboard.
const inMemory = process.env.DESKMUSTER_CLIPBOARD === 'memory';
let memory = inMemory ? process.env.DESKMUSTER_CLIPBOARD_TEXT ?? '' : '';
const clip = inMemory
  ? { readText: () => memory, writeText: (text: string) => { memory = text; } } : clipboard;
const gate = new ClipboardGate({
  state: () => link.state, focused: () => win?.isFocused() === true, read: () => clip.readText(), write: (words) => clip.writeText(words),
  send: (computer, words) => link.call('setClipboard', { computer, text: words }),
  type: (computer, words) => link.call('typeText', { computer, text: words }),
});
link.onClipboard = (from) => { gate.fromComputer(from); };
const tellDisplay = () => { const { size, scaleFactor } = screen.getPrimaryDisplay(); void link.call('display', { width: Math.round(size.width * scaleFactor), height: Math.round(size.height * scaleFactor) }); };
link.onLink = (now) => { if (now === 'up') void app.whenReady().then(tellDisplay); win?.webContents.send('link', now); };

app.on('second-instance', show);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (quitting) app.quit(); });

// Top-level await would deadlock because Electron waits for this module before signaling readiness.
void app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  protocol.handle('app', serveFiles);
  session.defaultSession.setPermissionRequestHandler((_contents, _what, allow) => allow(false));
  powerMonitor.on('resume', () => { void link.check(1500); });
  screen.on('display-metrics-changed', () => { if (link.link === 'up') tellDisplay(); });
  openWindow();
  makeTray();
});

// Window

function openWindow(): void {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const size = remembered.size ?? { width: 1440, height: 900 };
  win = new BrowserWindow({
    width: Math.min(size.width, area.width), height: Math.min(size.height, area.height),
    minWidth: 1000, minHeight: 680, show: false, title: text().app, icon: join(root, 'icons/app.png'),
    backgroundColor: tones().color,
    // Native caption buttons give Windows control of Snap Layouts.
    titleBarStyle: 'hidden', titleBarOverlay: { ...tones(), height: 44 },
    // The native screen module needs an unsandboxed preload. Page scripts still run without Node or direct access to preload state.
    webPreferences: {
      preload: join(root, 'shell/preload.cjs'), sandbox: false, contextIsolation: true, nodeIntegration: false, spellcheck: false,
      additionalArguments: [`--deskmuster-version=${app.getVersion()}`, `--deskmuster-language=${remembered.language}`],
    },
  });
  win.once('show', () => { shown = true; });
  win.on('blur', () => gate.blur());
  if (remembered.maximized) win.maximize();
  const { webContents } = win;
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (e) => e.preventDefault());
  // Only reset after navigation commits. A blocked navigation also fires did-start-loading but leaves the old page in place.
  const fresh = () => { listening = false; if (dimmed) { dimmed = false; tint(); } };
  webContents.on('did-navigate', fresh);
  webContents.on('render-process-gone', (_e, why) => { fresh(); if (!quitting && why.reason !== 'clean-exit') webContents.reload(); });
  win.on('close', (e) => {
    keepSize();
    if (quitting) return;
    e.preventDefault();
    win?.hide();
    stillHere();
  });
  win.on('closed', () => { win = null; });
  // Show the window even if rendering stalls.
  setTimeout(firstShow, 4000);
  void win.loadURL('app://ui/index.html');
}

function firstShow(): void { if (!shown && !quitting) win?.show(); }

function show(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function tones(): { color: string; symbolColor: string } {
  const dark = nativeTheme.shouldUseDarkColors;
  if (dimmed) return dark ? { color: '#212121', symbolColor: '#525252' } : { color: '#ffffff', symbolColor: '#c8c8c8' };
  return dark ? { color: '#212121', symbolColor: '#ececec' } : { color: '#ffffff', symbolColor: '#1a1a1a' };
}
function tint(): void {
  win?.setBackgroundColor(tones().color);
  win?.setTitleBarOverlay({ ...tones(), height: 44 });
}
nativeTheme.on('updated', () => { tint(); drawTray(); });

interface Remembered { language: State['settings']['language']; theme: State['settings']['theme']; size: { width: number; height: number } | null; maximized: boolean; toldTray: boolean }
function recall(): Remembered {
  const locale = (!app.isPackaged && process.env.DESKMUSTER_LANGUAGE) || app.getPreferredSystemLanguages()[0] || 'en';
  const plain: Remembered = { language: languageOf(locale), theme: 'system', size: null, maximized: false, toldTray: false };
  try {
    const saved = JSON.parse(readFileSync(join(data, 'window.json'), 'utf8')) as Partial<Remembered>;
    // Older window settings predate language selection and default to Chinese.
    return { ...plain, ...saved, language: saved.language === 'en' ? 'en' : 'zh' };
  } catch { return plain; }
}
function keepSize(): void {
  if (win) {
    const { width, height } = win.getNormalBounds();
    remembered.size = { width, height };
    remembered.maximized = win.isMaximized();
  }
  try { writeFileSync(join(data, 'window.json'), JSON.stringify(remembered)); } catch { /* Fall back to the default size next time. */ }
}

// Tray, notifications and shutdown

function makeTray(): void {
  tray = new Tray(trayIcon());
  tray.on('click', show);
  drawTray();
}
function trayIcon() {
  return nativeImage.createFromPath(join(root, `icons/tray-${nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 'light' : 'dark'}.png`));
}
let drawn = '';
function drawTray(): void {
  if (!tray) return;
  const t = text().tray;
  const tasks = link.state?.tasks ?? [];
  const working = tasks.filter((x) => x.state === 'working').length;
  const asking = tasks.filter((x) => x.state === 'asking').length;
  const key = `${remembered.language} ${working} ${asking} ${nativeTheme.shouldUseDarkColorsForSystemIntegratedUI}`;
  if (key === drawn) return;
  drawn = key;
  tray.setImage(trayIcon());
  tray.setToolTip(`${text().app}\n${asking ? t.asking(asking) : t.working(working)}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t.open, click: show },
    { label: asking ? t.asking(asking) : t.working(working), enabled: false },
    { type: 'separator' },
    { label: t.quit, click: askQuit },
  ]));
}

function askQuit(): void {
  if (quitting || askingBackend) return;
  const busy = link.state?.tasks.some((t) => t.state === 'working' || t.state === 'asking') || link.state?.computers.some((c) => c.control === 'you');
  if (!busy || !win) { void quit(); return; }
  show();
  win.webContents.send('quit-asked');
}
async function quit(): Promise<void> {
  if (quitting || askingBackend) return;
  askingBackend = true;
  keepSize();
  const pids = installed && feed ? owners(data) : [];
  let sent: boolean;
  while (!(sent = await tellQuit())) {
    const t = text().tray;
    const message = link.link === 'incompatible' ? t.otherVersion : t.noReply;
    const { response } = await dialog.showMessageBox({ type: 'warning', message, buttons: [t.retry, t.windowOnly], defaultId: 0, cancelId: 1 });
    if (response === 1) break;
  }
  quitting = true;
  link.stop();
  const state = link.state;
  if (sent && pids.length && state?.settings.autoUpdate && (state.updateStatus === 'ready' || state.updateStatus === 'retry') && !state.diskFull) {
    launch(join(root, 'shell/install.mjs'), join(data, 'update.log'), { DESKMUSTER_DATA: data, DESKMUSTER_WAIT: JSON.stringify(pids) });
  }
  app.exit(0);
}

/** Allow 20 seconds to reconnect. After sending the request, give the backend five seconds before leaving it to finish shutdown. */
async function tellQuit(): Promise<boolean> {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    if (link.link === 'incompatible') return false;
    const reply = await Promise.race([link.call('quit', {}), new Promise<null>((ok) => setTimeout(() => ok(null), 5000))]);
    if (!reply || reply.ok) return true;
    if (reply.why !== 'no-link') return false;
    await new Promise((ok) => setTimeout(ok, Math.min(250, end - Date.now())));
  }
  return false;
}

function toast(title: string, body: string): void {
  if (!Notification.isSupported() || (process.platform === 'win32' && !installed)) return;
  const n = new Notification({ title, body, silent: true });
  n.on('click', show);
  n.show();
}
function stillHere(): void {
  if (remembered.toldTray) return;
  remembered.toldTray = true;
  keepSize();
  toast(text().tray.stillHere, text().tray.stillHereBody);
}
let before: State['tasks'] | null = null;
function notice(tasks: State['tasks']): void {
  const was = before;
  before = tasks;
  if (!was || win?.isFocused()) return;
  for (const t of tasks) if (t.state === 'asking' && t.question && was.find((x) => x.id === t.id)?.state !== 'asking') toast((t.language ? textIn(t.language) : text()).notify.asking(t.title), t.question.text);
  const all = (list: State['tasks']) => list.length > 0 && list.every((t) => t.state === 'done');
  if (all(tasks) && !all(was) && was.length) toast(text().notify.allDone, text().notify.allDoneBody(tasks.length));
}

// UI resources

/** Serve only the bundled UI and images prepared by the backend. */
async function serveFiles(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const base = url.host === 'ui' ? join(root, 'ui') : url.host === 'media' ? link.media : null;
  const type = TYPES[extname(url.pathname)];
  if (!base || !type) return new Response(null, { status: 404 });
  const path = normalize(join(base, decodeURIComponent(url.pathname)));
  if (!path.startsWith(normalize(base) + sep)) return new Response(null, { status: 403 });
  try {
    return new Response(new Uint8Array(await readFile(path)), {
      headers: { 'content-type': type, 'x-content-type-options': 'nosniff', ...(url.host === 'ui' ? { 'content-security-policy': CSP } : {}) },
    });
  } catch { return new Response(null, { status: 404 }); }
}

// Calls from the UI

const ours = (e: IpcMainEvent | IpcMainInvokeEvent) => e.sender === win?.webContents && e.senderFrame?.url.startsWith('app://ui/') === true;
const on = (channel: string, does: (...args: never[]) => void) => ipcMain.on(channel, (e, ...args) => { if (ours(e)) does(...(args as never[])); });
const handle = (channel: string, does: (...args: never[]) => unknown) => ipcMain.handle(channel, (e, ...args) => {
  if (!ours(e)) throw new Error('not allowed');
  return does(...(args as never[]));
});

on('subscribe', () => {
  // The first update after connecting contains a full snapshot.
  listening = true;
  win?.webContents.send('link', link.link);
  if (link.state) win?.webContents.send('update', link.state satisfies Update);
});
on('ready', firstShow);
on('tone', (tone: { dimmed: boolean }) => { dimmed = tone.dimmed === true; tint(); });
on('quit', () => { void quit(); });
handle('call', (name: CallName, args: Calls[CallName]): Promise<Reply> | Reply => {
  if (!Object.hasOwn(ALLOWED, name)) return { ok: false, why: 'unknown' };
  return name === 'tell' ? tell(args as Calls['tell']) : link.call<CallName>(name, args);
});
const picked = new Picked((id, path) => link.call('grant', { id, path }));
/** Wait until the backend knows about every attachment. */
async function tell(args: Calls['tell']): Promise<Reply> {
  const files = Array.isArray(args?.files) ? args.files : [];
  return files.length && !await picked.ready(files.map((f) => f?.id)) ? { ok: false, why: 'no-link' } : link.call('tell', args);
}
handle('usage', async (computer: unknown, part: unknown): Promise<Usage | null> => {
  // Skip sampling while minimized or in the tray.
  if (link.link !== 'up' || !win?.isVisible() || win.isMinimized()) return null;
  const reply = await link.call('usage', {
    computer: typeof computer === 'string' ? computer : null,
    ...(part === 'days' || part === 'load' ? { part } : {}),
  });
  return reply.ok ? reply.usage ?? null : null;
});

const KINDS: Record<string, FileKind> = { '.xlsx': 'sheet', '.xls': 'sheet', '.csv': 'sheet', '.ods': 'sheet', '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image' };
const attachment = (path: string) => ({ id: picked.add(path), name: basename(path), kind: KINDS[extname(path).toLowerCase()] ?? 'doc' });
async function attach(paths: string[]): Promise<PickedFiles> {
  const more: PickedFiles = { files: [], fail: null };
  const tooBig: string[] = [];
  const infoFor = await Promise.all(paths.map(path => stat(path).catch(() => null)));
  for (const [i, path] of paths.entries()) {
    const info = infoFor[i];
    if (!info?.isFile()) { more.fail = info?.isDirectory() ? 'folder' : 'unreadable'; continue; }
    if (info.size > MOST_FILE_BYTES) { tooBig.push(basename(path)); continue; }
    more.files.push(attachment(path));
  }
  if (tooBig.length) more.fail = typeof more.fail === 'string' ? { tooBig, also: more.fail } : { tooBig };
  return more;
}
handle('drop-files', attach);
/** Remember the last folder only for this session. */
let from: string | undefined;
handle('pick-files', async (): Promise<PickedFiles> => {
  if (!win) return { files: [], fail: null };
  const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], defaultPath: from ?? app.getPath('documents') });
  if (filePaths[0]) from = dirname(filePaths[0]);
  return attach(filePaths);
});
handle('pick-image', async (): Promise<PickedImage | null> => {
  if (!win) return null;
  const { filePaths: [path] } = await dialog.showOpenDialog(win, {
    properties: ['openFile'], filters: [{ name: text().create.pickImage, extensions: ['qcow2', 'vhdx', 'vmdk', 'vdi', 'img'] }],
  });
  if (!path) return null;
  const id = randomUUID();
  await link.call('grant', { id, path });
  return { id, name: basename(path), size: statSync(path).size, folder: dirname(path) };
});
handle('save-files', async (files: string[]): Promise<Reply | null> => {
  // Demo files have no backing files to save.
  if (link.state?.demo) return { ok: false, why: 'demo' };
  if (!win) return null;
  const { filePaths: [folder] } = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: app.getPath('documents') });
  return folder ? link.call('save', { files, folder }) : null;
});
handle('join-screen', async (computer: string, ticket: string) => typeof computer === 'string' && typeof ticket === 'string' && (await link.call('joinScreen', { computer, ticket })).ok);
handle('type-into', (computer: string, words: string) => gate.type(computer, words));
on('copy-text', (text: unknown) => { if (typeof text === 'string' && text && text.length <= MOST_TEXT) { clip.writeText(text); gate.blur(); } });
on('copied-in', (computer: string) => gate.copied(computer));
on('copied-here', (words?: string) => { if (inMemory && words) memory = words; gate.blur(); });
handle('paste-into', (computer: string) => gate.paste(computer));
handle('open-web', async (value: unknown): Promise<Reply | null> => {
  const url = webAddress(value), t = text().chat;
  if (!url || !win) return { ok: false, why: 'not-now' };
  const { response } = await dialog.showMessageBox(win, { type: 'question', message: t.address, detail: url, buttons: [t.openWeb, t.cancel], defaultId: 1, cancelId: 1 });
  if (response !== 0) return null;
  try { await shell.openExternal(url); return { ok: true }; } catch { return { ok: false, why: 'cannot-open' }; }
});
handle('open-file', async (file: string): Promise<Reply> => {
  const reply = await link.call('open', { file });
  if (!reply.ok) return reply;
  return reply.path && !await shell.openPath(reply.path) ? { ok: true } : { ok: false, why: 'not-now' };
});
