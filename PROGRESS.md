## 铁律 · B 机必须纯净（2026-12-25 老板发火：又出现账号数据）

虚拟机 B（`G:\VM\Win11-B\Win11-B.vmx`）只装软件、只验界面 —— **绝不拷任何账号数据 / A 机数据进去**（12-24 拷过 runs/schedule-groups/camoufox，12-25 已被发现并全清）。
- 复查：`pwsh -NoProfile -File .tmp\check-b-pure.ps1` → 期望 `纯净=true 违规项=0`（装机脚本自己写的 `xn-*.txt/.reg` 探针要 `deleteFileInGuest` 清掉再复查）。
- 以后验界面先本地单测/离线脚本，必须真机点一次就用 B 机，验完删 `%APPDATA%\xnowpost`。

## 当前断点（2026-12-27 00:40，1.13.182 = 指纹时区跟随出口，**已发布 GitHub Release**）

- **「虚拟机逻辑层也有问题吧」的答案：不是虚拟机**。B 机那张 ipip.la 截图是 **Edge 裸浏览器**（进程只有 `msedge`，无 camoufox/XNOWPost）；B 机系统 `China Standard Time` + `zh-CN`，Edge 照实上报；而 B 机靠 VMware NAT 走宿主的美国全局代理（B 机公网出口 `204.202.4.94` San Jose，与宿主完全相同）→「北京时间 + 美国 IP」必然扣 55 分。任何中文 Windows 直连美国 IP 打开都一样，与虚拟化无关。
- **顺手查出 A 机真问题（59 个号逐端口 `curl --socks5-hostname` 实测，零失败）**：**19 个号（32%）时区与出口不符**，每号白扣 30 分 —— 17 个是「指纹写洛杉矶、出口在东岸/中部」（INS04 INS06 TK04 TK18 TK24 TK25 TK32 TK34 TK38 TK41 TK44 TK45 TK47 TK48 TK52 TK54 TK56），2 个是「指纹写纽约、出口已漂到洛杉矶」（TK07 TK09）。`locale` 59 个全 `en-US`，语言这一项全对。表：`.tmp\A机时区审计-1226.md`；原始 `.tmp\vmA-tz-all.txt`。
- **跟掉登录的对应**：TK25 命中（出口 Washington / 指纹洛杉矶）；TK23 TK26 TK27 出口与指纹都是洛杉矶 → **一致**，掉登录另有原因，别全算在这条上。
- **改法（已实现）**：新增 `src/collector/exit-geo.js`（内核 `/profiles/<env>/ip-check` 拿 `exit_ip` → ip-api batch 直返 `timezone`，30 分钟缓存，失败返回 null 绝不猜）；`env-defaults.js` 加 `exitGeo` / `correctByExit` / `locale===null`；`main.js` 建环境改用城市级时区、**每次 `envs:start` 启动前按出口校正并 `addLog('warning')` 留痕**（`ipCheckTimeout: 8000` 不让启动陪等）；`account-health.js` 时区判据从「大洲」升级到「城市」，查不到出口时区退回大洲。
- **单测**：`tests 2129 / pass 2129 / fail 0 / suites 105`（基线 2111，+18 条 `tests/unit/exit-geo.test.js`；`c-audit-fixes.test.js` 的 C5 断言跟着改）。
- **复审降级**：`summer2` → 429、`qiniu-plan` → 522，两次零产出 → 主会话自查 `.tmp\review-exit-geo.md`（A~F 六问；必改 2 条已修：纠正要写日志、ip-api 超时 8s→5s）。
- **已发布** <https://github.com/xiasummer740/xnowpost/releases/tag/v1.13.182> —— 非草稿、非预发布、Latest；资产 `XNOWPost-Setup-1.13.182.exe` 239.2 MB + blockmap + `latest.yml`。`npm run package` exit 0（第一次 nsis 报 ERR_ELECTRON_BUILDER_CANNOT_EXECUTE，脚本自动重试第 2 次过）。界面截图 `output\202612270020-dev-182-main.png`（979×639，左上角 v1.13.182）。
- **A 机出口 ASN 全测（59 个端口，1 条没回）**：AS2914 NTT America **51 个（86%）**、AS3257 GTT 5 个、AS7018 AT&T 2 个；`157.238.0.0/16` 里挤了 **14 个号**、`198.65.0.0/16` 9 个 —— 「一号一个 SK5」只保证隧道独立，不保证线路分散。表：`.tmp\A机出口ASN全测-1227.md`。
- **出口巡检已常驻 A 机（老板要求「检测不能停」）**：`scripts/exit-watch.ps1` 只读查每个环境的出口时区/ASN 并与 profiles.json 比对；A 机计划任务 `XNOWPost-ExitWatch` 每 **30 分钟**跑，产物 `C:\XNOWPost-data\logs\exit-watch\`（latest.json / 日汇总 / alert.log 只在异常名单变化时追加）。首跑 00:55：探到 57，**时区不符 19 个**（与 12-26 审计吻合），TK30/YT01 探不到。脚本须存 **UTF-8 BOM**（PS 5.1 读无 BOM 中文会解析失败退 1）。
- **未做**：没装机（A 机正在跑养号，老板说先不打扰）；**没动 A 机 `profiles.json`**（19 个号等下次各自启动时由软件自动改对）。P2 界面「指纹巡检」按钮未做；git 提交/tag 仍欠（`npm run release` 自检报 48 个未提交文件）。

## 上一条断点（2026-12-26 22:20，1.13.181 = 启动守卫误报修复）原文一字未删：`PROGRESS-archive\archived-2026-12-26-boot-guard.md`
- 病根：`src/renderer/public/boot-guard.js` 8 秒硬判 + 全屏遮盖层无撤除路径 → B 机慢挂载（43~73 秒）时整屏红字盖死真界面。改轮询（8 秒起/1.5 秒一次/看 5 分钟）+ 有内容立刻撤遮盖 + 真白屏阈值 90 秒。单测 2111/2111/0。
- B 机 1.13.181 实测：启动 73 秒挂载正常、`MOUNT EMPTY|BOOT ERROR` 计数 0。新登记未修：updater「当前版本」显示不一致、下载残留约 750 MB 不清理。

## 上一条断点（2026-12-26 19:55，1.13.179 已发布 GitHub Release，A 机等老板自己更新）

- **已发布** <https://github.com/xiasummer740/xnowpost/releases/tag/v1.13.179> —— Latest、非草稿；资产 `XNOWPost-Setup-1.13.179.exe` 250,857,180 B + blockmap + latest.yml（version 1.13.179，releaseDate 2026-12-26T11:50:39Z）。`npm run package` 退出码 0（verify → verify-no-secrets → nsis → 上传）。
- 内容：`scripts/tk-warmup.mjs` 的 `ensurePlaying` 改成每条视频 14,000ms 预算（原固定 3 次只等 4.5 秒）；本次另修 3 行缩进（无功能影响）。`npm test` 2102/2102/0（105 suites，基线 2102）；界面截图 `output\20261226114-dev-179-main.png`（左上角 1.13.179）。
- 复审：子代理 4 次派单全被通道 429/522 挡下 → 主会话自查降级报告 `.tmp\review-179-release.md`（结论：可发布；建议级 1 条 = 连续白屏时 6×14 秒止损偏长，下版可动态缩短预算）。
- **未做**：git 提交与 tag（`npm run release` 这半件在 178 时就欠着，本次也没补）；A 机更新由老板自己来；A 机 vmnat 假活自愈脚本仍没装（今天复发 2 次，重启即愈）。
- A 机 12-25/26 全天账：47 条「没能播放」、4 个号掉登录（TK23/25/26/27）、4 个闹钟全 disabled；总结在 `.tmp\A机问题总结-20261226.md`，盯梢记录 `.tmp\watch-log.md`。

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
