/**
 * 把 Instagram 账号的**界面显示语言**改成中文（默认简体）。
 *
 * 2026-11-13 用户口径：「浏览器都是英文的我看不懂呀，能不能在不影响账号的前提下，用中文显示呢」
 *
 * ⚠️ 关键区分（这是"不影响账号"的核心）：
 *   · **指纹的 `locale`**（环境 fingerprint.json 里，决定 Accept-Language）—— **绝对不动**。
 *     动它等于告诉 Ins「我是中文用户」，账号定位和推荐会跟着偏，做海外涨粉就白做了。
 *   · **Ins 账号自己的「显示语言」偏好**（设置页那个 `Switch Display Language`）——
 *     只影响界面文案，存在账号/浏览器本地，不改任何客户端指纹信号。
 *     这个可以放心改，随时能改回来。
 *
 * 用到的入口：`https://www.instagram.com/accounts/edit/` 页面里的
 *   `select[aria-label="Switch Display Language"]`，选项里 `zh-cn` = 中文(简体)。
 *   注意 `/accounts/language/` 是 404，别走那条。
 *
 * 用法：
 *   node scripts\ins-set-language.mjs --only INS01            # 单个号改简体中文
 *   node scripts\ins-set-language.mjs                          # 所有 Ins 号
 *   node scripts\ins-set-language.mjs --only INS01 --lang en   # 改回英文
 *   node scripts\ins-set-language.mjs --only INS01 --dry-run
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const DATA = resolveDataDir();
const CFG_PATH = path.join(DATA, 'config', 'user.json');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k.startsWith('--') ? k : `--${k}`);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] !== undefined ? String(argv[i + 1]) : d;
};

const ONLY = val('only').toUpperCase();
const LANG = (val('lang', 'zh-cn') || 'zh-cn').toLowerCase();
const DRY = has('dry-run');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/** 改显示语言：设 select 值 + 触发 React 的 change */
const SET_LANG = (lang) => {
  const sel = document.querySelector('select[aria-label="Switch Display Language"]');
  if (!sel) return { ok: false, err: '找不到语言下拉框（Switch Display Language）' };
  const before = sel.value;
  const opt = [...sel.options].find((o) => o.value === lang);
  if (!opt) {
    return { ok: false, err: `没有 ${lang} 这个选项`, options: [...sel.options].map((o) => o.value).slice(0, 60) };
  }
  sel.focus();
  /**
   * React 受控 select：直接改 .value 不会触发 onChange。
   * 用原生 setter + 冒泡 change 事件，React 的合成事件才收得到
   * （和改 bio 时"必须逐字输入"是同一类问题）。
   */
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
  setter.call(sel, lang);
  sel.dispatchEvent(new Event('input', { bubbles: true }));
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, before, after: sel.value, text: opt.text };
};

const READ_LANG = () => ({
  htmlLang: document.documentElement.lang || '',
  selectValue: (document.querySelector('select[aria-label="Switch Display Language"]') || {}).value || '',
  sample: String(document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 120),
});

function insAccounts() {
  const cfg = readJson(CFG_PATH, {});
  const list = (cfg.accounts || []).filter((a) => String(a.platform || '').toLowerCase() === 'instagram');
  if (ONLY) {
    const hit = list.filter((a) => String(a.bitEnvId || a.browserEnv || a.name).toUpperCase() === ONLY);
    if (hit.length) return hit;
    /**
     * 配置里没有这个环境也照做（2026-11-13）：
     * 用户新建环境后如果还没在「配置」里绑账号，配置里就没这条记录，
     * 但环境本身是存在的（浏览器都能开）—— 按环境名前缀认，别让他先去配置页绕一圈。
     */
    return [{ bitEnvId: ONLY, username: '', platform: 'instagram' }];
  }
  return list;
}

