import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AIServiceError, createAIServiceClient } from '../dist/clients/aiServiceClient.js';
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
  const calls = [], ingestArgs = [];
  const ingest = async (key, filePath) => { calls.push(key); ingestArgs.push({ thesisId: key, filePath }); return result(key); };
  const service = options => createRagIngestionService({ db: { document }, storageRoot: root,
    ingest, checkHealth: async () => true, sleep: async () => {}, report: event => events.push(event), ...options });
  return { root, rows, operations, events, document, calls, ingestArgs, service };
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

test('completion update count=0 while document stays PROCESSING transitions to FAILED and reports incident', async t => {
  const f = await fixture(t);
  const update = f.document.updateMany.bind(f.document);
  f.document.updateMany = async args => {
    if (args.data.status === 'READY') {
      f.operations.push({ where: { ...args.where }, data: structuredClone(args.data) });
      return { count: 0 };
    }
    return update(args);
  };
  await f.service().processDocumentIngestion(id);
  assert.equal(f.rows.get(id).status, 'FAILED');
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].documentId, id);
  assert.equal(f.events[0].code, 'DATABASE_COMPLETE_FAILED');
  assert.ok(Number.isInteger(f.events[0].durationMs) && f.events[0].durationMs >= 0);
  assert.deepEqual(f.operations.at(-1), {
    where: { id, status: 'PROCESSING' },
    data: { status: 'FAILED' },
  });
});

for (const terminalStatus of ['READY', 'FAILED']) {
  test(`does not overwrite existing ${terminalStatus} when completion update fails`, async t => {
    // 1) count=0 because another writer already moved row to READY or FAILED
    const f0 = await fixture(t);
    const update0 = f0.document.updateMany.bind(f0.document);
    f0.document.updateMany = async args => {
      if (args.data.status === 'READY') {
        f0.operations.push({ where: { ...args.where }, data: structuredClone(args.data) });
        Object.assign(f0.rows.get(id), { status: terminalStatus, totalPages: 77 });
        return { count: 0 };
      }
      return update0(args);
    };
    await f0.service().processDocumentIngestion(id);
    assert.equal(f0.rows.get(id).status, terminalStatus);
    assert.equal(f0.rows.get(id).totalPages, 77);
    assert.equal(f0.events.length, 1);
    assert.equal(f0.events[0].documentId, id);
    assert.equal(f0.events[0].code, 'DATABASE_COMPLETE_FAILED');
    assert.ok(Number.isInteger(f0.events[0].durationMs) && f0.events[0].durationMs >= 0);
    assert.equal(f0.operations.some(op => op.data.status === 'FAILED'), false);

    // 2) READY update throws after another writer already set READY or FAILED
    const fErr = await fixture(t);
    const updateErr = fErr.document.updateMany.bind(fErr.document);
    fErr.document.updateMany = async args => {
      if (args.data.status === 'READY') {
        Object.assign(fErr.rows.get(id), { status: terminalStatus, totalPages: 88 });
        throw new Error('connection lost');
      }
      return updateErr(args);
    };
    await fErr.service().processDocumentIngestion(id);
    assert.equal(fErr.rows.get(id).status, terminalStatus);
    assert.equal(fErr.rows.get(id).totalPages, 88);
    assert.ok(fErr.events.some(e => e.code === 'DATABASE_COMPLETE_FAILED'));
  });
}

test('AI_SERVICE_UPLOAD_ROOT builds file_path sent to AI Service and rejects relative root', async t => {
  const previous = process.env.AI_SERVICE_UPLOAD_ROOT;
  t.after(() => {
    if (previous === undefined) delete process.env.AI_SERVICE_UPLOAD_ROOT;
    else process.env.AI_SERVICE_UPLOAD_ROOT = previous;
  });

  // POSIX mount path
  process.env.AI_SERVICE_UPLOAD_ROOT = '/shared/ai-uploads';
  const fPosix = await fixture(t);
  await fPosix.service().processDocumentIngestion(id);
  assert.deepEqual(fPosix.ingestArgs, [{ thesisId: id, filePath: `/shared/ai-uploads/documents/${id}.pdf` }]);
  assert.equal(fPosix.rows.get(id).status, 'READY');

  // Windows mount path
  process.env.AI_SERVICE_UPLOAD_ROOT = 'C:\\ai-uploads';
  const fWin = await fixture(t);
  await fWin.service().processDocumentIngestion(id);
  assert.deepEqual(fWin.ingestArgs, [{ thesisId: id, filePath: `C:\\ai-uploads\\documents\\${id}.pdf` }]);
  assert.equal(fWin.rows.get(id).status, 'READY');

  // Relative AI_SERVICE_UPLOAD_ROOT -> fails safely before calling AI Service
  process.env.AI_SERVICE_UPLOAD_ROOT = 'relative/uploads';
  const fRel = await fixture(t);
  await fRel.service().processDocumentIngestion(id);
  assert.equal(fRel.ingestArgs.length, 0);
  assert.equal(fRel.rows.get(id).status, 'FAILED');
});

