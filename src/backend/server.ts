import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { PROTOCOL, type Address, type CallName, type FromBackend, type Reply, type ShellCalls, type ToBackend } from '../contract/index.ts';
import type { Backend } from './backend.ts';
import { readLines } from '../wire/lines.ts';
import { same, writeWhole } from '../wire/whole.ts';

const HELLO_WITHIN = 3000;

export async function serve(backend: Backend, dataDir: string, onQuit: () => void): Promise<Server> {
  const token = randomBytes(32).toString('hex');
  const friends = new Set<Socket>();
  const send = (to: Socket, what: FromBackend) => { if (!to.destroyed) to.write(JSON.stringify(what) + '\n'); };

  backend.onUpdate = (update) => { for (const f of friends) send(f, { update }); };

  backend.onClipboard = (computer, text) => { for (const f of friends) send(f, { clipboard: { computer, text } }); };

  const server = createServer((socket) => {
    socket.setNoDelay(true);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => friends.delete(socket));
    const late = setTimeout(() => { if (!friends.has(socket)) socket.destroy(); }, HELLO_WITHIN);
    socket.on('close', () => clearTimeout(late));

    readLines(socket, (line) => {
      let said: ToBackend;
      try { said = JSON.parse(line) as ToBackend; } catch { socket.destroy(); return; }
      if (!friends.has(socket)) {
        if (!('hello' in said) || said.hello.protocol !== PROTOCOL || !same(said.hello.token, token)) { socket.destroy(); return; }
        friends.add(socket);
        send(socket, { hello: { protocol: PROTOCOL, pid: process.pid, media: backend.media } });
        send(socket, { update: backend.state });
        return;
      }
      if (!('call' in said) || typeof said.id !== 'number') return;
      const { id } = said;
      void answer(said.call, said.args).then((reply) => send(socket, { id, reply }));
    });
  });

  async function answer(call: CallName | keyof ShellCalls | 'ping', args: unknown): Promise<Reply> {
    try {
      if (typeof args !== 'object' || args === null) return { ok: false, why: 'unknown' };
      switch (call) {
        case 'ping': return { ok: true };
        case 'grant': { const a = args as ShellCalls['grant']; backend.grant(a.id, a.path); return { ok: true }; }
        case 'save': { const a = args as ShellCalls['save']; return await backend.save(a.files, a.folder); }
        case 'open': return await backend.open?.((args as ShellCalls['open']).file) ?? { ok: false, why: 'demo' };
        case 'joinScreen': { const a = args as ShellCalls['joinScreen']; return await backend.joinScreen?.(a.computer, a.ticket) ?? { ok: false, why: 'demo' }; }
        case 'usage': {
          const { computer, part } = args as ShellCalls['usage'];
          const usage = await backend.usage(typeof computer === 'string' ? computer : null, part === 'days' || part === 'load' ? part : undefined);
          return { ok: true, usage };
        }
        case 'display': { const { width, height } = args as ShellCalls['display']; backend.display?.({ width, height }); return { ok: true }; }
        case 'typeText': { const a = args as ShellCalls['typeText']; return await backend.typeText?.(a.computer, a.text) ?? { ok: false, why: 'demo' }; }
        case 'setClipboard': { const a = args as ShellCalls['setClipboard']; return await backend.setClipboard?.(a.computer, a.text) ?? { ok: false, why: 'demo' }; }
        case 'quit': await backend.close('quit'); setImmediate(onQuit); return { ok: true };
        default: return await backend.call(call, args as never);
      }
    } catch (e) {
      console.error(`${call} failed:`, e instanceof Error ? e.stack : 'unknown');
      return { ok: false, why: 'unknown' };
    }
  }

  await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
  const at = server.address();
  if (at === null || typeof at === 'string') throw new Error('no port');
  const address: Address = { protocol: PROTOCOL, port: at.port, token, pid: process.pid };
  mkdirSync(dataDir, { recursive: true });
  writeWhole(join(dataDir, 'backend.json'), JSON.stringify(address));
  return server;
}
