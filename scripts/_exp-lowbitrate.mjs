// 一次性实验：同一视频压到 ~1.5Mbps 再发 TK09，验证「码率阈值」假设
// 用法：node scripts/_exp-lowbitrate.mjs
import path from 'node:path';
import fs from 'node:fs';

const DATA = path.join(process.env.APPDATA || '', 'xnowpost');
process.env.XNOWPOST_DATA_DIR = DATA;
process.env.DEEPSEEK_API_KEY = 'x';
process.env.SILICONFLOW_API_KEY = 'x';
process.env.PEXELS_API_KEY = 'x';

const cfg = JSON.parse(fs.readFileSync(path.join(DATA, 'config', 'user.json'), 'utf8'));
const sessionDir = path.join(DATA, 'output', '2026-11-20', 'pm_1440tk01');

const { publishToTikTok } = await import('../src/publisher/tiktok.js');
console.log('=== 实验：低码率重发 ===');
console.log('视频:', path.join(sessionDir, 'video.mp4'));
try {
  const url = await publishToTikTok({
    sessionPath: sessionDir,
    videoFile: path.join(sessionDir, 'video.mp4'),
    titleFile: path.join(sessionDir, '文案.txt'),
    envId: 'TK01',
    apiKey: cfg.bitApiKey || '',
    budgetMs: 12 * 60 * 1000,
    onUnconfirmed: ({ reason } = {}) => console.log('⚠️ UNCONFIRMED:', reason || ''),
  });
  console.log('✅ RESULT URL:', url);
} catch (e) {
  console.log('❌ 失败:', e && e.message);
  process.exitCode = 1;
}

