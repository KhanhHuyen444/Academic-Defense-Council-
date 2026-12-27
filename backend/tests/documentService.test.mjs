import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { createDocumentService } from '../dist/services/documentService.js';
import { StorageError } from '../dist/services/fileStorageService.js';

const actor = { id: randomUUID(), email: 'owner@example.invalid', role: 'STUDENT' };
const upload = { temporaryPath: 'private-path', title: 'Fixture', file_name: 'fixture.pdf' };
const failure = () => new Error('private-path internal-db-error');
const reject = async () => { throw failure(); };

function setup() {
  const events = [];
  const files = new Set();
  const writes = [];
  const removals = [];
  const rows = new Map();
  const storage = {
    async initialize() {},
    async store(path, id) {
      assert.equal(path, upload.temporaryPath);
      files.add(id);
      return { thesisId: id, relativePath: 'documents/' + id + '.pdf' };
    },
    async remove({ thesisId }) { removals.push(thesisId); return files.delete(thesisId); },
  };
  const document = {
    async create({ data }) {
      writes.push(data);
      rows.set(data.id, { ...data, totalPages: null, domainContext: null });
      return { id: data.id, status: data.status };
    },
    async findUnique({ where }) { return rows.get(where.id) ?? null; },
    async findFirst({ where, select }) {
      const row = rows.get(where.id);
      if (!row || row.userId !== where.userId) return null;
      return Object.fromEntries(Object.keys(select).map(key => [key, row[key]]));
    },
  };
  const user = { async findUnique() { return actor; } };
  const service = createDocumentService({ db: { user, document }, storage, report: e => events.push(e) });
  const create = () => service.create(upload, actor);
  return { service, create, storage, document, user, files, writes, removals, rows, events };
}

test('create returns internal result, ID matches storage', async () => {
  const f = setup();
  const result = await f.create();
  assert.match(result.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual([...f.files], [result.id]);
  assert.deepEqual(result, { id: result.id, status: 'UPLOADED' });
});

test('metadata allowlist ignores injected fields', async () => {
  const f = setup();
  const { id } = await f.service.create({
    ...upload, user_id: randomUUID(), status: 'READY', domain_context: 'ignored', total_pages: 1,
  }, actor);
  assert.deepEqual(f.writes, [{ id, userId: actor.id, title: upload.title, fileName: upload.file_name,
    filePath: 'documents/' + id + '.pdf', status: 'UPLOADED' }]);
});

test('owner reads stored status', async () => {
  const f = setup();
  const { id } = await f.create();
  f.rows.get(id).status = 'PROCESSING';
  assert.deepEqual(await f.service.getStatus(id, actor), { id, status: 'PROCESSING', totalPages: null, domainContext: null });
});

test('status reads changing metadata and excludes private fields', async () => {
  const f = setup();
  const created = await f.create();
  const metadata = { totalPages: 1, domainContext: { thesis_id: created.id, topic: 'fixture' } };
  Object.assign(f.rows.get(created.id), metadata);
  assert.deepEqual(await f.service.getStatus(created.id, actor), { ...created, ...metadata });
});

test('invalid UUID', async () => {
  await assert.rejects(setup().service.getStatus('invalid', actor), { code: 'INVALID_UUID' });
});

test('missing document', async () => {
  await assert.rejects(setup().service.getStatus(randomUUID(), actor), { code: 'DOCUMENT_NOT_FOUND' });
});

test('missing, malformed, mismatched and unknown user rejected before storage', async () => {
  const f = setup();
  for (const u of [undefined, { ...actor, id: 'invalid' }, { ...actor, email: 'wrong' }]) {
    await assert.rejects(f.service.create(upload, u), { code: 'INVALID_USER' });
  }
  f.user.findUnique = async () => null;
  await assert.rejects(f.create(), { code: 'INVALID_USER' });
  assert.equal(f.files.size, 0);
});

test('no lecturer policy granted', async () => {
  const f = setup();
  const user = { ...actor, role: 'LECTURER' };
  await assert.rejects(f.service.create(upload, user), { code: 'NOT_AUTHORIZED' });
  await assert.rejects(f.service.getStatus(randomUUID(), user), { code: 'NOT_AUTHORIZED' });
});

test('another owner is indistinguishable from missing', async () => {
  const f = setup();
  const { id } = await f.create();
  f.rows.get(id).userId = randomUUID();
  await assert.rejects(f.service.getStatus(id, actor), { code: 'DOCUMENT_NOT_FOUND' });
});

test('storage failure prevents metadata creation', async () => {
  const f = setup();
  f.storage.store = reject;
  await assert.rejects(f.create(), { code: 'STORAGE_FAILURE' });
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.removals, []);
});

