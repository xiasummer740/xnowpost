/**
 * 采集结果落库（唯一实现）。
 *
 * 为什么单独抽出来（2026-12-10）：全量采集 `index.js` 和即时采集 `quick.js`
 * 都要往 `daily_stats` 写同一张表。两边各写一遍的话，哪天指标白名单/精度口径
 * 改了一处漏一处，日报就会一半对一半错，而且没人会想起来去对第二个文件。
 */

/**
 * @param {object} db        openDB() 拿到的连接
 * @param {string} account   账号名（TK01 / INS01，不是环境名）
 * @param {string} platform  tiktok / instagram / youtube …
 * @param {string} date      YYYY-MM-DD（本地日期，不是 UTC）
 * @param {object} stats     { followers: 123, views: 456, … }
 *
 * 只写「有限数字」：`null` / `NaN` / `undefined` / 字符串一律跳过。
 * `0` 是真数据，必须写（result.js 的注释：0 播放是真话，不是缺项）。
 */
export async function saveStats(db, account, platform, date, stats) {
  const sql = 'INSERT OR REPLACE INTO daily_stats (date, account, platform, metric, value) VALUES (?, ?, ?, ?, ?)';
  db.transaction(() => {
    for (const [metric, value] of Object.entries(stats || {})) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        db.run(sql, [date, account, platform, metric, value]);
      }
    }
  });
}
