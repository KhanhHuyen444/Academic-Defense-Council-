import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { fixture, id } from './lecturerSessionFixture.mjs'
import { sessionDto } from './studentResultFixture.mjs'

const origin = 'http://127.0.0.1:43206'
const root = origin + '/api/sessions/'
const text = '  Đáp án tiếng Việt 📝\nDòng thứ hai  '
const nil = '00000000-0000-0000-0000-000000000000'
let vite, browser, base, createApi, recovery
before(async () => {
  vite = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-defense-recovery',
    server: { host: '127.0.0.1', port: 0 }, define: {
      'import.meta.env.VITE_USE_MOCK': JSON.stringify('false'),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(origin),
    } })
  await vite.listen()
  base = vite.resolvedUrls.local[0]
  createApi = (await vite.ssrLoadModule('/src/services/api.ts')).createApi
  recovery = await vite.ssrLoadModule('/src/services/defenseRecovery.ts')
  browser = await chromium.launch({ channel: 'chrome' })
})
after(async () => { await browser?.close(); await vite?.close() })

function active(n = 0) {
  const data = sessionDto(fixture(n))
  return { ...data, status: 'ACTIVE', ended_at: null, current_turn_id: data.turns.at(-1).turn_id }
}
const body = { turn_id: active().current_turn_id, student_answer: text, input_mode: 'CHAT' }
function submit(session, answer) {
  const answered_turn = Object.assign(session.turns.at(-1),answer)
  const next_turn = { ...active().turns.at(-1), turn_id: id(400), turn_index: 4,
    raw_ai_question: 'Câu tiếp theo đã xác minh', strategy: 'PROBE' }
  session.turns.push(next_turn)
  session.current_turn_id = next_turn.turn_id
  return { session_id: session.session_id, status: 'ACTIVE', answered_turn, next_turn }
}
function end(session) {
  Object.assign(session, { status: 'COMPLETED', ended_at: '2026-12-20T19:00:00Z', current_turn_id: null })
  const { session_id, thesis_id, condition, status, started_at, ended_at } = session
  return { session_id, thesis_id, condition, status, started_at, ended_at }
}
const unknown = e => e.error?.code === 'SESSION_COMMIT_UNKNOWN'
const json = (value, status = 200) => ({ status, ok: status === 200, json: async () => value })
const hang = () => new Promise(() => {})

test('HTTP writes · fetch and body deadlines, interrupted JSON, invalid envelopes and cancellation', async () => {
  for (const action of ['turns','end']) {
    for (const response of [hang, () => ({ ok: true, status: 200, json: hang }),
      () => ({ ok: true, status: 200, json() { throw new SyntaxError('SECRET') } }),
      () => { throw new TypeError('reset') }, () => json({}), () => json({ error: { code: 'OTHER', message: 'SECRET' } },502),
      () => json({ error: { code: 'SESSION_COMMIT_UNKNOWN', message: 'SECRET' } },500),
      () => json({ error: { code: 'INVALID_ANSWER', message: 'SECRET' } },503)]) {
      let calls = 0
      const api = createApi('STUDENT',{ mode:'http', timeouts:{ defenseMs:20,endMs:20 }, fetchImpl: async (url,init) => {
        calls++
        assert.equal(init.method, 'POST')
        assert.ok(url.endsWith('/'+action))
        return response()
      } })
      await assert.rejects(action === 'end' ? api.endSession(id(0)) : api.submitTurn(id(0),body),unknown)
      assert.equal(calls,1)
    }
  }
  const api = createApi('STUDENT',{ mode:'http',fetchImpl:hang })
  const controller = new globalThis.AbortController()
  const sent = api.submitTurn(id(0),body,controller.signal)
  controller.abort()
  await assert.rejects(sent,e => e.name === 'AbortError')
  await assert.rejects(api.endSession(nil),e => e.error.code === 'INVALID_SESSION_ID')
  await assert.rejects(api.submitTurn(id(0),{...body,turn_id:nil}),e => e.error.code === 'INVALID_TURN_ID')
})

