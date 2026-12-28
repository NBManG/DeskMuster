import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const lab = process.argv[2];
function replace(text, before, after) {
  if (text.split(before).length !== 2) throw new Error('Check test wiring for ' + before);
  return text.replace(before, after);
}

const fixture = {
  name: 'offline',
  setup(b) {
    b.onLoad({ filter: /backend\/parts\.ts$/ }, ({ path }) => {
      let code = readFileSync(path, 'utf8');
      code = replace(code, 'hands: createHands(),', 'hands: fixture.hands,');
      code = replace(code, 'secrets: new WindowsSecrets(),', 'secrets: fixture.secrets,');
      code = replace(code, 'url: (p) => PROVIDERS.find((x) => x.id === p)?.url', "url: () => need('MOCK_PROVIDER')");
      return { loader: 'ts', contents: "import {fakeParts} from './fake/index.ts'; const fixture = fakeParts(process.env.MOCK_WORLD!);\n" + code };
    });
  },
};
for (const dir of ['first', 'second']) {
  await build({
    absWorkingDir: join(lab, dir), entryPoints: ['src/backend/main.ts', 'src/keeper/main.ts', 'src/shell/link.ts'],
    bundle: true, platform: 'node', format: 'esm', target: 'node24', outdir: 'dist', outExtension: { '.js': '.mjs' },
    banner: { js: "import { createRequire as testRequire } from 'node:module'; const require = testRequire(import.meta.url);" },
    plugins: [fixture],
  });
}

let vm = readFileSync(join(lab, 'second/tests/fake/qemu.ts'), 'utf8');
vm = replace(vm, 'const packed =', [
  "const notify = (what: string) => fetch(process.env.MOCK_PROVIDER + '/' + what, {",
  "  method: 'POST', body: JSON.stringify({ ...boot, id: basename(process.cwd()) }),",
  '}).then(r => r.text());',
  "await notify('up');",
  'const packed =',
].join('\n'));
vm = replace(vm, 'setTimeout(() => process.exit(0), 20);', "void notify('down').finally(() => process.exit(0));");
writeFileSync(join(lab, 'qemu.ts'), vm);
