// Opt in with TEST_PG_CLUSTER independently obtained from local Docker.
// From backend: node --env-file=../.env --test tests/documentApi.postgres.test.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../dist/app.js';
import { prisma } from '../dist/lib/prisma.js';
import { createDocumentService } from '../dist/services/documentService.js';
import { createFileStorage } from '../dist/services/fileStorageService.js';
import { sha256File } from '../dist/utils/checksum.js';
import { isValidUuid } from '../dist/utils/validation.js';
import { blankPdf } from './blankPdf.mjs';

const owner = '00000000-0000-0000-0000-000000000001';
const demos = [
  { id:owner, email:'student@demo.edu', role:'STUDENT' },
  { id:'00000000-0000-0000-0000-000000000002', email:'lecturer@demo.edu', role:'LECTURER' },
];

async function verifyLocal() {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(url.protocol === 'postgresql:' && ['localhost','127.0.0.1'].includes(url.hostname) &&
    url.port === '5432' && url.pathname === '/defense_council' && url.search === '?schema=public' &&
    process.env.AUTH_DEMO_BYPASS === 'true' && process.env.NODE_ENV !== 'production');
  const [db] = await prisma.$queryRaw`SELECT system_identifier::text AS cluster,
    current_database() AS name, current_schema() AS schema FROM pg_control_system()`;
  assert.ok(db.cluster === process.env.TEST_PG_CLUSTER && db.name === 'defense_council' && db.schema === 'public');
  assert.equal(await prisma.user.count({where:{OR:demos}}), 2);
}

async function response(res, status, code) {
  assert.equal(res.status,status);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(res.headers.get('cache-control'),'no-store');
  const body = await res.json();
  if (code) {
    assert.deepEqual(body,{error:{code,message:body.error.message}});
    if (code === 'INTERNAL_ERROR') assert.equal(body.error.message,'Internal server error.');
  }
  return body;
}

// Send conditional headers unchanged, without fetch's implicit no-cache.
function conditional(url, tag) {
  return new Promise((resolve,reject) => {
    request(url, {headers:{'If-None-Match':tag}}, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', part => { body += part; });
      res.on('error',reject);
      res.on('end',() => resolve({status:res.statusCode,cache:res.headers['cache-control'],body}));
    }).on('error',reject).end();
  });
}