test('HTTP writes · mismatched IDs, answer, mode, invalid pending and terminal states', async () => {
  const value = submit(active(),body)
  for (const bad of [{ ...value, session_id:id(1) }, { ...value, next_turn:null },
    { ...value, next_turn:{ ...value.next_turn,turn_id:nil } },
    ...[{turn_id:id(90)},{input_mode:'VOICE'},{student_answer:text.trim()}].map(change =>
      ({ ...value, answered_turn:{ ...value.answered_turn,...change } }))]) {
    const api = createApi('STUDENT',{mode:'http',fetchImpl:async () => json(bad)})
    await assert.rejects(api.submitTurn(id(0),body),unknown)
  }
  const api = createApi('STUDENT',{mode:'http',fetchImpl:async () => json(end(active(1)))})
  await assert.rejects(api.endSession(id(0)),unknown)
  const latest = active()
  submit(latest,body)
  assert.ok(recovery.extendsHistory(active(),latest))
  for (const change of [{current_turn_id:nil},{current_turn_id:body.turn_id},{status:'COMPLETED'},
    {turns:latest.turns.slice(1)},{session_id:id(1)},{thesis_id:id(1)}])
    assert.ok(!recovery.extendsHistory(active(),{ ...latest,...change }))
  const old = { text,voice:false }, newer = {text:text+'!',voice:true}
  assert.equal(recovery.afterSubmit(newer,old),newer)
  assert.equal(recovery.afterSubmit(old,old).text,'')
})

const button = (page,name) => page.getByRole('button',{name,exact:true})
const send = p => button(p,'Gửi câu trả lời')
const finish = p => button(p,'Kết thúc phiên phản biện')
const retry = p => button(p,'Kiểm tra lại trạng thái')
const box = p => p.locator('#answer')
const next = p => p.getByText('Câu tiếp theo đã xác minh',{exact:true}).first()
const result = p => p.getByRole('link',{name:'Xem kết quả',exact:true})
async function double(locator) {
  await locator.evaluate(el => { el.click(); el.click() })
}
async function closeSession(p) {
  await finish(p).click()
  await double(button(p,'Xác nhận kết thúc'))
}
async function setup(t,voice = false) {
  const context = await browser.newContext({reducedMotion:'reduce',serviceWorkers:'block'})
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror',e => errors.push(e.message))
  t.after(async () => { await context.close(); assert.deepEqual(errors,[]) })
  await page.addInitScript(stub => {
    const schedule = globalThis.setTimeout
    globalThis.setTimeout = (fn,ms,...args) => schedule(fn,[130000,30000].includes(ms) ? 350 : ms,...args)
    if (!stub) return
    globalThis.reads = []
    globalThis.mics = []
    Object.defineProperty(globalThis,'SpeechSynthesisUtterance',{ configurable:true,
      value:class { constructor(value) { this.text = value } } })
    Object.defineProperty(globalThis,'speechSynthesis',{ configurable:true,value:{
      getVoices:() => [{ name:'Vietnamese',lang:'vi-VN' }], cancel(){}, addEventListener(){}, removeEventListener(){},
      speak(u) { globalThis.reads.push(u); u.onstart?.() },
    } })
    globalThis.SpeechRecognition = class {
      start() { globalThis.mics.push(this); this.onstart?.() }
      stop() { this.onend?.() }
      abort() { this.onend?.() }
    }
  },voice)
  const server = { data:active(), gets:0, posts:[] }
  await context.route('**/*',async route => {
    const req = route.request(), url = req.url()
    if (url.startsWith(base) && !url.includes('/api/')) return route.continue()
    if (req.headers()['x-demo-role'] === 'STUDENT') {
      if (req.method() === 'GET' && [root+id(0),root+id(1)].includes(url)) {
        server.gets++
        if (url === root+id(1)) return route.fulfill({json:active(1)})
        if (server.read) return server.read(route)
        return route.fulfill({json:server.data})
      }
      if (req.method() === 'POST' && [root+id(0)+'/turns',root+id(0)+'/end'].includes(url)) {
        const data = req.postDataJSON()
        server.posts.push(data)
        const commit = () => url.endsWith('/end') ? end(server.data) : submit(server.data,data)
        if (server.write) return server.write(route,commit)
        return route.fulfill({json:commit()})
      }
    }
    errors.push(url)
    return route.abort()
  })
  await page.goto(base+'defense/'+id(0))
  await box(page).waitFor()
  if (!voice) await box(page).fill(text)
  return {page,server}
}

