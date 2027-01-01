import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { Buffer, File } from 'node:buffer'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { fixture, id } from './lecturerSessionFixture.mjs'

const origin = 'http://127.0.0.1:43207'
let vite, browser, base, createApi
before(async () => {
  vite = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-creation-http',
    server: { host: '127.0.0.1', port: 0 }, define: {
      'import.meta.env.VITE_USE_MOCK': JSON.stringify('false'),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(origin),
    } })
  await vite.listen()
  base = vite.resolvedUrls.local[0]
  createApi = (await vite.ssrLoadModule('/src/services/api.ts')).createApi
  browser = await chromium.launch({ channel:'chrome' })
})
after(async () => { await browser?.close(); await vite?.close() })

const nil = '00000000-0000-0000-0000-000000000000'
const thesis_id = id(10)
const upload = { thesis_id, status:'UPLOADED' }
const {student_answer, input_mode, ...opening} = fixture().turns[0]
const created = { session_id:id(0), thesis_id, condition:'C', status:'ACTIVE',
  started_at:fixture().started_at, ended_at:null, current_turn:opening }
const file = new File(['%PDF-test'], 'luanvan.pdf',{type:'application/pdf'})
const title = 'Kiểm thử luận văn tiếng Việt'
const reply = (value,status=201) => ({ ok: status >= 200 && status < 300, status, json:async () => value })
const envelope = code => ({ error:{ code, message:'SECRET_RAW' } })
const hang = () => new Promise(() => {})
const apiFor = fetchImpl => createApi('STUDENT',{mode:'http',fetchImpl,timeouts:{ uploadMs:30, defenseMs:30 }})

test('Upload and Create · invalid input before dispatch, HTTP 201 and explicit rejections',async () => {
  let calls = 0
  const api = apiFor(async () => { calls++; return reply(upload) })
  for (const invalid of [{file,title:''},{file,title:'x'.repeat(256)},
    {file:new File(['wrong'],'test.pdf',{type:'application/pdf'}),title}])
    await assert.rejects(api.uploadDocument(invalid),e => e.status === 400 || e.status === 422)
  await assert.rejects(api.createSession({thesis_id:nil}),e => e.error.code === 'INVALID_THESIS_ID')
  assert.equal(calls,0)
  assert.deepEqual(await api.uploadDocument({file,title}),upload)
  assert.equal(calls,1)
  assert.deepEqual(await apiFor(async () => reply(created)).createSession({thesis_id}),created)
  for (const [code,status,op] of [['INVALID_PDF',422,'upload'],['DOCUMENT_EXISTS',409,'upload'],
    ['DOCUMENT_NOT_READY',409,'create'],['QUESTION_PROVIDER_TIMEOUT',504,'create']]) {
    const client = apiFor(async () => reply(envelope(code),status))
    await assert.rejects(op === 'upload' ? client.uploadDocument({file,title}) : client.createSession({thesis_id}),
      e => e.error.code === code && !e.commitUnknown && !e.message.includes('SECRET'))
  }
})

