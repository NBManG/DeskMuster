import { labels } from './zh/labels.ts';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PickedFiles, Reply, State } from '../../src/contract/index.ts';

const tasks = (state: string) => [{ id: 't', title: 'Notice', state, question: { text: 'Who is the contact?' } }];
const link = {
  state: { tasks: [], computers: [] } as unknown as State,
  onUpdate: (_some: unknown) => {}, onLink: (_state: string) => {}, onClipboard: (_from: unknown) => {},
  call: vi.fn(async (): Promise<Reply> => ({ ok: true })), stop: vi.fn(), check: vi.fn(),
};
const ipc = Object.assign(new EventEmitter(), { handle: vi.fn<(key: string, fn: (...args: unknown[]) => Promise<boolean>) => void>() });
const web = Object.assign(new EventEmitter(), { send: vi.fn(), setWindowOpenHandler() {} });
const sender = { sender: web, senderFrame: { url: 'app://ui/index.html' } };
const openExternal = vi.fn();
const dialog = { showErrorBox: vi.fn(), showOpenDialog: vi.fn(), showMessageBox: vi.fn(async () => ({ response: 1 })) };
const clipboard = { readText: vi.fn(() => 'system clipboard'), writeText: vi.fn() };
let packaged = false, active = false;
const launch = vi.fn();
vi.mock('../../src/wire/launch.ts', () => ({ launch, alive: (pid: number) => pid === process.pid }));
const tooltip = vi.fn(), notification = vi.fn();
const appExit = vi.fn(), show = vi.fn(), toast = vi.fn();
const power = new EventEmitter();
const win = Object.assign(new EventEmitter(), { webContents: web, loadURL() {}, isFocused: () => focused, isMinimized: () => false,
  getNormalBounds: () => ({ width: 1440, height: 900 }), isMaximized: () => false, isVisible: () => visible,
  show() { show(); visible = true; win.emit('show'); }, hide() { visible = false; }, focus() {} });
let quit: () => void, visible: boolean, focused: boolean, dir: string;
vi.mock('../../src/shell/link.ts', () => ({ BackendLink: class { constructor() { return link; } } }));
vi.mock('electron', () => ({
  app: { getPath: () => dir, get isPackaged() { return packaged; }, exit: appExit, setPath() {}, setAppUserModelId() {}, requestSingleInstanceLock: () => true,
    getPreferredSystemLanguages: () => ['en-US'], disableDomainBlockingFor3DAPIs() {}, on() {}, whenReady: async () => {}, getVersion: () => '0.1.0' },
  ipcRenderer: { send: (channel: string, ...args: unknown[]) => ipc.emit(channel, sender, ...args) }, contextBridge: { exposeInMainWorld() {} },
  ipcMain: ipc, dialog, clipboard, shell: { openExternal }, BrowserWindow: class { constructor() { return win; } },
  Menu: { setApplicationMenu() {}, buildFromTemplate(items: {click: () => void}[]) { quit = items.at(-1)!.click; } },
  Tray: class { on() {} setImage() {} setToolTip = tooltip; setContextMenu() {} },
  Notification: class { constructor(options: unknown) { notification(options); } static isSupported() { return true; } on() {} show = toast; },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 2560, height: 1400 }, size: { width: 2560, height: 1440 }, scaleFactor: 1.5 }), on() {} },
  session: { defaultSession: { setPermissionRequestHandler() {} } }, nativeTheme: { on() {} }, powerMonitor: power,
  nativeImage: { createFromPath() {} }, protocol: { registerSchemesAsPrivileged() {}, handle() {} },
}));
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shell fixture-'));
  vi.stubEnv('DESKMUSTER_DATA', dir);
  vi.stubEnv('DESKMUSTER_QEMU', dir);
  vi.stubEnv('DESKMUSTER_NET', dir);
  vi.stubEnv('DESKMUSTER_CLIPBOARD', 'memory');
  vi.stubEnv('DESKMUSTER_CLIPBOARD_TEXT', 'initial clipboard');
  if (packaged) {
    writeFileSync(join(dir, 'Uninstall DeskMuster.exe'), '');
    vi.stubGlobal('process', Object.create(process, {
      resourcesPath: { value: dir }, execPath: { value: join(dir, 'DeskMuster.exe') },
    }));
    vi.stubGlobal('__DM_RELEASE__', { version: '0.1.0' });
    if (active) {
      mkdirSync(join(dir, 'updates'));
      writeFileSync(join(dir, 'updates/active.json'), JSON.stringify({ pid: process.pid, at: Date.now() }));
    }
  }
  vi.resetModules();
  vi.useFakeTimers();
  visible = focused = false;
  link.call.mockReset();
  link.state = { tasks: [], computers: [], settings: { language: 'en' } } as unknown as State;
  await import('../../src/shell/main.ts');
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const events of [win, ipc, web, power]) events.removeAllListeners();
  rmSync(dir, { recursive: true, force: true });
});

