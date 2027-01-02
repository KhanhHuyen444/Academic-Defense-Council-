import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { createApp } from '../dist/app.js';
import { hashPassword, verifyPassword } from '../dist/services/passwordService.js';
import { createAuthService } from '../dist/services/authService.js';
import { mapAuthError } from '../dist/types/authError.js';

const password = '  Khoảng trắng 🔐  ';
const email = 'learner@example.org';
const login = { email: ' Learner@EXAMPLE.ORG ', password };
const form = { ...login, full_name: '  Hải An  ', student_code: 'SV-01' };
const profile = { id: randomUUID(), email, role: 'STUDENT', fullName: 'Hải An', studentCode: 'SV-01' };
const dto = { id: profile.id, email, role: 'STUDENT', full_name: 'Hải An', student_code: 'SV-01' };
let hash;
before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.AUTH_DEMO_BYPASS = 'false';
  process.env.FRONTEND_ORIGIN = 'https://frontend.example.org';
  process.env.JWT_ACCESS_SECRET = randomBytes(32).toString('base64url');
  hash = await hashPassword(password);
});

test('Argon2id v19 with selected cost', () => assert.ok(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')));
test('correct password', async () => assert.equal(await verifyPassword(password, hash), true));
test('wrong password', async () => assert.equal(await verifyPassword('wrong', hash), false));
test('random salts', async () => assert.ok(hash !== await hashPassword(password)));
test('Unicode and whitespace preserved', async () => {
  assert.equal(await verifyPassword(password.trim(), hash), false);
  assert.equal(await verifyPassword(password.normalize('NFD'), hash), false);
});
for (const bad of ['disabled:fixture', 'invalid', '$argon2id$v=19$m=1,t=0,p=0$abc$xyz']) {
  test('reject unusable hash ' + bad.slice(0, 8), async () => assert.equal(await verifyPassword(password, bad), false));
}

function memory(rows = []) {
  return {
    rows,
    async lookup(key) {
      return rows.filter(row => row.email.trim().toLowerCase() === key);
    },
    async create(data) {
      const row = { id: profile.id, ...data };
      rows.push(row);
      return { ...row, authSessions: [{}], tokenHash: 'hidden', createdAt: new Date() };
    },
  };
}

async function api(t, store = memory(), service = createAuthService(store)) {
  const server = createApp(undefined, undefined, service).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  return (body, type = 'application/json', route = 'register') =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/auth/' + route, {
      method: 'POST',
      headers: { 'content-type': type, 'x-demo-role': 'LECTURER' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
}

async function failure(res, status, code) {
  assert.equal(res.status, status);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.deepEqual(Object.keys(body), ['error']);
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message']);
  assert.equal(body.error.code, code);
  assert.ok(body.error.message && !JSON.stringify(body).includes('private-detail'));
}

test('201 normalized STUDENT only, no session or cookie, DTO allowlist', async t => {
  const store = memory();
  const post = await api(t, store);
  const res = await post(form);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.deepEqual(await res.json(), { user: dto });
  assert.equal(store.rows.length, 1);
  const { passwordHash, ...row } = store.rows[0];
  assert.deepEqual(row, profile);
  assert.ok(await verifyPassword(password, passwordHash));
  assert.deepEqual(await createAuthService(store).verifyCredentials(login), dto);
});

for (const existing of [email, '  LEARNER@Example.org ']) {
  test('duplicate account ' + existing, async t => {
    const store = memory([{ email: existing }]);
    const post = await api(t, store);
    await failure(await post({ ...form, email }), 409, 'EMAIL_ALREADY_EXISTS');
    assert.equal(store.rows.length, 1);
  });
}

test('P2002 after successful precheck', async t => {
  const post = await api(t, { ...memory(), async create() {
    throw new Prisma.PrismaClientKnownRequestError('private-detail', {
      code: 'P2002', clientVersion: 'test', meta: { target: ['email'] },
    });
  } });
  await failure(await post(form), 409, 'EMAIL_ALREADY_EXISTS');
});

for (const [name, patch] of Object.entries({
  student: {role:'STUDENT'}, lecturer: {role:'LECTURER'}, identity: {id:profile.id},
  internal: {passwordHash:'x'}, extra: {extra:1}, token: {tokenHash:'x'},
})) {
  test('unexpected field ' + name, async t => {
    const post = await api(t);
    await failure(await post({...form, ...patch}), 400, 'UNEXPECTED_FIELD');
  });
}

for (const [name, patch] of Object.entries({
  email: {email:'a..b@example.org'}, domain: {email:'a@-example.org'}, missing: {password:undefined},
  code: {student_code:null}, missingCode: {student_code:undefined}, blank: {full_name:'  '},
  type: {full_name:[]}, number: {password:123}, short: {password:'x'.repeat(14)},
  empty: {password:''}, long: {password:'🙂'.repeat(129)}, nameLimit: {full_name:'a'.repeat(121)},
  codeLimit: {student_code:'a'.repeat(65)}, invalidUnicode: {password:'a'.repeat(16)+'\ud800'},
})) {
  test('invalid register ' + name, async t => {
    const post = await api(t);
    await failure(await post({...form, ...patch}), 400, 'INVALID_INPUT');
  });
}

test('invalid JSON, array, media type and oversized body', async t => {
  const post = await api(t);
  await failure(await post('{"private-detail":'), 400, 'INVALID_JSON');
  await failure(await post([]), 400, 'INVALID_INPUT');
  await failure(await post(form, 'text/plain'), 415, 'UNSUPPORTED_CONTENT_TYPE');
  await failure(await post(JSON.stringify('a'.repeat(17000))), 413, 'REQUEST_TOO_LARGE');
});

test('login fails closed without frontend configuration and never returns a partial success', async t => {
  const post = await api(t);
  const original = process.env.FRONTEND_ORIGIN;
  delete process.env.FRONTEND_ORIGIN;
  t.after(() => {
    if (original === undefined) delete process.env.FRONTEND_ORIGIN;
    else process.env.FRONTEND_ORIGIN = original;
  });
  assert.throws(() => createApp(), /FRONTEND_ORIGIN/);
  const response = await post(login, 'application/json', 'login');
  assert.equal(response.headers.get('set-cookie'), null);
  await failure(response, 503, 'AUTH_CONFIGURATION_ERROR');
});

for (const role of ['STUDENT', 'LECTURER']) {
  test('verify ' + role + ' from database', async () => {
    const studentCode = role === 'LECTURER' ? null : profile.studentCode;
    const service = createAuthService(memory([{ ...profile, role, studentCode, passwordHash: hash }]));
    assert.deepEqual(await service.verifyCredentials(login), { ...dto, role, student_code: studentCode });
  });
}

for (const reason of ['wrong', 'missing', 'disabled', 'malformed', 'ambiguous']) {
  test('same credential error for ' + reason, async () => {
    const passwordHash = reason === 'disabled' ? 'disabled:fixture' : reason === 'malformed' ? 'invalid' : hash;
    const account = { ...profile, passwordHash };
    const rows = reason === 'missing' ? [] : [account];
    if (reason === 'ambiguous') rows.push({...account, id:randomUUID(), email:login.email});
    const service = createAuthService(memory(rows));
    await assert.rejects(service.verifyCredentials(reason === 'wrong' ? {...login, password:'wrong'} : login), err => {
      assert.deepEqual(mapAuthError(err), { status:401, body:{error:{
        code:'INVALID_CREDENTIALS', message:'Email hoặc mật khẩu không chính xác.',
      }} });
      return true;
    });
  });
}

test('login rejects role and invalid inputs before lookup', async () => {
  const service = createAuthService(memory());
  await assert.rejects(service.verifyCredentials({...login, role:'LECTURER'}), {code:'UNEXPECTED_FIELD'});
  for (const input of [null, [], {}, {email, password:1}, {email, password:''}]) {
    await assert.rejects(service.verifyCredentials(input), {code:'INVALID_INPUT'});
  }
});

test('DB errors are sanitized and distinct from invalid credentials', async t => {
  const store = { async lookup() { throw new Error('private-detail'); } };
  const post = await api(t, store);
  await failure(await post(form), 503, 'DATABASE_FAILURE');
  await assert.rejects(createAuthService(store).verifyCredentials(login), {code:'DATABASE_FAILURE'});
});
test('unexpected async failure stays private', async t => {
  const post = await api(t, memory(), { async register() { throw new Error('private-detail'); } });
  await failure(await post(form), 500, 'INTERNAL_ERROR');
});
