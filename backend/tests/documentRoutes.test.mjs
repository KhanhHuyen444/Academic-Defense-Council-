import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../dist/app.js';
import { createDocumentService, DocumentError } from '../dist/services/documentService.js';
import { createFileStorage } from '../dist/services/fileStorageService.js';
import { claimTemporaryFile } from '../dist/types/document.js';
import { blankPdf } from './blankPdf.mjs';

const actor = { id:'00000000-0000-0000-0000-000000000001', role:'STUDENT', email:'student@demo.edu' };
const base = '/api/documents';
const upload = base + '/upload';
const status = id => base + '/' + id + '/status';
const marker = 'private-test-detail';

function form({file=true, title=true, mime='application/pdf', data=blankPdf(), extra} = {}) {
  const body = new FormData();
  if (title) body.append('title', 'Technical fixture');
  if (file) body.append('file', new Blob([data], {type:mime}), 'blank.pdf');
  if (extra) body.append(extra, 'forged');
  return body;
}

async function waitFor(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await delay(15);
  }
  assert.fail('Timed out waiting for upload lifecycle');
}

async function fixture(t) {
  const old = process.env.AUTH_DEMO_BYPASS;
  process.env.AUTH_DEMO_BYPASS = 'true';
  const root = await mkdtemp(join(await realpath(tmpdir()), 'adc-routes-'));
  const tmp = join(root,'tmp');
  const rows = new Map();
  const calls = [];
  const db = {
    user: { async findUnique() { return actor; } },
    document: {
      async create({data}) {
        rows.set(data.id, {...data, totalPages:null, domainContext:null});
        return data;
      },
      async findFirst({where}) {
        const row = rows.get(where.id);
        return row && row.userId === where.userId ? row : null;
      },
    },
  };
  const actual = createDocumentService({db, storage:createFileStorage(root)});
  const service = {
    create(input, user) {
      calls.push({input,user});
      return actual.create(input,user);
    },
    getStatus(id, user) {
      calls.push({id,user});
      return actual.getStatus(id,user);
    },
  };
  process.env.FRONTEND_ORIGIN = 'http://localhost:5173';
  const app = createApp({service, uploadDirectory:tmp});
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    if (old === undefined) delete process.env.AUTH_DEMO_BYPASS;
    else process.env.AUTH_DEMO_BYPASS = old;
    await rm(root,{recursive:true, force:true});
  });
  await once(server,'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (body, headers) => fetch(origin + upload, {method:'POST',body,headers});
  const get = id => fetch(origin + status(id));
  return {tmp, origin, post, get, rows, calls, actual, server};
}

async function json(response, code) {
  assert.equal(response.status, code);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-type'), /^application\/json/);
  const body = await response.json();
  assert.ok(!JSON.stringify(body).includes(marker));
  return body;
}

async function error(res, expected, code) {
  const body = await json(res, expected);
  assert.deepEqual(body, {error:{code, message:body.error.message}});
  assert.ok(body.error.message.length);
  return body;
}

// Observe actual disk operations without replacing their behavior.
function observeFiles(t, tmp) {
  const events = [];
  for (const [obj, name] of [[fs,'createWriteStream'], [fs,'unlink'], [fs.promises,'rm']]) {
    const original = obj[name];
    const spy = t.mock.method(obj, name, function(path, ...args) {
      if (String(path).startsWith(tmp) && String(path).endsWith('.part')) events.push(name);
      return original.call(this, path, ...args);
    });
    t.after(() => { spy.mock.restore(); syncBuiltinESMExports(); });
  }
  syncBuiltinESMExports();
  return events;
}

test('abort before claim: one temporary file, one removal and no service call', async t => {
  const f = await fixture(t);
  const events = observeFiles(t, f.tmp);
  const req = request(f.origin + upload, {method:'POST', headers:{'Content-Type':'multipart/form-data; boundary=test'}});
  req.on('error', () => {});
  try {
    req.write('--test\r\nContent-Disposition: form-data; name="file"; filename="x.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-' + ' '.repeat(65536));
    await waitFor(async () => {
      const [file] = await readdir(f.tmp);
      return file && (await stat(join(f.tmp,file))).size > 0;
    });
  } finally { req.destroy(); }
  await waitFor(async () => !(await readdir(f.tmp)).length);
  await delay(50);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(events, ['createWriteStream','unlink']);
});

