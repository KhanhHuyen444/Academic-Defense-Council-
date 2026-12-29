import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDefenseApiClient, DefenseApiError } from '../dist/clients/defenseApiClient.js';

const sessionId = '10000000-0000-4000-8000-000000000001';
const thesisId = '20000000-0000-4000-8000-000000000001';
const otherId = '99999999-9999-4999-8999-999999999999';
const turn1Id = '30000000-0000-4000-8000-000000000001';
const turn2Id = '30000000-0000-4000-8000-000000000002';
const chunk1Id = '40000000-0000-4000-8000-000000000001';
const chunk2Id = '40000000-0000-4000-8000-000000000002';
const callStartId = '50000000-0000-4000-8000-000000000001';
const callClsId = '50000000-0000-4000-8000-000000000002';
const callRetryId = '50000000-0000-4000-8000-000000000003';
const callQ2Id = '50000000-0000-4000-8000-000000000004';

const domainContext = (tid = thesisId) => ({
  thesis_id: tid,
  field: 'Hệ thống thông tin quản lý',
  topic: 'Dự báo nhu cầu tồn kho bằng XGBoost',
  technologies: ['FastAPI', 'PostgreSQL', 'XGBoost'],
  methodology: 'Design Science Research',
  key_objectives: ['Giảm sai lệch tồn kho'],
  summary: 'Tóm tắt khóa luận hợp lệ.',
});

const startRequest = () => ({
  session_id: sessionId,
  thesis_id: thesisId,
  condition: 'C',
  max_followups_per_topic: 3,
  domain_context: domainContext(),
});

const startPayload = () => ({
  session_id: sessionId,
  turn_id: turn1Id,
  turn_index: 1,
  agent_role: 'RESEARCH_AGENT',
  strategy: 'OPENING',
  raw_ai_question: 'Mục tiêu nghiên cứu cốt lõi của đề tài là gì?',
  evidence_chunks: [
    { chunk_id: chunk1Id, page_number: 3, snippet: 'Giảm sai lệch dữ liệu tồn kho' },
  ],
  tech_log: {
    call_id: callStartId,
    model_name: 'gemini-3.5-flash-lite',
    input_tokens: null,
    output_tokens: null,
    latency_ms: 1120,
  },
  tech_logs: [
    {
      call_id: callStartId,
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: null,
      output_tokens: null,
      latency_ms: 1120,
      phase: 'QUESTION_GENERATION',
      attempt: 1,
      status: 'SUCCESS',
      error_code: null,
      agent_role: 'RESEARCH_AGENT',
      strategy: 'OPENING',
    },
  ],
  state_snapshot: {
    schema_version: 1,
    current_turn_id: turn1Id,
    state: {
      session_id: sessionId,
      thesis_id: thesisId,
      condition: 'C',
      turn_index: 1,
      current_topic: 'research_problem',
      current_agent: 'RESEARCH_AGENT',
      followups_on_current_topic: 0,
      max_followups_per_topic: 3,
      covered_topics: [],
      asked_topics: ['research_problem'],
      resolved_topics: [],
      unresolved_issues: [],
      history: [
        {
          turn_id: turn1Id,
          turn_index: 1,
          agent_role: 'RESEARCH_AGENT',
          strategy: 'OPENING',
          raw_ai_question: 'Mục tiêu nghiên cứu cốt lõi của đề tài là gì?',
          student_answer: null,
          evidence_chunks: [
            { chunk_id: chunk1Id, page_number: 3, snippet: 'Giảm sai lệch dữ liệu tồn kho' },
          ],
        },
      ],
      domain_context: domainContext(),
      last_retrieved_chunks: [
        {
          chunk_id: chunk1Id,
          page_number: 3,
          content: 'Giảm sai lệch dữ liệu tồn kho bằng đối soát mã vạch.',
          score: 0.85,
        },
      ],
      last_retrieval_query: 'vấn đề nghiên cứu tồn kho',
    },
  },
});

