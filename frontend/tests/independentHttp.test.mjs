import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { fixture, id } from './lecturerSessionFixture.mjs'
import { publication, sessionDto } from './studentResultFixture.mjs'

const origin = 'http://127.0.0.1:43201'
const url = origin + '/api/lecturer/sessions/'
const date = '2026-12-21T01:00:00Z'
let vite, browser, desk
before(async () => {
  vite = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-draft-http',
    server: { host: '127.0.0.1', port: 0 }, define: {
      'import.meta.env.VITE_USE_MOCK': JSON.stringify('false'),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(origin),
    } })
  await vite.listen()
  desk = vite.resolvedUrls.local[0] + 'lecturer?sessionId='
  browser = await chromium.launch({ channel: 'chrome' })
})
after(async () => { await browser?.close(); await vite?.close() })

const error = (status, code) => ({ status, json: { error: { code, message: 'SECRET_RAW' } } })
const panel = page => page.locator('section[aria-labelledby=independent-title]')
const save = page => panel(page).getByRole('button', { name: 'Lưu nháp', exact: true })
const overall = page => panel(page).locator('textarea').last()

const waitText = (page, text) => panel(page).getByText(text, { exact: true }).first().waitFor()
async function setup(t, detail = fixture(), journey = false) {
  const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' })
  const issues = []
  const server = { detail, locks: [], comparisons: 0, puts: [], gets: [], failRead: false, decisions: [], lists: 0 }
  t.after(async () => {
    await context.close()
    assert.deepEqual(issues, [])
  })
  const reads = []
  await context.addInitScript(student => {
    if (!student) globalThis.localStorage.setItem('adc.demo.role', 'LECTURER')
    const get = globalThis.Storage.prototype.getItem
    globalThis.Storage.prototype.getItem = function (key) {
      if (key.startsWith('adc.demo.review.')) throw new Error('unexpected demo storage')
      return get.call(this, key)
    }
  }, journey)
  await context.route('**/*', async route => {
    const r = route.request(), path = r.url()
    if (path.startsWith(vite.resolvedUrls.local[0]) && !path.includes('/api/')) return route.continue()
    if (journey && r.headers()['x-demo-role'] === 'STUDENT' && r.method() === 'GET') {
      const root = origin + '/api/sessions'
      if (path === root) return route.fulfill({ json: { sessions: [] } })
      reads.push(path)
      if (path === root + '/' + id(0)) return route.fulfill({ json: sessionDto(server.detail) })
      if (path === root + '/' + id(0) + '/result') return route.fulfill(publication(server.detail))
    }
    if (r.headers()['x-demo-role'] === 'LECTURER') {
      if (path === url.slice(0,-1) && r.method() === 'GET') {
        server.lists++
        const { session_id, thesis_id, condition, status, started_at, ended_at, student, thesis_title, review } = server.detail
        const { revision, independent_locked, review_status } = review
        return route.fulfill({ json: { sessions: [{ session_id, thesis_id, condition, status, started_at,
          ended_at, student, thesis_title, revision, independent_locked, review_status }] } })
      }
      const action = path.slice((url + id(0) + '/').length)
      if (path.startsWith(url + id(0) + '/') && ((action === 'draft' && r.method() === 'PUT' && r.postDataJSON().draft)
        || (['approve','review'].includes(action) && r.method() === 'POST'))) {
        const body = r.postDataJSON()
        server.decisions.push([action, body])
        const record = server.detail.review
        if (record.review_status === 'APPROVED') return route.fulfill(error(409,'REVIEW_ALREADY_APPROVED'))
        if (body.revision !== record.revision) return route.fulfill(error(409,'REVIEW_CONFLICT'))
        const commit = () => {
          if (action === 'draft') record.draft = body.draft
          if (action === 'review') {
            record.review_status = body.action === 'REQUEST_REVIEW' ? 'NEEDS_REVIEW' : 'PENDING'
            record.review_reason = body.reason?.trim() || null
          }
          if (action === 'approve') Object.assign(record, { review_status: 'APPROVED', final_post_hitl: body.final,
            lecturer: { id: id(51), name: 'Giảng viên kiểm thử' }, approved_at: date })
          record.updated_at = date
          record.revision++
          return { json: record }
        }
        return server.decide ? server.decide(route, commit) : route.fulfill(commit())
      }
      if (r.method() === 'GET' && [url + id(0), url + id(1)].includes(path)) {
        server.gets.push(path)
        if (server.failRead) return route.abort()
        return route.fulfill({ json: path.endsWith(id(1)) ? fixture(1) : server.detail })
      }
      if (r.method() === 'POST' && path === url + id(0) + '/lock') {
        const body = r.postDataJSON()
        server.locks.push(body)
        const record = server.detail.review
        if (body.revision !== record.revision) return route.fulfill(error(409, 'REVIEW_CONFLICT'))
        const commit = () => {
          delete record.independent_draft
          Object.assign(record, { revision: record.revision + 1, updated_at: date,
            independent_locked: true, independent: body.assessment })
          server.detail.ai_pre_hitl = fixture(0,true).ai_pre_hitl
          return { json: record }
        }
        return server.lock ? server.lock(route, commit) : route.fulfill(commit())
      }
      if (r.method() === 'GET' && path === url + id(0) + '/comparison' && server.detail.review.independent_locked) {
        server.comparisons++
        const { session_id, revision, independent, final_post_hitl } = server.detail.review
        const json = { session_id, revision, independent, final_post_hitl, ai_pre_hitl: server.detail.ai_pre_hitl }
        return server.compare ? server.compare(route, json) : route.fulfill({ json })
      }
      if (r.method() === 'PUT' && path === url + id(0) + '/draft') {
        const body = r.postDataJSON()
        server.puts.push(body)
        const record = server.detail.review
        if (body.revision !== record.revision) return route.fulfill(error(409, 'REVIEW_CONFLICT'))
        const commit = () => {
          server.detail.review = { ...record, revision: record.revision + 1, updated_at: date,
            independent: null, independent_draft: body.independent_draft }
          return { json: server.detail.review }
        }
        if (server.write) return server.write(route, commit)
        return route.fulfill(commit())
      }
    }
    issues.push([r.method(), path])
    return route.abort()
  })
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    page.on('pageerror', e => issues.push(e.message))
    if (journey) return page
    await page.goto(desk + id(0))
    await panel(page).waitFor()
    assert.equal(await page.locator('section[aria-label="Đánh giá sơ bộ của AI"], dialog[open]').count(), 0)
    assert.doesNotMatch(await page.locator('main').textContent(), /PRIVATE_|DEMO|SECRET_RAW/)
    return page
  }
  return { server, open, page: await open(), reads }
}

