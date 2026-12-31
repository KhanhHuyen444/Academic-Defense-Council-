import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDefenseApiClient } from '../dist/clients/defenseApiClient.js';
import { AiQuestionProvider } from '../dist/providers/aiQuestionProvider.js';
import { MockQuestionProvider } from '../dist/providers/mockQuestionProvider.js';
import { createOpeningProvider, resolveQuestionProvider } from '../dist/providers/providerResolver.js';
import { createSessionService } from '../dist/services/sessionService.js';
import { createAssessmentService } from '../dist/services/assessmentService.js';
import { createAssessmentApiClient } from '../dist/clients/assessmentApiClient.js';
import {
  deduplicateTechLogs,
  buildTechnicalLogRows,
  persistTechnicalLogsInTx,
  TechnicalLogPersistenceError,
} from '../dist/services/technicalLogPersistence.js';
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

function createMemoryDb(hooks = {}) {
  const users = new Map([[userId, { id: userId, email: actor.email, role: 'STUDENT' }]]);
  const documents = new Map([
    [thesisId, { id: thesisId, userId, status: 'READY', domainContext: domainContext(thesisId) }],
    [uploadedThesisId, { id: uploadedThesisId, userId, status: 'UPLOADED', domainContext: null }],
  ]);
  let sessions = new Map();
  let turns = new Map();
  let technicalLogs = new Map();
  const jobs = new Map();
  const scores = [];
  let clock = Date.parse('2026-12-29T01:00:00.000Z');
  const nextDate = () => new Date((clock += 1000));

  const tx = {
    assessment: {
      async findUnique() { return scores[0] ?? null; },
      async create({ data }) {
        assert.equal(scores.length, 0);
        scores.push(data);
        if (hooks.failAssessmentWrite) throw new Error('assessment write failed');
      },
    },
    aiAssessmentJob: {
      async createMany({ data }) {
        for (const { sessionId } of data) {
          assert.ok(!jobs.has(sessionId));
          jobs.set(sessionId, { sessionId, status: 'PENDING', attempt: 0 });
        }
      },
      async updateManyAndReturn({ where, data }) {
        const job = jobs.get(where.sessionId);
        if (!job || !where.OR.some(w => job.status === w.status &&
            (!w.nextRetryAt || (job.nextRetryAt && job.nextRetryAt <= w.nextRetryAt.lte)))) return [];
        assert.equal(data.nextRetryAt, null);
        assert.ok(data.leaseExpiresAt instanceof Date);
        Object.assign(job, data, { attempt: job.attempt + data.attempt.increment });
        return [structuredClone(job)];
      },
      async findFirst({ where }) {
        const job = jobs.get(where.sessionId);
        return job.status === where.status && job.attempt === where.attempt &&
          job.leaseExpiresAt > where.leaseExpiresAt.gt ? job : null;
      },
      async updateMany({ where, data }) {
        if (!where.sessionId) {
          for (const job of jobs.values()) {
            if (job.status === where.status && job.leaseExpiresAt <= where.leaseExpiresAt.lte) Object.assign(job,data);
          }
          return;
        }
        const job = await this.findFirst({ where });
        if (!job) return { count: 0 };
        Object.assign(job, data);
        return { count: 1 };
      },
      async findMany() { return [...jobs.values()].filter(j => j.status === 'PENDING'); },
    },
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
      async findUnique({ where }) {
        return { ...sessions.get(where.id), document: { userId }, assessments: scores,
          turns: [...turns.values()].filter(t => t.sessionId === where.id) };
      },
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
        if (hooks.onTurnCreateError) {
          const err = hooks.onTurnCreateError();
          if (err) throw err;
        }
        const row = {
          id: data.id,
          sessionId: data.sessionId,
          turnIndex: data.turnIndex,
          agentRole: data.agentRole,
          strategy: data.strategy,
          rawAiQuestion: data.rawAiQuestion,
          studentAnswer: null,
          answerAssessment: null,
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
        if (data.answerAssessment !== undefined) {
          row.answerAssessment = data.answerAssessment;
        }
        return { count: 1 };
      },
    },
    ...(hooks.omitTechnicalLog
      ? {}
      : {
          technicalLog: {
            async createMany({ data, skipDuplicates }) {
              if (hooks.onTechLogCreateError) {
                const err = hooks.onTechLogCreateError();
                if (err) throw err;
              }
              let count = 0;
              for (const item of data) {
                const key = item.callId.toLowerCase();
                if (technicalLogs.has(key)) {
                  if (skipDuplicates) continue;
                  const err = new Error('Unique constraint failed on call_id');
                  err.code = 'P2002';
                  throw err;
                }
                technicalLogs.set(key, structuredClone({ ...item, createdAt: nextDate() }));
                count++;
              }
              return { count };
            },
            async findMany({ where }) {
              const wanted = new Set((where?.callId?.in ?? []).map(id => id.toLowerCase()));
              return Array.from(technicalLogs.values())
                .filter(row => wanted.has(row.callId.toLowerCase()))
                .map(row => structuredClone(row));
            },
          },
        }),
  };

  let txQueue = Promise.resolve();

  return {
    users,
    jobs, scores,
    documents,
    get sessions() { return sessions; },
    get turns() { return turns; },
    get technicalLogs() { return technicalLogs; },
    db: {
      aiAssessmentJob: tx.aiAssessmentJob,
      $transaction(fn) {
        const run = async () => {
          const snapSessions = structuredClone(sessions);
          const snapTurns = structuredClone(turns);
          const snapLogs = structuredClone(technicalLogs);
          const snapJobs = structuredClone(jobs);
          const scoreCount = scores.length;
          try {
            const result = await fn(tx);
            if (hooks.afterCommitError) {
              const err = hooks.afterCommitError();
              if (err) throw err;
            }
            return result;
          } catch (err) {
            if (!hooks.keepCommitOnAfterCommitError) {
              sessions = snapSessions;
              turns = snapTurns;
              technicalLogs = snapLogs;
              scores.length = scoreCount;
              for (const key of jobs.keys()) if (!snapJobs.has(key)) jobs.delete(key);
              for (const [key, value] of snapJobs) Object.assign(jobs.get(key), value);
            }
            throw err;
          }
        };
        const next = txQueue.then(run, run);
        txQueue = next.then(() => undefined, () => undefined);
        return next;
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

test('AI session full lifecycle: Create, Submit, Restart Recovery, GET, Manual End, citations & telemetry', async t => {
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

  // D3.2.3: answer_assessment persisted on exact answered turns, null on pending turn
  assert.equal(mem.turns.get(aiTurn1Id).answerAssessment, 'M2_PARTIAL');
  assert.equal(mem.turns.get(aiTurn2Id).answerAssessment, 'M1_ADEQUATE');
  assert.equal(mem.turns.get(aiTurn3Id).answerAssessment, null);

  // D3.2.3: technical_logs persisted with exact turnIndex mapping, no duplicate tech_log
  assert.equal(mem.technicalLogs.size, 5);
  const log1 = mem.technicalLogs.get(call1Id);
  assert.equal(log1.sessionId, created.session_id);
  assert.equal(log1.requestSessionId, created.session_id);
  assert.equal(log1.phase, 'QUESTION_GENERATION');
  assert.equal(log1.turnIndex, 1);
  assert.equal(log1.attempt, 1);
  assert.equal(log1.agentRole, 'RESEARCH_AGENT');
  assert.equal(log1.strategy, 'OPENING');
  assert.equal(log1.resultUsed, true);

  const log2Cls = mem.technicalLogs.get(call2ClsId);
  assert.equal(log2Cls.phase, 'ANSWER_CLASSIFICATION');
  assert.equal(log2Cls.turnIndex, 1);
  assert.equal(log2Cls.agentRole, null);
  assert.equal(log2Cls.strategy, null);
  assert.equal(log2Cls.resultUsed, true);

  const log2Q = mem.technicalLogs.get(call2QId);
  assert.equal(log2Q.phase, 'QUESTION_GENERATION');
  assert.equal(log2Q.turnIndex, 2);
  assert.equal(log2Q.agentRole, 'RESEARCH_AGENT');
  assert.equal(log2Q.strategy, 'CLARIFY');
  assert.equal(log2Q.resultUsed, true);

  const log3Cls = mem.technicalLogs.get(call3ClsId);
  assert.equal(log3Cls.phase, 'ANSWER_CLASSIFICATION');
  assert.equal(log3Cls.turnIndex, 2);
  assert.equal(log3Cls.resultUsed, true);

  const log3Q = mem.technicalLogs.get(call3QId);
  assert.equal(log3Q.phase, 'QUESTION_GENERATION');
  assert.equal(log3Q.turnIndex, 3);
  assert.equal(log3Q.agentRole, 'METHOD_AGENT');
  assert.equal(log3Q.strategy, 'MOVE_ON');
  assert.equal(log3Q.resultUsed, true);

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
  const id = created.session_id;
  assert.equal(mem.jobs.get(id).status, 'PENDING');
  const result = {
    session_id: id, scorer_type: 'AI_PRE_HITL', overall_feedback: 'OK',
    dimensions: Object.fromEntries(['D1','D2','D3','D4','D5'].map(k =>
      [k, { score: 3, evidence_turns: [1,2], rationale: 'OK' }])),
  };
  function fixture(fetch, timeoutMs, hooks) {
    const copy = createMemoryDb(hooks);
    copy.sessions.set(id, structuredClone(mem.sessions.get(id)));
    for (const [key, turn] of mem.turns) copy.turns.set(key, structuredClone(turn));
    const job = structuredClone(mem.jobs.get(id));
    copy.jobs.set(id, job);
    const client = createAssessmentApiClient({ baseUrl: 'http://ai.invalid', fetch, timeoutMs });
    return { copy, job, worker: createAssessmentService({ db: copy.db, client }) };
  }

  await t.test('one claim, answered turns only, real logs and immutable AI', async () => {
    const calls = [];
    const log = { phase: 'ASSESSMENT', model_name: 'mock-model', call_id: call1Id,
      attempt: 1, status: 'SUCCESS', error_code: null, input_tokens: 12, output_tokens: 5, latency_ms: 9 };
    const { copy, worker, job } = fixture(async (url, options) => {
      calls.push([url,options.method,JSON.parse(options.body)]);
      return Response.json({ ...result, tech_logs: [log] });
    });
    await Promise.all([worker.run(id), worker.run(id)]);
    await worker.run(id);
    assert.deepEqual(calls, [['http://ai.invalid/assessment/evaluate','POST',{
      session_id: id, thesis_id: thesisId, transcript: got.turns.slice(0,2).map(turn => ({
        turn_index: turn.turn_index, agent_role: turn.agent_role,
        question: turn.raw_ai_question, answer: turn.student_answer,
      })),
    }]]);
    assert.equal(job.status, 'SUCCEEDED');
    assert.equal(job.attempt, 1);
    assert.equal(copy.scores.length, 1);
    assert.equal(copy.scores[0].isLocked, true);
    assert.equal(copy.scores[0].scorerType, 'AI_PRE_HITL');
    assert.equal(copy.technicalLogs.get(call1Id).resultUsed, true);
    assert.equal(copy.technicalLogs.get(call1Id).turnIndex, null);
  });

  await t.test('reject wrong UUID, scorer, rubric and unanswered evidence', async () => {
    for (const mutate of [
      v => v.session_id = thesisId, v => v.session_id = 'invalid',
      v => v.scorer_type = 'FINAL_POST_HITL', v => delete v.dimensions.D5,
      v => v.dimensions.D1.score = '3', v => v.dimensions.D1.evidence_turns = [3],
    ]) {
      const bad = structuredClone(result);
      mutate(bad);
      const { copy, worker, job } = fixture(async () => Response.json(bad));
      await worker.recover();
      assert.equal(job.lastErrorCode, 'INVALID_RESPONSE');
      assert.equal(copy.sessions.get(id).status, 'COMPLETED');
      assert.equal(copy.scores.length + copy.technicalLogs.size, 0);
    }
  });

  await t.test('timeout and expired leases are quarantined', async () => {
    let calls = 0;
    const { worker, job, copy } = fixture((_, { signal }) => new Promise((resolve, reject) => {
      calls++;
      signal.addEventListener('abort', () => reject(signal.reason));
    }), 10);
    await worker.run(id);
    assert.equal(job.lastErrorCode, 'TIMEOUT');
    await worker.run(id);
    Object.assign(job, { status: 'RUNNING', leaseExpiresAt: new Date(0) });
    await worker.recover();
    assert.equal(job.lastErrorCode, 'LEASE_EXPIRED');
    assert.equal(job.nextRetryAt, null);
    assert.equal(calls, 1);
    assert.equal(copy.scores.length, 0);
  });

  await t.test('ambiguous 429 never schedules a blind retry', async () => {
    for (const payload of ['bad json', '{"tech_logs":[{"error_code":"LLM_TIMEOUT"}]}',
      '{"error":{"code":"LLM_TIMEOUT"}}']) {
      const { worker, job } = fixture(async () => new Response(payload, { status: 429 }));
      await worker.run(id);
      assert.equal(job.status, 'FAILED');
      assert.equal(job.nextRetryAt, null);
      assert.equal(job.lastErrorCode, 'AMBIGUOUS_RATE_LIMIT');
    }
  });

  await t.test('retry due rate limit directly from FAILED and clear retry date', async () => {
    let calls = 0;
    const { worker, job, copy } = fixture(async () =>
      ++calls === 1 ? Response.json({}, { status: 429 }) : Response.json(result));
    await worker.run(id);
    assert.equal(job.status, 'FAILED');
    await worker.run(id);
    assert.equal(calls, 1);
    job.nextRetryAt = new Date(0);
    await worker.run(id);
    assert.equal(job.status, 'SUCCEEDED');
    assert.equal(job.attempt, 2);
    assert.equal(job.nextRetryAt, null);
    assert.equal(copy.technicalLogs.size, 0);
  });

  await t.test('assessment write failure rolls back success and preserves End', async () => {
    const { worker, copy, job } = fixture(async () => Response.json(result), 1000, { failAssessmentWrite: true });
    await worker.run(id);
    assert.equal(job.status, 'FAILED');
    assert.equal(copy.scores.length, 0);
    assert.equal(copy.sessions.get(id).status, 'COMPLETED');
  });

  await t.test('late response cannot write for another attempt', async () => {
    const { worker, copy, job } = fixture(async () => {
      job.attempt++;
      return Response.json(result);
    });
    await worker.run(id);
    assert.equal(job.status, 'RUNNING');
    assert.equal(copy.scores.length, 0);
  });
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
  // D3.2.3: failed submit persisted its valid classification log with resultUsed=false
  const failedClsLog = mem.technicalLogs.get(call2ClsId);
  assert.ok(failedClsLog);
  assert.equal(failedClsLog.sessionId, created.session_id);
  assert.equal(failedClsLog.requestSessionId, created.session_id);
  assert.equal(failedClsLog.phase, 'ANSWER_CLASSIFICATION');
  assert.equal(failedClsLog.turnIndex, 1);
  assert.equal(failedClsLog.resultUsed, false);
  // Only start log (1) + failed submit classification log (1) = 2; no fake logs for UNAVAILABLE/BAD
  assert.equal(mem.technicalLogs.size, 2);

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
  assert.ok(['TURN_ALREADY_ANSWERED', 'TURN_CONFLICT'].includes(rejected[0].reason.code));
  assert.equal(mem.sessions.get(created.session_id).sharedState.revision, 2);
  // D3.2.3: winner's logs are resultUsed=true, loser's unused AI logs are persisted with resultUsed=false
  assert.equal(mem.technicalLogs.size, 5);
  const usedLogs = Array.from(mem.technicalLogs.values()).filter(l => l.resultUsed === true);
  const unusedLogs = Array.from(mem.technicalLogs.values()).filter(l => l.resultUsed === false);
  assert.equal(usedLogs.length, 3); // 1 start + 2 winner submit
  assert.equal(unusedLogs.length, 2); // 2 loser submit
  for (const log of unusedLogs) {
    assert.equal(log.sessionId, created.session_id);
    assert.equal(log.turnIndex, log.phase === 'ANSWER_CLASSIFICATION' ? 1 : 2);
  }
  assert.equal(mem.turns.get(aiTurn1Id).answerAssessment, 'M2_PARTIAL');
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
  await mixedService.end(created.session_id, {}, actor);
  assert.equal(mem.jobs.size, 0);
  // D3.2.3: MOCK keeps answerAssessment=null and writes 0 technical_logs
  for (const turn of mem.turns.values()) {
    assert.equal(turn.answerAssessment, null);
  }
  assert.equal(mem.technicalLogs.size, 0);
});

test('D3.2.3: retry attempts with nullable tokens and duplicate call_id deduplication', async () => {
  const mem = createMemoryDb();
  const retryFailCallId = '50000000-0000-4000-8000-000000000091';

  const client = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/defense/start')) {
        const res = buildStartResponse(body.session_id, body.thesis_id, aiTurn1Id);
        res.tech_logs = [
          {
            call_id: retryFailCallId,
            model_name: 'gemini-3.5-flash-lite',
            input_tokens: null,
            output_tokens: null,
            latency_ms: 410,
            phase: 'QUESTION_GENERATION',
            attempt: 1,
            status: 'FAILED',
            error_code: 'LLM_RATE_LIMIT',
            agent_role: 'RESEARCH_AGENT',
            strategy: 'OPENING',
          },
          { ...res.tech_logs[0], attempt: 2 },
        ];
        return Response.json(res);
      }
      throw new Error('unexpected url');
    },
  });

  const service = createSessionService({
    db: mem.db,
    openingProvider: () => new AiQuestionProvider({ client }),
    resolve: raw => resolveQuestionProvider(raw, () => new AiQuestionProvider({ client })),
  });

  const created = await service.create({ thesis_id: thesisId }, actor);
  assert.equal(mem.technicalLogs.size, 2);

  const attempt1 = mem.technicalLogs.get(retryFailCallId);
  assert.equal(attempt1.attempt, 1);
  assert.equal(attempt1.callStatus, 'FAILED');
  assert.equal(attempt1.errorType, 'LLM_RATE_LIMIT');
  assert.equal(attempt1.inputTokens, null);
  assert.equal(attempt1.outputTokens, null);
  assert.equal(attempt1.resultUsed, false);
  assert.equal(attempt1.turnIndex, 1);

  const attempt2 = mem.technicalLogs.get(call1Id);
  assert.equal(attempt2.attempt, 2);
  assert.equal(attempt2.callStatus, 'SUCCESS');
  assert.equal(attempt2.errorType, null);
  assert.equal(attempt2.inputTokens, 620);
  assert.equal(attempt2.outputTokens, 45);
  assert.equal(attempt2.resultUsed, true);

  // Unit check: deduplicateTechLogs drops case-insensitive duplicate call_ids
  const duped = deduplicateTechLogs([
    {
      call_id: call1Id.toUpperCase(),
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: 620,
      output_tokens: 45,
      latency_ms: 950,
      phase: 'QUESTION_GENERATION',
      attempt: 2,
      status: 'SUCCESS',
      error_code: null,
      agent_role: 'RESEARCH_AGENT',
      strategy: 'OPENING',
    },
    {
      call_id: call1Id.toLowerCase(),
      model_name: 'gemini-3.5-flash-lite',
      input_tokens: 999,
      output_tokens: 99,
      latency_ms: 999,
      phase: 'QUESTION_GENERATION',
      attempt: 2,
      status: 'SUCCESS',
      error_code: null,
      agent_role: 'RESEARCH_AGENT',
      strategy: 'OPENING',
    },
  ]);
  assert.equal(duped.length, 1);
  assert.equal(duped[0].input_tokens, 620);

  const rows = buildTechnicalLogRows({
    logs: duped,
    sessionId: created.session_id,
    requestSessionId: created.session_id,
    generatedTurnIndex: 1,
    resultUsed: true,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].callId, call1Id.toLowerCase());
});

