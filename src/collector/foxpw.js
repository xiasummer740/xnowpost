/**
 * Playwright 形状的代理（发布器专用）
 *
 * 背景：发布器（src/publisher/tiktok.js，800+ 行）是用 Playwright 写的，
 * 依赖 locator 链式调用、键盘鼠标、文件上传、对话框处理。但 Camoufox 是
 * Firefox 内核，没有 CDP 端口，Playwright 连不上去。
 *
 * 解法：浏览器仍由浏览器内核启动（指纹/代理才是对的），浏览器内核那边
 * 新增了 /page/pw 通道，可以把「一串 Playwright 调用」在它自己的 page 对象上
 * 依次执行。这里就做一个长得像 Playwright 的代理，把这些调用翻译过去：
 *
 *   page.locator('#x').first().click({ timeout: 5000 })
 *     → POST /page/pw { chain: [ {locator}, {first}, {click} ] }
 *
 * 这样发布器的业务逻辑（等视频处理完、填标题、开 AIGC 开关、点发布…）一行都不用重写。
 */
import axios from 'axios';
import http from 'node:http';
import { resolveDataDir } from '../paths.js';
// 「页面通道没响应」判定（纯函数 + 单测 fox-errors.test.js）
import { isUnresponsiveError, describeUnresponsive } from './fox-errors.js';
import { foxBase, listFoxProfiles, foxLaunch, foxStop, foxStopOthers, launchAndWait, ensureFoxProfile, closeFoxProfile } from './foxprofile.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));

/**
 * 连接层瞬时错误的重试（2026-12-10 新增）
 *
 * ⚠️ 事故：Ins 养号 5 个号全废，每个号 14 秒内死在 `read ECONNRESET`。
 * 逐层实测定位到 playwright 动作通道 `POST /page/pw` ——
 * 同一个 URL、同一个环境 INS01、同一个内核 8000 端口：
 *   **fetch 发是 200，axios 发就是 `read ECONNRESET`**（栈指向 axios/lib/adapters/http.js:1161）。
 *
 * 机制：FoxProfile 是 uvicorn，空闲几秒就把 keep-alive 连接回收；Node 的
 * http.globalAgent 仍把死 socket 留在池里，下一个请求一复用就被 reset。
 * Ins 的空档（launch → park 复检几秒 → checkLogin 读本地 sqlite）正好撞上；
 * TikTok 一进 foryou 就连续发请求、连接一直热着，所以从没暴露过。
 *
 * 这类是连接层瞬时故障，内核没毛病，换条新连接必然成功 → 重试一次，
 * 且重试时带 `Connection: close`，从源头不再进连接池。
 */
/**
 * 关掉 keep-alive 的 axios 实例（2026-12-10）
 *
 * 根治手段：换一个 httpAgent，每个请求建新连接、用完就关，永不进全局连接池。
 * 本地回环建连成本 <1ms，换来的是**不会复用被 uvicorn 回收的死 socket**。
 * 下面的 retryOnceOnSocketError 只是兜底 —— 有了这个实例，正常情况一次都不会触发。
 */
const hcAxios = axios.create({ httpAgent: new http.Agent({ keepAlive: false }) });

const TRANSIENT_SOCKET = /ECONNRESET|socket hang up|EPIPE/i;

async function retryOnceOnSocketError(runWithFreshConn) {
  try {
    return await runWithFreshConn(false);
  } catch (e) {
    if (!TRANSIENT_SOCKET.test(`${e?.code || ''} ${e?.message || ''}`)) throw e;
    await sleep(300);
    return await runWithFreshConn(true);
  }
}

/** JS 选项名 → Python 关键字名（waitUntil → wait_until、hasText → has_text） */
function toKw(opts) {
  const out = {};
  for (const [k, v] of Object.entries(opts || {})) {
    if (v === undefined) continue;
    out[k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())] = v;
  }
  return out;
}

