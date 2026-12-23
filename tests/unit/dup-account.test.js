// 同号重复绑定判定 —— 2026-12-09 老板：「重复绑定 判断很有问题，明明没有重复」
//
// 事故形态：账号页把 TK01/TK13、TK03/TK14、TK04/TK12 三对标成「重复绑定」，
// 老板信了、删过环境。真机数据证明这三对是**六个不同的号**：
//   TK01 createTime=2024-06-12 / 脱敏邮箱 d***1@example.invalid
//   TK13 createTime=2024-07-07 / 脱敏邮箱 d***2@example.invalid
// 根因：`scripts/tk-profile-sync.mjs` 抓不到页面 @handle 时退回 config 里手填的用户名，
// 而新建环境时 config 常常是从老环境复制过来的 —— 抄来的名字被当成了真实身份。
//
// 判定用「反证法」（2026-12-10 复审后定稿）：有强判据能证明两者不同就不是同号；
// 拿不出反证才当同号（保守，宁可提醒）。只靠注册时间会漏报真重复（= 烧号），
// 所以再加一条脱敏邮箱。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDuplicateMap, describeDuplicate, platformOf, sameAccount } from '../../src/dup-account.js';

test('同一账号、注册时间一致 → 报重复（真的一个号挂两个环境）', () => {
  const m = buildDuplicateMap([
    { env: 'TK08', username: 'user-a', createTime: '2024-03-01T00:00:00.000Z', email: 'a***1@example.invalid' },
    { env: 'TK17', username: 'user-a', createTime: '2024-03-01T00:00:00.000Z', email: 'a***1@example.invalid' },
  ]);
  assert.deepEqual(m.get('TK08'), ['TK17']);
  assert.deepEqual(m.get('TK17'), ['TK08']);
});

test('用户名相同但注册时间不同 → 不报（真机 TK01/TK13 那种配置抄错）', () => {
  const m = buildDuplicateMap([
    { env: 'TK01', username: 'demo_handle_a', createTime: '2024-06-12T08:08:28.000Z', email: 'd***1@example.invalid' },
    { env: 'TK13', username: 'demo_handle_a', createTime: '2024-07-07T23:10:11.000Z', email: 'd***2@example.invalid' },
  ]);
  assert.deepEqual(m.get('TK01'), [], '注册时间不同 = 两个不同的号，不能报重复');
  assert.deepEqual(m.get('TK13'), []);
});

test('真机三对全部不该报（TK01/13、TK03/14、TK04/12）', () => {
  const rows = [
    { env: 'TK01', username: 'demo_handle_a', createTime: '2024-06-12T08:08:28.000Z', email: 'd***1@example.invalid' },
    { env: 'TK13', username: 'demo_handle_a', createTime: '2024-07-07T23:10:11.000Z', email: 'd***2@example.invalid' },
    { env: 'TK03', username: 'demo_handle_b', createTime: '2024-06-11T07:54:31.000Z', email: 'd***3@example.invalid' },
    { env: 'TK14', username: 'demo_handle_b', createTime: '2024-07-07T13:52:51.000Z', email: 'd***4@example.invalid' },
    { env: 'TK04', username: 'demo_handle_c', createTime: '2024-09-05T07:35:52.000Z', email: 'd***5@example.invalid' },
    { env: 'TK12', username: 'demo_handle_c', createTime: '2024-07-07T23:09:38.000Z', email: 'd***2@example.invalid' },
  ];
  const m = buildDuplicateMap(rows);
  for (const r of rows) assert.deepEqual(m.get(r.env), [], `${r.env} 不该被标成重复`);
});

test('一边缺注册时间，但脱敏邮箱不同 → 不报（复审①：补第二判据，别漏判也别误判）', () => {
  const m = buildDuplicateMap([
    { env: 'TK05', username: 'same', email: 'a***1@example.invalid' },
    { env: 'TK06', username: 'same', createTime: '2024-05-01T00:00:00.000Z', email: 'b***2@example.invalid' },
  ]);
  assert.deepEqual(m.get('TK05'), [], '邮箱不同 = 不同号');
  assert.deepEqual(m.get('TK06'), []);
});