test('Sample usage only while visible and forward readings separately', async () => {
  const usage = ipc.handle.mock.calls.find(([channel]) => channel === 'usage')![1];
  Object.assign(link, { link: 'up' });
  try {
    await usage(sender, null, 'load');
    expect(link.call).not.toHaveBeenCalled();
    visible = true;
    for (const part of ['days', 'load']) {
      await usage(sender, null, part);
      expect(link.call).toHaveBeenLastCalledWith('usage', { computer: null, part });
    }
  } finally { Reflect.deleteProperty(link, 'link'); }
});

test('Match picker and drop metadata without exposing paths', async () => {
  const names = ['Sheet with spaces.XLSX', 'Report.csv', 'Photo.JPEG', 'Notes.abc'];
  const paths = names.map(name => join(dir, name));
  for (const path of paths) writeFileSync(path, 'attachment');
  const files = names.map((name, i) => ({ name, id: expect.any(String), kind: ['sheet', 'sheet', 'image', 'doc'][i] }));
  const handle = (name: string) => ipc.handle.mock.calls.find(([channel]) => channel === name)![1];
  dialog.showOpenDialog.mockResolvedValue({ filePaths: paths });
  expect(await handle('pick-files')(sender)).toEqual({ files, fail: null });
  expect(await handle('drop-files')(sender, [dir, ...paths])).toEqual({ files, fail: 'folder' });
  expect(link.call.mock.calls).toEqual([...paths, ...paths].map(path => ['grant', { path, id: expect.any(String) }]));
  link.call.mockResolvedValueOnce(offline);
  const dropped = await handle('drop-files')(sender, [paths[0]]) as unknown as PickedFiles;
  expect(dropped).toEqual({ files: files.slice(0, 1), fail: null });
  link.call.mockResolvedValueOnce(offline);
  expect(await handle('call')(sender, 'tell', { files: dropped.files })).toEqual(offline);
  expect(link.call.mock.calls.slice(-2)).toEqual(Array(2).fill(['grant', { id: dropped.files[0]!.id, path: paths[0] }]));
});

test('Accept exactly 200 MB and report larger files and folders', async () => {
  const paths = ['first', 'accepted', 'second'].map(name => join(dir, name));
  for (const path of paths) { writeFileSync(path, ''); truncateSync(path, path === paths[1] ? 200_000_000 : 200_000_001); }
  const drop = ipc.handle.mock.calls.find(([channel]) => channel === 'drop-files')![1];
  expect(await drop(sender, [...paths, dir])).toEqual({
    files: [{ name: 'accepted', kind: 'doc', id: expect.any(String) }],
    fail: { tooBig: ['first', 'second'], also: 'folder' },
  });
  expect(link.call).toHaveBeenCalledExactlyOnceWith('grant', { id: expect.any(String), path: paths[1] });
});

test('Stay in the tray after immediate close', () => {
  ipc.emit('ready', sender);
  expect(visible).toBe(true);
  win.emit('close', { preventDefault() {} });
  expect(visible).toBe(false);
  vi.advanceTimersByTime(4500);
  ipc.emit('ready', sender);
  expect(show).toHaveBeenCalledTimes(1);
  expect(visible).toBe(false);
});

test('Show once after readiness timeout and stay hidden on reload', () => {
  vi.advanceTimersByTime(4000);
  expect(visible).toBe(true);
  win.emit('close', { preventDefault() {} });
  ipc.emit('ready', sender);
  expect(visible).toBe(false);
});

