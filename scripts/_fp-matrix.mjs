/** 一次性：把全部环境的指纹关键值拉成一张表，看有多少维度是"所有环境一模一样"的。
 *  这些"全同值"就是账号之间的关联特征 —— 平台把它们串起来的依据。 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const base = 'E:\\software\\FoxProfile\\camoufox_data';
const envs = readdirSync(base, { withFileTypes: true })
  .filter((d) => d.isDirectory() && /^[A-Z]{2,5}\d+$/.test(d.name))
  .map((d) => d.name)
  .sort();

const rows = [];
for (const env of envs) {
  const p = join(base, env, 'fingerprint.json');
  if (!existsSync(p)) {
    rows.push({ env, missing: true });
    continue;
  }
  const fp = JSON.parse(readFileSync(p, 'utf8')).fingerprint || {};
  const nav = fp.navigator || {};
  const scr = fp.screen || {};
  const ua = String(nav.userAgent || '');
  rows.push({
    env,
    screen: `${scr.width}x${scr.height}`,
    avail: `${scr.availWidth}x${scr.availHeight}`,
    dpr: scr.devicePixelRatio,
    cores: nav.hardwareConcurrency,
    langs: (nav.languages || fp.languages || []).join(','),
    platform: nav.platform,
    oscpu: nav.oscpu,
    ffver: (ua.match(/Firefox\/(\d+)/) || [])[1],
    renderer: String(fp.webgl?.renderer ?? fp.gpu?.renderer ?? '-'),
    fonts: (fp.allFonts || []).length,
    voices: (fp.voices || []).length,
    mediaDevices: fp.mediaDevices === null ? 'NULL' : 'set',
    voiceLocale: fp.voiceLocale === null ? 'NULL' : 'set',
    webauthn: fp.webauthnCapabilities === null ? 'NULL' : 'set',
  });
}

const ok = rows.filter((r) => !r.missing);
console.log(`环境 ${rows.length} 个，有指纹 ${ok.length} 个\n`);

const cols = ['env', 'screen', 'dpr', 'cores', 'langs', 'ffver', 'fonts', 'voices', 'mediaDevices', 'voiceLocale', 'webauthn'];
const w = {};
for (const c of cols) w[c] = Math.max(c.length, ...ok.map((r) => String(r[c] ?? '').length));
console.log(cols.map((c) => c.padEnd(w[c])).join('  '));
console.log(cols.map((c) => '-'.repeat(w[c])).join('  '));
for (const r of ok) console.log(cols.map((c) => String(r[c] ?? '').padEnd(w[c])).join('  '));

console.log('\n=== 各维度取值个数（1 = 所有环境完全一样，是最危险的关联特征） ===');
for (const c of cols.slice(1)) {
  const uniq = new Set(ok.map((r) => String(r[c])));
  const sample = [...uniq].slice(0, 4).join(' | ');
  console.log(`  ${c.padEnd(14)} ${String(uniq.size).padStart(2)} 种   ${sample}`);
}
