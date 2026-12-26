# 复审：改时解锁（问题①）+ 组状态跨日（问题②）修复

日期：2026-12-24 · 版本 1.13.166 · 复审模型：deepseek-v4-pro（qiniu-plan）· 作者模型：deepseek-v4.1-flash

## 目标
- 问题①：同组「改时间」再跑，进程重启后仍被「今天已经跑过」挡掉。
- 问题②：跨日旧回执把新一天的槽判 done → 一次性组被自动停用。

## 结论
**VERDICT: PASS（复审时 FAIL，P1 已修）**

- P0：0
- P1：1（非补零时间 `8:30` 老闹钟改时后重启不解锁）→ **已修**：`normalizeJobTime` 统一补零，落盘/读回/比对三处都归一化。
- P2：2（`_runDay` 挂共享 cron 闭包对象；`markGroupSlot` 与 `applyGroupOutcome` 日期键清理逻辑重复）→ **登记待定，本轮不修**。

## 逐条核查（复审原结论，已按 P1 修复后状态标注）
- A（问题①去重/解锁语义）：正确。deferred 不算跑过、老记录无 time 保守不解锁，方向都对；P1 修复后非补零时间也归一化，不误放不误拦。
- B（撤登记是否删全）：正确。补跑路径 `scheduler.js:2144`、账号忙 `:1653-1654`、等锁超时 `:1730-1731` 均 `FIRED_TODAY.delete` + `FIRED_TIMES.delete` 成对删。
- C（`_runDay` 钉日期）：当前安全但脆。同一 job 对象每天最多触发一次 + 串行队列，排队期间不会被别的触发覆盖（见 P2-1）。
- D（done/skipped 互斥 + added 才收尾）：正确。重复收尾不二次 disableGroupOnce；interrupted/deferred 不凑数。
- E（旧键清理 `d < runDay` 字符串比较）：正确。YYYY-MM-DD 补零字符串比较可靠，跨日写回昨天不会误删今天已存在的槽。
- F（`seedFiredToday` 读内容会不会漏老记录）：不漏。无 time 的老记录走 `jobIdFromRunFile` 文件名兜底，仍登记 fired。
- G（`buildRunRecord` 新增 time 字段）：无破坏。条件展开只写合法键，time 仅 `recordJobTime` 消费。

## P1 修复内容（增量）
- `src/run-dedupe.js`：新增 `normalizeJobTime`（`8:30` → `08:30`，非法返回 ''）；`recordJobTime`、`unlockRescheduled` 的 `now` 都用它。
- `src/scheduled-run.js`：`buildRunRecord` 写 time 用 `normalizeJobTime`（老闹钟单数字小时也落盘成补零格式）。
- `src/scheduler.js`：`runJobTracked` 入队登记 `FIRED_TIMES.set(key, normalizeJobTime(job.time))`。
- 测试：`run-dedupe-time.test.js` 增 1 条「非补零时间改时后重启能解锁、不改时不误解锁」。

## P2 登记（等老板定，不影响两个复现问题的验收）
- P2-1：`job._runDay` 挂在共享 cron 闭包对象上（`scheduler.js:1444`），与既有的 `_dropped`/`_runEnvs` 残留同模式；当前因「同 job 每天最多触发一次 + 串行队列」安全。加固方向：day 随 `RUN_QUEUE.push` 参数传入 `executeJob`，不改共享对象。
- P2-2：`markGroupSlot` 与 `applyGroupOutcome` 各有一套「日期键清理 + 建槽」逻辑（`scheduler.js:1533-1537` vs `lazy-groups.js` applyGroupOutcome 开头），易漂移；可抽公共清理函数。
