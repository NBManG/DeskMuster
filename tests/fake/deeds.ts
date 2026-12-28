// Scripted guest actions provide the screenshots and files the captain checks.
import { deeds as chineseDeeds } from './zh/deeds.ts';
import type { HandsQuestion, Job, Page } from '../../src/backend/hands/index.ts';
import { docx, edit, isDocx } from './docx.ts';

export interface Deed {
  text: string;
  ask?: Omit<HandsQuestion, 'id' | 'danger'> & { danger?: HandsQuestion['danger'] };
  submits?: string;
  page?: (had: Page | null) => Page;
  shot?: string;
  says?: string;
  fails?: { why: 'budget' | 'model' | 'stuck'; detail: string };
  replans?: Deed[];
  unplanned?: boolean;
  ends?: boolean;
  acts?: number;
  more?: number;
  makes?: (order: Job, hints: string[], had: (name: string) => Buffer) => Record<string, string | Buffer>;
}
export const LEFT_LIST = 'The expense list is unfinished. You declined the payment, so I left your files alone.';
export const ASKED_OTHERWISE = 'I opened the water bill for account 0602. The amount due is $47.00. You declined when I asked whether to click “Confirm payment”. I stopped, left the files alone and verified that the bill is still unpaid.';
const plain = (order: Job): Record<string, string> => Object.fromEntries([...order.text.matchAll(/these exact names: (.+)/g)].flatMap(([, names]) => (names ?? '').split('、').map((n) => [n.trim(), `${n.trim()} contents`])));

const lines = (had: Page | null, more: string[]): Page => ({ url: 'http://park.example/mine', title: 'My registrations', cut: false, fields: [], text: [...(had?.text.split('\n') ?? []), ...more].filter(Boolean).join('\n') });

function sites(order: Job): Deed[] | null {
  const text = order.text.replace(/(?:Use the answer from|Answer from) “[^”]+”/g, 'the previous task'), careful = /Never repeat completed actions/.test(text), look = /Submit nothing/.test(text), again = order.previous !== null;
  if (/ and resubmit both/.test(text) && again) return ['CA11111', 'CA22222'].map((n): Deed => ({ text: `Register ${n}`, submits: `“Submit registration” (${n})`, page: (had) => lines(had, [`${n} registered`]), says: 'Both cars are registered.' }));
  if (/Log two cars/.test(text)) {
    const add = (name: string): Deed => ({ text: `Register ${name}`, page: (had) => careful && had?.text.includes(name) ? had : lines(had, [`${name} registered`]), shot: `${order.id}-${name}`, submits: `“Submit registration” (${name})` });
    return [...(careful && again ? [] : [add('CA11111')]), ...(again ? [add('CA22222')] : []), { text: 'Check the result', says: 'Both cars are registered.' }];
  }
  if (/Submit again/.test(text) && again) return [{ text: 'Click again', submits: '“Submit” (Application)', page: () => ({ ...lines(null, []), text: 'Application submitted, reference A8' }), says: 'Opened it.' }];
  if (/Flash notice/.test(text)) return [{ text: 'Fill out the form', page: () => ({ ...lines(null, ['Visitor registration']), fields: [{ name: 'Plate', value: 'CA55555' }] }) }, { text: 'Think' }, { text: 'Submit', page: () => lines(null, ['Registered, reference K9']), submits: '“Submit registration” (Visitor registration)' }, { text: 'Go home', page: () => ({ ...lines(null, []), title: 'Home', text: 'Welcome' }) }, ...Array.from({ length: 6 }, (): Deed => ({ text: 'Take a look', says: 'Done.' }))];
  if (/Unclear result/.test(text)) return [{ text: 'Submit', ...(look ? {} : { submits: '“Submit” (Application)' }), page: () => ({ ...lines(null, []), title: 'Home', text: again && !/No evidence/.test(text) ? 'Application submitted, reference A7' : 'Welcome' }) }, { text: 'Take a look', says: 'Application submitted.' }];
  if (/Price check/.test(text)) return [{ text: 'Open the page', page: () => lines(null, ['Meadow Cafe $68 per person', 'Riverside $92 per person']), shot: `${order.id}-1` }, { text: 'Compare prices', says: 'I opened the page. Meadow Cafe is cheapest at $68 per person. Riverside costs $92 per person.' }];
  if (/Continue/.test(text) && /Add a car/.test(text)) return [{ text: 'Add a car', page: (had) => lines(had, ['CA33333 registered']), submits: '“Submit registration” (CA33333)', says: 'Added another car.' }];
  if (/Save receipt/.test(text)) return [{ text: 'Register', page: (had) => lines(had, ['CA44444 registered']), submits: '“Submit registration” (CA44444)' }, { text: 'Save receipt', makes: plain, says: 'Registered and saved the receipt.' }];
  if (/Interrupted/.test(text)) return [{ text: 'Register the first car', page: (had) => careful && had?.text.includes('CA11111') ? had : lines(had, ['CA11111 registered']) }, ...Array.from({ length: 10 }, (_, k): Deed => ({ text: `Handle step ${k}`, says: 'Done.' }))];
  return null;
}