test('D3.2.3: failed Create (HTTP 504 and invalid citation) persists logs with sessionId=null, resultUsed=false', async () => {
  const mem = createMemoryDb();
  const failCall1 = '50000000-0000-4000-8000-0000000000a1';
  const failCall2 = '50000000-0000-4000-8000-0000000000a2';
  let mode = 'TIMEOUT';

  const client = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      if (mode === 'TIMEOUT') {
        return new Response(JSON.stringify({
          error: { code: 'LLM_TIMEOUT', message: 'timeout' },
          tech_logs: [{
            call_id: failCall1,
            model_name: 'gemini-3.5-flash-lite',
            input_tokens: null,
            output_tokens: null,
            latency_ms: 5000,
            phase: 'QUESTION_GENERATION',
            attempt: 1,
            status: 'FAILED',
            error_code: 'LLM_TIMEOUT',
            agent_role: 'RESEARCH_AGENT',
            strategy: 'OPENING',
          }],
        }), { status: 504 });
      }
      // HTTP 200 but invalid citation snippet -> DefenseApiError with techLogs preserved
      const bad = buildStartResponse(body.session_id, body.thesis_id, aiTurn1Id);
      bad.tech_log.call_id = failCall2;
      bad.tech_logs[0].call_id = failCall2;
      bad.evidence_chunks[0].snippet = 'Nội dung không hề tồn tại trong chunk';
      return Response.json(bad);
    },
  });

  const service = createSessionService({
    db: mem.db,
    openingProvider: () => new AiQuestionProvider({ client }),
  });

  await assert.rejects(service.create({ thesis_id: thesisId }, actor), { code: 'QUESTION_PROVIDER_TIMEOUT' });
  assert.equal(mem.sessions.size, 0);
  assert.equal(mem.turns.size, 0);
  const log1 = mem.technicalLogs.get(failCall1);
  assert.ok(log1);
  assert.equal(log1.sessionId, null);
  assert.match(log1.requestSessionId, /^[0-9a-f-]{36}$/i);
  assert.equal(log1.resultUsed, false);
  assert.equal(log1.turnIndex, 1);

  mode = 'BAD_CITATION';
  await assert.rejects(service.create({ thesis_id: thesisId }, actor), { code: 'QUESTION_PROVIDER_ERROR' });
  assert.equal(mem.sessions.size, 0);
  const log2 = mem.technicalLogs.get(failCall2);
  assert.ok(log2);
  assert.equal(log2.sessionId, null);
  assert.equal(log2.resultUsed, false);
  assert.equal(log2.callStatus, 'SUCCESS');
});

