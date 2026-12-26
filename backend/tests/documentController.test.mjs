import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { createDocumentController } from '../dist/controllers/documentController.js';
import { mapError } from '../dist/mappers/errorMapper.js';
import { errorMiddleware } from '../dist/middleware/errorMiddleware.js';
import { createUploadMiddleware } from '../dist/middleware/uploadMiddleware.js';
import { createDocumentService, DocumentError } from '../dist/services/documentService.js';
import { createFileStorage } from '../dist/services/fileStorageService.js';
import { claimTemporaryFile, DocumentMetadataError } from '../dist/types/document.js';
import { blankPdf } from './blankPdf.mjs';

const actor = { id: randomUUID(), role: 'STUDENT', email: 'fixture@example.invalid' };
const id = randomUUID();
const result = { id, status: 'UPLOADED', userId: actor.id, filePath: 'private' };
const dto = { thesis_id: id, status: 'UPLOADED' };
const context = { thesis_id:id, field:'', topic:'', technologies:[], methodology:'', key_objectives:[], summary:'' };

function harness() {
  const claims = [], releases = [], errors = [], writes = [];
  const upload = { title:'test', temporaryPath:'private', file_name:'blank.pdf',
    [claimTemporaryFile]() { claims.push(this); return moved => releases.push(moved); } };
  const req = { user:actor, params:{thesisId:id}, body:{userId:randomUUID(), role:'LECTURER', thesisId:randomUUID()} };
  const res = {
    locals:{upload},
    set(...args) { writes.push(args); return this; },
    status(status) { writes.push(status); return this; },
    json(body) { writes.push(body); this.headersSent = true; },
  };
  return {req, res, upload, writes, claims, releases, errors, next:error => errors.push(error)};
}

test('POST passes original identity and upload to create before yielding, only service claims', async () => {
  const f = harness();
  const args = [];
  const controller = createDocumentController({
    async create(upload, user) {
      args.push([upload, user]);
      const release = upload[claimTemporaryFile]();
      await release(true);
      return {...result, totalPages:3, domainContext:context};
    },
  });
  const pending = controller.uploadDocument(f.req, f.res, f.next);
  assert.equal(args.length, 1);
  assert.equal(args[0][0], f.upload);
  assert.equal(args[0][1], actor);
  assert.equal(f.claims[0], f.upload);
  await pending;
  assert.equal(f.claims.length, 1);
  assert.deepEqual(f.releases, [true]);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.writes, [['Cache-Control','no-store'], 201, dto]);
});

for (const domainContext of [null, context]) {
  test('GET projects ' + (domainContext ? 'seven public fields' : 'nullable metadata'), async () => {
    const f = harness();
    const totalPages = domainContext ? 2 : null;
    const controller = createDocumentController({
      async getStatus(thesisId, user) {
        assert.equal(thesisId, id);
        assert.equal(user, actor);
        return {...result, totalPages, domainContext:domainContext && {...context, internal:'private'}};
      },
    });
    await controller.getDocumentStatus(f.req, f.res, f.next);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.writes, [['Cache-Control','no-store'], 200,
      {...dto, total_pages:totalPages, domain_context:domainContext}]);
  });
}

for (const handler of ['uploadDocument', 'getDocumentStatus']) {
  test(handler + ' rejects absent identity despite forged body', async () => {
    const f = harness();
    delete f.req.user;
    await createDocumentController({})[handler](f.req, f.res, f.next);
    assert.equal(f.errors.length, 1);
    assert.equal(mapError(f.errors[0]).status, 401);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.claims, []);
  });

  test(handler + ' skips closed responses before and during work, forwards late rejection once', async () => {
    for (const flag of ['headersSent','writableEnded','destroyed','aborted']) {
      for (const phase of ['before','during','late failure']) {
        const f = harness();
        const close = () => { (flag === 'aborted' ? f.req : f.res)[flag] = true; };
        const gate = Promise.withResolvers();
        let calls = 0;
        const start = () => { calls++; return gate.promise; };
        const controller = createDocumentController({create:start, getStatus:start});
        const failure = new DocumentError('DATABASE_FAILURE');
        if (phase === 'before') close();
        const pending = controller[handler](f.req, f.res, f.next);
        close();
        if (phase === 'late failure') gate.reject(failure);
        else gate.resolve({...result, totalPages:null, domainContext:null});
        await pending;
        assert.equal(calls, phase === 'before' ? 0 : 1);
        assert.deepEqual(f.writes, []);
        assert.equal(f.errors.length, phase === 'late failure' ? 1 : 0);
        if (f.errors.length) assert.equal(f.errors[0], failure);
      }
    }
  });
}

test('POST missing middleware output is internal, not a missing client file', async () => {
  const f = harness();
  delete f.res.locals.upload;
  let called = false;
  await createDocumentController({create(){ called = true; }}).uploadDocument(f.req, f.res, f.next);
  assert.equal(called, false);
  assert.equal(f.errors.length, 1);
  assert.equal(mapError(f.errors[0]).body.error.code, 'INTERNAL_ERROR');
  assert.deepEqual(f.writes, []);
});

