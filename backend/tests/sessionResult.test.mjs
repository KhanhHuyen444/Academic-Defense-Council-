import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../dist/app.js';
import { createSessionService } from '../dist/services/sessionService.js';

test('student result HTTP scope, publication and exact public DTO', async t => {
  const previous = process.env.AUTH_DEMO_BYPASS;
  const id = randomUUID(), lecturerId = randomUUID();
  const student = '00000000-0000-0000-0000-000000000001';
  const user = { role: 'STUDENT', email: 'student@demo.edu', fullName: 'Student' };
  const row = { id, thesisId: randomUUID(), status: 'COMPLETED', condition: 'C',
    startedAt: new Date(1), endedAt: new Date(2), user, userId: student,
    document: { title: 'Thesis', userId: student }, hitlApproved: false, independentLocked: true,
    sharedState: 'PRIVATE', techLogs: ['PRIVATE'], assessments: ['PRIVATE'], hitlReview: null };
  const dimensions = Object.fromEntries(['D1','D2','D3','D4','D5'].map(k =>
    [k,{ score: 3, rationale: 'Reason', evidence_turns: [1] }]));
  const final = { sessionId: id, scorerType: 'FINAL_POST_HITL', isLocked: true,
    raterId: lecturerId, dimensionsJson: dimensions, overallFeedback: 'Feedback', overrideReason: 'PRIVATE' };
  let reads = 0;
  const tx = {
    user: { findUnique: async () => user },
    defenseSession: { findFirst: async ({ where }) =>
      where.id === id && where.userId === row.userId && where.document.userId === row.document.userId &&
      where.status === row.status ? row : null },
    assessment: { findUnique: async ({ where, select }) => {
      reads++;
      assert.deepEqual(where.sessionId_scorerType,{ sessionId: id, scorerType: 'FINAL_POST_HITL' });
      assert.ok(!select.overrideReason);
      return final;
    } },
    defenseTurn: { findMany: async () => [{ turnIndex: 1, studentAnswer: 'Answer' },{ turnIndex: 2, studentAnswer: null }] },
  };
  const service = createSessionService({ db: { $transaction: async (fn, options) => {
    assert.equal(options.isolationLevel,'RepeatableRead');
    return fn(tx);
  } } });
  const server = createApp(undefined,{ service }).listen(0,'127.0.0.1');
  t.after(() => {
    server.close();
    server.closeAllConnections();
    if (previous === undefined) delete process.env.AUTH_DEMO_BYPASS;
    else process.env.AUTH_DEMO_BYPASS = previous;
  });
  await once(server,'listening');
  async function get(status, code, role = 'STUDENT', key = id) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/sessions/' + key + '/result',
      { headers: { 'x-demo-role': role } });
    const body = await res.json();
    assert.equal(res.status,status);
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.ok(!JSON.stringify(body).includes('PRIVATE'));
    if (code) {
      assert.deepEqual(Object.keys(body),['error']);
      assert.deepEqual(Object.keys(body.error).sort(),['code','message']);
      assert.equal(body.error.code,code);
    }
    return body;
  }
  process.env.AUTH_DEMO_BYPASS = 'false';
  await get(401,'INVALID_USER');
  process.env.AUTH_DEMO_BYPASS = 'true';
  await get(403,'NOT_AUTHORIZED','LECTURER');
  await get(400,'INVALID_SESSION_ID','STUDENT','bad');
  await get(404,'SESSION_NOT_FOUND','STUDENT',randomUUID());
  await get(404,'RESULT_NOT_PUBLISHED');
  row.hitlReview = { reviewStatus: 'NEEDS_REVIEW', approvedAt: null, draft: 'PRIVATE' };
  await get(404,'RESULT_NOT_PUBLISHED');
  row.hitlApproved = true;
  await get(500,'INTERNAL_ERROR');
  row.hitlReview = { reviewStatus: 'APPROVED', approvedAt: new Date(3), lecturerId,
    lecturer: { fullName: 'Lecturer' }, reviewReason: 'PRIVATE' };
  for (const entity of [row,row.document]) {
    entity.userId = randomUUID();
    await get(404,'SESSION_NOT_FOUND');
    entity.userId = student;
  }
  assert.equal(reads,0);
  final.isLocked = false;
  await get(500,'INTERNAL_ERROR');
  final.isLocked = true;
  dimensions.D1.evidence_turns = [3];
  await get(500,'INTERNAL_ERROR');
  dimensions.D1.evidence_turns = [1];
  assert.deepEqual(await get(200),{
    session_id: id, thesis_title: 'Thesis', student_name: 'Student', started_at: new Date(1).toISOString(),
    ended_at: new Date(2).toISOString(), turn_count: 2, review_status: 'APPROVED',
    ai_visible: false, ai_pre_hitl: null, published: { lecturer_name: 'Lecturer',
      approved_at: new Date(3).toISOString(), assessment: { session_id: id,
        scorer_type: 'FINAL_POST_HITL', dimensions, overall_feedback: 'Feedback' } },
  });
});

