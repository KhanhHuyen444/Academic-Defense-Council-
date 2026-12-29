import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDefenseApiClient } from '../dist/clients/defenseApiClient.js';
import { AiQuestionProvider } from '../dist/providers/aiQuestionProvider.js';
import { MockQuestionProvider } from '../dist/providers/mockQuestionProvider.js';
import { createOpeningProvider, resolveQuestionProvider } from '../dist/providers/providerResolver.js';
import { createSessionService } from '../dist/services/sessionService.js';
import { SessionError, SessionMetadataError } from '../dist/types/sessionError.js';
import { inspectEnvelope, inspectSessionState } from '../dist/utils/sessionStateValidation.js';

const userId = '00000000-0000-4000-8000-000000000011';
const otherUserId = '00000000-0000-4000-8000-000000000099';
const thesisId = '20000000-0000-4000-8000-000000000001';
const uploadedThesisId = '20000000-0000-4000-8000-000000000002';
const aiTurn1Id = '30000000-0000-4000-8000-000000000001';
const aiTurn2Id = '30000000-0000-4000-8000-000000000002';
const aiTurn3Id = '30000000-0000-4000-8000-000000000003';
const chunk1Id = '40000000-0000-4000-8000-000000000001';
const chunk2Id = '40000000-0000-4000-8000-000000000002';
const call1Id = '50000000-0000-4000-8000-000000000001';
const call2ClsId = '50000000-0000-4000-8000-000000000002';
const call2QId = '50000000-0000-4000-8000-000000000003';
const call3ClsId = '50000000-0000-4000-8000-000000000004';
const call3QId = '50000000-0000-4000-8000-000000000005';

const actor = { id: userId, email: 'student@example.invalid', role: 'STUDENT' };

const domainContext = (tid = thesisId) => ({
  thesis_id: tid,
  field: 'Hệ thống thông tin quản lý',
  topic: 'Dự báo nhu cầu tồn kho bằng XGBoost',
  technologies: ['FastAPI', 'PostgreSQL', 'XGBoost'],
  methodology: 'Design Science Research',
  key_objectives: ['Giảm sai lệch tồn kho'],
  summary: 'Tóm tắt khóa luận hợp lệ.',
});

function buildStartResponse(sessionId, tid = thesisId, turnId = aiTurn1Id) {
  return {
    session_id: sessionId,
    turn_id: turnId,
    turn_index: 1,
    agent_role: 'RESEARCH_AGENT',
    strategy: 'OPENING',
    raw_ai_question: 'Mục tiêu cốt lõi của đề tài là gì?',
    evidence_chunks: [
      { chunk_id: chunk1Id, page_number: 3, snippet: 'Giảm sai lệch dữ liệu tồn kho' },
    ],
    tech_log: {
      call_id: call1Id,
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: 620,
      output_tokens: 45,
      latency_ms: 950,
    },
    tech_logs: [
      {
        call_id: call1Id,
        model_name: 'gemini-3.5-flash-lite',
        input_tokens: 620,
        output_tokens: 45,
        latency_ms: 950,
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
      current_turn_id: turnId,
      state: {
        session_id: sessionId,
        thesis_id: tid,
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
            turn_id: turnId,
            turn_index: 1,
            agent_role: 'RESEARCH_AGENT',
            strategy: 'OPENING',
            raw_ai_question: 'Mục tiêu cốt lõi của đề tài là gì?',
            student_answer: null,
            evidence_chunks: [
              { chunk_id: chunk1Id, page_number: 3, snippet: 'Giảm sai lệch dữ liệu tồn kho' },
            ],
          },
        ],
        domain_context: domainContext(tid),
        last_retrieved_chunks: [
          { chunk_id: chunk1Id, page_number: 3, content: 'Giảm sai lệch dữ liệu tồn kho.', score: 0.87 },
        ],
        last_retrieval_query: 'mục tiêu nghiên cứu tồn kho',
      },
    },
  };
}