test('student result · shared session from unpublished through lecturer approval and student reload', async t => {
  const { page, server, reads } = await setup(t, fixture(), true)
  const result = vite.resolvedUrls.local[0] + 'result?sessionId=' + id(0)
  await page.goto(result)
  await page.getByText('Chờ giảng viên đánh giá').waitFor()
  assert.deepEqual(counts(server), [0,0,0])
  await button(page,'Giảng viên').click()
  await page.locator('a[id^=folder-]').first().click()
  await panel(page).waitFor()
  for (let i = 1; i <= 5; i++) await panel(page).locator('input[name=D' + i + '][value="2"]').press('Space')
  await overall(page).fill('PRIVATE_INDEPENDENT')
  await save(page).click()
  await waitText(page,'Đã lưu')
  await submitLock(page)
  await scoreFinal(page,[4,1,'NE-O',3,'NE-V'])
  await comment(page).fill('Kết quả đã công bố')
  await override(page).fill('PRIVATE_OVERRIDE')
  await decisionButton(page).click()
  await approveButton(page).click()
  await official(page).waitFor()
  await comparison(page).waitFor()
  assert.deepEqual(counts(server), [1,1,2])
  assert.equal(server.puts.length, 1)
  assert.equal(server.decisions.length, 1)
  await button(page,'Sinh viên').click()
  await page.waitForURL(vite.resolvedUrls.local[0])
  await page.goto(result)
  for (const reload of [false,true]) {
    if (reload) await page.reload()
    await official(page).getByText('ĐÃ DUYỆT',{ exact: true }).waitFor()
    assert.deepEqual(await official(page).locator('dd strong').allTextContents(),
      ['Mức 4','Mức 1','Mức NE-O','Mức 3','Mức NE-V'])
    assert.match(await official(page).innerText(), /Kết quả đã công bố/)
    assert.doesNotMatch(await page.locator('main').textContent(), /PRIVATE_|DEMO/)
    assert.equal(await page.locator('main textarea,main input,main select').count(), 0)
  }
  const session = origin + '/api/sessions/' + id(0)
  assert.deepEqual(reads, [session,session+'/result',session,session+'/result',session,session+'/result'])
  assert.deepEqual(counts(server), [1,1,2])
})

