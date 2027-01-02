import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { SignJWT, decodeJwt } from 'jose';
import { createApp } from '../dist/app.js';
import { createAuthService } from '../dist/services/authService.js';
import { createAuthSessions } from '../dist/services/authSessionService.js';
import { hashPassword } from '../dist/services/passwordService.js';
import { signAccessToken, verifyAccessToken } from '../dist/services/tokenService.js';

const key = randomBytes(32);
const origin = 'https://frontend.example.org';
process.env.NODE_ENV = 'test';
process.env.AUTH_DEMO_BYPASS = 'false';
process.env.JWT_ACCESS_SECRET = key.toString('base64url');
process.env.FRONTEND_ORIGIN = origin;
const credentials = {email:'student@example.org', password: randomUUID()};
const hash = await hashPassword(credentials.password);
const invalid = { code:'INVALID_TOKEN' };
const digest = raw => createHash('sha256').update(raw).digest('hex');

// Serialize mock transactions and publish their snapshots only on commit.
// This checks service behavior, not PostgreSQL lock semantics.
function database(account) {
  let queue = Promise.resolve();
  const db = {
    state: { sessions:[], tokens:[] },
    user: {
      async findUnique({where}) {
        assert.equal(where.id,account.id);
        const snapshot = {passwordHash:account.passwordHash};
        if (db.beforeHashReturn) await db.beforeHashReturn();
        return snapshot;
      },
    },
    authSession: {
      async findFirst({where}) {
        const found = db.state.sessions.find(s => s.id === where.id && s.userId === where.userId);
        return found && {user:account,revokedAt:found.revokedAt};
      },
    },
    async $transaction(work, options) {
      const previous = queue;
      let release;
      queue = new Promise(resolve => { release = resolve; });
      await previous;
      try {
        assert.equal(options.isolationLevel, 'ReadCommitted');
        const snapshot = structuredClone(db.state);
        const user = {...account};
        const {sessions, tokens} = snapshot;
        let lockedUser = false;
        const tx = {
          async $queryRaw(strings, id, owner) {
            assert.match(strings.join('?'), /FOR UPDATE/);
            if (strings[0].includes('FROM users')) {
              assert.equal(id,account.id);
              lockedUser = true;
            } else {
              assert.ok(lockedUser);
              assert.ok(sessions.some(s => s.id === id));
              if (owner) {
                assert.equal(owner,user.id);
                assert.match(strings.join('?'),/revoked_at IS NULL/);
                return sessions.filter(s=>s.id===id && s.userId===owner && !s.revokedAt);
              }
            }
          },
          user: { async findUnique() {
            assert.ok(lockedUser);
            return db.changed ? {...user,passwordHash:'disabled:changed'} : user;
          },
          async update({where,data}) {
            assert.equal(where.id,user.id);
            assert.deepEqual(Object.keys(data),['fullName']);
            return Object.assign(user,data);
          },
          async updateMany({where,data}) {
            assert.deepEqual(Object.keys(data),['passwordHash']);
            if (where.id!==user.id || where.passwordHash!==user.passwordHash || db.lostPassword) return {count:0};
            Object.assign(user,data);
            return {count:1};
          } },
          authSession: {
            async updateMany({where,data}) {
              assert.deepEqual(where,{userId:user.id,revokedAt:null});
              const rows=sessions.filter(s=>s.userId===where.userId && s.revokedAt===where.revokedAt);
              for (const row of rows) {
                Object.assign(row,data);
                if (db.failRevoke) throw new Error('private-detail');
              }
              return {count:rows.length};
            },
            async create({data}) {
              const row = {...data,id:randomUUID(),revokedAt:null};
              sessions.push(row);
              return row;
            },
            async update({where,data}) {
              Object.assign(sessions.find(s => s.id === where.id),data);
            },
          },
          refreshToken: {
            async create({data}) {
              if (db.failInsert) throw new Error('private-detail');
              assert.ok(!tokens.some(t => t.sessionId === data.sessionId && !t.usedAt));
              tokens.push({...data,id:randomUUID(),usedAt:null});
            },
            async findUnique({where}) {
              const row = tokens.find(t => t.tokenHash === where.tokenHash);
              if (!row) return null;
              return {...row,session:{...sessions.find(s=>s.id===row.sessionId),user:account}};
            },
            async updateMany({where,data}) {
              const row = tokens.find(t => t.id === where.id && t.sessionId === where.sessionId &&
                t.usedAt === where.usedAt && t.expiresAt > where.expiresAt.gt);
              if (!row || db.lostClaim) return {count:0};
              Object.assign(row,data);
              return {count:1};
            },
          },
        };
        const result = await work(tx);
        if (db.failCommit) throw new Error('private-detail');
        Object.assign(account,user);
        db.state = snapshot;
        return result;
      } finally { release(); }
    },
  };
  return db;
}

