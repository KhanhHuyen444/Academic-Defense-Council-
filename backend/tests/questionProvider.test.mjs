import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agents, strategies } from '../dist/types/session.js';
import { SessionError, SessionMetadataError } from '../dist/types/sessionError.js';
import { mapSessionError } from '../dist/mappers/sessionErrorMapper.js';
import { inspectEnvelope } from '../dist/utils/sessionStateValidation.js';
import { requestQuestion, validateMockQuestion } from '../dist/providers/questionProvider.js';
import { MockQuestionProvider } from '../dist/providers/mockQuestionProvider.js';
import { createMockProvider, resolveQuestionProvider } from '../dist/providers/providerResolver.js';

const contract = readFileSync(new URL('../../docs/API_CONTRACT.md', import.meta.url), 'utf8');
const envelope = JSON.parse(contract.split('### 7.7.')[1].split('\x60\x60\x60json')[1].split('\x60\x60\x60')[0]);
const state = Object.freeze(envelope.state);
const {session_id, thesis_id, condition} = state;
const opening = {phase:'opening',context:Object.freeze({session_id,thesis_id,condition})};
const next = {phase:'next',context:state};
const keys = ['agent_role','evidence_chunks','raw_ai_question','strategy'];
const valid = {agent_role:'RESEARCH_AGENT',strategy:'OPENING',raw_ai_question:'[DEMO] Fixture?',evidence_chunks:[]};
const invalid = error => error instanceof SessionError && error.code === 'QUESTION_PROVIDER_ERROR';

test('QP01 opening has only the four approved fields, no invented evidence or assessment', async () => {
  const provider = createMockProvider();
  const result = await requestQuestion(provider,opening);
  assert.deepEqual(result,{...valid,raw_ai_question:'[DEMO] Mục tiêu chính của đề tài là gì?'});
  assert.deepEqual(provider.provenance,{mode:'MOCK',version:'mock-v1'});
});

test('QP02 SF01–03 mock-v1 cycles without terminal signals or mutation of the snapshot', async () => {
  const provider = createMockProvider();
  for (let index = 1; index <= 100; index++) {
    const context = Object.freeze({...state,turn_index:index});
    const q = await requestQuestion(provider,{phase:'next',context});
    assert.deepEqual(Object.keys(q).sort(),keys);
    assert.ok(agents.includes(q.agent_role) && strategies.includes(q.strategy));
    assert.equal(q.strategy,['CLARIFY','PROBE','MOVE_ON'][(index-1)%3]);
    assert.match(q.raw_ai_question,/^\[DEMO\] .+/);
    assert.deepEqual(q.evidence_chunks,[]);
  }
});

test('QP03 interleaved sessions and changed outputs cannot affect later calls', async () => {
  const provider = createMockProvider();
  const first = await requestQuestion(provider,next);
  const copy = structuredClone(first);
  first.evidence_chunks.push({});
  first.raw_ai_question = 'changed';
  const other = {phase:'next',context:{...state,session_id:thesis_id,turn_index:17}};
  const [a,b,c] = await Promise.all([next,other,next].map(req => requestQuestion(provider,req)));
  assert.deepEqual(a,copy);
  assert.deepEqual(c,copy);
  assert.equal(b.strategy,'PROBE');
});

test('QP04 mock selection needs neither time nor random nor network', async t => {
  const provider = createMockProvider();
  const expected = await provider.next(state);
  for (const [obj,key] of [[Date,'now'],[Math,'random'],[globalThis,'fetch']])
    t.mock.method(obj,key,() => assert.fail('unexpected dependency'));
  assert.deepEqual(await provider.next(state),expected);
  assert.deepEqual(await provider.opening(opening.context),await createMockProvider().opening(opening.context));
});

