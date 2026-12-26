import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep, setImmediate as tick } from 'node:timers/promises';
import { createApp } from '../dist/app.js';
import { prisma as db } from '../dist/lib/prisma.js';
import { createSessionService } from '../dist/services/sessionService.js';
import { resolveQuestionProvider } from '../dist/providers/providerResolver.js';
import { SessionError } from '../dist/types/sessionError.js';
import { isValidUuid } from '../dist/utils/validation.js';
import { blankPdf } from './blankPdf.mjs';

const owner='00000000-0000-0000-0000-000000000001';
const contract=await readFile(new URL('../../docs/API_CONTRACT.md',import.meta.url),'utf8');
const errors=[...contract.split('### 7.9.')[1].split('### 7.10.')[0]
  .matchAll(/^\| ([A-Z_]+) \| (\d{3}) \| ([^|]+) \|\r?$/gm)];

async function guard() {
  const url=new URL(process.env.DATABASE_URL);
  assert.ok(url.protocol==='postgresql:' && ['localhost','127.0.0.1'].includes(url.hostname) &&
    url.port==='5432' && url.pathname==='/defense_council' && url.search==='?schema=public' &&
    process.env.AUTH_DEMO_BYPASS==='true' && process.env.NODE_ENV!=='production');
  const [result]=await db.$queryRaw`SELECT system_identifier::text AS cluster,
    current_database() AS name,current_schema() AS schema FROM pg_control_system()`;
  assert.ok(result.cluster===process.env.TEST_PG_CLUSTER && result.name==='defense_council' && result.schema==='public');
  assert.equal(await db.user.count({where:{id:owner,email:'student@demo.edu',role:'STUDENT'}}),1);
}

async function check(res,status=200) {
  const data=await res.json();
  assert.equal(res.headers.get('cache-control'),'no-store');
  if(typeof status==='string'){
    const [,code,http,message]=errors.find(r=>r[1]===status);
    assert.equal(res.status,Number(http));
    assert.deepEqual(data,{error:{code,message}});
    if(code==='SESSION_COMMIT_UNKNOWN') assert.equal(res.headers.get('retry-after'),null);
  } else assert.equal(res.status,status,JSON.stringify(data));
  return data;
}
function summary(row) {
  return {session_id:row.id,thesis_id:row.thesisId,condition:'C',status:row.status,
    started_at:row.startedAt.toISOString(),ended_at:row.endedAt?.toISOString()??null};
}
function turn(row) {
  return {turn_id:row.id,turn_index:row.turnIndex,agent_role:row.agentRole,strategy:row.strategy,
    raw_ai_question:row.rawAiQuestion,evidence_chunks:[],created_at:row.createdAt.toISOString(),
    ...(row.studentAnswer===null?{}:{student_answer:row.studentAnswer,input_mode:row.inputMode})};
}

