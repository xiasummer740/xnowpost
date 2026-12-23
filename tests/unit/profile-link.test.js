/**
 * 主页外链解析守卫（2026-12-21）
 *
 * TikTok 主页上的外链被平台包了一层跳转页（tiktok.com/link/v2?target=…），
 * 抓到的是跳转地址而不是老板要的那个网站；这一层解包不写清楚，
 * 「改资料」里填进去的链接到主页读回时永远对不上，每次保存都误报失败。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrapTkLink, isExternalLink, externalLinkOf } from '../../src/profile-link.js';

test('普通 https 原样返回', () => {
  assert.equal(unwrapTkLink('https://example.com/a?b=1'), 'https://example.com/a?b=1');
});

test('TikTok 跳转页解出真实地址', () => {
  const wrapped = 'https://www.tiktok.com/link/v2?target=https%3A%2F%2Fexample.com%2Fshop%3Fid%3D7&checksum=abc';
  assert.equal(unwrapTkLink(wrapped), 'https://example.com/shop?id=7');
});

test('相对跳转（只有路径）也能解', () => {
  assert.equal(unwrapTkLink('/link/v2?target=https%3A%2F%2Fexample.com%2F'), 'https://example.com/');
});

test('双重编码解到最后一层', () => {
  const twice = 'https://www.tiktok.com/link/v2?target=https%253A%252F%252Fexample.com%252Fa%253Fb%253D1';
  assert.equal(unwrapTkLink(twice), 'https://example.com/a?b=1');
});

test('Instagram 跳转（l.instagram.com/?u=）也认', () => {
  assert.equal(unwrapTkLink('https://l.instagram.com/?u=https%3A%2F%2Fexample.com%2Fx'), 'https://example.com/x');
  assert.equal(unwrapTkLink('/l.php?u=https%3A%2F%2Fexample.com%2Fy'), 'https://example.com/y');
});

test('空串 / 非法 / 非 http 都返回空串', () => {
  assert.equal(unwrapTkLink(''), '');
  assert.equal(unwrapTkLink(null), '');
  assert.equal(unwrapTkLink('   '), '');
  assert.equal(unwrapTkLink('javascript:alert(1)'), '');
  assert.equal(unwrapTkLink('not a url at all'), '');
});

test('站内链接被过滤掉', () => {
  assert.equal(isExternalLink('https://www.tiktok.com/@someone'), false);
  assert.equal(isExternalLink('https://tiktok.com/@someone'), false);
  assert.equal(isExternalLink('https://www.tiktokv.com/x'), false);
  assert.equal(isExternalLink('https://example.com'), true);
  assert.equal(isExternalLink('http://example.com/shop'), true);
  assert.equal(isExternalLink(''), false);
  assert.equal(isExternalLink('ftp://example.com'), false);
});

test('externalLinkOf：解包后仍指向站内就算没有链接', () => {
  assert.equal(
    externalLinkOf('https://www.tiktok.com/link/v2?target=https%3A%2F%2Fexample.com%2Fshop'),
    'https://example.com/shop',
  );
  assert.equal(
    externalLinkOf('https://www.tiktok.com/link/v2?target=https%3A%2F%2Fwww.tiktok.com%2F%40someone'),
    '',
  );
  assert.equal(externalLinkOf(''), '');
});
