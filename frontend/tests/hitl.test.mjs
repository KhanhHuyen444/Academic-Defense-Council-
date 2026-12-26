import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createDemo } from '../src/components/hitl/demo.ts'
import { blank, keys, rubric, difference, validate, load } from '../src/components/hitl/workflow.ts'

async function fixture(index=0) {
  const source = createDemo()
  const id = (await source.list())[index].session_id
  const detail = await source.read(id)
  const record = {session_id:id, scorer_type:'LECTURER_INDEPENDENT', overall_feedback:'Độc lập',
    dimensions:Object.fromEntries(keys.map((k,i)=>[k,{score:[1,2,3,'NE-O','NE-V'][i],
      evidence_turns:i<3?[i+1]:[], rationale:'Nhận xét '+k}]))}
  const read = ()=>load(source,id,()=>true)
  return {source,id,detail,record,read}
}

test('5 criteria, 17 indicators, no default score',()=>{
  assert.deepEqual(keys,['D1','D2','D3','D4','D5'])
  assert.equal(keys.reduce((n,k)=>n+rubric[k].length-1,0),17)
  assert.ok(Object.values(blank()).every(d=>d.score===undefined))
  assert.equal(validate(blank(),[]).length,10)
})
test('accept complete D1–D5 with both NE codes and no arithmetic on NE',async()=>{
  const {record,detail}=await fixture()
  assert.deepEqual(validate(record.dimensions,detail.turns),[])
  assert.equal(difference(4,2),2)
  for(const ne of ['NE-O','NE-V']) {
    assert.equal(difference(ne,1),null)
    assert.equal(difference(4,ne),null)
    assert.equal(difference(ne,ne),null)
  }
})
for(const bad of [0,5,1.5,true,'4','NE',null]) test('reject score '+bad,async()=>{
  const {record,detail}=await fixture()
  record.dimensions.D1.score=bad
  assert.match(validate(record.dimensions,detail.turns)[0],/D1/)
})
test('numeric score requires a citation while NE allows an empty list',async()=>{
  const {record,detail}=await fixture()
  record.dimensions.D1.evidence_turns=[]
  assert.deepEqual(validate(record.dimensions,detail.turns),['D1 cần lượt bằng chứng cho điểm số.'])
})
test('bad rationale, evidence or override',async()=>{
  const {record,detail}=await fixture()
  record.dimensions.D1.rationale='  '
  record.dimensions.D2.evidence_turns=[99]
  assert.equal(validate(record.dimensions,detail.turns,'  ').length,3)
})
test('no AI reads before lock, including failed submission',async()=>{
  const {source,id,record,read}=await fixture()
  let calls=0
  source.official=async()=>{calls++; return null}
  assert.equal((await read()).ai,undefined)
  record.dimensions.D1.rationale=''
  await assert.rejects(source.submit(record))
  assert.equal((await read()).detail.independent_locked,false)
  assert.equal(calls,0)
  await assert.rejects(createDemo().official(id))
})
test('locked without official AI remains pending',async()=>{
  const {source,record,read}=await fixture(1)
  await source.submit(record)
  const view=await read()
  assert.ok(view.detail.independent_locked)
  assert.equal(view.ai,undefined)
  await assert.rejects(source.submit({...record,scorer_type:'FINAL_POST_HITL',override_reason:'Giữ nguyên'}))
})
test('three separate snapshots, no resubmit, no approval without reason',async()=>{
  const {source,record,read}=await fixture()
  await source.submit(record)
  await assert.rejects(source.submit(record))
  const before=await read()
  const final={...structuredClone(record),scorer_type:'FINAL_POST_HITL'}
  final.dimensions.D1.score=4
  await assert.rejects(source.submit(final))
  final.override_reason='Đã đối chiếu lượt 1'
  await source.submit(final)
  await assert.rejects(source.submit(final))
  const after=await read()
  assert.deepEqual(after.ai,before.ai)
  assert.deepEqual(after.detail.independent,record)
  assert.deepEqual(after.detail.final,final)
  assert.ok(after.detail.approved)
  final.dimensions.D1.score=2
  assert.equal((await read()).detail.final.dimensions.D1.score,4)
})
test('wrong session or inconsistent lock prevents fetching AI',async()=>{
  const {source,detail,read,record}=await fixture()
  let calls=0
  source.official=async()=>{calls++;return null}
  for(const change of [{independent_locked:true},{session_id:'other'},{independent:record},
      {independent_locked:true,independent:{...record,session_id:'wrong'}}]){
    source.read=async()=>({...detail,...change})
    await assert.rejects(read())
  }
  assert.equal(calls,0)
})
test('reject preview and unrelated official AI',async()=>{
  const {source,record,read}=await fixture()
  await source.submit(record)
  const {ai}=await read()
  for(const reply of [{kind:'preview',record:ai},{kind:'official',record:{...ai,session_id:'wrong'}}]){
    source.official=async()=>reply
    await assert.rejects(read())
  }
})
test('stale read cannot initiate AI or display late scores after session switch',async()=>{
  const {source,id,record}=await fixture()
  await source.submit(record)
  const other=(await source.list())[1].session_id
  let active=id
  const pending=Promise.withResolvers()
  let calls=0
  source.official=()=>{calls++;return pending.promise}
  const start=()=>load(source,id,()=>active===id)
  const first=start()
  active=other
  assert.equal(await first,undefined)
  assert.equal(calls,0)
  active=id
  const late=start()
  await Promise.resolve()
  assert.equal(calls,1)
  active=other
  const next=await load(source,other,()=>true)
  assert.equal(next.detail.independent,undefined)
  assert.equal(next.ai,undefined)
  pending.resolve({kind:'official',record})
  assert.equal(await late,undefined)
})
test('SSR list, transcript, blind form, comparison and locked state',async t=>{
  const server=await createServer({root:fileURLToPath(new URL('../',import.meta.url)),
    cacheDir:'node_modules/.vite-hitl',optimizeDeps:{noDiscovery:true},
    resolve:{alias:{'react-router-dom':'react-router'}},
    server:{middlewareMode:true,hmr:false},appType:'custom'})
  t.after(()=>server.close())
  const {MemoryRouter}=await server.ssrLoadModule('react-router-dom')
  const {ListState,default:Page}=await server.ssrLoadModule('/src/pages/LecturerPage.tsx')
  const {Review}=await server.ssrLoadModule('/src/components/hitl/Review.tsx')
  const {source,record,read}=await fixture()
  assert.match(render(h(ListState,{})),/Đang tải/)
  assert.match(render(h(ListState,{failed:true})),/role="alert"/)
  assert.match(render(h(ListState,{rows:[]})),/Chưa có phiên/)
  assert.match(render(h(ListState,{rows:await source.list()})),/Nguyễn Minh Anh/)
  const page=props=>render(h(MemoryRouter,{initialEntries:['/lecturer?demo=1']},h(Page,props)))
  assert.match(page({source}),/Chế độ demo/)
  assert.doesNotMatch(page({source:{...source,mode:'production'}}),/Chế độ demo/)
  const review=async()=>render(h(Review,{view:await read()}))
  const form=await review()
  assert.match(form,/Trang 32/)
  assert.ok(form.indexOf('turn-1')<form.indexOf('turn-2'))
  assert.equal(form.match(/type="radio"/g).length,30)
  assert.doesNotMatch(form,/AI pre-HITL|AI −|checked=""/)
  await source.submit(record)
  const comparison=await review()
  assert.match(comparison,/AI pre-HITL/)
  assert.match(comparison,/Không tính chênh lệch/)
  await source.submit({...record,scorer_type:'FINAL_POST_HITL',override_reason:'Giữ nguyên'})
  const locked=await review()
  assert.match(locked,/Đã phê duyệt và khóa/)
  assert.doesNotMatch(locked,/type="radio"/)
})
