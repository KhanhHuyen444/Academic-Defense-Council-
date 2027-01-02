import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, decodeJwt } from 'jose';
import { createApp } from '../dist/app.js';
import { createAuthService } from '../dist/services/authService.js';
import { createAuthSessions } from '../dist/services/authSessionService.js';
import { signAccessToken } from '../dist/services/tokenService.js';
import { authRateLimits } from '../dist/middleware/authRateLimit.js';
import { AuthError } from '../dist/types/authError.js';

const key = randomBytes(32);
const origin = 'https://app.example.org';
const documentPath = '/documents/' + randomUUID() + '/status';
const sessionPath = '/sessions/' + randomUUID();
const lecturerPath = '/lecturer/sessions';

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.AUTH_DEMO_BYPASS = 'false';
  process.env.FRONTEND_ORIGIN = origin;
  process.env.JWT_ACCESS_SECRET = key.toString('base64url');
});

async function setup(t, limits) {
  const user = {id: randomUUID(), email:'user@example.org', role:'STUDENT',
    fullName:'An', studentCode:'X', passwordHash:'private-detail'};
  const sid = randomUUID();
  const token = await signAccessToken(user.id,sid);
  const state = { reads:0, actors:[], login:0, register:0, revokedAt:null };
  const sessions = createAuthSessions({ authSession: {
    async findFirst({where}) {
      state.reads++;
      if (state.offline) throw new Error('private-detail');
      if (where.userId !== user.id || where.id !== sid) return null;
      return {user:state.deleted ? null : user, revokedAt:state.revokedAt};
    },
  } });
  const auth = createAuthService({},sessions);
  // Count entry into expensive credential / registration work, independent of input.
  auth.login = async () => { state.login++; throw new AuthError('INVALID_CREDENTIALS'); };
  auth.register = async () => { state.register++; throw new AuthError('EMAIL_ALREADY_EXISTS'); };
  const docs = {service:{async getStatus(id,actor) {
    state.actors.push(actor);
    return {id,status:'UPLOADED',totalPages:null,domainContext:null};
  }}};
  const defense = {service:{async get(id,actor) {
    state.actors.push(actor);
    return {session_id:id};
  }}};
  const lecturer = {async authorize(actor) { state.actors.push(actor); }, async list() {return {sessions:[]};}};
  const app=createApp(docs,defense,auth,{lecturer,limits});
  assert.equal(app.get('trust proxy'),false);
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const request=(path,headers={},method='GET',body)=>fetch('http://127.0.0.1:'+server.address().port+'/api'+path,
    {method,headers,body});
  const bearer={authorization:'Bearer '+token,'x-demo-role':'LECTURER'};
  const post=(route,ip='203.0.113.1')=>request('/auth/'+route,
    {origin,'content-type':'application/json','x-forwarded-for':ip},'POST','{}');
  return {request,post,bearer,state,user,token,sid};
}

async function failure(res,status,code) {
  assert.equal(res.status,status);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal(res.headers.get('set-cookie'),null);
  const body=await res.json();
  assert.deepEqual(Object.keys(body),['error']);
  assert.deepEqual(Object.keys(body.error).sort(),['code','message']);
  assert.equal(body.error.code,code);
  assert.ok(!JSON.stringify(body).includes('private-detail'));
}

for (const [name,path,role] of [
  ['document',documentPath,'STUDENT'],['session',sessionPath,'STUDENT'],['lecturer',lecturerPath,'LECTURER'],
]) {
  test(name+' uses current DB role and a single session check',async t=>{
    const {request,state,user,bearer}=await setup(t);
    user.role=role;
    const headers={...bearer,'x-demo-role':role==='STUDENT'?'LECTURER':'STUDENT'};
    const res=await request(path,headers);
    assert.equal(res.status,200);
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.deepEqual(state.actors,[{id:user.id,email:user.email,role}]);
    assert.equal(state.reads,1);
    user.role=headers['x-demo-role'];
    await failure(await request(path,bearer),403,'NOT_AUTHORIZED');
    assert.equal(state.reads,2);
    assert.equal(state.actors.length,1);
  });
  test(name+' rejects missing, malformed and revoked credentials before business handlers',async t=>{
    const {request,state,bearer}=await setup(t);
    await failure(await request(path,{'x-demo-role':role}),401,'INVALID_USER');
    await failure(await request(path,{authorization:'Basic bad'}),401,'INVALID_USER');
    await failure(await request(path,{authorization:'Bearer broken'}),401,'INVALID_USER');
    assert.equal(state.reads,0);
    state.revokedAt=new Date();
    await failure(await request(path,bearer),401,'INVALID_USER');
    assert.deepEqual(state.actors,[]);
  });
  test(name+' database outage is not a role or credential error',async t=>{
    const {request,state,bearer}=await setup(t);
    state.offline=true;
    await failure(await request(path,bearer),503,'DATABASE_FAILURE');
    assert.deepEqual(state.actors,[]);
  });
}

