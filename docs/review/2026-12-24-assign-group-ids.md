# 复审报告：组编号「只增不回退」修复（assignGroupIds）

- 复审日期：2026-12-24
- 复审对象：`src/lazy-groups.js`、`electron/main.js`（3340–3630）、`src/renderer/views/Schedule.vue`、`tests/unit/lazy-groups-ids.test.js`、`src/run-dedupe.js`
- 事故：删掉组 1 再新建，新组复用 id=1 → `synthJobId(1,0,0)=901000` 撞当天已跑的旧组 → 去重键 `<日期>-901000` 命中 → 整批跳过。

## 结论总览

| 级别 | 数量 | 一句话 |
|------|------|--------|
| P0 | 0 | 无会导致事故复发的缺陷，核心修复方向正确 |
| P1 | 1 | `readGroupsDb` 读失败静默返回空、无 `.corrupt` 备份，下次保存覆盖损坏文件 → 组数据 + 水位永久丢失 |
| P2 | 3 | ①测试只锁纯函数，没锁 main.js 的 floor 组装与 readGroupsDb 透传；②水位顶 999 回落复用；③老格式/损坏/手改删字段时水位回落（残留边界） |

---

## A. 事故是否真的被堵住 —— **堵住了**

- 去重键 `runKey` 仍是 `<日期>-<jobId>`（`src/run-dedupe.js:22-26`），本次未改。
- 组展开 id `synthJobId = 900000 + gid*1000 + slot*10 + task`（`src/lazy-groups.js:156-161`）。`gid` 只增不回退后，`synthJobId` 不再回落。
- 事故链复现（`tests/unit/lazy-groups-ids.test.js:50-71`）：
  1. 当天已跑过旧组 1 → `fired` 含 `2026-12-24-901000`；
  2. 删组 1 保存：`assignGroupIds([], 1)` → `maxGroupId` 仍 = 1（空列表不降水位）；
  3. 新建：`assignGroupIds([{label}], 1)` → 新组 id = **2**；
  4. `synthJobId(2,0,0)=902000`，`checkRun` 返回 `skip:false`（不被挡）；
  5. 旧行为（复用 1）被断言 `skip:true` —— 事故本身被锁死。
- 落盘链路（`electron/main.js:3550-3557`）：保存时 `floor = max(prevDb.maxGroupId, 旧文件现有 id, 0)`，删最后一组再保存 `maxGroupId` 仍写回旧水位，不回落。结论：**新组 id 必 ≠ 已删组的 id，`synthJobId` 不与当天任何已跑过的组撞。**

## B. 水位是否有丢失路径 —— **正常路径不丢，异常路径有回落，且发现一处 P1 数据覆盖**

`readGroupsDb`（`electron/main.js:3349-3361`）的各分支：

| 分支 | 行号 | 返回值 | 水位结果 |
|------|------|--------|----------|
| 文件不存在 | 3351 | `{v:1, groups:[]}` | 无 maxGroupId → 0 |
| 老格式纯数组 `Array.isArray(raw)` | 3353 | `{v:1, groups:raw}` | **无 maxGroupId → 0** |
| 对象但 `raw.groups` 是数组 | 3354 | `{..., maxGroupId: Number(raw.maxGroupId)||0}` | 字段缺失/0/NaN → 0 |
| 格式不对 | 3355-3356 | `{v:1, groups:[]}` | 无 maxGroupId → 0 |
| 读失败 catch | 3357-3359 | `{v:1, groups:[]}` | 无 maxGroupId → 0 |

**兜底**：`schedule:saveGroups` 的 `floor`（`electron/main.js:3552-3556`）同时取「上次记下的水位」和「旧文件现有 id 最大值」，所以只要 `groups` 里还有 id>0 的组，水位就能从现有 id 恢复，不会回落。`schedule:groups` 返回的 `maxGroupId`（`main.js:3386`）与 `schedule:migrateGroups` 的 `startId`（`main.js:3596-3599`）也用了同口径水位。

