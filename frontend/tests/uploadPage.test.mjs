import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

let vite, browser, base
before(async () => {
  vite = await createServer({
    cacheDir: 'node_modules/.vite-upload-test',
    server: { host: '127.0.0.1', port: 5192 },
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
const ready = p => p.getByText('Tài liệu đã sẵn sàng',{exact:true}).waitFor()
const data = p => p.evaluate(()=>JSON.parse(globalThis.sessionStorage.getItem('adc.demo.api')))
const config = (p,flags) => p.evaluate(flags => Object.assign(globalThis.flags, flags),flags)
const calls = (p,key) => p.evaluate(key=>globalThis.calls[key]??0,key)

async function open(t, controls = false) {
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
  if(controls) {
    // Only instrument the API boundary in fault/timing tests. No production test flags.
    await p.addInitScript(()=>{globalThis.flags={};globalThis.calls={}})
    await p.route('**/src/services/api.ts', route=>route.fulfill({
      contentType:'application/javascript',
      body:`import { createApi as real, ApiError } from '/src/services/api.ts?original'
        export * from '/src/services/api.ts?original'
        export function createApi(role) {
          const api=real(role,{latencyMs:20,processingMs:120})
          return new Proxy(api,{get(target,key){
            return async (...args)=>{
              const {flags,calls}=globalThis
              calls[key]=(calls[key]||0)+1
              if(flags.fail===key) throw new ApiError('INTERNAL_ERROR')
              const result=await target[key](...args)
              if(key==='getDocumentStatus'){
                if(flags.hold) await new Promise(resolve=>{globalThis.release=resolve})
                if(flags.status) return {...result,status:flags.status}
                if(flags.blank && result.status==='READY') return {...result,total_pages:null,
                  domain_context:flags.blank==='null'?null:{...result.domain_context,
                    technologies:[],key_objectives:[],topic:'',summary:''}}
              }
              return result
            }
          }})
        }`,
    }))
  }
  await p.goto(base)
  await p.getByRole('heading',{name:'Tài liệu bảo vệ'}).waitFor()
  return p
}
async function choose(p) {
  await picker(p).setInputFiles(pdf)
  await title(p).fill('Luận văn thử nghiệm')
}
async function upload(p) {
  await choose(p)
  await button(p,'Tải lên').click()
}

test('Keyboard file chooser, replace, clear, drop and validation before upload',async t=>{
  const p=await open(t)
  await p.getByText('Chưa có phiên phản biện').waitFor()
  await button(p,'Chọn tệp PDF').focus()
  const chooser=p.waitForEvent('filechooser')
  await p.keyboard.press('Enter')
  await (await chooser).setFiles(pdf)
  await p.getByText(pdf.name).waitFor()
  await p.getByText('13 byte').waitFor()
  await picker(p).setInputFiles({...pdf,name:'other.pdf'})
  await p.getByText('other.pdf').waitFor()
  await button(p,'Bỏ tệp').click()
  assert.ok(await button(p,'Tải lên').isDisabled())
  for(const [file,expected] of [
    [{...pdf,name:'a.txt'},'hợp lệ'],[{...pdf,mimeType:'text/plain'},'hợp lệ'],
    [{...pdf,buffer:Buffer.alloc(0)},'rỗng'],
  ]){
    await picker(p).setInputFiles(file)
    await p.getByRole('alert').filter({hasText:expected}).waitFor()
  }
  const drop = async (size,count) => p.getByText('Kéo thả tệp PDF vào đây').evaluate((el,[size,count])=>{
    const dt=new globalThis.DataTransfer()
    for(let i=0;i<count;i++) dt.items.add(new globalThis.File(['%PDF-',new Uint8Array(size)],'drag.pdf',{type:'application/pdf'}))
    el.dispatchEvent(new globalThis.DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}))
  },[size,count])
  await drop(1,2)
  await p.getByText(/Mỗi lần chỉ chọn/).waitFor()
  await drop(20*1024*1024,1)
  await p.getByText(/Tệp vượt quá/).waitFor()
  await drop(1,1)
  await p.getByText('drag.pdf').waitFor()
  assert.equal(await data(p),null)
  await title(p).fill('a'.repeat(256))
  await button(p,'Tải lên').click()
  await p.getByText(/1 đến 255/).waitFor()
  await picker(p).setInputFiles({...pdf,buffer:Buffer.from('invalid')})
  await title(p).fill('Kiểm tra chữ ký')
  await button(p,'Tải lên').click()
  await p.getByText(/rỗng hoặc không hợp lệ/).waitFor()
  assert.equal(await data(p),null)
})

test('Real mock progress, refresh while processing, full preview, double clicks and recent links',async t=>{
  const p=await open(t)
  await choose(p)
  await button(p,'Tải lên').dblclick()
  await p.getByRole('progressbar').waitFor()
  await p.waitForFunction(()=>globalThis.document.querySelector('progress')?.value>0)
  await p.getByText(/Đã tải lên/).waitFor()
  assert.ok(await begin(p).isDisabled())
  await p.getByText('Đang xử lý tài liệu…').waitFor()
  assert.ok(await begin(p).isDisabled())
  const before=await data(p)
  assert.equal(before.docs.length,1)
  assert.equal(before.sessions.length,0)
  await p.reload()
  await ready(p)
  assert.deepEqual(await data(p),before)
  for(const label of ['Lĩnh vực','Chủ đề','Công nghệ','Phương pháp','Mục tiêu','Tóm tắt','Số trang','DEMO'])
    await p.getByText(label,{exact:true}).waitFor()
  await p.getByText('Dữ liệu DEMO minh họa, không trích xuất từ tệp PDF.',{exact:true}).waitFor()
  await begin(p).dblclick()
  await p.waitForURL('**/defense/*')
  const saved=await data(p)
  assert.equal(saved.sessions.length,1)
  const first=saved.sessions[0]
  assert.equal(first.doc,before.docs[0].id)
  assert.equal(new URL(p.url()).pathname,'/defense/'+first.id)
  await p.goBack()
  await ready(p)
  await begin(p).click()
  await p.waitForURL('**/defense/*')
  const second=(await data(p)).sessions[0]
  await p.evaluate(async id=>{
    const {createApi}=await import('/src/services/api.ts')
    await createApi('STUDENT').endSession(id)
  },first.id)
  await p.goto(base)
  await p.reload()
  const links=p.locator('main li a')
  await links.nth(1).waitFor()
  assert.deepEqual(await links.allTextContents(),['Tiếp tục','Xem lại'])
  for(const [name,id] of [['Tiếp tục',second.id],['Xem lại',first.id]]) {
    await p.getByRole('link',{name}).click()
    await p.waitForURL('**/defense/'+id)
    await p.goBack()
  }
  assert.equal((await data(p)).sessions.length,2)
})

test('Storage errors, user-driven retries, FAILED and empty metadata',async t=>{
  const p=await open(t,true)
  await config(p,{fail:'uploadDocument'})
  await upload(p)
  await p.getByRole('alert').filter({hasText:'bộ nhớ'}).waitFor()
  assert.equal(await calls(p,'uploadDocument'),1)
  await config(p,{fail:'getDocumentStatus'})
  await button(p,'Tải lên').click()
  await button(p,'Kiểm tra lại').waitFor()
  await config(p,{fail:null,status:'FAILED'})
  await button(p,'Kiểm tra lại').click()
  await p.getByText(/Xử lý thất bại/).waitFor()
  assert.ok(await begin(p).isDisabled())
  for(const blank of ['null','empty']){
    await button(p,'Chọn tài liệu khác').click()
    await config(p,{status:null,blank})
    await upload(p)
    await ready(p)
    if(blank==='null') await p.getByText(/Chưa có thông tin chuyên ngành/).waitFor()
    assert.doesNotMatch(await p.locator('main').innerText(),/undefined|null|Số trang|Mục tiêu|Công nghệ/)
  }
  await config(p,{fail:'createSession'})
  await begin(p).click()
  await p.getByRole('alert').filter({hasText:'bộ nhớ'}).waitFor()
  assert.equal(await calls(p,'createSession'),1)
  assert.equal((await data(p)).sessions.length,0)
  assert.ok(await begin(p).isEnabled())
})

test('Stale responses ignored, timer cleanup on navigation and role switch before mutation',async t=>{
  const p=await open(t,true)
  await config(p,{hold:true,status:'PROCESSING'})
  await upload(p)
  await p.waitForFunction(()=>!!globalThis.release)
  await button(p,'Chọn tài liệu khác').click()
  await config(p,{hold:false})
  await p.evaluate(()=>globalThis.release())
  await p.getByText('Tải lên luận văn',{exact:true}).waitFor()
  await upload(p)
  await p.getByText('Đang xử lý tài liệu…').waitFor()
  await button(p,'Giảng viên').click()
  await p.waitForURL('**/lecturer')
  const reads=await calls(p,'getDocumentStatus')
  await p.waitForTimeout(850)
  assert.equal(await calls(p,'getDocumentStatus'),reads)
  await p.goto(base)
  await p.waitForURL('**/lecturer')
  await button(p,'Sinh viên').click()
  await button(p,'Chọn tài liệu khác').click()
  await choose(p)
  const count=(await data(p)).docs.length
  await p.evaluate(()=>{
    globalThis.document.querySelector('form').requestSubmit()
    globalThis.document.querySelector('[aria-pressed=false]').click()
  })
  await p.waitForURL('**/lecturer')
  await p.waitForTimeout(400)
  assert.equal((await data(p)).docs.length,count)
})

test('Repeated PROCESSING reaches a bounded timeout with explicit retry',async t=>{
  const p=await open(t,true)
  await config(p,{status:'PROCESSING'})
  await p.clock.install()
  await upload(p)
  await p.getByText('Đang xử lý tài liệu…').waitFor()
  await p.clock.runFor(20000)
  await p.getByText(/Quá thời gian/).waitFor()
  assert.equal(await calls(p,'getDocumentStatus'),25)
  await config(p,{status:null})
  await button(p,'Kiểm tra lại').click()
  await ready(p)
})

test('Upload layout fits desktop, tablet and mobile with a long filename and preview',async t=>{
  const p=await open(t,true)
  await picker(p).setInputFiles({...pdf,name:'a'.repeat(150)+'.pdf'})
  await title(p).fill('Demo')
  for(const phase of ['selected','ready']){
    if(phase==='ready'){
      await button(p,'Tải lên').click()
      await ready(p)
    }
    for(const width of [1440,1280,1024,768,390,320]){
      await p.setViewportSize({width,height:850})
      assert.ok(await p.evaluate(()=>globalThis.document.documentElement.scrollWidth<=globalThis.innerWidth),phase+width)
    }
  }
})
