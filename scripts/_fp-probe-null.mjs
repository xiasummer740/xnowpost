/** 真实链路探针：查 mediaDevices / voiceLocale / canvas / audio 这几个
 *  "指纹里是 null" 的维度，在页面里实际暴露成什么。
 *
 *  mediaDevices:null 可能只是 fingerprint.json 没存这个字段（真实值由 camoufox
 *  的 config 键在浏览器侧生成），也可能真的是空 —— 只有页面里读一次才知道。
 *
 *  只读，不登录，不导航到平台。
 *  用法：node scripts/_fp-probe-null.mjs TK04
 */
const BASE = 'http://127.0.0.1:8000/api/v1';
const ENV = process.argv[2] || 'TK04';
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

// 异步函数体：camoufox 的 evaluate 支持 await
const SCRIPT = `(async () => {
  const out = {};

  // 1. 媒体设备
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    out.deviceCount = devs.length;
    out.devices = devs.map(d => ({ kind: d.kind, label: d.label || '(空)', groupId: d.groupId || '(空)' }));
  } catch (e) {
    out.devicesError = String(e);
  }

  // 2. 语音合成列表
  try {
    const vs = speechSynthesis.getVoices();
    out.voiceCount = vs.length;
    out.voiceSample = vs.slice(0, 4).map(v => v.name + ' / ' + v.lang);
  } catch (e) {
    out.voicesError = String(e);
  }

  // 3. Canvas 指纹（同一环境每次启动应一致；不同环境应不同）
  try {
    const c = document.createElement('canvas');
    c.width = 220; c.height = 40;
    const ctx = c.getContext('2d');
    ctx.textBaseline = 'top';
    ctx.font = '14px Arial';
    ctx.fillStyle = '#f60';
    ctx.fillRect(0, 0, 100, 20);
    ctx.fillStyle = '#069';
    ctx.fillText('XNOW指纹探针', 2, 2);
    out.canvasHash = c.toDataURL().slice(-48);
  } catch (e) {
    out.canvasError = String(e);
  }

  // 4. Audio 指纹
  try {
    const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ac = new AC(1, 44100, 44100);
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 10000;
    const comp = ac.createDynamicsCompressor();
    osc.connect(comp);
    comp.connect(ac.destination);
    osc.start(0);
    const buf = await ac.startRendering();
    const data = buf.getChannelData(0);
    let sum = 0;
    for (let i = 4500; i < 5000; i++) sum += Math.abs(data[i]);
    out.audioSum = sum.toFixed(10);
  } catch (e) {
    out.audioError = String(e);
  }

  // 5. WebAuthn 可用性
  out.hasPublicKeyCredential = typeof window.PublicKeyCredential !== 'undefined';
  out.hasCredentialsApi = !!(navigator.credentials && navigator.credentials.create);

  // 6. 插件 / mimeTypes
  out.pluginCount = navigator.plugins ? navigator.plugins.length : -1;
  out.mimeTypeCount = navigator.mimeTypes ? navigator.mimeTypes.length : -1;

  return out;
})()`;

console.log(`环境: ${ENV}`);
const st = await call(`/browser/${ENV}/status`, {}, 15000);
if (st.body?.is_running) {
  // 已经开着就直接用 —— 重启要等 stop 真正落地（status 是异步的），
  // 而且探针只读，不需要一个"干净"的新窗口。
  console.log('已在运行，直接读取（不重启）');
} else {
  console.log('启动中...');
  const l = await call(`/browser/${ENV}/launch?wait=true&focus=false`, { method: 'POST' }, 240000);
  console.log(`launch: HTTP ${l.status} ${JSON.stringify(l.body).slice(0, 120)}`);
  if (l.status >= 400) process.exit(1);
  await sleep(1500);
}

const ev = await call(`/browser/${ENV}/page/evaluate`, { method: 'POST', body: JSON.stringify({ script: SCRIPT }) }, 90000);
const r = ev.body?.result ?? ev.body;
console.log('\n=== 实际暴露 ===');
console.log(JSON.stringify(r, null, 2));
