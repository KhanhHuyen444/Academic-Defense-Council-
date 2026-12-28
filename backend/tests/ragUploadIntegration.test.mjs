import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createDocumentController } from '../dist/controllers/documentController.js';
import { createDocumentService } from '../dist/services/documentService.js';

const actor = { id: '00000000-0000-4000-8000-000000000001', email: 'student@example.invalid', role: 'STUDENT' };
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function harness(t, { startIngestion, createFails = false, invalidTitle = false }) {
  const calls = [], order = [];
  const db = {
    user: { async findUnique() { return actor; } },
    document: {
      async create({ data }) {
        order.push('create');
        if (createFails) throw new Error('database unavailable');
        return { id: data.id, status: data.status };
      },
      async findUnique() { return null; },
    },
  };
  const storage = {
    async initialize() {},
    async store(_, id) { return { thesisId: id, relativePath: `documents/${id}.pdf` }; },
    async remove() { return true; },
  };
  const service = createDocumentService({ db, storage, report() {}, startIngestion: async id => {
    order.push('ingest'); calls.push(id); return startIngestion?.(id);
  } });
  const controller = createDocumentController(service);
  const app = express();
  app.post('/upload', (req, res, next) => {
    req.user = actor;
    res.locals.upload = { title: invalidTitle ? '' : 'Đề tài', file_name: 'sample.pdf', temporaryPath: 'fixture' };
    next();
  }, controller.uploadDocument);
  app.use((_err, _req, res, _next) => res.status(500).json({ error: true }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/upload`, { method: 'POST' });
  return { response, calls, order };
}

test('upload returns 201 UPLOADED while ingestion is still pending', { timeout: 5000 }, async t => {
  const pending = deferred();
  t.after(() => pending.resolve());
  const f = await harness(t, { startIngestion: () => pending.promise });
  assert.equal(f.response.status, 201);
  const body = await f.response.json();
  assert.deepEqual(Object.keys(body).sort(), ['status', 'thesis_id']);
  assert.equal(body.status, 'UPLOADED');
  assert.deepEqual(f.calls, [body.thesis_id]);
  assert.deepEqual(f.order, ['create', 'ingest']);
  pending.resolve();
});

test('background rejection leaves successful upload unchanged', async t => {
  const f = await harness(t, { startIngestion: async () => { throw new Error('failed'); } });
  assert.equal(f.response.status, 201);
  assert.equal((await f.response.json()).status, 'UPLOADED');
  assert.equal(f.calls.length, 1);
});

for (const options of [{ createFails: true }, { invalidTitle: true }]) {
  test('failed upload does not trigger ingestion ' + JSON.stringify(options), async t => {
    const f = await harness(t, options);
    assert.equal(f.response.status, 500);
    assert.equal(f.calls.length, 0);
    await f.response.text();
  });
}
