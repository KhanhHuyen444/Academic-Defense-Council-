import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {Prisma} from '@prisma/client';
import {prisma as db} from '../dist/lib/prisma.js';
import {createSessionService} from '../dist/services/sessionService.js';
import {createMockProvider} from '../dist/providers/providerResolver.js';
import {SessionError} from '../dist/types/sessionError.js';
import {mapSessionError} from '../dist/mappers/sessionErrorMapper.js';

const actor = () => ({id:randomUUID(),email:randomUUID()+'@example.invalid',role:'STUDENT'});
const owner = actor(), other = actor(), doc = randomUUID();
const scope = {thesisId:doc,userId:owner.id};
const body = {thesis_id:doc};
const make = (options={}) => createSessionService(options);
const svc = make();
const create = (s=svc) => s.create(body,owner);
const answer = (session,text='  Kỹ thuật 😀 e\u0301\n ',input_mode='CHAT') => ({
  turn_id:session.current_turn_id ?? session.current_turn.turn_id, student_answer:text,input_mode,
});
const submit = (s,x,text) => s.submit(x.session_id,answer(x,text),owner);
const end = (s,x) => s.end(x.session_id,{},owner);
const read = x => db.defenseSession.findFirstOrThrow({where:{id:x.session_id,...scope},
  include:{turns:{orderBy:{turnIndex:'asc'}},assessments:true,techLogs:true}});
const count = () => db.defenseSession.count({where:scope});
const rejects = (operation,code) => assert.rejects(operation,e => {
  assert.equal(mapSessionError(e).body.error.code,code);
  return true;
});

async function verify(x,answers=[],status='ACTIVE',revision=answers.length+1+(status==='COMPLETED'?1:0)) {
  const row = await read(x);
  assert.equal(row.condition,'C');
  assert.equal(row.status,status);
  assert.equal(row.endedAt === null,status==='ACTIVE');
  if (row.endedAt) assert.ok(row.endedAt>=row.startedAt);
  assert.equal(row.turns.length,answers.length+1);
  assert.equal(row.assessments.length+row.techLogs.length,0);
  for(const [i,t] of row.turns.entries()) {
    assert.equal(t.turnIndex,i+1);
    assert.equal(t.studentAnswer,answers[i]?.student_answer ?? null);
    assert.equal(t.inputMode,answers[i]?.input_mode ?? 'CHAT');
    assert.deepEqual(t.evidenceChunks,[]);
  }
  assert.deepEqual(row.sharedState,{schema_version:1,provider:{mode:'MOCK',version:'mock-v1'},revision,
    state:{session_id:row.id,thesis_id:doc,condition:'C',turn_index:row.turns.length,
      current_turn_id:status==='ACTIVE'?row.turns.at(-1).id:null}});
  return row;
}

// Interpose only inside the test. Each callback still uses a real interactive transaction.
function instrument({before,after,committed,wrap}={}) {
  return make({reportUnknown:()=>{},db:{$transaction:async (fn,opts) => {
    const write = opts.isolationLevel==='ReadCommitted';
    const result = await db.$transaction(async tx => {
      if(write) await before?.(tx);
      const value = await fn(wrap ? wrap(tx,write) : tx);
      if(write) await after?.(tx);
      return value;
    },{...opts,timeout:15000});
    if(write) committed?.();
    return result;
  }}});
}
function intercept(model,method,handler) {
  return (tx,write) => new Proxy(tx,{get(target,key) {
    if(key!==model) return target[key];
    return new Proxy(target[key],{get(delegate,name) {
      if(name!==method) return delegate[name];
      return args => handler(()=>delegate[name](args),write,tx);
    }});
  }});
}
const pid = async tx => (await tx.$queryRaw`SELECT pg_backend_pid() AS pid`)[0].pid;

