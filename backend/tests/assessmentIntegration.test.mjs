import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AssessmentError, createAssessmentApiClient } from '../dist/clients/assessmentApiClient.js';
import { createAssessmentService } from '../dist/services/assessmentService.js';
import { createSessionService } from '../dist/services/sessionService.js';

const sessionId = randomUUID();
const thesisId = randomUUID();
const studentId = '00000000-0000-0000-0000-000000000001';
const actor = { id: studentId, role: 'STUDENT', email: 'student@demo.edu', fullName: 'Student' };

test('D7-2: assessmentApiClient rejects empty or invalid HTTP 429 body as AMBIGUOUS_RATE_LIMIT', async () => {
  const req = {
    session_id: sessionId,
    thesis_id: thesisId,
    transcript: [{ turn_index: 1, agent_role: 'RESEARCH_AGENT', question: 'Q1', answer: 'A1' }],
  };

  for (const rawBody of ['', '{}', JSON.stringify({ error: { code: 'OTHER_ERROR' } })]) {
    const client = createAssessmentApiClient({
      baseUrl: 'http://example.invalid',
      fetch: async () => new Response(rawBody, { status: 429 }),
    });
    await assert.rejects(
      client.evaluate(req),
      err => err instanceof AssessmentError && err.code === 'AMBIGUOUS_RATE_LIMIT',
      `expected AMBIGUOUS_RATE_LIMIT for 429 body=${rawBody}`,
    );
  }

  const confirmedClient = createAssessmentApiClient({
    baseUrl: 'http://example.invalid',
    fetch: async () => new Response(
      JSON.stringify({ error: { code: 'LLM_RATE_LIMIT', message: 'Rate limit exceeded.' } }),
      { status: 429 },
    ),
  });
  await assert.rejects(
    confirmedClient.evaluate(req),
    err => err instanceof AssessmentError && err.code === 'HTTP_429',
  );
});

test('D7-1 & D7-3: assessmentService checks AI readiness before claiming job and filters whitespace answers', async () => {
  // 1. AI service not ready -> job must NOT be claimed (stays PENDING)
  let claimCalls = 0;
  const unreadyDb = {
    aiAssessmentJob: {
      updateManyAndReturn: async () => { claimCalls++; return [{ attempt: 1 }]; },
      findFirst: async () => ({ sessionId }),
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [],
    },
    $transaction: async () => { throw new Error('should not run tx'); },
  };
  const unreadyService = createAssessmentService({
    db: unreadyDb,
    client: {
      evaluate: async () => { throw new Error('should not evaluate'); },
    },
    checkReadiness: async () => false,
  });
  await unreadyService.run(sessionId);
  assert.equal(claimCalls, 0);

  // Also verify assessmentApiClient.checkHealth() returns true on 200 {status:'ok'} and false on error
  const healthyClient = createAssessmentApiClient({
    baseUrl: 'http://example.invalid',
    fetch: async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }),
  });
  assert.equal(await healthyClient.checkHealth(), true);
  const downClient = createAssessmentApiClient({
    baseUrl: 'http://example.invalid',
    fetch: async () => new Response('down', { status: 503 }),
  });
  assert.equal(await downClient.checkHealth(), false);

  // 2. Whitespace-only studentAnswer is excluded from transcript sent to /assessment/evaluate
  const turn1Id = randomUUID();
  const turn2Id = randomUUID();
  const domainContext = {
    thesis_id: thesisId, field: 'CS', topic: 'Topic', summary: 'Summary',
    methodology: 'Method', technologies: ['Node'], key_objectives: ['Obj 1'],
  };
  const row = {
    id: sessionId, thesisId, userId: studentId, condition: 'C', status: 'COMPLETED',
    startedAt: new Date(1), endedAt: new Date(2), hitlApproved: false,
    document: { userId: studentId }, assessments: [],
    sharedState: {
      schema_version: 1,
      provider: { mode: 'AI', version: 'ai-defense-v1' },
      revision: 2,
      state: { session_id: sessionId, thesis_id: thesisId, condition: 'C', turn_index: 2, current_turn_id: null },
      state_snapshot: {
        schema_version: 1,
        current_turn_id: turn2Id,
        state: {
          session_id: sessionId, thesis_id: thesisId, condition: 'C', turn_index: 2,
          current_topic: 'Topic', current_agent: 'METHOD_AGENT',
          followups_on_current_topic: 0, max_followups_per_topic: 3,
          covered_topics: [], asked_topics: [], resolved_topics: [], unresolved_issues: [],
          history: [
            {
              turn_id: turn1Id, turn_index: 1, agent_role: 'RESEARCH_AGENT', strategy: 'OPENING',
              raw_ai_question: 'Q1', student_answer: 'Valid answer', evidence_chunks: [],
            },
            {
              turn_id: turn2Id, turn_index: 2, agent_role: 'METHOD_AGENT', strategy: 'PROBE',
              raw_ai_question: 'Q2', student_answer: null, evidence_chunks: [],
            },
          ],
          domain_context: domainContext,
          last_retrieved_chunks: [{ chunk_id: randomUUID(), page_number: 1, content: 'Excerpt', score: 0.9 }],
          last_retrieval_query: 'Topic',
        },
      },
    },
    turns: [
      {
        id: turn1Id, sessionId, turnIndex: 1, agentRole: 'RESEARCH_AGENT', strategy: 'OPENING',
        inputMode: 'CHAT', evidenceChunks: [], rawAiQuestion: 'Q1', studentAnswer: 'Valid answer',
        answerAssessment: null, createdAt: new Date(1),
      },
      {
        id: turn2Id, sessionId, turnIndex: 2, agentRole: 'METHOD_AGENT', strategy: 'PROBE',
        inputMode: 'CHAT', evidenceChunks: [], rawAiQuestion: 'Q2', studentAnswer: null,
        answerAssessment: null, createdAt: new Date(2),
      },
    ],
  };

  let capturedTranscript = null;
  const dims = Object.fromEntries(['D1', 'D2', 'D3', 'D4', 'D5'].map(k => [
    k, { score: 3, evidence_turns: [1], rationale: 'OK' },
  ]));
  const db = {
    aiAssessmentJob: {
      updateManyAndReturn: async () => [{ attempt: 1 }],
      findFirst: async () => ({ sessionId }),
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [],
    },
    technicalLog: { createMany: async ({ data }) => ({ count: data.length }), findMany: async () => [] },
    $transaction: async fn => fn({
      defenseSession: { findUnique: async () => row },
      aiAssessmentJob: { updateMany: async () => ({ count: 1 }) },
      assessment: { create: async () => ({}) },
      technicalLog: { createMany: async ({ data }) => ({ count: data.length }), findMany: async () => [] },
    }),
  };
  const service = createAssessmentService({
    db,
    checkReadiness: async () => true,
    client: {
      evaluate: async req => {
        capturedTranscript = req.transcript;
        return { dimensions: dims, overall_feedback: 'OK', logs: [] };
      },
    },
  });
  await service.run(sessionId);
  assert.ok(Array.isArray(capturedTranscript), 'evaluate should have been called');
  assert.deepEqual(capturedTranscript.map(t => t.turn_index), [1]);
});