test('recoverPendingDocuments recovers UPLOADED rows only and never resets PROCESSING', async t => {
  const processingId = '00000000-0000-4000-8000-000000000003';
  const f = await fixture(t, [id, second, processingId]);
  f.rows.get(second).status = 'READY';
  f.rows.get(processingId).status = 'PROCESSING';

  f.document.findMany = async ({ where }) => {
    assert.deepEqual(where, { status: 'UPLOADED' });
    return Array.from(f.rows.entries())
      .filter(([, row]) => row.status === where.status)
      .map(([docId]) => ({ id: docId }));
  };

  const recovered = await f.service().recoverPendingDocuments();
  assert.deepEqual(recovered, [id]);
  assert.deepEqual(f.calls, [id]);
  assert.equal(f.rows.get(id).status, 'READY');
  assert.equal(f.rows.get(second).status, 'READY');
  assert.equal(f.rows.get(processingId).status, 'PROCESSING');
});

test('logs documentId, httpStatus and allowlisted errorCode without leaking raw error body', async t => {
  const f = await fixture(t);
  const secret = 'AIza_SECRET_PATH_DO_NOT_LOG';
  const client = createAIServiceClient({
    baseUrl: 'http://example.invalid',
    timeoutMs: 100,
    fetch: async () => new Response(
      JSON.stringify({ error: { code: 'RAG_DB_ERROR', message: secret } }),
      { status: 503, headers: { 'Content-Type': 'application/json' } },
    ),
  });
  await f.service({ ingest: client.ingestDocument }).processDocumentIngestion(id);
  assert.equal(f.rows.get(id).status, 'FAILED');
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].documentId, id);
  assert.equal(f.events[0].code, 'HTTP_5XX');
  assert.equal(f.events[0].httpStatus, 503);
  assert.equal(f.events[0].errorCode, 'RAG_DB_ERROR');
  assert.ok(Number.isInteger(f.events[0].durationMs) && f.events[0].durationMs >= 0);
  assert.equal(JSON.stringify(f.events).includes(secret), false);
});

test('falls back to HTTP_5XX with httpStatus when error body is malformed or code is unknown', async t => {
  for (const raw of ['{not-json', JSON.stringify({ error: { code: 'NON_CONTRACT_CODE', message: 'secret' } })]) {
    const f = await fixture(t);
    const client = createAIServiceClient({
      baseUrl: 'http://example.invalid',
      timeoutMs: 100,
      fetch: async () => new Response(raw, { status: 503 }),
    });
    await f.service({ ingest: client.ingestDocument }).processDocumentIngestion(id);
    assert.equal(f.rows.get(id).status, 'FAILED');
    assert.equal(f.events.length, 1);
    assert.equal(f.events[0].documentId, id);
    assert.equal(f.events[0].code, 'HTTP_5XX');
    assert.equal(f.events[0].httpStatus, 503);
    assert.equal(f.events[0].errorCode, undefined);
    assert.ok(Number.isInteger(f.events[0].durationMs) && f.events[0].durationMs >= 0);
  }
});

