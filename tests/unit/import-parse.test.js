import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAccountText } from '../../src/import-parse.js';

/** 断言：这份文本能被完整解析成 n 行，且 issues 为空 */
function expectClean(raw, n) {
  const r = parseAccountText(raw);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.rows.length, n, `应解析出 ${n} 行，实际 ${r.rows.length}`);
  assert.equal(r.issues.length, 0, `不该有问题行：${JSON.stringify(r.issues)}`);
  return r;
}

test('长横线 ---- （买号文件最常见的写法）', () => {
  const r = expectClean('abc123----Passw0rd!----a@outlook.com----mail123----gb', 1);
  assert.deepEqual(
    { u: r.rows[0].username, p: r.rows[0].password, e: r.rows[0].email, ep: r.rows[0].emailPassword, reg: r.rows[0].region },
    { u: 'abc123', p: 'Passw0rd!', e: 'a@outlook.com', ep: 'mail123', reg: 'gb' },
  );
});

test('竖线（半角 / 全角都行）', () => {
  expectClean('abc123|Passw0rd!', 1);
  expectClean('abc123｜Passw0rd!', 1);
});

test('半角逗号', () => {
  const r = expectClean('abc123,Passw0rd!,a@outlook.com,mail123,gb', 1);
  assert.equal(r.rows[0].email, 'a@outlook.com');
});

test('全角逗号（中文输入法打的「，」）—— 旧版这里一行都读不出', () => {
  const r = expectClean('abc123，Passw0rd!，a@outlook.com，mail123，gb', 1);
  assert.equal(r.rows[0].username, 'abc123');
  assert.equal(r.rows[0].region, 'gb');
});

test('冒号（半角 / 全角）', () => {
  expectClean('abc123:Passw0rd!', 1);
  expectClean('abc123：Passw0rd!：a@outlook.com：mail123', 1);
});

test('分号', () => {
  expectClean('abc123;Passw0rd!', 1);
  expectClean('abc123；Passw0rd!；a@outlook.com', 1);
});

test('单个空格分隔（从网页复制常见）', () => {
  const r = expectClean('abc123 Passw0rd!', 1);
  assert.equal(r.rows[0].password, 'Passw0rd!');
});

test('两个横线 --', () => {
  expectClean('abc123--Passw0rd!', 1);
});

test('制表符（从 Excel 直接复制）', () => {
  const r = expectClean('abc123\tPassw0rd!\ta@outlook.com\tmail123\tgb', 1);
  assert.equal(r.rows[0].emailPassword, 'mail123');
});

test('6 列：2FA 那格留空也不串位', () => {
  const r = expectClean('abc123｜Passw0rd!｜a@outlook.com｜mail123｜｜gb', 1);
  assert.equal(r.rows[0].emailPassword, 'mail123');
  assert.equal(r.rows[0].totpSecret, '');
  assert.equal(r.rows[0].region, 'gb');
});

// 2026-12-13 老板 18 行被整行拦掉：表格导出的「邮箱、邮箱密码都空着」写法是
// `用户名|密码|||2FA密钥|地区`，连着的三个竖线是一个空列 + 一个空列。
// 旧正则是 `[|｜]+`，把 `|||` 当成**一个**分隔符吃掉，两个空列消失，
// 2FA 密钥从第 6 格窜到第 3 格 → 撞「第 3 格必须是邮箱」检查 → 整行 skipped。
test('连着的竖线=空列：邮箱两格留空、2FA 在后面，不能串位', () => {
  const r = expectClean('abc123|Passw0rd!|||SECRETXYABCDEFGH234567|gb', 1);
  assert.equal(r.rows[0].email, '');
  assert.equal(r.rows[0].emailPassword, '');
  assert.equal(r.rows[0].totpSecret, 'SECRETXYABCDEFGH234567');
  assert.equal(r.rows[0].region, 'gb');
});

test('连着的全角竖线同样保留空列', () => {
  const r = expectClean('abc123｜Passw0rd!｜｜｜SECRETXYABCDEFGH234567｜i', 1);
  assert.equal(r.rows[0].totpSecret, 'SECRETXYABCDEFGH234567');
  assert.equal(r.rows[0].region, 'i');
});

test('5 列的第 5 格是地区（gb），不是 2FA 密钥', () => {
  const r = expectClean('abc123｜Passw0rd!｜a@outlook.com｜mail123｜gb', 1);
  assert.equal(r.rows[0].region, 'gb');
  assert.equal(r.rows[0].totpSecret, '', '绝不能把 gb 存成 2FA 密钥');
});

test('3 列且第 3 格是地区码：当成地区，不当邮箱', () => {
  const r = expectClean('abc123｜Passw0rd!｜us', 1);
  assert.equal(r.rows[0].region, 'us');
  assert.equal(r.rows[0].email, '');
});