/** 把函数或字符串变成可执行的 JS 表达式（带参数时包成 IIFE） */
function toScript(fn, arg) {
  if (typeof fn !== 'function') return String(fn);
  const src = `(${fn.toString()})`;
  return arg === undefined ? `${src}()` : `${src}(${JSON.stringify(arg)})`;
}

class FoxClient {
  constructor(name, base) {
    this.name = name;
    this.base = base;
  }

  /**
   * 页面通道偶发无响应时的自愈（2026-11-15 真机）。
   *
   * 症状：后台模式把窗口停到屏幕外后，浏览器内核的 /page/* 偶发 60 秒无响应 →
   * `Browser did not respond: timed out`，一整轮养号作废（20:54 那轮 INS10 就是这样；
   * 祥哥手动点「启动」是可见窗口，所以他那边完全正常）。
   *
   * 做法：认出这类错误 → 把窗口**拉回屏幕**（restoreEnvWindow）→ 等 1.5 秒重试一次。
   * 只重试一次，第二次仍失败就把原错误抛出去（不掩盖真故障）。
   */
  /**
   * 页面通道偶发无响应时的自愈（2026-11-15 真机，第二版）。
   *
   * 第一版直接 `restoreEnvWindow()` 把窗口拉回屏幕 —— 结果祥哥看到
   * 「后台模式开着，浏览器却出现在桌面上」并当场指出（截图）。窗口不该出现在桌面。
   *
   * 现在的顺序（**都不动窗口位置**）：
   *   ① reload 当前页（重新激活内容进程，最常见的"卡死"就是内容进程被系统挂起）；
   *   ② 重新拉起这个环境（浏览器内核会把它放回原来的位置，仍然是屏幕外）；
   *   ③ 只有后台模式**关着**时才把窗口拉回来（那时候本来就该看得见）。
   */
  async _withRevealRetry(run) {
    try {
      return await run();
    } catch (e) {
      if (!isUnresponsiveError(e)) throw e;
      // ① reload
      try {
        await retryOnceOnSocketError(() => hcAxios.post(
          `${foxBase(this.base)}/browser/${encodeURIComponent(this.name)}/page/pw`,
          { chain: [{ m: 'reload' }] },
          { timeout: 60_000, validateStatus: () => true, headers: { 'Content-Type': 'application/json' } },
        ));
        await new Promise((r) => setTimeout(r, 1200));
        console.log(`  ♻️ ${this.name} 页面通道没响应 → 已 reload 再试一次（窗口位置不变）`);
        return await run();
      } catch { /* 落到下一层 */ }
      // ② 重新拉起环境（launchAndWait 内部按当前后台模式决定窗口位置）
      try {
        const { launchAndWait } = await import('./foxprofile.js');
        await launchAndWait(this.name, this.base, { readySeconds: 90, pollMs: 2000 });
        console.log(`  ♻️ ${this.name} reload 后仍无响应 → 已重新拉起环境再试一次`);
        return await run();
      } catch { /* 落到下一层 */ }
      // ③ 后台模式关着（本来就该看得见）才把窗口拉回屏幕
      let bgOn = true;
      try {
        const { readBackgroundMode } = await import('../background-mode.js');
        bgOn = readBackgroundMode(resolveDataDir());
      } catch { bgOn = true; }
      if (bgOn) throw e;   // 后台模式开着：绝不把窗口放到桌面上
      let revealed = false;
      try {
        const { restoreEnvWindow } = await import('./fox-window.js');
        revealed = !!restoreEnvWindow(this.name);
      } catch { /* ignore */ }
      if (!revealed) throw e;
      console.log(`  👁️ ${describeUnresponsive(this.name)}`);
      await new Promise((r) => setTimeout(r, 1500));
      return await run();
    }
  }

