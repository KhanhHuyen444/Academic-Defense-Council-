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
    defenseTurn: { findMany: async () => [{ turnIndex: 1 },{ turnIndex: 2 }] },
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
