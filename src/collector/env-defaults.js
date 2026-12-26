/**
 * 环境默认值：**新建的环境一出生就是对的**（2026-11-13 用户口径：
 * 「以后所有的新建环境 窗口 都要是一样，不要我每个都要你重复做」）
 *
 * 一个环境"看起来一致"由**两个不同来源**决定，别混：
 *
 *   ① 窗口大小 / 位置 —— 来自指纹 `fingerprint.json` 的 `screen.availWidth x availHeight`
 *      （Camoufox 开窗尺寸 = 这个值，位置恒 0,0）。
 *      改本地文件即可，`applyUniformScreen()` 负责。目标 1292x994。
 *
 *   ② **网站界面语言** —— 来自 **浏览器内核 profile 的 `locale` 字段**，
 *      不是 fingerprint.json 里的那个 locale！
 *      2026-11-13 实测教训：改了 fingerprint.json 的 `locale: zh-CN`，
 *      浏览器 `navigator.language` 还是 `en-US` —— 因为启动时用的是 profile.locale。
 *      正确做法：`PATCH /api/v1/profiles/{env}` body `{ locale: "zh-CN" }`。
 *      改完重启浏览器，`navigator.language` 变 `zh-CN`，Ins 界面变中文（关注/10小时）。
 *
 * `applyEnvDefaults()` 把这两件事一起做，调用点：
 *   · `envs:create`  —— 建完立刻设（此时环境没运行，能改）
 *   · `accounts:launch` / `envs:start` —— 启动前再复核一次（防被 Camoufox/人工改歪）
 *
 * ⚠️ 环境**运行中**不能改 locale（要不重启才生效），所以这两处都在启动前/创建后调。
 */

/**
 * 指纹语言默认值（**必须和出口 IP 地区一致**）。
 *
 * ⚠️ 2026-11-14 用户报「账号刚登录就好好的，很快就卡、然后要手机验证」——
 * 查出来一条硬伤：出口 IP 是 **US**、时区跟着 IP 也是美国，但浏览器语言被我改成了 **zh-CN**
 * （4O 那次为了让他看懂界面）。"美国用户用中文浏览器"在风控模型里是典型的伪装信号。
 * 现在指纹语言固定 **en-US**；**界面中文靠 URL 参数 `?hl=zh-cn`**（不改 Accept-Language）——
 * 实测：`navigator.language = en-US`（干净）+ `document.documentElement.lang = zh-cn`（看得懂）。
 */
export const DEFAULT_UI_LOCALE = 'en-US';

/**
 * 默认时区 —— **必须和出口 IP 地区一致**（当前代理出口是 US）。
 * 2026-11-14 补：之前只设 screen + locale，漏了时区，导致所有 Ins 环境 `timezone: null`
 * → 浏览器跟系统走 = 北京时间，配美国 IP 是矛盾信号。
 */
export const DEFAULT_TIMEZONE = 'America/Los_Angeles';

/**
 * @param {string} env 环境名
 * @param {object} opts
 * @param {string} opts.base  浏览器内核 API 地址（如 http://127.0.0.1:8000/api/v1）
 * @param {any}    opts.axios axios 实例（避免这个文件自己再 import 一份）
 * @param {string} opts.locale 目标界面语言，默认 zh-CN
 * @param {boolean} opts.onlyIfEmpty 只补空值：profile 上已经有值就不再动它（用户手填的时区/语言
 *   必须留得住 —— 每次启动都改回出厂值等于输入框白给，2026-12-17 复审 P0）
 * @param {object}  [opts.exitGeo]  这个环境当前的出口地理（`src/collector/exit-geo.js` 的返回值
 *   `{ timezone, countryCode, city, ... }`）。有它就按**真实出口**设时区，压过写死的默认值 ——
 *   2026-12-26 ipip.la「时区 -30分」的根因就是默认值写死 + 只按国家判。
 * @param {boolean} [opts.correctByExit] 出口与现存值不一致时**纠正**（而不是只补空值）。
 *   语义：手填值优先于出厂默认，但不优先于客观事实 —— 对不上说明这值已经过期（节点换了 IP），
 *   纠正同时把旧值写进 `changed`，可查可回滚。
 * @param {string|null} [opts.locale] 传 `null` = **完全不碰 locale**（启动前只想校准时区时用，
 *   免得把界面语言又按配置里的 uiLocale 改回去）。
 * @param {(env:string)=>any} opts.applyScreen 改窗口尺寸的函数（主进程传 applyUniformScreen 进来）
 * @returns {Promise<{screen:string, locale:string, changed:string[]}>}
 */
