# 调度配置体检 + 00:38 全 false 事故诊断

体检脚本：`scripts/check-schedule.mjs`（只读，不改任何配置）
诊断时间：2026-12-06 00:55（本机时钟）

## 一、实跑结果（XNOWPOST_DATA_DIR=E:\software\XNOWPost-data）

- 孤儿引用 **2** 处：`INS08`、`INS09`，来源都是任务 `#32`（06:20 数据采集+日报（Instagram））的 `collectAccounts`。
- 启用状态：**enabled 0 / 总数 9**。
- 平台不一致：**0** 处（58 处账号引用全部与任务 platform 相符）。
- 账号表实测：`config/user.json` 现为 **25 个账号**（01–14、16、17、18 tiktok ＋ INS01/02/04/05/06/07/11 instagram ＋ YT01 youtube）。`data/account-meta.json` 18 条（01–14、16、17、INS01、INS02）。

## 二、00:38:39 全 false 的根因

**结论：00:38:39 那次写盘并没有"把 9 个任务写成 false"；全 false 早在 22:50:2x 就已经发生，00:38:39 只是又一次把当时已全关的开关状态原样落盘。**

时间线（全部有日志/文件时间戳）：

| 时刻（本地） | 证据 | 事实 |
|---|---|---|
| 21:18:29 | `logs/app-2026-12-05.log:3175`「ready (2 tasks)」＋ `:3173-3174` 只列 #27/#33 | 当时 9 条里只有 2 条 enabled |
| 22:50:23 | `config\` 目录 mtime | 一次原子写落盘的痕迹（写盘会改目录 mtime） |
| 22:50:26 | `logs/app-2026-12-05.log:3181-3182`（= `scheduler-2026-12-05.log:2431-2432`）「🔄 检测到配置变化」→「9 个闹钟全部 enabled=false」 | **全 false 的起点** |
| 22:50:30 | `logs/app-2026-12-05.log:3183`「已最小化到系统托盘」 | 人在界面上操作 |
| 00:38:39 | `config\schedule.json` mtime（2149 字节） | 第二次写盘 |
| 00:38:41 | `logs/scheduler-2026-12-06.log`「🔄 检测到配置变化」→ 仍全 false | 第二次写盘没改变启用状态 |
| 00:54:52 | `data/schedule-status.json` since 被重置 | 调度器又启动了一次（此刻应用在跑） |

写盘路径只有一条（全仓 grep 过）：

1. `electron/main.js:2616-2628` `handle('schedule:save')` —— 把渲染进程传来的数组 `writeJsonAtomicSync` 原样写盘，`enabled` 不做任何二次加工，只在 `dedupeJobIds` 修重号时记一句日志（本次日志里没有这条，说明 id 本来就不重复）。
2. 助手工具走同一个 action（`electron/main.js:3776`、`:3816`），但 `data/assistant-undo/` 最后一笔事务是 2026-10-19，**排除助手**。
3. 渲染侧唯一调用点：`src/renderer/views/Schedule.vue:1223` `saveSchedules(finalJobs)`，即顶部「保存全部」（`:13`）。一次能把 9 条全写成 false 的只有「⋯ → 全部关闭」（`:21` → `toggleAll(false)` → `:1089-1090` 逐条 `j.enabled = false`）。

**scheduler.js 没有命中任何 fallback：**

- `src/scheduler.js:92-94` `DEFAULT_JOBS` = `{id:1, mode:'auto', label:'视频+图文'}`、`{id:2, mode:'video'}`，全部 `enabled:false`。
- `src/scheduler.js:1170-1176` **只有 `schedule.json` 不存在**才 `writeJsonAtomicSync(SCHEDULE_FILE, DEFAULT_JOBS)` 落盘。
- `src/scheduler.js:1177-1196` 读失败 / 非数组 → 沿用 `lastGoodJobs`，**明确不落盘**（注释 `:1154-1160` 记录了 2026-11-29 修掉的老 bug）。
- 反证：磁盘上 9 条是用户真实任务（id 27/33/34/35/36/37/11/31/32，label「养号」「批量生成+发布」），**不是** DEFAULT_JOBS 的 id 1/2。
- 无 `schedule.json.corrupt-*` 文件，也无 `schedule:list` 抛的「配置解析失败，已备份」日志（`electron/main.js:2606-2612`）→ 配置文件从未解析失败。

所以「配置读坏回落 DEFAULT_JOBS 并落盘」这条路径**存在但没触发**（触发条件是文件缺失，`:1170-1176`）。

未核实：22:50 与 00:38 到底是谁点的「保存全部 / 全部关闭」——应用不记录这类操作日志，磁盘上也没有 `schedule.json` 的对应备份（`config\` 下最新的 `.bak` 是 2026-11-21）。

## 三、给后续修复的落点（本次不改代码）

- `#32` 的 `collectAccounts` 里的 `INS08`、`INS09` 在 `user.json` 里没有任何账号（`account-meta.json` 也没有），到点会采空。
- 全 false 状态下 `reportAllDisabled`（`src/scheduler.js:1104-1133`）只写状态文件 + 每 30 分钟告警，不阻断；界面只在保存后提示一次（`Schedule.vue:1244`）。
