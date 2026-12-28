<p align="center">
  <img src="assets/logo.png" width="112" height="112" alt="">
</p>
<h1 align="center">desktop-turn</h1>
<p align="center"><strong>多个窗口同时干活，需要用鼠标键盘时再排队。</strong></p>
<p align="center">
  <a href="README.md">English</a> ·
  <a href="desktop-turn.cjs">单文件脚本</a> ·
  <a href="examples/agents.md#中文">接入指令</a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="LICENSE">MIT</a>
</p>

我同时开了几个 Codex 窗口。一个窗口刚点进编辑器的搜索框，另一个就弹出了文件选择框。第一个窗口接着敲下的 `report.csv`，全进了第二个窗口的文件名输入框。

给每个窗口分配自己的浏览器标签，能解决大部分网页操作互相干扰的问题。可一旦碰到系统弹窗或模拟键盘输入，大家用的还是同一个桌面。

**desktop-turn** 是一个很小的 Node.js 命令行工具。它让几个窗口共用一把锁。第一个窗口从点击搜索框到按下回车，一直持有这把锁。它一释放，下一个窗口就能接着用。读文件、跑测试、操作各自的后台标签都可以照常进行。

![用户打字时五个窗口排队，没有窗口持锁。用户停手后，A 到 E 依次取得并释放桌面，全程没有重叠。](assets/five-agents.gif)

### 试试五窗排队和文件交接