test('independent HTTP · partial and complete drafts, exact turns, keyboard, F5, responsive layout', async t => {
  const { page, server } = await setup(t)
  const form = panel(page)
  await waitText(page, 'Chưa lưu')
  assert.deepEqual(await form.locator('form h3').allTextContents(), ['D1','D2','D3','D4','D5'])
  assert.equal(await form.locator('input:checked').count(), 0)
  const radio = (n, score) => form.locator('input[name=D' + n + '][value="' + score + '"]')
  await radio(1, 1).press('Space')
  await form.getByRole('button', { name: 'Bỏ chọn điểm D1' }).click()
  assert.equal(await form.locator('input:checked').count(), 0)
  await radio(1, 1).press('Space')
  const reason = 'Nhận xét tiếng Việt.\n\n' + 'Minhchứng'.repeat(90)
  await form.locator('textarea').first().fill(reason)
  await overall(page).fill('Tổng quan')
  const second = page.locator('[data-turn-index="2"] h3 button')
  await second.click()
  await form.getByText('Xem lượt 2', { exact: true }).first().press('Enter')
  assert.equal(await second.getAttribute('aria-expanded'), 'true')
  assert.equal(await second.evaluate(el => el === el.ownerDocument.activeElement), true)
  const boxes = form.getByRole('checkbox')
  assert.equal(await boxes.count(), 10)
  await boxes.nth(0).check()
  await boxes.nth(1).check()
  assert.equal(server.puts.length, 0)
  await save(page).click()
  await waitText(page, 'Đã lưu')
  const body = server.puts[0]
  assert.deepEqual(Object.keys(body).sort(), ['independent_draft','revision'])
  assert.equal(body.revision, 0)
  assert.deepEqual(body.independent_draft.dimensions.D1, { score: 1, evidence_turns: [1,2], rationale: reason })
  assert.deepEqual(Object.values(body.independent_draft.dimensions).map(d => d.score), [1,null,null,null,null])
  await page.reload()
  await waitText(page, 'Đã lưu')
  assert.equal(await form.locator('textarea').first().inputValue(), reason)
  assert.equal(await overall(page).inputValue(), 'Tổng quan')
  assert.ok(await boxes.nth(0).isChecked() && await boxes.nth(1).isChecked())
  for (const [i, value] of [2,3,4,'NE-O','NE-V'].entries()) await radio(i+1, value).press('Space')
  await save(page).click()
  await waitText(page, 'Đã lưu')
  assert.equal(server.puts[1].revision, 1)
  await page.reload()
  await waitText(page, 'Đã lưu')
  assert.deepEqual(await form.locator('input[type=radio]:checked').evaluateAll(nodes => nodes.map(n => n.value)),
    ['2','3','4','NE-O','NE-V'])
  await page.evaluate(() => globalThis.document.fonts.ready)
  for (const theme of ['light','dark']) {
    await page.evaluate(mode => {
      const root = globalThis.document.documentElement
      root.classList.toggle('dark', mode === 'dark')
      root.dataset.theme = mode
      root.style.colorScheme = mode
    }, theme)
    for (const width of [1440,390,320]) {
      await page.setViewportSize({ width, height: 900 })
      const wide = await page.locator('html,main,main section,main form,main fieldset,main button,main textarea')
        .evaluateAll(nodes => nodes.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map(n => n.tagName))
      assert.deepEqual(wide, [], theme + width)
      await form.scrollIntoViewIfNeeded()
      await page.screenshot()
    }
  }
  assert.deepEqual([server.gets.length, server.puts.length], [3,2])
})

test('single PUT while typing, failed save retains newer edit, NEEDS_REVIEW and complete independent restore', async t => {
  const detail = fixture()
  Object.assign(detail.review, { independent: fixture(0,true).review.independent, review_status: 'NEEDS_REVIEW',
    revision: 4, updated_at: date, draft: { comment: 'Khác', override_reason: '' } })
  const { page, server } = await setup(t, detail)
  assert.equal(await overall(page).inputValue(), 'Nhận xét độc lập')
  assert.equal(await panel(page).locator('input[type=radio]:checked').count(), 5)
  const gate = Promise.withResolvers()
  server.write = async (route, commit) => { await gate.promise; await route.fulfill(commit()) }
  await overall(page).fill('Bản đầu')
  await save(page).evaluate(el => { el.click(); el.click() })
  await waitText(page, 'Đang lưu…')
  await overall(page).fill('Sửa trong lúc lưu')
  gate.resolve()
  await waitText(page, 'Có thay đổi chưa lưu')
  assert.equal(server.puts.length, 1)
  assert.deepEqual(Object.keys(server.puts[0].independent_draft).sort(), ['dimensions','overall_feedback'])
  assert.equal(server.detail.review.draft.comment, 'Khác')
  server.write = route => route.fulfill(error(400, 'INVALID_DRAFT'))
  await save(page).click()
  await waitText(page, 'Lưu thất bại')
  assert.equal(await overall(page).inputValue(), 'Sửa trong lúc lưu')
  assert.deepEqual(server.puts.map(b => b.revision), [4,5])
  assert.equal(server.gets.length, 1)
})

test('two tabs · conflict preserves local edits, blocks writes until explicit decision', async t => {
  const { page, open, server } = await setup(t)
  const other = await open()
  await overall(page).fill('Máy chủ')
  await overall(other).fill('Bản khác')
  await save(page).click()
  await waitText(page, 'Đã lưu')
  await save(other).click()
  await waitText(other, 'Bản nháp chưa đồng bộ')
  assert.ok(await save(other).isDisabled())
  assert.equal(await overall(other).inputValue(), 'Bản khác')
  assert.equal(server.detail.review.independent_draft.overall_feedback, 'Máy chủ')
  await other.getByText('Bỏ nháp trên máy và dùng bản máy chủ').click()
  assert.equal(await overall(other).inputValue(), 'Máy chủ')
  assert.deepEqual([server.gets.length, server.puts.length], [3,2])
})