async function main() {
  const list = insAccounts();
  if (!list.length) {
    console.error(ONLY ? `配置里没有 ${ONLY}（或它不是 instagram 账号）` : '配置里没有 instagram 账号');
    process.exit(1);
  }
  console.log(`Ins 界面语言 → ${LANG}${DRY ? '（演练：不保存）' : ''}`);
  console.log('ℹ️ 只改账号的显示语言，指纹 locale 一个字都不动（不影响账号定位）\n');

  let ok = 0;
  for (const a of list) {
    const env = String(a.bitEnvId || a.browserEnv || a.name).toUpperCase();
    console.log(`──── ${env} @${String(a.username || '').replace(/^@/, '')} ────`);
    let page = null;
    try {
      const opened = await openFoxPage(env, API, { visible: true });
      page = opened.page;
      // 用 ?hl=en 打开设置页：确保这个下拉框本身是英文的（否则选项文字是西语/别的，不好核对）
      await page.goto('https://www.instagram.com/accounts/edit/?hl=en', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(6000);

      const before = await page.evaluate(READ_LANG).catch(() => null);
      console.log(`  改前: html lang=${before?.htmlLang || '?'} select=${before?.selectValue || '?'}`);

      if (DRY) {
        const opts = await page.evaluate((l) => {
          const sel = document.querySelector('select[aria-label="Switch Display Language"]');
          return sel ? [...sel.options].filter((o) => o.value === l).map((o) => o.text) : [];
        }, LANG).catch(() => []);
        console.log(`  🧪 演练：${LANG} 对应「${opts[0] || '找不到这个选项'}」，没有改动`);
        continue;
      }

      /**
       * 切换语言必须用 **Playwright 的 select_option**（2026-11-13 第一次翻车记录）：
       * 第一版用「原生 value setter + dispatchEvent(input/change)」——
       * 日志写着"从 en 切到 en（中文(简体)）"，下拉框根本没变，React 把值回滚了。
       * select_option 走的是真实选择事件链，React 受控组件才认。
       */
      const selSel = 'select[aria-label="Switch Display Language"]';
      let set = { ok: false, err: '' };
      try {
        await page._client.chain([
          { m: 'locator', a: [selSel] },
          { m: 'select_option', a: [LANG] },
        ]);
        const now = await page.evaluate((sel) => {
          const s = document.querySelector(sel);
          return s ? { v: s.value, t: s.options[s.selectedIndex]?.text || '' } : null;
        }, selSel).catch(() => null);
        set = { ok: !!now && now.v === LANG, before: '?', after: now?.v || '?', text: now?.t || '' };
        if (!set.ok) set.err = `select_option 之后值还是 ${now?.v || '?'}`;
      } catch (e) {
        set = { ok: false, err: String(e.message || e) };
      }
      if (!set.ok) throw new Error(`${set.err}（用 select_option 也没改成）`);
      console.log(`  已把下拉框切到 ${set.after}（${set.text}）`);
      await page.waitForTimeout(3000);

      // Ins 的语言是即时生效的（不需要 Submit）；刷新一次看 html lang 有没有真的变
      let after = null;
      for (let i = 0; i < 4; i++) {
        await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
        await page.waitForTimeout(4000);
        after = await page.evaluate(READ_LANG).catch(() => null);
        if (after && after.htmlLang.toLowerCase().startsWith(LANG.split('-')[0])) break;
        await page.waitForTimeout(2000);
      }
      console.log(`  改后: html lang=${after?.htmlLang || '?'}（页面文字: ${String(after?.sample || '').slice(0, 60)}）`);
      if (after && after.htmlLang.toLowerCase().startsWith(LANG.split('-')[0])) {
        ok += 1;
        console.log('  ✅ 界面语言已切换');
      } else {
        console.log('  ⚠️ 下拉框改了但页面语言没跟着变 —— 可能 Ins 还要在别处确认，或者被 IP 地区覆盖');
      }
    } catch (e) {
      console.log(`  ❌ ${String(e.message || e)}`);
    } finally {
      if (page) { try { await closeFoxPage(env, API); } catch { /* ignore */ } }
    }
    console.log('');
  }
  console.log(`\n成功 ${ok}/${list.length}`);
  process.exit(ok === list.length ? 0 : (ok === 0 ? 1 : 3));
}

const isMain = process.argv[1] && process.argv[1].includes('ins-set-language');
if (isMain) {
  main().catch((e) => {
    console.error('\n❌ 失败:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}

export { SET_LANG, READ_LANG };