test('D3.2.3: transaction rollback persists standalone logs with resultUsed=false and SESSION_COMMIT_UNKNOWN uses null', async () => {
  // 1) Create transaction rollback (DB error inside tx before commit) -> sessionId=null, resultUsed=false
  let failTurnCreate = true;
  const mem1 = createMemoryDb({
    onTurnCreateError: () => {
      if (failTurnCreate) {
        failTurnCreate = false;
        const err = new Error('Simulated DB rollback inside tx');
        err.code = 'P2034';
        return err;
      }
      return null;
    },
  });
  const client1 = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      return Response.json(buildStartResponse(body.session_id, body.thesis_id, aiTurn1Id));
    },
  });
  const service1 = createSessionService({
    db: mem1.db,
    openingProvider: () => new AiQuestionProvider({ client: client1 }),
  });

  await assert.rejects(service1.create({ thesis_id: thesisId }, actor), { code: 'INTERNAL_ERROR' });
  assert.equal(mem1.sessions.size, 0);
  const rolledBackLog = mem1.technicalLogs.get(call1Id);
  assert.ok(rolledBackLog);
  assert.equal(rolledBackLog.sessionId, null);
  assert.equal(rolledBackLog.resultUsed, false);

  // 2) Submit SESSION_COMMIT_UNKNOWN (P1017 where commit did NOT land) -> resultUsed=null
  let failSubmitWrite = false;
  const mem2 = createMemoryDb({
    afterCommitError: () => {
      if (failSubmitWrite) {
        failSubmitWrite = false;
        const err = new Error('Server has closed the connection');
        err.code = 'P1017';
        return err;
      }
      return null;
    },
  });
  const client2 = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/defense/start')) return Response.json(buildStartResponse(body.session_id));
      failSubmitWrite = true;
      return Response.json(buildRespondResponse(body, aiTurn2Id, call2ClsId, call2QId));
    },
  });
  const aiFactory2 = () => new AiQuestionProvider({ client: client2 });
  const service2 = createSessionService({
    db: mem2.db,
    openingProvider: () => aiFactory2(),
    resolve: raw => resolveQuestionProvider(raw, aiFactory2),
  });

  const created = await service2.create({ thesis_id: thesisId }, actor);
  await assert.rejects(
    service2.submit(created.session_id, { turn_id: aiTurn1Id, student_answer: 'Test answer', input_mode: 'CHAT' }, actor),
    { code: 'SESSION_COMMIT_UNKNOWN' },
  );
  // Standalone write persisted with resultUsed=null because commit outcome is unknown
  const unknownCls = mem2.technicalLogs.get(call2ClsId);
  const unknownQ = mem2.technicalLogs.get(call2QId);
  assert.ok(unknownCls);
  assert.ok(unknownQ);
  assert.equal(unknownCls.sessionId, created.session_id);
  assert.equal(unknownCls.resultUsed, null);
  assert.equal(unknownCls.turnIndex, 1);
  assert.equal(unknownQ.resultUsed, null);
  assert.equal(unknownQ.turnIndex, 2);
});