test('一边缺注册时间、邮箱也缺 → 保守当同号（漏报会烧号，比误报严重）', () => {
  const m = buildDuplicateMap([
    { env: 'TK05', username: 'same' },
    { env: 'TK06', username: 'same', createTime: '2024-05-01T00:00:00.000Z' },
  ]);
  assert.deepEqual(m.get('TK05'), ['TK06']);
});

test('两边都缺判据 → 报（宁可提醒老板看一眼）', () => {
  const m = buildDuplicateMap([
    { env: 'TK07', username: 'same' },
    { env: 'TK08', username: 'same' },
  ]);
  assert.deepEqual(m.get('TK07'), ['TK08']);
});

test('用户名不同 → 互不干扰', () => {
  const m = buildDuplicateMap([
    { env: 'TK02', username: 'a', createTime: '2024-03-01T00:00:00.000Z' },
    { env: 'TK09', username: 'b', createTime: '2024-03-01T00:00:00.000Z' },
  ]);
  assert.deepEqual(m.get('TK02'), []);
  assert.deepEqual(m.get('TK09'), []);
});

test('用户名大小写/空格不同视为同一个号', () => {
  assert.equal(sameAccount({ username: 'UserName' }, { username: ' username ' }), true);
});

test('空用户名不参与判定，也不互相误报', () => {
  const m = buildDuplicateMap([
    { env: 'TK15', username: '' },
    { env: 'TK16', username: '   ' },
  ]);
  assert.deepEqual(m.get('TK15'), []);
  assert.deepEqual(m.get('TK16'), []);
});

test('三个环境挂同一个号：每个都能看到另外两个', () => {
  const base = { createTime: '2024-01-01T00:00:00.000Z', email: 'z***9@example.invalid' };
  const m = buildDuplicateMap([
    { env: 'TK01', username: 'same', ...base },
    { env: 'TK02', username: 'same', ...base },
    { env: 'TK03', username: 'same', ...base },
  ]);
  assert.deepEqual(m.get('TK01').sort(), ['TK02', 'TK03']);
  assert.deepEqual(m.get('TK02').sort(), ['TK01', 'TK03']);
});

test('describeDuplicate 说清是哪个号、在哪个环境（老板要的「指出是什么重复」）', () => {
  const s = describeDuplicate('demo_handle_a', ['TK13']);
  assert.match(s, /@demo_handle_a/);
  assert.match(s, /TK13/);
  assert.match(s, /只留一个/);
});

// 2026-12-13 老板：「明明我导入的是TK号，跟INS有啥关系呀，你咋判断的」
// 真机现场：TK49 用户名 demo_shared_handle，INS01（Instagram）的 handle 也叫 demo_shared_handle，
// 界面上 TK49 就被标了「该号也在 INS01」。两个平台各有独立命名空间，同名不是同一个人。
test('跨平台撞名不算同号：TikTok 的 TK49 和 Instagram 的 INS01 都叫 demo_shared_handle', () => {
  const m = buildDuplicateMap([
    { env: 'TK49', username: 'demo_shared_handle' },
    { env: 'INS01', username: 'demo_shared_handle' },
  ]);
  assert.deepEqual(m.get('TK49'), [], 'TikTok 和 Instagram 同名是两回事，不能标重复');
  assert.deepEqual(m.get('INS01'), []);
});

test('平台从环境名前缀推：TK/纯数字=tiktok、INS=instagram、YT=youtube', () => {
  assert.equal(platformOf({ env: 'TK01' }), 'tiktok');
  assert.equal(platformOf({ env: '02' }), 'tiktok');
  assert.equal(platformOf({ env: 'INS04' }), 'instagram');
  assert.equal(platformOf({ env: 'YT01' }), 'youtube');
  assert.equal(platformOf({ env: 'XX99' }), '');
  // 显式字段优先于前缀
  assert.equal(platformOf({ env: 'TK01', platform: 'instagram' }), 'instagram');
});

test('同平台同名照旧报重复（加平台判据不能把真重复也放过去）', () => {
  const m = buildDuplicateMap([
    { env: 'TK08', username: 'user-a' },
    { env: 'TK17', username: 'user-a' },
  ]);
  assert.deepEqual(m.get('TK08'), ['TK17']);
  assert.deepEqual(m.get('TK17'), ['TK08']);
});