  async chain(steps) {
    const url = `${foxBase(this.base)}/browser/${encodeURIComponent(this.name)}/page/pw`;
    const doPost = async () => {
      let resp;
      try {
        resp = await retryOnceOnSocketError((fresh) => hcAxios.post(url, { chain: steps }, {
          // 45 秒就够判定"页面通道没响应"了：原来 180 秒 → 一次卡顿白耗 3 分钟
          // （2026-11-15：INS10 连续两次 `did not respond` 都等满 60 秒才进恢复分支）
          timeout: 45000,
          validateStatus: () => true,
          headers: fresh
            ? { 'Content-Type': 'application/json', Connection: 'close' }
            : { 'Content-Type': 'application/json' },
        }));
      } catch (e) {
        if (e.code === 'ECONNREFUSED') throw new Error('浏览器内核未运行（127.0.0.1:8000 连不上）');
        throw new Error(`浏览器调用失败: ${e.message}`);
      }
      if (resp.status !== 200) {
        const detail = resp.data?.detail || resp.data?.error || `HTTP ${resp.status}`;
        throw new Error(String(detail));
      }
      return resp.data;
    };
    return this._withRevealRetry(doPost);
  }

  async post(path, body) {
    const url = `${foxBase(this.base)}/browser/${encodeURIComponent(this.name)}${path}`;
    // 截图/上传/对话框也走这里：同样享受"无响应就把窗口拉回屏幕再试一次"
    return this._withRevealRetry(async () => {
      const resp = await retryOnceOnSocketError((fresh) => hcAxios.post(url, body || {}, {
        timeout: 180000,
        validateStatus: () => true,
        headers: fresh
          ? { 'Content-Type': 'application/json', Connection: 'close' }
          : { 'Content-Type': 'application/json' },
      }));
      if (resp.status !== 200) {
        throw new Error(String(resp.data?.detail || resp.data?.error || `HTTP ${resp.status}`));
      }
      return resp.data;
    });
  }

  async get(path, params) {
    const url = `${foxBase(this.base)}/browser/${encodeURIComponent(this.name)}${path}`;
    const resp = await retryOnceOnSocketError((fresh) => hcAxios.get(url, {
      params: params || {},
      timeout: 180000,
      validateStatus: () => true,
      headers: fresh ? { Connection: 'close' } : {},
    }));
    if (resp.status !== 200) {
      throw new Error(String(resp.data?.detail || resp.data?.error || `HTTP ${resp.status}`));
    }
    return resp.data;
  }
}

/** Locator 代理：累积调用链，真正执行时才发请求 */
class Locator {
  constructor(page, steps) {
    this._page = page;
    this._steps = steps;
  }

  _with(step) {
    return new Locator(this._page, [...this._steps, step]);
  }

  async _call(method, args = [], opts = null) {
    const step = { m: method, a: args };
    if (opts && Object.keys(opts).length) step.k = toKw(opts);
    const data = await this._page._client.chain([...this._steps, step]);
    this._page._touch(data);
    return data.result;
  }

  // --- 结构 ---
  first() { return this._with({ m: 'first' }); }
  last() { return this._with({ m: 'last' }); }
  nth(i) { return this._with({ m: 'nth', a: [i] }); }
  locator(sel) { return this._with({ m: 'locator', a: [String(sel)] }); }
  filter() {
    throw new Error('locator.filter() 尚未在浏览器内核通道里实现');
  }

  // --- 动作 ---
  click(opts) { return this._call('click', [], opts); }
  dblclick(opts) { return this._call('dblclick', [], opts); }
  hover(opts) { return this._call('hover', [], opts); }
  focus() { return this._call('focus'); }
  fill(text, opts) { return this._call('fill', [String(text)], opts); }
  press(key, opts) { return this._call('press', [String(key)], opts); }
  pressSequentially(text, opts) { return this._call('press_sequentially', [String(text)], opts); }
  dispatchEvent(type, eventInit) {
    return this._call('dispatch_event', eventInit === undefined ? [String(type)] : [String(type), eventInit]);
  }
  scrollIntoViewIfNeeded(opts) { return this._call('scroll_into_view_if_needed', [], opts); }
  check(opts) { return this._call('check', [], opts); }
  uncheck(opts) { return this._call('uncheck', [], opts); }
  selectOption(values, opts) { return this._call('select_option', [values], opts); }
  waitFor(opts) { return this._call('wait_for', [], opts); }

