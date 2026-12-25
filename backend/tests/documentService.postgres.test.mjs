// Opt in from backend with TEST_PG_CLUSTER set to the independently verified
// local Docker cluster ID. Use node --env-file=../.env --test tests/documentService.postgres.test.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prisma } from '../dist/lib/prisma.js';
import { mapDocumentStatus, mapUploadDocument } from '../dist/mappers/documentMapper.js';
import { createDocumentService } from '../dist/services/documentService.js';
import { createFileStorage } from '../dist/services/fileStorageService.js';
import { blankPdf } from './blankPdf.mjs';

test('local PostgreSQL: owner, UUID, PDF, metadata, status and verified rollback',
  { skip: !process.env.TEST_PG_CLUSTER }, async t => {
    t.after(() => prisma.$disconnect());
    const url = new URL(process.env.DATABASE_URL);
    assert.ok(url.protocol === 'postgresql:' && ['localhost', '127.0.0.1'].includes(url.hostname)
      && url.port === '5432' && url.pathname === '/defense_council' && url.search === '?schema=public'
      && process.env.NODE_ENV !== 'production' && process.env.AUTH_DEMO_BYPASS === 'true');

    const root = await mkdtemp(join(await realpath(tmpdir()), 'adc-doc-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const storage = createFileStorage(root);
    let receipt;
    const store = storage.store;
    storage.store = async (...args) => (receipt = await store(...args));
    await storage.initialize();
    const temporaryPath = join(root, 'tmp', randomUUID() + '.part');
    const pdf = Buffer.from(blankPdf());
    await writeFile(temporaryPath, pdf);
    const upload = { title: 'Test fixture', file_name: 'blank.pdf', temporaryPath };
    const userId = randomUUID();
    const rollback = new Error('intentional test rollback');
    let documentId;
    await assert.rejects(prisma.$transaction(async tx => {
      const [db] = await tx.$queryRaw`SELECT current_database() AS name, current_schema() AS schema,
        system_identifier::text AS cluster, current_setting('server_version_num') AS version
        FROM pg_control_system()`;
      assert.ok(db.cluster === process.env.TEST_PG_CLUSTER && db.name === 'defense_council' && db.schema === 'public');
      t.diagnostic('Local Docker cluster matched. PostgreSQL ' + db.version);
      const actor = await tx.user.create({
        data: { id: userId, email: userId + '@example.invalid', fullName: 'Test fixture',
          role: 'STUDENT', passwordHash: 'disabled:' + randomUUID() },
        select: { id: true, email: true, role: true },
      });
      const service = createDocumentService({ db: tx, storage });
      const result = await service.create(upload, actor);
      documentId = result.id;
      const row = await tx.document.findUniqueOrThrow({ where: { id: documentId } });
      assert.deepEqual(result, { id: row.id, status: 'UPLOADED' });
      assert.equal(row.userId, userId);
      assert.equal(row.title, upload.title);
      assert.equal(row.fileName, upload.file_name);
      assert.equal(row.filePath, 'documents/' + row.id + '.pdf');
      assert.deepEqual(await readFile(join(root, row.filePath)), pdf);
      assert.equal(row.totalPages, null);
      assert.equal(row.domainContext, null);
      assert.ok(row.createdAt instanceof Date);
      const initial = await service.getStatus(row.id, actor);
      assert.deepEqual(initial, { ...result, totalPages: null, domainContext: null });
      const baseDto = { thesis_id: row.id, status: 'UPLOADED' };
      assert.deepEqual(mapUploadDocument(result), baseDto);
      assert.deepEqual(mapDocumentStatus(initial), { ...baseDto, total_pages: null, domain_context: null });
      const domainContext = { thesis_id: row.id, field: 'fixture', topic: 'blank PDF',
        technologies: [], methodology: 'fixture', key_objectives: [], summary: 'Test only' };
      await tx.document.update({ where: { id: row.id }, data: { totalPages: 1, domainContext } });
      const updated = await service.getStatus(row.id, actor);
      assert.deepEqual(updated, { ...result, totalPages: 1, domainContext });
      assert.deepEqual(mapDocumentStatus(updated), { ...baseDto, total_pages: 1, domain_context: domainContext });
      t.diagnostic('Upload and status DTOs verified against Prisma results');
      t.diagnostic('Four status fields verified with SQL NULL and non-null JSONB fixture inside rollback');
      t.diagnostic('UPLOADED; UUID, ownership, relative path and PDF matched; both optional fields NULL');
      throw rollback;
    }, { timeout: 15000 }), error => error === rollback);
    assert.ok(documentId);
    assert.equal(await prisma.document.count({ where: { id: documentId } }), 0);
    assert.equal(await prisma.user.count({ where: { id: userId } }), 0);
    assert.equal(await storage.exists(documentId), true);
    assert.equal(await storage.remove(receipt), true);
    assert.equal(await storage.exists(documentId), false);
    t.diagnostic('After rollback: 0 test users, 0 test documents. Separate PDF cleanup verified.');
  });
