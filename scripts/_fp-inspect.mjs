/** 一次性：把 camoufox 生成的 fingerprint.json 维度摊开看。
 *  PowerShell 的 ConvertFrom-Json 会因大小写键冲突失败（WebkitAlignItems / webkitAlignItems），所以用 node。 */
import { readFileSync, existsSync } from 'node:fs';

const base = 'E:\\software\\FoxProfile\\camoufox_data';
const targets = ['TK01', 'TK05', 'TK11'];

for (const env of targets) {
  const p = `${base}\\${env}\\fingerprint.json`;
  if (!existsSync(p)) {
    console.log(`${env}: 没有 fingerprint.json`);
    continue;
  }
  const j = JSON.parse(readFileSync(p, 'utf8'));
  const fp = j.fingerprint || {};
  console.log(`\n=== ${env}  os=${j.os || '(空)'}  ${(Object.keys(fp).length)} 个顶层维度 ===`);
  for (const [k, v] of Object.entries(fp)) {
    let kind;
    if (Array.isArray(v)) kind = `数组(${v.length})`;
    else if (v && typeof v === 'object') kind = `对象(${Object.keys(v).length} 键)`;
    else kind = JSON.stringify(v);
    console.log(`  ${k.padEnd(26)} ${kind}`);
  }
  const nav = fp.navigator || {};
  const scr = fp.screen || {};
  console.log(`  --- 关键值 ---`);
  console.log(`  ua              ${String(nav.userAgent || '').slice(0, 90)}`);
  console.log(`  platform        ${nav.platform}`);
  console.log(`  oscpu           ${nav.oscpu}`);
  console.log(`  screen          ${scr.width}x${scr.height}  avail=${scr.availWidth}x${scr.availHeight}  dpr=${scr.devicePixelRatio}`);
  console.log(`  colorDepth      ${scr.colorDepth}`);
  console.log(`  hardwareConcurrency ${nav.hardwareConcurrency}`);
  console.log(`  deviceMemory    ${nav.deviceMemory}`);
  console.log(`  languages       ${JSON.stringify(nav.languages)}`);
  console.log(`  webgl.vendor    ${fp.webGl?.vendor ?? fp.webgl?.vendor ?? '-'}`);
  console.log(`  webgl.renderer  ${fp.webGl?.renderer ?? fp.webgl?.renderer ?? '-'}`);
  const fontKeys = Object.keys(fp).filter((k) => /font/i.test(k));
  console.log(`  字体相关键      ${fontKeys.join(', ') || '（无）'}`);
  const webrtcKeys = Object.keys(fp).filter((k) => /rtc|webrtc/i.test(k));
  console.log(`  WebRTC 相关键   ${webrtcKeys.join(', ') || '（无）'}`);
  const voiceKeys = Object.keys(fp).filter((k) => /voice|audio/i.test(k));
  console.log(`  音频相关键      ${voiceKeys.join(', ') || '（无）'}`);
}