test('expired, mismatched owner, missing session and deleted user',async t=>{
  const {request,state,token,user,sid,bearer}=await setup(t);
  const expired=await new SignJWT({...decodeJwt(token),iat:1,exp:901})
    .setProtectedHeader({typ:'at+jwt',alg:'HS256'}).sign(key);
  for(const value of [expired,await signAccessToken(randomUUID(),sid),await signAccessToken(user.id,randomUUID())])
    await failure(await request(sessionPath,{authorization:'Bearer '+value}),401,'INVALID_USER');
  state.deleted=true;
  await failure(await request(sessionPath,bearer),401,'INVALID_USER');
  assert.deepEqual(state.actors,[]);
});

test('authentication and role precede multipart and session parsing',async t=>{
  const {request,user,bearer,state}=await setup(t);
  user.role='LECTURER';
  for(const [path,type] of [['/documents/upload','multipart/form-data'],['/sessions','application/json']]) {
    await failure(await request(path,{'content-type':type},'POST','{'),401,'INVALID_USER');
    await failure(await request(path,{...bearer,'content-type':type},'POST','{'),403,'NOT_AUTHORIZED');
  }
  assert.deepEqual(state.actors,[]);
});

test('public health and default bypass off without flag',async t=>{
  delete process.env.AUTH_DEMO_BYPASS;
  const {request}=await setup(t);
  const health=await request('/health');
  assert.equal(health.status,200);
  assert.equal((await health.json()).demoBypass,false);
  await failure(await request(documentPath,{'x-demo-role':'STUDENT'}),401,'INVALID_USER');
});

