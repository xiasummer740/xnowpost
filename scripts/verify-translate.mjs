// 装版实测：AI 翻译一句话 → 完整要求；再恢复默认，红字要撤掉
import { chromium } from 'playwright'
import fs from 'node:fs'

const outDir = 'output/2026-12-01'
fs.mkdirSync(outDir, { recursive: true })
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
const ctx = browser.contexts()[0]
let page = ctx.pages().find(p => !p.url().startsWith('devtools://'))
await page.waitForTimeout(1500)
const R = {}

R.version = await page.evaluate(() => (document.body.innerText.match(/v\d+\.\d+\.\d+/) || [''])[0])

// 展开 + 记原文
const expand = page.locator('button', { hasText: '查看完整要求' }).first()
if (await expand.count()) await expand.click()
await page.waitForTimeout(400)
const origText = await page.locator('textarea.req-full').first().inputValue()
R.origLen = origText.length

// 勾出七段标题，便于看 diff 只动了哪段
const splitSections = (t) => t.split(/\n(?=【)/).map(s => s.trim()).filter(Boolean)
R.origSections = splitSections(origText).length

// ① 填一句话
const brief = '帮我推播放量，话说狠一点，别太假'
await page.locator('.req-field textarea').first().fill(brief)
await page.waitForTimeout(200)
R.brief = brief

// ② 点 AI 翻译，计时
const t0 = Date.now()
await page.locator('button', { hasText: 'AI 翻译成完整要求' }).first().click()
// 等到出现「已按你说的话翻成完整要求」或超时 90 秒
let done = false
for (let i = 0; i < 90; i++) {
  await page.waitForTimeout(1000)
  const st = await page.evaluate(() => document.body.innerText)
  if (st.includes('已按你说的话翻成完整要求')) { done = true; break }
  if (st.includes('翻译失败')) { break }
}
R.translateSec = ((Date.now() - t0) / 1000).toFixed(1)
R.translateOk = done

const newText = await page.locator('textarea.req-full').first().inputValue()
R.newLen = newText.length
R.tagAfter = await page.evaluate(() => (document.body.innerText.match(/出厂默认|已改动/) || [''])[0])

// ③ 逐段 diff
const a = splitSections(origText), b = splitSections(newText)
R.sectionDiff = a.map((s, i) => ({
  idx: i,
  title: s.split('\n')[0].slice(0, 14),
  same: b[i] === s,
}))
R.changedCount = R.sectionDiff.filter(x => !x.same).length

await page.locator('.req-field').first().scrollIntoViewIfNeeded().catch(() => {})
await page.screenshot({ path: `${outDir}/installed-translated.png` })

// ④ 恢复默认，红字必须撤掉
await page.locator('button', { hasText: '恢复默认' }).first().click()
await page.waitForTimeout(2000)
R.afterReset = await page.evaluate(() => {
  const ta = document.querySelector('textarea.req-full')
  return {
    len: ta ? ta.value.length : -1,
    tag: (document.body.innerText.match(/出厂默认|已改动/) || [''])[0],
    err: document.querySelector('.req-error')?.textContent?.trim() || '',
  }
})
await page.screenshot({ path: `${outDir}/installed-reset-clean.png` })

fs.writeFileSync(`${outDir}/translate-report.json`, JSON.stringify(R, null, 2))
console.log(JSON.stringify(R, null, 2))
await browser.close()
