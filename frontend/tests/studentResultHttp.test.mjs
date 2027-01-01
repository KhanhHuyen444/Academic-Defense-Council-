import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { fixture, id } from './lecturerSessionFixture.mjs'
import { sessionDto, publication } from './studentResultFixture.mjs'

const origin = 'http://127.0.0.1:43204'
const endpoint = origin + '/api/sessions/'
let browser, vite, base
before(async () => {
  vite = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-result-http',
    server: { host: '127.0.0.1', port: 0 }, define: {
      'import.meta.env.VITE_USE_MOCK': JSON.stringify('false'),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(origin),
    } })
  await vite.listen()
  base = vite.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'chrome' })
})
after(async () => { await browser?.close(); await vite?.close() })

const official = page => page.getByRole('region', { name: 'Kết quả sau xác nhận' })
const error = (status, code) => ({ status, json: { error: { code, message: 'PRIVATE_RAW' } } })
const path = n => 'result?sessionId=' + id(n)
async function setup(t) {
  const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' })
  const page = await context.newPage()
  const calls = [], issues = []
  const server = { detail: fixture(0,true) }
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => issues.push(e.message))
  await context.addInitScript(() => {
    const get = globalThis.Storage.prototype.getItem
    globalThis.Storage.prototype.getItem = function (key) {
      if (key.startsWith('adc.demo.review.')) throw new Error('Unexpected review storage')
      return get.call(this, key)
    }
  })
  await context.route('**/*', async route => {
    const r = route.request(), url = r.url()
    if (url.startsWith(base) && !url.includes('/api/')) {
      if (/review\.(demo|fixtures|storage)\.|demoAssessment\.|\/pages\/(StudentResultPage|ResultPage)\./.test(url))
        issues.push(url)
      return route.continue()
    }
    if (server.switching && url === origin + '/api/lecturer/sessions' && r.method() === 'GET' &&
      r.headers()['x-demo-role'] === 'LECTURER') return route.fulfill({ json: { sessions: [] } })
    const result = url.endsWith('/result')
    const n = [0,1].find(i => url === endpoint + id(i) + (result ? '/result' : ''))
    if (n === undefined || r.method() !== 'GET' || r.headers()['x-demo-role'] !== 'STUDENT') {
      issues.push(url)
      return route.abort()
    }
    calls.push([n,result ? 'result' : 'session'])
    const detail = n ? fixture(1,true) : server.detail
    if (!result) {
      if (!n && server.sessionReply) return route.fulfill(await server.sessionReply)
      return route.fulfill({ json: sessionDto(detail) })
    }
    const reply = n ? publication(detail) : await (server.reply ?? publication(detail))
    if (reply === 'offline') return route.abort()
    return route.fulfill(reply)
  })
  t.after(async () => {
    await context.close()
    assert.deepEqual(issues, [])
  })
  return { page, calls, server, open: (suffix = path(0)) => page.goto(base + suffix) }
}

async function clean(page) {
  assert.doesNotMatch(await page.locator('main').textContent(),
    /PRIVATE_|DEMO|Hồ sơ mẫu|Đánh giá sơ bộ|Lưu nháp|Khóa đánh giá|Xác nhận kết quả|Yêu cầu xem lại/i)
  assert.equal(await page.locator('main input,main textarea,main select,main [contenteditable]').count(),0)
}

async function layout(page) {
  await page.evaluate(() => globalThis.document.fonts.ready)
  for (const theme of ['light','dark']) {
    await page.evaluate(mode => {
      const root = globalThis.document.documentElement
      root.classList.toggle('dark',mode === 'dark')
      root.dataset.theme = mode
      root.style.colorScheme = mode
    },theme)
    for (const width of [1440,768,390,320]) {
      await page.setViewportSize({ width, height: 900 })
      const wide = await page.locator('html,main,main article,main section,main dd,main p,main blockquote')
        .evaluateAll(nodes => nodes.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map(n => n.tagName))
      assert.deepEqual(wide, [], theme + width)
      await page.screenshot({ fullPage: true })
    }
  }
}

