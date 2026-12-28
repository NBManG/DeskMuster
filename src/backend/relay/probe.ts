import { randomInt } from 'node:crypto';
import { PNG } from 'pngjs';
import type { ModelProbe } from '../../contract/index.ts';

export type Verdict = Exclude<ModelProbe, 'checking' | 'unknown'>;

// Offset both points vertically to expose swapped axes and scaling errors.
const width = 1280, height = 720;
function picture() {
  const red = { x: randomInt(845, 1190), y: randomInt(85, 240) };
  const blue = { x: randomInt(105, 335), y: randomInt(440, 640) };
  const png = new PNG({ width, height });
  png.data.fill(255);
  for (const dot of [red, blue]) {
    for (let j = -21; j <= 21; j++) for (let i = -21; i <= 21; i++) {
      if (i * i + j * j > 441) continue;
      const p = ((dot.y + j) * width + dot.x + i) * 4;
      png.data[p + 1] = png.data[p + (dot === red ? 2 : 0)] = 0;
    }
  }
  const url = 'data:image/png;base64,' + PNG.sync.write(png).toString('base64');
  return { url, red, blue };
}

const axes = ['red_x', 'red_y', 'blue_x', 'blue_y'];
const tool = { type: 'function', function: {
  name: 'point', description: 'Report the centres of the red and blue dots.',
  parameters: { type: 'object', properties: Object.fromEntries(axes.map(axis => [axis, { type: 'number' }])), required: axes, additionalProperties: false },
} };

export async function probe(port: number, token: string, model: string, vision: boolean): Promise<Verdict> {
  const dots = picture();
  const ask = (image: boolean) => fetch('http://127.0.0.1:' + port + '/v1/chat/completions', {
    method: 'POST', signal: AbortSignal.timeout(30_000), redirect: 'error',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 8192, tools: [tool], tool_choice: 'required', ...(model.includes('deepseek') && { reasoning_effort: 'none' }), messages: [{ role: 'user', content: image ? [
      { type: 'text', text: 'Call point once. Locate the red and blue dot centres in your usual screen coordinates (pixels or 0–1000, origin top left). Use -1 for any missing dot.' },
      { type: 'image_url', image_url: { url: dots.url } },
    ] : 'Call point once with red_x=1, red_y=2, blue_x=3 and blue_y=4.' }] }),
  });
  try {
    let response = await ask(vision);
    if (vision && [400, 415, 422].includes(response.status)) {
      await response.body?.cancel();
      vision = false;
      response = await ask(false);
    }
    if (!response.ok) { await response.body?.cancel(); return 'retry'; }
    const read = async (r: Response) => (await r.json() as { choices?: { finish_reason?: string; message?: { content?: string; tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[] }).choices?.[0];
    let choice = await read(response);
    if (choice?.finish_reason !== 'length' && choice?.message?.content && !choice.message.tool_calls?.length) {
      response = await ask(vision);
      if (!response.ok) { await response.body?.cancel(); return 'retry'; }
      choice = await read(response);
    }
    if (!choice || choice.finish_reason === 'length') return 'retry';
    const call = choice.message?.tool_calls?.[0]?.function;
    if (call?.name !== 'point' || typeof call.arguments !== 'string') return 'unsupported';
    let at: Record<string, number>;
    try { at = JSON.parse(call.arguments) as typeof at; } catch { return 'unsupported'; }
    if (!axes.every(axis => Number.isFinite(at?.[axis]))) return 'unsupported';
    if (!vision) return 'tools';
    const near = (sx: number, sy: number) => (['red', 'blue'] as const).every(color =>
      Math.hypot(at[color + '_x']! * sx - dots[color].x, at[color + '_y']! * sy - dots[color].y) <= 30);
    if (near(1, 1)) return 'pixels';
    if (near(width / 1000, height / 1000)) return 'thousandths';
    return 'tools';
  } catch { return 'retry'; }
}
