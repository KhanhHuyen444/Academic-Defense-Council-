import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { PrismaClient } from '@prisma/client';
import { createSessionRouter } from '../dist/routes/sessionRoutes.js';
import { createLecturerRouter } from '../dist/routes/lecturerRoutes.js';
import { createSessionService } from '../dist/services/sessionService.js';
import { createLecturerService } from '../dist/services/lecturerService.js';
import { createAssessmentService } from '../dist/services/assessmentService.js';
import { createAssessmentApiClient } from '../dist/clients/assessmentApiClient.js';

const student = '00000000-0000-0000-0000-000000000001';
const lecturer = '00000000-0000-0000-0000-000000000002';
const id = randomUUID(), thesisId = randomUUID(), other = randomUUID();
const marker = 'D7-test-' + id;
const dimensions = n => Object.fromEntries(['D1','D2','D3','D4','D5'].map(k =>
  [k, { score: n, evidence_turns: [1], rationale: 'reason-' + n }]));
const score = (type,n) => ({ session_id: id, scorer_type: type, dimensions: dimensions(n),
  overall_feedback: 'feedback-' + n });

function fixture() {
  const history = ['answer',null].map((student_answer,i) => ({
    turn_id: randomUUID(), turn_index: i+1, student_answer, raw_ai_question: 'Q'+i,
    agent_role: 'RESEARCH_AGENT', strategy: i ? 'CLARIFY' : 'OPENING', evidence_chunks: [],
  }));
  const state = { session_id: id, thesis_id: thesisId, condition: 'C', turn_index: 2 };
  const current_turn_id = history[1].turn_id;
  const sharedState = {
    schema_version: 1, revision: 2, provider: { mode: 'AI', version: 'ai-defense-v1' },
    state: { ...state, current_turn_id },
    state_snapshot: { schema_version: 1, current_turn_id, state: {
      ...state, history, current_topic: 'topic', current_agent: 'RESEARCH_AGENT',
      followups_on_current_topic: 1, max_followups_per_topic: 3, covered_topics: [],
      asked_topics: ['topic'], resolved_topics: [], unresolved_issues: [],
      domain_context: { thesis_id: thesisId, field: '', topic: '', technologies: [],
        methodology: '', key_objectives: [], summary: '' },
      last_retrieved_chunks: [{ chunk_id: randomUUID(), page_number: 1, content: 'source', score: 1 }],
      last_retrieval_query: 'topic',
    } },
  };
  return { id, thesisId, userId: student, sharedState, turns: { create: history.map(t => ({
    id: t.turn_id, turnIndex: t.turn_index, agentRole: t.agent_role, strategy: t.strategy,
    rawAiQuestion: t.raw_ai_question, studentAnswer: t.student_answer, evidenceChunks: [],
  })) } };
}