test('student · unpublished and internal review share waiting state, refresh result only, evidence and responsive report', async t => {
  const { page, server, calls, open } = await setup(t)
  server.detail = fixture()
  await open()
  const waiting = page.getByText('Chờ giảng viên đánh giá')
  await waiting.waitFor()
  await clean(page)
  const transcript = page.locator('[data-session-id]')
  assert.match(await transcript.innerText(), /Văn bản/)
  assert.match(await transcript.innerText(), /Giọng nói/)
  assert.match(await transcript.innerText(), /Chưa có câu trả lời/)
  assert.match(await transcript.innerText(), /Trích dẫn/)
  server.detail.review.review_status = 'NEEDS_REVIEW'
  server.detail.review.review_reason = 'PRIVATE_REASON'
  await page.getByText('Làm mới kết quả').click()
  await waiting.waitFor()
  await clean(page)
  assert.doesNotMatch(await page.locator('main').textContent(), /Cần xem lại/i)
  server.detail = fixture(0,true)
  const final = server.detail.review.final_post_hitl
  final.dimensions.D1.evidence_turns = [2]
  final.dimensions.D1.score = 'NE-V'
  final.dimensions.D2.score = 'NE-O'
  final.override_reason = 'PRIVATE_OVERRIDE'
  final.overall_feedback = 'Nhận xét ' + 'phảnbiện'.repeat(80)
  await page.getByText('Làm mới kết quả').click()
  const sheet = official(page)
  await sheet.waitFor()
  assert.match(await sheet.innerText(), /Reviewer/)
  assert.equal(await sheet.locator('time').getAttribute('datetime'), server.detail.review.approved_at)
  assert.deepEqual(await sheet.locator('dt').allTextContents(), ['D1','D2','D3','D4','D5'])
  assert.match(await sheet.innerText(), /NE-V/)
  assert.match(await sheet.innerText(), /NE-O/)
  await clean(page)
  await layout(page)
  const target = page.locator('[data-turn-index="2"] h3 button')
  await target.click()
  assert.equal(await target.getAttribute('aria-expanded'),'false')
  await sheet.getByText('Xem lượt 2').press('Enter')
  assert.equal(await target.getAttribute('aria-expanded'),'true')
  assert.ok(await target.evaluate(el => el === el.ownerDocument.activeElement))
  assert.deepEqual(calls, [[0,'session'],[0,'result'],[0,'result'],[0,'result']])
})

test('student · malformed links, wrong session and unfinished sessions never request results', async t => {
  const { page, server, calls, open } = await setup(t)
  for (const suffix of ['result','result?example=rubric','result?sessionId=bad',path(0)+'&sessionId='+id(1),
    'result?sessionId=00000000-0000-0000-0000-000000000000']) {
    await open(suffix)
    await page.getByText(/Hãy chọn một phiên|Liên kết kết quả không hợp lệ/).waitFor()
    await clean(page)
  }
  assert.deepEqual(calls, [])
  server.detail = fixture(1)
  await open()
  await page.getByRole('alert').waitFor()
  assert.equal(await page.locator('[data-turn-index]').count(),0)
  server.detail = fixture()
  Object.assign(server.detail, { status: 'ACTIVE', ended_at: null, current_turn_id: server.detail.turns[2].turn_id })
  await open()
  await page.getByText(/Phiên này chưa có kết quả/).waitFor()
  assert.deepEqual(calls, [[0,'session'],[0,'session']])
})

test('student · result errors retain transcript and reject private fields, mismatch, invalid evidence and JSON', async t => {
  const { page, server, calls, open } = await setup(t)
  const gate = Promise.withResolvers()
  server.reply = gate.promise
  await open()
  await page.getByText('Đang tải kết quả…',{exact:true}).waitFor()
  await page.locator('[data-session-id]').waitFor()
  await layout(page)
  gate.resolve('offline')
  await page.getByRole('alert').waitFor()
  await layout(page)
  const data = publication(server.detail).json
  for (const reply of [error(503,'SERVICE_UNAVAILABLE'), { body: '{' }, { json: {} },
    publication(fixture(1,true)), { json: { ...data, turn_count: 4 } },
    { json: { ...data, ai_pre_hitl: server.detail.ai_pre_hitl } },
    { json: { ...data, review_reason: 'PRIVATE_REASON', independent: {}, draft: {} } },
    { json: { ...data, published: { ...data.published, assessment: { ...data.published.assessment,
      override_reason: 'PRIVATE_OVERRIDE' } } } },
    { json: { ...data, published: { ...data.published, assessment: { ...data.published.assessment,
      dimensions: { ...data.published.assessment.dimensions, D1: { score: 1, rationale: '', evidence_turns: [9] } } } } } }]) {
    server.reply = reply
    const before = calls.length
    await page.getByRole('button',{name:'Thử lại'}).click()
    await page.getByRole('alert').waitFor()
    assert.equal(calls.length,before+1)
    assert.equal(await page.locator('[data-turn-index]').count(),3)
    assert.equal(await official(page).count(),0)
    await clean(page)
  }
  server.reply = null
  await page.getByRole('button',{name:'Thử lại'}).click()
  await official(page).waitFor()
  assert.equal(calls.filter(([,kind]) => kind === 'session').length,1)
  for (const [status,code] of [[401,'INVALID_USER'],[403,'NOT_AUTHORIZED'],[404,'SESSION_NOT_FOUND']]) {
    server.reply = error(status,code)
    await open()
    await page.getByRole('alert').waitFor()
    await clean(page)
    assert.equal(await official(page).count(),0)
  }
})