async function fixture(t, role='STUDENT', registered=true) {
  const account = { id:randomUUID(),email:credentials.email,role,passwordHash:hash,
    fullName:'Hải An',studentCode:role==='STUDENT'?'A1':null };
  const db = database(account);
  const sessions = createAuthSessions(db);
  const service = createAuthService({
    lookup:async email => registered && email===account.email ? [{...account}] : [],
    async create(data) {
      assert.equal(registered,false);
      registered=true;
      return Object.assign(account,data);
    },
  },sessions);
  const server = createApp(undefined,undefined,service).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port+'/api/auth/';
  function post(route, cookie, body, source=origin, method='POST') {
    const headers = {'content-type':'application/json','x-demo-role':'LECTURER'};
    if (cookie) headers.cookie = cookie;
    if (source) headers.origin = source;
    return fetch(url+route,{method,headers,body:body && JSON.stringify(body)});
  }
  async function login() {
    const res = await post('login',null,credentials);
    assert.equal(res.status,200);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    return {res,cookie,body:await res.json()};
  }
  function request(method,token,body,source=origin) {
    const headers={'content-type':'application/json','x-demo-role':'LECTURER'};
    if (token) headers.authorization='Bearer '+token;
    if (source) headers.origin=source;
    return fetch(method==='POST'?url+'change-password':new URL('/api/me',url),{
      method,headers,body:typeof body==='string'?body:JSON.stringify(body),
    });
  }
  return {post,login,db,sessions,account,request};
}

async function error(res,status,code) {
  assert.equal(res.status,status);
  assert.equal(res.headers.get('cache-control'),'no-store');
  const json = await res.json();
  assert.deepEqual(Object.keys(json),['error']);
  assert.deepEqual(Object.keys(json.error).sort(),['code','message']);
  assert.equal(json.error.code,code);
  const serialized = JSON.stringify(json);
  assert.ok(!serialized.includes('private-detail') && !serialized.includes(key.toString('base64url')));
  if (process.env.JWT_ACCESS_SECRET) assert.ok(!serialized.includes(process.env.JWT_ACCESS_SECRET));
  if (code==='INVALID_TOKEN') {
    assert.equal(json.error.message,'Authentication required.');
    assert.match(res.headers.get('set-cookie'),/^refresh_token=;/);
  }
}

for (const role of ['STUDENT','LECTURER']) {
  test('login DTO, hashed cookie, expiry and JWT for '+role,async t=>{
    const {login,account,db} = await fixture(t,role);
    const {res,cookie,body} = await login();
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'),origin);
    assert.equal(res.headers.get('access-control-allow-credentials'),'true');
    assert.deepEqual(Object.keys(body).sort(),['access_token','user']);
    assert.deepEqual(body.user,{id:account.id,email:account.email,role,full_name:account.fullName,student_code:account.studentCode});
    const header = res.headers.get('set-cookie');
    for (const part of ['HttpOnly','SameSite=Lax','Path=/api/auth','Max-Age=604800']) assert.ok(header.includes(part));
    assert.ok(!header.includes('Domain='));
    const raw = cookie.split('=')[1];
    assert.equal(Buffer.from(raw,'base64url').length,32);
    assert.ok(!JSON.stringify([body,db.state]).includes(raw));
    const {tokens,sessions} = db.state;
    assert.equal(tokens.length,1);
    assert.equal(sessions.length,1);
    assert.equal(tokens[0].tokenHash,digest(raw));
    assert.equal(tokens[0].expiresAt - tokens[0].createdAt,604800000);
    assert.equal(tokens[0].sessionId,sessions[0].id);
    assert.deepEqual(await verifyAccessToken(body.access_token),{sub:account.id,sid:sessions[0].id});
    const claims = decodeJwt(body.access_token);
    assert.equal(claims.exp-claims.iat,900);
    assert.deepEqual(Object.keys(claims).sort(),['aud','exp','iat','iss','jti','sid','sub']);
  });
}

