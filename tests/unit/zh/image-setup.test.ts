import { expect, test } from 'vitest';
import { setup } from '../../../src/text/setup.ts';

test('Distinguish interrupted downloads from image checks', () => {
  expect(setup.moving).not.toContain('搬完就能看到画面');
  const why = (line: string) => setup.failed('Design', line, 'network', 'debian 13');
  expect(why(setup.steps.install)).toMatch(/下载并安装组件.*300 MB.*没下载完.*没法接着装.*再建一次/);
  expect(why(setup.installing)).toMatch(/正在下载组件.*没下载完.*没法接着装/);
  expect(setup.bytes({ done: 120_000_000, total: 0 })).toBe('已下载 120 MB');
  expect(setup.failed('Design', setup.installing, 'network', 'ubuntu 24.04')).toContain('镜像里的软件源');
  expect(setup.failed('Design', setup.installing, 'network', 'ubuntu 24.04')).not.toContain('Ubuntu');
  expect(setup.failed('Design', setup.steps.system, 'system', 'fedora 41')).toContain('镜像里是 Fedora 41。');
  expect(setup.failed('Design', setup.steps.system, 'compat', 'ubuntu 24.04')).toContain('这一版还不支持 Ubuntu 24.04');
  expect(setup.failed('Design', setup.steps.desktop, 'runtime', 'debian 13')).toContain('请先更新 DeskMuster');
  expect(why(setup.steps.boot)).not.toContain('没下载完');
});

test('Suggest the right recovery step in Chinese for each installation error', () => {
  expect(setup.failed('电脑', '启动', 'path', '')).toContain('把镜像放到英文名的文件夹里，例如 D:\\images，再试一次。');
  expect(setup.failed('电脑', '启动', 'launch', '')).toContain('安装程序没能启动');
  expect(setup.failed('办公', setup.installing, 'timeout', '')).toContain('等了很久都没有进展');
  expect(setup.failed('办公', setup.installing, 'download-limit', '')).toContain('3 小时');
});
