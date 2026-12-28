# Known issues and limits

| Symptom | What to do |
| --- | --- |
| Windows warns about an unknown publisher. | The installer is unsigned. Verify the source before running it. |
| A computer won't start. | Use Windows 11 x64, check firmware virtualization and Windows Hypervisor Platform, restart Windows and check free memory. |
| The first computer is waiting for a download. | Check disk space and access to GitHub Releases. Retry the download when the connection recovers. |
| An imported disk is rejected. | Check the [supported Debian layout](own-image.md). A supported file extension alone isn't enough. |
| A model appears in the list but fails a trial. | Check tool and image support. Only OpenRouter has been tried with a real key. See [providers](providers.md). |
| A command continues after you take over. | Wait for it to finish or stop it inside the guest. Check a remote submission before trying it again. |
| In 0.2.0 the captain reports when a task ends without checking the result. | Open each file and check its contents yourself. Ask for a correction or take over the computer. |
| Closing the window doesn't stop work. | Quit from the tray when you need the backend to stop. |