test('production sets Secure on both set and clear',async t=>{
  const {login,post} = await fixture(t);
  process.env.NODE_ENV = 'production';
  try {
    const {res,cookie} = await login();
    const out = await post('logout',cookie);
    for(const r of [res,out]) assert.ok(r.headers.get('set-cookie').includes('Secure'));
  } finally { process.env.NODE_ENV='test'; }
});

for(const kind of ['wrong','disabled','changed']) test('invalid credentials '+kind, async t=>{
  const {post,db,account} = await fixture(t);
  if(kind==='disabled') account.passwordHash='disabled:fixture';
  db.changed=kind==='changed';
  const res=await post('login',null,kind==='wrong'?{...credentials,password:'wrong'}:credentials);
  await error(res,401,'INVALID_CREDENTIALS');
  assert.equal(res.headers.get('set-cookie'),null);
  assert.equal(db.state.sessions.length,0);
});

for(const fault of ['failInsert','failCommit']) test('atomic login '+fault,async t=>{
  const {db,post}=await fixture(t);
  db[fault]=true;
  const res=await post('login',null,credentials);
  await error(res,503,'DATABASE_FAILURE');
  assert.equal(res.headers.get('set-cookie'),null);
  assert.deepEqual(db.state,{sessions:[],tokens:[]});
});

test('missing and weak keys fail closed',async t=>{
  const {post,db}=await fixture(t);
  try {
    for(const secret of [undefined, '', 'short','a'.repeat(64)]) {
      if (secret === undefined) delete process.env.JWT_ACCESS_SECRET;
      else process.env.JWT_ACCESS_SECRET=secret;
      const res=await post('login',null,credentials);
      await error(res,503,'AUTH_CONFIGURATION_ERROR');
      assert.equal(db.state.tokens.length,0);
      assert.equal(res.headers.get('set-cookie'),null);
      assert.equal(db.state.sessions.length,0);
    }
  } finally { process.env.JWT_ACCESS_SECRET=key.toString('base64url'); }
});

const validClaims=decodeJwt(await signAccessToken(randomUUID(),randomUUID()));
for(const [name,patch,alg='HS256',typ='at+jwt',secret=key] of [
  ['expired',{iat:1,exp:901}],['signature',{},'HS256','at+jwt',randomBytes(32)],
  ['issuer',{iss:'other'}],['audience',{aud:'other'}],['algorithm',{},'HS384'],
  ['type',{},'HS256','JWT'],['sub',{sub:'invalid'}],['sid',{sid:'invalid'}],
  ['ttl',{exp:validClaims.exp+1}],['missing exp',{exp:undefined}],
]) test('reject JWT '+name,async ()=>{
  const token=await new SignJWT({...validClaims,...patch}).setProtectedHeader({alg,typ}).sign(secret);
  await assert.rejects(verifyAccessToken(token),invalid);
});

test('current DB identity, session owner and revoke',async t=>{
  const {sessions,login,account,db}=await fixture(t);
  const {body}=await login();
  account.role='LECTURER';
  assert.deepEqual(await sessions.identity(body.access_token),{id:account.id,email:account.email,role:'LECTURER'});
  const other=await signAccessToken(randomUUID(),db.state.sessions[0].id);
  await assert.rejects(sessions.identity(other),invalid);
  db.state.sessions[0].revokedAt=new Date();
  await assert.rejects(sessions.identity(body.access_token),invalid);
});

