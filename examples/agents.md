# Agent setup · Agent 接入

[中文说明](../README.zh-CN.md) · [English guide](../README.md)

## 接入前检查

1. 在每个参与窗口实际运行命令的环境里执行 `node "<SCRIPT>" doctor`，把 `<SCRIPT>` 换成本机脚本的绝对路径。核对版本、`directory` 和 `configSource`。路径不一致时暂停接入，尤其留意不同终端、容器、远程环境和自定义变量。
2. 全部窗口必须访问同一个本地文件系统和同一个目录。用 `node examples/demo.cjs` 检查工具能否运行。演示只在临时目录中运行，不能证明实际窗口已经接通。
3. 将下面一段放进每个参与会话的长期指令或对应项目的 Agent 规则文件，替换路径。每个会话单独取得代号。不要把某次申请的 `id` 写进指令。

### 可复制的中文指令

```text
所有命令均以 node "<SCRIPT>" 开头。只做本会话已获授权的事情，用户始终优先。
- 初始化时用 doctor 核对共享目录。目录、环境或版本发生变化时重新核对，无法确认就暂停前台操作。
- 每个会话只用自己的稳定代号。Codex 可执行 role，从结果取 role 字段。其他工具可用分配好的代号，或首次执行 new-role 并仅保存代号。已保存的随机代号继续沿用。
- 后台计算、定向操作自己的后台标签和等待时不持锁。不要编辑别人正在操作的标签、订单或草稿。
- 即将执行短时前台操作时先确认用户空闲，再执行 status。仅当退出码为 0 且 state 为 free 时执行 take <role> 一次。
- 退出码为 0、acquired 为 true、owner 与自己一致且有本次 id 才算拿到锁。临时保管 id，立即进入确保释放的流程。再次确认用户空闲后才操作。
- 在清理步骤中，无论成功、失败、取消、等待、用户接管还是拿到锁后决定不操作，都先停止前台操作，再执行 release <role> <id>。核实退出码为 0 且 released 为 true 后丢弃 id。
- 申请被拒就让出，做后台工作，不循环抢锁。凭据丢失、结果不明或释放失败时停止前台操作，运行 doctor 并告知用户。不要删除占用目录、替人释放、换目录绕开占用或按时间接管。
```

## Before connecting

1. Replace `<SCRIPT>` with the absolute script path. Run `node "<SCRIPT>" doctor` in every participating agent's actual shell. Compare the version, `directory` and `configSource`. Resolve discrepancies before using the desktop.
2. Check that every caller sees the same local filesystem. Identical paths in containers or remote sessions can refer to different disks. The isolated demo only checks the tool itself.
3. Add this block to each participating session's standing instructions or project agent rules. Replace the path. Give each session a distinct role. Never paste a turn ID into instructions.

### Copyable English instructions

```text
Prefix every command with node "<SCRIPT>". Stay within this session's permissions. The user always has priority.
- Check the shared directory with doctor on setup and after environment, path or version changes. Pause foreground work if uncertain.
- Keep a stable, unique role per session. Codex can use the role field from the role command. Otherwise use an assigned role or run new-role once and save just the role. Keep an existing random role.
- Leave background work, your own background tabs and waiting outside the lock. Respect ownership of tabs, orders and drafts.
- Before a short foreground action, verify the user is idle. Run status. Only on exit 0 and state free, run take <role> once.
- Require exit 0, acquired true, your own owner and a fresh id. Keep the id transient. Establish cleanup immediately, then recheck user priority before acting.
- In cleanup, stop foreground work and run release <role> <id> on success, failure, cancellation, waiting, user takeover or deciding to skip the action. Confirm exit 0 and released true before discarding the id.
- If refused, yield and do background work without retry loops. If the handle is lost, a result is ambiguous or release fails, stop foreground work, run doctor and inform the user. Never delete the lock, release for someone else, switch directories to bypass contention or assume expiry.
```
