/** Keep permission and refusal detection in sync with the guest. */
import type { Step } from '../../contract/index.ts';
import { NO, AROUND, MAY, FIRST, ACT, DOES, PRESS, FIRM, CHOICE, DEED, ASKS, JOIN, FRAME, SAID, TOLD, YOU, KINDS, TALK, IF_SO, NAMED, MAKES,
  hanPair, feeName, feeVerb, feeSuffix, recipient, toRecipient, omitted, filenamePrefix, canceled, conjunction, you } from './refusal-zh.ts';
import { words } from './words.ts';

export interface No { language?: 'en' | 'zh'; step: string; nth: number; about: string; pay: boolean; on: boolean }

const SENTENCE = /(?:“[^”]*”|「[^」]*」|https?:[/]{2}[^\s“”，。；？（）()]+|[.](?!\s)|[^.。？！?!\n])+[。？！?!]*/g;
const EN_NO = /^\s*(?:no(?:,? thanks)?|cancel|decline|do not allow|don[\x27’]t allow)[.!\s]*$/i;
const EN_ASK = /(?:\b(?:(?:can|may|should|shall|could) (?:i|we)|do you want me to|would you like me to|ok to) (?:go ahead and )?|(?:^|[.])\s*)(?:click|press|pay|transfer|purchase|buy|place (?:an?|the|this) order|send|submit|publish|sign in|log in|register|delete|overwrite|discard|cancel|leave this page|proceed|continue)\b[^?]*\?/i;
const EN_CHOICE = /\b(?:which|what|how|or)\b/i;
export const SHARED = { EN_NO, EN_ASK, EN_CHOICE, NO, AROUND, MAY, DOES, PRESS, FIRM, CHOICE, DEED, SENTENCE };
export const PARTS = { FIRST, ACT };
export const plainNo = (text: string): boolean => { const rest = text.replace(NO, ''); return EN_NO.test(text) || rest !== text && !rest.replace(AROUND, ''); };
const bare = (text: string): string => text.replace(/“[^”]*”|「[^」]*」|https?:\/\/[^\s“”，。；？（）()]+/g, '');
const sentences = (text: string): string[] => text.replace(JOIN, '，').match(SENTENCE) ?? [];
const leave = (text: string): string[] => sentences(text).filter((s) => MAY.test(bare(s)) || DOES.test(bare(s)) || PRESS.test(s) || EN_ASK.test(bare(s)));
const chosen = (text: string): boolean => CHOICE.test(bare(text)) || EN_CHOICE.test(bare(text));
export const permission = (text: string): boolean => leave(text).some((s) => !chosen(s));
export const refuses = (text: string, asked: string): boolean => plainNo(text) && (permission(asked) || FIRM.test(text) && (!chosen(asked) || sentences(asked).some((s) => ASKS.test(bare(s)) && (PRESS.test(s) || DEED.test(bare(s))))));

const pairs = (s: string): Set<string> => new Set([...s].slice(1).map((c, i) => ([...s][i] as string) + c).filter((x) => hanPair.test(x)));

const specifics = (s: string): string[] => [...s.matchAll(/https?:\/\/[^\s“”，。；？（）()]+|“[^”]{1,40}”|「[^」]{1,40}」|[\w.@-]*[A-Za-z0-9][\w@-]*\.[A-Za-z]{2,5}|\d+(?:\.\d+)?/g)].map(([x]) => x);
const sameMatter = (text: string, before: string): boolean => {
  const now = pairs(text.replace(FRAME, ' ')), old = pairs(before.replace(FRAME, ' ')), both = [...now].filter((x) => old.has(x)).length, had = specifics(before);
  return text === before || now.size > 0 && (both === now.size || both > 1 && both >= 0.5 * Math.min(now.size, old.size)) && specifics(text).every((x) => had.includes(x) || /^http/.test(x) && !/http/.test(before));
};
export const about = (no: No, asked: Pick<No, 'step' | 'about' | 'pay'>): boolean => sameMatter(asked.about, no.about) || no.pay && asked.pay && (!no.step || !asked.step || no.step === asked.step);

const languages = [words('zh'), words('en')];
export const OURS: string[] = languages.flatMap(say => [say.step.yours, say.lines.starting, say.lines.next]);
export function askedAt(steps: Step[]): Pick<No, 'step' | 'nth'> {
  const k = steps.findIndex((s) => s.state === 'asking' && !OURS.includes(s.text)), step = steps[k]?.text ?? '';
  return { step, nth: steps.slice(0, Math.max(k, 0)).filter((s) => s.text === step).length };
}
export const refused = (s: Step): boolean => s.state === 'todo' && languages.some(say => s.note === say.step.refused);
const at = (steps: Step[], { step, nth }: No): number => { const all = steps.flatMap((s, i) => step && s.text === step ? [i] : []); return all[Math.min(nth, all.length - 1)] ?? -1; };
export function barred(steps: Step[], noes: No[] = []): Step[] {
  const all = [...steps];
  for (const no of noes) {
    const k = at(all, no), s = all[k];
    if (!s || refused(s) || s.state === 'asking') continue;
    no.on = s.state === 'doing';
    all[k] = { ...s, state: 'todo', note: words(no.language ?? 'zh').step.refused };
  }
  return all;
}
export function unbarred(steps: Step[], noes: No[] = [], only = false): Step[] {
  const all = [...steps];
  for (const no of noes) {
    const k = at(all, no), s = all[k];
    if (s && refused(s) && (no.on || !only)) all[k] = { ...s, state: no.on ? 'doing' : 'todo', note: null };
  }
  return all;
}