**真正会回落的组合**：`groups` 为空（或全无 id）**且** 水位字段缺失。典型场景：
1. 用户删了 `schedule-groups.json`（主动清空）—— 当天已跑过的组编号只在 runs 文件名里，文件里已无记忆；
2. 老格式空数组/空对象（升级前 groups 本为空）；
3. 手改删掉 `maxGroupId` 字段**同时**清空 `groups`；
4. 文件损坏读失败。

### P1：`readGroupsDb` 读失败无备份，下一次保存会覆盖损坏文件

- `readGroupsDb`（`main.js:3357-3359`）读失败只 `addLog('error')` 后返回 `{groups:[], maxGroupId:0}`，**没有像老闹钟那样备份损坏文件**。
- 对比 `schedule:list`（`main.js:3305-3318`）：读老闹钟失败时把损坏文件 `moveSync` 到 `${file}.corrupt-${Date.now()}` 留存再报错。
- 后果：组文件 JSON 损坏 → 界面读到空 → 用户点保存 → `writeJsonAtomicSync`（`main.js:3567`）**覆盖**原损坏文件 → 所有组 + 水位永久丢失，且当天已跑过的组的去重记忆（水位）也没了，重建后可能重复跑或漏跑。
- 修复建议：`readGroupsDb` 的 catch 分支照抄 `schedule:list` 的备份逻辑——把损坏文件 `moveSync` 到 `.corrupt-时间戳` 再返回空，并让 `saveGroups` 在「读失败过」时不静默覆盖（或至少弹确认）。

## C. 前端与后端口径是否一致 —— **一致，不会误报 idChanges**

- 前端 `nextGroupId`（`Schedule.vue:906-909`）：`max(现有最大 id, groupsMaxId) + 1`。
- 后端 `assignGroupIds`（`lazy-groups.js:194-232`）：从 `floor(=max(水位,现有 id))+1` 发号，合法不撞的原 id 保留。
- 两者都取「现有 id + 水位」双口径，因此前端预览给的号与后端落盘的号一致；`cloneGroup`（`Schedule.vue:1061-1067`）也用 `nextGroupId`。
- `idChanges` 只在**真实撞号/越界**时报（`lazy-groups.js:224`、`main.js:3568-3570`），不会因前后端口径差异误报。
- 唯一理论不一致点：`groupsMaxId` 是前端缓存，若用户在别处（另一实例/手改文件）把水位抬高而本页未刷新，前端给的号可能偏低，但保存时后端以盘上水位为准重新分配并提示 `idChanges`，最终一致，不会漏跑。

## D. 其它「编号复用」路径 —— 组入口已全覆盖，老闹钟空间与本事故无交集

组文件 `config/schedule-groups.json` 的**写入点全项目只有 2 处**（grep `schedule-groups.json` / `groupsFile()`）：

| 入口 | 行号 | 是否走水位 |
|------|------|-----------|
| `schedule:saveGroups` | `main.js:3567` | ✅ `assignGroupIds(…, floor)` |
| `schedule:migrateGroups` | `main.js:3607` | ✅ `startId = 水位+1`（`3596-3599`），`mergedMax` 落盘 |

前端 `addGroup` / `cloneGroup` 都经 `nextGroupId`（含水位），最终落盘统一走 `assignGroupIds`。**没有独立「导入」入口**——`saveGroups` 的字段白名单 `sanitize`（`main.js:3516-3534`）是唯一收口。

