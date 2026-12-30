import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { chromium } from 'playwright-core'
import { build, createServer, preview } from 'vite'
import { blankPdf } from '../../backend/tests/blankPdf.mjs'

let browser, dev, prod
before(async () => {
  const host = '127.0.0.1'
  const config = { logLevel: 'error', cacheDir: 'node_modules/.vite-journey' }
  // Isolate the preview from stale dist files and concurrent development builds.
  const production = { ...config, build: { outDir: 'node_modules/.journey-preview' } }
  await build(production)
  prod = await preview({ ...production, preview: { host, port: 4195 } })
  dev = await createServer({ ...config, server: { host, port: 5195 } })
  await dev.listen()
  browser = await chromium.launch({ channel: 'chrome' })
})
after(async () => {
  await browser?.close()
  await dev?.close()
  await prod?.close()
})

const button = (p, name) => p.getByRole('button', { name, exact: true })
const read = p => p.evaluate(() => JSON.parse(globalThis.sessionStorage.getItem('adc.demo.api')))
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const agents = ['RESEARCH_AGENT','METHOD_AGENT','CRITICAL_REVIEWER']
const widths = [320,390,768,1024,1280,1440]

async function layout(p, selector) {
  for (const width of widths) {
    await p.setViewportSize({ width, height: 880 })
    // Motion can still be translating the incoming route when the viewport changes.
    await p.waitForFunction(() => {
      const main = globalThis.document.querySelector('main')
      return main && main.scrollWidth <= main.clientWidth
    }, undefined, { timeout: 2000 })
    const sizes = await p.locator('html, header, main, ' + selector).evaluateAll(nodes =>
      nodes.filter(el => el.getClientRects().length).map(el => [el.tagName, el.scrollWidth, el.clientWidth]))
    for (const [tag, scroll, client] of sizes) assert.ok(scroll <= client, tag+' overflow at '+width)
  }
}

