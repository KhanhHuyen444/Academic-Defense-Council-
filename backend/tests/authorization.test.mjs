import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { Prisma } from '@prisma/client';
import { documentAuth } from '../dist/middleware/authMiddleware.js';
import { requireDocumentStudent } from '../dist/middleware/requireRole.js';
import { errorMiddleware } from '../dist/middleware/errorMiddleware.js';
import { mapError } from '../dist/mappers/errorMapper.js';
import { AccessError } from '../dist/types/apiError.js';
import { UploadError, DocumentMetadataError } from '../dist/types/document.js';
import { DocumentError } from '../dist/services/documentService.js';
import { StorageError } from '../dist/services/fileStorageService.js';
import { mapDocumentStatus } from '../dist/mappers/documentMapper.js';
import { Server } from 'node:http';
import { readFileSync } from 'node:fs';

const marker = 'private-fixture-detail';
const internal = 'INTERNAL_ERROR';
const contract = readFileSync(new URL('../../docs/API_CONTRACT.md', import.meta.url), 'utf8');
const table = contract.split('### 6.4. Error Contract')[1];
const responses = new Map(Array.from(table.matchAll(/^\| (\d{3}) \| ([A-Z_]+) \| ([^|]+) \|\r?$/gm),
  ([, status, code, message]) => [code, {status:Number(status), body:{error:{code, message}}}]));
function check(error, status, code) {
  error.message = marker;
  error.stack = marker;
  error.cause = marker;
  const result = mapError(error);
  assert.equal(result.status, status);
  assert.equal(typeof result.body.error.message, 'string');
  assert.ok(result.body.error.message.length);
  assert.deepEqual(result, responses.get(code));
  assert.ok(!JSON.stringify(result).includes(marker));
}

for (const [Type, groups] of [
  [AccessError, {401: 'INVALID_USER', 403: 'NOT_AUTHORIZED'}],
  [UploadError, {
    400: 'FILE_REQUIRED TITLE_REQUIRED INVALID_TITLE INVALID_FILE_NAME UNEXPECTED_FIELD TOO_MANY_FILES INVALID_MULTIPART',
    413: 'FILE_TOO_LARGE', 415: 'UNSUPPORTED_MEDIA_TYPE', 422: 'INVALID_PDF', 500: 'FILE_STORAGE_ERROR',
  }],
  [StorageError, {
    409: 'DOCUMENT_EXISTS',
    500: 'INVALID_THESIS_ID UNSAFE_PATH SOURCE_MISSING IDENTITY_UNVERIFIED CROSS_DEVICE STORAGE_IO PUBLISHED_CLEANUP_FAILED',
  }],
  [DocumentError, {
    400: 'INVALID_UUID', 401: 'INVALID_USER', 403: 'NOT_AUTHORIZED', 404: 'DOCUMENT_NOT_FOUND',
    500: 'DOCUMENT_EXISTS STORAGE_FAILURE PUBLISHED_CLEANUP_FAILED DATABASE_FAILURE UNKNOWN_COMMIT',
  }],
  [DocumentMetadataError, {500: 'INVALID_DOCUMENT_METADATA'}],
]) {
  for (const [status, codes] of Object.entries(groups)) {
    for (const code of codes.split(' ')) {
      test(Type.name + ' ' + code, () => {
        check(new Type(code), Number(status), status === '500' && code !== 'UNKNOWN_COMMIT' ? internal : code);
      });
    }
  }
}

for (const code of ['P2000','P2002','P2003','P2004','P2011','P2024','P2034']) {
  test('raw Prisma ' + code, () => {
    const error = new Prisma.PrismaClientKnownRequestError(marker, { code, clientVersion: 'test', meta: { marker } });
    check(error, code === 'P2024' ? 503 : 500, code === 'P2024' ? 'SERVICE_UNAVAILABLE' : internal);
  });
}

test('confirmed storage conflict and secondary compensation failure', () => {
  check(new DocumentError('DOCUMENT_EXISTS', undefined, 'FILE'), 409, 'DOCUMENT_EXISTS');
  const error = new DocumentError('DATABASE_FAILURE', 'COMPENSATION_FAILED');
  check(error, 500, internal);
  assert.equal(error.code, 'DATABASE_FAILURE');
  assert.equal(error.compensation, 'COMPENSATION_FAILED');
});

