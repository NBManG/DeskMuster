import { lead, pad } from './format.ts';
import type { RemovedSettings, SetupStage, UnsafeSetting } from '../backend/machines/index.ts';

const steps = {
  read: '检查镜像文件', boot: '启动安装程序', system: '识别操作系统', desktop: '检查桌面组件',
  account: '确认用哪个账号', copy: '复制系统', install: '下载并安装组件（约 300 MB）', secure: '去掉管理员权限', check: '开机，测试点击和打字',
} satisfies Record<SetupStage, string>;

const causes = {
  missing: '找不到选中的文件，可能被移走了。请重新选。',
  changed: '复制过程中，原来的镜像文件变了。请关掉正在用它的软件，再建一次。',
  path: '打不开这个路径。请给镜像取个简短的英文名。把镜像放到英文名的文件夹里，例如 D:\\images，再试一次。',
  launch: '安装程序没能启动。请确认镜像文件还在、能打开，再试一次。',
  busy: '文件正被占用，或者没有读取权限。请关掉正在用它的软件，再选一次。',
  format: '不支持这个文件。请选装好系统的 qcow2、vhdx、vmdk、vdi 或 img 镜像。',
  root: '没有找到能用的系统分区。镜像不能加密，系统和个人文件要在同一个 ext4 分区里。',
  system: '目前只支持 64 位（amd64）的 Debian 13，里面要有 apt、systemd 和 Python 3.13。请换一个镜像。',
  runtime: 'DeskMuster 自带的系统文件太旧，装不了这个镜像。请先更新 DeskMuster，再建一次。',
  compat: '这一版还不支持 Ubuntu 24.04。请更新 DeskMuster，或者换成 Debian 13 的镜像。',
  account: '镜像里没有能用的普通账号。账号的主目录要在 /home 下，主用户组要和账号同名。',
  chain: '无法确认这是独立的硬盘镜像。请在原来的虚拟机软件里导出不依赖快照的单个文件，再试一次。',
  encrypted: '镜像是加密的，读不了。请先在原来的系统里导出一份没有加密的。',
  desktop: '桌面（X11 和 Xfce）没装好。请看看镜像里的软件源能不能用、硬盘空间够不够，再建一次。',
  secure: '没法确保 AI 拿不到管理员权限。请换一个没改过权限设置的 Debian 13 镜像。',
  install: '组件没装好。请看看网络通不通、镜像里的软件源能不能用，再建一次。',
  check: '装好以后，测试点击和打字没有通过。先确认这个镜像在原来的虚拟机软件里能进桌面、能打字，再建一次。',
  record: '测试结果没能存到你自己的电脑上。请看看硬盘空间够不够、能不能写入，再建一次。',
  stopped: '装到一半，这台电脑关机了。请看看硬盘空间够不够、网络通不通，再建一次。',
  'download-limit': '组件下载了 3 小时还没下完。请换个快一点的网络，再建一次。',
  timeout: '等了很久都没有进展。先确认网络正常、这个镜像在原来的虚拟机软件里能开机，再建一次。',
  interrupted: '没法接着装，请重新选镜像，再建一次。',
  cancelled: '已取消新建。',
  'no-measure': '现在问不到还剩多少内存，所以先没有开。过一会儿再试一次。',
  'no-memory': '内存不够。请先关掉一台电脑，再建一次。',
  'no-disk': '硬盘空间不够。先看看你自己电脑的硬盘满没满，没满的话，就给新电脑分大一点的硬盘，再建一次。',
  'no-virtualization': '虚拟化没有打开。请在“启用或关闭 Windows 功能”里勾选“Windows 虚拟机监控程序平台”，再重启 Windows。还不行，就到主板设置（BIOS）里打开 SVM 或 VT-x。',
  'no-image': 'DeskMuster 自带的系统文件不全。把整个镜像文件夹复制到 %LOCALAPPDATA%\\DeskMuster\\images，再建一次。',
  image: '镜像不完整，或者已经损坏。请重新导出或下载一份，再建一次。',
  network: '网络断了，没法接着装。请连上网络，再建一次。',
  download: '系统文件没下载完。请看看网络通不通，再选一次镜像，会接着下载。',
  packages: '组件没下载完，没法接着装。请看看网络通不通、镜像里的软件源能不能用，再建一次。',
  unknown: '没查出原因。先确认网络正常、这个镜像在原来的虚拟机软件里能开机，再建一次。',
};
export type SetupCauses = typeof causes;
export const setup = {
  steps,
  removed: ({ count, paths }: RemovedSettings) => `为了安全，新电脑里去掉了 ${count} 项开机自动运行的设置（${paths.join('、')}${count > paths.length ? ' 等' : ''}）。原镜像没有改动。`,
  unsafe: ({ path, reason }: UnsafeSetting) => reason === 'owner'
    ? `镜像里的 ${path}（或者它的上级文件夹）能被普通账号改动，不够安全。请在原来的系统里改成只有管理员能写，再建一次。`
    : reason === 'python' ? `镜像里的 ${path} 会让 Python 一启动就运行没检查过的程序。请在原来的系统里删掉这项设置，再建一次。`
      : `镜像里的 ${path} 会以管理员身份运行普通账号也能改的文件，AI 可能借此拿到管理员权限。请在原来的系统里删掉引用那个文件的一行，再建一次。`,
  addDesktop: '镜像里缺的 Xfce 桌面组件会一起装好。',
  installing: '正在下载组件',
  downloading: (amount: string) => '正在下载组件，' + amount,
  unpack: '下载完成，正在安装组件',
  bytes: ({ done, total }: { done: number; total: number }) => {
    const mb = (n: number) => n < 1e6 ? Math.floor(n / 1000) + ' KB' : Math.floor(n / 1e6) + ' MB';
    return '已下载 ' + mb(done) + (total ? '，共 ' + mb(total) : '');
  },
  dismiss: '知道了',
  cleanup: (name: string) => `还没取消完。没能查出${lead(pad(name))}有没有建好，所以先没有删。再点一次“取消任务”，或者重新打开 DeskMuster，会再查一次。`,
  preparing: '第一次开机前，要先装好 AI 操作电脑用的组件。',
  moving: '正在复制系统，接下来要联网下载组件',
  reassign: '你指定的电脑没建好。选另一台，或者重新建好以后告诉我名字。',
  space: (host: boolean, n: number) => host ? `你自己电脑的硬盘还差 ${n} GB，请腾出空间，再建一次。` : `新电脑的硬盘还差 ${n} GB，请给它分大一点的硬盘，再建一次。`,
  which: (name: string) => `${pad(name)}里有好几个账号，用哪一个？`,
  ready: (name: string) => `${pad(name)}准备好了，可以派任务了。`,
  title: (name: string) => `新建${lead(name)}`,
  failed: (name: string, line: string, code: string, os: string) => {
    if (code === 'network' && (line === steps.install || line === setup.installing)) code = 'packages';
    const cause = Object.hasOwn(causes, code) ? causes[code as keyof typeof causes] : causes.unknown;
    const found = code === 'system' && os ? `镜像里是 ${os.replace(/^[a-z]/, letter => letter.toUpperCase())}。` : '';
    return `${pad(name)}在“${line}”这一步停了。${found}${cause}`;
  },
};