const MOST = 60;
const clauses = (s: string): string[] => s.match(/(?:“[^”]*”|「[^」]*」|[^，])+?(?:，|$)/g) ?? [];
function held(text: string): string {
  let out = '';
  for (const x of clauses(text)) { if ([...out + x].length > MOST) break; out += x; }
  if (!out) return `${[...text].slice(0, MOST).join('')}……`;
  return out.length === text.length ? text : `${out.replace(/，$/, '')}。`;
}
export const toldOf = (said: string, only = false): string => toldParts(said, only).join(/[a-z][.!?]\s/i.test(said) ? ' ' : '');
const phrases = (said: string): string[] => said.replace(/^[#>*\-\s]+|\*\*|`/gm, '').split(/(?<=[。！？])(?![”」』）])|\n/).map((x) => x.trim()).filter(Boolean)
    .map((x) => /[。！？…][”」』）]?$/.test(x) ? x : `${x.replace(/[，、；：,;:.]+$/, '')}。`);

const OVER = KINDS[KINDS.length - 1] as RegExp;

const matters = (text: string): string[] => {
  const s = text.replace(/https?:\/\/[^\s“”，。；？（）()]+/g, ' ');
  return [...[...s.matchAll(feeName)].map(([, x]) => x as string).filter((x) => !feeVerb.test(x)).map((x) => `${x}${feeSuffix}`), ...[...s.matchAll(recipient)].map(([, x]) => `${toRecipient}${(x as string).slice(0, 2)}`), ...s.match(NAMED) ?? []];
};
const apart = (one: string[], other: string[]): boolean => one.length > 0 && other.length > 0 && !one.some((x) => other.some((y) => x.endsWith(y) || y.endsWith(x)));

export function absent(text: string, noes: Pick<No, 'about'>[], there: string[], said: string): string[] {
  const wanted = [...new Set([...text.replace(/https?:\/\/[^\s“”，。；？（）()]+/g, ' ').matchAll(MAKES)].map(([, quoted, plain]) => ((quoted ?? plain) as string).split('/').at(-1) as string))], have = there.map((f) => f.split('/').at(-1));
  return wanted.filter((n) => !have.includes(n) && !noes.some((x) => x.about.includes(n)) && unsaid([n], said).length > 0);
}
export const unsaid = (names: string[], said: string): string[] => names.filter((n) => !sentences(said).some((s) => s.includes(n) && omitted.test(s)));
export function missed(steps: { text: string; full: string }[], noes: (Pick<No, 'about'> & Partial<Pick<No, 'step'>>)[], files: string[]): string[] {
  const kept = [...files.map((f) => f.split('/').at(-1) as string), ...noes.filter((n) => OVER.test(n.about)).flatMap((n) => n.about.match(NAMED) ?? [])];
  const names = (full: string): boolean => (full.replace(/https?:\/\/[^\s“”，。；？（）()]+/g, '').match(NAMED) ?? []).some((n) => kept.includes(n) || kept.some((f) => n.endsWith(f) && filenamePrefix.test(n.slice(0, -f.length))));
  const same = (text: string, full: string): boolean => KINDS.some((k) => k.test(text) && noes.some((n) => k.test(n.about) && !apart(matters(full), matters(`${n.step ?? ''} ${n.about}`))));
  return steps.filter(({ text, full }) => !TALK.test(text) && !IF_SO.test(full) && !same(text, full) && !names(full)).map((s) => s.text);
}
export function toldParts(said: string, only = false): string[] {
  const english = /\byou (?:said [“"']?no\b|declined|refused|did not approve|didn['’]t approve)/i;
  if (english.test(said)) {
    const parts = said.split(/(?<=[.!?])\s+|\n/), found: string[] = [];
    for (const [i, part] of parts.entries()) {
      if (!english.test(part)) continue;
      const next = parts[i + 1];
      found.push(next && !/skipped|didn['’]t|did not/i.test(part) && /not|didn['’]t|skipped/i.test(next) ? part + ' ' + next : part);
    }
    return found.slice(0, 2);
  }
  const all = phrases(said), found: string[] = [];
  for (let i = 0; i < all.length && found.length < 2; i++) {
    let one = all[i] as string;
    const hit = (only ? SAID : TOLD).exec(one);
    if (!hit) continue;
    const clear = canceled.test(one.replace(hit[0], '').replace(/“[^”]*”|「[^」]*」/g, ''));
    if (!clear || [...one].length > MOST) {
      let at = 0;
      for (const x of clauses(one)) { if (at + x.length > hit.index) break; at += x.length; }
      one = one.slice(at).replace(conjunction, '');
    }
    if (!clear && all[i + 1]) one += all[++i] as string;
    found.push(held(one.replace(YOU, you)));
  }
  return found;
}
