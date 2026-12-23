/**
 * TikTok 账号状态探活：逐个打开主页，判定「正常 / 已封禁 / 要验证」，写进 account-profiles.json。
 *
 * 为什么单独一个脚本（2026-12-05）：
 *   采集器里的 `scrapeProfileCounts` 已经能判「这个号不存在」，但它只在**采集那一轮**跑。
 *   用户想知道"现在 16 个号到底哪几个死了"，得等下一轮采集 —— 等到凌晨才出结果，
 *   中间定时任务还会照旧拿死号开浏览器。这个脚本是**立刻问一次**的入口。
 *
 * 判据与采集器完全一致（都走 `classifyTkAccountState` + `scrapeProfileCounts` 的文案表），
 * 不另写一套正则，否则两处会飘。
 *
 * 用法：
 *   node scripts/tk-account-probe.mjs                      # 全部 tiktok 号
 *   node scripts/tk-account-probe.mjs --accounts TK01,TK11 # 指定几个
 *   node scripts/tk-account-probe.mjs --dry                # 只判定不写盘
 */
import fs from 'fs';
import { dataPath } from '../src/paths.js';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { classifyTkAccountState, markAccountState } from '../src/account-state.js';

const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const PROFILES = dataPath('data', 'account-profiles.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const argv = process.argv.slice(2);
const argOf = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const DRY = argv.includes('--dry');
const ONLY = String(argOf('--accounts', '')).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);

/** 账号名 → 用户名。两份来源都读：env-accounts.json 是台账（按 TK01 分键），account-meta.json 是采集时记的 */
function loadUsernames() {
  const out = {};
  for (const rel of [['data', 'env-accounts.json'], ['data', 'account-meta.json']]) {
    try {
      const f = dataPath(...rel);
      if (!fs.existsSync(f)) continue;
      const j = JSON.parse(fs.readFileSync(f, 'utf-8'));
      for (const [k, v] of Object.entries(j || {})) {
        const env = String(k).trim().toUpperCase();
        const user = String((v && (v.username || v.user)) || '').replace(/^@/, '').trim();
        if (!user) continue;
        // account-meta 的键是 01/11 这种，补成 TK01
        const key = /^\d+$/.test(env) ? `TK${env}` : env;
        if (!out[key]) out[key] = user;
      }
    } catch (_) {}
  }
  return out;
}

const usernames = loadUsernames();
const targets = (ONLY.length ? ONLY : Object.keys(usernames).filter((e) => /^TK\d+$/.test(e))).sort();
if (!targets.length) {
  console.error('❌ 没找到要探活的账号（data/env-accounts.json 或 data/account-meta.json 是空的）');
  process.exit(1);
}

console.log(`🔍 探活 ${targets.length} 个号${DRY ? '（只判定，不写盘）' : ''}`);
const rows = [];

