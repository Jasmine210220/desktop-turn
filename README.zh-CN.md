# desktop-turn

[English](README.md) · [更新日志](CHANGELOG.md)

同时开几个 Codex 窗口做桌面自动化时，偶尔会遇到这种情况。一个窗口刚在编辑器里点了搜索框，另一个窗口就打开了系统的文件选择框。键盘焦点跟着切了过去，原本要搜的文件名就打进了文件选择框。

给每个助手分配独立的浏览器标签页，可以让它们各自处理网页。但只要用到系统弹窗、鼠标或键盘，几个助手就得共用同一个前台桌面。

`desktop-turn` 是一个用 Node.js 写的命令行工具。它给同一台电脑上的自动化脚本和 AI 助手提供一把共享锁。谁拿到锁，谁就可以完成这一小段桌面操作。其他窗口仍然可以读文件、跑测试或处理自己的后台标签页。

![没加锁时，A 把文件名输进了 B 的弹窗。加锁后，B 等 A 完成搜索并释放锁，再次申请成功后才打开弹窗。](assets/desktop-turn-demo.gif)

## 锁应该加在哪里

以搜索文件为例，在点击搜索框之前申请锁，输入文件名、按下回车后再释放。如果点完就释放，另一个窗口仍然有机会在输入前抢走焦点。等待搜索结果时，通常就可以把桌面让出来了。

所有参与者都要遵守这个约定。`desktop-turn` 不监听键盘鼠标，也无法阻止用户或其他程序操作桌面。用户接手时，脚本应立即停下并释放自己持有的锁。

## 运行示例

需要 Node.js 20 或更高版本。下载项目后，在项目目录执行下面的命令，无需安装依赖。

```sh
node examples/demo.cjs
```

示例在临时目录里模拟两个窗口，不会操作桌面，也不会占用你正在使用的锁。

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

A 和 B 查到的状态都是 `free`，为什么 B 第一次申请会失败？

`status` 只读取查询那一刻的状态。执行 `take` 时，两个窗口都会尝试在同一位置创建名为 `desktop-in-use` 的目录。A 先创建成功，写入占用记录，拿到本次申请的 `id`。轮到 B 时目录已经存在，申请就会失败。B 不会自动排队，等 A 释放后还需要重新申请。

## 接入自己的项目

运行时只需要 [desktop-turn.cjs](desktop-turn.cjs) 这一个文件。把它放在各个窗口都能访问的位置，在每个窗口使用的终端里分别运行一次诊断。

```sh
node desktop-turn.cjs doctor
```

如果脚本不在当前目录，换成脚本的绝对路径。对照输出中的 `directory`，确认各窗口访问的是同一个本地目录。**脚本可以放在不同位置，锁目录必须共用。** 如果两个窗口各用一个锁目录，它们就可能同时申请成功。

### 给 Codex 或其他 AI 助手使用

把 [Agent 协作指令](examples/agents.md) 里的中文段落放进每个会话的常用指令，替换其中的脚本路径。只把文件放进项目，助手不会自动调用它。

每个会话需要一个稳定的代号（`role`）。可以直接取名，如 `editor` 和 `uploader`。Codex 会话也可以运行 `node desktop-turn.cjs role`，用 `CODEX_THREAD_ID` 生成代号。其他环境可以运行一次 `node desktop-turn.cjs new-role`，保存返回的代号供这个会话后续使用。

### 在脚本里申请和释放

下面是一次完整的命令行交互。为方便阅读，示例把实际返回的 UUID 缩写成了 `<id>`。

```console
$ node desktop-turn.cjs status
{"state":"free"}

$ node desktop-turn.cjs take editor
{"state":"acquired","owner":"editor","id":"<id>","acquired":true}

$ node desktop-turn.cjs release editor <id>
{"state":"released","released":true}
```

实际的桌面操作放在 `take` 成功之后、`release` 之前。申请时检查退出码为 `0`、`acquired` 为 `true`、`owner` 是自己的代号，并保存返回的完整 `id`。即使上一步查到空闲，申请仍可能失败。此时不要操作前台。

`role` 标识哪个会话在操作，`id` 标识这个会话的哪一次申请。例如，`editor` 连续用了两次桌面，第一次延迟到达的释放命令无法解开第二次的锁。

建议把释放放进 `finally`，并检查返回值中的 `released` 是否为 `true`。仓库里有两份可以直接运行的示例，都使用临时目录。