const pasting = () => {
  const handler = ipc.handle.mock.calls.find(([key]) => key === 'paste-into')![1];
  return async (...args: unknown[]) => {
    let done = false;
    const answer = handler(...args).finally(() => { done = true; });
    while (!done) await vi.advanceTimersByTimeAsync(100);
    return answer;
  };
};
const offline = { ok: false, why: 'no-link' } as const;
test('Keep the shell open after failed quit delivery', async () => {
  Object.assign(link.state, { tasks: tasks('working') });
  link.call.mockResolvedValueOnce(offline);
  quit();
  expect(web.send).toHaveBeenCalledWith('quit-asked');
  ipc.emit('quit', sender);
  await vi.advanceTimersByTimeAsync(50);
  expect(link.call).toHaveBeenCalledWith('quit', {});
  expect(appExit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(link.call).toHaveBeenCalledTimes(2);
  expect(appExit).toHaveBeenCalledExactlyOnceWith(0);
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
});

test('Offer retry or window close after twenty seconds offline', async () => {
  link.call.mockResolvedValue(offline);
  dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
  quit(); quit();
  await vi.advanceTimersByTimeAsync(19_999);
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(appExit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    message: expect.stringContaining('DeskMuster isn’t responding'), buttons: ['Try again', 'Close window'],
  }));
  expect(appExit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(2);
  expect(link.stop).toHaveBeenCalledOnce();
  expect(appExit).toHaveBeenCalledExactlyOnceWith(0);
});