test('Session HTTP + PostgreSQL E2E',{skip:!process.env.TEST_PG_CLUSTER,timeout:120000},async t=>{
  t.after(()=>db.$disconnect());
  await guard();
  const run=randomUUID(),title='Session E2E '+run,fileName=run+'.pdf';
  const other={id:randomUUID(),email:run+'@example.invalid',role:'STUDENT'};
  const marker={title,fileName,userId:{in:[owner,other.id]}};
  assert.equal(await db.document.count({where:marker}),0);
  assert.equal(await db.user.count({where:{id:other.id}}),0);
  const root=await mkdtemp(join(await realpath(tmpdir()),'adc-session-http-'));
  let child,server,base,doc;
  const pids=new Set();
  async function stop(){
    if(child){
      const running=child;
      child=undefined;
      if(running.connected) running.disconnect();
      if(running.exitCode===null && !running.signalCode) await once(running,'exit');
      assert.equal(running.exitCode,0);
    }
    if(server){
      const closed=once(server,'close');
      server.close();
      server.closeAllConnections();
      await closed;
      server=undefined;
    }
  }
  async function restart(){
    await stop();
    child=fork(new URL('./sessionApiWorker.mjs',import.meta.url),[root],{execArgv:[]});
    const [port]=await new Promise((resolve,reject)=>{
      child.once('message',value=>resolve([value]));
      child.once('error',reject);
      child.once('exit',()=>reject(new Error('worker exited before listen')));
    });
    pids.add(child.pid);
    base='http://127.0.0.1:'+port+'/api';
  }
  async function local(service,observe){
    await stop();
    const app=createApp(undefined,{service});
    server=createServer((req,res)=>{observe?.(req,res);app(req,res);});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    base='http://127.0.0.1:'+server.address().port+'/api';
  }
  const get=(id,headers={})=>fetch(base+'/sessions/'+id,{headers});
  const post=(path,data,role='STUDENT')=>fetch(base+'/sessions'+path,{method:'POST',
    headers:{'Content-Type':'application/json','x-demo-role':role},body:JSON.stringify(data)});
  const create=()=>post('',{thesis_id:doc});
  const start=async()=>check(await create(),201);
  const submit=(x,data)=>post('/'+x.session_id+'/turns',data);
  const end=x=>post('/'+x.session_id+'/end',{});
  const answer=(x,text='fixture',mode='CHAT')=>({turn_id:x.current_turn_id??x.current_turn.turn_id,
    student_answer:text,input_mode:mode});
  const count=()=>db.defenseSession.count({where:{thesisId:doc,userId:owner}});
  const read=id=>db.defenseSession.findFirstOrThrow({where:{id,thesisId:doc,userId:owner},
    include:{turns:{orderBy:{turnIndex:'asc'}},assessments:true,techLogs:true}});
  async function verify(x,answers=[],completed=false){
    const row=await read(x.session_id);
    assert.ok(isValidUuid(row.id));
    assert.equal(row.condition,'C');
    assert.equal(row.status,completed?'COMPLETED':'ACTIVE');
    assert.equal(row.endedAt===null,!completed);
    if(completed) assert.ok(row.endedAt>=row.startedAt);
    assert.equal(row.turns.length,answers.length+1);
    assert.equal(row.assessments.length+row.techLogs.length,0);
    for(const [i,q] of row.turns.entries()){
      assert.ok(isValidUuid(q.id));
      assert.equal(q.turnIndex,i+1);
      assert.equal(q.strategy,i===0?'OPENING':['CLARIFY','PROBE','MOVE_ON'][(i-1)%3]);
      assert.equal(q.agentRole,'RESEARCH_AGENT');
      assert.match(q.rawAiQuestion,/^\[DEMO\] .+/);
      assert.deepEqual(q.evidenceChunks,[]);
      if(answers[i]) assert.equal(q.id,answers[i].turn_id);
      assert.equal(q.studentAnswer,answers[i]?.student_answer??null);
      assert.equal(q.inputMode,answers[i]?.input_mode??'CHAT');
    }
    const current=completed?null:row.turns.at(-1).id;
    assert.deepEqual(row.sharedState,{schema_version:1,provider:{mode:'MOCK',version:'mock-v1'},
      revision:row.turns.length+Number(completed),state:{session_id:row.id,thesis_id:doc,condition:'C',
        turn_index:row.turns.length,current_turn_id:current}});
    const res=await get(row.id);
    const view=await check(res);
    assert.deepEqual(view,{...summary(row),current_turn_id:current,turns:row.turns.map(turn)});
    return {row,view,etag:res.headers.get('etag')};
  }

  async function cleanup(){
    await guard();
    const docs=await db.document.findMany({where:marker});
    const ids=[];
    await db.$transaction(async tx=>{
      for(const d of docs){
        const scope={thesisId:d.id,userId:d.userId};
        const sessions=await tx.defenseSession.findMany({where:scope,select:{id:true}});
        for(const {id} of sessions){
          ids.push(id);
          await tx.defenseSession.delete({where:{...scope,id}});
        }
        await tx.document.delete({where:{id:d.id,userId:d.userId,title,fileName}});
      }
      if(await tx.user.findFirst({where:other,select:{id:true}})) await tx.user.delete({where:other});
    });
    assert.equal(await db.defenseSession.count({where:{id:{in:ids}}}),0);
    for(const model of [db.defenseTurn,db.assessment,db.technicalLog])
      assert.equal(await model.count({where:{sessionId:{in:ids}}}),0);
    assert.equal(await db.document.count({where:marker}),0);
    assert.equal(await db.user.count({where:{id:other.id}}),0);
    t.diagnostic('HTTP session cleanup verified: '+ids.length+' sessions, '+docs.length+' documents');
  }
  try {
    await restart();
    const pdf=Buffer.from(blankPdf()), form=new FormData();
    form.append('title',title);
    form.append('file',new Blob([pdf],{type:'application/pdf'}),fileName);
    const upload=await check(await fetch(base+'/documents/upload',{method:'POST',body:form}),201);
    doc=upload.thesis_id;
    assert.ok(isValidUuid(doc));
    assert.deepEqual(upload,{thesis_id:doc,status:'UPLOADED'});
    const document=await db.document.findUniqueOrThrow({where:{id:doc,userId:owner,title,fileName}});
    assert.equal(document.filePath,'documents/'+doc+'.pdf');
    assert.equal(document.domainContext,null);
    assert.equal(document.totalPages,null);
    assert.deepEqual(await readFile(join(root,document.filePath)),pdf);
    assert.deepEqual(await check(await fetch(base+'/documents/'+doc+'/status')),
      {...upload,total_pages:null,domain_context:null});

    await t.test('Upload to ACTIVE recovery to repeated End and COMPLETED recovery across Node processes',async t=>{
      const x=await start();
      let current=await verify(x);
      assert.deepEqual(x,{...summary(current.row),current_turn:turn(current.row.turns[0])});
      const answers=[];
      for(const mode of ['CHAT','VOICE','CHAT']){
        const data=answer(current.view,'  Kỹ thuật 😀 e\u0301\n '+mode+' ',mode);
        answers.push(data);
        const result=await check(await submit(x,data));
        current=await verify(x,answers);
        assert.deepEqual(result,{session_id:x.session_id,status:'ACTIVE',
          answered_turn:current.view.turns.at(-2),next_turn:current.view.turns.at(-1)});
        if(answers.length===2){
          await restart();
          assert.deepEqual(await verify(x,answers),current);
          assert.equal(await count(),1);
        }
      }
      assert.ok(current.etag);
      for(const tag of [current.etag,'*']){
        const response=await get(x.session_id,{'if-none-match':tag});
        assert.deepEqual(await check(response),current.view);
      }
      const ended=await check(await end(x));
      const final=await verify(x,answers,true);
      assert.deepEqual(ended,summary(final.row));
      assert.deepEqual(final.row.turns,current.row.turns);
      assert.deepEqual(await check(await end(x)),ended);
      await check(await submit(x,answer(current.view)),'SESSION_COMPLETED');
      await restart();
      assert.equal(pids.size,3);
      assert.deepEqual(await verify(x,answers,true),final);
      assert.equal(await count(),1);
      t.diagnostic('Recovered ACTIVE and COMPLETED in three Node processes: '+[...pids].join(', '));
    });

    await t.test('Real auth, owner isolation and turn scope',async()=>{
      await db.user.create({data:{...other,fullName:'Technical fixture',passwordHash:randomUUID()}});
      const id=randomUUID();
      await db.document.create({data:{id,userId:other.id,title,fileName,filePath:id+'.pdf'}});
      const foreign=await createSessionService().create({thesis_id:id},other);
      const x=await start(),missing=randomUUID();
      for(const role of ['LECTURER','ADMIN']) await check(await post('',{thesis_id:doc},role),'NOT_AUTHORIZED');
      for(const extra of [{user_id:other.id},{condition:'A'}])
        await check(await post('',{thesis_id:doc,...extra}),'UNEXPECTED_FIELD');
      for(const thesis_id of [id,missing]) await check(await post('',{thesis_id}),'DOCUMENT_NOT_FOUND');
      for(const session_id of [foreign.session_id,missing]){
        await check(await get(session_id),'SESSION_NOT_FOUND');
        await check(await submit({session_id},answer(x)),'SESSION_NOT_FOUND');
        await check(await end({session_id}),'SESSION_NOT_FOUND');
      }
      await check(await get('invalid'),'INVALID_SESSION_ID');
      await check(await submit(x,answer(foreign)),'TURN_NOT_FOUND');
      await verify(x);
      await local();
      const saved=process.env.AUTH_DEMO_BYPASS;
      try {
        process.env.AUTH_DEMO_BYPASS='false';
        await check(await get(x.session_id),'INVALID_USER');
      } finally { process.env.AUTH_DEMO_BYPASS=saved; }
    });

    // Instrument real transaction boundaries only. The service still executes its own SQL.
    function instrument({before,after,committed,wrap,resolve,openingProvider}={}){
      return createSessionService({resolve,openingProvider,reportUnknown:()=>{},db:{
        $transaction:async(fn,options)=>{
          if(options.isolationLevel!=='ReadCommitted') return db.$transaction(fn,options);
          const value=await db.$transaction(async tx=>{
            await before?.(tx);
            const result=await fn(wrap?wrap(tx):tx);
            await after?.(tx);
            return result;
          },{...options,timeout:15000});
          await committed?.();
          return value;
        },
      }});
    }
    const pid=async tx=>(await tx.$queryRaw`SELECT pg_backend_pid() AS pid`)[0].pid;
    for(const [left,right,expected] of [
      ['submit','submit','TURN_ALREADY_ANSWERED'],['submit','end',200],
      ['end','submit','SESSION_COMPLETED'],['end','end',200],
    ]) await t.test('HTTP lock '+left+' before '+right,async t=>{
      const held=Promise.withResolvers(), waiting=Promise.withResolvers(), release=Promise.withResolvers();
      await local();
      const x=await start(), initial=await verify(x), before=await count();
      let writers=0;
      await local(instrument({
        before:async tx=>{if(++writers===2) waiting.resolve(await pid(tx));},
        after:async tx=>{if(writers===1){held.resolve(await pid(tx));await release.promise;}},
      }));

      const winner=answer(x,'first');
      const first=left==='end'?end(x):submit(x,winner);
      let second;
      try {
        const blocker=await Promise.race([held.promise,first.then(()=>assert.fail('first request missed barrier'))]);
        assert.deepEqual((await verify(x)).view,initial.view);
        second=right==='end'?end(x):submit(x,answer(x,'second','VOICE'));
        const waiter=await Promise.race([waiting.promise,second.then(()=>assert.fail('second request missed barrier'))]);
        assert.notEqual(blocker,waiter);
        const deadline=Date.now()+5000;
        while(true){
          const [row]=await db.$queryRaw`SELECT ${blocker}::int = ANY(pg_blocking_pids(${waiter}::int)) AS waiting`;
          if(row.waiting) break;
          assert.ok(Date.now()<deadline,'no observed lock contention');
          await sleep(10);
        }
        t.diagnostic('HTTP PostgreSQL lock wait '+waiter+' blocked by '+blocker);
      } finally {
        release.resolve();
        await Promise.allSettled([first,second]);
      }
      const a=await check(await first),b=await check(await second,expected);
      const result=await verify(x,left==='submit'?[winner]:[],left==='end'||right==='end');
      if(left===right && left==='end') assert.deepEqual(a,b);
      if(left==='end') assert.deepEqual(result.row.turns,initial.row.turns);
      assert.equal(writers,2);
      assert.equal(await count(),before);
    });

    await t.test('Provider unavailable before persistence, insert and update faults rollback real writes',async()=>{
      await local();
      const x=await start(), initial=await verify(x), before=await count();
      let calls=0,writes=0;
      const fail=async()=>{calls++;throw new SessionError('QUESTION_PROVIDER_UNAVAILABLE');};
      const fault=()=>({opening:fail,next:fail});
      await local(instrument({openingProvider:fault,resolve:fault,before:()=>writes++}));
      await check(await create(),'QUESTION_PROVIDER_UNAVAILABLE');
      await check(await submit(x,answer(x)),'QUESTION_PROVIDER_UNAVAILABLE');
      assert.equal(calls,2);
      assert.equal(writes,0);
      for(const op of ['opening','next','state']){
        let injected=0;
        const model=op==='state'?'defenseSession':'defenseTurn';
        const method=op==='state'?'update':'create';
        await local(instrument({wrap:tx=>new Proxy(tx,{get(target,key){
          if(key!==model) return target[key];
          return new Proxy(target[key],{get(delegate,name){
            if(name!==method) return delegate[name];
            return args=>{
              injected++;
              // Real FK failure for insert, missing target for update.
              return method==='create'
                ? delegate.create({...args,data:{...args.data,sessionId:randomUUID()}})
                : delegate.update({...args,where:{id:randomUUID()}});
            };
          }});
        }})}));
        await check(await (op==='opening'?create():submit(x,answer(x))),'INTERNAL_ERROR');
        assert.equal(injected,1);
        assert.equal(await count(),before);
        assert.deepEqual(await verify(x),initial);
      }
    });

    await t.test('Inject acknowledgement loss after actual CREATE, SUBMIT and END commits',async()=>{
      const before=await count();
      const scope={userId:owner,thesisId:doc};
      const ids=(await db.defenseSession.findMany({where:scope,select:{id:true}})).map(r=>r.id);
      let commits=0;
      await local(instrument({committed:()=>{commits++;throw new Error('fixture acknowledgement loss');}}));
      await check(await create(),'SESSION_COMMIT_UNKNOWN');
      assert.equal(await count(),before+1);
      const row=await db.defenseSession.findFirstOrThrow({where:{...scope,id:{notIn:ids}}});
      const {view}=await verify({session_id:row.id});
      const data=answer(view);
      await check(await submit(view,data),'SESSION_COMMIT_UNKNOWN');
      await verify(view,[data]);
      await check(await end(view),'SESSION_COMMIT_UNKNOWN');
      await verify(view,[data],true);
      assert.equal(commits,3);
      assert.equal(await count(),before+1);
    });

    for(const phase of ['partial','provider','transaction','committed']){
      await t.test('HTTP disconnect at '+phase,{timeout:15000},async()=>{
        await local();
        const x=await start(), data=answer(x), before=await count();
        const reached=Promise.withResolvers(),release=Promise.withResolvers(),closed=Promise.withResolvers();
        const finished=Promise.withResolvers();
        const stats={provider:0,write:0,commit:0,sends:0};
        const pause=async label=>{
          if(label===phase){reached.resolve();await release.promise;}
        };
        const service=instrument({
          resolve:raw=>{
            const provider=resolveQuestionProvider(raw);
            return {provenance:provider.provenance,next:async context=>{
              stats.provider++;
              await pause('provider');
              return provider.next(context);
            }};
          },
          before:()=>stats.write++,
          after:()=>pause('transaction'),
          committed:async()=>{stats.commit++;await pause('committed');finished.resolve();},
        });
        await local(service,(req,res)=>{
          if(req.method!=='POST') return;
          res.once('close',()=>closed.resolve());
          if(phase==='partial') req.once('data',()=>reached.resolve());
          const send=res.end;
          res.end=function(...args){stats.sends++;return send.apply(this,args);};
        });
        const bytes=Buffer.from(JSON.stringify(data));
        const client=request(base+'/sessions/'+x.session_id+'/turns',{method:'POST',
          headers:{'content-type':'application/json','content-length':bytes.length}});
        client.on('error',()=>{});
        try {
          if(phase==='partial') client.write(bytes.subarray(0,5));
          else client.end(bytes);
          await reached.promise;
          await verify(x,phase==='committed'?[data]:[]);
          client.destroy();
          await closed.promise;
        } finally {
          client.destroy();
          release.resolve();
        }
        if(phase!=='partial') await finished.promise;
        await tick();
        const n=phase==='partial'?0:1;
        await verify(x,n?[data]:[]);
        assert.equal(await count(),before);
        assert.deepEqual(stats,{provider:n,write:n,commit:n,sends:0});
      });
    }
    assert.deepEqual(await db.document.findUniqueOrThrow({where:{id:doc}}),document);
    assert.deepEqual(await readdir(join(root,'tmp')),[]);
    assert.deepEqual(await readdir(join(root,'documents')),[doc+'.pdf']);
    assert.deepEqual(await readFile(join(root,document.filePath)),pdf);
  } finally {
    try { await stop(); }
    finally {
      try { await cleanup(); }
      finally {
        await rm(root,{recursive:true,force:true});
        await assert.rejects(stat(root),{code:'ENOENT'});
      }
    }
  }
});