test('official paths, CORS preflight, legacy endpoints and no double mount', async t => {
  const f = await fixture(t);
  for (const path of ['/api/health','/api/me']) {
    const res = await fetch(f.origin + path);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('etag'));
    assert.equal(res.headers.get('cache-control'), null);
    assert.deepEqual(await res.json(), path.endsWith('me') ? {user:actor} :
      {status:'ok',service:'backend',demoBypass:true});
  }
  const preflight = await fetch(f.origin + upload, {method:'OPTIONS', headers:{
    Origin:'http://localhost:5173', 'Access-Control-Request-Method':'POST',
    'Access-Control-Request-Headers':'x-demo-role',
  }});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-demo-role/i);
  assert.equal((await fetch(f.origin + base + upload, {method:'POST',body:form()})).status,404);
  assert.equal((await fetch(f.origin + base + status(randomUUID()))).status,404);
  assert.equal(f.calls.length,0);
});

test('authentication and role checks run before any disk writes or service calls', async t => {
  const f = await fixture(t);
  const events = observeFiles(t,f.tmp);
  for (const role of ['LECTURER','ADMIN']) {
    const headers = {'x-demo-role':role};
    await error(await f.post(form({extra:'role'}),headers),403,'NOT_AUTHORIZED');
    await error(await fetch(f.origin + status(randomUUID()), {headers}),403,'NOT_AUTHORIZED');
  }
  // Only this test process, restored by fixture teardown.
  process.env.AUTH_DEMO_BYPASS = 'false';
  await error(await f.post(form()),401,'INVALID_USER');
  await error(await f.get(randomUUID()),401,'INVALID_USER');
  assert.deepEqual(events, []);
  assert.equal(f.calls.length,0);
  assert.deepEqual(await readdir(f.tmp),[]);
});

test('multipart and parser failures are safe JSON with no-store, no service invocation', async t => {
  const f = await fixture(t);
  for (const [options, http, code] of [
    [{file:false},400,'FILE_REQUIRED'], [{title:false},400,'TITLE_REQUIRED'],
    [{mime:'text/plain'},415,'UNSUPPORTED_MEDIA_TYPE'], [{data:'no signature'},422,'INVALID_PDF'],
    [{extra:'userId'},400,'UNEXPECTED_FIELD'], [{extra:'role'},400,'UNEXPECTED_FIELD'],
    [{data:blankPdf(20*1024*1024+1)},413,'FILE_TOO_LARGE'],
  ]) {
    await error(await f.post(form(options)),http,code);
    assert.deepEqual(await readdir(f.tmp),[]);
  }
  for (const type of ['multipart/form-data','multipart/form-data; boundary=broken']) {
    await error(await f.post(marker,{'Content-Type':type}),400,'INVALID_MULTIPART');
  }
  for (const data of ['{"'+marker, JSON.stringify({userId:marker}), 'x'.repeat(110000)]) {
    await error(await f.post(data,{'Content-Type':'application/json'}),415,'UNSUPPORTED_MEDIA_TYPE');
  }
  assert.equal(f.calls.length,0);
  assert.deepEqual(await readdir(f.tmp),[]);
});

// Use node:http: fetch may silently add Cache-Control: no-cache for conditional requests.
function conditional(url, headers) {
  return new Promise((resolve,reject) => {
    request(url, {headers}, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({status:res.statusCode,headers:res.headers,data}));
    }).on('error', reject).end();
  });
}

