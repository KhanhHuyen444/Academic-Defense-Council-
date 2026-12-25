import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { link, mkdtemp, readFile, readdir, realpath, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { createUploadMiddleware } from '../dist/middleware/uploadMiddleware.js';
import { createFileStorage } from '../dist/services/fileStorageService.js';
import { sha256File } from '../dist/utils/checksum.js';
import { blankPdf } from './blankPdf.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'adc-storage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tmp = join(root, 'tmp');
  const docs = join(root, 'documents');
  const id = randomUUID();
  const source = join(tmp, randomUUID() + '.part');
  const dest = join(docs, id + '.pdf');
  const storage = createFileStorage(root);
  await storage.initialize();
  return { root, tmp, docs, id, source, dest, storage };
}

test('initialize private directories twice', async t => {
  const { storage, tmp, docs } = await fixture(t);
  await storage.initialize();
  for (const dir of [tmp, docs]) {
    const info = await stat(dir);
    assert.ok(info.isDirectory());
    if (process.platform !== 'win32') assert.equal(info.mode & 0o077, 0);
  }
});

test('publish PDF, remove temporary name and preserve bytes and streaming SHA-256', async t => {
  const { storage, id, source, dest } = await fixture(t);
  const pdf = Buffer.from(blankPdf(256 * 1024));
  await writeFile(source, pdf);
  const before = await sha256File(source);
  assert.equal(before, createHash('sha256').update(pdf).digest('hex'));
  assert.equal(await storage.exists(id), false);
  const receipt = await storage.store(source, id.toUpperCase());
  assert.equal(receipt.relativePath, 'documents/' + id + '.pdf');
  assert.equal(receipt.identity.ino, (await stat(dest, { bigint: true })).ino);
  assert.equal(await storage.exists(id), true);
  await assert.rejects(stat(source), { code: 'ENOENT' });
  assert.equal(await sha256File(dest), before);
  assert.deepEqual(await readFile(dest), pdf);
});

test('reject invalid identifiers on every operation', async t => {
  const { storage, source } = await fixture(t);
  for (const id of ['../outside', '', 'not-a-uuid']) {
    for (const op of [() => storage.store(source, id), () => storage.exists(id), () => storage.remove({ thesisId: id })]) {
      await assert.rejects(op, { code: 'INVALID_THESIS_ID' });
    }
  }
});

test('missing source', async t => {
  const { storage, source, id } = await fixture(t);
  await assert.rejects(storage.store(source, id), { code: 'SOURCE_MISSING' });
  assert.equal(await storage.exists(id), false);
});

test('existing destination stays intact and source remains', async t => {
  const { storage, source, dest, id } = await fixture(t);
  await writeFile(source, blankPdf());
  await writeFile(dest, blankPdf(4096));
  await assert.rejects(storage.store(source, id), { code: 'DOCUMENT_EXISTS' });
  assert.equal(await readFile(dest, 'utf8'), blankPdf(4096));
  assert.equal(await readFile(source, 'utf8'), blankPdf());
});

test('concurrent same ID has exactly one winner and no overwrite', async t => {
  const { storage, tmp, dest, id } = await fixture(t);
  const sources = [0, 1].map(() => join(tmp, randomUUID() + '.part'));
  const data = [blankPdf(), blankPdf(1024)];
  await Promise.all(sources.map((file, i) => writeFile(file, data[i])));
  const results = await Promise.allSettled(sources.map(file => storage.store(file, id)));
  const winner = results.findIndex(r => r.status === 'fulfilled');
  assert.ok(winner >= 0);
  assert.equal(results[1 - winner].reason.code, 'DOCUMENT_EXISTS');
  assert.equal(await readFile(dest, 'utf8'), data[winner]);
  assert.equal(await readFile(sources[1 - winner], 'utf8'), data[1 - winner]);
  await assert.rejects(stat(sources[winner]), { code: 'ENOENT' });
});