for (let i = 0; i < targets.length; i++) {
  const env = targets[i];
  const user = usernames[env] || '';
  const row = { env, user, verdict: 'unknown', why: '' };
  rows.push(row);
  if (!user) {
    row.verdict = 'unknown';
    row.why = '没有用户名（台账里没记）';
    console.log(`  ${String(i + 1).padStart(2)}/${targets.length} ${env}  ⚠️ ${row.why}`);
    continue;
  }

  let page = null;
  try {
    const opened = await openFoxPage(env, API);
    page = opened.page;
    const url = `https://www.tiktok.com/@${encodeURIComponent(user)}`;
    for (let t = 0; t < 2; t++) {
      try {
        await page.goto(url, { waitUntil: 'commit', timeout: 25000 });
        break;
      } catch (_) {
        await sleep(1500);
      }
    }
    await sleep(2500);
    // 轮询等资料卡渲染：TK11 第一次跑成 unknown 就是因为固定等 6 秒不够
    // （25 个环境的内核同时在忙，主页要 8~12 秒才出名字）。拿到名字/粉丝，
    // 或明确判出「不存在」，才停 —— 不等满就判 unknown 等于白跑一趟。
    let st = null;
    for (let t = 0; t < 14; t++) {
      await sleep(1000);
      st = await page.evaluate(() => {
        const txt = (sel) => {
          const el = document.querySelector(sel);
          return el ? String(el.textContent || '').trim() : '';
        };
        // 粉丝数优先取 SSR JSON（2026-12-20）：DOM 那个数是异步渲染的，
        // 探测时经常读到空，于是"账号活着"被判成数据缺失。
        const statFollowers = (() => {
          try {
            const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
            if (!el || !el.textContent) return '';
            const info = (((JSON.parse(el.textContent) || {}).__DEFAULT_SCOPE__ || {})['webapp.user-detail'] || {}).userInfo || {};
            const user = info.user || {};
            const uid = String(user.uniqueId || '').toLowerCase();
            const me = ((location.pathname.match(/\/@([^/?#]+)/) || [])[1] || '').toLowerCase();
            if (uid && me && uid !== me) return '';
            const s = (info.statsV2 && Object.keys(info.statsV2).length ? info.statsV2 : info.stats) || {};
            return s.followerCount === undefined || s.followerCount === null ? '' : String(s.followerCount);
          } catch (e) {
            return '';
          }
        })();
        return {
          name: txt('[data-e2e="user-title"]'),
          handle: txt('[data-e2e="user-subtitle"]').replace(/^@/, ''),
          followers: statFollowers || txt('[data-e2e="followers-count"]'),
          body: String(document.body ? document.body.innerText : '').slice(0, 1200),
        };
      });
      if (!st) continue;
      if (st.name || st.followers) break;
      if (classifyTkAccountState({ bodyText: st.body })) break;
    }

    const cls = classifyTkAccountState({ bodyText: st.body });
    if (cls === 'suspended') {
      row.verdict = 'suspended';
      row.why = '主页显示账号不存在/已封禁';
    } else if (cls === 'challenge') {
      row.verdict = 'challenge';
      row.why = '主页要求人机验证';
    } else if (st.name || st.followers) {
      row.verdict = 'ok';
      row.why = `正常（${st.name || st.handle || user}，粉丝 ${st.followers || '?'}）`;
    } else {
      row.verdict = 'unknown';
      row.why = '页面没加载出资料卡（不是封号的证据，别乱标）';
    }
  } catch (e) {
    row.verdict = 'unknown';
    row.why = `探活失败：${String(e && e.message ? e.message : e).slice(0, 70)}`;
  } finally {
    if (page) await closeFoxPage(env, API).catch(() => {});
  }

  const icon = row.verdict === 'ok' ? '✅' : row.verdict === 'suspended' ? '⛔' : row.verdict === 'challenge' ? '🔒' : '⚠️';
  console.log(`  ${String(i + 1).padStart(2)}/${targets.length} ${env}  ${icon} ${row.verdict}  ${row.why}`);

  // 只有判定明确才写盘：unknown 不动，避免一次网络抖动就把好号标死
  if (!DRY && (row.verdict === 'ok' || row.verdict === 'suspended' || row.verdict === 'challenge')) {
    const w = markAccountState(PROFILES, env, row.verdict, {
      reason: row.verdict === 'suspended' ? 'account-gone' : row.verdict === 'challenge' ? 'challenge' : 'recovered',
    });
    if (w.changed) console.log(`        ↳ 已写入状态 ${w.previous || '—'} → ${row.verdict}`);
  }
}

const stat = { ok: 0, suspended: 0, challenge: 0, unknown: 0 };
for (const r of rows) stat[r.verdict]++;
console.log(`\n📊 汇总：正常 ${stat.ok} / 已封禁 ${stat.suspended} / 要验证 ${stat.challenge} / 没判出 ${stat.unknown}`);
if (stat.suspended) {
  console.log(`⛔ 已封禁：${rows.filter((r) => r.verdict === 'suspended').map((r) => r.env).join(', ')}`);
  console.log('   这些号会自动从定时任务的养号/发布队列里剔除（scheduler 预检读同一个状态文件）。');
}
if (DRY) console.log('（--dry：没有写盘）');