function buildRespondResponse(reqBody, nextTurnId, clsCallId, qCallId, assessment = 'M2_PARTIAL', strategy = 'CLARIFY', role = 'RESEARCH_AGENT') {
  const prevState = reqBody.state_snapshot.state;
  const nextIndex = prevState.turn_index + 1;
  const nextHistory = structuredClone(prevState.history);
  nextHistory[nextHistory.length - 1].student_answer = reqBody.student_answer;
  const question = nextIndex === 2
    ? 'Em hãy làm rõ cơ chế đối soát mã vạch?'
    : 'Vì sao em chọn Design Science Research?';
  const ev = [{ chunk_id: chunk2Id, page_number: 5, snippet: 'đối soát mã vạch định kỳ' }];
  nextHistory.push({
    turn_id: nextTurnId,
    turn_index: nextIndex,
    agent_role: role,
    strategy,
    raw_ai_question: question,
    student_answer: null,
    evidence_chunks: ev,
  });

  return {
    session_id: reqBody.session_id,
    next_turn_id: nextTurnId,
    turn_index: nextIndex,
    should_end_session: false,
    answer_assessment: assessment,
    strategy,
    agent_role: role,
    raw_ai_question: question,
    evidence_chunks: ev,
    tech_log: {
      call_id: qCallId,
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: 910,
      output_tokens: 68,
      latency_ms: 1200,
    },
    tech_logs: [
      {
        call_id: clsCallId,
        model_name: 'gemini-3.5-flash-lite',
        input_tokens: 700,
        output_tokens: 52,
        latency_ms: 680,
        phase: 'ANSWER_CLASSIFICATION',
        attempt: 1,
        status: 'SUCCESS',
        error_code: null,
        agent_role: null,
        strategy: null,
      },
      {
        call_id: qCallId,
        model_name: 'gemini-3.5-flash-lite',
        input_tokens: 910,
        output_tokens: 68,
        latency_ms: 1200,
        phase: 'QUESTION_GENERATION',
        attempt: 1,
        status: 'SUCCESS',
        error_code: null,
        agent_role: role,
        strategy,
      },
    ],
    state_snapshot: {
      schema_version: 1,
      current_turn_id: nextTurnId,
      state: {
        ...structuredClone(prevState),
        turn_index: nextIndex,
        current_agent: role,
        followups_on_current_topic: strategy === 'MOVE_ON' ? 0 : prevState.followups_on_current_topic + 1,
        history: nextHistory,
        last_retrieved_chunks: [
          { chunk_id: chunk2Id, page_number: 5, content: 'Quy trình đối soát mã vạch định kỳ.', score: 0.91 },
        ],
        last_retrieval_query: 'đối soát mã vạch',
      },
    },
  };
}

