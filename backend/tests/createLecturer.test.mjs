import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { verifyPassword } from '../src/services/passwordService.ts';

const before = process.exitCode;
const { promptLecturer, runLecturer } = await import('../scripts/createLecturer.ts');
test('import does not run CLI', () => assert.equal(process.exitCode,before));

const password = '  Bí mật '+randomUUID()+' ';
const input = {email:' Lecturer@Example.org ',fullName:'  Nguyễn Thị Hà  ',password,confirmation:password};
const env = { NODE_ENV:'test',TEST_PG_CLUSTER:'123456789',
  DATABASE_URL:'postgresql://fixture:'+randomUUID()+'@127.0.0.1:5432/defense_council?schema=public' };

async function run(options={}) {
  const logs=[], writes=[];
  let disconnects=0, prompts=0, queries=0;
  const db={
    async $disconnect(){disconnects++;},
    async $transaction(work){
      if(options.fail) throw new Error('private-detail '+env.DATABASE_URL);
      return work({
        async $queryRaw(parts,...params) {
          queries++;
          if(queries===1) {
            assert.match(parts.join(''),/pg_control_system/);
            return [{cluster:env.TEST_PG_CLUSTER,db:'defense_council',schema:'public',...options.identity}];
          }
          const sql=params[0];
          assert.match(sql.sql,/lower\(btrim/);
          const [spaces,email]=sql.values;
          const old=options.existing;
          return old && old.email.trim().toLowerCase()===email && spaces.includes(' ') ? [old] : [];
        },
        user:{async create({data}){
          if(options.conflict) throw new Prisma.PrismaClientKnownRequestError('private-detail',{
            code:'P2002',clientVersion:'test',meta:{target:['email']},
          });
          writes.push(data);
        }},
      });
    },
  };
  const status=await runLecturer(db,{...env,...options.env},async()=>{
    prompts++;
    return options.prompt ? options.prompt() : {...input,...options.input};
  },line=>logs.push(line));
  assert.equal(disconnects,1);
  assert.equal(logs.length,1);
  for(const sensitive of [password,env.DATABASE_URL,'private-detail','argon2id',input.email.trim(),...writes.map(w=>w.passwordHash)])
    assert.ok(!logs[0].includes(sensitive));
  if(status!==0) assert.equal(writes.length,0);
  return {status,writes,prompts,queries,message:logs[0]};
}

test('fixed LECTURER, normalized email, Unicode name, null code, DB UUID, no session fields',async()=>{
  const {status,writes}=await run({input:{role:'STUDENT',id:randomUUID(),studentCode:'ignored'}});
  assert.equal(status,0);
  assert.equal(writes.length,1);
  const {passwordHash,...data}=writes[0];
  assert.deepEqual(data,{role:'LECTURER',email:'lecturer@example.org',fullName:'Nguyễn Thị Hà',studentCode:null});
  assert.ok(passwordHash.startsWith('$argon2id$') && !passwordHash.includes(password));
  assert.ok(await verifyPassword(password,passwordHash));
  assert.equal(await verifyPassword(password.trim(),passwordHash),false);
});

for(const [name,patch] of [
  ['confirmation mismatch',{confirmation:password.trim()}],
  ['short',{password:'a'.repeat(14),confirmation:'a'.repeat(14)}],
  ['long',{password:'🔑'.repeat(129),confirmation:'🔑'.repeat(129)}],
  ['invalid email',{email:'not-an-email'}],['blank name',{fullName:'  '}],['long name',{fullName:'a'.repeat(121)}],
]) test('reject '+name+' before database',async()=>{
  const result=await run({input:patch});
  assert.equal(result.status,1);
  assert.equal(result.queries,0);
});

for(const role of ['LECTURER','STUDENT']) for(const disabled of [true,false]) {
  test('never overwrite or promote '+role+' disabled='+disabled,async()=>{
    const old={id:randomUUID(),role,email:' LECTURER@Example.org ',passwordHash:disabled?'disabled:fixture':'existing'};
    const snapshot={...old};
    const result=await run({existing:old});
    assert.equal(result.status,1);
    assert.match(result.message,/đã tồn tại/);
    assert.deepEqual(old,snapshot);
  });
}

for(const [name,config] of [
  ['production',{NODE_ENV:'production'}],['unknown',{NODE_ENV:'staging'}],['unset',{NODE_ENV:undefined}],
  ['no cluster',{TEST_PG_CLUSTER:undefined}],['invalid cluster',{TEST_PG_CLUSTER:'*'}],
  ['no URL',{DATABASE_URL:undefined}],['remote',{DATABASE_URL:env.DATABASE_URL.replace('127.0.0.1','remote.example.org')}],
  ['wrong schema',{DATABASE_URL:env.DATABASE_URL.replace('public','other')}],
  ['extra options',{DATABASE_URL:env.DATABASE_URL+'&host=remote.example.org'}],
]) test('reject target '+name,async()=>{
  const result=await run({env:config});
  assert.equal(result.status,1);
  assert.equal(result.prompts,0);
  assert.equal(result.queries,0);
});
for(const identity of [{cluster:'8'},{db:'other'},{schema:'other'}]) {
  test('block live mismatch '+Object.keys(identity)[0],async()=>{
    const result=await run({identity});
    assert.equal(result.status,1);
    assert.equal(result.queries,1);
    assert.match(result.message,/không khớp/);
  });
}
test('P2002 handled without raw error',async()=>{
  const result=await run({conflict:true});
  assert.equal(result.status,1);
  assert.match(result.message,/xung đột/);
});
test('database failure sanitized and disconnected',async()=>{
  const result=await run({fail:true});
  assert.equal(result.status,1);
  assert.match(result.message,/database/);
});

function terminal(){
  const stdin=new PassThrough(), stdout=new PassThrough();
  stdin.isTTY=stdout.isTTY=true;
  stdin.isRaw=false;
  stdin.setRawMode=value=>{stdin.isRaw=value; return stdin;};
  let output='';
  stdout.on('data',data=>{output+=data.toString();});
  return {stdin,stdout,output:()=>output};
}
test('TTY hides password and confirmation, restores raw mode',async()=>{
  const {stdin,stdout,output}=terminal();
  const promise=promptLecturer(stdin,stdout);
  for(const value of [input.email,input.fullName,password,password]){
    await tick();
    stdin.write(value+'\r');
  }
  const data=await promise;
  assert.ok(data.password===password && data.confirmation===password);
  assert.ok(!output().includes(password.trim()) && !output().includes('Bí mật'));
  assert.equal(stdin.isRaw,false);
});
test('Ctrl+C during hidden input restores terminal, disconnects, no write',async()=>{
  const {stdin,stdout,output}=terminal();
  const count=process.listenerCount('SIGINT');
  const task=run({prompt:()=>promptLecturer(stdin,stdout)});
  for(const value of [input.email+'\r',input.fullName+'\r',password+'\x03']){
    await tick();
    stdin.write(value);
  }
  const result=await task;
  assert.equal(result.status,1);
  assert.equal(result.queries,0);
  assert.match(result.message,/hủy/);
  assert.ok(!output().includes(password.trim()));
  assert.equal(stdin.isRaw,false);
  assert.equal(process.listenerCount('SIGINT'),count);
});
test('reject input redirection',async()=>{
  const {stdin,stdout}=terminal();
  stdin.isTTY=false;
  await assert.rejects(promptLecturer(stdin,stdout),/terminal/);
});
