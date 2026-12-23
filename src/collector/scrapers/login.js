/**
 * 采集器页面读取与登录态检测
 *
 * 背景（P2-14）：6 个采集器里有 5 个完全没有登录检测，未登录时页面照样能扫出几个数字，
 * 于是"编造指标"被当成真实数据写进库里。这里把登录判定收敛成一处：
 * 未登录 / 被重定向到登录页 / 页面空白 → **直接抛错**，由调用方（collector）记为该账号失败。
 */

const LOGIN_URL_RE = /(\/login|\/signin|\/sign-in|\/sign_in|\/accounts\/login|\/auth\/|\/passport\/|accounts\.google\.com|\/i\/flow\/login|\/login\.php)/i;

// 强登录特征：命中一个即可判定未登录
const STRONG_LOGIN_HINTS = [
  'forgot password', '忘记密码', 'create new account', '创建新账号', '注册', '註冊', 'sign up', '免費註冊',
  'use another account', '使用其他账号', '手机号/邮箱/用户名', '手机号 / 邮箱 / 用户名',
  'continue with google', '使用 google 继续',
];

// 弱登录特征：需要同时命中两个、且页面没有仪表盘特征时才算未登录
const WEAK_LOGIN_HINTS = ['log in', 'login', 'sign in', '登录', '登入'];

// 仪表盘特征：出现这些说明确实进到了后台（用来压低误报）
const DASHBOARD_HINTS = [
  'creator center', '创作者中心', '创作者服務中心', 'studio', 'analytics', '数据概览', '數據概覽',
  'dashboard', 'overview', '仪表盘', '儀表板', 'followers', '粉丝', 'subscribers', '订阅',
  'logout', '退出登录', '退出帳號',
];

/**
 * 判断页面是否处于未登录态
 * @param {{url?: string, title?: string, text?: string}} page
 * @returns {{loggedOut: boolean, reason: string}}
 */
export function detectLoginState({ url = '', title = '', text = '' } = {}) {
  if (LOGIN_URL_RE.test(String(url))) {
    return { loggedOut: true, reason: `被重定向到登录页 ${url}` };
  }
  const hay = `${title}\n${text}`.toLowerCase();
  const strong = STRONG_LOGIN_HINTS.filter(h => hay.includes(h));
  if (strong.length) {
    return { loggedOut: true, reason: `页面出现登录/注册提示（${strong.slice(0, 3).join('/')}）` };
  }
  const weak = WEAK_LOGIN_HINTS.filter(h => hay.includes(h));
  const hasDashboard = DASHBOARD_HINTS.some(h => hay.includes(h));
  if (weak.length >= 2 && !hasDashboard) {
    return { loggedOut: true, reason: `页面出现多处登录提示（${weak.slice(0, 3).join('/')}）` };
  }
  return { loggedOut: false, reason: '' };
}

/**
 * 在页面上下文中执行：只负责把原始文本取回来。
 * 解析统一放在 Node 侧（可测试、可复用，登录判定也不该跑在页面里）。
 */
export function readPageText() {
  const text = document.body ? document.body.innerText : '';
  return {
    url: location.href,
    title: document.title,
    lines: text.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 400),
    text: text.slice(0, 100000),
  };
}

// evaluate 空结果的重试策略：页面正在跳转 / 控制通道刚就绪时，一次空读很常见，
// 立刻重试一次（1.5 秒后）基本都能拿到，比整轮白跑一个号便宜得多。
const READ_RETRY_TIMES = 1;
const READ_RETRY_DELAY_MS = 1500;

/** evaluate 的结果是不是一份可用的页面快照（浏览器内核偶尔回空对象/undefined） */
export function isUsableSnapshot(raw) {
  return Boolean(raw) && typeof raw === 'object' && Array.isArray(raw.lines);
}