function createMemoryDb() {
  const users = new Map([[userId, { id: userId, email: actor.email, role: 'STUDENT' }]]);
  const documents = new Map([
    [thesisId, { id: thesisId, userId, status: 'READY', domainContext: domainContext(thesisId) }],
    [uploadedThesisId, { id: uploadedThesisId, userId, status: 'UPLOADED', domainContext: null }],
  ]);
  const sessions = new Map();
  const turns = new Map();
  let clock = Date.parse('2026-12-29T01:00:00.000Z');
  const nextDate = () => new Date((clock += 1000));

  const tx = {
    async $queryRaw(strings, ...values) {
      const sql = strings.join(' ');
      if (sql.includes('FROM users')) {
        return users.has(values[0]) ? [{ id: values[0] }] : [];
      }
      if (sql.includes('FROM documents') && !sql.includes('JOIN defense_sessions')) {
        const doc = documents.get(values[0]);
        return doc && doc.userId === values[1] ? [{ id: doc.id }] : [];
      }
      if (sql.includes('FROM defense_sessions')) {
        const s = sessions.get(values[0]);
        return s && s.userId === values[1] ? [{ id: s.id }] : [];
      }
      if (sql.includes('JOIN defense_sessions')) {
        const s = sessions.get(values[0]);
        const d = s ? documents.get(s.thesisId) : undefined;
        return s && d && d.userId === values[1] ? [{ id: d.id }] : [];
      }
      return [];
    },
    user: {
      async findUnique({ where }) {
        return users.get(where.id) ?? null;
      },
    },
    document: {
      async findFirst({ where }) {
        const doc = documents.get(where.id);
        if (!doc || doc.userId !== where.userId) return null;
        return structuredClone(doc);
      },
    },
    defenseSession: {
      async create({ data }) {
        const row = {
          id: data.id,
          thesisId: data.thesisId,
          userId: data.userId,
          condition: data.condition,
          status: data.status,
          sharedState: structuredClone(data.sharedState),
          startedAt: nextDate(),
          endedAt: null,
        };
        sessions.set(row.id, row);
        return structuredClone(row);
      },
      async findFirst({ where, include }) {
        const s = sessions.get(where.id);
        if (!s || s.userId !== where.userId) return null;
        const doc = documents.get(s.thesisId);
        if (!doc || doc.userId !== where.document.userId) return null;
        const out = structuredClone(s);
        if (include?.turns) {
          out.turns = Array.from(turns.values())
            .filter(t => t.sessionId === s.id)
            .sort((a, b) => a.turnIndex - b.turnIndex)
            .map(t => structuredClone(t));
        }
        return out;
      },
      async update({ where, data, include }) {
        const s = sessions.get(where.id);
        if (!s) throw new Error('missing session');
        if (data.status !== undefined) s.status = data.status;
        if (data.endedAt !== undefined) s.endedAt = data.endedAt;
        if (data.sharedState !== undefined) s.sharedState = structuredClone(data.sharedState);
        const out = structuredClone(s);
        if (include?.turns) {
          out.turns = Array.from(turns.values())
            .filter(t => t.sessionId === s.id)
            .sort((a, b) => a.turnIndex - b.turnIndex)
            .map(t => structuredClone(t));
        }
        return out;
      },
    },
    defenseTurn: {
      async create({ data }) {
        const row = {
          id: data.id,
          sessionId: data.sessionId,
          turnIndex: data.turnIndex,
          agentRole: data.agentRole,
          strategy: data.strategy,
          rawAiQuestion: data.rawAiQuestion,
          studentAnswer: null,
          inputMode: 'CHAT',
          evidenceChunks: structuredClone(data.evidenceChunks),
          createdAt: nextDate(),
        };
        turns.set(row.id, row);
        return structuredClone(row);
      },
      async updateMany({ where, data }) {
        const row = turns.get(where.id);
        if (!row || row.sessionId !== where.sessionId || row.turnIndex !== where.turnIndex || row.studentAnswer !== where.studentAnswer) {
          return { count: 0 };
        }
        row.studentAnswer = data.studentAnswer;
        row.inputMode = data.inputMode;
        return { count: 1 };
      },
    },
  };

  return {
    users,
    documents,
    sessions,
    turns,
    db: {
      async $transaction(fn) {
        return fn(tx);
      },
    },
  };
}

test('DEFENSE_PROVIDER selects MOCK by default, AI when configured, and rejects invalid values', () => {
  assert.ok(createOpeningProvider(undefined) instanceof MockQuestionProvider);
  assert.ok(createOpeningProvider('MOCK') instanceof MockQuestionProvider);
  assert.ok(createOpeningProvider('AI') instanceof AiQuestionProvider);
  assert.throws(() => createOpeningProvider('INVALID_MODE'), err => err instanceof SessionError && err.code === 'INTERNAL_ERROR');
});

