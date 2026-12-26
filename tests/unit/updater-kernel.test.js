import test from 'node:test';
import assert from 'node:assert/strict';

import { pickKernelPids, compareVersion, pendingInstallWarning, parsePendingRecord } from '../../src/updater-kernel.js';

const INSTALL_DIR = 'C:\\Users\\testuser\\AppData\\Local\\Programs\\xnowpost';

test('pickKernelPids：只挑安装目录内的进程，别处的 python 一律不动', () => {
  const stdout = [
  '11332|C:\\Users\\testuser\\AppData\\Local\\Programs\\xnowpost\\resources\\kernel\\python\\XNOWPostCore.exe',
  '2244|C:\\Users\\testuser\\AppData\\Local\\Programs\\xnowpost\\resources\\kernel\\python\\pythonw.exe',
    '9988|C:\\Python313\\python.exe',
  '7777|C:\\Users\\testuser\\AppData\\Local\\Programs\\xnowpost-old\\resources\\kernel\\python\\python.exe',
  ].join('\r\n');
  assert.deepEqual(pickKernelPids(stdout, INSTALL_DIR), [2244, 11332]);
});

test('pickKernelPids：大小写与斜杠方向都不影响判定（Windows 路径本来就乱）', () => {
  const stdout = '1234|c:/users/TESTUSER/appdata/local/programs/XNOWPost/resources/kernel/python/python.exe';
  assert.deepEqual(pickKernelPids(stdout, INSTALL_DIR), [1234]);
});

test('pickKernelPids：拿不到可执行路径的行跳过（权限不足时宁可不杀）', () => {
  const stdout = ['5555|', '6666', '|C:\\Users\\testuser\\AppData\\Local\\Programs\\xnowpost\\a.exe', 'xxxx|C:\\a\\b.exe'].join('\n');
  assert.deepEqual(pickKernelPids(stdout, INSTALL_DIR), []);
});

test('pickKernelPids：重复行去重、按 pid 升序，空输入给空数组', () => {
  const p = `${INSTALL_DIR}\\resources\\kernel\\python\\python.exe`;
  const stdout = `900|${p}\n100|${p}\n900|${p}`;
  assert.deepEqual(pickKernelPids(stdout, INSTALL_DIR), [100, 900]);
  assert.deepEqual(pickKernelPids('', INSTALL_DIR), []);
  assert.deepEqual(pickKernelPids(undefined, INSTALL_DIR), []);
  assert.deepEqual(pickKernelPids(`100|${p}`, ''), []);
});

test('compareVersion：逐段比数字，位数不同按补零算', () => {
  assert.equal(compareVersion('1.13.176', '1.13.166'), 1);
  assert.equal(compareVersion('1.13.166', '1.13.176'), -1);
  assert.equal(compareVersion('1.13.176', '1.13.176'), 0);
  assert.equal(compareVersion('v1.13.176', '1.13.176'), 0);
  assert.equal(compareVersion('1.13', '1.13.0'), 0);
  assert.equal(compareVersion('1.14', '1.13.999'), 1);
  assert.equal(compareVersion('1.13.176-beta.2', '1.13.176'), 0);
});

test('pendingInstallWarning：下载了新版却没装上，才提示', () => {
  const msg = pendingInstallWarning('1.13.176', '1.13.166');
  assert.match(msg, /176/);
  assert.match(msg, /166/);
  assert.match(msg, /没装上/);
});

test('pendingInstallWarning：装成了 / 没下载过 / 版本倒退 都不提示', () => {
  assert.equal(pendingInstallWarning('1.13.176', '1.13.176'), null);
  assert.equal(pendingInstallWarning('1.13.176', '1.13.177'), null);
  assert.equal(pendingInstallWarning('', '1.13.166'), null);
  assert.equal(pendingInstallWarning(null, '1.13.166'), null);
});

test('pendingInstallWarning：读不到当前版本时也给一句可操作的话', () => {
  const msg = pendingInstallWarning('1.13.176', '');
  assert.match(msg, /立即安装/);
});

test('parsePendingRecord：PowerShell 写的带 BOM 文件也要能解析（B 机实测踩过的坑）', () => {
  assert.deepEqual(parsePendingRecord('\uFEFF{"version":"1.13.178","at":"2026-12-25T16:13:56+08:00"}'), {
    version: '1.13.178',
    at: '2026-12-25T16:13:56+08:00',
  });
  assert.deepEqual(parsePendingRecord('{"version":"1.13.178"}'), { version: '1.13.178', at: '' });
});

test('parsePendingRecord：空文件 / 坏 JSON / 没 version 一律当没有，不抛', () => {
  assert.equal(parsePendingRecord(''), null);
  assert.equal(parsePendingRecord('\uFEFF  '), null);
  assert.equal(parsePendingRecord('{oops'), null);
  assert.equal(parsePendingRecord('{"at":"x"}'), null);
  assert.equal(parsePendingRecord('null'), null);
  assert.equal(parsePendingRecord(undefined), null);
});
