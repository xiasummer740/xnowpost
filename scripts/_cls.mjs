import fs from 'node:fs';
import path from 'node:path';
import { classifySession } from '../src/output-scan.js';

const root = path.join(process.env.APPDATA, 'xnowpost', 'output');
const targets = [
  ['pm_1216', 'TK03'],
  ['pm_1226', 'TK05'],
  ['pm_1240', 'TK08'],
  ['pm_1253', 'TK09'],
  ['pm_1253', 'TK05'],
];
const dateDir = '2026-11-21';
console.log('会话      环境   判定                        .published  FAILED  说明');
console.log('-'.repeat(110));
for (const [s, env] of targets) {
  const dir = path.join(root, dateDir, s);
  if (!fs.existsSync(dir)) { console.log(`${s.padEnd(9)} ${env}  目录不存在`); continue; }
  const files = fs.readdirSync(dir);
  const readJson = (n) => {
    const p = path.join(dir, n);
    if (!fs.existsSync(p)) return null;
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { __broken: true }; }
  };
  const published = readJson('.published');
  const failed = readJson('FAILED');
  const v = classifySession({ files, published, failed });
  const pub = fs.existsSync(path.join(dir, '.published')) ? '有' : '无';
  const fail = fs.existsSync(path.join(dir, 'FAILED')) ? '有' : '无';
  console.log(
    `${s.padEnd(9)} ${env}  ${(v.action + '/' + v.reason).padEnd(26)}  ${pub.padEnd(3)}        ${fail.padEnd(3)}     ${v.detail || ''}`,
  );
}
