# DeskMuster

[English](README.md)

DeskMuster 是一款 Windows 桌面软件。你把事情交给 AI 队长，它会拆成几件任务，分给本机上的 Linux 虚拟机去做。

![DeskMuster 里三台电脑正在准备客户来访](docs/media/desktops-zh.png)

*演示数据。三台电脑一起准备接待来访客户，其中一台正在等你决定，要不要考虑收订金的餐厅。*

## 能做什么

- 在一个输入框里交代事情，顺手拖入要用的文件。
- 同时看几台电脑的画面。点开其中一台，就能看它做到哪一步了。
- AI 拿不准时，在窗口里回答它。也可以接管鼠标和键盘，操作完再交还给 AI。
- 逐项检查结果，把需要的文件存到 Windows 上。

![从交代任务、三台电脑一起做，到交回文件的演示](docs/media/demo-zh.gif)

*演示已加速。模型回复、电脑操作和交回的文件都是模拟的。*

## 系统要求

- Windows 11，搭载英特尔或 AMD 的 x64 处理器。先在 BIOS 或 UEFI 里打开硬件虚拟化，再到“启用或关闭 Windows 功能”里勾选“Windows 虚拟机监控程序平台”（WHPX）。按系统提示重启。
- 按“日常办公”配置，每开一台电脑要分配 3 GB 内存，此外还要给 Windows 和你正在用的软件留足内存。
- 建议先留出 20 GB 硬盘空间。每台办公电脑的虚拟硬盘容量是 40 GB，写入文件时才逐渐占用实际空间。开多台电脑或存大文件时要多留一些余量。
- 首次创建电脑要联网下载约 3 GB 的系统文件。调用模型也需要联网。

## 安装

在 [GitHub 发布页](https://github.com/NBManG/DeskMuster/releases/tag/v0.2.0)下载 [DeskMuster-0.2.0-setup.exe](https://github.com/NBManG/DeskMuster/releases/download/v0.2.0/DeskMuster-0.2.0-setup.exe)，双击安装。

**安装包没有代码签名。** Windows 可能会提示发布者未知，或无法识别这个应用。请先确认安装包来自本项目的发布页。

## 第一次用

1. 选择模型服务商，填入自己的 API key。还没选好服务商的话，可以先用 OpenRouter。
2. 选“日常办公”，点“新建这台电脑”，等 Debian 下载完、桌面启动。
3. 先试一件不涉及隐私的小事。比如“准备一场 12 人的培训，帮我做个物料采购表，列出每样要买多少，单价先留空。”
4. 点开任务看进度。AI 有问题时直接回答。如果要自己操作，点[“接管”](docs/media/takeover-zh.png)，处理好后再交还给 AI。
5. 自己打开表格检查内容，确认无误后再点“存到我的电脑”。想让几件事同时做，可以再点“新建电脑”。

![四件任务做完后，结果集中显示在窗口里](docs/media/results-zh.png)

*演示数据。点开各张卡片，就能检查交回的文件。*

## 费用和隐私

模型费用由你选的服务商收取。首次试用模型也可能收费。目前只用真实的 API key 测过 OpenRouter。其他选项见[模型服务商](docs/providers.md)。

虚拟机在本机运行。**虚拟机的屏幕画面会发给你选的模型服务商**，还有任务说明和相关内容。屏幕上能看到的账号信息、文件内容都可能随之发出。API key 保存在 Windows 凭据管理器里。处理敏感资料或导入已有镜像前，请先看[隐私和安全](docs/privacy.md)。

确认框有时会漏掉重要操作，AI 可能没问你就提交表单、发送消息，甚至付款。请不要在虚拟机里登录能付款的账号，关键步骤要自己看着。

## 从源码运行演示

安装 Node.js 24，在仓库根目录运行以下命令。

```sh
npm ci
npm start
```

从源码启动默认进入演示模式，不用虚拟机、模型 key 或 `vendor/` 目录。打开演示菜单，选择“三台空闲”，再点“填一段示例任务”，按回车发送。演示里的操作和文件都是模拟的。

## 怎么工作的

```text
DeskMuster 窗口
       |
后台和 AI 队长  <-->  模型服务商
    |      ^
   管家    | 模型中转
    |      |
 本机上的 Linux 虚拟机
 (QEMU、Debian、NOCA)
```

管家用 QEMU 启动虚拟机。每台虚拟机里的常驻程序通过 NOCA 操作桌面软件。后台负责任务排队、中转模型请求、记录结果。了解更多可以看[架构](docs/architecture.md)、[制作镜像](image/README.md)和[导入自己的镜像](docs/own-image.md)。

## 已知限制

桌面版面向 Windows x64。导入已有镜像时，目前只支持符合要求的 Debian 13。接管时，之前启动的命令或网页可能还在运行。重要结果请自己再检查一遍，尤其是要发给别人或对外发布的内容。详见[已知问题](docs/known-issues.md)。

## 参与贡献

欢迎[报告问题或提建议](https://github.com/NBManG/DeskMuster/issues)。准备改代码的话，可以先看[贡献指南](CONTRIBUTING.md)和[开发与测试](docs/development.md)。安全问题请[私下报告](SECURITY.md)。

## 许可与致谢

DeskMuster 采用 [Apache-2.0](LICENSE) 许可。感谢 [NOCA](https://github.com/NVIDIA/NOCA) 提供桌面操作能力，[QEMU](https://www.qemu.org/) 提供虚拟化支持，[Pi](https://github.com/earendil-works/pi) 提供队长使用的智能体工具，[quicksand-net](https://github.com/microsoft/quicksand) 提供虚拟机网络。另见[第三方许可](THIRD_PARTY_NOTICES)。

安装包里的 QEMU 由我们用官方 11.2.0 源码编译。[发布页](https://github.com/NBManG/DeskMuster/releases/tag/v0.2.0)提供对应的源码和[构建脚本](docs/qemu-build.md)。
