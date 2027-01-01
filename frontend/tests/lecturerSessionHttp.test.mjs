import assert from 'node:assert/strict'
import { test } from 'node:test'
import { env } from 'node:process'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { fixture, id } from './lecturerSessionFixture.mjs'

const origin = 'http://127.0.0.1:43199'
const endpoint = origin + '/api/lecturer/sessions/'
const path = n => '/lecturer?sessionId=' + id(n)

async function setup(t, mock = false) {
  const vite = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-lecturer-detail-' + mock,
    define: { 'import.meta.env.VITE_USE_MOCK': JSON.stringify(String(mock)),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(origin) },
    server: { host: '127.0.0.1', port: 0 } })
  t.after(() => vite.close())
  await vite.listen()
  const base = vite.resolvedUrls.local[0]
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(12000)
  const calls = [], issues = []
  let response = { json: fixture() }
  page.on('pageerror', e => issues.push(e.message))
  await page.addInitScript(() => {
    globalThis.localStorage.setItem('adc.demo.role', 'LECTURER')
    globalThis.reviewReads = []
    const get = globalThis.Storage.prototype.getItem
    globalThis.Storage.prototype.getItem = function (key) {
      if (key.startsWith('adc.demo.review.')) globalThis.reviewReads.push(key)
      return get.call(this, key)
    }
  })
  await page.route('**/*', async route => {
    const r = route.request(), url = r.url()
    if (url.startsWith(base) && !url.startsWith(base + 'api/')) return route.continue()
    if (!mock && url === origin + '/api/sessions' && r.headers()['x-demo-role'] === 'STUDENT' && r.method() === 'GET')
      return route.fulfill({ json: { sessions: [] } })
    if (!mock && url === endpoint + id(0) + '/comparison' && r.method() === 'GET' &&
      r.headers()['x-demo-role'] === 'LECTURER') {
      calls.push(url)
      return route.fulfill({ status: 409, json: { error: { code: 'AI_ASSESSMENT_UNAVAILABLE', message: 'Unavailable' } } })
    }
    if (mock || ![endpoint + id(0), endpoint + id(1)].includes(url) ||
      r.method() !== 'GET' || r.headers()['x-demo-role'] !== 'LECTURER') {
      issues.push(url)
      return route.abort()
    }
    calls.push(url)
    const value = await (typeof response === 'function' ? response() : response)
    if (value === 'offline') return route.abort()
    return route.fulfill(value)
  })
  t.after(() => assert.deepEqual(issues, []))
  return { page, calls, respond(v) { response = v }, open: (suffix = path(0)) => page.goto(new globalThis.URL(suffix, base).href) }
}

async function fit(page, state) {
  await page.evaluate(() => globalThis.document.fonts.ready)
  for (const theme of ['light','dark']) {
    await page.evaluate(mode => {
      const root = globalThis.document.documentElement
      root.classList.toggle('dark', mode === 'dark')
      root.dataset.theme = mode
      root.style.colorScheme = mode
    }, theme)
    for (const width of [1440,768,390,320]) {
      await page.setViewportSize({ width, height: 900 })
      const wide = await page.locator('html, main, main section, main li, main p, main button, main blockquote, main [data-notes]')
        .evaluateAll(nodes => nodes.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth).map(n => n.tagName))
      assert.deepEqual(wide, [], [state,theme,width].join(' '))
      if (state === 'http') {
        const below = await page.locator('[data-notes=true]').first().evaluate(el =>
          el.lastElementChild.getBoundingClientRect().top >= el.firstElementChild.getBoundingClientRect().bottom)
        assert.equal(below, width < 1024)
      }
      if (env.D8_DETAIL_SHOTS) await page.screenshot({ fullPage: true,
        path: env.D8_DETAIL_SHOTS + '/' + [state, theme, width].join('-') + '.png' })
    }
  }
}

