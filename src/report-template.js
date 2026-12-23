import fs from 'fs-extra';
import { dataPath } from './paths.js';
// ⚠️ REPORT_TEMPLATE_REL 必须写进 import —— `export *` 只做转发，不建本地绑定，
// 漏了它 readReportTemplate() 在「没传 file」时直接 ReferenceError
// （复审 P0：日报模板存不进去、TG 日报彻底推不出去，而外层 catch 把错误吞了）
import { normalizeReportTemplate, REPORT_TEMPLATE_REL } from './report-template-defaults.js';
export * from './report-template-defaults.js';

export function readReportTemplate(file) {
  const target = file || dataPath(REPORT_TEMPLATE_REL);
  let raw = {};
  try {
    if (fs.existsSync(target)) raw = fs.readJsonSync(target);
  } catch {
    raw = {}; // 坏了就用出厂文案，日报照常能推
  }
  return normalizeReportTemplate(raw);
}

export function writeReportTemplate(raw, file) {
  const target = file || dataPath(REPORT_TEMPLATE_REL);
  const clean = normalizeReportTemplate(raw);
  fs.ensureDirSync(target.replace(/[\\/][^\\/]+$/, ''));
  const tmp = `${target}.${process.pid}.tmp`; // 带 pid：两个进程同时写不会抢同一个临时文件
  fs.writeJsonSync(tmp, clean, { spaces: 2 });
  fs.moveSync(tmp, target, { overwrite: true });
  return clean;
}
