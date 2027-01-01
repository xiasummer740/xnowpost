/**
 * 首页运行卡「现在养到第几个号、还有多久」（electron/lib/warmup-progress.js）。
 *
 * 样本直接抄 A 机 2027-01-01 22:36~22:43 真实调度日志
 * （`.tmp/A-0101-2236/A-scheduler-tail.txt`，只截了用得到的行）。
 * 老板原话「看不到当前执行哪个账号」—— 这些行以前只躺在日志页里。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWarmupProgress } from '../../electron/lib/warmup-progress.js';

const at = (s) => new Date(s.replace(' ', 'T')).getTime();

const TK_TAIL = [
  '[2027-01-01 22:36:00] 🚀 养号 0101·22:36·养号 任务开始（超时预算 67380s）',
  '[2027-01-01 22:36:05] ═══ TikTok 自动养号 ═══',
  '[2027-01-01 22:36:05] 账号 56 个（串行，同一时刻只开一个环境）：TK01 → TK02 → TK03',
  '[2027-01-01 22:36:05] 每号随机 8~15 分钟',
  '[2027-01-01 22:36:05] 节奏：号之间歇 45~120 秒',
  '[2027-01-01 22:36:05] 🎲 TK01 这次养 9 分钟',
  '[2027-01-01 22:36:05] 🏃 TK01 开始养号（9 分钟，预算：赞≤2 藏≤1 关注≤1）',
  '[2027-01-01 22:36:06] 🪟 TK01 的窗口已拉到最前面（后台模式已关闭）',
  '[2027-01-01 22:43:19] ▶️ 第 21 条 「b6ad36e242f」：看 14 秒（还剩约 2 分钟）',
];

test('TK 第一轮：账号 TK01、第 1/56、当前号还剩 2 分钟、整轮到不了今天', () => {
  const p = parseWarmupProgress(TK_TAIL, at('2027-01-01 22:43:19'));
  assert.ok(p, '这是养号日志，必须解析出进度');
  assert.equal(p.account, 'TK01');
  assert.equal(p.index, 1);
  assert.equal(p.total, 56);
  assert.equal(p.doneCount, 0);
  assert.equal(p.plannedSec, 540, '单号时长取 🏃 行的 9 分钟');
  assert.equal(p.curFinished, false);
  assert.equal(p.elapsedSec, 439, '整轮从 🚀 那行算起（22:36:00 → 22:43:19）');
  assert.equal(p.curElapsedSec, 434, '当前号从 🏃 那行算起（22:36:05 → 22:43:19）');
  assert.ok(p.percent >= 1 && p.percent <= 2, `刚开第一个号，百分比应该是个位数：${p.percent}`);
  // 剩 2 分钟 + 后面 55 个号各 11.5 分钟 + 间隔 ~83 秒
  assert.ok(p.etaSec > 40000 && p.etaSec < 46000, `整轮 ETA 该在 11 小时级：${p.etaSec}`);
  assert.match(p.etaText, /^约 .+ · \d{2}:\d{2} 左右$/);
});

test('TK 第二个号：跑完 TK01 就跳到 2/56，已完成数 +1', () => {
  const lines = [
    ...TK_TAIL,
    '[2027-01-01 22:45:33] ✅ TK01 看了 173 条（真播 170 条，共 2531 秒）· 赞2 藏1',
    '[2027-01-01 22:46:40]   😴 歇 67 秒再开下一个号（避免两个号紧挨着活动）',
    '[2027-01-01 22:47:47] 🏃 TK02 开始养号（12 分钟，预算：赞≤2 藏≤1 关注≤1）',
  ];
  const p = parseWarmupProgress(lines, at('2027-01-01 22:50:00'));
  assert.equal(p.account, 'TK02');
  assert.equal(p.index, 2);
  assert.equal(p.doneCount, 1);
  assert.equal(p.plannedSec, 720);
  // 新号还没有「还剩约」行 → 用计划时长减已用（720 - 133）
  assert.equal(p.curElapsedSec, 133);
});

test('YT 单号一轮：一个号跑完 = 100%，不会再算「还剩 55 个号」', () => {
  const lines = [
    '[2027-01-01 21:58:00] 🚀 养号 0101·21:58·养号 任务开始（超时预算 67380s）',
    '[2027-01-01 21:58:05] 账号 1 个（串行，同一时刻只开一个环境）：YT01',
    '[2027-01-01 21:58:05] 每号随机 8~15 分钟',
    '[2027-01-01 21:58:05] 🏃 YT01 开始养号（8 分钟，预算：赞≤2 订阅≤1）',
    '[2027-01-01 22:00:05] ⚠️ YT01 看了 6 条（真播 0 条，共 0 秒）· 无动作',
  ];
  const p = parseWarmupProgress(lines, at('2027-01-01 22:00:30'));
  assert.equal(p.account, 'YT01');
  assert.equal(p.total, 1);
  assert.equal(p.curFinished, true);
  assert.equal(p.percent, 100);
  assert.equal(p.etaSec, 0);
  assert.equal(p.etaText, '即将结束');
});

test('INS 形态：`Instagram 养号：2 个号` + `──── INS04 @x 养号 8 分钟`', () => {
  const lines = [
    '[2027-01-01 21:24:00] 🚀 养号 0101·21:24·养号 任务开始（超时预算 7200s）',
    '[2027-01-01 21:24:03] Instagram 养号：2 个号',
    '[2027-01-01 21:24:20] ──── INS04 @xia 养号 8 分钟（预算 赞≤2 关注≤1 视频≤40）────',
  ];
  const p = parseWarmupProgress(lines, at('2027-01-01 21:26:20'));
  assert.equal(p.account, 'INS04');
  assert.equal(p.index, 1);
  assert.equal(p.total, 2);
  assert.equal(p.plannedSec, 480);
});

test('点了「停止这一轮」：stopped=true，界面能据此改口', () => {
  const lines = [
    ...TK_TAIL,
    '[2027-01-01 22:44:02] ⏹️ 收到停止：当前号已养完，剩下的 55 个号这轮不养了（TK02, TK03）',
  ];
  const p = parseWarmupProgress(lines, at('2027-01-01 22:44:30'));
  assert.equal(p.stopped, true);
});

test('只点了「温和停」还没收尾：stopped=false（当前号还在跑，卡片别提前消失）', () => {
  const lines = [
    ...TK_TAIL,
    '[2027-01-01 22:44:02] ⏹️ 收到「停止这一轮」：养号 0101·22:36·养号（PID 10184）—— 当前这个号跑完就停，后面排队的 96 个全部清掉',
  ];
  const p = parseWarmupProgress(lines, at('2027-01-01 22:44:30'));
  assert.equal(p.stopped, false);
});

test('硬停（`⏹️ 已停止（PID …）`）→ stopped=true', () => {
  const lines = [...TK_TAIL, '[2027-01-01 22:44:02] ⏹️ 已停止（PID 9892），浏览器一起关掉了'];
  assert.equal(parseWarmupProgress(lines, at('2027-01-01 22:44:30')).stopped, true);
});

test('排队项被清掉（`⏹️ 「…」还在排队就被停止清掉了`）不算整轮停', () => {
  const lines = [...TK_TAIL, '[2027-01-01 22:44:02] ⏹️ 「养号 0101·23:36·养号」还在排队就被停止清掉了 —— 这一轮不跑'];
  assert.equal(parseWarmupProgress(lines, at('2027-01-01 22:44:30')).stopped, false);
});

test('批量任务（没有 `账号 N 个（串行`）→ 返回 null，不抢批量解析的活', () => {
  const lines = [
    '[2027-01-01 21:02:32] 🚀 批量 · 账号 05（5/11） 任务开始（超时预算 2700s）',
    '[2027-01-01 21:05:50] ✅ 批量 · 账号 05（5/11） 完成',
  ];
  assert.equal(parseWarmupProgress(lines, Date.now()), null);
});

test('日志里根本没有起跑行 → null（别拿上一轮的残留冒充现在）', () => {
  assert.equal(parseWarmupProgress(['[2027-01-01 22:00:00] 随便一行'], Date.now()), null);
  assert.equal(parseWarmupProgress([], Date.now()), null);
  assert.equal(parseWarmupProgress(null, Date.now()), null);
});

test('只截到尾巴（起跑行在窗口外/上一轮）时，认最后一轮', () => {
  const lines = [
    '[2027-01-01 12:00:00] 🚀 养号 1228·12:04·养号 任务开始（超时预算 67380s）',
    '[2027-01-01 12:00:05] 账号 2 个（串行，同一时刻只开一个环境）：TK01 → TK02',
    '[2027-01-01 12:00:05] 🏃 TK01 开始养号（9 分钟，预算：赞≤2）',
    '[2027-01-01 12:10:00] ✅ TK01 看了 100 条（真播 98 条，共 900 秒）· 赞1',
    '[2027-01-01 20:00:00] 🚀 养号 0101·20:00·养号 任务开始（超时预算 67380s）',
    '[2027-01-01 20:00:05] 账号 2 个（串行，同一时刻只开一个环境）：TK01 → TK02',
    '[2027-01-01 20:00:05] 🏃 TK01 开始养号（8 分钟，预算：赞≤2）',
  ];
  const p = parseWarmupProgress(lines, at('2027-01-01 20:01:00'));
  assert.equal(p.label, '养号 0101·20:00·养号');
  assert.equal(p.doneCount, 0, '上一轮那个 ✅ 不许算进这一轮的完成数');
  assert.equal(p.index, 1);
});
