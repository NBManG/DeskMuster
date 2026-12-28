// Everything the user reads.
#pragma once
#define TITLE L"DeskMuster 电脑自检"
static const wchar_t *const HEAD[] = {
  L"这台电脑能开虚拟机",
  L"这台电脑的处理器不支持",
  L"Windows 版本太旧",
  L"虚拟化在主板设置里关着",
  L"还差一项 Windows 功能",
  L"虚拟化功能装了，但没有启动",
  L"虚拟机开不起来",
};
static const wchar_t *const BODY[] = {
  L"刚才真的开了一台很小的虚拟机，运行正常。不用改任何设置。",
  L"DeskMuster 需要 Intel 或 AMD 的 64 位处理器。ARM 处理器的电脑现在用不了。",
  L"需要 Windows 10 的 2004 版或更新的版本，Windows 11 都可以。\n\n打开“设置”里的“Windows 更新”，更新以后再查一次。",
  L"要重启电脑，进主板设置打开它：\n\n"
  L"1. 打开“设置”，进“系统”里的“恢复”，点“高级启动”旁边的“立即重新启动”。\n"
  L"2. 依次选“疑难解答”“高级选项”“UEFI 固件设置”“重启”。\n"
  L"3. 找到名字里有 Virtualization、VT-x 或 SVM 的一项，改成 Enabled。它常在 Advanced 或 CPU 那一页。\n"
  L"4. 保存并退出，回到 Windows 再查一次。\n\n"
  L"各家主板的写法不一样，找不到时用电脑型号加“开启虚拟化”搜一下。",
  L"要打开“Windows 虚拟机监控程序平台”，家庭版也有这一项：\n\n"
  L"1. 点下面的“打开 Windows 功能”。\n"
  L"2. 勾上这一项，英文名是 Windows Hypervisor Platform，点“确定”。\n"
  L"3. 重启电脑，再查一次。\n\n"
  L"需要管理员权限。",
  L"常见的原因有两个：\n\n"
  L"1. 刚打开这项功能，还没有重启。先重启一次再查。\n"
  L"2. 以前为了别的软件关掉过它。用管理员身份打开“终端”，运行下面这一行，再重启：\n\n"
  L"bcdedit /set hypervisorlaunchtype auto",
  L"需要的东西都在，但是试开的虚拟机没有运行。先重启电脑再查一次。\n\n还是不行，请点“复制结果”，发给我们。",
};
#define SMALL_MEMORY L"\n\n内存只有 %d GB。开一台电脑要 3 GB，建议至少 8 GB。"
#define SMALL_DISK L"\n\n硬盘只剩 %d GB。建议至少留出 20 GB。"
#define DETAILS L"系统：%ls，版本号 %d.%d\n处理器：%ls\n主板设置里的虚拟化：%ls\nWindows 虚拟机监控程序平台：%ls\n虚拟机监控程序：%ls\n试开虚拟机：%ls\n内存：%d GB\n硬盘剩余：%d GB"
#define YES_ON L"开着"
#define NO_OFF L"关着"
#define THERE L"已安装"
#define MISSING L"没有安装"
#define RUNS L"在运行"
#define DOES_NOT_RUN L"没有运行"
#define TRIED_GOOD L"成功"
#define TRIED_BAD L"没有成功，停在“%ls”，代码 0x%08lX"
#define OPEN_FEATURES L"打开 Windows 功能"
#define COPY L"复制结果"
#define MORE L"详细情况"
#define LESS L"收起"
#define PROMISE L"只读取，不改任何设置，也不联网。"

#define HOME_EDITION L"家庭版"
#define PRO_EDITION L"专业版"
