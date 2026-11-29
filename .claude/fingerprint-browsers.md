# 全网指纹浏览器对比 · 取长补短

> 2026-11-28。调研对象：GitHub 开源项目 + 商业产品公开技术资料。
> 所有"我们的现状"都带实测出处（文件:行号 / 日志原文 / 探针结果）。
> 结论先行：**我们用的 Camoufox 在"伪造深度"上是开源里最强的一档，但只用到了它能力的约一半**。
> 真正的差距不在"要不要换一个浏览器"，而在**参数没开全**和**缺少一致性自检**。

---

## 一、三条技术路线（这是全局最重要的分野）

| 路线 | 伪造发生在哪 | 代表 | 致命弱点 |
|---|---|---|---|
| **JS 注入** | 页面 world 覆盖 `navigator.*`、`screen.*` | 早期 AdsPower、各类 stealth 插件、fingerprint-suite 注入器 | `toString()`/property descriptor 直接露馅；**Worker 和 iframe 里的副本经常漏改**；一处不一致比不伪造更可疑 |
| **驱动 / CDP 层** | 浏览器 flag + 协议层 | Playwright、Puppeteer、Patchright、nodriver、undetected-chromedriver | `navigator.webdriver`；**CDP `Runtime.enable` 有固定 2.7x 时间成本，Fury 已实证"不可关闭"**，只能靠不连 CDP |
| **C++ 源码级** | 引擎内部，页面拿到的是真值 | **Camoufox**（Firefox fork，MPL-2.0）、CloakBrowser（Chromium，87 个源码补丁）、Fury（Chromium 158 fork，48 个补丁，AGPL-3.0） | 编译成本极高（Fury 实测 M5/10 核 **2h42m**、源码树 ~39 GB）；跟随上游版本要不停 rebase |

**判断一个产品强不强，先问它伪造发生在哪一层。** 商业产品里这两类都有，且 UI 上不区分。

---

## 二、商业 vs 开源：几个硬事实