test('student result rejects published assessment referencing unanswered or whitespace-only evidence_turns', async t => {
  const previous = process.env.AUTH_DEMO_BYPASS;
  process.env.AUTH_DEMO_BYPASS = 'true';
  const id = randomUUID(), lecturerId = randomUUID();
  const student = '00000000-0000-0000-0000-000000000001';
  const user = { role: 'STUDENT', email: 'student@demo.edu', fullName: 'Student' };
  const row = {
    id, thesisId: randomUUID(), status: 'COMPLETED', condition: 'C',
    startedAt: new Date(1), endedAt: new Date(2), user, userId: student,
    document: { title: 'Thesis', userId: student }, hitlApproved: true, independentLocked: true,
    hitlReview: { reviewStatus: 'APPROVED', approvedAt: new Date(3), lecturerId, lecturer: { fullName: 'Lecturer' } },
  };
  const dimensions = Object.fromEntries(['D1','D2','D3','D4','D5'].map(k =>
    [k,{ score: 3, rationale: 'Reason', evidence_turns: [1] }]));
  const final = { sessionId: id, scorerType: 'FINAL_POST_HITL', isLocked: true,
    raterId: lecturerId, dimensionsJson: dimensions, overallFeedback: 'Feedback' };
  let capturedSelect = null;
  const tx = {
    user: { findUnique: async () => user },
    defenseSession: { findFirst: async () => row },
    assessment: { findUnique: async () => final },
    defenseTurn: { findMany: async ({ select }) => {
      capturedSelect = select;
      return [
        { turnIndex: 1, studentAnswer: 'Valid answer' },
        { turnIndex: 2, studentAnswer: null },
        { turnIndex: 3, studentAnswer: '   \t\n ' },
      ];
    } },
  };
  const service = createSessionService({ db: { $transaction: async fn => fn(tx) } });
  const server = createApp(undefined,{ service }).listen(0,'127.0.0.1');
  t.after(() => {
    server.close();
    server.closeAllConnections();
    if (previous === undefined) delete process.env.AUTH_DEMO_BYPASS;
    else process.env.AUTH_DEMO_BYPASS = previous;
  });
  await once(server,'listening');
  const fetchResult = async () => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/sessions/' + id + '/result',
      { headers: { 'x-demo-role': 'STUDENT' } });
    return { status: res.status, body: await res.json() };
  };

  dimensions.D1.evidence_turns = [2];
  const r2 = await fetchResult();
  assert.equal(r2.status, 500);
  assert.equal(r2.body.error.code, 'INTERNAL_ERROR');
  assert.deepEqual(capturedSelect, { turnIndex: true, studentAnswer: true });

  dimensions.D1.evidence_turns = [3];
  const r3 = await fetchResult();
  assert.equal(r3.status, 500);
  assert.equal(r3.body.error.code, 'INTERNAL_ERROR');

  dimensions.D1.evidence_turns = [1];
  const r1 = await fetchResult();
  assert.equal(r1.status, 200);
  assert.equal(r1.body.turn_count, 3);
});

