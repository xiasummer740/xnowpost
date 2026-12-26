# 复审：brand / voice / image / main(env) 五文件（2026-12-13 批次）

范围：`src/engine/brand.js`、`src/index.js`、`src/engine/voice.js`、`src/engine/image.js`、`electron/main.js`
判据：① 文案绝不出现网址（客户 `noContact: true`）② 配音目标 25s ③ 底图失败要能看出原因 ④ 不填/没开开关 → 老机器行为一字不差

---

## P1 brandLineFor 的 noContact=true 默认值

- `src/engine/brand.js:158-161`：`if (policy.noContact) return ''` → URL 行整段不拼。
- 默认值来源：`src/engine/config.js:123` `noContact: pick('noContact', true)`，仓库文件 `config/default.json:58` `"noContact": true`、`:60` `"brandUrl": ""`。
- 老机器零变化判定：
  - `brandUrl` 为空（默认值）时：改前 `url ? ...` → `''`，改后 `''` **一致**，符合"零变化"。
  - `brandUrl` 有值 + `noContact` 未配（走默认 true）时：改前拼网址、改后不拼 → **行为变化**。这正是客户口径要的，但代价是 `config.js:113-129` 特意做的「brandUrl 可配」通路被默认值短路。
- 关键缺口：整个 renderer 里 **没有 noContact 开关**。`grep -r noContact` 命中仅 `src/engine/brand.js`、`src/engine/config.js:123`、`src/engine/text.js:151/162/239/354`、`config/default.json:58`、两个测试文件；`src/renderer/views/Config.vue` 0 命中（连 `noPrice` / `noPromise` / `maskPromoCode` 也没有）。所以 `brand.js:154` 注释「配置页勾了「不留联系方式」」与事实不符 —— 客户在界面上无法开/关，只能改 `config/user.json`。结论：`Config.vue:166` 那个「品牌网址」输入框现在是**死旋钮**（填了永远不生效）。
- 现状对客户是**有利**的：真机 `config/user.json:27` 留着模板值 `"brandUrl": "xnow.taikon.top"`，靠 noContact 默认 true 才没进文案。
- 要改的话：不要动 `brandLineFor`（它的优先级正确、`tests/unit/brand.test.js:168-181` 已覆盖），二选一：
  1. 在配置页补 `noContact`（及 noPrice/noPromise）开关，写进 `user.json`，让默认值可见可改；
  2. 或保留默认 true，在填 `brandUrl` 时给一行提示「当前勾了不留联系方式，此网址不会进文案」，避免用户以为配了没生效。

## P2 main.js 的 env 覆盖顺序

- `electron/main.js:1892-1909`：`...process.env` 在前，现读 key 在后；`pick` 定义在 `:1901`：`const s = String(v || '').trim(); if (s) out[k] = s;` —— **空值不写入 `out`**，spread 时该 key 保持 `process.env` 原值。`undefined`/`''`/`'   '` 都不会覆盖清空。**结论：不会清空，逻辑正确。**
- 补齐了 `:647-654` 的老毛病：那 7 行只在"点保存"时赋值，从没保存过的机器 `process.env` 里根本没有 key（且主进程未 import dotenv，父进程 env 不会有 `.env` 值）→ 子进程 `src/index.js:185` `const key = process.env.SILICONFLOW_API_KEY` 为空 → `throw new Error('no key')`。新代码确实是修复根因。
- **残留风险**：`pick` 只判空不判占位符。`config/user.json:8` 里 `"tgChannelId": "@your_channel"` 是非空占位符，会把 `.env`/process.env 里的真值覆盖成假值。建议 `pick` 加一条占位符黑名单（`@your_channel` 之类），或逐 key 决定是否允许覆盖。
- 另一个一致性小点：`saveConfig`（`:647-654`）在用户清空 key 时写的是 `''` 而不是 `delete`，子进程仍会拿到 `''`，`fetchAIImage` 行为等同于"没 key"，与预期一致，不构成回归。