for (const op of ['upload','create']) test(op+' · lost response, timeout, wrong status, UUID and schema never retry',async () => {
  const uploading = op === 'upload'
  const value = uploading ? upload : created
  const unknown = uploading ? 'UNKNOWN_COMMIT' : 'SESSION_COMMIT_UNKNOWN'
  const invalid = uploading ? [{thesis_id:nil},{thesis_id:'bad'},{status:'READY'},{extra:true}] :
    [{session_id:nil},{session_id:'bad'},{thesis_id:id(22)},{status:'COMPLETED'},{ended_at:created.started_at},
      {current_turn:null},{current_turn_id:id(90)},{condition:'Z'},{started_at:'bad'},
      ...[{turn_id:nil},{turn_index:2},{strategy:'PROBE'},{student_answer,input_mode},{input_mode}]
        .map(row => ({current_turn:{...opening,...row}}))]
  for (const respond of [hang, () => ({...reply(value),json:hang}),
    () => { throw new TypeError('connection reset') },
    () => ({...reply(value),json:async () => { throw new SyntaxError('SECRET') }}),
    () => ({...reply(value),json:async () => { throw new TypeError('interrupted') }}),
    () => reply(value,202), () => reply(value,200), () => reply({}),
    () => reply(envelope(unknown),500), () => reply(envelope('INTERNAL_ERROR'),500),
    () => reply(envelope('NOT_AUTHORIZED'),503), ...invalid.map(change => () => reply({...value,...change}))]) {
    let requests = 0
    const progress = []
    const api = apiFor(async () => { requests++; return respond() })
    await assert.rejects(uploading ? api.uploadDocument({file,title},p => progress.push(p)) : api.createSession({thesis_id}),
      e => e.commitUnknown && (e.error.code === unknown || (!uploading && e.error.code === 'QUESTION_PROVIDER_TIMEOUT')) &&
        !e.message.includes('SECRET'))
    assert.equal(requests,1)
    assert.ok(!progress.includes(100))
  }
})

const button = (p,name) => p.getByRole('button',{name,exact:true})
const send = p => button(p,'Tải lên')
const start = p => button(p,'Bắt đầu phản biện')
const check = p => p.getByRole('checkbox')
const titleInput = p => p.locator('#thesis-title')
const alert = p => p.getByRole('alert')
const twice = b => b.evaluate(el => {el.click();el.click()})
async function setup(t, sessions = [], init) {
  const context = await browser.newContext({reducedMotion:'reduce',serviceWorkers:'block'})
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const issues = []
  page.on('pageerror',e => issues.push(e.message))
  t.after(async () => { await context.close();assert.deepEqual(issues,[]) })
  const server = { posts:[], status:0, sessions:0, reads:0 }
  await context.route('**/*',async route => {
    const req = route.request(), url = req.url()
    if (url.startsWith(base) && !url.includes('/api/')) return route.continue()
    const path = url.slice(origin.length)
    if (url.startsWith(origin+'/api/') && req.headers()['x-demo-role'] === 'STUDENT') {
      if (server.session && path.startsWith('/api/sessions/'+id(0))) {
        return server.session(route,path,req)
      }
      if (req.method() === 'GET') {
        if (path === '/api/sessions') {
          server.sessions++
          return route.fulfill({json:{sessions}})
        }
        if (path === '/api/documents/'+thesis_id+'/status') {
          server.status++
          if (server.poll) return server.poll(route)
          return route.fulfill({json:{thesis_id,status:'READY',total_pages:1,domain_context:null}})
        }
        if (path === '/api/sessions/'+id(0)) {
          server.reads++
          const { current_turn, ...summary } = created
          return route.fulfill({json:{...summary,current_turn_id:current_turn.turn_id,turns:[current_turn]}})
        }
      }
      if (req.method() === 'POST' && ['/api/documents/upload','/api/sessions'].includes(path)) {
        const uploading = path.endsWith('/upload')
        server.posts.push(uploading ? 'upload' : req.postDataJSON())
        const response = await (uploading ? server.upload : server.create)
        if (response === 'reset') return route.abort('connectionreset')
        return route.fulfill(response ?? {status:201,json:uploading ? upload : created})
      }
    }
    issues.push([req.method(),url])
    return route.abort()
  })
  if (init) await page.addInitScript(init)
  await page.goto(base)
  await page.locator('input[type=file]').setInputFiles({
    name:file.name,mimeType:file.type,buffer:Buffer.from('%PDF-test'),
  })
  await titleInput(page).fill(title)
  return {page,server}
}

async function layout(p) {
  await p.evaluate(() => globalThis.document.fonts.ready)
  for (const theme of ['light','dark']) {
    await p.evaluate(mode => {
      const root = globalThis.document.documentElement
      root.classList.toggle('dark',mode === 'dark')
      root.dataset.theme = mode
      root.style.colorScheme = mode
    },theme)
    for (const width of [1440,390,320]) {
      await p.setViewportSize({width,height:900})
      const wide = await p.locator('html,main,main form,main [role=alert],main button').evaluateAll(nodes =>
        nodes.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth+1).map(n => n.tagName))
      assert.deepEqual(wide,[],theme+width)
      await p.screenshot({fullPage:true})
    }
  }
}

