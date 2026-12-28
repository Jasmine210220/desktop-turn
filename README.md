# desktop-turn

[简体中文](README.zh-CN.md) · [Changelog](CHANGELOG.md)

This project started with a focus problem that came up while running several Codex sessions on one computer.

One session clicks the search field in an editor. Before it can type the file name, another session opens a file picker. The keystrokes now go to the file picker.

Giving each agent its own browser tabs helps when the work stays in the browser. As soon as a task involves a native dialog or simulated keyboard input, the agents share the same foreground desktop.

`desktop-turn` is a small Node.js command-line tool that lets agents and automation scripts share a lock. One caller holds the lock for a short sequence of desktop actions. The others can keep reading files, running tests or working in their own background tabs.

![Without a lock, A types into B’s dialog. With desktop-turn, B retries after A finishes searching and releases the lock.](assets/desktop-turn-demo.gif)

## Where to put the lock

In the search example, acquire the lock before clicking the field and release it after pressing Enter. Releasing it right after the click leaves a gap where another program can take focus. The desktop can usually be released while the editor looks up the results.

Every participant has to follow this convention. The tool doesn't monitor or intercept keyboard and mouse input. If the user takes over, the caller should stop and release its lock immediately.

## Run the demo

You'll need Node.js 20 or later. From the project directory, run the following command. There are no packages to install.

```sh
node examples/demo.cjs
```

The demo simulates two agents in a temporary directory. It leaves the desktop and your configured lock alone.

```text
A status: free
B status: free
agent-a acquired
agent-b: LOCK_BUSY
agent-a released
agent-b acquired
agent-b can now proceed
agent-b released
```

Why did B's first attempt fail if both agents saw `free`?

`status` reports what it saw at the time of the check. When each agent calls `take`, it tries to create the same `desktop-in-use` directory. A creates it first, writes a record and gets an `id` for this acquisition. By the time B tries to create the directory, it already exists. B's request returns immediately. There is no queue, so B has to try again after A releases.

## Using desktop-turn

Only [desktop-turn.cjs](desktop-turn.cjs) is required at runtime. Put it somewhere the agents can access and run the following command in each agent's shell.

```sh
node desktop-turn.cjs doctor
```

Use the absolute path to the script when running it from another directory. Compare the `directory` field across agents. **Separate copies of the script work together as long as they share the same lock directory.** If agents use different directories, both can acquire a lock at the same time.

### With Codex or another agent

Copy the English block from [Agent instructions](examples/agents.md) into each agent's standing instructions and substitute the script path. The agent needs to know when to call the tool.

Choose a distinct, stable name (`role`) for each session, such as `editor` or `uploader`. In Codex, `node desktop-turn.cjs role` derives one from `CODEX_THREAD_ID`. In other environments, you can run `node desktop-turn.cjs new-role` once and save the generated role for that session.

### From a script

Here's a complete shell transcript. The UUID returned by `take` is abbreviated to `<id>` in both places.

```console
$ node desktop-turn.cjs status
{"state":"free"}

$ node desktop-turn.cjs take editor
{"state":"acquired","owner":"editor","id":"<id>","acquired":true}

$ node desktop-turn.cjs release editor <id>
{"state":"released","released":true}
```

Run the desktop action between a successful `take` and `release`. Check for exit code `0`, `acquired: true`, your own role in `owner` and a fresh `id`. Keep the full ID for release. If the request fails, leave the desktop alone even if the previous status check returned `free`.

The role identifies the session. The ID identifies a particular acquisition. If `editor` acquires the lock a second time, a delayed release from its first turn can't release the new one.

Put the release in a `finally` block and check for `released: true`. Both examples below use temporary directories, so you can also try the failure path.

| Example | Run | Simulate an error |
| --- | --- | --- |
| [Node.js](examples/automation.cjs) | `node examples/automation.cjs` | Append `--fail` |
| [PowerShell](examples/powershell.ps1) | `.\examples\powershell.ps1` | Append `-SimulateError` |

