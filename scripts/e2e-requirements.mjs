// 界面端到端：一句话 → 点「AI 翻译成完整要求」→ 正文真的变了 → 恢复默认回到 647
import { chromium } from 'playwright'
import fs from 'node:fs'

const PORT = process.env.CDP_PORT || '9222'
const out = 'output/2026-12-01'
fs.mkdirSync(out, { recursive: true })
const browser = await chromium.connectOverCDP('http://127.0.0.1:' + PORT)
const page = browser.contexts()[0].pages().filter(p => !p.url().startsWith('devtools://'))[0]
await page.waitForTimeout(1000)
const R = {}

const expand = page.locator('button', { hasText: '查看完整要求' }).first()
if (await expand.count()) await expand.click()
await page.waitForTimeout(300)
const full = page.locator('textarea.req-full').first()
R.before = { len: (await full.inputValue()).length }

// ① 输入一句话
await page.locator('.req-field textarea').first().fill('我需要做网站的营销推广')
await page.waitForTimeout(200)

// ② 点按钮，轮询正文变化
const t0 = Date.now()
await page.locator('button', { hasText: 'AI 翻译成完整要求' }).first().click()
let changed = false
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(500)
  const len = (await full.inputValue()).length
  if (len !== R.before.len) { changed = true; break }
}
R.translateSec = ((Date.now() - t0) / 1000).toFixed(1)
R.changed = changed
R.after = await page.evaluate(() => {
  const ta = document.querySelector('textarea.req-full')
  const tag = document.querySelector('.req-field .x-tag')
  return { len: ta ? ta.value.length : -1, tag: tag ? tag.textContent.trim() : null, err: document.querySelector('.req-error')?.textContent?.trim() || '' }
})
await page.locator('.req-field').first().scrollIntoViewIfNeeded().catch(() => {})
await page.screenshot({ path: `${out}/dev-translated.png` })

// ③ 落盘了没：重启后还在 = 存住了
R.savedToDisk = await page.evaluate(async () => {
  const g = await window.xnowpost.requirementsGet()
  return { len: g.text.length, isDefault: g.isDefault }
})

// ④ 恢复默认
await page.locator('button', { hasText: '恢复默认' }).first().click()
await page.waitForTimeout(1500)
R.afterReset = await page.evaluate(() => {
  const ta = document.querySelector('textarea.req-full')
  const tag = document.querySelector('.req-field .x-tag')
  return { len: ta ? ta.value.length : -1, tag: tag ? tag.textContent.trim() : null, err: document.querySelector('.req-error')?.textContent?.trim() || '' }
})

console.log(JSON.stringify(R, null, 2))
fs.writeFileSync(`${out}/e2e-req.json`, JSON.stringify(R, null, 2))
await browser.close()
