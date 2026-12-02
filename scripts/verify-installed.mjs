// 装版 1.12.2 实测：清空拦截 → 恢复默认 → AI 翻译
import { chromium } from 'playwright'
import fs from 'node:fs'

const outDir = 'output/2026-12-01'
fs.mkdirSync(outDir, { recursive: true })
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
const ctx = browser.contexts()[0]
const page = ctx.pages().find(p => !p.url().startsWith('devtools://'))
await page.waitForTimeout(800)
const R = {}

// 展开完整要求
const expand = page.locator('button', { hasText: '查看完整要求' }).first()
if (await expand.count()) await expand.click()
await page.waitForTimeout(500)

const full = page.locator('textarea.req-full').first()
R.lenBefore = (await full.inputValue()).length

// 列出所有按钮，供选择生成按钮
R.buttons = await page.evaluate(() =>
  [...document.querySelectorAll('button')].map(b => b.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean)
)

// ① 清空完整要求
await full.fill('')
await page.waitForTimeout(400)
R.afterClear = await page.evaluate(() => {
  const ta = document.querySelector('textarea.req-full')
  const err = document.querySelector('.req-error')?.textContent?.trim() || ''
  const resLine = [...document.querySelectorAll('.res-line')].map(e => e.textContent.trim()).filter(Boolean)
  const resetBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('恢复默认'))
  return { len: ta ? ta.value.length : -1, err, resLine, resetDisabled: resetBtn ? resetBtn.disabled : null }
})

// ② 点生成按钮
const genBtn = page.locator('button', { hasText: /^生成|开始生成|生成视频|立即生成/ }).first()
R.genBtnText = (await genBtn.count()) ? (await genBtn.textContent()).replace(/\s+/g, ' ').trim() : '(没找到)'
if (await genBtn.count()) {
  await genBtn.click().catch(e => { R.genClickErr = String(e).slice(0, 120) })
  await page.waitForTimeout(1200)
}
R.afterGenerate = await page.evaluate(() => {
  const err = document.querySelector('.req-error')?.textContent?.trim() || ''
  const toastLog = [...document.querySelectorAll('.x-log-line, .log-line')].map(e => e.textContent.trim()).slice(-5)
  return { err, expanded: !!document.querySelector('textarea.req-full'), toastLog }
})
await page.locator('.req-field').first().scrollIntoViewIfNeeded().catch(() => {})
await page.screenshot({ path: `${outDir}/installed-1.12.2-blocked.png` })

// ③ 恢复默认
await page.locator('button', { hasText: '恢复默认' }).first().click()
await page.waitForTimeout(1500)
R.afterReset = await page.evaluate(() => {
  const ta = document.querySelector('textarea.req-full')
  return { len: ta ? ta.value.length : -1, head: ta ? ta.value.slice(0, 26) : '', err: document.querySelector('.req-error')?.textContent?.trim() || '' }
})
await page.screenshot({ path: `${outDir}/installed-1.12.2-reset.png` })

fs.writeFileSync(`${outDir}/installed-1.12.2-report.json`, JSON.stringify(R, null, 2))
console.log(JSON.stringify(R, null, 2))
await browser.close()
