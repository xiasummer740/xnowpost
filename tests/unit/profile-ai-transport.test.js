/**
 * 人设生成的 AI 传输层 —— 单测。
 *
 * 为什么有这一组（复审缺陷 5）：
 *   profile-gen 原来用 `openai` SDK（内部是 undici fetch）。electron\main.js:3730-3738 有实测记录：
 *   同一把 Key、同一台机器，`node` 里用 SDK 连打 5 次全通（0.4~0.9s），但在 **Electron 主进程**里
 *   必然 0.6~0.8s 就 `Premature close`（连 `/models` 这种 GET 用 axios 都正常，只有 SDK 的请求挂）。
 *   所以生成人设也必须走 axios POST `${baseURL}/chat/completions`。
 *
 * 这里起一个**真的 HTTP 服务**接住请求：既证明纯 node 下能跑通（scripts / 单测都靠这个），
 * 也从线上可观察的请求头/请求体断言「不是 SDK 发出去的」——不断言内部实现。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { generateProfiles } from '../../src/profile-gen.js';

const BUSINESS = '帮工厂做出海网站';
const API_KEY = 'sk-test-0123456789abcdef0123456789';

/** 起一个本地假网关：收到请求就记下来，交给 handler 回包 */
function startGateway(handler) {
  const reqs = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null };
      reqs.push(entry);
      handler(entry, res, reqs.length);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ reqs, baseURL: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const PERSONAS = [
  {
    name: 'Mia Ward',
    username: 'mia.ward123',
    bio: '帮工厂做出海网站，做了八年，客户的回头单最多，一单一单我自己盯。',
    personaType: 'owner',
    age: 34,
    gender: 'female',
    look: '',
    city: 'Bristol',
  },
  {
    name: 'Ryan Cole',
    username: 'ryan.cole456',
    bio: '帮工厂做出海网站这行，改稿轮数先讲清楚，交活前我自己先看两遍。',
    personaType: 'staff',
    age: 29,
    gender: 'male',
    look: '',
    city: 'Leeds',
  },
];

const ok = (res) => {
  const payload = JSON.stringify({ industry: '服务 / 咨询', personas: PERSONAS });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ model: 'deepseek-chat', choices: [{ message: { content: payload } }] }));
};

test('AI 调用走 axios POST <baseURL>/chat/completions，纯 node 下能拿到人设', async () => {
  const gw = await startGateway((_req, res) => ok(res));
  try {
    const r = await generateProfiles({ business: BUSINESS, count: 2, apiKey: API_KEY, baseURL: gw.baseURL });
    assert.equal(r.source, 'ai', `没走 AI 路径：${r.error || ''}`);
    assert.equal(r.personas.length, 2);
    assert.equal(r.industry, '服务 / 咨询');

    assert.equal(gw.reqs.length, 1, `请求次数不对：${gw.reqs.length}`);
    const [req] = gw.reqs;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/chat/completions', `打到的路径不对：${req.url}`);
    assert.equal(req.headers.authorization, `Bearer ${API_KEY}`);
    // 不是 OpenAI SDK 发的（SDK 的 UA 是 OpenAI/NodeJS/x.y.z，正是 Premature close 那条栈）
    const ua = String(req.headers['user-agent'] || '');
    assert.ok(!/^openai-nodejs/i.test(ua), `还在用 OpenAI SDK 发请求：${ua}`);
    assert.match(ua, /axios/i, `请求栈不是 axios：${ua}`);

    // 请求体口径不变：model / max_tokens / temperature / messages
    assert.equal(req.body.model, 'deepseek-chat');
    assert.equal(req.body.max_tokens, 4096);
    assert.equal(req.body.temperature, 1);
    assert.equal(req.body.response_format?.type, 'json_object');
    assert.equal(req.body.messages.length, 1);
    assert.equal(req.body.messages[0].role, 'user');
    assert.ok(req.body.messages[0].content.includes(BUSINESS), 'prompt 里没带业务');
  } finally {
    await gw.close();
  }
});

test('AI 报错时重试 1 次、按人话分类，最后落回内置词库（不抛裸错）', async () => {
  const gw = await startGateway((_req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'upstream exploded' } }));
  });
  try {
    const r = await generateProfiles({ business: BUSINESS, count: 2, apiKey: API_KEY, baseURL: gw.baseURL });
    assert.equal(gw.reqs.length, 2, `重试次数不对（应首次 + 重试 1 次）：${gw.reqs.length}`);
    assert.equal(r.source, 'preset');
    assert.equal(r.personas.length, 2, '兜底词库没补上');
    assert.ok(r.error, '错误原因要带给界面');
    // 错误文案走 describeAiError（和「测试连接」同一套），带上服务名与重试次数
    assert.match(String(r.error), /人设生成/);
    assert.match(String(r.error), /重试 1 次/);
  } finally {
    await gw.close();
  }
});
