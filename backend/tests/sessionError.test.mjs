import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Prisma } from '@prisma/client';
import { AccessError } from '../dist/types/apiError.js';
import { SessionError, SessionMetadataError } from '../dist/types/sessionError.js';
import { UploadError } from '../dist/types/document.js';
import { mapSessionError as map } from '../dist/mappers/sessionErrorMapper.js';
import { mapError } from '../dist/mappers/errorMapper.js';

const contract = readFileSync(new URL('../../docs/API_CONTRACT.md', import.meta.url),'utf8');
const section = contract.split('### 7.9.')[1].split('### 7.10.')[0];
const rows = [...section.matchAll(/^\| ([A-Z_]+) \| (\d{3}) \| ([^|]+) \|\r?$/gm)];

test('§7.9 all Session statuses and public messages match only the Session table', () => {
  assert.equal(rows.length,26);
  assert.equal(new Set(rows.map(r => r[1])).size,26);
  for (const [,code,status,message] of rows) {
    const error = new SessionError(code);
    error.stack = error.message = 'private fixture SQL/answer';
    error.cause = {private:true};
    assert.deepEqual(map(error), {status:Number(status),body:{error:{code,message}}});
  }
  const unknown = map(new SessionError('SESSION_COMMIT_UNKNOWN'));
  assert.equal(unknown.status,500);
  assert.match(unknown.body.error.message,/Do not retry automatically/);
});

test('Shared access errors and distinct Document and Session messages', () => {
  for (const code of ['INVALID_USER','NOT_AUTHORIZED'])
    assert.deepEqual(map(new AccessError(code)),map(new SessionError(code)));
  const doc = new UploadError('UNEXPECTED_FIELD');
  assert.equal(mapError(doc).body.error.message,'Unexpected form field.');
  assert.equal(map(new SessionError('UNEXPECTED_FIELD')).body.error.message,'Unexpected request field.');
  assert.equal(map(doc).status,500);
});

test('Internal, unclassified and Prisma failures are safe, only known pool timeout is temporary', () => {
  const prisma = code => new Prisma.PrismaClientKnownRequestError('private SQL',{code,clientVersion:'test'});
  for (const error of [new SessionMetadataError(), new Error('private answer'),null, {code:'INVALID_USER'},
    new SessionError('__proto__'), prisma('P2002'),prisma('P2003')]) {
    assert.deepEqual(map(error),{status:500,body:{error:{code:'INTERNAL_ERROR',message:'Internal server error.'}}});
  }
  assert.equal(map(prisma('P2024')).status,503);
});
