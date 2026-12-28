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

### 跑一次五窗口演示

准备好 Node.js 20 或更高版本，运行下面三行就行，无需安装依赖。

```sh
git clone https://github.com/Jasmine210220/desktop-turn.git
cd desktop-turn
node examples/five-agents.cjs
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
