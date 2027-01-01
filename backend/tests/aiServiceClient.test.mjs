import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AIServiceError,
  createAIServiceClient,
  DEFAULT_INGEST_TIMEOUT_MS,
  resolveIngestTimeoutMs,
} from '../dist/clients/aiServiceClient.js';
import {
  AssessmentError,
  createAssessmentApiClient,
} from '../dist/clients/assessmentApiClient.js';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const context = () => ({ thesis_id: id, field: 'Hệ thống', topic: 'Khóa luận',
  technologies: ['Python'], methodology: 'Thực nghiệm', key_objectives: ['Đánh giá'], summary: 'Tiếng Việt.' });
const payload = () => ({ thesis_id: id, status: 'READY', total_pages: 2, total_chunks: 3, domain_context: context() });
const response = value => new Response(JSON.stringify(value), { status: 200 });
const fails = code => error => error instanceof AIServiceError && error.code === code;

function clientWith(fetch, options = {}) {
  return createAIServiceClient({ baseUrl: 'http://example.invalid/', timeoutMs: 500, fetch, ...options });
}

test('sends one JSON POST to the normalized endpoint and returns validated data', async () => {
  const calls = [];
  const client = clientWith(async (...args) => { calls.push(args); return response(payload()); });
  assert.deepEqual(await client.ingestDocument(id, '/shared/doc.pdf'), payload());
  assert.equal(calls.length, 1);
  const [url, init] = calls[0];
  assert.equal(url, 'http://example.invalid/rag/ingest');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.redirect, 'manual');
  assert.deepEqual(JSON.parse(init.body), { thesis_id: id, file_path: '/shared/doc.pdf' });
});

test('missing and invalid configuration fail before fetching', async () => {
  const previous = process.env.AI_SERVICE_URL;
  delete process.env.AI_SERVICE_URL;
  let calls = 0;
  const fetch = async () => { calls++; return response(payload()); };
  try {
    for (const baseUrl of [undefined, '', 'not a URL', 'file:///tmp/test']) {
      await assert.rejects(createAIServiceClient({ baseUrl, fetch }).ingestDocument(id, '/doc.pdf'), fails('CONFIGURATION_ERROR'));
    }
    assert.equal(calls, 0);
  } finally {
    if (previous === undefined) delete process.env.AI_SERVICE_URL;
    else process.env.AI_SERVICE_URL = previous;
  }
});

test('network error and redirects do not retry', async () => {
  for (const [result, code] of [[() => { throw new Error('offline'); }, 'NETWORK_ERROR'],
    [() => new Response(null, { status: 307, headers: { Location: '/elsewhere' } }), 'HTTP_ERROR']]) {
    let calls = 0;
    const client = clientWith(async () => { calls++; return result(); });
    await assert.rejects(client.ingestDocument(id, '/doc.pdf'), fails(code));
    assert.equal(calls, 1);
  }
});

for (const status of [400, 404, 422, 500, 503]) {
  test(`HTTP ${status} is classified without retry`, async () => {
    let calls = 0;
    const client = clientWith(async () => { calls++; return new Response('', { status }); });
    await assert.rejects(client.ingestDocument(id, '/doc.pdf'), error =>
      error.code === (status < 500 ? 'HTTP_4XX' : 'HTTP_5XX') &&
      error.httpStatus === status &&
      error.errorCode === undefined);
    assert.equal(calls, 1);
  });
}

for (const [status, contractCode, expectedCode] of [
  [422, 'INVALID_PDF', 'HTTP_4XX'],
  [429, 'LLM_RATE_LIMIT', 'HTTP_4XX'],
  [503, 'RAG_DB_ERROR', 'HTTP_5XX'],
  [503, 'LLM_UNAVAILABLE', 'HTTP_5XX'],
  [504, 'LLM_TIMEOUT', 'HTTP_5XX'],
]) {
  test(`HTTP ${status} extracts allowlisted RAG contract error.code ${contractCode}`, async () => {
    const body = JSON.stringify({ error: { code: contractCode, message: 'secret_do_not_copy' } });
    const client = clientWith(async () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } }));
    await assert.rejects(client.ingestDocument(id, '/doc.pdf'), error =>
      error.code === expectedCode &&
      error.httpStatus === status &&
      error.errorCode === contractCode &&
      !error.message.includes('secret_do_not_copy'));
  });
}

