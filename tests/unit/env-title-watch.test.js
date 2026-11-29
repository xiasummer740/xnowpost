/**
 * 窗口标题看护脚本（scripts/env-title-watch.ps1）的回归测试。
 *
 * 2026-11-16 祥哥：「鼠标悬停的时候预览 分不清当前是哪个账号呀」——
 * 任务栏悬停预览只显示窗口标题，而脚本原来的正则**只认 `camoufox_data\TK\d+`**，
 * Instagram（INS08）/ YouTube（YT01）的窗口从来没被加过环境名前缀，
 * 所以悬停看到的永远是 `Instagram — Camoufox`，完全分不清是哪个号。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PS1 = path.join(ROOT, 'scripts', 'env-title-watch.ps1');

test('看护脚本认所有平台的环境名（TK / INS / YT），不能只认 TK', () => {
  const src = fs.readFileSync(PS1, 'utf-8');
  assert.match(src, /camoufox_data\\\\\(\[A-Za-z\]\{2,4\}\\d\{1,3\}\)/, '必须按"2~4 个字母 + 数字"认环境');
  assert.doesNotMatch(src, /camoufox_data\\\\\(TK\\d\+\)/, '不能再只匹配 TK');
});

test('去掉旧前缀的正则也要通用（否则标题会越加越长）', () => {
  const src = fs.readFileSync(PS1, 'utf-8');
  assert.match(src, /-replace '\^\[A-Za-z\]\{2,4\}\\d\{1,3\}\\s\*·\\s\*'/);
});

test('每 2 秒校正一次（Firefox 换标签会重写标题）', () => {
  const src = fs.readFileSync(PS1, 'utf-8');
  assert.match(src, /Start-Sleep -Seconds \$IntervalSec/);
  assert.match(src, /SetWindowTextW/);
});