test('real multipart, DTOs, conditional status always 200 and unchanged legacy ETag behavior', async t => {
  const f = await fixture(t);
  let original;
  f.server.prependListener('request', (_req,res) => {
    res.once('finish', () => { original = res.locals.upload; });
  });
  const created = await json(await f.post(form(),{'x-demo-role':'STUDENT'}),201);
  const id = created.thesis_id;
  assert.deepEqual(created,{thesis_id:id,status:'UPLOADED'});
  assert.equal(f.calls[0].input, original);
  assert.equal(typeof original[claimTemporaryFile], 'function');
  assert.deepEqual(f.calls[0].user,actor);
  assert.deepEqual(await readdir(f.tmp),[]);
  const nullable = {...created,total_pages:null,domain_context:null};
  assert.deepEqual(await json(await f.get(id),200),nullable);
  const context = {thesis_id:id,field:'',topic:'',technologies:[],methodology:'',key_objectives:[],summary:''};
  Object.assign(f.rows.get(id), {totalPages:1,domainContext:{...context,private:marker}});
  const expected = {...created,total_pages:1,domain_context:context};
  const res = await f.get(id);
  assert.deepEqual(await json(res,200),expected);
  const tag = res.headers.get('etag');
  assert.match(tag,/^W\//);
  const future = new Date(Date.now()+86400000).toUTCString();
  for (const headers of [{'If-None-Match':tag},{'If-None-Match':'*'},
    {'If-Modified-Since':future},{'If-None-Match':tag,'If-Modified-Since':future}]) {
    const check = await conditional(f.origin+status(id),headers);
    assert.equal(check.status,200);
    assert.equal(check.headers['cache-control'],'no-store');
    assert.deepEqual(JSON.parse(check.data),expected);
  }
  for (const path of ['/api/health','/api/me']) {
    const url = f.origin + path;
    const legacy = await conditional(url,{});
    assert.equal((await conditional(url,{'If-None-Match':legacy.headers.etag})).status,304);
  }
  f.rows.get(id).domainContext = {thesis_id:id,field:marker,topic:''};
  await error(await f.get(id),500,'INTERNAL_ERROR');
});

test('invalid ID and indistinguishable absent / foreign documents', async t => {
  const f = await fixture(t);
  await error(await f.get('invalid'),400,'INVALID_UUID');
  const id = randomUUID();
  f.rows.set(id,{id,userId:randomUUID()});
  const foreign = await error(await f.get(id),404,'DOCUMENT_NOT_FOUND');
  assert.deepEqual(await error(await f.get(randomUUID()),404,'DOCUMENT_NOT_FOUND'),foreign);
});

test('service faults: no retry, public errors only, no Retry-After on uncertain upload', async t => {
  const f = await fixture(t);
  for (const failure of [new DocumentError('UNKNOWN_COMMIT'), new DocumentError('STORAGE_FAILURE'),
    new DocumentError('DATABASE_FAILURE'), new Error(marker + f.tmp)]) {
    const before = f.calls.length;
    f.actual.create = async () => { throw failure; };
    const res = await f.post(form());
    const uncertain = failure.code === 'UNKNOWN_COMMIT';
    const body = await error(res,500,uncertain ? 'UNKNOWN_COMMIT' : 'INTERNAL_ERROR');
    assert.equal(body.error.message,uncertain ? 'Upload outcome uncertain. Do not retry automatically.' : 'Internal server error.');
    assert.equal(res.headers.has('retry-after'),false);
    assert.equal(f.calls.length,before+1);
    await waitFor(async () => !(await readdir(f.tmp)).length);
  }
  f.actual.getStatus = async () => { throw new DocumentError('DATABASE_FAILURE'); };
  await error(await f.get(randomUUID()),500,'INTERNAL_ERROR');
});

test('abort after claim: one release, no early cleanup, no response write', {timeout:10000}, async t => {
  const f = await fixture(t);
  const events = observeFiles(t,f.tmp);
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const finished = Promise.withResolvers();
  t.after(() => resume.resolve());
  let writes = 0;
  f.server.prependListener('request', (_req,res) => {
    res.once('close',closed.resolve);
    const end = res.end;
    res.end = function(...args) { writes++; return end.apply(this,args); };
  });
  f.actual.create = async input => {
    const release = input[claimTemporaryFile]();
    started.resolve();
    await resume.promise;
    await release(false);
    finished.resolve();
    return {id:randomUUID(),status:'UPLOADED'};
  };
  const abort = new AbortController();
  const sent = fetch(f.origin + upload,{method:'POST',body:form(),signal:abort.signal}).catch(e => e.name);
  await started.promise;
  abort.abort();
  assert.equal(await sent,'AbortError');
  await closed.promise;
  assert.equal((await readdir(f.tmp)).length,1);
  assert.deepEqual(events,['createWriteStream']);
  resume.resolve();
  await finished.promise;
  await delay(10);
  assert.equal(writes,0);
  assert.equal(f.calls.length,1);
  assert.deepEqual(await readdir(f.tmp),[]);
  assert.deepEqual(events,['createWriteStream','rm']);
});
