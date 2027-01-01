import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { env } from 'node:process'
import { fixture } from './lecturerSessionFixture.mjs'

const endpoint = 'http://127.0.0.1:43198/api/lecturer/sessions'
const ids = n => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0')
const sessions = ['PENDING', 'NEEDS_REVIEW', 'APPROVED'].map((review_status, i) => ({
  session_id: ids(i), thesis_id: ids(i + 10), condition: 'C', status: 'COMPLETED',
  started_at: '2026-12-20T18:15:00Z', ended_at: '2026-12-20T19:00:00Z',
  thesis_title: ['Nghiên cứu ' + 'CôngNghệ'.repeat(18), 'Bản đồ vùng biển', 'Thư viện số'][i],
  student: { id: ids(i + 20), name: ['Đặng Ánh', 'Hà My', 'Minh An'][i] },
  review_status, independent_locked: i === 2, revision: i,
}))
const ok = { json: { sessions } }
const error = (status, code) => ({ status, json: { error: { code, message: 'RAW_SECRET' } } })

async function setup(t, mock = false, detailId) {
  const vite = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-lecturer-list-' + mock,
    define: { 'import.meta.env.VITE_USE_MOCK': JSON.stringify(String(mock)),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify('http://127.0.0.1:43198') },
    server: { host: '127.0.0.1', port: 0 } })
  t.after(() => vite.close())
  await vite.listen()
  const base = vite.resolvedUrls.local[0]
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(12000)
  const calls = [], issues = []
  let reply = ok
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
    const req = route.request()
    const url = req.url()
    if (url.startsWith(base) && !url.startsWith(base + 'api/')) return route.continue()
    if (url.endsWith('/api/sessions') && !mock && req.headers()['x-demo-role'] === 'STUDENT')
      return route.fulfill({ json: { sessions: [] } })
    calls.push([url, req.method(), req.headers()['x-demo-role']])
    if (detailId && url === endpoint + '/' + detailId + '/comparison')
      return route.fulfill(error(409, 'AI_ASSESSMENT_UNAVAILABLE'))
    if (detailId && url === endpoint + '/' + detailId) return route.fulfill({ json: fixture(2, true) })
    if (url !== endpoint || mock) return route.abort()
    const response = await reply
    if (response === 'offline') return route.abort()
    return route.fulfill(response)
  })
  t.after(() => {
    assert.deepEqual(issues, [])
    const urls = detailId ? [endpoint, endpoint + '/' + detailId, endpoint + '/' + detailId + '/comparison'] : calls.map(() => endpoint)
    assert.deepEqual(calls, mock ? [] : urls.map(path => [path, 'GET', 'LECTURER']))
  })
  return { page, calls, url: base + 'lecturer', respond(value) { reply = value },
    folders: page.locator('main li a[id^=folder-]'), filters: page.locator('main [role=radiogroup] label') }
}

async function layout(page, state) {
  await page.evaluate(() => globalThis.document.fonts.ready)
  for (const theme of ['light','dark']) {
    await page.evaluate(mode => {
      const root = globalThis.document.documentElement
      root.dataset.theme = mode
      root.classList.toggle('dark', mode === 'dark')
      root.style.colorScheme = mode
    }, theme)
    for (const width of [1440,390,320]) {
      await page.setViewportSize({ width, height: 900 })
      const bad = await page.locator('html,main,main section,main li,main h2,main p,main a').evaluateAll(nodes =>
        nodes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth).map(el => el.tagName))
      assert.deepEqual(bad, [], [state,theme,width].join(' '))
      if (env.D8_LIST_SHOTS) await page.screenshot({ path: env.D8_LIST_SHOTS + '/' + [state,theme,width].join('-') + '.png', fullPage: true })
    }
  }
}

async function clean(page) {
  assert.doesNotMatch(await page.locator('main').innerText(), /DEMO|thực hành|đặt lại|lượt hỏi đáp|Invalid Date|RAW_SECRET/i)
  assert.deepEqual(await page.evaluate(() => globalThis.reviewReads), [])
}

