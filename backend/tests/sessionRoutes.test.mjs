import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { request } from 'node:http';
import { createApp } from '../dist/app.js';
import { createSessionService } from '../dist/services/sessionService.js';
import { SessionError } from '../dist/types/sessionError.js';
import { validateSubmitTurn } from '../dist/utils/sessionValidation.js';

const contract = readFileSync(new URL('../../docs/API_CONTRACT.md',import.meta.url),'utf8');
const section = contract.split('### 7.3.')[1].split('### 7.8.')[0];
const [input,created,answer,submitted,view,empty,ended] =
  [...section.matchAll(/```json\s+([\s\S]*?)```/g)].map(m=>JSON.parse(m[1]));
const errors = [...contract.split('### 7.9.')[1].split('### 7.10.')[0]
  .matchAll(/^\| ([A-Z_]+) \| (\d{3}) \| ([^|]+) \|\r?$/gm)];
const root = '/api/sessions', path = root+'/'+view.session_id, turns = path+'/turns', end = path+'/end';
const json = {'content-type':'application/json; charset=UTF-8'};

async function harness(t,service) {
  process.env.FRONTEND_ORIGIN='http://localhost:3000';
  const app = createApp(undefined,{service});
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  return (path,body,headers=json,method='POST')=>new Promise((resolve,reject)=>{
    const req = request({host:'127.0.0.1',port:server.address().port,path,headers,method},res=>{
      let text='';
      res.setEncoding('utf8');
      res.on('data',s=>text+=s);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}));
    });
    req.on('error',reject);
    req.end(body);
  });
}
function check(res,status,dto) {
  assert.equal(res.status,status,res.text);
  assert.equal(res.headers['cache-control'],'no-store');
  assert.match(res.headers['content-type'],/^application\/json/);
  assert.deepEqual(JSON.parse(res.text),dto);
}
function failure(res,code) {
  const [, ,status,message] = errors.find(r=>r[1]===code);
  check(res,Number(status),{error:{code,message}});
}
const real = createSessionService({db:{$transaction:async()=>assert.fail('unexpected DB access')}});

test('HTTP Create Submit Get End pass exact arguments and return §7 DTOs with no-store',async t=>{
  const calls=[];
  const fn = dto=>async (...args)=>{calls.push(args);return dto;};
  const send=await harness(t,{create:fn(created),submit:fn(submitted),get:fn(view),end:fn(ended)});
  check(await send(root,JSON.stringify(input),{...json,'x-demo-role':'STUDENT'}),201,created);
  check(await send(turns,JSON.stringify(answer)),200,submitted);
  check(await send(path,undefined,{},'GET'),200,view);
  for(let i=0;i<2;i++) check(await send(end,'{}'),200,ended);
  for(const args of calls) {
    const user=args.pop();
    assert.equal(user.role,'STUDENT');
    assert.equal(user.id,'00000000-0000-0000-0000-000000000001');
  }
  assert.deepEqual(calls,[[input],[view.session_id,answer],[view.session_id],[view.session_id,empty],[view.session_id,empty]]);
});

test('HTTP real Service validation: UUID, injected identity, condition, missing and unexpected fields',async t=>{
  const send=await harness(t,real);
  for(const field of ['role','user_id','condition','provider'])
    failure(await send(root,JSON.stringify({...input,[field]:'C'})),'UNEXPECTED_FIELD');
  for(const bad of [{},{thesis_id:null},{thesis_id:'bad'}])
    failure(await send(root,JSON.stringify(bad)),'INVALID_THESIS_ID');
  failure(await send(root+'/bad',undefined,{},'GET'),'INVALID_SESSION_ID');
  failure(await send(root+'/bad/turns','{}'),'INVALID_SESSION_ID');
  failure(await send(root+'/bad/end','{}'),'INVALID_SESSION_ID');
  for(const [key,value,code] of [['turn_id',undefined,'INVALID_TURN_ID'],['turn_id','x','INVALID_TURN_ID'],
    ['student_answer',undefined,'INVALID_ANSWER'],['input_mode',undefined,'INVALID_INPUT_MODE'],
    ['input_mode',1,'INVALID_INPUT_MODE'],['other',1,'UNEXPECTED_FIELD']])
    failure(await send(turns,JSON.stringify({...answer,[key]:value})),code);
  failure(await send(end,'{"role":"STUDENT"}'),'UNEXPECTED_FIELD');
  for(const body of [undefined,'']) failure(await send(end,body),'INVALID_REQUEST');
});