test('student · timeout then manual GET without polling', async t => {
  const { page, server, calls, open } = await setup(t)
  const gate = Promise.withResolvers()
  server.reply = gate.promise
  await open()
  await page.getByText(/hết thời gian chờ/).waitFor({timeout:22000})
  gate.resolve(publication(server.detail))
  assert.equal(calls.length,2)
  server.reply = null
  await page.getByRole('button',{name:'Thử lại'}).click()
  await official(page).waitFor()
  assert.equal(calls.length,3)
})

test('student · denied session blocks both transcript and result, navigation cancels session GET', async t => {
  const { page, server, calls, open } = await setup(t)
  for (const [status,code] of [[401,'INVALID_USER'],[403,'NOT_AUTHORIZED'],[404,'SESSION_NOT_FOUND']]) {
    server.sessionReply = error(status,code)
    await open()
    await page.getByRole('alert').waitFor()
    assert.equal(await page.locator('[data-turn-index]').count(),0)
    await clean(page)
  }
  const gate = Promise.withResolvers()
  server.sessionReply = gate.promise
  const requested = page.waitForRequest(endpoint+id(0))
  await open()
  await requested
  const stopped = page.waitForEvent('requestfailed',r => r.url() === endpoint+id(0))
  await page.evaluate(next => {
    globalThis.history.pushState({},'',next)
    globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'))
  },base+path(1))
  await stopped
  gate.resolve({ json: sessionDto(server.detail) })
  await official(page).waitFor()
  assert.deepEqual(calls.filter(([,kind]) => kind === 'result'),[[1,'result']])
})

test('student · session switch and role switch abort pending results', async t => {
  const { page, server, calls, open } = await setup(t)
  const switchTo = n => page.evaluate(next => {
    globalThis.history.pushState({},'',next)
    globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'))
  },base+path(n))
  const pending = () => page.waitForRequest(endpoint + id(0) + '/result')
  const failed = () => page.waitForEvent('requestfailed', r => r.url().endsWith('/result'))
  const gate = Promise.withResolvers()
  server.reply = gate.promise
  const started = pending()
  await open()
  await started
  const stopped = failed()
  await switchTo(1)
  await stopped
  await official(page).waitFor()
  gate.resolve(publication(server.detail))
  assert.equal(await page.locator('[data-session-id]').getAttribute('data-session-id'),id(1))
  const late = Promise.withResolvers()
  server.reply = late.promise
  const second = pending()
  await switchTo(0)
  await second
  assert.equal(await official(page).count(),0)
  server.switching = true
  const aborted = failed()
  await page.getByRole('button',{name:'Giảng viên',exact:true}).click()
  await aborted
  late.resolve(publication(server.detail))
  await page.goBack()
  await page.getByText(/Hãy chọn vai trò Sinh viên/).waitFor()
  assert.equal(await official(page).count(),0)
  assert.equal(calls.length,6)
})

test('student · rejects published evidence_turns referencing unanswered, whitespace-only, or duplicate turns', async t => {
  const { page, server, open } = await setup(t)
  // fixture(0, true) has turn 1 answered, turn 2 answered, turn 3 unanswered
  server.detail = fixture(0, true)
  server.detail.review.final_post_hitl.dimensions.D1.evidence_turns = [3]
  await open()
  await page.getByRole('alert').waitFor()
  assert.equal(await official(page).count(), 0)

  // Whitespace-only turn 2 must also be rejected when cited in evidence_turns
  server.detail = fixture(0, true)
  server.detail.turns[1] = { ...server.detail.turns[1], student_answer: '   \t\n ' }
  server.detail.review.final_post_hitl.dimensions.D1.evidence_turns = [2]
  await open()
  await page.getByRole('alert').waitFor()
  assert.equal(await official(page).count(), 0)

  // Duplicate turn_index within a single dimension must be rejected
  server.detail = fixture(0, true)
  server.detail.review.final_post_hitl.dimensions.D1.evidence_turns = [1, 1]
  await open()
  await page.getByRole('alert').waitFor()
  assert.equal(await official(page).count(), 0)

  // Sharing the same answered turn across D1..D5 remains valid and preserves turn_count (3)
  server.detail = fixture(0, true)
  for (const k of ['D1', 'D2', 'D3', 'D4', 'D5']) {
    server.detail.review.final_post_hitl.dimensions[k].evidence_turns = [1]
  }
  await open()
  await official(page).waitFor()
  assert.match(await page.locator('main').innerText(), /3 lượt phản biện/)
})
