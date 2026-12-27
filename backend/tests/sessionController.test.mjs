import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { createApp } from '../dist/app.js';
import { createSessionController } from '../dist/controllers/sessionController.js';
import { sessionErrorMiddleware } from '../dist/middleware/sessionErrorMiddleware.js';
import { createSessionService } from '../dist/services/sessionService.js';
import { createMockProvider } from '../dist/providers/providerResolver.js';
import { SessionError } from '../dist/types/sessionError.js';

test('Controller avoids duplicate responses and error middleware respects closed connections',async()=>{
  const calls=[];
  const handler=createSessionController({get:async()=>assert.fail('called after close')}).getSession;
  for(const field of ['headersSent','writableEnded','destroyed','aborted']) {
    const req={aborted:field==='aborted'};
    const res={[field]:true};
    const next=e=>calls.push(e);
    await handler(req,res,next);
    sessionErrorMiddleware(field,req,res,next);
  }
  assert.deepEqual(calls,['headersSent','writableEnded']);
});

test('Controller forwards asynchronous rejection once, unknown commit clears preexisting Retry-After',async()=>{
  const error=new SessionError('SESSION_COMMIT_UNKNOWN');
  let calls=0,forwarded;
  const handler=createSessionController({end:async()=>{calls++;throw error;}}).endSession;
  const req={params:{sessionId:'fixture'},body:{},user:{}};
  await handler(req,{},e=>{assert.equal(forwarded,undefined);forwarded=e;});
  assert.equal(calls,1);
  assert.equal(forwarded,error);
  const headers={'Retry-After':'10'};
  const res={set(k,v){headers[k]=v;},removeHeader(k){delete headers[k];},
    status(code){assert.equal(code,500);return this;},json(body){assert.equal(body.error.code,error.code);}};
  sessionErrorMiddleware(error,req,res,()=>assert.fail('double forward'));
  assert.deepEqual(headers,{'Cache-Control':'no-store'});
});

// Real HTTP and Session Service. In-memory transaction and provider gates expose
// exact disconnect points without committing a Session to the local database.
for(const phase of ['partial body','provider','transaction','after commit']) {
  test('HTTP disconnect during '+phase,{timeout:8000},async t=>{
    const reached=Promise.withResolvers(),release=Promise.withResolvers(),closed=Promise.withResolvers();
    const done=Promise.withResolvers();
    const gate=async point=>{
      if(point===phase){reached.resolve();await release.promise;}
    };
    const stats={service:0,provider:0,transactions:0,commits:0,turns:0,sends:0};
    const tx={
      user:{findUnique:async()=>({role:'STUDENT',email:'student@demo.edu'})},
      document:{findFirst:async()=>({status:'UPLOADED'})},
      $queryRaw:async()=>[{id:'fixture'}],
      defenseSession:{create:async({data})=>{
        await gate('transaction');
        return {...data,startedAt:new Date(),endedAt:null};
      }},
      defenseTurn:{create:async({data})=>{
        stats.turns++;
        return {...data,createdAt:new Date(),studentAnswer:null,inputMode:'CHAT'};
      }},
    };
    const db={$transaction:async(fn,opts)=>{
      if(opts.isolationLevel==='RepeatableRead') return fn(tx);
      stats.transactions++;
      const result=await fn(tx);
      stats.commits++;
      await gate('after commit');
      return result;
    }};
    const mock=createMockProvider();
    const real=createSessionService({db,openingProvider:()=>({
      provenance:mock.provenance,
      opening:async ctx=>{stats.provider++;await gate('provider');return mock.opening(ctx);},
    })});
    const service={create:async(...args)=>{
      stats.service++;
      try {const dto=await real.create(...args);done.resolve(dto);return dto;}
      catch(e){done.reject(e);throw e;}
    }};
    const app=createApp(undefined,{service});
    const server=createServer((req,res)=>{
      res.once('close',()=>closed.resolve());
      const original=res.end;
      res.end=function(...args){stats.sends++;return original.apply(this,args);};
      if(phase==='partial body') req.once('data',()=>reached.resolve());
      app(req,res);
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const text=JSON.stringify({thesis_id:'20000000-0000-4000-8000-000000000001'});
    const req=request({host:'127.0.0.1',port:server.address().port,path:'/api/sessions',method:'POST',
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(text)}});
    t.after(()=>{release.resolve();req.destroy();server.close();server.closeAllConnections();});
    req.on('error',()=>{});
    if(phase==='partial body') req.write(text.slice(0,5));
    else req.end(text);
    await reached.promise;
    req.destroy();
    await closed.promise;
    assert.equal(stats.commits,phase==='after commit'?1:0);
    release.resolve();
    if(phase!=='partial body') assert.equal((await done.promise).status,'ACTIVE');
    await tick();
    const n=phase==='partial body'?0:1;
    assert.deepEqual(stats,{service:n,provider:n,transactions:n,commits:n,turns:n,sends:0});
  });
}
