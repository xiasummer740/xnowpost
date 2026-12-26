# 单实例自愈复审（2026-12-24 事故修复 · 1.13.167）

**VERDICT: PASS+NOTES — P0=0 · P1=1 · P2=2**

| 项 | 结论 | 判理由一句话 |
|---|---|---|
| A | PASS（挂 P2-1） | 击杀名单只含 Services 会话的 xnowpost.exe 且排除 selfPid，`/T` 只带下 stuck 实例自己的进程树；多 Services 实例全杀正确。 |
| B | FAIL → P1 | `taskkill` 失败不抛异常（spawnSync 返回 status≠0），代码不查 status 仍无条件 `app.relaunch()`，杀不掉会无限重启循环。 |
| C | PASS | spawnSync tasklist 同步但 ~百毫秒，8s 只是超时上限不是延时；非 win32 有 `platform==='win32'` 守卫。 |
| D | PASS | `--autostart` 走 HKCU Run（登录会话 1 = Console），不会落 Services，`applyAutoStart` 不误判。 |
| E | PASS | `app.getPath('userData')` ready 前可用，且旧代码同位置已证明能写进 launch.log。 |
| F | PASS+NOTES | 12 条测的是纯决策函数；takeover 的「杀+重启」运行期行为零真机证据，测 7 只是代理断言。 |
| G | PASS | `requestSingleInstanceLock` 全仓仅 `electron/main.js:12416` 一处，改后一致。 |

---

## A. takeover 是否误杀可见实例 / `/T` 是否带下无关进程 / 多 Services 实例

**结论：PASS。** 另附一条会话名缺口（P2-1，见下）。

证据与判理由：
- 击杀名单来源：`src/single-instance.js:73-75` 过滤条件 `p.pid !== selfPid && /^xnowpost(\.exe)?$/i.test(name) && p.session === 'Services'`。可见实例（Console）永不进名单；`node.exe`/`vmtoolsd.exe` 不匹配进程名，直接排除。单测 `tests/unit/single-instance.test.js:58-66` 用 4 个 Services + 1 个 Console + node + vmtoolsd 回放，断言 kill 集合恰为 `[4244,4920,5008,9576]`、不含 7200(self)/5768(node)。正确。
- 排除 selfPid 是否足够：足够。self 在 Console 会话（能走到 takeover 的前置 `me==='Console'`，`src/single-instance.js:76`），其 pid 本就不可能落在 `session==='Services'` 里，`p.pid!==selfPid` 是双保险，不是唯一防线。
- `/T` 是否带下无关进程：`taskkill /PID n /T /F` 只向下杀该 pid 的**后代树**（`electron/main.js:12458`）。stuck 实例的后代是其自己的 scheduler(node)、camoufox/chromium、ffmpeg、python 子进程，全属「看不见的实例」这棵树，杀掉是意图内。父进程（安装器 `XNOWPost-Setup.exe`、`vmtoolsd.exe`）是上游，不会被 `/T` 波及，也不会被误杀。代码库里 `killProcessTree`（`electron/main.js:428-448`）本就是同一套 `/T /F` 手段，语义一致。
- 多 Services 实例：`hidden.map(p => p.pid)` 全量返回（`src/single-instance.js:77-81`），全部清掉正确——它们都是 session 0 不可见实例，属同类病灶。

**P2-1（会话名缺口）**：可见会话判定写死 `me === 'Console'`（`src/single-instance.js:76`），但 Windows 可见会话名也可能是 `RDP-Tcp#N`（RDP 连进虚拟机时）。此时 `me` 既非 `Services` 也非 `Console`，遇 stuck Services 实例会落到 `exit`（`src/single-instance.js:83`），等于老 bug 原样复发——只是这次没变坏、也没自愈。事故现场是 Console，主场景不受影响，故 P2 不是 P1。

最小改法（A/P2-1）：把「可见会话」判定从会话名改成会话号——`parseTasklistCsv` 已解析出 `sessionId`（`src/single-instance.js:44`），让 `decideSingleInstance` 多收 `selfSessionId`；hidden 判据用 `p.sessionId === 0` 替代 `p.session === 'Services'`，takeover 前置用 `selfSessionId !== 0` 替代 `me === 'Console'`。

---

## B. `app.relaunch()` + `app.exit(0)` 在 whenReady 前是否可靠 / 会不会死循环

**结论：FAIL → P1。** 锁释放时序本身没问题；问题在「杀不掉也 relaunch」会形成无限重启循环。