仍在风险里（但**与本事故无交集**，仅登记）：
- **老闹钟 `schedule.json`**：`nextJobId`（`src/job-ids.js:68-85`）到 999 回收最小空号 = 复用；`reconcileJobIds`（`job-ids.js:38-60`）的 `next=max+1` 无 999 上限保护。这两条是 1~999 小整数空间，与组 id（`GROUP_ID_BASE=900000` 起）完全错开，**不会**与组撞；但老闹钟自己「删闹钟重建拿同号 → 当天已跑被挡」的复用问题依旧存在，本次未修。属既有风险，建议另开单。
- **手改文件**：手改把某组 id 改成一个「合法、不与现有组撞、但等于当天已跑过的旧号」时，`assignGroupIds` 会原样保留（它只查现有组互撞，不查 `data/runs` 里当天已跑过的键）。这是本质限制，靠「水位不回退」间接兜底；手改绕过水位则防不住。建议在 `saveGroups` 里对「id 小于当前水位」的新入组加一句告警。

## E. assignGroupIds 边界

| 边界 | 行为 | 行号 | 测试覆盖 |
|------|------|------|----------|
| 重复 id | 第一条保留，其余从水位往上重发 | `199-206, 209-226` | ✅ test:31 |
| id 越界 0/负/1000+ | 重发 | `201`（`wanted>=1&&<=999`） | ✅ test:38 |
| 空数组 | `maxGroupId` 保持 floor，不降 | `195, 227-231` | ✅ test:44 |
| 非数组入参 | `Array.isArray? incoming:[]` | `195` | ❌（逻辑简单，未测） |
| label 缺失 | `(g&&g.label)||''` | `224` | ⚠️（有触达未断言） |
| **水位顶 999** | 回落到「最小空号」，宁可复用也不越界 | `217-221` | ❌ |

**P2（E-1）水位顶 999 回落复用**：`lazy-groups.js:217-221` 在水位顶满时回落到 1 起的最小空号，**直接违反本次「只增不回退」的核心承诺**——一旦回落，就可能复用当天已跑过的旧号，与 A 修的事故同型。注释称「理论上限 20 个组走不到」，`saveGroups` 确有 `incoming.length > 20` 上限（`main.js:3509`），但**手改文件**可把某组 id 写成 999，下次保存 `floor=999`，再建组即触发回落。建议：水位顶满时直接返回 `{ok:false}` 报「编号已满」，不要回落复用；至少补一条测试。

## F. 测试是否锁住事故 —— **锁住了纯函数层，漏锁 main.js 集成层**

- 「复现事故」测试（`test.js:50-71`）是有效回归测试，不是「测了个寂寞」：它把 `assignGroupIds` + `synthJobId` + `firedKeysFromRuns` + `checkRun` 串成事故链，且用 `skip:true` 断言了「复用 1 会被挡」，反向锁定根因。
- 漏掉的断言/覆盖（P2）：
  1. **main.js 的 `floor` 组装（`main.js:3552-3556`）与 `readGroupsDb` 的 maxGroupId 透传（`main.js:3354`）没有测试**。纯函数测试全绿也测不出「floor 忘了 max 现有 id」或「readGroupsDb 没读 maxGroupId」——这两处才是事故在真实代码里的落点。建议补一个 `readGroupsDb → saveGroups` 的链路测试，或至少给 `readGroupsDb` 的老格式分支补断言。
  2. 老格式文件（`Array.isArray` 分支 / 无 maxGroupId 字段）读出水位 = 0 的行为未测。
  3. 水位顶 999 回落（`217-221`）未测（见 E-1）。

## 修复建议汇总

1. **P1**：`readGroupsDb` 读失败备份损坏文件（照抄 `schedule:list` 的 `.corrupt` 逻辑），避免下次保存静默覆盖。
2. **P2**：`assignGroupIds` 水位顶满改为报错而非回落复用（`217-221`）。
3. **P2**：补 main.js 层级的 floor 组装 / readGroupsDb 透传测试，锁住集成层而非只锁纯函数。
4. **P2（登记）**：`saveGroups` 对「id < 当前水位」的新入组加告警，防手改文件绕过水位。

---

*复审结论：核心修复（A/C/D）正确且覆盖完整；P1 数据覆盖为最需先处理项；P2 三项为加固项，不阻塞本次合入但建议跟进。*