test('CHAT · double clicks submit once then end once, exact Unicode and transcript', async t => {
  const {page,server} = await setup(t)
  await double(send(page))
  await next(page).waitFor()
  assert.equal(await box(page).inputValue(),'')
  assert.equal(server.gets,1)
  await closeSession(page)
  await result(page).waitFor()
  assert.deepEqual(server.posts,[body,{}])
  assert.equal(server.gets,2)
})

test('CHAT · connection reset after commit, no overlapping End or duplicate Enter', async t => {
  const {page,server} = await setup(t)
  const gate = Promise.withResolvers()
  server.write = async (route,commit) => { commit(); await gate.promise; await route.abort('connectionreset') }
  await send(page).press('Enter')
  await page.keyboard.press('Enter')
  assert.ok(await finish(page).isDisabled())
  assert.equal(await box(page).inputValue(),text)
  gate.resolve()
  await next(page).waitFor()
  assert.equal(await box(page).inputValue(),'')
  assert.deepEqual([server.posts.length,server.gets],[1,2])
})

test('CHAT · unknown commit, failed GET, stale snapshot, manual reads only', async t => {
  const {page,server} = await setup(t)
  server.read = route => route.abort()
  server.write = route => route.fulfill({status:500,json:{error:{code:'SESSION_COMMIT_UNKNOWN',message:'SECRET'}}})
  await double(send(page))
  await retry(page).waitFor()
  assert.ok(await send(page).isDisabled())
  assert.ok(await finish(page).isDisabled())
  assert.equal(await box(page).inputValue(),text)
  server.read = null
  await double(retry(page))
  await page.getByText(/Chưa thể xác nhận kết quả gửi/).waitFor()
  assert.ok(await send(page).isDisabled())
  assert.doesNotMatch(await page.locator('main').textContent(),/SECRET|DEMO/)
  submit(server.data,body)
  await retry(page).click()
  await next(page).waitFor()
  assert.equal(await box(page).inputValue(),'')
  assert.deepEqual([server.posts.length,server.gets],[1,4])
})

test('CHAT · business rejection keeps editable draft without an automatic read or resend', async t => {
  const {page,server} = await setup(t)
  server.write = route => route.fulfill({status:400,json:{error:{code:'INVALID_ANSWER',message:'SECRET'}}})
  await send(page).click()
  await page.getByRole('alert').waitFor()
  assert.ok(await send(page).isEnabled())
  assert.equal(await box(page).inputValue(),text)
  assert.deepEqual([server.posts.length,server.gets],[1,1])
})

for (const kind of ['answer','mode','pending','session']) test('CHAT · conflict or invalid GET retains draft: '+kind,async t => {
  const {page,server} = await setup(t)
  server.write = (route,commit) => {
    const response = commit()
    if (kind === 'answer') response.answered_turn.student_answer = text.trim()
    if (kind === 'mode') response.answered_turn.input_mode = 'VOICE'
    if (kind === 'pending') server.data.current_turn_id = body.turn_id
    if (kind === 'session') server.data.session_id = id(1)
    return route.fulfill({json:{...response,session_id:id(1)}})
  }
  await send(page).click()
  await retry(page).waitFor()
  assert.equal(await box(page).inputValue(),text)
  assert.ok(await send(page).isDisabled())
  assert.equal(await next(page).count(),0)
  assert.deepEqual([server.posts.length,server.gets],[1,2])
})