test('AI session full lifecycle: Create, Submit, Restart Recovery, GET, Manual End, citations & telemetry', async () => {
  const mem = createMemoryDb();
  const httpCalls = [];
  const telemetry = [];

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    httpCalls.push({ url, body });
    if (url.endsWith('/defense/start')) {
      return Response.json(buildStartResponse(body.session_id, body.thesis_id, aiTurn1Id));
    }
    if (url.endsWith('/defense/respond')) {
      if (body.turn_id === aiTurn1Id) {
        return Response.json(buildRespondResponse(body, aiTurn2Id, call2ClsId, call2QId, 'M2_PARTIAL', 'CLARIFY'));
      }
      return Response.json(buildRespondResponse(body, aiTurn3Id, call3ClsId, call3QId, 'M1_ADEQUATE', 'MOVE_ON', 'METHOD_AGENT'));
    }
    throw new Error('unexpected url');
  };

  const makeService = () => {
    const client = createDefenseApiClient({ baseUrl: 'http://ai.invalid', timeoutMs: 500, fetch: mockFetch });
    const aiFactory = () => new AiQuestionProvider({ client });
    return createSessionService({
      db: mem.db,
      openingProvider: () => createOpeningProvider('AI', { client }),
      resolve: raw => resolveQuestionProvider(raw, aiFactory),
      onTurnTelemetry: event => telemetry.push(event),
    });
  };

  const service1 = makeService();
  // 1) Create AI session
  const created = await service1.create({ thesis_id: thesisId }, actor);
  assert.equal(created.current_turn.turn_id, aiTurn1Id);
  assert.equal(created.current_turn.evidence_chunks.length, 1);
  assert.equal(created.current_turn.evidence_chunks[0].chunk_id, chunk1Id);
  // Public DTO must never leak internal snapshot or tech_logs
  assert.equal(Object.hasOwn(created, 'state_snapshot'), false);
  assert.equal(Object.hasOwn(created, 'tech_logs'), false);
  assert.equal(httpCalls[0].body.condition, 'C');
  assert.equal(httpCalls[0].body.max_followups_per_topic, 3);
  assert.deepEqual(httpCalls[0].body.domain_context, domainContext(thesisId));

  const savedAfterCreate = mem.sessions.get(created.session_id).sharedState;
  assert.equal(inspectEnvelope(savedAfterCreate).kind, 'VALID');
  assert.deepEqual(savedAfterCreate.provider, { mode: 'AI', version: 'ai-defense-v1' });
  assert.equal(savedAfterCreate.revision, 1);
  assert.equal(savedAfterCreate.state_snapshot.current_turn_id, aiTurn1Id);

  // 2) Submit turn 1 -> uses AI next_turn_id, preserves citations & telemetry
  const sub1 = await service1.submit(created.session_id, {
    turn_id: aiTurn1Id,
    student_answer: 'Giảm sai lệch dữ liệu tồn kho.',
    input_mode: 'CHAT',
  }, actor);
  assert.equal(sub1.answered_turn.turn_id, aiTurn1Id);
  assert.equal(sub1.next_turn.turn_id, aiTurn2Id);
  assert.equal(sub1.next_turn.evidence_chunks[0].chunk_id, chunk2Id);
  assert.equal(Object.hasOwn(sub1, 'answer_assessment'), false);
  assert.equal(Object.hasOwn(sub1, 'state_snapshot'), false);
  assert.equal(Object.hasOwn(sub1, 'tech_logs'), false);
  assert.equal(httpCalls[1].body.turn_id, aiTurn1Id);
  assert.deepEqual(httpCalls[1].body.state_snapshot, savedAfterCreate.state_snapshot);

  // 3) Restart recovery: brand-new service instance continues persisted AI session
  const service2 = makeService();
  const sub2 = await service2.submit(created.session_id, {
    turn_id: aiTurn2Id,
    student_answer: 'Quét mã vạch định kỳ hằng tuần.',
    input_mode: 'VOICE',
  }, actor);
  assert.equal(sub2.next_turn.turn_id, aiTurn3Id);
  assert.equal(sub2.next_turn.agent_role, 'METHOD_AGENT');
  assert.equal(sub2.next_turn.strategy, 'MOVE_ON');
  assert.equal(mem.sessions.get(created.session_id).sharedState.revision, 3);

  // Telemetry preserved internally for D3.2.3, separating answered vs generated turns
  assert.equal(telemetry.length, 3);
  assert.equal(telemetry[0].answeredTurnId, undefined);
  assert.equal(telemetry[0].generatedTurnId, aiTurn1Id);
  assert.equal(telemetry[0].generatedTurnIndex, 1);
  assert.equal(telemetry[0].classification_logs.length, 0);
  assert.equal(telemetry[0].generation_logs.length, 1);

  assert.equal(telemetry[1].answeredTurnId, aiTurn1Id);
  assert.equal(telemetry[1].answeredTurnIndex, 1);
  assert.equal(telemetry[1].answer_assessment, 'M2_PARTIAL');
  assert.equal(telemetry[1].classification_logs.length, 1);
  assert.equal(telemetry[1].classification_logs[0].phase, 'ANSWER_CLASSIFICATION');
  assert.equal(telemetry[1].generatedTurnId, aiTurn2Id);
  assert.equal(telemetry[1].generatedTurnIndex, 2);
  assert.equal(telemetry[1].generation_logs.length, 1);
  assert.equal(telemetry[1].generation_logs[0].phase, 'QUESTION_GENERATION');
  assert.equal(telemetry[1].tech_logs.length, 2);

  assert.equal(telemetry[2].answeredTurnId, aiTurn2Id);
  assert.equal(telemetry[2].answeredTurnIndex, 2);
  assert.equal(telemetry[2].answer_assessment, 'M1_ADEQUATE');
  assert.equal(telemetry[2].generatedTurnId, aiTurn3Id);
  assert.equal(telemetry[2].generatedTurnIndex, 3);

  // DB vs snapshot history drift detection (role, strategy, question, answer, evidence_chunks)
  const dbSnapshot = {
    ...mem.sessions.get(created.session_id),
    turns: Array.from(mem.turns.values()).sort((a, b) => a.turnIndex - b.turnIndex),
  };
  for (const mutateHistory of [
    env => { env.state_snapshot.state.history[0].agent_role = 'METHOD_AGENT'; },
    env => { env.state_snapshot.state.history[0].strategy = 'PROBE'; },
    env => { env.state_snapshot.state.history[0].raw_ai_question = 'Drifted question?'; },
    env => { env.state_snapshot.state.history[0].student_answer = 'Drifted answer'; },
    env => { env.state_snapshot.state.history[0].evidence_chunks[0].snippet = 'Drifted snippet'; },
  ]) {
    const drifted = structuredClone(dbSnapshot.sharedState);
    mutateHistory(drifted);
    assert.equal(inspectSessionState(drifted, dbSnapshot).kind, 'SNAPSHOT_MISMATCH');
  }

  // 4) GET returns ordered transcript with citations and no internal fields
  const got = await service2.get(created.session_id, actor);
  assert.equal(got.current_turn_id, aiTurn3Id);
  assert.equal(got.turns.length, 3);
  assert.equal(got.turns[2].evidence_chunks[0].chunk_id, chunk2Id);

  // 5) Manual End increments revision, nulls current_turn_id, preserves state_snapshot, idempotent
  const ended1 = await service2.end(created.session_id, {}, actor);
  assert.equal(ended1.status, 'COMPLETED');
  assert.equal(mem.sessions.get(created.session_id).sharedState.revision, 4);
  assert.equal(mem.sessions.get(created.session_id).sharedState.state.current_turn_id, null);
  assert.ok(mem.sessions.get(created.session_id).sharedState.state_snapshot);

  const ended2 = await service2.end(created.session_id, {}, actor);
  assert.equal(ended2.ended_at, ended1.ended_at);
  assert.equal(mem.sessions.get(created.session_id).sharedState.revision, 4);
});