  // --- 取值（Python 侧这些方法不吃 timeout，去掉避免 TypeError） ---
  innerText() { return this._call('inner_text'); }
  textContent() { return this._call('text_content'); }
  inputValue() { return this._call('input_value'); }
  getAttribute(name) { return this._call('get_attribute', [String(name)]); }
  isVisible(opts) { return this._call('is_visible', [], opts); }
  isChecked(opts) { return this._call('is_checked', [], opts); }
  isEnabled(opts) { return this._call('is_enabled', [], opts); }
  isDisabled(opts) { return this._call('is_disabled', [], opts); }
  count() { return this._call('count'); }
  allTextContents() { return this._call('all_text_contents'); }
  evaluate(fn, arg) { return this._call('evaluate', [toScript(fn, arg)]); }

  /** 直接给 <input type=file> 塞文件 */
  async setInputFiles(filePath) {
    const sel = this._selector();
    if (!sel) throw new Error('setInputFiles 需要先用 locator(选择器) 定位');
    await this._page.uploadFile(sel, filePath);
  }

  _selector() {
    for (let i = this._steps.length - 1; i >= 0; i--) {
      if (this._steps[i].m === 'locator') return this._steps[i].a[0];
    }
    return '';
  }
}

class Keyboard {
  constructor(page) { this._page = page; }
  async press(key) {
    const d = await this._page._client.chain([{ m: 'keyboard' }, { m: 'press', a: [String(key)] }]);
    this._page._touch(d);
  }
  async type(text) {
    const d = await this._page._client.chain([{ m: 'keyboard' }, { m: 'type', a: [String(text)] }]);
    this._page._touch(d);
  }
  /** 一次性插入整段文本（一个 input 事件，富文本编辑器最认这个） */
  async insertText(text) {
    const d = await this._page._client.chain([{ m: 'keyboard' }, { m: 'insert_text', a: [String(text)] }]);
    this._page._touch(d);
  }
}

class Mouse {
  constructor(page) { this._page = page; }
  async click(x, y) {
    const d = await this._page._client.chain([{ m: 'mouse' }, { m: 'click', a: [x, y] }]);
    this._page._touch(d);
  }
  async move(x, y) {
    const d = await this._page._client.chain([{ m: 'mouse' }, { m: 'move', a: [x, y] }]);
    this._page._touch(d);
  }
}

class FoxPage {
  constructor(name, base) {
    this._client = new FoxClient(name, base);
    this._name = name;
    this._url = '';
    this._title = '';
    this._viewport = { width: 1280, height: 720 };
    this.keyboard = new Keyboard(this);
    this.mouse = new Mouse(this);
  }

  /** 每次调用后顺手刷新 url/title（发布器多处靠 page.url() 判断状态） */
  _touch(data) {
    if (!data) return;
    if (data.url) this._url = data.url;
    if (data.title) this._title = data.title;
  }

  async init() {
    const d = await this._client.chain([{ m: 'url' }]);
    if (typeof d?.result === 'string') this._url = d.result;
    try {
      const vp = await this._client.chain([{ m: 'viewport_size' }]);
      if (vp?.result?.width) this._viewport = vp.result;
    } catch (_) { /* 取不到就用默认值，只影响 debug trace */ }
  }

  // --- 导航与页面信息 ---
  async goto(url, opts = {}) {
    const body = { url: String(url), wait_until: opts.waitUntil || 'load' };
    const d = await this._client.post('/page/navigate', body);
    this._touch(d);
    return d;
  }
  url() { return this._url; }
  async title() {
    const d = await this._client.chain([{ m: 'title' }]);
    if (typeof d?.result === 'string') this._title = d.result;
    return this._title;
  }
  viewportSize() { return this._viewport; }
  async close() { /* 环境由调用方统一关闭 */ }
  async reload(opts = {}) {
    const d = await this._client.chain([{ m: 'reload', k: toKw(opts) }]);
    this._touch(d);
  }
  async content() {
    const d = await this._client.chain([{ m: 'content' }]);
    return d?.result || '';
  }

