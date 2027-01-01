## 铁律 · B 机必须纯净（2026-12-25 老板发火：又出现账号数据）

虚拟机 B（`G:\VM\Win11-B\Win11-B.vmx`）只装软件、只验界面 —— **绝不拷任何账号数据 / A 机数据进去**（12-24 拷过 runs/schedule-groups/camoufox，12-25 已被发现并全清）。
- 复查：`pwsh -NoProfile -File .tmp\check-b-pure.ps1` → 期望 `纯净=true 违规项=0`（装机脚本自己写的 `xn-*.txt/.reg` 探针要 `deleteFileInGuest` 清掉再复查）。
- 以后验界面先本地单测/离线脚本，必须真机点一次就用 B 机，验完删 `%APPDATA%\xnowpost`。

## 当前断点（2027-01-02，修首页两处：同槽 3 批合并 1 行 + 养号运行卡显示当前账号；已发 v1.13.184）

- 病象（老板 01-01 22:43 截图）：①任务表把「养号 0101」同一槽的 TikTok/Instagram/YouTube 三批显示成 3 行；②养号跑起来时运行卡只写「正在跑」，看不到在养哪个号、还剩多久。
- 根因①：`electron/main.js` 旧 4 分支 `else if (at > nowMin) 今天 else 明天` 把兄弟批塞进「明天」，而合并键是 `${gid}|${slotIdx}|${day}`（`electron/lib/schedule-plan-group.js:95`）→ 键对不上拆行；第三行来自 loop 每整点再排一槽（P0-1 另案）。
- 根因②：`schedule:progress` 只认 `BATCH_RE`（批量 · 账号 N（x/y）），养号日志只有 `🏃 TK01 开始养号（9 分钟…）`/`▶️ 第 21 条…`，`Dashboard.vue` 又要求 `runProgress.active && runProgress.batch` 同时成立。
- 改动（备份 `.snapshot\20270101-225358-slotday-warmcard\`，diff `.tmp\slotday-warmcard*.diff`）：`electron/lib/schedule-plan-group.js` 新增 `groupSlotKey/activeGroupSlots/upcomingRowFor`；`electron/main.js` 用 `activeSlots` 一次算行（`main.js:3134`）、`readLogTail(bytes)` + ②.6 段接 `parseWarmupProgress`（补读 8MB）、`out.batch={...wp,kind:warmup}`、`gapOk` 消号间闪断；新文件 `electron/lib/warmup-progress.js`（`parseWarmupProgress` 193 行）；`src/renderer/views/Dashboard.vue` `.rc-who` 显示「正在养 TK02（2/8 号）」。
- 单测：`tests/unit/warmup-progress.test.js`(11) + `tests/unit/warmcard-wiring.test.js`(3) + `schedule-plan-group.test.js` 加 5 例；`npm test` = **tests 2170 / suites 105 / pass 2170 / fail 0**（动前基线 2151，+19）。
- 复审 `.tmp\review-slotday-warmcard.md`（summer3/deepseek-v4-pro-0813）：**可发布、阻断 B=0**，S1–S4 建议；S1（`/⏹/` 会把软停「收到「停止这一轮」」误判 stopped）与 S2（号间 45–120 秒卡片闪烁）已修并加 3 例测试，S3/S4 记录为已知限制。
- **发布 ✅ v1.13.184**：`package.json` 1.13.184 → 提交 `a6fbbe8` + tag `v1.13.184` 已推 `public-clean`；`node scripts/package.mjs --no-publish` 出 `release\XNOWPost-Setup-1.13.184.exe` 250,874,351 B md5 `599052B8…`；`gh release create v1.13.184` 上传三件套。
- **B 机已验证两处修复**：装同包（传包 137.6 s → `B-repair` `COMPLETE src=147 scripts=20`），7 个文件 MD5 与宿主一致；`Bs-proof.mjs`（`ELECTRON_RUN_AS_NODE=1` 跑包内代码）`rowsBeforeMerged`=2 行（旧 bug）→ `rowsNowMerged`=**1 行「今天/running/3-3 批/11 个号 · TikTok 8 / Instagram 2 / YouTube 1」**，`warmup`=TK02 2/8、etaText 约 84 分钟；截图 `output\B-shot-s0.png`（运行卡「正在养 TK02（2/8 号）… 约 84 分钟 · 02:15 左右」+ 任务表单行「01:09 · 3/3 批 · 11 个号 · 还有 19 分钟」）。验完杀进程删 `%APPDATA%\xnowpost`（首删被 `foxprofile_20270102.log` 占用 → 杀掉残留 `pythonw.exe#5692` 后 `del=ok`，`data_after=False procs=空 exe=True cfree=31.39GB`）；`verify-delivery --skip-tests` ✅ 识别 6 张截图。
- **欠着**：A 机没装新版（等拍板，只读）；P0 loop 语义没修（排队积压 96，一天净增 30）；updater `1.13.182→1.13.182` 噪音；`yt-warmup` 的 `noBtn/loginBlocked` 未传 judge；`usermedia.test.js` 偶发 flaky；B 机无代理 → 养号真跑未验（只有模块级 + 种子日志）。

