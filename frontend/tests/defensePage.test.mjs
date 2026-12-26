import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

let vite, browser, base
before(async () => {
  vite = await createServer({
    cacheDir: 'node_modules/.vite-defense-test',
    server: { host: '127.0.0.1', port: 5193 },
  })
  await vite.listen()
  base = vite.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'chrome', headless: true })
})
after(async () => { await browser?.close(); await vite?.close() })

const pdf = { name: 'luan-van.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 DEMO') }
const button = (p,name) => p.getByRole('button',{name, exact:true})
const picker = p => p.locator('input[type=file]')
const title = p => p.getByLabel('Tiêu đề luận văn')
const begin = p => button(p,'Bắt đầu phản biện')

const data = p => p.evaluate(()=>JSON.parse(globalThis.sessionStorage.getItem('adc.demo.api')))
const calls = (p,key) => p.evaluate(key=>globalThis.calls[key]??0,key)

async function open(t) {
  const p=await browser.newPage()
  p.setDefaultTimeout(10000)
  const errors=[]
  p.on('pageerror', e=>errors.push(e.message))
  p.on('console', m=>{if(m.type()==='error') errors.push(m.text())})
  p.on('request', r=>{
    const url=new URL(r.url())
    if(url.origin!==new URL(base).origin || url.pathname.startsWith('/api/') || r.method()!=='GET')
      errors.push(url.pathname)
  })
  t.after(async()=>{await p.close();assert.deepEqual(errors,[])})
  await p.addInitScript(()=>{
    globalThis.calls={}
    globalThis.addEventListener('unhandledrejection',()=>globalThis.console.error('unhandled'))
  })
  await p.goto(base)
  return p
}

const send=p=>button(p,'Gửi câu trả lời')
const end=p=>button(p,'Kết thúc phiên phản biện')
const confirmEnd=p=>button(p,'Xác nhận kết thúc')
const mic=p=>button(p,'Mic (V1 Stub)')
const box=p=>p.locator('textarea')
const twice=b=>b.evaluate(el=>{el.click();el.click()})
const turns=p=>p.locator('ol > li')
const row=async p=>(await data(p)).sessions[0]

async function seed(p) {
  return p.evaluate(async()=>{
    const api=(await import('/src/services/api.ts')).createApi('STUDENT',{latencyMs:0,processingMs:0})
    const {thesis_id}=await api.uploadDocument({file:new globalThis.File(['%PDF-'],'demo.pdf',{type:'application/pdf'}),title:'DEMO'})
    return api.createSession({thesis_id})
  })
}

// Intercept only the UI boundary. Keep the actual mock storage, session and turn logic.
async function visit(t, fault='', spyVoice=false) {
  const p=await open(t)
  const s=await seed(p)
  if(spyVoice) await p.route('**/src/components/voice/VoiceBar.tsx',r=>r.fulfill({
    contentType:'application/javascript',
    body:`import React from '/node_modules/.vite-defense-test/deps/react.js'
      import {VoiceBar as Real} from '/src/components/voice/VoiceBar.tsx?original'
      export function VoiceBar(props){
        globalThis.voice=props
        globalThis.firstVoice ??= props.onTranscriptReady
        return React.createElement(Real,props)
      }`,
  }))
  if(fault) await p.route('**/src/services/api.ts',r=>r.fulfill({
    contentType:'application/javascript',
    body:`import {createApi as real,ApiError} from '/src/services/api.ts?original'
      export * from '/src/services/api.ts?original'
      export function createApi(role){
        const api=real(role)
        const fault=${JSON.stringify(fault)}
        return new Proxy(api,{get(obj,key){
          return async (...args)=>{
            const calls=globalThis.calls
            calls[key]=(calls[key]||0)+1
            if(fault===key) throw new ApiError('INTERNAL_ERROR')
            const result=await obj[key](...args)
            if(key==='getSession' && fault==='failed')return {...result,status:'FAILED_SYSTEM',ended_at:result.started_at,current_turn_id:null}
            if(key==='submitTurn' && fault==='lost')throw new Error('private')
            return result
          }
        }})
      }`,
  }))
  await p.goto(base+'defense/'+s.session_id)
  await box(p).waitFor()
  return p
}

