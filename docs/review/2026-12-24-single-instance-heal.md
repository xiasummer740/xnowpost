# 复审：单实例自愈改动（1.13.167–169）

- 日期：2026-12-24
- 范围：`src/single-instance.js`（新增）、`electron/main.js`（12413–12580 单实例段）、`tests/unit/single-instance.test.js`
- 复审方式：**DOWNGRADED —— 主线自审**。原定 `summer2/deepseek/deepseek-v4-pro-0813`（及 `qiniu-plan` 同模型）复审，连续 5 次子代理返回 `RATE_LIMIT 429`，不可用；未换弱模型充数，由主线（作者本人）逐条自查 + 现场实测取证。独立性不足是已知缺口。

## 判定

**VERDICT: PASS**，`P0=0 P1=0 P2=2`。

## 事实与证据（现场实测，非推断）

1. tasklist 的 `SessionName` 列**未被中文系统本地化**：中文 Windows 上仍是 `"Services"` / `"Console"`（`qwinsta` 同机输出的是中文「服务/控制台」，tasklist CSV 却是英文）。→ `selfSession==='Console'` / `'Services'` 判定有效。
2. 应用日志出现 `（本进程 pid=10792 session=Console）`，该 session 值取自 tasklist 行 → 解析链路端到端有效。
3. **GBK 输出 + `encoding:'utf8'`**：中文报错乱码，但 `name`/`pid`/`session` 三列全 ASCII，未错列；无匹配提示行不以 `"` 开头，被 `parseTasklistCsv` 跳过（现场空 tasklist 场景实测无异常）。
4. **`app.relaunch({args})` 参数确实到达新进程**：接管后重启的进程写出「已接管过一次，仍被…持锁」→ 说明它读到了 `--si-takeover`（`takeoverTried=true` 分支）。打包形态实测。
5. **`takeover` 只清服务会话实例**：连杀失败后 `remaining` 里从未出现 Console 会话 pid；`hiddenHolders` 三道过滤（名字 / 非自身 / `session==='Services'`）有效，不会误杀可见实例。
6. **防重启风暴有效**：kill 全数被拒（`taskkill=128/1 拒绝访问`、`process.kill EPERM`）→ 提权超时 → 复检仍残留 → `giveup` 落日志退出，无循环。
7. **`leave` 有效**（复发根因已堵）：服务会话拉起新版 → 写「窗口桌面看不见…让出锁退出」→ 进程清零，不再留持锁幽灵。

## 带宽确认（原复审问题清单的答复）

| 问题 | 结论 |
|---|---|
| A 普通权限杀不动高完整性残留，提权是否唯一解 | Windows 语义成立（`拒绝访问`/`EPERM` 实测双证）。同级/更高完整性进程无法被普通令牌终止；免 UAC 的路子只有「让幽灵自己退」（已由 `leave` 实现，只管新版）或改锁命名空间（会带来双实例双 scheduler 的风险，否决）。提权是唯一解，且必须配 `--autostart` 闸门。 |
| B relaunch 参数 | 已实测到达（证据 4）。dev 形态下 `slice(1)` 含 `.`，Electron 视为 app 入口，不影响。 |
| C SessionName 本地化 | 不本地化（证据 1）。 |
| D GBK 解析 | name/session/pid 无损（证据 3）。 |
| E 提权超时留悬挂 UAC | 实测会发生（截图 `.tmp/vmB-heal.png`）；已加「`--autostart` 一律不弹」闸门。手动双击隐含有人在桌面，可接受。 |
| F `/T` 连带杀 scheduler node | 只发生在「清掉不可见幽灵」场景，被杀的是幽灵自己的调度器；可见实例从不被清。可接受。 |
| G `leave` 破坏 headless 用法 | 本应用无「无人值守 headless 常驻」的部署形态（`RULES.md` 无此用法；session 0 实例本就不可见、且正是事故源）。可接受。 |
| H 单测只覆盖纯函数 | **P2**，见下。 |

## P2（未修，登记）

1. **`P2-1` | `tests/unit/single-instance.test.js` | main.js 接线（spawnSync 参数、提权命令拼接、relaunch 参数）无自动化覆盖**，只有现场实测；参数拼错不会被 `npm test` 拦住。改法：抽 `buildEscalationCommand(pids)` / `buildRelaunchArgs(argv)` 为纯函数并补断言。
2. **`P2-2` | `electron/main.js` 接管段的提权调用 | 手动双击后若人立刻走开，悬挂的 UAC 框会挡住桌面**（实测 30s 超时后仍在）。改法：超时后不要只落日志，改为在下次启动时提示「上次清理没完成」；或把提权挪到一个明确的「修复」入口。

## 复跑块

```
node --test tests\unit\single-instance.test.js
→ tests 17 / pass 17 / fail 0

npm test
→ tests 2064 / suites 105 / pass 2064 / fail 0
```