test('unknown commit · failed reconciliation, manual GET only, corrupt replies and matching draft', async t => {
  const { page, server } = await setup(t)
  server.write = (route, commit) => {
    commit()
    server.failRead = true
    return route.fulfill(error(500, 'SESSION_COMMIT_UNKNOWN'))
  }
  await overall(page).fill('Đối soát')
  await save(page).click()
  await waitText(page, 'Chưa xác minh được kết quả lưu')
  assert.equal(await overall(page).inputValue(), 'Đối soát')
  assert.ok(await save(page).isDisabled())
  server.failRead = false
  await page.getByText('Tải lại dữ liệu').click()
  await waitText(page, 'Đã lưu')
  assert.deepEqual([server.gets.length, server.puts.length], [3,1])
  for (const [i, reply] of [() => ({ body: '{' }), () => ({ json: {} }),
    r => ({ json: { ...r, session_id: id(1) } }), r => ({ json: { ...r, revision: 99 } }),
    () => null].entries()) {
    server.write = (route, commit) => {
      const value = reply(commit().json)
      return value ? route.fulfill(value) : route.abort()
    }
    await overall(page).fill('Bản ' + i)
    await save(page).click()
    await waitText(page, 'Đã lưu')
    assert.equal(server.gets.length, 4 + i)
    assert.equal(server.puts.length, 2 + i)
  }
})

test('new revision alone does not prove a save, explicit conflict resolution never retries PUT', async t => {
  const { page, server } = await setup(t)
  server.write = (route, commit) => {
    const response = commit()
    response.json.independent_draft.dimensions.D2.rationale = 'Thay đổi từ tab khác'
    return route.fulfill(response)
  }
  await overall(page).fill('Nội dung ban đầu')
  await save(page).click()
  await waitText(page, 'Bản nháp chưa đồng bộ')
  assert.ok(await save(page).isDisabled())
  await page.getByText('Giữ nháp để chỉnh sửa').click()
  await waitText(page, 'Có thay đổi chưa lưu')
  assert.deepEqual([server.gets.length, server.puts.length], [2,1])
  server.write = route => {
    server.detail = fixture(0, true)
    server.detail.ai_pre_hitl.overall_feedback = 'AI sau khóa'
    for (const row of Object.values(server.detail.ai_pre_hitl.dimensions)) row.rationale = 'AI đã xác nhận'
    return route.fulfill(error(409, 'REVIEW_ALREADY_APPROVED'))
  }
  await save(page).click()
  await waitText(page, 'Bản nháp chưa đồng bộ')
  assert.equal(server.puts[1].revision, 1)
  assert.equal(await save(page).count(), 0)
  assert.match(await panel(page).innerText(), /Nội dung ban đầu/)
  await page.getByText('AI sau khóa').waitFor()
  assert.equal(server.comparisons, 1)
  assert.doesNotMatch(await page.locator('main').textContent(), /PRIVATE_/)
})

test('timeout after commit · GET confirms the draft without a second PUT', async t => {
  const { page, server } = await setup(t)
  const gate = Promise.withResolvers()
  server.write = async (route, commit) => {
    const value = commit()
    await gate.promise
    await route.fulfill(value)
  }
  await overall(page).fill('Đã gửi')
  await save(page).click()
  await panel(page).getByText('Đã lưu', { exact: true }).first().waitFor({ timeout: 22000 })
  gate.resolve()
  assert.deepEqual([server.gets.length, server.puts.length], [2,1])
})

test('locked and approved read-only · AI after confirmed lock, late lock keeps local copy', async t => {
  const { page, server } = await setup(t)
  server.write = route => {
    server.detail = fixture(0, true)
    Object.assign(server.detail.review, { review_status: 'PENDING', final_post_hitl: null, lecturer: null, approved_at: null })
    return route.fulfill(error(409, 'INDEPENDENT_ALREADY_LOCKED'))
  }
  await overall(page).fill('Chưa gửi được')
  await save(page).click()
  await waitText(page, 'Bản nháp chưa đồng bộ')
  assert.match(await panel(page).innerText(), /Chưa gửi được/)
  for (const approved of [false,true]) {
    if (approved) server.detail = fixture(0,true)
    await page.reload()
    await waitText(page, 'Đã khóa đánh giá độc lập')
    assert.equal(await panel(page).locator('input,textarea,form').count(), 0)
    await page.getByRole('region', { name: 'Đối chiếu điểm' }).waitFor()
    assert.match(await page.locator('main').textContent(), /PRIVATE_ASSESSMENT/)
  }
  assert.equal(server.puts.length, 1)
})

test('changing session cancels pending PUT, never transfers the rubric', async t => {
  const { page, server } = await setup(t)
  const gate = Promise.withResolvers(), entered = Promise.withResolvers()
  server.write = async (route, commit) => {
    const value = commit()
    entered.resolve()
    await gate.promise
    await route.fulfill(value)
  }
  await overall(page).fill('Phiên A')
  const failed = page.waitForEvent('requestfailed', r => r.method() === 'PUT')
  await save(page).click()
  await entered.promise
  await page.evaluate(next => {
    globalThis.history.pushState({}, '', next)
    globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'))
  }, desk + id(1))
  await failed
  await waitText(page, 'Chưa lưu')
  gate.resolve()
  assert.equal(await overall(page).inputValue(), '')
  assert.deepEqual([server.gets.length, server.puts.length], [2,1])
})

