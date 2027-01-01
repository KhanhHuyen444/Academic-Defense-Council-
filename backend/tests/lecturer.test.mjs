import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { Prisma } from '@prisma/client';
import { createLecturerRouter } from '../dist/routes/lecturerRoutes.js';
import { createLecturerService } from '../dist/services/lecturerService.js';

const id = randomUUID(), student = randomUUID();
const actor = { id: '00000000-0000-0000-0000-000000000002', role: 'LECTURER',
  email: 'lecturer@demo.edu', fullName: 'Lecturer' };
const dimensions = (score, rationale = 'Evidence') => Object.fromEntries(
  ['D1','D2','D3','D4','D5'].map(k => [k,{ score, rationale, evidence_turns: [1] }]));
const score = (n, type = 'LECTURER_INDEPENDENT') => ({
  session_id: id, scorer_type: type, dimensions: dimensions(n), overall_feedback: 'Comments',
});
const final = score(4, 'FINAL_POST_HITL');
const draft = { comment: 'Draft', override_reason: 'private' };

async function fixture(t) {
  const before = process.env.AUTH_DEMO_BYPASS;
  process.env.AUTH_DEMO_BYPASS = 'true';
  const state = {
    actor: { ...actor }, reads: 0, locks: 0,
    row: { id, thesisId: randomUUID(), userId: student, user: { fullName: 'Student' },
      document: { userId: student, title: 'Title' }, status: 'COMPLETED', condition: 'C',
      startedAt: new Date(1), endedAt: new Date(2), independentLocked: false, hitlApproved: false,
      hitlReview: null, sharedState: 'SECRET', turns: [{ id: randomUUID(), sessionId: id, turnIndex: 1,
        agentRole: 'RESEARCH_AGENT', strategy: 'OPENING', inputMode: 'CHAT', evidenceChunks: [],
        rawAiQuestion: 'Q', studentAnswer: 'A', answerAssessment: 'SECRET', createdAt: new Date(1) }],
      assessments: [{ sessionId: id, scorerType: 'AI_PRE_HITL', isLocked: true, raterId: null,
        dimensionsJson: dimensions(3,'SECRET'), overallFeedback: 'SECRET', overrideReason: null }] },
  };
  const matches = (x, where) => Object.keys(where).every(k => x[k] === where[k]);
  const clean = data => Object.fromEntries(Object.entries(data).map(([k,v]) => [k,v === Prisma.DbNull ? null : v]));
  const user = { findUnique: async () => state.actor };
  let queue = Promise.resolve();
  const db = { user, $transaction(fn) {
    const run = async () => {
      const row = structuredClone(state.row);
      const tx = {
        user,
        async $queryRaw(sql) {
          if (sql.join('').includes('FOR UPDATE')) state.locks++;
          return [{ id }];
        },
        defenseSession: {
          async findMany({ select }) { assert.ok(!select.assessments); return [row]; },
          async findUnique({ where, select }) {
            if (where.id !== id) return null;
            const types = select.assessments.where.scorerType.in;
            assert.ok(!types.includes('AI_PRE_HITL'));
            return { ...row, assessments: row.assessments.filter(a => types.includes(a.scorerType)) };
          },
          async update({ data }) { Object.assign(row,data); },
        },
        assessment: {
          async findUnique() {
            state.reads++;
            return row.assessments.find(a => a.scorerType === 'AI_PRE_HITL') ?? null;
          },
          async create({ data }) {
            assert.ok(!row.assessments.some(a => a.scorerType === data.scorerType));
            row.assessments.push({ ...data, overrideReason: data.overrideReason ?? null });
          },
          async updateMany({ where, data }) {
            const a = row.assessments.find(x => matches(x,where));
            if (a) Object.assign(a,data);
            return { count: Number(!!a) };
          },
          async deleteMany({ where }) {
            const old = row.assessments.length;
            row.assessments = row.assessments.filter(x => !matches(x,where));
            return { count: old - row.assessments.length };
          },
        },
        hitlReview: {
          async create({ data }) {
            assert.equal(row.hitlReview,null);
            row.hitlReview = { reviewStatus: 'PENDING', draft: { comment: '', override_reason: '' },
              independentDraft: null, reviewReason: null, approvedAt: null, updatedAt: new Date(), ...clean(data) };
          },
          async updateMany({ where, data }) {
            if (!matches(row.hitlReview,where)) return { count: 0 };
            if (state.fail && row.hitlApproved) throw new Error('SECRET');
            Object.assign(row.hitlReview,clean(data),{ revision: where.revision + data.revision.increment,
              updatedAt: new Date() });
            return { count: 1 };
          },
        },
      };
      const result = await fn(tx);
      state.row = row;
      return result;
    };
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }};
  const app = express();
  app.use('/api/lecturer/sessions',createLecturerRouter(createLecturerService(db)));
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
    if (before === undefined) delete process.env.AUTH_DEMO_BYPASS;
    else process.env.AUTH_DEMO_BYPASS = before;
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/lecturer/sessions';
  async function call(route, body, role = 'LECTURER') {
    const path = route === 'list' ? '' : '/' + id + (route ? '/' + route : '');
    const res = await fetch(url + path, { method: !body ? 'GET' : route === 'draft' ? 'PUT' : 'POST',
      headers: { 'x-demo-role': role, 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body) });
    assert.equal(res.headers.get('cache-control'),'no-store');
    const data = await res.json();
    if (res.ok) { assert.equal(res.status,200); return data; }
    assert.deepEqual(Object.keys(data.error).sort(),['code','message']);
    assert.ok(!JSON.stringify(data).includes('SECRET'));
    return res.status + ' ' + data.error.code;
  }
  return { call, state };
}