test('rotate once with live role, new JWT and single linked successor',async t=>{
  const {login,post,db,account}=await fixture(t);
  const {body,cookie}=await login();
  account.role='LECTURER';
  const res=await post('refresh',cookie);
  assert.equal(res.status,200);
  const json=await res.json();
  assert.deepEqual(Object.keys(json).sort(),['access_token','user']);
  assert.equal(json.user.role,'LECTURER');
  assert.ok(json.access_token!==body.access_token);
  assert.equal((await verifyAccessToken(json.access_token)).sid,db.state.sessions[0].id);
  const next=res.headers.get('set-cookie').split(';')[0];
  assert.ok(next!==cookie);
  const [old,current]=db.state.tokens;
  assert.ok(old.usedAt);
  assert.equal(current.previousId,old.id);
  assert.equal(current.sessionId,old.sessionId);
  assert.equal(current.tokenHash,digest(next.split('=')[1]));
  assert.equal(current.expiresAt-current.createdAt,604800000);
  assert.equal(current.usedAt,null);
});

for(const kind of ['missing','malformed','unknown','expired','revoked','body','query']) {
  test('reject refresh '+kind,async t=>{
    const {login,post,db}=await fixture(t);
    const {cookie}=await login();
    if(kind==='expired') db.state.tokens[0].expiresAt=new Date(0);
    if(kind==='revoked') db.state.sessions[0].revokedAt=new Date();
    const cookies={malformed:'refresh_token=x',unknown:'refresh_token='+randomBytes(32).toString('base64url'),expired:cookie,revoked:cookie};
    const res=await post(kind==='query'?'refresh?'+cookie:'refresh',cookies[kind],
      kind==='body'?{refresh_token:cookie.split('=')[1]}:undefined);
    await error(res,401,'INVALID_TOKEN');
    assert.equal(db.state.tokens.length,1);
  });
}

test('reuse commits revoke for exactly one family',async t=>{
  const {login,post,db}=await fixture(t);
  const {cookie}=await login();
  await login();
  const first=await post('refresh',cookie);
  assert.equal(first.status,200);
  await error(await post('refresh',cookie),401,'INVALID_TOKEN');
  assert.ok(db.state.sessions[0].revokedAt);
  assert.equal(db.state.sessions[1].revokedAt,null);
  await error(await post('refresh',first.headers.get('set-cookie').split(';')[0]),401,'INVALID_TOKEN');
  assert.equal(db.state.tokens.length,3);
});

test('simulated concurrent refresh produces one successor then strict revoke',async t=>{
  const {login,post,db}=await fixture(t);
  const {cookie}=await login();
  const responses=await Promise.all([post('refresh',cookie),post('refresh',cookie)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,401]);
  assert.equal(db.state.tokens.length,2);
  assert.ok(db.state.sessions[0].revokedAt);
});

for(const fault of ['failInsert','failCommit','lostClaim']) test('rotation rollback '+fault,async t=>{
  const {login,post,db}=await fixture(t);
  const {cookie}=await login();
  db[fault]=true;
  const res=await post('refresh',cookie);
  if(fault==='lostClaim') await error(res,401,'INVALID_TOKEN');
  else {
    await error(res,503,'DATABASE_FAILURE');
    assert.equal(res.headers.get('set-cookie'),null);
  }
  assert.equal(db.state.tokens.length,1);
  assert.equal(db.state.tokens[0].usedAt,null);
});

test('idempotent logout, including missing and invalid cookies, preserves other device',async t=>{
  const {login,post,db}=await fixture(t);
  const {cookie}=await login();
  const second=await login();
  for(const value of [cookie,cookie,undefined,'refresh_token=bad']) {
    const res=await post('logout',value);
    assert.equal(res.status,204);
    assert.equal(await res.text(),'');
    const header=res.headers.get('set-cookie');
    for (const part of ['refresh_token=;','Path=/api/auth','1970','HttpOnly','SameSite=Lax']) assert.ok(header.includes(part));
  }
  assert.ok(db.state.sessions[0].revokedAt);
  assert.equal(db.state.sessions[1].revokedAt,null);
  await error(await post('refresh',cookie),401,'INVALID_TOKEN');
  assert.equal((await post('refresh',second.cookie)).status,200);
});