const respondRequest = (snapshot = startPayload().state_snapshot) => ({
  session_id: sessionId,
  thesis_id: thesisId,
  turn_id: turn1Id,
  student_answer: 'Hệ thống giúp giảm sai lệch dữ liệu tồn kho.',
  input_mode: 'CHAT',
  state_snapshot: snapshot,
});

const respondPayload = () => ({
  session_id: sessionId,
  next_turn_id: turn2Id,
  turn_index: 2,
  should_end_session: false,
  answer_assessment: 'M2_PARTIAL',
  strategy: 'CLARIFY',
  agent_role: 'RESEARCH_AGENT',
  raw_ai_question: 'Em hãy làm rõ cơ chế đối soát mã vạch cụ thể như thế nào?',
  evidence_chunks: [
    { chunk_id: chunk2Id, page_number: 5, snippet: 'đối soát mã vạch định kỳ hằng tuần' },
  ],
  tech_log: {
    call_id: callQ2Id,
    model_name: 'gemini-3.5-flash-lite',
    input_tokens: 980,
    output_tokens: 72,
    latency_ms: 1450,
  },
  tech_logs: [
    {
      call_id: callClsId,
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: 710,
      output_tokens: 54,
      latency_ms: 820,
      phase: 'ANSWER_CLASSIFICATION',
      attempt: 1,
      status: 'SUCCESS',
      error_code: null,
      agent_role: null,
      strategy: null,
    },
    {
      call_id: callRetryId,
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: null,
      output_tokens: null,
      latency_ms: 150,
      phase: 'QUESTION_GENERATION',
      attempt: 1,
      status: 'FAILED',
      error_code: 'LLM_RATE_LIMIT',
      agent_role: 'RESEARCH_AGENT',
      strategy: 'CLARIFY',
    },
    {
      call_id: callQ2Id,
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: 980,
      output_tokens: 72,
      latency_ms: 1450,
      phase: 'QUESTION_GENERATION',
      attempt: 2,
      status: 'SUCCESS',
      error_code: null,
      agent_role: 'RESEARCH_AGENT',
      strategy: 'CLARIFY',
    },
  ],
  state_snapshot: {
    schema_version: 1,
    current_turn_id: turn2Id,
    state: {
      session_id: sessionId,
      thesis_id: thesisId,
      condition: 'C',
      turn_index: 2,
      current_topic: 'research_problem',
      current_agent: 'RESEARCH_AGENT',
      followups_on_current_topic: 1,
      max_followups_per_topic: 3,
      covered_topics: [],
      asked_topics: ['research_problem'],
      resolved_topics: [],
      unresolved_issues: ['[research_problem] cơ chế đối soát mã vạch'],
      history: [
        {
          turn_id: turn1Id,
          turn_index: 1,
          agent_role: 'RESEARCH_AGENT',
          strategy: 'OPENING',
          raw_ai_question: 'Mục tiêu nghiên cứu cốt lõi của đề tài là gì?',
          student_answer: 'Hệ thống giúp giảm sai lệch dữ liệu tồn kho.',
          evidence_chunks: [
            { chunk_id: chunk1Id, page_number: 3, snippet: 'Giảm sai lệch dữ liệu tồn kho' },
          ],
        },
        {
          turn_id: turn2Id,
          turn_index: 2,
          agent_role: 'RESEARCH_AGENT',
          strategy: 'CLARIFY',
          raw_ai_question: 'Em hãy làm rõ cơ chế đối soát mã vạch cụ thể như thế nào?',
          student_answer: null,
          evidence_chunks: [
            { chunk_id: chunk2Id, page_number: 5, snippet: 'đối soát mã vạch định kỳ hằng tuần' },
          ],
        },
      ],
      domain_context: domainContext(),
      last_retrieved_chunks: [
        {
          chunk_id: chunk2Id,
          page_number: 5,
          content: 'Hệ thống triển khai đối soát mã vạch định kỳ hằng tuần.',
          score: 0.91,
        },
      ],
      last_retrieval_query: 'chi tiết cơ chế đối soát mã vạch',
    },
  },
});

const fails = code => err => err instanceof DefenseApiError && err.code === code;