## P3 loadConfig 每次 spawn 现读 JSON

- `electron/main.js:603-613`：`fs.existsSync` + `fs.readJsonSync`，同步；调用点 `:1900` 在 `spawn()` 的 options 对象里，**一次运行只算一次**（runEngine 每条任务 spawn 一次，不是在每张图/每段配音里）。
- 并发：`saveConfig` 走 `configWriteLock`（`:615-618`）串行写，读侧是整文件同步读，`writeFileAtomic`/原子改名下最多读到上一版，不会读到半截 JSON。**结论：无并发问题，7KB 同步读可忽略。**
- 唯一注意点：`loadConfig` 失败时会 `configCorrupted = { backupPath: backupBrokenConfig() }`（`:608-611`）。`backupBrokenConfig` 有"只备一次"保护（`:585`），但 `:610` 这条赋值在首次时 `configCorrupted` 还是 null、保护不生效，**每次 spawn 都会重打一条 `读取配置失败`**，且此时返回 `DEFAULT_CONFIG`（key 全空）→ 底图又降级成 Canvas、日志只写"暂时性错误"。属既有行为、非本次引入，但既然在排查底图问题，建议把坏配置在 spawn 前显式拦一次并提示。

## P4 voice.js 的 gapSec 判据

- `src/engine/voice.js:112`：`const gapSec = (targetSec > 0 && targetSec <= 28) ? 0.3 : SCENE_GAP_SEC;`
- `targetSec` 唯一来源：`src/engine/video.js:601` `Number(getEngineConfig()?.video?.totalDuration) || 22`，传入 `:602`。`voice.js:84` 签名默认 `{ targetSec = 0 }`。
- 所以 `targetSec = 0` 只可能出现在"没人传"时，此时走 `SCENE_GAP_SEC = 0.5`（`:20`），符合原行为，**判据本身没写错**。
- **但它不是"只在客户机器上变"**：仓库自带 `config/default.json:18` `"totalDuration": 25` → 所有机器的 `targetSec` 都是 25（≤28）→ gap 从 0.5 收到 0.3，7 镜总时长少约 1.4s，**老机器行为变了**，违反铁要求 ④。`>28` 那个分支实际是死代码（要手改 default.json 才命中）。
- 另外 `video.js:599` 注释写「默认 22s」、`:601` 的兜底也是 22，但实际配置值是 25 —— 注释与配置不一致，会误导后来人。
- 要保零变化：判据应基于"用户显式设过 totalDuration"（例如从 `user.json` 的 video 段读，而不是合并后的默认值），或干脆承认这是全局提速并在 PROGRESS 里记账；同时把 `video.js:599` 的 22 改成 25。
- 时间轴自洽性没问题：`durations` 用的是同一个 `gapSec`（`:166-167`），`video.js:626-631` 的漂移自检仍成立。

## P5 image.js timeout 45000

- `src/engine/image.js:191`，原值 120000。**原来 120s 的理由查不到**：该行来自首个全功能提交 `e3ade62`（`git log -S 'timeout: 120000'` 只有这一条），文件里没有任何注释解释，`未核实`。
- 现状风险面：`image.js:605` 重试 `cfg.retries` 次，`config/default.json:11-12` 是 `retries: 3, retryDelay: 2000`（`config.js:21` 的 FALLBACK 是 2）→ 单张图最坏 `4 × 45s + 3 × 等待` ≈ 190s，是原来 480s 的 1/2.5，`main.js:1923` 的 45 分钟总超时仍够。
- 但 45s 对"3 张并发 + 1080×1920 Kolors"偏紧：超时后 `trackKolors(1)` 不会执行（`image.js:192-197` 只在拿到 url 后才计数），而服务端很可能已经出图并计费 → **白花钱 + 成本低报**，接着重试再花一次，3 次失败后还降级成 Canvas。这恰好把"底图失败"从"看不出原因"变成"每次都在 45s 边界上抖"。
- 建议：单请求超时回调到 60-75s；或对 `err.code === 'ECONNABORTED'`（超时）不重试、直接降级并单独打日志，避免重复计费。
- 重试日志（`image.js:615-617`）本身改得对：`失败(${err.message})` 现在能把 `no key` / `timeout of 45000ms exceeded` / DNS 打印出来，是这次底图排查的关键改进；`:625` 的失败汇总本来就会打 `lastErr.message`。

