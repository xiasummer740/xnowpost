import path from "path";
import fs from "fs-extra";
import { DatabaseSync } from "node:sqlite";
const base = process.env.FOXPROFILE_DATA || "E:/software/FoxProfile/camoufox_data";
for (const env of ["INS03","TK01"]) {
  const f = path.join(base, env, "cookies.sqlite");
  if (!fs.existsSync(f)) { console.log(`${env}: 没有 cookie 库 (${f})`); continue; }
  const db = new DatabaseSync(f, { readOnly: true });
  const row = db.prepare(`SELECT
      SUM(CASE WHEN host LIKE '%tiktok%' THEN 1 ELSE 0 END) AS tk_total,
      SUM(CASE WHEN host LIKE '%tiktok%' AND name IN ('sessionid','sessionid_ss','sid_tt','sid_guard') THEN 1 ELSE 0 END) AS tk_session,
      SUM(CASE WHEN host LIKE '%instagram%' THEN 1 ELSE 0 END) AS ins_total,
      SUM(CASE WHEN host LIKE '%instagram%' AND name = 'sessionid' THEN 1 ELSE 0 END) AS ins_session
    FROM moz_cookies WHERE host LIKE '%tiktok%' OR host LIKE '%instagram%'`).get();
  db.close();
  const loggedIn = Number(row.tk_session||0) > 0 || Number(row.ins_session||0) > 0;
  console.log(`${env}: tiktok ${row.tk_total||0}(session ${row.tk_session||0}) | instagram ${row.ins_total||0}(session ${row.ins_session||0}) → loggedIn=${loggedIn}`);
}
