# DeskMuster

[Read in Chinese](README.zh-CN.md)

DeskMuster is a Windows app where an AI captain splits your request into tasks and assigns them to Linux virtual machines on your PC.

![Three computers working on a client visit in DeskMuster](docs/media/desktops-en.png)

*Demo data. The captain has split a visit plan across three computers. One needs a decision about a deposit.*

## What you can do

- Describe a job in one message and attach the files it needs.
- Watch several desktops at once. Open one to see the task and its current step.
- Answer a question, take over the mouse and keyboard, then hand the computer back to the AI.
- Review the results and save the files you want to keep on Windows.

![A request becomes a set of tasks, three computers work in parallel and return files](docs/media/demo.gif)

*An accelerated run with demo data. The model responses, desktop activity and files are simulated.*

## System requirements

- Windows 11 on an x64 Intel or AMD PC. Enable hardware virtualization in the firmware and **Windows Hypervisor Platform** (WHPX) in Windows Features. Restart if Windows asks.
- Each running **Office work** computer needs 3 GB of RAM on top of what Windows and your other apps use.
- Allow 20 GB of free disk space to start. Each Office work computer has a 40 GB virtual disk that grows as you write to it. Leave room for additional computers and files.
- Internet access for the first system download (about 3 GB) and model requests.

## Install

Download [DeskMuster-0.2.0-setup.exe](https://github.com/NBManG/DeskMuster/releases/download/v0.2.0/DeskMuster-0.2.0-setup.exe) from [GitHub Releases](https://github.com/NBManG/DeskMuster/releases/tag/v0.2.0) and run it.
The installer is **unsigned**. Windows may warn that the publisher is unknown or that the app is unrecognized. Check the source of the download before you proceed.

## Your first task

1. Select a provider and enter your own API key. Start with OpenRouter if you're unsure which one to use.
2. Choose **Office work**, then **Create this computer**. Wait for Debian to download and the desktop to start.
3. Try a small task with no private data. For example, “Make a spreadsheet of supplies for a workshop with 12 people. Include quantities and a column for unit prices.”
4. Open the task to follow its progress. If the AI needs help, answer in the window or choose [**Take over**](docs/media/takeover-en.png). When you're done, select **Hand back to AI**.
5. Open the spreadsheet and check it yourself before choosing **Save to this PC**. Add another computer with **New computer** when you want to run tasks side by side.

![DeskMuster shows the four results returned for the client visit](docs/media/results-en.png)

*Demo data. Each card opens a result for review.*

## Cost and privacy

You pay your model provider for usage. Even the first model trial can cost money.
Only OpenRouter has been tested with a real API key. See [model providers](docs/providers.md) for the other options.

The computers run locally. **Your chosen model provider receives screenshots of the virtual desktop**, along with instructions and relevant task content. This can include visible account details and file contents. DeskMuster stores the API key in Windows Credential Manager. Read [Privacy and security](docs/privacy.md) before using sensitive files or an existing disk image.

The AI can submit a form, send a message or make a payment without asking first. Confirmation prompts can miss these actions. Keep accounts that can make payments signed out of the virtual machines and watch important steps yourself.

## Run the demo from source

Install Node.js 24 and run these commands from the repository root.

```sh
npm ci
npm start
```

The source build opens in demo mode by default. It needs no VM, provider key or `vendor/` directory. Open the demo menu, choose **Three idle computers**, then **Fill in a sample task** and press Enter. The files and actions are simulated.

## How it works

```text
DeskMuster window
       |
Backend and captain  <-->  Model provider
       |     ^
    Keeper   | Model relay
       |     |
   Local Linux computers
   (QEMU, Debian, NOCA)
```

The keeper starts QEMU computers. Each runs a guest service that uses NOCA to work with desktop apps. The backend queues tasks, forwards model requests and tracks the results. See the [architecture](docs/architecture.md), [image build](image/README.md) and [image import](docs/own-image.md) guides.

## Known limits

The desktop app targets Windows x64. Imported systems must be compatible Debian 13 images. Taking over may leave a command or page load in progress. Check important results yourself, especially before you send or publish anything. See [known issues](docs/known-issues.md).

## Contributing

[Report a bug or suggest a change](https://github.com/NBManG/DeskMuster/issues), read [Contributing](CONTRIBUTING.md) or start with the [development and test guide](docs/development.md). Please [report security issues privately](SECURITY.md).

## License and credits

DeskMuster is licensed under [Apache-2.0](LICENSE). Thanks to [NOCA](https://github.com/NVIDIA/NOCA) for desktop control, [QEMU](https://www.qemu.org/) for virtualization, [Pi](https://github.com/earendil-works/pi) for the captain's agent tools and [quicksand-net](https://github.com/microsoft/quicksand) for guest networking. See [third-party notices](THIRD_PARTY_NOTICES).

We build QEMU from the official 11.2.0 sources. The [release](https://github.com/NBManG/DeskMuster/releases/tag/v0.2.0) includes the matching sources and [build scripts](docs/qemu-build.md).