证据与判理由：
- 锁释放时序 OK：被杀实例的 Windows 命名 mutex 在进程终止时由 OS 原子释放，而 `spawnSync('taskkill', …, timeout:8000)` 是**阻塞**的（`electron/main.js:12458`），返回时目标进程已死、锁已释放；之后才 `app.relaunch()+app.exit(0)`（`electron/main.js:12463-12464`）。relaunch 出来的新进程要重新加载 main.js、到模块顶层 `requestSingleInstanceLock()`（`electron/main.js:12416`），时间上远晚于释放点，正常路径不会抢不到锁。`app.relaunch()` 在 ready 前调用只记录 relaunch 意图、退时生效，是 Electron 文档口径的标准重启组合，位置可靠。
- 不会循环的正常前提：kill **成功**后 Services 实例消失，新进程 `gotLock=true` → `run`（`src/single-instance.js:66-70`），或遇到另一个可见 Console 实例 → `exit`，都不会再 `takeover`。单测 7（`tests/unit/single-instance.test.js:68-73`）验证的正是「清干净后只剩自己 → exit 而非再接管」。

**P1 死循环路径**：
1. `taskkill` 失败（典型：stuck 实例由 `vmtoolsd`/静默安装器在 session 0 拉起，运行身份是 SYSTEM，用户双击的进程未提权 → `taskkill` 返回「拒绝访问」）。`spawnSync` 对非零退出**不抛异常**，只返回 `{status:1}`；`electron/main.js:12456-12462` 的 `try/catch` 抓不到它，也不检查 `r.status`。
2. 代码仍无条件 `app.relaunch()`（`electron/main.js:12463`，注释「杀不掉也 relaunch」表明作者已知可能失败仍 relaunch）。
3. 新进程模块顶层：`gotLock=false`、`me='Console'`、`hidden` 仍非空（SYSTEM 实例没死）→ 再次 `takeover` → 再次 kill 失败 → 再次 relaunch……**无界循环**：每个周期起一个 Electron 进程（约 1–2s、瞬态 ~100–200MB）再自杀，launch.log 每轮追加一行，CPU 与日志无限增长，且「双击没反应」问题依旧没解决。

（注：stuck 实例是否为 SYSTEM 属推断——PROGRESS.md:6 记「父进程 vmtoolsd 3440，session 0」，vmtoolsd 即 SYSTEM，故其子孙同身份，未在真机核 token；但代码层面「不查 taskkill 结果、无条件 relaunch」的缺陷不依赖该事实，任意 kill 失败都触发同样循环。）

最小改法（B）：kill 后校验，杀不动就**别 relaunch**。
```js
let ok = false;
for (const pid of inst.kill) {
  try {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
    if (r && r.status === 0 && !r.error) ok = true;
  } catch {}
}
if (ok) { app.relaunch(); app.exit(0); }
else { appendLaunchLog('⚠️ 无法清掉服务会话实例（无权限），不重启避免死循环'); app.quit(); }
```
更稳：relaunch 前重跑一次 tasklist 确认已无 Services 的 xnowpost.exe；仍在则不 relaunch。

---

## C. `spawnSync('tasklist')` 在此位置是否安全 / 8s 超时 / 非 win32

**结论：PASS。**

- 位置安全：模块顶层早于 `whenReady`，但 `tasklist` 是系统命令、不依赖 `app` 初始化；`spawnSync` 同步阻塞主线程，`tasklist /FO CSV` 一般几十到百毫秒，冷启动代价可忽略。
- 8s 是超时上限不是延时：`spawnSync` 在子进程退出即返回，不会白等 8s；只有 tasklist 真卡死才顶到上限，届时 `r.stdout` 为空、`parseTasklistCsv('')` 返回 `[]`、`selfSession` 回退 `process.env.SESSIONNAME`（`electron/main.js:12434-12437`），决策仍安全。
- 非 win32：整段被 `if (process.platform === 'win32')` 包住（`electron/main.js:12431-12442`），mac/linux 上 `selfSession=''`、`xnowProcs=[]` → `decideSingleInstance`：拿锁 `run`、未拿锁 `exit`（`src/single-instance.js:66-83`），即标准单实例行为，无回归。
- 轻微可优化（不构成问题）：`spawnSync` 未显式设 `maxBuffer`（默认 1MB），tasklist 全量 CSV 远够；`encoding:'utf8'` 与别处 `'utf-8'` 等价。

---

## D. `leave` 分支对真实使用（尤其 `--autostart`）有无副作用

**结论：PASS（重点核对过，无误判）。**

- 自启机制：`applyAutoStart`（`electron/main.js:12795-12809`）用 `app.setLoginItemSettings({ args:['--autostart'] })`（`electron/main.js:12801`）写 HKCU `Run` 启动项。HKCU Run 在**用户登录交互会话（session 1，SESSIONNAME=Console）**里由 explorer 拉起，绝不落 session 0。
- 决策不认 `--autostart`：`decideSingleInstance` 只判 `isSelfcheck/gotLock/selfSession/procs`（`src/single-instance.js:61`），自启实例就是「Console + 拿锁」→ `run`（`src/single-instance.js:66-70`），不会进 `leave`（`leave` 仅 `me==='Services'` 触发）。
- `--autostart` 只影响窗口显隐：`createWindow` 里 `if (!app.isPackaged || !process.argv.includes('--autostart')) mainWindow.show()`（`electron/main.js:1065`），与单实例判定无关；托盘待命是预期行为。
- 全仓 `--autostart` 只在 `setLoginItemSettings`/`getLoginItemSettings`/`createWindow` 三处出现（grep 命中 4 行），**没有任何 session 0 / 服务方式启动 `--autostart` 的路径**，故不会被误判成 Services 拒绝启动。
- 反向验证：`leave` 分支已在 VM B 真机实测通过——`runProgramInGuest -NoWait`（session 0）启动即自退，launch.log 落 `…session=Services`，随后 tasklist 0 个 XNOWPost（PROGRESS.md:25）。