test('HTTP list · one request, Vietnamese search, statuses, responsive covers and real route', async t => {
  const { page, url, calls, folders, filters } = await setup(t, false, ids(2))
  await page.goto(url)
  await folders.nth(2).waitFor()
  assert.deepEqual(await filters.allTextContents(), ['Tất cả 3','Chờ duyệt 1','Cần xem lại 1','Đã duyệt 1'])
  for (const [i, row] of sessions.entries()) {
    const text = await folders.nth(i).innerText()
    for (const value of [row.student.name, row.thesis_title, row.session_id, '21/12/2026','01:15'])
      assert.ok(text.includes(value), value)
    assert.equal(await folders.nth(i).locator('[data-status]').getAttribute('data-status'), row.review_status)
  }
  await clean(page)
  await layout(page, 'http')
  const search = page.getByRole('searchbox')
  await search.fill('DANG anh')
  assert.equal(await folders.count(), 1)
  await filters.nth(1).click()
  assert.equal(await folders.count(), 1)
  await search.fill('BAN DO')
  await page.getByText('Chưa có hồ sơ chờ duyệt.').waitFor()
  await filters.nth(2).click()
  await folders.getByText('Hà My').waitFor()
  await search.fill('xyz-no-match')
  await page.getByText('Không tìm thấy hồ sơ phù hợp.').waitFor()
  await page.getByText('Xem tất cả hồ sơ').click()
  await filters.nth(3).click()
  assert.equal(calls.length, 1)
  await folders.getByText('Minh An').click()
  await page.waitForURL(url + '?sessionId=' + ids(2))
  await page.getByRole('heading', { name: 'Thư viện số' }).waitFor()
  assert.equal(await page.locator('main [data-session-id]').getAttribute('data-session-id'), ids(2))
  assert.doesNotMatch(await page.locator('main').innerText(), /PRIVATE_|DEMO|thực hành|đặt lại|lượt hỏi đáp|Invalid Date/i)
  assert.deepEqual(await page.evaluate(() => globalThis.reviewReads), [])
  await page.getByText('Đánh giá AI chưa sẵn sàng.').waitFor()
  assert.equal(calls.length, 3)
})

test('HTTP list · pending, empty, network, invalid schema, backend errors and manual retry', async t => {
  const { page, url, calls, respond, folders } = await setup(t)
  const pending = Promise.withResolvers()
  respond(pending.promise)
  await page.goto(url)
  await page.locator('main [aria-busy=true]').waitFor()
  await clean(page)
  await layout(page, 'loading')
  pending.resolve({ json: { sessions: [] } })
  await page.getByText('Chưa có hồ sơ phản biện.').waitFor()
  await layout(page, 'empty')
  const retry = page.getByRole('button', { name: 'Thử lại' })
  for (const [response, message] of [
    ['offline', /kiểm tra mạng/], [{ json: { sessions: [{}] } }, /không hợp lệ/],
    [error(503,'SERVICE_UNAVAILABLE'), /tạm thời/], [error(404,'SESSION_NOT_FOUND'), /Không tìm thấy/],
  ]) {
    respond(response)
    const before = calls.length
    await page.locator('main button').first().click()
    await page.getByRole('alert').filter({ hasText: message }).waitFor()
    await clean(page)
    assert.equal(calls.length, before + 1)
  }
  await layout(page, 'error')
  respond(ok)
  await retry.click()
  await folders.first().waitFor()
  for (const [status, code] of [[401,'INVALID_USER'],[403,'NOT_AUTHORIZED']]) {
    respond(error(status, code))
    await page.goto(url)
    await page.getByRole('alert').filter({ hasText: status === 401 ? /xác thực/ : /không có quyền/ }).waitFor()
    assert.equal(await retry.count(), 0)
    await clean(page)
  }
})

test('HTTP list · client timeout, no automatic retry', async t => {
  const { page, url, calls, respond } = await setup(t)
  const late = Promise.withResolvers()
  respond(late.promise)
  await page.goto(url)
  await page.getByText('Đã hết thời gian chờ tải hồ sơ.').waitFor({ timeout: 22000 })
  assert.equal(calls.length, 1)
  late.resolve(ok)
  await clean(page)
})

test('HTTP list · role change cancels pending load and ignores late response after remount', async t => {
  const { page, url, calls, respond, folders } = await setup(t)
  const late = Promise.withResolvers()
  respond(late.promise)
  const first = page.waitForRequest(endpoint)
  await page.goto(url)
  await first
  const failed = page.waitForEvent('requestfailed', req => req.url() === endpoint)
  await page.getByRole('button', { name: 'Sinh viên', exact: true }).click()
  await failed
  await page.goBack()
  await page.getByText(/Hãy chọn vai trò Giảng viên/).waitFor()
  assert.equal(calls.length, 1)
  assert.equal(await folders.count(), 0)
  respond({ json: { sessions: [sessions[2]] } })
  await page.getByRole('button', { name: 'Giảng viên', exact: true }).click()
  await folders.getByText('Minh An').waitFor()
  late.resolve(ok)
  await page.waitForTimeout(150)
  assert.equal(calls.length, 2)
  assert.equal(await folders.count(), 1)
  assert.equal(await page.getByRole('alert').count(), 0)
})

test('MOCK list · existing covers, open and close without HTTP', async t => {
  const { page, url, folders, filters } = await setup(t, true)
  await page.goto(url)
  await folders.nth(3).waitFor()
  await layout(page, 'mock')
  await filters.nth(2).click()
  await folders.first().click()
  await page.locator('main dl').waitFor()
  await page.getByText('Quay lại danh sách').click()
  await folders.first().waitFor()
  assert.ok(await filters.nth(2).locator('input').isChecked())
})