for (const committed of [true,false]) test('End · timeout committed='+committed,async t => {
  const {page,server} = await setup(t)
  const gate = Promise.withResolvers()
  server.write = async (route,commit) => {
    if (committed) commit()
    await gate.promise
    await route.abort()
  }
  await closeSession(page)
  if (committed) await result(page).waitFor()
  else {
    await retry(page).waitFor()
    assert.ok(await finish(page).isDisabled())
    assert.equal(await result(page).count(),0)
    assert.equal(await box(page).inputValue(),text)
  }
  gate.resolve()
  assert.deepEqual(server.posts,[{}])
  assert.equal(server.gets,2)
})

test('End · invalid terminal pointer, failed GET and manual verification without another End',async t => {
  const {page,server} = await setup(t)
  server.read = route => route.fulfill({json:{...server.data,current_turn_id:body.turn_id}})
  await closeSession(page)
  await retry(page).waitFor()
  assert.equal(await result(page).count(),0)
  server.read = route => route.abort()
  await retry(page).click()
  await page.getByText(/Không thể kiểm tra trạng thái phiên/).waitFor()
  assert.ok(await send(page).isDisabled())
  assert.equal(await box(page).inputValue(),text)
  server.read = null
  await retry(page).click()
  await result(page).waitFor()
  assert.deepEqual(server.posts,[{}])
  assert.equal(server.gets,4)
})

test('Submit · terminal failure preserves the unsent response and disables writes',async t => {
  const {page,server} = await setup(t)
  server.write = route => {
    Object.assign(server.data,{status:'FAILED_SYSTEM',current_turn_id:null})
    return route.fulfill({status:409,json:{error:{code:'SESSION_FAILED_SYSTEM',message:'Failed'}}})
  }
  await send(page).click()
  await page.getByText(/Phiên đã dừng/).waitFor()
  assert.equal(await box(page).inputValue(),text)
  assert.ok(await send(page).isDisabled())
  assert.equal(await finish(page).count(),0)
  assert.equal(await result(page).count(),0)
  assert.deepEqual([server.posts.length,server.gets],[1,2])
})

test('VOICE · hands-free silence, uncertain submit stops mic and TTS until confirmed',async t => {
  const {page,server} = await setup(t,true)
  server.write = route => route.abort()
  await button(page,'Vấn đáp tự động').click()
  await page.locator('[data-voice-state=speaking]').waitFor()
  await page.evaluate(() => globalThis.reads[0].onend())
  await page.locator('[data-voice-state=listening]').waitFor()
  await page.evaluate(() => globalThis.mics[0].onresult({resultIndex:0,
    results:[{isFinal:false,0:{transcript:'Câu trả lời bằng giọng nói'}}]}))
  await retry(page).waitFor()
  await page.waitForTimeout(2300)
  assert.deepEqual(await page.evaluate(() => [globalThis.reads.length,globalThis.mics.length]),[1,1])
  assert.equal(await box(page).inputValue(),'Câu trả lời bằng giọng nói')
  assert.equal(server.posts[0].input_mode,'VOICE')
  submit(server.data,server.posts[0])
  await retry(page).click()
  await next(page).waitFor()
  await page.waitForFunction(() => globalThis.reads.length === 2)
  assert.equal(await box(page).inputValue(),'')
  assert.deepEqual([server.posts.length,server.gets],[1,3])
})

test('Navigation · abort pending POST, isolate B and verify A again before enabling writes',async t => {
  const {page,server} = await setup(t)
  const gate = Promise.withResolvers(), entered = Promise.withResolvers()
  server.write = async route => { entered.resolve(); await gate.promise; await route.abort() }
  const failed = page.waitForEvent('requestfailed',r => r.method() === 'POST')
  await send(page).click()
  await entered.promise
  const change = n => page.evaluate(url => {
    globalThis.history.pushState({},'',url)
    globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'))
  },base+'defense/'+id(n))
  await change(1)
  await failed
  gate.resolve()
  await box(page).waitFor()
  assert.equal(await box(page).inputValue(),'')
  await change(0)
  await retry(page).waitFor()
  assert.equal(await box(page).inputValue(),text)
  assert.ok(await send(page).isDisabled())
  assert.deepEqual([server.posts.length,server.gets],[1,3])
})