test('role before parser, ownership and pre-lock embargo', async t => {
  const { call, state } = await fixture(t);
  assert.equal(await call('draft','{','STUDENT'),'403 NOT_AUTHORIZED');
  state.actor.role = 'STUDENT';
  assert.equal(await call('draft','{'),'403 NOT_AUTHORIZED');
  state.actor.role = 'LECTURER';
  state.actor.email = 'other';
  assert.equal(await call('list'),'401 INVALID_USER');
  state.actor.email = actor.email;
  assert.equal(await call('draft','{'),'400 INVALID_JSON');
  assert.equal(await call('draft',{ revision: 0, draft, lecturer_id: student }),'400 UNEXPECTED_FIELD');
  assert.equal(await call('lock',{ revision: 0, assessment: { ...score(1), rater_id: student } }),'400 INVALID_ASSESSMENT');
  const detail = await call('');
  assert.equal(detail.ai_pre_hitl,null);
  assert.equal(detail.review.revision,0);
  assert.ok(!JSON.stringify([detail,await call('list')]).includes('SECRET'));
  assert.equal(await call('comparison'),'409 INDEPENDENT_NOT_LOCKED');
  assert.equal(await call('approve',{ revision: 0, final }),'409 INDEPENDENT_NOT_LOCKED');
  assert.equal(state.reads,0);
  await call('draft',{ revision: 0, draft });
  state.row.hitlReview.lecturerId = randomUUID();
  assert.deepEqual(await call('list'),{ sessions: [] });
  assert.equal(await call(''),'404 SESSION_NOT_FOUND');
  assert.equal(await call('lock',{ revision: 1, assessment: score(3) }),'404 SESSION_NOT_FOUND');
});

test('draft replacement, lock, review and resume keep independent intact', async t => {
  const { call, state } = await fixture(t);
  const partial = { dimensions: dimensions(null), overall_feedback: '' };
  const a = await call('draft',{ revision: 0, draft, independent: score(2) });
  assert.equal(a.independent_locked,false);
  assert.deepEqual((await call('')).review,a);
  const b = await call('draft',{ revision: 1, independent_draft: partial });
  assert.equal(b.independent,null);
  assert.deepEqual(b.independent_draft,partial);
  assert.deepEqual(b.draft,draft);
  assert.equal(await call('lock',{ revision: 2 }),'409 INDEPENDENT_REQUIRED');
  await call('draft',{ revision: 2, independent: score(1) });
  const locked = await call('lock',{ revision: 3 });
  assert.equal(locked.independent_locked,true);
  assert.equal(state.reads,0);
  assert.ok(!JSON.stringify(locked).includes('SECRET'));
  assert.ok(!JSON.stringify(await call('list')).includes('SECRET'));
  assert.equal((await call('comparison')).ai_pre_hitl.overall_feedback,'SECRET');
  assert.equal((await call('')).ai_pre_hitl.dimensions.D1.score,3);
  const flagged = await call('review',{ revision: 4, action: 'REQUEST_REVIEW', reason: ' check ' });
  assert.equal(flagged.review_reason,'check');
  assert.equal(await call('approve',{ revision: 5, final }),'409 REVIEW_RESUME_REQUIRED');
  const resumed = await call('review',{ revision: 5, action: 'RESUME' });
  assert.equal(resumed.review_reason,null);
  assert.deepEqual(resumed.independent,score(1));
  assert.equal(resumed.independent_locked,true);
  assert.equal(await call('draft',{ revision: 6, independent: score(2) }),'409 INDEPENDENT_ALREADY_LOCKED');
  assert.equal(await call('lock',{ revision: 6 }),'409 INDEPENDENT_ALREADY_LOCKED');
  assert.equal((await call('draft',{ revision: 6, draft })).revision,7);
});

