/** 复核 voiceCount=0 是不是时序问题：等 voiceschanged 再读。
 *  只读，直接对已在运行的环境 evaluate。
 *  用法：node scripts/_fp-probe-voices.mjs TK06
 */
const BASE = 'http://127.0.0.1:8000/api/v1';
const ENV = process.argv[2] || 'TK06';

async function call(path, opts = {}, timeoutMs = 120000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(BASE + path, {
      ...opts,
      signal: ac.signal,
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: res.status, body };
  } finally {
    clearTimeout(t);
  }
}

const SCRIPT = `(async () => {
  const out = { t0: speechSynthesis.getVoices().length };

  // 等 voiceschanged（最多 6 秒），或轮询到有值
  const changed = new Promise((resolve) => {
    let done = false;
    speechSynthesis.addEventListener('voiceschanged', () => {
      if (!done) { done = true; resolve('event'); }
    }, { once: true });
    setTimeout(() => { if (!done) { done = true; resolve('timeout'); } }, 6000);
  });
  await changed;

  for (let i = 0; i < 6; i++) {
    const vs = speechSynthesis.getVoices();
    if (vs.length) break;
    await new Promise((r) => setTimeout(r, 800));
  }

  const vs = speechSynthesis.getVoices();
  out.finalCount = vs.length;
  out.list = vs.map(v => ({ name: v.name, lang: v.lang, local: v.localService, def: v.default }));
  out.speechSynthesisExists = typeof speechSynthesis !== 'undefined';
  return out;
})()`;

const ev = await call(`/browser/${ENV}/page/evaluate`, { method: 'POST', body: JSON.stringify({ script: SCRIPT }) }, 90000);
console.log(JSON.stringify(ev.body?.result ?? ev.body, null, 2));