test('AI Create rejects UPLOADED document, missing DomainContext, and foreign owner before calling AI', async () => {
  const mem = createMemoryDb();
  let fetchCalls = 0;
  const client = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async () => { fetchCalls++; return Response.json({}); },
  });
  const service = createSessionService({
    db: mem.db,
    openingProvider: () => createOpeningProvider('AI', { client }),
  });

  await assert.rejects(service.create({ thesis_id: uploadedThesisId }, actor), { code: 'DOCUMENT_NOT_READY' });

  // READY but null domainContext -> DOCUMENT_NOT_READY
  mem.documents.get(thesisId).domainContext = null;
  await assert.rejects(service.create({ thesis_id: thesisId }, actor), { code: 'DOCUMENT_NOT_READY' });

  // Foreign owner -> DOCUMENT_NOT_FOUND
  mem.documents.get(thesisId).domainContext = domainContext(thesisId);
  mem.documents.get(thesisId).userId = otherUserId;
  await assert.rejects(service.create({ thesis_id: thesisId }, actor), { code: 'DOCUMENT_NOT_FOUND' });

  assert.equal(fetchCalls, 0);
});

test('AI Create rejects persistence when DomainContext changes before lock is acquired', async () => {
  const mem = createMemoryDb();
  let startCalled = 0;
  const client = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      startCalled++;
      const body = JSON.parse(init.body);
      // Simulate concurrent re-ingest updating DomainContext while AI call is in flight (outside tx)
      mem.documents.get(thesisId).domainContext = {
        ...domainContext(thesisId),
        summary: 'Tóm tắt mới sau re-ingest đồng thời.',
      };
      return Response.json(buildStartResponse(body.session_id, body.thesis_id, aiTurn1Id));
    },
  });
  const service = createSessionService({
    db: mem.db,
    openingProvider: () => createOpeningProvider('AI', { client }),
  });

  await assert.rejects(
    service.create({ thesis_id: thesisId }, actor),
    { code: 'DOCUMENT_NOT_READY' },
  );
  assert.equal(startCalled, 1);
  assert.equal(mem.sessions.size, 0);
  assert.equal(mem.turns.size, 0);
});