test('startup recovery checks AI /health up to 3 times spaced 5s; skips when unhealthy and keeps UPLOADED', async t => {
  const f = await fixture(t, [id, second]);
  f.document.findMany = async () => [{ id }, { id: second }];

  const slept = [];
  let healthCalls = 0;
  const recovered = await f.service({
    checkHealth: async () => { healthCalls++; return false; },
    sleep: async ms => { slept.push(ms); },
  }).recoverPendingDocuments();

  assert.deepEqual(recovered, []);
  assert.equal(healthCalls, 3);
  assert.deepEqual(slept, [5000, 5000]);
  assert.equal(f.calls.length, 0);
  assert.equal(f.rows.get(id).status, 'UPLOADED');
  assert.equal(f.rows.get(second).status, 'UPLOADED');
  assert.deepEqual(f.events, [{ documentId: 'startup-recovery', code: 'AI_SERVICE_UNHEALTHY' }]);

  // Succeeds on 2nd health check attempt
  const slept2 = [];
  let hc2 = 0;
  const recovered2 = await f.service({
    checkHealth: async () => { hc2++; return hc2 === 2; },
    sleep: async ms => { slept2.push(ms); },
  }).recoverPendingDocuments();

  assert.equal(hc2, 2);
  assert.deepEqual(slept2, [5000]);
  assert.deepEqual(recovered2, [id, second]);
});

for (const [label, makeError] of [
  ['NETWORK_ERROR', () => { throw new Error('offline'); }],
  ['TIMEOUT', (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))],
  ['HTTP 429', () => new Response(JSON.stringify({ error: { code: 'LLM_RATE_LIMIT' } }), { status: 429 })],
  ['HTTP 503', () => new Response(JSON.stringify({ error: { code: 'LLM_UNAVAILABLE' } }), { status: 503 })],
]) {
  test(`startup recovery stops batch on ${label} and leaves unclaimed documents UPLOADED`, async t => {
    const third = '00000000-0000-4000-8000-000000000003';
    const f = await fixture(t, [id, second, third]);
    f.document.findMany = async () => [{ id }, { id: second }, { id: third }];

    let fetchCount = 0;
    const client = createAIServiceClient({
      baseUrl: 'http://example.invalid',
      timeoutMs: 20,
      fetch: async (url, init) => {
        fetchCount++;
        const body = JSON.parse(init.body);
        if (body.thesis_id === id) return Response.json(result(id));
        return makeError(url, init);
      },
    });

    const recovered = await f.service({ ingest: client.ingestDocument }).recoverPendingDocuments();
    // Chỉ trả ID thực sự phục hồi thành READY; dừng batch sau lỗi ở second -> third vẫn UPLOADED
    assert.deepEqual(recovered, [id]);
    assert.equal(fetchCount, 2);
    assert.equal(f.rows.get(id).status, 'READY');
    assert.equal(f.rows.get(second).status, 'FAILED');
    assert.equal(f.rows.get(third).status, 'UPLOADED');
    assert.ok(f.events.some(e => e.documentId === 'startup-recovery' && e.code === 'RECOVERY_BATCH_STOPPED'));
  });
}

test('startup recovery returns only IDs that reached READY (skips already-claimed and local failures)', async t => {
  const third = '00000000-0000-4000-8000-000000000003';
  const f = await fixture(t, [id, second, third]);
  // id -> missing PDF (local failure -> FAILED, batch continues); second -> already PROCESSING (skipped); third -> READY
  await rm(join(f.root, 'documents', id + '.pdf'));
  f.rows.get(second).status = 'PROCESSING';
  f.document.findMany = async () => [{ id }, { id: second }, { id: third }];

  const recovered = await f.service().recoverPendingDocuments();
  assert.deepEqual(recovered, [third]);
  assert.equal(f.rows.get(id).status, 'FAILED');
  assert.equal(f.rows.get(second).status, 'PROCESSING');
  assert.equal(f.rows.get(third).status, 'READY');
});