test('HTTP · valid upload, READY GET, confirmation and single creation despite double clicks',async t => {
  const {page,server} = await setup(t)
  const gate = Promise.withResolvers()
  server.upload = gate.promise
  await twice(send(page))
  await page.locator('progress').waitFor()
  await page.keyboard.press('Enter')
  await layout(page)
  assert.deepEqual(server.posts,['upload'])
  assert.equal(server.status,0)
  gate.resolve({status:201,json:upload})
  await check(page).waitFor()
  await layout(page)
  assert.ok(await start(page).isDisabled())
  await check(page).check()
  await twice(start(page))
  await page.waitForURL(base+'defense/'+id(0))
  await page.locator('#answer').waitFor()
  assert.deepEqual(server.posts,['upload',{thesis_id}])
  assert.deepEqual([server.status,server.reads],[1,1])
})

test('HTTP reads · reject wrong document, context, session and invalid turn histories', async () => {
  const context = { thesis_id, field:'', topic:'', technologies:[], methodology:'', key_objectives:[], summary:'' }
  const doc = { thesis_id, status:'READY', total_pages:1, domain_context:context }
  const read = data => apiFor(async () => reply(data,200))
  assert.deepEqual(await read(doc).getDocumentStatus(thesis_id),doc)
  for (const bad of [nil,id(22),'bad']) {
    await assert.rejects(read({...doc,thesis_id:bad}).getDocumentStatus(thesis_id))
    await assert.rejects(read({...doc,domain_context:{...context,thesis_id:bad}}).getDocumentStatus(thesis_id))
  }
  const [a,b,c] = fixture().turns
  const session = {...created,current_turn_id:c.turn_id,turns:[a,b,c]}
  delete session.current_turn
  assert.deepEqual(await read(session).getSession(id(0)),session)
  for (const patch of [{session_id:id(1)},{session_id:nil},{thesis_id:nil},
    {turns:[a,{...b,turn_id:a.turn_id.toUpperCase()},c]}, {turns:[a,{...b,turn_id:nil},c]},
    {turns:[a,c]}, {turns:[opening,b,c]}, {turns:[a,b],current_turn_id:b.turn_id},
    {current_turn_id:b.turn_id},{current_turn_id:null},{status:'FAILED_SYSTEM'},
    {status:'COMPLETED',ended_at:fixture().ended_at}])
    await assert.rejects(read({...session,...patch}).getSession(id(0)))
})

test('HTTP status · changing document cancels even a stalled response body',async () => {
  const controller = new globalThis.AbortController()
  const reading = Promise.withResolvers()
  const api = apiFor(async (_,init) => ({...reply({},200),json:() => {
    reading.resolve(init.signal)
    return hang()
  }}))
  const request = api.getDocumentStatus(thesis_id,controller.signal)
  const signal = await reading.promise
  controller.abort()
  await assert.rejects(request,{name:'AbortError'})
  assert.ok(signal.aborted)
})