  /** 截图：给了 path 就写文件，否则返回 Buffer（与 Playwright 行为一致） */
  async screenshot(opts = {}) {
    const data = await this._client.get('/page/screenshot', {
      format: 'json',
      full_page: opts.fullPage === true,
    });
    const buf = Buffer.from(data.png_base64 || '', 'base64');
    if (opts.path) {
      const fsp = await import('fs');
      fsp.writeFileSync(opts.path, buf);
      return null;
    }
    return buf;
  }

  // --- 定位 ---
  locator(sel) { return new Locator(this, [{ m: 'locator', a: [String(sel)] }]); }
  getByText(text, opts = {}) {
    const q = opts.exact ? `text=${JSON.stringify(String(text))}` : `text=${text}`;
    return this.locator(q);
  }
  getByRole(role, opts = {}) {
    const name = opts.name ? `[name=${JSON.stringify(String(opts.name))}]` : '';
    const exact = opts.exact ? '[exact]' : '';
    return this.locator(`role=${role}${name}${exact}`);
  }
  getByTestId(id) { return this.locator(`[data-testid="${id}"]`); }

  // --- 执行 ---
  async evaluate(fn, arg) {
    // 参数必须拼进脚本里（浏览器内核的 /page/evaluate 只接受一个 script 字段），
    // 之前把 arg 当第二个位置参数传，结果是脚本拿到 undefined、读回值永远为空。
    const d = await this._client.chain([{ m: 'evaluate', a: [toScript(fn, arg)] }]);
    return d?.result;
  }

  waitForTimeout(ms) {
    // 等待期间页面状态会变，睡完顺手刷一次 url
    return sleep(ms).then(async () => {
      try {
        const d = await this._client.chain([{ m: 'url' }]);
        if (typeof d?.result === 'string') this._url = d.result;
      } catch (_) { /* 忽略 */ }
    });
  }

  // --- 对话框：由服务端按策略自动应答（客户端回调拿不到） ---
  on(event) {
    if (event === 'dialog') {
      // 兼容旧写法；真正的策略用 setDialogPolicy 控制
      this.setDialogPolicy('pre').catch(() => {});
    }
  }
  async setDialogPolicy(policy) {
    return this._client.post('/page/dialogs', { policy: String(policy || 'pre') });
  }

  // --- 文件上传 ---
  async uploadFile(selector, filePath) {
    return this._client.post('/page/upload', { input_selector: selector, file_path: filePath });
  }
  async uploadViaButton(selector, filePath) {
    return this._client.post('/page/upload', { click_selector: selector, file_path: filePath });
  }

  /**
   * **多文件**上传（Instagram 图文轮播要用：一次塞 2~20 张图）。
   *
   * 浏览器内核的 `/page/upload` 只收单个 `file_path`（它内部 `set_input_files(file_path)`），
   * 而 Playwright 的 `set_input_files` 本身是支持数组的 —— 所以走通用的 `pw` 链式调用：
   *   { m:'locator', a:[sel] } → { m:'first' } → { m:'set_input_files', a:[[f1,f2,…]] }
   * 浏览器内核的 pw 动作是 `getattr(target, member)(*args)`，数组会被原样透传。
   * 2026-11-13 实测：先写成 `page.chain(...)` → `page.chain is not a function`
   * （chain 在 `_client` 上，FoxPage 没有这个方法），所以在这里补一个公开入口。
   */
  async uploadFiles(selector, files) {
    const arr = (Array.isArray(files) ? files : [files]).filter(Boolean).map(String);
    if (!arr.length) throw new Error('uploadFiles 需要至少一个文件');
    const d = await this._client.chain([
      { m: 'locator', a: [String(selector)] },
      { m: 'first' },
      { m: 'set_input_files', a: [arr] },
    ]);
    return d?.result;
  }
}

/**
 * 打开一个浏览器内核环境，返回 Playwright 形状的 page
 * @param {string} envName 环境名（如 TK01）
 * @param {string} [base]  浏览器内核接口地址
 */
