import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mapCreateSession, mapSubmitTurn, mapGetSession, mapEndSession,
  mapDefenseTurn } from '../dist/mappers/sessionMapper.js';
import { inspectEnvelope, inspectSessionState, validateSessionState } from '../dist/utils/sessionStateValidation.js';
import { SessionMetadataError } from '../dist/types/sessionError.js';

const section = readFileSync(new URL('../../docs/API_CONTRACT.md', import.meta.url),'utf8')
  .split('### 7.3.')[1].split('### 7.8.')[0];
const [,create,,submit,get,,end,env] = [...section.matchAll(/```json\s+([\s\S]*?)```/g)].map(m => JSON.parse(m[1]));
const session = { id:create.session_id, thesisId:create.thesis_id, condition:'C', status:'ACTIVE',
  startedAt:new Date(create.started_at), endedAt:null, userId:'private', sharedState:env, hitlApproved:false };
function row(turn) {
  return { id:turn.turn_id, sessionId:session.id, turnIndex:turn.turn_index,
    agentRole:turn.agent_role, strategy:turn.strategy, rawAiQuestion:turn.raw_ai_question,
    studentAnswer:turn.student_answer ?? null, inputMode:turn.input_mode ?? 'CHAT',
    evidenceChunks:[], createdAt:new Date(turn.created_at), private:'hidden' };
}
const first = row(create.current_turn);
const a = row(submit.answered_turn);
const n = row(submit.next_turn);
const opening = {...session,turns:[first]};
const snapshot = {...session,turns:[a,n]};
const closed = {...snapshot,status:'COMPLETED',endedAt:new Date(end.ended_at)};
const invalid = fn => assert.throws(fn,SessionMetadataError);
const patchState = patch => ({...env,state:{...env.state,...patch}});

test('§7.3–6 all four projections match JSON examples exactly and leave input intact', () => {
  const original = structuredClone([opening,snapshot,closed]);
  assert.deepEqual(mapCreateSession(opening,first),create);
  assert.deepEqual(mapSubmitTurn(snapshot,a,n),submit);
  assert.deepEqual(mapGetSession(snapshot),get);
  assert.deepEqual(mapEndSession(closed),end);
  assert.deepEqual([opening,snapshot,closed],original);
  const pending = mapDefenseTurn(first);
  assert.ok(!Object.hasOwn(pending,'student_answer') && !Object.hasOwn(pending,'input_mode'));
  assert.equal(mapDefenseTurn({...a,inputMode:'VOICE'}).input_mode,'VOICE');
});

test('Evidence projects only public fields and allows finite scores outside 0–1', () => {
  const chunk = {chunk_id:a.id,page_number:1,snippet:'fixture'};
  for (const item of [chunk,{...chunk,score:-1},{...chunk,score:2}]) {
    const source = Object.freeze({...item,private:true});
    assert.deepEqual(mapDefenseTurn({...a,evidenceChunks:[source]}).evidence_chunks,[item]);
  }
  for (const evidenceChunks of [null,{},[null],[{}],[{...chunk,chunk_id:'x'}],[{...chunk,page_number:0}],
    [{...chunk,snippet:1}],[{...chunk,score:null}],[{...chunk,score:Infinity}]])
    invalid(() => mapDefenseTurn({...a,evidenceChunks}));
});

test('SX04–06 invalid stored data cannot become public turn fields', () => {
  for (const bad of [{id:'x'},{turnIndex:0},{turnIndex:1.5},{agentRole:'STUDENT'},{strategy:'END'},
    {rawAiQuestion:null},{studentAnswer:' '},{inputMode:'TEXT'},{createdAt:new Date(NaN)}])
    invalid(() => mapDefenseTurn({...a,...bad}));
});

test('Reject inconsistent opening, answered and next turns including MOCK null next', () => {
  for (const current of [a,n,{...first,strategy:'PROBE'},{...first,sessionId:a.id}])
    invalid(() => mapCreateSession(session,current));
  for (const next of [null,a,{...n,id:a.id},{...n,sessionId:a.id},{...n,turnIndex:3},{...n,studentAnswer:'x'}])
    invalid(() => mapSubmitTurn(session,a,next));
  invalid(() => mapSubmitTurn(session,first,n));
  invalid(() => mapSubmitTurn(closed,a,n));
});

