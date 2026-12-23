## 当前断点（2026-12-23 21:0x，1.13.159 任务表合并交付）

**正在做**：老板 19:59 提问「发布一个任务，任务表显示 3 个」→ 已修完、打包 1.13.159、装 B 机并真机实拍。**等老板装到 A 机**（A 机只读，我装不了）。

**修的是什么**：首页「任务表」把一个组任务（通宵养号 1221 = TikTok 56 号 / Instagram 2 号 / YouTube 1 号）按「槽 × 任务」展开成 3 行同名；现只在首页展示层合并成 1 行（`59 个号 · TikTok 56 / Instagram 2 / YouTube 1 · 3/3 批`）。新增 `electron/lib/schedule-plan-group.js`（`mergeGroupRows` / `groupAccountsText`）；`main.js` 的 `schedule:plan` 多带 `group/platform/shownAccounts` 并在排序前调一次；`Dashboard.vue` 任务列 `groupTotal > 1` 显示 `· N/M 批`，账号列 title 放全名单。**调度器、去重键、轮次落盘、补跑队列一行没动**；`label` 没改。合并键 `组id|槽位|哪一天`（不含 time，错峰也合并）；行 `time` 保留第一批；running 行合并后倒计时归零。

**证据（详见 `.tmp\vmA-watch\findings.md` 1.13.159 段）**：

1. `node --test tests/unit/schedule-plan-group.test.js` → 12 / 12 / 0；`npm test` → **2009 / 105 / 0**（动前 1997 / 105 / 0）。
2. `node scripts/package.mjs --no-publish` exit 0；`release\XNOWPost-Setup-1.13.159.exe` 250,837,975 B；asar `9D7219AC…E8F01`；B 机回读版本 1.13.159、哈希一致；旧 158 asar 备份 `.tmp\vmA-watch\pull\b-app-asar-1.13.158.bak`。
3. B 机实拍 `.tmp\vmA-watch\pull\ab-159-plan2.png`（20:52）→ 任务表 **1 行**、表头「接下来 1 条」；与老板原图（附件 sha256:5ee62e0d…）核对是同一块「任务表」，不是「已完成任务」。

**下一步**：① 老板把 1.13.159 装 A 机；② 发布 GitHub：三校 `release\latest.yml` 后 `gh release create v1.13.159 …`（不要 `--publish always`）；③ 复跑 `node --test tests/unit/schedule-plan-group.test.js`、`npm test`、`node .tmp\vmA-watch\verify-plan-merge.mjs`。

**登记未修（等老板定）**：合并行不再显示逐号名单（改悬停 title）、「3/3 批」偏术语；「已完成任务」区仍按轮次 3 行；复审遗留 done 行 `tookSec`/`finishedAt` 只取第一批。**沿用**：`npm run dev` 起不来（`electron/main.js:12338`）；`Config.vue:1306`；1.13.156+ 未发 GitHub；B 机残留安装器 pid 10316。**vmrun 坑**：`copyFileFromGuestToHost` host 目标要绝对路径；起 exe 用 `cmd /c start ""`；B 机滚屏见 `.tmp\vmA-watch\scroll-down8.ps1`。
## 2026-12-22 当天摘要（14 条；原文 `PROGRESS-archive\archived-2026-12-22.md`，45,519 B）
> 账目：当天共 13 个 `###` 节 / 410 行；21:00 那节（154 行）含「装治本」和「内核 A′」两块，拆成第 1、2 条；末尾另加 00:05 那节 = **14 条**。