test('Upload → one opening question, three agents, mock citation, F5',async t=>{
  const p=await open(t)
  await picker(p).setInputFiles(pdf)
  await title(p).fill('DEMO')
  await button(p,'Tải lên').click()
  await begin(p).click()
  await box(p).waitFor()
  const s=await row(p)
  await p.reload()
  await box(p).waitFor()
  assert.deepEqual((await data(p)).sessions,[s])
  assert.equal(s.turns.length,1)
  assert.equal(await p.locator('main ul li').count(),3)
  assert.match(await p.locator('li[aria-current=true]').innerText(),/RESEARCH_AGENT/)
  const [citation]=await p.evaluate(async()=>(await import('/src/services/api.ts')).demoCitations())
  assert.equal(await p.locator('blockquote p').textContent(),citation.snippet)
  assert.ok((await p.locator('blockquote').innerText()).includes('DEMO · Trang '+citation.page_number))
})

test('Invalid and absent IDs, corrupt storage and return link',async t=>{
  const p=await open(t)
  for(const [id,msg] of [['bad',/không hợp lệ/],['12345678-aaaa-bbbb-cccc-123456789012',/Không tìm thấy/]]){
    await p.goto(base+'defense/'+id)
    assert.match(await p.getByRole('alert').innerText(),msg)
  }
  await p.evaluate(()=>globalThis.sessionStorage.setItem('adc.demo.api','broken'))
  await p.reload()
  assert.match(await p.getByRole('alert').innerText(),/đọc hoặc lưu/)
  await p.getByText('Về trang tải tài liệu').click()
  await p.waitForURL(base)
})

test('CHAT validation, duplicate clicks, ordered answers and agent changes survive refresh',async t=>{
  const p=await visit(t,'count')
  assert.equal(await calls(p,'getSession'),1)
  assert.equal(await calls(p,'createSession'),0)
  for(const text of ['   ','😀'.repeat(10001)]){
    await box(p).fill(text)
    assert.ok(await send(p).isDisabled())
  }
  await box(p).fill('😀'.repeat(10000))
  assert.ok(await send(p).isEnabled())
  const answers=['  Đề tài 😀\nDòng 2  ','Ý tiếp theo']
  for(const [i,text] of answers.entries()){
    await box(p).fill(text)
    await twice(send(p))
    assert.ok(await end(p).isDisabled())
    await turns(p).nth(i+1).waitFor()
    assert.equal(await box(p).inputValue(),'')
    assert.ok((await p.locator('li[aria-current=true]').innerText()).includes(['METHOD_AGENT','CRITICAL_REVIEWER'][i]))
  }
  assert.equal(await calls(p,'submitTurn'),2)
  await p.reload()
  await box(p).waitFor()
  const view=await p.evaluate(async id=>(await import('/src/services/api.ts')).createApi('STUDENT').getSession(id),(await row(p)).id)
  assert.deepEqual(await p.locator('ol li > p:first-of-type').allTextContents(),view.turns.map(q=>q.raw_ai_question))
  assert.deepEqual(await p.locator('ol strong + p').allTextContents(),answers)
  assert.equal(await p.locator('blockquote').count(),3)
  assert.ok(view.turns.every(q=>!q.evidence_chunks.length))
  assert.equal(view.turns[0].input_mode,'CHAT')
})

test('VoiceBar props, append, edit, delayed callback, clear to CHAT',async t=>{
  const p=await visit(t,'',true)
  assert.equal(await p.evaluate(()=>globalThis.voice.latestAiText),await p.locator('ol li > p').first().textContent())
  await box(p).fill('Nháp')
  await mic(p).click()
  const text=await box(p).inputValue()
  assert.match(text,/^Nháp\n\[Voice Mock\]/)
  assert.equal((await row(p)).turns.length,1)
  await box(p).fill(text+'!')
  await send(p).click()
  assert.ok(await mic(p).isDisabled())
  await turns(p).nth(1).waitFor()
  assert.deepEqual((await row(p)).turns[0].answer,{student_answer:text+'!',input_mode:'VOICE'})
  await p.evaluate(()=>globalThis.firstVoice('late'))
  assert.equal(await box(p).inputValue(),'')
  await mic(p).click()
  await box(p).fill('')
  await box(p).fill('Mới')
  await send(p).click()
  await turns(p).nth(2).waitFor()
  assert.equal((await row(p)).turns[1].answer.input_mode,'CHAT')
})

