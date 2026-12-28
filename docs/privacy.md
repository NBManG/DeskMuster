# Privacy and security

The virtual desktops run on your PC. Model inference can take place outside it.
Use sample files first, and treat an imported computer as an account you are
giving the AI access to.

| Destination | Data and purpose |
| --- | --- |
| Selected provider | Instructions, conversation context, task content, tool results and virtual desktop screenshots used to plan actions. With a router, the request may reach another model host. |
| Sites opened inside a computer | The guest's network requests and any content submitted to those sites. Signed-in sessions can act on your behalf. |
| GitHub Releases | Downloads of system files and an update check at startup. If you enable periodic checks, the app also checks every six hours. |
| Local storage | App state, conversation and task history, working files, logs, screenshots and per-computer virtual disks. These may contain sensitive information. |

## Credentials and files

Provider keys are stored in Windows Credential Manager. A host relay authenticates
model requests. The guest receives a scoped token. Never paste a key into a task,
attach a credential file or include the key entry screen in a bug report.

Only share files you're allowed to process with the provider. Review the provider's
retention and routing settings. Anything visible in the guest, including an open
mailbox or an imported browser session, can appear in screenshots.
The guest's writable disk persists between tasks. Use separate computers for
unrelated accounts. Save important files before deleting a computer.

## Boundaries and limitations

- The guest can browse the internet. The network component restricts local network access. A website or document can contain instructions intended to mislead the AI.
- Review approval prompts carefully. A guard cannot recognize every consequential action. Taking over stops new AI input after the pause completes. Commands and page loads already in flight may still finish.
- The Electron renderer loads local content with context isolation enabled and Node integration disabled. Its Chromium sandbox is disabled to support the native screen module in preload. A bug in native code or the bridge could affect the host.
- The Windows installer is unsigned. Release manifests and payload checks address a different risk. They do not establish the Windows publisher identity of a file you downloaded manually.

To stop background work, use **Quit** from the tray. Closing a window can leave
tasks running. If you suspect a credential leak, revoke the credential at the provider
and [report the issue privately](../SECURITY.md).