for(const env of ['production','staging',undefined,'']) test('refuse demo startup in '+String(env),()=>{
  if(env===undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV=env;
  process.env.AUTH_DEMO_BYPASS='true';
  assert.throws(()=>createApp(),/AUTH_DEMO_BYPASS/);
});

for(const [field,value] of [
  ['JWT_ACCESS_SECRET',undefined],['JWT_ACCESS_SECRET','weak'],['FRONTEND_ORIGIN',undefined],
  ['FRONTEND_ORIGIN','*'],['FRONTEND_ORIGIN',origin+'/path'],['FRONTEND_ORIGIN','http://localhost:5173'],
  ['AUTH_DEMO_BYPASS','TRUE'],['AUTH_DEMO_BYPASS','0'],
]) test('production rejects '+field+' setting '+String(value),()=>{
  process.env.NODE_ENV='production';
  if(value===undefined) delete process.env[field];
  else process.env[field]=value;
  assert.throws(()=>createApp(),new RegExp(field));
});

for (const env of ['local','development','test']) test('demo startup without a key in '+env,async t=>{
  process.env.NODE_ENV=env;
  process.env.AUTH_DEMO_BYPASS='true';
  delete process.env.JWT_ACCESS_SECRET;
  const app=createApp();
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/me';
  const pre=await fetch(url,{method:'OPTIONS',headers:{origin}});
  assert.equal(pre.status,204);
  assert.match(pre.headers.get('access-control-allow-headers'),/x-demo-role/i);
  const me=await fetch(url,{headers:{origin,'x-demo-role':'LECTURER'}});
  assert.equal((await me.json()).user.role,'LECTURER');
});

test('unspecified environment requires HTTPS and rejects wildcard hosts',()=>{
  delete process.env.NODE_ENV;
  for(const source of ['http://localhost:5173','https://*.example.org']) {
    process.env.FRONTEND_ORIGIN=source;
    assert.throws(()=>createApp(),/FRONTEND_ORIGIN/);
  }
});

test('demo without secret preserves both actors and never accepts failed bearer',async t=>{
  const {request,state,bearer}=await setup(t);
  process.env.AUTH_DEMO_BYPASS='true';
  delete process.env.JWT_ACCESS_SECRET;
  assert.equal((await request(sessionPath)).status,200);
  assert.equal((await request(lecturerPath,{'x-demo-role':'LECTURER'})).status,200);
  assert.deepEqual(state.actors.map(a=>a.id),['00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002']);
  await failure(await request(documentPath,bearer),503,'AUTH_CONFIGURATION_ERROR');
  process.env.JWT_ACCESS_SECRET=key.toString('base64url');
  await failure(await request(documentPath,{authorization:'Bearer bad'}),401,'INVALID_USER');
  state.offline=true;
  await failure(await request(documentPath,bearer),503,'DATABASE_FAILURE');
  assert.equal(state.actors.length,2);
});

test('exact credentialed preflight on auth and protected paths without JWT',async t=>{
  const {request,state}=await setup(t);
  for(const path of [documentPath,sessionPath,lecturerPath,'/auth/register','/auth/change-password','/me']) {
    const res=await request(path,{origin,'access-control-request-method':'PATCH'},'OPTIONS');
    assert.equal(res.status,204);
    assert.equal(res.headers.get('access-control-allow-origin'),origin);
    assert.equal(res.headers.get('access-control-allow-credentials'),'true');
    assert.match(res.headers.get('vary'),/Origin/i);
    const headers=res.headers.get('access-control-allow-headers');
    assert.match(headers,/Authorization/i);
    assert.match(headers,/Content-Type/i);
    assert.doesNotMatch(headers,/x-demo-role/i);
    for(const method of ['GET','POST','PATCH','PUT']) assert.ok(res.headers.get('access-control-allow-methods').includes(method));
  }
  assert.equal(state.reads,0);
});

test('browser allowlist is independent of bearer authentication',async t=>{
  const {request,bearer}=await setup(t);
  const bad=origin+'.evil.org';
  const denied=await request(sessionPath,{origin:bad},'OPTIONS');
  assert.equal(denied.status,403);
  assert.equal(denied.headers.get('access-control-allow-origin'),null);
  const actual=await request(sessionPath,{origin:bad,...bearer});
  assert.equal(actual.status,200);
  assert.equal(actual.headers.get('access-control-allow-origin'),null);
  assert.equal(actual.headers.get('access-control-allow-credentials'),null);
  await failure(await request(sessionPath,{origin}),401,'INVALID_USER');
});

test('missing or spoofed Origin denied before any cookie action',async t=>{
  const {request,state}=await setup(t);
  for(const path of ['login','refresh','logout','change-password']) {
    for(const value of [undefined,'null',origin+'.invalid']) {
      await failure(await request('/auth/'+path,value?{origin:value}:{},'POST'),403,'ORIGIN_DENIED');
    }
  }
  assert.equal(state.login,0);
});

async function limited(res) {
  assert.equal(res.status,429);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.ok(Number(res.headers.get('retry-after'))>0);
  assert.match(res.headers.get('ratelimit'),/remaining=0/);
  assert.ok(res.headers.has('ratelimit-policy'));
  assert.equal(res.headers.get('set-cookie'),null);
  assert.deepEqual(await res.json(),{error:{code:'RATE_LIMITED',message:'Bạn đã thực hiện quá nhiều yêu cầu. Vui lòng thử lại sau.'}});
}

test('10 login and 5 register per IP independently, forwarded IP ignored, blocked calls never enter services',async t=>{
  const {request,state,bearer,post}=await setup(t);
  for(let i=0;i<10;i++) await failure(await post('login'),401,'INVALID_CREDENTIALS');
  await limited(await post('login','203.0.113.2'));
  for(let i=0;i<5;i++) await failure(await post('register'),409,'EMAIL_ALREADY_EXISTS');
  await limited(await post('register','203.0.113.3'));
  await limited(await post('login'));
  assert.equal(state.login,10);
  assert.equal(state.register,5);
  assert.equal((await request(sessionPath,bearer)).status,200);
  assert.equal((await request(documentPath,bearer)).status,200);
  const isolated=await setup(t);
  await failure(await isolated.post('register'),409,'EMAIL_ALREADY_EXISTS');
});

test('memory limit resets after its window',async t=>{
  const {post,state}=await setup(t,authRateLimits(1000));
  for(let i=0;i<5;i++) await post('register');
  await limited(await post('register'));
  await new Promise(resolve=>setTimeout(resolve,1100));
  await failure(await post('register'),409,'EMAIL_ALREADY_EXISTS');
  assert.equal(state.register,6);
});
