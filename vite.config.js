import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'path';

/**
 * 2026-12-14 白屏根因（老板在虚拟机里看到的 BOOT ERROR / MOUNT EMPTY）。
 *
 * Vite 打包 ESM 时**默认**给 `<script type="module">` 和 `<link rel="stylesheet">` 加上
 * `crossorigin` 属性（为 CDN / 跨域场景准备）。但装机后页面是从
 * `file:///C:/Users/<用户>/AppData/Local/Programs/xnowpost/resources/app.asar/dist/index.html`
 * 打开的 —— 带 `crossorigin` 的请求会升级成 CORS 请求，`file://` 的 Origin 是 `null`，
 * 于是被浏览器直接拦下：`assets/index-*.js` **一行都不执行**，#app 永远空着。
 *
 * 为什么以前没发现：`boot-guard.js` 是普通 `<script src>`（没有 crossorigin），
 * 所以它照常执行、把那段红字画了出来 —— 页面上有报错、主进程日志里却没有一行 JS 报错，
 * 看着像「renderer 崩了」，实际是脚本压根没被加载。
 *
 * 修法：build 出 HTML 之后把 `crossorigin` 属性全部去掉。
 * （Electron 的 `file://` 页面加载 ESM 是支持的，去掉 crossorigin 就够了。）
 */
const stripCrossorigin = () => ({
  name: 'strip-crossorigin-for-file-protocol',
  enforce: 'post',
  transformIndexHtml(html) {
    return html.replace(/\s+crossorigin(?:=("[^"]*"|'[^']*'))?/g, '');
  },
});

export default defineConfig({
  plugins: [vue(), stripCrossorigin()],
  root: path.resolve('src/renderer'),
  base: './',
  build: {
    outDir: path.resolve('dist'),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
  },
});
