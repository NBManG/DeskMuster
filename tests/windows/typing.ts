// Compare Chinese IME input with the text read back from the guest editor.
import { answer as boss, type Asked } from '../fake/model.ts';

type Call = [string, object];
export interface Body { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[]; model: string }
export interface Typed { want: string; got: string }

export const request = (text: string, name: string) => `Type this in the editor: 〔${text}〕. Save it as “${name}”`;
const DRAFT = '/tmp/typed-by-ai.txt';
const flat = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? '').join('\n') : '';
const plain = (text: string) => text.replace(/\\+u([0-9a-f]{4})/g, (_, x: string) => String.fromCharCode(parseInt(x, 16)));

function worker(body: Body, typed: (row: Typed) => void): Call {
  const tools = new Set((body.tools ?? []).map((t) => t.function.name)), texts = body.messages.map((m) => [m.role, flat(m.content)] as const);
  const all = plain(texts.map(([, t]) => t).join('\n')), want = /Type this in the editor: 〔(.+?)〕/.exec(all)?.[1] ?? '';
  const results = texts.filter(([r]) => r === 'tool').map(([, t]) => plain(t)), last = results.at(-1) ?? '';
  if (tools.has('propose_plan')) {
    const n = Math.max(0, ...[...all.matchAll(/\bn(\d+)s\d+\b/g)].map((m) => Number(m[1]))) + 1;
    const steps = [['terminal_use', 'Open editor: OPEN'], ['computer_use', 'Type text: TYPE'], ['terminal_use', 'Check text: CHECK']] as const;
    return ['propose_plan', { steps: steps.map(([profile, description], i) => ({ id: `n${n}s${i}`, profile, description, dependencies: i ? [`n${n}s${i - 1}`] : [] })), requirements: [] }];
  }
  if (tools.has('assess')) {
    const text = texts.find(([r, t]) => r === 'user' && t.startsWith('{'))?.[1] ?? '{}';
    let end = text.length;
    for (;;) { try { JSON.parse(text.slice(0, end)); break; } catch { end = text.lastIndexOf('}', end - 2) + 1; if (!end) throw new Error('Missing context'); } }
    const { context } = JSON.parse(text.slice(0, end)) as { context: { plan: { steps: { id: string }[] }; results: Record<string, unknown>[]; requirements: { requirement_id: string }[] } };
    const evidence = context.plan.steps.flatMap(({ id }) => { const row = context.results.filter((r) => (r.step_id ?? r.id) === id).map((r) => /obs-[0-9a-f]{32}/.exec(JSON.stringify(r))?.[0]).find(Boolean); return row ? [{ step_id: id, observation_id: row }] : []; });
    return ['assess', { conclusion: 'Done.', requirements: context.requirements.map((r) => ({ requirement_id: r.requirement_id, status: 'satisfied', reason: 'Checked', evidence })) }];
  }
  const step = texts.filter(([r, t]) => r === 'user' && t.includes('\n\nStep ')).map(([, t]) => /\n\nStep [\w.-]+:\n(.*)/s.exec(t)?.[1] ?? '').at(-1) ?? '';
  const done = (): Call => ['terminate', { status: 'completed', conclusion: 'Done', evidence: (results.join('\n').match(/obs-[0-9a-f]{32}/g) ?? []).slice(-1), state: '', facts: [] }];
  if (step.includes('OPEN')) return results.length ? done() : ['terminal', { command: 'run', shell_command: `rm -f ${DRAFT}; : > ${DRAFT}; DISPLAY=:0 setsid mousepad --disable-server ${DRAFT} >/dev/null 2>&1 & sleep 5; echo ok` }];
  if (step.includes('TYPE')) {
    const act = (actions: object[]): Call => ['computer_action', { state_id: /"state_id":"([^"]+)"/.exec(last)?.[1] ?? '', actions }], target = { focused: true };
    if (results.length === 0) return ['accessibility', { command: 'windows' }];
    if (results.length === 1 || results.length === 3) return ['computer', { action: 'screenshot' }];
    if (results.length === 2) {
      const at = /"title":"[^"]*typed-by-ai[^{}]*"bounds":\{"x":([\d.-]+),"y":([\d.-]+),"width":([\d.]+),"height":([\d.]+)/.exec(results[0] ?? '')?.slice(1).map(Number);
      if (!at) throw new Error('Editor did not open');
      const [x = 0, y = 0, w = 0, h = 0] = at;
      return act([{ action: 'click', target: { point: { space: 'desktop_px', x: Math.round(x + w / 2), y: Math.round(y + h / 2) } } }]);
    }
    if (results.length === 4) return act([{ action: 'type_text', target, text: want }, { action: 'hotkey', target, keys: ['ctrl', 's'] }]);
    return done();
  }
  if (results.length) {
    const got = /TYPED<<(.*?)>>/s.exec(last)?.[1];
    if (got !== undefined) typed({ want, got });
    return done();
  }
  const name = /these exact names: ([^\n\\]+\.docx)/.exec(all)?.[1] ?? 'unnamed.docx';
  const code = `import sys; sys.path.insert(0, '/opt/noca-kit/guest'); from office_files import write_document; t = open('${DRAFT}', encoding='utf-8').read(); write_document('/home/user/work/${name}', 'Typing', [t or 'Empty']); print('TYPED<<' + t + '>>')`;
  return ['terminal', { command: 'run', shell_command: `sleep 1; python3 -c "${code}"` }];
}

export function reply(body: Body, typed: (row: Typed) => void): object {
  const tool = body.tools?.[0]?.function.name ?? '', usage = { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, cost: 0 };
  if ((body.tools?.length === 1 && ['arrange', 'verdict', 'look'].includes(tool)) || JSON.stringify(body.tools ?? []).includes('"known"')) return { ...boss(body as unknown as Asked) as object, usage };
  const call = body.tools?.length ? worker(body, typed) : null;
  const message = call ? { role: 'assistant', content: null, tool_calls: [{ id: `c${Date.now()}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : { role: 'assistant', content: 'All steps are complete.' };
  return { id: 'fake', object: 'chat.completion', created: 1, model: body.model, provider: 'Fake', choices: [{ index: 0, finish_reason: call ? 'tool_calls' : 'stop', message }], usage };
}