test('Exit the shell five seconds after quit delivery', async () => {
  link.call.mockReturnValueOnce(new Promise(() => {}));
  quit();
  await vi.advanceTimersByTimeAsync(4999);
  expect(appExit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(appExit).toHaveBeenCalledExactlyOnceWith(0);
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
});

test('Start the quit timer only after delayed delivery', async () => {
  link.call.mockResolvedValue(offline);
  quit();
  await vi.advanceTimersByTimeAsync(18_999);
  link.call.mockReturnValue(new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(5000);
  expect(appExit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(appExit).toHaveBeenCalledExactlyOnceWith(0);
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
});

test('Prompt to save on quit during idle takeover', () => {
  Object.assign(link.state, { computers: [{ id: 'pc-1', state: 'on', control: 'you' }] });
  quit();
  expect(web.send).toHaveBeenCalledWith('quit-asked');
});

test('Refresh tray labels and preserve notification bodies on language change', () => {
  link.state.settings.language = 'zh';
  link.onUpdate({ tasks: [], settings: link.state.settings });
  expect(tooltip).toHaveBeenLastCalledWith(labels.tray);
  link.state.settings.language = 'en';
  link.onUpdate({ settings: link.state.settings });
  expect(tooltip).toHaveBeenLastCalledWith('DeskMuster\nNo tasks running');
  link.onUpdate({ tasks: tasks('asking') });
  expect(notification).toHaveBeenLastCalledWith(expect.objectContaining({ title: '“Notice” needs your input', body: 'Who is the contact?' }));
});

test('Notify from the tray before dispatch', () => {
  link.onUpdate({ tasks: [] });
  link.onUpdate({ tasks: tasks('asking') });
  expect(toast).toHaveBeenCalledTimes(1);
  link.onUpdate({ tasks: tasks('queued') });
  link.onUpdate({ tasks: tasks('asking') });
  expect(toast).toHaveBeenCalledTimes(2);
  focused = true;
  link.onUpdate({ tasks: [] });
  link.onUpdate({ tasks: tasks('asking') });
  expect(toast).toHaveBeenCalledTimes(2);
});

test('Transfer text in memory and preserve guest image copies', async () => {
  focused = true;
  Object.assign(link.state, { computers: ['A', 'B'].map(id => ({ id, state: 'on', control: 'you' })) });
  const paste = pasting();
  link.onClipboard({ computer: 'A', text: 'cell' });
  ipc.emit('copied-in', sender, 'B');
  expect(await paste(sender, 'B')).toBe(true);
  expect(link.call).not.toHaveBeenCalled();
  win.emit('blur');
  expect(await paste(sender, 'B')).toBe('new');
  expect(link.call).toHaveBeenCalledExactlyOnceWith('setClipboard', { computer: 'B', text: 'cell' });
  expect(clipboard.writeText).not.toHaveBeenCalled();
  expect(clipboard.readText).not.toHaveBeenCalled();
});

test('Report physical pixels at 150% and reconnect on wake', async () => {
  link.onLink('up');
  await Promise.resolve();
  expect(link.call).toHaveBeenCalledWith('display', { width: 3840, height: 2160 });
  power.emit('resume');
  expect(link.check).toHaveBeenCalledWith(1500);
});

test('Notify once for background questions', () => {
  link.onUpdate({ tasks: tasks('working') });
  link.onUpdate({ tasks: tasks('asking') });
  link.onUpdate({ tasks: tasks('asking') });
  expect(toast).toHaveBeenCalledTimes(1);
});

test.each(['handback', 'pause', 'shutdown', 'removal', 'restart'])('Clear only the affected clipboard after %s', async change => {
  focused = true;
  const paste = pasting();
  const pc = { id: 'one', state: 'on', control: 'you', screen: { kind: 'live', pid: 1 } };
  const other = { ...pc, id: 'two', screen: { kind: 'live', pid: 2 } };
  const update = (first?: typeof pc) => {
    const computers = first ? [first, other] : [other];
    Object.assign(link.state, { computers });
    link.onUpdate({ computers });
  };
  update(pc);
  link.onClipboard({ computer: 'two', text: 'A' });
  await paste(sender, 'one');
  ipc.emit('copied-in', sender, 'one');
  ipc.emit('copied-in', sender, 'two');
  if (change === 'restart') pc.screen.pid = 3;
  else {
    update(change === 'removal' ? undefined : change === 'shutdown' ? { ...pc, state: 'off' } : { ...pc, control: change === 'handback' ? 'ai' : 'paused' });
    link.onClipboard({ computer: 'one', text: 'B' });
  }
  update(pc);
  await paste(sender, 'one');
  await paste(sender, 'two');
  expect(link.call.mock.calls).toEqual(Array(2).fill(['setClipboard', { computer: 'one', text: 'A' }]));
});

test('Discard paste replies after handback', async () => {
  focused = true;
  const paste = pasting();
  const change = (control: string) => {
    const computers = [{ id: 'one', state: 'on', control }, { id: 'two', state: 'on', control: 'you' }];
    Object.assign(link.state, { computers });
    link.onUpdate({ computers });
  };
  change('you');
  link.onClipboard({ computer: 'two', text: 'A' });
  const reply = Promise.withResolvers<Reply>();
  link.call.mockReturnValueOnce(reply.promise);
  const first = paste(sender, 'one');
  await Promise.resolve();
  expect(link.call).toHaveBeenCalledOnce();
  change('ai');
  change('you');
  reply.resolve({ ok: true });
  expect(await first).toBe(false);
  expect(await paste(sender, 'one')).toBe('new');
  expect(link.call).toHaveBeenCalledTimes(2);
});

test('Paste between computers without blurring the window', async () => {
  focused = true;
  Object.assign(link.state, { computers: ['A', 'B'].map(id => ({ id, state: 'on', control: 'you' })) });
  const paste = pasting();
  for (const computer of ['A', 'B']) {
    ipc.emit('copied-in', sender, computer);
    link.onClipboard({ computer, text: computer + ' text' });
  }
  expect(await paste(sender, 'B')).toBe(true);
  expect(await paste(sender, 'A')).toBe('new');
  expect(link.call).toHaveBeenCalledExactlyOnceWith('setClipboard', { computer: 'A', text: 'B text' });
});

test('Initialize the in-memory clipboard from test data', async () => {
  focused = true;
  Object.assign(link.state, { computers: [{ id: 'A', state: 'on', control: 'you' }] });
  const paste = pasting();
  expect(await paste(sender, 'A')).toBe('new');
  expect(link.call).toHaveBeenCalledExactlyOnceWith('setClipboard', { computer: 'A', text: 'initial clipboard' });
  expect(clipboard.readText).not.toHaveBeenCalled();
});

test.each(['memory', 'system'])('Resend clipboard only after selected text is copied or cut with %s', async mode => {
  vi.stubEnv('DESKMUSTER_CLIPBOARD', mode);
  const { ClipboardGate } = await import('../../src/shell/clipboard.ts');
  const blur = vi.spyOn(ClipboardGate.prototype, 'blur');
  const page = Object.assign(new EventTarget(), { activeElement: {}, getSelection: () => 'selected text' });
  vi.stubGlobal('document', page);
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
  await import('../../src/shell/preload.ts');
  focused = true;
  Object.assign(link.state, { computers: [{ id: 'A', state: 'on', control: 'you' }] });
  const paste = pasting();
  const send = (action: string) => page.dispatchEvent(new Event(action, { cancelable: true }));
  const field = { value: 'draft', selectionStart: 1, selectionEnd: 1 };
  page.activeElement = field;
  ipc.emit('copied-in', sender, 'A');
  expect(send('copy')).toBe(mode !== 'memory');
  expect(send('paste')).toBe(mode !== 'memory');
  await paste(sender, 'A');
  expect(link.call).not.toHaveBeenCalled();
  page.activeElement = {};
  expect(send('copy')).toBe(mode !== 'memory');
  await paste(sender, 'A');
  expect(link.call).toHaveBeenCalledExactlyOnceWith('setClipboard', { computer: 'A', text: mode === 'memory' ? 'selected text' : 'initial clipboard' });
  ipc.emit('copied-in', sender, 'A');
  page.activeElement = field;
  field.selectionEnd = 4;
  expect(send('cut')).toBe(mode !== 'memory');
  expect(blur).toHaveBeenCalledTimes(mode === 'memory' ? 1 : 2);
  expect(send('copy')).toBe(mode !== 'memory');
  await paste(sender, 'A');
  expect(blur).toHaveBeenCalledTimes(mode === 'memory' ? 2 : 3);
  if (mode === 'memory') expect(link.call).toHaveBeenLastCalledWith('setClipboard', { computer: 'A', text: 'raf' });
  expect(clipboard.writeText).not.toHaveBeenCalled();
  expect(clipboard.readText).not.toHaveBeenCalled();
});

describe('Installed application shutdown', () => {
  beforeAll(() => { packaged = true; });
  afterAll(() => { packaged = false; });
  test.each(['normal quit', 'Close window', 'updates disabled', 'downloading', 'unsaved'])('Launch the updater only after normal exit for %s', async how => {
    link.state.settings.autoUpdate = how !== 'updates disabled';
    link.state.updateStatus = how === 'downloading' ? 'downloading' : 'ready';
    link.state.diskFull = how === 'unsaved';
    if (how === 'Close window') link.call.mockResolvedValue(offline);
    quit();
    await vi.advanceTimersByTimeAsync(21_000);
    expect(appExit).toHaveBeenCalledExactlyOnceWith(0);
    if (how === 'normal quit') {
      expect(launch).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/install\.mjs$/), join(dir, 'update.log'), {
        DESKMUSTER_DATA: dir, DESKMUSTER_WAIT: JSON.stringify([process.pid]),
      });
    } else expect(launch).not.toHaveBeenCalled();
  });
});

describe('Update in progress', () => {
  beforeAll(() => { packaged = active = true; });
  afterAll(() => { packaged = active = false; });
  test('Explain installation on duplicate launch and exit', () => {
    expect(dialog.showErrorBox).toHaveBeenCalledExactlyOnceWith('DeskMuster', 'A new version is being installed. Wait a minute, then open DeskMuster again.');
    expect(appExit).toHaveBeenCalledExactlyOnceWith(0);
  });
});

test('Open only confirmed web addresses from this window', async () => {
  const open = ipc.handle.mock.calls.findLast(([key]) => key === 'open-web')![1];
  for (const value of ['javascript:alert(1)', 'file:///tmp/foo', 'app://ui/', 'data:text/html,test', 'https://a@b/', 'https://example.org/\n', 'https:\\example.org', '//example.org', {}]) {
    expect(await open(sender, value)).toMatchObject({ ok: false });
  }
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  const url = 'https://example.org/abc';
  await open(sender, url);
  expect(dialog.showMessageBox).toHaveBeenCalledWith(win, expect.objectContaining({ detail: url, defaultId: 1, cancelId: 1 }));
  expect(openExternal).not.toHaveBeenCalled();
  dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
  await open(sender, url);
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
});

test('Show answer attachments immediately and wait for registration', async () => {
  const grant = Promise.withResolvers<Reply>();
  link.call.mockReturnValueOnce(grant.promise);
  const pick = ipc.handle.mock.calls.findLast(([key]) => key === 'pick-files')![1];
  const call = ipc.handle.mock.calls.findLast(([key]) => key === 'call')![1];
  const file = join(dir, 'Contract.docx');
  writeFileSync(file, 'attachment');
  dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [file] });
  const { files } = await pick(sender) as unknown as PickedFiles;
  expect(files[0]?.name).toBe('Contract.docx');
  const args = { task: 't', to: null, text: 'Use this one', files };
  const sent = call(sender, 'tell', args);
  await vi.advanceTimersByTimeAsync(20);
  expect(link.call.mock.calls).toEqual([['grant', { id: files[0]?.id, path: file }]]);
  grant.resolve({ ok: true });
  expect(await sent).toEqual({ ok: true });
  expect(link.call).toHaveBeenLastCalledWith('tell', args);
});
