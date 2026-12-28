// Match the Chinese requests used in the scripted conversations. Keep responses deterministic across retries.
import type { Plan, NewTask } from '../../../src/backend/boss/boss.ts';

export interface Asked { messages: { role: string; content: unknown }[]; tools: { function: { name: string } }[] }

const flat = (content: unknown): string => typeof content === 'string' ? content : Array.isArray(content) ? content.map((p: { text?: string }) => p.text ?? '').join('\n') : '';
const task = (key: string, title: string, make: string, text: string, more: Partial<NewTask> = {}): NewTask =>
  ({ key, title, short: title.replace(/^写/, ''), brief: text, text, files: [], after: [], makes: make ? [make] : [], gives: make ? [] : ['deed'], follows: '', until: '', budget: 0, rules: ['照要求做完'], computer: '', ask: '', ...more });

export function answer(asked: Asked): unknown {
  const tool = asked.tools[0]?.function.name ?? '';
  const said = flat(asked.messages[1]?.content);
  if (tool === 'send') {
    const x = asked.messages.at(-1)?.role === 'tool' ? { say: '好。' } : send(flat(asked.messages.findLast((m) => m.role === 'user')?.content));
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
  const at = (name: string) => facts.tasks.map((t) => /^(.+?)“(.+?)”/.exec(t)).findLast((m) => m?.[2]?.includes(name))?.[1] ?? '', short = (x: string) => x.replace(/存成“.+?”|[，。]/g, '').slice(0, 12);
  if (/^(谢谢|你好)/.test(text)) return { say: '不客气。' };
  const many = /^分开做：(.+)$/.exec(text)?.[1]?.split('；');
  if (many) return { tasks: many.map((x) => ({ title: short(x), part: x })), say: '好，三件同时做。' };
  const chain = /^先(.+)，再(.+)$/.exec(text);
  if (chain) return { tasks: [{ title: short(chain[1] ?? ''), part: chain[1] }, { title: short(chain[2] ?? ''), part: chain[2], after: ['1'] }] };
  const on = /^(一直|刷满 \d+ 次)：(.+)$/.exec(text);
  if (on) return { tasks: [{ title: short(on[2] ?? ''), until: on[1] === '一直' ? '用户说停' : on[1] }] };
  const add = /^补充(.+?)：/.exec(text);
  if (add) return { changes: [{ task: at(add[1] ?? ''), do: 'hint', text }] };
  const onto = /^接着(.+?)：(.+)$/.exec(text);
  if (onto) return { tasks: [{ title: short(onto[2] ?? ''), follows: at(onto[1] ?? '') }] };
  if (/^停(.+)$/.test(text)) return { changes: [{ task: at(text.slice(1)), do: 'cancel' }] };
  return { tasks: [{ title: short(text) }], ...(/还是刚才/.test(text) ? { before: true } : {}) };
}

function plan(said: string): Plan {
  const text = said.split('User request:\n').at(-1) ?? '';
  const p: Plan = { computers: [], tasks: [], changes: [], power: [], say: '好。' };
  const facts = JSON.parse(/Current state:\n([\s\S]*?)\n\nConversation:/.exec(said)?.[1] ?? '{}') as { tasks: { id: string; name: string; outputs?: string[] }[]; attachments: string[] };
  const at = (name: string) => facts.tasks.find((t) => t.name.includes(name))?.id ?? '';
  const change = /^把“(.+?)”里.*从“.+?”改成“.+?”/.exec(text);
  if (change) {
    const [, name = ''] = change, given = facts.attachments.find((f) => f.startsWith(name));
    const last = facts.tasks.filter((t) => t.outputs?.some((f) => f.startsWith(name))).sort((a, b) => Number(b.id.slice(2)) - Number(a.id.slice(2)))[0];
    const file = given ?? last?.outputs?.find((f) => f.startsWith(name));
    if (file) { p.tasks = [task('a', `改${name}`, file, text, { files: [{ name: file, from: given ? 'user' : last?.id ?? '' }] })]; p.say = '好，只改这一处，别的不动。'; return p; }
  }
  const on = /^(一直|刷满 (\d+) 次)：(.+)$/.exec(text);
  if (on) { const [, , n, what = ''] = on, usd = Number(/花到 (\d+) 再问/.exec(what)?.[1] ?? 0); p.tasks = [task('a', what.slice(0, 12), '', what, { until: n ? `刷满 ${n} 次` : '用户说停', budget: usd, rules: ['一直在刷 3 号副本'] })]; p.say = '好，这就开始。'; return p; }
  const ends = /^(?:不刷了|改成花到 (\d+) 再问)$/.exec(text), live = facts.tasks.find((t) => (t as { notes?: string }).notes?.includes('Ongoing'));
  if (ends && live) { p.changes = [{ task: live.id, do: ends[1] ? 'budget' : 'cancel', computer: '', text: ends[1] ?? '' }]; p.say = '好。'; return p; }
  if (/文件名叫“/.test(text)) {
    const many = /建([一两三])台/.exec(text)?.[1];
    if (many) p.computers.push({ count: '一两三'.indexOf(many) + 1, cores: 2, memory: 3, disk: 40, name: '' });
    const parts = text.split(/第[一二三四五六]，/), made = new Map<string, string>();
    p.tasks = (parts.length > 1 ? parts.slice(1) : parts).map((part, k) => {
      const name = /文件名叫“(.+?)”/.exec(part)?.[1] ?? '', file = `${name}${part.includes('Excel') ? '.xlsx' : '.docx'}`, key = String(k), from = [...made].find(([n]) => new RegExp(`等${n}.{0,2}做好`).test(part));
      const t = task(key, name, file, part, { files: from ? [{ name: from[1], from: String([...made.keys()].indexOf(from[0])) }] : [], ask: part.includes('写之前先问我') ? '地点在哪里，联系老师是谁？' : '' });
      made.set(name, file);
      return t;
    });
    p.say = `分成 ${p.tasks.length} 件。`;
    return p;
  }
  const count = /建([两三])台/.exec(text)?.[1];
  if (count) { p.computers.push({ count: count === '两' ? 2 : 3, cores: 2, memory: 4, disk: 40, name: '' }); p.say = `好，建${count}台办公用的电脑，开好就能派活。`; return p; }
  if (/客户来访/.test(text)) {
    const names = facts.attachments[0] ?? '';
    const from = [{ name: names, from: 'a' }];
    p.tasks = [
      task('a', '名单去重', names, `20 位客户来访。把${names}里重复的人去掉`, { files: [{ name: names, from: 'user' }] }),
      task('b', '物料采购清单', '采购清单.xlsx', '20 位客户来访。做采购清单', { files: from, rules: ['每样都按 22 份算'] }),
      task('c', '比较三家餐厅', '餐厅比较.docx', '比较三家坐得下 20 人的餐厅', { files: from }),
    ];
    p.say = '分成三件。名单先去重，另外两件同时做。';
    return p;
  }
  const off = /^关(办公 \d)(?:，再做(.+))?$/.exec(text);
  if (off) { const [, name = '', what] = off; p.power = [{ computer: name, do: 'shut_down' }]; if (what) p.tasks = [task('a', what, `${what}.docx`, what)]; return p; }
  const simple = /^做(.+?)(?:，在((?:办公|Office) \d))?$/.exec(text);
  if (simple) { const [, what = '', where = ''] = simple; p.tasks = [task('a', what.slice(0, 12), /永远不对/.test(what) ? '错的.docx' : `${what.slice(0, 12).replace(/\s/g, '')}.docx`, what, { computer: where })]; p.say = '好，现在就派出去。'; return p; }
  const chain = /^先做(.+)(?<!问了)再做(.+)$/.exec(text);
  if (chain) { const [, a = '', b = ''] = chain; p.tasks = [task('a', a, `${a}.docx`, a), task('b', b, `${b}.docx`, b, { files: [{ name: `${a}.docx`, from: 'a' }] })]; return p; }
  const till = /^补充(.+?)：改成(刷满 \d+ 次)$/.exec(text);
  if (till) { p.changes = [{ task: at(till[1] ?? ''), do: 'until', computer: '', text: till[2] ?? '' }]; p.say = '好，告诉它了。'; return p; }
  const add = /^补充(.+?)：(.+)$/.exec(text);
  if (add) { p.changes = [{ task: at(add[1] ?? ''), do: 'hint', computer: '', text: add[2] ?? '' }]; p.say = '好，告诉它了。'; return p; }
  const redo = /^改(.+?)：(.+)$/.exec(text);
  if (redo) { const [, name = '', what = ''] = redo, old = `${name}.docx`; p.tasks = [task('a', `改${name}`, old, `把做好的“${old}”改一下：${what}`, { files: [{ name: old, from: at(name) }] })]; return p; }
  const first = /^先问再做(.+)$/.exec(text);
  if (first) { const [, what = ''] = first; p.tasks = [task('a', what, `${what}.docx`, what, { ask: '联系人写谁？' }), task('b', '不用问的', '不用问的.docx', '不用问的')]; p.say = '两件，一件先问你。'; return p; }
  const bare = /^(办|查|办并存)[:：](.+)$/.exec(text);
  if (bare) { const [, how, what = ''] = bare; p.tasks = [task('a', what.slice(0, 12), how === '办并存' ? '回执.docx' : '', what, { gives: how === '查' ? ['answer'] : ['deed'] })]; p.say = '好，现在就办。'; return p; }
  const onto = /^接着(.+?)办：(.+)$/.exec(text);
  if (onto) { const [, name = '', what = ''] = onto; p.tasks = [task('a', what.slice(0, 12), '', what, { follows: at(name) })]; return p; }
  const pair = /^先办(.+)接着办(.+)$/.exec(text);
  if (pair) { const [, a = '', b = ''] = pair; p.tasks = [task('a', a, '', a), task('z', '别的事', '别的事.docx', '别的事'), task('b', b, '', b, { follows: 'a' })]; return p; }
  const learn = /^先查(.+)再办(.+)$/.exec(text);
  if (learn) { const [, a = '', b = ''] = learn; p.tasks = [task('a', a, '', a, { gives: ['answer'] }), task('b', b, '', b, { after: ['a'] })]; return p; }
  const later = /^先做(.+)问了再做(.+)$/.exec(text);
  if (later) { const [, a = '', b = ''] = later; p.tasks = [task('a', a, `${a}.docx`, a), task('b', b, `${b}.docx`, b, { ask: '联系人写谁？', files: [{ name: `${a}.docx`, from: 'a' }] })]; return p; }
  p.say = '不客气。';
  return p;
}

function seen(all: string): unknown {
  const said = all.replace(/(?:Use the answer from|Answer from) “[^”]+”/g, '前面那件');
  const now = said.split('Current page:').at(-1) ?? '', page = /<vm name="page">\n([\s\S]*?)<\/vm>/.exec(now)?.[1] ?? '', text = page.split('\n\n')[1] ?? '';
  const out = { working: '', checks: [] as object[], result: 'pass', wrong: '', show: '', lacks: 0, twice: '', say: '', options: [], answer: '', summary: '', unsure: '' };
  const check = (is: string, quotes = is === 'right' ? text.split('\n').filter(Boolean).slice(0, 3) : [], shot = 0) => [{ rule: '照要求做完', n: 1, found: '', main: true, quotes, shot, is }];
  if (/写死通过/.test(said)) return { ...out, checks: check('right', ['都登记成功了']), summary: '都办好了' };
  if (/先登记两辆/.test(said) && !page.includes('粤B22222')) return { ...out, checks: check('wrong'), result: 'send_back', wrong: '少了粤B22222，粤A11111 已经登记好了不要动', lacks: 1, say: '两辆车只登记了一辆' };
  if (/没说清结果/.test(said) && !page.includes('已提交')) return { ...out, checks: check('unseen'), result: 'show', show: '打开“我的申请”，露出编号', say: '申请有没有提交成功' };
  if (/报个数/.test(said)) return { ...out, checks: check('right'), answer: /抄错了/.test(said) ? '最便宜的是临江小馆，人均 68 元。' : '最便宜的是禾田食堂，人均 68 元。临江小馆人均 92 元。', summary: '最便宜的是禾田食堂，人均 68 元' };
  return { ...out, checks: page ? check('right') : check('right', [], 1), summary: '都办好了' };
}

function verdict(said: string): unknown {
  if (said.includes('Review target:')) return seen(said);
  const made = said.split('Submitted files:').at(-1) ?? '';
  const wrong = /伴手礼 20/.test(made) ? ['伴手礼写了 20 份，应该是 22 份，合计也要跟着改', '伴手礼少算了 2 份'] : /永远不对/.test(made) ? ['内容不对', '内容还是不对'] : null;
  if (/核对不了/.test(said)) return { working: '', checks: [{ rule: '照要求做完', n: 1, found: '看不出来', is: 'unseen' }], result: 'ask_user', wrong: '', say: '这份的内容我读不出来，没法核对。你看怎么办？', options: ['就这样收下', '不做了'], summary: '', unsure: '' };
  return wrong ? { working: '', checks: [{ rule: '数量', found: made.slice(0, 40), n: 1, is: 'wrong' }], result: 'send_back', wrong: wrong[0], say: wrong[1], options: [], summary: '', unsure: '' }
    : /看不出公式/.test(said) ? { working: '', checks: [{ rule: '内容', n: 0, found: '都有', is: 'right' }, { rule: '照要求做完', n: 1, found: '没提', is: 'unseen' }], result: 'pass', wrong: '', say: '', options: [], summary: '内容都对', unsure: '总价是不是用公式算的' }
    : { working: '', checks: [{ rule: '内容', found: '都有', n: 1, is: 'right' }], result: 'pass', wrong: '', say: '', options: [], summary: '内容都对', unsure: '' };
}
function keeping(said: string): unknown {
  const n = Number(/已经刷了 (\d+) 次/.exec(said)?.[1] ?? 0), want = Number(/Stop condition: 刷满 (\d+) 次/.exec(said)?.[1] ?? Infinity), acts = /name="steps">\n([\s\S]*?)<\/vm>/.exec(said)?.[1] ?? '';
  const out = { seen: `在刷副本，刷了 ${n} 次`, result: 'fine', kind: 'none', hint: '', same_as: 0, tell: '', far: `刷了 ${n} 次`, news: /出了龙/.test(said) && n > 1 ? '出了一条龙' : '' };
  if (n >= want) return { ...out, result: 'reached' };
  if (/\[doing\] 逛商店/.test(acts)) { const again = /1\. 别逛商店/.test(said); return { ...out, seen: '在逛商店', result: 'hint', kind: 'wrong', hint: '别逛商店，回去刷 3 号副本', same_as: again ? 1 : 0, tell: again ? '它一直在逛商店，没有刷副本。提醒过一次，没改过来。让它接着做，还是不做了？' : '' }; }
  return out;
}
function look(said: string): unknown {
  const hints = /1\. 别看不相干的/.test(said);
  if (/调边框/.test(said)) return { seen: '在调边框', result: 'hint', kind: 'busy', hint: '边框不用调，直接交', same_as: /1\. 边框/.test(said) ? 1 : 0, tell: '' };
  return /不相干/.test(said) ? { seen: '跑题了', result: 'hint', kind: 'wrong', hint: '别看不相干的网页，回去写文档', same_as: hints ? 1 : 0, tell: hints ? '它一直在看不相干的网页，提醒过一次，没改过来。让它接着做，还是不做了？' : '' } : { seen: '正常', result: 'fine', kind: 'none', hint: '', same_as: 0, tell: '' };
}
function known(said: string): unknown {
  const quote = /用中文写/.exec(said)?.[0];
  return quote ? { known: true, quote, answer: '用中文写。' } : { known: false, quote: '', answer: '' };
}
