// 只读诊断：不点按钮，看当前界面真实值 + 数据目录里 requirements.txt 是否存在
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
const ctx = browser.contexts()[0]
const pages = ctx.pages().filter(p => !p.url().startsWith('devtools://'))
const R = { pageCount: pages.length, urls: pages.map(p => p.url()) }
const page = pages[pages.length - 1]
await page.waitForTimeout(500)

R.state = await page.evaluate(() => {
  const briefTa = document.querySelector('.req-field textarea')
  const fullTa = document.querySelector('textarea.req-full')
  const tag = document.querySelector('.req-field .x-tag')
  return {
    brief: briefTa ? briefTa.value : null,
    fullLen: fullTa ? fullTa.value.length : null,
    fullHead: fullTa ? fullTa.value.slice(0, 40) : null,
    tag: tag ? tag.textContent.trim() : null,
    transDisabled: document.querySelector('.req-actions button')?.disabled ?? null,
    firstBtnText: document.querySelector('.req-actions button')?.textContent?.trim(),
    error: document.querySelector('.req-error')?.textContent?.trim() || '',
  }
})

// 用户数据目录里的覆盖文件（按当前用户的 APPDATA 推，不写死本机路径）
const dataDir = path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming'), 'xnowpost')
const f = path.join(dataDir, 'config', 'requirements.txt')
R.overrideFileExists = fs.existsSync(f)
if (R.overrideFileExists) {
  const t = fs.readFileSync(f, 'utf8')
  R.overrideLen = t.length
  R.overrideHead = t.slice(0, 40)
}
R.exposedApi = await page.evaluate(() => Object.keys(window.xnowpost || {}).filter(k => k.includes('req')))

// 直接调 IPC：get 回来什么
R.ipcGet = await page.evaluate(async () => {
  try {
    const g = await window.xnowpost.requirementsGet()
    return { len: g.text?.length, isDefault: g.isDefault, head: g.text?.slice(0, 40), defaultLen: g.defaultText?.length }
  } catch (e) { return { err: String(e) } }
})
console.log(JSON.stringify(R, null, 2))
fs.writeFileSync('output/2026-12-01/diag.json', JSON.stringify(R, null, 2))
await browser.close()