test('HTTP direct URL and reload · metadata, evidence anchors, modes and repeated citation focus', async t => {
  const { page, calls, open } = await setup(t)
  await open()
  const turns = page.locator('main li[data-turn-index]')
  await turns.last().waitFor()
  assert.deepEqual(await page.locator('main dd').allTextContents(), ['Đặng Ánh','01:15 21/12/2026','3'])
  assert.equal(await page.locator('main [data-status]').getAttribute('data-status'), 'PENDING')
  assert.equal(await page.locator('main h1').textContent(), fixture().thesis_title)
  assert.deepEqual(await turns.evaluateAll(items => items.map(el => [el.dataset.turnIndex, el.dataset.turnId])),
    fixture().turns.map(v => [String(v.turn_index), v.turn_id]))
  const headings = await turns.locator('h3').allTextContents()
  assert.match(headings[0], /Chuyên gia nội dung nghiên cứu.*Mở đầu/)
  assert.match(headings[1], /Chuyên gia phương pháp nghiên cứu.*Đào sâu/)
  assert.match(headings[2], /Chuyên gia đánh giá lập luận.*Làm rõ/)
  for (const [i, turn] of fixture().turns.entries()) {
    const item = turns.nth(i)
    assert.ok((await item.textContent()).includes(turn.raw_ai_question))
    const label = item.locator('[data-notes] > div > p').nth(2)
    assert.equal(await label.textContent(), 'Câu trả lời của sinh viên' + [' · Văn bản',' · Giọng nói',''][i])
    assert.equal(await item.locator('[data-notes] > div > p').nth(3).textContent(), turn.student_answer ?? 'Chưa có câu trả lời.')
  }
  assert.equal(await turns.last().locator('sup,ol').count(), 0)
  assert.equal(await page.locator('main [data-turn-index="99"]').count(), 0)
  await fit(page, 'http')
  const focused = item => item.evaluate(el => el.ownerDocument.activeElement === el)
  for (const n of [1,2]) {
    const item = turns.nth(n - 1)
    const ref = item.getByRole('button', { name: 'Xem chú thích ' + n })
    const note = item.locator('li[id^=note-]')
    await ref.click()
    assert.ok(await focused(note))
    assert.equal(await ref.getAttribute('aria-controls'), await note.getAttribute('id'))
    assert.match(await note.textContent(), /Trang 3/)
    assert.ok((await note.textContent()).includes(id(90)))
    assert.equal(await note.locator('blockquote').textContent(), fixture().turns[n-1].evidence_chunks[0].snippet)
    await note.getByRole('button').click()
    assert.ok(await focused(ref))
  }
  const toggle = turns.first().locator('h3 button')
  await toggle.press('Space')
  assert.ok(await focused(toggle))
  assert.equal(await turns.nth(1).locator('sup button').innerText(), '[2]')
  await toggle.press('Enter')
  assert.deepEqual(calls, [endpoint + id(0)])
  await page.reload()
  await turns.last().waitFor()
  assert.deepEqual(calls, [endpoint + id(0), endpoint + id(0)])
  assert.deepEqual(await page.evaluate(() => globalThis.reviewReads), [])
})

