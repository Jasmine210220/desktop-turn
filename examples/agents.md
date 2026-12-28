# Agent setup · 窗口接入

[English](#english) · [中文](#中文) · [README](../README.md)

## English

Replace `<SCRIPT>` with the absolute path to [desktop-turn.cjs](../desktop-turn.cjs). Run `node "<SCRIPT>" doctor` from each participating environment and compare the version, `directory` and `configSource`. Containers can have identical paths on different disks. Use a trusted local directory on the same machine.

Copy this block into the standing instructions for each agent. Remove conflicting instructions that tell agents to check for a free lock before requesting a turn. Check that open sessions have read the new rules. The [demo](five-agents.cjs) only exercises an isolated directory.

```text
Run each command with node "<SCRIPT>". The user has priority. Stay within this task's authorization and respect pauses, platform approvals and login checks.

1. At setup or after a change, verify the shared directory with doctor. Keep one stable, unique role per session. Codex can use the role command. Otherwise use an assigned role or run new-role once and save the role. Never save a turn ID in notes.
2. Keep files, tests, background work and waiting outside the lock. For browser tasks, check ownership first. Reuse your own background tab or create a dedicated one if needed. Avoid stealing focus or editing the same draft as another session.
3. On interactive Windows, when an authorized step requires the foreground or the user requests it, run foreground <role> directly in any mode. Do not prefilter with status or idle, try take first, nest requests or seek approval again just because another agent is busy. Follow the same running process until it returns. The queue keeps your place during recent input.
4. Require exit 0, acquired true, your own owner and a fresh id. Keep the id only for this turn. Enter a try/finally immediately. Before each click or keystroke, verify the expected target, control and authorization. Use guard <role> <id> <pid> <hwnd> on Windows with the trusted target's decimal process ID and window handle. Require exit 0 and ok true. Never guess the expected target from the active window. If the adapter lacks these IDs, use an equivalent reliable target and user check or stop. On uncertainty, user input or unexpected focus changes, stop and release.
   When a picker closes, verify that the intended app accepted this selection and no further input is needed. Recheck the expected host window with guard <role> <id> <host-pid> <host-hwnd> 250 and confirm acceptance again. For scripted integrations use lock.settle with a live readState callback. Stop and release on cancellation, a new dialog or a failed check. Never hold through a background transfer. Handle a later modal in a fresh authorized turn without replaying the upload.
5. In finally, stop desktop work and run release <role> <id> even on failure, cancellation or deciding to skip. Verify exit 0 and released true. Release before waiting for replies, downloads or long work. When pausing or cancelling a pending request, follow it to completion and release any confirmed grant immediately.
6. On WAIT_TIMEOUT, check status and queue. Rejoin only if the task is still needed and handoffs look healthy. After brief user input, use the same foreground flow when appropriate. Respect explicit takeover or cancellation. If the probe fails, a result is uncertain, a queueWarning appears or an id is lost, stop, release any confirmed grant you can, check doctor and queue, and report the problem. Never delete or bypass a lock, release another agent's turn or assume a lock has expired.
```

**macOS and Linux** require an independent activity check. Before using the block, replace `foreground <role>` with `wait <role>` and specify how the caller checks for user activity before and during the action. Without a reliable check, leave the desktop alone. Each CLI call to `wait` can return a grant even when the user is active.

## 中文

把 `<SCRIPT>` 换成 [desktop-turn.cjs](../desktop-turn.cjs) 的绝对路径。每个参与窗口都在自己的执行环境里运行 `node "<SCRIPT>" doctor`，核对版本、`directory` 和 `configSource`。路径相同的容器也可能访问不同磁盘，确认大家能访问同一台电脑上的同一个可信目录。

将下面的指令写进各窗口的常驻规则。已有的“先查空闲再申请”之类的旧规则要一起更新。确认已打开的会话也读到了新规则。[演示](five-agents.cjs)只验证临时目录中的交接。

```text
每条命令前加 node "<SCRIPT>"。用户优先，只做本次任务已授权的事，尊重暂停、平台审批和登录验证。

1. 初次接入或环境变化时用 doctor 核对共享目录。每个会话固定用自己的唯一代号。Codex 可运行 role 取得。其他环境可用指定代号，或运行一次 new-role 并保存代号。不要把单次 id 写进记录。
2. 读写文件、跑测试、后台工作和等待都不占桌面。浏览器操作先核对归属，优先复用本会话的后台标签，确有需要才创建自己的专用标签。不要抢焦点或和别的窗口同时编辑同一份草稿。
3. 在 Windows 交互式桌面上，只要已授权的下一步需要前台，或用户明确指定前台，任何模式都直接执行 foreground <代号>。不要先用 status 或 idle 筛掉忙碌请求，不先 take，不重复取号，不因其他窗口忙就再次问用户。命令运行中就跟进同一进程到结束。用户刚有输入时，队列会保留位置。
4. 退出码为 0、acquired 为 true、owner 是自己且有本次 id 才算拿到锁。仅在本次占用期间临时保管 id，立即进入 try/finally。每次点击或输入前确认目标、控件和授权。在 Windows 用已核实的目标进程号和窗口句柄执行 guard <代号> <本次id> <PID> <HWND>，编号用十进制，要求退出码为 0 且 ok 为 true。不要根据当前活动页猜测目标。拿不到这两个标识时，须用同等可靠的方式确认目标和用户空闲，否则停下。遇到不确定、用户输入或意外焦点变化，立刻停止并释放。
   文件选择框关闭后，核对原应用已接收本次选择且无需前台输入。用 guard <代号> <本次id> <应用PID> <应用HWND> 250 复查原应用窗口稳定，再次确认应用状态。脚本可用 lock.settle 和只读的 readState 做短时确认。取消、出现新弹窗或检查失败都停止并释放。不要持锁等后台传输。之后如需处理新弹窗，确认授权并重新申请，勿重复上传。
5. 无论成功、失败、取消或决定不操作，都在 finally 中停止前台动作，执行 release <代号> <本次id>。核实退出码为 0 且 released 为 true。等回复、等下载或长任务前先释放。排队期间若任务暂停或取消，停止申请并跟进最终结果，若已经获锁就立即释放。
6. WAIT_TIMEOUT 后核对 status 和 queue。任务仍有需要且交接正常时，可以自动重新申请。因短暂输入让出时，仍有需要就恢复同样的 foreground 流程。用户明确接管或取消时先停下。空闲检测失败、结果不明、出现 queueWarning 或凭据丢失时，停止前台动作，先释放自己已确认且能释放的锁，再用 doctor 和 queue 只读检查并报告。不要删锁、换目录绕开、替别人释放或按时间接管。
```

**macOS 和 Linux** 需要自行检测用户活动。使用前把 `foreground <代号>` 改为 `wait <代号>`，并写清楚在操作前和操作期间如何检查用户活动。`wait` 可能在用户操作时拿到锁。无法可靠确认用户空闲时，不要操作桌面。
