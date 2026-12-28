# How DeskMuster runs a task

The window can disappear without taking a running task down with it. Work lives in
the backend, and a separate keeper owns the virtual machines.

| Component | Responsibility |
| --- | --- |
| [UI](../src/ui) | React renders the conversation, task list and computer controls. It calls the preload bridge defined in [the contract](../src/contract/index.ts). |
| [Shell](../src/shell) | Electron owns the window, tray, system dialogs and clipboard. The preload draws the live screens. |
| [Backend](../src/backend) | Stores state, runs the captain, queues work, manages attachments and relays model requests. |
| [Keeper](../src/keeper) | Starts QEMU and networking, tracks each computer and reconnects to the backend after a restart. |
| [Guest](../guest/README.md) | Runs one task at a time through NOCA and the desktop, browser and terminal controllers. |

## From a message to a result

1. The shell handles file selection. The UI sends the request and attachment references through the bridge. The shell and backend exchange newline-delimited JSON over an authenticated loopback connection.
2. The [captain](../src/backend/boss) uses Pi to interpret the request. Application code validates the proposed actions and decides when a task can run. The queue, persistent state and shutdown rules belong to the backend.
3. The keeper starts a computer from a shared base image and a writable disk for that computer. After the guest reports that its services are ready, the [guest client](../src/backend/hands/client.ts) transfers the task inputs and starts the task.
4. The guest sends action and progress events. Model requests pass through the [host relay](../src/backend/relay). The API key stays on the host. Questions pause work until the user responds or intervenes.
5. The backend records the outcome and makes files available to the shell. Saving a result to Windows is a separate user action. If a task involves a website, an action may already have taken effect before the app receives a result.

## Screens and control

The screen path is separate from task events. On Windows the native [screen module](../native/screen.c)
reads QEMU display updates. [The preload](../src/shell/live.ts) paints the frames without
routing each frame through React. Taking over requests a pause before input changes
hands. A command already running in the guest may continue.

## What counts as completion

A finished task is a report from the worker. Review the output before using it.
The optional supervision path can inspect files or look for evidence when there is no file.
[The evidence collector](../src/backend/real/sights.ts) records page observations,
submission screens and changes to the working directory. It cannot establish what a
remote service ultimately did. Check that service before repeating a submission.

The [development guide](development.md) explains how demo, fake and real backends differ.