const lockButton = page => panel(page).getByRole('button', { name: 'Khóa đánh giá độc lập', exact: true })
const confirm = page => page.getByRole('button', { name: 'Xác nhận khóa' })
const comparison = page => page.getByRole('region', { name: 'Đối chiếu điểm' })
const counts = s => [s.gets.length, s.locks.length, s.comparisons]
function complete() {
  const d = fixture()
  Object.assign(d.review, { revision: 4, updated_at: date, independent: fixture(0,true).review.independent })
  return d
}
async function submitLock(page) {
  await lockButton(page).click()
  await confirm(page).click()
}
async function checkWidths(page) {
  for (const dark of [false,true]) {
    await page.evaluate(value => {
      const root = globalThis.document.documentElement
      root.classList.toggle('dark', value)
      root.dataset.theme = value ? 'dark' : 'light'
      root.style.colorScheme = root.dataset.theme
    }, dark)
    for (const width of [1440,390,320]) {
      await page.setViewportSize({ width, height: 900 })
      const wide = await page.locator('html,main,main section,main dialog,main details,main dd,main p').evaluateAll(nodes =>
        nodes.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map(n => n.tagName))
      assert.deepEqual(wide, [], String(width))
      await page.screenshot()
    }
  }
}

test('lock · missing scores, cancel, newest rubric, single POST, disclosure and F5', async t => {
  const { page, server } = await setup(t)
  await page.reload()
  await lockButton(page).click()
  await panel(page).getByRole('alert').filter({ hasText: 'D1, D2, D3, D4, D5' }).waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 0)
  const scores = [3,2,'NE-O','NE-V',4]
  for (const [i,score] of scores.entries())
    await panel(page).locator('input[name=D' + (i+1) + '][value="' + score + '"]').press('Space')
  await save(page).click()
  await waitText(page, 'Đã lưu')
  await lockButton(page).press('Enter')
  await checkWidths(page)
  await page.getByRole('button', { name: 'Hủy', exact: true }).press('Enter')
  assert.equal(await lockButton(page).evaluate(b => b === b.ownerDocument.activeElement), true)
  assert.deepEqual(counts(server), [2,0,0])
  await overall(page).fill('Chưa lưu lần cuối')
  const gate = Promise.withResolvers(), entered = Promise.withResolvers()
  server.lock = async (route, commit) => {
    const value = commit()
    const ai = server.detail.ai_pre_hitl.dimensions
    ai.D3.score = 'NE-V'
    ai.D4.score = 'NE-V'
    ai.D1.rationale = 'Lậpluận'.repeat(110)
    ai.D1.evidence_turns = [2]
    entered.resolve()
    await gate.promise
    await route.fulfill(value)
  }
  await lockButton(page).click()
  await confirm(page).evaluate(b => { b.click(); b.click() })
  await entered.promise
  assert.deepEqual(counts(server), [2,1,0])
  assert.equal(await page.locator('section[aria-label="Đánh giá sơ bộ của AI"]').count(), 0)
  gate.resolve()
  await comparison(page).waitFor()
  assert.deepEqual(counts(server), [2,1,1])
  assert.equal(server.puts.length, 1)
  assert.deepEqual(server.locks[0], { revision: 1, assessment: {
    session_id: id(0), scorer_type: 'LECTURER_INDEPENDENT', overall_feedback: 'Chưa lưu lần cuối',
    dimensions: server.puts[0].independent_draft.dimensions } })
  assert.equal(await panel(page).locator('form').count(), 0)
  assert.deepEqual(await comparison(page).getByText(/^(Giống nhau|Khác nhau)$/).allTextContents(),
    ['Giống nhau','Khác nhau','Khác nhau','Giống nhau','Khác nhau'])
  await comparison(page).locator('summary').first().click()
  await checkWidths(page)
  await comparison(page).getByText('Xem lượt 2').first().click()
  assert.equal(await page.locator('[data-turn-index="2"] h3 button:focus').count(), 1)
  await page.reload()
  await comparison(page).waitFor()
  assert.deepEqual(counts(server), [3,1,2])
})

for (const committed of [true,false]) test('lock · timeout, committed=' + committed, async t => {
  const { page, server } = await setup(t, complete())
  const gate = Promise.withResolvers()
  server.lock = async route => {
    await gate.promise
    await route.abort()
  }
  if (committed) server.lock = async (route, commit) => {
    commit()
    await gate.promise
    await route.abort()
  }
  await overall(page).fill('Nội dung cần giữ')
  await submitLock(page)
  await panel(page).getByRole('status').filter({ hasText: committed ? 'Đã khóa' : 'Chưa khóa' }).waitFor({ timeout: 22000 })
  gate.resolve()
  if (committed) await comparison(page).waitFor()
  else assert.equal(await overall(page).inputValue(), 'Nội dung cần giữ')
  assert.deepEqual(counts(server), [2,1,Number(committed)])
})

test('lock · uncertain commit, blocked reconciliation, manual GET only', async t => {
  const { page, server } = await setup(t, complete())
  server.lock = (route, commit) => {
    commit()
    server.failRead = true
    return route.fulfill(error(500,'SESSION_COMMIT_UNKNOWN'))
  }
  await submitLock(page)
  const retry = page.getByText('Tải lại dữ liệu')
  await retry.waitFor()
  assert.ok(await lockButton(page).isDisabled())
  assert.deepEqual(counts(server), [2,1,0])
  server.failRead = false
  await retry.click()
  await comparison(page).waitFor()
  assert.deepEqual(counts(server), [3,1,1])
})