| 示例 | 运行方式 | 模拟操作出错 |
| --- | --- | --- |
| [Node.js](examples/automation.cjs) | `node examples/automation.cjs` | 加 `--fail` |
| [PowerShell](examples/powershell.ps1) | `.\examples\powershell.ps1` | 加 `-SimulateError` |

接入时，Node.js 可以将 `marker(dataDir())` 传给示例里的 `withTurn`。PowerShell 可以复用 `Invoke-DesktopTurn` 函数和脚本路径定义，去掉示例末尾创建临时目录的部分。若桌面操作由子进程执行，要等它结束再释放。

## 技术细节

### 锁目录与记录格式

默认目录按系统账户划分，首次申请时创建。可通过环境变量 `DESKTOP_TURN_DIR` 指定其他本地绝对路径。建议使用本地磁盘，避开网络共享、同步盘和会被定期清空的目录。

| 系统 | 默认目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\desktop-turn` |
| macOS | `~/Library/Application Support/desktop-turn` |
| Linux | `~/.local/state/desktop-turn` |

占用期间，目录里会多出一个文件，路径为 `desktop-in-use/<role>--<id>.json`。文件内容只有开始时间 `since`。释放时，程序核对代号和本次凭据，删除对应文件，再移除空目录。整个过程无需常驻服务。

v0.1.0 和 v0.1.1 的默认目录及记录格式相同。如果从早期把锁放在脚本旁边的版本迁移，先暂停所有窗口，确认原持有者已释放，再一起切换。

手动指定的代号长度为 1 到 48 个字符，以小写英文字母开头，可以包含数字和单个连字符，末尾不能是连字符。`status` 和 `doctor` 不会返回 `id`，但能读取文件名或命令行的本机程序可能看见它。请只在互相信任的程序之间使用。

### 命令输出

`node desktop-turn.cjs --help --pretty` 显示命令说明。去掉 `--pretty` 可获取 JSON 格式的命令列表。`--version` 返回版本号。

除易读帮助外，各命令向标准输出写一行 JSON。退出码 `0` 表示命令执行成功，`2` 表示请求被拒或发生错误。例如，`status` 查到 `busy` 时可以正常退出，而此时执行 `take` 会返回 `acquired: false`，退出码为 `2`。

### 锁一直处于占用状态怎么办

`take` 命令返回后，调用它的脚本才开始操作桌面。因此，`take` 进程退出不会释放锁。如果脚本崩溃或电脑断电，锁可能保留下来。**锁没有自动过期时间。**

先暂停前台操作，运行 `node desktop-turn.cjs doctor`。查看 `directory`、`owner` 和 `since`。`ageSeconds` 表示从记录写入到现在经过的秒数，不能据此判断持有者是否已经退出。

`doctor` 只读，不会尝试修复记录。`recordValid` 为 `true` 表示记录有效，`false` 表示结构异常，空闲或无法确认时为 `null`。如果记录时间晚于本机时间，`clockSkew` 为 `true`，`ageSeconds` 为 `null`。

| 命令返回的错误码 | 含义与处理 |
| --- | --- |
| `LOCK_BUSY` | 已有人占用。可以先做别的事，需要桌面时再申请。 |
| `LOCK_UNCONFIRMED` | 记录可能正在写入或移除。稍后再做一次只读检查。 |
| `LOCK_CORRUPTED` | 目录结构或记录异常。暂停相关操作，保留现场供用户检查。 |
| `OWNER_MISMATCH`、`INVALID_HANDLE`、`LOCK_FREE` | 本次释放未成功。核对代号、本次凭据和当前状态。 |
| `INVALID_THREAD`、`INVALID_OWNER`、`USAGE` | 检查会话 ID、代号格式和命令参数。 |
| `INVALID_ROOT`、`PERMISSION_DENIED`、`IO_ERROR` | 检查目录配置、访问权限和磁盘状态。 |

如果原持有者仍保留本次 `id`，确认操作结束后可按正常流程释放。凭据丢失或释放结果不明时，应让所有相关窗口停止前台操作，交由用户核实。工具没有强制解锁命令，助手不应自行删锁或换目录绕过占用。

## 测试

```sh
node --test test-desktop-turn.cjs
node test-stress.cjs
```

也可以用 `npm test` 一次运行两组测试。[压力测试](test-stress.cjs) 启动 8 个进程，每个进程申请 100 次，另用一个独占文件检测受保护的操作是否重叠。各进程成功次数会随调度变化，工具不保证按申请顺序分配。

## 许可证

本项目采用 [MIT 许可证](LICENSE)，版权归 Jasmine210220 所有（2026）。单独分发 `desktop-turn.cjs` 时，请保留文件开头的完整许可声明。