test('Document HTTP persistence, restart, isolation and compensation on local PostgreSQL',
  {skip:!process.env.TEST_PG_CLUSTER, timeout:60000}, async t => {
    let cleanupRegistered = false;
    t.after(() => cleanupRegistered ? undefined : prisma.$disconnect());
    await verifyLocal();
    const run = randomUUID();
    const title = 'Technical fixture ' + run;
    const fileName = run + '.pdf';
    const other = {id:randomUUID(), email:run+'@example.invalid', role:'STUDENT'};
    const missing = randomUUID();
    const scope = {title,fileName,userId:{in:[owner,other.id]}};
    const count = () => prisma.document.count({where:scope});
    assert.equal(await count(),0);
    assert.equal(await prisma.user.count({where:{id:{in:[other.id,missing]}}}),0);
    assert.equal(await prisma.document.count({where:{id:missing}}),0);
    const root = await mkdtemp(join(await realpath(tmpdir()),'adc-http-pg-'));
    const tmp = join(root,'tmp');
    const docs = join(root,'documents');
    const input = join(root,'input.pdf');
    const pdf = Buffer.from(blankPdf());
    let server, base;
    const incidents = [];
    async function stop() {
      if (!server) return;
      const closing = once(server,'close');
      server.close();
      server.closeAllConnections();
      await closing;
      server = undefined;
    }
    async function start(db = prisma, storage = createFileStorage(root)) {
      await stop();
      const service = createDocumentService({db,storage,report:event => incidents.push(event)});
      server = createApp({service,uploadDirectory:tmp}).listen(0,'127.0.0.1');
      await once(server,'listening');
      base = 'http://127.0.0.1:' + server.address().port + '/api/documents';
    }
    // Find even a committed POST whose HTTP response was lost. Never delete by
    // title alone. Recheck the UUID, owner and run markers in every DELETE.
    t.after(async () => {
      try {
        await stop();
        await verifyLocal();
        const rows = await prisma.document.findMany({where:scope, select:{id:true,userId:true}});
        await prisma.$transaction(async tx => {
          for (const row of rows) {
            await tx.document.delete({where:{...row,title,fileName}});
          }
          if (await tx.user.findUnique({where:{id:other.id},select:{id:true}})) {
            await tx.user.delete({where:other});
          }
        });
        assert.equal(await count(),0);
        assert.equal(await prisma.user.count({where:{id:other.id}}),0);
        assert.equal(await prisma.document.count({where:{id:{in:rows.map(r => r.id)}}}),0);
        t.diagnostic('Deleted verified fixture IDs ' + rows.map(r => r.id).join(', ') + ' and user ' + other.id);
      } finally {
        try { await prisma.$disconnect(); } finally { await rm(root,{recursive:true,force:true}); }
        await assert.rejects(stat(root),{code:'ENOENT'});
        t.diagnostic('Private storage root removed');
      }
    });
    cleanupRegistered = true;
    function post({data=pdf, role='STUDENT', spoof, signal} = {}) {
      const body = new FormData();
      body.append('title',title);
      body.append('file',new Blob([data],{type:'application/pdf'}),fileName);
      if (spoof) body.append(spoof,other.id);
      return fetch(base+'/upload',{method:'POST',body,headers:{'x-demo-role':role},signal});
    }
    const url = id => base + '/' + id + '/status';
    const get = (id,http=200,code) => fetch(url(id)).then(res => response(res,http,code));
    const emptyTmp = async () => assert.deepEqual(await readdir(tmp),[]);
    await writeFile(input,pdf,{flag:'wx'});
    const checksum = await sha256File(input);
    await start();
    for (const role of ['LECTURER','ADMIN']) {
      await response(await post({role}),403,'NOT_AUTHORIZED');
      await emptyTmp();
    }
    for (const spoof of ['userId','role']) await response(await post({spoof}),400,'UNEXPECTED_FIELD');
    await response(await post({data:'invalid'}),422,'INVALID_PDF');
    await response(await post({data:blankPdf(20*1024*1024+1)}),413,'FILE_TOO_LARGE');
    assert.equal(await count(),0);
    await emptyTmp();
    assert.deepEqual((await readdir(root)).sort(),['input.pdf','tmp']);

    const created = await response(await post(),201);
    const id = created.thesis_id;
    assert.ok(isValidUuid(id));
    assert.deepEqual(created,{thesis_id:id,status:'UPLOADED'});
    const where = {id,userId:owner,title,fileName};
    const read = () => prisma.document.findUniqueOrThrow({where});
    const row = await read();
    assert.equal(await count(),1);
    assert.deepEqual(row,{...where, filePath:'documents/'+id+'.pdf', status:'UPLOADED',
      totalPages:null,domainContext:null,createdAt:row.createdAt});
    const [initial] = await prisma.$queryRaw`SELECT domain_context IS NULL AND total_pages IS NULL AS empty
      FROM documents WHERE id = ${id}::uuid AND user_id = ${owner}::uuid`;
    assert.equal(initial.empty,true);
    await emptyTmp();
    const path = join(root,row.filePath);
    const info = await stat(path,{bigint:true});
    async function integrity() {
      assert.equal(await realpath(path),join(docs,id+'.pdf'));
      const now = await stat(path,{bigint:true});
      assert.equal(now.size,BigInt(pdf.length));
      assert.equal(now.ino,info.ino);
      assert.equal(now.mtimeNs,info.mtimeNs);
      assert.equal(await sha256File(path),checksum);
    }
    await integrity();
    t.diagnostic('201 committed ' + id + ' UPLOADED, SQL NULL, ' + pdf.length + ' bytes, SHA-256 ' + checksum);
    assert.deepEqual(await get(id),{...created,total_pages:null,domain_context:null});
    await get('bad-id',400,'INVALID_UUID');
    const absent = await get(missing,404,'DOCUMENT_NOT_FOUND');
    await prisma.user.create({data:{...other, fullName:'Technical fixture',passwordHash:'disabled:'+randomUUID()},
      select:{id:true}});
    const source = join(tmp,randomUUID()+'.part');
    await writeFile(source,pdf,{flag:'wx'});
    const foreign = await createDocumentService({storage:createFileStorage(root)}).create(
      {title,file_name:fileName,temporaryPath:source},other);
    assert.equal(await prisma.document.count({where:{id:foreign.id,userId:other.id}}),1);
    assert.deepEqual(await get(foreign.id,404,'DOCUMENT_NOT_FOUND'),absent);
    assert.equal(await count(),2);
    t.diagnostic('Invalid UUID 400, absent and foreign UUID identical 404');

    const context = {thesis_id:id,field:'',topic:'fixture',technologies:[],methodology:'',key_objectives:[],summary:''};
    const update = domainContext => prisma.document.update({where,data:{domainContext,totalPages:1}});
    const {summary,...incomplete} = context;
    for (const invalid of [incomplete,{...context,technologies:[1]},{...context,thesis_id:foreign.id}]) {
      await update(invalid);
      await get(id,500,'INTERNAL_ERROR');
    }
    const saved = await update(context);
    const expected = {...created,total_pages:1,domain_context:context};
    const res = await fetch(url(id));
    assert.deepEqual(await response(res,200),expected);
    const tag = res.headers.get('etag');
    assert.ok(tag);
    for (const validator of [tag,'*']) {
      const check = await conditional(url(id),validator);
      assert.equal(check.status,200);
      assert.equal(check.cache,'no-store');
      assert.deepEqual(JSON.parse(check.body),expected);
    }
    await stop();
    await prisma.$disconnect();
    await verifyLocal();
    await start();
    assert.deepEqual(await get(id),expected);
    assert.deepEqual(await read(),saved);
    assert.equal(await count(),2);
    await integrity();
    t.diagnostic('200 SQL NULL and JSONB, 3 invalid metadata cases 500, matching ETag and * 200; app restart + Prisma reconnect preserved row and PDF');

    // Force a filesystem failure inside this private root only.
    await start(prisma,createFileStorage(input));
    await response(await post(),500,'INTERNAL_ERROR');
    assert.equal(await count(),2);
    await emptyTmp();

    // Inject only the missing FK. The actual INSERT, P2003, reconciliation
    // query and compensating unlink all execute against real resources.
    let failedId, rejection, published = false;
    const rejectWrite = prisma.$extends({query:{document:{
      async create({args,query}) {
        failedId = args.data.id;
        published = await sha256File(join(docs,failedId+'.pdf')) === checksum;
        try { return await query({...args,data:{...args.data,userId:missing}}); }
        catch (err) { rejection = err.code; throw err; }
      },
    }}});
    await start(rejectWrite);
    await response(await post(),500,'INTERNAL_ERROR');
    assert.equal(rejection,'P2003');
    assert.ok(published);
    assert.equal(await prisma.document.count({where:{id:failedId}}),0);
    await assert.rejects(stat(join(docs,failedId+'.pdf')),{code:'ENOENT'});
    assert.deepEqual(incidents,[]);
    await emptyTmp();
    t.diagnostic('Storage failure isolated; real P2003 after publish ' + failedId + ', 0 rows, PDF compensated');

    // Simulate an unavailable write acknowledgement without disrupting PostgreSQL.
    const attempts = [];
    const uncertain = prisma.$extends({query:{document:{
      async create({args}) { attempts.push(args.data.id); throw new Error('simulated timeout'); },
    }}});
    await start(uncertain);
    const unknown = await post();
    await response(unknown,500,'UNKNOWN_COMMIT');
    assert.equal(unknown.headers.has('retry-after'),false);
    assert.equal(attempts.length,1);
    const [uncertainId] = attempts;
    assert.deepEqual(incidents,[{thesisId:uncertainId,reason:'UNKNOWN_COMMIT'}]);
    assert.equal(await prisma.document.count({where:{id:uncertainId}}),0);
    assert.equal(await sha256File(join(docs,uncertainId+'.pdf')),checksum);
    await emptyTmp();
    assert.equal(await count(),2);
    await integrity();
    t.diagnostic('Simulated timeout ' + uncertainId + ', one attempt, retained PDF until test teardown');

    // Abort during multipart streaming, before any handoff to the service.
    await start();
    const partial = request(base+'/upload',{method:'POST',headers:{'Content-Type':'multipart/form-data; boundary=test'}});
    partial.on('error',() => {});
    async function waitFor(check) {
      for (let i=0; i<200; i++) {
        if (await check()) return;
        await delay(15);
      }
      assert.fail('Upload lifecycle timeout');
    }
    try {
      partial.write('--test\r\nContent-Disposition: form-data; name="title"\r\n\r\n'+title+
        '\r\n--test\r\nContent-Disposition: form-data; name="file"; filename="'+fileName+
        '"\r\nContent-Type: application/pdf\r\n\r\n%PDF-'+' '.repeat(65536));
      await waitFor(async () => (await readdir(tmp)).length === 1);
    } finally { partial.destroy(); }
    await waitFor(async () => (await readdir(tmp)).length === 0);
    assert.equal(await count(),2);

    // Pause after publication, then allow the real write to commit after disconnect.
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const paused = prisma.$extends({query:{document:{
      async create({args,query}) {
        entered.resolve(args.data.id);
        await resume.promise;
        try { return await query(args); } finally { finished.resolve(); }
      },
    }}});
    await start(paused);
    const client = new AbortController();
    const closed = Promise.withResolvers();
    server.prependOnceListener('request', (_req,res) => res.once('close',closed.resolve));
    const sent = post({signal:client.signal}).catch(err => err.name);
    let late;
    try {
      late = await Promise.race([entered.promise, sent.then(() => assert.fail('Upload ended before INSERT'))]);
      client.abort();
      assert.equal(await sent,'AbortError');
      await closed.promise;
      assert.equal(await prisma.document.count({where:{id:late}}),0);
    } finally {
      resume.resolve();
      if (late) await finished.promise;
    }
    assert.equal(await count(),3);
    assert.deepEqual(await get(late),{thesis_id:late,status:'UPLOADED',total_pages:null,domain_context:null});
    assert.equal(await sha256File(join(docs,late+'.pdf')),checksum);
    await integrity();
    await emptyTmp();
    assert.deepEqual((await readdir(docs)).sort(),[id,foreign.id,uncertainId,late].map(key => key+'.pdf').sort());
    t.diagnostic('Before claim abort left no row; after claim aborted HTTP, real commit survived ' + late);
  });