---

## E. `app.getPath('userData')` 在模块顶层是否安全

**结论：PASS。**

- Electron 43 下 `app.getPath('userData')` 属于 ready 前可用的路径（由 `app.getName()`/package.json 派生，不依赖 ready），打包与开发版都可用。
- 旧代码（改动前 `.snapshot\20261224-163218\electron_main.js:12428/12445`）在同一位置、同样方式写 launch.log，且事故取证就是从 `%APPDATA%\xnowpost\launch.log` 读到的（PROGRESS.md:7）——即「顶层 getPath 能写出」已被真机证明。
- 落点正确：此刻 `DATA_DIR` 还是 `ROOT`（`electron/main.js:369`，打包后 asar 内只读），代码刻意改用 `userData`（`electron/main.js:12444-12449`），与单实例锁同目录、跨会话可写。
- 即便未来某环境 getPath 抛异常，`appendLaunchLog` 全程 try/catch（`electron/main.js:12445-12453`），最多不写日志，绝不阻断退出/重启。

---

## F. 12 条单测是否真覆盖风险 / 有无假通过

**结论：PASS+NOTES（决策函数覆盖到位；运行期行为无覆盖）。**

覆盖到位的（纯函数 `decideSingleInstance`/`parseTasklistCsv` 全分支）：
- 解析含逗号内存列、脏输入不炸：测 1、2（`tests/unit/single-instance.test.js:20-34`）。
- selfcheck 放行、Console 拿锁 run、Services 拿锁 leave：测 3/4/5（:36-56）。
- 事故回放 takeover 且不杀 self/node、多 Services 全杀：测 6（:58-66）。
- 清干净后 exit（防再接管）、有可见实例 exit、Services 第二实例 exit、读不到会话保守 exit、拿锁但无会话名仍 run、脏参数不炸：测 7–12（:68-120）。

「测了但测不到」的假通过 / 缺口：
1. 测 7 名字叫「接管后不会死循环」（:68-73），实际只断言「procs 只剩自己时 decide 返回 exit」——这是决策层的**必要条件代理**，不证明 kill→relaunch→重新拿锁那条运行期链路真的不死循环。真正的死循环风险在 `taskkill` 失败（见 B/P1），恰好落在单测触不到的 `spawnSync`/`app.relaunch` 层。
2. takeover 分支（最危险：杀进程 + 重启）**零真机证据**：PROGRESS.md:31 明写「takeover 分支在真机上造不出来，只有 12 条单测与代码审阅覆盖」。VM B 实测只覆盖了 `leave`（session 0 自退）与正常 Console 启动（PROGRESS.md:25-26），没跑过 kill+relaunch。
3. `spawnSync` 的 meRow 自检、非 win32 分支、`appendLaunchLog` 落盘均无单测（属 main.js 运行期，本就不该用单测硬套，但应列为「未验证」而非「已覆盖」）。

综上：断言本身不假，但「防死循环」「杀得掉」这两条最关键的安全承诺，单测只证了一半（决策一半），运行期一半无任何证据。

---

## G. 其他位置是否也调用 `requestSingleInstanceLock`

**结论：PASS。** 全仓 grep `requestSingleInstanceLock`：仅 `electron/main.js:12416` 一处调用；`second-instance` 处理器仅 `electron/main.js:12475` 一处注册；`decideSingleInstance`/`parseTasklistCsv` 仅 `electron/main.js:58` import、`:12435/:12443` 使用，`src/single-instance.js` 是唯一实现。改动前后单实例入口唯一、一致，无第二处需要同步。

---

## 若要修（最小改法汇总，按优先级）

1. **P1（B）**：`electron/main.js:12456-12464` 检查 `taskkill` 的 `r.status===0 && !r.error`，只有至少杀成一个才 `app.relaunch()`；全失败则写日志 + `app.quit()`（或 relaunch 前重跑 tasklist 确认无残留 Services 实例再 relaunch）。
2. **P2-1（A）**：`src/single-instance.js` 用 `sessionId`（已解析，:44）替代会话名字符串判「可见/隐藏」——hidden 用 `p.sessionId===0`，takeover 前置用 `selfSessionId!==0`，覆盖 RDP 会话。
3. **P2-2（F）**：把「防死循环」从测决策代理升级为一条运行期验证（哪怕一条 VM B 上能造的集成步骤：起一个 session 0 实例 + Console 双击，断言进程树收敛到 1 个 Console 实例且不循环）；或至少在 PROGRESS 把 takeover 明确标为「未真机验证」而非「单测覆盖」。