test('lock · conflict with another tab preserves unsaved changes', async t => {
  const { page, server, open } = await setup(t, complete())
  const other = await open()
  await overall(page).fill('Bản của tôi')
  await overall(other).fill('Bản khác')
  await save(other).click()
  await waitText(other,'Đã lưu')
  await submitLock(page)
  await waitText(page,'Bản nháp chưa đồng bộ')
  assert.equal(await overall(page).inputValue(), 'Bản của tôi')
  assert.ok(await lockButton(page).isDisabled())
  assert.deepEqual(counts(server), [3,1,0])
})

test('lock · bound revision refresh and retry comparison without POST', async t => {
  const { page, server } = await setup(t, complete())
  server.compare = (route, json) => route.fulfill({ json: { ...json, revision: json.revision + 1 } })
  await submitLock(page)
  await page.getByText(/Phiên bản đối chiếu không khớp/).waitFor()
  assert.ok(await page.getByRole('button', { name: 'Xác nhận kết quả', exact: true }).isDisabled())
  assert.deepEqual(counts(server), [2,1,2])
  assert.doesNotMatch(await page.locator('main').textContent(), /PRIVATE_/)
  server.compare = route => route.fulfill(error(409,'AI_ASSESSMENT_UNAVAILABLE'))
  await page.getByText('Tải lại đối chiếu').click()
  await page.getByText('Đánh giá AI chưa sẵn sàng.').waitFor()
  assert.ok(await page.getByRole('button', { name: 'Xác nhận kết quả', exact: true }).isDisabled())
  server.compare = null
  await page.getByText('Tải lại đối chiếu').click()
  await comparison(page).waitFor()
  assert.deepEqual(counts(server), [2,1,4])
})

test('lock · changing session aborts pending POST', async t => {
  const { page, server } = await setup(t, complete())
  const gate = Promise.withResolvers(), entered = Promise.withResolvers()
  server.lock = async (route, commit) => {
    const response = commit()
    entered.resolve()
    await gate.promise
    await route.fulfill(response)
  }
  const failed = page.waitForEvent('requestfailed', r => r.method() === 'POST')
  await submitLock(page)
  await entered.promise
  await page.evaluate(next => {
    globalThis.history.pushState({}, '', next)
    globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'))
  }, desk + id(1))
  await failed
  gate.resolve()
  await waitText(page, 'Chưa lưu')
  assert.deepEqual(counts(server), [2,1,0])
})

const button = (page, name) => page.getByRole('button', { name, exact: true })
const decisionButton = page => button(page, 'Xác nhận kết quả')
const approveButton = page => button(page, 'Xác nhận phê duyệt')
const comment = page => page.getByRole('textbox', { name: 'Nhận xét dành cho sinh viên', exact: true })
const override = page => page.getByRole('textbox', { name: 'Lý do hiệu chỉnh', exact: true })
const official = page => page.getByRole('region', { name: 'Kết quả sau xác nhận' })

async function scoreFinal(page, values = [3,3,3,3,3]) {
  await comparison(page).waitFor()
  for (const [i,value] of values.entries()) await comparison(page).locator('select').nth(i).selectOption(String(value))
}

async function ready(t) {
  const setupResult = await setup(t, complete())
  const { page } = setupResult
  await submitLock(page)
  await scoreFinal(page)
  await comment(page).fill('Bài làm có tiến bộ')
  return setupResult
}