test('D3.2.3 review: retry + SESSION_COMMIT_UNKNOWN keeps FAILED=false, SUCCESS=null (not landed) and preserves committed true (landed)', async () => {
  const retryFailCallId = '50000000-0000-4000-8000-0000000000b1';
  const retryOkCallId = '50000000-0000-4000-8000-0000000000b2';

  // Case A: Commit did NOT land on Create -> FAILED=false, SUCCESS=null
  let failCreateAfterCommit = false;
  const persistErrorsA = [];
  const memA = createMemoryDb({
    afterCommitError: () => {
      if (failCreateAfterCommit) {
        failCreateAfterCommit = false;
        const err = new Error('Connection closed');
        err.code = 'P1017';
        return err;
      }
      return null;
    },
  });
  const clientA = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      const res = buildStartResponse(body.session_id, body.thesis_id, aiTurn1Id);
      res.tech_log.call_id = retryOkCallId;
      res.tech_logs = [
        {
          call_id: retryFailCallId,
          model_name: 'gemini-3.5-flash-lite',
          input_tokens: null,
          output_tokens: null,
          latency_ms: 350,
          phase: 'QUESTION_GENERATION',
          attempt: 1,
          status: 'FAILED',
          error_code: 'LLM_RATE_LIMIT',
          agent_role: 'RESEARCH_AGENT',
          strategy: 'OPENING',
        },
        { ...res.tech_logs[0], call_id: retryOkCallId, attempt: 2 },
      ];
      failCreateAfterCommit = true;
      return Response.json(res);
    },
  });
  const serviceA = createSessionService({
    db: memA.db,
    openingProvider: () => new AiQuestionProvider({ client: clientA }),
    reportUnknown: () => {},
    onTechLogPersistError: id => persistErrorsA.push(id),
  });

  await assert.rejects(serviceA.create({ thesis_id: thesisId }, actor), { code: 'SESSION_COMMIT_UNKNOWN' });
  assert.equal(persistErrorsA.length, 0);
  assert.equal(memA.technicalLogs.get(retryFailCallId).resultUsed, false);
  assert.equal(memA.technicalLogs.get(retryOkCallId).resultUsed, null);

  // Case B: Commit DID land on Create (keepCommitOnAfterCommitError=true) ->
  // standalone skips duplicates, verifies compatible committed rows, preserves resultUsed=true and sessionId!
  let failCreateLanded = false;
  const persistErrorsB = [];
  const memB = createMemoryDb({
    keepCommitOnAfterCommitError: true,
    afterCommitError: () => {
      if (failCreateLanded) {
        failCreateLanded = false;
        const err = new Error('Connection closed after commit');
        err.code = 'P1017';
        return err;
      }
      return null;
    },
  });
  const clientB = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      const res = buildStartResponse(body.session_id, body.thesis_id, aiTurn1Id);
      res.tech_log.call_id = retryOkCallId;
      res.tech_logs = [
        {
          call_id: retryFailCallId,
          model_name: 'gemini-3.5-flash-lite',
          input_tokens: null,
          output_tokens: null,
          latency_ms: 350,
          phase: 'QUESTION_GENERATION',
          attempt: 1,
          status: 'FAILED',
          error_code: 'LLM_RATE_LIMIT',
          agent_role: 'RESEARCH_AGENT',
          strategy: 'OPENING',
        },
        { ...res.tech_logs[0], call_id: retryOkCallId, attempt: 2 },
      ];
      failCreateLanded = true;
      return Response.json(res);
    },
  });
  const serviceB = createSessionService({
    db: memB.db,
    openingProvider: () => new AiQuestionProvider({ client: clientB }),
    reportUnknown: () => {},
    onTechLogPersistError: id => persistErrorsB.push(id),
  });

  await assert.rejects(serviceB.create({ thesis_id: thesisId }, actor), { code: 'SESSION_COMMIT_UNKNOWN' });
  assert.equal(persistErrorsB.length, 0);
  const committedFail = memB.technicalLogs.get(retryFailCallId);
  const committedOk = memB.technicalLogs.get(retryOkCallId);
  assert.equal(committedFail.resultUsed, false);
  assert.equal(committedOk.resultUsed, true); // Must NOT be overwritten to null
  assert.equal(committedOk.sessionId, committedOk.requestSessionId); // Must NOT be overwritten to null
});