async function constraint({ data }, code = 'P2003') {
  throw new Prisma.PrismaClientKnownRequestError('internal-db-error', {
    clientVersion: Prisma.prismaVersion.client, code, meta: { id: data.id },
  });
}

for (const code of ['P2002', 'P2003']) {
  for (const state of ['matching', 'unavailable', 'missing']) {
    if (code === 'P2003' && state === 'missing') continue; // covered below
    test(code + ' reconciles and keeps PDF: ' + state, async () => {
      const f = setup();
      let data, checked;
      f.document.create = args => { data = args.data; return constraint(args, code); };
      f.document.findUnique = async ({ where }) => {
        checked = where.id;
        if (state === 'unavailable') throw failure();
        return state === 'matching' ? data : null;
      };
      await assert.rejects(f.create(), { code: code === 'P2002' ? 'DOCUMENT_EXISTS' : 'DATABASE_FAILURE',
        conflictSource: undefined });
      assert.equal(checked, data.id);
      assert.ok(f.files.has(data.id));
      assert.deepEqual(f.removals, []);
      const lookup = { matching: 'FOUND', unavailable: 'UNAVAILABLE', missing: 'ABSENT' }[state];
      assert.deepEqual(f.events, [code === 'P2002'
        ? { thesisId: data.id, reason: 'UNIQUE_CONFLICT', lookup }
        : { thesisId: data.id, reason: 'COMPENSATION_UNVERIFIED' }]);
    });
  }
}

test('definite rejection removes exactly the PDF just published', async () => {
  const f = setup();
  let id;
  f.document.create = args => { id = args.data.id; return constraint(args); };
  await assert.rejects(f.create(), { code: 'DATABASE_FAILURE' });
  assert.deepEqual(f.removals, [id]);
  assert.equal(f.files.size, 0);
});

test('destination conflict never deletes the other file', async () => {
  const f = setup();
  f.storage.store = async (_, id) => { f.files.add(id); throw new StorageError('DOCUMENT_EXISTS'); };
  await assert.rejects(f.create(), { code: 'DOCUMENT_EXISTS', conflictSource: 'FILE' });
  assert.equal(f.files.size, 1);
  assert.deepEqual(f.removals, []);
  assert.equal(f.writes.length, 0);
});

test('lost response after commit reconciles by UUID', async () => {
  const f = setup();
  const insert = f.document.create;
  f.document.create = async args => { await insert(args); throw failure(); };
  const result = await f.create();
  assert.deepEqual(result, { id: f.writes[0].id, status: 'UPLOADED' });
  assert.ok(f.files.has(result.id));
  assert.deepEqual(f.events, []);
});

for (const mode of ['unavailable', 'absent', 'different owner']) {
  test('uncertain commit retains PDF: ' + mode, async () => {
    const f = setup();
    f.document.create = reject;
    if (mode === 'unavailable') f.document.findUnique = reject;
    if (mode === 'different owner') f.document.findUnique = async () => ({ userId: randomUUID() });
    await assert.rejects(f.create(), { code: 'UNKNOWN_COMMIT' });
    assert.equal(f.files.size, 1);
    assert.deepEqual(f.events, [{ thesisId: [...f.files][0], reason: 'UNKNOWN_COMMIT' }]);
  });
}

test('publication with failed source cleanup is flagged before metadata', async () => {
  const f = setup();
  f.storage.store = async (_, id) => {
    f.files.add(id);
    throw new StorageError('PUBLISHED_CLEANUP_FAILED');
  };
  await assert.rejects(f.create(), { code: 'PUBLISHED_CLEANUP_FAILED' });
  assert.equal(f.writes.length, 0);
  assert.equal(f.files.size, 1);
  assert.deepEqual(f.events, [{ thesisId: [...f.files][0], reason: 'PUBLISHED_CLEANUP_FAILED' }]);
});

test('compensation failure keeps primary failure and safe incident', async () => {
  const f = setup();
  f.document.create = constraint;
  f.storage.remove = reject;
  await assert.rejects(f.create(), { code: 'DATABASE_FAILURE', compensation: 'COMPENSATION_FAILED' });
  assert.deepEqual(f.events, [{ thesisId: [...f.files][0], reason: 'COMPENSATION_FAILED' }]);
});

test('internal database details never enter returned errors', async () => {
  const f = setup();
  f.document.findFirst = reject;
  await assert.rejects(f.service.getStatus(randomUUID(), actor), err => {
    assert.equal(err.message, 'DATABASE_FAILURE');
    assert.deepEqual(JSON.parse(JSON.stringify(err)), { code: 'DATABASE_FAILURE' });
    assert.equal(err.cause, undefined);
    return true;
  });
});
