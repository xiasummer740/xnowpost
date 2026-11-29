/** 真实链路验证：走 FoxProfile /browser/{name}/launch（即改过的 runner.py），
 *  确认 navigator.hardwareConcurrency 跟随指纹、且不同环境不同。
 *
 *  顺带做一次"改后体检"：把实际暴露的关键维度全读一遍，看还有多少是全同的。
 *  只读——不登录、不导航到平台、不动任何账号数据。
 *
 *  用法：node scripts/_fp-verify-live.mjs TK02 TK03
 */
const BASE = 'http://127.0.0.1:8000/api/v1';
const ENVS = process.argv.slice(2).filter((a) => !a.startsWith('-'));

if (!ENVS.length) {
  console.error('用法: node scripts/_fp-verify-live.mjs TK02 TK03');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, opts = {}, timeoutMs = 200000) {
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

const PROBE = `(() => {
  const n = navigator;
  const c = document.createElement('canvas');
  const g = c.getContext('webgl');
  const dbg = g && g.getExtension('WEBGL_debug_renderer_info');
  const tz = Intl.DateTimeFormat().resolvedOptions();
  return {
    cores: n.hardwareConcurrency,
    deviceMemory: n.deviceMemory === undefined ? 'undefined' : n.deviceMemory,
    ua: n.userAgent,
    platform: n.platform,
    languages: n.languages,
    screenWH: [screen.width, screen.height, screen.availWidth, screen.availHeight],
    dpr: window.devicePixelRatio,
    timeZone: tz.timeZone,
    intlLocale: tz.locale,
    webglVendor: dbg ? g.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
    webglRenderer: dbg ? g.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
    maxTouchPoints: n.maxTouchPoints,
  };
})()`;

const results = [];

for (const env of ENVS) {
  console.log(`\n========== ${env} ==========`);
  // 已经开着就先停掉，确保读到的是本次启动的结果
  const st = await call(`/browser/${env}/status`, {}, 15000);
  if (st.body?.is_running) {
    console.log('  已在运行，先停止');
    await call(`/browser/${env}/stop`, { method: 'POST' }, 30000);
    await sleep(2500);
  }

  console.log('  启动中（走 runner.py，含 pin_cpu_cores）...');
  const t0 = Date.now();
  const launched = await call(`/browser/${env}/launch?wait=true&focus=false`, { method: 'POST' }, 240000);
  console.log(`  launch: HTTP ${launched.status}  ${Math.round((Date.now() - t0) / 1000)}s  ${JSON.stringify(launched.body).slice(0, 160)}`);
  if (launched.status >= 400) {
    results.push({ env, error: `launch ${launched.status}` });
    continue;
  }

  await sleep(1200);
  const ev = await call(`/browser/${env}/page/evaluate`, {
    method: 'POST',
    body: JSON.stringify({ script: PROBE }),
  }, 60000);
  const got = ev.body?.result ?? ev.body;
  console.log('  实际读到:');
  console.log(JSON.stringify(got, null, 2).split('\n').map((l) => '    ' + l).join('\n'));
  results.push({ env, ...got });

  await call(`/browser/${env}/stop`, { method: 'POST' }, 30000);
  console.log('  已停止');
  await sleep(2000);
}

console.log('\n========== 汇总 ==========');
for (const r of results) {
  if (r.error) {
    console.log(`${r.env}: 失败 ${r.error}`);
  } else {
    console.log(`${r.env.padEnd(6)} cores=${String(r.cores).padEnd(3)} tz=${String(r.timeZone).padEnd(20)} screen=${r.screenWH?.[0]}x${r.screenWH?.[1]}  langs=${(r.languages || [])[0]}`);
  }
}

if (results.length > 1 && results.every((r) => !r.error)) {
  const cores = new Set(results.map((r) => r.cores));
  console.log(`\n核数取值 ${cores.size} 种 → ${cores.size > 1 ? '✅ 环境之间已区分开' : '❌ 仍然全同'}`);
}