test('Stale turn reconciles without overwriting saved answer or transferring draft',async t=>{
  const p=await visit(t,'count')
  await box(p).fill('Nháp')
  await p.evaluate(async s=>{
    const api=(await import('/src/services/api.ts?original')).createApi('STUDENT')
    await api.submitTurn(s.id,{turn_id:s.turns[0].id,student_answer:'Đã lưu',input_mode:'CHAT'})
  },await row(p))
  await send(p).click()
  await turns(p).nth(1).waitFor()
  assert.equal(await p.locator('details p').textContent(),'Nháp')
  assert.equal(await box(p).inputValue(),'')
  assert.equal(await p.locator('ol strong + p').textContent(),'Đã lưu')
  assert.equal(await calls(p,'getSession'),2)
})

test('Unknown write outcome reconciles by GET only',async t=>{
  const p=await visit(t,'lost')
  await box(p).fill('Đã gửi')
  await send(p).click()
  await turns(p).nth(1).waitFor()
  assert.match(await p.getByRole('alert').innerText(),/Đã xác nhận/)
  assert.equal(await calls(p,'submitTurn'),1)
})

for(const key of ['submitTurn','endSession']) test(key+' failure keeps draft without retry',async t=>{
  const p=await visit(t,key)
  await box(p).fill('Nháp')
  if(key==='submitTurn') await send(p).click()
  else {await end(p).click();await confirmEnd(p).click()}
  await p.getByRole('alert').waitFor()
  assert.equal(await box(p).inputValue(),'Nháp')
  assert.equal(await calls(p,key),1)
  assert.equal((await row(p)).ended,null)
})

test('Keyboard cancel, confirm twice, completed transcript on F5 and recent link',async t=>{
  const p=await visit(t,'count')
  await box(p).fill('CHAT')
  await send(p).click()
  await turns(p).nth(1).waitFor()
  await end(p).press('Enter')
  await p.getByRole('dialog').waitFor()
  await p.keyboard.press('Escape')
  assert.equal(await calls(p,'endSession'),0)
  await end(p).click()
  await twice(confirmEnd(p))
  await p.getByText(/Chỉ đọc/).waitFor()
  assert.equal(await calls(p,'endSession'),1)
  const saved=await row(p)
  assert.ok(saved.ended)
  assert.equal(saved.turns[1].answer,undefined)
  await p.reload()
  for(let i=0;i<2;i++){
    await p.getByText(/Chỉ đọc/).waitFor()
    for(const el of [box(p),send(p),mic(p)]) assert.ok(await el.isDisabled())
    assert.equal(await p.locator('ol strong + p').textContent(),'CHAT')
    assert.deepEqual(await row(p),saved)
    if(!i){
      await p.getByText('Về trang tải tài liệu').click()
      await p.locator('a[href="/defense/'+saved.id+'"]').click()
    }
  }
})

test('Failed session preserves question, disables actions',async t=>{
  const p=await visit(t,'failed')
  await p.getByText(/lỗi hệ thống · Chỉ đọc/).waitFor()
  assert.equal(await turns(p).count(),1)
  assert.ok(await box(p).isDisabled())
  assert.equal(await end(p).count(),0)
})

for(const role of [true,false]) test('Leave during Submit, change role = '+role,async t=>{
  const p=await visit(t,'count')
  await box(p).fill('Nháp')
  await p.evaluate(role=>{
    const find=text=>[...globalThis.document.querySelectorAll('a,button')].find(b=>b.textContent===text)
    find('Gửi câu trả lời').click()
    find(role?'Giảng viên':'Về trang tải tài liệu').click()
  },role)
  await p.waitForURL(base+(role?'lecturer':''))
  await p.waitForTimeout(500)
  assert.equal(await calls(p,'submitTurn'),1)
  assert.equal(await calls(p,'endSession'),0)
  assert.equal((await row(p)).turns.length,1)
  if(role){
    await p.goto(base+'defense/'+(await row(p)).id)
    await p.waitForURL(base+'lecturer')
  }
})

test('Long transcript fits six viewport widths',async t=>{
  const p=await visit(t)
  await box(p).fill('A'.repeat(10000))
  await send(p).click()
  await turns(p).nth(1).waitFor()
  for(const width of [320,390,768,1024,1280,1440]){
    await p.setViewportSize({width,height:820})
    assert.ok(await p.evaluate(()=>[globalThis.document.documentElement,globalThis.document.querySelector('ol')]
      .every(el=>el.scrollWidth<=el.clientWidth)),String(width))
  }
})