test('HTTP syntax, JSON root, UTF-8 and media errors stay scoped to Session',async t=>{
  const send=await harness(t,real);
  for(const uri of [root,turns,end]) {
    for(const body of ['null','[]','1','false','"text"']) failure(await send(uri,body),'INVALID_REQUEST');
    for(const body of ['{','  ','{"x":}',Buffer.from([34,255,34])]) failure(await send(uri,body),'INVALID_JSON');
    for(const type of ['text/plain','application/jsonp','application/json; charset=utf-16'])
      failure(await send(uri,'{',{'content-type':type}),'UNSUPPORTED_CONTENT_TYPE');
    failure(await send(uri,'{}',{}),'UNSUPPORTED_CONTENT_TYPE');
  }
});

test('HTTP SL08–11 exact 128 KiB and escaped Unicode versus 10000 code point boundary',async t=>{
  const send=await harness(t,{submit:async(id,data)=>{
    const {body}=validateSubmitTurn(id,data);
    return {...submitted,answered_turn:{...submitted.answered_turn,...body}};
  }});
  for(const input_mode of ['CHAT','VOICE']) {
    const student_answer=' \n'+'😀'.repeat(9997)+'ế';
    const data={...answer,student_answer,input_mode};
    const encoded=JSON.stringify(data).replaceAll('😀','\\ud83d\\ude00');
    const exact=encoded+' '.repeat(131072-Buffer.byteLength(encoded));
    check(await send(turns,exact),200,{...submitted,answered_turn:{...submitted.answered_turn,...data}});
    failure(await send(turns,exact+' '),'REQUEST_TOO_LARGE');
  }
  for(const student_answer of ['😀'.repeat(10001),'','  ',null,12,{},'x\0','\ud800','\udfff'])
    failure(await send(turns,JSON.stringify({...answer,student_answer})),'INVALID_ANSWER');
});

test('HTTP role and identity checks precede media, syntax and size on all routes',async t=>{
  const send=await harness(t,real);
  for(const role of ['LECTURER','ADMIN']) {
    const h={'x-demo-role':role};
    failure(await send(path,undefined,h,'GET'),'NOT_AUTHORIZED');
    for(const uri of [root,turns,end]){
      failure(await send(uri,'{',h),'NOT_AUTHORIZED');
      failure(await send(uri,'x'.repeat(131073),{...h,...json}),'NOT_AUTHORIZED');
    }
  }
  const saved=process.env.AUTH_DEMO_BYPASS;
  try {
    process.env.AUTH_DEMO_BYPASS='false';
    failure(await send(root,'{',{}),'INVALID_USER');
  } finally { process.env.AUTH_DEMO_BYPASS=saved; }
});

test('HTTP GET always sends fresh body even with matching or wildcard validators',async t=>{
  let reads=0;
  const send=await harness(t,{get:async()=>{reads++;return view;}});
  const get=h=>send(path,undefined,h,'GET');
  const first=await get({});
  assert.ok(first.headers.etag);
  const future='Wed, 01 Jan 2098 00:00:00 GMT';
  for(const h of [{'if-none-match':first.headers.etag},{'if-none-match':'*'},
    {'if-modified-since':future},{'if-none-match':'*','if-modified-since':future}])
    check(await get(h),200,view);
  assert.equal(reads,5);
});

test('HTTP §7.9 all 26 service rejection mappings, no retry and no private details',async t=>{
  let code,calls=0;
  const fail=async()=>{calls++;const e=new SessionError(code);e.message=e.stack='private answer SQL';throw e;};
  const send=await harness(t,{create:fail,submit:fail,get:fail,end:fail});
  assert.equal(errors.length,26);
  for(const row of errors) {
    code=row[1];
    const uri=code.startsWith('DOCUMENT_')?root:code==='SESSION_NOT_FOUND'?path:
      code==='SESSION_FAILED_SYSTEM'?end:turns;
    const res=uri===path?await send(path,undefined,{},'GET'):
      await send(uri,JSON.stringify(uri===root?input:uri===end?empty:answer));
    failure(res,code);
    if(code==='SESSION_COMMIT_UNKNOWN') assert.equal(res.headers['retry-after'],undefined);
  }
  assert.equal(calls,26);
});