test('真正的 2FA 长串要保下来（≥16 位）', () => {
  const r = expectClean('abc123｜Passw0rd!｜a@outlook.com｜mail123｜JBSWY3DPEHPK3PXP｜gb', 1);
  assert.equal(r.rows[0].totpSecret, 'JBSWY3DPEHPK3PXP');
  assert.equal(r.rows[0].region, 'gb');
});

test('4 列「用户名｜密码｜地区｜2FA密钥」：密钥不能落到邮箱密码格', () => {
  // 2026-12-12 老板给的 12 个 TK 号就是这个形状；旧逻辑 totpSecret 为空，登录要验证码时算不出来
  const r = expectClean('demo_tk01｜ExampleOnly!｜iq｜SECRETXYABCDEFGH234567', 1);
  assert.equal(r.rows[0].region, 'iq');
  assert.equal(r.rows[0].totpSecret, 'SECRETXYABCDEFGH234567');
  assert.equal(r.rows[0].emailPassword, '', '密钥不该留在邮箱密码格里');
  assert.equal(r.rows[0].email, '');
});

test('纯小写的邮箱密码不会被当成 2FA 密钥', () => {
  const r = expectClean('abc123｜Passw0rd!｜gb｜abcdefghijklmnop', 1);
  assert.equal(r.rows[0].region, 'gb');
  assert.equal(r.rows[0].totpSecret, '', '小写长串不是密钥');
  assert.equal(r.rows[0].emailPassword, 'abcdefghijklmnop');
});

test('表头行自动跳过（不算错行）', () => {
  const r = expectClean('用户名----密码----邮箱----邮箱密码----地区\nabc123----Passw0rd!----a@outlook.com----mail123----gb', 1);
  assert.equal(r.rows[0].username, 'abc123');
});

test('注释行与空行跳过', () => {
  const r = expectClean('# 这是备注\n\n// 也是备注\nabc123----Passw0rd!', 1);
  assert.equal(r.rows[0].username, 'abc123');
});

test('文件开头带 BOM 也能读', () => {
  const r = expectClean('\uFEFFabc123----Passw0rd!', 1);
  assert.equal(r.rows[0].username, 'abc123');
});

test('密码里带了分隔符 ---- ：必须拦下来，不能悄悄切错', () => {
  const r = parseAccountText('abc123----Pas----sw0rd!');
  assert.equal(r.rows.length, 0, '不该把切断的密码当成账号导进去');
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].blocking, true);
  assert.match(r.issues[0].reason, /不像邮箱|段/);
});

test('只有用户名没密码：明确报是哪一行', () => {
  const r = parseAccountText('abc123----\nabc456----Passw0rd!');
  assert.equal(r.rows.length, 1);
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].line, 1);
  assert.equal(r.issues[0].blocking, true);
});

test('同一文件里列数不一致：能读的照读，只标记 uneven', () => {
  const r = parseAccountText('a1----p1\nb2----p2----b@x.com----m2----gb');
  assert.equal(r.rows.length, 2);
  assert.equal(r.meta.uneven, true);
  assert.equal(r.issues.length, 0, '列数不一致不算错，别把好行也拦了');
});

test('同一文件里混着两种分隔符：兜底也能读', () => {
  const r = parseAccountText('a1----p1\nb2|p2\nc3,p3');
  assert.equal(r.rows.length, 3);
});

test('空文件 / 全是注释：给出人话原因', () => {
  const r = parseAccountText('# 只有注释\n\n');
  assert.equal(r.ok, false);
  assert.match(r.message, /空文件|没有任何内容/);
});

test('完全读不出时，message 里带上第一行的原文，方便用户自己看', () => {
  const r = parseAccountText('这一行完全没有分隔符');
  assert.equal(r.ok, false);
  assert.match(r.message, /这一行完全没有分隔符/);
});

test('真实文件回归：tk账号6.txt 的 5 行（---- 版）', async () => {
  const fs = await import('node:fs');
  // 样本含真实账号，不进仓库：要跑就指路径 `set XNOW_TK_SAMPLE=D:\path\tk账号6.txt`，没设就跳过
  const f = process.env.XNOW_TK_SAMPLE || '';
  if (!fs.existsSync(f)) return;
  const r = parseAccountText(fs.readFileSync(f, 'utf8'));
  assert.equal(r.rows.length, 5);
  assert.equal(r.issues.length, 0);
  // 样本不进仓库：不写死具体值，但要求解析结果与样本首行逐格对得上，不是只判「非空」
  const firstLine = fs.readFileSync(f, 'utf8').split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#'));
  const cols = firstLine.split('----').map((x) => x.trim());
  assert.equal(r.rows[0].username, cols[0]);
  assert.match(r.rows[0].email, /^[^@\s]+@[^@\s]+\.[^@\s]+$/);
  assert.ok(cols.includes(r.rows[0].email), '邮箱应原样取自样本里的一格');
  assert.equal(r.rows[0].region, 'gb');
  assert.equal(r.meta.splitter, '长横线（如 ----）');
});
