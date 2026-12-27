import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapDocumentStatus, mapUploadDocument } from '../dist/mappers/documentMapper.js';
import { DocumentMetadataError, UploadError } from '../dist/types/document.js';

// Technical fixtures only. No ingestion or persistence.
const id = 'aabbccdd-1111-4222-8333-123456789abc';
const row = { id, status: 'UPLOADED', totalPages: null, domainContext: null };
const context = {
  thesis_id: id, field: 'fixture', topic: 'blank page', technologies: ['test'],
  methodology: '', key_objectives: [], summary: '',
};

function invalid(fn) {
  assert.throws(fn, err => err instanceof DocumentMetadataError &&
    !(err instanceof UploadError) && err.code === 'INVALID_DOCUMENT_METADATA' &&
    err.message === err.code && !('status' in err));
}

test('POST serializes exactly thesis_id and status', () => {
  const result = mapUploadDocument({ id, status: row.status });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { thesis_id: id, status: row.status });
});

test('GET always includes both nullable keys', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(mapDocumentStatus(row))), {
    thesis_id: id, status: 'UPLOADED', total_pages: null, domain_context: null,
  });
});

test('GET maps non-null metadata to exact snake_case keys', () => {
  assert.deepEqual(mapDocumentStatus({ ...row, totalPages: 1, domainContext: context }),
    { thesis_id: id, status: row.status, total_pages: 1, domain_context: context });
});

test('both DTOs exclude private properties at all levels', () => {
  const extra = { userId: 'private', filePath: 'private', passwordHash: 'private',
    identity: { ino: 12n }, internal: 'private', toJSON: () => 'private' };
  const source = { ...row, ...extra, domainContext: { ...context, ...extra } };
  assert.deepEqual(mapUploadDocument(source), { thesis_id: id, status: row.status });
  const dto = mapDocumentStatus(source);
  assert.deepEqual(JSON.parse(JSON.stringify(dto)), {
    thesis_id: id, status: row.status, total_pages: null, domain_context: context,
  });
});

test('input unchanged and nested arrays are independent copies', () => {
  const source = structuredClone({ ...row, domainContext: context });
  const before = structuredClone(source);
  mapUploadDocument(source);
  const dto = mapDocumentStatus(source);
  dto.domain_context.technologies.push('change');
  dto.domain_context.key_objectives.push('change');
  dto.domain_context.field = 'changed';
  assert.deepEqual(source, before);
});

for (const status of ['UPLOADED', 'PROCESSING', 'READY', 'FAILED']) {
  test(status + ' has no extra metadata prerequisites', () => {
    for (const totalPages of [null, 1]) {
      for (const domainContext of [null, context]) {
        assert.deepEqual(mapDocumentStatus({ id, status, totalPages, domainContext }),
          { thesis_id: id, status, total_pages: totalPages, domain_context: domainContext });
      }
    }
  });
}

test('bad UUID and nil UUID rejected by both mappers', () => {
  for (const value of [null, undefined, 42, 'bad', '00000000-0000-0000-0000-000000000000']) {
    for (const map of [mapDocumentStatus, mapUploadDocument]) invalid(() => map({ ...row, id: value }));
  }
});

test('invalid status, missing result and wrong result type are internal errors', () => {
  for (const map of [mapDocumentStatus, mapUploadDocument]) {
    for (const status of [null, undefined, 'ready', 'ACTIVE', 'FAILED_SYSTEM', 0, {}, ['READY']]) {
      invalid(() => map({ ...row, status }));
    }
    for (const value of [null, undefined, 0, {}]) invalid(() => map(value));
  }
});

test('missing and undefined metadata are distinct from null', () => {
  for (const key of ['domainContext', 'totalPages']) {
    const source = { ...row };
    delete source[key];
    invalid(() => mapDocumentStatus(source));
    invalid(() => mapDocumentStatus({ ...row, [key]: undefined }));
  }
});

test('page count must be a positive safe integer or null', () => {
  for (const totalPages of [0, -1, 1.2, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', true, {}, []]) {
    invalid(() => mapDocumentStatus({ ...row, totalPages }));
  }
});

test('JSONB scalars, arrays, and empty objects cannot represent DomainContext', () => {
  for (const domainContext of [true, 2, 'text', [], [context], {}]) {
    invalid(() => mapDocumentStatus({ ...row, domainContext }));
  }
});

test('DC02–DC08 every DomainContext key is mandatory, including Pydantic defaults', () => {
  for (const key of Object.keys(context)) {
    const value = { ...context };
    delete value[key];
    invalid(() => mapDocumentStatus({ ...row, domainContext: value }));
  }
});

test('invalid or inconsistent thesis_id rejected without rewriting input', () => {
  for (const thesis_id of ['bad', id.replace('a', 'b'), null, undefined, '00000000-0000-0000-0000-000000000000']) {
    invalid(() => mapDocumentStatus({ ...row, domainContext: { ...context, thesis_id } }));
  }
  const upper = { ...context, thesis_id: id.toUpperCase() };
  assert.deepEqual(mapDocumentStatus({ ...row, domainContext: upper }).domain_context, upper);
});

test('strings reject null, undefined, numbers and nested objects', () => {
  for (const key of ['field', 'topic', 'methodology', 'summary']) {
    for (const value of [null, undefined, 42, true, {}, ['text']]) {
      invalid(() => mapDocumentStatus({ ...row, domainContext: { ...context, [key]: value } }));
    }
  }
});

test('lists reject mixed values, holes, objects and nested arrays', () => {
  for (const key of ['key_objectives', 'technologies']) {
    for (const value of [null, undefined, 'text', {}, [1], ['a', null], [{}], [['a']], Array(1)]) {
      invalid(() => mapDocumentStatus({ ...row, domainContext: { ...context, [key]: value } }));
    }
  }
});
