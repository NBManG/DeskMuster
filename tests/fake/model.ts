// Keep simulated tool calls deterministic across retries.
import { answer as chineseAnswer } from './zh/model.ts';
import type { Plan, NewTask } from '../../src/backend/boss/boss.ts';

export interface Asked { messages: { role: string; content: unknown }[]; tools: { function: { name: string } }[] }

const flat = (content: unknown): string => typeof content === 'string' ? content : Array.isArray(content) ? content.map((p: { text?: string }) => p.text ?? '').join('\n') : '';
const task = (key: string, title: string, make: string, text: string, more: Partial<NewTask> = {}): NewTask =>
  ({ key, title, short: title, brief: text, text, files: [], after: [], makes: make ? [make] : [], gives: make ? [] : ['deed'], follows: '', until: '', budget: 0, rules: ['Complete the request'], computer: '', ask: '', ...more });

export function answer(asked: Asked): unknown {
  const tool = asked.tools[0]?.function.name ?? '';
  const input = flat(asked.messages.findLast((m) => m.role === 'user')?.content);
  if (/\p{Script=Han}/u.test(input.split('User request:\n').at(-1) ?? '')) return chineseAnswer(asked);
  const said = flat(asked.messages[1]?.content);
  if (tool === 'send') {
    const x = asked.messages.at(-1)?.role === 'tool' ? { say: 'OK.' } : send(flat(asked.messages.findLast((m) => m.role === 'user')?.content));
    const calls: [string, object][] = [
      ...(x.tasks ?? []).map((t): [string, object] => ['until' in t ? 'repeat' : 'send', { ...t, ...(x.before ? { before: true } : {}) }]),
      ...(x.changes ?? []).map((args): [string, object] => ['change', args]),
    ];
    if (!calls.length) calls.push(['say', { text: x.say }]);
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: calls.map(([name, args], i) => ({ id: 'c' + i, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } };
  }
  const args = tool === 'arrange' ? plan(said) : tool === 'verdict' ? verdict(said) : tool === 'look' ? (said.includes('Stop condition: ') ? keeping(said) : look(said)) : known(said);
  return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } };
}

function send(said: string): { tasks?: object[]; changes?: { task: string; do: string; text?: string }[]; before?: boolean; say?: string } {
  const text = said.split('User request:\n').at(-1) ?? '', facts = JSON.parse(/Current state:\n([\s\S]*?)\n\nHistory:/.exec(said)?.[1] ?? '{}') as { tasks: string[] };
  const at = (name: string) => facts.tasks.map((t) => /^(.+?)“(.+?)”/.exec(t)).findLast((m) => m?.[2]?.includes(name))?.[1] ?? '', short = (x: string) => x.replace(/,? *Save as “.+?”|[,.]$/gi, '').trim();
  if (/^(Thanks|Hello)/.test(text)) return { say: 'You’re welcome.' };
  const many = /^Separate tasks: (.+)$/.exec(text)?.[1]?.split('; ');
  if (many) return { tasks: many.map((x) => ({ title: short(x), part: x })), say: 'OK, I’ll do all three together.' };
  const chain = /^First (.+), then (.+)$/.exec(text);
  if (chain) return { tasks: [{ title: short(chain[1] ?? ''), part: chain[1] }, { title: short(chain[2] ?? ''), part: chain[2], after: ['1'] }] };
  const on = /^(Keep going|Run \d+ times): (.+)$/.exec(text);
  if (on) return { tasks: [{ title: short(on[2] ?? ''), until: on[1] === 'Keep going' ? 'I say stop' : on[1] }] };
  const add = /^Update (.+?): /.exec(text);
  if (add) return { changes: [{ task: at(add[1] ?? ''), do: 'hint', text }] };
  const onto = /^Continue (.+?): (.+)$/.exec(text);
  if (onto) return { tasks: [{ title: short(onto[2] ?? ''), follows: at(onto[1] ?? '') }] };
  if (/^Stop (.+)$/.test(text)) return { changes: [{ task: at(text.slice(5)), do: 'cancel' }] };
  return { tasks: [{ title: short(text) }], ...(/same as before/.test(text) ? { before: true } : {}) };
}

// Use short titles to select the scripted guest actions for these requests.
const examples = new Map([
  ['Send an email to the team.', 'Send email'],
  ['Draft a note for our contact.', 'Contact question'],
  ['Draft a note for our contact in Chinese.', 'Contact question in Chinese'],
  ['Register my car for parking.', 'Parking'],
  ['Get a parking permit.', 'Parking permit'],
  ['Calculate the totals.', 'Bad totals'],
  ['Use a formula for the total.', 'Hidden formula'],
  ['Upload the text files.', 'Run command'],
  ['Keep processing the queue.', 'Endless job'],
  ['Write a short report.', 'Off topic'],
  ['Register a visitor.', 'Register'],
  ['Draft a notice.', 'Notice'],
  ['Draft a holiday notice.', 'Holiday notice'],
]);