test('signing configuration failure rolls back rotation and permits retry',async t=>{
  const {login,post,db}=await fixture(t);
  const {cookie}=await login();
  delete process.env.JWT_ACCESS_SECRET;
  try {
    const res=await post('refresh',cookie);
    await error(res,503,'AUTH_CONFIGURATION_ERROR');
    assert.equal(res.headers.get('set-cookie'),null);
    assert.equal(db.state.tokens.length,1);
    assert.equal(db.state.tokens[0].usedAt,null);
  } finally { process.env.JWT_ACCESS_SECRET=key.toString('base64url'); }
  assert.equal((await post('refresh',cookie)).status,200);
});

test('simulated logout racing refresh leaves no usable family',async t=>{
  const {login,post,db,sessions}=await fixture(t);
  const {cookie,body}=await login();
  const [rotation,out]=await Promise.all([post('refresh',cookie),post('logout',cookie)]);
  assert.equal(out.status,204);
  assert.ok(db.state.sessions[0].revokedAt);
  await assert.rejects(sessions.identity(body.access_token),invalid);
  if (rotation.status===200) {
    const next=rotation.headers.get('set-cookie').split(';')[0];
    await error(await post('refresh',next),401,'INVALID_TOKEN');
  } else await error(rotation,401,'INVALID_TOKEN');
});

test('logout commit failure preserves cookie for retry',async t=>{
  const {login,post,db}=await fixture(t);
  const {cookie}=await login();
  db.failCommit=true;
  const res=await post('logout',cookie);
  await error(res,503,'DATABASE_FAILURE');
  assert.equal(res.headers.get('set-cookie'),null);
  assert.equal(db.state.sessions[0].revokedAt,null);
});

for(const route of ['login','refresh','logout']) test(route+' exact origin, preflight and missing origin',async t=>{
  const {post}=await fixture(t);
  for(const value of [null,'null',origin+'.evil.org','http://frontend.example.org']) {
    const res=await post(route,null,credentials,value);
    await error(res,403,'ORIGIN_DENIED');
    assert.equal(res.headers.get('access-control-allow-origin'),null);
    assert.equal(res.headers.get('set-cookie'),null);
  }
  const preflight=await post(route,null,null,origin,'OPTIONS');
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
  assert.equal(preflight.headers.get('access-control-allow-credentials'),'true');
});

const replacement = '  Mật khẩu mới 🔑 '+randomUUID()+' ';
const change = {current_password:credentials.password,new_password:replacement};

async function profileError(res,status,code) {
  assert.equal(res.status,status);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal(res.headers.get('set-cookie'),null);
  const body=await res.json();
  assert.deepEqual(Object.keys(body),['error']);
  assert.deepEqual(Object.keys(body.error).sort(),['code','message']);
  assert.equal(body.error.code,code);
  for(const value of ['private-detail',hash,credentials.password,replacement,process.env.JWT_ACCESS_SECRET])
    assert.ok(!body.error.message.includes(value));
}

async function profile(res,account) {
  assert.equal(res.status,200);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.deepEqual(await res.json(),{user:{
    id:account.id,email:account.email,full_name:account.fullName,student_code:account.studentCode,role:account.role,
  }});
}

for(const role of ['STUDENT','LECTURER']) {
  test('GET current '+role+' public fields and live role',async t=>{
    const {account,login,request}=await fixture(t,role);
    const {body}=await login();
    await profile(await request('GET',body.access_token),account);
    account.role=role==='LECTURER'?'STUDENT':'LECTURER';
    account.email='new@example.org';
    await profile(await request('GET',body.access_token),account);
  });
  test('PATCH only Unicode name for '+role+' without ending session',async t=>{
    const {account,db,login,request}=await fixture(t,role);
    const {body}=await login();
    const state=structuredClone(db.state);
    const expected={...account,fullName:'Nguyễn Văn Bình'};
    await profile(await request('PATCH',body.access_token,{full_name:'  Nguyễn Văn Bình  '}),expected);
    assert.deepEqual(account,expected);
    assert.deepEqual(db.state,state);
    await profile(await request('GET',body.access_token),expected);
  });
}