test('HTTP CORS preflight and legacy health/me remain available',async t=>{
  const send=await harness(t,real);
  const pre=await send(turns,undefined,{origin:'http://localhost:3000','access-control-request-method':'POST'},'OPTIONS');
  assert.equal(pre.status,204);
  assert.equal(pre.headers['access-control-allow-origin'],'http://localhost:3000');
  assert.equal(pre.headers['access-control-allow-credentials'],'true');
  for(const uri of ['/api/health','/api/me']){
    const result=await send(uri,undefined,{},'GET');
    assert.equal(result.status,200);
    assert.equal(result.headers['cache-control'],undefined);
    const value=JSON.parse(result.text);
    assert.equal(uri==='/api/me'?value.user.role:value.status,uri==='/api/me'?'STUDENT':'ok');
  }
});

test('HTTP real Service with scoped read double hides foreign resources and enforces readiness',async t=>{
  let doc=null;
  const tx={
    user:{findUnique:async()=>({role:'STUDENT',email:'student@demo.edu'})},
    document:{findFirst:async({where})=>doc?.userId===where.userId?doc:null},
    defenseSession:{findFirst:async({where})=>where.userId==='foreign'?view:null},
  };
  const service=createSessionService({db:{$transaction:fn=>fn(tx)}});
  const send=await harness(t,service);
  const create=()=>send(root,JSON.stringify(input));
  failure(await create(),'DOCUMENT_NOT_FOUND');
  doc={userId:'foreign',status:'READY'};
  failure(await create(),'DOCUMENT_NOT_FOUND');
  failure(await send(path,undefined,{},'GET'),'SESSION_NOT_FOUND');
  for(const status of ['PROCESSING','FAILED']){
    doc={userId:'00000000-0000-0000-0000-000000000001',status};
    failure(await create(),'DOCUMENT_NOT_READY');
  }
});

test('HTTP real Service with in-memory rows rejects duplicates and preserves repeated End',async t=>{
  const row={id:view.session_id,thesisId:view.thesis_id,condition:'C',status:'ACTIVE',
    startedAt:new Date(0),endedAt:null,turns:view.turns.map(q=>({
      id:q.turn_id,sessionId:view.session_id,turnIndex:q.turn_index,agentRole:q.agent_role,
      strategy:q.strategy,rawAiQuestion:q.raw_ai_question,studentAnswer:q.student_answer??null,
      inputMode:q.input_mode??'CHAT',evidenceChunks:[],createdAt:new Date(q.created_at),
    })),sharedState:{schema_version:1,provider:{mode:'MOCK',version:'mock-v1'},revision:2,
      state:{session_id:view.session_id,thesis_id:view.thesis_id,condition:'C',
        turn_index:2,current_turn_id:view.current_turn_id}}};
  let updates=0;
  const tx={
    $queryRaw:async()=>[{id:row.id}],
    user:{findUnique:async()=>({role:'STUDENT',email:'student@demo.edu'})},
    defenseSession:{findFirst:async()=>structuredClone(row),update:async({data})=>{
      updates++;
      return Object.assign(row,data);
    }},
  };
  const send=await harness(t,createSessionService({db:{$transaction:fn=>fn(tx)}}));
  failure(await send(turns,JSON.stringify(answer)),'TURN_ALREADY_ANSWERED');
  const first=await send(end,'{}');
  const dto=JSON.parse(first.text);
  assert.equal(dto.status,'COMPLETED');
  check(await send(end,'{}'),200,dto);
  assert.equal(updates,1);
  assert.equal(row.sharedState.revision,3);
  failure(await send(turns,JSON.stringify(answer)),'SESSION_COMPLETED');
  row.status='FAILED_SYSTEM';
  failure(await send(end,'{}'),'SESSION_FAILED_SYSTEM');
});