## 上一条断点（2027-01-01，温和停止 + v1.13.183）原文一字未删：`PROGRESS-archive\archived-2027-01-01-softstop.md`

## 上一条断点（2026-12-31 23:00，盯 A 机三天 + 修三处「失败原因看不见」+ B 机装机验证）原文一字未删：`PROGRESS-archive\archived-2026-12-31-warmfix.md`
- 摘要：三处修复 = `ins-warmup.mjs` 重试兜底漏 `verdict`、`yt-warmup.mjs` 三处提前退场没传 `giveUp`（6 条 = `yt-warmup.mjs:601` 熔断阈值，127 秒退场）、`src/platforms/index.js` 打包后读不到 `config/platforms.json`（改读 `app.asar.unpacked/config/`）。单测 2145。B 机装 1.13.182 验过：6 处代码核对、`UNPACKED_MODULE` 六平台、`judgeWarmupRun` 三例、界面截图 `output\B-ui-20270101.png` 与 `-plat.png`（六平台卡片），验完杀进程删 `%APPDATA%\xnowpost`。
- 上一条里的 A 机三日账（TikTok 五轮 48/49/47/49/50、YT 四轮 ok=0、死号 TK23/25/26/27/35、P0 排队雪崩两条路待拍、01-01 12:28 出口线路塌方 45 次 NET_RESET）见归档文件与 `.tmp\A机观察-20261228至1230.md`。

## 上一条断点（2026-12-27 00:40，1.13.182 = 指纹时区跟随出口）原文一字未删：`PROGRESS-archive\archived-2026-12-27-exit-geo.md`

## 上一条断点（2026-12-26 22:20，1.13.181 = 启动守卫误报修复）原文一字未删：`PROGRESS-archive\archived-2026-12-26-boot-guard.md`

## 上一条断点（2026-12-26 19:55，1.13.179 已发布）原文一字未删：`PROGRESS-archive\archived-2026-12-26-1.13.179.md`

## 上一条断点（2026-12-25 20:35，A 机瘦身 + B 机挂起 + 养号守门单测）原文一字未删：`PROGRESS-archive\archived-2026-12-25-slim-warmup.md`

## 上一条断点（2026-12-25 17:20，在线升级装不上三处盲区 → 1.13.178）原文一字未删：`PROGRESS-archive\archived-2026-12-25-1.13.178-updater.md`

---

## 早前断点（已归档，原文一字未删）

- `PROGRESS-archive\archived-2026-12-25-breakpoints.md`：1.13.174 任务设定页收口 / 172 首页引导下线 / 171-170 首屏精简与内核冷启动宽限 / 169 单实例自愈事故回放 / 166-160 摘要。
- `PROGRESS-archive\archived-2026-12-24-breakpoints.md`、`archived-2026-12-22.md`：更早原文。

## 长期坑清单（跨版本有效，别重踩）

1. 离线打包用 `node scripts/package.mjs --no-publish`；`npm run package` 会按 `electron-builder.yml` 的 publish 段自动建 GitHub release 并上传。
2. B 机静默装 239 MB 包，等 240 秒会误报 `exe=False`（还在解压），`.tmp\vm-upgrade-171.ps1` 等 420 秒。
3. `vmrun` 全局参数 `-T ws -gu -gp` 必须在子命令前；`Start-Process -ArgumentList` 传数组会毁掉短旗标，要 `-join ' '` 拼成一个字符串；变量名不能用 `$Args`（保留自动变量）。
4. guest 端 `mouse_event` 的 `dwData` 必须声明成 `int`；点击前要 `ShowWindow` + `SetForegroundWindow`。
5. `runProgramInGuest -File <ps1>` 偶发整段不执行（无输出无报错），可靠做法是 `-EncodedCommand <base64(UTF-16LE)>` 或写文件后拉回结果。
6. 本机起 Electron 必须清 `ELECTRON_RUN_AS_NODE=1`，否则以 node 模式跑、报 `requestSingleInstanceLock` undefined 秒退。
7. B 机装了 6 项校验全 OK 但 EXE 秒退 `code=-1073741701`（`0xC000007B`）= 安装被中途打断的半成品（`unpacked` 缺 `src`/`scripts`/`kernel`，EXE 哈希 ≠ 宿主）→ 删整目录重装，轮询到 `src`≥147 + `scripts`≥20 才算成；且 `runProgramInGuest` 不加 `-interactive` 落 session 0，软件自己写 `launch.log` 后让出锁退出（不是坏了）。
8. B 机 `%APPDATA%\xnowpost\logs\crash.log` 能涨到 34 GB（把 C 盘吃到 1.13 GB）→ 装机前先看 C free，验完连目录一起删。
9. `vmrun runProgramInGuest` 的 `-interactive` 必须放在 **vmx 路径之后**（`runProgramInGuest <vmx> -interactive <program> …`）；放子命令前会被当成 vmx 文件报 `unknown file suffix`。不加它落 session 0 → 软件写两行日志即退出。