export async function applyEnvDefaults(env, opts = {}) {
  const name = String(env || '').trim();
  const out = { screen: '', locale: '', timezone: '', exitGeo: opts.exitGeo || null, changed: [] };
  if (!name) return out;
  const onlyIfEmpty = opts.onlyIfEmpty === true;
  const exitGeo = opts.exitGeo || null;
  /** 出口认识时区才算「有事实依据」，否则不能拿它去覆盖任何值 */
  const exitTz = String(exitGeo?.timezone || '').trim();

  // ① 窗口尺寸（本地指纹文件）
  try {
    if (typeof opts.applyScreen === 'function') opts.applyScreen(name);
    out.screen = '1292x994';
  } catch (_) { /* 尺寸改不了不拦后续 */ }

  // ② 界面语言（浏览器内核 profile 的 locale）
  /** 传 `null` 表示「这次不动 locale」—— 启动前校准时区时不该顺手把语言改回 uiLocale */
  const skipLocale = opts.locale === null;
  const want = skipLocale ? '' : String(opts.locale || DEFAULT_UI_LOCALE);
  try {
    const { base, axios } = opts;
    if (base && axios) {
      const list = await axios.get(`${base}/profiles`, { timeout: 15000, validateStatus: () => true });
      const me = (list.data?.profiles || []).find((p) => String(p.name) === name);
      if (me) {
        if (!skipLocale) {
          const cur = String(me.locale || '');
          if (onlyIfEmpty && cur) {
            out.locale = cur;
          } else if (cur !== want) {
            const r = await axios.patch(`${base}/profiles/${encodeURIComponent(name)}`, { locale: want }, { timeout: 30000, validateStatus: () => true });
            if (r.status < 400) {
              out.locale = want;
              out.changed.push(`locale: ${cur || '(自动)'} → ${want}`);
            }
          } else {
            out.locale = cur;
          }
        }
        /**
         * ②b 时区（2026-11-14 补 —— 漏了这一项）。
         *
         * 排查「Ins 号特别容易被要求验证」时，用浏览器打开 `/api/v1/profiles` 截图才发现：
         * TK01–TK11 都有 `"timezone": "America/Los_Angeles"`，而**所有 Ins 环境都是 `null`**。
         * 时区为空 = 浏览器跟系统走 = 北京时间（UTC+8），配上美国出口 IP —— 又一个矛盾信号，
         * 而且比语言更隐蔽（界面上完全看不出来）。
         *
         * 默认跟出口地区走（当前代理出口是 US）。以后换地区要同时改 locale + timezone。
         */
        /**
         * 优先级：调用方明确给的 timezone > **出口实测时区** > 写死的默认值。
         * 出口时区放第二，是因为它比写死的 LA 准得多，但仍让「用户手填」赢 —— 只有
         * `correctByExit` 打开时，出口才会盖过现状（那是判断现状已过期，不是抢用户输入）。
         */
        const wantTz = String(opts.timezone || exitTz || DEFAULT_TIMEZONE);
        const curTz = String(me.timezone || '');
        const lockedByExisting = onlyIfEmpty && curTz
          && !(opts.correctByExit === true && exitTz);
        if (lockedByExisting) {
          out.timezone = curTz;
        } else if (curTz !== wantTz) {
          const rt = await axios.patch(`${base}/profiles/${encodeURIComponent(name)}`, { timezone: wantTz }, { timeout: 30000, validateStatus: () => true });
          if (rt.status < 400) {
            out.timezone = wantTz;
            out.changed.push(`timezone: ${curTz || '(空)'} → ${wantTz}`);
          }
        } else {
          out.timezone = curTz;
        }
      }
    }
  } catch (_) { /* 语言改不了不拦启动 */ }

  return out;
}