test('D3.2.3 review: logging integrity (missing delegate rolls back in-tx, standalone warns via callback, duplicate conflict detected)', async () => {
  // 1) Missing technicalLog delegate in-tx MUST NOT silently skip -> rolls back session & warns on standalone
  const missingWarnings = [];
  const memMissing = createMemoryDb({ omitTechnicalLog: true });
  const clientMissing = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      return Response.json(buildStartResponse(body.session_id, body.thesis_id, aiTurn1Id));
    },
  });
  const serviceMissing = createSessionService({
    db: memMissing.db,
    openingProvider: () => new AiQuestionProvider({ client: clientMissing }),
    onTechLogPersistError: id => missingWarnings.push(id),
  });
  await assert.rejects(serviceMissing.create({ thesis_id: thesisId }, actor), { code: 'INTERNAL_ERROR' });
  assert.equal(memMissing.sessions.size, 0);
  assert.equal(memMissing.turns.size, 0);
  assert.equal(missingWarnings.length, 1);
  assert.match(missingWarnings[0], /^[0-9a-f-]{36}$/i);

  // 2) Standalone persistence failure warns via callback AND preserves original AI error
  const standaloneWarnings = [];
  const memErr = createMemoryDb({
    onTechLogCreateError: () => new Error('DB disk full'),
  });
  const clientErr = createDefenseApiClient({
    baseUrl: 'http://ai.invalid',
    fetch: async () => new Response(JSON.stringify({
      error: { code: 'LLM_TIMEOUT', message: 'timeout' },
      tech_logs: [{
        call_id: '50000000-0000-4000-8000-0000000000c1',
        model_name: 'gemini-3.5-flash-lite',
        input_tokens: null,
        output_tokens: null,
        latency_ms: 5000,
        phase: 'QUESTION_GENERATION',
        attempt: 1,
        status: 'FAILED',
        error_code: 'LLM_TIMEOUT',
        agent_role: 'RESEARCH_AGENT',
        strategy: 'OPENING',
      }],
    }), { status: 504 }),
  });
  const serviceErr = createSessionService({
    db: memErr.db,
    openingProvider: () => new AiQuestionProvider({ client: clientErr }),
    onTechLogPersistError: id => standaloneWarnings.push(id),
  });
  await assert.rejects(serviceErr.create({ thesis_id: thesisId }, actor), { code: 'QUESTION_PROVIDER_TIMEOUT' });
  assert.equal(standaloneWarnings.length, 1);
  assert.match(standaloneWarnings[0], /^[0-9a-f-]{36}$/i);

  // 3) Duplicate callId: identical payload is idempotent; different session or payload raises conflict without overwriting
  const memDup = createMemoryDb();
  const baseLog = {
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
  };
  const sid1 = '10000000-0000-4000-8000-000000000001';
  const sid2 = '10000000-0000-4000-8000-000000000002';

  // Insert initial committed log
  await memDup.db.$transaction(async tx => {
    const inserted = await persistTechnicalLogsInTx(tx, {
      logs: [baseLog],
      sessionId: sid1,
      requestSessionId: sid1,
      generatedTurnIndex: 1,
      resultUsed: true,
    });
    assert.equal(inserted, 1);
  });

  // Identical duplicate -> idempotent (returns 0, does not throw)
  await memDup.db.$transaction(async tx => {
    const inserted = await persistTechnicalLogsInTx(tx, {
      logs: [baseLog],
      sessionId: sid1,
      requestSessionId: sid1,
      generatedTurnIndex: 1,
      resultUsed: true,
    });
    assert.equal(inserted, 0);
  });

  // Conflicting session -> throws TechnicalLogPersistenceError('TECHNICAL_LOG_CONFLICT') and preserves existing row
  await assert.rejects(
    memDup.db.$transaction(async tx => {
      await persistTechnicalLogsInTx(tx, {
        logs: [baseLog],
        sessionId: sid2,
        requestSessionId: sid2,
        generatedTurnIndex: 1,
        resultUsed: true,
      });
    }),
    err => err instanceof TechnicalLogPersistenceError && err.code === 'TECHNICAL_LOG_CONFLICT',
  );
  assert.equal(memDup.technicalLogs.get(call1Id).sessionId, sid1);

  // Conflicting payload (different input_tokens) -> throws TechnicalLogPersistenceError('TECHNICAL_LOG_CONFLICT')
  await assert.rejects(
    memDup.db.$transaction(async tx => {
      await persistTechnicalLogsInTx(tx, {
        logs: [{ ...baseLog, input_tokens: 999 }],
        sessionId: sid1,
        requestSessionId: sid1,
        generatedTurnIndex: 1,
        resultUsed: true,
      });
    }),
    err => err instanceof TechnicalLogPersistenceError && err.code === 'TECHNICAL_LOG_CONFLICT',
  );
  assert.equal(memDup.technicalLogs.get(call1Id).inputTokens, 620);
});
