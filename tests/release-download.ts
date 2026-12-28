// Download a production image from a loopback server with a one-off test signer.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publish } from '../scripts/release.ts';
import { Images } from '../src/keeper/images.ts';
import { valid } from '../src/updates/download.ts';
import { check, configure } from '../src/updates/manifest.ts';

const image = process.argv[2];
if (!image) throw new Error('node tests/release-download.ts <image>');
const version: string = JSON.parse(readFileSync('package.json','utf8')).version;
const pin = JSON.parse(readFileSync('native/release-image.json','utf8'));
const root = mkdtempSync(join(tmpdir(), 'dm-setup-'));
const key = join(root,'test.pem'), installer = join(root,'sample.exe'), web = join(root,'files');
const pair = generateKeyPairSync('ed25519');
const prefix = '/releases/download/v' + version + '/';
const urls: string[] = [];
let assets: string[] = [];
const server = createServer((req,res) => {
  const url = req.url ?? '';
  const name = url.slice(prefix.length);
  if (req.method !== 'GET' || !url.startsWith(prefix) || !assets.includes(name)) { res.writeHead(404).end(); return; }
  urls.push(name);
  const path = join(web,name);
  res.writeHead(200, {'Content-Length':statSync(path).size});
  createReadStream(path).pipe(res);
});
try {
  writeFileSync(key, pair.privateKey.export({format:'pem',type:'pkcs8'}), {mode:0o600});
  writeFileSync(installer, 'installer');
  await publish(key,version,installer,image,web);
  assets = readdirSync(web);
  assert(assets.every(name => statSync(join(web,name)).size < 2 ** 31));
  await new Promise<void>(ok => server.listen(0,'127.0.0.1',ok));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const feed = { ...configure('http://127.0.0.1:' + address.port + '/releases/', pair.publicKey.export({format:'pem',type:'spki'}).toString(), version), github:true, localImage:pin };
  const card = check(feed,readFileSync(join(web,version + '.json'),'utf8'));
  assert.equal(card.image.version,pin.version);
  assert.equal(card.image.files.find(f => f.name === 'image.json')!.sha256,pin.sha256);
  const dir = join(root, 'images');
  mkdirSync(dir);
  const open = () => new Images({ dir, ours:true, seen:join(root,'seen.json'), feed }).forNew(() => {});
  const result = await open();
  assert.equal(urls[0], version + '.json');
  assert.equal(urls.length, 1 + card.image.files.reduce((sum,f) => sum + f.parts.length,0));
  for (const f of card.image.files) {
    assert(await valid(join(result.dir, f.name),f));
    console.log(f.name, f.size, f.parts.length, f.sha256);
  }
  console.log('downloaded', urls.length, 'requests');
  server.close();
  server.closeAllConnections();
  rmSync(join(dir, '.release-' + version + '.json'));
  urls.length = 0;
  assert.deepEqual(await open(),result);
  assert.equal(urls.length,0);
  console.log('offline reuse ok');
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(root,{recursive:true,force:true});
}
