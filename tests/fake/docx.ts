import { crc32, inflateRawSync } from 'node:zlib';

const safe = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const plain = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', OPEN = 'http://schemas.openxmlformats.org';

function zip(files: [string, Buffer][]): Buffer {
  const parts: Buffer[] = [], list: Buffer[] = [];
  let at = 0;
  for (const [name, body] of files) {
    const n = Buffer.from(name), same = Buffer.alloc(26);
    same.writeUInt16LE(20, 0); same.writeUInt16LE(33, 8); same.writeUInt32LE(crc32(body), 10); same.writeUInt32LE(body.length, 14); same.writeUInt32LE(body.length, 18); same.writeUInt16LE(n.length, 22);
    const where = Buffer.alloc(14);
    where.writeUInt32LE(at, 10);
    parts.push(Buffer.from('PK\x03\x04'), same, n, body);
    list.push(Buffer.from('PK\x01\x02\x14\x00'), same, where, n);
    at += 30 + n.length + body.length;
  }
  const index = Buffer.concat(list), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(index.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, index, end]);
}
function unzip(all: Buffer): [string, Buffer][] {
  const end = all.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  let at = all.readUInt32LE(end + 16);
  return Array.from({ length: all.readUInt16LE(end + 10) }, () => {
    const [how, size, n, more, note, from] = [all.readUInt16LE(at + 10), all.readUInt32LE(at + 20), all.readUInt16LE(at + 28), all.readUInt16LE(at + 30), all.readUInt16LE(at + 32), all.readUInt32LE(at + 42)];
    const name = all.toString('utf8', at + 46, at + 46 + n), start = from + 30 + all.readUInt16LE(from + 26) + all.readUInt16LE(from + 28), body = all.subarray(start, start + size);
    at += 46 + n + more + note;
    return [name, how ? inflateRawSync(body) : body];
  });
}

export const isDocx = (body: Buffer): boolean => body.toString('latin1', 0, 4) === 'PK\x03\x04';
export function docx(lines: string[]): Buffer {
  return zip(([
    ['[Content_Types].xml', `<Types xmlns="${OPEN}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ['_rels/.rels', `<Relationships xmlns="${OPEN}/package/2006/relationships"><Relationship Id="r1" Type="${OPEN}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', `<w:document xmlns:w="${OPEN}/wordprocessingml/2006/main"><w:body>${lines.map((l) => `<w:p><w:r><w:t xml:space="preserve">${safe(l)}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`],
  ] as const).map(([name, text]) => [name, Buffer.from(HEAD + text)]));
}
export function edit(body: Buffer, change: (text: string) => string): Buffer {
  return zip(unzip(body).map(([name, b]) => [name, name === 'word/document.xml' ? Buffer.from(b.toString('utf8').replace(/(<w:t(?: [^>]*)?>)([^<]*)/g, (_, tag: string, text: string) => tag + safe(change(plain(text))))) : b]));
}
export function textOf(body: Buffer): string {
  const xml = unzip(body).find(([name]) => name === 'word/document.xml')?.[1].toString('utf8') ?? '';
  return [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gs)].map(([p]) => [...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)/g)].map(([, t]) => plain(t ?? '')).join('')).join('\n');
}
