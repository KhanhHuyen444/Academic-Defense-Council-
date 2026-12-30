import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { File } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { URL } from 'node:url'
import { readFile } from 'node:fs/promises'
import { createServer } from 'vite'
import { chromium } from 'playwright-core'

let vite, createApi, ApiError, demoCitations
before(async () => {
  vite = await createServer({
    cacheDir: 'node_modules/.vite-mock-test',
    server: { host: '127.0.0.1', port: 5189 },
  })
  await vite.listen()
  const entry = await vite.ssrLoadModule('/src/services/api.ts')
  createApi = entry.createApi
  ApiError = entry.ApiError
  demoCitations = entry.demoCitations
})
after(async () => { await vite?.close() })

const contract = await readFile(new URL('../../docs/API_CONTRACT.md', import.meta.url), 'utf8')
const documentErrors = [...contract.split('### 6.4.')[1].split('## 7.')[0]
  .matchAll(/^\| (\d+) \| ([A-Z_]+) \| ([^|]+) \|\r?$/gm)]
const sessionErrors = [...contract.split('### 7.9.')[1].split('### 7.10.')[0]
  .matchAll(/^\| ([A-Z_]+) \| (\d+) \| ([^|]+) \|\r?$/gm)]
function reject(promise, code, form = false) {
  const row = !form && sessionErrors.find(r => r[1] === code)
  const [, status,, message] = row ? ['', row[2], code, row[3]] : documentErrors.find(r => r[2] === code)
  return assert.rejects(promise, e => {
    assert.ok(e instanceof ApiError)
    assert.equal(e.status, Number(status))
    assert.deepEqual(JSON.parse(JSON.stringify(e)), { error: { code, message } })
    return true
  })
}

