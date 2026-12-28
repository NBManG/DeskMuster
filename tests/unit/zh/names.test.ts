// Run the guest name check without importing the full desktop runtime.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { Rig } from '../../fake/start.ts';

let rig: Rig | undefined;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); rig = undefined; });
type Say = [string, object];
const response = (...calls: Say[]) => Response.json({ choices: [{ message: { tool_calls: calls.map(([name, args], i) => ({ id: `id${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] });
const GUEST = `
import ast, json, re, sys
source = open('guest/noca_desk.py', encoding='utf-8').read()
tree = ast.parse(source)
wanted = {'ADDED', 'QUOTED', 'ADDRESS', 'NAMED'}
nodes = [n for n in tree.body if isinstance(n, ast.Assign) and getattr(n.targets[0], 'id', '') in wanted or isinstance(n, ast.FunctionDef) and n.name == 'misspelled']
assert len(nodes) == 5
sys.dont_write_bytecode = True
sys.path.insert(0, 'guest')
import text_zh as zh
from recognition_zh import BEFORE_NAME
space = {'re': re, 'zh': zh, 'BEFORE_NAME': BEFORE_NAME}
exec(compile(ast.Module(nodes, []), 'noca_desk', 'exec'), space)
run = next(f for c in tree.body if isinstance(c, ast.ClassDef) and c.name == 'DeskOrchestrator' for f in c.body if getattr(f, 'name', '') == 'run')
lines = [n for n in run.body if isinstance(n, ast.Assign)][:4]
assert 'ADDED' in ast.unparse(lines[0]) and 'self.names' in ast.unparse(lines[-1])
query, steps = json.load(sys.stdin)
space.update(query=query, self=type('S', (), {})())
exec(compile(ast.Module(lines, []), 'noca_desk', 'exec'), space)
print(json.dumps(space['misspelled'](space['self'].names, steps)))
`;
function missing(query: string, steps: string): string[] {
  const r = spawnSync('python3', ['-I', '-c', GUEST], { input: JSON.stringify([query, steps]), encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return JSON.parse(r.stdout) as string[];
}
const all: Record<string, string> = {};
function keep(name: string, text: string) { all[name] = text; if (process.env.DM_GIVEN) writeFileSync(process.env.DM_GIVEN, JSON.stringify(all)); }
function handed(r: Rig) { const out: string[] = [], start = r.hands.start; r.hands.start = (agent, job) => { out.push(job.text); return start(agent, job); }; return out; }
function captain(reply: (now: string, n: number) => Response | Promise<Response>) {
  const real = globalThis.fetch; let n = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) => {
    if (!String(u).endsWith('/chat/completions')) return real(u, init);
    const { messages } = JSON.parse(String(init?.body)) as { messages: { role: string; content: string | null }[] };
    return reply(messages.findLast((m) => m.role === 'user')?.content ?? '', ++n);
  });
}

test('Reject incorrect names without a correction', () => {
  expect(missing('写 1 到 5，存成 数数1.txt', '存成 数字1.txt')).toEqual(['数数1.txt']);
  expect(missing('存成 数数1.txt\n\n下面是软件补充的，不是用户的原话：\n\n用户前面说过的话，用来看懂上面那句：\n用户：你好', '存成 数字1.txt')).toEqual(['数数1.txt']);
});

test.each([
  ['recipient', '找台空的，把“周报.docx”发给“张三”', '说错了，发给“李四”', '发周报给李四', '把“周报.docx”发给“张三”', '把 周报.docx 发给 李四'],
  ['filename', '找台空的，写 1 到 5，存成 数数1.txt', '文件名改成 数字1.txt', '写数字', '写 1 到 5，存成 数数1.txt', '写 1 到 5，存成 数字1.txt'],
  ['URL', '找台空的，在 https://old.example/pay 把水费付了', '网址错了，是 https://new.example/pay', '付水费', '在 https://old.example/pay 把水费付了', '在 https://new.example/pay 付水费'],
])('Accept corrected names when resuming %s', async (name, first, later, title, part, steps) => {
  for (const two of [false, true]) {
    const r = rig = await Rig.make(2, { supervise: false }, 'zh'), out = handed(r), gate = Promise.withResolvers<void>();
    captain(async (now, n) => {
      if (n === 1) { await gate.promise; return response(['look', {}]); }
      return !now.includes('Unfinished request') ? response(['say', { text: '好。' }]) : two ? response(['send', { title, part }], ['send', { title: '查天气' }]) : response(['send', { title, part }]);
    });
    await r.tell(first);
    await r.until(() => r.b.state.thinking);
    await r.tell(later);
    gate.resolve();
    await r.until(() => out.length === (two ? 2 : 1));
    const text = out.find((x) => x.includes(title)) ?? '';
    expect(text).toContain(later);
    if (!two) keep(name, text);
    expect(missing(text, steps)).toEqual([]);
    await r.end(); rig = undefined; vi.restoreAllMocks();
  }
});

test('Ignore quoted text from unrelated work', async () => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh'), out = handed(r);
  captain(() => response(['send', { title: '写周报' }], ['say', { text: '删除电脑要你自己点：打开“办公 2”，先点“关机”，再点“删除”。' }]));
  await r.tell('写一份周报，存成 周报.docx，另外把“办公 2”删掉');
  await r.until(() => out.length === 1);
  keep('other name', out[0] ?? '');
  expect(missing(out[0] ?? '', '写周报，存成 周报.docx')).toEqual([]);
});

test.each(['full request', 'part of request'])('Use corrected recipients for queued work in %s', async (how) => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh'), out = handed(r);
  r.w.speed = 0;
  const sent: Say = ['send', { title: '发周报', part: '把“周报.docx”发给“张三”' }];
  captain((now) => {
    if (now.endsWith('写一份介绍')) return response(['send', { title: '写介绍' }]);
    if (!now.endsWith('李四”')) return how === 'full request' ? response(sent) : response(sent, ['send', { title: '查天气', part: '再查一下天气' }]);
    return response(['change', { task: /(t-\d+)“发周报”/.exec(now)?.[1], do: 'hint', text: '说错了，发给“李四”' }]);
  });
  await r.tell('写一份介绍');
  await r.until(() => r.is('写介绍', 'working')() && !r.b.state.thinking);
  await r.tell(`把“周报.docx”发给“张三”${how === 'full request' ? '' : '，再查一下天气'}`);
  await r.until(() => !!r.task('发周报') && !r.b.state.thinking);
  await r.tell('说错了，发给“李四”');
  await r.until(() => !r.b.state.thinking);
  r.w.speed = 60;
  await r.until(() => out.some((x) => x.includes('张三')));
  const text = out.find((x) => x.includes('张三')) ?? '';
  keep(`queued change, ${how}`, text);
  expect(text).toMatch(/User added: 说错了，发给“李四”\n\(The user gave 2 messages\. Later corrections take precedence/);
  expect(missing(text, '把 周报.docx 发给 李四')).toEqual([]);
});