function plan(said: string): Plan {
  const text = said.split('User request:\n').at(-1) ?? '';
  const p: Plan = { computers: [], tasks: [], changes: [], power: [], say: 'OK.' };
  const facts = JSON.parse(/Current state:\n([\s\S]*?)\n\nConversation:/.exec(said)?.[1] ?? '{}') as { tasks: { id: string; name: string; outputs?: string[] }[]; attachments: string[] };
  const at = (name: string) => facts.tasks.find((t) => t.name.includes(name))?.id ?? '';
  const change = /^In “(.+?)”, change .*from “.+?” to “.+?”/.exec(text);
  if (change) {
    const [, name = ''] = change, given = facts.attachments.find((f) => f.startsWith(name));
    const last = facts.tasks.filter((t) => t.outputs?.some((f) => f.startsWith(name))).sort((a, b) => Number(b.id.slice(2)) - Number(a.id.slice(2)))[0];
    const file = given ?? last?.outputs?.find((f) => f.startsWith(name));
    if (file) { p.tasks = [task('a', `Edit ${name}`, file, text, { files: [{ name: file, from: given ? 'user' : last?.id ?? '' }] })]; p.say = 'OK, I’ll change only that.'; return p; }
  }
  const on = /^(Keep going|Run (\d+) times): (.+)$/.exec(text);
  if (on) { const [, , n, what = ''] = on, usd = Number(/ask at \$(\d+)/.exec(what)?.[1] ?? 0); p.tasks = [task('a', what, '', what, { until: n ? `Run ${n} times` : 'I say stop', budget: usd, rules: [what] })]; p.say = 'OK, starting now.'; return p; }
  const ends = /^(?:Stop running levels|Ask at \$(\d+) instead)$/.exec(text), live = facts.tasks.find((t) => (t as { notes?: string }).notes?.includes('Ongoing'));
  if (ends && live) { p.changes = [{ task: live.id, do: ends[1] ? 'budget' : 'cancel', computer: '', text: ends[1] ?? '' }]; p.say = 'OK.'; return p; }
  if (/Save it as “/.test(text)) {
    const many = /Create (one|two|three) office computers?/.exec(text)?.[1];
    if (many) p.computers.push({ count: ['one', 'two', 'three'].indexOf(many) + 1, cores: 2, memory: 3, disk: 40, name: '' });
    const parts = text.split(/(?:First|Second|Third|Fourth|Fifth|Sixth), /), made = new Map<string, string>();
    p.tasks = (parts.length > 1 ? parts.slice(1) : parts).map((part, k) => {
      const name = /Save it as “(.+?)”/.exec(part)?.[1] ?? '', file = `${name}${part.includes('Excel') ? '.xlsx' : '.docx'}`, key = String(k), from = [...made].find(([n]) => new RegExp(`After ${n}`).test(part));
      const t = task(key, name, file, part, { files: from ? [{ name: from[1], from: String([...made.keys()].indexOf(from[0])) }] : [], ask: part.includes('Ask me first') ? 'Where is it, and who is the contact?' : '' });
      made.set(name, file);
      return t;
    });
    p.say = `I’ll do ${p.tasks.length} tasks.`;
    return p;
  }
  const count = /Create (two|three) office computers/.exec(text)?.[1];
  if (count) { p.computers.push({ count: count === 'two' ? 2 : 3, cores: 2, memory: 4, disk: 40, name: '' }); p.say = `I’ll set up ${count} office computers.`; return p; }
  if (/visiting clients/.test(text)) {
    const names = facts.attachments[0] ?? '';
    const from = [{ name: names, from: 'a' }];
    p.tasks = [
      task('a', 'Remove duplicates', names, `Remove duplicates from ${names} for 20 visitors`, { files: [{ name: names, from: 'user' }] }),
      task('b', 'Supply list', 'Supplies.xlsx', 'Supplies for 20 visitors', { files: from, rules: ['Order 22 of each item'] }),
      task('c', 'Compare restaurants', 'Restaurants.docx', 'Compare three restaurants that can seat 20', { files: from }),
    ];
    p.say = 'Three tasks. I’ll remove duplicates first, then run the other two together.';
    return p;
  }
  const off = /^Shut down (Office \d)(?:, then prepare (.+))?$/.exec(text);
  if (off) { const [, name = '', what] = off; p.power = [{ computer: name, do: 'shut_down' }]; if (what) p.tasks = [task('a', what, `${what}.docx`, what)]; return p; }
  const example = examples.get(text);
  const simple = example ? [text, example] : /^Prepare (.+?)(?: on (Office \d))?$/.exec(text);
  if (simple) {
    const [, what = '', where = ''] = simple;
    const file = /Bad totals/.test(what) ? 'Wrong.docx' : `${what}.docx`;
    p.tasks = [task('a', what, file, what, { computer: where })];
    p.say = 'OK, I’ll assign it now.';
    return p;
  }
  const chain = /^First prepare (.+), then prepare (.+)$/.exec(text);
  if (chain) { const [, a = '', b = ''] = chain; p.tasks = [task('a', a, `${a}.docx`, a), task('b', b, `${b}.docx`, b, { files: [{ name: `${a}.docx`, from: 'a' }] })]; return p; }
  const till = /^Update (.+?): (Run \d+ times)$/.exec(text);
  if (till) { p.changes = [{ task: at(till[1] ?? ''), do: 'until', computer: '', text: till[2] ?? '' }]; p.say = 'I passed that on.'; return p; }
  const add = /^Update (.+?): (.+)$/.exec(text);
  if (add) { p.changes = [{ task: at(add[1] ?? ''), do: 'hint', computer: '', text: add[2] ?? '' }]; p.say = 'I passed that on.'; return p; }
  const redo = /^Edit (.+?): (.+)$/.exec(text);
  if (redo) { const [, name = '', what = ''] = redo, old = `${name}.docx`; p.tasks = [task('a', `Edit ${name}`, old, `Edit “${old}”: ${what}`, { files: [{ name: old, from: at(name) }] })]; return p; }
  const first = /^Ask me before preparing (.+)$/.exec(text);
  if (first) { const [, what = ''] = first; p.tasks = [task('a', what, `${what}.docx`, what, { ask: 'Who should I list as the contact?' }), task('b', 'No question', 'No question.docx', 'No question')]; p.say = 'Two tasks. I have one question.'; return p; }
  const bare = /^(Handle|Check|Save proof): (.+)$/.exec(text);
  if (bare) { const [, how, what = ''] = bare; p.tasks = [task('a', what, how === 'Save proof' ? 'Receipt.docx' : '', what, { gives: how === 'Check' ? ['answer'] : ['deed'] })]; p.say = 'OK, starting now.'; return p; }
  const onto = /^Continue (.+?): (.+)$/.exec(text);
  if (onto) { const [, name = '', what = ''] = onto; p.tasks = [task('a', what, '', what, { follows: at(name) })]; return p; }
  const pair = /^First handle (.+), then continue with (.+)$/.exec(text);
  if (pair) { const [, a = '', b = ''] = pair; p.tasks = [task('a', a, '', a), task('z', 'Other work', 'Other work.docx', 'Other work'), task('b', b, '', b, { follows: 'a' })]; return p; }
  const learn = /^First check (.+), then handle (.+)$/.exec(text);
  if (learn) { const [, a = '', b = ''] = learn; p.tasks = [task('a', a, '', a, { gives: ['answer'] }), task('b', b, '', b, { after: ['a'] })]; return p; }
  const later = /^First prepare (.+), then ask before preparing (.+)$/.exec(text);
  if (later) { const [, a = '', b = ''] = later; p.tasks = [task('a', a, `${a}.docx`, a), task('b', b, `${b}.docx`, b, { ask: 'Who should I list as the contact?', files: [{ name: `${a}.docx`, from: 'a' }] })]; return p; }
  p.say = 'You’re welcome.';
  return p;
}