test('AI failure does not persist answer/turn, preserves error tech_logs, and invalid DB snapshot fails cleanly', async () => {
  const mem = createMemoryDb();
  const failures = [];
  let mode = 'OK';
  const client = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    timeoutMs: 100,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/defense/start')) return Response.json(buildStartResponse(body.session_id));
      if (mode === 'TIMEOUT') {
        return new Response(JSON.stringify({
          error: { code: 'LLM_TIMEOUT', message: 'timeout' },
          tech_logs: [{
            call_id: call2ClsId, model_name: 'gemini-3.5-flash-lite', input_tokens: 500, output_tokens: 40,
            latency_ms: 400, phase: 'ANSWER_CLASSIFICATION', attempt: 1, status: 'SUCCESS',
            error_code: null, agent_role: null, strategy: null,
          }],
        }), { status: 504 });
      }
      if (mode === 'UNAVAILABLE') {
        return new Response(JSON.stringify({ error: { code: 'LLM_RATE_LIMIT', message: '429' }, tech_logs: [] }), { status: 429 });
      }
      return new Response('{bad', { status: 200 });
    },
  });
  const aiFactory = () => new AiQuestionProvider({ client, onFailure: ev => failures.push(ev) });
  const service = createSessionService({
    db: mem.db,
    openingProvider: () => aiFactory(),
    resolve: raw => resolveQuestionProvider(raw, aiFactory),
  });

  const created = await service.create({ thesis_id: thesisId }, actor);

  for (const [m, expectedCode] of [['TIMEOUT', 'QUESTION_PROVIDER_TIMEOUT'], ['UNAVAILABLE', 'QUESTION_PROVIDER_UNAVAILABLE'], ['BAD', 'QUESTION_PROVIDER_ERROR']]) {
    mode = m;
    await assert.rejects(
      service.submit(created.session_id, { turn_id: aiTurn1Id, student_answer: 'Draft answer', input_mode: 'CHAT' }, actor),
      { code: expectedCode },
    );
    // DB must stay untouched: still 1 turn, studentAnswer still null, revision still 1
    assert.equal(mem.turns.get(aiTurn1Id).studentAnswer, null);
    assert.equal(mem.turns.size, 1);
    assert.equal(mem.sessions.get(created.session_id).sharedState.revision, 1);
  }
  assert.equal(failures.length, 3);
  assert.equal(failures[0].techLogs.length, 1);

  // Corrupted state_snapshot in DB -> rejected with SessionMetadataError (mapped to 500 INTERNAL_ERROR, no fallback to MOCK)
  mem.sessions.get(created.session_id).sharedState.state_snapshot.schema_version = 99;
  await assert.rejects(
    service.submit(created.session_id, { turn_id: aiTurn1Id, student_answer: 'Answer', input_mode: 'CHAT' }, actor),
    SessionMetadataError,
  );
  assert.throws(() => resolveQuestionProvider(mem.sessions.get(created.session_id).sharedState), SessionMetadataError);
});