const processing = {thesis_id,status:'PROCESSING',total_pages:null,domain_context:null}
test('HTTP student journey · processing to CHAT, VOICE, End and unpublished result',async t => {
  const {page,server} = await setup(t,[],() => {
    globalThis.SpeechRecognition = class {
      start() {
        this.onstart?.()
        this.onresult?.({resultIndex:0,results:[{isFinal:true,0:{transcript:'Trả lời bằng giọng nói'}}]})
        this.onend?.()
      }
      stop() { this.onend?.() }
      abort() { this.onend?.() }
    }
  })
  server.poll = route => route.fulfill({json:server.status === 1 ? processing :
    {...processing,status:'READY',total_pages:1}})
  const {current_turn,...summary} = created
  const turns = [{...current_turn}]
  const actions = []
  server.session = (route,path,req) => {
    const action = path.split('/').at(-1)
    actions.push(req.method()+' '+action)
    if (action === 'turns') {
      const answered_turn = Object.assign(turns.at(-1),req.postDataJSON())
      const next_turn = {...opening,turn_index:turns.length+1,turn_id:id(200+turns.length),
        strategy:'PROBE',raw_ai_question:'Câu hỏi tiếp theo số '+(turns.length+1)}
      turns.push(next_turn)
      return route.fulfill({json:{session_id:id(0),status:'ACTIVE',answered_turn,next_turn}})
    }
    if (action === 'end') {
      Object.assign(summary,{status:'COMPLETED',ended_at:fixture().ended_at})
      return route.fulfill({json:summary})
    }
    if (action === 'result') return route.fulfill({status:404,json:envelope('RESULT_NOT_PUBLISHED')})
    return route.fulfill({json:{...summary,turns,current_turn_id:summary.ended_at ? null : turns.at(-1).turn_id}})
  }
  await send(page).click()
  await page.getByText('Đang xử lý tài liệu…',{exact:true}).first().waitFor()
  await check(page).check()
  await start(page).click()
  await page.locator('#answer').fill('Câu trả lời đầu tiên')
  for (const n of [2,3]) {
    if (n === 3) await button(page,'Nhập bằng giọng nói').click()
    await button(page,'Gửi câu trả lời').click()
    await page.getByText('Câu hỏi tiếp theo số '+n).first().waitFor()
  }
  await button(page,'Kết thúc phiên phản biện').click()
  await button(page,'Xác nhận kết thúc').click()
  await page.getByRole('link',{name:'Xem kết quả',exact:true}).click()
  await page.getByText('Chờ giảng viên đánh giá').waitFor()
  assert.deepEqual(turns.slice(0,2).map(turn => turn.input_mode),['CHAT','VOICE'])
  assert.equal(server.status,2)
  assert.deepEqual(server.posts,['upload',{thesis_id}])
  assert.deepEqual(actions.filter(a => a.startsWith('POST')),['POST turns','POST turns','POST end'])
  assert.equal(actions.filter(a => a === 'GET result').length,1)
})

test('HTTP polling · 210 serialized reads, exhaustion is recoverable by GET alone',async t => {
  const {page,server} = await setup(t)
  await page.evaluate(() => {
    const schedule = globalThis.setTimeout
    globalThis.intervals = 0
    globalThis.setTimeout = (fn,ms,...args) => {
      if (ms === 3000) {
        globalThis.intervals++
        return schedule(fn,0,...args)
      }
      return schedule(fn,ms,...args)
    }
  })
  const first = Promise.withResolvers()
  server.poll = async route => {
    await first.promise
    return route.fulfill({json:processing})
  }
  await Promise.all([page.waitForRequest('**/documents/*/status'),send(page).click()])
  assert.equal(await page.evaluate(() => globalThis.intervals),0)
  first.resolve()
  await page.getByText(/Quá thời gian chờ xử lý/).waitFor({timeout:30000})
  assert.equal(server.status,210)
  assert.equal(await page.evaluate(() => globalThis.intervals),209)
  server.poll = undefined
  await button(page,'Kiểm tra lại').click()
  await check(page).waitFor()
  assert.equal(server.status,211)
  assert.deepEqual(server.posts,['upload'])
})

test('HTTP · 202 retains form and blocks Enter, polling and retry through reload',async t => {
  const {page,server} = await setup(t)
  server.upload = {status:202,json:upload}
  await titleInput(page).press('Enter')
  await alert(page).filter({hasText:/Chưa thể xác nhận tài liệu/}).waitFor()
  assert.equal(await titleInput(page).inputValue(),title)
  assert.ok((await page.locator('form').innerText()).includes(file.name))
  assert.ok(await send(page).isDisabled())
  await titleInput(page).press('Enter')
  await layout(page)
  assert.doesNotMatch(await alert(page).innerText(),/DEMO|SECRET/)
  assert.equal(await page.evaluate(() => globalThis.sessionStorage.getItem('adc.http.upload.thesis_id')),null)
  await page.reload()
  await alert(page).filter({hasText:/Chưa thể xác nhận tài liệu/}).waitFor()
  await button(page,'Tôi đã kiểm tra').click()
  assert.deepEqual(server.posts,['upload'])
  assert.equal(server.status,0)
})