test('QP05 §7.7 re-resolve serialized envelope into fresh deterministic instances', async () => {
  const saved = JSON.stringify(envelope);
  const a = resolveQuestionProvider(envelope);
  const b = resolveQuestionProvider(JSON.parse(saved));
  assert.ok(a instanceof MockQuestionProvider);
  assert.notEqual(a,b);
  assert.equal(inspectEnvelope(envelope).kind,'VALID');
  assert.deepEqual(b.provenance,envelope.provider);
  assert.deepEqual(await requestQuestion(a,next),await requestQuestion(b,next));
  assert.equal(JSON.stringify(envelope),saved);
});

test('QP06 missing, unsupported and malformed provenance never falls back or upgrades', () => {
  for (const raw of [null,undefined,{},state,{...envelope,schema_version:2},{...envelope,revision:0},
    ...[null,{}, {mode:'AI',version:'mock-v1'},{mode:'MOCK',version:'mock-v2'}].map(provider => ({...envelope,provider}))]) {
    const before = structuredClone(raw);
    assert.throws(() => resolveQuestionProvider(raw), SessionMetadataError);
    assert.deepEqual(raw,before);
  }
});

test('QP07 reject missing, inherited or malformed question fields without repair', () => {
  for (const key of keys) {
    const copy = {...valid};
    delete copy[key];
    assert.throws(() => validateMockQuestion(copy,'opening'),invalid);
  }
  for (const q of [null,[],Object.create(valid),42,'question',
    ...[{agent_role:'OTHER'},{strategy:'END'},{strategy:'PROBE'},{raw_ai_question:1},
      {raw_ai_question:' '},{raw_ai_question:'[DEMO]  '},{raw_ai_question:'unlabelled'},
      {raw_ai_question:'[DEMO] \0'},{evidence_chunks:null},{evidence_chunks:{}},
      {evidence_chunks:[{chunk_id:session_id,page_number:1,snippet:'fixture'}]}].map(x => ({...valid,...x}))])
    assert.throws(() => validateMockQuestion(q,'opening'),invalid);
});

test('QP08 SX02 SX14–15 reject provider IDs, answers, scoring, logs and terminal signals', () => {
  for (const key of ['turn_id','next_turn_id','turn_index','student_answer','input_mode','score',
    'answer_assessment','assessment','citation','tech_log','should_end_session','next_turn']) {
    const output = Object.freeze({...valid,[key]:key === 'turn_id' ? 'bad-uuid' : true});
    assert.throws(() => validateMockQuestion(output,'next'),invalid);
  }
});

test('QP09 SF02 null or terminal next result rejected at asynchronous boundary', async () => {
  for (const output of [null,undefined,{...valid,should_end_session:true}]) {
    const provider = {next:async () => output};
    await assert.rejects(requestQuestion(provider,next),invalid);
  }
});

test('QP10 classified provider rejections propagate once with safe public messages', async () => {
  for (const [code,status] of [['QUESTION_PROVIDER_ERROR',502],['QUESTION_PROVIDER_UNAVAILABLE',503],
    ['QUESTION_PROVIDER_TIMEOUT',504]]) {
    let calls = 0;
    const provider = {opening:async () => {
      calls++;
      const failure = new SessionError(code);
      failure.message = failure.stack = 'private-fixture';
      throw failure;
    }};
    await assert.rejects(requestQuestion(provider,opening),error => {
      const mapped = mapSessionError(error);
      assert.equal(mapped.status,status);
      assert.equal(mapped.body.error.code,code);
      assert.ok(!JSON.stringify(mapped).includes('private-fixture'));
      return true;
    });
    assert.equal(calls,1);
  }
});

test('QP11 unexpected failures and bogus commit classifications stay internal', async () => {
  for (const failure of [new Error('timeout'),{code:'QUESTION_PROVIDER_TIMEOUT'},new SessionError('SESSION_COMMIT_UNKNOWN')]) {
    await assert.rejects(requestQuestion({next:async () => { throw failure; }},next),error => {
      assert.deepEqual(mapSessionError(error),{status:500,body:{error:{code:'INTERNAL_ERROR',message:'Internal server error.'}}});
      return true;
    });
  }
  await assert.rejects(requestQuestion(createMockProvider(),{phase:'next',context:{...state,turn_index:0}}),
    error => error.code === 'INTERNAL_ERROR');
});