test('Concurrent AI submits for same pending turn: first wins, second gets TURN_CONFLICT', async () => {
  const mem = createMemoryDb();
  let respondCount = 0;
  let releaseBoth;
  const barrier = new Promise(resolve => { releaseBoth = resolve; });

  const client = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/defense/start')) return Response.json(buildStartResponse(body.session_id));
      respondCount++;
      const myIndex = respondCount;
      if (respondCount === 2) releaseBoth();
      await barrier;
      return Response.json(
        buildRespondResponse(
          body,
          myIndex === 1 ? aiTurn2Id : aiTurn3Id,
          myIndex === 1 ? call2ClsId : call3ClsId,
          myIndex === 1 ? call2QId : call3QId,
        ),
      );
    },
  });
  const aiFactory = () => new AiQuestionProvider({ client });
  const service = createSessionService({
    db: mem.db,
    openingProvider: () => aiFactory(),
    resolve: raw => resolveQuestionProvider(raw, aiFactory),
  });

  const created = await service.create({ thesis_id: thesisId }, actor);
  const results = await Promise.allSettled([
    service.submit(created.session_id, { turn_id: aiTurn1Id, student_answer: 'Answer 1', input_mode: 'CHAT' }, actor),
    service.submit(created.session_id, { turn_id: aiTurn1Id, student_answer: 'Answer 2', input_mode: 'CHAT' }, actor),
  ]);

  const fulfilled = results.filter(r => r.status === 'fulfilled');
  const rejected = results.filter(r => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'TURN_CONFLICT');
  assert.equal(mem.sessions.get(created.session_id).sharedState.revision, 2);
});

test('MOCK regression: persisted MOCK session stays MOCK even when DEFENSE_PROVIDER=AI', async () => {
  const mem = createMemoryDb();
  const mockService = createSessionService({
    db: mem.db,
    openingProvider: () => createOpeningProvider('MOCK'),
  });
  const created = await mockService.create({ thesis_id: uploadedThesisId }, actor);
  const env = mem.sessions.get(created.session_id).sharedState;
  assert.deepEqual(Object.keys(env).sort(), ['provider', 'revision', 'schema_version', 'state']);
  assert.deepEqual(env.provider, { mode: 'MOCK', version: 'mock-v1' });

  // Restart with DEFENSE_PROVIDER=AI -> persisted MOCK session MUST still resolve to MockQuestionProvider
  let aiCalled = false;
  const aiClient = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async () => { aiCalled = true; return Response.json({}); },
  });
  const mixedService = createSessionService({
    db: mem.db,
    openingProvider: () => createOpeningProvider('AI', { client: aiClient }),
    resolve: raw => resolveQuestionProvider(raw, () => new AiQuestionProvider({ client: aiClient })),
  });
  const sub = await mixedService.submit(created.session_id, {
    turn_id: created.current_turn.turn_id,
    student_answer: 'Câu trả lời mock.',
    input_mode: 'CHAT',
  }, actor);
  assert.equal(aiCalled, false);
  assert.match(sub.next_turn.raw_ai_question, /^\[DEMO\] /);
  assert.deepEqual(sub.next_turn.evidence_chunks, []);
});
