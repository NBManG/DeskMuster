import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream, type AssistantMessage, type JsonObject, type Message, type UserMessage } from '@earendil-works/pi-ai';
import { BossError, misfit, request, type Line, type Said, type Tool, type ToolCall } from './chat.ts';

export interface Receipt { text: string; terminate?: boolean; wrong?: boolean; task?: string; did?: string; created?: string[]; pending?: string }
export interface Call { name: string; args: Record<string, unknown>; result?: Receipt; invalid?: string }
export interface Journal { rounds: Call[][]; finished?: boolean; told?: string[] }
export interface Turn {
  prompt: string;
  currentPrompt?: string | undefined;
  journal: Journal;
  prepare?(call: Call, signal: AbortSignal): Promise<void>;
  apply(call: Call, batch: Call[]): Receipt;
  save(): void;
}
export interface Control { steer(turn: Turn): void; abort(): void }

function wire(messages: Message[], ids: Map<string, string>, currentPrompt?: string): Said[] {
  const latest = messages.findLast((m) => m.role === 'user');
  const out: Said[] = [];
  for (const m of messages) {
    const text = typeof m.content === 'string' ? m.content : m.content.flatMap((x) => x.type === 'text' ? [x.text] : []).join('');
    if (m.role === 'system' || m.role === 'user') out.push({ role: m.role, content: m === latest && currentPrompt ? currentPrompt : text });
    if (m.role === 'toolResult') out.push({ role: 'tool', tool_call_id: ids.get(m.toolCallId) ?? m.toolCallId, content: text });
    if (m.role === 'assistant') out.push({ role: 'assistant', content: null, tool_calls: m.content.flatMap((x) => x.type === 'toolCall'
      ? [{ type: 'function', id: ids.get(x.id) ?? x.id, function: { name: x.name, arguments: JSON.stringify(x.arguments) } }] : []) });
  }
  return out;
}

/** Validate the complete response before executing any tool calls. */
function decode(raw: unknown, tools: Tool[], ids: Map<string, string>, serial: number): Call[] {
  const first = (raw as { choices?: { finish_reason?: string; message?: { content?: string; tool_calls?: ToolCall[] } }[] } | null)?.choices?.[0];
  const calls = first?.message?.tool_calls;
  const text = first?.message?.content;
  if (first?.finish_reason === 'stop' && (!calls || Array.isArray(calls) && !calls.length) && typeof text === 'string' && text.trim() && tools.some(t => t.name === 'say')) {
    return [{ name: 'say', args: { text: text.trim() } }];
  }
  if (!Array.isArray(calls) || !calls.length || calls.length > 24 || first?.finish_reason === 'length') return [{ name: 'invalid', args: {} }];
  return calls.map((c, i) => {
    if (typeof c?.id === 'string' && c.id) ids.set('call_' + serial + '_' + i, c.id);
    const f = c?.function, tool = tools.find((t) => t.name === f?.name);
    if (tool && typeof f.arguments === 'string') {
      try {
        const args = JSON.parse(f.arguments) as Record<string, unknown>;
        const invalid = misfit(args, tool.parameters, 'arguments');
        if (!invalid) return { name: tool.name, args };
        return { name: 'invalid', args: {}, invalid };
      } catch { /* Ask for corrected arguments. */ }
    }
    return { name: 'invalid', args: {} };
  });
}

export async function run(line: Line, systemPrompt: string, tools: Tool[], first: Turn, listen?: (control: Control) => void): Promise<void> {
  if (!/^http:\/\/127\.0\.0\.1:\d+(?:\/v1)?$/.test(line.url)) throw new BossError('refused');
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const model = { id: line.model, name: line.model, api: 'openai-completions', provider: 'relay', baseUrl: line.url, reasoning: false, input: ['text'] as ['text'], cost, contextWindow: 128000, maxTokens: 12000 };
  const ids = new Map<string, string>();
  const turns = new Map<UserMessage, Turn>(), offsets = new Map<Turn, number>();
  const user = (turn: Turn): UserMessage => {
    const message: UserMessage = { role: 'user', content: turn.prompt, timestamp: Date.now() };
    turns.set(message, turn);
    return message;
  };
  let current = first, batch: Call[] = [], failure: BossError | undefined, started = false, serial = 0;
  const early: Turn[] = [];
  const actions: AgentTool[] = tools.map((tool) => ({
    ...tool, label: tool.name,
    execute: async (id, _params, signal) => {
      const call = batch[Number(id.split('_').at(-1))]!;
      if (!call.result) {
        if (!signal || signal.aborted || failure) throw new BossError('confused');
        try {
          await current.prepare?.(call, signal);
          signal.throwIfAborted();
          // Keep the change, receipt and save synchronous.
          call.result = current.apply(call, batch);
          current.save();
        } catch {
          failure = new BossError('confused');
          throw failure;
        }
      }
      const r = call.result;
      return { content: [{ type: 'text', text: r.text }], details: {}, isError: !!r.wrong, terminate: !!r.terminate };
    },
  }));
  const agent = new Agent({
    initialState: { model, tools: actions, systemPrompt, thinkingLevel: 'off' }, identity: { attribution: null }, toolExecution: 'sequential', steeringMode: 'one-at-a-time',
    missingToolError: (tool) => batch[Number(tool.id.split('_').at(-1))]?.invalid ?? 'Try again with the provided tools and parameters.',
    streamFn: async (_, context, options) => {
      const stream = createAssistantMessageEventStream();
      const msg: AssistantMessage = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } }, stopReason: 'toolUse' };
      try {
        started = true;
        for (const t of early.splice(0)) agent.steer(user(t));
        options?.signal?.throwIfAborted();
        const rounds = current.journal.rounds, n = offsets.get(current) ?? 0;
        if (failure || n >= 12 || n >= 3 && rounds.slice(n - 3, n).every((b) => b.some((c) => !c.result || c.result.wrong))) throw new BossError('confused');
        // Replay in order and skip calls with receipts.
        batch = rounds[n] ?? decode(await request({ ...line, quick: true }, wire(context.messages, ids, current.currentPrompt), tools, options?.signal), tools, ids, serial + 1);
        options?.signal?.throwIfAborted();
        if (!rounds[n]) { rounds.push(batch); current.save(); }
        offsets.set(current, n + 1);
        serial++;
        msg.content = batch.map((c, i) => ({ type: 'toolCall', name: c.name, arguments: c.args as JsonObject, id: `call_${serial}_${i}` }));
        stream.push({ type: 'done', reason: 'toolUse', message: msg });
      } catch (e) {
        failure = e instanceof BossError ? e : new BossError('confused');
        msg.stopReason = options?.signal?.aborted ? 'aborted' : 'error';
        stream.push({ type: 'error', reason: msg.stopReason, error: msg });
      }
      return stream;
    },
    finishTurn: () => {
      if (failure) return { action: 'end' };
      if (batch.every((c) => c.result?.terminate)) { current.journal.finished = true; current.save(); }
      return undefined;
    },
  });
  agent.subscribe((event) => {
    if (event.type !== 'message_end' || event.message.role !== 'user') return;
    const next = turns.get(event.message)!;
    if (next !== current && !current.journal.finished) agent.followUp(user(current));
    current = next;
  });
  listen?.({ steer: (t) => { if (started) agent.steer(user(t)); else early.push(t); }, abort: () => agent.abort() });
  await agent.prompt(user(first));
  if (failure) throw failure;
  if (agent.state.errorMessage || [...turns.values()].some((t) => !t.journal.finished)) throw new BossError('confused');
}
