# 「自动任务」与「闹钟」差异分析 + 优化方案

> 2026-12-22。纯分析，无代码改动。所有结论附文件行号，可复跑核对。
>
> **2026-12-22 19:30 更新（老板已拍板，A 方案的第一批已落地）**：
> 出厂示例闹钟模板已删（`src/scheduler.js` `SEED_JOBS = []`）、P1-1 与 P1-2 已修、组已加「复制」。
> 见第 4 节各条末尾的「已修」标记与第 7 节修复记录。方案 B（只留一个模型）老板未批，仍待决。

## 0 一句话结论

这两块**不是重复功能，是同一件事的两代实现**：闹钟是 v1（一个时间 + 一个任务 + 一个平台），
自动任务组是 v2（一个组 = 多平台 × 多任务 + 跑法策略）。v2 **在调度器入口被展开成 v1 的形状**再执行
（`src/lazy-groups.js:1-21`、`src/scheduler.js:1955-1967`），所以执行链只有一条，不存在两套跑法打架。

真正的问题不在"重复"，在两处：

1. **v1 和 v2 能力不对等**（v2 少了复制、v1 少了暂停/终止/策略），于是用户两边都得用；
2. **UI 的信息和实际执行对不上**（组里的采集任务在采集面板看不见；出厂模板用的是界面上已下线的模式）。

## 1 先回答：B 上刚装的机器为什么有闹钟

**结论：那两条不是历史脏数据，是代码里的出厂模板；而且这台机器不是今晚才装的。**

实测证据（VM B，`vmrun` 读回）：

```
XNP_DIR create=2026-12-15T01:43:04  mtime=2026-12-22T18:31:55
config\schedule.json  len=265  create=mtime=2026-12-15T22:31:46
  jobs=2
    id=1 time=07:00 mode=auto  enabled=False label=视频+图文
    id=2 time=19:00 mode=video enabled=False label=仅视频
config\schedule-groups.json  MISSING（自动任务组 0 个）
INSTALL create=2026-12-15T01:34:54  mtime=2026-12-22T18:36:03
```

三条对应关系：

| 事实 | 出处 |
|---|---|
| `%APPDATA%\xnowpost` 建于 **12-15 01:43**，程序目录建于 **12-15 01:34** → 今晚是覆盖安装/升级，**NSIS 不清用户数据目录** | 上面实测 |
| 那两条与代码里的出厂模板**逐字段一致** | `src/scheduler.js:107-110` `DEFAULT_JOBS` |
| 生成时机：`schedule.json` 不存在 → 原子写入模板 | `src/scheduler.js:1911-1917` |

两条 `enabled: false`，**不会自动跑**。它们的作用只是"让用户在界面上看到怎么配"。

顺带一个真缺陷：`DEFAULT_JOBS` 的 `id=1` 用了 `mode: 'auto'`（视频+图文），
但界面的模式按钮集合 `MODE_OPTIONS` 只有 `batch / video / publish / warmup`（`src/renderer/constants.js:52-57`），
闹钟行的选中态靠 `job.mode === opt.value`（`Schedule.vue:372`）→ **这一条 4 个按钮全不亮**，
只有名字被 `LEGACY_MODE_LABELS` 翻译成「视频+图文」（`constants.js:68`）。
新机第一次进「任务设定 → 闹钟」就看到一条"没有选中模式"的闹钟 —— 老板这次看到的就是它。

## 2 两套东西各是什么（字段对照）