export async function openFoxPage(envName, base, opts = {}) {
  const name = String(envName || '').trim();
  if (!name) throw new Error('未配置浏览器环境名');

  // 浏览器内核夜里挂掉会让整轮发布/养号白跑（2026-10-24 事故）→ 开环境前先确认服务在跑
  await ensureFoxProfile(base);

  const profiles = await listFoxProfiles(base);
  if (!profiles.some((p) => p.name === name)) {
    const names = profiles.slice(0, 10).map((p) => p.name).join(', ');
    throw new Error(`浏览器内核里没有名为「${name}」的环境（现有: ${names || '无'}）`);
  }

  // 同 IP 只跑一个环境：发布前先收掉其它还开着的环境，避免被平台关联
  const others = await foxStopOthers(name, base);
  if (others.length) {
    console.log(`  🧹 已关闭其它还在运行的环境: ${others.join(', ')}（同 IP 只跑一个）`);
  }

  const launched = await launchAndWait(name, base);
  if (launched && launched.success === false) {
    throw new Error(launched.message || `环境 ${name} 启动失败`);
  }

  const page = new FoxPage(name, base);
  await page.init();
  /**
   * 窗口怎么处理 —— 按"要不要点页面"分两种，别再一刀切（2026-11-14 祥哥：「跑任务打开浏览器
   * 就会影响我正常操作电脑」）。
   *
   * | 场景 | 传什么 | 行为 |
   * |---|---|---|
   * | 只读任务（采集/拉资料） | `{ minimize: true }` | 最小化到任务栏（最省，但点不了页面） |
   * | 要点要点击的（发布/养号/发动机） | **不传**（默认） | 后台模式开 → **park 到屏幕外**：不挡你、点击照常 |
   * | 需要人看的（登录/扫码/改资料预览） | `{ visible: true }` | 窗口留在屏幕上 |
   *
   * 为什么不是"全部最小化"：2026-10-23 真机 A/B 实测，最小化后鼠标点击**不生效**
   * （养号点「下一条」换不了片）。park 到屏幕外没这问题 —— 窗口仍是"显示中"，
   * 点击走页面内坐标。2026-11-14 实测 park 后视频照播、点 Like 生效。
   */
  let bgMode = true;
  try {
    const { readBackgroundMode } = await import('../background-mode.js');
    const { resolveDataDir } = await import('../paths.js');
    bgMode = readBackgroundMode(resolveDataDir());
  } catch { bgMode = true; }   // 读不到配置就按"后台"处理（用户的默认期望）

  /**
   * 窗口处理的三条规则（2026-11-15 祥哥指出的一处不一致，已修正）：
   *
   *   ⚠️ 老逻辑：`opts.minimize` 一传就无条件最小化 —— 哪怕「后台模式」开关是**关**的。
   *   祥哥现场看到的：「我都没有打开开关，浏览器窗口为什么要收走」——
   *   开关显示"窗口正常显示"，养号却照样把窗口缩到任务栏（ins-warmup 里硬写了 minimize:true）。
   *
   *   现在：**开关关 = 一律不动窗口**，只有开关开时才按任务类型处理。
   *
   *   ① opts.visible（登录/扫码/改资料预览）→ 永远留在屏幕上，不受开关影响
   *   ② 后台模式关 → 什么都不做，窗口正常显示
   *   ③ 后台模式开 + opts.minimize（只读任务）→ 最小化到任务栏
   *   ④ 后台模式开 + 要点要点击的（发布/养号）→ park 到屏幕外（点击照常）
   */
  if (opts.visible) {
    /**
     * 登录/扫码这类要人看 —— 窗口必须真的在屏幕上。
     *
     * ⚠️ 2026-11-15 祥哥实测：「我关了后台模式，为什么窗口没回来」。
     * 原因是浏览器内核复用已有窗口时，窗口可能还停在 `(-32000,-32000)`
     * （上一轮被 park 过 / 看门狗 park 过），而这里只打了句"留在屏幕上"就什么都不做。
     * **现在显式 restore 一次**：不管之前在哪，先把它拉回屏幕再交给用户。
     */
    try {
      // 2026-12-06：改成 ensureRestored —— 会重试到浏览器窗口真的建出来为止，并抢前台。
      // 原来单次 restoreEnvWindow 在"进程刚起、窗口还没建好"时静默失败，
      // 于是窗口只是回到原位、压在别的窗口后面（老板：「还是我手动点才到前面的」）。
      const { ensureRestored } = await import('./fox-window.js');
      if (await ensureRestored(name)) console.log(`  👁️ ${name} 的窗口已拉到最前面（登录/需要你看着）`);
      else console.log(`  ⚠️ ${name} 的窗口没能拉到最前（可能已被关闭或权限不足），任务继续`);
    } catch (_) {
      console.log(`  👁️ ${name} 的窗口留在屏幕上（这个任务需要你看着）`);
    }
  } else if (!bgMode) {
    /**
     * 后台模式关 = 窗口必须正常显示。
     *
     * 同样要**主动 restore**：开关是刚关的，但窗口可能还停在屏幕外
     * （看门狗在关开关之前 park 的）。只喊一句"保持正常显示"是骗自己。
     */
    try {
      // 同上：改成 ensureRestored，重试到窗口出现并抢到前台（2026-12-06）
      const { ensureRestored } = await import('./fox-window.js');
      if (await ensureRestored(name)) console.log(`  🪟 ${name} 的窗口已拉到最前面（后台模式已关闭）`);
      else console.log(`  ⚠️ ${name} 的窗口没能拉到最前（可能已被关闭或权限不足），任务继续`);
    } catch (_) {
      console.log(`  🪟 ${name} 的窗口保持正常显示（后台模式已关闭）`);
    }
  } else if (opts.minimize) {
    try {
      const { minimizeEnvWindow } = await import('./fox-window.js');
      if (minimizeEnvWindow(name)) console.log(`  🗕 已把 ${name} 的窗口缩到任务栏（只读任务，不挡屏幕）`);
    } catch (_) { /* 缩不了不影响任务 */ }
  } else {
    try {
      // ensureParked：park 完复查再 park（Firefox 启动后会把窗口摆回屏幕中间，盖掉刚 park 的位置）
      const { ensureParked } = await import('./fox-window.js');
      if (await ensureParked(name)) console.log(`  🅿️ 已把 ${name} 的窗口停到屏幕外（不挡你操作，点击照常）`);
      else console.log(`  ⚠️ ${name} 窗口没能停到屏幕外（可能已被关闭），任务继续`);
    } catch (_) { /* 停不了不影响任务 */ }
  }
  return { page, name, context: null, browser: null };
}

/**
 * 关闭环境
 *
 * ⚠️ 2026-12-09 老板：「为什么有时候我好像看到同时有两个浏览器呀」——
 *   这里以前只调 `foxStop`（发个 stop 就返回），而 camoufox 主进程还要 0.5~3 秒才真退场。
 *   养号脚本关掉一个号、立刻开下一个号，上一个窗口就还挂在屏幕上 → 两个并排。
 *   改走 `closeFoxProfile`：stop → 等它从 `/browser` 消失 → 仍有残留就强杀 → 等进程数归零 → 清 parent.lock。
 */
export async function closeFoxPage(envName, base) {
  const name = String(envName || '').trim();
  if (!name) return;
  try {
    await closeFoxProfile(name, base);
  } catch (_) { /* 关闭失败不致命 */ }
}

/**
 * 接管一个「已经开着」的环境（不启动、不关闭别人）。
 * 用于需要在用户已经打开的窗口里继续操作的场景。
 */
export async function attachFoxPage(envName, base) {
  const name = String(envName || '').trim();
  if (!name) throw new Error('未指定浏览器环境名');
  const page = new FoxPage(name, base);
  await page.init();
  return { page, name, context: null, browser: null };
}