async function journey(t, server) {
  const base = server.resolvedUrls.local[0]
  const p = await browser.newPage()
  p.setDefaultTimeout(15000)
  const issues = []
  p.on('console', m => { if (m.type() === 'error') issues.push(m.text()) })
  p.on('pageerror', e => issues.push(e.message))
  p.on('requestfailed', r => issues.push([r.url(),r.failure()?.errorText]))
  p.on('response', r => { if (r.status() >= 400) issues.push([r.url(),r.status()]) })
  p.on('request', r => {
    const u = new URL(r.url())
    if (u.origin !== new URL(base).origin || u.pathname.startsWith('/api/') || r.method() !== 'GET')
      issues.push(r.url())
  })
  t.after(async () => { await p.close(); assert.deepEqual(issues, []) })
  await p.addInitScript(() => {
    globalThis.addEventListener('unhandledrejection', () => globalThis.console.error('unhandled rejection'))
    globalThis.SpeechRecognition = class MockJourneySpeechRecognition {
      constructor() {
        this.lang = ''
        this.interimResults = false
        this.continuous = false
        this.onstart = null
        this.onresult = null
        this.onerror = null
        this.onend = null
      }
      start() {
        this.onstart?.()
        this.onresult?.({
          resultIndex: 0,
          results: {
            length: 1,
            0: { isFinal: true, length: 1, 0: { transcript: '[Voice Mock] Em xin trình bày về mục tiêu và phương pháp của đề tài.' } },
          },
        })
        this.onend?.()
      }
      stop() { this.onend?.() }
      abort() { this.onend?.() }
    }
  })
  await p.goto(base)
  const student = button(p,'Sinh viên')
  assert.equal(await student.getAttribute('aria-pressed'),'true')
  await p.locator('input[type=file]').setInputFiles({
    name:'demo.pdf', mimeType:'application/pdf', buffer:Buffer.from(blankPdf()),
  })
  await p.getByLabel('Tiêu đề luận văn').fill('DEMO · Kiểm thử giao diện')
  await button(p,'Tải lên').press('Enter')
  await p.waitForFunction(() => {
    const bar = globalThis.document.querySelector('progress')
    return bar && bar.value > 0 && bar.value < 100
  })
  const ready = p.getByText('Tài liệu đã sẵn sàng',{exact:true})
  await ready.waitFor()
  await p.getByText('Dữ liệu DEMO minh họa, không trích xuất từ tệp PDF.').waitFor()
  assert.match(await p.locator('main dl').innerText(),/Hệ thống thông tin/)
  const initial = await read(p)
  assert.equal(initial.docs.length,1)
  assert.match(initial.docs[0].id,uuid)
  assert.deepEqual(initial.sessions,[])
  await p.getByRole('checkbox',{name:/Tôi xác nhận đề tài/}).check()
  await button(p,'Bắt đầu phản biện').click()
  const input = p.getByRole('textbox',{name:/Câu trả lời/})
  await input.waitFor()
  const session = (await read(p)).sessions[0]
  assert.match(session.id,uuid)
  assert.equal(session.doc,initial.docs[0].id)
  const url = base+'defense/'+session.id
  assert.equal(p.url(),url)
  const list = p.locator('ol > li')
  const answers = []
  const seen = []
  async function verify(ended = false) {
    await input.waitFor()
    const data = await read(p)
    assert.equal(data.sessions.length,1)
    assert.deepEqual(data.docs,initial.docs)
    const s = data.sessions[0]
    assert.equal(s.id,session.id)
    assert.equal(s.doc,session.doc)
    assert.equal(s.turns.length,answers.length+1)
    assert.equal(await list.count(),s.turns.length)
    assert.equal(await p.locator('main ul li').count(),3)
    assert.equal(await input.isDisabled(),ended)
    assert.equal(new Set(s.turns.map(q=>q.id)).size,s.turns.length)
    let time = 0
    for (const [i,q] of s.turns.entries()) {
      assert.match(q.id,uuid)
      assert.ok(Date.parse(q.created)>=time)
      time=Date.parse(q.created)
      assert.deepEqual(q.answer,answers[i])
      const item=list.nth(i)
      assert.equal(await item.locator('time').getAttribute('datetime'),q.created)
      assert.ok((await item.innerText()).includes('Câu '+(i+1)))
      const question=await item.locator(':scope > article > p').first().textContent()
      assert.match(question,/^.+\?$/)
      assert.ok(!question.startsWith('[DEMO]'))
      assert.match(await p.locator('main header').innerText(),/DEMO/)
      const identity=[q.id,q.created,question]
      if (!seen[i]) seen.push(identity)
      assert.deepEqual(identity,seen[i])
      assert.equal(await item.locator('article details, blockquote').count(),0)
      if(q.answer){
        assert.equal(await item.locator('strong + p').textContent(),q.answer.student_answer)
        assert.equal(await item.locator('strong').textContent(),'Sinh viên')
      } else assert.equal(await item.locator('strong').count(),0)
    }
    if(ended){
      assert.ok(Date.parse(s.ended)>=time)
      await p.getByText(/Đã kết thúc · Chỉ đọc/).waitFor()
      for(const name of ['Nhập bằng giọng nói','Gửi câu trả lời']) assert.ok(await button(p,name).isDisabled())
      assert.equal(await button(p,'Kết thúc phiên phản biện').count(),0)
    } else {
      assert.equal(s.ended,null)
      await p.locator('#current-question').waitFor()
      assert.equal(await p.locator('li[aria-current=true]').getAttribute('data-agent'),agents[answers.length%3])
    }
    return data
  }
  async function answer(student_answer,input_mode='CHAT'){
    await input.fill(student_answer)
    answers.push({student_answer,input_mode})
    await button(p,'Gửi câu trả lời').click()
    await list.nth(answers.length).waitFor()
    return verify()
  }
  await verify()
  await answer('  Mục tiêu DEMO\n'+ 'Đ'.repeat(600))
  await button(p,'Nhập bằng giọng nói').click()
  const text=await input.inputValue()
  assert.match(text,/^\[Voice Mock\]/)
  await verify()
  const active=await answer(text+' (đã sửa)','VOICE')
  await p.reload()
  assert.deepEqual(await verify(),active)

  await button(p,'Giảng viên').click()
  await p.waitForURL(base+'lecturer')
  await p.reload()
  assert.equal(await button(p,'Giảng viên').getAttribute('aria-pressed'),'true')
  for(const target of [url,base]){
    await p.goto(target)
    await p.waitForURL(base+'lecturer')
    assert.equal(await p.locator('textarea,input[type=file]').count(),0)
    assert.deepEqual(await read(p),active)
  }
  await student.click()
  await p.getByText('Tiếp tục',{exact:true}).click()
  assert.deepEqual(await verify(),active)
  const last=await answer('Tiếp tục sau khi tải lại.')
  await layout(p,'ol, article, ul, textarea')
  const end=button(p,'Kết thúc phiên phản biện')
  await end.press('Enter')
  const dialog=p.getByRole('dialog')
  await dialog.waitFor()
  await layout(p,'dialog[open]')
  assert.ok(await dialog.evaluate(el=>el.contains(globalThis.document.activeElement)))
  await button(p,'Hủy').press('Enter')
  assert.deepEqual(await verify(),last)
  await end.click()
  await button(p,'Xác nhận kết thúc').click()
  await p.getByText(/Chỉ đọc/).waitFor()
  const closed=await verify(true)
  await p.goto(url)
  assert.deepEqual(await verify(true),closed)
  await p.reload()
  assert.deepEqual(await verify(true),closed)
  await p.getByText('Về trang tải tài liệu').click()
  await ready.waitFor()
  const recent=p.getByRole('link',{name:'Xem lại'})
  await recent.waitFor()
  assert.equal(await recent.count(),1)
  assert.equal(await recent.getAttribute('href'),'/defense/'+session.id)
  await layout(p,'dl, nav')
  await recent.click()
  assert.deepEqual(await verify(true),closed)
  for(const [path,title] of [['result','Kết quả phản biện'],['voice-test','Kiểm tra micrô'],
    ['lecturer','Không gian giảng viên'],['missing','Không tìm thấy trang']]){
    await p.goto(base+path)
    await p.getByRole('heading',{name:title,exact:true}).waitFor()
    assert.deepEqual(await read(p),closed)
  }
}

test('Chrome journey · Vite development', t => journey(t,dev))
test('Chrome journey · production preview', t => journey(t,prod))