## P6 还有没有别处硬拼 brandUrl / 网址

grep 结果（`xnow.taikon.top`、`brandUrl`）——**有遗漏，且这是客户那台机器上唯一真正会露网址的地方**：

1. `src/index.js:578`：封面第 4 页 `sub: readProfileOverride().brandUrl || 'xnow.taikon.top'` —— 只看了 brandUrl 填没填，**没有看 noContact**，且回退值是硬编码域名。真机 `config/user.json:27` 的 brandUrl 就是 `xnow.taikon.top` → 这一页的 `sub` 会由 `drawPortrait`/`drawLandscape` 画到图上（`image.js:203` / `:331` 的 subtitle 绘制）。客户要求"绝不出现网址"因此**未达成**。改法：这里也用同一个 policy 判据（`brandLineFor` 同源的 `noContact`，或抽一个 `coverUrlFor(policy)`），noContact 开着就置空。
2. `src/engine/market.js:40-41`、`:68-69`：内置 CTA 文案里直接写着 `立即注册 · xnow.taikon.top`；`:114-119` 只在用户填了 brandUrl 时换域名，**没填就把内置域名画到封面**。客户这台因为 `myCta` 有值（`config/user.json:25`）走 `:112-113` 整句覆盖，暂时躲过；但只要客户清空 myCta 就会露。
3. `src/engine/text.js:270` `swapBrandHost(template, pf.brandUrl)` + `market.js:295-299` `网站: ${url}`：把 brandUrl 写进**提示词**，而同一份提示词在 `text.js:354-356` 又写着「禁止出现网址」—— 两条指令自相矛盾。文案末尾那行虽然被 `brandLineFor` 拦住了，但模型仍可能把「网站: xnow.taikon.top」写进正文，只能靠事后 `mask`/`check` 兜。建议 noContact 开着时 `customBrandSection` 不输出 `网站:` 行。
4. `src/engine/brand.js:104` `stripBrandForImage` 仍固定剔 `xnow.taikon.top`：这是给 AI 底图 prompt 用的（"别在图上画字"），与客户口径不冲突，保留没问题。
5. 文案拼装点已全部走 `brandLine()`：`src/index.js:235`（文案.txt）、`:282`（描述.txt）、`:608`（图文描述），三处一致，无遗漏。

## 结论

- `P1` 逻辑方向对（客户要求优先），但配置页没有 noContact 开关、brandUrl 成死旋钮，需补开关或提示。
- `P2` 不会清空 process.env，修复有效；残余是占位符 `@your_channel` 会覆盖真值。
- `P3` 无性能/并发问题。
- `P4` 判据本身对，但 25s 是仓库默认 → gap 0.5→0.3 对**所有**机器生效，不算零变化；注释里的"22"与配置 25 不符。
- `P5` 45s 偏紧且超时会被重复计费，建议 60-75s 或超时不重试；120s 的原始理由无注释可查。
- `P6` 有遗漏：`index.js:578` 封面第 4 页 + `market.js` 内置 CTA 仍会带 `xnow.taikon.top`，且不看 noContact。

**能不能装机**：能装（env 修复解决底图 key、brandLine 修复解决文案网址、voice 修复解决超时重录），但**客户这台必须先处理 `config/user.json:27` 的 `brandUrl` 与 `src/index.js:578`**，否则封面图上仍会出现 `xnow.taikon.top`，"绝不出现网址"这条没闭环。P5 建议同批改掉，避免底图在 45s 边界抖动。
