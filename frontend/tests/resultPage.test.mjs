import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'
import { env } from 'node:process'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const doc = await readFile(new URL('../../docs/API_CONTRACT.md', import.meta.url), 'utf8')
const section = doc.slice(doc.indexOf('### 4.5.'), doc.indexOf('## 5.'))
const ai = JSON.parse(section.slice(section.indexOf('{', section.indexOf('**Response')), section.lastIndexOf('}') + 1))
ai.session_id = 'aaaaaaaa-0000-4000-8000-000000000007'

test('Student result · Chrome', async t => {
  const vite = await createServer({ cacheDir: 'node_modules/.vite-result-test', server: { host: '127.0.0.1', port: 0 } })
  t.after(() => vite.close())
  await vite.listen()
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const context = await browser.newContext({ reducedMotion: 'reduce' })
  context.setDefaultTimeout(15000)
  const page = await context.newPage()
  const base = vite.resolvedUrls.local[0]
  const url = base + 'result'
  const id = 'd0000001-0000-4000-8000-000000000001'
  const query = '?sessionId=' + id
  const main = page.locator('main')
  const select = main.getByRole('combobox')
  const pending = main.getByText('CHỜ GIẢNG VIÊN DUYỆT')
  const needs = main.getByText('CẦN XEM LẠI')
  async function safe() {
    assert.equal(await main.locator('textarea,input,button,[contenteditable]').count(), 0)
    assert.doesNotMatch(await main.textContent(), /Nội bộ|Nháp riêng|đánh giá độc lập của giảng viên/i)
  }
  async function fit(state) {
    for (const width of [1440, 1280, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 })
      for (const theme of ['light', 'dark']) {
        const toggle = page.getByRole('button', { name: theme === 'dark' ? 'Chuyển sang nền tối' : 'Chuyển sang nền sáng' })
        if (await toggle.count()) await toggle.first().click()
        if (state === 'approved' || state === 'reload') await page.evaluate(mode => {
          globalThis.document.documentElement.classList.toggle('dark', mode === 'dark')
          globalThis.document.documentElement.dataset.theme = mode
        }, theme)
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
        await page.evaluate(() => globalThis.document.fonts.ready.then(() => true))
        assert.deepEqual(await page.locator('html,main,article,section,dl').evaluateAll(nodes =>
          nodes.filter(n => n.scrollWidth > n.clientWidth).map(n => n.tagName)), [], state + width)
        if (env.RESULT_SHOTS && [320,390,1440].includes(width))
          await page.screenshot({ fullPage: true, path: env.RESULT_SHOTS + '/' + state + '-' + theme + '-' + width + '.png' })
      }
    }
  }
  await t.test('Latest, explicit and long session, keyboard, reload and missing AI', async () => {
    await page.goto(url)
    await select.selectOption({ index: 1 })
    await needs.waitFor()
    await main.getByRole('heading', { name: 'Kết quả phản biện' }).waitFor()
    await fit('review')
    await select.focus()
    await select.press('ArrowDown')
    await main.getByText(/Thiết kế hệ thống/).waitFor()
    await fit('long')
    await select.selectOption(id)
    await page.reload()
    await pending.waitFor()
    assert.equal(page.url(), url + query)
    assert.equal(await main.getByText('Chưa có dữ liệu').count(), 4)
    assert.doesNotMatch(await main.textContent(), /ĐÃ DUYỆT|Kết quả sau xác nhận/)
    await safe()
    await fit('pending')
  })
  await t.test('Student deep links cannot open the lecturer desk or choose an ambiguous result', async () => {
    await page.goto(base + 'lecturer' + query)
    await main.getByText(/Hãy chọn vai trò Giảng viên/).waitFor()
    assert.equal(await main.locator('textarea, form, li a, [role=radiogroup]').count(), 0)
    for (const suffix of ['?sessionId=', query + '&sessionId=' + id, query + '&example=rubric']) {
      await page.goto(url + suffix)
      await main.getByRole('alert').waitFor()
      assert.equal(await main.locator('select, article, #rubric, #transcript').count(), 0)
    }
  })
  await t.test('Lecturer edits across tabs, Navbar and role change', async () => {
    await page.goto(url + query)
    await pending.waitFor()
    const desk = await context.newPage()
    await desk.goto(url)
    await desk.getByRole('button', { name: 'Giảng viên', exact: true }).first().click()
    await desk.waitForURL(base + 'lecturer')
    await desk.goto(base + 'lecturer' + query)
    const click = name => desk.getByRole('button', { name, exact: true }).click()
    await desk.getByLabel('Nhận xét dành cho sinh viên').fill('Nháp riêng')
    await click('Lưu nhận xét')
    await click('Yêu cầu xem lại')
    await desk.getByLabel('Lý do yêu cầu xem lại').fill('Nội bộ')
    await click('Xác nhận yêu cầu')
    await needs.waitFor()
    await safe()
    await desk.getByRole('link', { name: 'Kết quả', exact: true }).first().click()
    await desk.getByRole('combobox').selectOption(id)
    await desk.getByText('CẦN XEM LẠI', { exact: true }).waitFor()
    await desk.goto(base + 'lecturer' + query)
    await click('Mở lại xử lý')
    await pending.waitFor()
    await safe()
    await desk.close()
  })
  await t.test('Invalid URL and unreadable records fail closed', async () => {
    await page.goto(url + '?sessionId=bad')
    await main.getByText(/Không tìm thấy phiên/).waitFor()
    await page.evaluate(key => globalThis.localStorage.setItem(key, '{'), 'adc.demo.review.v1.record.' + id)
    await page.goto(url + query)
    await main.getByText(/không hợp lệ/).waitFor()
    await select.selectOption({ index: 1 })
    await needs.waitFor()
    await page.evaluate(() => { globalThis.Storage.prototype.getItem = () => { throw new Error() } })
    await select.selectOption(id)
    await main.getByText(/Không thể đọc bộ nhớ/).waitFor()
  })
  async function preview(role, sample = ai) {
    await page.goto(url)
    await select.waitFor()
    await page.evaluate(async args => (await import('/tests/resultPreview.mjs')).preview(...args), [sample, role])
  }
  await t.test('Empty catalogue and lecturer embargo with public AI', async () => {
    await preview('STUDENT', null)
    await main.getByText('Chưa có phiên phản biện.').waitFor()
    await preview('LECTURER')
    await main.getByText(/sau khi bạn hoàn thành/).waitFor()
    assert.ok(!(await main.textContent()).includes(ai.overall_feedback))
  })
  await t.test('Isolated approval publishes official result only, including after reload', async () => {
    await preview('STUDENT')
    await main.getByText(ai.dimensions.D5.rationale).waitFor()
    assert.equal(await main.getByText('Chưa có diễn giải', { exact: true }).count(), 4)
    assert.equal(await main.getByText('Chưa có dữ liệu', { exact: true }).count(), 4)
    assert.ok(!(await main.textContent()).includes(ai.overall_feedback))
    assert.equal(await main.getByText('ĐÃ DUYỆT').count(), 0)
    await page.evaluate(() => globalThis.approvePreview())
    for (const state of ['approved', 'reload']) {
      if (state === 'reload') {
        await page.reload()
        await preview('STUDENT')
      }
      await main.getByText('Nhận xét đã công bố.').waitFor()
      assert.equal(await main.getByText('ĐÃ DUYỆT').count(), 2)
      await main.getByText('Giảng viên DEMO').waitFor()
      await safe()
      await fit(state)
    }
  })
  await t.test('Preserves source student sessionId across rubric example, review fixtures, fixture switching, and reload without arbitrary redirect', async () => {
    const cleanContext = await browser.newContext({ reducedMotion: 'reduce' })
    cleanContext.setDefaultTimeout(15000)
    t.after(() => cleanContext.close())
    const p = await cleanContext.newPage()
    const m = p.locator('main')
    const picker = m.getByRole('combobox')

    await p.goto(url)
    const { sessionA, sessionB } = await p.evaluate(async () => {
      const { createApi } = await import('/src/services/api.ts')
      const api = createApi('STUDENT', { mode: 'mock' })
      const docA = await api.uploadDocument({ file: new globalThis.File(['%PDF-1.4\nA'], 'a.pdf', { type: 'application/pdf' }), title: 'Đề tài A' })
      const a = await api.createSession({ thesis_id: docA.thesis_id })
      await api.submitTurn(a.session_id, {
        turn_id: a.current_turn.turn_id,
        student_answer: 'Câu trả lời riêng của phiên A',
        input_mode: 'CHAT',
      })
      await api.endSession(a.session_id, {})
      await new Promise(r => globalThis.setTimeout(r, 25))
      const docB = await api.uploadDocument({ file: new globalThis.File(['%PDF-1.4\nB'], 'b.pdf', { type: 'application/pdf' }), title: 'Đề tài B' })
      const b = await api.createSession({ thesis_id: docB.thesis_id })
      await api.submitTurn(b.session_id, {
        turn_id: b.current_turn.turn_id,
        student_answer: 'Câu trả lời riêng của phiên B',
        input_mode: 'CHAT',
      })
      await api.endSession(b.session_id, {})
      return { sessionA: a.session_id, sessionB: b.session_id }
    })

    const urlA = url + '?sessionId=' + sessionA

    // 1) Open older session A -> go to rubric example -> reload -> back returns to A (not newer B)
    await p.goto(urlA)
    await m.getByText('Câu trả lời riêng của phiên A').waitFor()
    await m.getByRole('link', { name: /Xem ví dụ chấm điểm một phiên khác/ }).click()
    await p.waitForURL(u => u.searchParams.get('example') === 'rubric' && u.searchParams.get('from') === sessionA)
    await p.reload()
    await m.getByRole('heading', { name: 'Đánh giá theo tiêu chí' }).waitFor()
    await m.getByRole('link', { name: 'Về phiên luyện tập' }).click()
    await p.waitForURL(urlA)
    await m.getByText('Câu trả lời riêng của phiên A').waitFor()
    assert.equal(await m.getByText('Câu trả lời riêng của phiên B').count(), 0)
    assert.notEqual(sessionA, sessionB)

    // 2) From session A -> select fixture 1 -> switch to fixture 2 -> reload -> back returns to A
    await picker.selectOption({ index: 1 })
    await p.waitForURL(u => u.searchParams.get('from') === sessionA && u.searchParams.get('sessionId') !== sessionA)
    await picker.selectOption(id)
    await p.waitForURL(u => u.searchParams.get('sessionId') === id && u.searchParams.get('from') === sessionA)
    await p.reload()
    await m.getByText('CHỜ GIẢNG VIÊN DUYỆT').waitFor()
    await m.getByRole('link', { name: 'Về phiên luyện tập' }).click()
    await p.waitForURL(urlA)
    await m.getByText('Câu trả lời riêng của phiên A').waitFor()
    assert.equal(await m.getByText('Câu trả lời riêng của phiên B').count(), 0)

    // 3) Invalid/arbitrary redirect values, uppercase fixture IDs, or missing `from` always fall back safely to /result
    for (const suffix of [
      '?example=rubric',
      '?example=rubric&from=https://evil.example',
      '?example=rubric&from=/lecturer',
      '?example=rubric&from=' + id.toUpperCase(),
      '?sessionId=' + id + '&from=//evil.example',
      '?sessionId=' + id + '&from=' + id,
      '?sessionId=' + id + '&from=' + id.toUpperCase(),
      '?sessionId=' + id.toUpperCase(),
    ]) {
      await p.goto(url + suffix)
      const backLink = m.getByRole('link', { name: 'Về phiên luyện tập' })
      await backLink.waitFor()
      assert.equal(await backLink.getAttribute('href'), '/result')
    }
  })
  await t.test('Unified 2-tab Analysis Card preserves state across tabs, keyboard navigation, overview links, and Xem đầy đủ auto-expands transcript', async () => {
    const tabContext = await browser.newContext({ reducedMotion: 'reduce' })
    tabContext.setDefaultTimeout(15000)
    t.after(() => tabContext.close())
    const p = await tabContext.newPage()
    const m = p.locator('main')

    await p.goto(url + '?example=rubric')
    const tabRubric = m.getByRole('tab', { name: 'Theo tiêu chí' })
    const tabCouncil = m.getByRole('tab', { name: 'Góc nhìn hội đồng' })
    await tabRubric.waitFor()

    // 1) Default tab is "Theo tiêu chí"
    assert.equal(await tabRubric.getAttribute('aria-selected'), 'true')
    assert.equal(await tabCouncil.getAttribute('aria-selected'), 'false')
    await m.locator('#analysis-panel-rubric').waitFor()

    // 2) Clicking "Xem góc nhìn hội đồng" switches to Tab 2
    await m.getByRole('button', { name: /Xem góc nhìn hội đồng/ }).click()
    assert.equal(await tabCouncil.getAttribute('aria-selected'), 'true')
    await m.locator('#analysis-panel-council').waitFor()

    // Select 2nd expert (Phương pháp) and verify state persists across keyboard ArrowLeft -> ArrowRight
    const methodExpertBtn = m.getByRole('button', { name: 'Chuyên gia phương pháp nghiên cứu' })
    await methodExpertBtn.click()
    assert.equal(await methodExpertBtn.getAttribute('aria-pressed'), 'true')

    await tabCouncil.focus()
    await tabCouncil.press('ArrowLeft')
    assert.equal(await tabRubric.getAttribute('aria-selected'), 'true')
    await tabRubric.press('ArrowRight')
    assert.equal(await tabCouncil.getAttribute('aria-selected'), 'true')
    assert.equal(await m.getByRole('button', { name: 'Chuyên gia phương pháp nghiên cứu' }).getAttribute('aria-pressed'), 'true')

    // 3) Clicking "Xem minh chứng D4" in Overview switches back to Tab 1 and selects D4
    await m.getByRole('button', { name: /Xem minh chứng D4/ }).click()
    assert.equal(await tabRubric.getAttribute('aria-selected'), 'true')
    await m.locator('#criterion-detail').getByText('Tiêu chí D4 · Phiên mẫu').waitFor()

    // 4) Collapse turn 3 in transcript, then click "Xem đầy đủ" in Tab 1 -> auto-expands and focuses turn 3
    const turn3 = m.locator('#transcript-turn-3')
    const turn3Toggle = turn3.locator('button[aria-expanded]')
    await turn3Toggle.click()
    assert.equal(await turn3Toggle.getAttribute('aria-expanded'), 'false')
    await m.locator('#criterion-detail').getByRole('button', { name: /Xem đầy đủ/ }).click()
    assert.equal(await turn3Toggle.getAttribute('aria-expanded'), 'true')
    assert.equal(await p.evaluate(() => globalThis.document.activeElement?.id), 'transcript-turn-3')

    // 5) Collapse turn 2, switch to Tab 2 (Method expert -> turn 2), click "Xem đầy đủ" -> auto-expands turn 2
    const turn2 = m.locator('#transcript-turn-2')
    const turn2Toggle = turn2.locator('button[aria-expanded]')
    await turn2Toggle.click()
    assert.equal(await turn2Toggle.getAttribute('aria-expanded'), 'false')
    await tabCouncil.click()
    await m.locator('#analysis-panel-council').getByRole('button', { name: /Xem đầy đủ/ }).click()
    assert.equal(await turn2Toggle.getAttribute('aria-expanded'), 'true')
    assert.equal(await p.evaluate(() => globalThis.document.activeElement?.id), 'transcript-turn-2')
  })
})
