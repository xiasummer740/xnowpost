/**
 * 真机验证 YouTube 适配器：用 `runPublishPipeline({dryRun:true})` 走完整条链路，
 * 停在「发布」按钮之前（不点、不写标记），并把发布前页面截图落盘。
 *
 * 这个脚本存在的理由：适配器是**给发布器用的**，所以必须经过 `base.js` 的公共流程
 * 才叫验证过 —— 单独调 adapter 的方法只能证明"能点"，证明不了"接进管线不会误发"。
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"
 *   node scripts/_verify-yt-publish-dryrun.mjs YT01 output/_diag/yt-probe.mp4
 */
import fs from 'node:fs';
import path from 'node:path';
import { runPublishPipeline } from '../src/publisher/base.js';
import { youtubeAdapter } from '../src/publisher/youtube.js';

const ENV = process.argv[2] || 'YT01';
const FILE = path.resolve(process.argv[3] || 'output/_diag/yt-probe.mp4');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const SESSION = path.resolve('output/_diag', `yt-dryrun-${stamp}`);
fs.mkdirSync(SESSION, { recursive: true });

const log = (m) => console.log(m);
log(`会话目录: ${SESSION}`);
log(`文件: ${FILE}`);

const result = await runPublishPipeline({
  adapter: youtubeAdapter,
  sessionPath: SESSION,
  files: { videoFile: FILE },
  meta: {
    title: 'XNOW calibration — not published',
    description: 'dry-run calibration only. nothing will be published.',
  },
  envId: ENV,
  budgetMs: 10 * 60_000,
  dryRun: true,
  log,
});

const files = fs.readdirSync(SESSION);
const markers = files.filter((f) => f.startsWith('.published'));
console.log('\n==== 结果 ====');
console.log(JSON.stringify({ result, session: SESSION, files, markers }, null, 2));
// 演练绝不能留下标记，也绝不能"确认公开"
if (markers.length) { console.error('❌ dry-run 写了发布标记，这是严重 bug'); process.exit(2); }
if (result.confirmed) { console.error('❌ dry-run 竟然 confirmed=true'); process.exit(2); }
process.exit(result.reason === 'dry-run' ? 0 : 1);