| 维度 | 闹钟（`config/schedule.json`） | 自动任务组（`config/schedule-groups.json`） |
|---|---|---|
| UI | 同一页「闹钟」页签（`Schedule.vue:36-38`） | 同一页「自动任务」页签（`:33-35`） |
| 一条/组能做几件事 | **1 个任务** | **最多 10 个任务**（`lazy-groups.js:28` `TASK_SPACE`） |
| 时间 | 单个 `HH:mm` | 策略 `daily / interval / once / loop`（`:117-153`） |
| 一天跑几趟 | 1 趟（想多跑就多建几条） | 最多 10 槽（`SLOT_SPACE`，`:27`），`loop` = 每小时接一轮 |
| 随机抖动 | 无 | `jitterMin` ±N 分钟，**确定性哈希，当天可复现**（`:73-84`） |
| 同槽错峰 | 无 | `staggerMin`，第 N 个任务顺延 N×N 分（`:219`、`:236`） |
| 平台 | 单值 `job.platform` | **每个任务各选一个平台**（`:241-245`） |
| 账号 | 养号/批量多选，其它单号（`Schedule.vue:380-459`） | 每个任务多选 chips（`:199-214`） |
| 养号时长 | `warmMin/warmMax` 区间（`:462-481`） | `taskWarmMin/taskWarmMax`（`:184-198`），展开成 `warmupMinutesMin/Max`（`:259-265`） |
| 养号截止 | 无 | `warmupEndBefore`（`main.js:3437` 白名单） |
| 失败策略 | 无（一条失败就记一条） | `policy.onFailure = abort \| next`（`lazy-groups.js:279`） |
| 整轮超时 | 无 | `policy.deadlineMin`（`:280`） |
| 补跑 | 关（整机补跑，粒度一条） | `policy.catchUp`（`:281`） |
| 暂停 | 只有 `enabled:false`（永久关） | `paused:true`（**明天自动恢复**）+ `enabled`（`:204`） |
| 终止正在跑的那轮 | 无 | 「更多 → 终止」（`Schedule.vue:126`） |
| 复制 | **有**（`:511`、`cloneJob` `:1829`） | **无**（只有 `addGroup` `:865`） |
| 批量关/删 | 有（顶部「⋯ → 全部开启/全部关闭/删除所选」`:18-23`） | 无 |
| 采集 | 采集页签单独管第一条 collect，第 2 条起列在 `otherCollectJobs`（`:618-620`、`:303-307`） | 任务里可选 `collect`（`lazyModes` `:764`） |
| 校验 | 保存时零散校验（`main.js:3229` `schedule:save`） | `validateGroup` 一整套 + 字段白名单 `sanitize`（`main.js:3428-3441`、`lazy-groups.js:357-421`） |
| id 空间 | 小整数递增（`nextJobIdFrom` `:575`） | `900000 + gid*1000 + slot*10 + task`（`lazy-groups.js:24`、`156-161`） |
| 上限 | 无明确 | 20 组（`main.js:3416`）、10 任务、10 槽、组号 ≤999（`:3470`） |

## 3 判定：哪里真重复、哪里必须都留

### 真重复（可以合掉）

1. **同一组字段写两遍**：时间 / 模式 / 平台 / 账号。两套表单、两套校验、两套 normalize。
   组展开时还要把 `task.accounts` 按 mode 塞进不同的老字段（`lazy-groups.js:181-186` `accountsField`）——
   这层映射完全是"为了兼容 v1 的字段命名"存在的。
2. **养号时长两处各一套**：闹钟 `warmMin/warmMax`，组 `taskWarmMin/taskWarmMax`，落到 job 又是 `warmupMinutesMin/Max`。
3. **采集三个入口**：采集页签、`mode=collect` 的闹钟（界面已不给入口但历史数据里有）、组里的 collect 任务。
4. **一个「保存全部」写两个文件**（`Schedule.vue:2088-2107`），组校验失败只并进提示、不阻断闹钟保存。

### 不是重复（必须都留）

- **执行链只有一条**：组展开成 job 后走同一套 `runJob` / 串行队列 / `run-lock` / 去重 / 补跑 / 轮次落盘。
  组这一层是纯"加法"（`scheduler.js:1942-1943` 注释：组文件读坏 → 老闹钟照旧）。
- **单闹钟的紧凑一行 + 复制 + 批量开关**，组里没有；老板机器上 22 条闹钟就是靠复制铺出来的。
- **组的策略 / 暂停 / 终止 / 失败策略**，闹钟里没有。

## 4 实测出的三个缺陷（带行号）

### P1-1 组里的采集任务，采集面板看不见 —— **已修（2026-12-22）**

- 采集面板的「是否在跑」只看 `schedule.json` 里的 job：`Schedule.vue:609-611`（`collectSchedActive`）、`:618-620`（`otherCollectJobs`）
- 但组里的 `collect` 任务**真的会被执行**：`lazy-groups.js:40` `VALID_MODES` 含 `collect`，`expandGroups` 照常展开
- 后果：用户在组里配了每天采集 → 页面顶部「每日采集」显示**未启用** → 他以为没配好，又去采集页签建一条 → **两个采集任务重复跑**

### P1-2 出厂模板用了界面上已下线的模式 —— **已修（2026-12-22）**

- `scheduler.js:108` `mode: 'auto'`；`MODE_OPTIONS` 已无 `auto`（`constants.js:52-57`）
- 闹钟行高亮 `job.mode === opt.value`（`Schedule.vue:372`）→ 四个按钮全不亮
- 后果：新机第一次打开就看到一条"模式没选中"的闹钟，用户不知道该点哪个、点了就改掉了原来的 auto

### P2 能力不对等（体验问题，不是 bug）

- 组不能复制（`addGroup` 只有新建，`:865`），闹钟能（`:1829`）
- 闹钟不能临时暂停/恢复、不能终止正在跑的那轮（只有组的「更多」里有，`:125-127`）
- 组写死上限 20 个（`main.js:3416`），闹钟没有上限

## 5 三档优化方案

### 方案 A（推荐，半天，只改 UI + 两处数据聚合）

1. **改名字讲清关系**：「闹钟」→「单个任务（一个时间一件事）」；「自动任务」→「任务组（多平台多任务）」。
   页签上各带一句 10 字说明，不再让人猜。
