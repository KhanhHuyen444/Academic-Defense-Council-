import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCreateSession as create, validateSubmitTurn as submit, validateGetSession as get,
  validateEndSession as end, SESSION_JSON_LIMIT } from '../dist/utils/sessionValidation.js';
import { SessionError } from '../dist/types/sessionError.js';

const id = 'ABCDEF12-1234-5678-abcd-000000000001';
const answer = { turn_id: id, student_answer: '  Kỹ thuật\n ', input_mode: 'CHAT' };
const fails = (fn, code) => assert.throws(fn, e => e instanceof SessionError && e.code === code);

test('Create, Get, Submit and End accept non-nil UUIDs and preserve path/body separation', () => {
  assert.deepEqual(create({thesis_id:id}), {thesis_id:id});
  assert.deepEqual(get(id), {sessionId:id});
  assert.deepEqual(end(id, {}), {sessionId:id, body:{}});
  for (const input_mode of ['CHAT','VOICE']) {
    const body = Object.freeze({...answer,input_mode});
    assert.deepEqual(submit(id, body), {sessionId:id,body});
  }
  assert.equal(SESSION_JSON_LIMIT, 131072);
});

test('Missing, malformed and nil IDs have field-specific errors', () => {
  for (const bad of [undefined, null, 1, [], '', id+' ', '00000000-0000-0000-0000-000000000000']) {
    fails(() => create({thesis_id:bad}), 'INVALID_THESIS_ID');
    fails(() => get(bad), 'INVALID_SESSION_ID');
    fails(() => submit(bad,answer), 'INVALID_SESSION_ID');
    fails(() => end(bad,{}), 'INVALID_SESSION_ID');
    fails(() => submit(id,{...answer,turn_id:bad}), 'INVALID_TURN_ID');
  }
  fails(() => create({}), 'INVALID_THESIS_ID');
  for (const [key,code] of Object.entries({turn_id:'INVALID_TURN_ID',input_mode:'INVALID_INPUT_MODE',student_answer:'INVALID_ANSWER'})) {
    const copy = {...answer};
    delete copy[key];
    fails(() => submit(id,copy), code);
  }
});

test('Reject non-object roots, inherited input and extra own JSON keys', () => {
  for (const body of [undefined,null,[],1,'{}',false,Object.create(answer),new Date()]) {
    for (const fn of [create, b => submit(id,b), b => end(id,b)]) fails(() => fn(body), 'INVALID_REQUEST');
  }
  for (const key of ['condition','user_id','status','provider','shared_state','__proto__','constructor','x']) {
    fails(() => create({thesis_id:id,[key]:'C'}), 'UNEXPECTED_FIELD');
    fails(() => submit(id,{...answer,[key]:1}), 'UNEXPECTED_FIELD');
    fails(() => end(id,{[key]:1}), 'UNEXPECTED_FIELD');
  }
  assert.deepEqual(create(Object.assign(Object.create(null),{thesis_id:id})), {thesis_id:id});
});

test('ST05–07 Reject invalid mode, blank/non-string answers, NUL and isolated surrogates', () => {
  for (const input_mode of ['chat','',false,null,{},['CHAT']])
    fails(() => submit(id,{...answer,input_mode}), 'INVALID_INPUT_MODE');
  for (const student_answer of [null,false,1,{},['x'],'',' \n\t','x\0y','\ud800a','a\udfff','😀\ud800'])
    fails(() => submit(id,{...answer,student_answer}), 'INVALID_ANSWER');
});

test('ST08–09 SL01–05 Count code points before trim without normalization or truncation', () => {
  for (const student_answer of ['ế'.repeat(10000),'😀'.repeat(10000),'e\u0301'.repeat(5000),' \n'+'a'.repeat(9998)]) {
    assert.equal(submit(id,{...answer,student_answer}).body.student_answer,student_answer);
    fails(() => submit(id,{...answer,student_answer:student_answer+' '}),'INVALID_ANSWER');
  }
});
