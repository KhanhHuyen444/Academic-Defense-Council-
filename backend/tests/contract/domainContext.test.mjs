import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mapDocumentStatus } from '../../dist/mappers/documentMapper.js';
import { DocumentMetadataError } from '../../dist/types/document.js';

const script = fileURLToPath(new URL('./serialize.py', import.meta.url));
const output = JSON.parse(execFileSync(process.env.TEST_PYTHON || 'python', ['-B', script],
  {encoding:'utf8', timeout:30000}));
const keys = ['field', 'thesis_id', 'topic'];
const id = '00000000-0000-4000-8000-000000000001';
const validate = domainContext => mapDocumentStatus({id, domainContext, status:'UPLOADED', totalPages:null});
function reject(context) {
  assert.throws(() => validate(context), e => e instanceof DocumentMetadataError &&
    e.code === 'INVALID_DOCUMENT_METADATA');
}

test('PY01–04,08 DC09–10 real Pydantic defaults and FastAPI response survive TS projection', t => {
  t.diagnostic('Python / Pydantic / FastAPI / HTTPX ' + output.versions.join(' / '));
  assert.deepEqual(output.provided, keys);
  const expected = { thesis_id:id, field:'', topic:'', technologies:[], methodology:'', key_objectives:[], summary:'' };
  assert.deepEqual(output.dump, expected);
  for (const source of [output.default, output.fastapi]) {
    const context = JSON.parse(source);
    assert.deepEqual(context, expected);
    assert.deepEqual(validate(context), {thesis_id:id, status:'UPLOADED', total_pages:null, domain_context:expected});
  }
});

test('PY05–06,09 omitted defaults fail TS validation', () => {
  for (const source of [output.unset, output.defaults]) {
    const context = JSON.parse(source);
    assert.deepEqual(Object.keys(context).sort(), keys);
    reject(context);
  }
});

test('PY07 exclude_none removes the nullable SharedState key', () => {
  const original = JSON.parse(output.nullable);
  const excluded = JSON.parse(output.excluded);
  assert.equal(original.domain_context, null);
  assert.equal(validate(original.domain_context).domain_context, null);
  assert.equal(Object.hasOwn(excluded, 'domain_context'), false);
  reject(excluded.domain_context);
});

test('PY10 AI str accepts invalid UUID, TS rejects it', () => {
  const context = JSON.parse(output.invalid);
  assert.equal(context.thesis_id, 'invalid');
  reject(context);
});
