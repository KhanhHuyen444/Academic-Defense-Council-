import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAIServiceClient } from '../dist/clients/aiServiceClient.js';
import { createRagIngestionService } from '../dist/services/ragIngestionService.js';

const id = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';
const context = thesis_id => ({ thesis_id, field: 'Hệ thống', topic: 'Đề tài', technologies: [],
  methodology: '', key_objectives: [], summary: 'Tóm tắt.' });
const result = thesis_id => ({ thesis_id, status: 'READY', total_pages: 4, total_chunks: 8, domain_context: context(thesis_id) });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function fixture(t, ids = [id]) {
  const root = await mkdtemp(join(tmpdir(), 'rag-lifecycle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'documents'));
  const rows = new Map();
  for (const key of ids) {
    rows.set(key, { status: 'UPLOADED', filePath: `documents/${key}.pdf` });
    await writeFile(join(root, 'documents', key + '.pdf'), '%PDF-1.4\nfixture');
  }
  const operations = [], events = [];
  const document = {
    async updateMany({ where, data }) {
      operations.push({ where: { ...where }, data: structuredClone(data) });
      const row = rows.get(where.id);
      if (!row || row.status !== where.status) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    async findUnique({ where }) { return rows.get(where.id) ?? null; },
  };
  const calls = [];
  const ingest = async key => { calls.push(key); return result(key); };
  const service = options => createRagIngestionService({ db: { document }, storageRoot: root,
    ingest, report: event => events.push(event), ...options });
  return { root, rows, operations, events, document, calls, service };
}

test('claims then saves READY and metadata together', async t => {
  const f = await fixture(t);
  await f.service().processDocumentIngestion(id);
  assert.deepEqual(f.operations, [
    { where: { id, status: 'UPLOADED' }, data: { status: 'PROCESSING' } },
    { where: { id, status: 'PROCESSING' }, data: { status: 'READY', totalPages: 4, domainContext: context(id) } },
  ]);
  assert.deepEqual(f.calls, [id]);
  assert.deepEqual(f.rows.get(id).domainContext, context(id));
});

for (const status of ['PROCESSING', 'READY', 'FAILED', 'MISSING']) {
  test(`does not ingest ${status}`, async t => {
    const f = await fixture(t);
    if (status === 'MISSING') f.rows.delete(id);
    else Object.assign(f.rows.get(id), { status, totalPages: 99 });
    await f.service().processDocumentIngestion(id);
    assert.equal(f.calls.length, 0);
    assert.equal(f.operations.length, 1);
    if (status !== 'MISSING') assert.equal(f.rows.get(id).totalPages, 99);
  });
}

for (const count of [2, 20]) {
  test(`${count} concurrent tasks claim one document once`, { timeout: 5000 }, async t => {
    const f = await fixture(t), entered = deferred(), release = deferred();
    let calls = 0;
    const s = f.service({ ingest: async key => { calls++; entered.resolve(); await release.promise; return result(key); } });
    const tasks = Array.from({ length: count }, () => s.processDocumentIngestion(id));
    await entered.promise;
    assert.equal(f.rows.get(id).status, 'PROCESSING');
    assert.equal(calls, 1);
    release.resolve();
    await Promise.all(tasks);
    assert.equal(f.rows.get(id).status, 'READY');
    assert.equal(calls, 1);
  });
}

test('different documents process independently', async t => {
  const f = await fixture(t, [id, second]);
  const s = f.service();
  await Promise.all([s.processDocumentIngestion(id), s.processDocumentIngestion(second)]);
  assert.deepEqual(f.calls.sort(), [id, second]);
  assert.equal(f.rows.get(id).status, 'READY');
  assert.equal(f.rows.get(second).status, 'READY');
});

for (const [name, fetch] of [
  ['timeout', async (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))],
  ['network', async () => { throw new Error('offline'); }],
  ['4xx', async () => new Response('', { status: 422 })],
  ['5xx', async () => new Response('', { status: 503 })],
  ['JSON', async () => new Response('{')],
  ['ID', async () => Response.json(result(second))],
  ['context', async () => Response.json({ ...result(id), domain_context: null })],
]) {
  test(`${name} failure marks FAILED without retry or deleting PDF`, async t => {
    const f = await fixture(t);
    let calls = 0;
    const client = createAIServiceClient({ baseUrl: 'http://example.invalid', timeoutMs: 20,
      fetch: async (...args) => { calls++; return fetch(...args); } });
    const s = f.service({ ingest: client.ingestDocument });
    await s.processDocumentIngestion(id);
    await s.processDocumentIngestion(id);
    assert.equal(f.rows.get(id).status, 'FAILED');
    assert.equal(f.rows.get(id).domainContext, undefined);
    assert.equal(calls, 1);
    assert.match(await readFile(join(f.root, 'documents', id + '.pdf'), 'utf8'), /%PDF-/);
  });
}

test('missing PDF fails without calling AI', async t => {
  const f = await fixture(t);
  await rm(join(f.root, 'documents', id + '.pdf'));
  await f.service().processDocumentIngestion(id);
  assert.equal(f.rows.get(id).status, 'FAILED');
  assert.equal(f.calls.length, 0);
});

test('database read failure after claim marks FAILED without calling AI', async t => {
  const f = await fixture(t);
  f.document.findUnique = async () => { throw new Error('database unavailable'); };
  await f.service().processDocumentIngestion(id);
  assert.equal(f.rows.get(id).status, 'FAILED');
  assert.equal(f.calls.length, 0);
});

for (const scenario of ['claim throws', 'ready throws', 'failed throws', 'deleted', 'ready count zero', 'failed count zero', 'ready committed then throws']) {
  test(`database scenario: ${scenario}`, async t => {
    const f = await fixture(t);
    const update = f.document.updateMany.bind(f.document);
    f.document.updateMany = async args => {
      if (args.data.status === 'PROCESSING' && scenario === 'claim throws') throw new Error('db');
      if (args.data.status === 'READY') {
        if (scenario === 'ready throws') throw new Error('db');
        if (scenario === 'deleted' || scenario === 'ready count zero') { f.rows.delete(id); return update(args); }
        if (scenario === 'ready committed then throws') { await update(args); throw new Error('connection lost'); }
      }
      if (args.data.status === 'FAILED' && scenario === 'failed throws') throw new Error('db');
      if (args.data.status === 'FAILED' && scenario === 'failed count zero') { f.rows.get(id).status = 'READY'; return update(args); }
      return update(args);
    };
    let calls = 0;
    await f.service({ ingest: async key => {
      calls++;
      if (scenario.startsWith('failed')) throw new Error('AI failed');
      return result(key);
    } }).processDocumentIngestion(id);
    assert.equal(calls, scenario === 'claim throws' ? 0 : 1);
    const expected = { 'claim throws': 'UPLOADED', 'ready throws': 'FAILED', 'failed throws': 'PROCESSING',
      deleted: undefined, 'ready count zero': undefined, 'failed count zero': 'READY', 'ready committed then throws': 'READY' };
    assert.equal(f.rows.get(id)?.status, expected[scenario]);
    assert.ok(f.events.length > 0);
  });
}