test('HTTP error ignores non-contract error.code and malformed JSON body', async () => {
  for (const raw of [
    JSON.stringify({ error: { code: 'UNKNOWN_SECRET_CODE', message: 'secret' } }),
    '{broken-json',
    '<html>503</html>',
  ]) {
    const client = clientWith(async () => new Response(raw, { status: 503 }));
    await assert.rejects(client.ingestDocument(id, '/doc.pdf'), error =>
      error.code === 'HTTP_5XX' && error.httpStatus === 503 && error.errorCode === undefined);
  }
});

function waitForAbort(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}
for (const phase of ['headers', 'body']) {
  test(`timeout covers ${phase}`, async () => {
    let calls = 0;
    const client = clientWith(async (_, { signal }) => {
      calls++;
      if (phase === 'headers') return waitForAbort(signal);
      return { ok: true, json: () => waitForAbort(signal) };
    }, { timeoutMs: 20 });
    await assert.rejects(client.ingestDocument(id, '/doc.pdf'), fails('TIMEOUT'));
    assert.equal(calls, 1);
  });
}

test('invalid JSON is classified', async () => {
  await assert.rejects(clientWith(async () => new Response('{')).ingestDocument(id, '/doc.pdf'), fails('INVALID_JSON'));
});

for (const [name, mutate, code] of [
  ['null', () => null, 'INVALID_RESPONSE'],
  ['status', p => ({ ...p, status: 'PROCESSING' }), 'INVALID_RESPONSE'],
  ['id mismatch', p => ({ ...p, thesis_id: other }), 'THESIS_ID_MISMATCH'],
  ['context id mismatch', p => ({ ...p, domain_context: { ...p.domain_context, thesis_id: other } }), 'THESIS_ID_MISMATCH'],
  ...[-1, 0, 1.5, '2', 2147483648].map(v => [`pages ${v}`, p => ({ ...p, total_pages: v }), 'INVALID_RESPONSE']),
  ...[-1, 0, 1.5, '2'].map(v => [`chunks ${v}`, p => ({ ...p, total_chunks: v }), 'INVALID_RESPONSE']),
  ['null context', p => ({ ...p, domain_context: null }), 'INVALID_DOMAIN_CONTEXT'],
  ['missing context', p => { delete p.domain_context; return p; }, 'INVALID_DOMAIN_CONTEXT'],
]) {
  test(`rejects ${name}`, async () => {
    await assert.rejects(clientWith(async () => response(mutate(payload()))).ingestDocument(id, '/doc.pdf'), fails(code));
  });
}

for (const key of Object.keys(context())) {
  for (const kind of ['missing', 'null', 'wrong type']) {
    test(`context ${key}: ${kind}`, async () => {
      const p = payload();
      if (kind === 'missing') delete p.domain_context[key];
      else p.domain_context[key] = kind === 'null' ? null : 123;
      await assert.rejects(clientWith(async () => response(p)).ingestDocument(id, '/doc.pdf'), fails('INVALID_DOMAIN_CONTEXT'));
    });
  }
}

for (const key of ['technologies', 'key_objectives']) {
  test(`rejects non-string entries in ${key}`, async () => {
    const p = payload(); p.domain_context[key] = ['valid', 1];
    await assert.rejects(clientWith(async () => response(p)).ingestDocument(id, '/doc.pdf'), fails('INVALID_DOMAIN_CONTEXT'));
  });
}
test('accepts empty strings and arrays and preserves Unicode', async () => {
  const p = payload();
  Object.assign(p.domain_context, { field: '', topic: 'Đề tài tiếng Việt', technologies: [], methodology: '', key_objectives: [], summary: '' });
  assert.deepEqual((await clientWith(async () => response(p)).ingestDocument(id, '/doc.pdf')).domain_context, p.domain_context);
});

for (const thesis_id of ['invalid', '00000000-0000-0000-0000-000000000000']) {
  test(`rejects invalid context UUID ${thesis_id}`, async () => {
    const p = payload();
    p.domain_context.thesis_id = thesis_id;
    await assert.rejects(clientWith(async () => response(p)).ingestDocument(id, '/doc.pdf'), fails('INVALID_DOMAIN_CONTEXT'));
  });
}

test('checkHealth sends GET /health and returns true only on 200 status=ok', async () => {
  const urls = [];
  const okClient = clientWith(async (url, init) => {
    urls.push({ url, method: init.method });
    return new Response(JSON.stringify({ status: 'ok', service: 'ai-service' }), { status: 200 });
  });
  assert.equal(await okClient.checkHealth(100), true);
  assert.deepEqual(urls, [{ url: 'http://example.invalid/health', method: 'GET' }]);

  for (const fn of [
    async () => new Response(JSON.stringify({ status: 'degraded' }), { status: 200 }),
    async () => new Response('', { status: 503 }),
    async () => { throw new Error('offline'); },
    async (_, { signal }) => waitForAbort(signal),
  ]) {
    assert.equal(await clientWith(fn).checkHealth(20), false);
  }
});

