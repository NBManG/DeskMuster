import * as zh from './names-zh.ts';
import type { FileKind, Flag, Spec } from '../contract/index.ts';

export const FLAGS: Flag[] = ['teal', 'ochre', 'indigo', 'moss', 'plum', 'slate'];
export const MOST = 16;
export const OFFICE: Spec = { cores: 2, memory: 3, disk: 40, apps: ['LibreOffice', 'Chromium'] };

export function countUp(name: string, k: number): string {
  if (k === 0) return name;
  const m = /^(.*?)(\d+)$/.exec(name);
  return m ? `${m[1]}${Number(m[2]) + k}` : `${name} ${k + 1}`;
}
export const highest = (names: string[]): number => Math.max(0, ...names.map((n) => Number(zh.officeName.exec(n)?.[1] ?? 0)));
export const mask = (key: string): string => key.length <= 8 ? '…' : `${/^(sk-or-v1-|sk-ant-|sk-|[^-]{0,4})/.exec(key)?.[0] ?? ''}…${key.slice(-4)}`;
export { after } from './names-zh.ts';

const SHEETS = /\.(xlsx?|csv|ods)$/i, IMAGES = /\.(png|jpe?g|webp|gif|bmp)$/i;
export const kindOf = (name: string): FileKind => SHEETS.test(name) ? 'sheet' : IMAGES.test(name) ? 'image' : 'doc';