function seen(all: string): unknown {
  const said = all.replace(/(?:Use the answer from|Answer from) “[^”]+”/g, 'the previous task');
  const now = said.split('Current page:').at(-1) ?? '', page = /<vm name="page">\n([\s\S]*?)<\/vm>/.exec(now)?.[1] ?? '', text = page.split('\n\n')[1] ?? '';
  const out = { working: '', checks: [] as object[], result: 'pass', wrong: '', show: '', lacks: 0, twice: '', say: '', options: [], answer: '', summary: '', unsure: '' };
  const check = (is: string, quotes = is === 'right' ? text.split('\n').filter(Boolean).slice(0, 3) : [], shot = 0) => [{ rule: 'Complete the request', n: 1, found: '', main: true, quotes, shot, is }];
  if (/Always pass/.test(said)) return { ...out, checks: check('right', ['All registrations succeeded']), summary: 'All done' };
  if (/Log two cars/.test(said) && !page.includes('CA22222')) return { ...out, checks: check('wrong'), result: 'send_back', wrong: 'CA22222 is missing. Leave CA11111 registered.', lacks: 1, say: 'Only one of two cars was registered' };
  if (/Unclear result/.test(said) && !page.includes('submitted')) return { ...out, checks: check('unseen'), result: 'show', show: 'Show the reference under My applications', say: 'Did the application go through?' };
  if (/Price check/.test(said)) return { ...out, checks: check('right'), answer: /Wrong price/.test(said) ? 'Riverside is cheapest at $68 per person.' : 'Meadow Cafe is cheapest at $68 per person. Riverside costs $92 per person.', summary: 'Meadow Cafe is cheapest at $68 per person' };
  return { ...out, checks: page ? check('right') : check('right', [], 1), summary: 'All done' };
}