function clientWith(fetch, options = {}) {
  return createDefenseApiClient({ baseUrl: 'http://example.invalid/', timeoutMs: 500, fetch, ...options });
}

function waitForAbort(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

test('startDefense sends single POST /defense/start and preserves full state_snapshot & nullable tokens', async () => {
  const calls = [];
  const expected = startPayload();
  const client = clientWith(async (url, init) => {
    calls.push({ url, init });
    return Response.json(expected);
  });

  const res = await client.startDefense(startRequest());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://example.invalid/defense/start');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.deepEqual(res, expected);
  assert.equal(res.tech_log.input_tokens, null);
  assert.equal(res.state_snapshot.state.last_retrieval_query, 'vấn đề nghiên cứu tồn kho');
  assert.equal(res.state_snapshot.state.last_retrieved_chunks.length, 1);
});

test('respondDefense sends single POST /defense/respond and validates multi-attempt tech_logs', async () => {
  const calls = [];
  const expected = respondPayload();
  const client = clientWith(async (url, init) => {
    calls.push({ url, init });
    return Response.json(expected);
  });

  const res = await client.respondDefense(respondRequest());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://example.invalid/defense/respond');
  assert.equal(res.should_end_session, false);
  assert.equal(res.answer_assessment, 'M2_PARTIAL');
  assert.equal(res.tech_logs.length, 3);
  assert.deepEqual(res, expected);
});

test('rejects invalid requests before fetch', async () => {
  let calls = 0;
  const client = clientWith(async () => { calls++; return Response.json(startPayload()); });

  await assert.rejects(client.startDefense({ ...startRequest(), session_id: '00000000-0000-0000-0000-000000000000' }), fails('INVALID_REQUEST'));
  await assert.rejects(client.startDefense({ ...startRequest(), condition: 'A' }), fails('INVALID_REQUEST'));
  await assert.rejects(client.startDefense({ ...startRequest(), max_followups_per_topic: 4 }), fails('INVALID_REQUEST'));
  await assert.rejects(client.respondDefense({ ...respondRequest(), student_answer: '   ' }), fails('INVALID_REQUEST'));
  await assert.rejects(client.respondDefense({ ...respondRequest(), turn_id: otherId }), fails('INVALID_REQUEST'));
  assert.equal(calls, 0);
});

test('rejects ID mismatches on start and respond', async () => {
  const badStartSession = startPayload();
  badStartSession.session_id = otherId;
  await assert.rejects(
    clientWith(async () => Response.json(badStartSession)).startDefense(startRequest()),
    fails('ID_MISMATCH'),
  );

  const badStateThesis = startPayload();
  badStateThesis.state_snapshot.state.thesis_id = otherId;
  await assert.rejects(
    clientWith(async () => Response.json(badStateThesis)).startDefense(startRequest()),
    fails('ID_MISMATCH'),
  );

  const sameTurnResp = respondPayload();
  sameTurnResp.next_turn_id = turn1Id;
  await assert.rejects(
    clientWith(async () => Response.json(sameTurnResp)).respondDefense(respondRequest()),
    fails('ID_MISMATCH'),
  );
});

test('rejects invalid state_snapshot, history errors, and should_end_session=true', async () => {
  for (const mutate of [
    p => { p.state_snapshot.schema_version = 2; },
    p => { delete p.state_snapshot.state.last_retrieval_query; },
    p => { p.state_snapshot.state.current_turn_id = otherId; p.state_snapshot.current_turn_id = otherId; },
    p => { p.state_snapshot.state.history[0].student_answer = null; },
    p => { p.state_snapshot.state.history[1].student_answer = 'unexpected answer'; },
    p => { p.state_snapshot.state.history[1].turn_id = turn1Id; p.state_snapshot.current_turn_id = turn1Id; },
    p => { p.state_snapshot.state.turn_index = 99; },
  ]) {
    const p = respondPayload();
    mutate(p);
    await assert.rejects(
      clientWith(async () => Response.json(p)).respondDefense(respondRequest()),
      fails('INVALID_STATE_SNAPSHOT'),
    );
  }

  const ended = respondPayload();
  ended.should_end_session = true;
  await assert.rejects(
    clientWith(async () => Response.json(ended)).respondDefense(respondRequest()),
    fails('INVALID_RESPONSE'),
  );
});

test('rejects invalid citations and mismatched chunk provenance', async () => {
  for (const mutate of [
    p => { p.evidence_chunks = []; },
    p => { p.evidence_chunks = [{ chunk_id: otherId, page_number: 3, snippet: 'x' }]; },
    p => { p.evidence_chunks = [{ chunk_id: chunk1Id, page_number: 99, snippet: 'Giảm sai lệch' }]; },
    p => { p.evidence_chunks = [{ chunk_id: chunk1Id, page_number: 3, snippet: '   ' }]; },
    // Response evidence_chunks không khớp latest history evidence_chunks
    p => {
      p.evidence_chunks = [{ chunk_id: chunk1Id, page_number: 3, snippet: 'đối soát mã vạch' }];
    },
    // Snippet bịa đặt không có trong retrieved chunk content
    p => {
      const fake = [{ chunk_id: chunk1Id, page_number: 3, snippet: 'nội dung bịa đặt không tồn tại' }];
      p.evidence_chunks = fake;
      p.state_snapshot.state.history[0].evidence_chunks = fake;
    },
  ]) {
    const p = startPayload();
    mutate(p);
    await assert.rejects(
      clientWith(async () => Response.json(p)).startDefense(startRequest()),
      fails('INVALID_CITATION'),
    );
  }

  // Whitespace normalization & Python PII sanitization compatibility -> MUST PASS
  const pSanitized = startPayload();
  pSanitized.state_snapshot.state.last_retrieved_chunks[0].content =
    'Sinh viên thực hiện: Nguyễn Thái Bình\nEmail: binh@example.com\nGiảm   sai lệch\ndữ liệu tồn kho.';
  const sanitizedEv = [
    { chunk_id: chunk1Id, page_number: 3, snippet: 'Sinh viên thực hiện: [ĐÃ ẨN ĐỊNH DANH] Email: [ĐÃ ẨN EMAIL] Giảm sai lệch dữ liệu tồn kho.' },
  ];
  pSanitized.evidence_chunks = sanitizedEv;
  pSanitized.state_snapshot.state.history[0].evidence_chunks = sanitizedEv;
  const ok = await clientWith(async () => Response.json(pSanitized)).startDefense(startRequest());
  assert.deepEqual(ok.evidence_chunks, sanitizedEv);

  // Reject raw PII that was masked before sending to LLM
  const pRawPii = startPayload();
  pRawPii.state_snapshot.state.last_retrieved_chunks[0].content =
    'Sinh viên thực hiện: Nguyễn Thái Bình\nEmail: binh@example.com\nGiảm sai lệch tồn kho.';
  const rawPiiEv = [{ chunk_id: chunk1Id, page_number: 3, snippet: 'Sinh viên thực hiện: Nguyễn Thái Bình' }];
  pRawPii.evidence_chunks = rawPiiEv;
  pRawPii.state_snapshot.state.history[0].evidence_chunks = rawPiiEv;
  await assert.rejects(
    clientWith(async () => Response.json(pRawPii)).startDefense(startRequest()),
    fails('INVALID_CITATION'),
  );

  // Reject snippet truncated beyond 700 Unicode code points
  const pTruncated = startPayload();
  const unicodePrefix = 'Đề tài nghiên cứu hệ thống dự báo tồn kho bán lẻ. '.repeat(15); // 750 code points (> 700)
  pTruncated.state_snapshot.state.last_retrieved_chunks[0].content =
    unicodePrefix + 'ĐOẠN_NẰM_NGOÀI_700_KÝ_TỰ';
  const outsideEv = [{ chunk_id: chunk1Id, page_number: 3, snippet: 'ĐOẠN_NẰM_NGOÀI_700_KÝ_TỰ' }];
  pTruncated.evidence_chunks = outsideEv;
  pTruncated.state_snapshot.state.history[0].evidence_chunks = outsideEv;
  await assert.rejects(
    clientWith(async () => Response.json(pTruncated)).startDefense(startRequest()),
    fails('INVALID_CITATION'),
  );

  // Reject citation referencing chunk ranked #5 (outside top-4 by score)
  const rank5Id = '40000000-0000-4000-8000-000000000005';
  const pRank5 = startPayload();
  pRank5.state_snapshot.state.last_retrieved_chunks = [
    { chunk_id: '40000000-0000-4000-8000-000000000001', page_number: 1, content: 'Top 1 chunk', score: 0.95 },
    { chunk_id: '40000000-0000-4000-8000-000000000002', page_number: 2, content: 'Top 2 chunk', score: 0.90 },
    { chunk_id: '40000000-0000-4000-8000-000000000003', page_number: 3, content: 'Top 3 chunk', score: 0.85 },
    { chunk_id: '40000000-0000-4000-8000-000000000004', page_number: 4, content: 'Top 4 chunk', score: 0.80 },
    { chunk_id: rank5Id, page_number: 5, content: 'Rank 5 chunk excluded from prompt', score: 0.40 },
  ];
  const rank5Ev = [{ chunk_id: rank5Id, page_number: 5, snippet: 'Rank 5 chunk excluded from prompt' }];
  pRank5.evidence_chunks = rank5Ev;
  pRank5.state_snapshot.state.history[0].evidence_chunks = rank5Ev;
  await assert.rejects(
    clientWith(async () => Response.json(pRank5)).startDefense(startRequest()),
    fails('INVALID_CITATION'),
  );
});

test('rejects mutated history, wrong pending answer, and changed domain_context or max_followups_per_topic', async () => {
  // Start mutates domain_context or max_followups_per_topic
  for (const mutate of [
    p => { p.state_snapshot.state.max_followups_per_topic = 2; },
    p => { p.state_snapshot.state.domain_context.topic = 'Đề tài bị sửa'; },
  ]) {
    const p = startPayload();
    mutate(p);
    await assert.rejects(
      clientWith(async () => Response.json(p)).startDefense(startRequest()),
      fails('INVALID_STATE_SNAPSHOT'),
    );
  }

  // Respond mutates prior turn, sets wrong student_answer, or alters domain_context/max_followups
  for (const mutate of [
    p => { p.state_snapshot.state.history[0].raw_ai_question = 'Câu hỏi cũ bị sửa?'; },
    p => { p.state_snapshot.state.history[0].agent_role = 'METHOD_AGENT'; },
    p => { p.state_snapshot.state.history[0].strategy = 'PROBE'; },
    p => { p.state_snapshot.state.history[0].evidence_chunks[0].snippet = 'snippet cũ bị sửa'; },
    p => { p.state_snapshot.state.history[0].student_answer = 'Câu trả lời bị sửa khác request'; },
    p => { p.state_snapshot.state.max_followups_per_topic = 2; },
    p => { p.state_snapshot.state.domain_context.summary = 'Tóm tắt bị sửa'; },
  ]) {
    const p = respondPayload();
    mutate(p);
    await assert.rejects(
      clientWith(async () => Response.json(p)).respondDefense(respondRequest()),
      fails('INVALID_STATE_SNAPSHOT'),
    );
  }
});

test('rejects duplicate call_id and inconsistent tech_log/tech_logs', async () => {
  const dup = respondPayload();
  dup.tech_logs.push({ ...dup.tech_logs[0] });
  await assert.rejects(
    clientWith(async () => Response.json(dup)).respondDefense(respondRequest()),
    fails('INVALID_TECH_LOG'),
  );

  const missingCls = respondPayload();
  missingCls.tech_logs = [missingCls.tech_logs[2]];
  await assert.rejects(
    clientWith(async () => Response.json(missingCls)).respondDefense(respondRequest()),
    fails('INVALID_TECH_LOG'),
  );

  const orphanTechLog = startPayload();
  orphanTechLog.tech_log.call_id = otherId;
  await assert.rejects(
    clientWith(async () => Response.json(orphanTechLog)).startDefense(startRequest()),
    fails('INVALID_TECH_LOG'),
  );

  // tech_log must match tech_logs entry with same call_id on model_name, tokens and latency_ms
  for (const patch of [
    { model_name: 'other-model' },
    { input_tokens: 9999 },
    { output_tokens: 9999 },
    { latency_ms: 9999 },
  ]) {
    const p = respondPayload();
    Object.assign(p.tech_log, patch);
    await assert.rejects(
      clientWith(async () => Response.json(p)).respondDefense(respondRequest()),
      fails('INVALID_TECH_LOG'),
    );
  }
});

test('classifies timeout, network, redirect and invalid JSON without retry', async () => {
  for (const [fn, code] of [
    [(_, { signal }) => waitForAbort(signal), 'TIMEOUT'],
    [(_, { signal }) => ({ ok: true, json: () => waitForAbort(signal) }), 'TIMEOUT'],
    [() => { throw new Error('offline'); }, 'NETWORK_ERROR'],
    [() => new Response(null, { status: 307, headers: { Location: '/other' } }), 'HTTP_ERROR'],
    [() => new Response('{broken'), 'INVALID_JSON'],
  ]) {
    let calls = 0;
    const client = clientWith(async (...args) => { calls++; return fn(...args); }, { timeoutMs: 25 });
    await assert.rejects(client.startDefense(startRequest()), fails(code));
    assert.equal(calls, 1);
  }
});

test('HTTP errors preserve httpStatus, allowlisted error.code and deduplicated tech_logs without leaking secrets', async () => {
  const secret = 'AIza_SECRET_PROMPT_LEAK_CHECK';
  const errBody = {
    error: { code: 'LLM_TIMEOUT', message: secret },
    tech_logs: [
      {
        call_id: callClsId,
        model_name: 'gemini-3.5-flash-lite',
        input_tokens: 700,
        output_tokens: 50,
        latency_ms: 800,
        phase: 'ANSWER_CLASSIFICATION',
        attempt: 1,
        status: 'SUCCESS',
        error_code: null,
        agent_role: null,
        strategy: null,
      },
      // Trùng call_id phải được lọc bỏ khi đọc error tech_logs
      {
        call_id: callClsId,
        model_name: 'gemini-3.5-flash-lite',
        input_tokens: 700,
        output_tokens: 50,
        latency_ms: 800,
        phase: 'ANSWER_CLASSIFICATION',
        attempt: 1,
        status: 'SUCCESS',
        error_code: null,
        agent_role: null,
        strategy: null,
      },
      {
        call_id: callQ2Id,
        model_name: 'gemini-3.5-flash-lite',
        input_tokens: null,
        output_tokens: null,
        latency_ms: 20000,
        phase: 'QUESTION_GENERATION',
        attempt: 1,
        status: 'FAILED',
        error_code: 'LLM_TIMEOUT',
        agent_role: 'RESEARCH_AGENT',
        strategy: 'CLARIFY',
      },
    ],
  };

  let calls = 0;
  const client = clientWith(async () => {
    calls++;
    return new Response(JSON.stringify(errBody), { status: 504 });
  });

  await assert.rejects(client.respondDefense(respondRequest()), err => {
    assert.ok(err instanceof DefenseApiError);
    assert.equal(err.code, 'HTTP_5XX');
    assert.equal(err.httpStatus, 504);
    assert.equal(err.errorCode, 'LLM_TIMEOUT');
    assert.equal(err.techLogs.length, 2);
    assert.equal(err.techLogs[0].phase, 'ANSWER_CLASSIFICATION');
    assert.equal(err.techLogs[1].status, 'FAILED');
    assert.equal(err.message.includes(secret), false);
    return true;
  });
  assert.equal(calls, 1);

  // Non-contract error code and malformed error JSON fall back cleanly
  for (const [status, raw, expectedCode] of [
    [409, JSON.stringify({ error: { code: 'TURN_CONFLICT', message: secret }, tech_logs: [] }), 'TURN_CONFLICT'],
    [502, JSON.stringify({ error: { code: 'UNLISTED_CODE', message: secret }, tech_logs: 'bad' }), undefined],
    [503, '{bad-json', undefined],
  ]) {
    let n = 0;
    const c = clientWith(async () => { n++; return new Response(raw, { status }); });
    await assert.rejects(c.startDefense(startRequest()), err =>
      err instanceof DefenseApiError &&
      err.code === (status < 500 ? 'HTTP_4XX' : 'HTTP_5XX') &&
      err.httpStatus === status &&
      err.errorCode === expectedCode &&
      !err.message.includes(secret));
    assert.equal(n, 1);
  }
});

test('tech_logs.error_code allowlist preserves llm_adapter codes and null, maps unknown/raw secret to UNKNOWN_LLM_ERROR', async () => {
  const secretRaw = 'google.genai.errors.APIError: api_key=AIzaSecretRawLeak12345';
  const failCall1 = '50000000-0000-4000-8000-0000000000d1';
  const failCall2 = '50000000-0000-4000-8000-0000000000d2';

  // 1) Success response with retry attempts: allowlisted code preserved, unknown raw secret mapped to UNKNOWN_LLM_ERROR, null preserved
  const payload = startPayload();
  payload.tech_logs = [
    {
      call_id: failCall1,
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: null,
      output_tokens: null,
      latency_ms: 420,
      phase: 'QUESTION_GENERATION',
      attempt: 1,
      status: 'FAILED',
      error_code: 'SCHEMA_VALIDATION_ERROR',
      agent_role: 'RESEARCH_AGENT',
      strategy: 'OPENING',
    },
    {
      call_id: failCall2,
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: null,
      output_tokens: null,
      latency_ms: 510,
      phase: 'QUESTION_GENERATION',
      attempt: 2,
      status: 'FAILED',
      error_code: secretRaw,
      agent_role: 'RESEARCH_AGENT',
      strategy: 'OPENING',
    },
    { ...payload.tech_logs[0], attempt: 3 },
  ];

  const ok = await clientWith(async () => Response.json(payload)).startDefense(startRequest());
  assert.equal(ok.tech_logs.length, 3);
  assert.equal(ok.tech_logs[0].error_code, 'SCHEMA_VALIDATION_ERROR');
  assert.equal(ok.tech_logs[1].error_code, 'UNKNOWN_LLM_ERROR');
  assert.equal(ok.tech_logs[1].call_id, failCall2);
  assert.equal(ok.tech_logs[1].latency_ms, 510);
  assert.equal(ok.tech_logs[1].attempt, 2);
  assert.equal(ok.tech_logs[2].error_code, null);
  assert.equal(JSON.stringify(ok.tech_logs).includes(secretRaw), false);

  // 2) HTTP error response: unknown error_code in tech_logs also mapped to UNKNOWN_LLM_ERROR
  const errResp = {
    error: { code: 'LLM_PROVIDER_ERROR', message: secretRaw },
    tech_logs: [
      {
        call_id: failCall2,
        model_name: 'gemini-3.5-flash-lite',
        input_tokens: null,
        output_tokens: null,
        latency_ms: 700,
        phase: 'QUESTION_GENERATION',
        attempt: 1,
        status: 'FAILED',
        error_code: secretRaw,
        agent_role: 'RESEARCH_AGENT',
        strategy: 'OPENING',
      },
    ],
  };
  await assert.rejects(
    clientWith(async () => new Response(JSON.stringify(errResp), { status: 502 })).startDefense(startRequest()),
    err => {
      assert.ok(err instanceof DefenseApiError);
      assert.equal(err.techLogs.length, 1);
      assert.equal(err.techLogs[0].error_code, 'UNKNOWN_LLM_ERROR');
      assert.equal(err.techLogs[0].call_id, failCall2);
      assert.equal(err.techLogs[0].latency_ms, 700);
      assert.equal(JSON.stringify(err.techLogs).includes(secretRaw), false);
      return true;
    },
  );
});
