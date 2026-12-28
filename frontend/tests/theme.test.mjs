import process from 'node:process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

test('Theme persistence, keyboard, responsive layout and reduced motion', async t => {
  const vite = await createServer({ server: { host: '127.0.0.1', port: 0 } })
  await vite.listen()
  t.after(() => vite.close())
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.goto(vite.resolvedUrls.local[0])
  await page.locator('h1').waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await page.locator(':focus').getAttribute('href'), '#main')
  await page.keyboard.press('Tab')
  await page.locator(':focus').blur()
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Chuyển sang nền tối' }).click()
      await page.reload()
    }
    await page.locator('h1').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
    await page.evaluate(() => globalThis.document.fonts.ready)
    // The preview slides in from the right, temporarily extending main's scroll width.
    await page.waitForFunction(() => {
      const preview = globalThis.document.querySelector('section[aria-label="Minh họa câu hỏi hội đồng phản biện"]')
      return preview && globalThis.getComputedStyle(preview).opacity === '1'
    }, undefined, { timeout: 5000 })
    for (const width of [320, 390, 768, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 960 })
      await page.waitForTimeout(500)
      for (const selector of ['html', 'main']) {
        const overflow = await page.locator(selector).evaluate(el => el.scrollWidth - globalThis.innerWidth)
        assert.ok(overflow <= 0, [theme, width, selector, overflow].join(' '))
      }
      if (process.env.UI_SHOTS && [390, 1440].includes(width)) {
        await page.screenshot({ path: process.env.UI_SHOTS + '/' + theme + '-' + width + '.png' })
      }
    }
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await page.locator('h1').waitFor()
  assert.equal(await page.evaluate(() => globalThis.getComputedStyle(globalThis.document.documentElement).scrollBehavior), 'auto')
  assert.equal(await page.evaluate(() => globalThis.document.getAnimations().filter(a => a.playState === 'running').length), 0)
})
