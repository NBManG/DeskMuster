import type { Fail, Settings } from '../contract/index.ts';
import { en } from './en.ts';
import { zh, type Text } from './zh.ts';

const languages: Record<Settings['language'], Text> = { zh, en };
export const textIn = (language: Settings['language'] = 'zh'): Text => languages[language];
export const languageOf = (locale: string): Settings['language'] => /^zh(?:[-_]|$)/i.test(locale) ? 'zh' : 'en';
export type { Text };

export const explain = (text: Text, fail: Fail | keyof Text['fail']): string =>
  typeof fail === 'string' ? text.fail[fail] : text.tooBig(fail.tooBig) + (fail.also ? (text === en ? ' ' : '') + text.fail[fail.also] : '');