test('HTTP detail · invalid URLs, loading, private data, malformed replies, access errors and retry', async t => {
  const { page, calls, respond, open } = await setup(t)
  const alert = page.getByRole('alert')
  for (const value of ['bad', '', '00000000-0000-0000-0000-000000000000', id(0) + '&sessionId=' + id(1)]) {
    await open('/lecturer?sessionId=' + value)
    await alert.waitFor()
    assert.ok(await page.getByText('Quay lại danh sách').isVisible())
  }
  assert.equal(calls.length, 0)
  const pending = Promise.withResolvers()
  respond(pending.promise)
  await open()
  await page.locator('main [aria-busy=true]').waitFor()
  await fit(page, 'loading')
  pending.resolve({ json: fixture(1) })
  await alert.filter({ hasText: /không khớp/ }).waitFor()
  await fit(page, 'error')
  const invalid = fixture()
  invalid.turns[2].input_mode = 'CHAT'
  const leak = { ...fixture(), ai_pre_hitl: fixture(0, true).ai_pre_hitl }
  for (const [response, pattern] of [
    ['offline', /kết nối/], [{ body: '{' }, /không hợp lệ/], [{ json: invalid }, /không hợp lệ/],
    [{ json: leak }, /không hợp lệ/],
  ]) {
    respond(response)
    const count = calls.length
    await page.getByText('Thử lại').click()
    await page.locator('main [aria-busy=false]').waitFor()
    await alert.filter({ hasText: pattern }).waitFor()
    assert.equal(calls.length, count + 1)
    assert.equal(await page.locator('main dl').count(), 0)
    assert.doesNotMatch(await page.locator('main').innerText(), /PRIVATE_|DEMO|thực hành/i)
  }
  respond({ json: fixture(0, true) })
  await page.getByText('Thử lại').click()
  await page.locator('main [data-status=APPROVED]').waitFor()
  assert.doesNotMatch(await page.locator('main').textContent(), /PRIVATE_|Đánh giá sơ bộ|DEMO/)
  await page.getByText('Đánh giá AI chưa sẵn sàng.').waitFor()
  assert.equal(calls.length, 7)
  for (const [status, code, pattern] of [[401,'INVALID_USER',/xác thực/],[403,'NOT_AUTHORIZED',/quyền/],
    [404,'SESSION_NOT_FOUND',/Không tìm thấy/]]) {
    respond({ status, json: { error: { code, message: 'RAW_SECRET' } } })
    await open()
    await alert.filter({ hasText: pattern }).waitFor()
    assert.doesNotMatch(await page.locator('main').innerText(), /RAW_SECRET|DEMO/)
  }
  assert.deepEqual(calls, [...Array(6).fill(endpoint + id(0)), endpoint + id(0) + '/comparison',
    ...Array(3).fill(endpoint + id(0))])
})

test('HTTP detail · late A cannot overwrite B, switch role aborts pending lecturer request', async t => {
  const { page, calls, respond, open } = await setup(t)
  const switchTo = n => page.evaluate(url => {
    globalThis.history.pushState({}, '', url)
    globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'))
  }, path(n))
  const a = Promise.withResolvers()
  await page.addInitScript(prefix => {
    const send = globalThis.fetch
    globalThis.detailSignals = []
    globalThis.fetch = (url, options) => {
      if (String(url).startsWith(prefix)) globalThis.detailSignals.push(options.signal)
      return send(url, options)
    }
  }, endpoint)
  const first = Promise.withResolvers()
  respond(() => { first.resolve(); return a.promise })
  await open()
  await first.promise
  const aborted = index => page.waitForFunction(i => globalThis.detailSignals[i]?.aborted, index)
  respond({ json: fixture(1) })
  await switchTo(1)
  await page.getByText(fixture(1).thesis_title).waitFor()
  await aborted(0)
  a.resolve({ json: fixture() })
  await page.getByText('Thu gọn tất cả').click()
  assert.equal(await page.locator('main h1').textContent(), fixture(1).thesis_title)
  const again = Promise.withResolvers()
  const next = Promise.withResolvers()
  respond(() => { next.resolve(); return again.promise })
  await switchTo(0)
  await next.promise
  assert.equal(await page.locator('main dl').count(), 0)
  await page.getByRole('button', { name: 'Sinh viên', exact: true }).click()
  await aborted(2)
  again.resolve({ json: fixture() })
  await page.goBack()
  await page.getByText(/Hãy chọn vai trò Giảng viên/).waitFor()
  assert.equal(await page.locator('main [data-turn-id]').count(), 0)
  assert.deepEqual(calls, [endpoint + id(0),endpoint + id(1),endpoint + id(0)])
})

test('HTTP detail · timeout is recoverable without automatic retry', async t => {
  const { page, calls, respond, open } = await setup(t)
  const pending = Promise.withResolvers()
  respond(pending.promise)
  await open()
  await page.getByText(/hết thời gian chờ/).waitFor({ timeout: 22000 })
  assert.deepEqual(calls, [endpoint + id(0)])
  pending.resolve({ json: fixture() })
  assert.ok(await page.getByText('Thử lại').isVisible())
})

test('MOCK detail · unchanged academic transcript, responsive, no API', async t => {
  const { page, open } = await setup(t, true)
  await open('/lecturer')
  await page.locator('main li a').filter({ hasText: 'Sinh viên 01' }).click()
  await page.locator('main h3 button').first().waitFor()
  await fit(page, 'mock')
})
