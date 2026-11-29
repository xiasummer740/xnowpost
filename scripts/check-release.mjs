#!/usr/bin/env node
/**
 * 版本落盘自检 —— `npm run release`
 *
 * 为什么需要这个（2026-11-29 事故）：
 *   安装包做到 1.11.15，而 `git tag` 停在 v1.2.18（三个月前），
 *   1.9.13 → 1.11.15 这二十几个版本的代码**一条提交都没有**，全在工作区。
 *   结果：界面上写着「当前版本 v1.11.15」，仓库里却 checkout 不到那天的代码。
 *
 * 根因不是代码，是**发版少了半个动作**：改了版本号、打了包、部署了，
 * 却没提交、没打书签（tag）。这个脚本把那半个动作变成会报错的东西。
 *
 * 规矩（三条）：
 *   1. 版本号只在 package.json 改（界面「当前版本」、安装包文件名都读它）
 *   2. 改号 = 发版，四件事一次做完：改号 → 提交 → 打 tag → 打包
 *   3. 涨哪一位：修 bug 涨最后一位；加功能涨中间一位并归零；老数据不兼容涨第一位
 *
 * 用法：
 *   npm run release            # 自检，有问题退出码 1
 *   node scripts/check-release.mjs
 *
 * 退出码：0 = 版本已落盘；1 = 没落盘（照提示做三步）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');

function git(...args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', args, {
        cwd: ROOT,
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim(),
    };
  } catch (e) {
    return {
      ok: false,
      out: String(e.stdout || '').trim(),
      err: String(e.stderr || '').trim(),
      code: typeof e.status === 'number' ? e.status : 1,
    };
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = String(pkg.version || '').trim();
const tagName = `v${version}`;

const errors = [];
const notes = [];

console.log('【版本落盘自检】');
console.log(`  package.json 里写的版本   ${version || '（空）'}`);

// ---------- 1. 版本号格式 ----------
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  errors.push(`version 不是「1.2.3」这种格式：${JSON.stringify(pkg.version)}`);
}

// ---------- 2. 当前提交 ----------
const headFull = git('rev-parse', 'HEAD');
if (!headFull.ok) {
  errors.push('拿不到当前提交 —— 这个目录不是 git 仓库，或者 git 不可用');
  report();
}
const headShort = git('rev-parse', '--short', 'HEAD').out;
console.log(`  当前提交                  ${headShort}`);

// ---------- 3. 工作区 ----------
const status = git('status', '--porcelain');
const dirty = status.ok ? status.out.split('\n').filter(Boolean) : [];
console.log(`  未提交的改动              ${dirty.length ? `${dirty.length} 个文件` : '无'}`);
if (dirty.length) {
  notes.push(`工作区还有 ${dirty.length} 个文件没提交 —— 这些改动不在任何版本里，换台机器就没了`);
}

// ---------- 4. 书签（tag）在不在 ----------
const tagRef = git('rev-parse', '-q', '--verify', `refs/tags/${tagName}`);
const hasTag = tagRef.ok;

if (!hasTag) {
  console.log(`  书签 ${tagName.padEnd(18)} 不存在`);
  errors.push(`仓库里没有 ${tagName} 这个书签 —— 这个版本号没落盘`);
} else {
  const tagCommit = git('rev-list', '-n', '1', tagName).out;
  const tagShort = tagCommit.slice(0, 7);
  const sameAsHead = tagCommit === headFull.out;
  const tagType = git('cat-file', '-t', tagName).out;
  console.log(`  书签 ${tagName.padEnd(18)} → ${tagShort}${sameAsHead ? '（就是当前提交）' : ''}`);
  if (tagType !== 'tag') {
    notes.push(`${tagName} 是轻量标签（只是个指针）—— 规范做法是 annotated：git tag -a ${tagName} -m "..."`);
  }
  if (!sameAsHead) {
    // tag 之后又往前走了多少提交
    const ahead = git('rev-list', '--count', `${tagName}..HEAD`);
    const n = ahead.ok ? Number(ahead.out) : 0;
    if (n > 0) {
      notes.push(`打了 ${tagName} 之后又提交了 ${n} 次 —— 下次发版记得把 version 往前涨一位`);
    } else {
      notes.push(`当前提交比 ${tagName} 旧 —— 你回到了旧提交上，注意别在这里改代码`);
    }
  }
}

// ---------- 5. 版本号是否落后于最新书签 ----------
const latestTag = git('tag', '--sort=-v:refname', '--list', 'v[0-9]*');
if (latestTag.ok && latestTag.out) {
  const latest = latestTag.out.split('\n')[0];
  if (latest && latest !== tagName) {
    const cmp = compareVersion(version, latest.replace(/^v/, ''));
    if (cmp < 0) {
      notes.push(`仓库里已经有更新的书签 ${latest}，而 package.json 还写着 ${version} —— 是不是忘了涨号？`);
    }
  }
}

// ---------- 汇总 ----------
report();

function report() {
  if (notes.length) {
    console.log('');
    console.log('提醒：');
    for (const n of notes) console.log(`  · ${n}`);
  }
  console.log('');
  if (errors.length) {
    console.log('❌ 这个版本还没落盘：');
    for (const e of errors) console.log(`  · ${e}`);
    console.log('');
    console.log('照这三条做完再打包（缺一条，界面上写的版本号就又是一个查不到代码的数）：');
    console.log(`  1. git add -A`);
    console.log(`  2. git commit -m "${tagName} 用一句话写这轮改了什么"`);
    console.log(`  3. git tag -a ${tagName} -m "${tagName} 同上"`);
    console.log('');
    process.exit(1);
  }
  console.log(`✅ 版本已落盘：${tagName}，代码能按这个书签找回来`);
  process.exit(0);
}

function compareVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}