// Hold the first writer after its SQL, before COMMIT. Observe the actual blocking backend.
async function race(t,left,right) {
  const held = Promise.withResolvers(), started = Promise.withResolvers(), release = Promise.withResolvers();
  const first = left(instrument({after:async tx => {held.resolve(await pid(tx));await release.promise;}}));
  const blocker = await Promise.race([held.promise,first.then(()=>assert.fail('first writer did not pause'))]);
  const second = right(instrument({before:async tx => started.resolve(await pid(tx))}));
  const results = Promise.allSettled([first,second]);
  try {
    const waiter = await Promise.race([started.promise,second.then(()=>assert.fail('no second writer'))]);
    assert.notEqual(blocker,waiter);
    const deadline = Date.now()+5000;
    while(true) {
      const [row] = await db.$queryRaw`SELECT ${blocker}::int = ANY(pg_blocking_pids(${waiter}::int)) AS waiting`;
      if(row.waiting) break;
      assert.ok(Date.now()<deadline,'no row lock overlap');
      await sleep(10);
    }
    t.diagnostic('Observed PostgreSQL lock wait '+waiter+' blocked by '+blocker);
  } finally {
    release.resolve();
    await results;
  }
  const [one,two] = await results;
  assert.equal(one.status,'fulfilled');
  return two;
}

