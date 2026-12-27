import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Prisma} from '@prisma/client';
import {createSessionService} from '../dist/services/sessionService.js';

const actor = {id:randomUUID(),email:'unit@example.invalid',role:'STUDENT'};
const body = {thesis_id:randomUUID()};
const service = createSessionService({db:{$transaction:()=>assert.fail('unexpected DB call')}});
test('Service rejects malformed identities and lecturer before DB', async () => {
  for (const user of [undefined,{...actor,id:'x'},{...actor,email:''}])
    await assert.rejects(service.create(body,user),{code:'INVALID_USER'});
  await assert.rejects(service.create(body,{...actor,role:'LECTURER'}),{code:'NOT_AUTHORIZED'});
});
test('Service validates request shape and IDs before DB', async () => {
  await assert.rejects(service.create({...body,condition:'B'},actor),{code:'UNEXPECTED_FIELD'});
  await assert.rejects(service.get('x',actor),{code:'INVALID_SESSION_ID'});
  await assert.rejects(service.submit(randomUUID(),{turn_id:'x'},actor),{code:'INVALID_TURN_ID'});
  await assert.rejects(service.end(randomUUID(),{status:'COMPLETED'},actor),{code:'UNEXPECTED_FIELD'});
});
test('Transaction start errors distinguish pool timeout, unrelated conflict and unknown failure', async () => {
  for (const [code,expected] of [['P2024','SERVICE_UNAVAILABLE'],['P2002','INTERNAL_ERROR'],['P2003','INTERNAL_ERROR']]) {
    const db = {$transaction:async () => {throw new Prisma.PrismaClientKnownRequestError('fixture',{code,clientVersion:'test'});}};
    await assert.rejects(createSessionService({db}).end(randomUUID(),{},actor),{code:expected});
  }
});