for (const [handler, failure, sync] of [
  ['uploadDocument', new Error('sync throw'), true],
  ['uploadDocument', new DocumentError('STORAGE_FAILURE')],
  ['uploadDocument', new DocumentError('UNKNOWN_COMMIT')],
  ['uploadDocument', new DocumentError('DATABASE_FAILURE','COMPENSATION_FAILED')],
  ['getDocumentStatus', new Error('sync throw'), true],
  ['getDocumentStatus', new DocumentError('DATABASE_FAILURE')],
]) {
  test(handler + ' forwards original ' + failure.message + ' once without retry or cleanup', async () => {
    const f = harness();
    let calls = 0;
    function fail(upload) {
      calls++;
      if (handler === 'uploadDocument') upload[claimTemporaryFile]()(false);
      if (sync) throw failure;
      return Promise.reject(failure);
    }
    await createDocumentController({create:fail, getStatus:fail})[handler](f.req, f.res, f.next);
    assert.equal(calls, 1);
    assert.equal(f.errors.length, 1);
    assert.equal(f.errors[0], failure);
    assert.deepEqual(f.writes, []);
    assert.equal(f.claims.length, handler === 'uploadDocument' ? 1 : 0);
    assert.deepEqual(f.releases, handler === 'uploadDocument' ? [false] : []);
  });
}

for (const [name, domainContext] of [
  ['missing keys', {thesis_id:id, field:'', topic:''}],
  ['wrong type', {...context, technologies:[1]}],
  ['wrong UUID', {...context, thesis_id:randomUUID()}],
  ['bad upload result', undefined],
]) {
  test('mapper rejects ' + name + ' before success headers', async () => {
    const f = harness();
    const controller = createDocumentController({
      async create() { return {...result, id:'invalid'}; },
      async getStatus() { return {...result, totalPages:null, domainContext}; },
    });
    const handle = domainContext ? controller.getDocumentStatus : controller.uploadDocument;
    await handle(f.req, f.res, f.next);
    assert.equal(f.errors.length, 1);
    assert.ok(f.errors[0] instanceof DocumentMetadataError);
    assert.deepEqual(f.writes, []);
  });
}

test('isolated Express 4 harness: multipart, real storage, owner-filtered status and mapped errors', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'adc-controller-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const rows = new Map();
  const other = randomUUID();
  rows.set(other, {...result, id:other, userId:randomUUID()});
  let queries = 0;
  const db = {
    user: { async findUnique() { queries++; return actor; } },
    document: {
      async create({data}) {
        rows.set(data.id, {...data, totalPages:null, domainContext:null});
        return data;
      },
      async findFirst({where}) {
        const row = rows.get(where.id);
        return row && row.userId === where.userId ? row : null;
      },
    },
  };
  const storage = createFileStorage(root);
  const controller = createDocumentController(createDocumentService({db, storage}));
  const app = express();
  app.use((req, _res, next) => { req.user = actor; next(); });
  app.post('/fixture', createUploadMiddleware(join(root,'tmp')), controller.uploadDocument);
  app.get('/fixture/:thesisId', controller.getDocumentStatus);
  app.use(errorMiddleware);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/fixture';
  const bad = await fetch(base + '/invalid');
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, 'INVALID_UUID');
  assert.equal(queries, 0);
  for (const key of [randomUUID(), other]) {
    const res = await fetch(base + '/' + key);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), {error:{code:'DOCUMENT_NOT_FOUND',message:'Document not found.'}});
  }
  const body = new FormData();
  body.append('title','Fixture');
  body.append('file',new Blob([blankPdf()],{type:'application/pdf'}),'blank.pdf');
  const post = await fetch(base,{method:'POST', body});
  assert.equal(post.status, 201);
  assert.equal(post.headers.get('cache-control'), 'no-store');
  const created = await post.json();
  assert.deepEqual(created, {thesis_id:created.thesis_id, status:'UPLOADED'});
  assert.equal(await storage.exists(created.thesis_id), true);
  assert.deepEqual(await readdir(join(root,'tmp')), []);
  const get = await fetch(base + '/' + created.thesis_id);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await get.json(), {...created, total_pages:null, domain_context:null});
});

test('HTTP abort after claim leaves cleanup to service and suppresses the success response',
  {timeout:10000}, async t => {
    const tmp = await mkdtemp(join(await realpath(tmpdir()), 'adc-abort-'));
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const closed = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const errors = [];
    let writes = 0;
    const controller = createDocumentController({
      async create(upload) {
        const release = upload[claimTemporaryFile]();
        started.resolve();
        await resume.promise;
        await release(false);
        return result;
      },
    });
    const app = express();
    app.post('/fixture', createUploadMiddleware(tmp), (req, res) => {
      req.user = actor;
      res.once('close', closed.resolve);
      res.json = () => { writes++; return res; };
      controller.uploadDocument(req, res, error => errors.push(error)).then(finished.resolve, finished.reject);
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(async () => {
      resume.resolve();
      server.close();
      server.closeAllConnections();
      await rm(tmp, {recursive:true, force:true});
    });
    await once(server, 'listening');
    const client = new AbortController();
    const body = new FormData();
    body.append('title','Fixture');
    body.append('file',new Blob([blankPdf()],{type:'application/pdf'}),'blank.pdf');
    const request = fetch('http://127.0.0.1:' + server.address().port + '/fixture',
      {method:'POST', body, signal:client.signal}).catch(error => error.name);
    await started.promise;
    client.abort();
    assert.equal(await request, 'AbortError');
    await closed.promise;
    assert.equal((await readdir(tmp)).length, 1);
    resume.resolve();
    await finished.promise;
    assert.deepEqual(await readdir(tmp), []);
    assert.equal(writes, 0);
    assert.deepEqual(errors, []);
  });
