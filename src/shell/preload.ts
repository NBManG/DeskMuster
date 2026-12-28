import { createRequire } from 'node:module';
import { join } from 'node:path';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Bridge, Link, Update } from '../contract/index.ts';
import { LiveScreens, type LiveParts, type Native } from './live.ts';

const listen = <T>(channel: string, got: (what: T) => void) => {
  const hear = (_: unknown, what: T) => got(what);
  ipcRenderer.on(channel, hear);
  return () => { ipcRenderer.off(channel, hear); };
};

const paste: LiveParts['paste'] = (computer) => ipcRenderer.invoke('paste-into', computer);
const type: LiveParts['type'] = (computer, text) => ipcRenderer.invoke('type-into', computer, text);

// LiveScreen handles guest shortcuts. A copy in the app invalidates the cached host clipboard.
const inMemory = process.env.DESKMUSTER_CLIPBOARD === 'memory';
if (inMemory) document.addEventListener('paste', e => e.preventDefault(), true);
for (const action of ['copy', 'cut']) document.addEventListener(action, e => {
  if (inMemory) {
    e.preventDefault();
    if (action === 'cut') return;
  }
  const field = document.activeElement as HTMLInputElement | null;
  const words = field && 'selectionStart' in field
    ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
    : document.getSelection()?.toString();
  if (words) ipcRenderer.send('copied-here', inMemory ? words : undefined);
}, true);

/** Keep the Windows native module and canvas in preload. The export is for instrumentation. */
export const screens = process.platform === 'win32'
  ? new LiveScreens({
    native: createRequire(__filename)(join(__dirname, '../native/screen.node')) as Native,
    join: (computer, ticket) => ipcRenderer.invoke('join-screen', computer, ticket), type, paste,
    copied: (computer) => ipcRenderer.send('copied-in', computer),
  })
  : null;

const bridge: Bridge = {
  language: process.argv.includes('--deskmuster-language=en') ? 'en' : 'zh',
  version: process.argv.find((a) => a.startsWith('--deskmuster-version='))?.split('=')[1] ?? '',
  onUpdate(got) { const off = listen<Update>('update', got); ipcRenderer.send('subscribe'); return off; },
  onLink: (got) => listen<Link>('link', got),
  call: (name, args) => ipcRenderer.invoke('call', name, args),
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  onDrop(got) {
    // Accept only paths from actual drops. Page scripts never supply or receive paths.
    const drop = (e: DragEvent) => {
      if (!e.isTrusted || !e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      const paths = Array.from(e.dataTransfer.files, file => webUtils.getPathForFile(file));
      void ipcRenderer.invoke('drop-files', paths).then(got);
    };
    document.addEventListener('drop', drop, true);
    return () => document.removeEventListener('drop', drop, true);
  },
  pickImage: () => ipcRenderer.invoke('pick-image'),
  saveFiles: (files) => ipcRenderer.invoke('save-files', files),
  copyText: (text) => ipcRenderer.send('copy-text', text),
  openWeb: (url) => ipcRenderer.invoke('open-web', url),
  openFile: (file) => ipcRenderer.invoke('open-file', file),
  usage: (computer, part) => ipcRenderer.invoke('usage', computer, part),
  showScreen: (box, computer, pid, onSize, onPaste) => screens?.attach(box, computer, pid, onSize, onPaste) ?? { change() {}, control() {}, detach() {} },
  setTone: (tone) => ipcRenderer.send('tone', tone),
  ready: () => ipcRenderer.send('ready'),
  onQuitAsked: (got) => listen('quit-asked', got),
  quit: () => ipcRenderer.send('quit'),
};
contextBridge.exposeInMainWorld('deskmuster', bridge);
