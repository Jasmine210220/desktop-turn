<p align="center">
  <img src="assets/logo.png" width="112" height="112" alt="">
</p>
<h1 align="center">desktop-turn</h1>
<p align="center"><strong>Let agents work in parallel and take turns at the keyboard.</strong></p>
<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="desktop-turn.cjs">Single-file CLI</a> ·
  <a href="examples/agents.md#english">Agent setup</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="LICENSE">MIT</a>
</p>

One Codex window clicks an editor's search box. Another opens a file picker. The first window types `report.csv` into the file picker.

Separate browser tabs help until a task needs the desktop. **desktop-turn** is a small Node.js tool that gives cooperating agents a shared queue. One agent holds the lock from the click through Enter. The next takes over once the first releases it. File reads, tests and work in dedicated background tabs can continue throughout.

![Five agents queue while the user types. After the user stops, A through E take turns. All five release the lock without overlap.](assets/five-agents.gif)

### Try the five-agent demo

[Download the project ZIP](https://github.com/Jasmine210220/desktop-turn/releases/download/v0.3.0/desktop-turn-v0.3.0.zip) and extract it. Run the two demos from that folder with Node.js 20 or newer. The second follows a file from selection to background transfer. There are no packages to install.

```sh
node examples/five-agents.cjs
node examples/upload.cjs
```

The [demo](examples/five-agents.cjs) starts five requests in a temporary directory. The queue and lock are real. It simulates user activity, sends no keystrokes and leaves your configured lock alone. The animation above illustrates the handoff with the timing shortened.

<details>
<summary>Why can both agents see <code>free</code> and still collide?</summary>

![A types into B's dialog without a lock. With a lock, B waits until A finishes searching.](assets/desktop-turn-demo.gif)

Run `node examples/demo.cjs` to reproduce the race using the immediate `take` command. Both agents see `free`. Only one can create the same `desktop-in-use` directory first. Its successful request returns a fresh ID. The other gets `LOCK_BUSY`. A status check never reserves a turn.

</details>

## Connect your agents

1. Keep [desktop-turn.cjs](desktop-turn.cjs) somewhere every caller can run it. This is the only file needed at runtime.
2. Run `node desktop-turn.cjs doctor` in each agent's shell. Compare the version and `directory`. They must share the same local directory, even if each has a separate copy of the script.
3. Give each session a unique, stable role. Use `node desktop-turn.cjs role` in Codex or run `node desktop-turn.cjs new-role` once and save the result. A short name such as `editor` works too.
4. Put the [agent instructions](examples/agents.md#english) in each agent's standing rules and replace the script path. Check that existing sessions have loaded them. Installing the file alone won't teach an agent when to call it.

**Upgrading from 0.1.1?** Keep your roles and data directory. Finish active turns first, then update every caller and its instructions. Older clients understand the lock but ignore the queue. Local CLI history is now enabled by default. Set `DESKTOP_TURN_LOG=0` to opt out.

## Request a turn

| Command after `node desktop-turn.cjs` | Behavior | Platforms |
| --- | --- | --- |
| `foreground editor` | Queue once. When first in line and the lock is free, wait for 10 seconds without user input. Default timeout 300 seconds. | Interactive Windows |
| `wait editor` | Queue with no built-in activity check. Default timeout 60 seconds. | Windows, macOS, Linux |
| `take editor` | Try once. Yield immediately if the lock is held or a waiting ticket is visible. | Windows, macOS, Linux |

On Windows, go straight to `foreground` for an authorized foreground action. While the user is typing, the head of the queue keeps its place **without holding the lock**. If the shell returns a running process, follow that same process to completion. Both queue commands accept a timeout of 1–300 whole seconds after the role.

```console
$ node desktop-turn.cjs foreground editor
{"state":"acquired","owner":"editor","id":"<id>","acquired":true}

$ node desktop-turn.cjs idle
{"idle":true,"thresholdSeconds":10}

$ node desktop-turn.cjs release editor <id>
{"state":"released","released":true}
```

The transcript abbreviates the returned UUID as `<id>`. Keep the actual value private and use it only for that turn.

- Require exit code `0`, `acquired: true`, your own `owner` and a fresh `id`. Set up cleanup immediately.
- Recheck the user's activity, focus and authorization. If they still match, perform the short foreground action. Stop if the user returns. Release before waiting for a response, download or long-running job.
- In `finally`, release even after a failure or cancellation. Verify exit code `0` and `released: true`. A late release from a previous turn cannot unlock a newer turn.

The Windows probe uses PowerShell and `GetLastInputInfo` to check elapsed time. It doesn't read keystrokes, pointer locations or window titles. When the probe is unavailable, `foreground` and `idle` return `IDLE_UNKNOWN`. On macOS and Linux, use `wait` with your own user-activity check. **The lock is cooperative.** It can't block a person or an uncooperative application, grant permissions or approve a platform prompt.

## When can I release after choosing a file?

The picker closes, but the app hasn't shown `report.csv` yet. It might be validating the path or opening another dialog. Look for evidence that the app accepted **this selection** and no longer needs foreground input.

Run `node examples/upload.cjs` from the project folder. The [demo](examples/upload.cjs) uses a temporary lock and simulated UI. It never accesses the real foreground or uploads a file.

1. **Before each input**, get the intended process and window from a trusted automation adapter. On Windows, while holding a turn, run `node desktop-turn.cjs guard <role> <id> <pid> <hwnd>` with decimal IDs. Require exit 0 and `ok: true`. Confirm the tab, control and authorization as well. Never assume the current foreground window is the intended target.
2. **After selection**, verify that the host app has accepted the correct file and needs no further input. Run `guard <role> <id> <host-pid> <host-hwnd> 250` for a short focus check, then confirm the app state again. The final argument is the stability interval in milliseconds (0–2000). Focus alone cannot prove acceptance.
3. **Release in finally** as soon as the transfer can continue in the background. On cancellation, user input, a failed check, timeout or unexpected modal, stop and release without assuming success. Handle a later dialog in a fresh authorized turn with its own target. Avoid replaying an upload with an uncertain outcome.

<details>
<summary>Node.js integration and heartbeat diagnostics</summary>

For a dialog that takes time to close, pass the exact picker target you verified before clicking as `fromWindow` to `settle`. Only the initial pending phase can observe that picker, for at most 500 ms. Once the host appears, that exception ends. An unknown window, a returning picker or user input stops the check. No input is authorized during this transition.

Some automation drivers refresh Windows' last input time with their own clicks. The built-in check then conservatively returns `USER_ACTIVE`. Stop and release immediately. Avoid holding the turn through the 10-second idle period. If the automation driver can reliably distinguish human input, supply its own `probe`. Never hardcode an idle reading in production.

- `await lock.guard(role, id, target, options)` checks the exact grant, user inactivity and foreground identity. Use a target like `{ pid: 123, hwnd: '456' }`. A decimal string keeps all handle bits. Windows uses one short-lived PowerShell process per check. Other platforms need a read-only `probe(signal)` returning `{ pid, hwnd, idle }`. Synthetic input can also trigger the inactivity check. A sample only describes the instant observed.
- `await lock.settle(role, id, target, { readState, probe })` checks the host after a selection. On Windows, `probe` is optional. Implement a read-only `readState(signal)` that returns `pending`, `accepted`, `cancelled` or `modal`. Only stable `accepted` samples yield `ok: true`. A return to `pending` restarts the interval. Respect cancellation in both callbacks and keep all clicks, submissions and retries outside them.
- Checks poll every 75 ms. By default `settle` requires 250 ms of stability and `guard` samples once. Options include `pollMs` (10–500), `stableMs` (1–2000 for `settle`), `timeoutMs` (1–10000, default 5000) and `signal`. The timeout discards late async results. It cannot interrupt synchronous blocking code. Neither check acquires or releases a turn. Always clean up in the caller.
- Optional `heartbeat <role> <id>` or `lock.heartbeat(role, id)` updates the existing marker's modification time. While held, `doctor` reports `lastSignalAt` and `signalAgeSeconds` from creation or the latest heartbeat. No timer runs between commands. A silent holder may still be active. A heartbeat never expires or transfers a lock.

</details>

## See who waited

```sh
node desktop-turn.cjs status
node desktop-turn.cjs queue
node desktop-turn.cjs history 10
node desktop-turn.cjs stats 7
```

`status` shows the holder. `queue` lists waiting roles in order. A free lock with a nonempty queue is normal while the first agent checks for user input. `history` shows the latest completed requests and releases. `stats` groups them by role over the last seven calendar days in this example.

| Counter | What it counts |
| --- | --- |
| `waitCalls` | Calls to `wait` or `foreground`, including immediate grants |
| `queued` | Requests that actually observed a holder or another ticket ahead |
| `idleWaits` | Foreground requests delayed by recent user input |
| `releaseErrors` | Releases that failed |

A request can count toward both `queued` and `idleWaits`. CLI logs stay in `usage/` under the data directory. They include timestamps, roles, outcomes and timing, and omit release IDs and task content. Use non-sensitive role names. Logging is best effort and a failed write never changes a grant. A new daily file triggers cleanup of files older than 14 calendar days. Writes stop at about 2 MiB per day. The Node API does not write logs.

## If a turn gets stuck

**Tickets can time out. Locks never expire.** A CLI request normally exits before the caller uses the desktop. The holder might still be working even if that process is gone.

Run `node desktop-turn.cjs doctor` and `node desktop-turn.cjs queue`. Both are read-only. Check the directory, owner and timestamp. Only the original holder should release with the matching ID once the action has stopped. If that ID is lost or the result is unclear, pause foreground work and ask the operator to investigate. Never delete the lock, switch directories to bypass it or infer abandonment from its age.

<details>
<summary>Error codes and recovery</summary>

| Code | What to do |
| --- | --- |
| `LOCK_BUSY`, `QUEUE_BUSY` | Yield. Use a queue command when the action can wait. |
| `WAIT_TIMEOUT`, `WAIT_CANCELLED` | No grant. Check whether the task is still needed before starting another request. |
| `ALREADY_HELD` | Check your current turn and avoid nested requests. |
| `IDLE_UNKNOWN` | Leave the desktop alone and check platform and session support. |
| `LOCK_UNCONFIRMED` | A handoff may be in progress. Repeat the read-only check later. |
| `LOCK_CORRUPTED`, `QUEUE_INVALID` | Stop and leave the files in place for inspection. |
| `OWNER_MISMATCH`, `INVALID_HANDLE`, `LOCK_FREE` | Check the failed release against the original grant. |
| `INVALID_THREAD`, `INVALID_OWNER`, `USAGE` | Check the session ID, role and arguments. |
| `INVALID_ROOT`, `PERMISSION_DENIED`, `IO_ERROR` | Check the path, access permissions and local disk. |

A `queueWarning` indicates a ticket cleanup problem. A grant can still be valid. Stop foreground work, release any confirmed grant, then inspect the queue. In `doctor`, `recordValid` is true for a valid record, false for structural damage and null when free or uncertain. A future timestamp sets `clockSkew` to true.

</details>

<details>
<summary>Storage, ticket order and CLI output</summary>

Set `DESKTOP_TURN_DIR` to an absolute path on a trusted local disk to override the default. Avoid synced folders, network shares and automatic cleanup.

| System | Default directory |
| --- | --- |
| Windows | `%LOCALAPPDATA%\desktop-turn` |
| macOS | `~/Library/Application Support/desktop-turn` |
| Linux | `~/.local/state/desktop-turn` |

- `desktop-queue/` holds numbered tickets. Simultaneous callers can choose the same number. A random token breaks ties consistently. Expired tickets are ignored and pruned on later requests.
- `desktop-in-use/<role>--<id>.json` stores the acquisition time. Local processes with access to filenames or command lines can see IDs. Use trusted callers.
- Roles contain 1–48 lowercase ASCII letters or digits, starting with a letter. Single hyphens may separate groups. Codex roles derive from `CODEX_THREAD_ID`.
- `--help --pretty` prints a human-readable list. Other commands print one JSON line. Exit code `0` means success, including a successful status check that reports busy. Refusals and errors exit with `2`.
- `history [count]` accepts 1–100 events, default 10. `stats [days]` accepts 1–14 days, default 14.

</details>

## Examples and tests

[Node.js](examples/automation.cjs) and [PowerShell](examples/powershell.ps1) examples demonstrate `wait` and cleanup in temporary directories. Try `node examples/automation.cjs --fail` or `.\examples\powershell.ps1 -SimulateError` to exercise the failure path. Supply your own user check for real actions and await any child process before releasing.

Run `npm test` to check the lock, queue, simulated input and logs. The [stress test](test-stress.cjs) uses eight processes and an independent overlap check across 800 attempts.

[MIT](LICENSE) © 2026 Jasmine210220. The standalone file includes the license.