- **Fury 实测过商业产品**：某知名产品 "canvas readback 与干净机器**字节完全相同**（根本没伪造），而界面把它标为已保护"
  （[fury README](https://github.com/furyteamtop/fury-antidetect-browser)，`docs/08-competitors.md`）
- **Multilogin 的 Firefox 内核 Stealthfox 停在 v146，官方明说不更新了**（[Multilogin 帮助页](https://multilogin.org/help/how-to-use-mimic-and-stealthfox)）。
  即：**Firefox 系活着的只有 Camoufox 一家**，这个生态位没有替代品
- **第三方独立测试（Databay，2026-05）**把 Camoufox 列为少数"干净"得分，理由正是"换渲染引擎"而不是"给 Chromium 打补丁"
  （[dekryptlabs 转述](https://dekryptlabs.com/community/headless-browser-detection-four-layers)）
- **CreepJS 不能当唯一判据**：它只查"页面里有没有自动化机械"，**不判 UA 是否诚实**。
  Camoufox 在 CreepJS 上是 0% headless / 0% stealth，但那是"没有自动化痕迹"，不等于"指纹自洽"
  （[实测记录](https://dev.to/mason_super_7b5a477af0ffd/what-six-fingerprint-checkers-actually-catch-tested-with-a-modified-firefox-22pd)）
- **Camoufox 的 canvas 旋转部分闭源**，官方理由是防止检测厂商反推
  （[scrapingbee](https://www.scrapingbee.com/blog/creepjs-browser-fingerprinting/)）
- **CloakBrowser 的二进制要 license key**（wrapper MIT、二进制专有），Fury 和 Camoufox 浏览器本体都真开源

---

## 三、逐项对比

| 维度 | Camoufox（我们用） | CloakBrowser | Fury | 商业（AdsPower/ML 系） |
|---|---|---|---|---|
| 伪造层 | C++（Firefox 补丁） | C++（87 补丁） | C++（48 补丁） | 多为 JS + flag |
| 主/Worker/iframe 一致性 | ✅ 引擎级自然一致 | ✅ | ✅ 明确把"三处一致"当门槛 | ⚠️ 常见漏 |
| Canvas 噪声 | 跨 OS 身份时启用；同 OS 走真值 | ✅ 噪声 | ✅ **确定性噪声**（同 profile 每次同 hash） | 部分产品实测**完全没动** |
| WebRTC | `block_webrtc` 或让 geoip 定 IP | **`--fingerprint-webrtc-ip` 伪造 ICE IP** | 直接**不给任何 ICE candidate**（等同企业策略） | 伪造或禁用不一 |
| 语音合成 | 重命名宿主语音（**实测**） | 补丁 | **只能缩小列表，不能发明**（已列为已知泄漏） | 多不处理 |
| GeoIP | `geoip` 参数（时分/语言/位置/WebRTC 全跟 IP） | 有 | **离线 MaxMind mmdb** | 有，靠云端 |
| UA 分散 | `multiversion` 装多版本 | 跟 Chromium 版本 | 跟 Chromium 版本 | ✅ 可指定 |
| 自动化隔离 | **Juggler 独立世界**，页面看不到 evaluate/选择器 | CDP（有 timing 痕迹） | 自有 API | CDP |
| 行为人类化 | `humanize`（beta.36 是内置贝塞尔；新版接 myuri） | ✅ humanize | 有 warm-up / window sync | 少 |
| 一致性自检工具 | **无**（只有 leak 调试流程文档） | 有 detect 套件 | **有 13 项 gate + 9 个执行上下文 + `fury-detect diff`** | 无 |
| 团队/协作 | 无（我们自建 FoxProfile） | 无 | ✅ 自托管 + RBAC | ✅ 云端 |

---

## 四、我们的真实缺口（每条都有实证）

### 4.1 `timezone` / `locale` 手动 pin —— camoufox 主动报警

日志原文（`E:\software\FoxProfile\logs\console.log`）：

```
LeakWarning: Please use the `geoip` parameter in Camoufox instead of
setting your geolocation manually. This can lead to detection if your
target geolocation does not match your IP.
```

**但注意**：我们**已经在用** `geoip` —— `runner.py:184`
`launch_config["geoip"] = await asyncio.to_thread(exit_ip, proxy_str)`。

告警是因为 `runner.py:103-115` 的 `geo_overrides()` **又把 timezone/locale 手动写了一遍**：

```python
options["config"] = {"timezone": timezone}   # runner.py:112
options["locale"] = locale                    # runner.py:114
```

docstring 写明理由："geoip 只在 unset 时填充，所以 pin 的值会赢，而 geolocation 和 WebRTC IP 仍跟随代理"。

**代价**：`profiles.json` 里的 `timezone` 是手写的，**写错就是错**。
本次实测发现 `TK07`（出口 Virginia）和 `TK09`（出口 New York）都写着 `America/Los_Angeles` —— 典型错配。

**改法**：让 geoip 全权决定（`geo_overrides` 返回 `{}`）。
对洛杉矶/纽约 IP，geoip 出来的 locale 仍是 `en-US`，**不会改变语言**，只把时区换成正确的。

### 4.2 `i_know_what_im_doing` 没传 —— 每次启动两条 LeakWarning

`Passing your own fingerprint is not recommended. Fingerprints are automatically generated
within Camoufox based on the provided os and screen constraints.`

我们传 `fingerprint=load_or_create(...)` 是**刻意的**（要持久化身份），所以这条只是噪音，
但**噪音会淹没真告警** —— 4.1 那条 geoip 警告就夹在中间，一直没人注意。

### 4.3 `screen` 约束没用 —— 全部被 floor 抬到同一个值

本地 `beta.36` 的 `launch_options` 有 **36 个键**（`camoufox/utils.py`），其中：

| 键 | 我们 | 说明 |
|---|---|---|
| `screen` | ❌ 没用 | 传 `Screen(min_w,max_w,min_h,max_h)` 让 camoufox 在区间内抽 |
| `webgl_config` | ❌ 没用 | 指定 `(vendor, renderer)` |
| `fingerprint_preset` | ❌ 没用 | 用真实设备预设而非生成 |
| `fonts` / `custom_fonts_only` | ❌ 没用 | 控制字体集 |
| `virtual_display` | 部分用 | `HEADLESS=="virtual"` 时用 |
| `geoip` | ✅ 已用（出口 IP） | |
| `pin_cpu_cores` | ✅ 已开 | 本次改的 |
| `humanize` | ✅ 已开 | |

结果：16 个环境的 `screen` 全落 **1366×1024**（`raise_screen_to_modern_floor` 把 1292 抬上去），
`fp-audit.mjs` 显示"全同"。**用户要求不动分辨率，所以这条维持现状，但要知道它本来是能改的。**

### 4.4 指纹里的 `voices` 是装饰性的

实测（宿主语音 vs 浏览器上报）：

| 来源 | 内容 |
|---|---|
| 宿主真实（`.NET` 枚举） | Zira(en-US)、Huihui/Kangkang/Yaoyao(zh)、Huihui Desktop(zh) = **1 英 + 4 中** |
| TK06 浏览器上报 | David / Mark / Zira / David Desktop / Zira Desktop，**全 en-US，共 5 个** |
| TK05 指纹文件 | **11 个**，含 Hazel(英)、Susan(英)、George/Richard/Linda 等 |
| TK03 指纹文件 | **4 个西班牙语**（Raul/Sabina） |

**结论**：camoufox 做的是**把宿主的 N 个语音重命名成身份里的名字，数量仍由宿主决定**。
所以 16 个环境实际都是"5 个语音"，`voices` 指纹只决定"叫什么名字"。

这和 Fury 的实测结论一致：**语音列表只能缩小，不能凭空增加**（系统没有的语音 `speak()` 会失败）。
Fury 还踩过一个反向坑：只保留 Chrome 网络语音、把系统语音藏起来，被 fingerprint.com 判成"篡改"。

**我们这条是安全的**（数量与宿主一致），但**别再指望 voices 提供分散度**。

### 4.5 UA 单版本

`156.0.1-beta.36` → UA 恒为 `Firefox/156.0`。指纹里存 146 也不生效。
而且装的是 **beta**，真实用户几乎不用 beta。
`camoufox.multiversion` 的 `install_versioned / set_active / list_installed` 齐备，只是 `Profile` 没有 version 字段。

### 4.6 没有一致性自检

Fury 的做法值得抄：
- `tools/detect-suite/probe.html` —— 在**每个执行上下文**（主 frame / Worker / 3 种 iframe / secure context）跑同一组探针
- `fury-detect diff` —— 对比两次捕获，看什么变了
- `fury-detect gate` —— 13 项发布门槛，不过就退出码非 0，能进 CI

我们只有 `fp-audit.mjs`（读文件，**不启动浏览器**），和 `_fp-probe-live.mjs`（启动读一次，无基线对比）。

---

## 五、取长补短清单（按投入产出排序）

### P0 — 改一处，立刻能验（今天就做）

1. **放开 `geo_overrides`，让 geoip 全权决定 timezone/locale**
   - 改 `runner.py:167`，去掉 `**geo_overrides(timezone, locale)`
   - 验证：起 TK07，读 `Intl.DateTimeFormat().resolvedOptions().timeZone` 应为 `America/New_York`
   - 顺带消掉 4.1 的 LeakWarning
   - 风险：geoip 查库失败会退化（`exit_ip` 已经会抛 `ProxyUnreachable`，行为与现在一致）

2. **补 `i_know_what_im_doing: True`**
   - `runner.py:153-168` 的 `launch_config` 里加一行
   - 让真告警浮出来

### P1 — 要试，收益明确

3. **加一致性自检**（抄 Fury 的 gate 思路，但轻量版）
   - 写 `scripts/fp-detect.mjs`：在一个环境里同时读**主 frame / iframe / Worker** 的
     `hardwareConcurrency`、`screen`、`timeZone`、`languages`、`webgl`、`userAgent`
   - 三处不一致就报警 —— 这是 Fury 反复强调的"比不伪造更可疑"的东西
   - Camoufox 理论上天然一致（引擎级），但**我们叠了 `config={"timezone"}` 这种补丁，值得验一遍**

4. **`webgl_config` 分两档**
   - 一部分环境指定 `("Intel Inc.", "Intel Iris OpenGL Engine")`，一部分留空跟随指纹
   - 现在 6 种 renderer 是 fpgen 抽的，但 `ANGLE (NVIDIA...Direct3D11)` 出现在**主机没有独显**的机器上更可疑 —— 这点要先确认宿主真实 GPU

5. **UA 换正式版**（不是多版本）
   - 现在 `beta.36`；`camoufox fetch` 能装正式版
   - 成本：一次下载。收益：UA 从 beta 特征变成正常版本

### P2 — 成本高，先不做

6. **多版本 camoufox 分散 UA**：每个 722 MB + `Profile` 加字段 + 跨版本 `fingerprint.json` 结构可能不兼容
7. **换 Chromium 内核**（CloakBrowser / Fury）：我们的整条发布链建在 FoxProfile 的 HTTP API + Juggler 隔离世界上，
   换内核 = 重写 `foxpw.js` / `foxprofile.js` / 全部选择器逻辑。**收益不抵返工**

### 明确不做

- **JS 注入 canvas/WebGL 噪声**：Camoufox 已经是 C++ 真值，注入只会制造"JS 层与引擎层不一致"，比不伪造更糟
- **把 `voices` 当分散维度**：见 4.4

---

## 六、一句话总结

**Camoufox 这条路选对了**（引擎级伪造、Firefox 生态唯一的活口、Juggler 隔离世界是 Chromium 系给不了的），
**输的是"用法"**：geoip 只用了半套（还被手动 pin 覆盖）、screen/webgl/fonts 约束没用、没有一致性自检。

商业产品赢在**托管、UA 分散、团队协作**，输在**黑盒与实测造假**（Fury 抓到过 canvas 完全没动却标"已保护"）。

---

## 附：本地能力核对（beta.36 实测）

```
$ python -c "import typing,camoufox.utils as U; print(len(typing.get_type_hints(U.launch_options)))"
36
```

可用键：`addons allow_addon_new_tab args block_images block_webgl block_webrtc browser config
custom_fonts_only debug disable_coop enable_cache env exclude_addons executable_path ff_version
fingerprint fingerprint_preset firefox_user_prefs fonts geoip geoip_db headless humanize
i_know_what_im_doing launch_options locale main_world_eval os pin_cpu_cores proxy return
screen virtual_display webgl_config window`

已安装：`156.0.1-beta.36`（`C:/Users/Administrator/AppData/Local/camoufox/...`）
`myuri` / `cursory` **未安装** → `humanize: True` 在 beta.36 走的是内置贝塞尔（`utils.py:1443` 只 set `humanize=True`），
不是新版 README 里的 myuri 引擎。
