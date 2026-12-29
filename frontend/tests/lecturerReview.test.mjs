import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

test('Lecturer desk · Chrome', async t => {
  const server = await createServer({
    cacheDir: 'node_modules/.vite-lecturer-test',
    server: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  await server.listen()
  const url = server.resolvedUrls.local[0] + 'lecturer'
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  await page.addInitScript(() => globalThis.localStorage.setItem('adc.demo.role', 'LECTURER'))
  const folders = page.locator('main li a')
  const filters = page.locator('main [role=radiogroup] label')
  const search = page.getByRole('searchbox')
  await page.goto(url)
  await folders.first().waitFor()
  const folder02 = folders.filter({ hasText: 'Sinh viên 02' })
  const href = await folder02.getAttribute('href')

  await t.test('counts, filters, empty state and accent-insensitive search', async () => {
    assert.equal(await folders.count(), 4)
    assert.deepEqual(await filters.allTextContents(), ['Tất cả 4', 'Chờ duyệt 3', 'Cần xem lại 1', 'Đã duyệt 0'])
    await filters.nth(0).locator('input').focus()
    await page.keyboard.press('ArrowRight')
    assert.ok(await filters.nth(1).locator('input').isChecked())
    assert.equal(await folders.count(), 3)
    await page.keyboard.press('ArrowLeft')
    assert.ok(await filters.nth(0).locator('input').isChecked())
    await filters.nth(1).click()
    assert.equal(await folders.count(), 3)
    await search.fill('SINH vien 02')
    assert.equal(await folders.count(), 1)
    assert.equal(await folders.first().getAttribute('href'), href)
    await search.fill('ban do')
    await page.getByText('Không tìm thấy hồ sơ phù hợp.').waitFor()
    await filters.nth(2).click()
    await page.getByText('Bản đồ khuôn viên').waitFor()
    await search.fill('')
    await filters.nth(3).click()
    await page.getByText('Chưa có hồ sơ đã duyệt.').waitFor()
    await page.getByText('Xem tất cả hồ sơ').click()
  })

  await t.test('keyboard, history, reload and unknown session', async () => {
    await filters.nth(1).click()
    await folder02.press('Enter')
    await page.locator('main dl').waitFor()
    assert.ok(page.url().endsWith(href))
    await page.goBack()
    await folder02.waitFor()
    assert.ok(await filters.nth(1).locator('input').isChecked())
    assert.ok(await folder02.evaluate(el => el === el.ownerDocument.activeElement))
    await folder02.click()
    await page.locator('main dl').waitFor()
    await page.reload()
    await page.getByText('Sinh viên 02', { exact: true }).waitFor()
    await page.getByText('Quay lại danh sách').click()
    await folders.first().waitFor()
    await page.goto(url + '?sessionId=unknown')
    await page.getByText('Không tìm thấy hồ sơ.').waitFor()
    assert.equal(await page.locator('main dl').count(), 0)
  })

  await t.test('responsive columns and no horizontal overflow on list or long detail', async () => {
    for (const path of [url, url + href.slice(href.indexOf('?'))]) {
      await page.goto(path)
      await page.locator('main h1:visible').waitFor()
      await page.evaluate(() => globalThis.document.fonts.ready)
      for (const width of [320, 390, 768, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        if (path === url) {
          const columns = await folders.evaluateAll(links => new Set(links.map(el => el.offsetLeft)).size)
          assert.equal(columns, width < 768 ? 1 : 2)
          const headerSvgVisible = await page.locator('main header svg').isVisible()
          assert.equal(headerSvgVisible, width >= 640, 'academy illustration visibility at ' + width)
          if (width < 640) {
            const tabOverflowX = await page.locator('main [role=radiogroup]').evaluate(el => globalThis.getComputedStyle(el).overflowX)
            assert.equal(tabOverflowX, 'auto')
          }
          if (width >= 768) {
            const sameRow = await page.evaluate(() => {
              const tabs = globalThis.document.querySelector('main [role=radiogroup]')?.getBoundingClientRect()
              const box = globalThis.document.querySelector('main input[type=search]')?.closest('label')?.getBoundingClientRect()
              return !!tabs && !!box && box.left >= tabs.right - 2 && Math.abs(box.bottom - tabs.bottom) < 24
            })
            assert.ok(sameRow, 'search box aligned on same row as tabs at ' + width)
          }
        }
        const overflow = await page.locator('html, main, main section, main li, main h2, main dl').evaluateAll(
          nodes => nodes.filter(el => el.scrollWidth > el.clientWidth).map(el => el.tagName))
        assert.deepEqual(overflow, [], path + ' at ' + width)
      }
    }
  })

  await t.test('corrupted record stays isolated', async () => {
    const query = href.slice(href.indexOf('?'))
    await page.evaluate(q => globalThis.localStorage.setItem('adc.demo.review.v1.record.' +
      new globalThis.URLSearchParams(q).get('sessionId'), '{'), query)
    await page.goto(url)
    await page.getByRole('alert').waitFor()
    assert.equal(await folders.count(), 4)
    await page.goto(url + query)
    await page.getByText(/Không thể đọc hồ sơ/).waitFor()
  })
})