async function listen(t, app) {
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

// Opt in with D7_TEST_PASSWORD for the dedicated adc-d7-test cluster only.
// Never fall back to DATABASE_URL. Pin the cluster independently of the TCP listener.
test('D7 PostgreSQL workflow', { skip: !process.env.D7_TEST_PASSWORD, timeout: 60000 }, async t => {
  assert.notEqual(process.env.NODE_ENV,'production');
  const url = new URL('postgresql://d7_test@127.0.0.1:55432/defense_council?schema=public');
  url.password = process.env.D7_TEST_PASSWORD;
  const pg = new PrismaClient({ datasourceUrl: url.href });
  t.after(() => pg.$disconnect());
  const old = process.env.AUTH_DEMO_BYPASS;
  process.env.AUTH_DEMO_BYPASS = 'true';
  t.after(() => {
    if (old === undefined) delete process.env.AUTH_DEMO_BYPASS;
    else process.env.AUTH_DEMO_BYPASS = old;
  });

  // Every write, including cleanup and standalone worker claims, runs on the
  // same transaction connection as this check. Never run global recovery.
  function guarded(fn, options) {
    return pg.$transaction(async tx => {
      const [identity] = await tx.$queryRaw`SELECT system_identifier::text AS cluster,
        current_database() AS db, current_schema() AS schema, current_user::text AS usr
        FROM pg_control_system()`;
      assert.deepEqual(identity, { cluster: '7725310978152869926', db: 'defense_council',
        schema: 'public', usr: 'd7_test' });
      return fn(tx);
    }, options);
  }
  const db = { $transaction: guarded,
    user: { findUnique: args => guarded(tx => tx.user.findUnique(args)) },
    aiAssessmentJob: Object.fromEntries(['updateManyAndReturn','findFirst','updateMany'].map(method =>
      [method, args => guarded(tx => tx.aiAssessmentJob[method](args))])),
  };
  await guarded(async tx => {
    for (const [uid, role, email] of [[student,'STUDENT','student@demo.edu'],[lecturer,'LECTURER','lecturer@demo.edu']])
      assert.equal(await tx.user.count({ where: { id: uid, role, email } }),1);
    await tx.user.create({ data: { id: other, email: id+'@example.invalid', role: 'STUDENT',
      fullName: marker, passwordHash: 'unused' } });
    await tx.document.create({ data: { id: thesisId, userId: student, title: marker,
      fileName: marker+'.pdf', filePath: marker, status: 'READY' } });
    await tx.defenseSession.create({ data: fixture() });
  });
  t.after(() => guarded(async tx => {
    assert.equal((await tx.defenseSession.deleteMany({ where: { id, thesisId } })).count,1);
    assert.equal((await tx.document.deleteMany({ where: { id: thesisId, title: marker } })).count,1);
    assert.equal((await tx.user.deleteMany({ where: { id: other, fullName: marker } })).count,1);
  }));

  const calls = [];
  const mock = express();
  mock.use(express.json());
  mock.post('/assessment/evaluate', (req,res) => {
    calls.push(req.body);
    if (calls.length === 1) return res.status(429).json({ error: { code: 'LLM_RATE_LIMIT' } });
    res.json(score('AI_PRE_HITL',3));
  });
  const client = createAssessmentApiClient({ baseUrl: await listen(t,mock) });
  let time = Date.now();
  const worker = createAssessmentService({ db, client, now: () => new Date(time) });
  const app = express();
  app.use('/api/sessions',createSessionRouter({ service: createSessionService({ db }) }));
  app.use('/api/lecturer/sessions',createLecturerRouter(createLecturerService(db)));
  const base = await listen(t,app);
  function keys(value, names) {
    assert.deepEqual(Object.keys(value).sort(), names.split(' ').sort());
  }
  async function api(path, body, status = 200, role, origin = base) {
    const isStudent = ['end','result'].includes(path);
    const root = isStudent ? '/api/sessions' : '/api/lecturer/sessions';
    const route = path === 'list' ? root : root+'/'+id+(path ? '/'+path : '');
    const res = await fetch(origin+route, { method: !body ? 'GET' : path === 'draft' ? 'PUT' : 'POST',
      headers: { 'x-demo-role': role ?? (isStudent ? 'STUDENT' : 'LECTURER'), 'content-type': 'application/json' },
      body: JSON.stringify(body) });
    const json = await res.json();
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.match(res.headers.get('content-type'),/^application\/json/);
    assert.equal(res.status,status || (json.error ? 409 : 200),json.error?.code);
    if (!res.ok) {
      keys(json,'error');
      keys(json.error,'code message');
      assert.equal(typeof json.error.message,'string');
    } else if (['draft','review','lock','approve'].includes(path)) {
      keys(json,'session_id review_status revision updated_at draft independent independent_locked review_reason final_post_hitl lecturer approved_at');
      assert.equal(json.session_id,id);
    }
    return json;
  }
  const job = () => guarded(tx => tx.aiAssessmentJob.findUniqueOrThrow({ where: { sessionId: id } }));
  const snapshot = () => guarded(tx => tx.defenseSession.findUniqueOrThrow({
    where: { id }, include: { assessments: { orderBy: { id: 'asc' } }, hitlReview: true },
  }));
  await t.test('End, atomic claim, 429 retry and duplicate prevention', async () => {
    await api('end',{});
    await api('end',{});
    assert.equal((await job()).status,'PENDING');
    const race = () => Promise.all([worker.run(id),worker.run(id)]);
    await race();
    const failed = await job();
    assert.equal(failed.status,'FAILED');
    assert.equal(failed.attempt,1);
    assert.ok(failed.nextRetryAt);
    assert.equal((await snapshot()).status,'COMPLETED');
    await worker.run(id);
    assert.equal(calls.length,1);
    time = failed.nextRetryAt.getTime()+1;
    await race();
    await worker.run(id);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1],{ session_id: id, thesis_id: thesisId, transcript: [
      { turn_index: 1, agent_role: 'RESEARCH_AGENT', question: 'Q0', answer: 'answer' }] });
    const done = await job();
    assert.equal(done.status,'SUCCEEDED');
    assert.equal(done.attempt,2);
    assert.equal(done.leaseExpiresAt,null);
    assert.equal(done.nextRetryAt,null);
    const { assessments } = await snapshot();
    assert.equal(assessments.length,1);
    assert.equal(assessments[0].isLocked,true);
  });

  await t.test('all eight routes reject unauthenticated and wrong-role requests before mutation', async () => {
    const before = await snapshot();
    const routes = ['list','','draft','lock','comparison','review','approve','result'];
    for (const path of routes) {
      const body = ['draft','lock','review','approve'].includes(path) ? {} : undefined;
      try {
        process.env.AUTH_DEMO_BYPASS = 'false';
        assert.equal((await api(path,body,401)).error.code,'INVALID_USER');
      } finally { process.env.AUTH_DEMO_BYPASS = 'true'; }
      const wrong = path === 'result' ? 'LECTURER' : 'STUDENT';
      assert.equal((await api(path,body,403,wrong)).error.code,'NOT_AUTHORIZED');
    }
    assert.deepEqual(await snapshot(),before);
  });

  await t.test('draft, embargo, lock and comparison', async () => {
    assert.equal((await api('result',undefined,404)).error.code,'RESULT_NOT_PUBLISHED');
    const independent = score('LECTURER_INDEPENDENT',2);
    const draft = { comment: 'private', override_reason: 'private' };
    const saved = await api('draft',{ revision: 0, draft, independent });
    const detail = await api('');
    keys(detail,'session_id thesis_id condition status started_at ended_at current_turn_id turns thesis_title student ai_public ai_pre_hitl review');
    assert.equal(detail.ai_public,false);
    assert.equal(detail.current_turn_id,null);
    assert.equal(detail.turns.length,2);
    assert.deepEqual(detail.review,saved);
    assert.deepEqual(saved.draft,draft);
    assert.equal(detail.ai_pre_hitl,null);
    const summary = (await api('list')).sessions.find(x => x.session_id === id);
    assert.ok(summary);
    keys(summary,'session_id thesis_id condition status started_at ended_at thesis_title student review_status independent_locked revision');
    keys(summary.student,'id name');
    assert.equal(summary.independent_locked,false);
    assert.equal((await api('approve',{ revision: 1, final: score('FINAL_POST_HITL',4) },409)).error.code,
      'INDEPENDENT_NOT_LOCKED');
    assert.doesNotMatch(JSON.stringify([summary,detail]),/reason-3|feedback-3|AI_PRE_HITL/);
    assert.equal((await api('comparison',undefined,409)).error.code,'INDEPENDENT_NOT_LOCKED');
    assert.equal((await api('lock',{ revision: 0 },409)).error.code,'REVIEW_CONFLICT');
    assert.equal((await api('lock',{ revision: 1 })).independent_locked,true);
    assert.equal((await api('draft',{ revision: 2, independent },409)).error.code,'INDEPENDENT_ALREADY_LOCKED');
    const compared = await api('comparison');
    keys(compared,'session_id revision independent ai_pre_hitl final_post_hitl');
    assert.equal(compared.final_post_hitl,null);
    assert.deepEqual((await api('')).ai_pre_hitl,compared.ai_pre_hitl);
    assert.deepEqual(compared.independent,independent);
    assert.deepEqual(compared.ai_pre_hitl,score('AI_PRE_HITL',3));
  });

  const final = { ...score('FINAL_POST_HITL',4), override_reason: 'private' };
  await t.test('REQUEST_REVIEW blocks approval, RESUME preserves the locked assessments', async () => {
    const before = await snapshot();
    const flagged = await api('review',{ revision: 2, action: 'REQUEST_REVIEW', reason: ' verify ' });
    assert.equal(flagged.review_status,'NEEDS_REVIEW');
    assert.equal(flagged.review_reason,'verify');
    assert.equal(flagged.revision,3);
    assert.equal(flagged.independent_locked,true);
    assert.equal((await api('approve',{ revision: 3, final },409)).error.code,'REVIEW_RESUME_REQUIRED');
    assert.equal((await api('result',undefined,404)).error.code,'RESULT_NOT_PUBLISHED');
    const resumed = await api('review',{ revision: 3, action: 'RESUME' });
    assert.equal(resumed.review_status,'PENDING');
    assert.equal(resumed.review_reason,null);
    assert.equal(resumed.revision,4);
    assert.equal(resumed.independent_locked,true);
    assert.deepEqual((await snapshot()).assessments,before.assessments);
    assert.equal((await api('review',{ revision: 4, action: 'RESUME' },409)).error.code,'INVALID_REVIEW_TRANSITION');
  });
  const approve = () => api('approve',{ revision: 4, final },0);
  await t.test('override required and real transaction rollback after final insert', async () => {
    const before = await snapshot();
    assert.equal((await api('approve',{ revision: 4, final: score('FINAL_POST_HITL',4) },400))
      .error.code,'OVERRIDE_REASON_REQUIRED');
    // Inject a database error after the service writes, before the real COMMIT.
    let sawFinal = false;
    const broken = { ...db, $transaction: (fn,opts) => guarded(async tx => {
      await fn(tx);
      const row = await tx.defenseSession.findUniqueOrThrow({ where: { id }, include: { assessments: true } });
      sawFinal = row.hitlApproved && row.assessments.some(a => a.scorerType === 'FINAL_POST_HITL');
      await tx.$queryRaw`SELECT 1 / 0`;
    },opts) };
    const failingApp = express();
    failingApp.use('/api/lecturer/sessions',createLecturerRouter(createLecturerService(broken)));
    const failed = await api('approve',{ revision: 4, final },500,'LECTURER',await listen(t,failingApp));
    assert.equal(failed.error.code,'SESSION_COMMIT_UNKNOWN');
    assert.ok(sawFinal);
    assert.deepEqual(await snapshot(),before);
  });

  await t.test('concurrent approval, final privacy and ownership', async () => {
    const pair = await Promise.all([approve(),approve()]);
    assert.equal(pair.filter(x => x.review_status === 'APPROVED').length,1);
    assert.equal(pair.filter(x => x.error?.code === 'REVIEW_ALREADY_APPROVED').length,1);
    const saved = await snapshot();
    assert.equal(saved.assessments.length,3);
    assert.ok(saved.assessments.every(a => a.isLocked));
    assert.equal(saved.hitlReview.revision,5);
    assert.equal(saved.hitlReview.lecturerId,lecturer);
    assert.equal(saved.hitlApproved,true);
    const result = await api('result');
    keys(result,'session_id thesis_title student_name started_at ended_at turn_count review_status ai_visible ai_pre_hitl published');
    keys(result.published,'assessment lecturer_name approved_at');
    assert.equal(result.review_status,'APPROVED');
    assert.equal(result.turn_count,2);
    assert.deepEqual((await api('comparison')).final_post_hitl,final);
    assert.deepEqual(result.published.assessment,score('FINAL_POST_HITL',4));
    assert.equal(result.published.approved_at,saved.hitlReview.approvedAt.toISOString());
    assert.ok(result.published.lecturer_name);
    assert.equal(result.ai_visible,false);
    assert.equal(result.ai_pre_hitl,null);
    assert.doesNotMatch(JSON.stringify(result),/private|override_reason|independent|sharedState|tech_logs|feedback-3/i);
    for (const [model,key] of [['document',thesisId],['defenseSession',id]]) {
      const setOwner = userId => guarded(tx => tx[model].update({ where: { id: key }, data: { userId } }));
      await setOwner(other);
      assert.equal((await api('result',undefined,404)).error.code,'SESSION_NOT_FOUND');
      await setOwner(student);
    }
  });
});
