/** Run from a backup after exit to avoid locking the installation directory. */
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { passOn } from '../wire/launch.ts';
import { disk, stateOf } from './folders.ts';
import { apply, installing, runner, stage, stopped } from './install.ts';
import { feed } from './manifest.ts';

passOn();
const { link, realpath } = disk.promises;
const data = process.env.DESKMUSTER_DATA, local = process.env.LOCALAPPDATA;
if (feed && !feed.github && data && local && process.platform === 'win32') {
  const app = join(local, 'Programs', 'DeskMuster');
  const here = dirname(process.execPath);
  const pids = JSON.parse(process.env.DESKMUSTER_WAIT ?? '[]') as number[];
  if (await stopped(data, pids) && !installing(data)) {
    const folder = await realpath(here);
    if (!relative(folder, await realpath(app))) {
      await stage(feed, data, app, async old => {
        await link(join(old, 'DeskMuster.exe'), join(old, runner));
        const child = spawn(join(old, runner), [join(old, 'resources/app.asar/dist/shell/install.mjs')], {
          cwd: old, windowsHide: true, detached: true, stdio: ['ignore', 'inherit', 'inherit'],
          env: { ...process.env, DESKMUSTER_WAIT: JSON.stringify([process.pid]) },
        });
        await once(child, 'spawn');
        child.unref();
        return child.pid;
      });
    } else if (!relative(dirname(folder), await realpath(join(data, 'updates'))) && process.execPath === join(here, runner)) {
      // Wait for the parent to mark the backup as handed over before using it.
      if (stateOf(folder) !== String(process.pid)) throw new Error('backup not handed over');
      const success = await apply(feed, data, app, here, async file => {
        const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
        await promisify(execFile)(file, ['/S', '--updated'], { windowsHide: true, env });
      });
      console.log(success ? 'installed' : 'restored');
    }
  }
}