test('HTTP · local validation and 422 preserve form without uncertain warning',async t => {
  const {page,server} = await setup(t)
  await titleInput(page).fill('')
  await send(page).click()
  await alert(page).filter({hasText:/nhập tiêu đề/i}).waitFor()
  assert.equal(server.posts.length,0)
  server.upload = {status:422,json:envelope('INVALID_PDF')}
  await titleInput(page).fill(title)
  await send(page).click()
  await alert(page).filter({hasText:/không hợp lệ/}).waitFor()
  assert.doesNotMatch(await alert(page).innerText(),/DEMO|SECRET|Chưa thể xác nhận/)
  assert.ok(await send(page).isEnabled())
  assert.deepEqual(server.posts,['upload'])
  assert.equal(server.status,0)
})

test('HTTP · lost Create response never navigates, selects latest or automatically resends',async t => {
  const {page,server} = await setup(t)
  await send(page).click()
  await check(page).check()
  server.create = 'reset'
  await twice(start(page))
  await alert(page).filter({hasText:/Chưa thể xác nhận phiên/}).waitFor()
  assert.equal(page.url(),base)
  assert.ok(await start(page).isDisabled())
  assert.doesNotMatch(await alert(page).textContent(),/DEMO|SECRET/)
  await layout(page)
  await page.reload()
  await alert(page).filter({hasText:/Chưa thể xác nhận phiên/}).waitFor()
  await check(page).check()
  assert.ok(await start(page).isDisabled())
  await button(page,'Tôi đã kiểm tra').click()
  assert.ok(await start(page).isDisabled())
  assert.deepEqual(server.posts,['upload',{thesis_id}])
  assert.equal(server.reads,0)
  assert.equal(page.url(),base)
})

test('HTTP · mismatched Create never picks a recent session for the same document',async t => {
  const recent = { session_id:id(1), thesis_id, condition:'C', started_at:created.started_at, ended_at:null,
    status:'ACTIVE', thesis_title:'Phiên có sẵn', turn_count:1 }
  const {page,server} = await setup(t,[recent])
  await page.getByText('Phiên có sẵn').waitFor()
  await send(page).click()
  await check(page).check()
  server.create = {status:201,json:{...created,thesis_id:id(88)}}
  await start(page).press('Enter')
  await page.keyboard.press('Enter')
  await alert(page).filter({hasText:/Chưa thể xác nhận phiên/}).waitFor()
  assert.equal(page.url(),base)
  assert.deepEqual([server.sessions,server.status,server.reads],[1,1,0])
  assert.deepEqual(server.posts,['upload',{thesis_id}])
  assert.ok(await start(page).isDisabled())
})

test('HTTP · leaving during upload aborts and ignores a late success on remount',async t => {
  const {page,server} = await setup(t)
  const gate = Promise.withResolvers()
  server.upload = gate.promise
  const requested = page.waitForRequest(origin+'/api/documents/upload')
  const aborted = page.waitForEvent('requestfailed',r => r.method() === 'POST')
  await send(page).click()
  await requested
  await page.evaluate(() => {
    globalThis.history.pushState({},'','/result')
    globalThis.dispatchEvent(new globalThis.PopStateEvent('popstate'))
  })
  await aborted
  gate.resolve({status:201,json:upload})
  await page.goBack()
  await alert(page).filter({hasText:/Chưa thể xác nhận tài liệu/}).waitFor()
  assert.equal(server.status,0)
  assert.deepEqual(server.posts,['upload'])
})