async function pausePage(page, ms) {
  try {
    if (page && typeof page.waitForTimeout === 'function') {
      await page.waitForTimeout(ms);
      return;
    }
  } catch (_) { /* 等待失败不影响重试本身 */ }
  await new Promise((r) => setTimeout(r, ms));
}

// 环境根本没网时（代理/内核出问题），浏览器渲染的是 Chromium 自己的错误页，
// 标题是 "Problem loading page"，正文 0 行。以前一律报「页面内容为空 / 结构可能变化」，
// 看不出是网络的事（2026-12-05 实测：连 example.com 都打不开，日志却只说页面为空）。
const NET_ERROR_TITLE_RE = /problem loading page|this site can.?t be reached|server not found|无法访问此网站|连接已重置|响应时间过长/i;

function assertNetworkOk(raw, platform) {
  const title = String((raw && raw.title) || '').trim();
  if (!NET_ERROR_TITLE_RE.test(title)) return;
  throw new Error(`${platform} 打不开：浏览器渲染的是「${title}」——这个环境没网（代理或浏览器内核出问题），不是账号问题`);
}

/**
 * 读取仪表盘页面并做登录/加载检查
 * @param {import('playwright').Page} page
 * @param {string} platform 平台名，用于报错信息
 * @param {{retries?: number, retryDelayMs?: number}} [opts]
 */
export async function readDashboard(page, platform, opts = {}) {
  const tag = platform || '页面';
  const retries = Number.isInteger(opts.retries) ? Math.max(0, opts.retries) : READ_RETRY_TIMES;
  const delay = Number.isFinite(opts.retryDelayMs) ? Math.max(0, opts.retryDelayMs) : READ_RETRY_DELAY_MS;

  // 2026-11-03 事故：foxpw.evaluate() 是 `d?.result`，浏览器内核的 /page/evaluate
  // 只要响应里没有 result（页面正在跳转 / 控制通道刚就绪 / 脚本内部抛错被吞）就返回 undefined，
  // 于是下一行 raw.url 直接炸成 `Cannot read properties of undefined (reading 'url')`，
  // 日志里完全看不出是"读页面失败"还是"页面结构变了"。这里判空 → 重试 → 仍空则说人话。
  let raw = null;
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      console.log(`  ⚠️ ${tag} 页面读取为空，${Math.round(delay / 100) / 10} 秒后重试第 ${attempt} 次（页面可能正在跳转）...`);
      await pausePage(page, delay);
    }
    try {
      const snapshot = await page.evaluate(readPageText);
      lastError = null;
      if (isUsableSnapshot(snapshot)) {
        raw = snapshot;
        break;
      }
    } catch (e) {
      lastError = e;
    }
  }
  if (!raw) {
    const why = lastError
      ? `evaluate 报错：${lastError.message || lastError}`
      : 'evaluate 没返回结果（页面正在跳转或控制通道刚就绪）';
    throw new Error(`${tag} 页面读取为空：${why}。这不是页面结构变化，本账号本次不返回任何指标`);
  }

  const state = detectLoginState({ url: raw.url, title: raw.title, text: (raw.lines || []).join('\n') });
  if (state.loggedOut) {
    throw new Error(`${platform} 未登录：${state.reason}。为避免编造数据，本次不返回任何指标，请先在该比特环境中登录账号`);
  }
  // 登录判定之后、空页判定之前：先认出"环境没网"，别把它说成"页面结构变了"
  assertNetworkOk(raw, platform);
  if (!raw.lines || raw.lines.length < 3) {
    throw new Error(`${platform} 页面内容为空（${raw.url}），可能未加载完成或页面结构已变化`);
  }
  return raw;
}

/** 从页面文本/URL 里取 @用户名（不参与指标解析） */
export function pickAtUsername(text, url = '') {
  const m = String(text || '').match(/@([A-Za-z0-9._]{2,30})/);
  if (m) return m[0];
  const u = String(url || '').match(/@([A-Za-z0-9._]{2,30})/);
  return u ? u[0] : '';
}