[下载项目压缩包](https://github.com/Jasmine210220/desktop-turn/releases/download/v0.3.0/desktop-turn-v0.3.0.zip)，解压后在项目目录运行下面两行。需要 Node.js 20 或更高版本，无需安装依赖。第二个演示展示文件选择框关闭后的交接。

```sh
node examples/five-agents.cjs
node examples/upload.cjs
```

[演示程序](examples/five-agents.cjs)在临时目录里同时发起五次请求。取号、排队、拿锁和释放都走真实代码，用户输入由程序模拟。它不会发送按键，也不会碰你正在使用的锁。上面的动图把等待时间缩短了，方便看清交接过程。

<details>
<summary>两个窗口都看到 <code>free</code>，为什么还会打架？</summary>

![没加锁时，A 把文字敲进了 B 的弹窗。加锁后，B 等 A 搜索完再操作。](assets/desktop-turn-demo.gif)

运行 `node examples/demo.cjs` 可以复现这个过程。两个窗口都查到 `free`，只能说明查询那一刻桌面空着。等它们分别执行 `take`，谁先创建出同一个 `desktop-in-use` 目录，谁就拿到本次凭据。另一个窗口会收到 `LOCK_BUSY`。查状态不会预留位置。

</details>

## 接到自己的窗口里

1. 把 [desktop-turn.cjs](desktop-turn.cjs) 放到各窗口能访问的位置。日常使用只需要这一个文件。
2. 在每个窗口实际运行命令的环境里执行 `node desktop-turn.cjs doctor`，核对版本和 `directory`。脚本可以各放一份，但锁目录必须指向同一个本地目录。
3. 每个会话固定用一个不同的代号。Codex 里运行 `node desktop-turn.cjs role` 就能取得。其他环境可以自己起名，比如 `editor`，也可以运行一次 `node desktop-turn.cjs new-role` 并保存返回的代号。
4. 把[这段接入指令](examples/agents.md#中文)写进各窗口会读取的常驻规则，换成自己的脚本路径。已经打开的会话要确认读到了新规则。仅仅下载脚本，窗口还不知道什么时候该调用它。

**从 0.1.1 升级**可以沿用原来的代号和锁目录。先让当前窗口用完并释放，再一起更新脚本和指令。旧版能识别锁，但看不到排队的窗口。新版默认在本机记录命令行使用情况，如需关闭，设置环境变量 `DESKTOP_TURN_LOG=0`。

## 什么时候申请前台

| 接在 `node desktop-turn.cjs` 后面的命令 | 行为 | 系统 |
| --- | --- | --- |
| `foreground editor` | 直接申请。轮到自己且锁空闲时，确认用户已连续 10 秒没有输入。默认最多等 300 秒。 | Windows 交互式桌面 |
| `wait editor` | 排队等锁，调用方自行检查用户是否空闲。默认最多等 60 秒。 | Windows、macOS、Linux |
| `take editor` | 只试一次。看到有窗口持锁或正在排队就立即返回。 | Windows、macOS、Linux |

在 Windows 上，已经获准的操作一旦需要前台，就直接执行 `foreground`。如果用户刚发完消息，队首会**保留位置，先不拿锁**。命令还在运行时，继续跟进同一个进程即可。`foreground` 和 `wait` 都可以在代号后面加上 1 到 300 之间的整数来指定等待秒数。

```console
$ node desktop-turn.cjs foreground editor
{"state":"acquired","owner":"editor","id":"<id>","acquired":true}

$ node desktop-turn.cjs idle
{"idle":true,"thresholdSeconds":10}

$ node desktop-turn.cjs release editor <id>
{"state":"released","released":true}
```

上面用 `<id>` 代替了实际返回的 UUID。代号代表窗口，`id` 只代表这一次占用。即使同一个窗口又拿了一次锁，上一次迟到的释放命令也解不开它。

- **拿锁**要同时满足四个条件。退出码是 `0`，`acquired` 是 `true`，`owner` 是自己，并且收到了本次 `id`。临时保管它，马上安排好清理步骤。
- **操作**前再确认用户空闲、焦点正确、任务仍在授权范围内。此时完成点击、输入、回车等连续操作。用户一接手就停下。等下载、等回复、跑长任务之前先释放。
- **释放**放在 `finally` 里。操作失败、取消或者决定不操作也要执行。核实退出码为 `0` 且 `released` 为 `true`。

Windows 通过 PowerShell 调用 `GetLastInputInfo`，只检查距上次输入过了多久，不读取按键内容、指针位置或窗口标题。无法检测时，`foreground` 和 `idle` 会返回 `IDLE_UNKNOWN`。macOS 和 Linux 可以配合自己的用户活动检测使用 `wait`。

**这是一把靠参与者自愿遵守的锁。** 它不会拦截人的操作，也管不住没接入的程序。拿到锁不会增加业务权限，平台审批、登录验证仍然照常进行。

## 文件选完了，什么时候交还桌面？

比如选完 `report.csv`，文件框关了，网页却还没显示文件名。这时应用可能还在校验路径，也可能会再弹一个确认框。判断是否可以正常交接，要看应用是否接收了**这一次选择**，以及前台是否还需要输入。

在项目目录中运行 `node examples/upload.cjs`。[演示](examples/upload.cjs)用临时锁和模拟窗口走完选文件、应用接收、后台传输、再次申请处理新弹窗的过程。不会上传文件，也不会读取真实前台。

1. **每次输入前**，先从可信的自动化工具取得预期窗口的进程号和窗口句柄。在已持锁的 Windows 会话运行 `guard <代号> <本次id> <PID> <HWND>`，命令前加 `node desktop-turn.cjs`。两个编号都用十进制。仅在退出码为 0 且 `ok: true` 时继续。再确认具体标签、控件和授权。不能把碰巧处于前台的窗口当作预期目标。
2. **选完文件后**，核对原应用显示的文件与本次选择一致、已经接手处理且不再需要前台输入。可用 `guard <代号> <本次id> <应用PID> <应用HWND> 250` 短暂复查焦点，然后再次核对应用状态。最后一个参数是稳定毫秒数，范围 0–2000。脚本无法仅凭焦点判断文件是否已被接收。
3. **交还桌面**时按原流程在 `finally` 里立即释放，后台传输继续。检测失败、用户活动、取消、超时、意外弹窗都要停止操作并释放，不能把它们算作上传成功。之后如需处理授权范围内的新弹窗，用新的一次申请和对应的目标重新检查。不要猜测上次结果或自动重发文件。

<details>
<summary>Node.js 接入和心跳诊断</summary>

文件框还在关闭时，给 `settle` 传入 `fromWindow`，值为点击前已核验的那个弹窗目标。只在初始 `pending` 期间容许它短暂存在，最多 500 毫秒。焦点一回到原应用，这个例外就结束。未知窗口、弹窗重现或用户输入会中止检查。这个选项不会允许任何点击。

有些自动化驱动的模拟点击也会刷新 Windows 最近输入时间。此时内置探针会保守地返回 `USER_ACTIVE`。应当先停止并释放，不能持锁等满 10 秒。若自动化工具能可靠区分用户操作与自身输入，可提供专用的 `probe`。不要直接把 `idle` 写死为真。

- `await lock.guard(role, id, target, options)` 检查本次锁、用户空闲和目标。示例目标为 `{ pid: 123, hwnd: '456' }`，句柄使用字符串避免精度丢失。Windows 默认用一个短时 PowerShell 进程采样。其他系统需要提供只读的 `probe(signal)`，返回 `{ pid, hwnd, idle }`。系统或驱动生成的输入也可能触发空闲保护。采样只代表检查时的情况。
- `await lock.settle(role, id, target, { readState, probe })` 用来检查选完文件后原应用的状态。Windows 可省略 `probe`。由接入方实现只读的 `readState(signal)`，返回 `pending`、`accepted`、`cancelled` 或 `modal`。只有 `accepted` 持续稳定才返回 `ok: true`。回到 `pending` 会重新计时。两种回调都要响应取消，回调中不要点击、发送或重试上传。
- 默认每 75 毫秒复查，`settle` 要求稳定 250 毫秒，`guard` 默认单次检查。可设置 `pollMs`（10–500）、`stableMs`（`settle` 为 1–2000）、`timeoutMs`（1–10000，默认 5000）和 `signal`。异步超时会放弃结果，无法强制终止阻塞中的同步代码。两个接口都不申请、不释放，调用者必须保证清理。
- `heartbeat <代号> <本次id>` 或 `lock.heartbeat(role, id)` 可选。它只更新时间戳。持锁时 `doctor` 显示 `lastSignalAt` 和 `signalAgeSeconds`，以锁记录创建或最近一次心跳为准。没有常驻计时器。心跳很旧不能证明进程已退出，锁不会自动失效。

</details>

## 看看谁在等谁

```sh
node desktop-turn.cjs status
node desktop-turn.cjs queue
node desktop-turn.cjs history 10
node desktop-turn.cjs stats 7
```

前两行分别看当前持有者和排队顺序。锁空着，队列里却有人，可能是队首还在等用户停手。后两行分别看最近 10 条已结束的申请或释放记录，以及最近 7 个自然日各窗口的统计。

| 字段 | 含义 |
| --- | --- |
| `waitCalls` | 调用了多少次 `wait` 或 `foreground`，包括立即拿到的情况 |
| `queued` | 其中有多少次确实碰到其他窗口持锁或排在前面 |
| `idleWaits` | 因为用户最近有输入，推迟拿锁的次数 |
| `releaseErrors` | 释放失败的次数 |

一次请求可能既等过别的窗口，也等过用户。命令行日志只保存在数据目录的 `usage/` 下，包含时间、代号、结果和耗时，不记录释放凭据或任务内容。代号里请勿放敏感信息。新建当天日志时清理 14 个自然日以前的旧日志，每天写到约 2 MiB 就停止追加。日志可能缺失，写入失败不会改变拿锁或释放结果。直接调用 Node API 不写日志。

## 如果一直轮不到自己

**排队的票可以超时，已经拿到的锁永不过期。** 申请命令正常退出后，窗口才开始实际操作。只看进程是否还在、锁挂了多久，都判断不了对方是否用完。

先运行只读的 `node desktop-turn.cjs doctor` 和 `node desktop-turn.cjs queue`，核对目录、持有者和时间。只有原持有者在停止操作后，才能用对应的 `id` 释放。凭据丢了或释放结果不明时，暂停相关前台操作，请使用者核查。不要删锁、换目录绕过或按时长接管。

<details>
<summary>常见错误怎么处理</summary>

| 错误码 | 处理方式 |
| --- | --- |
| `LOCK_BUSY`、`QUEUE_BUSY` | 先让出。如果任务可以等，使用排队命令。 |
| `WAIT_TIMEOUT`、`WAIT_CANCELLED` | 没拿到锁。确认任务仍然有效再决定是否重新申请。 |
| `ALREADY_HELD` | 检查本窗口是否还持有上一把锁，避免重复申请。 |
| `IDLE_UNKNOWN` | 停止前台操作，核对系统与会话是否支持空闲检测。 |
| `LOCK_UNCONFIRMED` | 可能正在交接，稍后再做只读检查。 |
| `LOCK_CORRUPTED`、`QUEUE_INVALID` | 保留现场，暂停操作并检查目录。 |
| `OWNER_MISMATCH`、`INVALID_HANDLE`、`LOCK_FREE` | 释放未成功，核对原申请结果。 |
| `INVALID_THREAD`、`INVALID_OWNER`、`USAGE` | 检查会话标识、代号和命令参数。 |
| `INVALID_ROOT`、`PERMISSION_DENIED`、`IO_ERROR` | 检查路径、权限和本机磁盘。 |

`queueWarning` 说明清理排队票时遇到问题，这时仍可能已经拿到锁。停止前台操作，先释放已确认拿到的锁，再检查队列。`doctor` 的 `recordValid` 为 `true` 表示记录有效，`false` 表示结构有误，`null` 表示空闲或无法确认。时间戳在未来时会显示 `clockSkew: true`。

</details>

<details>
<summary>存储位置、排队顺序和命令输出</summary>

可用环境变量 `DESKTOP_TURN_DIR` 指定本地绝对路径。避免使用同步目录、网络共享盘和会被自动清理的目录。

| 系统 | 默认目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\desktop-turn` |
| macOS | `~/Library/Application Support/desktop-turn` |
| Linux | `~/.local/state/desktop-turn` |

- `desktop-queue/` 以票号排序。几乎同时申请的窗口可能拿到相同票号，此时按随机标识统一决定先后。过期票不参与排序，后续申请会尝试清理。
- `desktop-in-use/<role>--<id>.json` 记录取得锁的时间。能查看文件名或命令行参数的本机进程可能看到凭据，请只在可信的参与者之间使用。
- 代号长 1 到 48 个字符，以小写英文字母开头，可含小写英文字母和数字，组间可用单个连字符。Codex 的代号由 `CODEX_THREAD_ID` 派生。
- `--help --pretty` 显示方便人读的帮助。其余命令输出一行 JSON。退出码 `0` 表示命令成功，`2` 表示拒绝或出错。成功查到 `busy` 也会返回 `0`。
- `history [count]` 可查 1 到 100 条，默认 10 条。`stats [days]` 可查 1 到 14 天，默认 14 天。

</details>

## 示例和测试

[Node.js 示例](examples/automation.cjs)和 [PowerShell 示例](examples/powershell.ps1)用临时目录演示 `wait` 和释放。运行 `node examples/automation.cjs --fail` 或 `.\examples\powershell.ps1 -SimulateError` 可以观察出错后如何释放。接到实际任务时，需要自行检查用户活动，并等负责前台操作的子进程结束再释放。

运行 `npm test` 检查互斥、排队、模拟输入和本地日志。[压力测试](test-stress.cjs)会启动 8 个进程，共尝试 800 次，另用独立文件检测是否有重叠操作。

[MIT](LICENSE) © 2026 Jasmine210220。单文件脚本内含完整许可证。
