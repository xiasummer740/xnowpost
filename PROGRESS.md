## 铁律 · B 机必须纯净（2026-12-25 老板发火：又出现账号数据）

虚拟机 B（`G:\VM\Win11-B\Win11-B.vmx`）只装软件、只验界面 —— **绝不拷任何账号数据 / A 机数据进去**（12-24 拷过 runs/schedule-groups/camoufox，12-25 已被发现并全清）。
- 复查：`pwsh -NoProfile -File .tmp\check-b-pure.ps1` → 期望 `纯净=true 违规项=0`（装机脚本自己写的 `xn-*.txt/.reg` 探针要 `deleteFileInGuest` 清掉再复查）。
- 以后验界面先本地单测/离线脚本，必须真机点一次就用 B 机，验完删 `%APPDATA%\xnowpost`。

## 当前断点（2027-01-01，修「停止这一轮」= 温和停；A 机只读、没装，只装 B 机）

- 现场（`.tmp\A机观察-20261228至1230.md`）：A 机 14:38 三次点停止都真杀了进程（PID 9892/5656），但同槽接着开 INS/YT，YT 14:40:45 收尾后队列下一槽「养号 1228·12:04」（56 号）立刻接手 → 界面「正在跑」从没消失。真因：①`electron/main.js` `hard = force || isWarmup` 把养号强转硬停；②`src/serial-queue.js` 只能 push 不能清；③组每整点还在排新槽（loop 硬编码 1 小时，本次没改）。
- 口径（老板）：点一次 = 当前这个号做完就停、后面排队的全部清掉、组暂停（`paused:true` 写进 `config/schedule-groups.json`，要再跑点「恢复」）；**再点一次 = 硬停**。
- 改动（备份 `.snapshot\20270101-155921-softstop\`）：`src/serial-queue.js` 加 `waiting/cancelPending()/pending`、`fn(item)`；`src/scheduler.js` `handleStopCurrent` 软停分支 + `pauseGroupAfterStop()` + `runJobTracked` 接 `item.cancelled`（回写 skipped）+ `CURRENT_JOB_META.groupId`；`electron/main.js` `const hard = force;`；`scripts/{tk,yt,ins}-warmup.mjs` 账号循环开头 `stopRequestedByUser()`（`data/stop-request.json` 的 mtime ≥ 本轮开始-2s → break）；新增 `tests/unit/softstop-0101.test.js` 6 例。
- 单测 `tests 2151 / suites 105 / pass 2151 / fail 0`（动前基线 2145）。复审 `.tmp\review-softstop-0101.md`：可发布、0 阻断、5 建议；S1（停止后 ~3.5s 窗口新触发的槽会真跑）已采纳修掉（`runJobTracked` 加 `|| STOP_SIGNALLED`），S2–S5 记录未改。diff `.tmp\softstop-0101.diff`。离线重打包 `node scripts/package.mjs --no-publish`（`release\XNOWPost-Setup-1.13.182.exe`，版本号不 bump）。
- **发布（2027-01-01）✅ 已发出**：版本号 `1.13.183`，提交 `f7a76b2` + annotated tag `v1.13.183` + 推送 `origin public-clean` + `npm run package`（verify 2151/105/0 → electron-builder publish）→ GitHub release `https://github.com/xiasummer740/xnowpost/releases/tag/v1.13.183`（Latest、非 draft，publishedAt 2027-01-01T08:46:21Z），资产 `latest.yml` 354 B / `XNOWPost-Setup-1.13.183.exe` 250,870,048 B / `.blockmap` 261,458 B 均 `uploaded`；本地包 `release\XNOWPost-Setup-1.13.183.exe` 同尺寸。A 机 updater 查的就是这个 release（此前日志 `已是最新版本（v1.13.182）`），下次检查能看到 v1.13.183。
- **欠着**：A 机没装新版（等拍板）；P0 loop 语义没修（排队积压 96，一天净增 30）；updater `1.13.182→1.13.182` 噪音；`yt-warmup` 的 `noBtn/loginBlocked` 未传 judge；`usermedia.test.js` 偶发 flaky；B 机没配代理 → 真跑一轮养号没验。
- **B 机已验（2027-01-01 16:2x–16:3x）**：`release\XNOWPost-Setup-1.13.182.exe` 250,870,014 B mtime 16:21:56 md5 `11157742D408B4273DA3BB5D79134890`（包内 `win-unpacked\XNOWPost.exe` md5 `52951D8A60FAD3351CF1038DF8C35C8C`）；卸旧装新走 `B-prep.ps1`（杀进程+删安装目录+删旧安装包）→ 传包 143s → `B-repair.ps1` 轮询 `COMPLETE at i=40 src=147 scripts=20 config=6`；装后 6 个文件 MD5 与宿主 unpacked 完全一致（`src\scheduler.js` 9C15D177…、`src\serial-queue.js` 90187C91…、三 warmup 与 `src\platforms\index.js` 同）；`scheduler.js` 含 `cancelPending`/`pauseGroupAfterStop`/`if ((item && item.cancelled) || STOP_SIGNALLED)`/`groupId: (job._group`，三脚本含 `RUN_STARTED_MS`/`stopRequestedByUser`/`RUN_STARTED_MS - 2000`/中文「收到停止：当前号已养完」；`-interactive` 启动 pid 9984 存活 + `node#8360` 调度进程在跑、日志无 `platforms.json` 告警，截图 `output\B-ui-20270101-ss.png`（1182×789 65398 B，v1.13.182 控制台）；验完杀进程删 `%APPDATA%\xnowpost`（`data_after=False procs=空 exe=True cfree=31.72GB`），安装包副本已删。`verify-delivery --skip-tests` ✅（识别该截图）。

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
