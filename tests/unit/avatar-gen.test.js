/**
 * 头像出图的两道守门（2026-12-18）
 *
 * 1. 扩展名只认字节头，不认 provider。Pollinations 回的也可能是 webp/png，旧代码把
 *    pollinations 一律写 .jpg，落盘就是「扩展名声明 image/jpeg 但内容不是」，之后任何按
 *    content-type 读图的地方都会报错（electron/main.js:7732-7747 记的就是这个坑的后果）。
 * 2. 批量出图要能取消。中途 abort 立刻停发后续请求，已经出好的图照样带回去，
 *    返回值里 cancelled=true，而不是抛异常。
 *
 * 网络全走 mock 的 axios：不打 SiliconFlow、不打 Pollinations、不弹窗口。
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import axios from 'axios';

import { generateAvatars } from '../../src/avatar-gen.js';

/** 足够长的假 Key：过掉「16 位占位符」那道闸，但请求全被 mock 接住，不出网 */
const KEY = 'sk-unit-test-0123456789abcdef0123456789';

/** 真字节头，长度都 > 12（extOf 的判据要求这么长） */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 0x11)]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'), Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'), Buffer.from('VP8 ', 'ascii'), Buffer.alloc(8, 0x22),
]);

const orig = { post: axios.post, get: axios.get };
let http = null;
let workRoot = null;

/** 把 axios 的 post/get 换掉；bytes 可以是一个 Buffer，也可以是 (第几次) => Buffer */
function mockAxios(bytes) {
  http = { post: 0, get: 0, urls: [] };
  axios.post = async () => {
    http.post += 1;
    return { data: { images: [{ url: `https://mock.invalid/img-${http.post}.bin` }] } };
  };
  axios.get = async (url) => {
    http.get += 1;
    http.urls.push(String(url));
    return { data: typeof bytes === 'function' ? bytes(http.get) : bytes };
  };
  return http;
}