for(const method of ['GET','PATCH','POST']) {
  test(method+' requires bearer, rejects invalid, expired, foreign and revoked session',async t=>{
    const {db,login,request}=await fixture(t);
    const {body}=await login();
    const claims=decodeJwt(body.access_token);
    const expired=await new SignJWT({...claims,iat:1,exp:901}).setProtectedHeader({alg:'HS256',typ:'at+jwt'}).sign(key);
    const foreign=await signAccessToken(randomUUID(),claims.sid);
    const input=method==='GET'?undefined:method==='PATCH'?{full_name:'Test'}:change;
    for(const [token,code] of [[null,'MISSING_AUTHENTICATION'],['broken','INVALID_TOKEN'],
      [expired,'ACCESS_TOKEN_EXPIRED'],[foreign,'INVALID_TOKEN']]) {
      await profileError(await request(method,token,input),401,code);
    }
    db.state.sessions[0].revokedAt=new Date();
    await profileError(await request(method,body.access_token,input),401,'SESSION_REVOKED');
  });
}

test('demo GET remains read-only, never masks bad bearer or enables production fallback',async t=>{
  const {request,account}=await fixture(t);
  process.env.AUTH_DEMO_BYPASS='true';
  try {
    const res=await request('GET');
    assert.equal(res.status,200);
    assert.equal((await res.json()).user.role,'LECTURER');
    await profileError(await request('GET','broken'),401,'INVALID_TOKEN');
    await profileError(await request('PATCH',null,{full_name:'Other'}),401,'MISSING_AUTHENTICATION');
    await profileError(await request('POST',null,change),401,'MISSING_AUTHENTICATION');
    assert.ok(account.passwordHash===hash);
    process.env.NODE_ENV='production';
    await profileError(await request('GET'),401,'MISSING_AUTHENTICATION');
  } finally {
    process.env.NODE_ENV='test';
    process.env.AUTH_DEMO_BYPASS='false';
  }
});

for(const field of ['id','userId','role','email','student_code','password','passwordHash','authSessions','createdAt']) {
  test('PATCH rejects '+field,async t=>{
    const {request,login,account}=await fixture(t);
    const {body}=await login();
    const before={...account};
    await profileError(await request('PATCH',body.access_token,{full_name:'New',[field]:'fake'}),400,'UNEXPECTED_FIELD');
    assert.deepEqual(account,before);
  });
}
test('PATCH validates JSON, required type and Unicode length',async t=>{
  const {request,login,account}=await fixture(t);
  const {body:{access_token:token}}=await login();
  await profileError(await request('PATCH',token,'{'),400,'INVALID_JSON');
  for(const input of [[],{}, {full_name:42},{full_name:'  '},{full_name:'😀'.repeat(121)}])
    await profileError(await request('PATCH',token,input),400,'INVALID_INPUT');
  const name='😀'.repeat(120);
  await profile(await request('PATCH',token,{full_name:name}),{...account,fullName:name});
});

for(const [label,patch,code] of [
  ['wrong current',{current_password:'incorrect'},'INVALID_CURRENT_PASSWORD'],
  ['same',{new_password:credentials.password},'PASSWORD_REUSE'],
  ['short',{new_password:'x'.repeat(14)}],['long',{new_password:'🔑'.repeat(129)}],
  ['missing current',{current_password:undefined}],['missing new',{new_password:undefined}],
  ['wrong type',{new_password:3}],['injected identity',{userId:randomUUID()},'UNEXPECTED_FIELD'],
]) test('change rejects '+label,async t=>{
  const {login,request,account,db}=await fixture(t);
  const {body}=await login();
  await profileError(await request('POST',body.access_token,{...change,...patch}),400,code??'INVALID_INPUT');
  assert.ok(account.passwordHash===hash);
  assert.equal(db.state.sessions[0].revokedAt,null);
});

test('disabled identity, untrusted origin and preflight',async t=>{
  const {login,request,post,account}=await fixture(t);
  const {body}=await login();
  const opts=await post('change-password',null,null,origin,'OPTIONS');
  assert.equal(opts.status,204);
  assert.match(opts.headers.get('access-control-allow-headers'),/Authorization/i);
  for(const source of [null,origin+'.other'])
    await profileError(await request('POST',body.access_token,change,source),403,'ORIGIN_DENIED');
  account.passwordHash='disabled:fixture';
  await profileError(await request('POST',body.access_token,change),400,'INVALID_CURRENT_PASSWORD');
});