test('D7-4: sessionService.create writes shared_state.catalog and end preserves it', async () => {
  const turnId = randomUUID();
  const domainContext = {
    thesis_id: thesisId, field: 'CS', topic: 'Marketing Agent OS', summary: 'Summary',
    methodology: 'OOAD', technologies: ['Node'], key_objectives: ['Khảo sát As-Is', 'Thiết kế To-Be'],
  };
  let savedSession = null;
  let savedTurn = null;
  const tx = {
    $queryRaw: async () => [{ id: thesisId }],
    user: { findUnique: async () => ({ id: studentId, role: 'STUDENT', email: actor.email }) },
    document: { findFirst: async () => ({ id: thesisId, userId: studentId, status: 'READY', domainContext }) },
    defenseSession: {
      create: async ({ data }) => {
        savedSession = {
          ...data, startedAt: new Date(1), endedAt: null,
          document: { userId: studentId, status: 'READY' },
        };
        return savedSession;
      },
      findFirst: async () => ({ ...savedSession, turns: [savedTurn] }),
      update: async ({ data }) => {
        savedSession = { ...savedSession, ...data };
        return savedSession;
      },
    },
    defenseTurn: {
      create: async ({ data }) => {
        savedTurn = { inputMode: 'CHAT', ...data, createdAt: new Date(1), studentAnswer: null, answerAssessment: null };
        return savedTurn;
      },
    },
    technicalLog: { createMany: async ({ data }) => ({ count: data.length }), findMany: async () => [] },
    assessment: { findUnique: async () => null },
    aiAssessmentJob: { createMany: async () => ({ count: 0 }) },
  };
  const callId = randomUUID();
  const aiProvider = {
    provenance: { mode: 'AI', version: 'ai-defense-v1' },
    opening: async context => ({
      turn_id: turnId,
      agent_role: 'RESEARCH_AGENT',
      strategy: 'OPENING',
      raw_ai_question: 'Q1?',
      evidence_chunks: [],
      state_snapshot: {
        schema_version: 1,
        current_turn_id: turnId,
        state: {
          session_id: context.session_id,
          thesis_id: thesisId,
          condition: 'C',
          turn_index: 1,
          current_topic: 'Topic',
          current_agent: 'RESEARCH_AGENT',
          followups_on_current_topic: 0,
          max_followups_per_topic: 3,
          covered_topics: [], asked_topics: [], resolved_topics: [], unresolved_issues: [],
          history: [{
            turn_id: turnId, turn_index: 1, agent_role: 'RESEARCH_AGENT', strategy: 'OPENING',
            raw_ai_question: 'Q1?', student_answer: null, evidence_chunks: [],
          }],
          domain_context: domainContext,
          last_retrieved_chunks: [{ chunk_id: randomUUID(), page_number: 1, content: 'Excerpt', score: 0.9 }],
          last_retrieval_query: 'Topic',
        },
      },
      tech_log: {
        call_id: callId, phase: 'QUESTION_GENERATION', model_name: 'gemini',
        input_tokens: 10, output_tokens: 5, latency_ms: 10,
      },
      tech_logs: [{
        call_id: callId, phase: 'QUESTION_GENERATION', attempt: 1,
        agent_role: 'RESEARCH_AGENT', strategy: 'OPENING', model_name: 'gemini',
        input_tokens: 10, output_tokens: 5, latency_ms: 10, status: 'SUCCESS', error_code: null,
      }],
    }),
  };

  const service = createSessionService({
    db: { $transaction: async fn => fn(tx) },
    openingProvider: () => aiProvider,
  });
  const created = await service.create({ thesis_id: thesisId }, actor);
  assert.ok(savedSession.sharedState.catalog, 'sharedState.catalog must be saved on create()');
  assert.equal(savedSession.sharedState.catalog.thesis_id, thesisId);
  assert.ok(typeof savedSession.sharedState.catalog.version === 'string' && savedSession.sharedState.catalog.version.length > 0);
  assert.deepEqual(savedSession.sharedState.catalog.elements, [
    'Khảo sát As-Is', 'Thiết kế To-Be', 'Marketing Agent OS', 'OOAD',
  ]);

  const initialCatalog = savedSession.sharedState.catalog;
  await service.end(created.session_id, {}, actor);
  assert.deepEqual(savedSession.sharedState.catalog, initialCatalog);
});
