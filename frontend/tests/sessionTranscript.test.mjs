import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

test('Academic transcript · Chrome', async t => {
  const vite = await createServer({
    cacheDir: 'node_modules/.vite-transcript-test',
    server: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => vite.close())
  await vite.listen()
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  await page.addInitScript(() => globalThis.localStorage.setItem('adc.demo.role', 'LECTURER'))
  page.setDefaultTimeout(8000)
  const base = vite.resolvedUrls.local[0] + 'lecturer'
  const turns = page.locator('main h3 button')
  const button = name => page.getByRole('button', { name, exact: true })
  const focused = locator => locator.evaluate(el => el.ownerDocument.activeElement === el)
  const fit = async width => {
    await page.setViewportSize({ width, height: 860 })
    await page.evaluate(() => globalThis.document.fonts.ready)
    const wide = await page.locator('html, main, main section, main li, main p, main button, main [data-notes]')
      .evaluateAll(nodes => nodes.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth).map(n => n.tagName))
    assert.deepEqual(wide, [], 'Tràn ngang tại ' + width)
  }
  async function open(index) {
    await page.goto(base)
    await page.locator('main li a').filter({ hasText: 'Sinh viên 0' + (index + 1) }).click()
    await turns.first().waitFor()
  }

  await t.test('Four turns, experts, original questions and answers, no placeholder evidence', async () => {
    await open(0)
    assert.equal(await turns.count(), 4)
    await page.getByRole('heading', { name: 'Biên bản hỏi – đáp (4 lượt)' }).waitFor()
    assert.match(await turns.first().textContent(), /Chuyên gia nội dung nghiên cứu.*Mở đầu/)
    assert.match(await turns.nth(1).textContent(), /Chuyên gia phương pháp nghiên cứu.*Đào sâu/)
    assert.match(await turns.nth(2).textContent(), /Chuyên gia đánh giá lập luận.*Làm rõ/)
    await page.getByText('Vấn đề nghiên cứu chính của đề tài là gì?', { exact: true }).waitFor()
    await page.getByText('Em tìm cách giúp người đọc tra cứu sách theo chủ đề.').waitFor()
    assert.equal(await page.locator('main sup, main blockquote').count(), 0)
    for (const width of [320, 390, 768, 1280, 1440]) await fit(width)
  })

  await t.test('Keyboard disclosure preserves focus, summary and neighbouring turns', async () => {
    await open(0)
    const first = turns.first()
    await first.press('Space')
    assert.ok(await focused(first))
    assert.equal(await first.getAttribute('aria-expanded'), 'false')
    assert.equal(await turns.nth(1).getAttribute('aria-expanded'), 'true')
    assert.ok(await first.evaluate(el => el.ownerDocument.getElementById(el.getAttribute('aria-controls')).hidden))
    await page.getByText('Vấn đề nghiên cứu chính của đề tài là gì?', { exact: true }).first().waitFor()
    await first.press('Enter')
    await button('Thu gọn tất cả').click()
    assert.equal(await page.locator('main h3 [aria-expanded=false]').count(), 4)
    await button('Mở rộng tất cả').click()
    assert.equal(await page.locator('main h3 [aria-expanded=true]').count(), 4)
  })

  await t.test('Switch sessions, reload long title and show unanswered demo 03', async () => {
    await open(0)
    await button('Thu gọn tất cả').click()
    await page.getByText('Quay lại danh sách').click()
    await page.locator('main li a').filter({ hasText: 'Sinh viên 02' }).click()
    await turns.first().waitFor()
    assert.equal(await page.locator('main h3 [aria-expanded=true]').count(), 3)
    const url = page.url()
    await page.reload()
    await page.getByText('Em tập trung vào việc phát hiện xung đột lịch học.').waitFor()
    assert.equal(page.url(), url)
    await open(2)
    assert.equal(await turns.count(), 1)
    await page.getByText('Chưa có câu trả lời.', { exact: true }).waitFor()
    assert.equal(await page.getByText(/xung đột lịch học/).count(), 0)
    await fit(320)
  })

  async function preview(empty) {
    await page.goto(base)
    await page.locator('main li a').first().waitFor()
    return page.evaluate(async flag => (await import('/tests/transcriptPreview.mjs')).preview(flag), empty)
  }

  await t.test('Isolated preview: frozen unsorted input, fallback and repeated citation targets', async () => {
    const chunk = await preview(false)
    await turns.first().waitFor()
    assert.deepEqual(await turns.evaluateAll(nodes => nodes.map(n => n.textContent.match(/\d+/)[0])), ['01', '02', '03'])
    assert.match(await turns.last().textContent(), /Chuyên gia hội đồng/)
    assert.ok(await page.locator('main p').evaluateAll(nodes => nodes.some(n => n.textContent.includes('\n\n'))))
    const url = page.url()
    const notes = page.locator('main li[id^="note-"]')
    assert.equal(await notes.count(), 3)
    for (const width of [1440, 320]) {
      await fit(width)
      const inline = await page.locator('[data-notes=true]').first().evaluate(el =>
        el.lastElementChild.getBoundingClientRect().left > el.firstElementChild.getBoundingClientRect().left)
      assert.equal(inline, width === 1440)
      for (const n of [1, 2, 3]) {
        const ref = button('Xem chú thích ' + n)
        const note = notes.nth(n - 1)
        await ref.press('Enter')
        assert.ok(await focused(note))
        assert.equal(await ref.getAttribute('aria-controls'), await note.getAttribute('id'))
        const text = await note.textContent()
        for (const value of [chunk.chunk_id, chunk.snippet, 'Trang ' + chunk.page_number]) assert.ok(text.includes(value))
        await button('Quay lại câu hỏi từ chú thích ' + n).press('Enter')
        assert.ok(await focused(ref))
      }
    }
    await turns.first().click()
    await button('Xem chú thích 3').click()
    assert.ok(await focused(notes.nth(2)))
    assert.equal(page.url(), url)
  })

  await t.test('Empty transcript has no disclosure actions', async () => {
    await preview(true)
    await page.getByText('Chưa có lượt phản biện.').waitFor()
    assert.equal(await page.locator('main button').count(), 0)
  })
})
