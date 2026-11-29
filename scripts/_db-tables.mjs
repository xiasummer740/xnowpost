import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
const DATA = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const db = new DatabaseSync(path.join(DATA, 'data', 'analytics.db'));
const tables = db.prepare("select name from sqlite_master where type='table'").all();
console.log('表:', tables.map((t) => t.name).join(', '));
for (const t of tables) {
  const n = db.prepare(`select count(*) as n from "${t.name}"`).get();
  console.log(` ${t.name}: ${n.n} 行`);
}
