// 验证修复：用安装版（app.asar.unpacked）的 tiktok.js 发 pm_1247 的成片到 TK01
// 期望日志特征：不再出现「处理完成 (约5秒) editor appeared」，
//   而是出现「Uploaded/Replace 文本」或「上传中→结束」，且 Toast 队列能捕获成功/失败提示
import path from 'node:path';
import fs from 'node:fs';

const DATA = path.join(process.env.APPDATA || '', 'xnowpost');
process.env.XNOWPOST_DATA_DIR = DATA;

const cfg = JSON.parse(fs.readFileSync(path.join(DATA, 'config', 'user.json'), 'utf8'));
process.env.DEEPSEEK_API_KEY = cfg.deepseekApiKey || 'x';
process.env.SILICONFLOW_API_KEY = cfg.siliconflowApiKey || 'x';
process.env.PEXELS_API_KEY = cfg.pexelsApiKey || 'x';

const ROOT = 'E:/software/XNOWPost/resources/app.asar.unpacked';
const sessionDir = path.join(DATA, 'output', '2026-11-20', 'pm_1450tk01v');

const { publishToTikTok } = await import(`file:///${ROOT}/src/publisher/tiktok.js`);
console.log('=== 验证修复（安装版代码 / TK01 / 3.37Mbps 成片）===');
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
  if (e && e.rejected) console.log('   ↑ err.rejected=true（拒绝路径生效）');
  process.exitCode = 1;
}