test('logs durationMs and documentId on success, marks downstreamOutcomeUnknown on TIMEOUT, and records errorCode on HTTP error', async t => {
  // 1) Success logging
  const fOk = await fixture(t);
  const successes = [];
  await fOk.service({ onSuccess: ev => successes.push(ev) }).processDocumentIngestion(id);
  assert.equal(successes.length, 1);
  assert.equal(successes[0].documentId, id);
  assert.equal(successes[0].status, 'READY');
  assert.equal(typeof successes[0].durationMs, 'number');
  assert.ok(successes[0].durationMs >= 0);

  // 2) TIMEOUT records downstreamOutcomeUnknown=true, durationMs, marks FAILED without retry or auto-READY
  const fTimeout = await fixture(t);
  let timeoutCalls = 0;
  const timeoutClient = createAIServiceClient({
    baseUrl: 'http://example.invalid',
    timeoutMs: 25,
    fetch: async (_, { signal }) => {
      timeoutCalls++;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  await fTimeout.service({ ingest: timeoutClient.ingestDocument }).processDocumentIngestion(id);
  assert.equal(timeoutCalls, 1);
  assert.equal(fTimeout.rows.get(id).status, 'FAILED');
  assert.equal(fTimeout.events.length, 1);
  assert.equal(fTimeout.events[0].documentId, id);
  assert.equal(fTimeout.events[0].code, 'TIMEOUT');
  assert.equal(fTimeout.events[0].downstreamOutcomeUnknown, true);
  assert.equal(typeof fTimeout.events[0].durationMs, 'number');
  assert.ok(fTimeout.events[0].durationMs >= 0);

  // 3) HTTP 503 error records errorCode and durationMs without downstreamOutcomeUnknown
  const fHttp = await fixture(t);
  const httpClient = createAIServiceClient({
    baseUrl: 'http://example.invalid',
    timeoutMs: 200,
    fetch: async () => new Response(JSON.stringify({ error: { code: 'LLM_UNAVAILABLE', message: 'secret' } }), { status: 503 }),
  });
  await fHttp.service({ ingest: httpClient.ingestDocument }).processDocumentIngestion(id);
  assert.equal(fHttp.rows.get(id).status, 'FAILED');
  assert.equal(fHttp.events.length, 1);
  assert.equal(fHttp.events[0].documentId, id);
  assert.equal(fHttp.events[0].code, 'HTTP_5XX');
  assert.equal(fHttp.events[0].httpStatus, 503);
  assert.equal(fHttp.events[0].errorCode, 'LLM_UNAVAILABLE');
  assert.equal(fHttp.events[0].downstreamOutcomeUnknown, undefined);
  assert.equal(typeof fHttp.events[0].durationMs, 'number');
  assert.equal(JSON.stringify(fHttp.events[0]).includes('secret'), false);
});

test('invalid AI_SERVICE_INGEST_TIMEOUT_MS="300s" fails fast with CONFIGURATION_ERROR without claiming or failing 2 UPLOADED documents', async t => {
  const prev = process.env.AI_SERVICE_INGEST_TIMEOUT_MS;
  t.after(() => {
    if (prev === undefined) delete process.env.AI_SERVICE_INGEST_TIMEOUT_MS;
    else process.env.AI_SERVICE_INGEST_TIMEOUT_MS = prev;
  });

  process.env.AI_SERVICE_INGEST_TIMEOUT_MS = '300s';
  const f = await fixture(t, [id, second]);
  f.document.findMany = async () => [{ id }, { id: second }];

  let fetchCalls = 0;
  const envClient = createAIServiceClient({
    baseUrl: 'http://example.invalid',
    fetch: async () => { fetchCalls++; return Response.json(result(id)); },
  });
  const s = f.service({ ingest: envClient.ingestDocument });

  await assert.rejects(
    s.recoverPendingDocuments(),
    err => err instanceof AIServiceError && err.code === 'CONFIGURATION_ERROR',
  );
  // Neither UPLOADED document was claimed or transitioned to FAILED, and ingest was never called
  assert.equal(fetchCalls, 0);
  assert.equal(f.operations.length, 0);
  assert.equal(f.rows.get(id).status, 'UPLOADED');
  assert.equal(f.rows.get(second).status, 'UPLOADED');

  // Explicit timeoutMs override on client still works even when env is invalid
  const explicitClient = createAIServiceClient({
    baseUrl: 'http://example.invalid',
    timeoutMs: 500,
    fetch: async (_, init) => {
      fetchCalls++;
      const body = JSON.parse(init.body);
      return Response.json(result(body.thesis_id));
    },
  });
  const recovered = await f.service({ ingest: explicitClient.ingestDocument }).recoverPendingDocuments();
  assert.deepEqual(recovered, [id, second]);
  assert.equal(fetchCalls, 2);
  assert.equal(f.rows.get(id).status, 'READY');
  assert.equal(f.rows.get(second).status, 'READY');
});