2. **补 P1-1**：`collectSchedActive` / `otherCollectJobs` 把组里展开出来的 `collect` 也并进来看
   （`schedule:loadGroups` 已经返回 `expandedCount`，让主进程顺带返回 `collectJobs` 摘要即可）。
3. **补 P1-2**：`DEFAULT_JOBS` 的 `mode` 改 `'video'`；或让 seg 对不认识的 mode 显示一个只读标签。
4. **组加「复制」**：`cloneGroup` = 深拷贝 + 新 id（`addGroup` 已有 id 分配逻辑，`main.js:3455-3469` 会修撞号）。
5. **闹钟行加「转成任务组」**：复用 `migrateLegacyJobs`（`lazy-groups.js:306-350`）+ 现有面板按钮（`Schedule.vue:1063`）
   的同一套逻辑，只迁这一条。

做完：v1 快（一行搞定、能复制）、v2 强（多任务+策略），两边互补，不再需要猜"该用哪个"。

### 方案 B（下一版，1-2 天，一个模型两种视图）

- 存储只留 `schedule-groups.json`；启动时把 `schedule.json` **一次性迁移成"单任务组"**，
  旧的只读保留、随时可回滚（`migrateLegacyJobs` 原本就是「不删、只置停用」的设计，`:303-305`）。
- UI 保留两个页签（快速 / 高级），**写同一个文件**，代码里只剩 `validateGroup` 一套校验。
- 采集并入 `mode='collect'` 的任务，删除独立采集页签，采集面板只留"立刻采一次"。
- 风险点：`schedule.json` 是老板机器上的 22 条真实数据，迁移必须幂等 + 一键回滚 + 迁移前后条数对账。

### 方案 C（大改，不建议现在做）

日历/时间线视图，所有任务按时段铺开、拖拽改时间。收益最大、工作量也最大，等 A+B 稳定后再谈。

## 6 「功能不能缺」清单（A+B 落地后逐条对账）

单点时间 · 一天多趟 · 每趟间隔 · 一直循环 · 只跑一次 · 随机抖动 · 同槽错峰 · 多任务并行 ·
多平台混排 · 账号多选 · 全选/全不选 · 养号时长区间 · 养号截止时间 · 号间休息 · 自动发布开关 ·
发布条数上限 · 失败继续/中止 · 整轮超时 · 错过后补跑 · 暂停（可恢复）/ 彻底关闭 · 终止当前轮 ·
复制任务 · 一键全开/全关 · 批量删除 · 采集定时（含按平台分条）· 正在跑横幅 · 今天已跑去重 ·
跨平台拦截 · 单号任务只能选一个号（`lazy-groups.js:391-393`）

以上 30 条在现有代码里**全部存在**（行号见第 2 节表格），任何优化都必须一条不少地保留。

## 7 修复记录（2026-12-22 19:30，老板拍板后落地）

| 项 | 改动 | 文件 |
|---|---|---|
| 出厂模板 | `DEFAULT_JOBS`（两条示例）删除，改成 `SEED_JOBS = []`；首次启动写空列表 | `src/scheduler.js` |
| P1-1 | 新增 `groupCollectJobs`（从 `groupsPreview.expanded` 筛 collect）；`collectSchedActive` 并入组内 collect；新增 `collectSchedTime` 取真实时间；采集面板加「任务组里的采集」只读块（不给开关，否则会被「保存全部」写回 schedule.json 白点） | `src/renderer/views/Schedule.vue` |
| P1-2 | 历史 mode（auto/post）显示只读标签，不再四个模式按钮全不亮 | `src/renderer/views/Schedule.vue` |
| P2 组复制 | `cloneGroup` + 组卡片「更多 → 复制」，id 前端先占空位、主进程 `schedule:saveGroups` 再修号，两处口径一致 | `src/renderer/views/Schedule.vue` |
| 同类扫尾 | `_health.mjs` 3 处、`check-schedule.mjs` 3 处的文案指向已删常量，改为「旧版出厂模板（1.13.153 及之前）」；判据 `looksLikeDefault` 保留有效 | `scripts/_health.mjs`、`scripts/check-schedule.mjs` |
| 第二处种子（复审发现） | 渲染层 `load()` 里磁盘为空会调 `resetDefaults()` 再造两条示例（08:30 batch / 02:00 warmup）且保存即落盘 —— 删函数，空就是空 | `src/renderer/views/Schedule.vue` |

自证：`npm test` → `ℹ tests 1975 / ℹ suites 99 / ℹ pass 1975 / ℹ fail 0`（基线 1975，零回归）；
`@vue/compiler-sfc` 编译 `parse_errors=0 / script_ok / template_errors=0`；四个改动文件 `node --check` 全 0。

未做：方案 B（只留组模型、老 schedule.json 一次性迁移）老板未批；页签名未改 —— 老板对「自动任务 / 闹钟」这两个词已经熟了，
改名属于陌生化风险，不是缺陷修复。