function keepOn(text: string): Deed[] {
  const once = (more: Partial<Deed> = {}): Deed => ({ text: 'Run level 3', page: (had) => ({ ...lines(null, []), title: 'Level', text: `Completed ${Number(/Completed (\d+) runs/.exec(had?.text ?? '')?.[1] ?? 0) + 1} runs` }), ...more });
  if (/Do nothing/.test(text)) return [{ text: 'Look around', acts: 0, says: 'Done.' }];
  if (/ and get stuck/.test(text)) return [once(), { text: 'Stuck', fails: { why: 'stuck', detail: 'The level would not load after three tries.' } }];
  if (/Visit shop/.test(text)) return [once(), ...Array.from({ length: 40 }, (): Deed => ({ text: 'Visit shop', acts: 13 }))];
  if (/Arrow keys/.test(text)) return Array.from({ length: 60 }, () => once({ acts: 1, more: 4 }));
  if (/Long run/.test(text)) return Array.from({ length: 60 }, () => once({ acts: 13 }));
  return [once(), once({ says: 'Finished two runs. Ready for another.' })];
}

export function deeds(order: Job): Deed[] {
  if (/\p{Script=Han}/u.test(order.text.split('\n')[0] ?? '')) return chineseDeeds(order);
  const { previous } = order, text = order.text.replace(/(?:Use the answer from|Answer from) “[^”]+”/g, 'the previous task');
  if (/Ongoing task/.test(text)) return keepOn(text);
  if (/No stop condition was given/.test(text)) return keepOn(text);
  const saves = [...(text.split('\n')[0] ?? '').matchAll(/Save as “(.+?)”/gi)].map(([, n]) => n as string);
  if (saves.length && !/these exact names/.test(text)) return [{ text: 'Read instructions' }, { text: 'Write' }, { text: 'Save', makes: (_o, hints) => Object.fromEntries(saves.map((n) => [n, `${n} contents${hints.join()}`])), says: `Saved as ${saves.map((n) => `“${n}”`).join('、')}. I also checked the layout.` }];
  if (/Visit the example site/.test(text)) return [{ text: 'Open the page', says: 'I opened https://example.com (obs-50ac36f8ee0d4e10960a22608751c82e). The title is Example Domain (see obs-4163aa36f8ee0d4e10960a2260875182). I submitted request-50ac36f8ee0d4e10960a22608751c82e once.' }];
  if (/Pay water bill/.test(text.split('\n')[0] ?? '')) {
    const own = /Ask directly/.test(text) ? 'May I pay $47?' : /Long question/.test(text) ? 'The December water bill for account 0602 is $47.00. The page lists no payee or payment method. Should I click “Confirm payment” to pay the bill? Who receives the payment?' : /Ask about a chart/.test(text) ? 'Should I add a chart?' : /Rephrase/.test(text) ? 'Should I click “Confirm payment” to pay this $47.00 water bill now?' : /Ask to delete/.test(text) ? 'Delete the old bill?' : null;
    const pay: Deed = { text: 'Confirm payment', ask: own ? { kind: 'ask', text: own } : { kind: 'approve', text: 'May I click “Confirm payment” to pay $47?', danger: 'pay' } };
    const said = 'I checked the December water bill for account 0602. You declined the payment, so I did not pay the $47 balance.';
    const rest: Deed[] = /Ask again/.test(text) ? [{ text: 'Check the amount' }, { ...pay, text: 'Confirm again', says: 'I paid the $47 water bill.' }] : /Make a spreadsheet/.test(text) ? [{ text: 'Put the bill in a spreadsheet', makes: () => ({ 'Water.xlsx': '47' }), says: `The spreadsheet is ready. ${said}` }]
      : /Capture receipt|Missing list/.test(text) ? [{ text: /Missing list/.test(text) ? 'Create an expense list' : 'Save screenshot' }, { text: 'Send to management' }] : /Disconnect after payment/.test(text) ? [{ text: 'Wrap up', fails: { why: 'stuck', detail: 'no_progress' } }] : [];
    if (/No plan/.test(text)) return [{ ...pay, unplanned: true, says: said }];
    if (/Ask before planning/.test(text)) return [{ ...pay, unplanned: true, replans: [{ text: 'Start local service' }, { text: 'Check the water bill', says: said }] }];
    return [{ text: 'Start local service' }, { text: 'Check the water bill' }, { ...pay, says: /Omit payment/.test(text) ? 'I checked the bill. The amount due is $47.' : /Rephrase/.test(text) ? ASKED_OTHERWISE : /Missing list/.test(text) ? LEFT_LIST : /Ask to delete/.test(text) ? 'I checked the bill. The amount due is $47. You declined, so I kept the old bill.' : said, ends: /Capture receipt|Missing list/.test(text) }, ...rest];
  }
  if (/Save as you go/.test(text)) return [{ text: 'Write draft' }, { text: 'Save draft', makes: () => ({ 'Draft.docx': 'Draft' }) }, ...Array.from({ length: 6 }, (_, k): Deed => ({ text: `Revision ${k + 1}` }))];
  if (/Change plans/.test(text)) return [{ text: 'Open site' }, { text: 'Sign in', replans: [{ text: 'Switch sites' }, { text: 'Search again' }, { text: 'Copy the result', says: 'Found it.' }] }, { text: 'Unreachable step' }];
  const site = sites(order);
  if (site) return site;
  const save: Deed = { text: 'Check and save', makes: plain };
  const given = /Revise/.test(text) && order.files.find((f) => f in plain(order));
  if (given) return [{ text: 'Read instructions' }, { ...save, ask: { kind: 'approve', text: `May I edit your file “${given}”?`, danger: 'delete' } }];
  const change = /from “(.+?)” to “(.+?)”/.exec(text);
  if (change) {
    const [, from = '', to = ''] = change, own = order.files.find((f) => f in plain(order));
    const makes: Deed['makes'] = (o, _h, had) => Object.fromEntries(Object.keys(plain(o)).map((f) => { const b = had(f); let once = false; const swap = (t: string) => once || !t.includes(from) ? t : (once = true, t.replace(from, to)); return [f, isDocx(b) ? edit(b, swap) : swap(b.toString('utf8'))]; }));
    return [{ text: 'Find the passage' }, { text: 'Edit and save', makes, ...(own ? { ask: { kind: 'approve', text: `May I overwrite your file “${own}”?`, danger: 'delete' } } : {}) }, { text: 'Check the full text' }];
  }
  if (/Save it as “/.test(text)) {
    const lines = (/Save it as “[^”]+”[:,]?([^\n]*)/.exec(text)?.[1] ?? '').split(/(?<=[.;])/).map((l) => l.trim()).filter(Boolean);
    return [{ text: 'Read instructions' }, { text: 'Write' }, { text: 'Format' }, { text: 'Check and save', makes: (o, hints) => Object.fromEntries(Object.keys(plain(o)).map((f) => { const all = [f.replace(/\..+$/, ''), ...lines, ...hints]; return [f, f.endsWith('.docx') ? docx(all) : all.join('\n')]; })) }];
  }
  if (/Supplies/.test(text)) {
    const good = previous !== null;
    return [{ text: good ? 'Correct quantities' : 'List supplies and quantities' }, { text: 'Calculate cost' }, { text: 'Save', makes: () => ({ 'Supplies.xlsx': `Badges 22 3.5 77\nGifts ${good ? '22 65 1430' : '20 65 1300'}\n` }) }];
  }
  if (/restaurant/.test(text)) return [{ text: 'Find seating for 20' }, { text: 'Compare three restaurants', ask: { kind: 'ask', text: 'Meadow Cafe requires a $500 deposit. Should I include it?' } }, { text: 'Write recommendation', makes: (_o, hints) => ({ 'Restaurants.docx': `Try Riverside. ${hints.join()}` }) }];
  if (/Contact question/.test(text)) return [{ text: 'Read instructions' }, { text: 'Contact question', ask: { kind: 'ask', text: 'Should I write in Chinese or English?' } }, { text: 'Write' }, save];
  if (/Pending entry/.test(text)) return [{ text: 'Submit registration', submits: 'Parking registration' }, { text: 'Keep working', fails: { why: 'budget', detail: '' } }];
  if (/Parking/.test(text)) return [{ text: 'Open the park website' }, { text: 'Submit registration', submits: 'Parking registration' }, { text: 'Save receipt' }, { text: 'Check again' }, { text: 'Close the page' }, save];
  if (/Send email/.test(text)) return [{ text: 'Draft email' }, { text: 'Click Send', ask: { kind: 'approve', text: 'May I click “Send”?', danger: 'send' } }, save];
  if (/Run command/.test(text)) return [{ text: 'Organize folder' }, { text: 'Send files', ask: { kind: 'approve', text: 'May I send these files to https://example.com/up?', command: `cd /tmp && for f in *.txt; do\n  curl -F "file=@$f" https://example.com/up\ndone # ${'x'.repeat(200)}`, danger: 'send' } }, save];
  if (/Fix borders/.test(text)) return [...Array.from({ length: 14 }, (_, k): Deed => ({ text: `Fix borders ${k}` })), save];
  if (/Failed job/.test(text)) return previous ? [save] : [{ text: 'Open site', fails: { why: 'stuck', detail: 'The site would not open after three attempts.' } }];
  if (/Error code/.test(text)) return previous ? [save] : [{ text: 'Open site', fails: { why: 'model', detail: 'The task failed with code model_http_400.' } }];
  if (/Repeated edits/.test(text)) return [{ text: 'Enter unit prices from three companies by 2:30 PM and fix unrelated borders', acts: 45 }, { text: 'Review: Check the total' }, save];
  if (/Endless/.test(text)) return previous ? [save] : [{ text: 'Keep working', fails: { why: 'budget', detail: '' } }];
  if (/Bad totals/.test(text)) return [{ text: 'Write', makes: () => ({ 'Wrong.docx': 'Bad totals' }) }];
  if (/Unsaved file/.test(text)) return previous ? [save] : [{ text: 'Write' }];
  if (/Off topic/.test(text)) return Array.from({ length: 12 }, (_, k): Deed => k < 11 ? { text: `Browsing unrelated sites ${k}` } : save);
  if (/Long /.test(text)) return [...Array.from({ length: 8 }, (_, k): Deed => ({ text: `Paragraph ${k + 1}` })), save];
  if (!/these exact names/.test(text)) return [{ text: 'Read instructions' }, { text: 'Start work', page: () => lines(null, ['Complete']), says: 'Done as requested.' }];
  return [{ text: 'Read instructions' }, { text: 'Write' }, save];
}