test('sessionService.end does not enqueue AI assessment job for whitespace-only or null studentAnswer', async () => {
  const sessionId = randomUUID(), thesisId = randomUUID(), turn1Id = randomUUID(), turn2Id = randomUUID();
  const studentId = '00000000-0000-0000-0000-000000000001';
  const actor = { id: studentId, role: 'STUDENT', email: 'student@demo.edu', fullName: 'Student' };
  const makeSession = turn1Answer => {
    const jobs = [];
    const domainContext = {
      thesis_id: thesisId, field: 'CS', topic: 'Topic', summary: 'Summary',
      methodology: 'Method', technologies: ['Node'], key_objectives: ['Obj'],
    };
    const turns = turn1Answer === null
      ? [{
          id: turn1Id, sessionId, turnIndex: 1, agentRole: 'RESEARCH_AGENT', strategy: 'OPENING',
          inputMode: 'CHAT', evidenceChunks: [], rawAiQuestion: 'Q1', studentAnswer: null,
          answerAssessment: null, createdAt: new Date(1),
        }]
      : [
          {
            id: turn1Id, sessionId, turnIndex: 1, agentRole: 'RESEARCH_AGENT', strategy: 'OPENING',
            inputMode: 'CHAT', evidenceChunks: [], rawAiQuestion: 'Q1', studentAnswer: turn1Answer,
            answerAssessment: null, createdAt: new Date(1),
          },
          {
            id: turn2Id, sessionId, turnIndex: 2, agentRole: 'METHOD_AGENT', strategy: 'PROBE',
            inputMode: 'CHAT', evidenceChunks: [], rawAiQuestion: 'Q2', studentAnswer: null,
            answerAssessment: null, createdAt: new Date(2),
          },
        ];
    const currentTurnId = turns[turns.length - 1].id;
    const row = {
      id: sessionId, thesisId, userId: studentId, condition: 'C', status: 'ACTIVE',
      startedAt: new Date(1), endedAt: null,
      document: { userId: studentId, status: 'READY' },
      sharedState: {
        schema_version: 1,
        provider: { mode: 'AI', version: 'ai-defense-v1' },
        revision: 1,
        state: {
          session_id: sessionId, thesis_id: thesisId, condition: 'C',
          turn_index: turns.length, current_turn_id: currentTurnId,
        },
        state_snapshot: {
          schema_version: 1,
          current_turn_id: currentTurnId,
          state: {
            session_id: sessionId, thesis_id: thesisId, condition: 'C',
            turn_index: turns.length, current_topic: 'Topic',
            current_agent: turns[turns.length - 1].agentRole,
            followups_on_current_topic: 0, max_followups_per_topic: 2,
            covered_topics: [], asked_topics: [], resolved_topics: [], unresolved_issues: [],
            history: turns.map(t => ({
              turn_id: t.id, turn_index: t.turnIndex, agent_role: t.agentRole, strategy: t.strategy,
              raw_ai_question: t.rawAiQuestion, student_answer: t.studentAnswer, evidence_chunks: [],
            })),
            domain_context: domainContext,
            last_retrieved_chunks: [{ chunk_id: randomUUID(), page_number: 1, content: 'Excerpt', score: 0.9 }],
            last_retrieval_query: 'Topic',
          },
        },
      },
      turns,
    };
    const tx = {
      $queryRaw: async () => [{ id: sessionId }],
      user: { findUnique: async () => ({ id: studentId, role: 'STUDENT', email: actor.email }) },
      defenseSession: {
        findFirst: async () => row,
        update: async ({ data }) => ({ ...row, ...data }),
      },
      assessment: { findUnique: async () => null },
      aiAssessmentJob: { createMany: async ({ data }) => { jobs.push(...data); return { count: data.length }; } },
    };
    return { service: createSessionService({ db: { $transaction: async fn => fn(tx) } }), jobs };
  };

  const nullRun = makeSession(null);
  await nullRun.service.end(sessionId, {}, actor);
  assert.equal(nullRun.jobs.length, 0);

  const validRun = makeSession('Valid answer');
  await validRun.service.end(sessionId, {}, actor);
  assert.equal(validRun.jobs.length, 1);
});
