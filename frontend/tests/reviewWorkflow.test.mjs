import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { URL, URLSearchParams } from 'node:url'
import { createServer } from 'vite'

const vite = await createServer({
  cacheDir: 'node_modules/.vite-review-test',
  server: { middlewareMode: true, hmr: false, watch: null },
})
const { reviewStorage } = await vite.ssrLoadModule('/src/features/review/review.storage.ts')
const { approvalIssues, initialReview, transition } = await vite.ssrLoadModule('/src/features/review/review.workflow.ts')
await vite.close()

function memory() {
  const data = new Map()
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) }
}
const params = sessionId => new URLSearchParams({ sessionId })
const draft = { type: 'draft', draft: { comment: 'private note', override_reason: 'private reason' } }
const prefix = 'adc.demo.review.v1.record.'

test('Review catalogue: pending first, no invented AI, citations or approvals', () => {
  const store = reviewStorage(memory())
  const rows = store.list()
  assert.deepEqual(rows.map(r => r.review_status), ['PENDING', 'PENDING', 'NEEDS_REVIEW'])
  for (const row of rows) {
    const view = store.lecturer(params(row.session_id))
    assert.equal(view.ai_pre_hitl, null)
    assert.ok(view.turns.every(t => !t.evidence_chunks.length))
    assert.equal(view.review.final_post_hitl, null)
  }
})

test('Explicit invalid, empty, duplicate or missing IDs never select a different session', () => {
  const store = reviewStorage(memory())
  const id = store.list()[0].session_id
  for (const p of [params(''), params('unknown'), params('d0000009-0000-4000-8000-000000000001'),
    new URLSearchParams([['sessionId', id], ['sessionId', id]])]) {
    assert.equal(store.result(p, 'STUDENT'), null)
    assert.equal(store.lecturer(p), null)
  }
  assert.equal(store.result(new URLSearchParams(), 'STUDENT').session_id, store.list()[2].session_id)
})

test('Draft and review request survive reload, stay private and isolated by session', () => {
  const m = memory()
  const store = reviewStorage(m)
  const [a, b] = store.list().map(r => r.session_id)
  let notifications = 0
  const unsubscribe = store.subscribe(() => notifications++)
  store.save(a, 0, draft)
  unsubscribe()
  assert.equal(store.result(params(a), 'STUDENT').published, null)
  assert.ok(!JSON.stringify(store.result(params(a), 'STUDENT')).includes('private'))
  store.save(a, 1, { type: 'request', reason: 'private request' })
  assert.equal(notifications, 1)
  assert.deepEqual([...m.data.keys()], [prefix + a])
  const reload = reviewStorage(m)
  assert.equal(reload.lecturer(params(a)).review.draft.comment, 'private note')
  assert.equal(reload.lecturer(params(b)).review.draft.comment, '')
  const result = reload.result(params(a), 'STUDENT')
  assert.equal(result.review_status, 'NEEDS_REVIEW')
  assert.ok(!JSON.stringify(result).includes('private'))
  assert.throws(() => reload.save(a, 1, draft), /thay đổi/)
  assert.equal(reload.save(a, 2, { type: 'resume' }).review.review_status, 'PENDING')
})

test('Corrupt storage is preserved and does not block the other sessions', () => {
  const m = memory()
  const store = reviewStorage(m)
  const id = store.list()[0].session_id
  const record = store.save(id, 0, draft).review
  for (const raw of ['{', 'null', JSON.stringify({ version: 2, record }),
    ...[{ session_id: 'wrong' }, { independent_locked: true }, { review_status: 'APPROVED' },
      { ai_pre_hitl: {} }, { draft: {} }, { updated_at: 'invalid' }]
      .map(change => JSON.stringify({ version: 1, record: { ...record, ...change } }))]) {
    m.setItem(prefix + id, raw)
    assert.throws(() => store.lecturer(params(id)))
    assert.throws(() => store.save(id, 1, draft))
    assert.equal(m.getItem(prefix + id), raw)
    assert.equal(store.list().filter(r => r.error).length, 1)
  }
})

