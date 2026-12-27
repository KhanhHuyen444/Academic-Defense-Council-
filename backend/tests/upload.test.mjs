// Run from backend: npm run build && node --test tests/upload.test.mjs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { createUploadMiddleware } from '../dist/middleware/uploadMiddleware.js';
import { isValidUuid } from '../dist/utils/validation.js';
import { blankPdf } from './blankPdf.mjs';

test('UUID', () => {
  const id = '00000000-0000-0000-0000-000000000001';
  assert.ok(isValidUuid(id));
  assert.ok(isValidUuid('AABBCCDD-1234-4BCD-ABCD-123456789ABC'));
  for (const value of [null, '', id.slice(0, -1), id + ' ', id.replace('1', '0'), '../x', id.replace('1', 'z')]) {
    assert.equal(isValidUuid(value), false);
  }
});

async function waitFor(check) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await delay(20);
  }
  assert.fail('Timed out waiting for temporary file state');
}

test('isolated HTTP upload', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'adc-upload-'));
  t.after(() => rmdir(dir)); // Fail if the middleware left anything behind.
  const app = express();
  app.post('/', createUploadMiddleware(dir), (req, res) => {
    const { title, file_name, temporaryPath } = res.locals.upload;
    const name = basename(temporaryPath);
    res.json({ title, file_name, size: req.file.size,
      safe: dirname(temporaryPath) === dir && name.endsWith('.part') && isValidUuid(name.slice(0, -5)) });
  });
  app.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ code: err.code }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const empty = async () => (await readdir(dir)).length === 0;
  const limit = 20 * 1024 * 1024;
  const cases = [
    ['valid PDF', {}, 200],
    ['exactly 20 MiB', { size: limit }, 200],
    ['20 MiB + 1 byte', { size: limit + 1 }, 413, 'FILE_TOO_LARGE'],
    ['extension', { name: 'a.txt' }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
    ['MIME', { mime: 'text/plain' }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
    ['signature', { data: 'other%PDF-' }, 422, 'INVALID_PDF'],
    ['empty file', { data: '' }, 422, 'INVALID_PDF'],
    ['short file', { data: '%PDF' }, 422, 'INVALID_PDF'],
    ['blank title', { title: '  ' }, 400, 'INVALID_TITLE'],
    ['single character', { title: ' é ' }, 200],
    ['255 code points, title first', { title: '📖'.repeat(255), first: true }, 200],
    ['256 code points', { title: 'a'.repeat(256) }, 400, 'INVALID_TITLE'],
    ['field over 4 KiB', { title: ' '.repeat(4096) + 'a' }, 400, 'INVALID_TITLE'],
    ['missing title', { noTitle: true }, 400, 'TITLE_REQUIRED'],
    ['missing file', { files: 0 }, 400, 'FILE_REQUIRED'],
    ['wrong file field', { field: 'other' }, 400, 'UNEXPECTED_FIELD'],
    ['wrong text field', { key: 'status' }, 400, 'UNEXPECTED_FIELD'],
    ['nested field', { key: 'title[]' }, 400, 'UNEXPECTED_FIELD'],
    ['duplicate title', { extra: 'title' }, 400, 'UNEXPECTED_FIELD'],
    ['third part', { extra: 'user_id' }, 400, 'UNEXPECTED_FIELD'],
    ['duplicate file', { files: 2 }, 400, 'TOO_MANY_FILES'],
    ['relative path', { name: '../x.pdf' }, 400, 'INVALID_FILE_NAME'],
    ['Windows path', { name: 'C:\\tmp\\x.pdf' }, 400, 'INVALID_FILE_NAME'],
    ['reserved name', { name: 'CON.pdf' }, 400, 'INVALID_FILE_NAME'],
    ['encoded separator', { name: 'a%2fb.pdf' }, 400, 'INVALID_FILE_NAME'],
  ];
  for (const [label, opts, status, code] of cases) {
    await t.test(label, async () => {
      const form = new FormData();
      const title = opts.title ?? '  Tài liệu  ';
      const name = opts.name ?? 'Bản thử.PDF';
      const blob = new Blob([opts.data ?? blankPdf(opts.size)], { type: opts.mime ?? 'application/pdf' });
      if (opts.size) assert.equal(blob.size, opts.size);
      if (opts.first) form.append('title', title);
      for (let i = 0; i < (opts.files ?? 1); i++) form.append(opts.field ?? 'file', blob, name);
      if (!opts.noTitle && !opts.first) form.append(opts.key ?? 'title', title);
      if (opts.extra) form.append(opts.extra, 'extra');
      const res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(15000) });
      const body = await res.json();
      assert.equal(res.status, status, JSON.stringify(body));
      if (code) assert.equal(body.code, code);
      else assert.deepEqual(body, { title: title.trim(), file_name: name, safe: true, size: blob.size });
      await waitFor(empty);
    });
  }
  for (const [type, expected] of [['application/json', 415], ['multipart/form-data', 400]]) {
    await t.test('invalid request: ' + type, async () => {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': type }, body: '{}' });
      assert.equal(res.status, expected);
      await res.text();
      await waitFor(empty);
    });
  }
  await t.test('client abort during disk write', async () => {
    const req = request(url, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=test' } });
    req.on('error', () => {});
    try {
      req.write('--test\r\nContent-Disposition: form-data; name="file"; filename="x.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-' + ' '.repeat(65536));
      await waitFor(async () => {
        const [name] = await readdir(dir);
        return name && (await stat(join(dir, name))).size > 0;
      });
    } finally {
      req.destroy();
    }
    await waitFor(empty);
  });
});