const key = 'adc.demo.api'
function setup(options = {}) {
  let time = 1700000000000
  const values = new Map([['unrelated', 'keep']])
  const storage = {
    setItem: (k,v) => values.set(k,v),
    getItem: k => values.get(k) ?? null,
    removeItem: k => values.delete(k),
  }
  const connect = (role = 'STUDENT') => createApi(role, {
    storage, latencyMs: 0, processingMs: 400, now: () => time, ...options,
  })
  return { api: connect(), connect, values, advance: ms => { time += ms } }
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const pdf = (name = 'private.pdf', type = 'application/pdf', data = '%PDF-1.4 private-bytes') =>
  new File([data], name, {type})
const upload = {file:pdf(), title:'private-title'}
const answer = (id, text='  Nội dung 😀 e\u0301\n ', input_mode='CHAT') =>
  ({turn_id:id, student_answer:text, input_mode})
async function start(api) {
  const {thesis_id} = await api.uploadDocument(upload)
  return api.createSession({thesis_id})
}

test('Upload progress, metadata DTO and processing survive a new client without storing file data', async () => {
  const {api, connect, values, advance} = setup()
  const reports = []
  const result = await api.uploadDocument(upload, p => reports.push(p))
  assert.deepEqual(reports, [0,10,20,30,40,50,60,70,80,90,100])
  const {thesis_id} = result
  assert.match(thesis_id,uuid)
  assert.deepEqual(result,{thesis_id,status:'UPLOADED'})
  assert.doesNotMatch(values.get(key),/private|PDF-|token|credential/i)
  const pending = {...result,total_pages:null,domain_context:null}
  assert.deepEqual(await api.getDocumentStatus(thesis_id.toUpperCase()),pending)
  await api.createSession({thesis_id})
  advance(100)
  assert.deepEqual(await connect().getDocumentStatus(thesis_id),{...pending,status:'PROCESSING'})
  await reject(api.createSession({thesis_id}),'DOCUMENT_NOT_READY')
  advance(300)
  const ready = await connect().getDocumentStatus(thesis_id)
  assert.equal(ready.status,'READY')
  assert.equal(ready.total_pages,null) // Header-only fixture has no page tree.
  assert.deepEqual(Object.keys(ready.domain_context).sort(),
    ['field','key_objectives','methodology','summary','technologies','thesis_id','topic'])
  assert.equal(ready.domain_context.thesis_id,thesis_id)
  assert.match(ready.domain_context.summary,/^\[DEMO\]/)
  assert.equal((await api.createSession({thesis_id})).condition,'C')
})

test('Explicit FAILED processing is durable and cannot create a new session',async()=>{
  const {api,advance} = setup({failProcessing:true})
  const {thesis_id}=await api.uploadDocument(upload)
  advance(401)
  assert.deepEqual(await api.getDocumentStatus(thesis_id),
    {thesis_id,status:'FAILED',total_pages:null,domain_context:null})
  await reject(api.createSession({thesis_id}),'DOCUMENT_NOT_READY')
})

test('PDF header, MIME, safe filename, title and exact 20 MiB boundary',async()=>{
  const {api,values}=setup()
  for (const [patch,code] of [
    [{file:null},'FILE_REQUIRED'],[{file:pdf('../a.pdf')},'INVALID_FILE_NAME'],
    [{file:pdf('CON.pdf')},'INVALID_FILE_NAME'],[{file:pdf('a.js')},'UNSUPPORTED_MEDIA_TYPE'],
    [{file:pdf('a.pdf','text/plain')},'UNSUPPORTED_MEDIA_TYPE'],
    [{file:pdf(undefined,undefined,'false')},'INVALID_PDF'],[{file:pdf(undefined,undefined,'')},'INVALID_PDF'],
    [{title:undefined},'TITLE_REQUIRED'],[{title:null},'INVALID_TITLE'],[{title:'  '},'INVALID_TITLE'],
    [{title:'a\nb'},'INVALID_TITLE'],[{title:'ế'.repeat(256)},'INVALID_TITLE'],
    [{title:' '.repeat(4096)+'a'},'INVALID_TITLE'],[{role:'STUDENT'},'UNEXPECTED_FIELD'],
  ]) await reject(api.uploadDocument({...upload,...patch}),code,true)
  const max=new File(['%PDF-',new Uint8Array(20*1024*1024-5)],'max.PDF',{type:'application/pdf'})
  await reject(api.uploadDocument({...upload,file:new File([max,'x'],'x.pdf',{type:max.type})}),'FILE_TOO_LARGE')
  assert.equal(values.has(key),false)
  await api.uploadDocument({file:max,title:'😀'.repeat(255)})
})

test('Document, session and turn UUIDs, missing resources and injection',async()=>{
  const {api}=setup()
  await reject(api.getDocumentStatus('bad'),'INVALID_UUID')
  await reject(api.getDocumentStatus(randomUUID()),'DOCUMENT_NOT_FOUND')
  await reject(api.createSession({thesis_id:randomUUID()}),'DOCUMENT_NOT_FOUND')
  await reject(api.createSession({thesis_id:'00000000-0000-0000-0000-000000000000'}),'INVALID_THESIS_ID')
  await reject(api.createSession({thesis_id:randomUUID(),condition:'B'}),'UNEXPECTED_FIELD')
  await reject(api.getSession('bad'),'INVALID_SESSION_ID')
  await reject(api.getSession(randomUUID()),'SESSION_NOT_FOUND')
  assert.deepEqual(await api.getRecentSessions(),[])
  const x=await start(api)
  await reject(api.submitTurn(x.session_id,answer('bad')),'INVALID_TURN_ID')
  await reject(api.submitTurn(x.session_id,answer(randomUUID())),'TURN_NOT_FOUND')
  await reject(api.endSession(x.session_id,{role:'LECTURER'}),'UNEXPECTED_FIELD')
})

test('Three DEMO agents, exact transcript across instances, separate citation preview and idempotent End',async()=>{
  const {api,connect,advance}=setup()
  const {current_turn,...summary}=await start(api)
  const {session_id}=summary
  assert.match(session_id,uuid)
  assert.deepEqual(summary,{session_id,thesis_id:summary.thesis_id,condition:'C',
    status:'ACTIVE',started_at:current_turn.created_at,ended_at:null})
  assert.equal(current_turn.strategy,'OPENING')
  const turns=[current_turn]
  for (const mode of ['CHAT','VOICE','CHAT','CHAT']) {
    const last=turns.pop()
    const data=answer(last.turn_id,undefined,mode)
    advance(1)
    const r=await api.submitTurn(session_id,data)
    assert.deepEqual(r,{session_id,status:'ACTIVE',answered_turn:{...last,...data},next_turn:r.next_turn})
    turns.push(r.answered_turn,r.next_turn)
    await reject(api.submitTurn(session_id,data),'TURN_ALREADY_ANSWERED')
  }
  assert.deepEqual(turns.map(q=>q.agent_role),
    ['RESEARCH_AGENT','METHOD_AGENT','CRITICAL_REVIEWER','RESEARCH_AGENT','METHOD_AGENT'])
  for(const [index,q] of turns.entries()){
    assert.equal(q.turn_index,index+1)
    assert.match(q.turn_id,uuid)
    assert.match(q.raw_ai_question,/^\[DEMO\]/)
    assert.deepEqual(q.evidence_chunks,[])
  }
  assert.equal(new Set(turns.map(q=>q.turn_id)).size,turns.length)
  const [citation]=demoCitations()
  assert.match(citation.chunk_id,uuid)
  assert.ok(Number.isInteger(citation.page_number) && citation.page_number>0)
  assert.match(citation.snippet,/^\[DEMO\]/)
  const tail=turns.at(-1)
  assert.ok(!('student_answer' in tail || 'input_mode' in tail))
  assert.deepEqual(await connect().getSession(session_id),{...summary,current_turn_id:tail.turn_id,turns})
  const closed=await api.endSession(session_id,{})
  assert.equal(closed.status,'COMPLETED')
  assert.ok(Date.parse(closed.ended_at)>=Date.parse(summary.started_at))
  advance(100)
  assert.deepEqual(await connect().endSession(session_id),closed)
  await reject(api.submitTurn(session_id,answer(tail.turn_id)),'SESSION_COMPLETED')
  assert.deepEqual(await connect().getSession(session_id),{...closed,current_turn_id:null,turns})
})

test('Answer validation preserves original code points and rejects invalid input without writes',async()=>{
  const {api,values}=setup()
  const {session_id,current_turn}=await start(api)
  const original=values.get(key)
  const submit=(text,mode)=>api.submitTurn(session_id,answer(current_turn.turn_id,text,mode))
  for (const bad of [null,1,' ','x\0','\ud800','\udfff','😀'.repeat(10001)])
    await reject(submit(bad),'INVALID_ANSWER')
  await reject(submit('ok','TEXT'),'INVALID_INPUT_MODE')
  assert.equal(values.get(key),original)
  const text=' 😀'.repeat(5000)
  assert.equal((await submit(text)).answered_turn.student_answer,text)
})

test('Concurrent submits in one instance cannot overwrite or append duplicate pending turns',async()=>{
  const {api}=setup()
  const {session_id,current_turn}=await start(api)
  const submit=text=>api.submitTurn(session_id,answer(current_turn.turn_id,text))
  const [winner,loser]=await Promise.allSettled([submit('first'),submit('second')])
  assert.equal(winner.status,'fulfilled')
  assert.equal(loser.status,'rejected')
  await reject(Promise.reject(loser.reason),'TURN_CONFLICT')
  const result=await api.getSession(session_id)
  assert.equal(result.turns.length,2)
  assert.equal(result.turns[0].student_answer,'first')
  assert.equal(result.current_turn_id,winner.value.next_turn.turn_id)
})

test('Recent sessions sorted newest first, targeted reset leaves unrelated storage untouched',async()=>{
  const {api,connect,advance,values}=setup()
  const a=await start(api)
  advance(1000)
  const b=await start(api)
  await api.endSession(b.session_id)
  const recent=await connect().getRecentSessions()
  assert.deepEqual(recent.map(x=>x.session_id),[b.session_id,a.session_id])
  assert.deepEqual(recent.map(x=>x.status),['COMPLETED','ACTIVE'])
  await api.resetMockFixtures()
  assert.deepEqual([...values],[['unrelated','keep']])
})

test('Corrupted, incompatible or invalid persisted records fail safely until explicit reset',async()=>{
  const {api,values}=setup()
  await start(api)
  const record=JSON.parse(values.get(key))
  const future=JSON.stringify({...record,version:2})
  record.sessions[0].turns[0].answer={student_answer:'bad',input_mode:'CHAT'}
  for(const raw of ['{',future,'null',JSON.stringify(record)]){
    values.set(key,raw)
    await reject(api.getRecentSessions(),'INTERNAL_ERROR')
    assert.equal(values.get(key),raw)
  }
  await api.resetMockFixtures()
  assert.deepEqual(await api.getRecentSessions(),[])
})

test('Storage write failure is sanitized and not retried; HTTP mode never falls back',async()=>{
  let writes=0
  const {api}=setup({storage:{getItem:()=>null,setItem:()=>{writes++;throw new Error('private detail')}}})
  await reject(api.uploadDocument(upload),'INTERNAL_ERROR')
  assert.equal(writes,1)
  const httpClient = createApi('STUDENT', { mode: 'http', fetchImpl: async () => { throw new Error('offline') } })
  assert.equal(httpClient.resetMockFixtures, undefined)
  await reject(httpClient.getRecentSessions(), 'SERVICE_UNAVAILABLE')
  assert.equal(writes, 1)
})

test('Role getter gates all operations, including mid-upload changes',async()=>{
  let role='STUDENT'
  const {connect,values}=setup()
  const api=connect(()=>role)
  await reject(api.uploadDocument(upload,p=>{if(p===50) role='LECTURER'}),'NOT_AUTHORIZED')
  assert.equal(values.has(key),false)
  for(const action of [api.uploadDocument,api.getDocumentStatus,api.createSession,api.submitTurn,
    api.getSession,api.endSession,api.getRecentSessions,api.resetMockFixtures])
    await reject(action(),'NOT_AUTHORIZED')
  await reject(connect(()=>null).getRecentSessions(),'INVALID_USER')
})

test('Chrome reload restores document processing and transcript with no network API or page errors',async t=>{
  const browser=await chromium.launch({channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  const base=vite.resolvedUrls.local[0]
  const unexpected=[]
  page.on('pageerror',e=>unexpected.push(e.message))
  page.on('console',msg=>{if(msg.type()==='error') unexpected.push(msg.text())})
  page.on('request',req=>{
    const url=new URL(req.url())
    if(url.origin!==new URL(base).origin || url.pathname.startsWith('/api/') || req.method()!=='GET')
      unexpected.push(url.pathname)
  })
  await page.goto(base)
  const initial=await page.evaluate(async()=>{
    const {createApi}=await import('/src/services/api.ts')
    const api=createApi('STUDENT',{latencyMs:0,processingMs:400,now:()=>1000})
    const file=new globalThis.File(['%PDF-private-payload'],'fixture.pdf',{type:'application/pdf'})
    const {thesis_id}=await api.uploadDocument({file,title:'private title'})
    const x=await api.createSession({thesis_id})
    await api.submitTurn(x.session_id,{turn_id:x.current_turn.turn_id,student_answer:'Demo',input_mode:'CHAT'})
    return api.getSession(x.session_id)
  })
  await page.reload()
  const result=await page.evaluate(async x=>{
    const {createApi}=await import('/src/services/api.ts')
    const api=createApi('STUDENT',{latencyMs:0,now:()=>1500})
    const view=await api.getSession(x.session_id)
    const doc=await api.getDocumentStatus(x.thesis_id)
    const saved=globalThis.sessionStorage.getItem('adc.demo.api')
    const local=globalThis.localStorage.getItem('adc.demo.api')
    await api.endSession(x.session_id)
    const recent=await api.getRecentSessions()
    await api.resetMockFixtures()
    return {view,doc,saved,local,recent}
  },initial)
  assert.deepEqual(result.view,initial)
  assert.equal(result.doc.status,'READY')
  assert.equal(result.recent[0].status,'COMPLETED')
  assert.doesNotMatch(result.saved,/private|fixture\.pdf|%PDF/)
  assert.equal(result.local,null)
  assert.deepEqual(unexpected,[])
})
