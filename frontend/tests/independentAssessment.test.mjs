import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const doc = await readFile(new URL('../../docs/API_CONTRACT.md', import.meta.url), 'utf8')
const section = doc.slice(doc.indexOf('### 4.5.'), doc.indexOf('## 5.'))
const sample = JSON.parse(section.slice(section.indexOf('{', section.indexOf('**Response')), section.lastIndexOf('}') + 1))
sample.session_id = 'aaaaaaaa-0000-4000-8000-000000000006'

test('Independent assessment · Chrome', async t => {
  const vite = await createServer({ cacheDir: 'node_modules/.vite-assessment-test', server: { host: '127.0.0.1', port: 0 } })
  t.after(() => vite.close())
  await vite.listen()
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  await page.addInitScript(() => globalThis.localStorage.setItem('adc.demo.role', 'LECTURER'))
  const url = vite.resolvedUrls.local[0] + 'lecturer'
  const button = name => page.getByRole('button', { name, exact: true })
  const lock = button('Khóa đánh giá độc lập')
  const confirm = button('Xác nhận khóa')
  const save = button('Lưu đánh giá')
  const panel = page.locator('section[aria-labelledby="independent-title"]')
  const state = panel.getByRole('status')
  const ai = page.locator('section[aria-label="Đánh giá sơ bộ của AI"]')
  const key = 'adc.demo.review.v1.record.d0000001-0000-4000-8000-000000000001'
  const read = () => page.evaluate(k => JSON.parse(globalThis.localStorage.getItem(k))?.record, key)
  const focused = el => el.evaluate(e => e === e.ownerDocument.activeElement)
  const open = async i => {
    await page.goto(url)
    await page.locator('main li a').filter({ hasText: 'Sinh viên 0' + (i + 1) }).click()
    await panel.waitFor()
  }
  async function fill() {
    for (const [code, d] of Object.entries(sample.dimensions)) {
      await panel.locator('input[name="' + code + '"][value="' + d.score + '"]').locator('..').click()
    }
  }
  async function fit() {
    for (const width of [320, 390, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 840 })
      const wide = await page.locator('html, main, main section, form, fieldset, dialog, textarea, main label, main button')
        .evaluateAll(nodes => nodes.filter(e => e.clientWidth && e.scrollWidth > e.clientWidth).map(e => e.tagName))
      assert.deepEqual(wide, [], 'overflow at ' + width)
      if (await confirm.isVisible()) {
        const box = await page.getByRole('dialog').boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 840)
      }
    }
  }

  await t.test('Empty scores, validation and keyboard focus, no AI DOM', async () => {
    await open(0)
    assert.equal(await panel.getByRole('radio').count(), 30)
    assert.equal(await panel.locator('input:checked').count(), 0)
    assert.equal(await ai.locator('dl,h3').count(), 0)
    await lock.press('Enter')
    assert.equal(await panel.getByText(/Chọn mức đánh giá cho D/).count(), 5)
    assert.ok(await focused(panel.getByRole('radio').first()))
    assert.equal(await confirm.isVisible(), false)
    assert.equal(await read(), undefined)
    await fit()
  })

  await t.test('Partial draft persists separately, evidence belongs to the active session', async () => {
    await open(0)
    await panel.getByLabel('Nhận xét D1', { exact: true }).fill('Ghi chú thử\nDòng thứ hai')
    await panel.getByRole('checkbox').first().check()
    await save.click()
    assert.equal((await read()).independent, null)
    assert.equal((await read()).independent_draft.dimensions.D1.score, null)
    await page.reload()
    await state.waitFor()
    assert.equal(await state.textContent(), 'Đã lưu nháp')
    assert.equal(await panel.locator('textarea').first().inputValue(), 'Ghi chú thử\nDòng thứ hai')
    assert.ok(await panel.getByRole('checkbox').first().isChecked())
    await open(2)
    assert.equal(await panel.getByRole('checkbox').count(), 5)
    assert.equal(await panel.locator('textarea').first().inputValue(), '')
    assert.equal(await state.textContent(), 'Chưa lưu')
  })

  await t.test('Save complete rubric, cancel lock with Escape and button, confirm only once', async () => {
    await open(0)
    await fill()
    await save.click()
    const saved = await read()
    assert.equal(saved.independent_draft, undefined)
    assert.equal(saved.independent.scorer_type, 'LECTURER_INDEPENDENT')
    assert.equal(saved.independent_locked, false)
    await page.reload()
    await lock.waitFor()
    assert.equal(await panel.locator('input[type=radio]:checked').count(), 5)
    await lock.click()
    assert.ok(await focused(button('Quay lại chỉnh sửa')))
    await page.keyboard.press('Escape')
    assert.ok(await focused(lock))
    await lock.click()
    await button('Quay lại chỉnh sửa').click()
    assert.deepEqual(await read(), saved)
    await lock.click()
    await fit()
    await confirm.evaluate(e => { e.click(); e.click() })
    await page.getByText('Đã khóa đánh giá độc lập').waitFor()
    const after = await read()
    assert.equal(after.revision, saved.revision + 1)
    assert.equal(after.independent_locked, true)
    assert.equal(after.final_post_hitl, null)
    assert.deepEqual(after.independent, saved.independent)
    await page.reload()
    await ai.getByText('Chưa có dữ liệu').first().waitFor()
    assert.equal(await panel.locator('input,textarea,button').count(), 0)
    assert.equal(await ai.getByText('Chưa có dữ liệu').count(), 4)
    await fit()
  })

  await t.test('Failed writes retain input, never unlock AI or report success', async () => {
    await open(1)
    await fill()
    await page.evaluate(() => { globalThis.Storage.prototype.setItem = () => { throw new Error('quota') } })
    await save.click()
    assert.equal(await state.textContent(), 'Lưu không thành công')
    await lock.click()
    await confirm.click()
    await panel.getByRole('alert').waitFor()
    assert.equal(await ai.locator('dl').count(), 0)
    assert.equal(await panel.locator('input[type=radio]:checked').count(), 5)
    await page.reload()
    await lock.waitFor()
    assert.equal(await state.textContent(), 'Chưa lưu')
  })

  await t.test('Isolated §4.5 example stays hidden until lock, then renders unchanged', async () => {
    await page.goto(url)
    await page.locator('main li a').first().waitFor()
    await page.evaluate(async value => (await import('/tests/assessmentPreview.mjs')).preview(value), sample)
    await panel.waitFor()
    assert.ok(!(await page.locator('body').textContent()).includes(sample.overall_feedback))
    await fill()
    await lock.click()
    await confirm.press('Enter')
    await ai.getByText(sample.dimensions.D5.rationale).waitFor()
    assert.equal(await ai.getByText('Chưa có diễn giải', { exact: true }).count(), 4)
    assert.equal(await ai.getByText('Chưa có dữ liệu', { exact: true }).count(), 4)
    assert.ok(!(await ai.textContent()).includes(sample.overall_feedback))
    assert.equal(await ai.locator('input,textarea,button').count(), 0)
    assert.deepEqual(await page.evaluate(() => globalThis.readTestAI()), sample)
    await fit()
  })
})