test('concurrent claims, rollback and single approval', async t => {
  const { call, state } = await fixture(t);
  const save = () => call('draft',{ revision: 0, draft });
  const results = await Promise.all([save(),save()]);
  assert.equal(state.locks,2);
  assert.ok(results.includes('409 REVIEW_CONFLICT'));
  assert.equal(state.row.hitlReview.lecturerId,actor.id);
  await call('lock',{ revision: 1, assessment: score(4) });
  assert.equal(await call('approve',{ revision: 2, final }),'400 OVERRIDE_REASON_REQUIRED');
  const approve = () => call('approve',{ revision: 2, final: { ...final, override_reason: 'changed' } });
  state.fail = true;
  assert.equal(await approve(),'500 INTERNAL_ERROR');
  assert.equal(state.row.hitlApproved,false);
  assert.equal(state.row.assessments.length,2);
  assert.equal(state.row.hitlReview.revision,2);
  state.fail = false;
  const pair = await Promise.all([approve(),approve()]);
  assert.ok(pair.includes('409 REVIEW_ALREADY_APPROVED'));
  const approved = pair.find(r => r.review_status === 'APPROVED');
  assert.equal(approved.lecturer.id,actor.id);
  assert.equal(approved.revision,3);
  assert.equal(state.row.hitlApproved,true);
  assert.equal(state.row.assessments.length,3);
  assert.equal(state.row.assessments.at(-1).raterId,actor.id);
  assert.equal(state.row.assessments.at(-1).isLocked,true);
});

test('lock without AI, missing or invalid AI blocks approval, wording change allowed', async t => {
  const { call, state } = await fixture(t);
  const ai = state.row.assessments.pop();
  assert.equal((await call('lock',{ revision: 0, assessment: score(2) })).independent_locked,true);
  assert.equal(await call('comparison'),'409 AI_ASSESSMENT_UNAVAILABLE');
  assert.equal(await call('approve',{ revision: 1, final }),'409 AI_ASSESSMENT_UNAVAILABLE');
  state.row.assessments.push({ ...ai, isLocked: false });
  assert.equal(await call('approve',{ revision: 1, final }),'500 INTERNAL_ERROR');
  state.row.assessments.pop();
  state.row.assessments.push(ai);
  assert.equal((await call('approve',{ revision: 1, final: score(3,'FINAL_POST_HITL') })).review_status,'APPROVED');
});

test('rejects unanswered turns as evidence_turns', async t => {
  const { call, state } = await fixture(t);
  state.row.turns.push(
    { id: randomUUID(), sessionId: id, turnIndex: 2, agentRole: 'METHOD_AGENT', strategy: 'PROBE',
      inputMode: 'CHAT', evidenceChunks: [], rawAiQuestion: 'Q2', studentAnswer: null,
      answerAssessment: null, createdAt: new Date(2) },
  );
  const withEvidence = (base, turns) => ({
    ...base,
    dimensions: { ...base.dimensions, D1: { ...base.dimensions.D1, evidence_turns: turns } },
  });
  const partialBase = { dimensions: dimensions(null), overall_feedback: '' };

  assert.equal(await call('draft',{ revision: 0, independent_draft: withEvidence(partialBase, [2]) }),'400 INVALID_DRAFT');
  assert.equal(await call('draft',{ revision: 0, independent: withEvidence(score(2), [2]) }),'400 INVALID_ASSESSMENT');
  assert.equal(await call('lock',{ revision: 0, assessment: withEvidence(score(3), [2]) }),'400 INVALID_ASSESSMENT');

  const locked = await call('lock',{ revision: 0, assessment: score(3) });
  assert.equal(locked.independent_locked,true);
  assert.equal(await call('approve',{ revision: 1, final: withEvidence(score(3,'FINAL_POST_HITL'), [2]) }),'400 INVALID_ASSESSMENT');
  assert.equal((await call('approve',{ revision: 1, final: score(3,'FINAL_POST_HITL') })).review_status,'APPROVED');
});

test('rejects duplicate evidence_turns within a dimension while allowing shared turns across dimensions', async t => {
  const { call } = await fixture(t);
  const withDup = base => ({
    ...base,
    dimensions: { ...base.dimensions, D1: { ...base.dimensions.D1, evidence_turns: [1, 1] } },
  });
  const partialBase = { dimensions: dimensions(null), overall_feedback: '' };

  assert.equal(await call('draft',{ revision: 0, independent_draft: withDup(partialBase) }),'400 INVALID_DRAFT');
  assert.equal(await call('draft',{ revision: 0, independent: withDup(score(2)) }),'400 INVALID_ASSESSMENT');
  assert.equal(await call('lock',{ revision: 0, assessment: withDup(score(3)) }),'400 INVALID_ASSESSMENT');

  // Same turn_index across different dimensions (D1..D5 all using [1]) remains valid
  const locked = await call('lock',{ revision: 0, assessment: score(3) });
  assert.equal(locked.independent_locked,true);
  assert.equal(await call('approve',{ revision: 1, final: withDup(score(3,'FINAL_POST_HITL')) }),'400 INVALID_ASSESSMENT');
  assert.equal((await call('approve',{ revision: 1, final: score(3,'FINAL_POST_HITL') })).review_status,'APPROVED');
});