test('AI_SERVICE_INGEST_TIMEOUT_MS resolves default 600000, valid env, explicit override, and rejects invalid values', async t => {
  const prev = process.env.AI_SERVICE_INGEST_TIMEOUT_MS;
  t.after(() => {
    if (prev === undefined) delete process.env.AI_SERVICE_INGEST_TIMEOUT_MS;
    else process.env.AI_SERVICE_INGEST_TIMEOUT_MS = prev;
  });

  // Default 600000 when unset or blank
  delete process.env.AI_SERVICE_INGEST_TIMEOUT_MS;
  assert.equal(DEFAULT_INGEST_TIMEOUT_MS, 600_000);
  assert.equal(resolveIngestTimeoutMs(), 600_000);
  assert.equal(resolveIngestTimeoutMs(undefined, '   '), 600_000);

  // Valid env value
  process.env.AI_SERVICE_INGEST_TIMEOUT_MS = '420000';
  assert.equal(resolveIngestTimeoutMs(), 420_000);

  // Explicit timeoutMs takes precedence over env (even if env is invalid)
  process.env.AI_SERVICE_INGEST_TIMEOUT_MS = 'not-a-number';
  assert.equal(resolveIngestTimeoutMs(1500), 1500);
  const okClient = createAIServiceClient({
    baseUrl: 'http://example.invalid',
    timeoutMs: 1500,
    fetch: async () => response(payload()),
  });
  assert.equal((await okClient.ingestDocument(id, '/doc.pdf')).status, 'READY');

  // Invalid env values fail with CONFIGURATION_ERROR before fetch
  let fetchCalls = 0;
  const envClient = createAIServiceClient({
    baseUrl: 'http://example.invalid',
    fetch: async () => { fetchCalls++; return response(payload()); },
  });
  for (const badEnv of ['0', '-500', '12.5', 'abc', '2147483648', '100ms']) {
    process.env.AI_SERVICE_INGEST_TIMEOUT_MS = badEnv;
    assert.throws(() => resolveIngestTimeoutMs(), fails('CONFIGURATION_ERROR'));
    await assert.rejects(envClient.ingestDocument(id, '/doc.pdf'), fails('CONFIGURATION_ERROR'));
  }
  assert.equal(fetchCalls, 0);

  // Invalid explicit timeoutMs values fail with CONFIGURATION_ERROR
  delete process.env.AI_SERVICE_INGEST_TIMEOUT_MS;
  for (const badExplicit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648]) {
    assert.throws(() => resolveIngestTimeoutMs(badExplicit), fails('CONFIGURATION_ERROR'));
  }
});

test('assessmentApiClient rejects duplicate evidence_turns within a dimension while allowing shared turns across dimensions', async () => {
  const req = {
    session_id: id,
    thesis_id: other,
    transcript: [{ turn_index: 1, agent_role: 'RESEARCH_AGENT', question: 'Q1', answer: 'A1' }],
  };
  const makeDims = d1Turns => Object.fromEntries(
    ['D1', 'D2', 'D3', 'D4', 'D5'].map(k => [
      k,
      { score: 3, evidence_turns: k === 'D1' ? d1Turns : [1], rationale: 'OK' },
    ]),
  );
  const body = d1Turns => ({
    session_id: id,
    scorer_type: 'AI_PRE_HITL',
    dimensions: makeDims(d1Turns),
    overall_feedback: 'Good',
  });

  const dupClient = createAssessmentApiClient({
    baseUrl: 'http://example.invalid',
    fetch: async () => response(body([1, 1])),
  });
  await assert.rejects(
    dupClient.evaluate(req),
    err => err instanceof AssessmentError && err.code === 'INVALID_RESPONSE',
  );

  // Same turn_index across different dimensions (D1..D5 all using [1]) remains valid
  const okClient = createAssessmentApiClient({
    baseUrl: 'http://example.invalid',
    fetch: async () => response(body([1])),
  });
  const result = await okClient.evaluate(req);
  assert.deepEqual(result.dimensions.D1.evidence_turns, [1]);
  assert.deepEqual(result.dimensions.D2.evidence_turns, [1]);
});