test('Storage access and quota failures are explicit', () => {
  const fail = () => { throw new Error('unavailable') }
  const m = memory()
  const store = reviewStorage(m)
  const id = store.list()[0].session_id
  m.setItem = fail
  assert.throws(() => store.save(id, 0, draft), /lưu/)
  assert.equal(store.lecturer(params(id)).review.revision, 0)
  m.getItem = fail
  assert.throws(() => store.lecturer(params(id)), /đọc/)
})

// Isolated contract examples only. Never assign these values to the demo catalogue.
const doc = await readFile(new URL('../../docs/API_CONTRACT.md', import.meta.url), 'utf8')
const section = doc.slice(doc.indexOf('### 4.5.'), doc.indexOf('## 5.'))
const ai = JSON.parse(section.slice(section.indexOf('{', section.indexOf('**Response')), section.lastIndexOf('}') + 1))
const id = 'aaaaaaaa-0000-4000-8000-000000000001'
ai.session_id = id
const session = { session_id: id, ai_pre_hitl: ai, ai_public: true,
  turns: [1, 2, 3].map(turn_index => ({ turn_index })) }
const independent = { type: 'independent', assessment: { ...ai, scorer_type: 'LECTURER_INDEPENDENT' } }
const approve = { type: 'approve', lecturer: { id: 'test', name: 'DEMO' },
  final: { ...ai, scorer_type: 'FINAL_POST_HITL' } }
const lock = { type: 'lock' }

test('Both lecturer views hide AI until locked, then independent scores stay immutable', () => {
  const store = reviewStorage(memory(), [session])
  const p = params(id)
  assert.equal(store.lecturer(p).ai_pre_hitl, null)
  assert.equal(store.result(p, 'LECTURER').ai_pre_hitl, null)
  assert.deepEqual(store.result(p, 'STUDENT').ai_pre_hitl, ai)
  assert.throws(() => store.save(id, 0, lock))
  assert.throws(() => store.save(id, 0, approve))
  assert.equal(store.save(id, 0, independent).ai_pre_hitl, null)
  const visible = store.save(id, 1, lock)
  assert.deepEqual(visible.ai_pre_hitl, ai)
  visible.ai_pre_hitl.overall_feedback = 'modified copy'
  assert.deepEqual(store.result(p, 'LECTURER').ai_pre_hitl, ai)
  assert.throws(() => store.save(id, 2, independent))
  assert.throws(() => store.save(id, 2, lock))
})

test('Missing AI, incomplete rubric and invalid identity block approval with reasons', () => {
  const s = { ...session, ai_pre_hitl: null }
  const saved = transition(s, initialReview(s), independent, 'test')
  const locked = transition(s, saved, lock, 'test')
  assert.throws(() => transition(s, locked, approve, 'test'), /AI/)
  assert.equal(approvalIssues(s, locked, {}, null).length, 3)
  const requested = transition(s, locked, { type: 'request', reason: 'check' }, 'test')
  assert.throws(() => transition(session, requested, approve, 'test'), /xem lại/)
})

test('Override requires a reason. Approved result survives reload and rejects all further writes', () => {
  const m = memory()
  const store = reviewStorage(m, [session])
  store.save(id, 0, independent)
  store.save(id, 1, lock)
  store.save(id, 2, draft)
  const edited = globalThis.structuredClone(approve)
  // Use a different existing contract score to exercise the comparison branch.
  edited.final.dimensions.D1.score = ai.dimensions.D3.score
  assert.throws(() => store.save(id, 3, edited), /hiệu chỉnh/)
  edited.final.override_reason = 'private reason'
  const record = store.save(id, 3, edited).review
  assert.equal(record.review_status, 'APPROVED')
  assert.deepEqual(record.independent, independent.assessment)
  assert.deepEqual(record.final_post_hitl, edited.final)
  const reload = reviewStorage(m, [session])
  const result = reload.result(params(id), 'STUDENT')
  assert.deepEqual(result.ai_pre_hitl, ai)
  assert.equal(result.published.assessment.overall_feedback, edited.final.overall_feedback)
  assert.equal(result.published.approved_at, record.approved_at)
  assert.ok(!JSON.stringify(result).includes('private'))
  for (const action of [approve, draft, independent, lock, { type: 'resume' }, { type: 'request', reason: 'x' }])
    assert.throws(() => reload.save(id, 4, action), /đã duyệt/)
})