test('reject outside and noncanonical paths', async t => {
  const { storage, root, tmp, id } = await fixture(t);
  const name = randomUUID() + '.part';
  const outside = join(root, name);
  await writeFile(outside, blankPdf());
  for (const path of [outside, tmp + '/../' + name, join(tmp, 'original.pdf')]) {
    await assert.rejects(storage.store(path, id), { code: 'UNSAFE_PATH' });
  }
  assert.equal(await storage.exists(id), false);
});

test('reject extra hard links for source and deletion', async t => {
  const { storage, root, source, dest, id } = await fixture(t);
  const outside = join(root, 'protected.pdf');
  await writeFile(source, blankPdf());
  const receipt = await storage.store(source, id);
  await link(dest, outside);
  await link(outside, source);
  await assert.rejects(storage.store(source, id), { code: 'UNSAFE_PATH' });
  await assert.rejects(storage.remove(receipt), { code: 'UNSAFE_PATH' });
  assert.equal(await readFile(outside, 'utf8'), blankPdf());
});

test('reject substituted documents directory (junction or symlink)', async t => {
  const { storage, docs, tmp, id, source, dest } = await fixture(t);
  await writeFile(source, blankPdf());
  const receipt = await storage.store(source, id);
  await rm(dest);
  await rmdir(docs);
  await symlink(tmp, docs, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(storage.exists(id), { code: 'UNSAFE_PATH' });
  await assert.rejects(storage.remove(receipt), { code: 'UNSAFE_PATH' });
});

test('rollback removes a stored PDF and repeat removal is a no-op', async t => {
  const { storage, id, source } = await fixture(t);
  await writeFile(source, blankPdf());
  const receipt = await storage.store(source, id);
  assert.equal(await storage.remove(receipt), true);
  assert.equal(await storage.exists(id), false);
  assert.equal(await storage.remove(receipt), false);
});

test('copied or stale receipts cannot delete another publication with the same ID', async t => {
  const { storage, id, source, dest } = await fixture(t);
  await writeFile(source, blankPdf());
  const old = await storage.store(source, id);
  await assert.rejects(storage.remove({ ...old }), { code: 'IDENTITY_UNVERIFIED' });
  await rm(dest);
  await writeFile(source, blankPdf(4096));
  const current = await storage.store(source, id);
  await assert.rejects(storage.remove(old), { code: 'IDENTITY_UNVERIFIED' });
  assert.equal(await readFile(dest, 'utf8'), blankPdf(4096));
  assert.equal(await storage.remove(current), true);
});

test('filesystem error retains cause without exposing path in message', async t => {
  const { storage, docs } = await fixture(t);
  await rmdir(docs);
  await writeFile(docs, '');
  await assert.rejects(storage.initialize(), err =>
    err.code === 'STORAGE_IO' && !!err.cause.code && !err.message.includes(docs));
});

test('response cleanup preserves published file and clears collision loser', async t => {
  const { storage, id, dest, tmp } = await fixture(t);
  const app = express();
  app.post('/', createUploadMiddleware(tmp), (_req, res, next) => {
    storage.store(res.locals.upload.temporaryPath, id).then(() => res.sendStatus(200), next);
  });
  app.use((err, _req, res, _next) => res.sendStatus(err.code === 'DOCUMENT_EXISTS' ? 409 : 500));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  for (const [pdf, expected] of [[blankPdf(), 200], [blankPdf(4096), 409]]) {
    const body = new FormData();
    body.append('title', 'Test');
    body.append('file', new Blob([pdf], { type: 'application/pdf' }), 'original.pdf');
    const response = await fetch('http://127.0.0.1:' + server.address().port, {
      method: 'POST', body, signal: AbortSignal.timeout(5000),
    });
    await response.text();
    assert.equal(response.status, expected);
    for (let i = 0; i < 100 && (await readdir(tmp)).length; i++) {
      await new Promise(done => setTimeout(done, 10));
    }
    assert.deepEqual(await readdir(tmp), []);
    assert.equal(await readFile(dest, 'utf8'), blankPdf());
  }
});