test('decision · full HTTP journey, comment restore, NE scores, approval, read-only and list', async t => {
  const { page, server } = await setup(t)
  assert.ok(await decisionButton(page).isDisabled())
  for (let i = 1; i <= 5; i++) await panel(page).locator('input[name=D' + i + '][value="2"]').press('Space')
  await save(page).click()
  await waitText(page, 'Đã lưu')
  await page.reload()
  await waitText(page, 'Đã lưu')
  server.lock = (route, commit) => {
    const value = commit()
    server.detail.ai_pre_hitl.dimensions.D4.score = 'NE-O'
    return route.fulfill(value)
  }
  await submitLock(page)
  await comparison(page).waitFor()
  const independent = globalThis.structuredClone(server.detail.review.independent)
  const ai = globalThis.structuredClone(server.detail.ai_pre_hitl)
  const note = 'Nhận xét chính thức ' + 'nghiêncứu'.repeat(90)
  const reason = 'Đối chiếu lượt 2'
  await comment(page).fill(note)
  await override(page).fill(reason)
  await button(page,'Lưu nhận xét').click()
  await page.getByText('Đã lưu nhận xét.').waitFor()
  await comparison(page).waitFor()
  assert.deepEqual(server.decisions, [['draft', { revision: 2, draft: { comment: note, override_reason: reason } }]])
  await page.reload()
  await comparison(page).waitFor()
  assert.equal(await comment(page).inputValue(), note)
  assert.equal(await override(page).inputValue(), reason)
  assert.deepEqual(await comparison(page).locator('select').evaluateAll(nodes => nodes.map(n => n.value)), ['','','','',''])
  await override(page).fill('  ')
  await scoreFinal(page, [3,3,3,'NE-V',3])
  assert.ok(await decisionButton(page).isDisabled())
  const values = [1,2,3,'NE-V','NE-O']
  await scoreFinal(page, values)
  assert.ok(await decisionButton(page).isDisabled())
  await override(page).fill(reason)
  await page.getByText('Diễn giải và dẫn chứng D1', { exact: true }).click()
  await page.getByLabel('Diễn giải D1', { exact: true }).fill('Có căn cứ')
  await comparison(page).getByRole('checkbox').nth(1).check()
  await decisionButton(page).click()
  const dialog = page.getByRole('dialog')
  assert.match(await dialog.innerText(), /Đặng Ánh/)
  assert.ok((await dialog.innerText()).includes(note))
  await checkWidths(page)
  await button(page,'Hủy').click()
  assert.equal(server.decisions.length, 1)
  await decisionButton(page).click()
  await approveButton(page).evaluate(b => { b.click(); b.click() })
  await official(page).waitFor()
  await comparison(page).waitFor()
  assert.deepEqual(server.decisions.slice(1), [['approve', { revision: 3, final: {
    session_id: id(0), scorer_type: 'FINAL_POST_HITL', overall_feedback: note, override_reason: reason,
    dimensions: Object.fromEntries(values.map((score,i) => ['D' + (i+1),
      { score, evidence_turns: i ? [] : [2], rationale: i ? '' : 'Có căn cứ' }])) } }]])
  assert.deepEqual(server.detail.review.independent, independent)
  assert.deepEqual(server.detail.ai_pre_hitl, ai)
  await checkWidths(page)
  await page.reload()
  await official(page).waitFor()
  await comparison(page).waitFor()
  await official(page).getByText('ĐÃ DUYỆT', { exact: true }).waitFor()
  assert.match(await official(page).innerText(), /Giảng viên kiểm thử/)
  assert.equal(await official(page).locator('time').getAttribute('datetime'), date)
  assert.equal(await page.locator('main textarea,main select,main input').count(), 0)
  assert.equal(await decisionButton(page).count(), 0)
  assert.doesNotMatch(await page.locator('main').textContent(), /DEMO|đặt lại phiên/i)
  assert.deepEqual(counts(server), [4,1,5])
  assert.equal(server.puts.length, 1)
  await page.getByText('Quay lại danh sách').click()
  await page.locator('li a [data-status=APPROVED]').waitFor()
  assert.equal(server.lists, 1)
})

test('decision · review, resume, preserve selected final, approve only from PENDING', async t => {
  const { page, server } = await ready(t)
  await button(page,'Yêu cầu xem lại').click()
  await page.getByLabel('Lý do yêu cầu xem lại').fill(' Xem lại lượt 2 ')
  await button(page,'Xác nhận yêu cầu').click()
  await button(page,'Mở lại xử lý').waitFor()
  await comparison(page).waitFor()
  assert.ok(await decisionButton(page).isDisabled())
  await button(page,'Mở lại xử lý').click()
  await page.getByText('Đã mở lại xử lý.').waitFor()
  await comparison(page).waitFor()
  assert.ok(await decisionButton(page).isEnabled())
  assert.equal(await comment(page).inputValue(), 'Bài làm có tiến bộ')
  assert.deepEqual(server.decisions, [['review',{ revision: 5, action: 'REQUEST_REVIEW', reason: ' Xem lại lượt 2 ' }],
    ['review',{ revision: 6, action: 'RESUME' }]])
  assert.deepEqual(counts(server), [1,1,3])
})

for (const committed of [true,false]) test('decision · approve timeout, committed=' + committed, async t => {
  const { page, server } = await ready(t)
  const gate = Promise.withResolvers()
  server.decide = async (route, commit) => {
    if (committed) commit()
    await gate.promise
    await route.abort()
  }
  await decisionButton(page).click()
  await approveButton(page).click()
  assert.equal(await official(page).count(), 0)
  await (committed ? official(page) : page.getByText(/Máy chủ chưa xác nhận/)).waitFor({ timeout: 22000 })
  gate.resolve()
  await comparison(page).waitFor()
  if (!committed) {
    assert.equal(await comment(page).inputValue(), 'Bài làm có tiến bộ')
    assert.ok(await decisionButton(page).isEnabled())
  }
  assert.deepEqual(counts(server), [2,1,2])
  assert.equal(server.decisions.length, 1)
})

test('decision · unresolved approval blocks writes until manual reconciliation', async t => {
  const { page, server } = await ready(t)
  server.decide = (route,commit) => {
    commit()
    server.failRead = true
    return route.fulfill(error(500,'SESSION_COMMIT_UNKNOWN'))
  }
  await decisionButton(page).click()
  await approveButton(page).click()
  await button(page,'Đối soát lại').waitFor()
  assert.ok(await decisionButton(page).isDisabled())
  assert.equal(await official(page).count(), 0)
  server.failRead = false
  await button(page,'Đối soát lại').click()
  await official(page).waitFor()
  assert.equal(server.decisions.length, 1)
  assert.equal(server.gets.length, 3)
})

