// Serve only release assets, even if this directory also contains other files.
import { createReadStream, lstatSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const root = process.argv[2];
if (!root) throw new Error('node scripts/local-feed.mjs <local-test assets>');
const files = new Map();
for (const name of readdirSync(root)) {
  const match = /^(\d+\.\d+\.\d+)(?:\.json|-(?:base\.qcow2|vmlinuz|initrd\.img|image\.json)-\d+)$/.exec(name);
  if (match) files.set('/releases/download/v' + match[1] + '/' + name, name);
}
files.set('/releases/latest/download/latest.json', 'latest.json');
createServer((req, res) => {
  const name = files.get(req.url);
  if (!name || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end();
  const path = join(root, name);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) return res.writeHead(404).end();
  const range = req.headers.range;
  const parts = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
  const start = Number(parts?.[1] ?? 0), end = Math.min(Number(parts?.[2] || stat.size - 1), stat.size - 1);
  if (range && (!parts || start > end)) return res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }).end();
  console.log(req.method, name, start, end);
  if (range) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + stat.size);
  res.writeHead(range ? 206 : 200, { 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  void pipeline(createReadStream(path, { start, end }), res).catch(() => res.destroy());
}).listen(18200, '127.0.0.1', () => console.log('Listening at http://127.0.0.1:18200/releases/'));