test('Reject missing or multiple pending turns, gaps, duplicate IDs and foreign turns without sorting', () => {
  for (const turns of [[],[a],[first,n],[n,a],[a,{...n,id:a.id}],[a,{...n,turnIndex:3}],
    [a,{...n,sessionId:a.id}]]) invalid(() => mapGetSession({...snapshot,turns}));
});

test('SG11 FS05 terminal transcript retains unanswered turn but has no active pointer', () => {
  for (const status of ['COMPLETED','FAILED_SYSTEM']) {
    const view = mapGetSession({...closed,status});
    assert.equal(view.current_turn_id,null);
    assert.deepEqual(view.turns,get.turns);
    invalid(() => mapGetSession({...snapshot,status}));
  }
  for (const patch of [{status:'OTHER'},{condition:'D'},{endedAt:new Date()},{startedAt:'bad'},
    {startedAt:new Date(NaN)},{id:null},{thesisId:null}]) invalid(() => mapGetSession({...snapshot,...patch}));
  invalid(() => mapEndSession({...closed,endedAt:new Date(0)}));
  invalid(() => mapEndSession({...closed,status:'FAILED_SYSTEM'}));
  invalid(() => mapEndSession(session));
});

test('§7.7 validate opening and terminal snapshots without generating or mutating state', () => {
  const copy = structuredClone(env);
  assert.deepEqual(validateSessionState(env,opening,'CREATE'),env);
  invalid(() => validateSessionState({...env,revision:2},opening,'CREATE'));
  const done = {...patchState({turn_index:2,current_turn_id:null}),revision:3};
  assert.equal(inspectSessionState(done,closed).kind,'VALID');
  assert.equal(inspectSessionState(done,snapshot).kind,'SNAPSHOT_MISMATCH');
  assert.deepEqual(env,copy);
});

test('SR04–06 distinguish missing provenance, Python state, unknown versions and malformed metadata', () => {
  for (const [raw,kind] of [[null,'MISSING_PROVENANCE'],[undefined,'MISSING_PROVENANCE'],
    [{session_id:session.id,history:[]},'MISSING_PROVENANCE'],
    [{...env,schema_version:2},'UNSUPPORTED_SCHEMA'],
    [{...env,provider:{...env.provider,version:'future'}},'UNSUPPORTED_PROVIDER']]) {
    assert.equal(inspectEnvelope(raw).kind,kind);
    for (const op of ['GET','END']) assert.equal(validateSessionState(raw,opening,op),undefined);
    for (const op of ['SUBMIT','CREATE']) invalid(() => validateSessionState(raw,opening,op));
  }
  invalid(() => validateSessionState(null,{...opening,turns:[]},'END'));
  assert.equal(inspectEnvelope({...env,provider:{...env.provider,mode:'AI'}}).kind,'INVALID_METADATA');
});

test('Envelope required keys, safe integers, enums and nullable UUIDs', () => {
  for (const part of ['state','provider',null]) {
    for (const key of Object.keys(part ? env[part] : env)) {
      const copy = structuredClone(env);
      delete (part ? copy[part] : copy)[key];
      assert.notEqual(inspectEnvelope(copy).kind,'VALID');
    }
  }
  for (const bad of [null,'1',0,-1,1.2,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(inspectEnvelope({...env,revision:bad}).kind,'INVALID_METADATA');
    assert.equal(inspectEnvelope(patchState({turn_index:bad})).kind,'INVALID_METADATA');
  }
  for (const change of [{session_id:null},{thesis_id:'bad'},{condition:'D'},{current_turn_id:1}])
    assert.equal(inspectEnvelope(patchState(change)).kind,'INVALID_METADATA');
});

test('SR03 compare authoritative IDs, condition, last index and pending turn with snapshot', () => {
  for (const patch of [{session_id:a.id},{thesis_id:a.id},{condition:'B'},{turn_index:2},
    {current_turn_id:null},{current_turn_id:n.id}]) {
    const raw = patchState(patch);
    assert.equal(inspectSessionState(raw,opening).kind,'SNAPSHOT_MISMATCH');
    invalid(() => validateSessionState(raw,opening,'SUBMIT'));
  }
  assert.deepEqual(validateSessionState(env,opening,'SUBMIT'),env);
});