test('decision · stale tab cannot approve over another comment', async t => {
  const { page, server, open } = await setup(t, complete())
  const other = await open()
  await submitLock(page)
  await scoreFinal(page)
  await other.reload()
  await comparison(other).waitFor()
  await comment(other).fill('Nhận xét khác')
  await button(other,'Lưu nhận xét').click()
  await other.getByText('Đã lưu nhận xét.').waitFor()
  await comment(page).fill('Nhận xét của tôi')
  await decisionButton(page).click()
  await approveButton(page).click()
  await button(page,'Giữ nhận xét đang nhập').waitFor()
  assert.ok(await decisionButton(page).isDisabled())
  assert.equal(await comment(page).inputValue(), 'Nhận xét của tôi')
  assert.equal(server.detail.review.draft.comment, 'Nhận xét khác')
  assert.equal(server.decisions.length, 2)
})

test('decision · session change cancels approval', async t => {
  const { page, server } = await ready(t)
  const gate = Promise.withResolvers(), entered = Promise.withResolvers()
  server.decide = async (route, commit) => {
    const response = commit()
    entered.resolve()
    await gate.promise
    await route.fulfill(response)
  }
  await decisionButton(page).click()
  const failed = page.waitForEvent('requestfailed', r => r.url().endsWith('/approve'))
  await approveButton(page).click()
  await entered.promise
  await page.evaluate(next => {
    globalThis.history.pushState({}, '', next)
    globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'))
  }, desk + id(1))
  await failed
  gate.resolve()
  await waitText(page,'Chưa lưu')
  assert.equal(await official(page).count(), 0)
  assert.equal(await comment(page).inputValue(), '')
  assert.deepEqual(counts(server), [2,1,1])
})

test('decision · pre-lock draft, empty review reason, resume and corrupt replies reconcile once', async t => {
  const { page, server } = await setup(t)
  server.decide = (route, commit) => {
    const value = commit().json
    if (server.decisions.length === 1) return route.fulfill({ body: '{' })
    if (server.decisions.length === 2) return route.fulfill({ json: { ...value, session_id: id(1) } })
    return route.fulfill({ json: { ...value, revision: 99 } })
  }
  await comment(page).fill('Góp ý')
  await button(page,'Lưu nhận xét').click()
  await page.getByText('Đã lưu nhận xét.').waitFor()
  await button(page,'Yêu cầu xem lại').click()
  await button(page,'Xác nhận yêu cầu').click()
  await button(page,'Mở lại xử lý').click()
  await page.getByText('Đã mở lại xử lý.').waitFor()
  assert.deepEqual(counts(server), [4,0,0])
  assert.deepEqual(server.decisions, [
    ['draft',{ revision: 0, draft: { comment: 'Góp ý', override_reason: '' } }],
    ['review',{ revision: 1, action: 'REQUEST_REVIEW', reason: '' }],
    ['review',{ revision: 2, action: 'RESUME' }],
  ])
  assert.ok(await decisionButton(page).isDisabled())
})

test('D8-1: IndependentAssessment and HttpFeedback only show answered non-whitespace turns as evidence checkboxes', async t => {
  const withMixedTurns = fixture()
  // Turn 1: answered, Turn 2: whitespace-only, Turn 3: unanswered (no student_answer)
  withMixedTurns.turns[1] = { ...withMixedTurns.turns[1], student_answer: '   \t\n ' }

  const { page } = await setup(t, withMixedTurns)
  const indepBoxes = panel(page).getByRole('checkbox')
  assert.equal(await indepBoxes.count(), 5)
  const indepLabels = await panel(page).locator('label:has(input[type="checkbox"])').allInnerTexts()
  assert.ok(indepLabels.every(l => l.includes('1') && !l.includes('2') && !l.includes('3')))

  // Locked session with AI comparison (HttpFeedback -> FinalComparison)
  const lockedDetail = globalThis.structuredClone(withMixedTurns)
  const score = scorer_type => ({
    session_id: lockedDetail.session_id,
    scorer_type,
    overall_feedback: 'OK',
    dimensions: Object.fromEntries([1, 2, 3, 4, 5].map(k => ['D' + k, { score: 3, evidence_turns: [1], rationale: 'R' }])),
  })
  lockedDetail.review.revision = 1
  lockedDetail.review.updated_at = date
  lockedDetail.review.independent_locked = true
  lockedDetail.review.independent = score('LECTURER_INDEPENDENT')
  lockedDetail.ai_pre_hitl = score('AI_PRE_HITL')

  const { page: page2 } = await setup(t, lockedDetail)
  const compareSection = page2.locator('section[aria-label="Đối chiếu điểm"]')
  await compareSection.waitFor()
  await compareSection.getByText('Diễn giải và dẫn chứng D1', { exact: true }).click()
  const compareBoxes = compareSection.locator('input[type="checkbox"]')
  assert.equal(await compareBoxes.count(), 5)
  const visibleD1Boxes = compareSection.getByRole('checkbox')
  assert.equal(await visibleD1Boxes.count(), 1)
  const compareLabels = await compareSection.locator('label:has(input[type="checkbox"])').allTextContents()
  assert.ok(compareLabels.every(l => l.trim() === '1'))
})