1. **21:00 装治本/AI去写死/配置UX 打成 1.13.155 并装机** —— 内核重复拉起根因是 `main.js:13266` 与 `:13268` 同 tick 各起一次、`startFoxProfileWatchdog()` 顶层从未被调用；`npm test` 1975/1975/0，exe 250,828,607 B，B 上 `pythonw.exe` 4→1。
2. **内核 A′ 落地：venv 不可重定位 → embeddable Python 自足** —— venv 不可重定位（改 home 后退出码 103），换 embeddable Python 3.11.9 自足（退出码 0）；`build/kernel` 304.4 MB，安装包 239.2 MB，`npm test` 1969/1969/0。
3. **18:00 四条「未验证」逐条验证** —— 无系统 Python 能跑、edge-tts 判没装均成立；NSIS `/S` 卡死根因是起安装器的方式，换 `-interactive`+`cmd`+`start` 后约 9 分钟装完，版本 +1 到 1.13.153。
4. **18:38 发布 v1.13.153** —— 手工 `gh release create` 绕开 `--publish always`，`EXIT=0 elapsed=101s`；exe 250825392 B 三校全 true，`Range: bytes=0-1023` 得 206 且 magic `MZ`，旧 latest.yml 仍 354 B。
5. **19:00 自动任务 vs 闹钟只读分析** —— 两条闹钟是出厂模板（`src/scheduler.js:107-110`）+ 重装不清数据目录；组在 `:1955-1967` 展开成普通 job，不是两套执行链；全文落 `docs/schedule-alarm-analysis.md`。
6. **19:30 A 方案第一批落地** —— 删 `DEFAULT_JOBS` 改 `const SEED_JOBS = []`，`npm test` 1975/1975/0；复审另抓到 `Schedule.vue` `load()` 里的 `resetDefaults()` 自造两条示例，已删到全项目 0 处。
7. **20:10 远程清 B 旧模板** —— 先 taskkill 再写 `[]`，回读 `SIZE=4`、xnowpost 进程 0；`vmrun` 在 `F:\VMware\vmrun.exe`；bat 必须纯 ASCII+CRLF，中文注释被 GBK 吞掉下一行（第二次踩）。
8. **19:35 真机复现旧包把种子造回来** —— 磁盘 4 B `[]` 而界面「闹钟 2」；点「保存全部」后 4 B→386 B 落下 `08:30 batch`/`02:00 warmup`，真凶是 `resetDefaults()` 非 `DEFAULT_JOBS`，清文件治不了。
9. **19:45 打 1.13.154 并发 GitHub** —— `ELECTRON_BUILDER_CACHE` 指空目录逼重建 winCodeSign 撞符号链接特权，PACKAGE_EXIT=1，删掉该变量后 0；exe 250,825,877 B，`GH_EXIT=0 elapsed=98.4s`。
10. **20:11 B 装 1.13.154 终验** —— 卡住是弹窗 `Failed to uninstall old application files`，先跑旧卸载器再装 2 分钟成功；同配置下 153 显示闹钟 2、保存后 386 B，154 显示 0、磁盘 `[]` 2 B 不变。
11. **11:00 删 B 上 51 条空壳环境、内核分发改 A'** —— `profiles.json` 是顶层键对象非数组，写 `{}` 后 7 B、API 200 `{"profiles":[],"total":0}`；A 字面 ≈5.4 GB 撞 GitHub 2 GiB 上限故改 A'。
12. **00:40 发 1.13.152 并端到端验通自动更新** —— exe 160,471,260 B，B 上 CDP 调 `checkUpdate`/`installUpdate` 零点击从 151 更到 152，240 秒下齐，`spawn node ENOENT` 0 次，测试 1966/1966/0。
13. **00:1x 装机不再丢 node** —— 根因 `findNodeExe()`（`main.js:348-360`、`scheduler.js:90-104`）优先找安装目录 `node.exe` 而包里从来没有；改 `extraFiles` 内置 92279112 B，包 153 MB，ENOENT=0。
14. **00:05 通宵养号抓到 P0 当场修** —— `scripts/tk-warmup.mjs:1112` 引用 try 块内 `const` 抛 `ReferenceError: loginBlocked is not defined`，TK01 连炸 2 次各烧 11 分钟；提到 897-902 后热替换 69445 B 重启。

## 长期有效的纪律（结论留这，原文在 archive；`ap` = `PROGRESS-archive\archived-pre-2026-12-22.md`）

1. **本机只放源码**：凡「软件」「生产机」「真实测试」「跑一下看效果」→ 去虚拟机 `D:\VM\Win11\Windows11.vmx`；改完要实测就得装机到 VM 上跑（`ap:4171`、`ap:2854`）。
2. **asar 与 `app.asar.unpacked\src` 必须同版本一起换**（逐文件挑 → ENOENT）；判据：`npx @electron/asar list app.asar` 的 `\src\*.js` 文件名集合 ⊆ guest `unpacked\src`（`ap:2727`、`ap:2530`）。
3. **养号在跑时不要停 xnowpost 主进程**（`127.0.0.1:8000` 一没，每号白烧 6 分钟）；要装机先停养号（`ap:19`）。
4. **装机三件事**：先杀进程（否则 exe/asar 被占用，`robocopy` 跳过却像装好了）；asar 里搜不到源码 ≠ 没打进去 —— `src\*` 在 `app.asar.unpacked`（可热替换）、`electron\main.js` 在 asar 内；`asar extract-file` 只写到 cwd（`ap:4166`、`ap:4165`、`ap:4886`、`ap:3180`）。
5. **发布走 draft 窗**：`gh release create --draft --target master` → 核资产字节 == 本地 → `gh release edit --draft=false`；`latest.yml` 与 exe 必须同批产物（`ap:3711-3722`）。
6. **VM 里拉 GUI**：`vmrun ... -noWait -interactive -activeWindow`，`-interactive` 必须落在 vmx 路径之后、程序路径之前；`captureScreen` 带 `-gu/-gp`（`ap:52`、`ap:852`）。
7. **打包前要有 120 分钟内、≥800×500 的界面截图**，`verify-delivery` 硬卡（`ap:4164`）。

> 判据可复跑：`Select-String PROGRESS-archive\*.md -Pattern '铁律|口径|下次照'` 命中 83 行，逐条判定后只有这 7 条是跨轮规则，其余为当轮业务口径或已被后续版本取代。

## 历史原文在哪（每天一节，倒序；用 `Select-String` 查关键词）

| 日期范围 | 文件 | 字节 |
|---|---|---|
| 2026-12-22（13 节 / 410 行，含末尾 00:05 那节） | `PROGRESS-archive\archived-2026-12-22.md` | 45,519 |
| 2026-12-21 及以前（106 节 / 5,229 行） | `PROGRESS-archive\archived-pre-2026-12-22.md` | 607,896 |
| 更早的归档 | `archived-2026-12-08.md` / `archived-2026-12-04.md` / `2026-12-02-审查修复明细.md` | 192,999 / 28,300 / 14,119 |

- 查法：`Select-String -Path PROGRESS-archive\*.md -Pattern '关键词'`，取 `LineNumber` 再 `Get-Content -TotalCount` 看整节。本文件只放「断点 + 当天摘要 + 纪律」；一天以上的搬 archive 并在此加一条摘要，收工替换第 1 节、不叠加。
