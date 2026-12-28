# Guest service

[daemon.py](daemon.py) runs one task at a time in a Linux computer. It calls
[NOCA](https://github.com/NVIDIA/NOCA/tree/0807956d52a0da2664259973ceb5d1e9122dd00f)
and reports events to the [host client](../src/backend/hands/client.ts).
The desktop account has no administrator privileges in the built-in image.

## Prepare dependencies

Run `bash guest/fetch.sh .kit` in a clean checkout with Git and uv installed.
It verifies the NOCA revision and installs the locked dependencies. Use
`python3 -B guest/tests/imports.py .kit/opt` to check imports with the matching
Python environment. The [image build](../image/README.md) installs the service.
Do not run VM setup scripts directly on your host.

## Protocol 1

The host supplies per-boot authentication and the model relay address through
QEMU firmware configuration. The HTTP service listens on port 8070 in the guest.
The host endpoint is on loopback. Each request needs the computer's bearer token.
JSON is UTF-8. File bodies are bytes. Percent-encode path components.

| Request | Purpose |
| --- | --- |
| `GET /v1/hello` | Check service readiness and the active guest version. |
| `PUT /v1/files/{name}` | Upload input files before starting a task. A name collision returns a conflict. |
| `POST /v1/tasks` | Supply a unique ID, instructions, input names and the task's model token. |
| `GET /v1/task` | Read the current or last task, or the idle state. |
| `GET /v1/events?after=n` | Replay events after sequence number `n`, then stream newline-delimited JSON. |
| `POST /v1/tasks/{id}/hint` | Send new instructions. |
| `POST /v1/tasks/{id}/answer` | Reply to a pending question by ID. Stale answers are rejected. |
| `POST /v1/tasks/{id}/pause` and `resume` | Take over, then hand back with the interaction flag and an optional note. |
| `POST /v1/tasks/{id}/stop` | Stop the task and wait for shutdown of its active command. |
| `PUT /v1/model` | Restore model access after a service restart. |
| `GET /v1/files` and `GET /v1/files/{name}` | List outputs and retrieve their bytes. Verify the response digest. |
| `GET /v1/shots/now`, `GET /v1/page` and `GET /v1/read/{name}` | Inspect a screenshot, the current page or a document. |

On reconnect, query the current task and resume from the last sequence number.
Replace the plan when a new plan arrives. Keep question IDs tied to their task.
The terminal states are `done`, `failed` and `stopped`. Revoke task access when
the task ends.

## Approvals and manual control

[guard.py](guard.py) checks proposed actions. The guest can reject an action
or ask the host for approval. The agent cannot answer its own approval request.
Taking over invalidates unused approvals. Running commands and page loads can
outlive a pause. On hand back, tell the agent what changed.

The guest working directory persists. Files visible there can affect later tasks.
See [privacy and security](../docs/privacy.md) before testing with an imported disk.

## Tests

Run `python3 -I guest/tests/guard_test.py` for local guard cases. Other tests may
need the prepared kit, a real desktop or LibreOffice. Run tests that control
applications only inside a disposable guest. Use [the guest pack tests](../image/guest-pack/README.md)
for startup changes and [the import guide](../docs/own-image.md) for setup checks.