test('unknown error and forged code', () => {
  check(new Error(marker), 500, internal);
  check({code: 'DOCUMENT_EXISTS', status: 409}, 500, internal);
  check(new UploadError('__proto__'), 500, internal);
});

test('missing or malformed identity and unknown role fail closed', () => {
  const actor = { id: '00000000-0000-0000-0000-000000000001', email: 'test@example.invalid', role: 'STUDENT' };
  for (const user of [undefined, {...actor, id: 'bad'}, {...actor, email: ''}, {...actor, role: 'ADMIN'}]) {
    const calls = [];
    requireDocumentStudent({user, body: actor}, {}, error => calls.push(error));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].code, user?.role === 'ADMIN' ? 'NOT_AUTHORIZED' : 'INVALID_USER');
  }
});

test('ER14 closed responses delegate once without writing', () => {
  assert.equal(errorMiddleware.length, 4);
  for (const res of [{headersSent:true}, {writableEnded:true}, {destroyed:true}]) {
    const error = new Error(marker);
    const calls = [];
    errorMiddleware(error, {}, res, e => calls.push(e));
    assert.deepEqual(calls, [error]);
  }
});

test('Express 4 demo authorization, body spoofing and error responses', async t => {
  const original = process.env.AUTH_DEMO_BYPASS;
  process.env.AUTH_DEMO_BYPASS = 'true';
  t.after(() => {
    if (original === undefined) delete process.env.AUTH_DEMO_BYPASS;
    else process.env.AUTH_DEMO_BYPASS = original;
  });
  const app = express();
  app.use(express.json());
  app.post('/', documentAuth, requireDocumentStudent, (req, res) => res.json({id:req.user.id}));
  app.post('/uncertain', (_req, res) => {
    res.set('Retry-After', '5');
    throw new DocumentError('UNKNOWN_COMMIT');
  });
  app.post('/metadata', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    mapDocumentStatus({ id, status: 'PROCESSING', totalPages: null,
      domainContext: { thesis_id: id, field: marker, topic: marker } });
  });
  app.post('/failure', () => { throw new Error(marker); });
  app.use(errorMiddleware);
  let delegated = 0;
  app.use((_err, _req, res, _next) => { delegated++; res.sendStatus(502); });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const post = (path, headers = {}) => fetch('http://127.0.0.1:' + server.address().port + path, {
    method: 'POST', headers: {'content-type':'application/json', ...headers},
    body: JSON.stringify({ userId: 'forged', role: 'STUDENT' }),
  });
  const student = await post('/');
  assert.equal(student.status, 200);
  assert.deepEqual(await student.json(), {id:'00000000-0000-0000-0000-000000000001'});
  for (const role of ['LECTURER','ADMIN']) {
    const response = await post('/', {'x-demo-role':role});
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'NOT_AUTHORIZED');
  }
  const uncertain = await post('/uncertain');
  assert.equal(uncertain.status, 500);
  assert.equal(uncertain.headers.has('retry-after'), false);
  assert.match((await uncertain.json()).error.message, /do not retry/i);
  for (const path of ['/failure', '/metadata']) {
    const failure = await post(path);
    assert.equal(failure.status, 500);
    assert.equal(failure.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await failure.json(), {error:{code:internal, message:'Internal server error.'}});
  }
  assert.equal(delegated, 0);
});

test('ER15 real index health and demo identities on ephemeral loopback port', async t => {
  const original = process.env.AUTH_DEMO_BYPASS;
  process.env.AUTH_DEMO_BYPASS = 'true';
  const listen = Server.prototype.listen;
  let server;
  t.after(() => {
    server?.close();
    if (original === undefined) delete process.env.AUTH_DEMO_BYPASS;
    else process.env.AUTH_DEMO_BYPASS = original;
  });
  const hook = t.mock.method(Server.prototype, 'listen', function () {
    server = this;
    return listen.call(this, 0, '127.0.0.1');
  });
  await import('../dist/index.js');
  hook.mock.restore();
  if (!server.listening) await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const health = await fetch(base + 'health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), {status:'ok', service:'backend', demoBypass:true});
  for (const role of ['STUDENT', 'LECTURER']) {
    const res = await fetch(base + 'me', {headers: role === 'STUDENT' ? {} : {'x-demo-role':role}});
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).user, {
      id: '00000000-0000-0000-0000-00000000000' + (role === 'STUDENT' ? '1' : '2'),
      email: role.toLowerCase() + '@demo.edu', role,
    });
  }
});
