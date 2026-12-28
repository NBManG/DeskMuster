type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

export function adapt(provider: string, body: Row) {
  if (provider === 'openrouter') return;
  if (body.stream === true) {
    if (provider === 'glm') body.stream_options = { chunk_include_usage: true };
    else if (provider !== 'deepseek') body.stream_options = { include_usage: true };
  }
  if (['anthropic', 'kimi', 'minimax', 'openai'].includes(provider)) {
    delete body.temperature;
    delete body.top_p;
  }
  if (provider === 'minimax') { body.temperature = 1; body.top_p = 0.95; }
  if (provider === 'openai' && /^gpt-6-(sol|luna)(-|$)/i.test(String(body.model))) body.reasoning_effort = 'none';
  if (body.tool_choice && body.tool_choice !== 'none' && (
    ['anthropic', 'glm', 'minimax', 'gemini'].includes(provider) || provider === 'kimi' && typeof body.tool_choice !== 'string'
  )) body.tool_choice = 'auto';
}

export class ToolHistory {
  readonly #byId = new Map<string, { thought: Row; extra: Row }>();

  remember(answer: unknown, stream?: string) {
    const thought: Row = {};
    const ids = new Map<number, string>();
    const read = (reply: unknown) => {
      if (!record(reply) || !Array.isArray(reply.choices)) return;
      const choice: unknown = reply.choices[0];
      if (!record(choice)) return;
      const message = choice.message ?? choice.delta;
      if (!record(message)) return;
      for (const field of ['reasoning_content', 'reasoning']) {
        if (typeof message[field] === 'string') thought[field] = String(thought[field] ?? '') + message[field];
      }
      if (Array.isArray(message.reasoning_details)) thought.reasoning_details = (Array.isArray(thought.reasoning_details) ? thought.reasoning_details : []).concat(message.reasoning_details);
      if (!Array.isArray(message.tool_calls)) return;
      for (const [i, tool] of message.tool_calls.entries()) {
        if (!record(tool)) continue;
        const index = typeof tool.index === 'number' ? tool.index : i;
        if (typeof tool.id === 'string' && tool.id) ids.set(index, tool.id);
        const id = ids.get(index);
        if (!id) continue;
        const extra = this.#byId.get(id)?.extra ?? {};
        if (record(tool.extra_content)) extra.extra_content = tool.extra_content;
        if (typeof tool.thought_signature === 'string') extra.thought_signature = tool.thought_signature;
        this.#byId.set(id, { thought, extra });
        if (this.#byId.size > 128) this.#byId.delete(this.#byId.keys().next().value!);
      }
    };
    if (stream) {
      for (const line of stream.split('\n')) if (line.startsWith('data:')) {
        try { read(JSON.parse(line.slice(5))); } catch { /* Ignore stream terminators. */ }
      }
    } else read(answer);
  }

  restore(messages: unknown) {
    if (!Array.isArray(messages)) return;
    for (const message of messages) {
      if (!record(message) || message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
      for (const tool of message.tool_calls) {
        if (!record(tool) || typeof tool.id !== 'string') continue;
        const saved = this.#byId.get(tool.id);
        if (!saved) continue;
        Object.assign(message, saved.thought);
        Object.assign(tool, saved.extra);
      }
    }
  }
}
