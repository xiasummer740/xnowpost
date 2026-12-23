import { createRouter, createWebHashHistory } from 'vue-router';

const routes = [
  { path: '/', name: 'Dashboard', component: () => import('../views/Dashboard.vue') },
  { path: '/accounts', name: 'Accounts', component: () => import('../views/Accounts.vue') },
  // 账号库：需手机验证、暂登不上的号集中在这里（后台读 data/need-phone-verify.txt）
  { path: '/accounts-library', name: 'AccountsLibrary', component: () => import('../views/AccountsLibrary.vue') },
  // 封禁档案：被删的死号留指纹（只留身份不留凭据），加号前先查能不能用（2026-12-06）
  { path: '/archive', name: 'Archive', component: () => import('../views/Archive.vue') },
  // 平台：一个平台一张卡（TikTok / Instagram / 小红书 …），加新平台只改 platforms.js + 一个 scraper
  { path: '/platforms', name: 'Platforms', component: () => import('../views/Platforms.vue') },
  // 浏览器环境：原来只能去浏览器内核自己的窗口做的事（新建/删除/启动/停止/测出口）
  { path: '/envs', name: 'BrowserEnvs', component: () => import('../views/BrowserEnvs.vue') },
  // SK5 分配：一条环境一条 SOCKS5 出口（老的单节点还在配置页，两条链路并存）
  { path: '/sk5', name: 'Sk5', component: () => import('../views/Sk5.vue') },
  { path: '/config', name: 'Config', component: () => import('../views/Config.vue') },
  { path: '/history', name: 'History', component: () => import('../views/History.vue') },
  { path: '/logs', name: 'Logs', component: () => import('../views/Logs.vue') },
  { path: '/schedule', name: 'Schedule', component: () => import('../views/Schedule.vue') },
  // 养号设置：搜索词/每号上限/节奏一次配好，所有养号闹钟留空时共用（2026-12-10）
  { path: '/warmup-settings', name: 'WarmupSettings', component: () => import('../views/WarmupSettings.vue') },
  // 评论词库：养号时说的那些话，预置一份但不写死，老板自己改（2026-12-16）
  { path: '/warmup-comments', name: 'WarmupComments', component: () => import('../views/WarmupComments.vue') },
  { path: '/report', name: 'DailyReport', component: () => import('../views/DailyReport.vue') },
  { path: '/assistant', name: 'Assistant', component: () => import('../views/Assistant.vue') },
  // 兜底：路径写错/旧书签别给一片白（2026-12-09 实测 #/no-such-page 内容区 0 子节点）
  { path: '/:pathMatch(.*)*', name: 'NotFound', component: () => import('../views/NotFound.vue') },
];

export default createRouter({
  history: createWebHashHistory(),
  routes,
});