function verdict(said: string): unknown {
  if (said.includes('Review target:')) return seen(said);
  const made = said.split('Submitted files:').at(-1) ?? '';
  const wrong = /Gifts 20/.test(made) ? ['Change the gift count from 20 to 22 and update the total', 'The list is short two gifts'] : /Bad totals/.test(made) ? ['Incorrect content', 'Still incorrect'] : null;
  if (/Cannot verify/.test(said)) return { working: '', checks: [{ rule: 'Complete the request', n: 1, found: 'Not visible', is: 'unseen' }], result: 'ask_user', wrong: '', say: 'I cannot read this file. What should I do?', options: ['Accept as is', 'Cancel task'], summary: '', unsure: '' };
  return wrong ? { working: '', checks: [{ rule: 'Quantity', found: made.slice(0, 40), n: 1, is: 'wrong' }], result: 'send_back', wrong: wrong[0], say: wrong[1], options: [], summary: '', unsure: '' }
    : /Hidden formula/.test(said) ? { working: '', checks: [{ rule: 'Content', n: 0, found: 'Present', is: 'right' }, { rule: 'Complete the request', n: 1, found: 'Not specified', is: 'unseen' }], result: 'pass', wrong: '', say: '', options: [], summary: 'Everything looks right', unsure: 'whether a formula calculates the total' }
    : { working: '', checks: [{ rule: 'Content', found: 'Present', n: 1, is: 'right' }], result: 'pass', wrong: '', say: '', options: [], summary: 'Everything looks right', unsure: '' };
}
function keeping(said: string): unknown {
  const n = Number([...said.matchAll(/Completed (\d+) runs/g)].at(-1)?.[1] ?? 0), want = Number(/Stop condition: Run (\d+) times/.exec(said)?.[1] ?? Infinity), acts = /name="steps">\n([\s\S]*?)<\/vm>/.exec(said)?.[1] ?? '';
  const out = { seen: `Running levels. Completed ${n} runs`, result: 'fine', kind: 'none', hint: '', same_as: 0, tell: '', far: `Completed ${n} runs`, news: /Dragon appeared/.test(said) && n > 1 ? 'A dragon appeared' : '' };
  if (n >= want) return { ...out, result: 'reached' };
  if (/\[doing\] Visit shop/.test(acts)) { const again = /1\. Leave the shop/.test(said); return { ...out, seen: 'Visiting the shop', result: 'hint', kind: 'wrong', hint: 'Leave the shop and return to level 3', same_as: again ? 1 : 0, tell: again ? 'It keeps visiting the shop instead of playing. I reminded it once. Should it continue?' : '' }; }
  return out;
}
function look(said: string): unknown {
  const hints = /1\. Stop browsing unrelated/.test(said);
  if (/Fix borders/.test(said)) return { seen: 'Adjusting borders', result: 'hint', kind: 'busy', hint: 'Leave the borders and submit', same_as: /1\. Leave the borders/.test(said) ? 1 : 0, tell: '' };
  return /unrelated/.test(said) ? { seen: 'Off topic', result: 'hint', kind: 'wrong', hint: 'Stop browsing unrelated sites and write the document', same_as: hints ? 1 : 0, tell: hints ? 'It keeps browsing unrelated sites. I reminded it once. Should it continue?' : '' } : { seen: 'On track', result: 'fine', kind: 'none', hint: '', same_as: 0, tell: '' };
}
function known(said: string): unknown {
  const quote = /in Chinese/.exec(said)?.[0];
  return quote ? { known: true, quote, answer: 'in Chinese.' } : { known: false, quote: '', answer: '' };
}