const tmpDir = (name) => {
  const dir = path.join(workRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

describe('generateAvatars 扩展名与取消', () => {
  beforeEach(() => {
    workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-gen-'));
  });

  afterEach(() => {
    axios.post = orig.post;
    axios.get = orig.get;
    http = null;
    if (workRoot) fs.rmSync(workRoot, { recursive: true, force: true });
    workRoot = null;
  });

  test('免费 AI 回 WebP 字节头 → 落盘扩展名是 .webp（不是硬写的 .jpg）', async () => {
    mockAxios(WEBP);
    // 16 位占位符 Key：keyInfo.ok=false，直接走 Pollinations 那条免费路
    const r = await generateAvatars([{ name: 'Anna' }], {
      apiKey: 'placeholder-16by',
      outDir: tmpDir('webp'),
      gapMs: 0,
      onProgress: () => {},
    });

    assert.equal(r.ok, true);
    assert.equal(r.files.length, 1);
    assert.equal(r.files[0].provider, 'pollinations');
    assert.equal(path.extname(r.files[0].file), '.webp');
    // 落盘内容就是 WebP 头部：扩展名和内容一致，读图的人才不会报错
    const head = fs.readFileSync(r.files[0].file).subarray(0, 4).toString('ascii');
    assert.equal(head, 'RIFF');
  });

  test('SiliconFlow 回 PNG 字节头 → 落盘扩展名是 .png', async () => {
    mockAxios(PNG);
    const r = await generateAvatars([{ name: 'Bob' }], {
      apiKey: KEY,
      outDir: tmpDir('png'),
      gapMs: 0,
      onProgress: () => {},
    });

    assert.equal(r.ok, true);
    assert.equal(r.files.length, 1);
    assert.equal(r.files[0].provider, 'siliconflow');
    assert.equal(path.extname(r.files[0].file), '.png');
    assert.equal(fs.readFileSync(r.files[0].file)[0], 0x89);
  });

  test('3 张中途取消：只出前 1 张、cancelled=true、onProgress 收到 start 与 cancel', async () => {
    mockAxios(PNG);
    const events = [];
    // 老板要的是「简单标记也能取消」：不带事件、只有 aborted 布尔
    const marker = { aborted: false };

    const r = await generateAvatars(
      [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
      {
        apiKey: KEY,
        outDir: tmpDir('cancel'),
        gapMs: 0,
        signal: marker,
        onProgress: (info) => {
          events.push({ ...info });
          if (info.status === 'ok' && info.index === 0) marker.aborted = true;
        },
      }
    );

    assert.equal(r.cancelled, true);
    assert.equal(r.files.length, 1, '只应该有取消前已经落地的那一张');
    assert.equal(r.files[0].index, 0);
    assert.equal(http.post, 1, '取消后不许再发下一次请求');

    const starts = events.filter((e) => e.status === 'start');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].index, 0);
    assert.equal(starts[0].total, 3);
    const last = events[events.length - 1];
    assert.equal(last.status, 'cancel');
    assert.equal(last.index, 1, '取消事件落在它没开始的那张上');
  });

  test('标准 AbortSignal 开跑前就 abort：一张不发、cancelled=true、不抛异常', async () => {
    mockAxios(PNG);
    const ac = new AbortController();
    ac.abort();

    const r = await generateAvatars([{ name: 'A' }, { name: 'B' }], {
      apiKey: KEY,
      outDir: tmpDir('pre'),
      gapMs: 0,
      signal: ac.signal,
      onProgress: () => {},
    });

    assert.equal(r.cancelled, true);
    assert.equal(r.files.length, 0);
    assert.equal(r.ok, false);
    assert.equal(r.reason, '已取消');
    assert.equal(http.post, 0);
    assert.equal(http.get, 0);
  });

  test('出图后的间隔里 abort：立刻返回，不空等满 gapMs', async () => {
    mockAxios(PNG);
    const ac = new AbortController();
    const t0 = Date.now();

    const r = await generateAvatars([{ name: 'A' }, { name: 'B' }], {
      apiKey: KEY,
      outDir: tmpDir('gap'),
      gapMs: 5000,
      signal: ac.signal,
      onProgress: (info) => {
        if (info.status === 'ok') ac.abort();
      },
    });

    const ms = Date.now() - t0;
    assert.equal(r.cancelled, true);
    assert.equal(r.files.length, 1);
    assert.ok(ms < 1500, `取消应该立刻返回，实际等了 ${ms}ms`);
  });

  test('SiliconFlow 连败 2 张后本轮不再试它，后面全走免费 AI', async () => {
    let post = 0;
    axios.post = async () => {
      post += 1;
      if (post <= 2) throw new Error('余额不足');
      return { data: { images: [{ url: 'https://cdn.mock.invalid/late.png' }] } };
    };
    axios.get = async () => ({ data: PNG });

    const r = await generateAvatars([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }], {
      apiKey: KEY,
      outDir: tmpDir('sf-giveup'),
      gapMs: 0,
      onProgress: () => {},
    });

    assert.equal(post, 2, '连败 2 张之后不许再白等一次 60 秒超时');
    assert.equal(r.files.length, 4, '4 张都要由免费 AI 补出来');
    assert.ok(r.files.every((f) => f.provider === 'pollinations'));
  });

  test('SiliconFlow 生图成功但 CDN 拉图失败 → 不算 SF 不可用，下一张照样试', async () => {
    let post = 0;
    axios.post = async () => {
      post += 1;
      return { data: { images: [{ url: 'https://cdn.mock.invalid/x.png' }] } };
    };
    axios.get = async (url) => {
      if (String(url).includes('cdn.mock.invalid')) throw new Error('502 Bad Gateway');
      return { data: PNG };
    };

    const r = await generateAvatars([{ name: 'A' }, { name: 'B' }, { name: 'C' }], {
      apiKey: KEY,
      outDir: tmpDir('cdn-fail'),
      gapMs: 0,
      onProgress: () => {},
    });

    assert.equal(post, 3, 'CDN 拉图失败不该把 SiliconFlow 判死，每张都要试一次');
    assert.equal(r.files.length, 3, '这 3 张由免费 AI 救回来');
    assert.ok(r.files.every((f) => f.provider === 'pollinations'));
  });

  test('SiliconFlow 中间失败推 sf-fail，不算这张图的终态失败', async () => {
    axios.post = async () => {
      throw new Error('余额不足');
    };
    axios.get = async () => ({ data: PNG });
    const events = [];

    const r = await generateAvatars([{ name: 'A' }], {
      apiKey: KEY,
      outDir: tmpDir('sf-status'),
      gapMs: 0,
      onProgress: (info) => events.push({ ...info }),
    });

    assert.ok(events.some((e) => e.status === 'sf-fail'), '图源失败要单独一个状态推给界面');
    assert.equal(events.filter((e) => e.status === 'fail').length, 0, '免费 AI 救回来就不该报终态失败');
    assert.equal(r.files.length, 1);
    assert.equal(r.failed.length, 0);
  });
});