To use the shared directory in Node.js, pass `marker(dataDir())` to the example's `withTurn` function. In PowerShell, reuse the script path and `Invoke-DesktopTurn` function and omit the temporary directory setup at the bottom. If a child process performs the desktop action, wait for it to finish before releasing.

## Implementation notes

### Directory and record format

The first acquisition creates a per-user data directory. Set `DESKTOP_TURN_DIR` to an absolute local path to override the default. Avoid network shares, synced folders and directories subject to automatic cleanup.

| System | Default directory |
| --- | --- |
| Windows | `%LOCALAPPDATA%\desktop-turn` |
| macOS | `~/Library/Application Support/desktop-turn` |
| Linux | `~/.local/state/desktop-turn` |

While the lock is held, the data directory contains `desktop-in-use/<role>--<id>.json`. The only field in the file is the acquisition timestamp, `since`. On release, the tool checks both the role and the ID, removes the matching file, then removes the empty directory. No service runs between commands.

Versions 0.1.0 and 0.1.1 share the same defaults and record format. If you're migrating from an earlier version that stored its lock next to the script, pause all callers and confirm that the previous holder has released the lock before switching everyone over.

Manual roles are 1–48 characters long. Start with a lowercase ASCII letter and use lowercase ASCII letters or digits, with optional single hyphens between groups. Neither `status` nor `doctor` prints the ID, but a local process with access to filenames or command-line arguments may see it. Use the lock among trusted callers.

### Command output

Run `node desktop-turn.cjs --help --pretty` for a readable command list. Omit `--pretty` for JSON. Use `--version` to check the version.

Except for pretty help, each command prints one JSON line to stdout. Exit code `0` means the command succeeded. Exit code `2` means a request was refused or an error occurred. For example, `status` can return `busy` and exit successfully. A `take` attempt while the lock is still held returns `acquired: false` and exits with code `2`.

### If the lock stays busy

The calling script usually starts its desktop action after the `take` process exits. That explains why the lock survives that process. A crash or power loss can also leave a lock behind. **Locks never expire.**

Pause foreground work and run `node desktop-turn.cjs doctor`. Check `directory`, `owner` and `since`. The `ageSeconds` field tells you how old the record is. It can't tell you whether the holder has stopped.

`doctor` is read-only. The `recordValid` field is `true` for a valid record, `false` for a structural error and `null` if the lock is free or the record can't be verified. A future timestamp sets `clockSkew` to `true` and `ageSeconds` to `null`.

| Command error code | What to check |
| --- | --- |
| `LOCK_BUSY` | Another caller holds the lock. Continue background work and try later if needed. |
| `LOCK_UNCONFIRMED` | A write or release may be in progress. Repeat the read-only check later. |
| `LOCK_CORRUPTED` | The directory or record is malformed. Stop and leave it in place for inspection. |
| `OWNER_MISMATCH`, `INVALID_HANDLE`, `LOCK_FREE` | Release failed. Check the role, ID and current state. |
| `INVALID_THREAD`, `INVALID_OWNER`, `USAGE` | Check the session ID, role format and command arguments. |
| `INVALID_ROOT`, `PERMISSION_DENIED`, `IO_ERROR` | Check the path, access permissions and local disk. |

If the original holder still has the matching ID, it can release normally once its work has stopped. If the ID was lost or the release result is uncertain, pause all participants and ask the user to investigate. There is no force-unlock command. Agents should never remove the lock or switch directories to bypass it.

## Tests

```sh
node --test test-desktop-turn.cjs
node test-stress.cjs
```

You can also run both with `npm test`. The [stress test](test-stress.cjs) starts eight processes with 100 attempts each. A separate exclusive file detects overlapping actions. The number of acquisitions per process depends on scheduling. Requests aren't guaranteed to succeed in arrival order.

## License

[MIT](LICENSE) © 2026 Jasmine210220. The standalone script includes the full license text so it travels with the file.
