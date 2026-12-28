import type { Readable } from 'node:stream';

const LONGEST = 16 * 1024 * 1024;

/** Buffer bytes until a full line arrives. A packet boundary can split a UTF-8 character. */
export function readLines(socket: Readable, got: (line: string) => void): void {
  let kept: Buffer[] = [];
  let size = 0;
  socket.on('data', (chunk: Buffer) => {
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      kept.push(chunk.subarray(from, at));
      const line = Buffer.concat(kept).toString('utf8');
      kept = []; size = 0; from = at + 1;
      if (line) got(line);
      if (socket.destroyed) return;
    }
    if (from < chunk.length) {
      kept.push(chunk.subarray(from));
      size += chunk.length - from;
      if (size > LONGEST) socket.destroy();
    }
  });
}