for(const fault of ['failRevoke','failCommit','changed','lostPassword']) {
  test('atomic change rollback '+fault,async t=>{
    const {login,request,db,account}=await fixture(t);
    const {body}=await login();
    await login();
    const before=structuredClone(db.state);
    db[fault]=true;
    const conflict=fault==='changed'||fault==='lostPassword';
    await profileError(await request('POST',body.access_token,change),
      conflict?409:503,conflict?'PASSWORD_CONFLICT':'DATABASE_FAILURE');
    assert.deepEqual(db.state,before);
    assert.ok(account.passwordHash===hash);
  });
}

test('logout between identity validation and password write prevents update',async t=>{
  const {login,request,post,db,account}=await fixture(t);
  const {body,cookie}=await login();
  db.beforeHashReturn=async()=>assert.equal((await post('logout',cookie)).status,204);
  await profileError(await request('POST',body.access_token,change),401,'SESSION_REVOKED');
  assert.ok(account.passwordHash===hash);
});

test('two password changes using the same snapshot have one winner',async t=>{
  const {login,request,db}=await fixture(t);
  const {body}=await login();
  let release;
  const barrier=new Promise(resolve=>{release=resolve;});
  let count=0;
  db.beforeHashReturn=async()=>{if (++count===2) release(); await barrier;};
  const results=await Promise.all([change,{...change,new_password:randomUUID()}].map(input=>
    request('POST',body.access_token,input)));
  assert.deepEqual(results.map(r=>r.status).sort(),[204,409]);
  await profileError(results.find(r=>r.status===409),409,'PASSWORD_CONFLICT');
  assert.ok(db.state.sessions[0].revokedAt);
});

test('refresh and second login before change commits are both invalidated',async t=>{
  const {login,request,post,db,sessions}=await fixture(t,'LECTURER');
  const {body,cookie}=await login();
  let rotated,other;
  db.beforeHashReturn=async()=>{
    rotated=await post('refresh',cookie);
    other=await login();
  };
  const res=await request('POST',body.access_token,change);
  assert.equal(res.status,204);
  assert.equal(rotated.status,200);
  await assert.rejects(sessions.identity((await rotated.json()).access_token),invalid);
  await assert.rejects(sessions.identity(other.body.access_token),invalid);
  assert.ok(db.state.sessions.every(row=>row.revokedAt));
});

test('register through two-device password change, revocation and re-login',async t=>{
  const {post,login,request,db,account}=await fixture(t,'STUDENT',false);
  const registered=await post('register',null,{...credentials,full_name:'Nguyễn An',student_code:'SV001'});
  assert.equal(registered.status,201);
  const first=await login();
  const token=first.body.access_token;
  await profile(await request('GET',token),account);
  const expected={...account,fullName:'Nguyễn Bình'};
  await profile(await request('PATCH',token,{full_name:' Nguyễn Bình '}),expected);
  await profile(await request('GET',token),expected);
  const second=await login();
  const foreign={id:randomUUID(),userId:randomUUID(),revokedAt:null};
  db.state.sessions.push(foreign);
  const res=await request('POST',token,change);
  assert.equal(res.status,204);
  assert.equal(await res.text(),'');
  assert.equal(res.headers.get('cache-control'),'no-store');
  const clear=res.headers.get('set-cookie');
  for(const part of ['refresh_token=;','Path=/api/auth','HttpOnly','SameSite=Lax','1970']) assert.ok(clear.includes(part));
  assert.ok(!clear.includes('Domain='));
  assert.ok(account.passwordHash.startsWith('$argon2id$') && account.passwordHash!==expected.passwordHash);
  assert.equal(db.state.tokens.length,2);
  assert.equal(db.state.sessions.length,3);
  assert.ok(db.state.sessions.slice(0,2).every(s=>s.revokedAt));
  assert.deepEqual(db.state.sessions[2],foreign);
  for(const device of [first,second]) {
    await profileError(await request('GET',device.body.access_token),401,'SESSION_REVOKED');
    await error(await post('refresh',device.cookie),401,'INVALID_TOKEN');
  }
  await error(await post('login',null,credentials),401,'INVALID_CREDENTIALS');
  const again=await post('login',null,{...credentials,password:replacement});
  assert.equal(again.status,200);
  await profile(await request('GET',(await again.json()).access_token),expected);
});