test('Session local PostgreSQL persistence and concurrency',{skip:!process.env.TEST_PG_CLUSTER,timeout:120000},async t=>{
  t.after(()=>db.$disconnect());
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(url.protocol==='postgresql:' && ['localhost','127.0.0.1'].includes(url.hostname) &&
    url.port==='5432' && url.pathname==='/defense_council' && url.search==='?schema=public' &&
    process.env.AUTH_DEMO_BYPASS==='true' && process.env.NODE_ENV!=='production');
  const [check] = await db.$queryRaw`SELECT system_identifier::text AS cluster,
    current_database() AS name,current_schema() AS schema FROM pg_control_system()`;
  assert.ok(check.cluster===process.env.TEST_PG_CLUSTER && check.name==='defense_council' && check.schema==='public');
  const actors = [owner,other];
  const ids = actors.map(u=>u.id);
  assert.equal(await db.user.count({where:{id:{in:ids}}}),0);
  assert.equal(await db.document.count({where:{id:doc}}),0);
  await db.$transaction(async tx=>{
    for(const u of actors) await tx.user.create({data:{...u,fullName:'Session technical fixture',passwordHash:randomUUID()}});
    await tx.document.create({data:{id:doc,userId:owner.id,title:'Technical fixture',fileName:'fixture.pdf',filePath:doc+'.pdf'}});
  });
  try {
    await t.test('SC Create status gates, independent sessions and opening envelope',async()=>{
      for(const status of ['PROCESSING','FAILED','READY','UPLOADED']) {
        await db.document.update({where:{id:doc},data:{status}});
        if(['FAILED','PROCESSING'].includes(status)) await rejects(create(),'DOCUMENT_NOT_READY');
        else {
          const x = await create();
          const row = await verify(x);
          assert.equal(row.turns[0].id,x.current_turn.turn_id);
          assert.equal(row.turns[0].strategy,'OPENING');
        }
        assert.equal((await db.document.findUnique({where:{id:doc}})).status,status);
      }
      assert.equal(await count(),2);
    });
    await t.test('SC SG ownership and DB identity isolation for all operations',async()=>{
      const x = await create();
      await rejects(svc.create({thesis_id:randomUUID()},owner),'DOCUMENT_NOT_FOUND');
      await rejects(svc.create(body,other),'DOCUMENT_NOT_FOUND');
      await rejects(svc.create(body,actor()),'INVALID_USER');
      await rejects(svc.create(body,{...owner,email:other.email}),'INVALID_USER');
      await rejects(svc.get(x.session_id,other),'SESSION_NOT_FOUND');
      await rejects(svc.submit(x.session_id,answer(x),other),'SESSION_NOT_FOUND');
      await rejects(svc.end(x.session_id,{},other),'SESSION_NOT_FOUND');
      await rejects(svc.get(randomUUID(),owner),'SESSION_NOT_FOUND');
      await verify(x);
    });
    await t.test('ST SG Unicode CHAT and VOICE persist, duplicate and foreign turn rejected',async()=>{
      const x = await create(), y = await create();
      const first = answer(x);
      await rejects(svc.submit(x.session_id,answer(y),owner),'TURN_NOT_FOUND');
      const response = await svc.submit(x.session_id,first,owner);
      await rejects(submit(svc,x),'TURN_ALREADY_ANSWERED');
      const view = await svc.get(x.session_id,owner);
      assert.deepEqual(view.turns,[response.answered_turn,response.next_turn]);
      const second = answer(view,'VOICE fixture','VOICE');
      await svc.submit(x.session_id,second,owner);
      const row = await verify(x,[first,second]);
      const get = await svc.get(x.session_id,owner);
      assert.deepEqual(get.turns.map(t=>t.turn_index),[1,2,3]);
      assert.equal(get.current_turn_id,row.turns[2].id);
      assert.ok(!('sharedState' in get || 'input_mode' in get.turns[2]));
      assert.deepEqual(await read(x),row);
      await verify(y);
    });
    await t.test('SE manual end preserves unanswered transcript, timestamp and revision',async()=>{
      const x = await create(), initial = await verify(x);
      const s = make({resolve:()=>assert.fail('unexpected provider')});
      const result = await end(s,x);
      const row = await verify(x,[],'COMPLETED');
      assert.deepEqual(row.turns,initial.turns);
      assert.deepEqual(await end(s,x),result);
      await rejects(submit(svc,x),'SESSION_COMPLETED');
      assert.deepEqual(await read(x),row);
    });
    await t.test('FS FAILED_SYSTEM remains readable and terminal',async()=>{
      const x = await create();
      const {sharedState} = await read(x);
      sharedState.state.current_turn_id=null;
      await db.defenseSession.update({where:{id:x.session_id},data:{status:'FAILED_SYSTEM',endedAt:new Date(),sharedState}});
      assert.equal((await svc.get(x.session_id,owner)).current_turn_id,null);
      await rejects(submit(svc,x),'SESSION_FAILED_SYSTEM');
      await rejects(end(svc,x),'SESSION_FAILED_SYSTEM');
      await verify(x,[],'FAILED_SYSTEM',1);
    });
    await t.test('SR legacy and unknown version permit Get and End, never Submit or repairs',async()=>{
      for(const value of [Prisma.DbNull,{schema_version:2,provider:{mode:'MOCK',version:'mock-v2'}}]) {
        const x = await create();
        await db.defenseSession.update({where:{id:x.session_id},data:{sharedState:value}});
        const row = await read(x);
        await rejects(submit(svc,x),'INTERNAL_ERROR');
        assert.equal((await svc.get(x.session_id,owner)).status,'ACTIVE');
        await end(svc,x);
        const saved = await read(x);
        assert.equal(saved.status,'COMPLETED');
        assert.deepEqual(saved.sharedState,row.sharedState);
        assert.deepEqual(saved.turns,row.turns);
      }
    });
    await t.test('SG malformed state or transcript is not silently repaired',async()=>{
      const x = await create();
      const {sharedState} = await read(x);
      await db.defenseSession.update({where:{id:x.session_id},data:{sharedState:{...sharedState,revision:0}}});
      await rejects(submit(svc,x),'INTERNAL_ERROR');
      await db.defenseSession.update({where:{id:x.session_id},data:{sharedState}});
      await db.defenseTurn.update({where:{id:x.current_turn.turn_id},data:{turnIndex:3}});
      const before = await read(x);
      await rejects(svc.get(x.session_id,owner),'INTERNAL_ERROR');
      await rejects(end(svc,x),'INTERNAL_ERROR');
      assert.deepEqual(await read(x),before);
    });
    await t.test('SP provider failure occurs before any write transaction',async()=>{
      const x = await create(), before = await count();
      for (const code of ['QUESTION_PROVIDER_ERROR','QUESTION_PROVIDER_TIMEOUT','QUESTION_PROVIDER_UNAVAILABLE']) {
        let writes=0;
        const fail = async()=>{if(code==='QUESTION_PROVIDER_ERROR') return null; throw new SessionError(code);};
        const factory = ()=>({...createMockProvider(),opening:fail,next:fail});
        const s = make({openingProvider:factory,resolve:factory,db:{$transaction:(fn,opts)=>{
          if(opts.isolationLevel==='ReadCommitted') writes++;
          return db.$transaction(fn,opts);
        }}});
        await rejects(create(s),code);
        await rejects(submit(s,x),code);
        assert.equal(writes,0);
      }
      assert.equal(await count(),before);
      await verify(x);
    });
    await t.test('SP constraint violation during opening or next insert rolls back all writes',async()=>{
      const x = await create(), before = await count();
      const fault = instrument({wrap:intercept('defenseTurn','create',async (run,write,tx)=>{
        const row = await run();
        return tx.defenseTurn.create({data:{...row,id:randomUUID()}});
      })});
      await rejects(create(fault),'INTERNAL_ERROR');
      await rejects(submit(fault,x),'INTERNAL_ERROR');
      assert.equal(await count(),before);
      await verify(x);
    });
    await t.test('SP rollback after answer, before state, after state and after End',async()=>{
      const x = await create(), before = await verify(x);
      const fail = ()=>{throw new Error('injected rollback');};
      for(const fault of [
        instrument({wrap:intercept('defenseTurn','updateMany',async run=>{await run();fail();})}),
        instrument({wrap:intercept('defenseSession','update',fail)}),
        instrument({wrap:intercept('defenseSession','update',async run=>{await run();fail();})}),
      ]) {
        await rejects(submit(fault,x),'INTERNAL_ERROR');
        assert.deepEqual(await read(x),before);
      }
      const endFault = instrument({wrap:intercept('defenseSession','update',async run=>{await run();fail();})});
      await rejects(end(endFault,x),'INTERNAL_ERROR');
      assert.deepEqual(await read(x),before);
    });
    await t.test('ST conditional update count must equal one',async()=>{
      const x = await create();
      for(const count of [0,2]){
        const s = instrument({wrap:intercept('defenseTurn','updateMany',async()=>({count}))});
        await rejects(submit(s,x),'TURN_CONFLICT');
        await verify(x);
      }
    });
    await t.test('CC04 revision and snapshot mutations during provider invalidate stale submit',async()=>{
      for(const revisionOnly of [true,false]) {
        const x = await create(), row = await read(x);
        const s = make({resolve:()=>({next:async context=>{
          if(revisionOnly) await db.defenseSession.update({where:{id:row.id},data:{sharedState:{...row.sharedState,revision:2}}});
          else await db.defenseTurn.update({where:{id:context.current_turn_id},data:{rawAiQuestion:'[DEMO] changed'}});
          return createMockProvider().next(context);
        }})});
        await rejects(submit(s,x),'TURN_CONFLICT');
        await verify(x,[],'ACTIVE',revisionOnly?2:1);
      }
    });
    await t.test('CC07 user role and document ownership rechecked after provider',async()=>{
      const x = await create();
      const change = fn=>make({resolve:()=>({next:async context=>{
        await fn();
        return createMockProvider().next(context);
      }})});
      const role = role=>db.user.update({where:{id:owner.id},data:{role}});
      const transfer = userId=>db.document.update({where:{id:doc},data:{userId}});
      try {
        await rejects(submit(change(()=>role('LECTURER')),x),'INVALID_USER');
      } finally { await role('STUDENT'); }
      try {
        await rejects(submit(change(()=>transfer(other.id)),x),'SESSION_NOT_FOUND');
        await rejects(svc.get(x.session_id,owner),'SESSION_NOT_FOUND');
        await rejects(end(svc,x),'SESSION_NOT_FOUND');
      } finally { await transfer(owner.id); }
      await verify(x);
    });
    await t.test('CC01 concurrent Submit commits one answer and one next Turn',async t=>{
      const x = await create(), before = await count();
      const second = await race(t,s=>submit(s,x,'winner'),s=>submit(s,x,'other'));
      assert.equal(second.reason.code,'TURN_ALREADY_ANSWERED');
      await verify(x,[answer(x,'winner')]);
      assert.equal(await count(),before);
    });
    await t.test('CC02 End holds lock before Submit',async t=>{
      const x = await create();
      const second = await race(t,s=>end(s,x),s=>submit(s,x));
      assert.equal(second.reason.code,'SESSION_COMPLETED');
      await verify(x,[],'COMPLETED');
    });
    await t.test('CC03 Submit holds lock before End',async t=>{
      const x = await create();
      const second = await race(t,s=>submit(s,x),s=>end(s,x));
      assert.equal(second.value.status,'COMPLETED');
      await verify(x,[answer(x)],'COMPLETED');
    });
    await t.test('CC06 concurrent End preserves exact timestamp and single revision change',async t=>{
      const x = await create();
      const second = await race(t,s=>end(s,x),s=>end(s,x));
      const row = await verify(x,[],'COMPLETED');
      assert.equal(second.value.ended_at,row.endedAt.toISOString());
    });
    await t.test('Different sessions on one document can write while first transaction is held',async()=>{
      const x = await create(), y = await create();
      const s = instrument({after:async()=>{
        await submit(svc,y,'Y');
        await verify(y,[answer(y,'Y')]);
        await verify(x);
      }});
      await submit(s,x,'X');
      await verify(x,[answer(x,'X')]);
    });
    await t.test('CC05 GET never exposes uncommitted Submit or End',async()=>{
      for(const op of [submit,end]) {
        const x = await create(), before = await svc.get(x.session_id,owner);
        const writer = instrument({after:async()=>{
          assert.deepEqual(await svc.get(x.session_id,owner),before);
        }});
        await op(writer,x);
        if(op===end) await verify(x,[],'COMPLETED');
        else await verify(x,[answer(x)]);
      }
    });
    await t.test('CC05 GET uses one snapshot even if another connection commits before transcript load',async()=>{
      for(const op of [submit,end]){
        const x = await create(), before = await svc.get(x.session_id,owner);
        let crossed=false;
        const s = instrument({wrap:intercept('user','findUnique',async(run,write,tx)=>{
          const result = await run();
          const [iso] = await tx.$queryRaw`SHOW transaction_isolation`;
          assert.equal(iso.transaction_isolation,'repeatable read');
          await op(svc,x);
          crossed=true;
          return result;
        })});
        assert.deepEqual(await s.get(x.session_id,owner),before);
        assert.ok(crossed);
        if(op===end) await verify(x,[],'COMPLETED');
        else await verify(x,[answer(x)]);
      }
    });
    await t.test('SP05–06 post-commit acknowledgement loss injected once for each operation',async()=>{
      let calls=0;
      const fault = instrument({committed:()=>{calls++;throw new Error('simulated acknowledgement loss');}});
      const before = await count();
      const ids = new Set((await db.defenseSession.findMany({where:scope,select:{id:true}})).map(r=>r.id));
      await rejects(create(fault),'SESSION_COMMIT_UNKNOWN');
      assert.equal(await count(),before+1);
      const row = await db.defenseSession.findFirstOrThrow({where:{...scope,id:{notIn:[...ids]}}});
      const x = await svc.get(row.id,owner);
      await verify(x);
      await rejects(submit(fault,x),'SESSION_COMMIT_UNKNOWN');
      await verify(x,[answer(x)]);
      assert.equal((await svc.get(row.id,owner)).turns[0].student_answer,answer(x).student_answer);
      await rejects(end(fault,x),'SESSION_COMMIT_UNKNOWN');
      assert.equal((await svc.get(row.id,owner)).status,'COMPLETED');
      await verify(x,[answer(x)],'COMPLETED');
      assert.equal(calls,3);
    });
  } finally {
    const sessions = await db.defenseSession.findMany({where:scope,select:{id:true}});
    const sessionIds = sessions.map(r=>r.id);
    await db.$transaction(async tx=>{
      const deleted = await tx.defenseSession.deleteMany({where:{...scope,id:{in:sessionIds}}});
      assert.equal(deleted.count,sessionIds.length);
      assert.equal(await tx.defenseTurn.count({where:{sessionId:{in:sessionIds}}}),0);
      assert.equal((await tx.document.deleteMany({where:{id:doc,userId:{in:ids}}})).count,1);
      for(const u of actors) assert.equal((await tx.user.deleteMany({where:{id:u.id,email:u.email}})).count,1);
    });
    assert.equal(await count(),0);
    assert.equal(await db.document.count({where:{id:doc}}),0);
    assert.equal(await db.user.count({where:{id:{in:ids}}}),0);
    t.diagnostic('Session cleanup verified: '+sessionIds.length+' fixture Sessions, no residual Turns, Document or users');
  }
});
