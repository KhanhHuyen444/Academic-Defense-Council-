// From backend after build: NODE_ENV=test AUTH_DEMO_BYPASS=false D111_PG_TEST=1
// node --import tsx --test tests/auth.postgres.test.mjs (Docker Desktop, postgres:16)
import { describe, test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';
import { decodeJwt } from 'jose';
import { provision } from './helpers/authPostgres.mjs';

const random = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const address = () => randomUUID()+'@example.org';
const keys = ['email','full_name','id','role','student_code'];
const names = {full_name:'Nguyễn An',student_code:'SV-'+randomUUID()};
const origin = 'https://app.example.org';
let fixture, db, appDb, createApp, runLecturer, verifyPassword, server, base;

async function http(route, {body, bearer, cookie, source=origin, method='POST'}={}) {
  const headers = {'content-type':'application/json'};
  if (source) headers.origin=source;
  if (cookie) headers.cookie=cookie;
  if (bearer) headers.authorization='Bearer '+bearer;
  const res=await fetch(base+route,{method,headers,body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
  const raw=await res.text();
  const set=res.headers.get('set-cookie');
  return {status:res.status,headers:res.headers,set,cookie:set?.split(';')[0],json:raw?JSON.parse(raw):null};
}
function status(res,expected,code) {
  assert.equal(res.status,expected,'status '+res.status+' expected '+expected+' '+(res.json?.error?.code??''));
  assert.equal(res.headers.get('cache-control'),'no-store');
  if (code) assert.equal(res.json.error.code,code);
  return res;
}
function issued(res) {
  status(res,200);
  assert.deepEqual(Object.keys(res.json).sort(),['access_token','user']);
  assert.deepEqual(Object.keys(res.json.user).sort(),keys);
  const bearer=res.json.access_token;
  const {sub,sid,exp,iat}=decodeJwt(bearer);
  assert.equal(exp-iat,900);
  assert.equal(sub,res.json.user.id);
  assert.ok(/^refresh_token=[\w-]{43}$/.test(res.cookie));
  for(const part of ['Max-Age=604800','Path=/api/auth','HttpOnly','SameSite=Lax']) assert.ok(res.set.includes(part));
  assert.ok(!res.set.includes('Domain='));
  const raw=res.cookie.split('=')[1];
  assert.ok(!JSON.stringify(res.json).includes(raw));
  return {bearer,cookie:res.cookie,sid,raw,user:res.json.user};
}
function cleared(res) {
  status(res,204);
  assert.equal(res.json,null);
  assert.ok(res.set.startsWith('refresh_token=;') && res.set.includes('1970') && res.set.includes('Path=/api/auth'));
}
const register = body => http('auth/register',{body});
const login = body => http('auth/login',{body});
const me = device => http('me',{method:'GET',bearer:device.bearer});
const rename = (device,full_name) => http('me',{method:'PATCH',bearer:device.bearer,body:{full_name}});
const refresh = device => http('auth/refresh',{cookie:device.cookie});
const logout = device => http('auth/logout',{cookie:device.cookie});
const change = (device,current_password,new_password) => http('auth/change-password',{
  bearer:device.bearer,cookie:device.cookie,body:{current_password,new_password},
});
const user = id => db.user.findUniqueOrThrow({where:{id}});
const session = id => db.authSession.findUniqueOrThrow({where:{id}});
const tokens = sessionId => db.refreshToken.findMany({where:{sessionId}});
const active = userId => db.authSession.count({where:{userId,revokedAt:null}});
async function student() {
  const credentials={email:address(),password:random()};
  const result=status(await register({...names,...credentials}),201);
  return {id:result.json.user.id,credentials};
}
async function revoked(device) {
  assert.ok((await session(device.sid)).revokedAt);
  status(await me(device),401,'SESSION_REVOKED');
  status(await refresh(device),401,'INVALID_TOKEN');
}

// Hold a conflicting lock on a separate client. Release only after observing two
// different PostgreSQL backend PIDs blocked in the actual HTTP write paths.
async function race(id,first,second) {
  const blocker = new PrismaClient({datasourceUrl:process.env.DATABASE_URL});
  let jobs=[];
  try {
    await fixture.verify(blocker);
    await blocker.$transaction(async tx=>{
      if(id) await tx.$queryRaw`SELECT id FROM users WHERE id=${id}::uuid FOR UPDATE`;
      else await tx.$executeRaw`LOCK TABLE users IN SHARE MODE`;
      jobs=[first(),second()];
      const end=Date.now()+3500;
      while(Date.now()<end) {
        const rows=await db.$queryRaw`SELECT DISTINCT pid FROM pg_stat_activity
          WHERE datname=current_database() AND state='active' AND wait_event_type='Lock'
          AND (query LIKE 'SELECT id FROM users%FOR UPDATE%' OR query LIKE 'INSERT INTO %users%')
          AND cardinality(pg_blocking_pids(pid))>0`;
        if(rows.length===2) {
          console.log('D111 barrier observed PostgreSQL waiters '+rows.map(r=>r.pid).join(','));
          return;
        }
        await delay(15);
      }
      assert.fail('Did not observe two independent blocked PostgreSQL writers');
    },{timeout:7000});
    return await Promise.all(jobs);
  } finally {
    await Promise.allSettled(jobs);
    await blocker.$disconnect();
  }
}

describe('D111 isolated PostgreSQL',{skip:process.env.D111_PG_TEST!=='1',concurrency:false},()=>{
  before(async()=>{
    fixture=await provision();
    db=fixture.db;
    // No app singleton or provisioning module is loaded before the independent guard.
    ({prisma:appDb}=await import('../dist/lib/prisma.js'));
    await fixture.verify(appDb);
    ({createApp}=await import('../dist/app.js'));
    ({verifyPassword}=await import('../dist/services/passwordService.js'));
    ({runLecturer}=await import('../scripts/createLecturer.ts'));
  });
  after(async()=>{
    try { await appDb?.$disconnect(); }
    finally { await fixture?.cleanup(); }
  });
  beforeEach(async()=>{
    await fixture.verify(appDb);
    server=createApp().listen(0,'127.0.0.1');
    await once(server,'listening');
    base='http://127.0.0.1:'+server.address().port+'/api/';
  });
  afterEach(async()=>{
    if (server?.listening) await new Promise(resolve=>server.close(resolve));
  });

  test('catalog, UUIDs, composite foreign key, partial uniqueness and cascades',async()=>{
    const columns=await db.$queryRaw`SELECT table_name||'.'||column_name AS field FROM information_schema.columns
      WHERE table_schema='public' AND table_name IN ('users','auth_sessions','refresh_tokens') AND data_type='uuid'`;
    assert.deepEqual(columns.map(c=>c.field).sort(),['auth_sessions.id','auth_sessions.user_id','refresh_tokens.id',
      'refresh_tokens.previous_id','refresh_tokens.session_id','users.id']);
    const idx=await db.$queryRaw`SELECT indexdef FROM pg_indexes WHERE schemaname='public'
      AND tablename IN ('auth_sessions','refresh_tokens')`;
    for(const fields of ['(token_hash)','(session_id, previous_id)','(session_id, id)','(session_id) WHERE (used_at IS NULL)'])
      assert.ok(idx.some(i=>i.indexdef.startsWith('CREATE UNIQUE') && i.indexdef.includes(fields)),fields);
    assert.ok(idx.some(i=>i.indexdef.includes('(user_id, revoked_at)')));
    const fks=await db.$queryRaw`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE contype='f' AND conrelid IN ('auth_sessions'::regclass,'refresh_tokens'::regclass)`;
    assert.equal(fks.length,3);
    assert.ok(fks.some(f=>f.definition.includes('FOREIGN KEY (session_id, previous_id) REFERENCES refresh_tokens(session_id, id)')));
    assert.equal(fks.filter(f=>f.definition.includes('ON DELETE CASCADE')).length,2);
    const a=await student(), first=issued(await login(a.credentials)), second=issued(await login(a.credentials));
    const [old]=await tokens(first.sid);
    const data={sessionId:first.sid,expiresAt:old.expiresAt,tokenHash:digest(random())};
    await assert.rejects(db.refreshToken.create({data}),{code:'P2002'});
    await assert.rejects(db.refreshToken.create({data:{...data,usedAt:new Date(),tokenHash:old.tokenHash}}),{code:'P2002'});
    await assert.rejects(db.refreshToken.create({data:{...data,sessionId:second.sid,usedAt:new Date(),previousId:old.id}}),{code:'P2003'});
    issued(await refresh(first));
    await assert.rejects(db.refreshToken.create({data:{...data,previousId:old.id,usedAt:new Date()}}),{code:'P2002'});
    await db.user.delete({where:{id:a.id}});
    assert.equal(await db.authSession.count({where:{userId:a.id}}),0);
    assert.equal((await tokens(first.sid)).length+(await tokens(second.sid)).length,0);
  });

  test('register normalizes, hashes, rejects role and duplicates without login',async()=>{
    const email=address(), password=random();
    const body={...names,email:' '+email.toUpperCase()+' ',password};
    status(await register({...body,role:'LECTURER'}),400,'UNEXPECTED_FIELD');
    const res=status(await register(body),201);
    assert.equal(res.set,null);
    const id=res.json.user.id;
    assert.deepEqual(res.json,{user:{id,email,...names,role:'STUDENT'}});
    const row=await user(id);
    assert.ok(row.passwordHash.startsWith('$argon2id$') && await verifyPassword(password,row.passwordHash));
    assert.equal(await db.authSession.count({where:{userId:id}}),0);
    status(await register({...body,email}),409,'EMAIL_ALREADY_EXISTS');
    status(await login({email,password:random()}),401,'INVALID_CREDENTIALS');
    status(await login({email:address(),password}),401,'INVALID_CREDENTIALS');
    await db.user.update({where:{id},data:{passwordHash:'disabled:'+random()}});
    status(await login({email,password}),401,'INVALID_CREDENTIALS');
  });

  test('lecturer provision, no overwrite or promotion, two profiles and DB role',async()=>{
    const a=await student();
    const credentials={email:address(),password:random()};
    async function provisionAccount(c) {
      const client=new PrismaClient({datasourceUrl:process.env.DATABASE_URL});
      await fixture.verify(client);
      return runLecturer(client,process.env,async()=>({...c,confirmation:c.password,fullName:'Giảng viên'}),()=>{});
    }
    assert.equal(await provisionAccount(credentials),0);
    const lecturer=await db.user.findUniqueOrThrow({where:{email:credentials.email}});
    assert.equal(lecturer.role,'LECTURER');
    assert.equal(lecturer.studentCode,null);
    assert.ok(lecturer.passwordHash.startsWith('$argon2id$'));
    assert.equal(await active(lecturer.id),0);
    assert.equal(await provisionAccount({...credentials,password:random()}),1);
    assert.equal(await provisionAccount({...a.credentials,password:random()}),1);
    assert.ok((await user(lecturer.id)).passwordHash===lecturer.passwordHash);
    assert.equal((await user(a.id)).role,'STUDENT');
    const l=issued(await login(credentials)), s=issued(await login(a.credentials));
    assert.deepEqual(status(await me(l),200).json.user,{id:lecturer.id,email:credentials.email,role:'LECTURER',full_name:'Giảng viên',student_code:null});
    status(await rename(s,'Tên mới'),200);
    assert.deepEqual((await me(l)).json.user,l.user);
    status(await change(s,a.credentials.password,random()),204);
    status(await me(l),200);
    await db.user.update({where:{id:lecturer.id},data:{role:'STUDENT'}});
    assert.equal((await me(l)).json.user.role,'STUDENT');
  });

  test('strict reuse commits one-family revoke, expired cookie rejected',async()=>{
    const a=await student(), one=issued(await login(a.credentials)), two=issued(await login(a.credentials));
    const [initial]=await tokens(one.sid);
    assert.equal((await session(one.sid)).userId,a.id);
    assert.ok(initial.tokenHash===digest(one.raw) && !JSON.stringify(initial).includes(one.raw));
    assert.equal(initial.expiresAt-initial.createdAt,604800000);
    const next=issued(await refresh(one));
    assert.ok(one.raw!==next.raw && one.bearer!==next.bearer);
    const rows=await tokens(one.sid);
    assert.equal(rows.length,2);
    assert.ok(rows.find(r=>r.id===initial.id).usedAt);
    assert.ok(rows.some(r=>r.previousId===initial.id && r.tokenHash===digest(next.raw) && !r.usedAt));
    status(await refresh(one),401,'INVALID_TOKEN');
    await revoked(next);
    status(await me(two),200);
    await db.refreshToken.update({where:{tokenHash:digest(two.raw)},data:{expiresAt:new Date(0)}});
    status(await refresh(two),401,'INVALID_TOKEN');
    assert.equal((await tokens(two.sid)).length,1);
  });

  test('two-device E2E registration through password change and re-login',async()=>{
    const a=await student();
    const first=issued(await login(a.credentials));
    assert.deepEqual(status(await me(first),200).json.user,first.user);
    const updated={...first.user,full_name:'Nguyễn Bình'};
    assert.deepEqual(status(await rename(first,' Nguyễn Bình '),200).json.user,updated);
    assert.deepEqual(status(await me(first),200).json.user,updated);
    const next=issued(await refresh(first)), second=issued(await login(a.credentials));
    cleared(await logout(next));
    cleared(await logout(next));
    await revoked(next);
    status(await me(second),200);
    const third=issued(await login(a.credentials));
    const password=random();
    status(await change(second,random(),password),400,'INVALID_CURRENT_PASSWORD');
    assert.equal(await active(a.id),2);
    cleared(await change(second,a.credentials.password,password));
    const row=await user(a.id);
    assert.ok(row.passwordHash.startsWith('$argon2id$') && await verifyPassword(password,row.passwordHash));
    assert.equal(await db.authSession.count({where:{userId:a.id}}),3);
    assert.equal(await active(a.id),0);
    for(const device of [first,second,third]) await revoked(device);
    status(await login(a.credentials),401,'INVALID_CREDENTIALS');
    const again=issued(await login({...a.credentials,password}));
    assert.deepEqual(again.user,updated);
  });

  test('two normalized registrations block together then P2002 maps to 409',async()=>{
    const email=address(), body={...names,email,password:random()};
    const responses=await race(null,()=>register(body),()=>register({...body,email:' '+email.toUpperCase()+' '}));
    assert.deepEqual(responses.map(r=>r.status).sort(),[201,409]);
    status(responses.find(r=>r.status===409),409,'EMAIL_ALREADY_EXISTS');
    assert.equal(await db.user.count({where:{email}}),1);
  });

  test('concurrent refresh creates exactly one successor then strict reuse revokes',async()=>{
    const a=await student(), one=issued(await login(a.credentials));
    const responses=await race(a.id,()=>refresh(one),()=>refresh(one));
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,401]);
    const next=issued(responses.find(r=>r.status===200));
    status(responses.find(r=>r.status===401),401,'INVALID_TOKEN');
    const rows=await tokens(one.sid);
    assert.equal(rows.length,2);
    const parent=rows.find(r=>r.usedAt);
    assert.equal(rows.filter(r=>r.previousId===parent.id && !r.usedAt).length,1);
    await revoked(next);
    assert.equal(await active(a.id),0);
  });

  for(const action of ['logout','change-password']) test('concurrent refresh and '+action,async()=>{
    const a=await student(), one=issued(await login(a.credentials));
    const password=random();
    const [rotated,result]=await race(a.id,()=>refresh(one),()=>action==='logout'?
      logout(one):change(one,a.credentials.password,password));
    cleared(result);
    if(rotated.status===200) await revoked(issued(rotated));
    else status(rotated,401,'INVALID_TOKEN');
    await revoked(one);
    assert.equal(await db.authSession.count({where:{userId:a.id}}),1);
    assert.equal(await active(a.id),0);
    assert.equal((await tokens(one.sid)).length,rotated.status===200?2:1);
    if(action==='change-password') assert.ok(await verifyPassword(password,(await user(a.id)).passwordHash));
  });

  test('old-password login and password change cannot leave a usable old session',async()=>{
    const a=await student(), one=issued(await login(a.credentials)), password=random();
    const [signed,result]=await race(a.id,()=>login(a.credentials),()=>change(one,a.credentials.password,password));
    cleared(result);
    if(signed.status===200) await revoked(issued(signed));
    else status(signed,401,'INVALID_CREDENTIALS');
    assert.equal(await active(a.id),0);
    status(await login(a.credentials),401,'INVALID_CREDENTIALS');
    issued(await login({...a.credentials,password}));
  });

  test('two password changes commit once without overwriting newer hash',async()=>{
    const a=await student(), one=issued(await login(a.credentials)), passwords=[random(),random()];
    const responses=await race(a.id,...passwords.map(p=>()=>change(one,a.credentials.password,p)));
    assert.deepEqual(responses.map(r=>r.status).sort(),[204,409]);
    const winner=responses.findIndex(r=>r.status===204);
    status(responses[1-winner],409,'PASSWORD_CONFLICT');
    const row=await user(a.id);
    assert.ok(await verifyPassword(passwords[winner],row.passwordHash));
    assert.ok(!await verifyPassword(passwords[1-winner],row.passwordHash));
    assert.equal(await active(a.id),0);
  });

  test('fault after old token consumption rolls back rotation',async()=>{
    const a=await student(), one=issued(await login(a.credentials));
    const [old]=await tokens(one.sid);
    await db.$executeRaw`ALTER TABLE refresh_tokens ADD CONSTRAINT d111_block_successor
      CHECK (previous_id IS NULL) NOT VALID`;
    try {
      const result=status(await refresh(one),503,'DATABASE_FAILURE');
      assert.equal(result.set,null);
      assert.deepEqual(await tokens(one.sid),[old]);
      assert.equal(await active(a.id),1);
    } finally {
      await db.$executeRaw`ALTER TABLE refresh_tokens DROP CONSTRAINT d111_block_successor`;
    }
    issued(await refresh(one));
  });

  test('failed session revocation rolls back password hash and all revokes',async()=>{
    const a=await student(), one=issued(await login(a.credentials)), two=issued(await login(a.credentials));
    const old=await user(a.id);
    await db.$executeRaw`ALTER TABLE auth_sessions ADD CONSTRAINT d111_block_revoke
      CHECK (revoked_at IS NULL) NOT VALID`;
    try {
      const result=status(await change(one,a.credentials.password,random()),503,'DATABASE_FAILURE');
      assert.equal(result.set,null);
      assert.ok((await user(a.id)).passwordHash===old.passwordHash);
      assert.equal(await active(a.id),2);
      status(await me(two),200);
    } finally {
      await db.$executeRaw`ALTER TABLE auth_sessions DROP CONSTRAINT d111_block_revoke`;
    }
    issued(await login(a.credentials));
  });

  test('origin, CORS and independent IP limits in live application',async()=>{
    const a=await student();
    for(const source of [null,origin+'.invalid']) {
      const res=status(await http('auth/login',{body:a.credentials,source}),403,'ORIGIN_DENIED');
      assert.equal(res.set,null);
      assert.equal(res.headers.get('access-control-allow-origin'),null);
    }
    assert.equal(await active(a.id),0);
    const ok=await login(a.credentials);
    issued(ok);
    assert.equal(ok.headers.get('access-control-allow-origin'),origin);
    assert.equal(ok.headers.get('access-control-allow-credentials'),'true');
    for(let i=1;i<10;i++) status(await login({}),400,'INVALID_INPUT');
    for(let i=1;i<5;i++) status(await register({}),400,'INVALID_INPUT');
    for(const res of [await login(a.credentials),await register({...names,email:address(),password:random()})]) {
      status(res,429,'RATE_LIMITED');
      assert.ok(Number(res.headers.get('retry-after'))>0);
    }
    assert.equal(await active(a.id),1);
  });
});
