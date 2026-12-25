import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import express from 'express';
import { createUploadMiddleware } from '../dist/middleware/uploadMiddleware.js';
import { createDocumentService } from '../dist/services/documentService.js';
import { createFileStorage } from '../dist/services/fileStorageService.js';
import { blankPdf } from './blankPdf.mjs';

// Real filesystem and HTTP; the DB boundary is deliberately controlled.
async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'adc-lifecycle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storage = createFileStorage(root);
  await storage.initialize();
  const actor = { id: randomUUID(), role: 'STUDENT', email: 'owner@example.invalid' };
  const document = { async findUnique() { return null; } };
  const db = { user: { async findUnique() { return actor; } }, document };
  const events = [];
  const service = createDocumentService({ storage, db, report: event => events.push(event) });
  return { root, tmp: join(root, 'tmp'), actor, document, storage, service, events };
}

function rejectInsert() {
  throw new Prisma.PrismaClientKnownRequestError('fixture', { code: 'P2003', clientVersion: Prisma.prismaVersion.client });
}

for (const state of ['original', 'replaced', 'missing']) {
  test('P2003 with real file: ' + state, async t => {
    const f = await fixture(t);
    const temporaryPath = join(f.tmp, randomUUID() + '.part');
    await writeFile(temporaryPath, blankPdf());
    let id;
    f.document.create = async ({ data }) => {
      id = data.id;
      const file = join(f.root, data.filePath);
      if (state !== 'original') await rename(file, join(f.root, 'prior.pdf'));
      if (state === 'replaced') await writeFile(file, blankPdf());
      rejectInsert();
    };
    const upload = { title: 'Fixture', file_name: 'blank.pdf', temporaryPath };
    await assert.rejects(f.service.create(upload, f.actor), {
      code: 'DATABASE_FAILURE', compensation: state === 'original' ? undefined : 'COMPENSATION_FAILED',
    });
    assert.equal(await f.storage.exists(id), state === 'replaced');
    assert.deepEqual(f.events, state === 'original' ? [] : [{ thesisId: id, reason: 'IDENTITY_UNVERIFIED' }]);
  });
}

for (const phase of ['storage', 'DB success', 'DB rejection', 'DB timeout']) {
  test('client disconnect during ' + phase, { timeout: 10000 }, async t => {
    const f = await fixture(t);
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const closed = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const pause = () => { started.resolve(); return resume.promise; };
    const store = f.storage.store;
    let id;
    f.storage.store = async (...args) => {
      if (phase === 'storage') await pause();
      return store(...args);
    };
    f.document.create = async ({ data }) => {
      id = data.id;
      if (phase !== 'storage') await pause();
      if (phase === 'DB rejection') rejectInsert();
      if (phase === 'DB timeout') throw new Error('timeout');
      return { id, status: data.status };
    };
    const app = express();
    app.post('/', createUploadMiddleware(f.tmp), (_req, res) => {
      res.once('close', closed.resolve);
      f.service.create(res.locals.upload, f.actor).then(finished.resolve, err => finished.resolve(err.code));
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { resume.resolve(); server.close(); server.closeAllConnections(); });
    await once(server, 'listening');
    const body = new FormData();
    body.append('title', 'Test');
    body.append('file', new Blob([blankPdf()], { type: 'application/pdf' }), 'blank.pdf');
    const client = new AbortController();
    const sent = fetch('http://127.0.0.1:' + server.address().port, {
      method: 'POST', body, signal: client.signal,
    }).catch(err => err.name);
    await started.promise;
    client.abort();
    assert.equal(await sent, 'AbortError');
    await closed.promise;
    assert.equal((await readdir(f.tmp)).length, phase === 'storage' ? 1 : 0);
    resume.resolve();
    const outcome = await finished.promise;
    if (phase === 'DB rejection') assert.equal(outcome, 'DATABASE_FAILURE');
    else if (phase === 'DB timeout') {
      assert.equal(outcome, 'UNKNOWN_COMMIT');
      assert.deepEqual(f.events, [{ thesisId: id, reason: 'UNKNOWN_COMMIT' }]);
    } else assert.deepEqual(outcome, { id, status: 'UPLOADED' });
    assert.deepEqual(await readdir(f.tmp), []);
    assert.equal(await f.storage.exists(id), phase !== 'DB rejection');
    if (phase !== 'DB rejection') {
      assert.equal(await readFile(join(f.root, 'documents', id + '.pdf'), 'utf8'), blankPdf());
    }
  });
}
