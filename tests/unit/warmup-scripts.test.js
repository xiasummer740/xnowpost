/**
 * 「平台 → 养号脚本」映射表测试（src/warmup-scripts.js）。
 *
 * 2026-11-15 的真实 bug：调度器写死 `platform === 'instagram' ? ins : tk` ——
 * YouTube 的养号闹钟会被拿去跑 **TikTok 养号**（YT01 去刷 TikTok 推荐页，跑完还说自己成功）。
 * 这里钉住三件事：
 *   1. 三个平台各自指向**自己的**脚本；
 *   2. 表里的脚本文件都真的存在（打包漏文件 / 改名后这里会先红）；
 *   3. 没接的平台返回空串（调用方据此"明确跳过"），绝不回落。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WARM_SCRIPTS, warmScriptFor, warmScriptExists } from '../../src/warmup-scripts.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('每个平台指向自己的养号脚本（不能互相顶替）', () => {
  assert.equal(warmScriptFor('tiktok'), 'scripts/tk-warmup.mjs');
  assert.equal(warmScriptFor('instagram'), 'scripts/ins-warmup.mjs');
  assert.equal(warmScriptFor('youtube'), 'scripts/yt-warmup.mjs');
  assert.equal(warmScriptFor('YouTube'), 'scripts/yt-warmup.mjs', '大小写不敏感');
});

test('没接养号的平台返回空串（调度器据此跳过，不回落 TikTok）', () => {
  assert.equal(warmScriptFor('facebook'), '');
  assert.equal(warmScriptFor('x'), '');
  assert.equal(warmScriptFor(''), '');
  assert.equal(warmScriptFor(undefined), '');
});

test('映射表里的脚本文件都真实存在', () => {
  for (const [platform, script] of Object.entries(WARM_SCRIPTS)) {
    assert.ok(warmScriptExists(script, ROOT), `${platform} 的养号脚本不存在：${script}`);
  }
});

test('YouTube 养号脚本里必须有"只在播才算数"的判据（别把白屏当看过）', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'scripts/yt-warmup.mjs'), 'utf-8');
  assert.match(src, /judgePlaying/, '必须用 judgePlaying 判断真在播');
  assert.match(src, /platform: 'youtube'/, '证据里要带 platform 字段');
  assert.match(src, /-youtube\.json/, '证据文件名要带 -youtube（和 tiktok/instagram 分开）');
  assert.match(src, /results,/, '证据里要写 results（账号页健康体检读的就是它）');
});

/**
 * Instagram 养号的"当前这条视频"必须按**视口**挑（2026-11-15 真机事故）：
 * Reels 同时挂着 3~6 个 video，CSS 全都可见、只是位置在视口外；
 * 按 CSS 可见性挑会去点旁边那条 → currentTime 永远是 0 → 白耗 20 秒后报
 * 「Reels 第一条没能播放」（INS10 那轮就这么白耗了 4 分钟，单独探针同一条视频是能播的）。
 */
test('Instagram 养号必须按视口挑 video（不能只看 CSS 可见性）', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'scripts/ins-warmup.mjs'), 'utf-8');
  assert.match(src, /inViewport/, 'READ_STATE / ensurePlaying 里要用视口判断');
  assert.match(src, /innerWidth[\s\S]{0,80}innerHeight/, '视口判断要真的比较窗口宽高');
});

/**
 * 打包白名单守卫（2026-11-15 审计发现的真 bug）：
 * `scripts/yt-warmup.mjs` 被调度器 spawn，但 `electron-builder.yml` 的 files 段没列它
 * —— 开发态能跑，装出来的包里根本没有这个文件，定时 YouTube 养号会 ENOENT。
 * 这里从**源码**直接对着 yml 的 files 段核，加平台时漏一行就会红。
 */
test('每个养号脚本都在 electron-builder.yml 的 files 白名单里（否则打包后 ENOENT）', async () => {
  const fs = await import('node:fs');
  const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf-8');
  // 只取 files 段：asarUnpack 里的 `scripts/**` 不能算"已列出"（这正是当初漏检的原因）
  const filesBlock = yml.split(/^extraResources:/m)[0];
  for (const [platform, script] of Object.entries(WARM_SCRIPTS)) {
    assert.ok(
      new RegExp(`^\\s*-\\s*"?${script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"?\\s*$`, 'm').test(filesBlock),
      `${platform} 的养号脚本 ${script} 没进 electron-builder.yml 的 files 段`,
    );
  }
});
