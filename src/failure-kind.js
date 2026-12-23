/**
 * 失败定性：这句话到底该怪谁？
 *
 * 2026-12-09 祥哥的真实痛点：一天 47 轮里 22 轮失败，其中「页面 150 秒都没就绪」15 次、
 * `camoufox Launch failed` 10 次 —— 全是**浏览器内核**的事，跟账号没关系。
 * 但界面上只写「❌ 账号 12 失败」，人会以为号出问题了，跑去查号、换号、甚至以为被封。
 *
 * 这里只做一件事：从失败文案里判断类别，给一句人话定性。
 * 不改任何执行流程 —— 该跳过还是跳过、该重试已经在内核层重试过了。
 */

const RULES = [
  {
    // 代理必须排在「内核」前面：`Launch failed: ProxyUnreachable` 两个特征都有，
    // 归内核会让人去查内核，实际是代理挂了（2026-12-09 测试抓到）
    kind: 'proxy',
    label: '代理不通，不是账号问题',
    re: /代理 \d+ 不通|ProxyUnreachable|proxy.*unreachable|ECONNREFUSED.*(?:1082|108[0-9])/i,
  },
  {
    kind: 'kernel',
    label: '内核故障，不是账号问题',
    // `Browser for "INS01" is still starting` —— 环境名夹在中间，别写成固定串
    re: /页面 \d+ 秒都没就绪|浏览器进程起来了|LAUNCH_FAILED|Launch failed|Failed to launch the browser process|Browser (?:for .+? )?is still starting|启动超时|浏览器内核未运行|Page\.goto|read ECONNRESET|Protocol error|Target closed/i,
  },
  {
    kind: 'account',
    label: '账号本身的问题',
    re: /未登录|已封禁|需验证|需要验证|人机验证|captcha|账号登出|登录态失效|session cookie/i,
  },
  {
    kind: 'engine',
    label: '生成环节出错',
    re: /ETIMEDOUT|edge-tts|素材|没有可采|数据不足|无法生成|ffmpeg/i,
  },
];

/**
 * @param {string} text 失败原因（可以是多行、可带 ❌ 前缀）
 * @returns {{kind: string, label: string}} 认不出时 kind='unknown'、label=''
 */
export function classifyFailure(text) {
  const t = String(text || '');
  if (!t.trim()) return { kind: 'unknown', label: '' };
  for (const r of RULES) {
    if (r.re.test(t)) return { kind: r.kind, label: r.label };
  }
  return { kind: 'unknown', label: '' };
}

/**
 * 套在逐号结论上：`❌ 批量 · 账号 12（7/16） 失败（内核故障，不是账号问题）——…`
 * 认不出就返回空串，别给用户加一句没信息量的废话。
 */
export function failureLabel(text) {
  return classifyFailure(text).label;
}
